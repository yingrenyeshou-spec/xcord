// xcord テトリス エンジン (ガイドライン準拠)。
//
// 公開 API は src/components/games/TetrisGame.tsx (UI 班) との契約。
// UI はこのファイルの TetrisEngine / TetrisSnapshot / LockEvent /
// TETRIS_COLORS / COLS / VISIBLE_ROWS / HIDDEN_ROWS / TOTAL_ROWS /
// SRS_SHAPES / SPAWN_X / SPAWN_Y のみに依存する。DAS / ARR は UI 班が担当し、エンジンには含めない。
//
// 出典:
// - Tetris Guideline (ガイドライン): 7-bag、SRS 回転、ロックディレイ、
//   重力式 time = (0.8 - ((level-1)*0.007))^(level-1) 秒/行、
//   スコア表・B2B・コンボ・T-Spin・Perfect Clear の各ルール。
// - Hard Drop Wiki "SRS" 頁: 回転状態表とウォールキック表
//   (JLSTZ 用・I 用)。同頁のキック表は +y = 上向きで書かれている
//   ため、本ファイルでは y 符号を反転して盤面座標 (+y = 下向き)
//   に直してある。
// - Hard Drop Wiki "T-Spin" 頁: 3コーナー法とミニ判定。
//
// 座標系: board は TOTAL_ROWS(22) 行 × COLS(10) 列。row 0 が最上段で
// 上 HIDDEN_ROWS(2) 行が見えないバッファ。アクティブピースの x/y は
// board と同じ座標系で、形状表の枠の左上を指す。スポーンは
// (SPAWN_X, SPAWN_Y) = (3, 0)。
// 形状表は 4x4 枠基準。JLSTZ は 3x3 の回転枠を 4x4 枠の左上に置いた
// 座標 (0..2)。I は 4x4 枠そのもの。O は 2x2 枠を 4x4 枠内の
// (1,0)-(2,1) に置く標準形 (スポーン時に盤面 x=4,5 に来る)。

export type TetrominoKind = "I" | "O" | "T" | "S" | "Z" | "J" | "L";
export type RotationState = 0 | 1 | 2 | 3;
export type CellValue = TetrominoKind | null;

export const COLS = 10;
export const VISIBLE_ROWS = 20;
export const HIDDEN_ROWS = 2;
export const TOTAL_ROWS = 22;

export const SPAWN_X = 3;
export const SPAWN_Y = 0;

export const LOCK_DELAY_MS = 500;
export const LOCK_RESET_MAX = 15;
export const NEXT_COUNT = 5;

export interface ActivePiece {
  kind: TetrominoKind;
  rot: RotationState;
  x: number;
  y: number;
}

export interface LockEvent {
  linesCleared: number;
  /** 消えた行の board 配列の行 index (0〜21)。可視行番号 (0〜19) ではない。
   * UI は HIDDEN_ROWS を引いて可視行に変換してフラッシュする。 */
  clearedRows: number[];
  tspin: "none" | "mini" | "full";
  points: number;
  combo: number;
  backToBack: boolean;
  perfectClear: boolean;
  level: number;
  score: number;
  lines: number;
}

export interface TetrisSnapshot {
  board: CellValue[][];
  active: ActivePiece | null;
  ghostY: number;
  hold: TetrominoKind | null;
  canHold: boolean;
  next: TetrominoKind[];
  score: number;
  lines: number;
  level: number;
  combo: number;
  backToBack: boolean;
  phase: "idle" | "playing" | "paused" | "over";
  lastClear: LockEvent | null;
}

export const TETRIS_COLORS: Record<TetrominoKind, string> = {
  I: "#00E0E0",
  O: "#F0C800",
  T: "#9B30FF",
  S: "#00C800",
  Z: "#F03030",
  J: "#3050F0",
  L: "#F08000",
};

// ---- SRS 形状表 ----
// SRS_SHAPES[kind][rot] = 4 個のセル座標 [x, y] (枠の左上基準)。
// rot は 0 -> 1 -> 2 -> 3 が時計回り。O は回転しない (全 rot 同形)。
export const SRS_SHAPES: Record<
  TetrominoKind,
  readonly (readonly [number, number][])[]
