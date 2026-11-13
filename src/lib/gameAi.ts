// ミニゲーム共通の CPU 思考ルーチン (難易度付き)。UI から独立した純粋関数だけを置く。
// - easy   : ほぼランダム (たまに即勝ちだけ拾う)
// - normal : 勝てる手 > 相手の勝ちを防ぐ手 > ランダム (従来の挙動)
// - hard   : 探索 (三目並べは完全読み、四目並べ/リバーシは深さ制限つき α-β 探索)
// どれも 1 手あたり数十 ms 以内に収まるよう深さを抑えてあり、UI スレッドを止めない。

export type CpuLevel = "easy" | "normal" | "hard";

export const CPU_LEVELS: { id: CpuLevel; label: string }[] = [
  { id: "easy", label: "よわい" },
  { id: "normal", label: "ふつう" },
  { id: "hard", label: "つよい" },
];

function randomOf<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

// ======================= 三目並べ =======================

export type TttMark = "○" | "×";
export type TttCell = TttMark | null;

const TTT_LINES: number[][] = [
  [0, 1, 2], [3, 4, 5], [6, 7, 8],
  [0, 3, 6], [1, 4, 7], [2, 5, 8],
  [0, 4, 8], [2, 4, 6],
];

function tttWinner(board: TttCell[]): TttMark | "draw" | null {
  for (const [a, b, c] of TTT_LINES) {
    if (board[a] && board[a] === board[b] && board[a] === board[c]) return board[a] as TttMark;
  }
  return board.every(Boolean) ? "draw" : null;
}

function tttMinimax(board: TttCell[], turn: TttMark, cpu: TttMark, human: TttMark, depth: number): number {
  const w = tttWinner(board);
  if (w === cpu) return 10 - depth;
  if (w === human) return depth - 10;
  if (w === "draw") return 0;
  const next: TttMark = turn === cpu ? human : cpu;
  let best = turn === cpu ? -Infinity : Infinity;
  for (let i = 0; i < 9; i++) {
    if (board[i]) continue;
    board[i] = turn;
    const score = tttMinimax(board, next, cpu, human, depth + 1);
    board[i] = null;
    best = turn === cpu ? Math.max(best, score) : Math.min(best, score);
  }
  return best;
}

export function pickTicTacToeMove(board: TttCell[], cpu: TttMark, human: TttMark, level: CpuLevel): number {
  const empty = board.map((c, i) => (c === null ? i : -1)).filter((i) => i >= 0);
  if (empty.length === 0) return -1;
  const winning = (mark: TttMark) =>
    empty.find((i) => {
      const next = [...board];
      next[i] = mark;
      return tttWinner(next) === mark;
    });
  if (level === "easy") {
    // 即勝ちだけは 35% の確率で拾う。あとはランダム。
    const w = winning(cpu);
    if (w !== undefined && Math.random() < 0.35) return w;
    return randomOf(empty);
  }
  if (level === "normal") {
    const w = winning(cpu);
    if (w !== undefined) return w;
    const b = winning(human);
    if (b !== undefined) return b;
    return randomOf(empty);
  }
  // hard: 完全読み。同点の最善手が複数あるときはランダムに選んで単調さを避ける。
  let bestScore = -Infinity;
  let bestMoves: number[] = [];
  for (const i of empty) {
    const next = [...board];
    next[i] = cpu;
    const score = tttMinimax(next, human, cpu, human, 1);
    if (score > bestScore) {
      bestScore = score;
      bestMoves = [i];
    } else if (score === bestScore) {
      bestMoves.push(i);
    }
  }
  return randomOf(bestMoves);
}

// ======================= 四目並べ =======================

export const C4_COLS = 7;
export const C4_ROWS = 6;
export type C4Cell = 0 | 1 | 2;

function c4Idx(r: number, c: number) {
  return r * C4_COLS + c;
}

function c4LowestEmpty(board: C4Cell[], col: number): number {
  for (let r = C4_ROWS - 1; r >= 0; r--) if (board[c4Idx(r, col)] === 0) return r;
  return -1;
}

