// Amazon Music ダウンロードのサーバー側共通処理 (2026-12-16)。
// 取得は第三者ゲートウェイ amz.dezalty.com 経由で、トークンは環境変数
// AMAZON_MUSIC_TOKEN (未設定なら「現在取得できません」を返すだけで、
// 1 日上限は消費しない)。ゲートウェイのレスポンス形は未検証のため、
// パースはすべて防御的に行い、直接再生できる音声が得られた場合だけ保存する。
// Widevine 等で保護された形式は復号せずエラーにし、上限も消費しない。
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";

export const MUSIC_DOWNLOAD_LIMIT_NORMAL = 5;
export const MUSIC_DOWNLOAD_LIMIT_VERIFIED = 50;

const GATEWAY_BASE = "https://amz.dezalty.com";
const GATEWAY_TIMEOUT_MS = 20_000;
const AUDIO_DOWNLOAD_TIMEOUT_MS = 60_000;
// 1 曲の保存上限 (ロスレスでも収まる大きさ。超えたら保存せず枠を戻す)。
const MAX_AUDIO_BYTES = 80 * 1024 * 1024;
const MAX_SEGMENTS = 2_000;

const UNAVAILABLE_MESSAGE = "現在、曲を取得できません。しばらくしてから再度お試しください";

/** JST の YYYY-MM-DD。1 日上限の日付境界に使う。 */
export function jstDayKey(now: Date = new Date()): string {
  // JST は UTC+9 固定 (サマータイムなし) なので単純にずらしてよい。
  const jst = new Date(now.getTime() + 9 * 60 * 60_000);
  const y = jst.getUTCFullYear();
  const m = String(jst.getUTCMonth() + 1).padStart(2, "0");
  const d = String(jst.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export type MusicQuota = {
  limit: number;
  used: number;
  remaining: number;
  isVerified: boolean;
};

export async function getMusicQuota(userId: string): Promise<MusicQuota> {
  const [user, used] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { isVerified: true } }),
    prisma.musicDownloadLog.count({ where: { userId, dayKey: jstDayKey() } }),
  ]);
  const isVerified = !!user?.isVerified;
  const limit = isVerified ? MUSIC_DOWNLOAD_LIMIT_VERIFIED : MUSIC_DOWNLOAD_LIMIT_NORMAL;
  return { limit, used, remaining: Math.max(0, limit - used), isVerified };
}

export type ReserveResult =
  | { kind: "reserved"; logId: string; quota: MusicQuota }
  | { kind: "alreadyOwned"; trackId: string; quota: MusicQuota }
  | { kind: "overLimit"; quota: MusicQuota };

/**
 * 上限枠を原子的に予約する。advisory lock で同一ユーザーの同日分を直列化し、
 * count → log 作成を同一トランザクションで行うため、並行リクエストでも
 * 上限を超えない。既に持っている曲は枠を消費せず alreadyOwned を返す。
 * 取得に失敗したら呼び出し側が refundMusicDownload(logId) で枠を戻すこと。
 */
