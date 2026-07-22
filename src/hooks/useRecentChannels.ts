　"use client";
import { useMemo } from "react";
import { useSyncExternalStore } from "react";
import {
  getRecentChannelsRaw,
  subscribeRecentChannels,
  type RecentChannel,
} from "@/lib/recentChannels";

const EMPTY: RecentChannel[] = [];

// 注意: useSyncExternalStore の getSnapshot は「データが変わっていなければ前回と同じ参照」を
// 返す必要がある。以前は getSnapshot 自身が filter/slice して毎回 new array を返しており、
// React が無限に再レンダーを要求し続けて Minified React error #185
// (Maximum update depth exceeded) でクラッシュしていた。
// → getSnapshot は安定参照の getRecentChannelsRaw() のみを渡し、
//    サーバー絞り込みや件数制限は useMemo 側で行う。

/** 最近アクセスしたチャンネル(全サーバー横断・新しい順) */
export function useRecentChannels(limit = 20): RecentChannel[] {
  const raw = useSyncExternalStore(subscribeRecentChannels, getRecentChannelsRaw, () => EMPTY);
  return useMemo(() => raw.slice(0, limit), [raw, limit]);
}

/** 特定サーバー内の最近アクセスしたチャンネル */
export function useRecentChannelsForServer(
  serverId: string,
  limit = 5
): RecentChannel[] {
  const raw = useSyncExternalStore(subscribeRecentChannels, getRecentChannelsRaw, () => EMPTY);
  return useMemo(
    () => raw.filter((r) => r.serverId === serverId).slice(0, limit),
    [raw, serverId, limit]
  );
}