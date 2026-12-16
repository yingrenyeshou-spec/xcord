// ゲームパッド共通ヘルパー (Gamepad API。FighterGame / FighterOnline 共用)。
// standard mapping 前提。複数台ある場合は最初の1台を使う。
// キーボードだけのときは一切影響しない (パッド未接続なら常に無入力)。
// C-CTL-PAD (2026-12-07 B班): 従来 FighterGame.tsx / FighterOnline.tsx に
// インラインで重複していた読み取りをここへ集約し、右スティック (Cスティック)
// の読み取りを追加した。描画 (drawStage / drawStageBackdrop / bgHash) には触らない。
import type { CStickConfig } from "./fighterKeyConfig";
import type { FighterInput } from "./fighterEngine";

// ---- コントローラー (Gamepad API) ----
// 本家スマブラの標準レイアウト (Gamepad API standard mapping):
// A=攻撃(0)・B=必殺技(1)・X/Y=ジャンプ(2/3)・L/R=シールド(4/5)・
// ZL/ZR=つかみ(6/7)・セレクト=アピール(8)・スタート=ポーズ(9)。
// 移動は左スティック / 十字キー固定。Cスティックは右スティック (axes[2]/[3])。
export type PadAction = "attack" | "special" | "jump" | "shield" | "grab" | "taunt" | "pause";
export const PAD_ACTIONS: { id: PadAction | "move"; label: string; fixed?: string }[] = [
  { id: "attack", label: "攻撃" },
  { id: "special", label: "必殺技" },
  { id: "jump", label: "ジャンプ" },
  { id: "shield", label: "シールド" },
  { id: "grab", label: "つかみ" },
  { id: "taunt", label: "アピール" },
  { id: "pause", label: "ポーズ" },
  { id: "move", label: "移動", fixed: "左スティック / 十字キー" },
];
export const PAD_BUTTON_NAMES = ["A", "B", "X", "Y", "L", "R", "ZL", "ZR", "セレクト", "スタート", "左スティック押し込み", "右スティック押し込み", "十字上", "十字下", "十字左", "十字右", "ホーム"];
export type PadMapping = Record<PadAction, number[]>;
export const DEFAULT_PAD_MAPPING: PadMapping = {
  attack: [0],
  special: [1],
  jump: [2, 3],
  shield: [4, 5],
  grab: [6, 7],
  taunt: [8],
  pause: [9],
};
export const PAD_MAPPING_KEY = "fighterPadMapping.v1";
export function clonePadMapping(m: PadMapping): PadMapping {
  return {
    attack: [...m.attack], special: [...m.special], jump: [...m.jump],
    shield: [...m.shield], grab: [...m.grab], taunt: [...m.taunt], pause: [...m.pause],
  };
}
export function loadPadMapping(): PadMapping {
  if (typeof window === "undefined") return clonePadMapping(DEFAULT_PAD_MAPPING);
  try {
    const raw = window.localStorage.getItem(PAD_MAPPING_KEY);
    if (!raw) return clonePadMapping(DEFAULT_PAD_MAPPING);
    const p = JSON.parse(raw) as Partial<Record<PadAction, unknown>>;
    if (!p || typeof p !== "object") return clonePadMapping(DEFAULT_PAD_MAPPING);
    const out = clonePadMapping(DEFAULT_PAD_MAPPING);
    (Object.keys(DEFAULT_PAD_MAPPING) as PadAction[]).forEach((k) => {
      const v = p[k];
      if (Array.isArray(v)) {
        const nums = v.filter(
          (n): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0 && n < PAD_BUTTON_NAMES.length,
        );
        if (nums.length > 0) out[k] = nums;
      }
    });
    return out;
  } catch {
    return clonePadMapping(DEFAULT_PAD_MAPPING);
  }
}
export function savePadMapping(m: PadMapping): void {
  try { window.localStorage.setItem(PAD_MAPPING_KEY, JSON.stringify(m)); } catch { /* 保存失敗は無視 */ }
}

export function firstPad(): Gamepad | null {
  if (typeof navigator === "undefined" || !navigator.getGamepads) return null;
  const pads = navigator.getGamepads();
  for (const p of pads) if (p && p.connected) return p;
  return null;
}

