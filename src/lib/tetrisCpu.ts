// テトリスのCPU対戦用 AI。盤面だけを見て「最後にどこへ置くか」を決める
// 単純なヒューリスティック (高さ・穴・凹凸・消去数) で、エンジン本体には
// 触らない。実際の操作 (回転・移動・ハードドロップ) は呼び出し側が
// TetrisEngine の公開 API で行う。

import {
  COLS,
  SRS_SHAPES,
  TOTAL_ROWS,
  type ActivePiece,
  type CellValue,
  type TetrominoKind,
} from "./tetrisEngine";

export type CpuLevel = 1 | 2 | 3 | 4;

export interface CpuLevelConfig {
  label: string;
  desc: string;
  /** 新しいミノが出てから考え始めるまでの待ち (ms)。 */
  thinkMs: number;
  /** 回転・移動 1 手ごとの間隔 (ms)。 */
  stepMs: number;
  /** 最善手ではなく次点以下を選んでしまう確率。 */
  mistakeRate: number;
  /** ホールドを使うか。 */
  useHold: boolean;
}

export const CPU_LEVELS: Record<CpuLevel, CpuLevelConfig> = {
  1: { label: "よわい", desc: "ゆっくり、よく間違える", thinkMs: 650, stepMs: 150, mistakeRate: 0.25, useHold: false },
  2: { label: "ふつう", desc: "標準的な速さ", thinkMs: 350, stepMs: 90, mistakeRate: 0.15, useHold: false },
  3: { label: "つよい", desc: "速くてミスが少ない", thinkMs: 160, stepMs: 55, mistakeRate: 0.04, useHold: true },
  4: { label: "鬼", desc: "ほぼ最善手を高速で", thinkMs: 60, stepMs: 30, mistakeRate: 0, useHold: true },
};

export const CPU_LEVEL_KEY = "tetris:cpuLevel";

export function loadCpuLevel(): CpuLevel {
  try {
    const v = Number(localStorage.getItem(CPU_LEVEL_KEY));
    if (v === 1 || v === 2 || v === 3 || v === 4) return v;
  } catch {
    /* localStorage が使えない環境 */
  }
  return 2;
}

export function saveCpuLevel(level: CpuLevel): void {
  try {
    localStorage.setItem(CPU_LEVEL_KEY, String(level));
  } catch {
    /* 保存できなくても動作には影響しない */
  }
}

export interface CpuRecord {
  win: number;
  lose: number;
}

export function loadCpuRecord(level: CpuLevel): CpuRecord {
  try {
    const raw = localStorage.getItem(`tetris:cpuRecord:${level}`);
    if (raw) {
      const o = JSON.parse(raw) as Partial<CpuRecord>;
      return {
        win: Number.isFinite(o.win) ? Math.max(0, Math.floor(o.win as number)) : 0,
        lose: Number.isFinite(o.lose) ? Math.max(0, Math.floor(o.lose as number)) : 0,
      };
    }
  } catch {
    /* 壊れた値は無視 */
  }
  return { win: 0, lose: 0 };
}

export function saveCpuRecord(level: CpuLevel, rec: CpuRecord): void {
  try {
    localStorage.setItem(`tetris:cpuRecord:${level}`, JSON.stringify(rec));
  } catch {
    /* 保存できなくても動作には影響しない */
  }
}

export interface CpuPlan {
  rot: 0 | 1 | 2 | 3;
  x: number;
  /** 評価値 (大きいほど良い)。 */
  score: number;
}

function filled(c: CellValue): boolean {
  return c !== null;
}

function collides(
  board: CellValue[][],
  kind: TetrominoKind,
  rot: number,
  x: number,
  y: number,
): boolean {
  const cells = SRS_SHAPES[kind][rot];
  for (const [cx, cy] of cells) {
    const bx = x + cx;
    const by = y + cy;
    if (bx < 0 || bx >= COLS || by >= TOTAL_ROWS) return true;
    if (by < 0) continue;
    if (filled(board[by][bx])) return true;
  }
  return false;
}

