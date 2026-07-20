"use client";

export default function Avatar({
  src,
  name,
  size = 36,
  className = "",
  decoration = null,
}: {
  src?: string | null;
  name?: string | null;
  size?: number;
  className?: string;
  // Nitro風のアバターデコレーション(プリセットID)。未指定/nullなら従来通り装飾なし
  decoration?: string | null;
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

  if (!decoration) return core;

  return (
    <div className="relative inline-flex shrink-0" style={{ width: size, height: size }}>
      <span aria-hidden className={`avatar-deco avatar-deco-${decoration}`} />
      {core}
    </div>
  );
}