export async function reserveMusicDownload(userId: string, asin: string): Promise<ReserveResult> {
  const dayKey = jstDayKey();
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${userId + dayKey}))`;
    // トランザクション内は直列に読む (同一接続での並行クエリを避ける)。
    const user = await tx.user.findUnique({ where: { id: userId }, select: { isVerified: true } });
    const existing = await tx.userTrack.findUnique({
      where: { userId_asin: { userId, asin } },
      select: { id: true },
    });
    const used = await tx.musicDownloadLog.count({ where: { userId, dayKey } });
    const isVerified = !!user?.isVerified;
    const limit = isVerified ? MUSIC_DOWNLOAD_LIMIT_VERIFIED : MUSIC_DOWNLOAD_LIMIT_NORMAL;
    const quota: MusicQuota = { limit, used, remaining: Math.max(0, limit - used), isVerified };
    if (existing) return { kind: "alreadyOwned", trackId: existing.id, quota };
    if (used >= limit) return { kind: "overLimit", quota };
    const log = await tx.musicDownloadLog.create({ data: { userId, asin, dayKey } });
    return {
      kind: "reserved",
      logId: log.id,
      quota: { limit, used: used + 1, remaining: Math.max(0, limit - used - 1), isVerified },
    };
  });
}

/** 取得失敗時に予約した枠を戻す (log を消す)。失敗しても throw しない。 */
export async function refundMusicDownload(logId: string): Promise<void> {
  try {
    await prisma.musicDownloadLog.deleteMany({ where: { id: logId } });
  } catch (err) {
    logger.warn("music download refund failed", {
      logId,
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

// ---------------------------------------------------------------------------
// ゲートウェイ呼び出し
// ---------------------------------------------------------------------------

export class MusicGatewayError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function gatewayGet(path: string): Promise<unknown> {
  const token = process.env.AMAZON_MUSIC_TOKEN;
  if (!token) throw new MusicGatewayError(503, UNAVAILABLE_MESSAGE);
  let res: Response;
  try {
    res = await fetch(`${GATEWAY_BASE}${path}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        // ゲートウェイ前段の bot 判定 (Cloudflare 1010) 回避用。
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        "Accept-Language": "ja-JP,ja;q=0.9",
      },
      redirect: "manual",
      signal: AbortSignal.timeout(GATEWAY_TIMEOUT_MS),
    });
  } catch (err) {
    logger.warn("amazon music gateway fetch failed", {
      path,
      message: err instanceof Error ? err.message : String(err),
    });
    throw new MusicGatewayError(503, UNAVAILABLE_MESSAGE);
  }
  if (res.status === 404) throw new MusicGatewayError(404, "曲が見つかりませんでした");
  if (res.status === 429) {
    throw new MusicGatewayError(429, "混み合っています。しばらくしてから再度お試しください");
  }
  // 401/403 (トークン失効)・5xx (ゲートウェイ停止中) などはすべて
  // 「現在取得できません」に寄せる。内部事情をユーザーに出さない。
  if (!res.ok) {
    logger.warn("amazon music gateway error", { path, status: res.status });
    throw new MusicGatewayError(503, UNAVAILABLE_MESSAGE);
  }
  try {
    return await res.json();
  } catch {
    throw new MusicGatewayError(503, UNAVAILABLE_MESSAGE);
  }
}

// ---------------------------------------------------------------------------
// 防御的パース (レスポンス形が未検証のため、ありそうな形をすべて拾う)
// ---------------------------------------------------------------------------

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** { success, data } 形式なら data を剥がす。 */
function unwrap(v: unknown): unknown {
  if (isRecord(v) && "data" in v && (v.success === true || isRecord(v.data) || Array.isArray(v.data))) {
    return v.data;
  }
  return v;
}

function pickString(obj: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const v = obj[key];
    if (typeof v === "string" && v.trim()) return v.trim();
    // artist: { name } / album: { title } のような入れ子。
    if (isRecord(v)) {
      const nested = pickString(v, ["name", "title", "displayName"]);
      if (nested) return nested;
    }
    // artists: ["A", "B"] / artists: [{ name }]
    if (Array.isArray(v) && v.length > 0) {
      const names = v
        .map((item) =>
          typeof item === "string" ? item : isRecord(item) ? pickString(item, ["name", "title"]) : null
        )
        .filter((s): s is string => !!s);
      if (names.length > 0) return names.join(", ");
    }
  }
  return null;
}

function pickDurationSec(obj: Record<string, unknown>): number | null {
  for (const key of ["durationSec", "durationSeconds", "duration", "lengthSec", "length"]) {
    const v = obj[key];
    const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
    if (!Number.isFinite(n) || n <= 0) continue;
    // ミリ秒で返ってくる形 (1 時間 = 3600 秒を超える値は ms とみなす)。
    return Math.round(n > 3600 ? n / 1000 : n);
  }
  return null;
}

export type GatewayTrack = {
  asin: string;
  title: string;
  artist: string;
  album: string | null;
  durationSec: number | null;
  coverUrl: string | null;
};

