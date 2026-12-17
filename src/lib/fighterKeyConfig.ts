// キーコンフィグ・Cスティック設定 (S-NEW26)。
// 1P (ソロ)・1P (2人対戦時)・2P のキー配置と、Cスティック相当の
// 4 方向キー＋モード (スマッシュ／強攻撃／必殺技／ジャンプ／シールド／つかみ) を
// localStorage に保存する。タップジャンプ・スティック感度は別設定 (ctlSettings) のため
// ここでは触らない。
export type FighterAction = "left" | "right" | "jump" | "up" | "shield" | "attack" | "special" | "grab" | "taunt" | "down";
export type KeyMap = Record<FighterAction, string>;
export type CStickMode = "smash" | "tilt" | "special" | "jump" | "shield" | "grab";
export type CStickConfig = { up: string; down: string; left: string; right: string; mode: CStickMode };
export type FighterKeyConfig = { solo: KeyMap; p1: KeyMap; p2: KeyMap; cstick: CStickConfig };

export const FIGHTER_KEY_CONFIG_KEY = "xcord:fighter:keyconfig";

export const FIGHTER_ACTIONS: { id: FighterAction; label: string }[] = [
  { id: "left", label: "左" },
  { id: "right", label: "右" },
  { id: "up", label: "上" },
  { id: "down", label: "下" },
  { id: "jump", label: "ジャンプ" },
  { id: "attack", label: "攻撃" },
  { id: "special", label: "必殺技" },
  { id: "shield", label: "シールド" },
  { id: "grab", label: "つかみ" },
  { id: "taunt", label: "アピール" },
];

export const CSTICK_MODES: { id: CStickMode; label: string; desc: string }[] = [
  { id: "smash", label: "スマッシュ", desc: "押した方向のスマッシュ攻撃" },
  { id: "tilt", label: "強攻撃", desc: "押した方向へ歩いて強攻撃" },
  { id: "special", label: "必殺技", desc: "押した方向の必殺技" },
  { id: "jump", label: "ジャンプ", desc: "ジャンプする" },
  { id: "shield", label: "シールド", desc: "押している間シールド" },
  { id: "grab", label: "つかみ", desc: "つかみを出す" },
];

// 既定値 = 従来のハードコード配置 (SOLO_KEYS / P1_KEYS / P2_KEYS と同一)。
export const DEFAULT_KEY_CONFIG: FighterKeyConfig = {
  solo: { left: "KeyA", right: "KeyD", jump: "Space", up: "KeyW", shield: "KeyL", attack: "KeyJ", special: "KeyK", grab: "KeyU", taunt: "KeyI", down: "KeyS" },
  p1: { left: "KeyA", right: "KeyD", jump: "KeyW", up: "KeyE", shield: "ShiftLeft", attack: "KeyF", special: "KeyG", grab: "KeyR", taunt: "KeyT", down: "KeyS" },
  p2: { left: "ArrowLeft", right: "ArrowRight", jump: "ArrowUp", up: "ShiftRight", shield: "Enter", attack: "Slash", special: "Period", grab: "Comma", taunt: "KeyM", down: "ArrowDown" },
  cstick: { up: "Numpad8", down: "Numpad2", left: "Numpad4", right: "Numpad6", mode: "smash" },
};

const RESERVED_CODES = new Set(["Escape", "F5", "F12"]);

function validKeyMap(v: unknown, fallback: KeyMap): KeyMap {
  if (v == null || typeof v !== "object") return { ...fallback };
  const out = { ...fallback };
  for (const a of Object.keys(fallback) as FighterAction[]) {
    const code = (v as Record<string, unknown>)[a];
    if (typeof code === "string" && code.length > 0 && !RESERVED_CODES.has(code)) out[a] = code;
  }
  return out;
}

/** S-2911-NEW313: 名前プロフィール等、保存済みキー配置の検証・正規化。 */
export function normalizeFighterKeyConfig(input: unknown): FighterKeyConfig {
  try {
    const v = (input ?? {}) as Partial<FighterKeyConfig>;
    const cstick = v.cstick && typeof v.cstick === "object" ? v.cstick : DEFAULT_KEY_CONFIG.cstick;
    const mode = CSTICK_MODES.some((m) => m.id === cstick.mode) ? cstick.mode : "smash";
    const pick = (code: unknown, fallback: string) => (typeof code === "string" && code.length > 0 && !RESERVED_CODES.has(code) ? code : fallback);
    return {
      solo: validKeyMap(v.solo, DEFAULT_KEY_CONFIG.solo),
      p1: validKeyMap(v.p1, DEFAULT_KEY_CONFIG.p1),
      p2: validKeyMap(v.p2, DEFAULT_KEY_CONFIG.p2),
      cstick: {
        up: pick(cstick.up, DEFAULT_KEY_CONFIG.cstick.up),
        down: pick(cstick.down, DEFAULT_KEY_CONFIG.cstick.down),
        left: pick(cstick.left, DEFAULT_KEY_CONFIG.cstick.left),
        right: pick(cstick.right, DEFAULT_KEY_CONFIG.cstick.right),
        mode,
      },
    };
  } catch {
    return structuredClone(DEFAULT_KEY_CONFIG);
  }
}

export function loadFighterKeyConfig(): FighterKeyConfig {
  try {
    const raw = localStorage.getItem(FIGHTER_KEY_CONFIG_KEY);
    if (!raw) return structuredClone(DEFAULT_KEY_CONFIG);
    return normalizeFighterKeyConfig(JSON.parse(raw));
  } catch {
    return structuredClone(DEFAULT_KEY_CONFIG);
  }
}

export function saveFighterKeyConfig(cfg: FighterKeyConfig): void {
  try {
    localStorage.setItem(FIGHTER_KEY_CONFIG_KEY, JSON.stringify(cfg));
  } catch {
    // 容量不足時は保存しない (既定値で動き続ける)。
  }
}

/** preventDefault 対象の全キーコード (移動・攻撃・Cスティック)。 */
export function allFighterKeyCodes(cfg: FighterKeyConfig): string[] {
  return [
    ...Object.values(cfg.solo),
    ...Object.values(cfg.p1),
    ...Object.values(cfg.p2),
    cfg.cstick.up, cfg.cstick.down, cfg.cstick.left, cfg.cstick.right,
  ];
}

/** キーコードの表示名 (KeyA → A、ArrowLeft → ← など)。 */
export function keyCodeLabel(code: string): string {
  if (code.startsWith("Key")) return code.slice(3);
  if (code.startsWith("Digit")) return code.slice(5);
  if (code.startsWith("Numpad")) return "テンキー" + code.slice(6);
  const map: Record<string, string> = {
    Space: "スペース", ShiftLeft: "左Shift", ShiftRight: "右Shift", ArrowLeft: "←", ArrowRight: "→",
    ArrowUp: "↑", ArrowDown: "↓", Enter: "Enter", Slash: "/", Period: ".", Comma: ",",
    Semicolon: ";", Quote: "'", Backslash: "\\", Minus: "-", Equal: "=",
  };
  return map[code] ?? code;
}
