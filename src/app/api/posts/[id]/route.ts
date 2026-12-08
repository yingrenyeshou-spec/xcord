import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canViewPost, getCloseFriendOwnerIds, getFollowingIds, normalizeVisibility, isValidVisibility, POST_VISIBILITIES, type PostVisibility } from "@/lib/visibility";
import { getExcludedAuthorIds } from "@/lib/postAccess";
import { applyReactionSummaries } from "@/lib/reactionSummary";
import { postEditSchema } from "@/lib/validation";
import { hasActiveTimeout } from "@/lib/timeout";
import { shapePoll } from "@/lib/pollTypes";
import { isRateLimited } from "@/lib/rateLimit";
import { pushPost, pushPostCounts, pushPostDeleted, pushPostUpdated, pushPostToUsers, pushPostVisibilityNarrowed } from "@/lib/realtimeNotify";
import { requireAdminSession } from "@/lib/requireAdmin";
import { extractMentions } from "@/lib/mentions";
import { runChatCommand } from "@/lib/chatCommands";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";

const authorSelect = {
  id: true,
  username: true,
  displayName: true,
  avatarUrl: true,
  isPrivate: true,
  isVerified: true,
  isAdmin: true,
} as const;
const MAX_DEPTH = 12;

function canViewPrivateContent({
  meId,
  isAdmin,
  authorId,
  authorPrivate,
  allowedAuthorIds,
}: {
  meId?: string;
  isAdmin?: boolean;
  authorId: string;
  authorPrivate?: boolean | null;
  allowedAuthorIds: Set<string>;
}) {
  if (isAdmin) return true;
  if (!authorPrivate) return true;
  if (meId && meId === authorId) return true;
  return allowedAuthorIds.has(authorId);
}

async function getAllowedAuthorIds(meId?: string) {
  if (!meId) return new Set<string>();
  const follows = await prisma.follow.findMany({
    where: { followerId: meId },
    select: { followingId: true },
  });
  return new Set<string>(follows.map((f) => f.followingId));
}

