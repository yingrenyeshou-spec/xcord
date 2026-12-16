// YouTube 動画ダウンロード用のサーバー側ロジック。
//
// YouTube Innertube player API (POST /youtubei/v1/player) を
// ANDROID → ANDROID_VR → IOS クライアントの順に試し、
// streamingData の直接 URL (googlevideo.com) を取得する。
// WEB クライアントは UNPLAYABLE になるため使わない。
// Render には ffmpeg / yt-dlp が無い前提のため、
// 映像+音声の結合はせず、muxed (360p) / 映像のみ (720p・1080p) /
// 音声のみ の選択肢をそのまま渡す。
//
// SSRF 対策: クライアントから受け取るのは videoId と quality のみ。
// 取得先 URL は常にサーバー側で再取得し、ホストを検証してから使う。

export const YOUTUBE_MAX_DURATION_SEC = 30 * 60; // 30 分
export const YOUTUBE_MAX_SIZE_BYTES = 200 * 1024 * 1024; // 200MB 目安

export type YouTubeQuality = "360" | "720" | "1080" | "audio";

export class YouTubeDownloadError extends Error {
  readonly status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.name = "YouTubeDownloadError";
    this.status = status;
  }
}

const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

const ALLOWED_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
]);

/**
 * YouTube URL / 素の動画 ID から videoId を取り出す。
 * 対応: watch?v= / youtu.be/ / shorts/ / live/ / embed/ / v/ / 素の 11 文字 ID。
 * ホストは許可リストで厳密に検証する (任意 URL 取得の防止)。
 */
export function parseYouTubeVideoId(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const text = input.trim();
  if (!text || text.length > 2048) return null;
  if (VIDEO_ID_RE.test(text)) return text;

  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password) return null;
  const host = url.hostname.toLowerCase();
  if (!ALLOWED_HOSTS.has(host)) return null;

  if (host === "youtu.be") {
    const id = url.pathname.split("/").filter(Boolean)[0] || "";
    return VIDEO_ID_RE.test(id) ? id : null;
  }

  const segments = url.pathname.split("/").filter(Boolean);
  if (segments[0] === "watch") {
    const id = url.searchParams.get("v") || "";
    return VIDEO_ID_RE.test(id) ? id : null;
  }
  if (
    segments[0] === "shorts" ||
    segments[0] === "live" ||
    segments[0] === "embed" ||
    segments[0] === "v"
  ) {
    const id = segments[1] || "";
    return VIDEO_ID_RE.test(id) ? id : null;
  }
  return null;
}

export function isYouTubeQuality(value: unknown): value is YouTubeQuality {
  return value === "360" || value === "720" || value === "1080" || value === "audio";
}

// --- Innertube クライアント定義 ---

type InnertubeClient = {
  name: string;
  clientId: string; // X-YouTube-Client-Name
  userAgent: string;
  context: Record<string, unknown>;
};

