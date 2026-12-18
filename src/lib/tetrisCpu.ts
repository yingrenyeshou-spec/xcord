// テトリスのCPU対戦用 AI。
//
// 考え方:
// - 盤面評価 (高さ・穴・凹凸・井戸・消去/攻撃価値) で全配置候補を採点し、
//   強い設定では次のミノ (とその次) まで読む 2〜3 手読みをする。
// - 強さは 0〜100 の連続パラメータで、速度 (PPS)・ミス率・ホールド・
//   先読み・攻撃性を連続的に変える。固定レベル (よわい〜鬼) も同じ
//   パラメータ表から引く。
// - 「おまかせ」(自動) はプレイヤーの戦闘力と直近の実績 (PPS・攻撃量・
//   勝敗・試合中の圧力差) から強さを推定し、試合間・試合中に少しずつ
//   追従する。急に止まったり露骨に自滅したりはせず、人間らしい
//   ミス率と速度の範囲で調整する。
//
// 実際の操作 (回転・移動・ハードドロップ) は呼び出し側が TetrisEngine の
// 公開 API で行う。エンジン本体には触らない。

import {
  COLS,
  SRS_SHAPES,
  TOTAL_ROWS,
  type ActivePiece,
  type CellValue,
  type TetrominoKind,
} from "./tetrisEngine";

/** 0 = おまかせ (自動調整)、1〜4 = 固定レベル。 */
export type CpuLevel = 0 | 1 | 2 | 3 | 4;
export type CpuFixedLevel = 1 | 2 | 3 | 4;

export interface CpuLevelConfig {
  label: string;
  desc: string;
  /** 新しいミノが出てから考え始めるまでの待ち (ms)。 */
  thinkMs: number;
  /** 回転・移動 1 手ごとの間隔 (ms)。 */
  stepMs: number;
  /** 最善手ではなく次点以下を選んでしまう度合い (0〜1)。 */
  mistakeRate: number;
  /** ホールドを使うか。 */
  useHold: boolean;
  /** 先読み手数 (0 = 今のミノだけ、1 = 次まで、2 = 次の次まで)。 */
  lookahead: number;
  /** 攻撃性 (0〜1)。高いほどテトリス消し・攻撃を狙い、小さい消去を温存する。 */
  aggression: number;
}

export const CPU_LEVELS: Record<CpuFixedLevel, CpuLevelConfig> = {
  1: { label: "よわい", desc: "ゆっくり、よく間違える", thinkMs: 650, stepMs: 150, mistakeRate: 0.25, useHold: false, lookahead: 0, aggression: 0.25 },
  2: { label: "ふつう", desc: "標準的な速さ", thinkMs: 350, stepMs: 90, mistakeRate: 0.15, useHold: false, lookahead: 0, aggression: 0.45 },
  3: { label: "つよい", desc: "速くてミスが少ない", thinkMs: 160, stepMs: 55, mistakeRate: 0.04, useHold: true, lookahead: 1, aggression: 0.7 },
  4: { label: "鬼", desc: "ほぼ最善手を高速で", thinkMs: 60, stepMs: 30, mistakeRate: 0, useHold: true, lookahead: 2, aggression: 0.95 },
};

export const CPU_AUTO_LABEL = "おまかせ";
export const CPU_AUTO_DESC = "あなたの強さに自動で合わせる";

export const CPU_LEVEL_KEY = "tetris:cpuLevel";