> = {
  I: [
    [[0, 1], [1, 1], [2, 1], [3, 1]],
    [[2, 0], [2, 1], [2, 2], [2, 3]],
    [[0, 2], [1, 2], [2, 2], [3, 2]],
    [[1, 0], [1, 1], [1, 2], [1, 3]],
  ],
  O: [
    [[1, 0], [2, 0], [1, 1], [2, 1]],
    [[1, 0], [2, 0], [1, 1], [2, 1]],
    [[1, 0], [2, 0], [1, 1], [2, 1]],
    [[1, 0], [2, 0], [1, 1], [2, 1]],
  ],
  T: [
    [[1, 0], [0, 1], [1, 1], [2, 1]],
    [[1, 0], [1, 1], [2, 1], [1, 2]],
    [[0, 1], [1, 1], [2, 1], [1, 2]],
    [[1, 0], [0, 1], [1, 1], [1, 2]],
  ],
  S: [
    [[1, 0], [2, 0], [0, 1], [1, 1]],
    [[1, 0], [1, 1], [2, 1], [2, 2]],
    [[1, 1], [2, 1], [0, 2], [1, 2]],
    [[0, 0], [0, 1], [1, 1], [1, 2]],
  ],
  Z: [
    [[0, 0], [1, 0], [1, 1], [2, 1]],
    [[2, 0], [1, 1], [2, 1], [1, 2]],
    [[0, 1], [1, 1], [1, 2], [2, 2]],
    [[1, 0], [0, 1], [1, 1], [0, 2]],
  ],
  J: [
    [[0, 0], [0, 1], [1, 1], [2, 1]],
    [[1, 0], [2, 0], [1, 1], [1, 2]],
    [[0, 1], [1, 1], [2, 1], [2, 2]],
    [[1, 0], [1, 1], [0, 2], [1, 2]],
  ],
  L: [
    [[2, 0], [0, 1], [1, 1], [2, 1]],
    [[1, 0], [1, 1], [1, 2], [2, 2]],
    [[0, 1], [1, 1], [2, 1], [0, 2]],
    [[0, 0], [1, 0], [1, 1], [1, 2]],
  ],
};

// ---- SRS ウォールキック表 ----
// KICKS[from][to] = 試すオフセット [dx, dy] の列 (盤面座標、+y = 下)。
// 5 番目 (index 4) まで試し、入るものがあればその位置で回転成功。
// Hard Drop Wiki の表 (+y = 上) から y 符号を反転してある。
// O ミノは回転しないため表はない。
export const SRS_KICKS_JLSTZ: ReadonlyArray<
  ReadonlyArray<readonly [number, number][]>
> = [
  // from 0: ->1 (R), ->2 は存在しない, ->3 (L)
  [
    [],
    [[0, 0], [-1, 0], [-1, -1], [0, 2], [-1, 2]], // 0 -> 1
    [], // 0 -> 2 (180 度回転は SRS では使わない)
    [[0, 0], [1, 0], [1, -1], [0, 2], [1, 2]], // 0 -> 3
  ],
  // from 1 (R)
  [
    [[0, 0], [1, 0], [1, 1], [0, -2], [1, -2]], // 1 -> 0
    [],
    [[0, 0], [1, 0], [1, 1], [0, -2], [1, -2]], // 1 -> 2
    [], // 1 -> 3
  ],
  // from 2
  [
    [], // 2 -> 0
    [[0, 0], [-1, 0], [-1, -1], [0, 2], [-1, 2]], // 2 -> 1
    [],
    [[0, 0], [1, 0], [1, -1], [0, 2], [1, 2]], // 2 -> 3
  ],
  // from 3 (L)
  [
    [[0, 0], [-1, 0], [-1, 1], [0, -2], [-1, -2]], // 3 -> 0
    [], // 3 -> 1
    [[0, 0], [-1, 0], [-1, 1], [0, -2], [-1, -2]], // 3 -> 2
    [],
  ],
];

export const SRS_KICKS_I: ReadonlyArray<
  ReadonlyArray<readonly [number, number][]>
