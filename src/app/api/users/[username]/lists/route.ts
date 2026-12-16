import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { getExcludedAuthorIds } from "@/lib/postAccess";
import { requireAdminSession } from "@/lib/requireAdmin";

// GET /api/users/[username]/lists — その人の公開リスト一覧。
// 2026-12-12 日次 #12: 他人の公開リストをプロフィールから見る手段が
// 無かったため新設。公開リストのみ返す (非公開は絶対に返さない)。
// 可視性はプロフィールの canViewPosts と同じルール: 双方向ブロックで
// 404、鍵アカウントはフォロワー (・本人・管理者) 以外 404。ミュートは
// プロフィール可視性ではゲートしないため、ここでもゲートしない。
export async function GET(_req: Request, { params }: { params: Promise<{ username: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  if (isRateLimited(`user-lists:${me}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  const { username } = await params;
  const user = await prisma.user.findUnique({
    where: { username: username.toLowerCase() },
    select: { id: true, isPrivate: true },
  });
  if (!user) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  const isMe = user.id === me;
  if (!isMe) {
    const blocked = await prisma.block.findFirst({
      where: {
        OR: [
          { blockerId: user.id, blockedId: me },
          { blockerId: me, blockedId: user.id },
        ],
      },
      select: { id: true },
    });
    if (blocked) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
    if (user.isPrivate) {
      const isLiveAdmin = session.user.isAdmin ? !!(await requireAdminSession()) : false;
      const following = await prisma.follow.findUnique({
        where: { followerId_followingId: { followerId: me, followingId: user.id } },
        select: { followerId: true },
      });
      if (!isLiveAdmin && !following) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
    }
  }
  const lists = await prisma.userList.findMany({
    where: { ownerId: user.id, isPublic: true },
    orderBy: { createdAt: "desc" },
    include: {
      owner: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
      _count: { select: { members: true } },
    },
  });
  // 2026-12-12 連続スイープ 0741 #8 と同じく、メンバー件数は閲覧者の
  // 除外集合 (ブロック＋ミュート) で絞った件数にする。所有者本人には全件数。
  const excludedIds = isMe ? null : await getExcludedAuthorIds(me);
  const memberCounts = new Map<string, number>();
  // 2026-12-16 連続スイープ 0741 #18: メンバー数は groupBy で一括取得。
  if (isMe || !excludedIds || excludedIds.size === 0) {
    for (const l of lists) memberCounts.set(l.id, l._count.members);
  } else if (lists.length > 0) {
    const grouped = await prisma.userListMember.groupBy({
      by: ["listId"],
      where: { listId: { in: lists.map((l) => l.id) }, userId: { notIn: [...excludedIds] } },
      _count: { _all: true },
    });
    for (const g of grouped) memberCounts.set(g.listId, g._count._all);
    for (const l of lists) if (!memberCounts.has(l.id)) memberCounts.set(l.id, 0);
  }
  // 2026-12-12 連続スイープ 2341 #38: 生の _count.members との差分で
  // 除外相手のメンバー有無が分かるため、_count も memberCount と
  // 同値にする (所有者本人はもともと同値)。
  const items = lists.map((l) => {
    const memberCount = memberCounts.get(l.id) ?? l._count.members;
    return { ...l, _count: { members: memberCount }, memberCount };
  });
  return NextResponse.json(items);
}
