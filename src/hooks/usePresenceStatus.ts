"use client";
import { useEffect, useMemo, useState } from "react";
import { getSocket } from "@/lib/socket";

export type PresenceStatus = "online" | "idle" | "dnd";
export type PresenceInfo = { online: boolean; status: PresenceStatus };

const OFFLINE: PresenceInfo = { online: false, status: "online" };

// usePresence(オンライン/オフラインの真偽値のみ)の詳細版。
// サーバー画面のメンバーリストやプロフィールカードで「オンライン/退席中/取り込み中」の
// 3状態を色分け表示するために使う。実装パターンは usePresence.ts に揃えている。
export function usePresenceStatus(userIds: string[]) {
  const idsKey = Array.from(new Set(userIds.filter(Boolean))).sort().join(",");
  const stableIds = useMemo(() => (idsKey ? idsKey.split(",") : []), [idsKey]);
  const [map, setMap] = useState<Record<string, PresenceInfo>>({});

  useEffect(() => {
    if (stableIds.length === 0) {
      setMap({});
      return;
    }
    const s = getSocket();

    // スナップショットは同じソケットを購読している全フックに届く。別フックの問い合わせ結果で
    // 自分の一覧が「オフライン」に上書きされないよう、`queried`(問い合わせ範囲)に含まれるIDだけ更新する。
    const applySnapshot = ({
      userIds: onlineIds,
      statuses,
      queried,
    }: {
      userIds: string[];
      statuses?: Record<string, PresenceStatus>;
      queried?: string[];
    }) => {
      const scope = queried ? new Set(queried) : null;
      const onlineSet = new Set(onlineIds);
      setMap((prev) => {
        const next: Record<string, PresenceInfo> = { ...prev };
        let changed = false;
        for (const id of stableIds) {
          if (scope && !scope.has(id)) continue;
          const online = onlineSet.has(id);
          const value: PresenceInfo = online ? { online: true, status: statuses?.[id] || "online" } : OFFLINE;
          if (prev[id]?.online === value.online && prev[id]?.status === value.status) continue;
          next[id] = value;
          changed = true;
        }
        // 変化がなければ同じ参照を返し、サーバー画面全体の再描画を避ける
        return changed ? next : prev;
      });
    };
    const applyUpdate = ({
      userId,
      online,
      status,
    }: {
      userId: string;
      online: boolean;
      status?: PresenceStatus;
    }) => {
      if (!stableIds.includes(userId)) return;
      const value: PresenceInfo = online ? { online: true, status: status || "online" } : OFFLINE;
      setMap((prev) =>
        prev[userId]?.online === value.online && prev[userId]?.status === value.status
          ? prev
          : { ...prev, [userId]: value },
      );
    };

    const subscribe = () => {
      s.emit("presence:subscribe", { userIds: stableIds });
    };

    s.on("presence:snapshot", applySnapshot);
    s.on("presence:update", applyUpdate);
    s.on("connect", subscribe);
    subscribe();

    // 在席の変化はソケット (presence:update) で即時届くため、セーフティネットの
    // 間隔は 30秒→60秒に延ばす。
    const onFocusOrVisible = () => {
      if (document.visibilityState === "hidden") return;
      subscribe();
    };
    window.addEventListener("focus", onFocusOrVisible);
    document.addEventListener("visibilitychange", onFocusOrVisible);
    const interval = window.setInterval(subscribe, 60000);

    return () => {
      s.off("presence:snapshot", applySnapshot);
      s.off("presence:update", applyUpdate);
      s.off("connect", subscribe);
      window.removeEventListener("focus", onFocusOrVisible);
      document.removeEventListener("visibilitychange", onFocusOrVisible);
      window.clearInterval(interval);
      s.emit("presence:unsubscribe", { userIds: stableIds });
    };
  }, [stableIds]);

  return map;
}
