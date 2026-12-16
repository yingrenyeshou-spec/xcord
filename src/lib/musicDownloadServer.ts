// 曲ダウンロードのサーバー側共通処理 (2026-12-17 代替経路)。
// amz.dezalty.com が停止し Amazon 公式 API も closed beta + Widevine のため、
// 検索は iTunes Search API (キー不要)、音源は YouTube の公式音源を
// 長さ照合して取得する。1 日上限 (通常5曲/青バッチ50曲) は従来どおり。
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";

export const MUSIC_DOWNLOAD_LIMIT_NORMAL = 5;
export const MUSIC_DOWNLOAD_LIMIT_VERIFIED = 50;

const ITUNES_TIMEOUT_MS = 15_000;
const YOUTUBE_TIMEOUT_MS = 15_000;
const AUDIO_DOWNLOAD_TIMEOUT_MS = 60_000;
const MAX_AUDIO_BYTES = 80 * 1024 * 1024;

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
// 検索: iTunes Search API (キー不要)。asin 列には "itunes-<trackId>" を入れる。
// ---------------------------------------------------------------------------

export class MusicGatewayError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export type GatewayTrack = {
  asin: string;
  title: string;
  artist: string;
  album: string | null;
  durationSec: number | null;
  coverUrl: string | null;
  previewUrl: string | null;
};

type ItunesResult = {
  trackId?: number;
  trackName?: string;
  artistName?: string;
  collectionName?: string;
  trackTimeMillis?: number;
  artworkUrl100?: string;
  previewUrl?: string;
  kind?: string;
};

function parseItunesTrack(r: ItunesResult): GatewayTrack | null {
  if (!r.trackId || !r.trackName) return null;
  const cover = r.artworkUrl100
    ? r.artworkUrl100.replace("100x100bb", "600x600bb")
    : null;
  return {
    asin: `itunes-${r.trackId}`,
    title: r.trackName,
    artist: r.artistName ?? "不明なアーティスト",
    album: r.collectionName ?? null,
    durationSec: r.trackTimeMillis ? Math.round(r.trackTimeMillis / 1000) : null,
    coverUrl: cover && /^https:\/\//.test(cover) ? cover : null,
    previewUrl:
      r.previewUrl && /^https:\/\//.test(r.previewUrl) ? r.previewUrl : null,
  };
}

// iTunes Search API は約20回/分制限のため、検索結果を10分キャッシュする。
const searchCache = new Map<string, { at: number; tracks: GatewayTrack[] }>();
const SEARCH_CACHE_MS = 10 * 60_000;

async function itunesGet(url: string): Promise<{ results?: ItunesResult[] }> {
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(ITUNES_TIMEOUT_MS),
    });
  } catch (err) {
    logger.warn("itunes fetch failed", {
      message: err instanceof Error ? err.message : String(err),
    });
    throw new MusicGatewayError(503, UNAVAILABLE_MESSAGE);
  }
  if (res.status === 429) {
    throw new MusicGatewayError(429, "混み合っています。しばらくしてから再度お試しください");
  }
  if (!res.ok) {
    logger.warn("itunes error", { status: res.status });
    throw new MusicGatewayError(503, UNAVAILABLE_MESSAGE);
  }
  try {
    return (await res.json()) as { results?: ItunesResult[] };
  } catch {
    throw new MusicGatewayError(503, UNAVAILABLE_MESSAGE);
  }
}

export async function searchGatewayTracks(query: string, limit = 20): Promise<GatewayTrack[]> {
  const key = query.trim().toLowerCase();
  const cached = searchCache.get(key);
  if (cached && Date.now() - cached.at < SEARCH_CACHE_MS) return cached.tracks;
  const raw = await itunesGet(
    `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&entity=song&country=JP&limit=${limit}`
  );
  const seen = new Set<string>();
  const tracks: GatewayTrack[] = [];
  for (const item of raw.results ?? []) {
    if (item.kind && item.kind !== "song") continue;
    const track = parseItunesTrack(item);
    if (!track || seen.has(track.asin)) continue;
    seen.add(track.asin);
    tracks.push(track);
    if (tracks.length >= limit) break;
  }
  if (searchCache.size > 200) searchCache.clear();
  searchCache.set(key, { at: Date.now(), tracks });
  return tracks;
}

export async function getGatewayTrack(asin: string): Promise<GatewayTrack | null> {
  const m = asin.match(/^itunes-(\d+)$/);
  if (!m) return null;
  const raw = await itunesGet(
    `https://itunes.apple.com/lookup?id=${m[1]}&country=JP`
  );
  const first = (raw.results ?? []).find((r) => r.trackId);
  return first ? parseItunesTrack(first) : null;
}