export function loadCpuLevel(): CpuLevel {
  try {
    const v = Number(localStorage.getItem(CPU_LEVEL_KEY));
    if (v === 0 || v === 1 || v === 2 || v === 3 || v === 4) return v;
  } catch {
    /* localStorage が使えない環境 */
  }
  return 0;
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

// ---- 強さ (0〜100) → 設定 ----

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/** アンカー点の間を線形補間する。 */
function interp(anchors: Array<[number, number]>, x: number): number {
  if (x <= anchors[0][0]) return anchors[0][1];
  for (let i = 1; i < anchors.length; i++) {
    if (x <= anchors[i][0]) {
      const [x0, y0] = anchors[i - 1];
      const [x1, y1] = anchors[i];
      return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
    }
  }
  return anchors[anchors.length - 1][1];
}

/**
 * 強さ 0〜100 を具体的な設定へ変換する。
 * 目安の PPS (1 ミノあたり think + 約4手×step):
 *   0 → 約0.6 / 25 → 約1.0 / 50 → 約1.6 / 75 → 約2.6 / 100 → 約4.5
 */
export function strengthToConfig(strength: number): CpuLevelConfig {
  const s = clamp(strength, 0, 100);
  return {
    label: CPU_AUTO_LABEL,
    desc: CPU_AUTO_DESC,
    thinkMs: Math.round(interp([[0, 900], [25, 520], [50, 270], [75, 130], [100, 55]], s)),
    stepMs: Math.round(interp([[0, 195], [25, 125], [50, 78], [75, 46], [100, 28]], s)),
    mistakeRate: interp([[0, 0.38], [25, 0.2], [50, 0.08], [75, 0.025], [100, 0]], s),
    useHold: s >= 38,
    lookahead: s >= 72 ? 2 : s >= 42 ? 1 : 0,
    aggression: interp([[0, 0.15], [50, 0.55], [100, 1]], s),
  };
}

/** 設定からおおよその PPS を見積もる (表示・テスト用)。 */
export function configPps(cfg: CpuLevelConfig): number {
  return 1000 / (cfg.thinkMs + 4 * cfg.stepMs);
}

// 戦闘力 ↔ 強さの対応。1500 (初期値) が強さ45あたり。
const RATING_ANCHORS: Array<[number, number]> = [
  [800, 5], [1100, 22], [1500, 45], [1900, 66], [2300, 84], [2700, 96],
];

export function strengthFromRating(rating: number): number {
  return clamp(interp(RATING_ANCHORS, rating), 2, 98);
}

export function ratingFromStrength(strength: number): number {
  const inv = RATING_ANCHORS.map(([r, s]) => [s, r] as [number, number]);
  return Math.round(interp(inv, clamp(strength, 0, 100)));
}

// ---- プレイヤーの実績から強さを推定する ----

export interface MatchSample {
  /** 置いたミノ数。 */
  pieces: number;
  /** 相手へ送った (相殺分を含む) ガベージ行数。 */
  attack: number;
  /** 試合時間 (秒)。 */
  durationSec: number;
}

export function samplePps(s: MatchSample): number {
  return s.durationSec > 0 ? s.pieces / s.durationSec : 0;
}

export function sampleApm(s: MatchSample): number {
  return s.durationSec > 0 ? (s.attack / s.durationSec) * 60 : 0;
}

/** PPS と攻撃量 (APM) からプレイヤーの強さ (0〜100) を推定する。 */
export function skillFromSample(s: MatchSample): number {
  const ppsScore = interp(
    [[0.3, 2], [0.6, 14], [0.9, 30], [1.2, 45], [1.6, 60], [2.0, 72], [2.6, 85], [3.4, 96]],
    samplePps(s),
  );
  const apmScore = interp(
    [[0, 4], [8, 20], [16, 36], [26, 52], [38, 68], [55, 82], [80, 95]],
    sampleApm(s),
  );
  return clamp(0.55 * ppsScore + 0.45 * apmScore, 2, 98);
}

// ---- 自動調整の状態 ----

export interface CpuAutoState {
  /** 現在の CPU の強さ (0〜100)。 */
  strength: number;
  matches: number;
  win: number;
  lose: number;
}

export const CPU_AUTO_KEY = "tetris:cpuAuto";
export const CPU_AUTO_DEFAULT: CpuAutoState = { strength: 40, matches: 0, win: 0, lose: 0 };

export function loadCpuAuto(): CpuAutoState {
  try {
    const raw = localStorage.getItem(CPU_AUTO_KEY);
    if (raw) {
      const o = JSON.parse(raw) as Partial<CpuAutoState>;
      if (Number.isFinite(o.strength)) {
        return {
          strength: clamp(o.strength as number, 2, 98),
          matches: Math.max(0, Math.floor(o.matches ?? 0)),
          win: Math.max(0, Math.floor(o.win ?? 0)),
          lose: Math.max(0, Math.floor(o.lose ?? 0)),
        };
      }
    }
  } catch {
    /* 壊れた値は無視 */
  }
  return { ...CPU_AUTO_DEFAULT };
}

export function saveCpuAuto(state: CpuAutoState): void {
  try {
    localStorage.setItem(CPU_AUTO_KEY, JSON.stringify(state));
  } catch {
    /* 保存できなくても動作には影響しない */
  }
}

/**
 * 試合結果で強さを更新する。
 * - 勝敗で上下させる (序盤は大きく、慣れたら小さく)。
 * - 短時間決着・攻撃量の差が大きいほど大きく動かす。
 * - プレイヤーの実測スキル (PPS/APM) へも少し寄せる。
 * 目標は CPU の勝率がだいたい半分になる強さ。
 */
export function updateAutoAfterMatch(
  state: CpuAutoState,
  playerWon: boolean,
  player: MatchSample,
  cpu: MatchSample,
): CpuAutoState {
  const k = state.matches < 5 ? 13 : state.matches < 15 ? 9 : 6;
  let margin = 1;
  if (player.durationSec > 0 && player.durationSec < 45) margin = 1.3;
  else if (player.durationSec > 180) margin = 0.7;
  const apmDiff = sampleApm(player) - sampleApm(cpu);
  margin *= clamp(1 + apmDiff / 120, 0.75, 1.35);
  let strength = state.strength + (playerWon ? 1 : -1) * k * margin;
  if (player.durationSec >= 30) {
    strength += (skillFromSample(player) - strength) * 0.18;
  }
  return {
    strength: clamp(strength, 2, 98),
    matches: state.matches + 1,
    win: state.win + (playerWon ? 1 : 0),
    lose: state.lose + (playerWon ? 0 : 1),
  };
}

export interface PressureSample {
  playerApm: number;
  cpuApm: number;
  /** 盤面の高さ (段数)。 */
  playerHeight: number;
  cpuHeight: number;
}

/**
 * 試合中に目指す強さ。プレイヤーが圧倒していれば少し強く、
 * CPU が圧倒していれば少し弱くする。試合開始時の強さから ±12 まで。
 * 呼び出し側でゆっくり近づけること (急変させない)。
 */
export function inMatchTargetStrength(base: number, p: PressureSample): number {
  const attackTerm = clamp((p.playerApm - p.cpuApm) / 30, -1, 1) * 7;
  const heightTerm = clamp((p.cpuHeight - p.playerHeight) / 10, -1, 1) * 5;
  return clamp(base + attackTerm + heightTerm, base - 12, base + 12);
}

// ---- 盤面評価と手の選択 ----

export interface CpuPlan {
  rot: 0 | 1 | 2 | 3;
  x: number;
  /** 評価値 (大きいほど良い)。 */
  score: number;
  /** この配置で消えるライン数。 */
  cleared: number;
  /** 配置後 (消去済み) の盤面。先読み用。 */
  boardAfter: CellValue[][];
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

/** 消去数 → 送れるガベージの目安 (B2B・コンボなし)。 */
const GARBAGE_BY_LINES = [0, 0, 1, 2, 4];

/**
 * 盤面の評価 (Yiyuan Lee 系の重み + 井戸・穴の深さ + 攻撃価値)。
 * aggression が高いほど攻撃 (特にテトリス消し) を評価し、盤面が低い間の
 * 小さい消去は温存のために少し嫌う。盤面が高いときは生存 (消去・低さ) 優先。
 */
export function evaluateBoard(
  board: CellValue[][],
  linesCleared: number,
  aggression = 0.55,
): number {
  const heights = new Array<number>(COLS).fill(0);
  let holes = 0;
  let coveredHoles = 0; // 穴の上に乗っているブロック数 (掘り返しにくさ)
  for (let x = 0; x < COLS; x++) {
    let seen = false;
    let above = 0;
    for (let y = 0; y < TOTAL_ROWS; y++) {
      if (filled(board[y][x])) {
        if (!seen) {
          heights[x] = TOTAL_ROWS - y;
          seen = true;
        }
        above++;
      } else if (seen) {
        holes++;
        coveredHoles += Math.min(above, 4);
      }
    }
  }
  let agg = 0;
  let bump = 0;
  let maxH = 0;
  for (let x = 0; x < COLS; x++) {
    agg += heights[x];
    if (heights[x] > maxH) maxH = heights[x];
    if (x > 0) bump += Math.abs(heights[x] - heights[x - 1]);
  }
  // 井戸: 両隣より低い列。1 本の深い井戸はテトリス消し用に少し評価し、
  // 複数の井戸や深すぎる井戸は置きにくさとして嫌う。
  let wells = 0;
  let deepestWell = 0;
  let wellPenalty = 0;
  for (let x = 0; x < COLS; x++) {
    const left = x === 0 ? TOTAL_ROWS : heights[x - 1];
    const right = x === COLS - 1 ? TOTAL_ROWS : heights[x + 1];
    const depth = Math.min(left, right) - heights[x];
    if (depth >= 2) {
      wells++;
      if (depth > deepestWell) deepestWell = depth;
      wellPenalty += depth;
    }
  }
  let score =
    -0.51 * agg
    - 0.58 * holes
    - 0.06 * coveredHoles
    - 0.18 * bump
    - 0.22 * wellPenalty;
  if (wells === 1 && deepestWell >= 3 && deepestWell <= 6) {
    score += (0.25 + 0.55 * aggression) * Math.min(deepestWell, 5) * 0.22;
  }
  // 消去と攻撃の価値。
  const garbage = GARBAGE_BY_LINES[linesCleared] ?? 0;
  score += 0.76 * linesCleared + garbage * (0.45 + 0.85 * aggression);
  if (linesCleared === 4) score += 1.6 + 1.4 * aggression;
  // 低い盤面での 1〜2 ライン消しは、攻撃的だと温存のため少し嫌う。
  if (maxH <= 8 && linesCleared >= 1 && linesCleared <= 2) {
    score -= aggression * 0.3;
  }
  // 天井が近いときは高さを強く嫌い、消去を強く評価する (生存優先)。
  if (maxH > 13) {
    score -= (maxH - 13) * 1.25;
    score += linesCleared * (maxH - 13) * 0.22;
  }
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
  aggression = 0.55,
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
      plans.push({
        rot,
        x,
        score: evaluateBoard(after, cleared, aggression),
        cleared,
        boardAfter: after,
      });
    }
  }
  plans.sort((a, b) => b.score - a.score);
  return plans;
}

