"use client";

// ランキング抜かれ通知の常時監視。ログイン後の全ページ（ゲーム中を含む）で
// 5 分おきに自分の順位を 1 回だけ確認し、抜かれていたら 1 秒バナーを出す。
// (main)/layout.tsx に置く。タブが非表示・オフラインのときは確認しない。
// 表示に戻ったとき、間隔が空いていればすぐ確認する。

import { useEffect, useRef } from "react";
import { pollOnce, shouldPollTick, RANK_WATCH_INTERVAL_MS, RANK_WATCH_FIRST_DELAY_MS } from "@/lib/rankWatchdog";

export default function RankWatchdog() {
  const lastTickRef = useRef(0);
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setInterval> | null = null;
    const tick = () => {
      if (stopped) return;
      const visible = typeof document === "undefined" ? true : document.visibilityState === "visible";
      const online = typeof navigator === "undefined" ? true : navigator.onLine !== false;
      const now = Date.now();
      if (!shouldPollTick(lastTickRef.current, now, visible, online)) return;
      lastTickRef.current = now;
      void pollOnce(fetch);
    };
    const onVisible = () => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") tick();
    };
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisible);
    // 初回は 30 秒後に 1 回（ページ表示直後の負荷を避ける）。以後 5 分おき。
    const first = setTimeout(() => {
      tick();
      timer = setInterval(tick, RANK_WATCH_INTERVAL_MS);
    }, RANK_WATCH_FIRST_DELAY_MS);
    return () => {
      stopped = true;
      clearTimeout(first);
      if (timer) clearInterval(timer);
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  return null;
}