function parseTrack(raw: unknown): GatewayTrack | null {
  const obj = unwrap(raw);
  if (!isRecord(obj)) return null;
  const asin = pickString(obj, ["asin", "trackId", "id"]);
  const title = pickString(obj, ["title", "name", "trackTitle"]);
  if (!asin || !title) return null;
  const cover =
    pickString(obj, ["coverUrl", "cover", "imageUrl", "image", "artworkUrl", "artwork", "thumbnailUrl"]) ??
    (isRecord(obj.album) ? pickString(obj.album, ["coverUrl", "cover", "imageUrl", "image", "artworkUrl"]) : null);
  return {
    asin,
    title,
    artist: pickString(obj, ["artist", "artists", "artistName", "performer"]) ?? "不明なアーティスト",
    album: pickString(obj, ["album", "albumTitle", "albumName"]),
    durationSec: pickDurationSec(obj),
    coverUrl: cover && /^https:\/\//.test(cover) ? cover : null,
  };
}

/** 検索レスポンスから曲の配列を取り出す (形が複数ありうる)。 */
function extractTrackList(raw: unknown): unknown[] {
  const root = unwrap(raw);
  if (Array.isArray(root)) return root;
  if (!isRecord(root)) return [];
  for (const key of ["tracks", "results", "items", "songs"]) {
    const v = root[key];
    if (Array.isArray(v)) return v;
    if (isRecord(v) && Array.isArray(v.items)) return v.items;
  }
  return [];
}

export async function searchGatewayTracks(query: string, limit = 20): Promise<GatewayTrack[]> {
  const raw = await gatewayGet(`/search?query=${encodeURIComponent(query)}&limit=${limit}`);
  const seen = new Set<string>();
  const tracks: GatewayTrack[] = [];
  for (const item of extractTrackList(raw)) {
    const track = parseTrack(item);
    if (!track || seen.has(track.asin)) continue;
    seen.add(track.asin);
    tracks.push(track);
    if (tracks.length >= limit) break;
  }
  return tracks;
}

export async function getGatewayTrack(asin: string): Promise<GatewayTrack | null> {
  const raw = await gatewayGet(`/tracks/${encodeURIComponent(asin)}`);
  return parseTrack(raw);
}

// ---------------------------------------------------------------------------
// ストリーム取得: 直接再生できる音声だけを保存する。
// 保護 (Widevine/CENC) が検出されたら復号せずエラーにする。
// ---------------------------------------------------------------------------

export type FetchedAudio = { buffer: Buffer; mime: string; ext: string };

const ENCRYPTED_MESSAGE = "この曲は保護された形式のため、現在取得できません";

/** JSON のどこかに保護の痕跡があるか (キー名と値の両方を見る)。 */
function hasEncryptionMarker(value: unknown, depth = 0): boolean {
  if (depth > 8 || value === null || value === undefined) return false;
  if (typeof value === "string") {
    return /widevine|playready|fairplay|urn:mpeg:dash:mp4protection|pssh/i.test(value);
  }
  if (Array.isArray(value)) return value.some((v) => hasEncryptionMarker(v, depth + 1));
  if (!isRecord(value)) return false;
  for (const [key, v] of Object.entries(value)) {
    if (/widevine|pssh|cenc|drm|license_?url|key_?id/i.test(key) && v !== null && v !== false && v !== "") {
      return true;
    }
    if (/^encrypt/i.test(key) && v !== null && v !== false && v !== "" && v !== "none") return true;
    if (hasEncryptionMarker(v, depth + 1)) return true;
  }
  return false;
}

/** JSON 内の https URL をすべて集める。 */
function collectUrls(value: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 8 || value === null || value === undefined) return out;
  if (typeof value === "string") {
    if (/^https:\/\//.test(value)) out.push(value);
    return out;
  }
  if (Array.isArray(value)) {
    for (const v of value) collectUrls(v, out, depth + 1);
    return out;
  }
  if (isRecord(value)) {
    for (const v of Object.values(value)) collectUrls(v, out, depth + 1);
  }
  return out;
}

function urlPath(url: string): string {
  try {
    return new URL(url).pathname.toLowerCase();
  } catch {
    return "";
  }
}

const DIRECT_AUDIO_EXT = /\.(m4a|mp3|aac|flac|ogg|opus|wav|mp4|m4s|ts)$/;