/** 先読み込みで候補を採点し直す (上位候補だけ次のミノの最善を足す)。 */
function withLookahead(
  plans: CpuPlan[],
  nextKinds: TetrominoKind[],
  cfg: CpuLevelConfig,
): CpuPlan[] {
  if (cfg.lookahead <= 0 || nextKinds.length === 0 || plans.length === 0) return plans;
  const width = cfg.lookahead >= 2 ? 6 : 8;
  const scored = plans.map((plan, i) => {
    if (i >= width) {
      // 読まなかった候補は盤面評価で代用し、同じ尺度で比べる。
      const approx = evaluateBoard(plan.boardAfter, 0, cfg.aggression);
      const total = plan.score + 0.85 * approx + (cfg.lookahead >= 2 ? 0.55 * approx : 0) - 1.5;
      return { plan, total };
    }
    const nextPlans = listPlacements(plan.boardAfter, nextKinds[0], cfg.aggression);
    let total = plan.score + 0.85 * (nextPlans[0]?.score ?? -18);
    if (cfg.lookahead >= 2 && nextKinds[1] && nextPlans[0]) {
      const third = listPlacements(nextPlans[0].boardAfter, nextKinds[1], cfg.aggression);
      total += 0.55 * (third[0]?.score ?? -18);
    }
    return { plan, total };
  });
  scored.sort((a, b) => b.total - a.total);
  return scored.map(({ plan, total }) => ({ ...plan, score: total }));
}

