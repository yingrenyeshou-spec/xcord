"use client";
import { useCallback, useRef, useState } from "react";

// カラム幅のリサイズ（Discord風: チャンネル一覧・メンバー一覧をドラッグで広げる）。
// デスクトップ表示 (md以上) でのみ有効。幅は localStorage に保存する。
// 幅は CSS 変数として要素に載せ、Tailwind の md:w-[var(--col-w,240px)] と
// 組み合わせて使う（モバイルのドロワー幅 w-[86vw] 等には干渉しない）。
const MIN_W = 200;
const MAX_W = 360;

function clampW(v: number): number {
  return Math.min(MAX_W, Math.max(MIN_W, Math.round(v)));
}

function readStored(key: string, fallback: number): number {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw != null) {
      const n = Number(raw);
      if (Number.isFinite(n)) return clampW(n);
    }
  } catch {}
  return fallback;
}

export function useColumnWidth(storageKey: string, fallback = 240) {
  // 初回から保存値を反映する（useEffect 経由だと1フレームだけ既定幅になる）。
  // SSR 時は window が無く try/catch でフォールバックになる。
  const [width, setWidth] = useState(() => readStored(storageKey, fallback));
  const latestRef = useRef(width);

  // ドラッグ開始: 開始位置と開始幅を覚え、mousemove で幅を更新する。
  // mouseup で最終幅を localStorage に保存する。
  // side="right": 右端を右へ引くと広がる（チャンネル一覧）。
  // side="left": 左端を左へ引くと広がる（メンバー一覧）。
  const onResizeStart = useCallback(
    (e: React.MouseEvent, side: "right" | "left") => {
      e.preventDefault();
      e.stopPropagation();
      const startX = e.clientX;
      const startW = latestRef.current;
      const onMove = (ev: MouseEvent) => {
        const dx = side === "right" ? ev.clientX - startX : startX - ev.clientX;
        const next = clampW(startW + dx);
        latestRef.current = next;
        setWidth(next);
      };
      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        try {
          window.localStorage.setItem(storageKey, String(latestRef.current));
        } catch {}
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    },
    [storageKey]
  );

  return { width, onResizeStart };
}
