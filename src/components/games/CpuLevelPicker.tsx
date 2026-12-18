"use client";

import { CPU_LEVELS, type CpuLevel } from "@/lib/gameAi";

// CPU の強さ (よわい / ふつう / つよい) を選ぶ小さなセレクタ。CPU 対戦モードのときだけ表示する。
// Team B 2026-11-27: ラベル 12px・白60% → 14px・白75% (9.61:1)。
// 選択中は ✓ と白リングでひと目で分かるようにした。
export default function CpuLevelPicker({ level, onChange }: { level: CpuLevel; onChange: (l: CpuLevel) => void }) {
  return (
    <div className="mt-2 flex items-center gap-2" role="radiogroup" aria-label="CPU の強さ">
      <span className="text-sm font-bold text-white/75 shrink-0">CPUの強さ</span>
      <div className="grid grid-cols-3 gap-1.5 flex-1">
        {CPU_LEVELS.map((l) => (
          <button
            key={l.id}
            type="button"
            role="radio"
            aria-checked={level === l.id}
            onClick={() => { if (l.id !== level) onChange(l.id); }}
            className={`rounded-xl px-2 py-2 text-sm font-black transition-colors ${
              level === l.id ? "game-btn-primary ring-2 ring-white/70" : "bg-white/10 text-white/80 hover:bg-white/20"
            }`}
          >
            {level === l.id ? "✓ " : ""}
            {l.label}
          </button>
        ))}
      </div>
    </div>
  );
}
