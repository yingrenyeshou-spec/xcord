import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import { formatDistanceToNow } from "date-fns";
import { ja } from "date-fns/locale";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function timeAgo(date: Date | string) {
  return formatDistanceToNow(new Date(date), { addSuffix: true, locale: ja });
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
