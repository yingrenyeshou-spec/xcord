"use client";
import type { ReactNode } from "react";

// Discord風のカスタムツールチップ。ブラウザ既定の title ではなく、
// 濃い背景＋角丸の吹き出しをホバー後に少し遅れて出す。
// title と併用すると2重に出るため、使う場所では title を外すこと。
export default function Tooltip({ label, side = "top", children, className = "" }: {
  label: string;
  side?: "top" | "bottom" | "right";
  children: ReactNode;
  className?: string;
}) {
  const pos =
    side === "right"
      ? "left-full top-1/2 -translate-y-1/2 translate-x-2"
      : side === "bottom"
        ? "left-1/2 -translate-x-1/2 top-full mt-2"
        : "left-1/2 -translate-x-1/2 bottom-full mb-2";
  return (
    <span className={`tooltip-wrap relative inline-flex ${className}`}>
      {children}
      <span className={`tooltip-bubble ${pos}`} data-side={side} role="tooltip">
        {label}
      </span>
    </span>
  );
}
