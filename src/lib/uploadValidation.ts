const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);
const VIDEO_TYPES = new Set(["video/mp4", "video/webm", "video/quicktime"]);
const AUDIO_TYPES = new Set(["audio/mpeg", "audio/mp4", "audio/webm", "audio/ogg", "audio/wav"]);
const DOCUMENT_TYPES = new Set(["text/plain", "application/pdf", "application/zip"]);
const DANGEROUS_EXTENSIONS = new Set(["js", "mjs", "cjs", "jsx", "ts", "tsx", "html", "htm", "svg", "exe", "bat", "cmd", "sh", "php", "jar"]);
const EXTENSIONS_BY_MIME: Record<string, string[]> = {
  "image/jpeg": ["jpg", "jpeg"],
  "image/png": ["png"],
  "image/gif": ["gif"],
  "image/webp": ["webp"],
  "video/mp4": ["mp4"],
  "video/webm": ["webm"],
  "video/quicktime": ["mov"],
  "audio/mpeg": ["mp3"],
  "audio/mp4": ["m4a"],
  "audio/webm": ["webm"],
  "audio/ogg": ["ogg"],
  "audio/wav": ["wav"],
  "text/plain": ["txt"],
  "application/pdf": ["pdf"],
  "application/zip": ["zip"],
};

export function validateUploadFile(file: File | Blob, originalName: string, mimeType: string, folder: string) {
  const ext = originalName.includes(".") ? originalName.split(".").pop()?.toLowerCase() || "" : "";
  const allowed = new Set([...IMAGE_TYPES, ...VIDEO_TYPES, ...AUDIO_TYPES, ...DOCUMENT_TYPES]);
  if (!mimeType || !allowed.has(mimeType)) return { ok: false as const, error: "この種類のファイルはアップロードできません" };
  if (!ext || DANGEROUS_EXTENSIONS.has(ext)) return { ok: false as const, error: "危険な拡張子のファイルはアップロードできません" };
  if (!(EXTENSIONS_BY_MIME[mimeType] || []).includes(ext)) return { ok: false as const, error: "ファイル形式と拡張子が一致しません" };
  // 投稿とDMは動画・音声・PDF・ZIPなどの添付を許可する。
  // プロフィール画像/チャンネル画像/カスタム絵文字/サーバーアイコンだけ画像に限定する。
  if (["avatars", "channels", "emojis", "servers"].includes(folder) && !mimeType.startsWith("image/")) {
    return { ok: false as const, error: "この場所には画像のみアップロードできます" };
  }
  return { ok: true as const, ext };
}
