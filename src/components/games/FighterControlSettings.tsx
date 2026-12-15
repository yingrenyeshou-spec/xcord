"use client";
// FighterGame.tsx から切り出し (G-01 2026-12-15): Cスティック入力ヘルパー、
// コントローラー設定・カスタムバランスの永続化と設定UI。挙動は切り出し前と同一。
import type { FighterInput } from "@/lib/fighterEngine";
import type { CStickConfig } from "@/lib/fighterKeyConfig";
import { applyCStickDir, type CStickState } from "@/lib/gamepad";
import { CHARACTER_LIST, type CharacterId } from "@/lib/fighterCharacters";

// Cスティック (S-NEW26): 押した方向＋モードに応じた入力を 1P の入力に重ねる。
// キー→方向の算出だけここに残し、モード別の挙動は src/lib/gamepad.ts の
// applyCStickDir に集約 (パッドの右スティックと共通)。
// dir: 0 = 押していない、1 = 右、-1 = 左、2 = 下、-2 = 上。
export function applyCStickInput(p1: FighterInput, keys: Set<string>, cs: CStickConfig, st: CStickState, nowS: number): void {
  const dir = keys.has(cs.up) ? -2 : keys.has(cs.down) ? 2 : keys.has(cs.left) ? -1 : keys.has(cs.right) ? 1 : 0;
  applyCStickDir(p1, dir, cs, st, nowS);
}

// S-CTL1: タップジャンプ・スティック感度 (本家のコントローラー設定)。既定は
// タップジャンプ ON・感度中。localStorage に保存する。
const CTL_SETTINGS_KEY = "fighterControlSettings.v1";
export type CtlSettings = { tapJump: boolean; stickSensitivity: number; abSmash: boolean; rumble: boolean };
export function loadCtlSettings(): CtlSettings {
  if (typeof window === "undefined") return { tapJump: true, stickSensitivity: 1, abSmash: false, rumble: true };
  try {
    const raw = window.localStorage.getItem(CTL_SETTINGS_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<CtlSettings>;
      return {
        tapJump: typeof p.tapJump === "boolean" ? p.tapJump : true,
        stickSensitivity: p.stickSensitivity === 0.5 || p.stickSensitivity === 1 || p.stickSensitivity === 1.5 ? p.stickSensitivity : 1,
        abSmash: typeof p.abSmash === "boolean" ? p.abSmash : false,
        rumble: typeof p.rumble === "boolean" ? p.rumble : true,
      };
    }
  } catch { /* 読み込み失敗は既定値 */ }
  return { tapJump: true, stickSensitivity: 1, abSmash: false, rumble: true };
}
export function saveCtlSettings(s: CtlSettings): void {
  try { window.localStorage.setItem(CTL_SETTINGS_KEY, JSON.stringify(s)); } catch { /* 保存失敗は無視 */ }
}

// S-2911-NEW211: カスタムバランスのキャラ別永続値 (-3〜+3)。ルールセットとは
// 独立に保存する (本家: ファイター個別の永続値。有効化トグルだけルール側)。
const CUSTOM_BALANCE_KEY = "fighter-custom-balance";
export type CustomBalanceMap = Partial<Record<CharacterId, number>>;
export function loadCustomBalance(): CustomBalanceMap {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(CUSTOM_BALANCE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: CustomBalanceMap = {};
    for (const ch of CHARACTER_LIST) {
      const v = parsed[ch.id];
      if (typeof v === "number" && Number.isFinite(v)) {
        const clamped = Math.max(-3, Math.min(3, Math.round(v)));
        if (clamped !== 0) out[ch.id] = clamped;
      }
    }
    return out;
  } catch { return {}; }
}
export function saveCustomBalance(map: CustomBalanceMap): void {
  try { window.localStorage.setItem(CUSTOM_BALANCE_KEY, JSON.stringify(map)); } catch { /* 保存失敗は無視 */ }
}
export function ControlSettingsSection({ tapJump, stickSensitivity, abSmash, rumble, onChange }: {
  tapJump: boolean; stickSensitivity: number; abSmash: boolean; rumble: boolean; onChange: (s: CtlSettings) => void;
}) {
  return (
    <div className="mt-3 rounded-2xl border border-white/20 bg-white/5 p-4 text-sm space-y-2">
      <div className="text-base font-black text-white">コントローラー設定</div>
      <label className="flex items-center gap-2 font-bold text-white">
        <input type="checkbox" className="h-5 w-5 shrink-0 accent-amber-400" checked={tapJump} onChange={(e) => onChange({ tapJump: e.target.checked, stickSensitivity, abSmash, rumble })} />
        タップジャンプ (上入力でジャンプ)
      </label>
      <label className="flex items-center gap-2 font-bold text-white">
        <input type="checkbox" className="h-5 w-5 shrink-0 accent-amber-400" checked={abSmash} onChange={(e) => onChange({ tapJump, stickSensitivity, abSmash: e.target.checked, rumble })} />
        A+Bスマッシュ (A+B同時押しでスマッシュが出る。本家は既定OFF)
      </label>
      <label className="flex items-center gap-2 font-bold text-white">
        <input type="checkbox" className="h-5 w-5 shrink-0 accent-amber-400" checked={rumble} onChange={(e) => onChange({ tapJump, stickSensitivity, abSmash, rumble: e.target.checked })} />
        振動 (ランブル。ゲームパッドが被弾時などに振動する。本家は既定ON)
      </label>
      <div className="mt-2 flex items-center gap-2">
        <span className="font-bold text-white">スティック感度</span>
        {([0.5, 1, 1.5] as const).map((v) => (
          <button key={v} type="button" aria-pressed={stickSensitivity === v} onClick={() => onChange({ tapJump, stickSensitivity: v, abSmash, rumble })}
            className={`rounded-full px-3 py-1.5 text-sm font-bold ${stickSensitivity === v ? "bg-sky-500 text-slate-900 ring-2 ring-amber-300" : "bg-white/10 text-white hover:bg-white/20"}`}>
            {v === 0.5 ? "低" : v === 1 ? "中" : "高"}
          </button>
        ))}
      </div>
      <div className="text-sm leading-relaxed text-white/90">感度はスマッシュ入力 (はじき+攻撃) の判定窓に影響します。低 5F/3F・中 6F/4F・高 7F/5F。</div>
    </div>
  );
}
