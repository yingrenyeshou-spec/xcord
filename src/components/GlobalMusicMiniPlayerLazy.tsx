"use client";
// LIGHT-2: ミニプレイヤーの操作 UI は初回描画の直後に急いで読む必要がない。
// 音声エンジンと自動 BGM 同期は IllitBgmPlayer が従来どおり担当し、
// ここではブラウザが一段落してから UI チャンクを読み込む。
import { useEffect, useState } from "react";
import dynamic from "next/dynamic";

const GlobalMusicMiniPlayer = dynamic(() => import("./GlobalMusicMiniPlayer"), {
  ssr: false,
});

type IdleWindow = Window & {
  requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
  cancelIdleCallback?: (handle: number) => void;
};

export default function GlobalMusicMiniPlayerLazy() {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const idleWindow = window as IdleWindow;
    let cancelled = false;
    let idleHandle: number | null = null;
    let fallbackHandle: number | null = null;

    const mount = () => {
      if (!cancelled) setReady(true);
    };

    if (typeof idleWindow.requestIdleCallback === "function") {
      // 最大 1.5 秒で必ず開始し、アイドル時間が来ない状況でも UI を出す。
      idleHandle = idleWindow.requestIdleCallback(mount, { timeout: 1500 });
    } else {
      // requestIdleCallback 非対応ブラウザ用の軽いフォールバック。
      fallbackHandle = window.setTimeout(mount, 300);
    }

    return () => {
      cancelled = true;
      if (idleHandle !== null) idleWindow.cancelIdleCallback?.(idleHandle);
      if (fallbackHandle !== null) window.clearTimeout(fallbackHandle);
    };
  }, []);

  return ready ? <GlobalMusicMiniPlayer /> : null;
}