const CLIENTS: InnertubeClient[] = [
  {
    name: "ANDROID",
    clientId: "3",
    userAgent:
      "com.google.android.youtube/20.10.38 (Linux; U; Android 11) gzip",
    context: {
      clientName: "ANDROID",
      clientVersion: "20.10.38",
      androidSdkVersion: 30,
      hl: "ja",
      gl: "JP",
      utcOffsetMinutes: 540,
    },
  },
  {
    name: "ANDROID_VR",
    clientId: "28",
    userAgent:
      "com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip",
    context: {
      clientName: "ANDROID_VR",
      clientVersion: "1.65.10",
      deviceMake: "Oculus",
      deviceModel: "Quest 3",
      androidSdkVersion: 32,
      osName: "Android",
      osVersion: "12L",
      hl: "ja",
      gl: "JP",
      utcOffsetMinutes: 540,
    },
  },
  {
    name: "IOS",
    clientId: "5",
    userAgent:
      "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X)",
    context: {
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
];

type PlayerFormat = {
  itag?: number;
  url?: string;
  mimeType?: string;
  bitrate?: number;
  width?: number;
  height?: number;
  contentLength?: string;
  audioQuality?: string;
  qualityLabel?: string;
};

type PlayerResponse = {
  playabilityStatus?: { status?: string; reason?: string };
  videoDetails?: {
    videoId?: string;
    title?: string;
    author?: string;
    lengthSeconds?: string;
    isLiveContent?: boolean;
  };
  streamingData?: {
    formats?: PlayerFormat[];
    adaptiveFormats?: PlayerFormat[];
  };
};

const PLAYER_ENDPOINT = "https://www.youtube.com/youtubei/v1/player";
const PLAYER_TIMEOUT_MS = 10_000;

async function fetchPlayerWithClient(
  client: InnertubeClient,
  videoId: string
): Promise<PlayerResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PLAYER_TIMEOUT_MS);
  try {
    const res = await fetch(PLAYER_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": client.userAgent,
        "X-YouTube-Client-Name": client.clientId,
        "X-YouTube-Client-Version": String(client.context.clientVersion),
      },
      body: JSON.stringify({
        context: { client: client.context },
        videoId,
        playbackContext: {
          contentPlaybackContext: { html5Preference: "HTML5_PREF_WANTS" },
        },
        racyCheckOk: true,
        contentCheckOk: true,
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new YouTubeDownloadError(
        `YouTube への問い合わせに失敗しました (${res.status})`
      );
    }
    return (await res.json()) as PlayerResponse;
  } finally {
    clearTimeout(timer);
  }
}

function playabilityMessage(status: string, reason?: string): string {
  if (status === "LOGIN_REQUIRED") {
    return "この動画はログインが必要なためダウンロードできません（年齢制限・非公開など）";
  }
  if (status === "UNPLAYABLE") {
    return reason
      ? `この動画はダウンロードできません: ${reason}`
      : "この動画はダウンロードできません（埋め込み不可・地域制限など）";
  }
  if (status === "LIVE_STREAM_OFFLINE") {
    return "このライブ配信はまだ開始していないためダウンロードできません";
  }
  return reason
    ? `この動画はダウンロードできません: ${reason}`
    : "この動画はダウンロードできません";
}

/**
 * クライアントを順に試して player レスポンスを取得する。
 * 成功したクライアントの User-Agent も返す (googlevideo 取得時に合わせる)。
 */
async function fetchPlayer(
  videoId: string
): Promise<{ player: PlayerResponse; userAgent: string }> {
  let lastError: YouTubeDownloadError | null = null;
  for (const client of CLIENTS) {
    let player: PlayerResponse;
    try {
      player = await fetchPlayerWithClient(client, videoId);
    } catch (e) {
      lastError =
        e instanceof YouTubeDownloadError
          ? e
          : new YouTubeDownloadError(
              "YouTube への接続に失敗しました。少し待ってからもう一度試してください"
            );
      continue;
    }
    const status = player.playabilityStatus?.status || "";
    const hasStreams =
      (player.streamingData?.formats?.length || 0) > 0 ||
      (player.streamingData?.adaptiveFormats?.length || 0) > 0;
    if (status === "OK" && hasStreams) {
      // 念のため、要求した動画のレスポンスであることを確認する。
      if (player.videoDetails?.videoId && player.videoDetails.videoId !== videoId) {
        lastError = new YouTubeDownloadError("動画情報の取得に失敗しました");
        continue;
      }
      return { player, userAgent: client.userAgent };
    }
    lastError = new YouTubeDownloadError(
      playabilityMessage(status, player.playabilityStatus?.reason),
      status === "LOGIN_REQUIRED" || status === "UNPLAYABLE" ? 403 : 502
    );
  }
  throw lastError || new YouTubeDownloadError("動画情報の取得に失敗しました");
}

// --- フォーマット選択 ---

export type YouTubeDownloadOption = {
  quality: YouTubeQuality;
  label: string;
  hasAudio: boolean;
  height: number | null;
  mimeType: string;
  ext: string;
  /** バイト数。contentLength が無い場合はビットレート×長さの概算。 */
  sizeBytes: number | null;
  sizeEstimated: boolean;
};

type ResolvedOption = YouTubeDownloadOption & { url: string; itag: number | null };

function mimeBase(mimeType: string | undefined): string {
  return (mimeType || "").split(";")[0].trim().toLowerCase();
}

function extForMime(mime: string): string {
  if (mime === "video/mp4") return "mp4";
  if (mime === "video/webm") return "webm";
  if (mime === "audio/mp4") return "m4a";
  if (mime === "audio/webm") return "webm";
  if (mime === "audio/mpeg") return "mp3";
  return "bin";
}

/** googlevideo.com の https URL だけを許可する。 */
function isAllowedStreamUrl(raw: string | undefined): raw is string {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    return (
      u.protocol === "https:" &&
      (u.hostname === "googlevideo.com" || u.hostname.endsWith(".googlevideo.com"))
    );
  } catch {
    return false;
  }
}

