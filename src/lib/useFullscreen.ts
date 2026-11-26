"use client";
// ゲーム共通のフルスクリーン用フック。
// 既存の FighterGame.tsx / ClickerGame.tsx の挙動に合わせる：
// Esc で終了（ブラウザ標準）、fullscreenchange で状態を同期、
// requestFullscreen / exitFullscreen の失敗は無言で無視する。
import { useCallback, useEffect, useState, type RefObject } from "react";

export type FullscreenTargetRef = RefObject<HTMLElement | null>;

export interface UseFullscreenOptions {
  /** Fキーでの切り替えを有効にするか（既定 true）。
   * Fキーをゲーム操作に使う画面では false にしてボタンだけにする。
   * 例：リズムゲーム（既定レーンキー D/F/G/H/J に F を含む）、
   * フォートナイト（つるはしが KeyF）。 */
  enableFKey?: boolean;
}

export interface FullscreenKeyEventLike {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  // KeyboardEvent.target (EventTarget) も受けるため unknown にする。
  target?: unknown;
}

/** Fキーでのフルスクリーン切り替えを処理してよいキー入力か。純粋関数。 */
export function shouldHandleFullscreenKey(e: FullscreenKeyEventLike): boolean {
  if (e.key !== "f" && e.key !== "F") return false;
  if (e.ctrlKey || e.metaKey || e.altKey) return false;
  const t = e.target as { tagName?: unknown; isContentEditable?: unknown } | null | undefined;
  if (t && typeof t === "object") {
    const tag = typeof t.tagName === "string" ? t.tagName.toUpperCase() : "";
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return false;
    if (t.isContentEditable) return false;
  }
  return true;
}

export function useFullscreen(
  targetRef: FullscreenTargetRef,
  options: UseFullscreenOptions = {},
): {
  isFullscreen: boolean;
  isSupported: boolean;
  toggle: () => void;
  enter: () => void;
  exit: () => void;
} {
  const { enableFKey = true } = options;
  const [isFullscreen, setIsFullscreen] = useState(false);
  // SSR では初回レンダーは非対応扱いにし、マウント後に確定させる。
  const [isSupported, setIsSupported] = useState(false);

  useEffect(() => {
    setIsSupported(
      typeof document !== "undefined" &&
        typeof document.documentElement.requestFullscreen === "function",
    );
    const onChange = () => setIsFullscreen(document.fullscreenElement != null);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  const enter = useCallback(() => {
    const el = targetRef.current;
    if (el) void el.requestFullscreen().catch(() => {});
  }, [targetRef]);

  const exit = useCallback(() => {
    if (typeof document === "undefined") return;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    }
  }, []);

  const toggle = useCallback(() => {
    if (typeof document === "undefined") return;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    } else {
      const el = targetRef.current;
      if (el) void el.requestFullscreen().catch(() => {});
    }
  }, [targetRef]);

  useEffect(() => {
    if (!enableFKey) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (shouldHandleFullscreenKey(e)) toggle();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enableFKey, toggle]);

  return { isFullscreen, isSupported, toggle, enter, exit };
}
