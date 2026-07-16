"use client";

export default function Avatar({
  src,
  name,
  size = 36,
  className = "",
}: {
  src?: string | null;
  name?: string | null;
  size?: number;
  className?: string;
}) {
  return (
    <div
      className={`rounded-full accent-bg flex items-center justify-center text-white font-bold shrink-0 overflow-hidden ${className}`}
      style={{ width: size, height: size, fontSize: Math.max(10, size * 0.4) }}
    >
      {src ? (
        <img src={src} className="w-full h-full object-cover" alt="" />
      ) : (
        name?.[0]?.toUpperCase() || "?"
      )}
    </div>
  );
}