> = [
  // from 0
  [
    [],
    [[0, 0], [-2, 0], [1, 0], [-2, 1], [1, -2]], // 0 -> 1
    [],
    [[0, 0], [-1, 0], [2, 0], [-1, -2], [2, 1]], // 0 -> 3
  ],
  // from 1 (R)
  [
    [[0, 0], [2, 0], [-1, 0], [2, -1], [-1, 2]], // 1 -> 0
    [],
    [[0, 0], [-1, 0], [2, 0], [-1, -2], [2, 1]], // 1 -> 2
    [],
  ],
  // from 2
  [
    [],
    [[0, 0], [1, 0], [-2, 0], [1, 2], [-2, -1]], // 2 -> 1
    [],
    [[0, 0], [2, 0], [-1, 0], [2, -1], [-1, 2]], // 2 -> 3
  ],
  // from 3 (L)
  [
    [[0, 0], [1, 0], [-2, 0], [1, 2], [-2, -1]], // 3 -> 0
    [],
    [[0, 0], [-2, 0], [1, 0], [-2, 1], [1, -2]], // 3 -> 2
    [],
  ],
];

// KICKS[from][to] で直接引く (180 度の欄は空配列)。

// ---- 決定的乱数 (mulberry32) ----
export function createSeededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ALL_KINDS: readonly TetrominoKind[] = ["I", "O", "T", "S", "Z", "J", "L"];

// ライン消去の基本点 (T-Spin でないもの)。
const LINE_POINTS: readonly number[] = [0, 100, 300, 500, 800];
// T-Spin の基本点 [ライン数][mini?full?]。mini 0ライン=400、full 0ライン=800。
// mini 1ライン=200、full 1ライン=800、full 2ライン=1200、full 3ライン=1600。
const TSPIN_POINTS: Record<string, number> = {
  "mini-0": 400,
  "full-0": 800,
  "mini-1": 200,
  "full-1": 800,
  "full-2": 1200,
  "full-3": 1600,
};
// Perfect Clear の基本点 (ライン数別)。
const PC_POINTS: readonly number[] = [0, 800, 1200, 1800, 2000];
// Perfect Clear の B2B 時 (表の値をそのまま使う)。
const PC_B2B_POINTS: Record<string, number> = {
  "none-4": 3200, // B2B Tetris の PC
  "full-1": 1600, // B2B T-Spin Single の PC
  "full-2": 2400, // B2B T-Spin Double の PC
  "full-3": 3500, // B2B T-Spin Triple の PC
};

export class TetrisEngine {
  private board: CellValue[][];
  private active: ActivePiece | null = null;
  private queue: TetrominoKind[] = [];
  private rng: () => number;
  private holdKind: TetrominoKind | null = null;
  private canHoldFlag = true;
  private score = 0;
  private lines = 0;
  private combo = 0; // 連続消去回数 (0 開始。消去時に 50*combo を加算してから +1)
  private backToBack = false;
  private phase: TetrisSnapshot["phase"] = "idle";
  private lastClear: LockEvent | null = null;
  // ロック直前の回転情報 (T-Spin 判定用)。
  private lastRotate = false;
  private lastKickIndex = -1;
  // 重力・ロックディレイ用タイマ (tick(nowMs) の時刻基準)。
  private fallAt: number | null = null;
  private lockSince: number | null = null;
  private lockResets = 0;
  private lastNow = 0;

  constructor(seed?: number) {
    const s =
      seed === undefined
        ? (Math.random() * 2147483646 + 1) | 0
        : seed;
    this.rng = createSeededRng(s);
    this.board = TetrisEngine.emptyBoard();
  }

  static emptyBoard(): CellValue[][] {
    return Array.from({ length: TOTAL_ROWS }, () =>
      Array<CellValue>(COLS).fill(null),
    );
  }

  /** ガイドライン重力: time = (0.8 - ((level-1)*0.007))^(level-1) 秒/行。 */
  static gravityMs(level: number): number {
    const lv = Math.max(1, Math.floor(level));
    const seconds = Math.pow(0.8 - (lv - 1) * 0.007, lv - 1);
    return seconds * 1000;
  }

  get level(): number {
    return Math.floor(this.lines / 10) + 1;
  }

  start(): void {
    this.board = TetrisEngine.emptyBoard();
    this.queue = [];
    this.holdKind = null;
    this.canHoldFlag = true;
    this.score = 0;
    this.lines = 0;
    this.combo = 0;
    this.backToBack = false;
    this.lastClear = null;
    this.lastRotate = false;
    this.lastKickIndex = -1;
    this.fallAt = null;
    this.lockSince = null;
    this.lockResets = 0;
    this.phase = "playing";
    this.refillQueue();
    this.spawnNext();
  }