// ---------------------------------------------------------------------------
// 音源取得: YouTube Innertube 検索で同曲の公式音源を探し、長さ照合して
// 音声のみを取得する。誤った音源を保存するより失敗する (枠は戻る)。
// ---------------------------------------------------------------------------

export type FetchedAudio = { buffer: Buffer; mime: string; ext: string };

const NOT_FOUND_MESSAGE = "この曲の音源が見つかりませんでした。別の曲でお試しください";

type YtCandidate = {
  videoId: string;
  title: string;
  channel: string;
  durationSec: number;
  officialArtist: boolean;
  rank: number;
};

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** videoRenderer を再帰的に集める (応答の入れ子構造に依存しない)。 */
function collectVideoRenderers(value: unknown, out: Record<string, unknown>[], depth = 0): void {
  if (depth > 14 || value === null || value === undefined) return;
  if (Array.isArray(value)) {
    for (const v of value) collectVideoRenderers(v, out, depth + 1);
    return;
  }
  if (!isRecord(value)) return;
  if (isRecord(value.videoRenderer)) out.push(value.videoRenderer);
  for (const v of Object.values(value)) collectVideoRenderers(v, out, depth + 1);
}

function textOf(v: unknown): string {
  if (!isRecord(v)) return "";
  if (typeof v.simpleText === "string") return v.simpleText;
  if (Array.isArray(v.runs)) {
    return v.runs
      .map((r) => (isRecord(r) && typeof r.text === "string" ? r.text : ""))
      .join("");
  }
  return "";
}

function parseLengthText(text: string): number | null {
  const parts = text.trim().split(":").map((p) => Number(p));
  if (parts.length < 2 || parts.length > 3 || parts.some((n) => !Number.isFinite(n))) return null;
  return parts.reduce((acc, n) => acc * 60 + n, 0);
}

async function youtubeSearch(query: string): Promise<YtCandidate[]> {
  let res: Response;
  try {
    res = await fetch("https://www.youtube.com/youtubei/v1/search?prettyPrint=false", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        "X-YouTube-Client-Name": "1",
        "X-YouTube-Client-Version": "2.20241201.01.00",
      },
      body: JSON.stringify({
        context: {
          client: {
            clientName: "WEB",
            clientVersion: "2.20241201.01.00",
            hl: "ja",
            gl: "JP",
            utcOffsetMinutes: 540,
          },
        },
        query,
        params: "EgIQAQ==", // 動画のみ
      }),
      signal: AbortSignal.timeout(YOUTUBE_TIMEOUT_MS),
    });
  } catch {
    return [];
  }
  if (!res.ok) return [];
  const raw: unknown = await res.json().catch(() => null);
  const renderers: Record<string, unknown>[] = [];
  collectVideoRenderers(raw, renderers);
  const candidates: YtCandidate[] = [];
  renderers.forEach((r, rank) => {
    const videoId = typeof r.videoId === "string" ? r.videoId : "";
    const durationSec = parseLengthText(textOf(r.lengthText));
    if (!/^[A-Za-z0-9_-]{11}$/.test(videoId) || durationSec === null) return;
    const badges = Array.isArray(r.ownerBadges) ? r.ownerBadges : [];
    const officialArtist = badges.some((b) => {
      const style =
        isRecord(b) && isRecord(b.metadataBadgeRenderer)
          ? b.metadataBadgeRenderer.style
          : null;
      return style === "BADGE_STYLE_TYPE_VERIFIED_ARTIST";
    });
    candidates.push({
      videoId,
      title: textOf(r.title),
      channel: textOf(r.ownerText),
      durationSec,
      officialArtist,
      rank,
    });
  });
  return candidates;
}

const EXCLUDE_KEYWORDS = [
  "live", "cover", "karaoke", "instrumental", "sped up", "slowed",
  "dance practice", "performance", "music video", "lyrics", "歌詞",
  "1 hour", "loop", "teaser", "preview", "カラオケ", "ライブ",
];

