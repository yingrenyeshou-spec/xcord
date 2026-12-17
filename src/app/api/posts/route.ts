import { getClientIp } from "@/lib/clientIp";
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { extractMentions } from "@/lib/mentions";
import { isPostRateLimited, isRateLimited, POST_RATE_LIMITS } from "@/lib/rateLimit";
import { filterNotifiable, shouldNotify } from "@/lib/notifyPrefs";
import { postAudienceUserIds, pushNotification, pushPost, pushPostCounts, pushPostReply, pushPostReplyCount, pushPostToUsers } from "@/lib/realtimeNotify";
import {
  buildVisibilityWhere,
  canViewPost,
  getCloseFriendOwnerIds,
  getFollowingIds,
  normalizeVisibility,
  isValidVisibility,
  POST_VISIBILITIES,
} from "@/lib/visibility";
import { shapePoll } from "@/lib/pollTypes";
import { postCreateSchema } from "@/lib/validation";
import { prismaErrorResponse } from "@/lib/apiErrors";
import { maybeGenerateAiPostReply } from "@/lib/aiPostReply";
import { getExcludedAuthorIds } from "@/lib/postAccess";
import { getAttachmentKind } from "@/lib/attachments";
import { applyReactionSummaries } from "@/lib/reactionSummary";
import { hasActiveTimeout } from "@/lib/timeout";
import { requireAdminSession } from "@/lib/requireAdmin";
import { verifyAiAnswerToken } from "@/lib/aiAnswerToken";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import { escapeLikePattern } from "@/lib/likeEscape";
import { Prisma } from "@prisma/client";

// 2026-12-15 連続スイープ 0341 #3: 作成Tx内の再判定で弾くときのエラー。
// $transaction の外側 catch で status 付き応答に変換する。
function postCreateGateError(status: number, error: string) {
  return Object.assign(new Error(error), { status });
}

const authorSelect = {
  id: true,
  username: true,
  displayName: true,
  avatarUrl: true,
  isPrivate: true,
  isVerified: true,
  isAdmin: true,
} as const;

function canViewPrivateAccount({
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

// 2026-12-12 連続スイープ 1541 #3: 引用先が見られるかの判定を表示
// (shapePost) と検索の一致条件で共通化する。鍵アカウント・公開範囲・
// ミュート/ブロック/「興味なし」(excludedIds)・ゴミ箱 (deletedAt) の
// どれかで見られない引用先は false。
function canViewQuotedPost(
  p: any,
  meId: string | undefined,
  isAdmin: boolean | undefined,
  allowedAuthorIds: Set<string>,
  closeFriendOwnerIds: Set<string>,
  excludedIds: Set<string>
) {
  if (!p.quotePost || p.quotePost.deletedAt) return false;
  return (
    canViewPrivateAccount({
      meId,
      isAdmin,
      authorId: p.quotePost.authorId,
      authorPrivate: p.quotePost.author?.isPrivate,
      allowedAuthorIds,
    }) &&
    canViewPost({
      meId,
      isAdmin,
      authorId: p.quotePost.authorId,
      visibility: p.quotePost.visibility,
      followingIds: allowedAuthorIds,
      closeFriendOwnerIds,
    }) &&
    !excludedIds.has(p.quotePost.authorId)
  );
}

function shapePost(
  p: any,
  meId: string | undefined,
  isAdmin: boolean | undefined,
  allowedAuthorIds: Set<string>,
  closeFriendOwnerIds: Set<string>,
  bookmarkedIds: Set<string> = new Set<string>(),
  // 2026-11-29 連続スイープ 1541 #41: ミュート／ブロックした作者の引用先を
  // 隠すための除外集合 (getExcludedAuthorIds と同じ意味論)。渡されない
  // 呼び出し元では空集合になり、従来どおり表示される (安全側の既定値)。
  excludedIds: Set<string> = new Set<string>()
) {
  // 2026-11-29 連続スイープ 1541 #41: 引用先の作者がミュート／ブロック
  // 対象でも、従来は鍵アカ＋公開範囲だけを見て引用本文を出していた。
  // 投稿本体は DB 条件で除外されるのに引用枠だけ抜けるため、ここでも弾く。
  // 2026-12-12 連続スイープ 1541 #3: 判定は canViewQuotedPost に共通化
  // (deletedAt 込み。検索の一致条件でも同じ判定を使う)。
  const canViewQuoted = canViewQuotedPost(p, meId, isAdmin, allowedAuthorIds, closeFriendOwnerIds, excludedIds);

  return {
    ...p,
    // 2026-12-15 連続スイープ 0341 #4: 冪等キーはクライアントへ返さない。
    clientRequestId: undefined,
    // 集計済み reactions は {emoji, count, reacted}。旧形式のフォールバックも残す。
    liked: (p.reactions || []).some((r: any) => r.emoji === "❤️" && (r.reacted ?? r.userId === meId)),
    reposted: (p.reposts && p.reposts.length > 0) || false,
    bookmarked: bookmarkedIds.has(p.id),
    // 2026-11-21: ゴミ箱の引用先は表示しない (引用元の本文が漏れるため)。
    // 2026-11-23 1141 #13: 引用先の投票も整形して返す (PollDisplay は
    // PollShape を期待するため、生の Prisma 投票を渡すと件数が NaN になる)。
    // 2026-11-23 日次 #17: 見られない・削除済みの引用先は quotePost を
    // null にする代わり quoteHidden を立て、クライアントが専用文言を出せるようにする。
    quotePost: canViewQuoted
      ? { ...p.quotePost, poll: p.quotePost.poll ? shapePoll(p.quotePost.poll, meId) : null }
      : null,
    quoteHidden: !!p.quotePostId && !canViewQuoted,
    poll: p.poll ? shapePoll(p.poll, meId) : null,
  };
}

// 2026-12-07 blitz 1941 #9: ホームフィードの _count.replies は不可視の
// 返信込みの生件数で、詳細ページの可視件数と食い違う。詳細 GET
// (posts/[id]/route.ts:403-411) と同じく、可視のトップレベル返信数に
// 置き換える。1ページ分の投稿の直接の返信だけを1クエリで取り、鍵アカ・
// 公開範囲・ミュート／ブロック除外で絞って数える。取得が上限 (2000件)
// に達したら全件が分からないため置き換えず生の件数のままにする
// (詳細ページの頭打ち時フォールバックと同じ扱い)。
const VISIBLE_REPLY_COUNT_CAP = 2000;
async function applyVisibleReplyCounts(
  posts: any[],
  meId: string | undefined,
  isAdmin: boolean | undefined,
  allowedAuthorIds: Set<string>,
  closeFriendOwnerIds: Set<string>,
  excludedIds: Set<string>
): Promise<void> {
  const ids = [...new Set(posts.map((p) => p.id).filter(Boolean))];
  if (ids.length === 0) return;
  const replies = await prisma.post
    .findMany({
      where: { parentId: { in: ids } },
      select: {
        parentId: true,
        authorId: true,
        visibility: true,
        author: { select: { isPrivate: true } },
      },
      take: VISIBLE_REPLY_COUNT_CAP,
    })
    .catch(() => [] as any[]);
  if (replies.length >= VISIBLE_REPLY_COUNT_CAP) return;
  const counts = new Map<string, number>();
  for (const r of replies) {
    if (!r.parentId) continue;
    if (excludedIds.has(r.authorId)) continue;
    if (
      !canViewPrivateAccount({
        meId,
        isAdmin,
        authorId: r.authorId,
        authorPrivate: r.author?.isPrivate,
        allowedAuthorIds,
      })
    ) {
      continue;
    }
    if (
      !canViewPost({
        meId,
        isAdmin,
        authorId: r.authorId,
        visibility: r.visibility,
        followingIds: allowedAuthorIds,
        closeFriendOwnerIds,
      })
    ) {
      continue;
    }
    counts.set(r.parentId, (counts.get(r.parentId) || 0) + 1);
  }
  for (const p of posts) {
    if (!p._count) continue;
    p._count = { ...p._count, replies: counts.get(p.id) ?? 0 };
  }
}

// P0-9: ブックマークは「返却する投稿分」だけ取得する。
// 従来は全 GET でユーザーのブックマーク全件を取得していた。
async function getBookmarkedIdsFor(meId: string | undefined, postIds: string[]) {
  if (!meId || postIds.length === 0) return new Set<string>();
  const bookmarks = await prisma.bookmark.findMany({
    where: { userId: meId, postId: { in: postIds } },
    select: { postId: true },
  });
  return new Set<string>(bookmarks.map((b) => b.postId));
}

const postInclude = {
  author: { select: authorSelect },
  _count: { select: { reposts: true, replies: true } },
  // P0-9: reactions（全件）・poll.votes（全件）はここでは取らない。
  // reactions は applyReactionSummaries で集計し、poll は includeWithMe で
  // 「選択肢ごとの件数（_count）＋自分の投票だけ」を取る。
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
      // 2026-11-21 03:41 連続スイープ D3: 引用先のセンシティブ判定に使う。
      isSensitive: true,
      // 2026-11-21: ゴミ箱の引用先を shapePost で null にするため。
      deletedAt: true,
      author: { select: authorSelect },
      // 2026-11-23 1141 #13: 引用枠に投票を出すため引用先の投票も取る。
      poll: {
        include: {
          // 引用枠の投票は結果表示のみ (readOnly) のため、件数 (_count) だけ取り
          // 自分の投票行は取らない (postInclude はモジュールレベルのため meId が無い)。
          options: { include: { _count: { select: { votes: true } } } },
          votes: false,
        },
      },
    },
  },
} as const;

// 2026-11-28 日次 #9: "..." の引用符フレーズを 1 トークンとして抽出する。
// 従来は空白で割っていたため "hello world" が "hello + world" に分裂し、
// フレーズ一致にならずほぼ 0 件になっていた。閉じていない引用符は
// unmatchedQuote=true で返し、呼び出し側で 400 にする（未対応演算子の
// 400 方針と同じ）。
// 型注釈を付けていないのは、プローブがこの関数を抜き出して JS として
// 実行するため（TS の型注釈は eval できない）。
function extractQuotedPhrases(input) {
  const phrases = [];
  // 2026-12-07 連続スイープ 2341 #21: シングルクォート '...' もフレーズ
  // 扱いにする。単語内のアポストロフィ (don't) と区別するため、開きの '
  // は行頭・空白直後、閉じの ' は空白直前・行末のものだけを対象にする。
  let rest = input.replace(/"([^"]+)"/g, (_m, p) => {
    // 2026-11-29 連続スイープ 2341 S4: 空白だけのフレーズは落とす。
    // 従来は `" "` がそのままフレーズになり、`content contains " "` が
    // ほぼ全投稿に当たっていた。
    if (p.trim()) phrases.push(p);
    return " ";
  });
  // 2026-12-16 連続スイープ 0741 #19: 語中のアポストロフィを含む
  // 'don't stop' も1フレーズとして受ける (従来は閉じ引用符なし扱いで
  // 400)。英数字に挟まれた ' は閉じとみなさない。
  rest = rest.replace(/(^|\s)'((?:[^']|(?<=[A-Za-z0-9])'(?=[A-Za-z0-9]))+?)'(?=\s|$)/g, (_m, _sp, p) => {
    if (p.trim()) phrases.push(p);
    return " ";
  });
  const unmatchedDouble = rest.includes('"');
  // 閉じていないシングルクォート（行頭・空白直後の ' で始まり閉じがないもの）。
  const unmatchedSingle = /(^|\s)'\S/.test(rest);
  return { phrases, rest, unmatchedQuote: unmatchedDouble || unmatchedSingle };
}

