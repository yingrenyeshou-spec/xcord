"use client";
import { useSyncExternalStore } from "react";
import {
  getRecentEmojis,
  getQuickEmojis,
  subscribeRecentEmojis,
  type EmojiUsage,
} from "@/lib/recentEmojis";

/**
 * 最近使った絵文字を購読する。
 * SSR 中は空配列を返し、クライアントで localStorage を読み直す。
 */
export function useRecentEmojis(limit = 40): EmojiUsage[] {
  return useSyncExternalStore(
    subscribeRecentEmojis,
    () => getRecentEmojis(limit),
    () => []
  );
}

/** メッセージ入力欄横のワンタップ絵文字用 */
export function useQuickEmojis(): EmojiUsage[] {
  return useSyncExternalStore(
    subscribeRecentEmojis,
    () => getQuickEmojis(),
    () => []
  );
}