async function downloadBytes(url: string, maxBytes: number): Promise<Buffer> {
  let res: Response;
  try {
    res = await fetch(url, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        "Accept-Language": "ja-JP,ja;q=0.9",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(AUDIO_DOWNLOAD_TIMEOUT_MS),
    });
  } catch {
    throw new MusicGatewayError(503, UNAVAILABLE_MESSAGE);
  }
  if (!res.ok || !res.body) throw new MusicGatewayError(503, UNAVAILABLE_MESSAGE);
  const chunks: Buffer[] = [];
  let total = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new MusicGatewayError(422, "この曲はサイズが大きすぎるため取得できません");
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

/** 先頭バイトから音声形式を判定する。音声でなければ null (HTML/JSON 等を弾く)。 */
function sniffAudio(buffer: Buffer): { mime: string; ext: string } | null {
  if (buffer.length < 12) return null;
  // ISO BMFF (m4a/mp4): 4 バイト目から "ftyp"
  if (buffer.toString("ascii", 4, 8) === "ftyp") return { mime: "audio/mp4", ext: "m4a" };
  if (buffer.toString("ascii", 0, 3) === "ID3" || (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0)) {
    // ADTS AAC も 0xFFF 同期だが、mp3 として保存してもブラウザは再生できる。
    return { mime: "audio/mpeg", ext: "mp3" };
  }
  if (buffer.toString("ascii", 0, 4) === "fLaC") return { mime: "audio/flac", ext: "flac" };
  if (buffer.toString("ascii", 0, 4) === "OggS") return { mime: "audio/ogg", ext: "ogg" };
  if (buffer.toString("ascii", 0, 4) === "RIFF") return { mime: "audio/wav", ext: "wav" };
  // MPEG-TS (HLS セグメント連結): 同期バイト 0x47 が 188 バイト周期。
  if (buffer[0] === 0x47 && buffer.length > 376 && buffer[188] === 0x47 && buffer[376] === 0x47) {
    return { mime: "video/mp2t", ext: "ts" };
  }
  return null;
}

/** セグメント URL 群を順序付きで連結して 1 ファイルにする。 */
async function downloadSegments(urls: string[]): Promise<Buffer> {
  if (urls.length === 0 || urls.length > MAX_SEGMENTS) {
    throw new MusicGatewayError(422, ENCRYPTED_MESSAGE);
  }
  const parts: Buffer[] = [];
  let total = 0;
  for (const url of urls) {
    const part = await downloadBytes(url, MAX_AUDIO_BYTES - total);
    total += part.length;
    parts.push(part);
  }
  return Buffer.concat(parts);
}

/** セグメント URL をファイル名中の番号で並べ替える (init は先頭)。 */
function sortSegmentUrls(urls: string[]): string[] {
  const score = (url: string): [number, number] => {
    const path = urlPath(url);
    if (/init/.test(path)) return [0, 0];
    const nums = path.match(/\d+/g);
    return [1, nums ? Number(nums[nums.length - 1]) : 0];
  };
  return [...urls].sort((a, b) => {
    const [ga, na] = score(a);
    const [gb, nb] = score(b);
    return ga - gb || na - nb;
  });
}

/** DASH (.mpd) / HLS (.m3u8) マニフェストからセグメント URL を取り出す。 */
async function segmentsFromManifest(manifestUrl: string): Promise<string[]> {
  const text = (await downloadBytes(manifestUrl, 4 * 1024 * 1024)).toString("utf8");
  if (/ContentProtection|widevine|playready|fairplay|pssh|#EXT-X-KEY/i.test(text)) {
    throw new MusicGatewayError(422, ENCRYPTED_MESSAGE);
  }
  const base = new URL(manifestUrl);
  const resolve = (u: string) => new URL(u, base).toString();
  const urls: string[] = [];
  if (text.includes("#EXTM3U")) {
    // HLS: #EXT-X-MAP の初期化セグメント + 本体行。
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      if (trimmed.startsWith("#EXT-X-MAP")) {
        const m = trimmed.match(/URI="([^"]+)"/);
        if (m) urls.push(resolve(m[1]));
      } else if (!trimmed.startsWith("#")) {
        urls.push(resolve(trimmed));
      }
    }
    return urls;
  }
  // DASH: SegmentList の Initialization / SegmentURL。$Number$ テンプレートは
  // 番号範囲がマニフェストだけでは確定できないため未対応 (エラーにする)。
  if (/\$Number\$|\$Time\$/.test(text)) throw new MusicGatewayError(422, ENCRYPTED_MESSAGE);
  const baseUrlMatch = text.match(/<BaseURL>([^<]+)<\/BaseURL>/);
  const dashBase = baseUrlMatch ? new URL(baseUrlMatch[1].trim(), base) : base;
  const initMatch = text.match(/<Initialization[^>]*sourceURL="([^"]+)"/);
  if (initMatch) urls.push(new URL(initMatch[1], dashBase).toString());
  for (const m of text.matchAll(/<SegmentURL[^>]*media="([^"]+)"/g)) {
    urls.push(new URL(m[1], dashBase).toString());
  }
  return urls;
}

