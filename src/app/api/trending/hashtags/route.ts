import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { extractHashtags } from "@/lib/mentions";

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
// limit はリクエストごとに違うので、ソート済みの全件リストをキャッシュし、
// slice はリクエスト時に行う (meId はユーザーごとに違うのでキャッシュ対象外)。
const CACHE_TTL_MS = 60_000;

type TrendingEntry = {
  tag: string;
  postCount: number;
  authorCount: number;
  lastUsedAt: Date;
  score: number;
};

let cache: { at: number; trending: TrendingEntry[] } | null = null;
// キャッシュミス時に並行リクエストが DB を叩きにいかないよう、
// 計算中の Promise を共有する (スタンピード防止)。
let inflight: Promise<TrendingEntry[]> | null = null;

async function computeTrending(now: number): Promise<TrendingEntry[]> {
  const since = new Date(now - 72 * 60 * 60 * 1000);
  const posts = await prisma.post.findMany({
    where: {
      createdAt: { gte: since },
      visibility: "public",
      author: { isPrivate: false },
    },
    select: { content: true, authorId: true, createdAt: true },
    orderBy: { createdAt: "desc" },
    take: 1000,
  });

  // タグごとに (時間帯別の件数, 投稿者集合, 最終使用時刻) を集計する
  const counts = new Map<
    string,
    { hourly: number[]; authors: Set<string>; lastUsedAt: Date }
  >();
  for (const p of posts) {
    const ageHours = (now - new Date(p.createdAt).getTime()) / (60 * 60 * 1000);
    const bucket = BUCKETS.findIndex((b) => ageHours < b.hours);
    if (bucket < 0) continue;
    const tags = extractHashtags(p.content || "");
    for (const tag of tags) {
      const entry = counts.get(tag) || {
        hourly: BUCKETS.map(() => 0),
        authors: new Set<string>(),
        lastUsedAt: p.createdAt,
      };
      entry.hourly[bucket] += 1;
      entry.authors.add(p.authorId);
      if (p.createdAt > entry.lastUsedAt) entry.lastUsedAt = p.createdAt;
      counts.set(tag, entry);
    }
  }

  return Array.from(counts.entries())
    .map(([tag, v]) => {
      const rawScore = v.hourly.reduce((sum, count, i) => sum + count * BUCKETS[i].weight, 0);
      const diversity = Math.min(1, v.authors.size / 3);
      const postCount = v.hourly.reduce((a, b) => a + b, 0);
      return {
        tag,
        postCount,
        authorCount: v.authors.size,
        lastUsedAt: v.lastUsedAt,
        score: Math.round(rawScore * diversity * 100) / 100,
      };
    })
    .sort((a, b) => b.score - a.score || b.authorCount - a.authorCount || b.lastUsedAt.getTime() - a.lastUsedAt.getTime());
}

export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  const meId = session?.user?.id;
  const { searchParams } = new URL(req.url);
  const limit = Math.min(Number(searchParams.get("limit")) || 10, 30);

  const now = Date.now();
  let trending: TrendingEntry[];
  if (cache && now - cache.at < CACHE_TTL_MS) {
    trending = cache.trending;
  } else if (inflight) {
    trending = await inflight;
  } else {
    inflight = computeTrending(now);
    try {
      trending = await inflight;
      cache = { at: Date.now(), trending };
    } finally {
      inflight = null;
    }
  }

  return NextResponse.json({ trending: trending.slice(0, limit), meId: meId || null });
}
