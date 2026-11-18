import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import {
  buildVisibilityWhere,
  canViewPost,
  getCloseFriendOwnerIds,
  getFollowingIds,
} from "@/lib/visibility";
import { shapePoll } from "@/lib/pollTypes";
import { getExcludedAuthorIds } from "@/lib/postAccess";
import { applyReactionSummaries } from "@/lib/reactionSummary";

// P2-3: リストのタイムライン (メンバーの投稿だけを時系列で)。
// 所有者のみ閲覧できる。メンバーの投稿でも、閲覧者に見られないもの
// (鍵アカウント・followers/close/self 限定・ミュート/ブロック対象) は出さない
// (通常のプロフィール投稿一覧と同じ 2 段フィルタ)。
// GET ?cursor= (ISO 時刻。より古い分を読む)。初回は最新 50 件。
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const meId = session.user.id;
  const isAdmin = !!session.user.isAdmin;
  const { id } = await params;
  const { searchParams } = new URL(req.url);
  const cursorParam = searchParams.get("cursor");
  const cursorDate = cursorParam && !Number.isNaN(Date.parse(cursorParam)) ? new Date(cursorParam) : null;

  const list = await prisma.userList.findUnique({
    where: { id },
    include: { members: { select: { userId: true } } },
  });
  // 公開リストのタイムラインは誰でも見られる（ブロック関係は除外）。
  if (!list || (list.ownerId !== meId && !list.isPublic)) {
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
  }
  const memberIds = list.members.map((m) => m.userId);
  if (memberIds.length === 0) return NextResponse.json([]);

  const [followingIds, closeFriendOwnerIds, excludedIds] = await Promise.all([
    getFollowingIds(meId),
    getCloseFriendOwnerIds(meId),
    getExcludedAuthorIds(meId),
  ]);
  const visibleMemberIds = memberIds.filter((uid) => !excludedIds.has(uid));
  if (visibleMemberIds.length === 0) return NextResponse.json([]);

  const visibilityWhere = buildVisibilityWhere({
    meId,
    isAdmin,
    followingIds,
    closeFriendOwnerIds,
  });

  const posts = await prisma.post.findMany({
    where: {
      parentId: null,
      authorId: { in: visibleMemberIds },
      ...(cursorDate ? { createdAt: { lt: cursorDate } } : {}),
      AND: [
        visibilityWhere,
        isAdmin
          ? {}
          : {
              OR: [
                { author: { isPrivate: false } },
                { authorId: meId },
                ...(followingIds.size > 0 ? [{ authorId: { in: Array.from(followingIds) } }] : []),
              ],
            },
      ],
    },
    orderBy: { createdAt: "desc" },
    take: 50,
    include: {
      author: {
        select: { id: true, username: true, displayName: true, avatarUrl: true, isPrivate: true, isVerified: true, isAdmin: true },
      },
      _count: { select: { reposts: true, replies: true } },
      reposts: { where: { userId: meId }, select: { id: true } },
      poll: {
        include: {
          options: { include: { _count: { select: { votes: true } } } },
          votes: { where: { userId: meId }, select: { optionId: true, userId: true } },
        },
      },
      quotePost: {
        select: {
          id: true, content: true, images: true, imageUrl: true, createdAt: true,
          authorId: true, isAnnouncement: true, visibility: true,
          // 2026-11-19 03:41 連続スイープ D3: 引用先のセンシティブ判定に使う。
          isSensitive: true,
          author: { select: { id: true, username: true, displayName: true, avatarUrl: true, isPrivate: true, isVerified: true, isAdmin: true } },
        },
      },
    },
  });

  // 念のための 2 段目: 取得後の各投稿に canViewPost を再度適用する
  // (AND 包みの条件だけでは引用・鍵アカウントの組み合わせを見落とす恐れがあるため)。
  const visible = posts.filter(
    (p) =>
      canViewPost({
        meId,
        isAdmin,
        authorId: p.authorId,
        visibility: (p as any).visibility,
        followingIds,
        closeFriendOwnerIds,
      })
  );

  await applyReactionSummaries(visible, meId);
  const bookmarks = await prisma.bookmark.findMany({
    where: { userId: meId, postId: { in: visible.map((p) => p.id) } },
    select: { postId: true },
  });
  const bookmarkedIds = new Set(bookmarks.map((b) => b.postId));

  const shaped = visible.map((p: any) => {
    const canViewQuoted =
      p.quotePost &&
      (!p.quotePost.author?.isPrivate || p.quotePost.authorId === meId || isAdmin || followingIds.has(p.quotePost.authorId)) &&
      canViewPost({
        meId,
        isAdmin,
        authorId: p.quotePost.authorId,
        visibility: p.quotePost.visibility,
        followingIds,
        closeFriendOwnerIds,
      });
    return {
      ...p,
      liked: (p.reactions || []).some((r: any) => r.emoji === "❤️" && (r.reacted ?? r.userId === meId)),
      reposted: (p.reposts && p.reposts.length > 0) || false,
      bookmarked: bookmarkedIds.has(p.id),
      quotePost: canViewQuoted ? p.quotePost : null,
      poll: p.poll ? shapePoll(p.poll, meId) : null,
    };
  });
  return NextResponse.json(shaped);
}
