// メッセージ/投稿に添付されたURLの種類(画像・動画・音声・その他ファイル)を判定するユーティリティ。
// DBには画像もその他ファイルも同じ images: string[] にURLだけを保存しているため、
// 表示側は拡張子から種類を推測して <img> / <video> / <audio> / ダウンロードリンク を出し分ける。

export type AttachmentKind = "image" | "video" | "audio" | "file";

const IMAGE_EXT = /\.(jpe?g|png|gif|webp|avif|svg|bmp)(\?|#|$)/i;
const VIDEO_EXT = /\.(mp4|webm|mov|m4v|ogv)(\?|#|$)/i;
// 動画と重ならない音声拡張子 (.ogv は動画、.ogg は音声)。
const AUDIO_EXT = /\.(mp3|m4a|ogg|oga|opus|wav|aac|flac|aiff|aif)(\?|#|$)/i;
// ボイスメッセージの目印。/api/upload はファイル名を {userId}-{ts}.{ext} に
// 書き換えるため録音ファイルの名前は URL に残らず、.webm は動画
// (video/webm) と区別がつかない。VoiceMessageRecorder が URL に付ける
// #voice フラグメントで音声と判定する (フラグメントはサーバーへ
// 送られないので再生に影響しない)。フラグメント無しの .webm は
// 従来通り動画として扱う。
const VOICE_MESSAGE_MARKER = "#voice";

export function getAttachmentKind(url: string): AttachmentKind {
  if (!url) return "file";
  if (url.includes(VOICE_MESSAGE_MARKER)) return "audio";
  if (AUDIO_EXT.test(url)) return "audio";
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