  pause(): void {
    if (this.phase === "playing") this.phase = "paused";
  }

  resume(): void {
    if (this.phase === "paused") {
      this.phase = "playing";
      // 停止中の経過で即落下・即固定しないようタイマを仕切り直す。
      this.fallAt = null;
      this.lockSince = null;
      this.lockResets = 0;
    }
  }

  isGameOver(): boolean {
    return this.phase === "over";
  }

  // ---- 7-bag ----
  private refillQueue(): void {
    while (this.queue.length < NEXT_COUNT + 1) {
      const bag = [...ALL_KINDS];
      for (let i = bag.length - 1; i > 0; i--) {
        const j = Math.floor(this.rng() * (i + 1));
        const tmp = bag[i];
        bag[i] = bag[j];
        bag[j] = tmp;
      }
      this.queue.push(...bag);
    }
  }

  private spawnNext(): boolean {
    this.refillQueue();
    const kind = this.queue.shift() as TetrominoKind;
    return this.spawnPiece(kind);
  }

  private spawnPiece(kind: TetrominoKind): boolean {
    const piece: ActivePiece = { kind, rot: 0, x: SPAWN_X, y: SPAWN_Y };
    if (this.collides(piece)) {
      // ブロックアウト: スポーン位置に置けない。
      this.active = null;
      this.phase = "over";
      return false;
    }
    this.active = piece;
    this.lastRotate = false;
    this.lastKickIndex = -1;
    this.fallAt = null;
    this.lockSince = null;
    this.lockResets = 0;
    return true;
  }

  // ---- 衝突・ゴースト ----
  private collides(p: ActivePiece): boolean {
    for (const [cx, cy] of SRS_SHAPES[p.kind][p.rot]) {
      const x = p.x + cx;
      const y = p.y + cy;
      if (x < 0 || x >= COLS || y >= TOTAL_ROWS) return true;
      if (y >= 0 && this.board[y][x] !== null) return true;
    }
    return false;
  }

  private isGrounded(): boolean {
    if (!this.active) return false;
    const down: ActivePiece = { ...this.active, y: this.active.y + 1 };
    return this.collides(down);
  }

  private ghostYFor(p: ActivePiece): number {
    let y = p.y;
    while (!this.collides({ ...p, y: y + 1 })) y++;
    return y;
  }

  // ---- ロックディレイのリセット (移動・回転時。上限 15 回) ----
  private resetLockDelay(): void {
    if (this.lockSince === null) return;
    if (this.lockResets >= LOCK_RESET_MAX) return;
    this.lockResets++;
    this.lockSince = this.lastNow;
  }

  move(dx: -1 | 1): boolean {
    if (this.phase !== "playing" || !this.active) return false;
    const next: ActivePiece = { ...this.active, x: this.active.x + dx };
    if (this.collides(next)) return false;
    this.active = next;
    this.lastRotate = false;
    if (this.isGrounded()) this.resetLockDelay();
    return true;
  }

  rotate(dir: 1 | -1): boolean {
    if (this.phase !== "playing" || !this.active) return false;
    const p = this.active;
    if (p.kind === "O") return false; // O は回転しない
    const to = (((p.rot + dir) % 4) + 4) % 4 as RotationState;
    const kicks =
      p.kind === "I" ? SRS_KICKS_I[p.rot][to] : SRS_KICKS_JLSTZ[p.rot][to];
    for (let i = 0; i < kicks.length; i++) {
      const [kx, ky] = kicks[i];
      const next: ActivePiece = {
        kind: p.kind,
        rot: to,
        x: p.x + kx,
        y: p.y + ky,
      };
      if (!this.collides(next)) {
        this.active = next;
        this.lastRotate = true;
        this.lastKickIndex = i;
        if (this.isGrounded()) this.resetLockDelay();
        return true;
      }
    }
    return false;
  }

  softDrop(): boolean {
    if (this.phase !== "playing" || !this.active) return false;
    const next: ActivePiece = { ...this.active, y: this.active.y + 1 };
    if (this.collides(next)) return false;
    this.active = next;
    this.score += 1; // ソフトドロップ 1 セルごとに +1
    // 重力の次ステップを遅らせ、ソフトドロップ直後に二重落下しない。
    // 下方向への移動 (重力・ソフトドロップ) は T-Spin の「最後の動作」
    // を打ち消さない。左右移動だけが打ち消す (move() を参照)。
    this.fallAt = this.lastNow + TetrisEngine.gravityMs(this.level);
    return true;
  }

