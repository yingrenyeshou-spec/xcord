// P1-2: 動画のクライアント側事前チェック(長さ・解像度・サイズ)と上限の定義。
// サーバー側 (/api/upload) の上限は 40MB。クライアント側のチェックは送信前の
// フィードバック用で、直接 API を叩く迂回は防げない(サイズだけはサーバーでも弾く)。
// 長さのサーバー側検査はしていない (ffprobe 等の導入は P2 のトランスコードと一緒に検討)。

export const POST_VIDEO_MAX_SECONDS = 140; // X 準拠の 2:20
export const POST_VIDEO_MAX_BYTES = 40 * 1024 * 1024; // サーバー側 (/api/upload) と同一
export const STORY_VIDEO_MAX_SECONDS = 60;
export const STORY_VIDEO_MAX_BYTES = 40 * 1024 * 1024; // 従来クライアントは 100MB を通していたがサーバーは 40MB で弾いていたため統一

export type VideoProbe = {
  durationSec: number | null;
  width: number | null;
  height: number | null;
};

// .mov / QuickTime (HEVC のことが多い) は多くのブラウザで再生できない。
// P1 では拒否せず受け入れるが、警告を表示する (ユーザー判断で .mov は変換して受け入れるか弾くかは未決定のため)。
export function isMovLike(file: File): boolean {
  if (file.type === "video/quicktime") return true;
  return /\.mov$/i.test(file.name || "");
}

export function videoWarning(file: File): string | null {
  if (isMovLike(file)) {
    return ".mov (HEVC) 形式の動画は一部のブラウザで再生できない場合があります。mp4 への変換をおすすめします。";
  }
  return null;
}

// <video> の loadedmetadata で長さ・解像度を読み取る。読み取れない場合 (NaN 等) は null 埋めで返す。
export function probeVideoFile(file: File): Promise<VideoProbe> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.preload = "metadata";
    video.muted = true;
    const done = (result: VideoProbe) => {
      URL.revokeObjectURL(url);
      resolve(result);
    };
    video.onloadedmetadata = () => {
      done({
        durationSec: Number.isFinite(video.duration) ? Math.round(video.duration * 10) / 10 : null,
        width: video.videoWidth || null,
        height: video.videoHeight || null,
      });
    };
    video.onerror = () => done({ durationSec: null, width: null, height: null });
    // メタデータが取れないまま固まるのを防ぐ (8 秒で諦めて null 埋め)。
    window.setTimeout(() => done({ durationSec: null, width: null, height: null }), 8000);
    video.src = url;
  });
}

export type VideoCheckResult = {
  ok: boolean;
  error?: string;
  warning?: string | null;
  probe?: VideoProbe;
};

// 送信前のチェック。サイズ超過・長さ超過はエラー、.mov は警告 (受け入れる)。
export async function checkVideoFile(
  file: File,
  opts: { maxSeconds: number; maxBytes: number }
): Promise<VideoCheckResult> {
  if (file.size > opts.maxBytes) {
    return { ok: false, error: `動画は ${Math.floor(opts.maxBytes / (1024 * 1024))}MB までにしてください` };
  }
  const probe = await probeVideoFile(file);
  if (probe.durationSec !== null && probe.durationSec > opts.maxSeconds) {
    return { ok: false, error: `動画は ${opts.maxSeconds} 秒までにしてください (この動画は約 ${Math.round(probe.durationSec)} 秒です)`, probe };
  }
  return { ok: true, warning: videoWarning(file), probe };
}

export type AttachmentMeta = {
  url: string;
  kind: "image" | "video" | "file";
  mime?: string | null;
  sizeBytes?: number | null;
  durationSec?: number | null;
  width?: number | null;
  height?: number | null;
  posterUrl?: string | null;
  // 画像のaltテキスト（投稿作成時に任意で入力。未入力なら空文字）。
  alt?: string | null;
};

// ポスター生成 (ImageKit の動画サムネイル抽出) は P2 で導入した。
// `posterUrl` は /api/upload が返す ImageKit 変換 URL (無い場合は null)。
// 表示側 (TimelineVideo) は posterUrl があれば使い、無ければ
// preload="metadata" の先頭フレームに頼る。
export function toAttachmentMeta(
  url: string,
  file: File,
  kind: AttachmentMeta["kind"],
  probe?: VideoProbe | null,
  posterUrl?: string | null
): AttachmentMeta {
  return {
    url,
    kind,
    mime: file.type || null,
    sizeBytes: file.size ?? null,
    durationSec: probe?.durationSec ?? null,
    width: probe?.width ?? null,
    height: probe?.height ?? null,
    posterUrl: posterUrl ?? null,
  };
}

// 表示側: 添付メタ配列から URL に対応するものを探す (旧データは attachmentMeta 自体が null のため undefined を返す)。
export function findAttachmentMeta(
  meta: unknown,
  url: string
): AttachmentMeta | undefined {
  if (!Array.isArray(meta)) return undefined;
  return (meta as AttachmentMeta[]).find((m) => m && m.url === url);
}
