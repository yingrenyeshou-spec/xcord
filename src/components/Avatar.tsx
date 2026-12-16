"use client";

import { optimizedAvatarUrl, isAllowedPostImageUrl } from "@/lib/imagekitUrl";

// デコレーションごとのワンポイントアイコン(Discord Nitro風のリング+小バッジ演出)
const DECORATION_ICON: Record<string, string> = {
  aurora: "✦",
  inferno: "🔥",
  bloom: "🌸",
  circuit: "⚡",
  frost: "❄️",
};

export default function Avatar({
  src,
  name,
  size = 36,
  className = "",
  decoration = null,
  roleColor = null,
}: {
  src?: string | null;
  name?: string | null;
  size?: number;
  className?: string;
  // Nitro風のアバターデコレーション(プリセットID)。未指定/nullなら従来通り装飾なし
  decoration?: string | null;
  // Aurora Design System: Ambient Role Tint。ロールカラー(CSS色文字列)を
  // アバター周辺にごく薄く滲ませる。未指定なら従来通り何も描画されない。
  roleColor?: string | null;
}) {
  const core = (
    <div
      className={`rounded-full accent-bg flex items-center justify-center text-white font-bold shrink-0 overflow-hidden relative z-[1] ${className}`}
      style={{ width: size, height: size, fontSize: Math.max(10, size * 0.4) }}
    >
      {/* B1 (2026-11-21 01:41 #8): 書き込み時修正より前に保存された任意ホストの
          avatarUrl が今も描画されるため、描画時に allowlist で弾き、許可外は
          イニシャル表示にする (投稿画像の描画時フィルタと同じ)。 */}
      {src && isAllowedPostImageUrl(src, { requireImageExtension: true }) ? (
        <img loading="lazy" src={optimizedAvatarUrl(src, size)} className="w-full h-full object-cover" alt="" />
      ) : (
        name?.[0]?.toUpperCase() || "?"
      )}
    </div>
  );

  const tint = roleColor ? (
    <span
      aria-hidden
      className="msg-role-tint absolute inset-[-6px] rounded-full pointer-events-none"
      style={{ ["--role-color" as any]: roleColor }}
    />
  ) : null;

  if (!decoration) {
    if (!tint) return core;
    return (
      <div className="relative inline-flex shrink-0" style={{ width: size, height: size }}>
        {tint}
        {core}
      </div>
    );
  }

  const badgeSize = Math.max(12, Math.round(size * 0.32));
  // リングのサイズ = アバター + リング幅(3px×2) + 隙間(2px×2)
  const ringSize = size + 10;

  return (
    <div className="relative inline-flex shrink-0 items-center justify-center"
         style={{ width: ringSize, height: ringSize }}>
      {/* 薄いグロー(低opacity・小さめ) */}
      <span aria-hidden className={`avatar-deco-glow avatar-deco-${decoration}`} />
      {/* Discord Nitro風の薄いリング */}
      <span aria-hidden className={`avatar-deco-ring avatar-deco-${decoration}`}
            style={{ width: ringSize, height: ringSize }} />
      {core}
      {/* 右下の小バッジ */}
      <span
        aria-hidden
        className={`avatar-deco-badge avatar-deco-${decoration}`}
        style={{ width: badgeSize, height: badgeSize, fontSize: Math.round(badgeSize * 0.65) }}
      >
        {DECORATION_ICON[decoration]}
      </span>
    </div>
  );
}
