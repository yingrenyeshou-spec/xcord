"use client";
// FighterGame.tsx から切り出し (G-01 2026-12-15): 練習設定UI
// (ダメージ細粒度入力 + 練習設定セクション)。挙動・見た目は切り出し前と同一。
import { useEffect, useRef, useState } from "react";
import type { TrainingCpuBehavior } from "@/lib/fighterEngine";

// S-2911-NEW222: ダメージ細粒度入力 (本家: 0〜999 を直接設定)。
// プリセット列＋スライダー (1刻み)＋数値入力を併設し、同じ state を共有する。
// 数値入力は入力途中の空文字・途中値を許容し、確定時 (blur／Enter) に
// 0〜999 へ丸める (即丸めだと「87」と打つ途中の「8」で飛ぶため)。
// 選択画面とポーズメニュー (NEW220) で共用するためトップレベルに置く
// (コンポーネント内定義だと再レンダーで再マウントされ入力フォーカスが飛ぶ)。
function TrainingDamageInput({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  const [text, setText] = useState(String(value));
  const focusedRef = useRef(false);
  useEffect(() => { if (!focusedRef.current) setText(String(value)); }, [value]);
  const commit = () => {
    const n = parseInt(text, 10);
    const v = Number.isFinite(n) ? Math.max(0, Math.min(999, n)) : value;
    setText(String(v));
    if (v !== value) onChange(v);
  };
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {[0, 50, 100, 150, 300].map((d) => (
        <button key={d} type="button" aria-pressed={value === d} onClick={() => onChange(d)} className={`px-2.5 py-1 rounded-full font-bold ${value === d ? "bg-white text-slate-900 ring-2 ring-amber-300" : "bg-white/10 text-white"}`}>{d}%</button>
      ))}
      <input
        type="range"
        min={0}
        max={999}
        step={1}
        value={value}
        onChange={(e) => onChange(parseInt(e.target.value, 10))}
        className="h-6 w-36 accent-amber-300"
        aria-label={`${label}（スライダー）`}
      />
      <span className="flex items-center gap-0.5">
        <input
          type="number"
          min={0}
          max={999}
          step={1}
          value={text}
          onFocus={() => { focusedRef.current = true; }}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => { focusedRef.current = false; commit(); }}
          onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
          className="w-20 rounded-full border border-white/25 bg-white/10 px-2.5 py-1 text-sm font-bold text-white outline-none"
          aria-label={`${label}（数値入力）`}
        />
        <span className="text-sm font-bold text-white">%</span>
      </span>
    </span>
  );
}

