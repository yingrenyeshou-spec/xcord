"use client";

// Xの投稿入力欄でおなじみの円形の文字数インジケーター。
// 通常は静かな進捗リングのみ、残り20文字を切ると数字を表示し、
// 残りわずかでアンバー、超過でレッドに色が変わる。
export default function CharCountRing({ length, max }: { length: number; max: number }) {
  const remaining = max - length;
  const size = 22;
  const stroke = 2.2;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const ratio = Math.min(length / max, 1);
  const offset = circumference * (1 - ratio);
  const over = remaining < 0;
  const near = remaining <= 20 && !over;

  const color = over ? "#f4212e" : near ? "#ffd400" : "var(--accent)";

  if (length === 0) return null;

  return (
    <div className="relative inline-flex items-center justify-center shrink-0" style={{ width: size, height: size }} title={`${remaining}文字`}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke="var(--bg-tertiary)" strokeWidth={stroke} />
        <circle
          cx={size / 2} cy={size / 2} r={radius} fill="none"
          stroke={color} strokeWidth={stroke} strokeLinecap="round"
          strokeDasharray={circumference} strokeDashoffset={offset}
          style={{ transition: "stroke-dashoffset .15s ease, stroke .15s ease" }}
        />
      </svg>
      {remaining <= 20 && (
        <span className="absolute text-[10px] font-medium tabular-nums" style={{ color }}>
          {over ? `+${Math.abs(remaining)}` : remaining}
        </span>
      )}
    </div>
  );
}
