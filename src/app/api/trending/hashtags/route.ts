import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { extractHashtags } from "@/lib/mentions";
import { getExcludedAuthorIds } from "@/lib/postAccess";
import { isRateLimited } from "@/lib/rateLimit";
import { getClientIp } from "@/lib/clientIp";

// P1-13: トレンドを速度ベースに。直近 3 日の単純カウントではなく、
// 時間帯ごとの増分に重みを付け、投稿者の多様性も掛け合わせる。
// - 直近 1 時間の投稿: 重み 4 (今盛り上がっているもの)
// - 1〜6 時間前: 重み 2
// - 6〜24 時間前: 重み 1
// - 24〜72 時間前: 重み 0.25 (残り香)
// - 投稿者の多様性: 1 人だけが連投しても伸びないよう、authorCount が 3 人未満なら
//   authorCount / 3 を掛ける (3 人以上で 1)。スパム的な連投のトレンド入りを防ぐ。
// 対象は公開投稿のみ (visibility=public かつ鍵アカウントでないもの)。
// フォロワー限定・親しい友達限定の投稿は集計に入らない。
const BUCKETS: { hours: number; weight: number }[] = [
  { hours: 1, weight: 4 },
  { hours: 6, weight: 2 },
  { hours: 24, weight: 1 },
  { hours: 72, weight: 0.25 },
];

// 60 秒のインメモリキャッシュ。Render 無料プランは単一インスタンスのため
// モジュールレベルの変数で十分。ホームを開くたびに 1000 件走査するのを防ぐ。
// limit はリクエストごとに違うので、タグごとの投稿者別内訳をキャッシュし、
// 公開用の集計 (件数・スコア) はリクエスト時に作る (meId はユーザーごとに
// 違うので、ブロック/ミュート除外もリクエスト時に適用する)。
const CACHE_TTL_MS = 60_000;

type TrendingEntry = {
  tag: string;
  postCount: number;
  authorCount: number;
  lastUsedAt: Date;
  score: number;
};

// キャッシュに載せるのはタグごとの投稿者別内訳 (時間帯別件数 + 最終使用時刻)。
// これがあれば、閲覧者のブロック/ミュート除外を適用したうえで
// スコア・件数を正しく再計算できる (集計済みの数値だけでは再計算できない)。
type TrendingAuthorStats = {
  hourly: number[];
  lastUsedAt: Date;
  // 2026-12-13 連続スイープ 1541 #68: 投稿単位の「興味なし」を集計から
  // 引けるよう、寄与した投稿 (引用タグは引用元・引用先の両 id) と
  // バケットを保持する。キャッシュは共有のため除外は返却時に当てる。
  // 2026-12-13 連続スイープ 2341 #34: 引用タグは引用先作者名義で
  // 集計するため、引用者 (寄与した側) の ID も保持する。引用者を
  // ブロック／ミュート／「興味なし」している閲覧者にはその寄与を引く。
  // 2026-12-13 連続スイープ 2341 #40: ミュートワード判定用に本文
  // (引用タグは引用元＋引用先) の小文字化テキストも保持する。
  // 従来はタグ名の部分一致だけだったため、本文にミュートワードが
  // ある投稿のタグが残っていた。
  posts: {
    hideIds: string[];
    bucket: number;
    createdAt: Date;
    contributorIds: string[];
    text: string;
  }[];
};
type TrendingInternal = { tag: string; byAuthor: Map<string, TrendingAuthorStats> };

let cache: { at: number; trending: TrendingInternal[] } | null = null;
// キャッシュミス時に並行リクエストが DB を叩きにいかないよう、
// 計算中の Promise を共有する (スタンピード防止)。
let inflight: Promise<TrendingInternal[]> | null = null;

