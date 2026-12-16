"use client";
import { uploadAttachments } from "./upload";

// 2026-12-16 日次 #11: DM/グループのコンポーザーで画像ペースト・
// ドロップを添付に変える共通処理 (チャンネル画面の stageFiles 相当)。
// 呼び出し側は uploading 表示と添付追加 (会話切替ガード等) を担う。
export async function uploadPastedFiles(
  files: File[],
  folder: "dm",
  room: number
): Promise<string[]> {
  const toast = (text: string) =>
    window.dispatchEvent(new CustomEvent("app:toast", { detail: { text, kind: "discord" } }));
  if (files.length === 0) return [];
  if (room <= 0) {
    toast("画像は4枚までです。追加しませんでした");
    return [];
  }
  const { urls, errors, dropped } = await uploadAttachments(files, folder, room);
  if (dropped > 0) toast(`画像は4枚までです。${dropped}件は追加しませんでした`);
  if (errors.length > 0) toast(errors[0]);
  else if (urls.length === 0) toast("アップロードできませんでした(サイズやファイル形式を確認してください)");
  return urls;
}