export async function GET(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  const meId = session?.user?.id;
  // JWT の isAdmin クレームは降格後も最大 30 日残るため、閲覧の迂回に使う
  // 管理者判定は DB で再確認する (クレームが管理者のときだけ照会)。
  const isAdmin = session?.user?.isAdmin ? !!(await requireAdminSession()) : false;
  const allowedAuthorIds = await getAllowedAuthorIds(meId);
  // visibility（followers/close/self）+ ブロック/ミュートの判定用
  const [closeFriendOwnerIds, excludedAuthorIds] = await Promise.all([
    getCloseFriendOwnerIds(meId),
    getExcludedAuthorIds(meId),
  ]);
  // P0-1: 鍵アカウントだけでなく visibility とブロック/ミュートも見る。
  // どれか一つでも見てはいけない投稿は、詳細・祖先・返信・引用のどこにも出さない。
  const canView = (p: { authorId: string; author?: { isPrivate?: boolean | null } | null; visibility?: string | null }) =>
    canViewPrivateContent({
      meId,
      isAdmin,
      authorId: p.authorId,
      authorPrivate: p.author?.isPrivate,
      allowedAuthorIds,
    }) &&
    canViewPost({
      meId,
      isAdmin,
      authorId: p.authorId,
      visibility: p.visibility,
      followingIds: allowedAuthorIds,
      closeFriendOwnerIds,
    }) &&
    !excludedAuthorIds.has(p.authorId);

  const replyInclude = {
    author: { select: authorSelect },
    _count: { select: { reposts: true, replies: true, quotedBy: true } },
    // P0-9: reactions は全件取らず、後で applyReactionSummaries で集計する
    reposts: meId ? { where: { userId: meId }, select: { id: true } } : false,
    quotePost: {
      select: {
        id: true,
        content: true,
        images: true,
        imageUrl: true,
        createdAt: true,
        authorId: true,
        isAnnouncement: true,
        visibility: true,
        // 2026-11-19 03:41 連続スイープ D3: 引用先のセンシティブ判定に使う。
        isSensitive: true,
        // 2026-11-21: ゴミ箱の引用先を shape で null にするため。
        deletedAt: true,
        author: { select: authorSelect },
        // 2026-11-23 1141 #13: 引用枠に投票を出すため引用先の投票も取る
        // (結果表示のみのため votes は取らない)。
        poll: {
          include: {
            options: { include: { _count: { select: { votes: true } } } },
            votes: false,
          },
        },
      },
    },
    // 2026-11-17 19:41 連続スイープ #1: 詳細 GET にも投票を含める (フィードと同じ形)。
    // 祖先・返信は replyInclude 経由で同じ include を使う。
    poll: {
      include: {
        options: { include: { _count: { select: { votes: true } } } },
        votes: meId ? { where: { userId: meId }, select: { optionId: true, userId: true } } : false,
      },
    },
  } as const;

  const post = await prisma.post.findUnique({
    where: { id: params.id },
    include: {
      author: { select: authorSelect },
      parent: { select: { id: true, author: { select: authorSelect } } },
      _count: { select: { reposts: true, replies: true, quotedBy: true } },
      // P0-9: reactions は全件取らず、後で applyReactionSummaries で集計する
      reposts: meId ? { where: { userId: meId }, select: { id: true } } : false,
      quotePost: {
        select: {
          id: true,
          content: true,
          images: true,
          imageUrl: true,
          createdAt: true,
          authorId: true,
          isAnnouncement: true,
          visibility: true,
          // 2026-11-19 03:41 連続スイープ D3: 引用先のセンシティブ判定に使う。
          isSensitive: true,
          // 2026-11-21: ゴミ箱の引用先を shape で null にするため。
          deletedAt: true,
          author: { select: authorSelect },
          // 2026-11-23 1141 #13: 引用枠に投票を出すため引用先の投票も取る
          // (結果表示のみのため votes は取らない)。
          poll: {
            include: {
              options: { include: { _count: { select: { votes: true } } } },
              votes: false,
            },
          },
        },
      },
      // 2026-11-17 19:41 連続スイープ #1: メイン投稿にも投票を含める。
      poll: {
        include: {
          options: { include: { _count: { select: { votes: true } } } },
          votes: meId ? { where: { userId: meId }, select: { optionId: true, userId: true } } : false,
        },
      },
    },
  });
  if (!post) return NextResponse.json({ error: "見つかりません" }, { status: 404 });

  if (!canView(post)) {
    // 鍵アカウントと visibility 限定の区別を付けない（存在の推測を防ぐため文言は統一）
    return NextResponse.json({ error: "この投稿は表示できません" }, { status: 403 });
  }

  // 2026-11-21 B8 #6: ?repliesParentId=<ID> は、その親の子返信だけを
  // 50件ずつ返す追加読み込み用（深い階層の101件目以降を読む手段）。
  // 子返信の追加読み込みでは閲覧数を数えない（「もっと見る」のたびに
  // +1 されるのを防ぐ）。
  const replyParams = new URL(req.url).searchParams;
  const repliesParentId = (replyParams.get("repliesParentId") || "").trim();
  const isChildFetch = repliesParentId.length > 0;

  // P1-13: 閲覧数。2026-12-08 連続スイープ 0141 #5: GET での加算はやめた
  // (GET はミドルウェアの Origin チェック対象外のため、他サイトからの
  // トップレベル遷移で閲覧数を水増しできた)。加算は POST /api/posts/[id]/view
  // が行う。詳細ページは表示後にその POST を呼ぶ。同一閲覧者・同一日の
  // 重複排除 (shouldCountView) と自分の投稿を数えない扱いは POST 側と同じ。

  // 祖先スレッド(この投稿が返信している元投稿を、遡れるところまで遡って取得)
  // タイムライン上で「何に対する返信か」がひと目で分かるよう、本文付きで返す。
  const ancestors: any[] = [];
  // 2026-11-29 日次 #21: 祖先が 12 段で打ち切られたかどうか。
  let ancestorsTruncated = false;
  // 2026-12-07 日次 #11: 削除済みの祖先 (Prisma 拡張で取得から除外される)
  // でチェーンが途切れたかどうか。!anc は削除以外では起きない (parentId
  // が指す投稿が存在しないのはソフトデリート済みのため)。canView で止まる
  // 場合は見られない投稿への返信のため、ここでは立てない。
  let ancestorsGap = false;
  // 子返信の追加読み込みでは祖先は不要（クライアントは既に持っている）。
  if (!isChildFetch) {
    let cursorParentId: string | null | undefined = post.parentId;
    let guard = 0;
    while (cursorParentId && guard < MAX_DEPTH) {
      const anc = await prisma.post.findUnique({
        where: { id: cursorParentId },
        include: replyInclude,
      });
      if (!anc) {
        // 2026-12-07 日次 #11: 削除済みの祖先で途切れた。ancestorsGap を
        // 立て、詳細ページで注記を出す (黙って途切れさせない)。
        ancestorsGap = true;
        break;
      }
      // 見られない祖先が現れたら、そこでチェーンを止める
      // （その先の投稿は見られない投稿への返信のため）
      if (!canView(anc)) break;
      ancestors.unshift(anc);
      cursorParentId = anc.parentId;
      guard += 1;
    }
    // 12 段まで遡ってもまだ親が残っているときは、上が切れたことになる。
    ancestorsTruncated = guard >= MAX_DEPTH && !!cursorParentId;
  }

  // 返信ツリーの BFS。バズ投稿で全返信を一度に取得しないよう、階層ごとに
  // 上限 (100件・古い順) を付ける。1 段目 (直接の返信) はカーソルで
  // ページングできる (?repliesCursor=<ISO>&repliesCursorId=<id>、50件ずつ
  // 古い順)。既定の呼び出し (カーソル無し) は従来どおり全ツリー (上限付き)
  // を replies に返すため、詳細ページはそのまま動く。次ページ用の
  // カーソル (repliesNextCursor) は `ISO|id` 形式で返す。
  const REPLY_LEVEL_TAKE = 100;
  const REPLY_PAGE_TAKE = 50;
  const cursorRaw = (replyParams.get("repliesCursor") || "").trim();
  const cursorIdRaw = (replyParams.get("repliesCursorId") || "").trim();
  const cursorDate = cursorRaw ? new Date(cursorRaw) : null;
  const hasCursor = !!cursorDate && !Number.isNaN(cursorDate.getTime());
  let replyCursorWhere: Record<string, any> = {};
  if (hasCursor && cursorDate) {
    replyCursorWhere = cursorIdRaw
      ? { OR: [{ createdAt: { gt: cursorDate } }, { createdAt: cursorDate, id: { gt: cursorIdRaw } }] }
      : { createdAt: { gt: cursorDate } };
  }
  // 子返信の追加読み込みは常に 50 件ずつ（カーソル無しの初回も）。
  const firstLevelTake = hasCursor || isChildFetch ? REPLY_PAGE_TAKE : REPLY_LEVEL_TAKE;

  const allReplies: any[] = [];
  let parentIds = isChildFetch ? [repliesParentId] : [params.id];
  let firstLevelFetched: any[] = [];
  let repliesHasMore = false;
  // 2026-11-21 B8 #6: 上限に達した階層の親ごとの取得件数を記録する。
  // 後で groupBy と突き合わせて「子が上限超で頭打ちの親」を出す。
  const levelStats: { parentIds: string[]; fetchedByParent: Map<string, number>; take: number }[] = [];
  for (let depth = 0; depth < MAX_DEPTH && parentIds.length > 0; depth += 1) {
    const take = depth === 0 ? firstLevelTake : REPLY_LEVEL_TAKE;
    const level = await prisma.post.findMany({
      where:
        depth === 0
          ? { parentId: { in: parentIds }, ...replyCursorWhere }
          : { parentId: { in: parentIds } },
      // 2026-11-21 最終レビュー: カーソルは (createdAt, id) の複合のため
      // 並び順も同じ複合キーにする。createdAt だけだと同ミリ秒の行の順序が
      // 不定になり、2ページ目以降で重複・欠落が出る (createMany の一括作成時)。
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      // 2026-11-28 0341 #18: 0階層だけ take+1 で取得して hasMore を決める
      // (ちょうど take 件で「もっと見る」が空振りするのを防ぐ)。余りは表示前に切る。
      take: depth === 0 ? take + 1 : take,
      include: replyInclude,
    });
    if (level.length === 0) break;
    if (depth === 0) {
      repliesHasMore = level.length > firstLevelTake;
      if (level.length > firstLevelTake) level.pop();
      firstLevelFetched = level;
    }
    const fetchedByParent = new Map<string, number>();
    for (const row of level) fetchedByParent.set(row.parentId, (fetchedByParent.get(row.parentId) || 0) + 1);
    levelStats.push({ parentIds: [...parentIds], fetchedByParent, take });
    const visibleLevel = level.filter((r) => canView(r));
    allReplies.push(...visibleLevel);
    // 2026-11-20 11:41 #7: 次階層の親集合はフィルタ前の全件にする。
    // 可視でない返信の下に付いた可視の孫返信まで落としてしまうため。
    // 表示だけ canView で絞る（allReplies には可視のものだけ入る）。
    // 2026-12-08 1141 #1: 削除済み返信の子孫も取得する。上の level は
    // Prisma 拡張で deletedAt: null が付いた取得結果だけのため、途中の
    // 返信が削除されるとその下の枝全体が詳細ページから消えていた。削除済み
    // 返信自体は表示しないが、その id は親集合に入れて子だけ拾う。
    // where に deletedAt を明示すると拡張の自動条件は付かない (prisma.ts)。
    const deletedChildIds = await prisma.post
      .findMany({
        where: { parentId: { in: parentIds }, deletedAt: { not: null } },
        select: { id: true },
        take: REPLY_LEVEL_TAKE,
      })
      .catch(() => [] as { id: string }[]);
    parentIds = [...level.map((p) => p.id), ...deletedChildIds.map((p) => p.id)];
  }
  allReplies.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());

  // 2026-11-21 B8 #6/#7: 上限に達した階層だけ、親ごとの総子件数を数えて
  // 頭打ちの親を出す（groupBy は1階層1クエリ。頭打ちしていない階層は
  // 全件取得できているため数える必要はない）。
  const cappedParentIds = new Set<string>();
  for (const stat of levelStats) {
    const fetchedTotal = Array.from(stat.fetchedByParent.values()).reduce((a, b) => a + b, 0);
    if (fetchedTotal < stat.take) continue;
    const totals = await prisma.post.groupBy({
      by: ["parentId"],
      where: { parentId: { in: stat.parentIds } },
      _count: { _all: true },
    }).catch(() => [] as { parentId: string | null; _count: { _all: number } }[]);
    for (const t of totals) {
      if (!t.parentId) continue;
      if ((t._count?._all ?? 0) > (stat.fetchedByParent.get(t.parentId) || 0)) cappedParentIds.add(t.parentId);
    }
  }
  const cappedReplyIds = Array.from(cappedParentIds);

  // 次ページ用のカーソルは、取得した直接の返信のうち最後の1件から作る
  // (見えない返信が混ざっていても位置がずれないよう、フィルタ前の行を使う)。
  const repliesNextCursor =
    repliesHasMore && firstLevelFetched.length > 0
      ? `${new Date(firstLevelFetched[firstLevelFetched.length - 1].createdAt).toISOString()}|${firstLevelFetched[firstLevelFetched.length - 1].id}`
      : null;

  // P0-9: リアクションは集計（件数＋自分のリアクション）のみにする。
  // ブックマークもこのページの投稿分だけ取得する（全件取得しない）。
  await applyReactionSummaries([post, ...ancestors, ...allReplies], meId);
  const detailIds = [post.id, ...ancestors.map((a) => a.id), ...allReplies.map((r) => r.id)];
  const bookmarkedIds = meId
    ? new Set(
        (
          await prisma.bookmark.findMany({
            where: { userId: meId, postId: { in: detailIds } },
            select: { postId: true },
          })
        ).map((b) => b.postId)
      )
    : new Set<string>();

  const shape = (p: any) => ({
    ...p,
    // 集計済み reactions は {emoji, count, reacted}。旧形式のフォールバックも残す。
    liked: (p.reactions || []).some((r: any) => r.emoji === "❤️" && (r.reacted ?? r.userId === meId)),
    reposted: (p.reposts && p.reposts.length > 0) || false,
    bookmarked: bookmarkedIds.has(p.id),
    // 2026-11-21: ゴミ箱の引用先は表示しない (引用元の本文が漏れるため)。
    // 2026-11-23 1141 #13: 引用先の投票も PollShape に整形する。
    // 2026-11-23 日次 #17: 見られない引用先は quoteHidden を立てる。
    quotePost: p.quotePost && canView(p.quotePost) && !p.quotePost.deletedAt
      ? { ...p.quotePost, poll: p.quotePost.poll ? shapePoll(p.quotePost.poll, meId) : null }
      : null,
    quoteHidden: !!p.quotePostId && !(p.quotePost && canView(p.quotePost) && !p.quotePost.deletedAt),
    // 2026-11-17 19:41 連続スイープ #1: 投票も整形して返す (フィードの shape と同じ)。
    poll: (p as any).poll ? shapePoll((p as any).poll, meId) : null,
  });

  // 2026-11-21 B8 #6: 子返信の追加読み込みでは、親（repliesParentId）の
  // 作者も replyToUsername 解決用に入れる（親自体は allReplies に無いため）。
  let childParent: any = null;
  if (isChildFetch) {
    childParent = await prisma.post.findUnique({
      where: { id: repliesParentId },
      select: { id: true, author: { select: authorSelect } },
    }).catch(() => null);
  }
  const byId = new Map<string, any>([
    [post.id, post],
    ...(childParent ? [[childParent.id, childParent] as const] : []),
    ...allReplies.map((r) => [r.id, r] as const),
  ]);
  // 2026-11-21 B8 #7: 返信カードの _count.replies は不可視の返信も数えるため、
  // 可視の子返信数に置き換える。頭打ちの親（子が上限超で全件が分からない
  // もの）は元の件数のままにする（19:41 #3 と同じ扱い）。
  // 2026-12-06 日次 #20: カーソル付きの追加ページ (loadMoreReplies／
  // 子返信の追加読み込み) で来た返信も同じく置き換える。従来は先頭ページ
  // だけ置き換えていたため、追加分だけ生の件数 (不可視込み) で並んでいた。
  // 追加ページの BFS もそのページの子を上限まで全件取るため、可視件数は
  // 先頭ページと同じ精度で分かる (頭打ちの親は cappedParentIds で除外)。
  const visibleChildCount = new Map<string, number>();
  for (const r of allReplies) {
    if (!r.parentId) continue;
    visibleChildCount.set(r.parentId, (visibleChildCount.get(r.parentId) || 0) + 1);
  }
  const shapedReplies = allReplies.map((r) => {
    const extra: any = {};
    if (r.parentId !== params.id) {
      const parentAuthor = byId.get(r.parentId)?.author;
      if (parentAuthor) extra.replyToUsername = parentAuthor.username;
    }
    const shaped = { ...shape(r), ...extra };
    if (!cappedParentIds.has(r.id)) {
      shaped._count = { ...(r as any)._count, replies: visibleChildCount.get(r.id) ?? 0 };
    }
    return shaped;
  });

  // 2026-11-21 B8 #6: 子返信の追加読み込みは、子返信＋カーソル＋頭打ち親だけ返す。
  if (isChildFetch) {
    return NextResponse.json({ replies: shapedReplies, repliesNextCursor, repliesHasMore, cappedReplyIds });
  }

  // 2026-11-20 11:41 #12: _count.replies は不可視の返信も数えるため、
  // BFS で得た可視のトップレベル返信数に置き換える。カーソル付きの追加ページ
  // 取得時は全件が分からないため元の件数のままにする。
  // 0 件のときは一覧が空になり「まだ返信がありません」表示と一致する。
  // 2026-11-20 19:41 #3: 1段目の取得は REPLY_LEVEL_TAKE (100件) で頭打ちになるため、
  // 直接の返信が101件以上あると可視件数が100で止まる。頭打ちしていない
  // (全件取得できた) ときはフィルタ後の件数が正確。上限に達したときは
  // 生の件数 (_count.replies) にフォールバックする (不可視の返信を含む
  // 可能性があるが、100で止まるよりは真の件数に近い)。
  const firstLevelCapped = firstLevelFetched.length >= REPLY_LEVEL_TAKE;
  const visibleTopLevelReplyCount = hasCursor
    ? null
    : firstLevelCapped
      ? (post as any)._count.replies
      : allReplies.filter((r) => r.parentId === params.id).length;
  const detailPost =
    visibleTopLevelReplyCount === null
      ? shape(post)
      : { ...shape(post), _count: { ...(post as any)._count, replies: visibleTopLevelReplyCount } };
  return NextResponse.json({ ...detailPost, ancestors: ancestors.map(shape), ancestorsTruncated, ancestorsGap, replies: shapedReplies, repliesNextCursor, repliesHasMore, cappedReplyIds });
}