async function computeTrending(now: number): Promise<TrendingInternal[]> {
  // 2026-11-23 設定班 0741 #10: 従来は 72 時間窓を直近 1000 件で打ち切って
  // いたため、投稿数が増えると古いバケット (24〜72時間・重み0.25) が
  // ほぼ空になり、時間重み付けが崩れていた。バケットごとに 1000 件まで
  // 取得し (最大 4000 件)、窓全体を走査する。
  const bucketRanges = BUCKETS.map((b, i) => {
    const end = i === 0 ? new Date(now) : new Date(now - BUCKETS[i - 1].hours * 60 * 60 * 1000);
    const start = new Date(now - b.hours * 60 * 60 * 1000);
    return { start, end };
  });
  const batches = await Promise.all(
    bucketRanges.map((r) =>
      prisma.post.findMany({
        where: {
          createdAt: { gte: r.start, lt: r.end },
          visibility: "public",
          author: { isPrivate: false },
        },
        select: { id: true, content: true, authorId: true, createdAt: true, quotePost: { select: { id: true, content: true, deletedAt: true, visibility: true, authorId: true, author: { select: { isPrivate: true } } } } },
        orderBy: { createdAt: "desc" },
        take: 1000,
      })
    )
  );
  const posts = batches.flat();

  // タグごとに投稿者別の (時間帯別件数, 最終使用時刻) を集計する
  const counts = new Map<string, Map<string, TrendingAuthorStats>>();
  for (const p of posts) {
    const ageHours = (now - new Date(p.createdAt).getTime()) / (60 * 60 * 1000);
    const bucket = BUCKETS.findIndex((b) => ageHours < b.hours);
    if (bucket < 0) continue;
    // 2026-12-13 連続スイープ 0741 #34: 引用先の #タグは引用者ではなく
    // 引用先作者の名義で集計する。従来は引用者名義だったため、ブロック／
    // ミュート／「興味なし」の相手のタグが引用経由でトレンドに残った。
    // ゴミ箱行き・非公開・鍵アカの引用先は対象外（公開投稿のみ集計の原則）。
    const qp = (p as any).quotePost;
    const ownTags = new Set(extractHashtags(p.content || ""));
    // 2026-12-13 連続スイープ 1541 #69: 1投稿につきタグは1回だけ数える。
    // 従来は本文と引用先の両方にあるタグが二重計上されていた (本文側を優先)。
    const quoteVisible = qp && !qp.deletedAt && qp.visibility === "public" && !qp.author?.isPrivate;
    // ミュートワード判定用テキスト (見える引用先の本文も含める。
    // フィードのミュート判定と同じ範囲)。
    const muteText = `${p.content || ""} ${quoteVisible ? qp.content || "" : ""}`.toLowerCase();
    const tagOwners: {
      tag: string;
      authorId: string;
      hideIds: string[];
      contributorIds: string[];
    }[] = [
      ...Array.from(ownTags).map((tag) => ({
        tag,
        authorId: p.authorId,
        hideIds: [p.id],
        contributorIds: [p.authorId],
      })),
      ...(quoteVisible
        ? Array.from(new Set(extractHashtags(qp.content || "")))
            .filter((tag) => !ownTags.has(tag))
            .map((tag) => ({
              tag,
              authorId: qp.authorId as string,
              hideIds: [p.id, qp.id],
              // 引用者も寄与者として保持する (#34)。
              contributorIds: [qp.authorId as string, p.authorId],
            }))
        : []),
    ];
    for (const { tag, authorId, hideIds, contributorIds } of tagOwners) {
      let authors = counts.get(tag);
      if (!authors) {
        authors = new Map();
        counts.set(tag, authors);
      }
      let entry = authors.get(authorId);
      if (!entry) {
        entry = { hourly: BUCKETS.map(() => 0), lastUsedAt: p.createdAt, posts: [] };
        authors.set(authorId, entry);
      }
      entry.hourly[bucket] += 1;
      entry.posts.push({ hideIds, bucket, createdAt: p.createdAt, contributorIds, text: muteText });
      if (p.createdAt > entry.lastUsedAt) entry.lastUsedAt = p.createdAt;
    }
  }

  return Array.from(counts.entries()).map(([tag, byAuthor]) => ({ tag, byAuthor }));
}