/** (r,c) に置いた直後、その石を含む 4 連があるか。 */
function c4WinsAt(board: C4Cell[], r: number, c: number): boolean {
  const p = board[c4Idx(r, c)];
  if (p === 0) return false;
  for (const [dr, dc] of [[0, 1], [1, 0], [1, 1], [1, -1]] as const) {
    let n = 1;
    for (let k = 1; k < 4; k++) {
      const nr = r + dr * k, nc = c + dc * k;
      if (nr < 0 || nr >= C4_ROWS || nc < 0 || nc >= C4_COLS || board[c4Idx(nr, nc)] !== p) break;
      n++;
    }
    for (let k = 1; k < 4; k++) {
      const nr = r - dr * k, nc = c - dc * k;
      if (nr < 0 || nr >= C4_ROWS || nc < 0 || nc >= C4_COLS || board[c4Idx(nr, nc)] !== p) break;
      n++;
    }
    if (n >= 4) return true;
  }
  return false;
}

/** 4 マスの窓の評価。自分の石が多く相手がいない窓ほど高得点。 */
function c4WindowScore(window: C4Cell[], me: C4Cell): number {
  const opp: C4Cell = me === 1 ? 2 : 1;
  let mine = 0, theirs = 0, empty = 0;
  for (const v of window) {
    if (v === me) mine++;
    else if (v === opp) theirs++;
    else empty++;
  }
  if (mine === 4) return 1000;
  if (mine === 3 && empty === 1) return 6;
  if (mine === 2 && empty === 2) return 2;
  if (theirs === 3 && empty === 1) return -8; // 相手のリーチは重く見る
  if (theirs === 2 && empty === 2) return -2;
  return 0;
}

function c4Evaluate(board: C4Cell[], me: C4Cell): number {
  let score = 0;
  // 中央列を重視
  for (let r = 0; r < C4_ROWS; r++) if (board[c4Idx(r, 3)] === me) score += 3;
  for (let r = 0; r < C4_ROWS; r++) {
    for (let c = 0; c < C4_COLS; c++) {
      if (c + 3 < C4_COLS) score += c4WindowScore([0, 1, 2, 3].map((k) => board[c4Idx(r, c + k)]), me);
      if (r + 3 < C4_ROWS) score += c4WindowScore([0, 1, 2, 3].map((k) => board[c4Idx(r + k, c)]), me);
      if (r + 3 < C4_ROWS && c + 3 < C4_COLS) score += c4WindowScore([0, 1, 2, 3].map((k) => board[c4Idx(r + k, c + k)]), me);
      if (r + 3 < C4_ROWS && c - 3 >= 0) score += c4WindowScore([0, 1, 2, 3].map((k) => board[c4Idx(r + k, c - k)]), me);
    }
  }
  return score;
}

const C4_ORDER = [3, 2, 4, 1, 5, 0, 6]; // 中央から探索すると枝刈りが効く

function c4Negamax(board: C4Cell[], turn: C4Cell, me: C4Cell, depth: number, alpha: number, beta: number, lastR: number, lastC: number): number {
  // 直前の手で決着していたら、手番側 (= 負け側) から見た大きな負け点を返す。
  // depth が大きいほど (= 早く勝つほど) 負け点が大きくなり、早い勝ちを優先できる。
  if (lastR >= 0 && c4WinsAt(board, lastR, lastC)) return -(100000 + depth);
  const moves = C4_ORDER.filter((c) => board[c4Idx(0, c)] === 0);
  if (moves.length === 0) return 0;
  if (depth === 0) return turn === me ? c4Evaluate(board, me) : -c4Evaluate(board, me);
  const next: C4Cell = turn === 1 ? 2 : 1;
  let best = -Infinity;
  for (const c of moves) {
    const r = c4LowestEmpty(board, c);
    board[c4Idx(r, c)] = turn;
    const score = -c4Negamax(board, next, me, depth - 1, -beta, -alpha, r, c);
    board[c4Idx(r, c)] = 0;
    if (score > best) best = score;
    if (best > alpha) alpha = best;
    if (alpha >= beta) break;
  }
  return best;
}