  hardDrop(): LockEvent | null {
    if (this.phase !== "playing" || !this.active) return null;
    const p = this.active;
    const gy = this.ghostYFor(p);
    const cells = gy - p.y;
    this.active = { ...p, y: gy };
    this.score += 2 * cells; // ハードドロップ 1 セルごとに +2
    return this.lockPiece();
  }

  hold(): boolean {
    if (this.phase !== "playing" || !this.active) return false;
    if (!this.canHoldFlag) return false;
    const current = this.active.kind;
    const held = this.holdKind;
    this.holdKind = current;
    this.canHoldFlag = false;
    if (held === null) {
      return this.spawnNext();
    }
    return this.spawnPiece(held);
  }

  tick(nowMs: number): LockEvent | null {
    this.lastNow = nowMs;
    if (this.phase !== "playing" || !this.active) return null;
    if (this.isGrounded()) {
      if (this.lockSince === null) {
        this.lockSince = nowMs;
        this.lockResets = 0;
      }
      if (nowMs - this.lockSince >= LOCK_DELAY_MS) {
        return this.lockPiece();
      }
      return null;
    }
    // 空中: ロックディレイを解除し、重力で 1 行落とす。
    this.lockSince = null;
    this.lockResets = 0;
    if (this.fallAt === null) {
      this.fallAt = nowMs + TetrisEngine.gravityMs(this.level);
      return null;
    }
    if (nowMs >= this.fallAt) {
      const next: ActivePiece = { ...this.active, y: this.active.y + 1 };
      if (!this.collides(next)) {
        this.active = next;
        this.lastRotate = false;
      }
      this.fallAt = nowMs + TetrisEngine.gravityMs(this.level);
    }
    return null;
  }

  // ---- T-Spin 判定 (3コーナー法) ----
  // T の中心 (枠の (1,1)) の四隅のうち、壁・床・固定ブロックで
  // 埋まっている数を数える。3 つ以上で T-Spin。
  // ミニ: front 2 コーナーが埋まり back 2 コーナーが両方とも
  // 埋まっていない場合 (front 2 のみ = 2 個の場合もミニとする)。
  // ただし 5 番目のキック (index 4) で回転成功した場合はフル。
  // 判定は「最後の動作が回転であること」が条件。
  private detectTspin(p: ActivePiece): "none" | "mini" | "full" {
    if (p.kind !== "T" || !this.lastRotate) return "none";
    const cx = p.x + 1;
    const cy = p.y + 1;
    const corners: [number, number][] = [
      [cx - 1, cy - 1],
      [cx + 1, cy - 1],
      [cx - 1, cy + 1],
      [cx + 1, cy + 1],
    ];
    // front コーナー: T の向いている側の 2 つ。
    // rot 0 = 上向き、1 = 右向き、2 = 下向き、3 = 左向き。
    const frontIdx: Record<RotationState, [number, number]> = {
      0: [0, 1], // 上側 2 つ
      1: [1, 3], // 右側 2 つ
      2: [2, 3], // 下側 2 つ
      3: [0, 2], // 左側 2 つ
    };
    const filled = corners.map(([x, y]) => this.cornerFilled(x, y));
    const filledCount = filled.filter(Boolean).length;
    const [f0, f1] = frontIdx[p.rot];
    const frontFilled = filled[f0] && filled[f1];
    const backIdx = [0, 1, 2, 3].filter((i) => i !== f0 && i !== f1);
    const backBothFilled = filled[backIdx[0]] && filled[backIdx[1]];
    if (filledCount >= 3) {
      if (this.lastKickIndex === 4) return "full";
      if (frontFilled && !backBothFilled) return "mini";
      return "full";
    }
    if (filledCount === 2 && frontFilled) return "mini";
    return "none";
  }

  private cornerFilled(x: number, y: number): boolean {
    if (x < 0 || x >= COLS || y >= TOTAL_ROWS) return true;
    if (y < 0) return false;
    return this.board[y][x] !== null;
  }

