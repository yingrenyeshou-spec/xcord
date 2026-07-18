import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// 「3時間前」のような相対表記はやめて、常に絶対時刻を表示する。
// 同日なら時刻のみ、当年なら月日+時刻、それより前は年も含める。
export function timeAgo(date: Date | string) {
  const d = new Date(date);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const sameYear = d.getFullYear() === now.getFullYear();
  const time = d.toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit", hour12: false });
  if (sameDay) return time;
  if (sameYear) return `${d.getMonth() + 1}/${d.getDate()} ${time}`;
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${time}`;
}

// 連続投稿をまとめた行にホバーで出す短い時刻表示 (例: "14:05")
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