function formatSize(
  format: PlayerFormat,
  durationSec: number
): { sizeBytes: number | null; sizeEstimated: boolean } {
  const len = Number(format.contentLength);
  if (Number.isFinite(len) && len > 0) {
    return { sizeBytes: len, sizeEstimated: false };
  }
  if (format.bitrate && durationSec > 0) {
    return {
      sizeBytes: Math.round((format.bitrate / 8) * durationSec),
      sizeEstimated: true,
    };
  }
  return { sizeBytes: null, sizeEstimated: false };
}

function toOption(
  quality: YouTubeQuality,
  label: string,
  hasAudio: boolean,
  format: PlayerFormat,
  durationSec: number
): ResolvedOption {
  const mime = mimeBase(format.mimeType);
  const { sizeBytes, sizeEstimated } = formatSize(format, durationSec);
  return {
    quality,
    label,
    hasAudio,
    height: format.height || null,
    mimeType: mime || "application/octet-stream",
    ext: extForMime(mime),
    sizeBytes,
    sizeEstimated,
    url: format.url as string,
    itag: format.itag ?? null,
  };
}

/** mp4 (avc1 / mp4a) を優先しつつビットレートの高い順に並べる比較関数。 */
function preferMp4ThenBitrate(a: PlayerFormat, b: PlayerFormat): number {
  const aMp4 = mimeBase(a.mimeType).endsWith("/mp4") ? 1 : 0;
  const bMp4 = mimeBase(b.mimeType).endsWith("/mp4") ? 1 : 0;
  if (aMp4 !== bMp4) return bMp4 - aMp4;
  return (b.bitrate || 0) - (a.bitrate || 0);
}

function buildOptions(
  player: PlayerResponse,
  durationSec: number
): ResolvedOption[] {
  const formats = (player.streamingData?.formats || []).filter((f) =>
    isAllowedStreamUrl(f.url)
  );
  const adaptive = (player.streamingData?.adaptiveFormats || []).filter((f) =>
    isAllowedStreamUrl(f.url)
  );
  const options: ResolvedOption[] = [];

  const videoOnly = adaptive.filter(
    (f) => mimeBase(f.mimeType).startsWith("video/") && (f.height || 0) > 0
  );

  // 360p: 映像+音声 muxed (itag 18 相当)。高さ 360 以下で最も大きいもの。
  // muxed が無い動画 (古い動画など) は 360 以下で最も大きい映像のみで代替し、
  // ラベルで音声なしと明記する。
  const muxed = formats
    .filter((f) => (f.height || 0) > 0 && (f.height || 0) <= 360)
    .sort((a, b) => (b.height || 0) - (a.height || 0) || preferMp4ThenBitrate(a, b));
  if (muxed[0]) {
    options.push(
      toOption("360", `${muxed[0].height || 360}p（音声付き）`, true, muxed[0], durationSec)
    );
  } else {
    const lowVideo = videoOnly
      .filter((f) => (f.height || 0) <= 360)
      .sort((a, b) => (b.height || 0) - (a.height || 0) || preferMp4ThenBitrate(a, b));
    if (lowVideo[0]) {
      options.push(
        toOption(
          "360",
          `${lowVideo[0].height}p（映像のみ・音声なし）`,
          false,
          lowVideo[0],
          durationSec
        )
      );
    }
  }

  // 720p / 1080p: adaptive の映像のみ。目標以下で最も高い解像度。
  for (const target of [720, 1080] as const) {
    const candidates = videoOnly
      .filter((f) => (f.height || 0) <= target && (f.height || 0) > 360)
      .sort((a, b) => (b.height || 0) - (a.height || 0) || preferMp4ThenBitrate(a, b));
    const best = candidates[0];
    // 目標に届かない解像度しか無い場合は、その画質の選択肢として出さない
    // (例: 480p しか無い動画に「720p」と表示しない)。
    if (best && (best.height || 0) >= target - 180) {
      options.push(
        toOption(
          String(target) as YouTubeQuality,
          `${best.height}p（映像のみ・音声なし）`,
          false,
          best,
          durationSec
        )
      );
    }
  }

  // 音声のみ: mp4a (m4a) 優先で最高ビットレート。
  const audioOnly = adaptive
    .filter((f) => mimeBase(f.mimeType).startsWith("audio/"))
    .sort(preferMp4ThenBitrate);
  if (audioOnly[0]) {
    options.push(toOption("audio", "音声のみ", true, audioOnly[0], durationSec));
  }

  // サイズ上限 (200MB 目安) を超える選択肢は除外する。
  return options.filter(
    (o) => o.sizeBytes === null || o.sizeBytes <= YOUTUBE_MAX_SIZE_BYTES
  );
}