/** CPU (cpu 番号) の列を選ぶ。置ける列が無ければ -1。 */
export function pickConnectFourColumn(board: C4Cell[], cpu: C4Cell, level: CpuLevel): number {
  const human: C4Cell = cpu === 1 ? 2 : 1;
  const open: number[] = [];
  for (let c = 0; c < C4_COLS; c++) if (c4LowestEmpty(board, c) >= 0) open.push(c);
  if (open.length === 0) return -1;

  const winsIf = (col: number, player: C4Cell) => {
    const r = c4LowestEmpty(board, col);
    if (r < 0) return false;
    board[c4Idx(r, col)] = player;
    const ok = c4WinsAt(board, r, col);
    board[c4Idx(r, col)] = 0;
    return ok;
  };

  if (level === "easy") {
    const w = open.find((c) => winsIf(c, cpu));
    if (w !== undefined && Math.random() < 0.4) return w;
    return randomOf(open);
  }
  if (level === "normal") {
    const w = open.find((c) => winsIf(c, cpu));
    if (w !== undefined) return w;
    const b = open.find((c) => winsIf(c, human));
    if (b !== undefined) return b;
    return randomOf(open);
  }
  // hard: 深さ 6 の α-β 探索 (盤面が埋まってきたら自然に浅くなる)
  const work = board.slice() as C4Cell[];
  let bestScore = -Infinity;
  let bestCols: number[] = [];
  for (const c of C4_ORDER) {
    if (!open.includes(c)) continue;
    const r = c4LowestEmpty(work, c);
    work[c4Idx(r, c)] = cpu;
    const score = -c4Negamax(work, human, cpu, 5, -Infinity, Infinity, r, c);
    work[c4Idx(r, c)] = 0;
    if (score > bestScore) {
      bestScore = score;
      bestCols = [c];
    } else if (score === bestScore) {
      bestCols.push(c);
    }
  }
  return bestCols.length ? randomOf(bestCols) : randomOf(open);
}

// ======================= リバーシ =======================

export type RvDisc = 0 | 1 | 2;
export type RvBoard = RvDisc[][];

const RV_DIRS: ReadonlyArray<readonly [number, number]> = [
  [-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1],
];

// 角が最重要、角の隣 (X/C 打ち) は悪手、という定番の位置評価。
const RV_WEIGHTS: number[][] = [
  [100, -20, 10, 5, 5, 10, -20, 100],
  [-20, -50, -2, -2, -2, -2, -50, -20],
  [10, -2, 1, 1, 1, 1, -2, 10],
  [5, -2, 1, 0, 0, 1, -2, 5],
  [5, -2, 1, 0, 0, 1, -2, 5],
  [10, -2, 1, 1, 1, 1, -2, 10],
  [-20, -50, -2, -2, -2, -2, -50, -20],
  [100, -20, 10, 5, 5, 10, -20, 100],
];

function rvFlips(board: RvBoard, r: number, c: number, player: 1 | 2): Array<[number, number]> {
  if (board[r][c] !== 0) return [];
  const opp = player === 1 ? 2 : 1;
  const out: Array<[number, number]> = [];
  for (const [dr, dc] of RV_DIRS) {
    const line: Array<[number, number]> = [];
    let nr = r + dr, nc = c + dc;
    while (nr >= 0 && nr < 8 && nc >= 0 && nc < 8 && board[nr][nc] === opp) {
      line.push([nr, nc]);
      nr += dr;
      nc += dc;
    }
    if (line.length > 0 && nr >= 0 && nr < 8 && nc >= 0 && nc < 8 && board[nr][nc] === player) out.push(...line);
  }
  return out;
}

function rvMoves(board: RvBoard, player: 1 | 2): Array<{ r: number; c: number; flips: Array<[number, number]> }> {
  const out: Array<{ r: number; c: number; flips: Array<[number, number]> }> = [];
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const flips = rvFlips(board, r, c, player);
      if (flips.length > 0) out.push({ r, c, flips });
    }
  }
  return out;
}

