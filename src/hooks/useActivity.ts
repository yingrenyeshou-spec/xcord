"use client";
import { useEffect, useMemo, useState } from "react";
import type { ActivityItem } from "@/lib/activity";

// /api/presence/activity から他ユーザーのアクティビティを取るフック。
// usePresenceStatus と同じ間隔 (60秒 + フォーカス復帰時) で取り直す。
// ソケットの presence には activity が載っていないため (server.js 側の制約)、
// 当面はこのポーリングで補う。間隔は presence と同じなので追加の負荷は軽微。
export function useActivity(userIds: string[]) {
  const idsKey = Array.from(new Set(userIds.filter(Boolean))).sort().join(",");
  const stableIds = useMemo(() => (idsKey ? idsKey.split(",") : []), [idsKey]);
  const [map, setMap] = useState<Record<string, ActivityItem[]>>({});

  useEffect(() => {
    if (stableIds.length === 0) {
      setMap({});
      return;
    }
    let cancelled = false;
    const fetchNow = async () => {
      try {
        const res = await fetch(`/api/presence/activity?ids=${encodeURIComponent(stableIds.join(","))}`);
        if (!res.ok || cancelled) return;
        const json = await res.json().catch(() => null);
        const acts = (json?.activities || {}) as Record<string, ActivityItem[]>;
        if (cancelled) return;
        setMap((prev) => {
          const next = { ...prev };
          for (const id of stableIds) {
            if (Array.isArray(acts[id])) next[id] = acts[id];
            else delete next[id];
          }
          return next;
        });
      } catch {
        // オフライン時は前回の表示を残す。
      }
    };
    void fetchNow();
    const onFocusOrVisible = () => {
      if (document.visibilityState === "hidden") return;
      void fetchNow();
    };
    window.addEventListener("focus", onFocusOrVisible);
    document.addEventListener("visibilitychange", onFocusOrVisible);
    const interval = window.setInterval(fetchNow, 60000);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", onFocusOrVisible);
      document.removeEventListener("visibilitychange", onFocusOrVisible);
      window.clearInterval(interval);
    };
  }, [stableIds]);

  return map;
}
