"use client";
import { useSyncExternalStore } from "react";
import {
  getRecentChannels,
  getRecentChannelsForServer,
  subscribeRecentChannels,
  type RecentChannel,
} from "@/lib/recentChannels";

/** 最近アクセスしたチャンネル(全サーバー横断・新しい順) */
export function useRecentChannels(limit = 20): RecentChannel[] {
  return useSyncExternalStore(
    subscribeRecentChannels,
    () => getRecentChannels(limit),
    () => []
  );
}

/** 特定サーバー内の最近アクセスしたチャンネル */
export function useRecentChannelsForServer(
  serverId: string,
  limit = 5
): RecentChannel[] {
  return useSyncExternalStore(
    subscribeRecentChannels,
    () => getRecentChannelsForServer(serverId, limit),
    () => []
  );
}
