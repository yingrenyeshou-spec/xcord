"use client";
// ゲーム共通のフルスクリーン切り替えボタン（HUD の目立たない隅に置く想定）。
// 非対応環境（モバイル Safari 等）では描画しない。
// フルスクリーン中も HUD・スコア・ポーズボタンが使えるよう、
// ボタンはフルスクリーン対象ラッパーの内側に置くこと。
import type { CSSProperties } from "react";
import { Maximize, Minimize } from "lucide-react";

export interface FullscreenButtonProps {
  isFullscreen: boolean;
  isSupported: boolean;
  onToggle: () => void;
  className?: string;
  style?: CSSProperties;
}

export default function FullscreenButton({
  isFullscreen,
  isSupported,
  onToggle,
  className,
  style,
}: FullscreenButtonProps): React.JSX.Element | null {
  if (!isSupported) return null;
  const label = isFullscreen ? "フルスクリーンを終了" : "フルスクリーン";
  return (
    <button
      type="button"
      onClick={onToggle}
      title={label}
      aria-label={label}
      aria-pressed={isFullscreen}
      data-testid="fullscreen-button"
      className={className}
      style={{
        display: "grid",
        placeItems: "center",
        width: 32,
        height: 32,
        borderRadius: 8,
        border: "1px solid rgba(255,255,255,0.35)",
        background: "rgba(0,0,0,0.55)",
        color: "#fff",
        cursor: "pointer",
        flexShrink: 0,
        ...style,
      }}
    >
      {isFullscreen ? <Minimize size={16} /> : <Maximize size={16} />}
    </button>
  );
}
