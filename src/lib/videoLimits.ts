// P1-2: 動画のクライアント側事前チェック(長さ・解像度・サイズ)と上限の定義。
// サーバー側 (/api/upload) の上限は 40MB。クライアント側のチェックは送信前の
// フィードバック用で、直接 API を叩く迂回は防げない(サイズだけはサーバーでも弾く)。
// 長さのサーバー側検査はしていない (ffprobe 等の導入は P2 のトランスコードと一緒に検討)。
// ただし保存される durationSec はサーバー側で投稿 140秒／ストーリー 60秒にクランプされる
// (src/lib/validation.ts の attachmentMetaSchema／storyMetaSchema)。ファイル自体の長さ検査 (ffprobe) は P2 として未導入。

export const POST_VIDEO_MAX_SECONDS = 140; // X 準拠の 2:20
export const POST_VIDEO_MAX_BYTES = 40 * 1024 * 1024; // サーバー側 (/api/upload) と同一
export const STORY_VIDEO_MAX_SECONDS = 60;
export const STORY_VIDEO_MAX_BYTES = 40 * 1024 * 1024; // 従来クライアントは 100MB を通していたがサーバーは 40MB で弾いていたため統一
// 2026-12-15 連続スイープ 0141 #16: 動画解像度上限。従来はサイズと
// 長さのみで、8K/16K 級を 40MB 以内に圧縮すれば投稿でき、閲覧者全員の
// ブラウザに巨大デコードを強いた。4K (3840x2160) まで許可し、それを
// 超えるピクセル数・長辺はクライアント事前チェックとサーバーヘッダ
// 検査 (uploadValidation.ts) の両方で弾く。スマホの 4K 撮影は通る。
export const MAX_VIDEO_PIXELS = 3840 * 2160;
export const MAX_VIDEO_DIMENSION = 4096;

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

// mp4 のボックス構造を歩いてサンプルエントリ名を集める
// (moov > trak > mdia > minf > stbl > stsd の中身)。
// 2026-11-28 0341 #10: HEVC は .mov だけでなく .mp4 コンテナでも
// Chrome/Firefox で再生できないため、コーデックをヘッダから読んで警告する。
const HEVC_SAMPLE_ENTRIES = new Set(["hvc1", "hev1"]);
const MP4_CONTAINER_TYPES = new Set(["moov", "trak", "mdia", "minf", "stbl", "edts", "dinf"]);

function readBoxType(view: DataView, off: number): string {
  let s = "";
  for (let i = 0; i < 4; i++) s += String.fromCharCode(view.getUint8(off + i));
  return s;
}

function collectSampleEntries(view: DataView, start: number, end: number, out: string[]): void {
  let off = start;
  while (off + 8 <= end) {
    const size = view.getUint32(off);
    const type = readBoxType(view, off + 4);
    let header = 8;
    let boxEnd: number;
    if (size === 1) {
      // 64 ビットの largesize。
      if (off + 16 > end) return;
      const big = Number(view.getBigUint64(off + 8));
      if (!Number.isSafeInteger(big) || big < 16) return;
      header = 16;
      boxEnd = off + big;
    } else if (size === 0) {
      boxEnd = end;
    } else if (size < 8) {
      return;
    } else {
      boxEnd = off + size;
    }
    const contentEnd = Math.min(boxEnd, end);
    if (type === "stsd") {
      // version/flags (4) + entry_count (4) の後にエントリが並ぶ。
      if (off + header + 8 <= contentEnd) {
        const count = view.getUint32(off + header + 4);
        let p = off + header + 8;
        for (let i = 0; i < count && p + 8 <= contentEnd; i++) {
          const entrySize = view.getUint32(p);
          out.push(readBoxType(view, p + 4));
          if (entrySize < 8) break;
          p += entrySize;
        }
      }
    } else if (MP4_CONTAINER_TYPES.has(type)) {
      collectSampleEntries(view, off + header, contentEnd, out);
    }
    // 次のボックスの開始位置が分からなければここで止める
    // (mdat がバッファを越える等)。
    if (boxEnd >= end || boxEnd <= off) return;
    off = boxEnd;
  }
}

function findBoxMarker(buf: Uint8Array, marker: string): number {
  // marker ("moov") の ASCII を探し、その 4 バイト手前 (サイズ欄) の位置を返す。
  // 末尾スライスが mdat の途中から始まるときに使う。
  const m = [marker.charCodeAt(0), marker.charCodeAt(1), marker.charCodeAt(2), marker.charCodeAt(3)];
  outer: for (let i = 4; i + 4 <= buf.length; i++) {
    for (let j = 0; j < 4; j++) if (buf[i + j] !== m[j]) continue outer;
    return i - 4;
  }
  return -1;
}

// mp4 コンテナの動画コーデックが HEVC (H.265) かどうかを判定する。
// moov 内のサンプルエントリ名 hvc1/hev1 を見る (avc1 = H.264 は対象外)。
// moov がファイル末尾にある場合 (faststart 無し) は末尾スライスも読む。
// moov が見つからない・読めない場合は false (警告なし)。
export async function detectVideoCodecIsHevc(file: File): Promise<boolean> {
  if (file.type !== "video/mp4" && !/\.mp4$/i.test(file.name || "")) return false;
  const HEAD_BYTES = 4 * 1024 * 1024;
  try {
    const head = new Uint8Array(await file.slice(0, HEAD_BYTES).arrayBuffer());
    const entries: string[] = [];
    collectSampleEntries(new DataView(head.buffer), 0, head.length, entries);
    if (entries.length > 0) return entries.some((e) => HEVC_SAMPLE_ENTRIES.has(e));
    if (file.size <= HEAD_BYTES) return false;
    const tail = new Uint8Array(await file.slice(Math.max(0, file.size - HEAD_BYTES)).arrayBuffer());
    const moovAt = findBoxMarker(tail, "moov");
    if (moovAt < 0) return false;
    const tailEntries: string[] = [];
    collectSampleEntries(new DataView(tail.buffer), moovAt, tail.length, tailEntries);
    return tailEntries.some((e) => HEVC_SAMPLE_ENTRIES.has(e));
  } catch {
    return false;
  }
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
  // #16: 解像度上限 (4K まで)。寸法が読めない場合はここでは通し、
  // サーバーヘッダ検査に委ねる。
  if (
    probe.width !== null &&
    probe.height !== null &&
    (probe.width > MAX_VIDEO_DIMENSION ||
      probe.height > MAX_VIDEO_DIMENSION ||
      probe.width * probe.height > MAX_VIDEO_PIXELS)
  ) {
    return { ok: false, error: `動画の解像度が大きすぎます (4K まで。この動画は ${probe.width}x${probe.height} です)`, probe };
  }
  if (probe.durationSec !== null && probe.durationSec > opts.maxSeconds) {
    return { ok: false, error: `動画は ${opts.maxSeconds} 秒までにしてください (この動画は約 ${Math.round(probe.durationSec)} 秒です)`, probe };
  }
  // 2026-11-28 0341 #10: .mp4 コンテナの HEVC も .mov と同じ警告を出す
  // (コーデックは moov 内のサンプルエントリ名 hvc1/hev1 で判定)。
  // moov が読めない場合は警告なし (再生可否が分からないため)。
  let warning = videoWarning(file);
  if (!warning && (await detectVideoCodecIsHevc(file))) {
    warning = "HEVC (H.265) 形式の動画は一部のブラウザで再生できない場合があります。H.264 の mp4 への変換をおすすめします。";
  }
  return { ok: true, warning, probe };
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