function normalizeText(s: string): string {
  return s.toLowerCase().replace(/[\s\-_・,.!！?？'"()（）[\]]+/g, "");
}

/** 候補を長さ差・公式バッジ・タイトル一致で採点し、良い順に返す。 */
function rankCandidates(
  candidates: YtCandidate[],
  meta: GatewayTrack
): YtCandidate[] {
  const targetSec = meta.durationSec ?? 0;
  const titleNorm = normalizeText(meta.title);
  const artistNorm = normalizeText(meta.artist);
  // 曲名自体に含まれる語 (Remix 等) は除外対象から外す。
  const exclude = EXCLUDE_KEYWORDS.filter(
    (k) => !meta.title.toLowerCase().includes(k)
  );
  const seen = new Set<string>();
  return candidates
    .filter((c) => {
      if (seen.has(c.videoId)) return false;
      seen.add(c.videoId);
      if (targetSec > 0 && Math.abs(c.durationSec - targetSec) > 6) return false;
      const t = c.title.toLowerCase();
      if (exclude.some((k) => t.includes(k))) return false;
      if (/\bmv\b/.test(t) && !meta.title.toLowerCase().includes("mv")) return false;
      return true;
    })
    .map((c) => {
      let score = 0;
      if (targetSec > 0) score -= Math.abs(c.durationSec - targetSec) * 10;
      if (c.officialArtist) score += 30;
      const channelNorm = normalizeText(c.channel);
      if (channelNorm === artistNorm || channelNorm === `${artistNorm}topic`) score += 30;
      const candTitleNorm = normalizeText(c.title);
      if (candTitleNorm.includes(titleNorm)) score += 20;
      if (candTitleNorm.includes(artistNorm)) score += 10;
      score -= c.rank;
      return { c, score };
    })
    .sort((a, b) => b.score - a.score)
    .map((x) => x.c)
    .slice(0, 5);
}

type PlayerFormat = {
  itag?: number;
  url?: string;
  mimeType?: string;
  bitrate?: number;
  contentLength?: string;
  approxDurationMs?: string;
};

const PLAYER_CLIENTS = [
  {
    name: "ANDROID",
    id: "3",
    ua: "com.google.android.youtube/20.10.38 (Linux; U; Android 11) gzip",
    ctx: {
      clientName: "ANDROID",
      clientVersion: "20.10.38",
      androidSdkVersion: 30,
      hl: "ja",
      gl: "JP",
      utcOffsetMinutes: 540,
    },
  },
  {
    name: "IOS",
    id: "5",
    ua: "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X)",
    ctx: {
      clientName: "IOS",
      clientVersion: "20.10.4",
      deviceMake: "Apple",
      deviceModel: "iPhone16,2",
      osName: "iPhone",
      osVersion: "18.3.2.22D82",
      hl: "ja",
      gl: "JP",
      utcOffsetMinutes: 540,
    },
  },
] as const;

async function youtubePlayerAudio(
  videoId: string
): Promise<{ format: PlayerFormat; userAgent: string; durationMs: number | null } | null> {
  for (const client of PLAYER_CLIENTS) {
    try {
      const res = await fetch("https://www.youtube.com/youtubei/v1/player", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": client.ua,
          "X-YouTube-Client-Name": client.id,
          "X-YouTube-Client-Version": client.ctx.clientVersion,
        },
        body: JSON.stringify({
          context: { client: client.ctx },
          videoId,
          playbackContext: {
            contentPlaybackContext: { html5Preference: "HTML5_PREF_WANTS" },
          },
          racyCheckOk: true,
          contentCheckOk: true,
        }),
        signal: AbortSignal.timeout(YOUTUBE_TIMEOUT_MS),
      });
      if (!res.ok) continue;
      const raw = (await res.json().catch(() => null)) as {
        playabilityStatus?: { status?: string };
        videoDetails?: { lengthSeconds?: string };
        streamingData?: { adaptiveFormats?: PlayerFormat[] };
      } | null;
      if (!raw || raw.playabilityStatus?.status !== "OK") continue;
      const formats = (raw.streamingData?.adaptiveFormats ?? []).filter(
        (f) => f.url && (f.mimeType ?? "").startsWith("audio/")
      );
      if (formats.length === 0) continue;
      // mp4a (m4a) 優先、次にビットレート順。ブラウザ再生互換のため。
      formats.sort((a, b) => {
        const am = (a.mimeType ?? "").includes("mp4a") ? 0 : 1;
        const bm = (b.mimeType ?? "").includes("mp4a") ? 0 : 1;
        return am - bm || (b.bitrate ?? 0) - (a.bitrate ?? 0);
      });
      const format = formats[0];
      const durationMs = format.approxDurationMs
        ? Number(format.approxDurationMs)
        : raw.videoDetails?.lengthSeconds
          ? Number(raw.videoDetails.lengthSeconds) * 1000
          : null;
      return { format, userAgent: client.ua, durationMs };
    } catch {
      continue;
    }
  }
  return null;
}

