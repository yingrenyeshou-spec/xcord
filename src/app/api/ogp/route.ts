import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { isRateLimited } from "@/lib/rateLimit";
import dns from "node:dns";

// GET /api/ogp?url= — リンク先の OGP メタデータを取得してカード表示に使う。
// SSRF 対策: プライベート/リンクローカル IP への解決は弾き、リダイレクトも
// 1回ごとにホストを検証する（最大3回）。本文は 1MB まで、6秒でタイムアウト。
const MAX_BYTES = 1024 * 1024;
const CACHE_TTL_MS = 60 * 60 * 1000;
const cache = new Map<string, { at: number; data: Record<string, string | null> }>();

function isPrivateIp(ip: string): boolean {
  if (ip.includes(":")) {
    if (ip === "::1") return true;
    const first = parseInt(ip.split(":")[0] || "0", 16);
    if (Number.isNaN(first)) return true;
    // fe80::/10 リンクローカル、fc00::/7 ユニークローカル
    if ((first & 0xffc0) === 0xfe80) return true;
    if ((first & 0xfe00) === 0xfc00) return true;
    return false;
  }
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
  const [a, b] = parts;
  return (
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a === 127 ||
    (a === 169 && b === 254) ||
    a === 0
  );
}

async function assertPublicHost(url: URL): Promise<string | null> {
  const host = url.hostname;
  if (!host || host === "localhost" || host.endsWith(".local")) return "この URL にはアクセスできません";
  try {
    const addrs = await dns.promises.lookup(host, { all: true });
    if (addrs.length === 0 || addrs.some((a) => isPrivateIp(a.address))) {
      return "この URL にはアクセスできません";
    }
  } catch {
    return "URL を解決できませんでした";
  }
  return null;
}

function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}

function metaContent(html: string, prop: string): string | null {
  const patterns = [
    new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]*content=["']([^"']*)["']`, "i"),
    new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*?(?:property|name)=["']${prop}["']`, "i"),
  ];
  for (const re of patterns) {
    const m = html.match(re);
    if (m?.[1]) return decodeEntities(m[1].trim());
  }
  return null;
}

export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  if (isRateLimited(`ogp:${session.user.id}`, 60, 60_000)) {
    return NextResponse.json({ error: "取得が多すぎます" }, { status: 429 });
  }
  const { searchParams } = new URL(req.url);
  const raw = (searchParams.get("url") || "").trim();
  if (!raw) return NextResponse.json({ error: "url が必要です" }, { status: 400 });
  let current: URL;
  try {
    current = new URL(raw);
  } catch {
    return NextResponse.json({ error: "URL が不正です" }, { status: 400 });
  }
  if (current.protocol !== "http:" && current.protocol !== "https:") {
    return NextResponse.json({ error: "http(s) の URL のみ対応しています" }, { status: 400 });
  }

  const cached = cache.get(current.href);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return NextResponse.json(cached.data);
  }

  // リダイレクトを1回ずつ検証しながら追う（最大3回）。
  let res: Response | null = null;
  for (let hop = 0; hop < 4; hop++) {
    const blocked = await assertPublicHost(current);
    if (blocked) return NextResponse.json({ error: blocked }, { status: 400 });
    try {
      res = await fetch(current.href, {
        redirect: "manual",
        signal: AbortSignal.timeout(6000),
        headers: { "user-agent": "SocialHub-OGP/1.0" },
      });
    } catch {
      return NextResponse.json({ error: "ページを取得できませんでした" }, { status: 502 });
    }
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers.get("location");
      if (!loc) break;
      try {
        current = new URL(loc, current.href);
      } catch {
        return NextResponse.json({ error: "リダイレクト先が不正です" }, { status: 400 });
      }
      if (current.protocol !== "http:" && current.protocol !== "https:") {
        return NextResponse.json({ error: "http(s) の URL のみ対応しています" }, { status: 400 });
      }
      res = null;
      continue;
    }
    break;
  }
  if (!res) return NextResponse.json({ error: "ページを取得できませんでした" }, { status: 502 });
  if (!res.ok) return NextResponse.json({ error: "ページを取得できませんでした" }, { status: 502 });
  const contentType = res.headers.get("content-type") || "";
  if (!contentType.includes("text/html")) {
    return NextResponse.json({ title: null, description: null, image: null, siteName: null, url: current.href });
  }

  // 本文を 1MB まで読む（大きなページでもメモリを食わないよう打ち切る）。
  let html = "";
  try {
    const reader = res.body?.getReader();
    if (!reader) return NextResponse.json({ error: "ページを取得できませんでした" }, { status: 502 });
    const decoder = new TextDecoder();
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      html += decoder.decode(value, { stream: true });
      if (total >= MAX_BYTES) break;
    }
    html += decoder.decode();
  } catch {
    return NextResponse.json({ error: "ページを取得できませんでした" }, { status: 502 });
  }

  const title =
    metaContent(html, "og:title") ||
    html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1]?.trim() ||
    null;
  const description = metaContent(html, "og:description") || metaContent(html, "description");
  const rawImage = metaContent(html, "og:image");
  let image: string | null = null;
  if (rawImage) {
    try {
      image = new URL(rawImage, current.href).href;
    } catch {
      image = null;
    }
  }
  const siteName = metaContent(html, "og:site_name") || current.hostname;
  const data = { title, description, image, siteName, url: current.href };
  if (cache.size > 500) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
  cache.set(current.href, { at: Date.now(), data });
  return NextResponse.json(data);
}
