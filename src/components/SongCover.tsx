"use client";
// 曲ジャケット画像 (公式MVサムネイル)。
// cover がある曲は画像を表示し、読み込みに失敗したら自動で消えて
// 下のグラデーション＋頭文字 (従来表示) が見える。
import { useState } from "react";

/** 曲 id から決定的なジャケットのグラデーションを作る (従来の表示)。 */
export function jacketStyle(id: string): React.CSSProperties {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) % 360;
  return {
    background: `linear-gradient(135deg, hsl(${h} 70% 55%), hsl(${(h + 50) % 360} 70% 38%))`,
  };
}

/** ジャケット画像。失敗時は null を返し、下のフォールバック表示が見える。 */
export function CoverImage({ src, alt, className }: { src: string; alt: string; className?: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return <img src={src} alt={alt} loading="lazy" onError={() => setFailed(true)} className={className} />;
}