/**
 * 1 品質分のストリームレスポンスから音声バイト列を取り出す。
 * 直接 URL → セグメント群 → マニフェスト の順に試し、どれも無ければ
 * 保護形式としてエラーにする (上限は呼び出し側で戻す)。
 */
async function audioFromStreamResponse(raw: unknown): Promise<FetchedAudio> {
  if (hasEncryptionMarker(raw)) throw new MusicGatewayError(422, ENCRYPTED_MESSAGE);
  const urls = [...new Set(collectUrls(unwrap(raw)))];
  const audioUrls = urls.filter((u) => DIRECT_AUDIO_EXT.test(urlPath(u)));
  const manifestUrls = urls.filter((u) => /\.(mpd|m3u8)$/.test(urlPath(u)));

  // セグメントらしき URL が複数あれば連結、1 本だけなら直接ファイルとみなす。
  // 「数字だけ違う同型 URL が複数」もセグメント群とみなす (品質違いの
  // 候補が並ぶ形と区別するため、パス中の数字を伏せて同型かを見る)。
  const segmentLike = audioUrls.filter((u) => /segment|fragment|chunk|init|\.(m4s|ts)$/.test(urlPath(u)));
  const shapeOf = (u: string) => urlPath(u).replace(/\d+/g, "#");
  const sameShape =
    audioUrls.length >= 2 && audioUrls.every((u) => shapeOf(u) === shapeOf(audioUrls[0]));
  let buffer: Buffer | null = null;
  if (segmentLike.length >= 2) {
    buffer = await downloadSegments(sortSegmentUrls(segmentLike));
  } else if (sameShape) {
    buffer = await downloadSegments(sortSegmentUrls(audioUrls));
  } else if (audioUrls.length >= 1) {
    buffer = await downloadBytes(audioUrls[0], MAX_AUDIO_BYTES);
  } else if (manifestUrls.length >= 1) {
    const segments = await segmentsFromManifest(manifestUrls[0]);
    buffer = await downloadSegments(segments);
  }
  if (!buffer) throw new MusicGatewayError(422, ENCRYPTED_MESSAGE);
  const sniffed = sniffAudio(buffer);
  if (!sniffed) throw new MusicGatewayError(422, ENCRYPTED_MESSAGE);
  return { buffer, ...sniffed };
}

/**
 * 曲の音声を取得する。品質は High → Max → Master の順に試す
 * (High が最も軽く、ブラウザ再生互換も高い)。全品質で保護形式なら
 * その旨のエラー、ゲートウェイ不通なら 503 を投げる。
 */
export async function fetchGatewayAudio(asin: string): Promise<FetchedAudio> {
  let lastError: MusicGatewayError | null = null;
  for (const quality of ["High", "Max", "Master"]) {
    try {
      const raw = await gatewayGet(
        `/tracks/${encodeURIComponent(asin)}/streams/${quality}`
      );
      return await audioFromStreamResponse(raw);
    } catch (err) {
      if (!(err instanceof MusicGatewayError)) throw err;
      // ゲートウェイ不通・混雑・曲なしは他品質でも同じなので即返す。
      if (err.status === 503 || err.status === 429 || err.status === 404) throw err;
      lastError = err;
    }
  }
  throw lastError ?? new MusicGatewayError(422, ENCRYPTED_MESSAGE);
}
