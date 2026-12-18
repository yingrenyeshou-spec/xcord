// テトリスのキー設定 (localStorage に保存)。
// アクションごとにキーを複数持てる (例: 回転は ↑ と X)。
// キーは KeyboardEvent.code (例: "ArrowLeft" / "KeyX" / "Space") で保持する。

export type TetrisAction =
  | "left"
  | "right"
  | "softDrop"
  | "rotateCW"
  | "rotateCCW"
  | "rotate180"
  | "hardDrop"
  | "hold"
  | "pause";

export const TETRIS_ACTION_ORDER: readonly TetrisAction[] = [
  "left",
  "right",
  "softDrop",
  "rotateCW",
  "rotateCCW",
  "rotate180",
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
  rotate180: "180°回転",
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
  // 180°回転 (2026-12-15)。既定は A (TETR.IO 系の慣習)。既存の
  // 既定キー (矢印・X・Z・Space・C・Shift・P・Esc) と競合しない。
  rotate180: ["KeyA"],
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
    // 180°回転は後から追加したアクション。保存済み設定で既定キー (A) を
    // 他のアクションに割り当てていた人のキーを奪わないよう、重なった分は
    // rotate180 側から外す (空になっても設定画面から追加できる)。
    const ownedElsewhere = new Set<string>();
    for (const a of TETRIS_ACTION_ORDER) {
      if (a === "rotate180") continue;
      for (const c of fallback[a]) ownedElsewhere.add(c);
    }
    fallback.rotate180 = fallback.rotate180.filter((c) => !ownedElsewhere.has(c));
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

// ---- ハンドリング設定 (DAS / ARR / ソフトドロップ速度、2026-12-15) ----
// 既定値は DAS 120ms / ARR 20ms / ソフトドロップ 20ms 間隔 (2026-12-18 に
// 150/33/33 から短縮)。保存済みの設定は変わらない。保存先はキー設定と同じ localStorage
// (アカウント同期はキー設定も含め現状なし。既存の仕組みに合わせる)。
// ARR 0ms = DAS が溜まった瞬間に壁まで即移動、ソフトドロップ 0ms =
// 押した瞬間に接地位置まで即落下 (どちらも明示的に 0 にした人だけ)。

export interface TetrisHandling {
  /** 長押しで自動リピートが始まるまでの遅延 (ms)。 */
  dasMs: number;
  /** 自動リピートの間隔 (ms)。0 = 壁まで即移動。 */
  arrMs: number;
  /** ソフトドロップ 1 マスごとの間隔 (ms)。0 = 接地まで即落下。 */
  softDropMs: number;
}

export const DEFAULT_TETRIS_HANDLING: TetrisHandling = {
  // 2026-12-18: 長押しの立ち上がりが遅いという声を受け 150/33/33 から短縮
  // (現行のモダンな既定値に近づけた)。保存済みの設定はそのまま使われる。
  dasMs: 120,
  arrMs: 20,
  softDropMs: 20,
};

export const TETRIS_HANDLING_RANGES: Record<
  keyof TetrisHandling,
  { min: number; max: number }
> = {
  dasMs: { min: 0, max: 300 },
  arrMs: { min: 0, max: 100 },
  softDropMs: { min: 0, max: 100 },
};

const HANDLING_STORAGE_KEY = "xcord:tetris-handling";

/** 壊れた値・範囲外を既定値と範囲内に丸める。 */
export function normalizeTetrisHandling(
  raw: Partial<Record<keyof TetrisHandling, unknown>> | null | undefined,
): TetrisHandling {
  const out = { ...DEFAULT_TETRIS_HANDLING };
  if (!raw || typeof raw !== "object") return out;
  for (const k of ["dasMs", "arrMs", "softDropMs"] as const) {
    const v = raw[k];
    if (typeof v !== "number" || !Number.isFinite(v)) continue;
    const { min, max } = TETRIS_HANDLING_RANGES[k];
    out[k] = Math.min(max, Math.max(min, Math.round(v)));
  }
  return out;
}

export function loadTetrisHandling(): TetrisHandling {
  try {
    if (typeof localStorage === "undefined") return { ...DEFAULT_TETRIS_HANDLING };
    const raw = localStorage.getItem(HANDLING_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_TETRIS_HANDLING };
    return normalizeTetrisHandling(JSON.parse(raw) as Partial<TetrisHandling>);
  } catch {
    return { ...DEFAULT_TETRIS_HANDLING };
  }
}

export function saveTetrisHandling(h: TetrisHandling): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(
      HANDLING_STORAGE_KEY,
      JSON.stringify(normalizeTetrisHandling(h)),
    );
  } catch {
    /* 保存できなくても動く */
  }
}

/**
 * 長押しリピートで「今フレームに何回分進めるか」を計算する純粋関数。
 * - 左右移動: delayMs = DAS、intervalMs = ARR。押した瞬間の 1 回は
 *   呼び出し側が済ませ、最初のリピートは since + DAS、以降 ARR 間隔。
 * - ソフトドロップ: delayMs = 0、intervalMs = softDropMs。押した瞬間の
 *   1 マスは呼び出し側が済ませ、以降は押した時刻から一定間隔で落ちる
 *   (従来の「DAS 150ms 待ってから連続落下」を廃止、2026-12-15)。
 * last は前回リピートの予定時刻 (初期値は since)。返り値の last を
 * 次回に渡すことで、フレーム落ちがあっても経過時間ぶんまとめて進む。
 * intervalMs = 0 は即時 (壁/接地まで)。steps は暴走防止に上限を付ける。
 */
export function tetrisRepeatSteps(
  nowMs: number,
  sinceMs: number,
  lastMs: number,
  delayMs: number,
  intervalMs: number,
): { steps: number; last: number } {
  const firstDue = sinceMs + Math.max(0, delayMs);
  if (nowMs < firstDue) return { steps: 0, last: lastMs };
  if (intervalMs <= 0) return { steps: 20, last: nowMs };
  const nextDue = Math.max(firstDue, lastMs + intervalMs);
  if (nowMs < nextDue) return { steps: 0, last: lastMs };
  const steps = Math.min(20, 1 + Math.floor((nowMs - nextDue) / intervalMs));
  return { steps, last: nextDue + (steps - 1) * intervalMs };
}
