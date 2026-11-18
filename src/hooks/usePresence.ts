"use client";
import { useEffect, useMemo, useState } from "react";
import { getSocket } from "@/lib/socket";

// 呼び出し側は server.members.map(...) のように毎レンダー新しい配列を渡してくることが多い。
// 中身が同じでも参照が変わるたびに購読し直すと、チャット中(新着メッセージ・入力中表示・
// 未読ポーリングなど)頻繁な再レンダーのたびに subscribe/unsubscribe が走ってしまうため、
// 「内容」を文字列キー化して useMemo の依存にすることで参照を安定させる。
export function usePresence(userIds: string[]) {
  const idsKey = Array.from(new Set(userIds.filter(Boolean))).sort().join(",");
  const stableIds = useMemo(() => (idsKey ? idsKey.split(",") : []), [idsKey]);
  const [onlineMap, setOnlineMap] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (stableIds.length === 0) {
      setOnlineMap({});
      return;
    }
    const s = getSocket();

    // スナップショットは同じソケットを購読している全フックに届く。別フックの問い合わせ結果で
    // 自分の一覧が「オフライン」に上書きされないよう、`queried`(問い合わせ範囲)に含まれるIDだけ更新する。
    const applySnapshot = ({ userIds: onlineIds, queried }: { userIds: string[]; queried?: string[] }) => {
      const scope = queried ? new Set(queried) : null;
      setOnlineMap((prev) => {
        const next = { ...prev };
        for (const id of stableIds) {
          if (scope && !scope.has(id)) continue;
          next[id] = onlineIds.includes(id);
        }
        return next;
      });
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

    // 再接続直後やサーバー再起動(無料枠のスリープ復帰など)でイベントを取りこぼした場合の
    // セーフティネットとして、タブ復帰時と一定間隔で最新状態を取り直す。
    // 在席の変化はソケット (presence:update) で即時届くため、間隔は 30秒→60秒に延ばす。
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

  return onlineMap;
}
