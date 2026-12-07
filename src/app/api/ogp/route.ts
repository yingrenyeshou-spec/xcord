import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { isRateLimited } from "@/lib/rateLimit";
import { isAllowedPostImageUrl } from "@/lib/imagekitUrl";
import dns from "node:dns";

// GET /api/ogp?url= — リンク先の OGP メタデータを取得してカード表示に使う。
// SSRF 対策: プライベート/リンクローカル IP への解決は弾き、リダイレクトも
// 1回ごとにホストを検証する（最大3回）。本文は 1MB まで、6秒でタイムアウト。
const MAX_BYTES = 1024 * 1024;
const CACHE_TTL_MS = 60 * 60 * 1000;
const cache = new Map<string, { at: number; data: Record<string, string | null> }>();

// IPv4 のプライベート / 特殊レンジ判定 (a.b.c.d の各オクテット)。
function isPrivateIpv4(a: number, b: number, c: number): boolean {
  return (
    a === 10 || // 10.0.0.0/8
    (a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12
    (a === 192 && b === 168) || // 192.168.0.0/16
    a === 127 || // 127.0.0.0/8 loopback
    (a === 169 && b === 254) || // 169.254.0.0/16 link-local
    a === 0 || // 0.0.0.0/8
    (a === 100 && b >= 64 && b <= 127) || // 100.64.0.0/10 CGNAT
    (a === 192 && b === 0 && c === 0) || // 192.0.0.0/24
    (a === 198 && (b === 18 || b === 19)) // 198.18.0.0/15 benchmarking
  );
}

// IPv6 を 8 グループ (各 0〜0xffff) に展開する。:: の圧縮と埋め込み IPv4
// (例: ::ffff:127.0.0.1) に対応する。展開できない不正な形式は null
// (呼び出し側は private 扱い＝フェイルクローズ)。
function expandIpv6(ip: string): number[] | null {
  let s = ip.toLowerCase();
  const dotIdx = s.lastIndexOf(".");
  if (dotIdx !== -1) {
    const lastColon = s.lastIndexOf(":", dotIdx);
    if (lastColon === -1) return null;
    const oct = s.slice(lastColon + 1).split(".");
    if (oct.length !== 4) return null;
    const nums = oct.map((x) => (/^\d+$/.test(x) ? Number(x) : NaN));
    if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    s =
      s.slice(0, lastColon + 1) +
      (((nums[0] << 8) | nums[1]).toString(16)) +
      ":" +
      (((nums[2] << 8) | nums[3]).toString(16));
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const parse = (part: string): number[] | null => {
    if (part === "") return [];
    const out: number[] = [];
    for (const g of part.split(":")) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
      out.push(parseInt(g, 16));
    }
    return out;
  };
  if (halves.length === 1) {
    const g = parse(halves[0]);
    return g && g.length === 8 ? g : null;
  }
  const head = parse(halves[0]);
  const tail = parse(halves[1]);
  if (!head || !tail) return null;
  if (head.length + tail.length > 7) return null;
  return [...head, ...new Array(8 - head.length - tail.length).fill(0), ...tail];
}

function isPrivateIp(ip: string): boolean {
  if (ip.includes(":")) {
    const g = expandIpv6(ip);
    if (!g) return true;
    const [g0, g1, g2, g3, g4, g5, g6, g7] = g;
    if (g.every((x) => x === 0)) return true; // ::/128 unspecified
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && g7 === 1) return true; // ::1/128 loopback
    if ((g0 & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((g0 & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
    if (g0 === 0x2001 && g1 === 0x0db8) return true; // 2001:db8::/32 documentation
    // ::ffff:0:0/96 IPv4-mapped: 埋め込み IPv4 で判定する
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
      return isPrivateIpv4((g6 >> 8) & 0xff, g6 & 0xff, (g7 >> 8) & 0xff);
    }
    return false;
  }
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
  const [a, b, c] = parts;
  return isPrivateIpv4(a, b, c);
}

// 注: 検証 (lookup) と fetch で別々に名前解決するため、TTL=0 の DNS
// リバインディング (TOCTOU) は完全には防げていない。解決済み IP への
// fetch 固定にはカスタム dispatcher が必要で、現状の依存関係には無い
// (undici はトップレベル依存でなく、next 内蔵版の直輸入は脆い) ため未対応。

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
  // 2026-12-07 blitz 1741 #1: 範囲外の数値文字参照 (例 &#2000000;) で
  // String.fromCodePoint が RangeError → 500 になっていた。0〜0x10FFFF
  // の範囲外・NaN は空文字にする (有効な参照は従来通りデコードする)。
  const fromCodePointSafe = (cp: number) =>
    Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
  return s
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => fromCodePointSafe(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => fromCodePointSafe(parseInt(n, 16)));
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
  // 既定ポート (http:80 / https:443) 以外は拒否する。任意ポートを許すと
  // 公開ホストのポート probe や非 HTTP サービスへの固定 GET に使える。
  // リダイレクト先もホップ毎に同じ検査をする (下のループ内)。
  if (current.port && current.port !== (current.protocol === "https:" ? "443" : "80")) {
    return NextResponse.json({ error: "既定ポート以外の URL には対応していません" }, { status: 400 });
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
      if (current.port && current.port !== (current.protocol === "https:" ? "443" : "80")) {
        return NextResponse.json({ error: "既定ポート以外の URL には対応していません" }, { status: 400 });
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
      const resolved = new URL(rawImage, current.href).href;
      // B1 (2026-11-21 01:41 #2): og:image も投稿画像と同じ allowlist で弾く。
      // 任意ホストを許すと、リンク1つで閲覧者全員の IP・UA が画像ホストへ
      // 漏れる (トラッキングピクセル)。許可外は画像なしで返す。
      image = isAllowedPostImageUrl(resolved) ? resolved : null;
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
