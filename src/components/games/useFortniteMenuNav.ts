"use client";
// フォートナイト ロビー系メニューのゲームパッド操作（2026-12-18 L-55）。
// コンテナ内の操作可能要素（ボタン・リンク・入力欄など）を空間移動で
// フォーカスし、A決定／B戻る／LB・RBタブ切替を配線する。
// パッド未接続のときは何もしない（マウス／タッチ／キーボードに影響なし）。
// ハイライトは実フォーカス＋outline で追従する（本家 v44.10 の
// 「ロッカーで誤った項目がハイライトされる」修正と同じく、見た目の
// ハイライトと実際の選択位置を一致させる）。
import { useEffect, useRef, type RefObject } from "react";
import {
  MENU_PAD_BUTTONS,
  menuNavDirFromPad,
  pickMenuNavTarget,
  shouldMenuNavMove,
  type MenuNavDir,
  type MenuNavRepeatState,
} from "@/lib/fortniteMenuNav";

export interface FortniteMenuNavOptions {
  /** Bボタン。タブを戻す／パネルを閉じる等。 */
  onBack?: () => void;
  /** LBボタン（前のタブ）。 */
  onTabPrev?: () => void;
  /** RBボタン（次のタブ）。 */
  onTabNext?: () => void;
  /** false の間はパッド入力を受け付けない（試合中など）。既定 true。 */
  enabled?: boolean;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function focusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => {
      if (el.getAttribute("aria-hidden") === "true") return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    },
  );
}

function focusElement(el: HTMLElement): void {
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: "nearest", inline: "nearest" });
}

export function useFortniteMenuNav(
  containerRef: RefObject<HTMLElement | null>,
  options: FortniteMenuNavOptions,
): void {
  const optionsRef = useRef(options);
  optionsRef.current = options;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    container.setAttribute("data-fortnite-menu-nav", "true");

    const repeat: MenuNavRepeatState = { dir: null, sinceMs: 0, lastMoveMs: 0 };
    const prevButtons: boolean[] = [];
    let holdTarget: HTMLElement | null = null;

    const move = (dir: MenuNavDir) => {
      const els = focusableElements(container);
      if (els.length === 0) return;
      const active = document.activeElement as HTMLElement | null;
      const current = active ? els.indexOf(active) : -1;
      if (current < 0) {
        // まだ何も選ばれていない：方向によらず最初の要素へ。
        focusElement(els[0]);
        return;
      }
      const rects = els.map((el) => {
        const r = el.getBoundingClientRect();
        return { left: r.left, top: r.top, width: r.width, height: r.height };
      });
      let next = pickMenuNavTarget(rects, current, dir);
      if (next < 0) {
        // 空間的に次が無い（行の端など）：DOM順の次／前へ回り込む。
        const step = dir === "right" || dir === "down" ? 1 : -1;
        next = (current + step + els.length) % els.length;
      }
      focusElement(els[next]);
    };

    const confirmDown = () => {
      const els = focusableElements(container);
      if (els.length === 0) return;
      const active = document.activeElement as HTMLElement | null;
      const target = active && els.includes(active) ? active : els[0];
      if (!(active && els.includes(active))) {
        focusElement(target);
        return;
      }
      if (target.dataset.holdToBuy === "true") {
        // 長押し確定ボタン（ショップ購入）：Aを押している間 Enter を
        // 押し続けたことにする。離すとキャンセルされる（本家と同じ）。
        holdTarget = target;
        target.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
        );
        return;
      }
      if (target instanceof HTMLSelectElement) {
        // セレクトは A で次の選択肢へ送る（パッドでドロップダウンは開けないため）。
        const next = (target.selectedIndex + 1) % target.options.length;
        // React の制御コンポーネントにも伝わるよう、ネイティブ setter で
        // 値を入れてから change を発火する。
        const setter = Object.getOwnPropertyDescriptor(
          HTMLSelectElement.prototype,
          "value",
        )?.set;
        if (setter) setter.call(target, target.options[next].value);
        else target.selectedIndex = next;
        target.dispatchEvent(new Event("change", { bubbles: true }));
        return;
      }
      target.click();
    };

    const confirmUp = () => {
      if (holdTarget) {
        holdTarget.dispatchEvent(
          new KeyboardEvent("keyup", { key: "Enter", bubbles: true }),
        );
        holdTarget = null;
      }
    };

    const tick = () => {
      const opts = optionsRef.current;
      if (opts.enabled === false) return;
      if (typeof navigator === "undefined" || !navigator.getGamepads) return;
      let pad: Gamepad | null = null;
      for (const p of navigator.getGamepads()) {
        if (p && p.connected) {
          pad = p;
          break;
        }
      }
      if (!pad) return;
      const buttons = pad.buttons.map((b) => b.pressed);
      const pressedEdge = (i: number) => buttons[i] === true && prevButtons[i] !== true;
      const releasedEdge = (i: number) => buttons[i] !== true && prevButtons[i] === true;

      const active = document.activeElement as HTMLElement | null;
      const typing =
        active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement;

      if (!typing) {
        const dir = menuNavDirFromPad({ buttons, axes: pad.axes });
        if (shouldMenuNavMove(repeat, dir, performance.now()) && dir) move(dir);
        if (pressedEdge(MENU_PAD_BUTTONS.confirm)) confirmDown();
        if (pressedEdge(MENU_PAD_BUTTONS.tabPrev)) opts.onTabPrev?.();
        if (pressedEdge(MENU_PAD_BUTTONS.tabNext)) opts.onTabNext?.();
      } else {
        repeat.dir = null;
      }
      if (releasedEdge(MENU_PAD_BUTTONS.confirm)) confirmUp();
      if (pressedEdge(MENU_PAD_BUTTONS.back)) {
        if (typing && active) active.blur();
        else opts.onBack?.();
      }
      for (let i = 0; i < buttons.length; i++) prevButtons[i] = buttons[i];
    };

    const timer = window.setInterval(tick, 50);
    return () => {
      window.clearInterval(timer);
      confirmUp();
      container.removeAttribute("data-fortnite-menu-nav");
    };
  }, [containerRef]);
}