/** 盤面の評価 (Yiyuan Lee 系の重み + テトリス消しの加点)。 */
function evaluate(board: CellValue[][], linesCleared: number): number {
  const heights = new Array<number>(COLS).fill(0);
  let holes = 0;
  for (let x = 0; x < COLS; x++) {
    let seen = false;
    for (let y = 0; y < TOTAL_ROWS; y++) {
      if (filled(board[y][x])) {
        if (!seen) {
          heights[x] = TOTAL_ROWS - y;
          seen = true;
        }
      } else if (seen) {
        holes++;
      }
    }
  }
  let agg = 0;
  let bump = 0;
  for (let x = 0; x < COLS; x++) {
    agg += heights[x];
    if (x > 0) bump += Math.abs(heights[x] - heights[x - 1]);
  }
  const maxH = Math.max(...heights);
  let score =
    -0.51 * agg + 0.76 * linesCleared - 0.36 * holes * 1.6 - 0.18 * bump;
  if (linesCleared === 4) score += 2.5;
  // 天井が近いときは高さを強く嫌う (ガベージで積み上がったときの生存優先)。
  if (maxH > 14) score -= (maxH - 14) * 1.2;
  return score;
}

/** 置いたあとの盤面 (ライン消去済み) と消去数を返す。 */
function place(
  board: CellValue[][],
  kind: TetrominoKind,
  rot: number,
  x: number,
  y: number,
): { board: CellValue[][]; cleared: number } {
  const next = board.map((r) => r.slice());
  for (const [cx, cy] of SRS_SHAPES[kind][rot]) {
    const by = y + cy;
    const bx = x + cx;
    if (by >= 0 && by < TOTAL_ROWS && bx >= 0 && bx < COLS) next[by][bx] = kind;
  }
  const kept = next.filter((row) => row.some((c) => c === null));
  const cleared = TOTAL_ROWS - kept.length;
  while (kept.length < TOTAL_ROWS) kept.unshift(Array<CellValue>(COLS).fill(null));
  return { board: kept, cleared };
}

/** あるミノの全候補 (回転 × 横位置) を評価して良い順に返す。 */
export function listPlacements(
  board: CellValue[][],
  kind: TetrominoKind,
): CpuPlan[] {
  const plans: CpuPlan[] = [];
  const seen = new Set<string>();
  for (const rot of [0, 1, 2, 3] as const) {
    for (let x = -2; x < COLS; x++) {
      if (collides(board, kind, rot, x, 0)) continue;
      let y = 0;
      while (!collides(board, kind, rot, x, y + 1)) y++;
      const { board: after, cleared } = place(board, kind, rot, x, y);
      // 同じ形になる回転 (O・S・Z・I の 180 度など) の重複を除く。
      const sig = after.map((r) => r.map((c) => (c ? "1" : "0")).join("")).join("/");
      if (seen.has(sig)) continue;
      seen.add(sig);
      plans.push({ rot, x, score: evaluate(after, cleared) });
    }
  }
  plans.sort((a, b) => b.score - a.score);
  return plans;
}

/** 次の 1 手を選ぶ。mistakeRate の確率で次点以下 (上位 3 つ) を選ぶ。 */
export function choosePlan(
  board: CellValue[][],
  active: ActivePiece,
  hold: TetrominoKind | null,
  next: TetrominoKind[],
  cfg: CpuLevelConfig,
  rand: () => number = Math.random,
): { plan: CpuPlan | null; useHold: boolean } {
  const direct = listPlacements(board, active.kind);
  let best = direct[0] ?? null;
  let useHold = false;
  if (cfg.useHold) {
    const alt = hold ?? next[0] ?? null;
    if (alt && alt !== active.kind) {
      const viaHold = listPlacements(board, alt);
      const h = viaHold[0];
      // ホールドは少なくとも少し良くなるときだけ使う (無駄打ち防止)。
      if (h && (!best || h.score > best.score + 0.8)) {
        best = h;
        useHold = true;
      }
    }
  }
  if (!best) return { plan: null, useHold: false };
  if (!useHold && cfg.mistakeRate > 0 && rand() < cfg.mistakeRate && direct.length > 1) {
    const pick = direct[Math.min(direct.length - 1, 1 + Math.floor(rand() * 2))];
    return { plan: pick, useHold: false };
  }
  return { plan: best, useHold };
}