type VideoMeta = {
  videoId: string;
  title: string;
  author: string;
  durationSec: number;
  thumbnailUrl: string;
};

function videoMeta(videoId: string, player: PlayerResponse): VideoMeta {
  const details = player.videoDetails || {};
  const durationSec = Number(details.lengthSeconds) || 0;
  if (durationSec > YOUTUBE_MAX_DURATION_SEC) {
    throw new YouTubeDownloadError(
      "30分を超える動画はダウンロードできません",
      400
    );
  }
  return {
    videoId,
    title: details.title || "YouTube動画",
    author: details.author || "",
    durationSec,
    // サムネイルはレスポンスの URL を信用せず ID から組み立てる。
    thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
  };
}

export type YouTubeInfo = VideoMeta & { options: YouTubeDownloadOption[] };

/** 動画情報と選択肢一覧 (URL は含めない) を返す。 */
export async function getYouTubeInfo(videoId: string): Promise<YouTubeInfo> {
  const { player } = await fetchPlayer(videoId);
  const meta = videoMeta(videoId, player);
  const resolved = buildOptions(player, meta.durationSec);
  if (resolved.length === 0) {
    throw new YouTubeDownloadError(
      "ダウンロードできる形式がありません（サイズ上限 200MB を超えている可能性があります）",
      400
    );
  }
  const options: YouTubeDownloadOption[] = resolved.map(
    ({ url: _url, itag: _itag, ...rest }) => rest
  );
  return { ...meta, options };
}

export type ResolvedYouTubeDownload = {
  url: string;
  userAgent: string;
  title: string;
  ext: string;
  mimeType: string;
  sizeBytes: number | null;
};

/**
 * ダウンロード直前にサーバー側で再取得して検証する。
 * クライアントからは videoId + quality しか受け取らない。
 */
export async function resolveYouTubeDownload(
  videoId: string,
  quality: YouTubeQuality
): Promise<ResolvedYouTubeDownload> {
  const { player, userAgent } = await fetchPlayer(videoId);
  const meta = videoMeta(videoId, player);
  const option = buildOptions(player, meta.durationSec).find(
    (o) => o.quality === quality
  );
  if (!option) {
    throw new YouTubeDownloadError(
      "選択した画質はこの動画では利用できません（サイズ上限を超えている可能性があります）",
      400
    );
  }
  return {
    url: option.url,
    userAgent,
    title: meta.title,
    ext: option.ext,
    mimeType: option.mimeType,
    sizeBytes: option.sizeBytes,
  };
}

/** ファイル名に使えない文字を落とす。 */
export function sanitizeDownloadFilename(title: string, ext: string): string {
  const cleaned = title
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 100)
    .trim();
  return `${cleaned || "youtube-video"}.${ext}`;
}
