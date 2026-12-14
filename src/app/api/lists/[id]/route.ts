import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { userListPatchSchema } from "@/lib/validation";
import { prismaErrorResponse } from "@/lib/apiErrors";
import { getExcludedAuthorIds } from "@/lib/postAccess";
import { canViewListOwner } from "@/lib/listAccess";
import { requireAdminSession } from "@/lib/requireAdmin";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";

// P2-3: リスト 1 件の取得・名前変更・削除。すべて所有者のみ。
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-07 連続スイープ 1541 #9: 兄弟のリスト GET と同じ 30回/分に制限する。
  // 従来はこの詳細 GET だけ制限が無かった (membersLimit 切替のたびに再取得する)。
  if (isRateLimited(`list-detail:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  const { id } = await params;
  // 2026-11-22 2341 #16: メンバーは既定 50 件まで＋総件数を返す。
  // 従来は最大 500 人を無制限で返し、開くたびに重いレスポンス＋
  // 500 個のチップ描画になっていた。?membersLimit= で増やせる (最大 500)。
  const { searchParams } = new URL(req.url);
  const rawLimit = Number(searchParams.get("membersLimit") || "50");
  const membersLimit = Number.isFinite(rawLimit) ? Math.min(500, Math.max(1, Math.floor(rawLimit))) : 50;
  const list = await prisma.userList.findUnique({
    where: { id },
    include: {
      owner: { select: { id: true, username: true, displayName: true, avatarUrl: true, isPrivate: true } },
      // 総件数は _count で取る (members は take で切られているため length は使えない)。
      _count: { select: { members: true } },
    },
  });
  // 公開リストは誰でも見られる（所有者とブロック関係にある場合は隠す）。
  if (!list || (list.ownerId !== session.user.id && !list.isPublic)) {
    return NextResponse.json({ error: "リストが見つかりません" }, { status: 404 });
  }
  if (list.ownerId !== session.user.id) {
    const blocked = await prisma.block.findFirst({
      where: {
        OR: [
          { blockerId: list.ownerId, blockedId: session.user.id },
          { blockerId: session.user.id, blockedId: list.ownerId },
        ],
      },
    });
    if (blocked) return NextResponse.json({ error: "リストが見つかりません" }, { status: 404 });
    // 2026-12-13 連続スイープ 0741 #28: 鍵アカウント所有者の公開リストは
    // フォロワー (・管理者) 以外には出さない (プロフィール経由と同じ)。
    const isAdmin = session.user.isAdmin ? !!(await requireAdminSession()) : false;
    if (!(await canViewListOwner({ meId: session.user.id, ownerId: list.ownerId, ownerPrivate: list.owner?.isPrivate, isAdmin }))) {
      return NextResponse.json({ error: "リストが見つかりません" }, { status: 404 });
    }
  }
  // 2026-11-20 07:41 #8: 公開リストのメンバー一覧から、閲覧者がブロック/
  // ミュートした相手を除外する (タイムラインの visibleMemberIds と同じ
  // ロジック)。所有者本人には全メンバーを見せる (管理のため)。
  // 2026-11-28 0741 #14: 除外を DB 側の where で行う (follows API と同じ)。
  // 従来は take の後で JS フィルタしていたため、非所有者の先頭 50 件が
  // 除外対象ばかりのときに表示が目減りしていた。
  const memberUserSelect = { id: true, username: true, displayName: true, avatarUrl: true };
  // 2026-11-29 連続スイープ 2341 S2: 非所有者のフィルタ後件数を数える
  // ため、除外集合はメンバー取得の前に用意する。所有者には従来通り全件数。
  const excludedIdsForCount = list.ownerId === session.user.id ? null : await getExcludedAuthorIds(session.user.id);
  let members;
  if (list.ownerId === session.user.id) {
    const withMembers = await prisma.userList.findUnique({
      where: { id },
      include: {
        members: {
          orderBy: { addedAt: "desc" },
          // 2026-11-23 設定班 0741 #11: DB から取るときに membersLimit で
          // 切る。従来は最大 500 人を全件取得してから JS で slice していた。
          take: membersLimit,
          include: { user: { select: memberUserSelect } },
        },
      },
    });
    members = withMembers?.members ?? [];
  } else {
    const excludedIds = excludedIdsForCount ?? new Set<string>();
    members = await prisma.userListMember.findMany({
      where: {
        listId: id,
        ...(excludedIds.size ? { userId: { notIn: [...excludedIds] } } : {}),
      },
      orderBy: { addedAt: "desc" },
      take: membersLimit,
      include: { user: { select: memberUserSelect } },
    });
  }
  // 2026-11-23 設定班 0741 #11: 総件数は _count から取る (members は
  // take で切られているため length では総数が分からない)。
  // 2026-11-29 連続スイープ 2341 S2: 非所有者にはブロック/ミュートで
  // 弾いた分を除いた件数を返す。従来は未フィルタの _count を返し、
  // 「他 N 人を表示」が永久に残っていた。所有者には従来通り全件数。
  const memberCount =
    list.ownerId === session.user.id
      ? list._count.members
      : await prisma.userListMember.count({
          where: {
            listId: id,
            ...(excludedIdsForCount && excludedIdsForCount.size ? { userId: { notIn: [...excludedIdsForCount] } } : {}),
          },
        });
  // 2026-12-12 日次 #14: このリストをピンしている人数。所有者が
  // 公開→非公開に切り替える際の確認表示に使う (人数だけ・誰が
  // ピンしているかは返さない)。pinnedListIds を持つユーザー数で数え、
  // ピン留め上限5・リスト50個上限と同じ配列カラムを数える。
  // 2026-12-12 連続スイープ 2341 #43: 所有者自身のピンは数えない
  // (非公開化時の掃除も所有者を除外するため、所有者だけピンでも
  // 「N人がピンしています」警告が出ていた)。
  // 2026-12-13 連続スイープ 1541 #60: pinCount は所有者の非公開化確認に
  // しか使わないため、非所有者の詳細取得では数えない (配列カラムの
  // 全件走査を毎回踏まない。索引は GIN マイグレーションで別途付ける)。
  // 2026-12-13 連続スイープ 2341 #46: 非公開リストでは非公開化確認の
  // 警告自体が出ない (UI は isPublic のときだけ pinCount を使う) ため、
  // 所有者の非公開リスト詳細でも数えない。
  const pinCount =
    list.ownerId === session.user.id && list.isPublic
      ? await prisma.user.count({
          where: { pinnedListIds: { has: id }, id: { not: list.ownerId } },
        })
      : 0;
  // 2026-12-12 連続スイープ 2341 #38: 生の _count.members を併せて
  // 返すと、フィルタ済み memberCount との差分からブロック/ミュート
  // 相手のメンバー有無が分かる。_count も memberCount と同値にする
  // (所有者はもともと同値。クライアントのフォールバック表示も壊れない)。
  const { isPrivate: _ownerPrivate, ...ownerPublic } = list.owner ?? ({} as any);
  return NextResponse.json({ ...list, owner: ownerPublic, _count: { members: memberCount }, members: members.slice(0, membersLimit), memberCount, pinCount, pinnedCount: pinCount, isMine: list.ownerId === session.user.id });
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-07 連続スイープ 2341 #28: PATCH に 30回/分のレート制限を付ける。
  if (isRateLimited(`list-patch:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const { id } = await params;
  // 2026-12-12 日次 #13: 生 req.json() を parseJsonBody に寄せる (1MB 上限・413)。
  // DM ルートと同じ方式。
  let rawBody: unknown;
  try {
    rawBody = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const parsed = userListPatchSchema.safeParse(rawBody ?? null);
  if (!parsed.success) return NextResponse.json({ error: "入力内容が不正です" }, { status: 400 });
  const list = await prisma.userList.findUnique({ where: { id }, select: { ownerId: true, isPublic: true } });
  if (!list || list.ownerId !== session.user.id) {
    return NextResponse.json({ error: "リストが見つかりません" }, { status: 404 });
  }
  try {
    const updated = await prisma.userList.update({
      where: { id },
      data: {
        ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
        ...(parsed.data.description !== undefined ? { description: parsed.data.description } : {}),
        ...(parsed.data.isPublic !== undefined ? { isPublic: parsed.data.isPublic } : {}),
        ...(parsed.data.bannerUrl !== undefined ? { bannerUrl: parsed.data.bannerUrl } : {}),
      },
    });
    // 2026-12-12 日次 #14: 公開→非公開にすると、ピンしている他人の
    // ホームから無言で消えるうえ、死んだ id が固定枠 (5つ) を消費し続けた。
    // 非公開化が確定したら、所有者以外のピンナーからこの id を外す
    // (DELETE 時の掃除と同じ allSettled＋アドバイザリロック方式)。
    // 所有者自身のピンは残す (自分の非公開リストは自分で見られるため)。
    // ピン側への通知は作らない (所有者の行為を他人に通知しない方針)。
    const becamePrivate = list.isPublic && updated.isPublic === false;
    if (becamePrivate) {
      await removeListPinFromUsers(id, session.user.id);
    }
    // 2026-12-12 日次 #14: PATCH 返却に pinnedCount を付ける (案A)。
    // 2026-12-13 連続スイープ 2341 #46: 名前変更等のたびに配列カラムの
    // 全件走査をしない。返却値は UI 未使用で、正確な値は詳細 GET
    // (公開時のみ数える) で取り直す。非公開化直後は掃除済みで 0 確定、
    // 公開化直後も非公開中に他人のピンは掃除済みのため数え直さない。
    // 公開設定を変えていない PATCH では 0 を返す (詳細 GET が正)。
    const pinnedCount = 0;
    return NextResponse.json({ ...updated, pinnedCount });
  } catch (err) {
    return prismaErrorResponse(err, "PATCH /api/lists/[id]");
  }
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-07 連続スイープ 2341 #28: DELETE に 10回/分のレート制限を付ける。
  if (isRateLimited(`list-delete:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const { id } = await params;
  const list = await prisma.userList.findUnique({ where: { id }, select: { ownerId: true } });
  if (!list || list.ownerId !== session.user.id) {
    return NextResponse.json({ error: "リストが見つかりません" }, { status: 404 });
  }
  // 2026-12-13 連続スイープ 2341 #45: 二重実行・並行削除で P2025 の
  // 500 にしない。deleteMany なら既に消えていても冪等に成功する
  // (所有者確認は上で済ませてある。ピン掃除もそのまま続ける)。
  await prisma.userList.deleteMany({ where: { id, ownerId: session.user.id } });
  // 2026-11-21 B2 (daily #13): 削除したリストの id が各ユーザーの
  // pinnedListIds に残ると、固定枠 (5つ) を永久に消費する。
  // ピンしている全ユーザーから当該 id を外す。
  // 2026-11-28 日次 #23: ピン除去は pin/route.ts と同じ user-pins:
  // アドバイザリロック下で行う。従来はロック無しの read-modify-write で、
  // ピン固定と同時実行すると他リストのピンが消えうる（ロック内で
  // 読み直してから書く）。
  // 2026-12-07 連続スイープ 2341 #30: ピン掃除の1件の失敗で 500 を返さない。
  // リスト自体は削除済みのため、掃除は allSettled で握りつぶし、常に ok を返す。
  await removeListPinFromUsers(id);
  return NextResponse.json({ ok: true });
}

// 2026-12-13 連続スイープ 1541 #60: ピン掃除をチャンク化する。従来は
// ピンしている全ユーザーを無制限に並行トランザクション化していた。
// id カーソルで 100 人ずつ読み、同時実行は 20 件までに抑える。
// 除去自体は従来どおり user-pins: アドバイザリロック下で読み直して書く。
async function removeListPinFromUsers(listId: string, excludeUserId?: string) {
  let cursorId: string | null = null;
  for (;;) {
    const pinners = await prisma.user.findMany({
      where: {
        pinnedListIds: { has: listId },
        AND: [
          ...(excludeUserId ? [{ id: { not: excludeUserId } }] : []),
          ...(cursorId ? [{ id: { gt: cursorId } }] : []),
        ],
      },
      orderBy: { id: "asc" },
      take: 100,
      select: { id: true },
    });
    if (pinners.length === 0) break;
    cursorId = pinners[pinners.length - 1].id;
    for (let i = 0; i < pinners.length; i += 20) {
      await Promise.allSettled(
        pinners.slice(i, i + 20).map((u) =>
          prisma.$transaction(async (tx) => {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"user-pins:" + u.id}))`;
            const fresh = await tx.user.findUnique({ where: { id: u.id }, select: { pinnedListIds: true } });
            const ids = fresh?.pinnedListIds ?? [];
            if (!ids.includes(listId)) return;
            await tx.user.update({
              where: { id: u.id },
              data: { pinnedListIds: ids.filter((x) => x !== listId) },
            });
          })
        )
      );
    }
    if (pinners.length < 100) break;
  }
}
