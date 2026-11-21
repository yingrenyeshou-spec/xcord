"use client";
import { useEffect, useRef } from "react";
import type { RefObject } from "react";

// モーダル共通のキーボード挙動（Discord風）。
// - Esc: 最前面のモーダルだけが閉じる（複数モーダルが重なった時、
//   下のモーダルまで一緒に閉じないようスタックで管理する）。
// - Tab: フォーカスをパネル内に留める（フォーカストラップ）。
// - 開いた時にパネル内へフォーカスを移し、閉じた時に元の要素へ戻す。
//   （入力欄に autoFocus がある場合はそちらが優先される）
const modalStack: number[] = [];
let nextModalId = 1;

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function useModalDialog({
  onClose,
  panelRef,
}: {
  onClose: () => void;
  panelRef: RefObject<HTMLElement | null>;
}) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const id = nextModalId++;
    modalStack.push(id);
    const prevActive = document.activeElement as HTMLElement | null;
    // 開いた時にパネル内へフォーカスを移す。autoFocus 付きの入力欄が
    // 既にフォーカスを持っている場合はそちらを尊重する。
    const panel = panelRef.current;
    if (panel && (document.activeElement === document.body || !panel.contains(document.activeElement))) {
      const first = panel.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
      (first ?? panel).focus({ preventScroll: true });
    }
    const onKeyDown = (e: KeyboardEvent) => {
      // 最前面のモーダル以外は Esc/Tab を処理しない
      if (modalStack[modalStack.length - 1] !== id) return;
      if (e.key === "Escape") {
        e.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (e.key === "Tab") {
        const p = panelRef.current;
        if (!p) return;
        const focusables = Array.from(p.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
          (el) => el.offsetParent !== null
        );
        if (focusables.length === 0) {
          e.preventDefault();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    // capture: パネル内の要素が独自に Esc を処理するより先に、
    // モーダルとしての Esc を1回だけ確定させる。
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      const idx = modalStack.indexOf(id);
      if (idx >= 0) modalStack.splice(idx, 1);
      if (prevActive && document.contains(prevActive)) {
        prevActive.focus({ preventScroll: true });
      }
    };
  }, [panelRef]);
}
