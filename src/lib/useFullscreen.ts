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
  code?: string;
  repeat?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  // KeyboardEvent.target (EventTarget) も受けるため unknown にする。
  target?: unknown;
}

/** Fキーでのフルスクリーン切り替えを処理してよいキー入力か。純粋関数。 */
export function shouldHandleFullscreenKey(e: FullscreenKeyEventLike): boolean {
  // 長押しリピートで何度も切り替わらないようにする (2026-12-15)。
  if (e.repeat || e.ctrlKey || e.metaKey) return false;
  // Alt+Enter は全ゲーム共通の全画面キー (F が操作キーと衝突する
  // ゲームでも使えるよう統一。2026-12-15)。
  if (e.altKey) {
    if (e.code !== "Enter" && e.code !== "NumpadEnter") return false;
  } else if (e.key !== "f" && e.key !== "F") {
    return false;
  }
  const t = e.target as { tagName?: unknown; isContentEditable?: unknown } | null | undefined;
  if (t && typeof t === "object") {
    const tag = typeof t.tagName === "string" ? t.tagName.toUpperCase() : "";
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return false;
    if (t.isContentEditable) return false;
  }
  return true;
}

/** 全画面の対象を決める。祖先にハブの外枠 (data-xcord-fullscreen-host)
 * があればそれを対象にする。内側のゲーム要素だけを全画面にすると、
 * ハブの見出し・一覧に戻る・モード切替が画面外に出て使えなくなり、
 * 画面遷移 (ロビー→試合など) のたびに全画面が解除されてしまうため
 * (2026-12-15 全ゲーム統一)。 */
export function resolveFullscreenTarget(el: HTMLElement | null): HTMLElement | null {
  if (!el) return null;
  return el.closest<HTMLElement>(FULLSCREEN_HOST_SELECTOR) ?? el;
}

/** 全画面の出入り直後に window resize を通知する。fullscreenchange
 * だけでは resize が来ない環境があり、canvas 系ゲームの描画サイズが
 * 古いまま固まる/切れる原因になるため (2026-12-15)。 */
export function notifyFullscreenResize(): void {
  if (typeof window === "undefined") return;
  const fire = () => window.dispatchEvent(new Event("resize"));
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(fire);
  setTimeout(fire, 60);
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
    const onChange = () => {
      setIsFullscreen(document.fullscreenElement != null);
      notifyFullscreenResize();
      // Esc で抜けた直後などフォーカスが body に落ちるとキー入力が
      // ゲームに届かない。外枠へフォーカスを戻す (入力欄編集中は触らない)。
      const host = resolveFullscreenTarget(targetRef.current);
      const ae = document.activeElement;
      if (host && (!ae || ae === document.body)) {
        if (!host.hasAttribute("tabindex")) host.setAttribute("tabindex", "-1");
        host.focus({ preventScroll: true });
      }
    };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, [targetRef]);

  const enter = useCallback(() => {
    const el = resolveFullscreenTarget(targetRef.current);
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
      const el = resolveFullscreenTarget(targetRef.current);
      if (el) void el.requestFullscreen().catch(() => {});
    }
  }, [targetRef]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // enableFKey=false (F が操作キー) でも Alt+Enter は共通キーとして受ける。
      if (!enableFKey && !e.altKey) return;
      if (shouldHandleFullscreenKey(e)) {
        e.preventDefault();
        toggle();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enableFKey, toggle]);

  return { isFullscreen, isSupported, toggle, enter, exit };
}

/** 全画面の対象ホスト。GamesHub がゲーム全体を包む外枠に付ける。
 * ファイターはタイトル→キャラセレクト→試合→オンラインで内側の
 * コンポーネントが入れ替わるため、内側を全画面にすると画面遷移の
 * たびに解除されてしまう。消えない外枠を対象にすることで、
 * 全画面のまま画面を行き来できる。 */
export const FULLSCREEN_HOST_SELECTOR = "[data-xcord-fullscreen-host]";

/** from の祖先にある全画面ホスト (無ければ from 自身) を対象に切り替える。 */
export function toggleFullscreenFrom(from: HTMLElement | null): void {
  if (typeof document === "undefined") return;
  if (document.fullscreenElement) {
    void document.exitFullscreen().catch(() => {});
    return;
  }
  const target = from?.closest<HTMLElement>(FULLSCREEN_HOST_SELECTOR) ?? from;
  if (target && typeof target.requestFullscreen === "function") {
    void target.requestFullscreen().catch(() => {});
  }
}

export interface FighterFullscreenKeyEventLike {
  code?: string;
  key?: string;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  repeat?: boolean;
  target?: unknown;
}

/** ファイターの全画面キー (F / Alt+Enter) として処理してよいか。純粋関数。
 * F は試合中の割り当てキー (2人対戦の1P攻撃など) と衝突する場合は
 * 処理しない。Alt+Enter は割り当てと衝突しないため常時使える。
 * 入力欄・修飾キー付き・長押しリピートでは処理しない。 */
export function shouldHandleFighterFullscreenKey(
  e: FighterFullscreenKeyEventLike,
  boundCodes: Iterable<string>,
): boolean {
  if (e.repeat || e.ctrlKey || e.metaKey) return false;
  const t = e.target as { tagName?: unknown; isContentEditable?: unknown } | null | undefined;
  if (t && typeof t === "object") {
    const tag = typeof t.tagName === "string" ? t.tagName.toUpperCase() : "";
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return false;
    if (t.isContentEditable) return false;
  }
  if (e.altKey) return e.code === "Enter" || e.code === "NumpadEnter";
  if (e.code !== "KeyF") return false;
  for (const code of boundCodes) if (code === "KeyF") return false;
  return true;
}
