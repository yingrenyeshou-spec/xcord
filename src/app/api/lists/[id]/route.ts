import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { userListPatchSchema } from "@/lib/validation";
import { prismaErrorResponse } from "@/lib/apiErrors";
import { getExcludedAuthorIds } from "@/lib/postAccess";

// P2-3: リスト 1 件の取得・名前変更・削除。すべて所有者のみ。
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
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
      owner: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
      members: {
        orderBy: { addedAt: "desc" },
        // 2026-11-23 設定班 0741 #11: DB から取るときに membersLimit で
        // 切る。従来は最大 500 人を全件取得してから JS で slice していた。
        take: membersLimit,
        include: { user: { select: { id: true, username: true, displayName: true, avatarUrl: true } } },
      },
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
  }
  // 2026-11-20 07:41 #8: 公開リストのメンバー一覧から、閲覧者がブロック/
  // ミュートした相手を除外する (タイムラインの visibleMemberIds と同じ
  // ロジック)。所有者本人には全メンバーを見せる (管理のため)。
  let members = list.members;
  if (list.ownerId !== session.user.id) {
    const excludedIds = await getExcludedAuthorIds(session.user.id);
    members = list.members.filter((m) => !excludedIds.has(m.userId));
  }
  // 2026-11-23 設定班 0741 #11: 総件数は _count から取る (members は
  // take で切られているため length では総数が分からない)。
  // 非所有者の場合、ブロック/ミュートで弾いた分も総数に含まれる点に注意。
  const memberCount = list._count.members;
  return NextResponse.json({ ...list, members: members.slice(0, membersLimit), memberCount, isMine: list.ownerId === session.user.id });
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const { id } = await params;
  const parsed = userListPatchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "入力内容が不正です" }, { status: 400 });
  const list = await prisma.userList.findUnique({ where: { id }, select: { ownerId: true } });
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
    return NextResponse.json(updated);
  } catch (err) {
    return prismaErrorResponse(err, "PATCH /api/lists/[id]");
  }
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const { id } = await params;
  const list = await prisma.userList.findUnique({ where: { id }, select: { ownerId: true } });
  if (!list || list.ownerId !== session.user.id) {
    return NextResponse.json({ error: "リストが見つかりません" }, { status: 404 });
  }
  await prisma.userList.delete({ where: { id } });
  // 2026-11-21 B2 (daily #13): 削除したリストの id が各ユーザーの
  // pinnedListIds に残ると、固定枠 (5つ) を永久に消費する。
  // ピンしている全ユーザーから当該 id を外す。
  const pinners = await prisma.user.findMany({
    where: { pinnedListIds: { has: id } },
    select: { id: true, pinnedListIds: true },
  });
  await Promise.all(
    pinners.map((u) =>
      prisma.user.update({
        where: { id: u.id },
        data: { pinnedListIds: u.pinnedListIds.filter((x) => x !== id) },
      })
    )
  );
  return NextResponse.json({ ok: true });
}