// P1-9: 投稿の編集 (本文・画像・公開範囲)。投稿者本人または管理者のみ。
// 引用・投票は編集対象外 (作成時のまま)。編集履歴はこのフェーズでは持たない
// (editedAt だけを付け、「編集済み」表示に使う)。
export async function PATCH(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const post = await prisma.post.findUnique({
    where: { id: params.id },
    include: { author: { select: authorSelect } },
  });
  if (!post) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  // 削除と同じ権限 (投稿者本人 / 管理者)。他人の投稿は編集できない。
  // 管理者かどうかは DB で再確認する (JWT クレームは降格後も最大 30 日残る)。
  if (post.authorId !== session.user.id && !(await requireAdminSession())) {
    return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  }

  // タイムアウト中は投稿作成と同様に編集もできない (F3 の適用範囲)。
  if (await hasActiveTimeout(session.user.id)) {
    return NextResponse.json({ error: "タイムアウト中は編集できません" }, { status: 403 });
  }

  // 19:41 #2: 編集の連打で編集履歴が増えるのを防ぐ (10回/10分)。
  if (isRateLimited(`post-edit:${session.user.id}`, 10, 10 * 60_000)) {
    return NextResponse.json({ error: "編集が多すぎます。少し待ってください" }, { status: 429 });
  }

  // 2026-11-27 連続スイープ #10: 生 req.json() を parseJsonBody に寄せる (1MB 上限・413)。
  let rawBody: unknown;
  try {
    rawBody = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const parsed = postEditSchema.safeParse(rawBody);
  if (!parsed.success) return NextResponse.json({ error: "入力内容が不正です" }, { status: 400 });
  const body = parsed.data;

  // 2026-11-29 連続スイープ1941 #18: 楽観的ロック。クライアントが
  // expectedEditedAt (編集開始時に API から受け取った editedAt をそのまま)
  // を送った場合だけ、現在の editedAt と比較し、不一致なら 409 を返す。
  // 送られなかった場合 (未指定・空文字) は従来通り上書きする
  // (既存クライアントを壊さない)。
  // 2026-12-06 日次 #10: キーが明示的に null で送られた場合は「今も未編集
  // であること」を期待として扱う。従来は null だとチェック自体が走らず、
  // 未編集投稿を 2 タブで同時編集すると両方通り、後勝ちで先の編集が無言で
  // 消えていた。editedAt が立っていたら 409 を返す。
  // 不正な日付文字列は 400 にする。409 には現在の editedAt も返す
  // (currentEditedAt。クライアントは再読込に使える)。
  // 注意: postEditSchema は expectedEditedAt を知らない (zod が落とす) ため、
  // rawBody から直接読む。validation.ts は他班の所管のため触らない。
  const expectedEditedAtRaw = (rawBody as any)?.expectedEditedAt;
  if (expectedEditedAtRaw === null) {
    if (post.editedAt) {
      return NextResponse.json(
        {
          error: "他の場所で編集されました。最新の内容を確認してから再度編集してください",
          code: "EDIT_CONFLICT",
          currentEditedAt: new Date(post.editedAt).toISOString(),
        },
        { status: 409 }
      );
    }
  } else if (expectedEditedAtRaw !== undefined && expectedEditedAtRaw !== "") {
    const expectedMs = Date.parse(String(expectedEditedAtRaw));
    if (Number.isNaN(expectedMs)) {
      return NextResponse.json({ error: "expectedEditedAt が不正です" }, { status: 400 });
    }
    if (post.editedAt) {
      const currentMs = new Date(post.editedAt).getTime();
      if (currentMs !== expectedMs) {
        return NextResponse.json(
          {
            error: "他の場所で編集されました。最新の内容を確認してから再度編集してください",
            code: "EDIT_CONFLICT",
            currentEditedAt: new Date(post.editedAt).toISOString(),
          },
          { status: 409 }
        );
      }
    }
  }

  // 2026-11-23 0341 #18: 編集経路でもチャットコマンドを展開する
  // (作成経路では展開されるのに編集では生テキストのままだった)。
  // 展開後の 500 字チェックも行う (postEditSchema は展開前の文字数しか見ない)。
  let content = body.content !== undefined ? body.content : post.content;
  if (body.content !== undefined) {
    content = runChatCommand(content) ?? content;
    if (content.length > 500) return NextResponse.json({ error: "本文は500字までです" }, { status: 400 });
  }
  const images = body.images !== undefined ? body.images : post.images;
  // 不正な visibility は public へ丸めず 400 にする (fail-open 防止)。
  if (body.visibility !== undefined && !isValidVisibility(body.visibility)) {
    return NextResponse.json({ error: "公開範囲が不正です" }, { status: 400 });
  }
  let visibility: PostVisibility = body.visibility !== undefined ? normalizeVisibility(body.visibility) : normalizeVisibility(post.visibility);
  // 2026-11-20 19:41 #1: 返信の公開範囲は親投稿以下にクランプする
  // (作成時 src/app/api/posts/route.ts:1164-1170 と同じ比較)。
  // 編集経路で親より広げられる迂回を塞ぐ。指定が無く作成時の値が
  // 既に親より広い (クランプ導入前の投稿) 場合もここで狭める。
  if (post.parentId) {
    const parent = await prisma.post.findUnique({ where: { id: post.parentId }, select: { visibility: true } });
    if (parent) {
      const parentVisibility = normalizeVisibility(parent.visibility);
      const parentIdx = POST_VISIBILITIES.indexOf(parentVisibility);
      const visibilityIdx = POST_VISIBILITIES.indexOf(visibility);
      if (parentIdx >= 0 && visibilityIdx >= 0 && visibilityIdx < parentIdx) {
        visibility = parentVisibility;
      }
    }
  }
  // 11:41 #4: 返信制限・センシティブも編集できる。指定が無ければ作成時のまま。
  const replyPolicy = body.replyPolicy !== undefined ? body.replyPolicy : post.replyPolicy;
  const isSensitive = body.isSensitive !== undefined ? body.isSensitive : post.isSensitive;
  // 本文 + 画像が両方空になる編集は、引用・投票が付いている場合だけ許可する
  // (それらが無い投稿が空になると「何もない投稿」になるため)。
  const hasPoll = await prisma.poll.findUnique({ where: { postId: params.id }, select: { id: true } });
  if (!content.trim() && images.length === 0 && !post.quotePostId && !hasPoll) {
    return NextResponse.json({ error: "内容が空です" }, { status: 400 });
  }
  // 2026-11-20 03:41 #12: 投票付き投稿への画像追加は禁止 (作成時の
  // postCreateSchema refine と同じ)。画像を減らす・同じ画像のままの
  // 編集は弾かない (新規 URL の追加だけを弾く)。
  if (hasPoll && body.images !== undefined && body.images.some((u) => !post.images.includes(u))) {
    return NextResponse.json({ error: "投票付きの投稿に画像を追加できません" }, { status: 400 });
  }
  // 添付メタは images に含まれる URL のものだけ残す (指定が無ければ作成時のまま)。
  const attachmentMeta =
    body.attachmentMeta !== undefined
      ? (body.attachmentMeta || []).filter((m: any) => images.includes(m.url))
      : (post as any).attachmentMeta ?? null;

  // B-46: 編集履歴。内容が変わった場合だけ、編集前の本文・画像を残す。
  const contentChanged = content !== post.content || JSON.stringify(images) !== JSON.stringify(post.images);
  if (contentChanged) {
    await prisma.postEdit.create({
      data: { postId: params.id, content: post.content, images: post.images, editorId: session.user.id },
    }).catch(() => {});
  }

  const updated = await prisma.post.update({
    where: { id: params.id },
    data: {
      content,
      images,
      // 2026-11-20 19:41 #9: images 未指定のときは作成時の imageUrl を維持する。
      // レガシー投稿 (imageUrl のみで images が空) は images[0] || null で
      // imageUrl が消えてしまうため。images を指定した編集では新しい images に従う。
      imageUrl: body.images !== undefined ? (images[0] || null) : (post.imageUrl ?? null),
      visibility,
      replyPolicy,
      isSensitive,
      attachmentMeta,
      // 2026-11-28 0341 #15: 本文または画像が実際に変わったときだけ
      // editedAt を更新する (従来は公開範囲だけの編集でも「編集済み」が付いた。
      // 履歴行も同じ contentChanged で作るため条件は一致する)。
      ...(contentChanged ? { editedAt: new Date() } : {}),
    },
    include: {
      author: { select: authorSelect },
      _count: { select: { reposts: true, replies: true, quotedBy: true } },
      poll: {
        include: {
          options: { include: { _count: { select: { votes: true } } } },
          votes: { where: { userId: session.user.id }, select: { optionId: true, userId: true } },
        },
      },
      // 2026-11-23 1141 #2: 限定→公開の編集で pushPost する投稿にも
      // 作成時と同じ quotePost (投票付き) を含める。従来は include が無く、
      // 他人のタイムラインに引用ブロックなしで届いていた。
      quotePost: {
        select: {
          id: true,
          content: true,
          images: true,
          imageUrl: true,
          createdAt: true,
          authorId: true,
          isAnnouncement: true,
          visibility: true,
          isSensitive: true,
          deletedAt: true,
          author: { select: authorSelect },
          poll: {
            include: {
              options: { include: { _count: { select: { votes: true } } } },
              votes: { where: { userId: session.user.id }, select: { optionId: true, userId: true } },
            },
          },
        },
      },
    },
  });

  // 本文が変わったら PostMention 行を作り直す (作成時と同じ抽出ロジック)。
  // これがないと編集でメンションを追加/削除しても「メンション限定」の返信
  // 判定 (POST /api/posts の replyPolicy チェック) が古い行のままになり、
  // クライアントの表示とサーバーの 403 が食い違う。通知は作成時のみで、
  // 編集では送らない (再通知を防ぐ)。
  if (contentChanged) {
    await prisma.postMention.deleteMany({ where: { postId: params.id } });
    const mentionedUsernames = extractMentions(content, { specialMentionsEnabled: true });
    if (mentionedUsernames.length > 0) {
      const mentionedUsers = await prisma.user.findMany({
        where: { username: { in: mentionedUsernames }, id: { not: post.authorId } },
        select: { id: true },
      });
      if (mentionedUsers.length > 0) {
        await prisma.postMention.createMany({
          data: mentionedUsers.map((u) => ({ postId: params.id, userId: u.id })),
          skipDuplicates: true,
        });
      }
    }
  }

  // クライアントは編集後に一覧を再取得する前提。ここでは更新後の投稿をそのまま返す
  // (quotePost / bookmarked は含まない。再取得側の shape で補う)。
  const responsePost = {
    ...updated,
    // 2026-11-23 1141 #2/#13: 引用先の投票も PollShape に整形する。
    quotePost: (updated as any).quotePost
      ? { ...(updated as any).quotePost, poll: (updated as any).quotePost.poll ? shapePoll((updated as any).quotePost.poll, session.user.id) : null }
      : null,
    poll: updated.poll ? shapePoll(updated.poll, session.user.id) : null,
  };
  // 2026-12-07 blitz 1941 #1: responsePost に reactions が無く、限定→公開へ
  // 広げた配信が likeCount 0 の行になっていた (PostCard は reactions が
  // 非配列だと [] 扱い)。集計済み reactions を含め、liked も整える。
  // 配信 (pushPost / pushPostToUsers) と PATCH 応答の両方で使われる。
  await applyReactionSummaries([responsePost], session.user.id);
  // 2026-12-08 0341 #2: 編集の更新配信 (post:updated) には生の _count.replies を
  // 載せない。受信者ごとの可視件数は配信側では分からず、フィードの可視件数が
  // 生件数に跳ね上がっていた。replies を省くとホームの onUpdated が手元の
  // 可視件数を残す。返信削除時の親件数更新は _count.replies 付きの
  // pushPostUpdated を送るため、そちらは従来通り届く。限定→公開の新規配信
  // (pushPost) は初見の受信者向けのため responsePost のままにする。
  const updatedBroadcast = { ...responsePost, _count: { ...((responsePost as any)._count || {}) } };
  delete (updatedBroadcast as any)._count.replies;
  (responsePost as any).liked = ((responsePost as any).reactions || []).some(
    (r: any) => r.emoji === "❤️" && (r.reacted ?? r.userId === session.user.id)
  );
  // 19:41 #1: 編集を他のユーザーのタイムラインへ即時反映する。
  // 限定投稿 (フォロワー限定・親しい友達・自分だけ) は pushPostUpdated 側で
  // 弾く (公開トップレベル投稿のみ配信。作成時と同じ条件)。
  // 2026-11-17 11:41 #1: 可視性の変更は配信条件も変わるため分岐する。
  // 公開→限定: 他人の一覧に残った公開版を外す (削除相当のイベント)。
  // 限定→公開: 新規投稿として配信する (持っていない人の一覧にピルで出す)
  //   + 既に持っている人向けに更新も送る (一覧の内容を最新化する)。
  // 2026-12-04 連続スイープ 1141 #6: 公開範囲の順序は POST_VISIBILITIES
  // (public > followers > close > self)。狭める方向では常に
  // pushPostVisibilityNarrowed を送り (従来は public→非公開だけ)、
  // 広げる方向では新たに見られるようになった層へ個別配信する
  // (従来は非公開→public だけ)。受信側は narrowed を受けて scope=ids で
  // 再取得し、まだ見られる行は残すため、close→followers のような
  // 一部が狭まる広げ方でも narrowed を併せて送ってよい。
  const oldRank = POST_VISIBILITIES.indexOf(post.visibility as PostVisibility);
  const newRank = POST_VISIBILITIES.indexOf(visibility);
  if (newRank > oldRank) {
    await pushPostVisibilityNarrowed(params.id, session.user.id, visibility);
  } else if (newRank < oldRank) {
    if (visibility === "public") {
      pushPost(responsePost);
      await pushPostUpdated(updatedBroadcast);
    } else {
      // 返信の広げはホーム配信の対象外 (作成時と同じく送らない) が、
      // narrowed は送る (詳細ページも購読しており、見られなくなった人の行を外すため)。
      await pushPostVisibilityNarrowed(params.id, session.user.id, visibility);
      if (!responsePost.parentId) {
        if (visibility === "followers") {
          const targets = await prisma.follow
            .findMany({ where: { followingId: session.user.id }, select: { followerId: true } })
            .catch(() => [] as { followerId: string }[]);
          await pushPostToUsers(responsePost, targets.map((t) => t.followerId));
        } else if (visibility === "close") {
          const targets = await prisma.closeFriend
            .findMany({ where: { ownerId: session.user.id }, select: { targetId: true } })
            .catch(() => [] as { targetId: string }[]);
          await pushPostToUsers(responsePost, targets.map((t) => t.targetId));
        }
      }
    }
  } else {
    await pushPostUpdated(updatedBroadcast);
  }
  return NextResponse.json(responsePost);
}

// 2026-11-21: 削除はゴミ箱行き (ソフトデリート)。
// 投稿そのものは残し deletedAt を付ける。30日以内なら復元できる
// (POST /api/posts/[id]/restore)。30日経つと完全削除される。
// ゴミ箱の投稿は src/lib/prisma.ts の拡張により、deletedAt を明示しない
// 全ての Post 取得から見えなくなる (フィード・プロフィール・検索・詳細・
// OGP・引用・リポスト・通知)。完全削除は DELETE /api/posts/[id]/permanent。
export async function DELETE(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const post = await prisma.post.findUnique({ where: { id: params.id } });
  if (!post) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  // 管理者かどうかは DB で再確認する (JWT クレームは降格後も最大 30 日残る)。
  if (post.authorId !== session.user.id && !(await requireAdminSession())) {
    return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  }
  await prisma.post.update({ where: { id: params.id }, data: { deletedAt: new Date() } });
  // ゴミ箱に入った投稿に紐づく通知(いいね/リアクション/リポスト/メンションなど)も消す
  // (復元しても通知は戻らない。投稿自体は完全に復元される)。
  await prisma.notification.deleteMany({ where: { entityId: params.id } });
  // 返信通知のグループ状態も一緒に消す (通知一覧に本文プレビューが残らないように)。
  await prisma.postReplyNotifState.deleteMany({ where: { postId: params.id } });
  // 2026-11-22 1541 #3: 削除した投稿が返信なら、親投稿の返信グループの
  // 件数も 1 減らす。従来は減らず、返信件数・バッジが永久に膨らんだ。
  // 0 件になったグループ行は消す (復元しても通知は戻らない仕様のため、
  // 復元時に戻さない)。
  if (post.parentId) {
    const parent = await prisma.post.findUnique({ where: { id: post.parentId }, select: { authorId: true } });
    if (parent) {
      await prisma.postReplyNotifState.updateMany({
        where: { userId: parent.authorId, postId: post.parentId, count: { gt: 0 } },
        data: { count: { decrement: 1 } },
      });
      await prisma.postReplyNotifState.deleteMany({
        where: { userId: parent.authorId, postId: post.parentId, count: { lte: 0 } },
      });
    }
  }
  // 19:41 #1: 削除を他のユーザーのタイムラインへ即時反映する。
  await pushPostDeleted(params.id);
  // 2026-11-29 連続スイープ1941 #5: 削除した投稿が返信・引用なら、親／引用先へ
  // 最新の件数を配信する (repost/route.ts:65 と同じ pushPostCounts パターン)。
  // post.count は Prisma 拡張が deletedAt:null を足すため、削除した分だけ減る
  // (作成時の posts/route.ts:2080-2092 と同じ数え方)。
  // 引用件数は PostCard の post:counts 購読 (setQuoteCount) が拾う。
  // 返信件数は PostCard が post._count.replies を prop から直接描くため
  // post:counts では届かず、親投稿を post:updated としても送り、ホームの
  // onUpdated のマージで _count.replies を更新する (詳細ページも onUpdated で
  // mutate する)。_count 自体はソフト削除済みも数えるため、返信数・引用数は
  // post.count で数え直して上書きする。pushPostUpdated は公開トップレベル投稿
  // だけ配信するため、限定・ネストした親の返信件数はこの経路では届かず、
  // 次回取得で直る。配信の失敗は削除自体を失敗させない (try/catch)。
  if (post.parentId || post.quotePostId) {
    try {
      const countTargets = [...new Set([post.parentId, post.quotePostId].filter((v): v is string => !!v))];
      const countsById = new Map<string, { likes: number; reposts: number; quotes: number }>();
      for (const targetId of countTargets) {
        const [likes, reposts, quotes] = await Promise.all([
          prisma.postReaction.count({ where: { postId: targetId, emoji: "❤️" } }),
          prisma.repost.count({ where: { postId: targetId } }),
          prisma.post.count({ where: { quotePostId: targetId } }),
        ]);
        countsById.set(targetId, { likes, reposts, quotes });
        pushPostCounts(targetId, likes, reposts, quotes);
      }
      if (post.parentId) {
        const liveReplies = await prisma.post.count({ where: { parentId: post.parentId } });
        const parentRow = await prisma.post.findUnique({
          where: { id: post.parentId },
          include: {
            author: { select: authorSelect },
            _count: { select: { reposts: true, replies: true, quotedBy: true } },
          },
        });
        if (parentRow) {
          const parentCounts = countsById.get(post.parentId);
          await pushPostUpdated({
            ...parentRow,
            _count: {
              ...parentRow._count,
              replies: liveReplies,
              quotedBy: parentCounts ? parentCounts.quotes : parentRow._count.quotedBy,
            },
          });
        }
      }
    } catch (err) {
      console.error("[post.delete parent counts] failed", err);
    }
  }
  return NextResponse.json({ ok: true, trashed: true });
}