export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  const { searchParams } = new URL(req.url);
  const scope = searchParams.get("scope") || "all";
  const userId = searchParams.get("userId");
  const cursorParam = searchParams.get("cursor");
  const cursorDate = cursorParam && !Number.isNaN(Date.parse(cursorParam)) ? new Date(cursorParam) : null;
  // 2026-11-29 連続スイープ 2341 S6: cursor 付きで解析不能なら 400 を返す。
  // 従来は黙って 1 ページ目を hasMore: true 付きで返し直していた
  // （フォロー一覧の 1541 #29 と同じ対応）。
  if (cursorParam && Number.isNaN(Date.parse(cursorParam))) {
    return NextResponse.json({ error: "カーソルが不正です" }, { status: 400 });
  }
  const cursorIdParam = searchParams.get("cursorId");
  // 2026-12-15 連続スイープ 0741 #24: cursorId 単独指定 (cursor 無し)
  // は無言無視で先頭ページを返さず 400 (通知一覧と同型)。
  if (!cursorParam && cursorIdParam) {
    return NextResponse.json({ error: "カーソルが不正です" }, { status: 400 });
  }
  if ((cursorIdParam && cursorIdParam.length > 128) || (userId && userId.length > 128)) {
    return NextResponse.json({ error: "パラメータが不正です" }, { status: 400 });
  }
  const meId = session?.user?.id;
  // 2026-11-20 11:41 #6: scope を許可リストで検証する。未知値は
  // 汎用ブランチへ素通りして全公開投稿を返していたため 400 にする。
  // アプリ内の呼び出しは recommended / following / close / all /
  // search / hashtag / ids / replies / bookmarks / likes / media /
  // video / user のみ (list: はホーム側で /api/lists へ振り分けており
  // ここには来ない)。following / close は未認証で 401 にする
  // (recommended と同じ扱い)。
  const ALLOWED_SCOPES = new Set([
    "all", "recommended", "following", "close", "search", "hashtag",
    "ids", "replies", "bookmarks", "likes", "media", "video", "user",
  ]);
  if (!ALLOWED_SCOPES.has(scope)) {
    return NextResponse.json({ error: "不明な scope です" }, { status: 400 });
  }
  if ((scope === "following" || scope === "close") && !meId) {
    return NextResponse.json({ error: "未認証" }, { status: 401 });
  }
  // 2026-12-16 連続スイープ 0341 #6: scope=user で userId 未指定だと
  // 汎用テールに落ちて全投稿フィードが返っていた。replies/media/likes
  // と同じく空を返す。
  if (scope === "user" && !userId) {
    return NextResponse.json([]);
  }
  // 2026-11-20 11:41 #11: フィード GET にも search と同じ
  // isRateLimited を適用する (30回/分・ユーザー単位。キー名前空間は
  // フィード専用にして検索と予算を共有しない)。タブ切替・スクロールでの
  // 連続取得は 30回/分に十分収まる。429 の形は search と同じ
  // { error } + 429。
  // 2026-11-21 B8 #2: マルチバッチの全スコープに同じ制限を適用する
  // （従来は recommended/following/all の3つだけ）。未認証は IP 別の
  // バケットにする（全員共有の "anon" だと1人の連打で全員 429 になる。
  // search スコープと同じ方式）。search は専用の制限があるため対象外。
  // ids は単発の IN クエリ（100件まで）、likes は単発クエリのため対象外。
  const MULTI_BATCH_SCOPES = new Set([
    "recommended", "following", "all", "close", "hashtag",
    "replies", "bookmarks", "media", "video", "user",
  ]);
  if (MULTI_BATCH_SCOPES.has(scope)) {
    if (isRateLimited(`post-feed:${meId ?? `ip:${getClientIp(req.headers)}`}`, 30, 60_000)) {
      return NextResponse.json({ error: "フィードの取得が多すぎます。少し待ってください" }, { status: 429 });
    }
  }
  // ids / likes は multi-batch 対象外だったが、likes は最大5バッチの
  // 補充ループ、ids は100件 IN クエリのため同じく 30回/分に制限する。
  if (scope === "ids" || scope === "likes") {
    if (isRateLimited(`post-${scope}:${meId ?? `ip:${getClientIp(req.headers)}`}`, 30, 60_000)) {
      return NextResponse.json({ error: "フィードの取得が多すぎます。少し待ってください" }, { status: 429 });
    }
  }
  // JWT の isAdmin クレームは降格後も最大 30 日残るため、閲覧の迂回に使う
  // 場合は DB で再確認する (通常ユーザーは JWT が false のまま短絡し、余計なクエリは走らない)。
  const isAdmin = session?.user?.isAdmin ? !!(await requireAdminSession()) : false;
  const [allowedAuthorIds, closeFriendOwnerIds] = await Promise.all([
    getFollowingIds(meId),
    getCloseFriendOwnerIds(meId),
  ]);

  // P0-9: 投票は「選択肢ごとの件数（_count）＋自分の投票」だけ取得する。
  const includeWithMe = {
    ...postInclude,
    reposts: meId ? { where: { userId: meId }, select: { id: true } } : false,
    // 2026-12-14 連続スイープ 1941 #24: 引用枠の投票にも自分の票だけ
    // 含める。postInclude の引用投票は votes: false のため、通常
    // フィードでは引用枠の myVotes が常に空になり、リスト TL
    // (lists/[id]/timeline) やライブ挿入 (POST 応答) と表示が
    // 食い違っていた。本体投票と同じく自分の行だけ取る。
    quotePost: {
      select: {
        ...postInclude.quotePost.select,
        poll: {
          include: {
            options: { include: { _count: { select: { votes: true } } } },
            votes: meId
              ? { where: { userId: meId }, select: { optionId: true, userId: true } }
              : false,
          },
        },
      },
    },
    poll: {
      include: {
        options: { include: { _count: { select: { votes: true } } } },
        votes: meId
          ? { where: { userId: meId }, select: { optionId: true, userId: true } }
          : false,
      },
    },
  } as const;

  // B4: ミュート/ブロック除外は必要なスコープでだけ取得する（遅延・キャッシュ付き）。
  let excludeIdsCache: Set<string> | null = null;
  const getExcludeIds = async () => {
    if (!excludeIdsCache) excludeIdsCache = await getExcludedAuthorIds(meId);
    return excludeIdsCache;
  };
  // 2026-11-20 11:41 #4: リポスター側の除外集合。投稿側と同じ
  // ミュート/ブロック (getExcludeIds) に加え、「興味なし」
  // (feedHide) で非表示にした作者も含める。fetchFeedReposts が
  // バッチごとに呼ばれるためキャッシュする。
  let reposterExcludeCache: Set<string> | null = null;
  const getReposterExcludeIds = async () => {
    if (!reposterExcludeCache) {
      const base = await getExcludeIds();
      reposterExcludeCache = new Set<string>(base);
      if (meId) {
        const hides = await prisma.feedHide
          .findMany({ where: { userId: meId }, select: { authorId: true } })
          .catch(() => [] as { authorId: string | null }[]);
        for (const h of hides) if (h.authorId) reposterExcludeCache.add(h.authorId);
      }
    }
    return reposterExcludeCache;
  };
  // P0-9: bookmarked フラグ用の集合はスコープごとに「返す投稿分」だけ作る。
  // shape はクロージャでこの変数を参照するため、返す直前に差し替える。
  let bookmarkedIds = new Set<string>();
  const loadBookmarksFor = async (posts: any[]) => {
    bookmarkedIds = await getBookmarkedIdsFor(
      meId,
      posts.map((p: any) => p.id).filter(Boolean)
    );
  };

  // 鍵アカ判定
  const privateAccountFilter = isAdmin
    ? {}
    : {
        OR: [
          { author: { isPrivate: false } },
          ...(meId ? [{ authorId: meId }] : []),
          ...(allowedAuthorIds.size > 0 ? [{ authorId: { in: Array.from(allowedAuthorIds) } }] : []),
        ],
      };

  // 公開範囲(visibility)判定
  const visibilityWhere = buildVisibilityWhere({
    meId,
    isAdmin,
    followingIds: allowedAuthorIds,
    closeFriendOwnerIds,
  });

  const visibleRootFilter =
    isAdmin ? {} : { AND: [privateAccountFilter, visibilityWhere] };

  // 2026-11-29 連続スイープ 1541 #41: shapePost へ渡す除外集合。
  // 全スコープの shape 呼び出し (検索・ハッシュタグ・返信・ブックマーク・
  // いいね・メディア・動画・おすすめ・汎用テール・ユーザー) で共通に使う。
  // getExcludeIds() はキャッシュ付きのため、各スコープの where 条件で
  // 既に取得済みなら追加クエリは走らない。未取得のスコープ (返信・
  // メディア等) でも、ここで一度だけ解決して引用チェックに使う。
  let shapeExcludedIds: Set<string> = new Set<string>();
  // 2026-12-10 連続スイープ 1141 #1: shapePost の引用判定には feedHide
  // (「興味なし」) の作者も含める。getReposterExcludeIds() はミュート／
  // ブロックに feedHide 作者を加えた集合 (リポスト側の除外と同じ取得方法)。
  // 返信件数の置き換え (applyVisibleReplyCounts) は従来どおりミュート／
  // ブロックだけの shapeExcludedIds を使うため、引用判定専用の集合を別に持つ。
  let shapeQuoteExcludedIds: Set<string> = new Set<string>();
  const shape = (p: any) => shapePost(p, meId, isAdmin, allowedAuthorIds, closeFriendOwnerIds, bookmarkedIds, shapeQuoteExcludedIds);
  shapeExcludedIds = await getExcludeIds();
  shapeQuoteExcludedIds = await getReposterExcludeIds();

  // 2026-12-12 連続スイープ 1541 #3: 見られない引用先の本文が検索・
  // ハッシュタグの一致条件になると、表示は quoteHidden なのに検索結果の
  // 有無で引用先本文の存在が分かる (存在オラクル)。引用先で一致させる
  // 分は DB 条件の時点で「引用先が見られる場合だけ」に絞る
  // (privateAccountFilter / visibilityWhere は引用先の authorId・
  // visibility・author.isPrivate にもそのまま当たる)。後段の JS 判定
  // (タグ境界・has:・本文一致) でも canViewQuote で同じ判定を重ねる。
  // バッチ補充ループ (最大5バッチ) は従来どおりで、弾かれた分は補充される。
  const canViewQuote = (p: any) =>
    canViewQuotedPost(p, meId, isAdmin, allowedAuthorIds, closeFriendOwnerIds, shapeQuoteExcludedIds);
  const quoteVisibleAnd: any[] = [
    { deletedAt: null },
    ...(shapeQuoteExcludedIds.size > 0 ? [{ authorId: { notIn: Array.from(shapeQuoteExcludedIds) } }] : []),
    ...[privateAccountFilter, visibilityWhere].filter((o) => Object.keys(o).length > 0),
  ];
  const quoteMatchWhere = (cond: any) => ({ quotePost: { is: { AND: [cond, ...quoteVisibleAnd] } } });

  // 11:41 #2: ミュートワードはホームだけでなく、フィード API を通る全スコープで
  // 適用する (検索・ハッシュタグ・プロフィール・ブックマーク・リスト・詳細返信)。
  // ホームの visiblePosts と同じ意味論 (本文・引用文・投票文への部分一致)。
  const mutedWords: string[] = meId
    ? (
        await prisma.mutedWord
          .findMany({ where: { userId: meId }, select: { word: true } })
          .catch(() => [] as { word: string }[])
      )
        .map((w) => w.word.toLowerCase())
        .filter(Boolean)
    : [];
  const isMutedPost = (p: any): boolean => {
    if (mutedWords.length === 0) return false;
    // 2026-12-15: 自分の投稿は自分のミュートワードで隠さない。
    if (meId && (p.authorId === meId || p.author?.id === meId) && !p.repostedBy) return false;
    const pollText = p.poll
      ? `${p.poll.question || ""} ${(p.poll.options || []).map((o: any) => o.label || "").join(" ")}`
      : "";
    // 2026-12-12 連続スイープ 2341 #34: 見られない引用先の本文を
    // ミュートワード判定に含めると、推測語を登録して公開投稿が消えるかで
    // 隠れた引用本文の有無が分かる (存在オラクル)。引用文は
    // canViewQuote が真のときだけ判定する (検索一致条件と同じ)。
    const quoteText = canViewQuote(p) ? p.quotePost?.content || "" : "";
    const text = `${p.content || ""} ${quoteText} ${pollText}`.toLowerCase();
    return mutedWords.some((w) => w && text.includes(w));
  };
  const notMuted = (list: any[]) => (mutedWords.length === 0 ? list : list.filter((p) => !isMutedPost(p)));
  // ミュートで弾かれる分を補うため、ミュートワードがあるときは多めに取得する。
  const takeN = (base: number) => (mutedWords.length > 0 ? base * 2 : base);
  // 19:41 #2: 補充ループ用の複合カーソル条件 (createdAt, id)。
  // 2026-11-24 19:41 #5: inclusive=true のときは createdAt <= T だけにする
  // (ページ境界の初期カーソル用。クライアントは1組の (cursor, cursorId)
  // しか送らず、最終行がリポスト行か素の投稿かで cursorId の意味
  // (repostId / 投稿 id) が変わるため、排他的に当てると境界ミリ秒の行が
  // どちらかのテーブルで漏れる。境界行の再取得分はクライアントがキー
  // (repostId || id) で重複除去する)。
  const cursorWhereFor = (
    cursor: { createdAt: Date; id: string } | null,
    inclusive = false,
    // 2026-12-14 連続スイープ 1941 #23: 分離カーソルでその種別の
    // 境界行が表示されていない (id が空) ときは、境界時刻のその種別を
    // まだ1件も表示していないため lte で含める (リスト TL と同じ)。
    // 従来の単一 id カーソルでは id 無しは lt のまま (他スコープ不変)。
    emptyIdInclusive = false
  ) => {
    if (!cursor) return {};
    if (inclusive) return { createdAt: { lte: cursor.createdAt } };
    if (cursor.id) {
      return {
        OR: [
          { createdAt: { lt: cursor.createdAt } },
          { createdAt: cursor.createdAt, id: { lt: cursor.id } },
        ],
      };
    }
    return emptyIdInclusive
      ? { createdAt: { lte: cursor.createdAt } }
      : { createdAt: { lt: cursor.createdAt } };
  };
  // 2026-12-14 連続スイープ 1941 #23: おすすめ/フォロー中のページ
  // カーソルを投稿 id とリポスト id に分離する (リスト TL
  // lists/[id]/timeline の方式)。従来は末尾行の単一 id しか返せず、
  // 次ページ初回バッチを両テーブルに inclusive (createdAt <= T) で
  // 当てていたため、境界ミリ秒に 51 件以上あると次ページが前ページと
  // 同じ 50 件 (全て重複) になり、カーソルが進まずページングが止まった。
  // nextCursorId に "p:<投稿id>|r:<リポストid>" と符号化し (クライアントは
  // 不透明な文字列として往復させるだけ)、各クエリは自分の種別の id で
  // 排他的に辿る。その種別の境界行が表示されていない場合は id を空に
  // して lte で含める (cursorWhereFor の emptyIdInclusive)。
  // 旧形式の素の id が来た場合 (符号化前のクライアント状態) は
  // encoded=false とし、従来の inclusive 初回バッチにフォールバックする。
  const parseFeedCursorIds = (s: string | null): { postId: string; repostId: string; encoded: boolean } => {
    const m = (s || "").match(/^p:([^|]*)\|r:(.*)$/);
    if (m) return { postId: m[1], repostId: m[2], encoded: true };
    return { postId: s || "", repostId: s || "", encoded: false };
  };
  const encodeFeedCursorId = (ids: { postId: string; repostId: string }): string =>
    `p:${ids.postId}|r:${ids.repostId}`;
  // 表示ページの境界時刻に表示された投稿・リポストのうち、それぞれ
  // 最も小さい id (次ページはその id より小さい行から排他的に辿る)。
  // ページ内の並びは _sortAt 降順だが同一ミリ秒内は id 順とは限らない
  // ため、末尾ではなく最小値を取る (大きい方を取ると未表示行を飛ばす)。
  const feedCursorIdsAt = (items: any[], at: Date | string): { postId: string; repostId: string } => {
    const atMs = new Date(at).getTime();
    let postId = "";
    let repostId = "";
    for (const x of items) {
      if (new Date(x._sortAt || x.createdAt).getTime() !== atMs) continue;
      if (x.repostId) {
        if (!repostId || x.repostId < repostId) repostId = x.repostId;
      } else if (!postId || x.id < postId) {
        postId = x.id;
      }
    }
    return { postId, repostId };
  };
  // 19:41 #2: 補充ループ用のカーソル進行。生の取得物のうち最も古い
  // _sortAt から次のカーソルを作る (クライアントがページをまたぐときと
  // 同じ _sortAt / repostId 方式。_sortAt が無い素の投稿は createdAt を使う)。
  // 投稿のみの分岐 (検索・返信・メディア等) で使う。リポストを混ぜる分岐では
  // 下の advanceSplitCursors を使うこと (19:41 #5)。
  const advanceRawCursor = (batchMerged: any[]) => {
    const lastRaw = batchMerged[batchMerged.length - 1];
    return { createdAt: lastRaw._sortAt || lastRaw.createdAt, id: lastRaw.repostId || lastRaw.id };
  };
  // 2026-11-24 19:41 #5: 投稿用・リポスト用のカーソルを分ける。
  // 従来はマージ済み最終行の repostId || id を両クエリに当てていたため、
  // 最終行がリポスト行で createdAt が同一ミリ秒に一致すると、その repostId
  // より大きい id の未取得投稿が投稿クエリの id < cursor.id から漏れた
  // (リポスト id と投稿 id は別テーブルの値で比較できない)。
  // 投稿カーソルは生の投稿の最終行、リポストカーソルは生のリポスト行の
  // 最終行から作る (各テーブルの (createdAt, id) タプルで辿る)。
  // どちらかの配列が空のときはその側のカーソルは進めない (null のまま)。
  const advanceSplitCursors = (posts: any[], reposts: any[]) => ({
    post: posts.length > 0 ? { createdAt: posts[posts.length - 1].createdAt, id: posts[posts.length - 1].id } : null,
    repost: reposts.length > 0 ? { createdAt: reposts[reposts.length - 1].createdAt, id: reposts[reposts.length - 1].id } : null,
  });

  // 03:41 #1: フォロー中のユーザーのリポストをホームに混ぜる。
  // プロフィール投稿タブと同じ方式: リポスト行 (リポスト日時) と投稿
  // (投稿日時) を _sortAt で混ぜて時系列に並べる。両クエリに同じ複合
  // カーソルを当てるため、ページをまたいでの欠落・重複は起きない。
  const fetchFeedReposts = async (
    cursor: { createdAt: Date; id: string } | null,
    take: number,
    extraPostAnd: any[] = [],
    // 2026-11-24 19:41 #5: ページ境界の初回バッチだけ inclusive
    // (createdAt <= T) で当てる。cursorWhereFor の注記を参照。
    inclusive = false,
    // 2026-12-14 連続スイープ 1941 #23: 分離カーソルでリポスト側の
    // 境界 id が空のときは lte で含める。
    emptyIdInclusive = false
  ) => {
    const repostPostAnd: any[] = [...extraPostAnd];
    // 2026-11-21: ゴミ箱の投稿のリポストはフィードに出さない。
    repostPostAnd.push({ deletedAt: null });
    if (!isAdmin) {
      if (Object.keys(privateAccountFilter).length > 0) repostPostAnd.push(privateAccountFilter);
      if (Object.keys(visibilityWhere).length > 0) repostPostAnd.push(visibilityWhere);
    }
    const excludeIds = await getExcludeIds();
    if (excludeIds.size > 0) repostPostAnd.push({ authorId: { notIn: Array.from(excludeIds) } });
    const cursorWhere: any = cursorWhereFor(cursor, inclusive, emptyIdInclusive);
    // 2026-11-20 11:41 #4: リポスター側にも投稿側と同じ除外を当てる。
    // 従来は投稿の作者にしか除外が当たらず、ミュート/ブロック/
    // 「興味なし」したユーザーのリポスト行が残っていた。自分自身は
    // 除外しない (自分のリポスト行まで消えるため)。
    const reposterExcludeIds = await getReposterExcludeIds();
    const reposterNotIn = Array.from(reposterExcludeIds).filter((id) => id !== meId);
    const repostWhere: any = {
      userId: {
        in: [...allowedAuthorIds, ...(meId ? [meId] : [])],
        ...(reposterNotIn.length > 0 ? { notIn: reposterNotIn } : {}),
      },
      ...cursorWhere,
    };
    if (repostPostAnd.length > 0) repostWhere.post = { is: { AND: repostPostAnd } };
    return prisma.repost.findMany({
      where: repostWhere,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take,
      include: { post: { include: includeWithMe }, user: { select: authorSelect } },
    });
  };

  // 投稿とリポスト行を _sortAt (投稿日時 / リポスト日時) で混ぜる。
  // 同じ投稿が投稿としてもリポストとしても出る場合は、情報の多い
  // リポスト版 (repostedBy 付き) を 1 件だけ残す。
  const mergeFeedPosts = (posts: any[], reposts: any[]) => {
    const byId = new Map<string, any>();
    for (const p of posts) byId.set(p.id, { ...p, _sortAt: p.createdAt });
    for (const r of reposts) {
      if (!r.post) continue;
      byId.set(r.post.id, { ...r.post, repostedBy: r.user, repostId: r.id, _sortAt: r.createdAt });
    }
    return [...byId.values()].sort((a, b) => new Date(b._sortAt).getTime() - new Date(a._sortAt).getTime());
  };

  // 2026-12-04 連続スイープ 1141 #5: バッチをまたいだ重複除去。
  // mergeFeedPosts は1バッチ内しか畳まないため、2バッチ目以降で同じ投稿が
  // 素の投稿として再登場し、リポスト行と素の投稿の2行が1ページに並びうる。
  // 投稿 id でバッチ横断に重複除去し、リポスト行を優先して残す
  // (先に素の行が入っていて後からリポスト行が来たら置き換える)。
  const dedupeIntoCollected = (collected: any[], seenIds: Set<string>, batch: any[]) => {
    for (const item of batch) {
      if (seenIds.has(item.id)) {
        if (item.repostedBy) {
          const idx = collected.findIndex((c) => c.id === item.id);
          if (idx >= 0 && !collected[idx].repostedBy) collected[idx] = item;
        }
        continue;
      }
      seenIds.add(item.id);
      collected.push(item);
    }
    // 2026-12-10 連続スイープ 1941 #8: 置き換えたリポスト行の _sortAt
    // (リポスト時刻) は素の投稿時刻より新しく、置き換え位置より上にある行
    // より新しい場合があるため、その場置き換えのままではページ内の並び順が
    // 崩れる。バッチごとに _sortAt (無ければ createdAt) 降順へ並べ直す。
    // カーソルは生バッチの split カーソルから進めるため並べ直しと矛盾しない。
    // 末尾行は並べ直し後の最古行になり、nextCursorId (last.repostId || last.id、
    // 1141 #6) の意味も変わらない。
    collected.sort(
      (a, b) => new Date(b._sortAt || b.createdAt).getTime() - new Date(a._sortAt || a.createdAt).getTime()
    );
  };

  if (scope === "search") {
    // 保存した検索と同じ上限 200 文字。
    // 2026-12-13 連続スイープ 2341 #53: 超過は無言で切り捨てず 400
    // (切り捨てると別クエリの結果が返る)。
    const raw = (searchParams.get("q") || "").trim();
    if (raw.length > 200) {
      return NextResponse.json({ error: "検索クエリは200文字までです" }, { status: 400 });
    }
    if (!raw) return NextResponse.json({ items: [], hasMore: false, nextCursor: null, nextCursorId: null });
    // 検索は最大 5 バッチ×200 件の重いクエリのため、ユーザーごとに 30 回/分に制限する。
    // 未ログイン時は IP 別のバケットにする (全員共有の "anon" だと 1 人の連打で全員 429 になる)。
    if (isRateLimited(`post-search:${meId ?? `ip:${getClientIp(req.headers)}`}`, 30, 60_000)) {
      return NextResponse.json({ error: "検索が多すぎます。少し待ってください" }, { status: 429 });
    }
    // 2026-12-13 連続スイープ 0741 #35: 投稿検索にも feedHide (興味なし)
    // を効かせる。作者単位は getReposterExcludeIds (ミュート／ブロック＋
    // feedHide 作者)、投稿単位は下の buildWhere で除く。from: 存在確認も
    // 同じ除外集合を使う。
    const excludeIds = Array.from(await getReposterExcludeIds());
    const searchHiddenPostIds = meId
      ? (await prisma.feedHide.findMany({ where: { userId: meId }, select: { postId: true } }).catch(() => [] as { postId: string | null }[]))
          .map((h) => h.postId)
          .filter(Boolean) as string[]
      : [];
    // 高度な検索の演算子: from:ユーザー名 / has:image|video|media|link|poll / since:YYYY-MM-DD /
    // until:YYYY-MM-DD / #ハッシュタグ。残りは本文の部分一致。
    // 2026-11-21 B2: from:"John Doe" の引用符付き表示名に対応する。
    // 空白で割る前に引用符付き from: を抜き出しておく (割ると
    // from:"John と Doe" に分裂して表示名が拾えないため)。
    let from: string | null = null;
    let searchText = raw;
    const fromQuoted = raw.match(/from:"([^"]+)"/i) || raw.match(/from:'([^']+)'/i);
    if (fromQuoted) {
      // 2026-11-28 0741 #11: 先頭の @ は除去する (from:@"alice" でも同じ)。
      // 2026-12-14 連続スイープ 2341 #22: from:@" / from:"  " のような
      // 空の from は無言で条件なし (通常フィード返却) にせず 400。
      from = fromQuoted[1].trim().replace(/^@/, "").trim() || null;
      if (!from) {
        return NextResponse.json({ error: "from: の後にユーザー名を入力してください（例: from:名前）" }, { status: 400 });
      }
      searchText = raw.replace(fromQuoted[0], " ");
    }
    // 2026-11-28 日次 #9: "..." の引用符フレーズは 1 トークンとして抜き出す。
    // 閉じていない引用符は未対応演算子と同じく 400 で知らせる。
    const { phrases, rest, unmatchedQuote } = extractQuotedPhrases(searchText);
    if (unmatchedQuote) {
      return NextResponse.json({ error: "引用符 \"...\" または '...' は閉じて入力してください（例: \"hello world\"）" }, { status: 400 });
    }
    searchText = rest;
    const tokens = searchText.split(/\s+/).filter(Boolean);
    // 2026-12-12 連続スイープ 2341 #37: 検索条件の総数に上限を付ける。
    // 従来は 200 字で最大約100トークン×4箇所の contains 条件を
    // 未ログインでも投げられた。演算子 (from:/has:/since:/#タグ)・
    // 引用符フレーズ・from:"表示名" も1件と数え、合計10件まで。
    const searchConditionCount = tokens.length + phrases.length + (fromQuoted ? 1 : 0);
    if (searchConditionCount > 10) {
      return NextResponse.json(
        { error: `検索条件は10件までです（現在${searchConditionCount}件）。条件を減らしてください` },
        { status: 400 }
      );
    }
    const text: string[] = [];
    // 2026-11-22 0741 #29: has: は複数指定可（AND で絞る）。has:media は
    // image|video と同義。未対応の has: は黙ってリテラル検索にせず
    // エラーを返す（0 件で困惑する無言の失敗を防ぐ）。
    const hasSet = new Set<string>();
    const unknownHas: string[] = [];
    let since: Date | null = null;
    let until: Date | null = null;
    const tags: string[] = [];
    // 2026-11-22 1541 #15: 存在しない日付 (2026-02-30 等) は Date が
    // 翌月に繰り上げるため、月日の範囲を先に検証し、不正なら 400 を返す。
    const parseJstDate = (str: string, endOfDay: boolean): Date | null => {
      const [y, m, d] = str.split("-").map(Number);
      if (m < 1 || m > 12 || d < 1 || d > new Date(Date.UTC(y, m, 0)).getUTCDate()) return null;
      const dt = new Date(`${str}T${endOfDay ? "23:59:59.999" : "00:00:00"}+09:00`);
      return Number.isNaN(dt.getTime()) ? null : dt;
    };
    for (const t of tokens) {
      const fm = t.match(/^from:(.+)$/i);
      // 2026-11-23 設定班 0741 #9: from: が複数あると従来は単一変数の
      // 上書きで最後の1つだけ有効になっていた (無言で1つ目が捨てられる)。
      // 2つ目が出たら 400 で知らせる。
      if (fm) {
        if (from !== null) {
          return NextResponse.json({ error: `from: は1つまで指定できます: ${t}` }, { status: 400 });
        }
        // 2026-11-28 0741 #11: 先頭の @ は除去する (from:@alice でも同じ)。
        // 2026-12-14 連続スイープ 2341 #22: from:@ だけの空 from は
        // 無言で条件なしにせず 400 (メッセージ検索・サーバー検索と同じ)。
        from = fm[1].replace(/^@/, "");
        if (!from) {
          return NextResponse.json({ error: "from: の後にユーザー名を入力してください（例: from:名前）" }, { status: 400 });
        }
        continue;
      }
      const hm = t.match(/^has:(image|video|link|poll|media)$/i);
      if (hm) { hasSet.add(hm[1].toLowerCase()); continue; }
      const hum = t.match(/^has:(.+)$/i);
      if (hum) { unknownHas.push(t); continue; }
      // 2026-12-16 連続スイープ 0741 #19: Since:/UNTIL: も from:/has: と
      // 同じく大小文字を問わず受ける (従来は未対応演算子エラー)。
      const sm = t.match(/^since:(\d{4}-\d{2}-\d{2})$/i);
      // 2026-11-21 B2: 日付境界は JST (+09:00) で解釈する。UTC だと
      // since: は当日 0〜9 時の投稿を拾わず、until: は翌日 9 時まで含みすぎる。
      if (sm) { if (since !== null) return NextResponse.json({ error: `since: は1つまで指定できます: ${t}` }, { status: 400 }); const d = parseJstDate(sm[1], false); if (!d) return NextResponse.json({ error: `日付が正しくありません: ${sm[1]}` }, { status: 400 }); since = d; continue; }
      const um = t.match(/^until:(\d{4}-\d{2}-\d{2})$/i);
      if (um) { if (until !== null) return NextResponse.json({ error: `until: は1つまで指定できます: ${t}` }, { status: 400 }); const d = parseJstDate(um[1], true); if (!d) return NextResponse.json({ error: `日付が正しくありません: ${um[1]}` }, { status: 400 }); until = d; continue; }
      // 2026-11-23 設定班 0741 #9: 0埋めなしの日付 (since:2026-1-5 等) は
      // 従来は正規表現に合わずリテラル検索に落ちていた。日付形式が
      // 崩れている since:/until: は 400 で知らせる。
      if (/^since:/i.test(t) || /^until:/i.test(t)) {
        return NextResponse.json({ error: `日付は YYYY-MM-DD 形式で入力してください: ${t}（例: since:2026-01-05）` }, { status: 400 });
      }
      // 2026-11-23 設定班 0741 #9: X風の未対応演算子 (min_faves: / filter: /
      // lang: / to: 等) は従来は黙ってリテラル検索になり、ほぼ0件で困惑
      // させていた。has: と同じく 400 で知らせる。URL (https://...) と
      // 時刻 (12:30 等) は演算子ではないため対象外。
      if (/^[a-zA-Z][a-zA-Z0-9_]*:/.test(t) && !t.includes("://")) {
        return NextResponse.json({ error: `対応していない検索演算子です: ${t}（使えるのは from: / has:image / has:video / has:media / has:link / has:poll / since:YYYY-MM-DD / until:YYYY-MM-DD / #タグ）` }, { status: 400 });
      }
      // 2026-11-22 0741 #27: 全角 ＃ (U+FF03) もハッシュタグとして扱う。
      if ((t.startsWith("#") || t.startsWith("＃")) && t.length > 1) {
        // 2026-12-12 連続スイープ 2341 #42: 51文字以上はタグとして
        // 扱わない (抽出・トレンド・タグページの上限50文字と統一)。
        if (t.length - 1 > 50) {
          return NextResponse.json({ error: "ハッシュタグは50文字までです（51文字以上はタグとして扱われません）" }, { status: 400 });
        }
        tags.push(t.slice(1));
        continue;
      }
      text.push(t);
    }
    // 2026-11-28 日次 #9: 引用符フレーズは 1 つの contains 条件にする
    // （"hello world" は "hello world" を含む投稿にだけヒットする）。
    text.push(...phrases);
    if (unknownHas.length > 0) {
      return NextResponse.json(
        { error: `対応していない has: 演算子です: ${unknownHas.join(" ")}（使えるのは has:image / has:video / has:media / has:link / has:poll）` },
        { status: 400 }
      );
    }
    // 2026-12-07 連続スイープ 2341 #18: 逆転した日付範囲は 400 で知らせる。
    // 従来は不可能な範囲が無言で 0件になっていた。
    if (since && until && since > until) {
      return NextResponse.json({ error: "since: が until: より後の日付になっています" }, { status: 400 });
    }
    // 2026-12-14 連続スイープ 2341 #22: 有効な検索条件が1つも残らない
    // クエリ (空白だけの引用符フレーズ等) は通常フィード (最新50件) を
    // 無言で返さず 400 で知らせる。
    if (text.length === 0 && tags.length === 0 && hasSet.size === 0 && !from && !since && !until) {
      return NextResponse.json({ error: "検索条件を入力してください（キーワード / from:名前 / #タグ / has:image など）" }, { status: 400 });
    }
    // 2026-12-07 連続スイープ 2341 #19: from: に存在しないユーザーを
    // 指定したら 400 で知らせる。従来は無言で空になり、タイプミスが
    // 「該当投稿ゼロ」に見えていた。
    // 2026-12-12 日次 検索 #8: 完全一致があれば完全一致を優先し、無ければ
    // 部分一致にフォールバックする（ハイブリッド）。23:41 #4 の意図
    // （フルネーム入力時に同姓の他人を混ぜない）を維持しつつ、
    // from:山田 のような部分名も 400 にせず救済する。部分一致で複数人
    // に当たる場合は全員の投稿を返す（1 人絞り・400 は却下。メッセージ
    // 検索側と同型）。存在確認と検索条件は同じ述語を使うこと。
    // 2026-12-12 連続スイープ 2341 #39: 存在確認にも除外集合
    // (ミュート/双方向ブロック) を当てる。従来は除外対象でも存在すれば
    // 200 (0件)・不存在なら 400 で区別でき、存在確認に使えた。
    // 除外対象だけに当たる場合は不存在と同じ 400 にする。
    let fromMatchMode: "exact" | "contains" | null = null;
    if (from) {
      const exactUser = await prisma.user.findFirst({
        where: {
          ...(excludeIds.length > 0 ? { id: { notIn: excludeIds } } : {}),
          OR: [{ username: { equals: from, mode: "insensitive" } }, { displayName: { equals: from, mode: "insensitive" } }],
        },
        select: { id: true },
      });
      if (exactUser) {
        fromMatchMode = "exact";
      } else {
        const partialUser = await prisma.user.findFirst({
          where: {
            ...(excludeIds.length > 0 ? { id: { notIn: excludeIds } } : {}),
            OR: [{ username: { contains: escapeLikePattern(from), mode: "insensitive" } }, { displayName: { contains: escapeLikePattern(from), mode: "insensitive" } }],
          },
          select: { id: true },
        });
        if (!partialUser) {
          return NextResponse.json({ error: `ユーザーが見つかりません: ${from}` }, { status: 400 });
        }
        fromMatchMode = "contains";
      }
    }
    // visibleRootFilter は非管理者向けに AND を含むため、タグ条件と合成する。
    const rootAnd: any[] = Array.isArray((visibleRootFilter as any).AND) ? [...(visibleRootFilter as any).AND] : [];
    // 2026-11-20 07:41 #19: 複数語は各トークンを AND で contains 検索する。
    // 従来は " " 結合したフレーズ一致のみで、「A B」と検索しても A と B を
    // 別々に含む投稿がヒットしなかった。
    // 2026-11-21 B2: 本文だけでなく引用文・投票文も検索対象にする
    // (ミュートワード判定と同じ 3 箇所を見る)。
    const textCond = (t: string) => ({
      OR: [
        { content: { contains: escapeLikePattern(t), mode: "insensitive" } },
        quoteMatchWhere({ content: { contains: escapeLikePattern(t), mode: "insensitive" } }),
        { poll: { question: { contains: escapeLikePattern(t), mode: "insensitive" } } },
        { poll: { options: { some: { label: { contains: escapeLikePattern(t), mode: "insensitive" } } } } },
      ],
    });
    // 2026-11-22 0741 #27: タグ条件は半角 # と全角 ＃ の両方にヒットさせる
    // （＃IVE で書いた投稿も #IVE の検索で拾う）。
    const and: any[] = [...rootAnd, ...tags.map((tag) => ({ OR: [{ content: { contains: `#${escapeLikePattern(tag)}`, mode: "insensitive" } }, { content: { contains: `＃${escapeLikePattern(tag)}`, mode: "insensitive" } }, quoteMatchWhere({ content: { contains: `#${escapeLikePattern(tag)}`, mode: "insensitive" } }), quoteMatchWhere({ content: { contains: `＃${escapeLikePattern(tag)}`, mode: "insensitive" } })] })), ...text.map(textCond)];
    // 複合カーソル (createdAt, id) + 50 件集まるまで繰り返し取得。
    // has:image/video/link は添付の拡張子・本文の URL で判定するため JS で
    // 後処理する。1 バッチでは 50 件に届かないことがあるので、生の取得位置
    // (最後の生ポスト) でカーソルを進めながら最大 5 バッチまで繰り返す。
    const buildWhere = (cursor: { createdAt: Date; id: string } | null) => {
      const w: any = {
        ...(and.length ? { AND: and } : {}),
        ...(excludeIds.length > 0 ? { authorId: { notIn: excludeIds } } : {}),
        ...(from
          ? {
              author: {
                // 2026-12-12 日次 検索 #8: 存在確認と同じ述語を使う
                // （完全一致があれば equals、無ければ contains）。
                // contains のとき複数人に当たれば全員の投稿が対象になる。
                OR:
                  fromMatchMode === "exact"
                    ? [
                        { username: { equals: from, mode: "insensitive" } },
                        { displayName: { equals: from, mode: "insensitive" } },
                      ]
                    : [
                        { username: { contains: escapeLikePattern(from), mode: "insensitive" } },
                        { displayName: { contains: escapeLikePattern(from), mode: "insensitive" } },
                      ],
              },
            }
          : {}),
        ...(since || until ? { createdAt: { ...(since ? { gte: since } : {}), ...(until ? { lte: until } : {}) } } : {}),
        ...(hasSet.has("poll") ? { poll: { isNot: null } } : {}),
        // 2026-12-13 連続スイープ 0741 #35: 投稿単位の feedHide。
        ...(searchHiddenPostIds.length > 0 ? { id: { notIn: searchHiddenPostIds } } : {}),
      };
      if (cursor) {
        const cursorCond = cursor.id
          ? { OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }] }
          : { createdAt: { lt: cursor.createdAt } };
        w.AND = [...(Array.isArray(w.AND) ? w.AND : []), cursorCond];
      }
      return w;
    };
    const PAGE_SIZE = 50;
    // P1-4 (2026-11-19 軽量化): 検索分岐の走査上限を下げる。
    // 従来は BATCH_SIZE 200 × MAX_BATCHES 5 で最大 1000 件を include 付きで
    // 取得して JS で絞っていた。100 × 5 で最大 500 件にする。
    // has:image/video/link・ミュートワードの後処理は残す(DB では判定困難)。
    const BATCH_SIZE = 100;
    const MAX_BATCHES = 5;
    let cursor: { createdAt: Date; id: string } | null =
      cursorDate ? { createdAt: cursorDate, id: cursorIdParam || "" } : null;
    const collected: any[] = [];
    // 2026-11-22 2341 #15: #タグ演算子は単語境界で判定する。DB の contains
    // `#tag` だけだと `#cats` や `#cathedral` もヒットするため、ハッシュタグ
    // スコープと同じ境界付き正規表現で後処理する。
    // 2026-12-13 連続スイープ 2341 #54: 記号入りタグ (#foo-bar 等) も
    // エスケープして境界判定する。従来は文字種フィルタで外れ contains
    // のままだったため #foo-barista にも前方一致で誤ヒットした。
    // 後続がタグ文字・ハイフンなら別タグの前方一致として弾く。
    const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const tagRes = tags.map(
      // 2026-11-22 0741 #27: 全角 ＃ のタグも境界付きで判定する。
      // 2026-12-16 連続スイープ 0741 #16: 前境界も抽出側
      // (mentions.ts HASHTAG_RE) と同じ否定後読みを付ける (C#cat や
      // URL フラグメント内の #tag に当たっていた)。
      (t) => new RegExp(`(?<![A-Za-z0-9_/#＃])[#＃]${escapeRegExp(t)}(?![\\p{L}\\p{N}_-])`, "iu")
    );
    const tagOk = (p: any) => {
      // 2026-12-07 連続スイープ 2341 #20: 引用先の本文の #タグも見る。
      // 従来は本文だけで、引用した投稿が #タグ検索から漏れていた。
      // 2026-12-12 連続スイープ 1541 #3: ただし見られない引用先の
      // #タグでは一致させない (本文側の #cats 等の前方一致で DB を
      // 通った投稿が、隠れた引用先の #cat で境界判定を通るのを防ぐ)。
      const quoteVisible = canViewQuote(p);
      return tagRes.every(
        (re) => re.test(p.content || "") || (quoteVisible && re.test(p.quotePost?.content || ""))
      );
    };
    // 2026-12-12 連続スイープ 1541 #3: 各検索語は本文・投票・
    // 「見られる引用先」のどれかで一致した場合だけ残す (DB 条件の
    // quoteMatchWhere と二重に判定する)。本文自体で一致した投稿は従来どおり。
    const textOk = (p: any) => {
      if (text.length === 0) return true;
      const quoteVisible = canViewQuote(p);
      const own = (p.content || "").toLowerCase();
      const pollText = p.poll
        ? `${p.poll.question || ""} ${(p.poll.options || []).map((o: any) => o.label || "").join(" ")}`.toLowerCase()
        : "";
      const quote = quoteVisible ? (p.quotePost?.content || "").toLowerCase() : "";
      return text.every((t) => {
        const needle = t.toLowerCase();
        return own.includes(needle) || pollText.includes(needle) || quote.includes(needle);
      });
    };
    // has:image/video/link は添付の拡張子・本文の URL で判定するため JS で後処理する。
    // 2026-11-22 0741 #29: has: は複数指定可（AND）。has:media は image|video。
    const URL_RE = /https?:\/\/\S+/;
    const hasFilter = (p: any) => {
      if (hasSet.size === 0 || (hasSet.size === 1 && hasSet.has("poll"))) return true;
      // 2026-11-22 2341 #17: 引用先のリンク・画像も判定対象にする。
      // リンクが引用先にしかない投稿が has:link から漏れていた。
      // 2026-12-12 連続スイープ 1541 #3: 見られない引用先の添付・
      // リンクでも has: を一致させない (引用本文と同じ存在オラクル)。
      const quoteVisible = canViewQuote(p);
      const urls = [
        ...(p.images || []),
        ...(p.imageUrl ? [p.imageUrl] : []),
        ...(quoteVisible ? p.quotePost?.images || [] : []),
        ...(quoteVisible && p.quotePost?.imageUrl ? [p.quotePost.imageUrl] : []),
      ];
      const isImage = urls.some((u) => getAttachmentKind(u) === "image");
      const isVideo = urls.some((u) => getAttachmentKind(u) === "video");
      if (hasSet.has("image") && !isImage) return false;
      if (hasSet.has("video") && !isVideo) return false;
      if (hasSet.has("media") && !isImage && !isVideo) return false;
      if (hasSet.has("link") && !(URL_RE.test(p.content) || (quoteVisible && URL_RE.test(p.quotePost?.content || "")))) return false;
      return true;
    };
    // 2026-11-22 2341 #12: バッチが枯渇したかどうかで hasMore を決める
    // (リストTLと同じ方式)。返却件数で判定すると、後処理で弾かれた分だけ
    // 「もっと見る」が消えて古い一致投稿に到達できなくなる。
    let exhausted = false;
    for (let b = 0; b < MAX_BATCHES && collected.length < PAGE_SIZE; b++) {
      const found = await prisma.post.findMany({
        where: buildWhere(cursor),
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: BATCH_SIZE,
        include: includeWithMe,
      });
      if (found.length === 0) {
        exhausted = true;
        break;
      }
      cursor = { createdAt: found[found.length - 1].createdAt, id: found[found.length - 1].id };
      collected.push(...found.filter((p) => hasFilter(p) && !isMutedPost(p) && tagOk(p) && textOk(p)));
      if (found.length < BATCH_SIZE) {
        exhausted = true;
        break;
      }
    }
    const page = collected.slice(0, PAGE_SIZE);
    await applyReactionSummaries(page, meId);
    await loadBookmarksFor(page);
    // 2026-12-08 連続スイープ 0741 #6: 返信件数を可視件数に寄せる
    // （フィード末尾と同じ。ブロック／ミュート／鍵アカ・公開範囲で絞る）。
    await applyVisibleReplyCounts(page, meId, isAdmin, allowedAuthorIds, closeFriendOwnerIds, shapeExcludedIds);
    // 2026-11-22 2341 #12 追加修正: hasMore は収集済みの余りも見る。
    // BATCH_SIZE(100) > PAGE_SIZE(50) のため、1 バッチで 60 件集まって
    // 生枯渇したとき、返却 50 件の余り 10 件が hasMore=false で到達不能に
    // なっていた。余りがあるときのカーソルはページ末尾の収集済みアイテム
    // (生カーソルだと余り分がスキップされる)。余りが無ければ生カーソル。
    // 2026-11-28 0741 #13: 0 件のときは hasMore を false にしていたが、
    // 2026-12-12 連続スイープ 2341 #35 でクライアントがサーバー返却の
    // 生カーソル (nextCursor) を保持して使うようになったため、0 件でも
    // 未枯渇なら hasMore=true＋生カーソルを返し、次回で確実に前進させる
    // (非表示行が 250 件超並ぶと古い一致に到達できなかった)。
    const hasMore = collected.length > PAGE_SIZE || !exhausted;
    const pageCursor =
      collected.length > PAGE_SIZE
        ? { createdAt: page[PAGE_SIZE - 1].createdAt, id: page[PAGE_SIZE - 1].id }
        : cursor;
    return NextResponse.json({
      items: page.map(shape),
      hasMore,
      nextCursor: hasMore && pageCursor ? pageCursor.createdAt.toISOString() : null,
      nextCursorId: hasMore && pageCursor ? pageCursor.id : null,
    });
  }

  if (scope === "hashtag") {
    // 2026-12-12 連続スイープ 2341 #42: 51文字以上はタグとして扱わない
    // (抽出・トレンドの上限50文字と統一)。従来は 50 字で切り詰めていた
    // ため、51文字タグのページが別の50文字タグの投稿を返しえた。
    // 切り詰めず、空結果を返す (無制限の contains も投げない)。
    const tag = (searchParams.get("tag") || "").trim().replace(/^[#＃]/, "").toLowerCase();
    if (!tag || tag.length > 50) return NextResponse.json({ items: [], hasMore: false, nextCursor: null, nextCursorId: null });
    // ReDoS 対策: tag を正規表現に補間するため、文字種を限定する。
    // 2026-11-28 日次 #13: 不正なタグ文字は空結果ではなく 400 で知らせる。
    // 従来は [] を返していたため、タグページが「まだありません」と誤表示した。
    if (!/^[\p{L}\p{N}_]+$/u.test(tag)) return NextResponse.json({ error: "使えない文字が含まれています" }, { status: 400 });
    const excludeIds = Array.from(await getExcludeIds());
    // 2026-11-23 0341 #7: ハッシュタグにも feedHide (興味なし) を適用する
    // (他スコープと同じく作者単位・投稿単位の両方)。
    let hashtagHiddenAuthorIds: string[] = [];
    let hashtagHiddenPostIds: string[] = [];
    if (meId) {
      const hides = await prisma.feedHide.findMany({ where: { userId: meId }, select: { postId: true, authorId: true } }).catch(() => [] as { postId: string | null; authorId: string | null }[]);
      hashtagHiddenAuthorIds = hides.map((h) => h.authorId).filter(Boolean) as string[];
      hashtagHiddenPostIds = hides.map((h) => h.postId).filter(Boolean) as string[];
    }
    const hashtagNotAuthors = [...excludeIds, ...hashtagHiddenAuthorIds];
    const where: any = {
      OR: [
        { content: { contains: `#${escapeLikePattern(tag)}`, mode: "insensitive" } },
        { content: { contains: `＃${escapeLikePattern(tag)}`, mode: "insensitive" } },
        // 2026-12-09 連続スイープ 1541 #9: 引用先の本文の #タグも見る
        // （検索スコープの 2341 #20 と同形）。従来は本文だけで、#タグを
        // 含む投稿を引用した投稿がタグページから漏れていた。
        quoteMatchWhere({ content: { contains: `#${escapeLikePattern(tag)}`, mode: "insensitive" } }),
        quoteMatchWhere({ content: { contains: `＃${escapeLikePattern(tag)}`, mode: "insensitive" } }),
      ],
      ...visibleRootFilter,
      ...(hashtagNotAuthors.length > 0 ? { authorId: { notIn: hashtagNotAuthors } } : {}),
      ...(hashtagHiddenPostIds.length > 0 ? { id: { notIn: hashtagHiddenPostIds } } : {}),
    };
    // 2026-12-16 連続スイープ 0741 #16: 前境界も抽出側 (mentions.ts
    // HASHTAG_RE) と同じ否定後読みを付ける (C#cat・URL断片の誤ヒット防止)。
    const tagRe = new RegExp(`(?<![A-Za-z0-9_/#＃])[#＃]${tag}(?![\\p{L}\\p{N}_])`, "iu");
    // 複合カーソル (createdAt, id) + 正規表現フィルタで弾かれる分を補うため、
    // 50 件集まるまで繰り返し取得する (生の取得位置でカーソルを進める)。
    const PAGE_SIZE = 50;
    const BATCH_SIZE = 50;
    const MAX_BATCHES = 5;
    let cursor: { createdAt: Date; id: string } | null =
      cursorDate ? { createdAt: cursorDate, id: cursorIdParam || "" } : null;
    const collected: any[] = [];
    // 2026-11-22 2341 #12: バッチが枯渇したかどうかで hasMore を決める
    // (リストTL・検索スコープと同じ方式)。返却件数で判定すると、
    // 正規表現フィルタで弾かれた分だけ「もっと見る」が消える。
    let exhausted = false;
    for (let b = 0; b < MAX_BATCHES && collected.length < PAGE_SIZE; b++) {
      const batchWhere: any = { ...where };
      if (cursor) {
        const cursorCond = cursor.id
          ? { OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }] }
          : { createdAt: { lt: cursor.createdAt } };
        batchWhere.AND = [...(Array.isArray(batchWhere.AND) ? batchWhere.AND : []), cursorCond];
      }
      const found = await prisma.post.findMany({
        where: batchWhere,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: BATCH_SIZE,
        include: includeWithMe,
      });
      if (found.length === 0) {
        exhausted = true;
        break;
      }
      cursor = { createdAt: found[found.length - 1].createdAt, id: found[found.length - 1].id };
      // 2026-12-09 連続スイープ 1541 #9: 引用先の本文の #タグも見る
      // （検索スコープの tagOk と同形）。
      // 2026-12-12 連続スイープ 1541 #3: 見られない引用先の #タグでは
      // 一致させない (検索スコープの tagOk と同形)。
      collected.push(
        ...found.filter(
          (p) =>
            (tagRe.test(p.content || "") || (canViewQuote(p) && tagRe.test(p.quotePost?.content || ""))) &&
            !isMutedPost(p)
        )
      );
      if (found.length < BATCH_SIZE) {
        exhausted = true;
        break;
      }
    }
    const filtered = collected.slice(0, PAGE_SIZE);
    await applyReactionSummaries(filtered, meId);
    await loadBookmarksFor(filtered);
    // 2026-12-08 連続スイープ 0741 #6: 返信件数を可視件数に寄せる
    // （フィード末尾と同じ。ブロック／ミュート／鍵アカ・公開範囲で絞る）。
    await applyVisibleReplyCounts(filtered, meId, isAdmin, allowedAuthorIds, closeFriendOwnerIds, shapeExcludedIds);
    // 2026-11-22 2341 #12 追加修正: 検索スコープと同じく、収集済みの余りも
    // hasMore に含め、余りがあるときのカーソルはページ末尾の収集済みアイテム
    // にする (生カーソルだと、フィルタで弾かれた分と合わせて余り分が消える)。
    // 2026-12-12 連続スイープ 2341 #35: 検索スコープと同じく、0 件でも
    // 未枯渇なら hasMore=true＋生カーソルを返す (クライアントが
    // nextCursor を保持して前進する)。
    const hasMore = collected.length > PAGE_SIZE || !exhausted;
    const pageCursor =
      collected.length > PAGE_SIZE
        ? { createdAt: filtered[PAGE_SIZE - 1].createdAt, id: filtered[PAGE_SIZE - 1].id }
        : cursor;
    return NextResponse.json({
      items: filtered.map(shape),
      hasMore,
      nextCursor: hasMore && pageCursor ? pageCursor.createdAt.toISOString() : null,
      nextCursorId: hasMore && pageCursor ? pageCursor.id : null,
    });
  }

  if (scope === "ids") {
    const idsParam = searchParams.get("ids") || "";
    const ids = [...new Set(idsParam.split(",").map((s) => s.trim()).filter(Boolean))];
    if (ids.some((id) => id.length > 128)) {
      return NextResponse.json({ error: "ids が不正です" }, { status: 400 });
    }
    if (ids.length === 0) return NextResponse.json([]);
    // F5: 件数制限。無制限の IN クエリを防ぐため 100 件まで。
    // 400 にした理由: 黙って切り捨てると呼び出し側が欠落に気づかず
    // ピン留め等が一部表示されないため、明示的なエラーで分割を促す。
    if (ids.length > 100) {
      return NextResponse.json({ error: "ids は 100 件までです" }, { status: 400 });
    }
    // B4: 従来はミュート/ブロック除外がなく、ブロックした相手のピン留め投稿が返っていた
    const excludeIds = Array.from(await getExcludeIds());
    const found = await prisma.post.findMany({
      where: {
        id: { in: ids },
        ...visibleRootFilter,
        ...(excludeIds.length > 0 ? { authorId: { notIn: excludeIds } } : {}),
      },
      include: includeWithMe,
    });
    const byId = new Map(found.map((p) => [p.id, p]));
    let ordered = ids.map((id) => byId.get(id)).filter((p): p is typeof found[number] => !!p);
    // 2026-11-20 19:41 #7: ミュートワードと「興味なし」(feedHide) も適用する。
    // 従来は ordered をそのまま返し、ミュートした単語入りのピン留め投稿が表示された。
    ordered = notMuted(ordered);
    if (meId) {
      const hides = await prisma.feedHide
        .findMany({ where: { userId: meId }, select: { postId: true, authorId: true } })
        .catch(() => [] as { postId: string | null; authorId: string | null }[]);
      const hiddenPostIds = new Set(hides.map((h) => h.postId).filter(Boolean));
      const hiddenAuthorIds = new Set(hides.map((h) => h.authorId).filter(Boolean));
      ordered = ordered.filter((p: any) => !hiddenPostIds.has(p.id) && !hiddenAuthorIds.has(p.authorId));
    }
    await applyReactionSummaries(ordered, meId);
    // 2026-12-08 0341 #1: 返信件数を可視件数に寄せる (おすすめ分岐と同型)。
    await applyVisibleReplyCounts(ordered, meId, isAdmin, allowedAuthorIds, closeFriendOwnerIds, shapeExcludedIds);
    await loadBookmarksFor(ordered);
    return NextResponse.json(ordered.map(shape));
  }

  if (scope === "replies") {
    if (!userId) return NextResponse.json([]);
    const target = await prisma.user.findUnique({ where: { id: userId }, select: { isPrivate: true } });
    if (!target) return NextResponse.json([]);
    const canView = canViewPrivateAccount({ meId, isAdmin, authorId: userId, authorPrivate: target.isPrivate, allowedAuthorIds });
    if (!canView) return NextResponse.json([]);
    // B4: ミュート/ブロックした相手の返信一覧は返さない
    if ((await getExcludeIds()).has(userId)) return NextResponse.json([]);
    // 2026-11-23 0341 #8: 返信タブにも投稿単位の feedHide を適用する
    // (user スコープと同じ hiddenPostIds フィルタ)。
    const replyHiddenPostIds = meId
      ? (await prisma.feedHide.findMany({ where: { userId: meId }, select: { postId: true } }).catch(() => [] as { postId: string | null }[])).map((h) => h.postId).filter(Boolean) as string[]
      : [];
    // 複合カーソル (createdAt, id)。visibilityWhere は { OR } を返すため、
    // カーソル条件は AND で包んで合成する (where.OR を上書きしない)。
    // 19:41 #2: ミュートワードで弾かれる分を補うため、50 件集まるまで
    // 最大 5 バッチ繰り返し取得する (検索・ハッシュタグと同じ方式)。
    const buildWhere = (cursor: { createdAt: Date; id: string } | null) => {
      const w: any = { authorId: userId, parentId: { not: null }, ...visibilityWhere, ...(replyHiddenPostIds.length > 0 ? { id: { notIn: replyHiddenPostIds } } : {}) };
      if (cursor) {
        if (cursor.id) {
          w.AND = [{ OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }] }];
        } else {
          w.createdAt = { lt: cursor.createdAt };
        }
      }
      return w;
    };
    const PAGE_SIZE = 50;
    const BATCH_SIZE = takeN(PAGE_SIZE);
    const MAX_BATCHES = 5;
    let cursor: { createdAt: Date; id: string } | null =
      cursorDate ? { createdAt: cursorDate, id: cursorIdParam || "" } : null;
    const collected: any[] = [];
    // 2026-12-17 日次 #8: いいねタブと同じサーバーカーソル方式。
    // 5 バッチ全てミュート当たると 0 件＋hasMore:false で古い返信に
    // 到達できなかったため、未枯渇なら表示0件でも hasMore:true＋
    // 生カーソル (nextCursor/nextCursorId) を返す。
    let repliesExhausted = false;
    // 2026-11-28 0341 #18: take+1 (51 件) まで集めてサーバー主導の hasMore を返す
    // (ちょうど 50 件で「もっと見る」が空振りするのを防ぐ)。
    for (let b = 0; b < MAX_BATCHES && collected.length < PAGE_SIZE + 1; b++) {
      const found = await prisma.post.findMany({
        where: buildWhere(cursor),
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: BATCH_SIZE,
        include: {
          ...includeWithMe,
          parent: { select: { id: true, authorId: true, visibility: true, deletedAt: true, author: { select: authorSelect } } },
        },
      });
      if (found.length === 0) {
        repliesExhausted = true;
        break;
      }
      cursor = advanceRawCursor(found);
      collected.push(...notMuted(found));
      if (found.length < BATCH_SIZE) {
        repliesExhausted = true;
        break;
      }
    }
    // 11:41 #2: ミュートワードに当たる返信を除く (補充ループで 50 件まで集める)。
    const visibleReplies = collected.slice(0, PAGE_SIZE);
    await applyReactionSummaries(visibleReplies, meId);
    // 2026-12-08 0341 #1: 返信件数を可視件数に寄せる (おすすめ分岐と同型)。
    await applyVisibleReplyCounts(visibleReplies, meId, isAdmin, allowedAuthorIds, closeFriendOwnerIds, shapeExcludedIds);
    await loadBookmarksFor(visibleReplies);
    const replyExcludedIds = await getExcludeIds();
    const shaped = visibleReplies.map((p: any) => {
      // 親が削除済み・不可視のときは親作者を出さない (詳細 GET の
      // replyToUsername / parent と同じ判定)。返信自体が見えても
      // 親作者の username・プロフィールが漏れる経路だった。
      const parentVisible =
        !!p.parent &&
        !p.parent.deletedAt &&
        canViewPrivateAccount({
          meId,
          isAdmin,
          authorId: p.parent.authorId,
          authorPrivate: p.parent.author?.isPrivate,
          allowedAuthorIds,
        }) &&
        canViewPost({
          meId,
          isAdmin,
          authorId: p.parent.authorId,
          visibility: p.parent.visibility,
          followingIds: allowedAuthorIds,
          closeFriendOwnerIds,
        }) &&
        !replyExcludedIds.has(p.parent.authorId);
      return {
        ...shape(p),
        parent: parentVisible ? { id: p.parent.id, author: p.parent.author } : null,
        replyToUsername: parentVisible ? p.parent.author?.username : undefined,
      };
    });
    const repliesHasMore = collected.length > PAGE_SIZE || !repliesExhausted;
    // 余りがあるときはページ末尾、無く未枯渇なら生カーソル
    // (生カーソルだと余り分が消えるため。いいねタブと同じ)。
    const repliesPageCursor =
      collected.length > PAGE_SIZE
        ? { createdAt: visibleReplies[PAGE_SIZE - 1].createdAt, id: visibleReplies[PAGE_SIZE - 1].id }
        : cursor;
    return NextResponse.json({
      posts: shaped,
      hasMore: repliesHasMore,
      nextCursor: repliesHasMore && repliesPageCursor ? new Date(repliesPageCursor.createdAt).toISOString() : null,
      nextCursorId: repliesHasMore && repliesPageCursor ? repliesPageCursor.id : null,
    });
  }

  if (scope === "bookmarks") {
    if (!meId) return NextResponse.json({ error: "未認証" }, { status: 401 });
    // P1-13: フォルダ (folder=未指定/All なら全フォルダ) と本文検索 (q) での絞り込み。
    const folderParam = (searchParams.get("folder") || "").trim();
    const q = (searchParams.get("q") || "").trim();
    if (folderParam.length > 30 || q.length > 200) {
      return NextResponse.json({ error: "パラメータが不正です" }, { status: 400 });
    }
    // 複合カーソルはブックマーク自体 (createdAt, id)。可視性フィルタで弾かれる分を
    // 補うため、投稿 50 件集まるまで繰り返し取得する (生の取得位置でカーソルを進める)。
    const PAGE_SIZE = 50;
    const BATCH_SIZE = 50;
    const MAX_BATCHES = 5;
    let cursor: { createdAt: Date; id: string } | null =
      cursorDate ? { createdAt: cursorDate, id: cursorIdParam || "" } : null;
    const kept: { bookmark: any; post: any }[] = [];
    // 2026-11-23 0341 #6: ブックマークもサーバー駆動の hasMore を返す
    // (従来は返さず、クライアントが件数で判定していたため、ブロック等で
    // 弾かれた分だけ 50 件に届かず奥が読めなかった)。
    let bookmarkExhausted = false;
    // 2026-11-20 19:41 #4: ブックマーク一覧にもブロック/ミュート除外を適用する。
    // 従来は canViewPrivateAccount / canViewPost / ミュートワードだけ見ており、
    // ブックマーク後に作者をブロック/ミュートしても全文が表示され続けた。
    const bookmarkExcludeIds = await getExcludeIds();
    // 2026-12-13 連続スイープ 0741 #35: ブックマーク一覧にも feedHide
    // (興味なし。作者単位・投稿単位の両方) を効かせる。
    const bookmarkHides = await prisma.feedHide
      .findMany({ where: { userId: meId }, select: { postId: true, authorId: true } })
      .catch(() => [] as { postId: string | null; authorId: string | null }[]);
    const bookmarkHiddenAuthorIds = new Set(bookmarkHides.map((h) => h.authorId).filter(Boolean));
    const bookmarkHiddenPostIds = new Set(bookmarkHides.map((h) => h.postId).filter(Boolean));
    // 2026-12-13 連続スイープ 2341 #41: 可視条件を DB where へ移す。
    // 従来は取得後に JS で弾いていたため、一致が全て不可視でも
    // items:[]＋hasMore:true になり、不可視投稿の存在が漏れた
    // (検索・フォルダ絞り込みの両方)。JS 側の判定は二重チェック
    // として残す (ミュートワードの引用文・投票文分など)。
    const bookmarkNotAuthorIds = [
      ...Array.from(bookmarkExcludeIds),
      ...Array.from(bookmarkHiddenAuthorIds),
    ] as string[];
    const bookmarkPostWhere: any = {
      AND: [
        { deletedAt: null },
        ...(Object.keys(visibleRootFilter).length > 0 ? [visibleRootFilter] : []),
        ...(q ? [{ content: { contains: escapeLikePattern(q), mode: "insensitive" as const } }] : []),
        ...(bookmarkNotAuthorIds.length > 0
          ? [{ authorId: { notIn: bookmarkNotAuthorIds } }]
          : []),
        ...(bookmarkHiddenPostIds.size > 0
          ? [{ id: { notIn: Array.from(bookmarkHiddenPostIds) as string[] } }]
          : []),
        ...(mutedWords.length > 0
          ? [
              {
                // 2026-12-16 連続スイープ 0741 #17: 自分の投稿は自分の
                // ミュートワードで隠さない (isMutedPost の例外を DB 条件
                // にも入れる。従来は DB 側で一律除外され、自分の投稿の
                // ブックマークだけ消えていた)。
                OR: [
                  { authorId: meId },
                  {
                    NOT: mutedWords
                      .slice(0, 100)
                      .map((w) => ({ content: { contains: escapeLikePattern(w), mode: "insensitive" as const } })),
                  },
                ],
              },
            ]
          : []),
      ],
    };
    for (let b = 0; b < MAX_BATCHES && kept.length < PAGE_SIZE; b++) {
      const where: any = {
        userId: meId,
        ...(folderParam && folderParam !== "all" ? { folder: folderParam } : {}),
        post: bookmarkPostWhere,
      };
      if (cursor) {
        where.OR = cursor.id
          ? [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }]
          : [{ createdAt: { lt: cursor.createdAt } }];
      }
      const batch = await prisma.bookmark.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: BATCH_SIZE,
        include: { post: { include: includeWithMe } },
      });
      if (batch.length === 0) {
        bookmarkExhausted = true;
        break;
      }
      cursor = { createdAt: batch[batch.length - 1].createdAt, id: batch[batch.length - 1].id };
      for (const bm of batch) {
        if (!bm.post) continue;
        const p: any = bm.post;
        // 2026-12-12 連続スイープ 0741 #2: ゴミ箱行きの投稿を弾く。
        // 従来は deletedAt を見ず、ゴミ箱へ送った投稿が本文付きで残った
        // （1541 #1 いいねタブの双子漏れ）。
        if (p.deletedAt) continue;
        if (!canViewPrivateAccount({ meId, isAdmin, authorId: p.authorId, authorPrivate: p.author?.isPrivate, allowedAuthorIds })) continue;
        if (!canViewPost({ meId, isAdmin, authorId: p.authorId, visibility: p.visibility, followingIds: allowedAuthorIds, closeFriendOwnerIds })) continue;
        if (bookmarkExcludeIds.has(p.authorId)) continue;
        if (bookmarkHiddenAuthorIds.has(p.authorId) || bookmarkHiddenPostIds.has(p.id)) continue;
        // 11:41 #2: ミュートワードに当たる投稿をブックマーク一覧からも除く。
        if (isMutedPost(p)) continue;
        kept.push({ bookmark: bm, post: p });
        // 余りは次ページのカーソルに使うため、バッチ内では 50 件で止めない
        // (途中で止めると生カーソルが未精査の行を飛ばしてしまう)。
      }
      if (batch.length < BATCH_SIZE) {
        bookmarkExhausted = true;
        break;
      }
    }
    const pairs = kept.slice(0, PAGE_SIZE);
    const posts = pairs.map((x) => x.post);
    await applyReactionSummaries(posts, meId);
    // 2026-12-08 0341 #1: 返信件数を可視件数に寄せる (おすすめ分岐と同型)。
    await applyVisibleReplyCounts(posts, meId, isAdmin, allowedAuthorIds, closeFriendOwnerIds, shapeExcludedIds);
    // ブックマーク一覧の投稿はすべて自分が保存済みのため、全件取得なしでフラグを立てる
    bookmarkedIds = new Set(posts.map((p: any) => p.id));
    // P1-13: フォルダ移動 UI 用に、各投稿のフォルダも返す
    const metaByPost = new Map(pairs.map((x) => [x.post.id, x.bookmark]));
    const bookmarkHasMore = kept.length > PAGE_SIZE || !bookmarkExhausted;
    // 余りがあるときの次カーソルはページ末尾のブックマーク (生カーソルだと余り分が消える)。
    const bookmarkPageCursor =
      kept.length > PAGE_SIZE
        ? kept[PAGE_SIZE - 1].bookmark
        : cursor;
    return NextResponse.json({
      posts: posts.map((p) => ({
        ...shape(p),
        bookmarkFolder: (metaByPost.get(p.id) as any)?.folder ?? "default",
        // カーソル用: ブックマーク自体の日時・id (投稿の日時ではない)。
        bookmarkCreatedAt: (metaByPost.get(p.id) as any)?.createdAt ?? null,
        bookmarkId: (metaByPost.get(p.id) as any)?.id ?? null,
      })),
      hasMore: bookmarkHasMore,
      nextCursor: bookmarkHasMore && bookmarkPageCursor ? new Date(bookmarkPageCursor.createdAt).toISOString() : null,
      nextCursorId: bookmarkHasMore && bookmarkPageCursor ? bookmarkPageCursor.id : null,
    });
  }

  if (scope === "likes") {
    if (!userId) return NextResponse.json([]);
    // 2026-11-23 0341 #3: likes だけ無かった対象アカウントの鍵チェックを
    // 他3スコープ (replies/media/user) と同じく先頭に入れる。
    const likeTarget = await prisma.user.findUnique({ where: { id: userId }, select: { isPrivate: true } });
    if (!likeTarget) return NextResponse.json({ posts: [], hasMore: false });
    if (!canViewPrivateAccount({ meId, isAdmin, authorId: userId, authorPrivate: likeTarget.isPrivate, allowedAuthorIds })) {
      return NextResponse.json({ posts: [], hasMore: false });
    }
    // B4: ミュート/ブロックした相手のいいね一覧は返さない (user/replies/media と同じ)。
    // 2026-12-10 連続スイープ 0741 #1: 従来は鍵チェックのみで、ブロックした
    // 相手のいいねタブがブロックされた閲覧者に見えていた。
    if (userId !== meId && (await getExcludeIds()).has(userId)) {
      return NextResponse.json({ posts: [], hasMore: false });
    }
    // 複合カーソル (createdAt, id)。並びは「いいねした日時」順のため、
    // カーソルはリアクションの createdAt / id を使う (投稿の日時ではない)。
    const likeBaseWhere: any = { userId, emoji: "❤️" };
    const likeCursorWhere = (cursor: { createdAt: Date; id: string } | null): any => {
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
    // B4 (修正): ミュート/ブロック・鍵アカ・可視性の除外を Prisma 側で行う。
    // 従来は 50 件取ってから JS で除外していたため、除外が多いと 50 件未満しか
    // 返らず「もっと見る」が出ない行き止まりになっていた。PostReaction.post は
    // onDelete: Cascade のため、フィルタ済みの 50 件はそのまま可視 50 件になる。
    const excludeIds = await getExcludeIds();
    const postAnd: any[] = [];
    if (!isAdmin) {
      if (Object.keys(privateAccountFilter).length > 0) postAnd.push(privateAccountFilter);
      if (Object.keys(visibilityWhere).length > 0) postAnd.push(visibilityWhere);
    }
    if (excludeIds.size > 0) postAnd.push({ authorId: { notIn: Array.from(excludeIds) } });
    // 2026-11-21 B8 #3: feedHide（興味なし）も適用する（recommended/ids と同じ）。
    if (meId) {
      const likeHides = await prisma.feedHide.findMany({ where: { userId: meId }, select: { postId: true, authorId: true } }).catch(() => [] as { postId: string | null; authorId: string | null }[]);
      const likeHiddenAuthorIds = likeHides.map((h) => h.authorId).filter(Boolean);
      const likeHiddenPostIds = likeHides.map((h) => h.postId).filter(Boolean);
      if (likeHiddenAuthorIds.length > 0) postAnd.push({ authorId: { notIn: likeHiddenAuthorIds } });
      if (likeHiddenPostIds.length > 0) postAnd.push({ id: { notIn: likeHiddenPostIds } });
    }
    // 2026-12-11 連続スイープ 1541 #1: ゴミ箱投稿をいいねタブから除く。
    // postAnd に deletedAt: null が無く、ネスト include には Prisma 拡張が
    // 効かないため、ゴミ箱行きの投稿が「いいね」タブに残っていた
    // (0741 #1 の投稿タブ・リポスト漏れと同型)。
    postAnd.push({ deletedAt: null });
    if (postAnd.length > 0) likeBaseWhere.post = { is: { AND: postAnd } };
    // 2026-11-23 0341 #5: ミュートワードで弾かれる分を補うため、他スコープと
    // 同じ 5 バッチの補充ループにする (従来は 1 回の取得だけで、ミュートが多いと
    // 50 件に届かず hasMore=false で奥のいいねが読めなくなっていた)。
    // サーバー駆動の hasMore: 51 件目 (可視) があれば次ページあり。バッチが
    // 枯渇したときは false。余りがあるときのカーソルはページ末尾のリアクション。
    const LIKE_PAGE_SIZE = 50;
    const LIKE_MAX_BATCHES = 5;
    let likeCursor: { createdAt: Date; id: string } | null =
      cursorDate ? { createdAt: cursorDate, id: cursorIdParam || "" } : null;
    const visibleReactions: any[] = [];
    let likeExhausted = false;
    for (let b = 0; b < LIKE_MAX_BATCHES && visibleReactions.length <= LIKE_PAGE_SIZE; b++) {
      const batch = await prisma.postReaction.findMany({
        where: { ...likeBaseWhere, ...likeCursorWhere(likeCursor) },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: takeN(51),
        include: { post: { include: includeWithMe } },
      });
      if (batch.length === 0) {
        likeExhausted = true;
        break;
      }
      likeCursor = { createdAt: batch[batch.length - 1].createdAt, id: batch[batch.length - 1].id };
      visibleReactions.push(...batch.filter((r) => r.post && !isMutedPost(r.post)));
      if (batch.length < takeN(51)) {
        likeExhausted = true;
        break;
      }
    }
    const hasMore = visibleReactions.length > LIKE_PAGE_SIZE || !likeExhausted;
    const page = visibleReactions.slice(0, LIKE_PAGE_SIZE);
    // 余りがあるときの次ページカーソルはページ末尾のリアクション (生カーソルだと
    // 余り分がスキップされる)。余りが無ければ生カーソル (hasMore=false なら未使用)。
    const likePageCursor =
      visibleReactions.length > LIKE_PAGE_SIZE
        ? { createdAt: page[LIKE_PAGE_SIZE - 1].createdAt, id: page[LIKE_PAGE_SIZE - 1].id }
        : likeCursor;
    const posts = page.map((r) => r.post);
    await applyReactionSummaries(posts, meId);
    // 2026-12-08 0341 #1: 返信件数を可視件数に寄せる (おすすめ分岐と同型)。
    await applyVisibleReplyCounts(posts, meId, isAdmin, allowedAuthorIds, closeFriendOwnerIds, shapeExcludedIds);
    await loadBookmarksFor(posts);
    // カーソル用に「いいねした日時」とリアクション id を付ける
    // (PostReaction は (userId, postId, emoji) が unique のため 1 投稿 1 件)。
    const reactionByPostId = new Map(page.filter((r) => r.post).map((r) => [r.postId, r]));
    return NextResponse.json({
      posts: posts.map((p) => ({
        ...shape(p),
        likedAt: reactionByPostId.get(p.id)?.createdAt ?? null,
        likeReactionId: reactionByPostId.get(p.id)?.id ?? null,
      })),
      hasMore,
      nextCursor: hasMore && likePageCursor ? likePageCursor.createdAt.toISOString() : null,
      nextCursorId: hasMore && likePageCursor ? likePageCursor.id : null,
    });
  }

  // P1-13: プロフィールのメディアタブ用。画像付きの投稿だけを返す。
  if (scope === "media") {
    if (!userId) return NextResponse.json([]);
    const target = await prisma.user.findUnique({ where: { id: userId }, select: { isPrivate: true } });
    if (!target) return NextResponse.json([]);
    const canView = canViewPrivateAccount({ meId, isAdmin, authorId: userId, authorPrivate: target.isPrivate, allowedAuthorIds });
    if (!canView) return NextResponse.json([]);
    // B4: ミュート/ブロックした相手のメディア一覧は返さない
    if (userId !== meId && (await getExcludeIds()).has(userId)) return NextResponse.json([]);
    // 2026-11-23 0341 #8: メディアタブにも投稿単位の feedHide を適用する。
    const mediaHiddenPostIds = meId
      ? (await prisma.feedHide.findMany({ where: { userId: meId }, select: { postId: true } }).catch(() => [] as { postId: string | null }[])).map((h) => h.postId).filter(Boolean) as string[]
      : [];
    // 複合カーソル (createdAt, id)。
    // 19:41 #2: ミュートワードで弾かれる分を補うため、50 件集まるまで
    // 最大 5 バッチ繰り返し取得する (検索・ハッシュタグと同じ方式)。
    const buildWhere = (cursor: { createdAt: Date; id: string } | null) => {
      const w: any = {
        authorId: userId,
        ...(mediaHiddenPostIds.length > 0 ? { id: { notIn: mediaHiddenPostIds } } : {}),
        // 注意: buildVisibilityWhere は { OR: [...] } を返すため、画像条件の OR と
        // 直接マージすると可視性条件が上書きされて限定投稿が漏れる。AND で包む。
        AND: [
          visibilityWhere,
          { OR: [{ images: { isEmpty: false } }, { imageUrl: { not: null } }] },
        ],
      };
      if (cursor) {
        if (cursor.id) {
          w.AND.push({ OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }] });
        } else {
          w.createdAt = { lt: cursor.createdAt };
        }
      }
      return w;
    };
    const PAGE_SIZE = 50;
    const BATCH_SIZE = takeN(PAGE_SIZE);
    const MAX_BATCHES = 5;
    let cursor: { createdAt: Date; id: string } | null =
      cursorDate ? { createdAt: cursorDate, id: cursorIdParam || "" } : null;
    const collected: any[] = [];
    // 2026-12-17 日次 #8: 返信タブと同じく未枯渇なら表示0件でも
    // hasMore:true＋生カーソルを返す (ミュートの壁越え)。
    let mediaExhausted = false;
    // 2026-11-22 1541 #17: 51 件集めて hasMore を決める (likes タブと同じ)。
    // ちょうど 50 件で「もっと見る」が空振りするのを防ぐ。
    for (let b = 0; b < MAX_BATCHES && collected.length < PAGE_SIZE + 1; b++) {
      const found = await prisma.post.findMany({
        where: buildWhere(cursor),
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: BATCH_SIZE,
        include: includeWithMe,
      });
      if (found.length === 0) {
        mediaExhausted = true;
        break;
      }
      cursor = advanceRawCursor(found);
      collected.push(...notMuted(found));
      if (found.length < BATCH_SIZE) {
        mediaExhausted = true;
        break;
      }
    }
    // 11:41 #2: ミュートワードに当たる投稿を除く (補充ループで 50 件まで集める)。
    const visibleMedia = collected.slice(0, PAGE_SIZE);
    await applyReactionSummaries(visibleMedia, meId);
    // 2026-12-08 0341 #1: 返信件数を可視件数に寄せる (おすすめ分岐と同型)。
    await applyVisibleReplyCounts(visibleMedia, meId, isAdmin, allowedAuthorIds, closeFriendOwnerIds, shapeExcludedIds);
    await loadBookmarksFor(visibleMedia);
    const mediaHasMore = collected.length > PAGE_SIZE || !mediaExhausted;
    const mediaPageCursor =
      collected.length > PAGE_SIZE
        ? { createdAt: visibleMedia[PAGE_SIZE - 1].createdAt, id: visibleMedia[PAGE_SIZE - 1].id }
        : cursor;
    return NextResponse.json({
      posts: visibleMedia.map(shape),
      hasMore: mediaHasMore,
      nextCursor: mediaHasMore && mediaPageCursor ? new Date(mediaPageCursor.createdAt).toISOString() : null,
      nextCursorId: mediaHasMore && mediaPageCursor ? mediaPageCursor.id : null,
    });
  }

  // SNS-1: ショート動画フィード用。動画付きの投稿だけを返す。
  // 動画判定は拡張子ベース (getAttachmentKind) のため Prisma 側では絞り込めず、
  // JS でフィルタして 50 件集まるまでページを繰り返す (検索の has:video と同じ方式)。
  // attachmentMeta に kind はあるが旧データは null のため、拡張子判定が唯一確実。
  // 他スコープと同じ複合カーソル (createdAt, id)・可視性/ミュート/ブロック条件。
  // レスポンスは他スコープと同じ投稿配列 (cursor + cursorId で次ページ)。
  if (scope === "video") {
    const excludeIds = await getExcludeIds();
    // 2026-11-21 B8 #3: feedHide（興味なし）も適用する（recommended/ids と同じ）。
    const videoHides = meId
      ? await prisma.feedHide.findMany({ where: { userId: meId }, select: { postId: true, authorId: true } }).catch(() => [] as { postId: string | null; authorId: string | null }[])
      : [];
    const videoHiddenAuthorIds = new Set(videoHides.map((h) => h.authorId).filter(Boolean));
    const videoHiddenPostIds = new Set(videoHides.map((h) => h.postId).filter(Boolean));
    const videoExcludedAuthors = new Set<string>([...excludeIds, ...videoHiddenAuthorIds]);
    const PAGE_SIZE = 50;
    const BATCH_SIZE = 100;
    const MAX_BATCHES = 5;
    let cursor: { createdAt: Date; id: string } | null =
      cursorDate ? { createdAt: cursorDate, id: cursorIdParam || "" } : null;
    const collected: any[] = [];
    // 2026-11-23 0341 #4: 走査上限での打ち切りをサーバー駆動の hasMore で返す
    // (従来は配列のみで、クライアントが件数で判定していたため、動画密度が低いと
    // 50 件未満で止まり奥の動画に到達できなかった)。
    let videoExhausted = false;
    for (let b = 0; b < MAX_BATCHES && collected.length < PAGE_SIZE; b++) {
      // 2026-11-21 B8 #8: 返信は動画フィードに入れない（他スコープと同じく
      // parentId: null を付ける）。
      const where: any = { ...visibleRootFilter, parentId: null };
      if (videoExcludedAuthors.size > 0) where.authorId = { notIn: Array.from(videoExcludedAuthors) };
      if (videoHiddenPostIds.size > 0) where.id = { notIn: Array.from(videoHiddenPostIds) };
      if (cursor) {
        const cursorCond = cursor.id
          ? { OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }] }
          : { createdAt: { lt: cursor.createdAt } };
        where.AND = [...(Array.isArray(where.AND) ? where.AND : []), cursorCond];
      }
      const found = await prisma.post.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: BATCH_SIZE,
        include: includeWithMe,
      });
      if (found.length === 0) {
        videoExhausted = true;
        break;
      }
      cursor = { createdAt: found[found.length - 1].createdAt, id: found[found.length - 1].id };
      collected.push(
        ...found.filter((p) => {
          // 11:41 #2: ミュートワードに当たる投稿を除く。
          if (isMutedPost(p)) return false;
          const urls = [...(p.images || []), ...(p.imageUrl ? [p.imageUrl] : [])];
          return urls.some((u) => getAttachmentKind(u) === "video");
        })
      );
      if (found.length < BATCH_SIZE) {
        videoExhausted = true;
        break;
      }
    }
    const page = collected.slice(0, PAGE_SIZE);
    await applyReactionSummaries(page, meId);
    // 2026-12-08 0341 #1: 返信件数を可視件数に寄せる (おすすめ分岐と同型)。
    await applyVisibleReplyCounts(page, meId, isAdmin, allowedAuthorIds, closeFriendOwnerIds, shapeExcludedIds);
    await loadBookmarksFor(page);
    const videoHasMore = collected.length > PAGE_SIZE || !videoExhausted;
    // 余りがあるときの次カーソルはページ末尾の収集済みアイテム。
    const videoPageCursor =
      collected.length > PAGE_SIZE
        ? { createdAt: page[PAGE_SIZE - 1].createdAt, id: page[PAGE_SIZE - 1].id }
        : cursor;
    return NextResponse.json({
      posts: page.map(shape),
      hasMore: videoHasMore,
      nextCursor: videoHasMore && videoPageCursor ? new Date(videoPageCursor.createdAt).toISOString() : null,
      nextCursorId: videoHasMore && videoPageCursor ? videoPageCursor.id : null,
    });
  }

  // P2-1: おすすめフィード (機械学習なしの重み付きランキング)。
  // 直近 7 日の「見られる投稿」だけを候補にし、フォロー/親しい友達・
  // エンゲージメント (いいね/リポスト/返信)・新しさの減衰でスコア化する。12 時間で半減する減衰 +
  // 日替わりジッターで、古いバズ投稿が何日も上に居座らず、日替わりで
  // 並びが少し入れ替わる。1 人の作者は 1 ページ 3 件まで。
  // おすすめは基本的に最新の投稿が流れる時系列フィード (2026-11-13 の要望)。
  // 従来は直近 200 件をエンゲージメント×減衰×ジッターで並べ替え、offset で
  // 切り出していたが、スコアが刻々と変わるため offset ページネーションが不安定で、
  // 投稿がページをまたいで欠落・重複していた (「数件で消える」原因)。
  // フォロー中タブと同じ複合カーソル (createdAt, id) の純粋な時系列にし、
  // 7日窓・作者キャップ・自分の投稿の除外もやめた。重複・欠落が起きない。
  if (scope === "recommended") {
    if (!meId) return NextResponse.json({ error: "未認証" }, { status: 401 });
    const excludeIds = await getExcludeIds();
    const hides = await prisma.feedHide.findMany({
      where: { userId: meId },
      select: { postId: true, authorId: true },
    });
    const hiddenAuthorIds = new Set(hides.map((h) => h.authorId).filter((id): id is string => !!id));
    const hiddenPostIds = new Set(hides.map((h) => h.postId).filter((id): id is string => !!id));
    // (スタブ Prisma では findMany の戻り値が unknown 扱いになり、配列リテラル
    // へのスプレッドで Set<string> の推論が壊れるため、命令的に組み立てる。
    // 生成クライアントでは各 id は常に string。)
    const excludedAuthors = new Set<string>();
    for (const id of excludeIds) if (typeof id === "string") excludedAuthors.add(id);
    for (const id of hiddenAuthorIds) if (typeof id === "string") excludedAuthors.add(id);
    // 2026-12-15: 自分自身は除外集合に入れない。
    excludedAuthors.delete(meId);
    hiddenAuthorIds.delete(meId);
    const where: any = {
      parentId: null,
      ...visibleRootFilter,
      authorId: { notIn: Array.from(excludedAuthors) },
      ...(hiddenPostIds.size > 0 ? { id: { notIn: Array.from(hiddenPostIds) } } : {}),
    };
    // カーソル条件は補充ループの中でバッチごとに付ける (下の batchWhere を参照)。
    // 2026-11-24 19:41 #5: 投稿用・リポスト用のカーソルを分ける。
    // 2026-12-14 連続スイープ 1941 #23: クライアントの cursorId は
    // "p:<投稿id>|r:<リポストid>" の分離形式で受け、各テーブルを自分の
    // 種別の id で排他的に辿る (境界ミリ秒に 51 件以上あっても進む)。
    // 旧形式の素の id のときだけ、従来通り初回バッチを両テーブルに
    // inclusive (createdAt <= T) で当てる。
    // 2バッチ目以降は各テーブルの生の最終行から進めた排他的カーソルを使う。
    const parsedCursorIds = parseFeedCursorIds(cursorIdParam);
    const splitCursor = !!cursorDate && parsedCursorIds.encoded;
    let postCursor: { createdAt: Date; id: string } | null = cursorDate
      ? { createdAt: cursorDate, id: splitCursor ? parsedCursorIds.postId : cursorIdParam || "" }
      : null;
    let repostCursor: { createdAt: Date; id: string } | null = cursorDate
      ? { createdAt: cursorDate, id: splitCursor ? parsedCursorIds.repostId : cursorIdParam || "" }
      : null;
    let firstBatch = !splitCursor;
    // リポスト元の除外 (Feed 非表示・ミュート/ブロック) もリポスト側に当てる。
    const repostExtraPostAnd: any[] = [];
    if (hiddenAuthorIds.size > 0) repostExtraPostAnd.push({ authorId: { notIn: Array.from(hiddenAuthorIds) } });
    if (hiddenPostIds.size > 0) repostExtraPostAnd.push({ id: { notIn: Array.from(hiddenPostIds) } });
    // 2026-11-28 0341 #4: おすすめにも汎用テールと同じ管理者アナウンスの
    // 先頭ブースト (1時間以内・5件まで) を適用する。初回ページのみ
    // (2ページ目以降はカーソルと矛盾するため時系列のまま)。
    // ブーストしたアナウンスは fill とリポスト側から除外する (二重表示防止)。
    // 2026-12-12 連続スイープ 0341 #3: ブースト済みアナウンスの除外は
    // カーソル有無に関係なく行う (汎用テールと同型)。従来は初回ページの
    // if (!cursorDate) の中だけで、2ページ目以降はブースト済みアナウンスが
    // 素の投稿・リポスト行として再取得され、1ページ目の素の行と重複表示
    // されることがあった。先頭へのブースト挿入自体は初回ページのみのまま。
    const announcementBoostCutoff = new Date(Date.now() - 60 * 60 * 1000);
    let boostedAnnouncements: any[] = [];
    if (!cursorDate) {
      boostedAnnouncements = await prisma.post.findMany({
        where: { ...where, isAnnouncement: true, createdAt: { gte: announcementBoostCutoff } },
        orderBy: { createdAt: "desc" },
        take: 5,
        include: includeWithMe,
      });
      const boostedIds = boostedAnnouncements.map((a) => a.id);
      if (boostedIds.length > 0) {
        where.id = { notIn: [...((where as any).id?.notIn ?? []), ...boostedIds] };
        repostExtraPostAnd.push({ id: { notIn: boostedIds } });
      }
    } else {
      // 2ページ目以降: 表示ブーストはしないが、除外だけは同じ集合で行う
      // (汎用テールの select id だけの取得と同じ。初回ページの挙動は不変)。
      const boosted = await prisma.post.findMany({
        where: { ...where, isAnnouncement: true, createdAt: { gte: announcementBoostCutoff } },
        orderBy: { createdAt: "desc" },
        take: 5,
        select: { id: true },
      });
      const boostedIds = boosted.map((a) => a.id);
      if (boostedIds.length > 0) {
        where.id = { notIn: [...((where as any).id?.notIn ?? []), ...boostedIds] };
        repostExtraPostAnd.push({ id: { notIn: boostedIds } });
      }
    }
    const visibleBoosted = notMuted(boostedAnnouncements);
    // 19:41 #2: ミュートワードで弾かれる分を補うため、50 件集まるまで
    // 最大 5 バッチ繰り返し取得する (検索・ハッシュタグと同じ方式)。
    // 2026-12-06 日次 #18: ブースト分込みで 51 件まで集め、サーバー主導の
    // hasMore を返す (scope=all と同じ。ちょうど 50 件で「もっと見る」が
    // 空振りするのを防ぐ)。
    const PAGE_SIZE = 50;
    const BATCH_SIZE = takeN(PAGE_SIZE);
    const MAX_BATCHES = 5;
    const collected: any[] = [];
    const seenCollectedIds = new Set<string>();
    // 2026-12-09 連続スイープ 1941 #1: バッチが枯渇したかどうかで hasMore を決める
    // (検索・ハッシュタグと同じ方式)。5 バッチ打ち切りで返却件数だけ見ると、
    // ミュートワードで弾かれた分だけ「もっと見る」が消えて奥の投稿に到達できなくなる。
    let exhausted = false;
    for (let b = 0; b < MAX_BATCHES && collected.length < PAGE_SIZE + 1 - visibleBoosted.length; b++) {
      const batchWhere: any = { ...where, ...cursorWhereFor(postCursor, firstBatch, splitCursor) };
      const [posts, reposts] = await Promise.all([
        prisma.post.findMany({
          where: batchWhere,
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: BATCH_SIZE,
          include: includeWithMe,
        }),
        // 03:41 #1: フォロー中 + 自分のリポスト行も混ぜる。
        fetchFeedReposts(repostCursor, BATCH_SIZE, repostExtraPostAnd, firstBatch, splitCursor),
      ]);
      firstBatch = false;
      if (posts.length === 0 && reposts.length === 0) {
        exhausted = true;
        break;
      }
      const batchMerged = mergeFeedPosts(posts, reposts);
      const split = advanceSplitCursors(posts, reposts);
      if (split.post) postCursor = split.post;
      if (split.repost) repostCursor = split.repost;
      dedupeIntoCollected(collected, seenCollectedIds, notMuted(batchMerged));
      if (posts.length < BATCH_SIZE && reposts.length < BATCH_SIZE) {
        exhausted = true;
        break;
      }
    }
    // 11:41 #2: ミュートワードに当たる投稿を除く (補充ループで 50 件まで集める)。
    const page = [...visibleBoosted, ...collected].slice(0, PAGE_SIZE);
    await applyReactionSummaries(page, meId);
    // 2026-12-08 0341 #1: おすすめ分岐にも可視返信件数の置き換えを適用する
    // (1941 #9 の修正が汎用テールにしか無く、既定タブは生件数のままだった)。
    await applyVisibleReplyCounts(page, meId, isAdmin, allowedAuthorIds, closeFriendOwnerIds, shapeExcludedIds);
    await loadBookmarksFor(page);
    // 2026-12-06 日次 #18: scope=all と同じ {items, hasMore, nextCursor,
    // nextCursorId} を返す。51 件目があれば次ページあり。
    // 2026-12-14 連続スイープ 1941 #23: カーソルはブースト分を除いた
    // 時系列部分の末尾から作る (ブースト済みアナウンスは次ページの
    // クエリから除外されるため、その id を境界に使うと未表示行を
    // 飛ばしうる)。
    const chronologicalPage = page.slice(Math.min(visibleBoosted.length, page.length));
    const last = chronologicalPage[chronologicalPage.length - 1] || page[page.length - 1];
    // 2026-12-13 日次 #27: 「おすすめ」が実質時系列だったため、取得済み
    // ページ内だけ簡易スコア (いいね/リポスト/返信＋新しさ減衰) で
    // 並べ替える。ページングのカーソルは並べ替え前の時系列末尾 (last)
    // のまま返すため、欠落・重複は起きない (過去に offset ランキングで
    // 欠落した問題の再発防止)。アナウンスのブースト分は先頭固定。
    const boostedCount = Math.min(visibleBoosted.length, page.length);
    const scoreOf = (p: any) => {
      const likes = (p.reactions || []).find((r: any) => r.emoji === "❤️")?.count || 0;
      const engagement = likes + (p._count?.reposts || 0) * 2 + (p._count?.replies || 0) * 1.5;
      const ageHours = Math.max(0, (Date.now() - new Date(p._sortAt || p.createdAt).getTime()) / 3_600_000);
      // 6時間で半減する減衰 × log エンゲージメント (新しさ優位を保つ)。
      // 2026-12-15: 投稿直後ボーナス (1時間で半減・最大+1.5)。
      // 無いと新着 (スコア1) が数時間前の反応付き投稿の下に埋まり、
      // 投稿しても見える範囲に出てこなかった。
      const freshBonus = 1.5 * Math.pow(0.5, ageHours / 1);
      // 2026-12-15 再修正: 自分の直近の投稿はおすすめでも先頭付近に
      // 残す。freshBonus だけでは反応の付いた数時間前の投稿群
      // (スコア3〜5) の下に沈み、投稿直後・再読込・更新のたびに
      // 「投稿したのにタイムラインに出ない」になっていた。
      // 投稿直後 +20、2時間で半減し、半日でほぼ消える。
      const ownBonus =
        meId && p.authorId === meId && !p.repostedBy
          ? 20 * Math.pow(0.5, ageHours / 2)
          : 0;
      return Math.pow(0.5, ageHours / 6) * (1 + Math.log1p(engagement)) + freshBonus + ownBonus;
    };
    const sortedPage = [
      ...page.slice(0, boostedCount),
      ...page.slice(boostedCount).sort((a, b) => scoreOf(b) - scoreOf(a)),
    ];
    return NextResponse.json({
      items: sortedPage.map((p) => shape(p)),
      // 2026-12-09 連続スイープ 1941 #1: 5 バッチで打ち切られても未枯渇なら
      // hasMore を true にする (検索・ハッシュタグと同じ形。0 件のときは false)。
      hasMore: page.length > 0 && ([...visibleBoosted, ...collected].length > PAGE_SIZE || !exhausted),
      nextCursor: last ? new Date(last._sortAt || last.createdAt).toISOString() : null,
      // 2026-12-14 連続スイープ 1941 #23: 投稿 id とリポスト id を
      // 分離して返す (境界時刻に表示された各種別の最小 id)。
      nextCursorId: last
        ? encodeFeedCursorId(
            chronologicalPage.length > 0
              ? feedCursorIdsAt(chronologicalPage, last._sortAt || last.createdAt)
              : { postId: last.id, repostId: "" }
          )
        : null,
    });
  }

  let where: any = { parentId: null, ...visibleRootFilter };
  if (scope === "following" && meId) {
    const follows = await prisma.follow.findMany({
      where: { followerId: meId },
      select: { followingId: true },
    });
    const ids = follows.map((f) => f.followingId);
    ids.push(meId);
    where.authorId = { in: ids };
  } else if (scope === "close" && meId) {
    // 「親しい友達」タイムライン: 自分が誰かから親しい友達に指定されていて、
    // かつその相手が visibility=close で書いた投稿を優先表示
    // 2026-11-20 19:41 #18: 自分の close 投稿も返す (following 分岐と同じく meId を追加)。
    const closeAuthors = Array.from(new Set([...closeFriendOwnerIds, meId]));
    where.authorId = { in: closeAuthors.length ? closeAuthors : ["__none__"] };
    where.visibility = "close";
  } else if (scope === "user" && userId) {
    const target = await prisma.user.findUnique({ where: { id: userId }, select: { isPrivate: true } });
    if (!target) return NextResponse.json([]);
    const canView = canViewPrivateAccount({ meId, isAdmin, authorId: userId, authorPrivate: target.isPrivate, allowedAuthorIds });
    if (!canView) return NextResponse.json([]);
    where.authorId = userId;
  }

  if (meId && scope !== "user") {
    const excludeIds = Array.from(await getExcludeIds()).filter((id) => id !== meId);
    if (excludeIds.length > 0) {
      where.authorId = where.authorId
        ? { in: (where.authorId.in || []).filter((id: string) => !excludeIds.includes(id)) }
        : { notIn: excludeIds };
    }
  }
  // 2026-11-23 1141 #1: 汎用テール (following/close/all) にも feedHide
  // (興味なし) を適用する。従来は recommended 分岐とリポスト側にしか無く、
  // タブ切替・リロードで隠した作者の投稿がフォロー中タブに復活していた。
  // 作者単位は where.authorId と合成し (in リストなら絞り、無ければ notIn)、
  // 投稿単位は where.id の notIn に入れる。リポスト側にも同じ除外を渡す。
  let genericHiddenAuthorIds: string[] = [];
  let genericHiddenPostIds: string[] = [];
  if (meId) {
    const hides = await prisma.feedHide.findMany({ where: { userId: meId }, select: { postId: true, authorId: true } }).catch(() => [] as { postId: string | null; authorId: string | null }[]);
    genericHiddenAuthorIds = (hides.map((h) => h.authorId).filter(Boolean) as string[]).filter((id) => id !== meId);
    genericHiddenPostIds = hides.map((h) => h.postId).filter(Boolean) as string[];
  }
  // 2026-11-23 19:41 #1: user スコープ (プロフィールの投稿タブ) では
  // where.authorId が裸の文字列 (対象ユーザー) のため、汎用合成の else
  // が notIn で上書きして他人の投稿を返してしまう。作者合成は user 以外
  // のスコープだけ行う (投稿単位の合成は user 分岐側で別途行う)。
  if (genericHiddenAuthorIds.length > 0 && scope !== "user") {
    if (where.authorId?.in) {
      where.authorId = { in: (where.authorId.in as string[]).filter((id: string) => !genericHiddenAuthorIds.includes(id)) };
    } else if (where.authorId?.notIn) {
      where.authorId = { notIn: [...(where.authorId.notIn as string[]), ...genericHiddenAuthorIds] };
    } else {
      where.authorId = { notIn: genericHiddenAuthorIds };
    }
  }
  if (genericHiddenPostIds.length > 0) {
    where.id = { notIn: genericHiddenPostIds };
  }
  const genericRepostExtraPostAnd: any[] = [];
  if (genericHiddenAuthorIds.length > 0) genericRepostExtraPostAnd.push({ authorId: { notIn: genericHiddenAuthorIds } });
  if (genericHiddenPostIds.length > 0) genericRepostExtraPostAnd.push({ id: { notIn: genericHiddenPostIds } });

  if (scope === "user" && userId) {
    // B4: ミュート/ブロックした相手のプロフィール投稿は返さない
    if (userId !== meId && (await getExcludeIds()).has(userId)) {
      return NextResponse.json([]);
    }
    // 複合カーソル (createdAt, id)。投稿タブは自作投稿 (投稿日時順) と
    // リポスト (リポスト日時順) を _sortAt で混ぜて並べるため、両方の
    // クエリに同じカーソルを当てる (id は投稿 id / リポスト id)。
    // B4 (修正): リポスト元の除外 (ミュート/ブロック・鍵アカ・可視性) を
    // Prisma 側で行う。従来は 50 件取ってから JS で除外していたため、
    // 除外が多いとマージ後の 50 件に届かず、次ページへ進めないことがあった。
    const excludeIds = await getExcludeIds();
    const repostPostAnd: any[] = [];
    if (!isAdmin) {
      if (Object.keys(privateAccountFilter).length > 0) repostPostAnd.push(privateAccountFilter);
      if (Object.keys(visibilityWhere).length > 0) repostPostAnd.push(visibilityWhere);
    }
    if (excludeIds.size > 0) repostPostAnd.push({ authorId: { notIn: Array.from(excludeIds) } });
    // 2026-12-11 連続スイープ 0741 #1: ゴミ箱の投稿のリポストは
    // プロフィール投稿タブにも出さない (fetchFeedReposts と同じ)。
    // 従来は deletedAt の条件が無く、削除した投稿をリポストしていた
    // 場合は本文がタブに残り続けた。
    repostPostAnd.push({ deletedAt: null });
    // 2026-11-21 B8 #3: feedHide（興味なし）の投稿単位フィルタを適用する
    // （recommended/ids と同じ）。作者単位は付けない（本人のプロフィール
    // の投稿タブのため）。リポスト行の投稿にも同じく当てる。
    const userHides = meId
      ? await prisma.feedHide.findMany({ where: { userId: meId }, select: { postId: true } }).catch(() => [] as { postId: string | null }[])
      : [];
    const userHiddenPostIds = userHides.map((h) => h.postId).filter(Boolean);
    if (userHiddenPostIds.length > 0) {
      where.id = { notIn: userHiddenPostIds };
      repostPostAnd.push({ id: { notIn: userHiddenPostIds } });
    }
    // 19:41 #2: ミュートワードで弾かれる分を補うため、50 件集まるまで
    // 最大 5 バッチ繰り返し取得する (検索・ハッシュタグと同じ方式)。
    // 2026-11-24 19:41 #5: 投稿用・リポスト用のカーソルを分ける
    // (advanceSplitCursors)。初期カーソルは初回バッチだけ両テーブルに
    // inclusive (createdAt <= T) で当てる (recommended 分岐の注記を参照)。
    const PAGE_SIZE = 50;
    const BATCH_SIZE = takeN(PAGE_SIZE);
    const MAX_BATCHES = 5;
    // 2026-12-17 日次 #8: 投稿タブもいいねタブと同じサーバー
    // カーソル方式にする。未枯渇で余りが無いときは投稿/リポスト
    // 別々の生カーソルを "p:<id>@<epochMs>|r:<id>@<epochMs>" と
    // 符号化して nextCursorId に返す (単一境界時刻に丸めると、
    // 新しい側の未走査区間を飛ばすため種別ごとに時刻も持つ)。
    // 旧形式の素の id は従来通り初回バッチ inclusive で受ける。
    const splitRaw = (cursorIdParam || "").match(/^p:([^|@]*)@(\d*)\|r:([^|@]*)@(\d*)$/);
    let postCursor: { createdAt: Date; id: string } | null = splitRaw
      ? splitRaw[2]
        ? { createdAt: new Date(Number(splitRaw[2])), id: splitRaw[1] }
        : cursorDate
          ? { createdAt: cursorDate, id: "" }
          : null
      : cursorDate
        ? { createdAt: cursorDate, id: cursorIdParam || "" }
        : null;
    let repostCursor: { createdAt: Date; id: string } | null = splitRaw
      ? splitRaw[4]
        ? { createdAt: new Date(Number(splitRaw[4])), id: splitRaw[3] }
        : cursorDate
          ? { createdAt: cursorDate, id: "" }
          : null
      : postCursor;
    let firstBatch = !splitRaw;
    const collected: any[] = [];
    const seenCollectedIds = new Set<string>();
    const reposter = await prisma.user.findUnique({ where: { id: userId }, select: authorSelect });
    // 2026-12-09 連続スイープ 1941 #1 の残り (プロフィール投稿タブ):
    // バッチが枯渇したかどうかで hasMore を決める (おすすめ分岐と同じ形)。
    // 5 バッチ打ち切りで返却件数だけ見ると、ミュートワードで弾かれた分だけ
    // hasMore が消えて奥の投稿に到達できなくなる。
    let userExhausted = false;
    let userPostExhausted = false;
    let userRepostExhausted = false;
    // 2026-11-28 0341 #18: take+1 (51 件) まで集めてサーバー主導の hasMore を返す
    // (ちょうど 50 件で「もっと見る」が空振りするのを防ぐ)。
    for (let b = 0; b < MAX_BATCHES && collected.length < PAGE_SIZE + 1; b++) {
      const cursorWhere: any = cursorWhereFor(postCursor, firstBatch && !!cursorDate);
      const repostCursorWhere: any = cursorWhereFor(repostCursor, firstBatch && !!cursorDate);
      const repostWhere: any = { userId, ...repostCursorWhere };
      if (repostPostAnd.length > 0) repostWhere.post = { is: { AND: repostPostAnd } };
      const [authored, reposts] = await Promise.all([
        prisma.post.findMany({ where: { ...where, ...cursorWhere }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: BATCH_SIZE, include: includeWithMe }),
        prisma.repost.findMany({
          where: repostWhere,
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: BATCH_SIZE,
          include: { post: { include: includeWithMe } },
        }),
      ]);
      firstBatch = false;
      if (authored.length < BATCH_SIZE) userPostExhausted = true;
      if (reposts.length < BATCH_SIZE) userRepostExhausted = true;
      if (authored.length === 0 && reposts.length === 0) {
        userExhausted = true;
        break;
      }
      // _sortAt は残す: リポストはリポスト日時で並ぶため、クライアントが
      // 次ページのカーソルを作るのに投稿の createdAt では足りない。
      const batchMerged = [
        ...authored.map((p) => ({ ...p, _sortAt: p.createdAt })),
        ...reposts
          .filter((r) => r.post)
          .map((r) => ({ ...r.post, repostedBy: reposter, repostId: r.id, _sortAt: r.createdAt })),
      ].sort((a, b) => new Date(b._sortAt).getTime() - new Date(a._sortAt).getTime());
      const split = advanceSplitCursors(authored, reposts);
      if (split.post) postCursor = split.post;
      if (split.repost) repostCursor = split.repost;
      dedupeIntoCollected(collected, seenCollectedIds, notMuted(batchMerged));
      if (authored.length < BATCH_SIZE && reposts.length < BATCH_SIZE) {
        userExhausted = true;
        break;
      }
    }

    const merged = collected.slice(0, PAGE_SIZE);
    await applyReactionSummaries(merged, meId);
    // 2026-12-08 0341 #1: 返信件数を可視件数に寄せる (おすすめ分岐と同型)。
    await applyVisibleReplyCounts(merged, meId, isAdmin, allowedAuthorIds, closeFriendOwnerIds, shapeExcludedIds);
    await loadBookmarksFor(merged);

    // 2026-12-17 日次 #8: 表示0件でも未枯渇なら hasMore:true＋
    // 生カーソルを返し、ミュートの壁を越えて奥へ辿れるようにする
    // (いいねタブと同じ)。余りがあるときは従来通り表示末尾の
    // 単一カーソル (初回 inclusive＋クライアント重複除去)。
    const userHasMore = collected.length > PAGE_SIZE || !userExhausted;
    const userLast = merged[merged.length - 1];
    const userUseRawCursor = collected.length <= PAGE_SIZE && !userExhausted;
    const encodeRawSide = (c: { createdAt: Date; id: string } | null) =>
      c ? `${c.id}@${new Date(c.createdAt).getTime()}` : "@";
    return NextResponse.json({
      posts: merged.map(shape),
      hasMore: userHasMore,
      nextCursor: !userHasMore
        ? null
        : userUseRawCursor
          ? new Date(
              Math.min(
                postCursor ? new Date(postCursor.createdAt).getTime() : Infinity,
                repostCursor ? new Date(repostCursor.createdAt).getTime() : Infinity
              )
            ).toISOString()
          : userLast
            ? new Date(userLast._sortAt || userLast.createdAt).toISOString()
            : null,
      nextCursorId: !userHasMore
        ? null
        : userUseRawCursor
          ? `p:${encodeRawSide(userPostExhausted && !postCursor ? null : postCursor)}|r:${encodeRawSide(userRepostExhausted && !repostCursor ? null : repostCursor)}`
          : userLast
            ? userLast.repostId || userLast.id
            : null,
    });
  }

  const PAGE_SIZE = 50;
  const BATCH_SIZE = takeN(PAGE_SIZE);
  const MAX_BATCHES = 5;
  // 2026-11-22 1541 #18: scope=all (探索の「最新の投稿」) だけ 51 件集めて
  // hasMore を決める。ちょうど 50 件で「もっと見る」が空振りするのを防ぐ。
  // 2026-12-06 日次 #18: following も同じく 51 件集める (おすすめは専用
  // ブランチで同じ方式)。2026-12-11 連続スイープ 1941 #3: close も
  // 51 件集める (従来は 50 件までで、ちょうど 50 件のとき「もっと見る」が
  // 1 回空振りしていた)。
  const COLLECT_TARGET = scope === "all" || scope === "following" || scope === "close" ? PAGE_SIZE + 1 : PAGE_SIZE;
  // フォロー中タブだけ、フォロー中 + 自分のリポスト行も混ぜる (03:41 #1)。
  // おすすめタブは専用ブランチで同じ処理をしている。「すべて」「親しい友達」は従来通り。
  const withReposts = scope === "following" && !!meId;
  // 19:41 #2: ミュートワードで弾かれる分を補うため、50 件集まるまで
  // 最大 5 バッチ繰り返し取得する (検索・ハッシュタグと同じ方式)。
  let posts: any[];
  // 2026-11-23 1141 #5: 先頭ブースト済みアナウンスの ID は 2 ページ目以降の
  // リポスト取得からも除外するため、分岐の前に 1 回だけ取る (初回ページの
  // ブースト表示と 2 ページ目以降で同じ集合を使う)。
  const announcementBoostCutoff = new Date(Date.now() - 60 * 60 * 1000);
  const boostedAnnouncements = await prisma.post.findMany({
    where: { ...where, isAnnouncement: true, createdAt: { gte: announcementBoostCutoff } },
    orderBy: { createdAt: "desc" },
    take: 5,
    select: { id: true },
  });
  const boostedAnnouncementIds = boostedAnnouncements.map((a) => a.id);
  // 2026-12-09 連続スイープ 1941 #1: 汎用テールにも検索・ハッシュタグと同じ
  // exhausted フラグを付ける (下のカーソル分岐・初回分岐の両ループで立てる)。
  // 5 バッチ打ち切りで返却件数だけ見ると、ミュートワードで弾かれた分だけ
  // hasMore が消えて奥の投稿に到達できなくなる。
  let genericExhausted = false;
  // 2026-12-16 連続スイープ 0741 #14: 走査した生の最古位置 (投稿/リポスト
  // 別)。余りが無く未枯渇のときは表示ページ末尾ではなくこの生カーソルを
  // 返し、ミュート区間を次回再走査しない (検索・ハッシュタグと同じ方式)。
  // 表示0件でも未枯渇なら hasMore=true で奥へ到達できる。
  let genericRawPostCursor: { createdAt: Date; id: string } | null = null;
  let genericRawRepostCursor: { createdAt: Date; id: string } | null = null;
  // 2026-12-14 連続スイープ 1941 #23: 先頭ブースト分は次ページ
  // カーソルの境界計算から除く (おすすめ分岐と同じ理由)。
  let genericBoostedCount = 0;
  if (cursorDate) {
    // P0-9: 2ページ目以降は純粋な時系列（createdAt < cursor）で取る。
    // 従来の「120件取ってJSで管理者アナウンスを先頭に並べ替えて50件に切る」は、
    // 並べ替えがカーソル（createdAt）と矛盾し、ページをまたいで重複・欠落が起きていた。
    // 複合カーソル (createdAt, id): 同一ミリ秒に複数投稿があると
    // createdAt < cursor だけでは境界の投稿が欠落する。id を第2キーにして
    // (createdAt, id) のタプルで辿る。orderBy も同じ2キーに揃える。
    // 2026-11-24 19:41 #5: 投稿用・リポスト用のカーソルを分ける
    // (advanceSplitCursors)。
    // 2026-12-14 連続スイープ 1941 #23: following は分離形式
    // "p:<投稿id>|r:<リポストid>" の cursorId を各テーブルへ排他的に
    // 当てる (境界ミリ秒に 51 件以上あっても進む)。旧形式の素の id の
    // ときだけ初回バッチを両テーブルに inclusive (createdAt <= T) で
    // 当てる (recommended 分岐の注記を参照)。close / all はリポストを
    // 混ぜず cursorId が常に投稿 id のため、従来通り排他的カーソルを使う
    // (分離形式が来たら投稿 id 部分だけを使う)。
    const parsedCursorIds = parseFeedCursorIds(cursorIdParam);
    const splitCursor = withReposts && parsedCursorIds.encoded;
    let postCursor: { createdAt: Date; id: string } | null = {
      createdAt: cursorDate,
      id: parsedCursorIds.encoded ? parsedCursorIds.postId : cursorIdParam || "",
    };
    let repostCursor: { createdAt: Date; id: string } | null = {
      createdAt: cursorDate,
      id: parsedCursorIds.encoded ? parsedCursorIds.repostId : cursorIdParam || "",
    };
    let firstBatch = withReposts && !splitCursor;
    const collected: any[] = [];
    const seenCollectedIds = new Set<string>();
    for (let b = 0; b < MAX_BATCHES && collected.length < COLLECT_TARGET; b++) {
      const [found, foundReposts] = await Promise.all([
        prisma.post.findMany({
          // 2026-11-26 11:41 #7: 先頭ブースト済みアナウンスを 2 ページ目以降の
          // 素の投稿からも除外する (リポスト側 :1403・先頭ページ補充 :1458 と同じ)。
          // where.id には feedHide の notIn が入っていることがあるため、
          // 単純な上書きではなく notIn 同士を合成する。
          where: {
            ...where,
            ...(boostedAnnouncementIds.length > 0 || (where as any).id?.notIn
              ? { id: { notIn: [...((where as any).id?.notIn ?? []), ...boostedAnnouncementIds] } }
              : {}),
            ...cursorWhereFor(postCursor, firstBatch, splitCursor),
          },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: BATCH_SIZE,
          include: includeWithMe,
        }),
        withReposts
          ? fetchFeedReposts(
              repostCursor,
              BATCH_SIZE,
              [
                ...(boostedAnnouncementIds.length > 0 ? [{ id: { notIn: boostedAnnouncementIds } }] : []),
                ...genericRepostExtraPostAnd,
              ],
              firstBatch,
              splitCursor
            )
          : Promise.resolve([]),
      ]);
      firstBatch = false;
      if (found.length === 0 && foundReposts.length === 0) {
        genericExhausted = true;
        break;
      }
      const batchMerged = foundReposts.length > 0 ? mergeFeedPosts(found, foundReposts) : found;
      const split = advanceSplitCursors(found, foundReposts);
      if (split.post) { postCursor = split.post; genericRawPostCursor = split.post; }
      if (split.repost) { repostCursor = split.repost; genericRawRepostCursor = split.repost; }
      dedupeIntoCollected(collected, seenCollectedIds, notMuted(batchMerged));
      if (found.length < BATCH_SIZE && foundReposts.length < BATCH_SIZE) {
        genericExhausted = true;
        break;
      }
    }
    posts = collected;
  } else {
    // 初回ページのみ、管理者の新着アナウンス（1時間以内）を先頭にブーストする。
    // Prisma の orderBy では「1時間以内のアナウンスだけ先頭に」という
    // 計算フィールドでの並べ替えができないため、2クエリで再現する。
    // 2ページ目以降はアナウンスも時系列に混ざる（cursor と矛盾しない）。
    const announcements = await prisma.post.findMany({
      where: { ...where, isAnnouncement: true, createdAt: { gte: announcementBoostCutoff } },
      orderBy: { createdAt: "desc" },
      // 19:41 #5: アナウンスのブースト枠は 5 件まで。50 件/hour の
      // アナウンスで通常投稿がページから押し出されるのを防ぐ。
      take: 5,
      include: includeWithMe,
    });
    // アナウンス 5 件を先頭に残し、残りはリポストと混ぜて時系列に並べる。
    const visibleAnnouncements = notMuted(announcements);
    genericBoostedCount = visibleAnnouncements.length;
    // 03:41 #2: 先頭ブースト済みのアナウンスはリポスト行としても出さない。
    // （fill 側は id の notIn で除外済みだが fetchFeedReposts 側に無かったため、
    // フォロー中の誰かがリポストした新着アナウンスが2行になっていた）
    const repostExtraPostAnd: any[] = [];
    if (announcements.length > 0) repostExtraPostAnd.push({ id: { notIn: announcements.map((a) => a.id) } });
    const need = COLLECT_TARGET - visibleAnnouncements.length;
    // 2026-11-24 19:41 #5: 投稿用・リポスト用のカーソルを分ける
    // (advanceSplitCursors)。初回ページはカーソル無しのため inclusive は不要。
    let postCursor: { createdAt: Date; id: string } | null = null;
    let repostCursor: { createdAt: Date; id: string } | null = null;
    const collected: any[] = [];
    const seenCollectedIds = new Set<string>();
    for (let b = 0; b < MAX_BATCHES && collected.length < need; b++) {
      const [fill, foundReposts] = await Promise.all([
        prisma.post.findMany({
          // 2026-11-20 11:41 #5: 先頭ブースト済みの 5 件だけを id で除外し、
          // 残りはすべて時系列で取る。従来は 1 時間以内のアナウンスを全て
          // NOT で除外していたため、6 件目以降が 1 ページ目にも 2 ページ目
          // 以降にも出ず、1 時間消えていた。6 件目以降はここで時系列位置に
          // 入る (古いアナウンスも同様)。リポスト側は既に同じ方式
          // (id の notIn、上の repostExtraPostAnd)。2 ページ目以降は
          // カーソル分岐が純粋な時系列で取るため、そちらでも出る。
          where: {
            ...where,
            // 2026-12-10 連続スイープ 1941 #5: アナウンス除外と where.id の
            // notIn (投稿単位の「興味なし」) を合成する。従来は丸ごと上書き
            // していたため、アナウンスがある間 1 ページ目で投稿単位の非表示が
            // 効かなかった。2 ページ目以降のカーソル分岐・おすすめ分岐と同じ形。
            ...(announcements.length > 0 || (where as any).id?.notIn
              ? { id: { notIn: [...((where as any).id?.notIn ?? []), ...announcements.map((a) => a.id)] } }
              : {}),
            ...cursorWhereFor(postCursor),
          },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: BATCH_SIZE,
          include: includeWithMe,
        }),
        withReposts ? fetchFeedReposts(repostCursor, BATCH_SIZE, [...repostExtraPostAnd, ...genericRepostExtraPostAnd]) : Promise.resolve([]),
      ]);
      if (fill.length === 0 && foundReposts.length === 0) {
        genericExhausted = true;
        break;
      }
      const batchMerged = foundReposts.length > 0 ? mergeFeedPosts(fill, foundReposts) : fill;
      const split = advanceSplitCursors(fill, foundReposts);
      if (split.post) { postCursor = split.post; genericRawPostCursor = split.post; }
      if (split.repost) { repostCursor = split.repost; genericRawRepostCursor = split.repost; }
      dedupeIntoCollected(collected, seenCollectedIds, notMuted(batchMerged));
      if (fill.length < BATCH_SIZE && foundReposts.length < BATCH_SIZE) {
        genericExhausted = true;
        break;
      }
    }
    posts = [...visibleAnnouncements, ...collected];
  }

  // 11:41 #2: ミュートワードに当たる投稿を除く (補充ループで 50 件まで集める)。
  const page = posts.slice(0, PAGE_SIZE);
  await applyReactionSummaries(page, meId);
  // 2026-12-07 blitz 1941 #9: 返信件数を可視件数に寄せる (詳細ページと同じ数え方)。
  await applyVisibleReplyCounts(page, meId, isAdmin, allowedAuthorIds, closeFriendOwnerIds, shapeExcludedIds);
  await loadBookmarksFor(page);
  // 2026-11-22 1541 #18: scope=all だけ {items, hasMore, nextCursor,
  // nextCursorId} を返す (検索・ハッシュタグと同じ形)。51 件目があれば次ページあり。
  // 2026-12-06 日次 #18: following も同じ形を返す (おすすめは専用ブランチで
  // 同じ形)。他スコープは従来通り配列のまま。
  // 2026-12-10 連続スイープ 0341 #7 (1941 #1 の close 残件): close も同じ
  // オブジェクト形を返す (従来は素の配列で hasMore が無く、5 バッチ打ち切りで
  // 奥の投稿へ到達できなかった)。クライアントは両対応済みのため
  // フォールバックはそのまま残してよい。
  if (scope === "all" || scope === "following" || scope === "close") {
    const last = page[page.length - 1];
    // 2026-12-14 連続スイープ 1941 #23: following は投稿 id と
    // リポスト id を分離して返す (ブースト分を除いた時系列部分の
    // 境界時刻に表示された各種別の最小 id)。all/close はリポストを
    // 混ぜないため従来通り素の投稿 id を返す。
    const chronologicalPage = page.slice(Math.min(genericBoostedCount, page.length));
    // 2026-12-16 連続スイープ 0741 #14: 余り (51件目) があるときだけ表示
    // ページ末尾をカーソルにする (生カーソルだと余りが消える)。余りが無く
    // 未枯渇なら生カーソルを返し、表示0件でも hasMore=true で前進させる
    // (従来は0件で hasMore=false、少数表示でもミュート区間を再走査した)。
    const genericHasSurplus = posts.length > PAGE_SIZE;
    const genericHasMore = genericHasSurplus || !genericExhausted;
    const genericUseRawCursor = !genericHasSurplus && !genericExhausted && !!genericRawPostCursor;
    // following の生カーソル境界時刻は投稿/リポストの古い方に合わせる
    // (走査済み区間は表示済みかミュート済みのため飛ばしてよい)。
    const genericRawBoundary =
      genericRawPostCursor && genericRawRepostCursor
        ? genericRawPostCursor.createdAt <= genericRawRepostCursor.createdAt
          ? genericRawPostCursor.createdAt
          : genericRawRepostCursor.createdAt
        : genericRawPostCursor?.createdAt ?? genericRawRepostCursor?.createdAt ?? null;
    return NextResponse.json({
      items: page.map(shape),
      // 2026-12-09 連続スイープ 1941 #1: 5 バッチで打ち切られても未枯渇なら
      // hasMore を true にする (おすすめ分岐・検索・ハッシュタグと同じ形)。
      hasMore: genericHasMore,
      nextCursor: genericUseRawCursor && genericRawBoundary
        ? genericRawBoundary.toISOString()
        : last
          ? new Date(last._sortAt || last.createdAt).toISOString()
          : null,
      nextCursorId: genericUseRawCursor
        ? withReposts
          ? encodeFeedCursorId({
              // 境界時刻と一致する種別だけ id を付け排他的に辿る。新しい側は
              // id 空 (= 境界時刻を lte で含める) にしないと、境界時刻の
              // 未走査行が id 比較で半分飛んでしまう。
              postId:
                genericRawPostCursor && genericRawBoundary && genericRawPostCursor.createdAt.getTime() === genericRawBoundary.getTime()
                  ? genericRawPostCursor.id
                  : "",
              repostId:
                genericRawRepostCursor && genericRawBoundary && genericRawRepostCursor.createdAt.getTime() === genericRawBoundary.getTime()
                  ? genericRawRepostCursor.id
                  : "",
            })
          : genericRawPostCursor?.id ?? null
        : !last
          ? null
          : withReposts
            ? encodeFeedCursorId(
                chronologicalPage.length > 0
                  ? feedCursorIdsAt(chronologicalPage, last._sortAt || last.createdAt)
                  : { postId: last.id, repostId: "" }
              )
            : last.repostId || last.id,
    });
  }
  return NextResponse.json(page.map(shape));
}

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  // F3: タイムアウト中は投稿できない (従来はチャンネル投稿のみ制限されていた)
  if (await hasActiveTimeout(session.user.id)) {
    return NextResponse.json({ error: "タイムアウト中は投稿できません" }, { status: 403 });
  }

  const ip = getClientIp(req.headers);
  // 連投は2段構えで許可する: 1分に15件までのバースト + 1時間に100件まで。
  // どちらかを超えた場合のみ 429 (旧ルールは 10 件/30 秒でスレッド投稿が詰まった)。
  if (isPostRateLimited(session.user.id, ip)) {
    return NextResponse.json({ error: `短時間に投稿しすぎです。1分に${POST_RATE_LIMITS.burst.limit}件まで、1時間に${POST_RATE_LIMITS.sustained.limit}件まで投稿できます。少し時間をおいてお試しください` }, { status: 429 });
  }

  // 2026-11-27 連続スイープ #10: 生 req.json() を parseJsonBody に寄せる (1MB 上限・413)。
  let rawBody: unknown;
  try {
    rawBody = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const parsed = postCreateSchema.safeParse(rawBody);
  if (!parsed.success) return NextResponse.json({ error: "入力内容が不正です" }, { status: 400 });
  const body = parsed.data;
  const content = body.content;
  const aiAnswer = body.aiAnswer || null;
  // 2026-11-17 11:41 #2: aiAnswer は AI Studio で生成されたものだけ受け付ける。
  // トークン (サーバー発行の HMAC) が無い・不一致なら偽装として拒否する。
  // 既存セッション (トークン発行前) の回答も投稿できないが、再生成すれば直る。
  if (aiAnswer && !verifyAiAnswerToken(session.user.id, aiAnswer, body.aiAnswerToken)) {
    return NextResponse.json({ error: "AI Studio の回答を確認できませんでした。もう一度 AI Studio で回答を生成してから投稿してください" }, { status: 400 });
  }
  const images = body.images;
  const quotePostId = body.quotePostId || null;
  const quoteMode = body.quoteMode;
  // JWT の isAdmin クレームは降格後も最大 30 日残るため、権限判定に使う場合は DB で再確認する
  // (通常ユーザーは JWT が false のまま短絡し、余計なクエリは走らない)。
  const isAdmin = session.user.isAdmin ? !!(await requireAdminSession()) : false;
  const isAnnouncement = !!body.isAnnouncement && isAdmin;
  // 不正な visibility は public へ丸めず 400 にする (fail-open 防止)。
  // 未指定 (undefined) の場合は従来通り normalizeVisibility の既定 public になる。
  if (body.visibility !== undefined && !isValidVisibility(body.visibility)) {
    return NextResponse.json({ error: "公開範囲が不正です" }, { status: 400 });
  }
  let visibility = normalizeVisibility(body.visibility);
  // 2026-12-15 連続スイープ 0341 #3: 親へのクランプ前の希望範囲。
  // Tx内再判定でロックした親の最新範囲に合わせてクランプし直す。
  const requestedVisibility = visibility;
  const consumeDraftId = body.consumeDraftId || null;
  const clientRequestId = body.clientRequestId || null;

  // 投票データ (投稿と同時に作成する)
  // { question, options: string[], durationHours, multiSelect }
  const pollInput = body.poll && typeof body.poll === "object" ? body.poll : null;
  let pollCreate: any = null;
  if (pollInput) {
    const options = Array.isArray(pollInput.options)
      ? pollInput.options.map((s: any) => String(s || "").trim()).filter(Boolean).slice(0, 4)
      : [];
    const durationHours = Math.min(168, Math.max(1, Number(pollInput.durationHours) || 24));
    const multiSelect = !!pollInput.multiSelect;
    const question = String(pollInput.question || "").slice(0, 140);
    if (options.length < 2) {
      return NextResponse.json({ error: "投票には少なくとも2つの選択肢が必要です" }, { status: 400 });
    }
    if (new Set(options.map((o: string) => o.toLowerCase())).size !== options.length) {
      return NextResponse.json({ error: "選択肢が重複しています" }, { status: 400 });
    }
    pollCreate = {
      question,
      multiSelect,
      closesAt: new Date(Date.now() + durationHours * 60 * 60 * 1000),
      options: {
        create: options.map((label: string, i: number) => ({ label: label.slice(0, 60), position: i })),
      },
    };
  }

  if (!content.trim() && !aiAnswer && images.length === 0 && !quotePostId && !pollCreate) {
    return NextResponse.json({ error: "内容が空です" }, { status: 400 });
  }

  // 2026-12-08 0341 #4: 本文・画像なしの引用だけの投稿も 400 にする
  // (クライアントの submitQuote と同じ条件。API 直叩き経由の空の引用を防ぐ)。
  // 2026-12-12 連続スイープ 1941 #11: 投票 (pollCreate) は内容として認める。
  // クライアントは投票を内容として数えて投稿ボタンを有効にするため、
  // 引用＋投票だけの投稿がここで 400 になっていた。
  if (quotePostId && !content.trim() && !aiAnswer && images.length === 0 && !pollCreate) {
    return NextResponse.json({ error: "引用にはコメント、画像または投票が必要です" }, { status: 400 });
  }

  const [followingIdsForWrite, closeFriendOwnerIdsForWrite] = await Promise.all([
    getFollowingIds(session.user.id),
    getCloseFriendOwnerIds(session.user.id),
  ]);
  // 2026-12-13 連続スイープ 1941 #2: 返信・引用ゲートにも詳細 GET・
  // いいね等 (canInteractWithPost) と同じ除外集合を通す。従来は鍵アカ＋
  // visibility のみで、ブロック／ミュート関係でも ID を知れば API 直叩きで
  // 返信・引用を作成でき第三者に表示されていた (通知だけ除外されていた)。
  // 除外集合は postAccess と同じ「自分がミュートした相手＋双方向ブロック」
  // (相手が自分をミュートした場合は通知除外のみで、作成自体は従来どおり)。
  // 管理者・自分自身の投稿への返信／引用は canInteractWithPost と同じく対象外。
  const excludedAuthorIdsForWrite =
    body.parentId || quotePostId ? await getExcludedAuthorIds(session.user.id) : new Set<string>();

  if (body.parentId) {
    const parent = await prisma.post.findUnique({
      where: { id: body.parentId },
      include: { author: { select: { id: true, isPrivate: true } } },
    });
    if (!parent) return NextResponse.json({ error: "返信先の投稿が見つかりません" }, { status: 404 });
    // 2026-11-29 連続スイープ1941 #4: ソフト削除された親への返信を弾く。
    // findUnique(include) は deletedAt を返さないため素通りしていた
    // (src/lib/prisma.ts の拡張は deletedAt を明示したクエリだけ素通しする。
    // findFirst + deletedAt: { not: null } は復元ルートと同じ抜け道)。
    const parentDeleted = await prisma.post.findFirst({
      where: { id: body.parentId, deletedAt: { not: null } },
      select: { id: true },
    });
    if (parentDeleted) return NextResponse.json({ error: "返信先の投稿は削除されました" }, { status: 404 });
    const accountAllowed = canViewPrivateAccount({
      meId: session.user.id,
      isAdmin,
      authorId: parent.authorId,
      authorPrivate: parent.author.isPrivate,
      allowedAuthorIds: followingIdsForWrite,
    });
    const visibilityAllowed = canViewPost({
      meId: session.user.id,
      isAdmin,
      authorId: parent.authorId,
      visibility: parent.visibility,
      followingIds: followingIdsForWrite,
      closeFriendOwnerIds: closeFriendOwnerIdsForWrite,
    });
    if (
      !accountAllowed ||
      !visibilityAllowed ||
      (!isAdmin && parent.authorId !== session.user.id && excludedAuthorIdsForWrite.has(parent.authorId))
    ) {
      return NextResponse.json({ error: "この投稿に返信する権限がありません" }, { status: 403 });
    }

    // 2026-11-20 03:41 #9: 返信の公開範囲は親投稿以下にクランプする
    // (クライアントの clampVisibility と同じ順序。PostComposer.tsx:28-34)。
    // POST_VISIBILITIES は広い順 (public > followers > close > self)。
    const parentVisibility = normalizeVisibility(parent.visibility);
    const parentIdx = POST_VISIBILITIES.indexOf(parentVisibility);
    const visibilityIdx = POST_VISIBILITIES.indexOf(visibility);
    if (parentIdx >= 0 && visibilityIdx >= 0 && visibilityIdx < parentIdx) {
      visibility = parentVisibility;
    }

    // 返信制限：親投稿の replyPolicy に従う（投稿者本人は常に可）。
    if (parent.authorId !== session.user.id) {
      const policy = (parent as any).replyPolicy || "everyone";
      if (policy === "following") {
        const authorFollowsMe = await prisma.follow.findUnique({ where: { followerId_followingId: { followerId: parent.authorId, followingId: session.user.id } } });
        if (!authorFollowsMe) return NextResponse.json({ error: "この投稿への返信は、投稿者がフォローしているアカウントのみ可能です" }, { status: 403 });
      } else if (policy === "mentioned") {
        const mentioned = await prisma.postMention.findUnique({ where: { postId_userId: { postId: parent.id, userId: session.user.id } } });
        if (!mentioned) return NextResponse.json({ error: "この投稿への返信は、メンションされたアカウントのみ可能です" }, { status: 403 });
      }
    }
  }

  // 2026-12-08 1141 #7: 返信が自分の返信先と同じ投稿を引用できないようにする
  // (親投稿が引用枠として二重表示され、quotedBy 件数も +1 されていた)。
  if (body.parentId && quotePostId && body.parentId === quotePostId) {
    return NextResponse.json({ error: "返信先の投稿を引用することはできません" }, { status: 400 });
  }

  if (quotePostId) {
    const quoted = await prisma.post.findUnique({
      where: { id: quotePostId },
      include: { author: { select: { id: true, isPrivate: true } } },
    });
    if (!quoted) return NextResponse.json({ error: "引用元の投稿が見つかりません" }, { status: 404 });
    // 2026-11-29 連続スイープ1941 #3: ソフト削除された引用元は
    // findUnique(include) では deletedAt が返らず素通りしていたため、
    // 削除済みかを確認して 400 にする (#4 と同じ抜け道)。
    const quotedDeleted = await prisma.post.findFirst({
      where: { id: quotePostId, deletedAt: { not: null } },
      select: { id: true },
    });
    if (quotedDeleted) return NextResponse.json({ error: "引用元の投稿は削除されました" }, { status: 400 });
    const quoteAccountAllowed = canViewPrivateAccount({
      meId: session.user.id,
      isAdmin,
      authorId: quoted.authorId,
      authorPrivate: quoted.author.isPrivate,
      allowedAuthorIds: followingIdsForWrite,
    });
    const quoteVisibilityAllowed = canViewPost({
      meId: session.user.id,
      isAdmin,
      authorId: quoted.authorId,
      visibility: quoted.visibility,
      followingIds: followingIdsForWrite,
      closeFriendOwnerIds: closeFriendOwnerIdsForWrite,
    });
    if (
      !quoteAccountAllowed ||
      !quoteVisibilityAllowed ||
      ["close", "self"].includes(quoted.visibility) ||
      (!isAdmin && quoted.authorId !== session.user.id && excludedAuthorIdsForWrite.has(quoted.authorId))
    ) {
      return NextResponse.json({ error: "この投稿を引用する権限がありません" }, { status: 403 });
    }
    // 2026-11-20 11:41 #19: 引用の引用は禁止する。表示は 1 段まで
    // (PostCard は post.quotePost のみ描く) のため、引用付き投稿を
    // 引用すると内側の引用が無言で落ちていた。ネスト表示は描画側の
    // 対応が必要で破壊が大きいため、明確な 400 で断る方を選ぶ。
    // 引用者は元の投稿を直接引用すれば同じ内容を伝えられる。
    if (quoted.quotePostId) {
      return NextResponse.json({ error: "引用付きの投稿をさらに引用することはできません。元の投稿を直接引用してください" }, { status: 400 });
    }
  }

  // 2026-12-15 連続スイープ 0341 #4: 作成・冪等再送の両方で使う include。
  const postCreateInclude = {
      author: { select: authorSelect },
      _count: { select: { reposts: true, replies: true } },
      poll: {
        include: {
          options: { include: { _count: { select: { votes: true } } } },
          votes: { where: { userId: session.user.id }, select: { optionId: true, userId: true } },
        },
      },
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
          author: { select: authorSelect },
          // 2026-11-23 1141 #13: 引用枠に投票を出すため引用先の投票も取る。
          poll: {
            include: {
              options: { include: { _count: { select: { votes: true } } } },
              votes: { where: { userId: session.user.id }, select: { optionId: true, userId: true } },
            },
          },
        },
      },
  } as const;
  const shapeCreatedPost = (createdPost: any) => ({
    ...createdPost,
    clientRequestId: undefined,
    quotePost: createdPost.quotePost
      ? { ...createdPost.quotePost, poll: createdPost.quotePost.poll ? shapePoll(createdPost.quotePost.poll, session.user.id) : null }
      : null,
    poll: createdPost.poll ? shapePoll(createdPost.poll, session.user.id) : null,
    reactions: [],
    liked: false,
    reposted: false,
    bookmarked: false,
  });
  // 2026-12-15 連続スイープ 0341 #4: 冪等キー付きの再送は、既に作られた
  // 投稿をそのまま返す (通知・配信は初回だけ。親が後から削除・限定化
  // されていても、初回が成立した事実は変わらないためここで返す)。
  if (clientRequestId) {
    const existing = await prisma.post.findFirst({
      where: { authorId: session.user.id, clientRequestId },
      include: postCreateInclude,
    }).catch(() => null);
    if (existing) return NextResponse.json(shapeCreatedPost(existing));
  }

  try {
    const post = await prisma.$transaction(async (tx) => {
      // 2026-12-15 連続スイープ 0341 #3: 返信・引用は親/引用元の行を
      // FOR UPDATE でロックしてから再判定する。従来はTx前の判定だけで、
      // 判定後に親がゴミ箱入り・限定化・ブロック・返信制限変更されても
      // 作成が成立し、公開範囲クランプも旧範囲基準だった。ロック順は
      // ID 昇順に固定し、親と引用元が入れ替わった並行作成でデッドロック
      // しないようにする。フォロー・親しい友達・ブロック/ミュート集合も
      // Tx内で取り直す (判定後にブロックされた場合も弾く)。
      const lockIds = Array.from(new Set([body.parentId, quotePostId].filter((v): v is string => !!v))).sort();
      if (lockIds.length > 0) {
        const lockedRows = await tx.$queryRaw<{
          id: string;
          authorId: string;
          visibility: string;
          replyPolicy: string;
          quotePostId: string | null;
          deletedAt: Date | null;
          authorPrivate: boolean;
        }[]>`
          SELECT p.id, p."authorId", p.visibility, p."replyPolicy", p."quotePostId", p."deletedAt", u."isPrivate" AS "authorPrivate"
          FROM "Post" p JOIN "User" u ON u.id = p."authorId"
          WHERE p.id IN (${Prisma.join(lockIds)})
          ORDER BY p.id
          FOR UPDATE OF p
        `;
        const lockedById = new Map(lockedRows.map((r) => [r.id, r]));
        const [followRows, closeRows, muteRows, blockRows, blockedByRows] = await Promise.all([
          tx.follow.findMany({ where: { followerId: session.user.id }, select: { followingId: true } }),
          tx.closeFriend.findMany({ where: { targetId: session.user.id }, select: { ownerId: true } }),
          tx.mute.findMany({ where: { muterId: session.user.id }, select: { mutedId: true } }),
          tx.block.findMany({ where: { blockerId: session.user.id }, select: { blockedId: true } }),
          tx.block.findMany({ where: { blockedId: session.user.id }, select: { blockerId: true } }),
        ]);
        const followingIdsTx = new Set(followRows.map((r) => r.followingId));
        const closeFriendOwnerIdsTx = new Set(closeRows.map((r) => r.ownerId));
        const excludedAuthorIdsTx = new Set<string>([
          ...muteRows.map((r) => r.mutedId),
          ...blockRows.map((r) => r.blockedId),
          ...blockedByRows.map((r) => r.blockerId),
        ]);
        const gateAllowed = (row: { authorId: string; visibility: string; authorPrivate: boolean }) =>
          canViewPrivateAccount({
            meId: session.user.id,
            isAdmin,
            authorId: row.authorId,
            authorPrivate: row.authorPrivate,
            allowedAuthorIds: followingIdsTx,
          }) &&
          canViewPost({
            meId: session.user.id,
            isAdmin,
            authorId: row.authorId,
            visibility: row.visibility,
            followingIds: followingIdsTx,
            closeFriendOwnerIds: closeFriendOwnerIdsTx,
          }) &&
          (isAdmin || row.authorId === session.user.id || !excludedAuthorIdsTx.has(row.authorId));

        if (body.parentId) {
          const parent = lockedById.get(body.parentId);
          if (!parent) throw postCreateGateError(404, "返信先の投稿が見つかりません");
          if (parent.deletedAt) throw postCreateGateError(404, "返信先の投稿は削除されました");
          if (!gateAllowed(parent)) throw postCreateGateError(403, "この投稿に返信する権限がありません");
          // クランプはロックした親の最新範囲基準でやり直す。
          visibility = requestedVisibility;
          const parentVisibility = normalizeVisibility(parent.visibility);
          const parentIdx = POST_VISIBILITIES.indexOf(parentVisibility);
          const visibilityIdx = POST_VISIBILITIES.indexOf(visibility);
          if (parentIdx >= 0 && visibilityIdx >= 0 && visibilityIdx < parentIdx) {
            visibility = parentVisibility;
          }
          if (parent.authorId !== session.user.id) {
            const policy = parent.replyPolicy || "everyone";
            if (policy === "following") {
              const authorFollowsMe = await tx.follow.findUnique({
                where: { followerId_followingId: { followerId: parent.authorId, followingId: session.user.id } },
                select: { id: true },
              });
              if (!authorFollowsMe) throw postCreateGateError(403, "この投稿への返信は、投稿者がフォローしているアカウントのみ可能です");
            } else if (policy === "mentioned") {
              const mentioned = await tx.postMention.findUnique({
                where: { postId_userId: { postId: parent.id, userId: session.user.id } },
                select: { postId: true },
              });
              if (!mentioned) throw postCreateGateError(403, "この投稿への返信は、メンションされたアカウントのみ可能です");
            }
          }
        }
        if (quotePostId) {
          const quoted = lockedById.get(quotePostId);
          if (!quoted) throw postCreateGateError(404, "引用元の投稿が見つかりません");
          if (quoted.deletedAt) throw postCreateGateError(400, "引用元の投稿は削除されました");
          if (!gateAllowed(quoted) || ["close", "self"].includes(quoted.visibility)) {
            throw postCreateGateError(403, "この投稿を引用する権限がありません");
          }
          if (quoted.quotePostId) {
            throw postCreateGateError(400, "引用付きの投稿をさらに引用することはできません。元の投稿を直接引用してください");
          }
        }
      }
      const created = await tx.post.create({
    data: {
      content,
      aiAnswer,
      imageUrl: images[0] || body.imageUrl || null,
      images,
      // P1-2: 添付メタデータ。images に含まれない URL のものは保存しない
      // (他人の URL をメタ付きで紛れ込ませるのを防ぐ)。
      attachmentMeta:
        body.attachmentMeta && body.attachmentMeta.length > 0
          ? body.attachmentMeta.filter((m: any) => images.includes(m.url))
          : null,
      authorId: session.user.id,
      clientRequestId,
      parentId: body.parentId || null,
      quotePostId,
      quoteMode: quotePostId ? quoteMode : "none",
      isAnnouncement,
      isSensitive: !!body.isSensitive,
      visibility,
      replyPolicy: ["everyone", "following", "mentioned"].includes(body.replyPolicy) ? body.replyPolicy : "everyone",
      ...(pollCreate ? { poll: { create: pollCreate } } : {}),
    },
    include: postCreateInclude,
      });

      if (consumeDraftId) {
        await tx.postDraft.deleteMany({ where: { id: consumeDraftId, userId: session.user.id } });
      }
      return created;
    });

  // 03:41 #1: 返信・引用の通知 preview は、受信者が新投稿を見られる場合だけ付ける。
  // フォロワー限定・親しい友達限定の投稿が、見られない相手への通知で漏れないようにする。
  // 2026-11-23 設定班 0741 #1: visibility が public でも、投稿者が鍵アカなら
  // 非フォロワーには見られない (詳細ページ・フィードと同じ canViewPrivateAccount
  // 判定)。従来は public なら即 true で、鍵アカの公開投稿の本文プレビュー
  // (最大140字) が非フォロワーへのメンション/引用/返信/購読通知に漏れていた。
  // 2026-12-15 連続スイープ 0341 #4: ここから先は作成コミット後の副作用。
  // 失敗しても投稿は保存済みなので、エラー応答にせず成功として返す
  // (エラーだと再送で二重投稿になる。冪等キーと併せて二重を防ぐ)。
  // 取得失敗時は鍵アカ扱い (true) に倒し、通知プレビューを漏らさない。
  const authorIsPrivate = (await prisma.user.findUnique({ where: { id: session.user.id }, select: { isPrivate: true } }).catch(() => null))?.isPrivate ?? true;
  const recipientCanViewNewPost = async (recipientId: string) => {
    if (authorIsPrivate && recipientId !== session.user.id) {
      const [recipient, followingIds] = await Promise.all([
        prisma.user.findUnique({ where: { id: recipientId }, select: { isAdmin: true } }),
        getFollowingIds(recipientId),
      ]);
      if (!recipient?.isAdmin && !followingIds.has(session.user.id)) return false;
    }
    if (visibility === "public") return true;
    const [recipient, followingIds, closeFriendOwnerIds] = await Promise.all([
      prisma.user.findUnique({ where: { id: recipientId }, select: { isAdmin: true } }),
      getFollowingIds(recipientId),
      getCloseFriendOwnerIds(recipientId),
    ]);
    return canViewPost({
      meId: recipientId,
      isAdmin: recipient?.isAdmin ?? false,
      authorId: session.user.id,
      visibility,
      followingIds,
      closeFriendOwnerIds,
    });
  };

  // 2026-11-20 07:41 #3: 返信・引用の通知もメンションと同じブロック/ミュート
  // 除外を適用する。受信者が投稿者をミュート/ブロック、または投稿者が
  // 受信者をブロックしている場合は通知自体を送らない。
  const isNotifyExcluded = async (recipientId: string) => {
    const [blockedByRecipient, blockedByAuthor, mutedByRecipient] = await Promise.all([
      prisma.block.findFirst({ where: { blockerId: recipientId, blockedId: session.user.id }, select: { id: true } }),
      prisma.block.findFirst({ where: { blockerId: session.user.id, blockedId: recipientId }, select: { id: true } }),
      prisma.mute.findFirst({ where: { muterId: recipientId, mutedId: session.user.id }, select: { id: true } }),
    ]);
    return !!(blockedByRecipient || blockedByAuthor || mutedByRecipient);
  };

  // 2026-12-12 連続スイープ 2341 #28: 同一投稿で受信者が重なると
  // 引用・返信・購読者・メンションの通知が二重・三重に届いていた。
  // 投稿単位で通知済み集合を持ち、既存の送信順 (引用→返信→購読者→
  // メンション) を優先順位として1人1件にする。ゲート (通知設定・
  // ブロック/ミュート) で送らなかった相手は集合に入れないため、
  // 後段の種別で送れる場合はそちらで届く。PostMention 行は
  // 返信制限の判定用なので従来どおり全員分作る。
  const notifiedRecipientIds = new Set<string>();

  try {
  if (quotePostId) {
    const quoted = await prisma.post.findUnique({ where: { id: quotePostId }, select: { authorId: true } });
    // 2026-11-22 0741 #15: 引用は専用の notifyQuotes でゲートする
    // （従来は repost トグルを共有していた）。
    if (quoted && quoted.authorId !== session.user.id && !notifiedRecipientIds.has(quoted.authorId) && (await shouldNotify(quoted.authorId, "quote")) && !(await isNotifyExcluded(quoted.authorId))) {
      // 2026-12-13 連続スイープ 1541 #2/#3: 見られない限定引用は通知自体を
      // 作らない (メンション経路 F-P1-1 と同じ。preview null でも存在と
      // 件数が漏れ、編集で preview が書き換わる経路もあった)。
      const recipientCanView = await recipientCanViewNewPost(quoted.authorId);
      if (recipientCanView) {
        await prisma.notification.create({
          data: { type: "repost", recipientId: quoted.authorId, actorId: session.user.id, entityId: post.id, preview: content ? content.slice(0, 140) : null },
        });
        await pushNotification({
          recipientId: quoted.authorId,
          type: "repost",
          actorId: session.user.id,
          entityId: post.id,
          preview: content ? content.slice(0, 140) : null,
          isQuote: true,
        });
        notifiedRecipientIds.add(quoted.authorId);
      }
    }
  }

  } catch (err) {
    console.error("[post.create quote notification] failed; post itself is saved", err);
  }

  try {
  if (body.parentId) {
    const parent = await prisma.post.findUnique({ where: { id: body.parentId }, select: { authorId: true, content: true } });
    if (parent && parent.authorId !== session.user.id && !notifiedRecipientIds.has(parent.authorId) && (await shouldNotify(parent.authorId, "comment")) && !(await isNotifyExcluded(parent.authorId))) {
      // 2026-12-13 連続スイープ 1541 #2: 親投稿者が見られない限定返信は
      // バナーも返信グループ加算もしない (プレビュー・件数の漏れ防止)。
      const recipientCanView = await recipientCanViewNewPost(parent.authorId);
      if (recipientCanView) {
      // 2026-11-21 B2 (0741 #1): comment 行は一覧・集計で表示されない
      // デッド行のため作らない。返信通知は下の PostReplyNotifState に
      // 一本化し、バナーは pushNotification が担う。
      await pushNotification({
        recipientId: parent.authorId,
        type: "comment",
        actorId: session.user.id,
        entityId: post.id,
        // 2026-12-10 連続スイープ 2341 #5: 親投稿IDも載せる（閲覧中判定用）。
        parentId: body.parentId,
        preview: content ? content.slice(0, 140) : null,
      });
      await prisma.postReplyNotifState.upsert({
        where: { userId_postId: { userId: parent.authorId, postId: body.parentId } },
        create: {
          userId: parent.authorId,
          postId: body.parentId,
          count: 1,
          lastActorId: session.user.id,
          lastActorName: post.author.displayName,
          read: false,
          lastSeenAt: new Date(),
        },
        update: {
          count: { increment: 1 },
          lastActorId: session.user.id,
          lastActorName: post.author.displayName,
          read: false,
          lastSeenAt: new Date(),
        },
      });
      notifiedRecipientIds.add(parent.authorId);
      }
    }
  }

  } catch (err) {
    console.error("[post.create reply notification] failed; post itself is saved", err);
  }

  // 親しい友達限定・自分だけ・下書きは投稿通知の対象外
  let notifySubscriberIds: string[] = [];
  try {
  if (!body.parentId && visibility === "public") {
    const subs = await prisma.postNotifySubscription.findMany({
      where: { targetId: session.user.id },
      select: { subscriberId: true },
    });
    if (subs.length > 0) {
      // 2026-11-20 07:41 #2: 配信時もメンションと同じ可視性＋ブロック/ミュート
      // 除外を通す。購読後にブロックされても通知が届かないようにする
      // (鍵アカの場合は recipientCanViewNewPost が非フォロワーを弾く)。
      let subIds = subs.map((s) => s.subscriberId);
      const viewable: string[] = [];
      for (const id of subIds) {
        if (await recipientCanViewNewPost(id)) viewable.push(id);
      }
      if (viewable.length > 0) {
        const [blockedBySubs, blockedByAuthor, mutedBySubs] = await Promise.all([
          prisma.block.findMany({ where: { blockerId: { in: viewable }, blockedId: session.user.id }, select: { blockerId: true } }),
          prisma.block.findMany({ where: { blockerId: session.user.id, blockedId: { in: viewable } }, select: { blockedId: true } }),
          prisma.mute.findMany({ where: { muterId: { in: viewable }, mutedId: session.user.id }, select: { muterId: true } }),
        ]);
        const excluded = new Set<string>([
          ...blockedBySubs.map((b) => b.blockerId),
          ...blockedByAuthor.map((b) => b.blockedId),
          ...mutedBySubs.map((m) => m.muterId),
        ]);
        subIds = viewable.filter((id) => !excluded.has(id));
      } else {
        subIds = [];
      }
      // 2026-11-22 0741 #14: 投稿通知を全体 OFF にしている購読者には送らない。
      if (subIds.length > 0) subIds = await filterNotifiable(subIds, "post");
      // 2026-12-12 連続スイープ 2341 #28: 引用・返信で通知済みの購読者は除く。
      if (subIds.length > 0) subIds = subIds.filter((id) => !notifiedRecipientIds.has(id));
      if (subIds.length > 0) {
        await prisma.notification.createMany({
          data: subIds.map((id) => ({
            type: "post",
            recipientId: id,
            actorId: session.user.id,
            entityId: post.id,
            preview: content ? content.slice(0, 140) : null,
          })),
        });
        notifySubscriberIds = subIds;
        for (const id of subIds) notifiedRecipientIds.add(id);
        // 2026-12-13 連続スイープ 0741 #20: 購読者ファンアウトは
        // 全件並行ではなく100件チャンク。
        for (let ci = 0; ci < notifySubscriberIds.length; ci += 100) {
          const chunk = notifySubscriberIds.slice(ci, ci + 100);
          await Promise.all(
            chunk.map((id) =>
              pushNotification({
                recipientId: id,
                type: "post",
                actorId: session.user.id,
                actor: post.author,
                entityId: post.id,
                preview: content ? content.slice(0, 140) : null,
              })
            )
          );
        }
      }
    }
  }

  } catch (err) {
    console.error("[post.create subscriber notification] failed; post itself is saved", err);
  }

  // 投稿(ツイート)では @everyone / @here を「全員宛て通知」として特別扱いしない
  // (Discordのサーバーチャンネルとは違い、投稿のフォロワー全員に通知が飛ぶような
  // 仕組みは存在しないため、通常メンションと同じ土俵に乗せない)
  try {
  const mentionedUsernames = extractMentions(content, { specialMentionsEnabled: true });
  if (mentionedUsernames.length > 0) {
    const mentionedUsers = await prisma.user.findMany({
      where: { username: { in: mentionedUsernames }, id: { not: session.user.id } },
      select: { id: true },
    });
    // PostMention 行を作る（返信制限「メンションされたアカウントのみ」の判定に使う）。
    if (mentionedUsers.length > 0) {
      await prisma.postMention.createMany({
        data: mentionedUsers.map((u) => ({ postId: post.id, userId: u.id })),
        skipDuplicates: true,
      });
    }
    const targets = await filterNotifiable(mentionedUsers.map((u) => u.id), "mention");
    // F-P1-1: メンション通知にも引用・返信と同じ可視性ガードを付ける。
    // 限定投稿を見られない相手には通知自体を送らない（DB通知だけ残すと
    // 通知一覧から 403 の投稿へ誘導されてしまうため、preview を null に
    // するだけでは不十分）。さらにブロック／ミュート関係の相手も除外する
    // （受信者が投稿者をミュート／ブロック、または投稿者が受信者をブロック）。
    // なお PostMention 行は返信制限の判定に使うため、通知対象外でも作る。
    let notifyTargets = targets;
    if (notifyTargets.length > 0) {
      const viewable: string[] = [];
      for (const id of notifyTargets) {
        if (!(await recipientCanViewNewPost(id))) continue;
        viewable.push(id);
      }
      if (viewable.length > 0) {
        const [blockedByTargets, blockedByAuthor, mutedByTargets] = await Promise.all([
          prisma.block.findMany({ where: { blockerId: { in: viewable }, blockedId: session.user.id }, select: { blockerId: true } }),
          prisma.block.findMany({ where: { blockerId: session.user.id, blockedId: { in: viewable } }, select: { blockedId: true } }),
          prisma.mute.findMany({ where: { muterId: { in: viewable }, mutedId: session.user.id }, select: { muterId: true } }),
        ]);
        const excluded = new Set<string>([
          ...blockedByTargets.map((b) => b.blockerId),
          ...blockedByAuthor.map((b) => b.blockedId),
          ...mutedByTargets.map((m) => m.muterId),
        ]);
        notifyTargets = viewable.filter((id) => !excluded.has(id));
      } else {
        notifyTargets = [];
      }
    }
    // 2026-12-12 連続スイープ 2341 #28: 引用・返信・購読者で通知済みの
    // 相手は除く (20人上限は実際に通知する人数に当てる)。
    notifyTargets = notifyTargets.filter((id) => !notifiedRecipientIds.has(id));
    if (notifyTargets.length > 0) {
      // 2026-11-22 0741 #13: 1投稿のメンション通知は最大20人まで。
      // 上限なしだと約100人へファンアウトでき、通知一覧・バッジ・バナーを
      // 埋めるメンション爆撃が可能だった。PostMention 行（返信制限の判定用）
      // は全員分作るが、通知は先着20人まで。
      notifyTargets = notifyTargets.slice(0, 20);
      await prisma.notification.createMany({
        data: notifyTargets.map((id) => ({
          type: "mention",
          recipientId: id,
          actorId: session.user.id,
          entityId: post.id,
          // 2026-12-07 blitz 2341 #7: メンション通知行にプレビューが無く、
          // 通知一覧に本文が出なかった。pushNotification 側と同じ
          // preview を保存する (可視性チェック済みの相手だけが対象)。
          preview: content ? content.slice(0, 140) : null,
        })),
      });
      await Promise.all(
        notifyTargets.map((id) =>
          pushNotification({
            recipientId: id,
            type: "mention",
            actorId: session.user.id,
            actor: post.author,
            entityId: post.id,
            preview: content ? content.slice(0, 140) : null,
          })
        )
      );
    }
  }

  } catch (err) {
    // PostMention 行が作れなかった場合も投稿自体は成功として返す
    // (メンション限定の返信判定が欠けるが、二重投稿よりはまし)。
    console.error("[post.create mention notification] failed; post itself is saved", err);
  }

  // AI Studioの回答カードはすでにAI生成済みなので、自動AI返信の対象から外す。
  if (!aiAnswer) {
    maybeGenerateAiPostReply({
      id: post.id,
      content,
      parentId: body.parentId || null,
      quotePostId: quotePostId || null,
    }).catch((err) => {
      console.error("[maybeGenerateAiPostReply] failed", err);
    });
  }

  const result = shapeCreatedPost(post);
  // 2026-12-15 連続スイープ 0341 #4: 配信の同期失敗でも成功応答にする。
  try {
  // タイムラインに載る新規投稿は、保存完了時点で全端末へ配信する。
  // 返信はスレッド専用なので、ホームの再読み込みを不要に発生させない。
  if (!body.parentId && visibility === "public") pushPost(result);
  // 2026-12-10 連続スイープ 1141 #2: 鍵アカの公開投稿は pushPost では
  // guardTimelinePost が落とすため、フォロワーへ targeted 配信する。
  // フォロー関係は DB で確認し、非フォロワーへは送らない。
  // 2026-12-11 連続スイープ 0341 #6: 自分も送り先に含める。作成したタブは
  // PostComposer の onPosted 経由で即時反映され ownPostedKeysRef で重複除去
  // されるが、別タブ・別端末の自分の画面には従来届かなかったため。
  if (!body.parentId && visibility === "public" && authorIsPrivate) {
    void (async () => {
      const targets = await prisma.follow
        .findMany({ where: { followingId: session.user.id }, select: { followerId: true } })
        .catch(() => [] as { followerId: string }[]);
      await pushPostToUsers(result, [...targets.map((t) => t.followerId), session.user.id], { allowPrivateAuthor: true });
    })().catch((err) => console.error('[post.create broadcast] failed; post itself is saved', err));
  }
  // 2026-11-28 0341 #13: 引用作成時に引用元へ最新の件数を配信する
  // (詳細ページの「件の引用」がライブ更新されるように)。
  // 2026-12-10 連続スイープ 1941 #12: quotes は画面の件数源
  // (_count.quotedBy。PostCard はこれを読む) と同じ数え方にする。
  // _count は Prisma のリレーションカウントでソフト削除済みも数えるが、
  // prisma.post.count は拡張 (src/lib/prisma.ts) が deletedAt: null を
  // 足すため削除済み引用を数えず、従来のコメント「_count と同じく削除済み
  // 引用も数える」は誤りだった (削除済み引用があるとライブ値が画面より
  // 1 件少なく届いた)。削除済み分を deletedAt: { not: null } で別に数えて
  // 足す (where に deletedAt を書くと拡張の除外が外れる抜け道を使う)。
  if (quotePostId) {
    void (async () => {
      try {
        const [likes, reposts, liveQuotes, deletedQuotes] = await Promise.all([
          prisma.postReaction.count({ where: { postId: quotePostId, emoji: "❤️" } }),
          prisma.repost.count({ where: { postId: quotePostId } }),
          prisma.post.count({ where: { quotePostId } }),
          prisma.post.count({ where: { quotePostId, deletedAt: { not: null } } }),
        ]);
        const quotes = liveQuotes + deletedQuotes;
        pushPostCounts(quotePostId, likes, reposts, quotes);
      } catch (err) {
        console.error("[post.create quote counts] failed", err);
      }
    })();
  }
  // 2026-11-23 19:41 #3: 親しい友達投稿は timeline ルームへ流せない
  // (全員に本文が届く) ため、投稿者が親しい友達に指定した人だけの
  // `user:<id>` ルームへ送る。
  // 2026-12-11 連続スイープ 0341 #6: 自分も送り先に含める (作成タブは
  // ownPostedKeysRef で重複除去される。別タブ・別端末の自分の画面に届けるため)。
  if (!body.parentId && visibility === "close") {
    void (async () => {
      // postAudienceUserIds は鍵アカ作者のとき親しい友達∩フォロワーに
      // 絞る (非フォロワーの親しい友達は REST でも見られないため、
      // ライブ配信だけ本文が届く漏れを防ぐ)。
      const targets = await postAudienceUserIds(session.user.id, "close").catch(() => [session.user.id]);
      // 2026-12-10 連続スイープ 1941 #2: 鍵アカ作者の close 投稿も
      // followers 分岐と同じく allowPrivateAuthor を付ける。無いと
      // guardTimelinePost が鍵アカを一律に落とし、親しい友達の誰にも
      // ライブで届かない (1141 #2 で public / followers だけ付いていた)。
      await pushPostToUsers(result, targets, { allowPrivateAuthor: true });
    })().catch((err) => console.error('[post.create broadcast] failed; post itself is saved', err));
  }
  // 2026-12-04 連続スイープ 1141 #2: フォロワー限定の投稿も close と同じ方式で
  // フォロワーの `user:<id>` ルームへ個別配信する (従来は public・close の
  // 分岐しかなく、フォロワー限定だけどの経路でもライブで届かなかった)。
  // 2026-12-11 連続スイープ 0341 #6: 自分も送り先に含める (作成タブは
  // ownPostedKeysRef で重複除去される。別タブ・別端末の自分の画面に届けるため)。
  if (!body.parentId && visibility === "followers") {
    void (async () => {
      const targets = await prisma.follow
        .findMany({ where: { followingId: session.user.id }, select: { followerId: true } })
        .catch(() => [] as { followerId: string }[]);
      // 2026-12-10 連続スイープ 1141 #2: 送り先は DB のフォロワーで検証済み
      // のため、鍵アカ作者のフォロワー限定投稿も落とさず送る (従来は
      // guardTimelinePost が鍵アカを一律に落としていた)。
      await pushPostToUsers(result, [...targets.map((t) => t.followerId), session.user.id], { allowPrivateAuthor: true });
    })().catch((err) => console.error('[post.create broadcast] failed; post itself is saved', err));
  }
  // 2026-12-13 連続スイープ 0341 #13: 自分のみ (self) の投稿も作者本人の
  // `user:<id>` ルームへライブ配信する (予約ワーカーには self 分岐が
  // あったが通常投稿には無く、別タブ・別端末の自分の画面に届かなかった)。
  // 作成したタブは onPosted + ownPostedKeysRef で重複除去される
  // (close / followers 分岐で自分を含めるのと同じ理由)。
  if (!body.parentId && visibility === "self") {
    void pushPostToUsers(result, [session.user.id], { allowPrivateAuthor: true }).catch((err) =>
      console.error("[post.create broadcast] failed; post itself is saved", err)
    );
  }
  // 2026-11-20 11:41 #2: 返信作成時も post:reply を配信する
  // (詳細ページが購読し、parentId === postId のものだけ一覧へ追加する)。
  // pushPostReply 側で公開返信のみに絞る (限定返信の本文を timeline
  // ルーム全員へ送らないため)。quotePost は #3 と同じく guard で
  // 非公開引用を除去したものになる。
  if (body.parentId) pushPostReply(result);
  // 2026-12-08 0341 #6: 限定返信の作成時も親の返信件数だけ配信する。
  // pushPostReply は public 以外を返さないため、本文を含まない件数版
  // (post:counts { replies }) を送る。PostCard が件数 state を更新する。
  if (body.parentId && visibility !== "public") {
    void (async () => {
      try {
        // 2026-12-10 連続スイープ 1941 #11: 限定返信の件数配信も可視件数で
        // 数える。従来の生件数 (prisma.post.count) はミュート／ブロック・
        // 鍵アカ・限定範囲で見えない返信まで含み、親カードの件数が跳ね上がった。
        // 配信は timeline ルーム全体への 1 つの数値のため閲覧者ごとの可視件数
        // にはできず、親投稿の作者から見た可視件数を送る (詳細 GET が作者に
        // 見せる値・フィードの applyVisibleReplyCounts と同じ数え方)。
        // 親作者が見られない限定返信 (親しい友達限定など) なら件数は増えず、
        // 見られない人のカードも跳ね上がらない。見られる人の undercount は
        // 次回取得で直る (公開返信はもともとライブで件数を上げないのと同じ)。
        // PostCard 側は変更しない (0341 #6 の購読をそのまま使う)。
        const parent = await prisma.post
          .findUnique({
            where: { id: body.parentId },
            select: { authorId: true, author: { select: { isAdmin: true } } },
          })
          .catch(() => null);
        const rawReplies = await prisma.post.count({ where: { parentId: body.parentId } });
        if (!parent) {
          pushPostReplyCount(body.parentId, rawReplies);
          return;
        }
        const [followingIds, closeOwnerIds, excludedIds] = await Promise.all([
          getFollowingIds(parent.authorId),
          getCloseFriendOwnerIds(parent.authorId),
          getExcludedAuthorIds(parent.authorId),
        ]);
        // 上限 (2000 件) で頭打ちのとき applyVisibleReplyCounts は置き換えず
        // 生件数のままにする (詳細 GET のフォールバックと同じ) ため、初期値を
        // 生件数にしておく。
        const stub: any = { id: body.parentId, _count: { replies: rawReplies } };
        await applyVisibleReplyCounts(
          [stub],
          parent.authorId,
          parent.author?.isAdmin ?? false,
          followingIds,
          closeOwnerIds,
          excludedIds
        );
        pushPostReplyCount(body.parentId, stub._count.replies);
      } catch (err) {
        console.error("[post.create limited reply counts] failed", err);
      }
    })();
  }
  } catch (err) {
    console.error("[post.create broadcast] failed; post itself is saved", err);
  }
  // 2026-12-15 連続スイープ 0341 #2: 購読者ID一覧 (_notif.recipients) は
  // 返さない。クライアントは未使用で、投稿のたび誰が購読中か (ミュート
  // していないか含む) が投稿者に分かっていた。
  return NextResponse.json(result);
  } catch (error: any) {
    // 2026-12-15 連続スイープ 0341 #3: Tx内再判定の却下はそのまま返す。
    if (error && typeof error.status === "number") {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    // 2026-12-15 連続スイープ 0341 #4: 並行再送で冪等キーが競合した
    // (P2002) 場合は、先に作られた投稿を成功として返す。
    if (error?.code === "P2002" && clientRequestId) {
      const existing = await prisma.post.findFirst({
        where: { authorId: session.user.id, clientRequestId },
        include: postCreateInclude,
      }).catch(() => null);
      if (existing) return NextResponse.json(shapeCreatedPost(existing));
    }
    return prismaErrorResponse(error, "post.create");
  }
}