// S-2911-NEW220/221/222: 練習設定セクション (選択画面とポーズメニューで共用)。
// 行動・レベル・速度・グリッドは state＋ref 経由で即時反映、ダメージ系の
// 反映経路 (match state への書き戻し＋変更時適用) は呼び出し側の
// onDamage / onP1Damage / onFixed が担う。
export function TrainingSettingsSection(props: {
  behavior: TrainingCpuBehavior; onBehavior: (b: TrainingCpuBehavior) => void;
  cpuLevel: number; onCpuLevel: (n: number) => void;
  damage: number; onDamage: (v: number) => void;
  p1Damage: number; onP1Damage: (v: number) => void;
  fixed: boolean; onFixed: (v: boolean) => void;
  speed: number; onSpeed: (v: number) => void;
  showGrid: boolean; onShowGrid: (v: boolean) => void;
  // S-2911-NEW310/311/312: CPUシャッフル・陳腐化・怒り・判定表示。
  shuffle: "none" | "some" | "lots"; onShuffle: (v: "none" | "some" | "lots") => void;
  staleOn: boolean; onStaleOn: (v: boolean) => void;
  rageOn: boolean; onRageOn: (v: boolean) => void;
  showHitbox: boolean; onShowHitbox: (v: boolean) => void;
}) {
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-sm font-bold text-white">ダミーの行動</span>
        {(["stand", "walk", "jump", "evade", "attack", "neutralSpecial", "sideSmash", "human"] as TrainingCpuBehavior[]).map((b) => (
          <button key={b} type="button" aria-pressed={props.behavior === b} onClick={() => props.onBehavior(b)} className={`px-2.5 py-1 rounded-full font-bold ${props.behavior === b ? "bg-white text-slate-900 ring-2 ring-amber-300" : "bg-white/10 text-white"}`}>
            {b === "stand" ? "止まる" : b === "walk" ? "歩く" : b === "jump" ? "ジャンプ" : b === "evade" ? "避ける" : b === "neutralSpecial" ? "必殺ワザ" : b === "sideSmash" ? "横スマッシュ" : b === "human" ? "操作" : "攻撃する"}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-sm font-bold text-white">ダミーのレベル (攻撃する のとき)</span>
        {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => (
          <button key={n} type="button" aria-pressed={props.cpuLevel === n} onClick={() => props.onCpuLevel(n)} className={`px-2.5 py-1 rounded-full font-bold ${props.cpuLevel === n ? "bg-white text-slate-900 ring-2 ring-amber-300" : "bg-white/10 text-white"}`}>Lv.{n}</button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-sm font-bold text-white">ダミーのダメージ</span>
        <TrainingDamageInput label="ダミーのダメージ" value={props.damage} onChange={props.onDamage} />
        <button type="button" aria-pressed={props.fixed} onClick={() => props.onFixed(!props.fixed)} className={`px-2.5 py-1 rounded-full font-bold ${props.fixed ? "bg-white text-slate-900 ring-2 ring-amber-300" : "bg-white/10 text-white"}`}>固定 {props.fixed ? "ON" : "OFF"}</button>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-sm font-bold text-white">自分のダメージ</span>
        <TrainingDamageInput label="自分のダメージ" value={props.p1Damage} onChange={props.onP1Damage} />
        <span className="text-sm leading-relaxed text-white/90">開始時と復活時にこの%に戻ります（0%のときはハンデの値を残します）。</span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-sm font-bold text-white">速度</span>
        {/* S-2911-NEW279: 本家の 2/3倍を追加 (2倍は出典割れのため残す)。 */}
        {[0.25, 0.5, 2 / 3, 1, 1.5, 2].map((v) => (
          <button key={v} type="button" aria-pressed={props.speed === v} onClick={() => props.onSpeed(v)} className={`px-2.5 py-1 rounded-full font-bold ${props.speed === v ? "bg-white text-slate-900 ring-2 ring-amber-300" : "bg-white/10 text-white"}`}>{v === 2 / 3 ? "2/3倍" : `${v}倍`}</button>
        ))}
        <button type="button" aria-pressed={props.showGrid} onClick={() => props.onShowGrid(!props.showGrid)} className={`px-2.5 py-1 rounded-full font-bold ${props.showGrid ? "bg-white text-slate-900 ring-2 ring-amber-300" : "bg-white/10 text-white"}`}>グリッド {props.showGrid ? "ON" : "OFF"}</button>
        <button type="button" aria-pressed={props.showHitbox} onClick={() => props.onShowHitbox(!props.showHitbox)} className={`px-2.5 py-1 rounded-full font-bold ${props.showHitbox ? "bg-white text-slate-900 ring-2 ring-amber-300" : "bg-white/10 text-white"}`}>判定表示 {props.showHitbox ? "ON" : "OFF"}</button>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-sm font-bold text-white">CPUシャッフル</span>
        {([["none", "なし"], ["some", "少し"], ["lots", "たくさん"]] as const).map(([v, label]) => (
          <button key={v} type="button" aria-pressed={props.shuffle === v} onClick={() => props.onShuffle(v)} className={`px-2.5 py-1 rounded-full font-bold ${props.shuffle === v ? "bg-white text-slate-900 ring-2 ring-amber-300" : "bg-white/10 text-white"}`}>{label}</button>
        ))}
        <span className="text-sm font-bold text-white">陳腐化</span>
        <button type="button" aria-pressed={props.staleOn} onClick={() => props.onStaleOn(!props.staleOn)} className={`px-2.5 py-1 rounded-full font-bold ${props.staleOn ? "bg-white text-slate-900 ring-2 ring-amber-300" : "bg-white/10 text-white"}`}>{props.staleOn ? "ON" : "OFF"}</button>
        <span className="text-sm font-bold text-white">怒り</span>
        <button type="button" aria-pressed={props.rageOn} onClick={() => props.onRageOn(!props.rageOn)} className={`px-2.5 py-1 rounded-full font-bold ${props.rageOn ? "bg-white text-slate-900 ring-2 ring-amber-300" : "bg-white/10 text-white"}`}>{props.rageOn ? "ON" : "OFF"}</button>
      </div>
    </div>
  );
}