  // ---- 固定・ライン消去・スコア ----
  private lockPiece(): LockEvent | null {
    const p = this.active;
    if (!p || this.phase !== "playing") return null;
    const tspin = this.detectTspin(p);
    // 盤面に書き込む。
    let allAboveVisible = true;
    for (const [cx, cy] of SRS_SHAPES[p.kind][p.rot]) {
      const x = p.x + cx;
      const y = p.y + cy;
      if (y >= 0 && y < TOTAL_ROWS && x >= 0 && x < COLS) {
        this.board[y][x] = p.kind;
      }
      if (y >= HIDDEN_ROWS) allAboveVisible = false;
    }
    this.active = null;
    this.lastRotate = false;
    this.lastKickIndex = -1;
    this.lockSince = null;
    this.lockResets = 0;
    this.fallAt = null;

    // ライン消去。
    const fullRows: number[] = [];
    for (let y = 0; y < TOTAL_ROWS; y++) {
      if (this.board[y].every((c) => c !== null)) fullRows.push(y);
    }
    const linesCleared = fullRows.length;
    if (linesCleared > 0) {
      const kept = this.board.filter((_, y) => !fullRows.includes(y));
      while (kept.length < TOTAL_ROWS) {
        kept.unshift(Array<CellValue>(COLS).fill(null));
      }
      this.board = kept;
    }

    const perfectClear = this.board.every((row) =>
      row.every((c) => c === null),
    );

    // スコア (基本点 × レベル)。B2B は Tetris と T-Spin 系の
    // ライン消去のみ ×1.5。T-Spin でない Single/Double/Triple で切れる。
    const level = this.level; // 消去前のレベルで計算する
    const b2bEligible =
      (linesCleared === 4 && tspin === "none") ||
      (tspin !== "none" && linesCleared > 0);
    const b2bActive = b2bEligible && this.backToBack;
    let base = 0;
    if (tspin !== "none") {
      base = TSPIN_POINTS[`${tspin}-${linesCleared}`] ?? 0;
    } else {
      base = LINE_POINTS[linesCleared] ?? 0;
    }
    if (b2bActive) base = Math.floor(base * 1.5);
    // Perfect Clear の基本点。B2B 時の Tetris / T-Spin は表の値を使う。
    let pcBase = 0;
    if (perfectClear && linesCleared > 0) {
      const key = `${tspin}-${linesCleared}`;
      pcBase =
        PC_B2B_POINTS[key] !== undefined && this.backToBack
          ? PC_B2B_POINTS[key]
          : (PC_POINTS[linesCleared] ?? 0);
    }
    // コンボ: 消去が続くごとに +50 × combo (combo は 0 開始)。
    let comboBonus = 0;
    if (linesCleared > 0) {
      comboBonus = 50 * this.combo;
      this.combo += 1;
    } else {
      this.combo = 0;
    }
    // コンボ加算にもレベル倍率が掛かる (ガイドライン通り)。
    const points = (base + pcBase) * level + comboBonus * level;
    this.score += points;

    // B2B 状態の更新 (ライン消去なしでは変わらない)。
    if (linesCleared > 0) {
      this.backToBack = b2bEligible;
    }
    this.lines += linesCleared;

    const ev: LockEvent = {
      linesCleared,
      clearedRows: fullRows,
      tspin,
      points,
      combo: this.combo,
      backToBack: this.backToBack,
      perfectClear,
      level: this.level,
      score: this.score,
      lines: this.lines,
    };
    this.lastClear = ev;

    // ロックアウト: 固定したピースが完全に画面外 (隠し行のみ)。
    if (allAboveVisible) {
      this.phase = "over";
      return ev;
    }
    // 次のピースを出す。置けなければブロックアウトでゲームオーバー。
    this.canHoldFlag = true;
    this.spawnNext();
    return ev;
  }

  getSnapshot(): TetrisSnapshot {
    return {
      board: this.board.map((row) => row.slice()),
      active: this.active ? { ...this.active } : null,
      ghostY: this.active ? this.ghostYFor(this.active) : 0,
      hold: this.holdKind,
      canHold: this.canHoldFlag,
      next: this.queue.slice(0, NEXT_COUNT),
      score: this.score,
      lines: this.lines,
      level: this.level,
      combo: this.combo,
      backToBack: this.backToBack,
      phase: this.phase,
      lastClear: this.lastClear ? { ...this.lastClear } : null,
    };
  }
}