// C-CTL-NEW3: ゲームパッドの振動 (Gamepad API の vibrationActuator)。
// 被弾時 (弱)・シールドブレイク時 (強) に振動させる。navigator.vibrate は
// 使わない (ゲームパッド用ではないため)。非対応の環境では何もしない。
// 実機での動作確認は未実施 (学校PC・ブラウザ依存)。
export function rumbleGamepad(strong: boolean): void {
  try {
    const pad = firstPad();
    const actuator = (pad as unknown as { vibrationActuator?: { playEffect?: (type: string, params: { duration: number; strongMagnitude: number; weakMagnitude: number }) => Promise<void> } } | null)?.vibrationActuator;
    const p = actuator?.playEffect?.("dual-rumble", { duration: strong ? 200 : 100, strongMagnitude: strong ? 1 : 0.6, weakMagnitude: strong ? 0.8 : 0.4 });
    if (p && typeof p.catch === "function") p.catch(() => { /* 振動の失敗は無視 */ });
  } catch { /* 振動非対応の環境では無視 */ }
}
export const PAD_DEADZONE = 0.4;
export type PadRead = { input: FighterInput; pause: boolean; cstickDir: number };
export function readPadInput(mapping: PadMapping): PadRead {
  const empty: FighterInput = {
    left: false, right: false, jump: false, up: false, attack: false,
    special: false, grab: false, taunt: false, down: false, shield: false,
  };
  const pad = firstPad();
  if (!pad) return { input: empty, pause: false, cstickDir: 0 };
  const pressed = (idx: number) => pad.buttons[idx]?.pressed ?? false;
  const any = (list: number[]) => list.some(pressed);
  const ax = pad.axes[0] ?? 0;
  const ay = pad.axes[1] ?? 0;
  const input: FighterInput = {
    left: ax < -PAD_DEADZONE || pressed(14),
    right: ax > PAD_DEADZONE || pressed(15),
    up: ay < -PAD_DEADZONE || pressed(12),
    down: ay > PAD_DEADZONE || pressed(13),
    // 左スティックの上下傾き (C-NEW-4): ファルコンパンチ空中版の縦ブースト量に使う。
    // 十字キー上/下はフル傾き (±1)。スティック未使用時は ay (0) だが、その場合は
    // 上下入力自体が立たないためエンジン側で読まない。
    stickY: pressed(12) ? -1 : pressed(13) ? 1 : ay,
    // 左スティックの左右傾き (DI の横成分比例用。十字キー左右は ±1)。
    stickX: pressed(14) ? -1 : pressed(15) ? 1 : ax,
    jump: any(mapping.jump),
    attack: any(mapping.attack),
    special: any(mapping.special),
    shield: any(mapping.shield),
    grab: any(mapping.grab),
    taunt: any(mapping.taunt),
  };
  return { input, pause: any(mapping.pause), cstickDir: padCStickDir(pad) };
}

// ---- Cスティック (右スティック。C-CTL-PAD 2026-12-07) ----
// dir: 0 = 押していない、1 = 右、-1 = 左、2 = 下、-2 = 上。
// キーボード版 applyCStickInput (FighterGame.tsx) と同じ符号・同じモード挙動。
export type CStickState = { dir: number; since: number; fired: boolean };

/** 右スティック (axes[2]/[3]) の方向。デッドゾーンは左スティックと同じ
 *  PAD_DEADZONE (0.4)。斜めは優勢な軸で決め、同値のときはキーボード版と
 *  同じ優先順 (上→下→左→右)。 */
export function padCStickDir(pad: Gamepad | null): number {
  if (!pad) return 0;
  const cx = pad.axes[2] ?? 0;
  const cy = pad.axes[3] ?? 0;
  if (Math.abs(cx) < PAD_DEADZONE && Math.abs(cy) < PAD_DEADZONE) return 0;
  if (Math.abs(cy) >= Math.abs(cx)) return cy < 0 ? -2 : 2;
  return cx < 0 ? -1 : 1;
}

/** Cスティックの方向＋モードに応じた入力を FighterInput に重ねる。
 *  キーボード版と同じ受付: 方向は押した瞬間の 1 ティックだけ出す
 *  (スマッシュは「はじき＋攻撃」と同じ扱い)。強攻撃は方向を 7F ほど
 *  保持してから攻撃する (歩き→強攻撃)。nowS は秒 (FighterGame は試合時刻、
 *  FighterOnline は performance.now()/1000)。 */
export function applyCStickDir(p1: FighterInput, dir: number, cs: CStickConfig, st: CStickState, nowS: number): void {
  if (dir === 0) { st.dir = 0; st.fired = false; return; }
  if (dir !== st.dir) { st.dir = dir; st.since = nowS; st.fired = false; }
  const setDir = () => {
    if (st.dir === -1) p1.left = true;
    else if (st.dir === 1) p1.right = true;
    else if (st.dir === -2) p1.up = true;
    else if (st.dir === 2) p1.down = true;
  };
  if (cs.mode === "shield") { p1.shield = true; return; }
  if (cs.mode === "jump") {
    if (!st.fired) { p1.jump = true; st.fired = true; }
    return;
  }
  if (cs.mode === "tilt") {
    setDir();
    if (!st.fired && nowS - st.since >= 7 / 60) { p1.attack = true; st.fired = true; }
    return;
  }
  // smash / special / grab: 押した瞬間の 1 ティックだけ方向＋アクションを出す。
  if (!st.fired) {
    setDir();
    if (cs.mode === "smash") p1.attack = true;
    else if (cs.mode === "special") p1.special = true;
    else if (cs.mode === "grab") p1.grab = true;
    st.fired = true;
  }
}

/** 再設定の待ち受けで使う: 今押されている最初のボタン番号。なければ -1。
 *  両ファイルの再設定ポーリング (80ms 間隔) と同じ判定。 */
export function firstPressedPadButton(pad: Gamepad | null): number {
  if (!pad) return -1;
  return pad.buttons.findIndex((b) => b?.pressed);
}

// ---- キーボード Cスティック (O-NEW92) ----
// FighterGame.tsx の applyCStickInput と同一の挙動: キー→方向の算出だけ
// ここで行い、モード別の挙動は applyCStickDir に集約する。方向の優先順は
// ローカルと同じ上→下→左→右。FighterOnline の 60Hz 入力ループから呼ぶ。
export function applyKeyboardCStickInput(p1: FighterInput, keys: Set<string>, cs: CStickConfig, st: CStickState, nowS: number): void {
  const dir = keys.has(cs.up) ? -2 : keys.has(cs.down) ? 2 : keys.has(cs.left) ? -1 : keys.has(cs.right) ? 1 : 0;
  applyCStickDir(p1, dir, cs, st, nowS);
}
