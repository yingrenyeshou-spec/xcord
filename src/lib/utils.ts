import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// X風の相対時刻表示。
// 例: 12秒前 / 8分前 / 3時間前 / 5日前
export function timeAgo(date: Date | string) {
  const d = new Date(date);
  const now = new Date();
  const diffMs = now.getTime() - d.getTime();

  if (!Number.isFinite(diffMs)) return "たった今";
  if (diffMs <= 5000) return "たった今";

  const sec = Math.max(1, Math.floor(diffMs / 1000));
  if (sec < 60) return `${sec}秒前`;

  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}分前`;

  const hour = Math.floor(min / 60);
  if (hour < 24) return `${hour}時間前`;

  const day = Math.floor(hour / 24);
  return `${day}日前`;
}

// 連続投稿やチャットで使う短い時刻表示 (例: "14:05")
export function formatClockTime(date: Date | string, includeSeconds = false) {
  return new Date(date).toLocaleTimeString("ja-JP", {
    hour: "2-digit",
    minute: "2-digit",
    second: includeSeconds ? "2-digit" : undefined,
    hour12: false,
  });
}

// いいね・リポスト等の件数を日本語表記で短縮 (12345 -> "1.2万")
export function formatCount(n: number): string {
  if (!n) return "0";
  if (n < 10000) return String(n);
  if (n < 100_000_000) return `${(n / 10000).toFixed(n % 10000 === 0 ? 0 : 1)}万`;
  return `${(n / 100_000_000).toFixed(n % 100_000_000 === 0 ? 0 : 1)}億`;
}

// 本家Discordの「テキストチャンネル名」入力欄と同じ整形ルール。
// 入力中にリアルタイムで: 空白→ハイフン、英字は小文字化、絵文字はそのまま残す
// (絵文字自体は "🎮・gaming" のような装飾プレフィックスとして本家でもよく使われる)。
// ボイスチャンネル名は本家でも大文字・空白がそのまま使えるため対象外。
export function normalizeChannelName(raw: string, type: "text" | "voice"): string {
  if (type === "voice") return raw;
  return raw
    .toLowerCase()
    .replace(/\s+/g, "-")
    // Unicodeの絵文字・英数字・ハイフン/アンダースコア・主要な文字体系(日本語含む)以外を除去
    // ※ \u200D(ZWJ)と \uFE0F(異体字セレクタ)も許可し、家族・職業絵文字などの結合絵文字が分解されないようにする
    .replace(/[^\p{L}\p{N}\p{Emoji_Presentation}\p{Extended_Pictographic}_\u200D\uFE0F-]/gu, "");
}
