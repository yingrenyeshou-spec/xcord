import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { isRateLimited } from "@/lib/rateLimit";
import { isAllowedPostImageUrl } from "@/lib/imagekitUrl";
import { extractPlainTitle, parseMetaContents } from "@/lib/htmlText";
import { bareHostname, isForbiddenAddress } from "@/lib/safeRemoteImage";
import dns from "node:dns";

// GET /api/ogp?url= — リンク先の OGP メタデータを取得してカード表示に使う。
// SSRF 対策: プライベート/リンクローカル IP への解決は弾き、リダイレクトも
// 1回ごとにホストを検証する（最大3回）。本文は 1MB まで、6秒でタイムアウト。
const MAX_BYTES = 1024 * 1024;
const CACHE_TTL_MS = 60 * 60 * 1000;
const cache = new Map<string, { at: number; data: Record<string, string | null> }>();

// 2026-12-14 連続スイープ 0941 #8: SSRF 判定は safeRemoteImage の
// isForbiddenAddress に共通化した (従来の独自 isPrivateIp には NAT64
// 64:ff9b::/96・6to4・Teredo・224/4・240/4・文書用レンジが無かった)。
// 注: 検証 (lookup) と fetch で別々に名前解決するため、TTL=0 の DNS
// リバインディング (TOCTOU) は完全には防げていない。解決済み IP への
// fetch 固定にはカスタム dispatcher が必要で、現状の依存関係には無い
// (undici はトップレベル依存でなく、next 内蔵版の直輸入は脆い) ため未対応。

async function assertPublicHost(url: URL): Promise<string | null> {
  // 2026-12-15 連続スイープ 0941 C班 #4: IPv6 リテラルは hostname が
  // "[...]" 付きで返り dns.lookup が失敗していたため括弧を外す。
  const host = bareHostname(url.hostname);
  if (!host || host === "localhost" || host.endsWith(".local")) return "この URL にはアクセスできません";
  try {
    // #11: DNS 解決にも上限を付ける (fetch 側の 6 秒とは別に待たない)。
    let timer: ReturnType<typeof setTimeout> | undefined;
    const addrs = await Promise.race([
      dns.promises.lookup(host, { all: true }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("dns timeout")), 3000);
        timer.unref?.();
      }),
    ]).finally(() => {
      if (timer) clearTimeout(timer);
    });
    if (addrs.length === 0 || addrs.some((a) => isForbiddenAddress(a.address))) {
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

// メタ抽出は線形スキャナ (htmlText.parseMetaContents) で行う。
// 従来の <meta[^>]+...content=... 正規表現は閉じ ">" の無い細工ページで
// 二次式に爆発した (2026-12-12 スイープ 17:41 #1)。探索は先頭 64KB まで。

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
  // 認証情報付き URL は fetch が例外を投げて 502 になるだけだったため、
  // 明示的に 400 で弾く (safeHref / fetchPinned 系と同じ判定)。
  if (current.username || current.password) {
    return NextResponse.json({ error: "認証情報付き URL には対応していません" }, { status: 400 });
  }

  const initialHref = current.href;
  const cached = cache.get(initialHref);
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
      await res.body?.cancel().catch(() => {}); // #11: 読まない本文は即 cancel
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
      if (current.username || current.password) {
        return NextResponse.json({ error: "認証情報付き URL には対応していません" }, { status: 400 });
      }
      res = null;
      continue;
    }
    break;
  }
  if (!res) return NextResponse.json({ error: "ページを取得できませんでした" }, { status: 502 });
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    return NextResponse.json({ error: "ページを取得できませんでした" }, { status: 502 });
  }
  const contentType = res.headers.get("content-type") || "";
  if (!contentType.includes("text/html")) {
    await res.body?.cancel().catch(() => {});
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
      if (total >= MAX_BYTES) {
        await reader.cancel().catch(() => {}); // #11: 打ち切り時は即 cancel
        break;
      }
    }
    html += decoder.decode();
  } catch {
    return NextResponse.json({ error: "ページを取得できませんでした" }, { status: 502 });
  }

  const metas = parseMetaContents(html);
  // #19: メタは切り詰めてからキャッシュする (従来は最大約 64KB の
  // メタを無加工で最大 500 件保持していた)。
  const metaContent = (prop: string, maxLen = 1000): string | null => {
    const value = metas.get(prop);
    return value ? decodeEntities(value.trim()).slice(0, maxLen) || null : null;
  };
  const title = metaContent("og:title", 300) || extractPlainTitle(html)?.slice(0, 300) || null;
  const description = metaContent("og:description") || metaContent("description");
  const rawImage = metaContent("og:image");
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
  const siteName = metaContent("og:site_name", 200) || current.hostname;
  const data = { title, description, image, siteName, url: current.href };
  // #19: 初期 URL でも保存する (従来は最終 URL のみで、リダイレクト
  // 経由の URL は毎回再取得していた)。
  for (const key of new Set([initialHref, current.href])) {
    while (cache.size >= 500 && !cache.has(key)) {
      const oldest = cache.keys().next().value;
      if (!oldest) break;
      cache.delete(oldest);
    }
    cache.set(key, { at: Date.now(), data });
  }
  return NextResponse.json(data);
}