function rvApply(board: RvBoard, m: { r: number; c: number; flips: Array<[number, number]> }, player: 1 | 2): RvBoard {
  const next = board.map((row) => row.slice()) as RvBoard;
  next[m.r][m.c] = player;
  for (const [fr, fc] of m.flips) next[fr][fc] = player;
  return next;
}

function rvEvaluate(board: RvBoard, me: 1 | 2): number {
  const opp = me === 1 ? 2 : 1;
  let pos = 0;
  let discs = 0;
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      if (board[r][c] === me) {
        pos += RV_WEIGHTS[r][c];
        discs++;
      } else if (board[r][c] === opp) {
        pos -= RV_WEIGHTS[r][c];
        discs--;
      }
    }
  }
  const mobility = rvMoves(board, me).length - rvMoves(board, opp).length;
  const empties = board.flat().filter((v) => v === 0).length;
  // 終盤は石の数、序中盤は位置と着手可能数を重視する
  return empties <= 10 ? discs * 10 + mobility * 2 : pos + mobility * 6;
}

function rvSearch(board: RvBoard, turn: 1 | 2, me: 1 | 2, depth: number, alpha: number, beta: number): number {
  const opp = turn === 1 ? 2 : 1;
  const moves = rvMoves(board, turn);
  if (depth === 0) return rvEvaluate(board, me);
  if (moves.length === 0) {
    if (rvMoves(board, opp).length === 0) {
      const mine = board.flat().filter((v) => v === me).length;
      const theirs = board.flat().filter((v) => v === (me === 1 ? 2 : 1)).length;
      return (mine - theirs) * 1000;
    }
    return rvSearch(board, opp, me, depth - 1, alpha, beta); // パス
  }
  const maximizing = turn === me;
  let best = maximizing ? -Infinity : Infinity;
  for (const m of moves) {
    const score = rvSearch(rvApply(board, m, turn), opp, me, depth - 1, alpha, beta);
    if (maximizing) {
      best = Math.max(best, score);
      alpha = Math.max(alpha, best);
    } else {
      best = Math.min(best, score);
      beta = Math.min(beta, best);
    }
    if (alpha >= beta) break;
  }
  return best;
}

/** CPU の手を [row, col] で返す。置ける場所が無ければ null。 */
export function pickReversiMove(board: RvBoard, cpu: 1 | 2, level: CpuLevel): [number, number] | null {
  const moves = rvMoves(board, cpu);
  if (moves.length === 0) return null;
  if (level === "easy") {
    // ひっくり返す枚数が少ない手を好む (弱め)。ランダム性も強い。
    if (Math.random() < 0.6) {
      const m = randomOf(moves);
      return [m.r, m.c];
    }
    const sorted = [...moves].sort((a, b) => a.flips.length - b.flips.length);
    return [sorted[0].r, sorted[0].c];
  }
  if (level === "normal") {
    // 1 手読み: 位置評価が最大の手 (角を優先)。同点はランダム。
    let best = -Infinity;
    let picks: typeof moves = [];
    for (const m of moves) {
      const s = RV_WEIGHTS[m.r][m.c] + m.flips.length * 0.5 + Math.random();
      if (s > best) {
        best = s;
        picks = [m];
      } else if (s === best) picks.push(m);
    }
    const m = randomOf(picks);
    return [m.r, m.c];
  }
  // hard: 深さ 4 の α-β 探索
  const opp = cpu === 1 ? 2 : 1;
  let best = -Infinity;
  let picks: typeof moves = [];
  for (const m of moves) {
    const s = rvSearch(rvApply(board, m, cpu), opp, cpu, 3, -Infinity, Infinity) + Math.random() * 0.01;
    if (s > best) {
      best = s;
      picks = [m];
    } else if (s === best) picks.push(m);
  }
  const m = randomOf(picks);
  return [m.r, m.c];
}
