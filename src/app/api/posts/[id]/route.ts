import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canViewPost, getCloseFriendOwnerIds, getFollowingIds, normalizeVisibility, isValidVisibility, POST_VISIBILITIES, type PostVisibility } from "@/lib/visibility";
import { canInteractWithPost, getExcludedAuthorIds } from "@/lib/postAccess";
import { applyReactionSummaries } from "@/lib/reactionSummary";
import { postEditSchema } from "@/lib/validation";
import { hasActiveTimeout } from "@/lib/timeout";
import { shapePoll } from "@/lib/pollTypes";
import { isRateLimited } from "@/lib/rateLimit";
import { getClientIp } from "@/lib/clientIp";
import { notifyNotificationsRemoved, postAudienceUserIds, pushPost, pushPostCounts, pushPostDeleted, pushPostUpdated, pushPostToUsers, pushPostUpdatedToUsers, pushPostVisibilityNarrowed } from "@/lib/realtimeNotify";
import { requireAdminSession } from "@/lib/requireAdmin";
import { extractMentions } from "@/lib/mentions";
import { runChatCommand } from "@/lib/chatCommands";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import { decrementPostReplyNotifOnReplyDelete } from "@/lib/postReplyNotif";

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
  // 2026-12-13: 祖先・返信 BFS を含む重い GET に 30回/分を付ける
  // (フィード GET と同じく未認証は IP 単位)。
  if (isRateLimited(`post-detail:${meId ?? `ip:${getClientIp(req.headers)}`}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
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
        // 2026-11-23 1141 #13: 引用枠に投票を出すため引用先の投票も取る。
        // 2026-12-14 連続スイープ 1941 #24: 自分の票だけ含める
        // (通常フィード・リスト TL と同じ。votes: false だと詳細だけ
        // 引用枠の myVotes が空になり表示が食い違っていた)。
        poll: {
          include: {
            options: { include: { _count: { select: { votes: true } } } },
            votes: meId ? { where: { userId: meId }, select: { optionId: true, userId: true } } : false,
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
      parent: { select: { id: true, authorId: true, visibility: true, deletedAt: true, author: { select: authorSelect } } },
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
          // 2026-11-23 1141 #13: 引用枠に投票を出すため引用先の投票も取る。
          // 2026-12-14 連続スイープ 1941 #24: 自分の票だけ含める
          // (通常フィード・リスト TL と同じ。votes: false だと詳細だけ
          // 引用枠の myVotes が空になり表示が食い違っていた)。
          poll: {
            include: {
              options: { include: { _count: { select: { votes: true } } } },
              votes: meId ? { where: { userId: meId }, select: { optionId: true, userId: true } } : false,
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
  // 2026-12-13 連続スイープ 1941 #29: repliesParentId がこの投稿の
  // スレッド内 (自身・祖先・子孫) であることを検証する。従来は任意の
  // 投稿 ID を指定でき、限定／削除済み親への返信列挙や親作者 username
  // 取得ができた (子自体は canView で絞られていた)。祖先チェーンを
  // 再帰 CTE で辿り、どちら向きでも到達できればスレッド内とする。
  // 削除済みの親 (capped 経由の子取得) も辿れるよう deletedAt は見ない。
  if (isChildFetch && repliesParentId !== params.id) {
    const rows = await prisma.$queryRaw<{ ok: boolean }[]>`
      WITH RECURSIVE up_from_parent AS (
        SELECT id, "parentId", 0 AS depth FROM "Post" WHERE id = ${repliesParentId}
        UNION ALL
        SELECT p.id, p."parentId", u.depth + 1
        FROM "Post" p JOIN up_from_parent u ON p.id = u."parentId"
        WHERE u.depth < 500
      ), up_from_post AS (
        SELECT id, "parentId", 0 AS depth FROM "Post" WHERE id = ${params.id}
        UNION ALL
        SELECT p.id, p."parentId", u.depth + 1
        FROM "Post" p JOIN up_from_post u ON p.id = u."parentId"
        WHERE u.depth < 500
      )
      SELECT (
        EXISTS (SELECT 1 FROM up_from_parent WHERE id = ${params.id})
        OR EXISTS (SELECT 1 FROM up_from_post WHERE id = ${repliesParentId})
      ) AS ok
    `.catch(() => [] as { ok: boolean }[]);
    if (!rows[0]?.ok) {
      return NextResponse.json({ error: "返信が見つかりません" }, { status: 404 });
    }
  }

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
  // が指す投稿が存在しないのはソフトデリート済みのため)。
  // 2026-12-09 連続スイープ 1941 #9: canView で止まる場合も同じく立てる。
  // 従来は立てず、ミュート／ブロックした作者が途中の祖先だとスレッドが
  // 注記なしで途切れていた (削除済みと同じ注記を出す)。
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
      // （その先の投稿は見られない投稿への返信のため）。
      // 2026-12-09 連続スイープ 1941 #9: 削除済みと同じく ancestorsGap を
      // 立て、詳細ページで注記を出す (黙って途切れさせない)。
      if (!canView(anc)) {
        ancestorsGap = true;
        break;
      }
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
  const deletedLevelStats: { parentIds: string[]; fetchedDeletedByParent: Map<string, number> }[] = [];
  // 2026-12-10 連続スイープ 1941 #13: 階層ごとの削除済み子の取得実績。
  // 後で groupBy と突き合わせて「削除済み子が上限超で頭打ちの親」を出す。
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
    // 2026-12-10 連続スイープ 1941 #13: 削除済み子の取得にも level と同じ
    // (createdAt, id) の orderBy を付ける (従来は順序不定で、100 件超のとき
    // どの 100 件が次階層の親集合に入るか決まっていなかった)。
    const deletedChildIds = await prisma.post
      .findMany({
        where: { parentId: { in: parentIds }, deletedAt: { not: null } },
        select: { id: true, parentId: true },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: REPLY_LEVEL_TAKE,
      })
      .catch(() => [] as { id: string; parentId: string | null }[]);
    const fetchedDeletedByParent = new Map<string, number>();
    for (const row of deletedChildIds) {
      if (!row.parentId) continue;
      fetchedDeletedByParent.set(row.parentId, (fetchedDeletedByParent.get(row.parentId) || 0) + 1);
    }
    deletedLevelStats.push({ parentIds: [...parentIds], fetchedDeletedByParent });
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
  // 2026-12-10 連続スイープ 1941 #13: 削除済み子の頭打ちも capped に入れる。
  // 上の levelStats 判定は groupBy が deletedAt: null 付きで数えるため削除済み
  // は見えず、1 階層に削除済み返信が 100 件を超えても capped にならなかった。
  // 削除済みは非削除の合計に混ぜず別途検出する (両方の取得にそれぞれ
  // take: 100 が掛かるため、混ぜると非削除 60 件 + 削除済み 60 件のような
  // 全件取得できている親まで誤って capped にしてしまう)。階層ごとに削除済み
  // の総数を groupBy で数え (where に deletedAt を明示すると拡張の自動条件は
  // 付かない)、実際に取れた件数より多ければその親を capped に入れる。
  // capped の親は「返信をもっと見る」が出て、子取得 (?repliesParentId=) の
  // BFS で削除済み子経由の可視の孫を拾い直せる。
  for (const stat of deletedLevelStats) {
    // 削除済み子が 1 件も取れなかった階層は groupBy 不要 (取れた件数が 0
    // なら削除済み子自体が存在しない。take: 100 で 1 件でもあれば取れる)。
    const fetchedDeletedTotal = Array.from(stat.fetchedDeletedByParent.values()).reduce((a, b) => a + b, 0);
    if (fetchedDeletedTotal === 0) continue;
    const deletedTotals = await prisma.post.groupBy({
      by: ["parentId"],
      where: { parentId: { in: stat.parentIds }, deletedAt: { not: null } },
      _count: { _all: true },
    }).catch(() => [] as { parentId: string | null; _count: { _all: number } }[]);
    for (const d of deletedTotals) {
      if (!d.parentId) continue;
      if ((d._count?._all ?? 0) > (stat.fetchedDeletedByParent.get(d.parentId) || 0)) cappedParentIds.add(d.parentId);
    }
  }
  // 2026-12-10 連続スイープ 0341 #5: BFS が MAX_DEPTH (12) で打ち切られた
  // とき、最終階層の親 (深さ 12 の返信) の子 (深さ 13) は未取得のままに
  // なるが、上の take 頭打ち判定だけでは capped に入らなかった。
  // levelStats が 12 階層分そろっている = 深さで打ち切られた、という条件で、
  // 打ち切り時点の parentIds のうち実際に子を持つものを capped に加える。
  // 子が無い親は入れない (「返信をもっと見る」の空振りを防ぐ)。
  // ?repliesParentId=<親ID> の子取得は親の子を直接返すため深さ制限に
  // かからず、13 段目も「もっと見る」で読み込める。
  // 削除済みの子しかない親も capped に入れる (削除済み返信の下の可視の孫は
  // 子取得の BFS が deletedChildIds 経由で拾うため)。
  if (levelStats.length >= MAX_DEPTH && parentIds.length > 0) {
    const deepTotals = await prisma.post.groupBy({
      by: ["parentId"],
      where: { parentId: { in: parentIds } },
      _count: { _all: true },
    }).catch(() => [] as { parentId: string | null; _count: { _all: number } }[]);
    for (const t of deepTotals) {
      if (!t.parentId) continue;
      if ((t._count?._all ?? 0) > 0) cappedParentIds.add(t.parentId);
    }
    const deepDeletedChildIds = await prisma.post
      .findMany({
        where: { parentId: { in: parentIds }, deletedAt: { not: null } },
        select: { parentId: true },
        take: REPLY_LEVEL_TAKE,
      })
      .catch(() => [] as { parentId: string | null }[]);
    for (const row of deepDeletedChildIds) {
      if (row.parentId) cappedParentIds.add(row.parentId);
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
    // 2026-12-15 連続スイープ 0341 #4: 冪等キーはクライアントへ返さない。
    clientRequestId: undefined,
    // 集計済み reactions は {emoji, count, reacted}。旧形式のフォールバックも残す。
    liked: (p.reactions || []).some((r: any) => r.emoji === "❤️" && (r.reacted ?? r.userId === meId)),
    reposted: (p.reposts && p.reposts.length > 0) || false,
    bookmarked: bookmarkedIds.has(p.id),
    // 親投稿が削除済み・不可視 (鍵アカ/限定/ブロック・ミュート) の
    // ときは parent.author を出さない (replyToUsername を隠す #29 と
    // 同じ。従来は詳細の parent 経由で親作者がそのまま漏れていた)。
    ...("parent" in p
      ? {
          parent:
            p.parent && !p.parent.deletedAt && canView(p.parent)
              ? { id: p.parent.id, author: p.parent.author }
              : null,
        }
      : {}),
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
    // 2026-12-13 連続スイープ 1941 #29: 見られない親 (限定・鍵アカ・
    // ブロック／ミュート) の作者 username を replyToUsername で漏らさない。
    const foundChildParent = await prisma.post.findUnique({
      where: { id: repliesParentId },
      select: { id: true, authorId: true, visibility: true, author: { select: authorSelect } },
    }).catch(() => null);
    if (foundChildParent && canView(foundChildParent)) childParent = foundChildParent;
  }
  const byId = new Map<string, any>([
    [post.id, post],
    ...(childParent ? [[childParent.id, childParent] as const] : []),
    ...allReplies.map((r) => [r.id, r] as const),
  ]);
  // 2026-12-10 連続スイープ 1141 #11: 見えない親 (canView で落ちた返信)
  // の下のネスト返信は allReplies に入るが親が byId に無いため
  // replyToUsername が付かなかった。byId に無い parentId の author 行を
  // 1 回の findMany (username だけの軽量 select) で取って足す。
  // 削除済みの親は Prisma 拡張が自動で除外するため author が取れず、
  // ラベルは付かない (ゴミ箱の作者は通常の取得から見えない設計を維持)。
  const missingParentIds = Array.from(
    new Set(
      allReplies
        .map((r) => r.parentId)
        .filter((pid: any): pid is string => typeof pid === "string" && !!pid && pid !== params.id && !byId.has(pid))
    )
  );
  if (missingParentIds.length > 0) {
    const missingParents = await prisma.post
      .findMany({
        where: { id: { in: missingParentIds } },
        select: { id: true, authorId: true, visibility: true, author: { select: { username: true, isPrivate: true } } },
      })
      .catch(() => [] as { id: string; authorId: string; visibility: string; author: { username: string | null; isPrivate: boolean } | null }[]);
    for (const mp of missingParents) {
      // 2026-12-13 連続スイープ 1941 #29: 見られない親の username は出さない。
      if (mp?.id && mp.author?.username && canView(mp)) byId.set(mp.id, mp);
    }
  }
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
  // 2026-12-11 連続スイープ 1941 #10: 頭打ち判定は repliesHasMore を使う。
  // 従来の `firstLevelFetched.length >= 100` は、ちょうど 100 件のときも
  // true になり、生の _count.replies (ミュート／ブロック／不可視込み) に
  // フォールバックしていた。take+1 取得で溢れたかどうかが真の判定。
  const firstLevelCapped = repliesHasMore;
  const visibleTopLevelReplyCount = hasCursor
    ? null
    : firstLevelCapped
      ? (post as any)._count.replies
      : allReplies.filter((r) => r.parentId === params.id).length;
  const detailPost =
    visibleTopLevelReplyCount === null
      ? shape(post)
      : { ...shape(post), _count: { ...(post as any)._count, replies: visibleTopLevelReplyCount } };
  // 2026-12-13 日次 #10: 返信可否をサーバー判定で返す (投稿作成側
  // posts/route.ts の replyPolicy 判定と同じ)。従来は詳細ページが
  // 「フォロー中のアカウントのみ」を無条件許可して返信欄を開かせ、
  // 送信時に 403 になっていた。
  const replyPolicy = (post as any).replyPolicy || "everyone";
  let canReply = false;
  if (meId) {
    if (post.authorId === meId || replyPolicy === "everyone") {
      canReply = true;
    } else if (replyPolicy === "following") {
      canReply = !!(await prisma.follow.findUnique({
        where: { followerId_followingId: { followerId: post.authorId, followingId: meId } },
        select: { id: true },
      }));
    } else if (replyPolicy === "mentioned") {
      canReply = !!(await prisma.postMention.findUnique({
        where: { postId_userId: { postId: post.id, userId: meId } },
        select: { postId: true },
      }));
    }
  }
  return NextResponse.json({ ...detailPost, canReply, ancestors: ancestors.map(shape), ancestorsTruncated, ancestorsGap, replies: shapedReplies, repliesNextCursor, repliesHasMore, cappedReplyIds });
}

// P1-9: 投稿の編集 (本文・画像・公開範囲)。投稿者本人または管理者のみ。
// 引用・投票は編集対象外 (作成時のまま)。編集履歴はこのフェーズでは持たない
// (editedAt だけを付け、「編集済み」表示に使う)。
export async function PATCH(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-15 連続スイープ 0341 #8: 認証直後・DB照会前に試行回数を制限する。
  // 従来は権限チェック (投稿取得＋管理者再確認) の後にしか制限が無く、
  // 他人の投稿ID連打で毎回 DB 照会が走っていた。編集自体の制限
  // (post-edit 10回/10分) は従来どおり下で別に掛ける。
  if (isRateLimited(`post-edit-attempt:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }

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
  // 2026-12-13 連続スイープ 0341 #19: 上の事前チェックだけでは、チェック後
  // 〜更新までの間に他タブが保存すると両方通っていた (非原子的)。
  // 期待値を保持し、下の updateMany の where に editedAt 条件として入れて
  // 原子的に照合する。undefined = 未指定 (従来通り上書き、既存クライアント
  // 互換)、null = 未編集であること、Date = その版であることを期待する。
  let expectedEditedAt: Date | null | undefined;
  if (expectedEditedAtRaw === null) {
    expectedEditedAt = null;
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
    expectedEditedAt = new Date(expectedMs);
    // 2026-12-13 連続スイープ 0341 #19: editedAt 付きの版を期待しているのに
    // 現在が未編集 (null) の場合も不一致として 409 にする (従来は素通り)。
    if (!post.editedAt || new Date(post.editedAt).getTime() !== expectedMs) {
      return NextResponse.json(
        {
          error: "他の場所で編集されました。最新の内容を確認してから再度編集してください",
          code: "EDIT_CONFLICT",
          currentEditedAt: post.editedAt ? new Date(post.editedAt).toISOString() : null,
        },
        { status: 409 }
      );
    }
  }

  // 2026-12-15 連続スイープ 0341 #1: 版 (version) による競合検出。
  // editedAt は内容変更時しか進まないため、公開範囲・返信制限・
  // センシティブだけを狭めた編集の後に古いタブが旧スナップショットで
  // 保存しても 409 にならず、狭めたはずの公開範囲が無言で戻っていた。
  // version は全項目の変更で進める (下の CAS)。クライアントが
  // expectedVersion を送った場合だけ照合する (未指定の旧クライアントは
  // 従来どおり expectedEditedAt のみ)。409 には現在の版も返す。
  const expectedVersionRaw = (rawBody as any)?.expectedVersion;
  let expectedVersion: number | undefined;
  if (expectedVersionRaw !== undefined && expectedVersionRaw !== null && expectedVersionRaw !== "") {
    const v = Number(expectedVersionRaw);
    if (!Number.isInteger(v) || v < 0) {
      return NextResponse.json({ error: "expectedVersion が不正です" }, { status: 400 });
    }
    expectedVersion = v;
    if ((post as any).version !== v) {
      return NextResponse.json(
        {
          error: "他の場所で編集されました。最新の内容を確認してから再度編集してください",
          code: "EDIT_CONFLICT",
          currentEditedAt: post.editedAt ? new Date(post.editedAt).toISOString() : null,
          currentVersion: (post as any).version ?? 0,
        },
        { status: 409 }
      );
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
    // Post の findUnique は soft-delete 拡張によりゴミ箱入りの行を null にする。
    // 返信の公開範囲を決めるときは親が削除済みでも visibility を読む必要があるため、
    // この一点だけは deletedAt 条件を付けない SQL で親の保存値を確認する。
    const parentRows = await prisma.$queryRaw<{ visibility: string }[]>`
      SELECT "visibility" FROM "Post" WHERE "id" = ${post.parentId} LIMIT 1
    `;
    const parent = parentRows[0] ?? null;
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
  // 2026-12-15 連続スイープ 0341 #5: aiAnswer のみ・imageUrl のみの投稿
  // (作成経路はどちらも内容として認める) は、公開範囲だけの編集でも
  // 「内容が空です」で 400 になっていた。空判定に両方を含める。
  // imageUrl は images 指定時には新しい images に従う (下の CAS と同じ)。
  const effectiveImageUrl = body.images !== undefined ? (images[0] || null) : (post.imageUrl ?? null);
  if (!content.trim() && images.length === 0 && !effectiveImageUrl && !(post as any).aiAnswer?.trim() && !post.quotePostId && !hasPoll) {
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

  // 2026-12-13 日次 #29: alt だけの編集も内容変更として扱う
  // (従来は attachmentMeta の差分を見ておらず editedAt が進まなかった)。
  const contentChanged =
    content !== post.content ||
    JSON.stringify(images) !== JSON.stringify(post.images) ||
    JSON.stringify(attachmentMeta ?? []) !== JSON.stringify((post as any).attachmentMeta ?? []);
  // 2026-12-15 連続スイープ 0341 #1: 公開範囲・返信制限・センシティブ
  // だけの変更も「版が進む変更」とする (editedAt・履歴は従来どおり
  // contentChanged のときだけ)。何も変わっていない保存では進めない
  // (同じ内容の再保存で他タブを無駄に 409 にしない)。
  const anyChanged =
    contentChanged ||
    visibility !== normalizeVisibility(post.visibility) ||
    replyPolicy !== post.replyPolicy ||
    isSensitive !== post.isSensitive;

  // 2026-12-13 連続スイープ 0341 #19: editedAt は前回より必ず進める。
  // 同一ミリ秒で連続編集されると editedAt が変わらず、後続の CAS が
  // 古い版のまま通ってしまうため。
  const nextEditedAt = (() => {
    const now = new Date();
    const prevMs = post.editedAt ? new Date(post.editedAt).getTime() : 0;
    return now.getTime() > prevMs ? now : new Date(prevMs + 1);
  })();

  // 2026-12-13 連続スイープ 0341 #19: update は id だけだったため、
  // 事前チェック後に他タブが保存しても上書きしていた。editedAt 条件付き
  // updateMany (CAS) にし、0件なら競合として 409 を返す。deletedAt: null も
  // 条件に入れ、編集中にゴミ箱へ入った投稿を更新・配信しない。
  const cas = await prisma.post.updateMany({
    where: {
      id: params.id,
      deletedAt: null,
      ...(expectedEditedAt !== undefined ? { editedAt: expectedEditedAt } : {}),
      // 2026-12-15 連続スイープ 0341 #1: 版も原子的に照合する。
      ...(expectedVersion !== undefined ? { version: expectedVersion } : {}),
    },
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
      ...(contentChanged ? { editedAt: nextEditedAt } : {}),
      // 2026-12-15 連続スイープ 0341 #1: 全項目の変更で版を進める。
      ...(anyChanged ? { version: { increment: 1 } } : {}),
      // 2026-12-12 連続スイープ 1941 #22: 本文が変わったら言語判定も捨てる
      // (次回翻訳時に再判定される。古い判定のままだと翻訳ボタンの出し分けがずれる)。
      ...(content !== post.content ? { detectedLang: null } : {}),
    },
  });
  if (cas.count === 0) {
    // 0件は「編集中に他所で編集された」か「ゴミ箱へ入った/消えた」のどちらか。
    const current = await prisma.post.findFirst({
      where: { id: params.id },
      select: { editedAt: true, version: true },
    });
    if (!current) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
    return NextResponse.json(
      {
        error: "他の場所で編集されました。最新の内容を確認してから再度編集してください",
        code: "EDIT_CONFLICT",
        currentEditedAt: current.editedAt ? new Date(current.editedAt).toISOString() : null,
        currentVersion: current.version ?? 0,
      },
      { status: 409 }
    );
  }
  // B-46: 編集履歴。内容が変わった場合だけ、編集前の本文・画像を残す。
  // 2026-12-13 連続スイープ 0341 #19: CAS 成功後に作る (409 のときに
  // 余分な履歴行を残さない)。CAS が通った時点で editedAt の版は期待通り
  // なので、post.content / post.images は編集前の内容として正しい。
  if (contentChanged) {
    await prisma.postEdit.create({
      data: { postId: params.id, content: post.content, images: post.images, editorId: session.user.id },
    }).catch(() => {});
  }
  // updateMany は include を返せないため、更新後の行を取り直す。
  // deletedAt: null を明示し、直後にゴミ箱へ入っていたら配信せず 404 にする。
  // 2026-12-15 連続スイープ 0341 #4: 取り直しの失敗でも編集は保存済み。
  // 500 を返すと再送が版競合 409 になるため、失敗時は編集前の行に
  // 新しい値を重ねた応答で成功させる (poll / quotePost は次回取得で補う)。
  let refetchFailed = false;
  let updated: any = await prisma.post.findFirst({
    where: { id: params.id, deletedAt: null },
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
  }).catch((err) => {
    console.error("[post.edit refetch] failed; edit itself is saved", err);
    refetchFailed = true;
    return null;
  });
  // 直後にゴミ箱へ入った場合 (refetchFailed でない null) は従来どおり
  // 配信せず 404。取り直し自体の失敗のときだけ合成応答で成功させる。
  if (!updated && refetchFailed) {
    updated = {
    ...post,
    content,
    images,
    imageUrl: effectiveImageUrl,
    visibility,
    replyPolicy,
    isSensitive,
    attachmentMeta,
    editedAt: contentChanged ? nextEditedAt : post.editedAt,
    version: ((post as any).version ?? 0) + (anyChanged ? 1 : 0),
    _count: { reposts: 0, replies: 0, quotedBy: 0 },
      poll: null,
      quotePost: null,
    };
  }
  if (!updated) return NextResponse.json({ error: "見つかりません" }, { status: 404 });

  // 2026-12-10 連続スイープ 1541 #9: 本文が変わったら、投稿に紐づく通知行
  // (いいね/リアクション/リポスト/メンション/購読) の preview も新しい文面に
  // 書き換える (作成時と同じ slice(0, 140))。preview が null の行 (可視性
  // ゲートで本文を付けなかった受信者) は触らない。comment 行は DB に作られ
  // ない (PostReplyNotifState に一本化) ため対象外。失敗しても編集自体は
  // 成功させる。
  if (contentChanged) {
    // 2026-12-13 連続スイープ 1541 #3: 公開範囲を狭める編集でも新本文を
    // 全受信者の preview に書いていた (announcement は全ユーザー宛)。
    // 閲覧可能な層 (public は全員、限定は postAudienceUserIds＋管理者) の
    // 行だけ新文面にし、それ以外は preview を null 化する。visibility だけ
    // 狭める編集 (本文不変) でも同じ処理が要るため下の分岐で扱う。
    const previewTypes = ["like", "reaction", "repost", "mention", "post", "announcement"];
    if (visibility === "public" && !post.author?.isPrivate) {
      await prisma.notification
        .updateMany({
          where: { entityId: params.id, type: { in: previewTypes }, preview: { not: null } },
          data: { preview: content ? content.slice(0, 140) : null },
        })
        .catch(() => {});
    } else {
      const audience = visibility === "public"
        ? (await prisma.follow.findMany({ where: { followingId: post.authorId }, select: { followerId: true } }).catch(() => [] as { followerId: string }[])).map((f) => f.followerId)
        : await postAudienceUserIds(post.authorId, visibility).catch(() => [post.authorId]);
      const admins = await prisma.user.findMany({ where: { isAdmin: true }, select: { id: true } }).catch(() => [] as { id: string }[]);
      const viewableIds = Array.from(new Set([...audience, post.authorId, ...admins.map((a) => a.id)]));
      await Promise.all([
        prisma.notification.updateMany({
          where: { entityId: params.id, type: { in: previewTypes }, preview: { not: null }, recipientId: { in: viewableIds } },
          data: { preview: content ? content.slice(0, 140) : null },
        }).catch(() => {}),
        prisma.notification.updateMany({
          where: { entityId: params.id, type: { in: previewTypes }, preview: { not: null }, recipientId: { notIn: viewableIds } },
          data: { preview: null },
        }).catch(() => {}),
      ]);
    }
    // 2026-12-12 連続スイープ 1941 #22: 翻訳・AI要約キャッシュは postId
    // キーで無条件に返るため、本文 (・画像) が変わったら両方捨てる。
    // 捨てないと古い本文の訳文・要約が出続ける。失敗しても編集は成功させる。
    await Promise.all([
      prisma.postTranslation.deleteMany({ where: { postId: params.id } }).catch(() => {}),
      prisma.postAiSummary.deleteMany({ where: { postId: params.id } }).catch(() => {}),
    ]);
  } else if (POST_VISIBILITIES.indexOf(visibility) > POST_VISIBILITIES.indexOf(post.visibility as PostVisibility)) {
    // 2026-12-13 連続スイープ 1541 #3: 本文不変で公開範囲だけ狭めても、
    // 見られなくなった受信者の preview (旧本文) を null 化する。
    const audience = await postAudienceUserIds(post.authorId, visibility).catch(() => [post.authorId]);
    const admins = await prisma.user.findMany({ where: { isAdmin: true }, select: { id: true } }).catch(() => [] as { id: string }[]);
    const viewableIds = Array.from(new Set([...audience, post.authorId, ...admins.map((a) => a.id)]));
    await prisma.notification.updateMany({
      where: {
        entityId: params.id,
        type: { in: ["like", "reaction", "repost", "mention", "post", "announcement"] },
        preview: { not: null },
        recipientId: { notIn: viewableIds },
      },
      data: { preview: null },
    }).catch(() => {});
  }

  // 本文が変わったら PostMention 行を作り直す (作成時と同じ抽出ロジック)。
  // これがないと編集でメンションを追加/削除しても「メンション限定」の返信
  // 判定 (POST /api/posts の replyPolicy チェック) が古い行のままになり、
  // クライアントの表示とサーバーの 403 が食い違う。通知は作成時のみで、
  // 編集では送らない (再通知を防ぐ)。
  if (contentChanged) {
    // 2026-12-15 連続スイープ 0341 #4: PostMention 作り直しは編集コミット
    // 後の副作用。従来は失敗すると編集済みなのに 500 を返し、再送は
    // 版競合で 409 になってメンション行が欠落したままだった。作り直しは
    // 冪等 (deleteMany→createMany) なので 1 回だけ再試行し、それでも
    // 失敗したらログを残して編集自体は成功応答にする。
    const rebuildPostMentions = async () => {
    await prisma.postMention.deleteMany({ where: { postId: params.id } });
    const mentionedUsernames = extractMentions(content, { specialMentionsEnabled: true });
    let newMentionedIds: string[] = [];
    if (mentionedUsernames.length > 0) {
      const mentionedUsers = await prisma.user.findMany({
        where: { username: { in: mentionedUsernames }, id: { not: post.authorId } },
        select: { id: true },
      });
      newMentionedIds = mentionedUsers.map((u) => u.id);
      if (mentionedUsers.length > 0) {
        await prisma.postMention.createMany({
          data: mentionedUsers.map((u) => ({ postId: params.id, userId: u.id })),
          skipDuplicates: true,
        });
      }
    }
    // 2026-12-11 連続スイープ 1541 #3: メンションを外された相手の mention
    // 通知行を消す。従来は PostMention だけ作り直し、通知行が残り続け、
    // プレビューは新文面に更新されてタップ先と食い違っていた。entityId・
    // actorId・serverId: null で投稿メンション行だけを対象にする
    // (チャンネルメンションは messageId 付きで entityId が別)。
    // 失敗しても編集自体は成功させる。
    // 2026-12-13 連続スイープ 1541 #16: 消した受信者のベルキャッシュ・
    // 他端末も更新する (削除前に宛先を集める)。
    const removedMentionWhere = {
      entityId: params.id,
      type: "mention",
      actorId: post.authorId,
      serverId: null,
      ...(newMentionedIds.length > 0 ? { recipientId: { notIn: newMentionedIds } } : {}),
    };
    const removedMentionRows = await prisma.notification
      .findMany({ where: removedMentionWhere, select: { recipientId: true } })
      .catch(() => [] as { recipientId: string }[]);
    const removedMentionRes = await prisma.notification
      .deleteMany({ where: removedMentionWhere })
      .catch(() => null);
    if (removedMentionRes && removedMentionRes.count > 0) {
      notifyNotificationsRemoved(removedMentionRows.map((r) => r.recipientId));
    }
    };
    try {
      await rebuildPostMentions();
    } catch (err) {
      console.error("[post.edit mentions] failed, retrying once", err);
      await rebuildPostMentions().catch((retryErr) =>
        console.error("[post.edit mentions] retry failed; edit itself is saved", retryErr)
      );
    }
  }

  // クライアントは編集後に一覧を再取得する前提。ここでは更新後の投稿をそのまま返す
  // (quotePost / bookmarked は含まない。再取得側の shape で補う)。
  // 引用先が後から削除・限定化・鍵アカ化・ブロックされた場合、編集
  // 応答と配信で引用本文を返さない (詳細・フィードの shape と同じ)。
  // 配信側 guardTimelinePost は非公開引用を落とすが、応答側は素通り
  // だった。編集者が管理者なら削除済み以外は見られる。
  const editorIsAdmin = session.user.isAdmin ? !!(await requireAdminSession()) : false;
  const rawQuote = (updated as any).quotePost;
  const quoteVisibleToEditor =
    !!rawQuote &&
    !rawQuote.deletedAt &&
    (await canInteractWithPost({
      meId: session.user.id,
      isAdmin: editorIsAdmin,
      authorId: rawQuote.authorId,
      visibility: rawQuote.visibility,
      authorPrivate: rawQuote.author?.isPrivate,
    }));
  const responsePost = {
    ...updated,
    clientRequestId: undefined,
    // 2026-11-23 1141 #2/#13: 引用先の投票も PollShape に整形する。
    quotePost: quoteVisibleToEditor
      ? { ...rawQuote, poll: rawQuote.poll ? shapePoll(rawQuote.poll, session.user.id) : null }
      : null,
    quoteHidden: !!(updated as any).quotePostId && !quoteVisibleToEditor,
    poll: updated.poll ? shapePoll(updated.poll, session.user.id) : null,
  };
  // 2026-12-07 blitz 1941 #1: responsePost に reactions が無く、限定→公開へ
  // 広げた配信が likeCount 0 の行になっていた (PostCard は reactions が
  // 非配列だと [] 扱い)。集計済み reactions を含め、liked も整える。
  // 配信 (pushPost / pushPostToUsers) と PATCH 応答の両方で使われる。
  // 2026-12-15 連続スイープ 0341 #4: 編集は保存済みのため、集計の失敗で
  // 500 にしない (reactions が無ければクライアントは [] 扱い)。
  await applyReactionSummaries([responsePost], session.user.id).catch((err) =>
    console.error("[post.edit reaction summary] failed; edit itself is saved", err)
  );
  // 2026-12-08 0341 #2: 編集の更新配信 (post:updated) には生の _count.replies を
  // 載せない。受信者ごとの可視件数は配信側では分からず、フィードの可視件数が
  // 生件数に跳ね上がっていた。replies を省くとホームの onUpdated が手元の
  // 可視件数を残す。返信削除時の親配信も 2026-12-11 連続スイープ 0341 #4 で
  // replies を載せなくなった。限定→公開の新規配信 (pushPost) は
  // widenBroadcast (reactions / liked 除き。0341 #1) を使う。
  const updatedBroadcast = { ...responsePost, _count: { ...((responsePost as any)._count || {}) } };
  delete (updatedBroadcast as any)._count.replies;
  // 2026-12-10 連続スイープ 1941 #1: 編集配信 (post:updated) から編集者の
  // reactions / liked を除く。applyReactionSummaries は編集者 meId で
  // reacted を作るため、載せたまま配信すると閲覧者のいいね表示が編集者の
  // 状態 (通常は未反応) で上書きされる。PATCH 応答 (responsePost) 側は
  // 編集者本人の表示に必要なため残す。受信側もホームの onUpdated で手元の
  // reactions / liked を温存する (0341 #5 の poll.myVotes と同型の両面修正)。
  delete (updatedBroadcast as any).reactions;
  delete (updatedBroadcast as any).liked;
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
  // 2026-12-11 連続スイープ 0341 #1: 広げ配信 (pushPost / pushPostToUsers) も
  // 編集者の reactions / liked を除く。1941 #1 の修正は updatedBroadcast
  // (post:updated 経路) だけに効き、広げ分岐は responsePost のまま送っていたため、
  // 受け取った人のいいね表示が編集者の状態で上書きされていた。_count は残す
  // (初見の受信者の行に件数が無いと 0 件表示になるため)。
  const widenBroadcast = { ...responsePost };
  delete (widenBroadcast as any).reactions;
  delete (widenBroadcast as any).liked;
  // 2026-12-15 連続スイープ 0341 #4: 配信は保存後の副作用。失敗しても
  // 編集済みの応答をエラーにしない (再送は版競合 409 になるため)。
  try {
  const oldRank = POST_VISIBILITIES.indexOf(post.visibility as PostVisibility);
  const newRank = POST_VISIBILITIES.indexOf(visibility);
  if (newRank > oldRank) {
    await pushPostVisibilityNarrowed(params.id, post.authorId, visibility);
  } else if (newRank < oldRank) {
    if (visibility === "public") {
      pushPost(widenBroadcast);
      await pushPostUpdated(updatedBroadcast);
      // 2026-12-11 連続スイープ 0341 #2: 鍵アカ作者の公開への広げは
      // pushPost / pushPostUpdated とも guardTimelinePost に落とされるため、
      // フォロワーへ targeted 配信する (POST 作成時の 1141 #2 と同型)。
      // 自分も含め、別タブの自分の画面にも届ける (0341 #6 と同型)。
      if (post.author?.isPrivate) {
        // 2026-12-12 連続スイープ 1941 #21: 配信先は編集者ではなく作者基準。
        // 管理者が他人の投稿を編集すると、管理者のフォロワー (作者の閲覧権限が
        // 無い人) へ本文が届き、本来の閲覧層には届かなかった。編集者本人は
        // 別タブ更新用に末尾へ足す (編集権限があるため漏れにはならない)。
        const targets = await prisma.follow
          .findMany({ where: { followingId: post.authorId }, select: { followerId: true } })
          .catch(() => [] as { followerId: string }[]);
        const ids = [...targets.map((t) => t.followerId), post.authorId, session.user.id];
        await pushPostToUsers(widenBroadcast, ids, { allowPrivateAuthor: true });
        await pushPostUpdatedToUsers(updatedBroadcast, ids, { allowPrivateAuthor: true });
      }
    } else {
      // 返信の広げはホーム配信の対象外 (作成時と同じく送らない) が、
      // narrowed は送る (詳細ページも購読しており、見られなくなった人の行を外すため)。
      await pushPostVisibilityNarrowed(params.id, post.authorId, visibility);
      if (!responsePost.parentId) {
        if (visibility === "followers") {
          // 2026-12-12 連続スイープ 1941 #21: 作者のフォロワー基準 (上と同じ)。
          const targets = await prisma.follow
            .findMany({ where: { followingId: post.authorId }, select: { followerId: true } })
            .catch(() => [] as { followerId: string }[]);
          // 2026-12-11 連続スイープ 0341 #2: 鍵アカ作者の広げも落とさず送る
          // (POST 作成時と同じく allowPrivateAuthor を付ける)。作者本人と
          // 編集者も含める (0341 #6 と同型。別タブの画面にも届ける)。
          await pushPostToUsers(widenBroadcast, [...targets.map((t) => t.followerId), post.authorId, session.user.id], { allowPrivateAuthor: true });
        } else if (visibility === "close") {
          // 2026-12-12 連続スイープ 1941 #21: 作者の親しい友達基準 (上と同じ)。
          // 鍵アカ作者は親しい友達∩フォロワーのみ (postAudienceUserIds)。
          const targets = await postAudienceUserIds(post.authorId, "close").catch(() => [post.authorId]);
          await pushPostToUsers(widenBroadcast, [...targets, session.user.id], { allowPrivateAuthor: true });
        }
      }
    }
  } else {
    await pushPostUpdated(updatedBroadcast);
    // 2026-12-11 連続スイープ 0341 #8: 同じ公開範囲での限定返信の編集も、
    // 閲覧可の層へ targeted 配信する。pushPostUpdated は public しか送らないため、
    // 限定返信の編集が開いている詳細ページへ届かなかった。
    // 2026-12-11 連続スイープ 1941 #11: トップレベル限定投稿も同じく
    // targeted 配信する (従来は返信のみで、トップレベルは残件だった)。
    if (visibility !== "public") {
      // 2026-12-12 連続スイープ 1941 #21: 閲覧層は作者基準。編集者は末尾に追加。
      const audience = await postAudienceUserIds(post.authorId, visibility).catch(() => [post.authorId]);
      await pushPostUpdatedToUsers(updatedBroadcast, [...audience, session.user.id], { allowPrivateAuthor: true });
    }
  }
  } catch (err) {
    console.error("[post.edit broadcast] failed; edit itself is saved", err);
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
  // 2026-12-15 連続スイープ 0341 #8: DELETE にも認証直後・DB照会前の
  // 制限を付ける (従来は無制限で、他人の投稿ID連打が毎回 DB 照会＋
  // 管理者再確認まで走っていた)。
  if (isRateLimited(`post-delete-attempt:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const post = await prisma.post.findUnique({ where: { id: params.id } });
  if (!post) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  // 管理者かどうかは DB で再確認する (JWT クレームは降格後も最大 30 日残る)。
  if (post.authorId !== session.user.id && !(await requireAdminSession())) {
    return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  }
  // 2026-12-13 連続スイープ 1941 #19: ゴミ箱化の CAS。deletedAt が
  // 付いていない行だけを移し、勝った側だけが後段の副作用 (通知削除・
  // 返信通知の減算・配信) を実行する。従来は無条件 update で、2タブ
  // 同時削除だと返信通知の減算が2回走っていた。負けた側は通常の
  // 2回目削除と同じ 404 にする。
  const trashed = await prisma.post.updateMany({
    where: { id: params.id, deletedAt: null },
    data: { deletedAt: new Date() },
  });
  if (trashed.count === 0) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  // 2026-12-10 日次 #3: ピン留め中の投稿をゴミ箱に入れたら作者の
  // pinnedPostIds から外す。外さないと上限5件のカウントに残り続け、
  // 表示4件なのに新規ピン留めが400になる。array_remove はピン留めの
  // CAS と競合しない原子操作。復元時にピンは戻さない（本ラウンドでは
  // 復元時の復旧は作らない）。
  await prisma.$executeRaw`UPDATE "User" SET "pinnedPostIds" = array_remove("pinnedPostIds", ${params.id}) WHERE id = ${post.authorId}`.catch(() => {});
  // ゴミ箱に入った投稿に紐づく通知(いいね/リアクション/リポスト/メンションなど)も消す
  // (復元しても通知は戻らない。投稿自体は完全に復元される)。
  // 2026-12-13 連続スイープ 1541 #16: 削除前に宛先を集め、ベルキャッシュ・
  // 他端末へも反映する (最大30秒古いバッジが残っていた)。
  const removedNotifRows = await prisma.notification
    .findMany({ where: { entityId: params.id }, select: { recipientId: true } })
    .catch(() => [] as { recipientId: string }[]);
  const removedNotifRes = await prisma.notification.deleteMany({ where: { entityId: params.id } });
  // 返信通知のグループ状態も一緒に消す (通知一覧に本文プレビューが残らないように)。
  const removedReplyStateRes = await prisma.postReplyNotifState.deleteMany({ where: { postId: params.id } });
  if (removedNotifRes.count > 0 || removedReplyStateRes.count > 0) {
    notifyNotificationsRemoved([...removedNotifRows.map((r) => r.recipientId), post.authorId]);
  }
  // 2026-11-22 1541 #3: 削除した投稿が返信なら、親投稿の返信グループの
  // 件数も 1 減らす。従来は減らず、返信件数・バッジが永久に膨らんだ。
  // 0 件になったグループ行は消す (復元しても通知は戻らない仕様のため、
  // 復元時に戻さない)。
  if (post.parentId) {
    const parent = await prisma.post.findUnique({ where: { id: post.parentId }, select: { authorId: true } });
    if (parent) {
      // 2026-12-12 連続スイープ 2341 #27: 既読リセット前の返信を
      // 消しても別の未読分を減算しないよう、減算可否の判定ごと
      // 共有ヘルパーへ寄せる (lastActor の取り直しも含む)。
      await decrementPostReplyNotifOnReplyDelete({
        parentPostId: post.parentId,
        parentAuthorId: parent.authorId,
        deletedReplyId: post.id,
        deletedReplyAuthorId: post.authorId,
        deletedReplyCreatedAt: post.createdAt,
      });
    }
  }
  // 19:41 #1: 削除を他のユーザーのタイムラインへ即時反映する。
  await pushPostDeleted(params.id);
  // 2026-11-29 連続スイープ1941 #5: 削除した投稿が返信・引用なら、親／引用先へ
  // 最新の件数を配信する (repost/route.ts:65 と同じ pushPostCounts パターン)。
  // 2026-12-10 連続スイープ 1941 #12: quotes は画面の件数源
  // (_count.quotedBy。PostCard はこれを読む) と同じ数え方にする。
  // _count はソフト削除済みも数えるが、prisma.post.count は拡張が
  // deletedAt: null を足すため削除済み引用を数えない。作成時と同じく削除済み分を
  // 別に数えて足す (削除直後にライブ値だけ 1 件少なくなり、リロードで戻る
  // 逆向きのずれがあった)。返信数は生件数のため数え直さない (0341 #4)。
  // 引用件数は PostCard の post:counts 購読 (setQuoteCount) が拾う。
  // 返信件数は PostCard が post._count.replies を prop から直接描くため
  // post:counts では届かず、親投稿を post:updated としても送るが、_count.replies
  // は載せない (0341 #4。生件数のため)。ホーム／詳細の onUpdated が手元の
  // 可視件数を残す。pushPostUpdated は公開トップレベル投稿だけ配信するため、
  // 限定・ネストした親の返信件数はこの経路では届かず、次回取得で直る。
  // 配信の失敗は削除自体を失敗させない (try/catch)。
  if (post.parentId || post.quotePostId) {
    try {
      const countTargets = [...new Set([post.parentId, post.quotePostId].filter((v): v is string => !!v))];
      const countsById = new Map<string, { likes: number; reposts: number; quotes: number }>();
      for (const targetId of countTargets) {
        const [likes, reposts, liveQuotes, deletedQuotes] = await Promise.all([
          prisma.postReaction.count({ where: { postId: targetId, emoji: "❤️" } }),
          prisma.repost.count({ where: { postId: targetId } }),
          prisma.post.count({ where: { quotePostId: targetId } }),
          prisma.post.count({ where: { quotePostId: targetId, deletedAt: { not: null } } }),
        ]);
        const quotes = liveQuotes + deletedQuotes;
        countsById.set(targetId, { likes, reposts, quotes });
        pushPostCounts(targetId, likes, reposts, quotes);
      }
      if (post.parentId) {
        const parentRow = await prisma.post.findUnique({
          where: { id: post.parentId },
          include: {
            author: { select: authorSelect },
            _count: { select: { reposts: true, replies: true, quotedBy: true } },
          },
        });
        if (parentRow) {
          const parentCounts = countsById.get(post.parentId);
          // 2026-12-11 連続スイープ 0341 #4: 親の返信件数は生件数で送らない。
          // prisma.post.count は可視性／ミュート／ブロックを無視するため、削除直後に
          // 受信者の表示件数が生件数に跳ね上がっていた (0341 #2 の PATCH 修正と同型)。
          // replies を省くと受信側が手元の可視件数を残す (1 件多いまま次回取得で直る)。
          await pushPostUpdated({
            ...parentRow,
            _count: {
              reposts: parentRow._count.reposts,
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
