// リズムゲームのレーンキー割り当て (5 レーン分)。
// 既定は D/F/G/H/J (src/lib/rhythmCharts.ts の LANE_KEYS と同じ)。
// ユーザーが選択画面で変えられ、localStorage に保存して次回も使う。
// 判定・譜面ロジックはキーを見ない (レーン番号だけ) ので、ここは
// 「押したキー → レーン番号」の変換表だけを扱う。依存なし・Node でも動く。

/** レーンキー割り当ての localStorage キー。 */
export const RHYTHM_LANE_KEYS_STORAGE_KEY = "xcord:rhythm:lanekeys";

/** 既定の割り当て (rhythmCharts.ts の LANE_KEYS と同じにすること)。 */
export const FALLBACK_LANE_KEYS: readonly string[] = ["d", "f", "g", "h", "j"];

/**
 * ゲームの操作・ブラウザで使うためレーンに割り当てられないキー
 * (e.key を小文字化したもの)。
 * - escape: ポーズ/再開 (RhythmGame.tsx)
 * - tab/enter/space: フォーカス移動・ボタン決定・画面スクロール
 *   (space はフォーカス中のボタンを誤作動させるため不可)
 * - arrows: 画面スクロール
 * - backspace/delete: ブラウザの戻る等
 */
export const RESERVED_LANE_KEYS: readonly string[] = [
  "escape",
  "tab",
  "enter",
  " ",
  "arrowup",
  "arrowdown",
  "arrowleft",
  "arrowright",
  "backspace",
  "delete",
];

export type LaneKeyError = "duplicate" | "reserved" | "invalid";

/** 押したキーの分類。ok = 割り当て可能。 */
export function classifyLaneKey(key: string): "ok" | LaneKeyError {
  const k = key.toLowerCase();
  if (RESERVED_LANE_KEYS.includes(k)) return "reserved";
  // 割り当てられるのは印字可能な 1 文字だけ (英字・数字・記号)。
  // F1・Shift・矢印キー等の名前付きキー (2 文字以上) は不可。
  if (k.length === 1) {
    const code = k.charCodeAt(0);
    if (code >= 0x21 && code <= 0x7e) return "ok";
  }
  return "invalid";
}

/** 押したキーを正規化する (小文字化)。割り当て不可なら null。 */
export function normalizeLaneKey(key: string): string | null {
  return classifyLaneKey(key) === "ok" ? key.toLowerCase() : null;
}

/** 5 レーン分の割り当てとして有効か (5 個・全部割り当て可能・重複なし)。 */
export function isValidLaneKeys(keys: readonly string[]): boolean {
  if (keys.length !== 5) return false;
  const seen = new Set<string>();
  for (const k of keys) {
    const n = normalizeLaneKey(k);
    if (n === null || seen.has(n)) return false;
    seen.add(n);
  }
  return true;
}

/** 保存された割り当てを読む。壊れていたら既定を返す。 */
export function loadRhythmLaneKeys(fallback: readonly string[] = FALLBACK_LANE_KEYS): string[] {
  try {
    if (typeof localStorage === "undefined") return [...fallback];
    const raw = localStorage.getItem(RHYTHM_LANE_KEYS_STORAGE_KEY);
    if (!raw) return [...fallback];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...fallback];
    const keys = parsed.map((v) => String(v).toLowerCase());
    return isValidLaneKeys(keys) ? keys : [...fallback];
  } catch {
    return [...fallback];
  }
}

/** 割り当てを保存する。無効な割り当てなら false を返して保存しない。 */
export function saveRhythmLaneKeys(keys: readonly string[]): boolean {
  const normalized = keys.map((k) => String(k).toLowerCase());
  if (!isValidLaneKeys(normalized)) return false;
  try {
    if (typeof localStorage === "undefined") return false;
    localStorage.setItem(RHYTHM_LANE_KEYS_STORAGE_KEY, JSON.stringify(normalized));
    return true;
  } catch {
    return false;
  }
}

/**
 * 1 レーンへの割り当てを試みる (純粋関数)。
 * 成功時は新しい割り当て + error: null、失敗時は元の割り当て + 理由を返す。
 * 同じレーンへの同じキーの再割り当ては成功扱い (重複ではない)。
 */
export function tryAssignLaneKey(
  keys: readonly string[],
  laneIndex: number,
  pressedKey: string,
): { keys: string[]; error: LaneKeyError | null } {
  const current = [...keys];
  if (laneIndex < 0 || laneIndex >= current.length) return { keys: current, error: "invalid" };
  const err = classifyLaneKey(pressedKey);
  if (err !== "ok") return { keys: current, error: err };
  const normalized = pressedKey.toLowerCase();
  const dupAt = current.findIndex((k, i) => i !== laneIndex && k.toLowerCase() === normalized);
  if (dupAt >= 0) return { keys: current, error: "duplicate" };
  current[laneIndex] = normalized;
  return { keys: current, error: null };
}

/** 割り当てを既定に戻す (保存も消す)。 */
export function resetRhythmLaneKeys(fallback: readonly string[] = FALLBACK_LANE_KEYS): string[] {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.removeItem(RHYTHM_LANE_KEYS_STORAGE_KEY);
    }
  } catch {
    /* 消せなくても既定を返す */
  }
  return [...fallback];
}

/** 表示用 (英字は大文字に、記号はそのまま)。 */
export function formatLaneKey(k: string): string {
  return k.length === 1 && k >= "a" && k <= "z" ? k.toUpperCase() : k;
}
