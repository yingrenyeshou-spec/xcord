"use client";
import { useEffect, useMemo, useState } from "react";
import { getSocket } from "@/lib/socket";

export function usePresence(userIds: string[]) {
  const stableIds = useMemo(() => Array.from(new Set(userIds.filter(Boolean))).sort(), [userIds]);
  const [onlineMap, setOnlineMap] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (stableIds.length === 0) {
      setOnlineMap({});
      return;
    }
    const s = getSocket();

    const applySnapshot = ({ userIds: onlineIds }: { userIds: string[] }) => {
      const next: Record<string, boolean> = {};
      for (const id of stableIds) next[id] = onlineIds.includes(id);
      setOnlineMap(next);
    };
    const applyUpdate = ({ userId, online }: { userId: string; online: boolean }) => {
      if (!stableIds.includes(userId)) return;
      setOnlineMap((prev) => ({ ...prev, [userId]: online }));
    };

    const subscribe = () => {
      s.emit("presence:subscribe", { userIds: stableIds });
    };

    s.on("presence:snapshot", applySnapshot);
    s.on("presence:update", applyUpdate);
    s.on("connect", subscribe);
    subscribe();
    return () => {
      s.off("presence:snapshot", applySnapshot);
      s.off("presence:update", applyUpdate);
      s.off("connect", subscribe);
      s.emit("presence:unsubscribe", { userIds: stableIds });
    };
  }, [stableIds]);

  return onlineMap;
}
