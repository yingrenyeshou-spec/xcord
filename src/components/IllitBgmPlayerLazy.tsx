"use client";

// 全ページ共通の音楽エンジン初期化を、初回描画の直後ではなくアイドル時間へ移す。
// 初期化時の applyIllitBgmSettings は必ず実行し、保存済みの自動 BGM 設定を反映する。
// requestIdleCallback の timeout で、ブラウザが忙しくても長く待たせない。
import { useEffect, useState } from "react";
import dynamic from "next/dynamic";

const IllitBgmPlayer = dynamic(() => import("./IllitBgmPlayer"), {
  ssr: false,
});

type IdleWindow = Window & {
  requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
  cancelIdleCallback?: (handle: number) => void;
};

export default function IllitBgmPlayerLazy() {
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
      idleHandle = idleWindow.requestIdleCallback(mount, { timeout: 900 });
    } else {
      fallbackHandle = window.setTimeout(mount, 150);
    }

    return () => {
      cancelled = true;
      if (idleHandle !== null) idleWindow.cancelIdleCallback?.(idleHandle);
      if (fallbackHandle !== null) window.clearTimeout(fallbackHandle);
    };
  }, []);

  return ready ? <IllitBgmPlayer /> : null;
}
