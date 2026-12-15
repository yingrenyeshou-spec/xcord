import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { isRateLimited } from "@/lib/rateLimit";
import { fetchWithDeadline } from "@/lib/safeRemoteImage";

// GET /api/gifs?q=検索語&limit=25&offset=0&type=gif|sticker
// Giphy の GIF/ステッカー検索をサーバー側で代行するプロキシ。
// API キーはサーバー側の環境変数からのみ読み、クライアントには絶対に返さない。
// キー未設定時は 503。ユーザーごとに 30回/60秒に制限する。
const GIPHY_BASE = "https://api.giphy.com/v1";
const SEARCH_TTL_MS = 60 * 1000;
const TRENDING_TTL_MS = 5 * 60 * 1000;
const CACHE_MAX = 200;

type GifItem = { id: string; title: string; url: string; thumb: string };
const cache = new Map<string, { at: number; ttl: number; data: { gifs: GifItem[]; total: number } }>();

function mapGif(g: any): GifItem | null {
  const images = g?.images || {};
  // 2026-12-15 連続スイープ 0141 #9: 原寸 (original) は返さない。
  // 保存・描画側 allowlist (isAllowedGiphyMediaUrl) は縮小
  // レンディションのみ許可するため、fixed 系で代替する。
  const full =
    images.fixed_height?.url ||
    images.fixed_width?.url ||
    images.fixed_height_small?.url ||
    images.fixed_width_small?.url ||
    "";
  const thumb = images.fixed_width_small?.url || full;
  if (!full || typeof g?.id !== "string") return null;
  return { id: g.id, title: typeof g.title === "string" ? g.title : "", url: full, thumb };
}

export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const apiKey = process.env.GIPHY_API_KEY;
  if (!apiKey) {
    return NextResponse.json({ error: "GIF検索は現在利用できません" }, { status: 503 });
  }
  if (isRateLimited(`gifs:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得が多すぎます" }, { status: 429 });
  }
  const { searchParams } = new URL(req.url);
  const q = (searchParams.get("q") || "").trim().slice(0, 100);
  const type = searchParams.get("type") === "sticker" ? "sticker" : "gif";
  // 2026-12-14 連続スイープ 0941 #15: 小数・Infinity のままでは
  // キャッシュキーが毎回変わり上流へ素通りした。整数化＋offset 上限
  // (Giphy の offset 上限 4999) で正規化してからキー化する。
  const rawLimit = Number(searchParams.get("limit"));
  const rawOffset = Number(searchParams.get("offset"));
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(50, Math.floor(rawLimit))) : 25;
  const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.min(4999, Math.floor(rawOffset))) : 0;
  const kind = type === "sticker" ? "stickers" : "gifs";

  const cacheKey = `${type}:${q}:${limit}:${offset}`;
  const isTrending = q === "";
  const cached = cache.get(cacheKey);
  if (cached && Date.now() - cached.at < cached.ttl) {
    return NextResponse.json(cached.data);
  }

  const endpoint = isTrending ? `${GIPHY_BASE}/${kind}/trending` : `${GIPHY_BASE}/${kind}/search`;
  const params = new URLSearchParams({
    api_key: apiKey,
    limit: String(limit),
    offset: String(offset),
    rating: "pg-13",
    lang: "ja",
  });
  if (!isTrending) params.set("q", q);
  let res: Response;
  try {
    // #19: 固定ホスト fetch でも本文サイズ上限付きで読む (従来は
    // 時間制限のみで res.json() の展開に上限が無かった)。
    res = await fetchWithDeadline(`${endpoint}?${params}`, {}, 6000, 2_000_000);
  } catch {
    return NextResponse.json({ error: "GIFを取得できませんでした" }, { status: 502 });
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    return NextResponse.json({ error: "GIFを取得できませんでした" }, { status: 502 });
  }
  let body: any = null;
  try {
    body = await res.json();
  } catch {
    return NextResponse.json({ error: "GIFを取得できませんでした" }, { status: 502 });
  }
  const gifs = (Array.isArray(body?.data) ? body.data : [])
    .map(mapGif)
    .filter((g: GifItem | null): g is GifItem => g !== null);
  const total = typeof body?.pagination?.total_count === "number" ? body.pagination.total_count : gifs.length;
  const data = { gifs, total };
  if (cache.size > CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
  cache.set(cacheKey, { at: Date.now(), ttl: isTrending ? TRENDING_TTL_MS : SEARCH_TTL_MS, data });
  return NextResponse.json(data);
}