/** 先頭バイトから音声形式を判定する。音声でなければ null。 */
function sniffAudio(buffer: Buffer): { mime: string; ext: string } | null {
  if (buffer.length < 12) return null;
  if (buffer.toString("ascii", 4, 8) === "ftyp") return { mime: "audio/mp4", ext: "m4a" };
  if (buffer.toString("ascii", 0, 4) === "OggS") return { mime: "audio/ogg", ext: "ogg" };
  if (
    buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3
  ) {
    return { mime: "audio/webm", ext: "webm" }; // EBML (opus)
  }
  if (buffer.toString("ascii", 0, 3) === "ID3") return { mime: "audio/mpeg", ext: "mp3" };
  return null;
}

/**
 * googlevideo から音声全量を取得する。1MiB ずつの Range で順に取り、
 * 合計が contentLength と一致した場合だけ成功とする。
 * 途中で 403 等になったら失敗 (呼び出し側で枠が戻る)。
 */
async function downloadAudioBytes(
  url: string,
  userAgent: string,
  expectedBytes: number | null
): Promise<Buffer> {
  const host = (() => {
    try {
      return new URL(url).hostname;
    } catch {
      return "";
    }
  })();
  if (!host.endsWith(".googlevideo.com")) {
    throw new MusicGatewayError(503, UNAVAILABLE_MESSAGE);
  }
  const CHUNK = 1024 * 1024;
  const parts: Buffer[] = [];
  let offset = 0;
  for (;;) {
    const end = offset + CHUNK - 1;
    let res: Response;
    try {
      res = await fetch(url, {
        headers: { "User-Agent": userAgent, Range: `bytes=${offset}-${end}` },
        redirect: "follow",
        signal: AbortSignal.timeout(AUDIO_DOWNLOAD_TIMEOUT_MS),
      });
    } catch {
      throw new MusicGatewayError(503, UNAVAILABLE_MESSAGE);
    }
    if (res.status !== 206 && res.status !== 200) {
      logger.warn("youtube audio download failed", { status: res.status, offset });
      throw new MusicGatewayError(503, UNAVAILABLE_MESSAGE);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0) break;
    parts.push(buf);
    offset += buf.length;
    if (offset > MAX_AUDIO_BYTES) {
      throw new MusicGatewayError(422, "この曲はサイズが大きすぎるため取得できません");
    }
    if (expectedBytes !== null && offset >= expectedBytes) break;
    if (buf.length < CHUNK) break;
    if (res.status === 200) break; // Range 非対応で全量が来た場合
  }
  const buffer = Buffer.concat(parts);
  if (expectedBytes !== null && buffer.length !== expectedBytes) {
    logger.warn("youtube audio size mismatch", {
      got: buffer.length,
      expected: expectedBytes,
    });
    throw new MusicGatewayError(503, UNAVAILABLE_MESSAGE);
  }
  return buffer;
}

/**
 * 曲の音声を取得する。iTunes メタデータで YouTube を検索し、
 * 長さが ±3 秒以内 (公式条件付きで ±5 秒) の候補だけを採用する。
 */
export async function fetchGatewayAudio(
  asin: string,
  meta?: GatewayTrack | null
): Promise<FetchedAudio> {
  const track = meta ?? (await getGatewayTrack(asin));
  if (!track) throw new MusicGatewayError(404, "曲が見つかりませんでした");
  const queries = [
    `${track.artist} ${track.title} official audio`,
    `${track.artist} ${track.title}`,
  ];
  const all: YtCandidate[] = [];
  for (const q of queries) {
    all.push(...(await youtubeSearch(q)));
  }
  const candidates = rankCandidates(all, track);
  if (candidates.length === 0) throw new MusicGatewayError(422, NOT_FOUND_MESSAGE);

  const targetMs = track.durationSec ? track.durationSec * 1000 : null;
  for (const candidate of candidates) {
    const player = await youtubePlayerAudio(candidate.videoId);
    if (!player?.format.url) continue;
    if (targetMs !== null && player.durationMs !== null) {
      const diff = Math.abs(player.durationMs - targetMs);
      const official =
        candidate.officialArtist ||
        normalizeText(candidate.channel).endsWith("topic");
      if (diff > 3000 && !(diff <= 5000 && official)) continue;
    }
    const expected = player.format.contentLength
      ? Number(player.format.contentLength)
      : null;
    const buffer = await downloadAudioBytes(
      player.format.url,
      player.userAgent,
      expected && Number.isFinite(expected) ? expected : null
    );
    const sniffed = sniffAudio(buffer);
    if (!sniffed) throw new MusicGatewayError(503, UNAVAILABLE_MESSAGE);
    return { buffer, ...sniffed };
  }
  throw new MusicGatewayError(422, NOT_FOUND_MESSAGE);
}