// 投稿者別内訳から公開用の集計を作る。excluded に入っている投稿者は
// 件数・スコア・多様性のすべてから除く (2026-11-21 B2: トレンドが
// ブロック/ミュートを無視する問題の修正)。
// 2026-12-15 連続スイープ 0741 #21: ミュートワードはタグ用 (# を剥がした
// 形) と本文用 (入力そのまま) を分離する。従来は # 剥がし配列を本文
// 照合にも使っていたため、"#cat" のミュートで本文中の cat / category
// を含む投稿の寄与まで除外されていた。
function toPublicEntries(
  internal: TrendingInternal[],
  excluded?: Set<string>,
  mutedTagWords?: string[],
  hiddenPostIds?: Set<string>,
  mutedBodyWords?: string[]
): TrendingEntry[] {
  const out: TrendingEntry[] = [];
  for (const e of internal) {
    // 2026-12-13 連続スイープ 0741 #34: ミュートワードに当たるタグは
    // 出さない (ミュートワード自体がタグ名の場合含む。本文の部分一致と
    // 同じく、タグ名がミュートワードを含む場合も隠す)。
    if (mutedTagWords && mutedTagWords.length > 0) {
      const tagLower = e.tag.toLowerCase();
      if (mutedTagWords.some((w) => w && tagLower.includes(w))) continue;
    }
    let rawScore = 0;
    let postCount = 0;
    let authorCount = 0;
    let lastUsedAt: Date | null = null;
    for (const [authorId, v] of e.byAuthor) {
      if (excluded?.has(authorId)) continue;
      // 2026-12-13 連続スイープ 1541 #68: 投稿単位で「興味なし」にした
      // 投稿の寄与を引いて数え直す (全て消えた作者は数えない)。
      let hourly = v.hourly;
      let authorLastUsedAt = v.lastUsedAt;
      const hasPostFilters =
        (hiddenPostIds && hiddenPostIds.size > 0) ||
        (excluded && excluded.size > 0) ||
        (mutedBodyWords && mutedBodyWords.length > 0);
      if (hasPostFilters) {
        const kept = v.posts.filter(
          (post) =>
            // 投稿単位の「興味なし」 (1541 #68)。
            !(hiddenPostIds && post.hideIds.some((id) => hiddenPostIds.has(id))) &&
            // 引用者を含む寄与者の誰かが除外対象なら引く (#34)。
            !(excluded && post.contributorIds.some((id) => excluded.has(id))) &&
            // 本文にミュートワードがある投稿の寄与を引く (#40)。
            // 本文照合は入力そのまま ("#cat" は "#cat" にだけ当たる。#21)。
            !(mutedBodyWords && mutedBodyWords.some((w) => w && post.text.includes(w)))
        );
        if (kept.length === 0) continue;
        hourly = BUCKETS.map(() => 0);
        authorLastUsedAt = kept[0].createdAt;
        for (const post of kept) {
          hourly[post.bucket] += 1;
          if (post.createdAt > authorLastUsedAt) authorLastUsedAt = post.createdAt;
        }
      }
      authorCount += 1;
      for (let i = 0; i < BUCKETS.length; i++) {
        // 2026-12-16 連続スイープ 0741 #13: 作者・時間帯ごとの寄与は
        // 3件まで。従来は1人の連投100件でスコア約133まで盛れ、
        // 引用連投も引用元作者名義で無制限に加算された。
        const capped = Math.min(hourly[i], 3);
        rawScore += capped * BUCKETS[i].weight;
        postCount += capped;
      }
      if (!lastUsedAt || authorLastUsedAt > lastUsedAt) lastUsedAt = authorLastUsedAt;
    }
    if (authorCount === 0 || !lastUsedAt) continue;
    const diversity = Math.min(1, authorCount / 3);
    out.push({
      tag: e.tag,
      postCount,
      authorCount,
      lastUsedAt,
      score: Math.round(rawScore * diversity * 100) / 100,
    });
  }
  return out.sort((a, b) => b.score - a.score || b.authorCount - a.authorCount || b.lastUsedAt.getTime() - a.lastUsedAt.getTime());
}

export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  const meId = session?.user?.id;
  // 2026-12-07 連続スイープ 2341 #2: 30回/分のレート制限を付ける
  // （60秒キャッシュだけでは連打を防げない。ユーザー検索と同じ方式）。
  if (isRateLimited(`trending-hashtags:${meId ?? `ip:${getClientIp(req.headers)}`}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  const { searchParams } = new URL(req.url);
  const limit = Math.max(1, Math.min(Number(searchParams.get("limit")) || 10, 30));

  const now = Date.now();
  let internal: TrendingInternal[];
  if (cache && now - cache.at < CACHE_TTL_MS) {
    internal = cache.trending;
  } else if (inflight) {
    internal = await inflight;
  } else {
    inflight = computeTrending(now);
    try {
      internal = await inflight;
      cache = { at: Date.now(), trending: internal };
    } finally {
      inflight = null;
    }
  }

  // 2026-11-21 B2: ブロック/ミュートした相手の投稿を集計から除く。
  // 未ログイン時は除外なし。
  // 2026-12-13 連続スイープ 0741 #34: 「興味なし」(feedHide 作者単位) も
  // 除外に加え、ミュートワードに当たるタグ自体も出さない。
  let excluded: Set<string> | undefined;
  let mutedTagWords: string[] | undefined;
  let mutedBodyWords: string[] | undefined;
  let hiddenPostIds: Set<string> | undefined;
  if (meId) {
    const [excludedIds, hides, mutedWordRows] = await Promise.all([
      getExcludedAuthorIds(meId),
      prisma.feedHide.findMany({ where: { userId: meId }, select: { authorId: true, postId: true } }).catch(() => [] as { authorId: string | null; postId: string | null }[]),
      prisma.mutedWord.findMany({ where: { userId: meId }, select: { word: true } }).catch(() => [] as { word: string }[]),
    ]);
    excluded = new Set<string>(excludedIds);
    hiddenPostIds = new Set<string>();
    for (const h of hides) {
      if (h.authorId) excluded.add(h.authorId);
      if (h.postId) hiddenPostIds.add(h.postId);
    }
    // 2026-12-15 連続スイープ 0741 #21: タグ用は # 剥がし、本文用は
    // 入力そのまま (小文字化のみ) に分離する。
    mutedBodyWords = mutedWordRows.map((w) => w.word.trim().toLowerCase()).filter(Boolean);
    mutedTagWords = mutedBodyWords.map((w) => w.replace(/^[#＃]/, "")).filter(Boolean);
  }
  const trending = toPublicEntries(internal, excluded, mutedTagWords, hiddenPostIds, mutedBodyWords);

  return NextResponse.json({ trending: trending.slice(0, limit), meId: meId || null });
}
