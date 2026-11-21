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
import { requireAdminSession } from "@/lib/requireAdmin";

// P2-3: リストのタイムライン (メンバーの投稿だけを時系列で)。
// 所有者のみ閲覧できる。メンバーの投稿でも、閲覧者に見られないもの
// (鍵アカウント・followers/close/self 限定・ミュート/ブロック対象) は出さない
// (通常のプロフィール投稿一覧と同じ 2 段フィルタ)。
// GET ?cursor= (ISO 時刻。より古い分を読む) &cursorId= (複合カーソル用 id)。初回は最新 50 件。
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const meId = session.user.id;
  // 2026-11-20 07:41 #15: JWT の isAdmin は陳腐化するため、DB で再確認する
  // (posts route と同じ requireAdminSession)。
  const isAdmin = session.user.isAdmin ? !!(await requireAdminSession()) : false;
  const { id } = await params;
  const { searchParams } = new URL(req.url);
  const cursorParam = searchParams.get("cursor");
  const cursorIdParam = searchParams.get("cursorId") || "";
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
  if (memberIds.length === 0) return NextResponse.json({ items: [], hasMore: false, nextCursor: null, nextCursorId: null });

  // 2026-11-20 07:41 #5: posts route と同じミュートワード・feedHide フィルタ。
  const [followingIds, closeFriendOwnerIds, excludedIds, mutedWordRows, hides] = await Promise.all([
    getFollowingIds(meId),
    getCloseFriendOwnerIds(meId),
    getExcludedAuthorIds(meId),
    prisma.mutedWord
      .findMany({ where: { userId: meId }, select: { word: true } })
      .catch(() => [] as { word: string }[]),
    prisma.feedHide.findMany({ where: { userId: meId }, select: { postId: true, authorId: true } }),
  ]);
  const visibleMemberIds = memberIds.filter((uid) => !excludedIds.has(uid));
  if (visibleMemberIds.length === 0) return NextResponse.json({ items: [], hasMore: false, nextCursor: null, nextCursorId: null });
  const hiddenAuthorIds = new Set(hides.map((h) => h.authorId).filter((x): x is string => !!x));
  const hiddenPostIds = new Set(hides.map((h) => h.postId).filter((x): x is string => !!x));
  const feedVisibleMemberIds = visibleMemberIds.filter((uid) => !hiddenAuthorIds.has(uid));
  if (feedVisibleMemberIds.length === 0) return NextResponse.json({ items: [], hasMore: false, nextCursor: null, nextCursorId: null });

  const mutedWords = mutedWordRows.map((w) => w.word.toLowerCase()).filter(Boolean);
  const isMutedPost = (p: any): boolean => {
    if (mutedWords.length === 0) return false;
    const pollText = p.poll
      ? `${p.poll.question || ""} ${(p.poll.options || []).map((o: any) => o.label || "").join(" ")}`
      : "";
    const text = `${p.content || ""} ${p.quotePost?.content || ""} ${pollText}`.toLowerCase();
    return mutedWords.some((w) => w && text.includes(w));
  };
  // ミュートで弾かれる分を補うため、ミュートワードがあるときは多めに取得する。
  const takeN = (base: number) => (mutedWords.length > 0 ? base * 2 : base);

  const visibilityWhere = buildVisibilityWhere({
    meId,
    isAdmin,
    followingIds,
    closeFriendOwnerIds,
  });

  const baseWhere: any = {
    parentId: null,
    authorId: { in: feedVisibleMemberIds },
    ...(hiddenPostIds.size > 0 ? { id: { notIn: Array.from(hiddenPostIds) } } : {}),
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
  };
  // 補充ループ用の複合カーソル条件 (createdAt, id) — posts route と同じ方式。
  const cursorWhereFor = (cursor: { createdAt: Date; id: string } | null) => {
    if (!cursor) return {};
    if (cursor.id) {
      return {
        OR: [
          { createdAt: { lt: cursor.createdAt } },
          { createdAt: cursor.createdAt, id: { lt: cursor.id } },
        ],
      };
    }
    return { createdAt: { lt: cursor.createdAt } };
  };

  const include = {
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
        // 2026-11-21: ゴミ箱の引用先を shaped で null にするため。
        deletedAt: true,
        author: { select: { id: true, username: true, displayName: true, avatarUrl: true, isPrivate: true, isVerified: true, isAdmin: true } },
      },
    },
  };

  // ミュートワードで弾かれる分を補うため、50 件集まるまで最大 5 バッチ
  // 繰り返し取得する (posts route の検索・ハッシュタグ・おすすめと同じ方式)。
  const PAGE_SIZE = 50;
  const BATCH_SIZE = takeN(PAGE_SIZE);
  const MAX_BATCHES = 5;
  let cursor: { createdAt: Date; id: string } | null = cursorDate
    ? { createdAt: cursorDate, id: cursorIdParam }
    : null;
  const collected: any[] = [];
  // 2026-11-21 B2 (daily #16): バッチが枯渇したかどうかで hasMore を決める。
  // 2 段目の canViewPost で 50 件未満になっても、古い投稿が残っていれば
  // hasMore は true のままにする (返却件数で判定すると「もっと見る」が消える)。
  let exhausted = false;
  for (let b = 0; b < MAX_BATCHES && collected.length < PAGE_SIZE; b++) {
    const batch = await prisma.post.findMany({
      where: { ...baseWhere, ...cursorWhereFor(cursor) },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: BATCH_SIZE,
      include,
    });
    if (batch.length === 0) {
      exhausted = true;
      break;
    }
    cursor = { createdAt: batch[batch.length - 1].createdAt, id: batch[batch.length - 1].id };
    collected.push(...batch.filter((p) => !isMutedPost(p)));
    if (batch.length < BATCH_SIZE) {
      exhausted = true;
      break;
    }
  }
  const posts = collected.slice(0, PAGE_SIZE);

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
      // 2026-11-21: ゴミ箱の引用先は表示しない (引用元の本文が漏れるため)。
      !p.quotePost.deletedAt &&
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
  // 次ページのカーソルは、取得した最後の生投稿 (2 段目で弾かれた分も含む)。
  // 返した最終投稿の id だと、弾かれた分を次ページで重複取得する。
  const hasMore = !exhausted;
  return NextResponse.json({
    items: shaped,
    hasMore,
    nextCursor: hasMore && cursor ? cursor.createdAt.toISOString() : null,
    nextCursorId: hasMore && cursor ? cursor.id : null,
  });
}
