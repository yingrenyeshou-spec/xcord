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
type TrendingAuthorStats = { hourly: number[]; lastUsedAt: Date };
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
        select: { content: true, authorId: true, createdAt: true, quotePost: { select: { content: true, deletedAt: true, visibility: true, author: { select: { isPrivate: true } } } } },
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
    const tags = Array.from(
      new Set([
        ...extractHashtags(p.content || ""),
        // 2026-12-11 連続スイープ 1541 #8: 引用先の本文の #タグも集計する
        // （検索スコープの 2341 #20・ハッシュタグスコープの 1541 #9 と同形）。
        // ゴミ箱行き・非公開・鍵アカの引用先は対象外（公開投稿のみ集計の原則）。
        ...(() => {
          const qp = (p as any).quotePost;
          if (!qp || qp.deletedAt || qp.visibility !== "public" || qp.author?.isPrivate) return [] as string[];
          return extractHashtags(qp.content || "");
        })(),
      ])
    );
    for (const tag of tags) {
      let authors = counts.get(tag);
      if (!authors) {
        authors = new Map();
        counts.set(tag, authors);
      }
      let entry = authors.get(p.authorId);
      if (!entry) {
        entry = { hourly: BUCKETS.map(() => 0), lastUsedAt: p.createdAt };
        authors.set(p.authorId, entry);
      }
      entry.hourly[bucket] += 1;
      if (p.createdAt > entry.lastUsedAt) entry.lastUsedAt = p.createdAt;
    }
  }

  return Array.from(counts.entries()).map(([tag, byAuthor]) => ({ tag, byAuthor }));
}

// 投稿者別内訳から公開用の集計を作る。excluded に入っている投稿者は
// 件数・スコア・多様性のすべてから除く (2026-11-21 B2: トレンドが
// ブロック/ミュートを無視する問題の修正)。
function toPublicEntries(internal: TrendingInternal[], excluded?: Set<string>): TrendingEntry[] {
  const out: TrendingEntry[] = [];
  for (const e of internal) {
    let rawScore = 0;
    let postCount = 0;
    let authorCount = 0;
    let lastUsedAt: Date | null = null;
    for (const [authorId, v] of e.byAuthor) {
      if (excluded?.has(authorId)) continue;
      authorCount += 1;
      for (let i = 0; i < BUCKETS.length; i++) {
        rawScore += v.hourly[i] * BUCKETS[i].weight;
        postCount += v.hourly[i];
      }
      if (!lastUsedAt || v.lastUsedAt > lastUsedAt) lastUsedAt = v.lastUsedAt;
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
  const excluded = meId ? await getExcludedAuthorIds(meId) : undefined;
  const trending = toPublicEntries(internal, excluded);

  return NextResponse.json({ trending: trending.slice(0, limit), meId: meId || null });
}
