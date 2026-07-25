"use client";

// デコレーションごとのワンポイントアイコン(リング演出だと崩れて見えるため、
// 控えめなグロー + 角に添えるバッジ演出に変更)
const DECORATION_ICON: Record<string, string> = {
  aurora: "✨",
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
      {src ? (
        <img src={src} className="w-full h-full object-cover" alt="" />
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

  const badgeSize = Math.max(13, Math.round(size * 0.34));

  return (
    <div className="relative inline-flex shrink-0" style={{ width: size, height: size }}>
      <span aria-hidden className={`avatar-deco-glow avatar-deco-${decoration}`} />
      {core}
      <span
        aria-hidden
        className={`avatar-deco-badge avatar-deco-${decoration}`}
        style={{ width: badgeSize, height: badgeSize, fontSize: Math.round(badgeSize * 0.62) }}
      >
        {DECORATION_ICON[decoration]}
      </span>
    </div>
  );
}
