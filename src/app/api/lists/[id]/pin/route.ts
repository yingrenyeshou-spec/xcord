import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { canViewListOwner } from "@/lib/listAccess";
import { getFollowingIds } from "@/lib/visibility";
import { requireAdminSession } from "@/lib/requireAdmin";

// POST /api/lists/[id]/pin — リストをホームに固定する/外す（C-11 の残り）。
// 自分のリストも、見られる公開リストも固定できる。固定は最大5つまで。
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const meId = session.user.id;
  const { id } = await params;
  // 2026-12-15 連続スイープ 0741 #23: 試行レート制限は最大1MBの
  // ボディパース前に置く。従来は制限超過でも毎回パースしていた。
  // 切替自体の本制限 (10回/分) は従来通り後段で消費する。
  if (isRateLimited(`list-pin-attempt:${meId}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  // 2026-12-12 日次 #13: 生 req.json() を parseJsonBody に寄せる (1MB 上限・413)。
  // DM リアクションルートと同じ方式。パース失敗時は {} 扱いで下の
  // pinned 不足 400 に流す (従来の .catch(() => ({})) と同じ)。
  let body: any = {};
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const pinned = body?.pinned;
  if (typeof pinned !== "boolean") {
    return NextResponse.json({ error: "pinned が必要です" }, { status: 400 });
  }

  // 2026-12-12 連続スイープ 1541 #10: 解除 (pinned:false) は自分の
  // pinnedListIds から外すだけなので可視性チェックを飛ばす。従来は
  // ピン後に所有者をブロック (または非公開化・削除) すると 404 で
  // 外せず、固定枠を消費し続けた。リスト自体は変更しない。
  const isAdmin = session.user.isAdmin ? !!(await requireAdminSession()) : false;
  if (pinned) {
    const list = await prisma.userList.findUnique({ where: { id }, include: { owner: { select: { isPrivate: true } } } });
    if (!list) return NextResponse.json({ error: "リストが見つかりません" }, { status: 404 });
    if (list.ownerId !== meId && !list.isPublic) {
      return NextResponse.json({ error: "リストが見つかりません" }, { status: 404 });
    }
    if (list.ownerId !== meId) {
      const blocked = await prisma.block.findFirst({
        where: {
          OR: [
            { blockerId: list.ownerId, blockedId: meId },
            { blockerId: meId, blockedId: list.ownerId },
          ],
        },
      });
      if (blocked) return NextResponse.json({ error: "リストが見つかりません" }, { status: 404 });
      // 2026-12-14 連続スイープ 2341 #20: ミュートした所有者の公開
      // リストはピン留め一覧 (me/lists/pinned) で除外され表示されない
      // ため、ピン自体を認めると固定枠だけ消費して解除に到達できない。
      // ブロックと同じく 404 で弾く (存在を漏らさない)。
      const muted = await prisma.mute.findUnique({
        where: { muterId_mutedId: { muterId: meId, mutedId: list.ownerId } },
        select: { id: true },
      });
      if (muted) return NextResponse.json({ error: "リストが見つかりません" }, { status: 404 });
      // 2026-12-13 連続スイープ 0741 #28: 鍵アカウント所有者の公開リストは
      // フォロワー (・管理者) 以外はピンできない (詳細と同じ判定)。
      if (!(await canViewListOwner({ meId, ownerId: list.ownerId, ownerPrivate: list.owner?.isPrivate, isAdmin }))) {
        return NextResponse.json({ error: "リストが見つかりません" }, { status: 404 });
      }
    }
  }

  // 2026-11-21 B2 (daily #17): ピン切替の連打を防ぐ (10回/分)。
  if (isRateLimited(`list-pin:${meId}`, 10, 60_000)) {
    return NextResponse.json({ error: "固定の切り替えが多すぎます。少し待ってください" }, { status: 429 });
  }
  // 2026-11-21 B2 (残存ピン・レース + daily #13): pinnedListIds の
  // read-modify-write をユーザー単位のアドバイザリロックで直列化する。
  // 判定前に、削除済み・非公開化・ブロック関係ができたリストの id を
  // 除去してから数える (死んだ id が固定枠を消費しないように)。
  const result = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"user-pins:" + meId}))`;
    // 2026-12-13 連続スイープ 2341 #30: 可視判定をロック後 Tx 内で
    // 再判定する。従来は Tx 外の判定だけだったため、判定後に
    // 非公開化／削除＋ピン掃除が走ると、掃除対象に入らなかった
    // 死んだピンが復活した。リスト行に FOR SHARE を掛けることで、
    // 再判定後に非公開化／削除の UPDATE・DELETE が割り込むことも
    // 防ぐ (その場合は掃除側がコミット済みのピンを外す)。
    if (pinned) {
      await tx.$queryRaw`SELECT id FROM "UserList" WHERE id = ${id} FOR SHARE`;
      const fresh = await tx.userList.findUnique({
        where: { id },
        select: { ownerId: true, isPublic: true, owner: { select: { isPrivate: true } } },
      });
      if (!fresh) return { error: "リストが見つかりません" as const, status: 404 as const };
      if (fresh.ownerId !== meId && !fresh.isPublic) {
        return { error: "リストが見つかりません" as const, status: 404 as const };
      }
      if (fresh.ownerId !== meId) {
        const blocked = await tx.block.findFirst({
          where: {
            OR: [
              { blockerId: fresh.ownerId, blockedId: meId },
              { blockerId: meId, blockedId: fresh.ownerId },
            ],
          },
          select: { id: true },
        });
        if (blocked) return { error: "リストが見つかりません" as const, status: 404 as const };
        // 2026-12-14 連続スイープ 2341 #20: ミュート判定もロック後
        // Tx 内で再判定する (判定後にミュートされた場合の死んだピン防止)。
        const muted = await tx.mute.findUnique({
          where: { muterId_mutedId: { muterId: meId, mutedId: fresh.ownerId } },
          select: { id: true },
        });
        if (muted) return { error: "リストが見つかりません" as const, status: 404 as const };
        if (fresh.owner?.isPrivate && !isAdmin) {
          const following = await tx.follow.findUnique({
            where: { followerId_followingId: { followerId: meId, followingId: fresh.ownerId } },
            select: { followerId: true },
          });
          if (!following) return { error: "リストが見つかりません" as const, status: 404 as const };
        }
      }
    }
    const me = await tx.user.findUnique({ where: { id: meId }, select: { pinnedListIds: true } });
    const current: string[] = me?.pinnedListIds || [];
    let cleaned = current;
    if (current.length > 0) {
      const lists = await tx.userList.findMany({
        where: { id: { in: current } },
        select: { id: true, ownerId: true, isPublic: true, owner: { select: { isPrivate: true } } },
      });
      // 2026-12-13 連続スイープ 0741 #28: 所有者が鍵アカウント化し
      // フォローも外れたリストのピンは死んだ id として掃除する。
      const followingIds = isAdmin ? null : await getFollowingIds(meId);
      const byId = new Map(lists.map((l) => [l.id, l]));
      const blockedOwners = new Set(
        (
          await tx.block.findMany({
            where: { OR: [{ blockerId: meId }, { blockedId: meId }] },
            select: { blockerId: true, blockedId: true },
          })
        ).map((b) => (b.blockerId === meId ? b.blockedId : b.blockerId))
      );
      // 2026-12-14 連続スイープ 2341 #20: 所有者をミュートした
      // リストのピンも死んだ id として掃除する (ピン留め一覧で
      // 除外されるのに固定枠を消費し続けないため。解除操作でも
      // ここを通るため、既存の死んだピンも外せる)。
      const mutedOwners = new Set(
        (
          await tx.mute.findMany({
            where: { muterId: meId },
            select: { mutedId: true },
          })
        ).map((m) => m.mutedId)
      );
      cleaned = current.filter((x) => {
        const l = byId.get(x);
        if (!l) return false;
        if (l.ownerId !== meId && !l.isPublic) return false;
        if (l.ownerId !== meId && blockedOwners.has(l.ownerId)) return false;
        if (l.ownerId !== meId && mutedOwners.has(l.ownerId)) return false;
        if (l.ownerId !== meId && l.owner?.isPrivate && followingIds && !followingIds.has(l.ownerId)) return false;
        return true;
      });
    }
    if (pinned && !cleaned.includes(id) && cleaned.length >= 5) {
      return { error: "固定できるリストは5つまでです" as const };
    }
    const next = pinned
      ? [...cleaned.filter((x) => x !== id), id]
      : cleaned.filter((x) => x !== id);
    await tx.user.update({ where: { id: meId }, data: { pinnedListIds: next } });
    return { ok: true as const };
  });
  if ("error" in result) {
    return NextResponse.json({ error: result.error }, { status: "status" in result ? result.status : 400 });
  }
  return NextResponse.json({ pinned, listId: id });
}
