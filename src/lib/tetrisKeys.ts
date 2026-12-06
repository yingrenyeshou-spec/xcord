// テトリスのキー設定 (localStorage に保存)。
// アクションごとにキーを複数持てる (例: 回転は ↑ と X)。
// キーは KeyboardEvent.code (例: "ArrowLeft" / "KeyX" / "Space") で保持する。

export type TetrisAction =
  | "left"
  | "right"
  | "softDrop"
  | "rotateCW"
  | "rotateCCW"
  | "hardDrop"
  | "hold"
  | "pause";

export const TETRIS_ACTION_ORDER: readonly TetrisAction[] = [
  "left",
  "right",
  "softDrop",
  "rotateCW",
  "rotateCCW",
  "hardDrop",
  "hold",
  "pause",
];

export const TETRIS_ACTION_LABELS: Record<TetrisAction, string> = {
  left: "左へ移動",
  right: "右へ移動",
  softDrop: "ソフトドロップ",
  rotateCW: "回転 (時計回り)",
  rotateCCW: "回転 (反時計回り)",
  hardDrop: "ハードドロップ",
  hold: "ホールド",
  pause: "一時停止",
};

export type TetrisKeyMap = Record<TetrisAction, string[]>;

export const DEFAULT_TETRIS_KEYS: TetrisKeyMap = {
  left: ["ArrowLeft"],
  right: ["ArrowRight"],
  softDrop: ["ArrowDown"],
  rotateCW: ["ArrowUp", "KeyX"],
  rotateCCW: ["KeyZ"],
  hardDrop: ["Space"],
  hold: ["KeyC", "ShiftLeft", "ShiftRight"],
  pause: ["KeyP", "Escape"],
};

const KEYS_STORAGE_KEY = "xcord:tetris-keys";
const CODE_RE = /^[A-Za-z][A-Za-z0-9]*$/;

export function cloneTetrisKeys(map: TetrisKeyMap): TetrisKeyMap {
  const out = {} as TetrisKeyMap;
  for (const a of TETRIS_ACTION_ORDER) out[a] = [...map[a]];
  return out;
}

/** 保存されたキー設定を読み込む。壊れていたらデフォルト (足りない分だけ補完)。 */
export function loadTetrisKeys(): TetrisKeyMap {
  const fallback = cloneTetrisKeys(DEFAULT_TETRIS_KEYS);
  try {
    if (typeof localStorage === "undefined") return fallback;
    const raw = localStorage.getItem(KEYS_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return fallback;
    const rec = parsed as Record<string, unknown>;
    for (const a of TETRIS_ACTION_ORDER) {
      const v = rec[a];
      if (!Array.isArray(v)) continue;
      const codes = [...new Set(v.filter((c): c is string => typeof c === "string" && CODE_RE.test(c)))];
      if (codes.length > 0) fallback[a] = codes;
    }
    return fallback;
  } catch {
    return fallback;
  }
}

export function saveTetrisKeys(map: TetrisKeyMap): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(KEYS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    /* 保存できなくても動く */
  }
}

/** そのキーが既にどのアクションに割り当てられているか (無ければ null)。 */
export function findKeyOwner(map: TetrisKeyMap, code: string): TetrisAction | null {
  for (const a of TETRIS_ACTION_ORDER) {
    if (map[a].includes(code)) return a;
  }
  return null;
}

/** KeyboardEvent.code を人が読める表示にする。 */
export function keyLabel(code: string): string {
  const fixed: Record<string, string> = {
    ArrowLeft: "←",
    ArrowRight: "→",
    ArrowUp: "↑",
    ArrowDown: "↓",
    Space: "Space",
    Escape: "Esc",
    ShiftLeft: "左Shift",
    ShiftRight: "右Shift",
    ControlLeft: "左Ctrl",
    ControlRight: "右Ctrl",
    AltLeft: "左Alt",
    AltRight: "右Alt",
    Enter: "Enter",
    Tab: "Tab",
    Backspace: "BS",
    Delete: "Del",
    CapsLock: "Caps",
  };
  if (fixed[code]) return fixed[code];
  if (code.startsWith("Key")) return code.slice(3);
  if (code.startsWith("Digit")) return code.slice(5);
  if (code.startsWith("Numpad")) return code.slice(6);
  return code;
}
