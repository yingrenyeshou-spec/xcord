// POST /api/translate
// 投稿本文などの短文をサーバー側で日本語へ翻訳するプロキシ。
// API キーは使わない。無料・キー不要の翻訳 API を使う。
//
// 優先: MyMemory (api.mymemory.translated.net)
//   - 匿名利用は 1クエリ 500 文字まで・1日 5000 文字までの制限があるため、
//     500 文字を超えるテキストは文区切りで分割して複数回呼ぶ。
//   - 言語は langpair=autodetect|ja で自動判定する。
// フォールバック: Google 翻訳の非公式エンドポイント (translate.googleapis.com)
//   - Google の正式な API ではなく、API キーは不要だがいつ止まるか分からない。
//   - UA ヘッダー無しだと Google のブロックページが返るため、ブラウザ風 UA を付ける。
//   - 両方失敗した場合は 502 を返し、クライアントは原文のまま表示する。
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { createHash } from "crypto";
import { authOptions } from "@/lib/auth";
import { isRateLimited } from "@/lib/rateLimit";
import { fetchWithDeadline } from "@/lib/safeRemoteImage";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";

const MYMEMORY_BASE = "https://api.mymemory.translated.net";
const GOOGLE_BASE = "https://translate.googleapis.com/translate_a/single";
// ブラウザ風 UA が無いと Google の非公式エンドポイントはブロックページを返す
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

const MAX_TEXT_LEN = 2000;
const MYMEMORY_MAX_QUERY = 500;
const FETCH_TIMEOUT_MS = 6000;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_MAX = 500;

// MyMemory 匿名枠は 1日 5000 文字 (サーバー egress IP 共有)。ユーザー毎の
// 回数制限だけでは 1ユーザー 3リクエストで枯渇するため、サーバー側で日次
// 文字数バジェットを持つ。予算切れのチャンクは MyMemory を飛ばして Google
// へ直接フォールバックする (サービス停止ではなく品質の低下に留める)。
// 既存の翻訳キャッシュと同じくプロセス内メモリ管理 (単一インスタンス運用)。
const MYMEMORY_DAILY_BUDGET_CHARS = 5000;
let myMemoryBudgetDay = "";
let myMemoryBudgetUsed = 0;

function myMemoryBudgetRemaining(): number {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== myMemoryBudgetDay) {
    myMemoryBudgetDay = today;
    myMemoryBudgetUsed = 0;
  }
  return Math.max(0, MYMEMORY_DAILY_BUDGET_CHARS - myMemoryBudgetUsed);
}

function consumeMyMemoryBudget(chars: number): boolean {
  if (myMemoryBudgetRemaining() < chars) return false;
  myMemoryBudgetUsed += chars;
  return true;
}

const cache = new Map<string, { at: number; text: string }>();

// 日本語を含む、またはラテン文字を含まないテキストは翻訳対象外
const JAPANESE_RE = /[\u3040-\u309f\u30a0-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/;
const LATIN_RE = /[A-Za-z]/;

function cacheKey(text: string): string {
  return createHash("sha256").update(`ja\n${text}`).digest("hex");
}

// MyMemory は 1クエリ 500 文字まで。長いテキストは文区切りで分割する。
function splitIntoChunks(text: string, max = MYMEMORY_MAX_QUERY): string[] {
  if (text.length <= max) return [text];
  const chunks: string[] = [];
  let rest = text;
  while (rest.length > max) {
    const head = rest.slice(0, max);
    const cut = Math.max(
      head.lastIndexOf("\n"),
      head.lastIndexOf("。"),
      head.lastIndexOf(". "),
      head.lastIndexOf("! "),
      head.lastIndexOf("? "),
      head.lastIndexOf("、")
    );
    // 区切りが先頭寄りすぎる場合は無理に区切らず max 文字で切る
    const at = cut < 100 ? max : cut + 1;
    chunks.push(rest.slice(0, at));
    rest = rest.slice(at).trimStart();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

async function translateMyMemoryChunk(text: string): Promise<string | null> {
  const params = new URLSearchParams({ q: text, langpair: "autodetect|ja" });
  let res: Response;
  try {
    // #19: 本文サイズ上限付きで読む (従来は時間制限のみ)。
    res = await fetchWithDeadline(`${MYMEMORY_BASE}/get?${params}`, {}, FETCH_TIMEOUT_MS, 1_000_000);
  } catch {
    return null;
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  const body: any = await res.json().catch(() => null);
  if (body?.responseStatus !== 200) return null;
  const translated = body?.responseData?.translatedText;
  if (typeof translated !== "string" || !translated.trim()) return null;
  const t = translated.trim();
  // エラー文言が translatedText に入って返る場合がある
  if (/^(QUERY LENGTH LIMIT EXCEEDED|QUOTA FINISHED|INVALID|NO QUERY SPECIFIED)/i.test(t)) return null;
  // 翻訳されず原文がそのまま返った場合は失敗扱い（フォールバックへ）
  if (t === text.trim()) return null;
  return t;
}

async function translateGoogleChunk(text: string): Promise<string | null> {
  const params = new URLSearchParams({ client: "gtx", sl: "auto", tl: "ja", dt: "t", q: text });
  let res: Response;
  try {
    res = await fetchWithDeadline(
      `${GOOGLE_BASE}?${params}`,
      { headers: { "User-Agent": BROWSER_UA } },
      FETCH_TIMEOUT_MS,
      1_000_000
    );
  } catch {
    return null;
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  const body: any = await res.json().catch(() => null);
  if (!Array.isArray(body?.[0])) return null;
  const out = body[0].map((seg: any) => (typeof seg?.[0] === "string" ? seg[0] : "")).join("");
  if (!out.trim() || out.trim() === text.trim()) return null;
  return out;
}

async function translateText(text: string): Promise<string | null> {
  const chunks = splitIntoChunks(text);
  const out: string[] = [];
  for (const chunk of chunks) {
    // 日次バジェット内でのみ MyMemory を試す (試行時に文字数を消費する)。
    // 予算切れなら Google へ直接フォールバックする。
    const translated = consumeMyMemoryBudget(chunk.length)
      ? (await translateMyMemoryChunk(chunk)) ?? (await translateGoogleChunk(chunk))
      : await translateGoogleChunk(chunk);
    if (!translated) return null;
    out.push(translated);
  }
  const joined = out.join("");
  return joined.trim() ? joined : null;
}

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  if (isRateLimited(`translate:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "翻訳回数が多すぎます" }, { status: 429 });
  }
  // 2026-12-15 連続スイープ 0141 #1: 生 req.json() を parseJsonBody に寄せる (1MB 上限・413。
  // チャンク転送でも上限が効く)。不正 JSON・空ボディは従来通り {} 扱い。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const text = typeof body?.text === "string" ? body.text : "";
  if (!text.trim() || text.length > MAX_TEXT_LEN) {
    return NextResponse.json({ error: "翻訳できないテキストです" }, { status: 400 });
  }
  // 日本語を含む、またはラテン文字を含まないテキストは翻訳しない（ quota 消費防止）
  if (JAPANESE_RE.test(text) || !LATIN_RE.test(text)) {
    return NextResponse.json({ error: "翻訳不要なテキストです" }, { status: 400 });
  }

  const key = cacheKey(text);
  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return NextResponse.json({ translatedText: cached.text, cached: true });
  }
  const translated = await translateText(text);
  if (!translated) {
    return NextResponse.json({ error: "翻訳に失敗しました" }, { status: 502 });
  }
  if (cache.size > CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
  cache.set(key, { at: Date.now(), text: translated });
  return NextResponse.json({ translatedText: translated });
}
