"use client";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";

// Discord風のカスタムツールチップ。ブラウザ既定の title ではなく、
// 濃い背景＋角丸の吹き出しをホバー後に少し遅れて出す。
// title と併用すると2重に出るため、使う場所では title を外すこと。
// 吹き出しは document.body へポータルし fixed 配置にする。
// サーバーレール（overflow-y-auto のスクロール領域）のように、
// absolute 配置だと親のスクロール領域でクリップされてしまう場所でも表示できる。
export default function Tooltip({ label, side = "top", children, className = "" }: {
  label: string;
  side?: "top" | "bottom" | "right";
  children: ReactNode;
  className?: string;
}) {
  const wrapRef = useRef<HTMLSpanElement>(null);
  const timerRef = useRef<number | null>(null);
  const [coords, setCoords] = useState<{ top: number; left: number; transform: string } | null>(null);
  const [visible, setVisible] = useState(false);

  const clearTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const show = () => {
    const el = wrapRef.current;
    if (!el || typeof window === "undefined") return;
    const r = el.getBoundingClientRect();
    const vw = window.innerWidth;
    let top = 0;
    let left = 0;
    let transform = "";
    if (side === "right") {
      top = r.top + r.height / 2;
      left = r.right + 8;
      transform = "translateY(-50%)";
    } else if (side === "bottom") {
      top = r.bottom + 8;
      left = Math.max(64, Math.min(r.left + r.width / 2, vw - 64));
      transform = "translateX(-50%)";
    } else {
      top = r.top - 8;
      left = Math.max(64, Math.min(r.left + r.width / 2, vw - 64));
      transform = "translate(-50%, -100%)";
    }
    setCoords({ top, left, transform });
    clearTimer();
    // 従来の CSS と同じ 350ms の遅延で出す。
    timerRef.current = window.setTimeout(() => setVisible(true), 350);
  };

  const hide = () => {
    clearTimer();
    setVisible(false);
    setCoords(null);
  };

  // 表示中にスクロール・リサイズされたら位置がずれるため消す。
  useEffect(() => {
    if (!visible) return;
    const onScroll = () => hide();
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
    };
  }, [visible]);

  useEffect(() => clearTimer, []);

  return (
    <span
      ref={wrapRef}
      className={`tooltip-wrap relative inline-flex ${className}`}
      onMouseEnter={show}
      onMouseLeave={hide}
      onFocus={show}
      onBlur={hide}
    >
      {children}
      {coords && typeof document !== "undefined" && createPortal(
        <span
          className="tooltip-bubble tooltip-fixed"
          data-side={side}
          role="tooltip"
          style={{
            top: coords.top,
            left: coords.left,
            transform: coords.transform,
            opacity: visible ? 1 : 0,
            visibility: visible ? "visible" : "hidden",
          }}
        >
          {label}
        </span>,
        document.body,
      )}
    </span>
  );
}