/**
 * 次の 1 手を選ぶ。mistakeRate が高いほど、上位候補の中から
 * 評価値に応じた確率 (softmax) で次点以下も選ぶ人間らしいミスになる。
 */
export function choosePlan(
  board: CellValue[][],
  active: ActivePiece,
  hold: TetrominoKind | null,
  next: TetrominoKind[],
  cfg: CpuLevelConfig,
  rand: () => number = Math.random,
): { plan: CpuPlan | null; useHold: boolean } {
  const direct = withLookahead(listPlacements(board, active.kind, cfg.aggression), next, cfg);
  let candidates = direct;
  let useHold = false;
  if (cfg.useHold) {
    const alt = hold ?? next[0] ?? null;
    if (alt && alt !== active.kind) {
      const rest = hold ? next : next.slice(1);
      const viaHold = withLookahead(listPlacements(board, alt, cfg.aggression), rest, cfg);
      // ホールドは少なくとも少し良くなるときだけ使う (無駄打ち防止)。
      if (viaHold[0] && (!direct[0] || viaHold[0].score > direct[0].score + 0.8)) {
        candidates = viaHold;
        useHold = true;
      }
    }
  }
  const best = candidates[0] ?? null;
  if (!best) return { plan: null, useHold: false };
  const temp = cfg.mistakeRate * 2.4;
  if (temp > 0.01 && candidates.length > 1) {
    const top = candidates.slice(0, 6);
    const weights = top.map((p) => Math.exp(-(best.score - p.score) / temp));
    const sum = weights.reduce((a, b) => a + b, 0);
    let r = rand() * sum;
    for (let i = 0; i < top.length; i++) {
      r -= weights[i];
      if (r <= 0) return { plan: top[i], useHold };
    }
    return { plan: top[top.length - 1], useHold };
  }
  return { plan: best, useHold };
}

/** 盤面の高さ (一番高い列の段数)。圧力判定用。 */
export function boardHeight(board: CellValue[][]): number {
  for (let y = 0; y < TOTAL_ROWS; y++) {
    if (board[y].some((c) => c !== null)) return TOTAL_ROWS - y;
  }
  return 0;
}
