"use client";
import { useMemo } from "react";
import { useSyncExternalStore } from "react";
import {
  getRecentEmojisRaw,
  subscribeRecentEmojis,
  type EmojiUsage,
} from "@/lib/recentEmojis";

const EMPTY: EmojiUsage[] = [];
const QUICK_ACCESS_COUNT = 6;

// 注意: getSnapshot は安定参照の getRecentEmojisRaw() のみを渡し、
// 件数制限は useMemo 側で行う(直接 slice を渡すと毎回新しい配列になり、
// Minified React error #185 / Maximum update depth exceeded の原因になる)。

/**
 * 最近使った絵文字を購読する。
 * SSR 中は空配列を返し、クライアントで localStorage を読み直す。
 */
export function useRecentEmojis(limit = 40): EmojiUsage[] {
  const raw = useSyncExternalStore(subscribeRecentEmojis, getRecentEmojisRaw, () => EMPTY);
  return useMemo(() => raw.slice(0, limit), [raw, limit]);
}

/** メッセージ入力欄横のワンタップ絵文字用 */
export function useQuickEmojis(): EmojiUsage[] {
  const raw = useSyncExternalStore(subscribeRecentEmojis, getRecentEmojisRaw, () => EMPTY);
  return useMemo(() => raw.slice(0, QUICK_ACCESS_COUNT), [raw]);
}