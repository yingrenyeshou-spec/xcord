"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ActivityItem } from "@/lib/activity";
import { getSocket } from "@/lib/socket";

// /api/presence/activity から他ユーザーのアクティビティを取るフック。
// 2026-11-23 RT-P1-1: 受信をソケット化した。POST /api/presence/activity の
// 成功時にサーバーが `activity:update` { userId, activities } を全体へ emit
// するため、表示中のIDに該当するものだけ即時更新する (最大60秒の遅れが無くなる)。
// 初回fetch＋フォーカス復帰時fetch＋再接続時fetchは、取りこぼし拾いの保険として残す。
// 60秒ポーリングは削除した。
export function useActivity(userIds: string[]) {
  const idsKey = Array.from(new Set(userIds.filter(Boolean))).sort().join(",");
  const stableIds = useMemo(() => (idsKey ? idsKey.split(",") : []), [idsKey]);
  const [map, setMap] = useState<Record<string, ActivityItem[]>>({});
  // 2026-12-13 連続スイープ 1541 #46: 順序ガード。fetch 開始後に
  // ソケット更新が来たユーザーは、その fetch の古い値で上書きしない。
  // fetch 同士も連番で最新だけ適用する。
  const fetchSeqRef = useRef(0);
  const socketSeqRef = useRef(new Map<string, number>());

  useEffect(() => {
    if (stableIds.length === 0) {
      setMap({});
      return;
    }
    let cancelled = false;
    const fetchNow = async () => {
      const seq = ++fetchSeqRef.current;
      const socketSeqAtStart = new Map(socketSeqRef.current);
      try {
        const res = await fetch(`/api/presence/activity?ids=${encodeURIComponent(stableIds.join(","))}`);
        if (!res.ok || cancelled || seq !== fetchSeqRef.current) return;
        const json = await res.json().catch(() => null);
        const acts = (json?.activities || {}) as Record<string, ActivityItem[]>;
        if (cancelled || seq !== fetchSeqRef.current) return;
        setMap((prev) => {
          const next = { ...prev };
          for (const id of stableIds) {
            // #46: fetch 中にソケット更新が来た id はそちらを正とする。
            if ((socketSeqRef.current.get(id) ?? 0) !== (socketSeqAtStart.get(id) ?? 0)) continue;
            if (Array.isArray(acts[id])) next[id] = acts[id];
            else delete next[id];
          }
          // 中身が同じなら再描画しない
          return JSON.stringify(next) === JSON.stringify(prev) ? prev : next;
        });
      } catch {
        // オフライン時は前回の表示を残す。
      }
    };
    void fetchNow();
    const s = getSocket();
    // ソケットで届いた更新は、表示中のIDのものだけ即時反映する。
    // 空配列は「アクティビティ終了」の合図 (表示を消す)。
    const onActivityUpdate = (payload: { userId?: string; activities?: ActivityItem[] }) => {
      const id = payload?.userId;
      if (!id || !stableIds.includes(id) || !Array.isArray(payload?.activities)) return;
      socketSeqRef.current.set(id, (socketSeqRef.current.get(id) ?? 0) + 1);
      const acts = payload.activities;
      setMap((prev) => {
        if (JSON.stringify(prev[id] ?? null) === JSON.stringify(acts)) return prev;
        const next = { ...prev };
        if (acts.length > 0) next[id] = acts;
        else delete next[id];
        return next;
      });
    };
    const onConnect = () => {
      // 再接続の間に取りこぼした更新を拾う。
      void fetchNow();
    };
    s.on("activity:update", onActivityUpdate);
    s.on("connect", onConnect);
    const onFocusOrVisible = () => {
      if (document.visibilityState === "hidden") return;
      void fetchNow();
    };
    window.addEventListener("focus", onFocusOrVisible);
    document.addEventListener("visibilitychange", onFocusOrVisible);
    return () => {
      cancelled = true;
      s.off("activity:update", onActivityUpdate);
      s.off("connect", onConnect);
      window.removeEventListener("focus", onFocusOrVisible);
      document.removeEventListener("visibilitychange", onFocusOrVisible);
    };
  }, [stableIds]);

  return map;
}
