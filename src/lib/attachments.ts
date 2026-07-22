// メッセージ/投稿に添付されたURLの種類(画像・動画・その他ファイル)を判定するユーティリティ。
// DBには画像もその他ファイルも同じ images: string[] にURLだけを保存しているため、
// 表示側は拡張子から種類を推測して <img> / <video> / ダウンロードリンク を出し分ける。

export type AttachmentKind = "image" | "video" | "file";

const IMAGE_EXT = /\.(jpe?g|png|gif|webp|avif|svg|bmp)(\?|#|$)/i;
const VIDEO_EXT = /\.(mp4|webm|mov|m4v|ogv)(\?|#|$)/i;

export function getAttachmentKind(url: string): AttachmentKind {
  if (!url) return "file";
  if (VIDEO_EXT.test(url)) return "video";
  if (IMAGE_EXT.test(url)) return "image";
  return "file";
}

export function getAttachmentFileName(url: string): string {
  try {
    const clean = url.split("?")[0].split("#")[0];
    const parts = clean.split("/");
    const last = parts[parts.length - 1];
    return last ? decodeURIComponent(last) : "ファイル";
  } catch {
    return "ファイル";
  }
}
