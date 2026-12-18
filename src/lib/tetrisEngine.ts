// xcord テトリス エンジン (ガイドライン準拠)。
//
// 公開 API は src/components/games/TetrisGame.tsx (UI 班) との契約。
// UI はこのファイルの TetrisEngine / TetrisSnapshot / LockEvent /
// TETRIS_COLORS / COLS / VISIBLE_ROWS / HIDDEN_ROWS / TOTAL_ROWS /
// SRS_SHAPES / SPAWN_X / SPAWN_Y のみに依存する。DAS / ARR は UI 班が担当し、エンジンには含めない。
//
// 対戦用 (C 班 2026-12-07): ガベージ行 (addGarbage / queueGarbage /
// applyDueGarbage)、ガベージ計算 (garbageForClear)、対戦用スナップ
// ショット (toVersusSnapshot)。ソロの既存 public API の振る舞いは
// 変えない (LockEvent に garbage フィールドを追加したのみ)。
// 契約ファイル tetris-online-contract.md は 2026-12-07 時点で存在
// せず、B 班の暫定契約は入手できなかったため、ガベージ表・seed 方針は
// C 班提案として実装し、チームノートに明記してある。遅延時間は
// コーディネーター裁定で契約 §4 と同じ 600ms に統一した
// (GARBAGE_DELAY_MS = 600)。B 班はサーバー側の
// 再計算が garbageForClear と一致することを確認すること。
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
/** 盤面のセル値。ガベージ行のセルは "G" (灰色表示)。ソロでは出ない。 */
export type CellValue = TetrominoKind | "G" | null;
/** ガベージセルの表示色 (TETRIS_COLORS には含めない)。 */
export const GARBAGE_COLOR = "#8a8f98";

export const COLS = 10;
export const VISIBLE_ROWS = 20;
export const HIDDEN_ROWS = 2;
export const TOTAL_ROWS = 22;

export const SPAWN_X = 3;
export const SPAWN_Y = 0;

export const LOCK_DELAY_MS = 500;
export const LOCK_RESET_MAX = 15;
export const NEXT_COUNT = 5;

/** ガベージが予告されてから「せり上がり可能」になるまでの遅延。
 * 本家 (テトリス99) 準拠: 予告中は灰→黄→赤と色が変わり、この間に
 * ライン消去で攻撃すると受け予定分を相殺できる。遅延を過ぎても
 * ミノの落下中には割り込まず、ライン消去なしでミノが固定された
 * 直後に盤面下部からせり上がる (lockPiece 参照)。 */
export const GARBAGE_DELAY_MS = 600;
/** 受け予定ガベージの上限 (テトリス99: キューは最大 12 行、超過分は消える)。 */
export const GARBAGE_PENDING_MAX = 12;
/** 1 回の消去で送れる上限 (テトリス99: 最大 20 行)。 */
export const GARBAGE_SEND_MAX = 20;
/** 穴の列が切り替わる間隔 (ガイドライン系: せり上がった 8 行ごとに新しい列)。 */
export const GARBAGE_HOLE_CHANGE_EVERY = 8;
/** Perfect Clear のガベージ加算 (Tetris Wiki「Garbage」一般表: +10)。 */
export const PERFECT_CLEAR_GARBAGE = 10;

/** 到着待ちのガベージ 1 件。lines = 行数、arrivesAtMs = 到着時刻
 * (tick(nowMs) と同じ時刻基準・ミリ秒)。 */
export interface PendingGarbage {
  lines: number;
  arrivesAtMs: number;
}

/** 対戦相手プレビュー用の軽量スナップショット。頻繁に送るため
 * board は行ごとに 10 文字の文字列 ('.' = 空、ミノは種別の英字、
 * ガベージは 'G')。JSON サイズは実測で約 500 バイト。
 * versusStringsToBoard() で CellValue[][] に戻せる。 */
export interface TetrisVersusSnapshot {
  board: string[];
  active: ActivePiece | null;
  hold: TetrominoKind | null;
  canHold: boolean;
  next: TetrominoKind[];
  score: number;
  lines: number;
  level: number;
  combo: number;
  backToBack: boolean;
  phase: TetrisSnapshot["phase"];
  /** 到着待ちガベージの合計行数 (A 班の表示用)。 */
  pendingGarbage: number;
}

/** 盤面を対戦スナップショット用の文字列行に変換する。 */
export function versusBoardToStrings(board: CellValue[][]): string[] {
  return board.map((row) =>
    row.map((c) => (c === null ? "." : c)).join(""),
  );
}

/** 対戦スナップショットの文字列行を盤面に戻す。'G' はガベージセル。 */
export function versusStringsToBoard(rows: string[]): CellValue[][] {
  return rows.map((row) =>
    Array.from({ length: COLS }, (_, x) => {
      const ch = row[x];
      if (ch === undefined || ch === ".") return null;
      if (ch === "G") return "G" as CellValue;
      return ch as TetrominoKind;
    }),
  );
}

// ---- ガベージ計算表 (ガイドライン準拠) ----
// 出典: Tetris Wiki「Garbage」頁の General Garbage System in
// Guideline Games (https://tetris.wiki/Garbage) および同頁の
// B2B 表 (Tetris Online (Japan) 頁の表と一致)。
//   Single 0 / Double 1 / Triple 2 / Tetris 4
//   Mini T-Spin Single 0 / Mini T-Spin Double 1
//   T-Spin Single 2 / T-Spin Double 4 / T-Spin Triple 6
//   T-Spin (0 ライン、mini/full とも) 0
//   B2B ボーナス: B2B 対象の消去 (Tetris・ライン消去ありの T-Spin、
//   mini 含む) で +1。よって B2B Tetris 5、T-Spin Single 3、
//   T-Spin Double 5、T-Spin Triple 7、Mini Single 1、Mini Double 2。
//   Perfect Clear: +10 (消去自体の分に上乗せ)。
//   REN (コンボ): テトリス99 の階段表。REN は 2 連続目の消去から
//   数える (エンジンの combo は初回消去で 1 なので REN = combo - 1)。
//   REN 0:+0 / 1:+1 / 2:+1 / 3:+2 / 4:+2 / 5:+3 / 6:+3 / 7:+4 /
//   8:+4 / 9:+4 / 10 以上:+5。出典: Tetris Wiki「Combo」「Tetris 99」。
//   サーバー側再計算 (server.js tetrisGarbageForClear) も同じ表。
//   変更する場合はエンジンとサーバーの両方を同時に変えること。
const GARBAGE_BASE_NORMAL: readonly number[] = [0, 0, 1, 2, 4];
const GARBAGE_BASE_TSPIN_MINI: readonly number[] = [0, 0, 1, 0];
const GARBAGE_BASE_TSPIN_FULL: readonly number[] = [0, 2, 4, 6];
/** REN ボーナス表 (index = REN = combo - 1)。10 REN 以上は +5 で頭打ち。 */
const GARBAGE_REN_BONUS: readonly number[] = [0, 1, 1, 2, 2, 3, 3, 4, 4, 4, 5];

/** combo (初回消去で 1) から REN ボーナス行数を返す。 */
export function garbageRenBonus(combo: number): number {
  const ren = Math.max(0, Math.floor(combo) - 1);
  return GARBAGE_REN_BONUS[Math.min(ren, GARBAGE_REN_BONUS.length - 1)];
}

/**
 * LockEvent から相手に送るガベージ行数を計算する (純粋関数)。
 * B 班のサーバー側も同じ関数・同じ表で再計算すること。
 * @param ev 消去イベント。combo は消去後の連続消去回数 (初回 1)。
 * @param prevBackToBack 消去前の backToBack 状態。true かつ今回の
 *   消去が B2B 対象 (Tetris またはライン消去ありの T-Spin) のとき
 *   +1。省略時は false (B2B ボーナスなし)。ev.backToBack は消去後
 *   の状態のため、ここからは判定できない (初回 Tetris でも true に
 *   なる) ので、エンジンが lock 時に計算した ev.garbage を使うか、
 *   サーバー側で前回の ev.backToBack を渡すこと。
 */
export function garbageForClear(
  ev: LockEvent,
  prevBackToBack = false,
): number {
  const n = ev.linesCleared;
  let base: number;
  if (ev.tspin === "mini") {
    base = GARBAGE_BASE_TSPIN_MINI[n] ?? 0;
  } else if (ev.tspin === "full") {
    base = GARBAGE_BASE_TSPIN_FULL[n] ?? 0;
  } else {
    base = GARBAGE_BASE_NORMAL[n] ?? 0;
  }
  // B2B 対象の消去かどうかは、スコア計算と同じ条件 (lockPiece 参照)。
  const b2bEligible =
    (n === 4 && ev.tspin === "none") || (ev.tspin !== "none" && n > 0);
  if (b2bEligible && prevBackToBack) base += 1;
  // REN ボーナスはライン消去があったときだけ (0 ラインでは combo=0)。
  let garbage = base + (n > 0 ? garbageRenBonus(ev.combo) : 0);
  if (ev.perfectClear && n > 0) garbage += PERFECT_CLEAR_GARBAGE;
  return Math.min(garbage, GARBAGE_SEND_MAX);
}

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
  /** この消去で相手に送るガベージ行数 (garbageForClear で計算)。
   * B2B 判定には消去前の backToBack 状態を使うため、エンジンが
   * lock 時に計算して入れる。サーバー側で再計算する場合は
   * garbageForClear(ev, prevBackToBack) を使うこと。 */
  garbage: number;
  /** この消去の攻撃で相殺した受け予定ガベージ行数 (本家のカウンター)。
   * garbage は相殺後の「相手へ送る分」。ソロでは常に 0。 */
  garbageCancelled: number;
  /** この固定 (ライン消去なし) で盤面にせり上がったガベージ行数。 */
  garbageRisen: number;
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

// ---- 180°回転のキック表 (2026-12-15 追加) ----
// ガイドライン SRS に 180°回転は無いため、TETR.IO 系の考え方
// (まずその場、駄目なら 1 行上へ逃がす) で自前定義する。
// index = 回転前の rot。盤面座標 (+y = 下)。O ミノは回転しない。
export const SRS_KICKS_180_JLSTZ: ReadonlyArray<
  readonly [number, number][]
> = [
  // 0 -> 2 / 2 -> 0 (横向き同士): 上への逃げを優先する。
  [[0, 0], [0, -1], [1, -1], [-1, -1], [1, 0], [-1, 0]],
  // 1 -> 3 (右向き -> 左向き)
  [[0, 0], [1, 0], [1, -1], [0, -1], [-1, 0], [-1, -1]],
  [[0, 0], [0, -1], [1, -1], [-1, -1], [1, 0], [-1, 0]],
  // 3 -> 1 (左向き -> 右向き)
  [[0, 0], [-1, 0], [-1, -1], [0, -1], [1, 0], [1, -1]],
];

export const SRS_KICKS_180_I: ReadonlyArray<readonly [number, number][]> = [
  // 0 -> 2 / 2 -> 0: I は横向きの行が 1 行ずれるため左右の逃げも試す。
  [[0, 0], [0, -1], [1, 0], [-1, 0], [1, -1], [-1, -1]],
  // 1 -> 3 / 3 -> 1: 縦向きの列が 1 列ずれる。
  [[0, 0], [1, 0], [-1, 0], [0, -1], [1, -1], [-1, -1]],
  [[0, 0], [0, -1], [1, 0], [-1, 0], [1, -1], [-1, -1]],
  [[0, 0], [-1, 0], [1, 0], [0, -1], [-1, -1], [1, -1]],
];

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
  "mini-2": 400,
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
  // ガベージ穴用の乱数。7-bag 用の rng とは別系統にし、ガベージの
  // 受取量が違っても 7-bag の出目が変わらないようにする (対戦の公平性)。
  // コンストラクタの seed から派生させるため、同じ seed なら穴位置も
  // 同じガベージ行数までは決定的になる。
  private garbageRng: () => number;
  // 到着待ちガベージのキュー (tick 内で applyDueGarbage が処理する)。
  private garbageQueue: PendingGarbage[] = [];

  constructor(seed?: number) {
    const s =
      seed === undefined
        ? (Math.random() * 2147483646 + 1) | 0
        : seed;
    this.rng = createSeededRng(s);
    this.garbageRng = createSeededRng((s ^ 0x9e3779b9) >>> 0);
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
    this.garbageQueue = [];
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
    // ガイドライン準拠: 出現直後に可能なら 1 行落として見える位置に出す
    // (2026-12-15)。以前は隠し行に完全に収まり、最初の重力ステップまで
    // 見えなかった。1 行下が塞がっている場合は出現位置のまま (ゲーム
    // オーバー判定は上のスポーン位置の衝突のみで決まる)。
    if (!this.collides({ ...piece, y: piece.y + 1 })) piece.y += 1;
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

  /** 180°回転 (2026-12-15)。キック表は SRS_KICKS_180_*。
   * T-Spin 判定では「最後の動作が回転」として扱うが、5 番目キックの
   * フル昇格 (lastKickIndex === 4) は 90°回転専用の規則なので
   * ここでは使わず、コーナー判定だけでミニ/フルを決める。 */
  rotate180(): boolean {
    if (this.phase !== "playing" || !this.active) return false;
    const p = this.active;
    if (p.kind === "O") return false; // O は回転しない
    const to = ((p.rot + 2) % 4) as RotationState;
    const kicks =
      p.kind === "I" ? SRS_KICKS_180_I[p.rot] : SRS_KICKS_180_JLSTZ[p.rot];
    for (const [kx, ky] of kicks) {
      const next: ActivePiece = {
        kind: p.kind,
        rot: to,
        x: p.x + kx,
        y: p.y + ky,
      };
      if (!this.collides(next)) {
        this.active = next;
        this.lastRotate = true;
        this.lastKickIndex = -1;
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
    // ガベージはミノ落下中には割り込まない (本家準拠)。せり上がりは
    // ライン消去なしの固定直後 (lockPiece)、相殺は消去時 (同) に行う。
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
      // 高レベルでは 1 行あたりの時間が 1 フレーム (約 16ms) より短くなる
      // (レベル 15 前後で約 7ms)。以前は 1 tick に 1 行しか落とさなかった
      // ため、レベル 12 以降は本来より遅くなり 20G (即接地) にもならな
      // かった。経過時間ぶんまとめて落とす (最大 TOTAL_ROWS 行)。
      // 下限は付けない (レベル 20 では約 0.46ms/行 = 1 フレームで接地する
      // 20G 相当になる。1ms で丸めると出現から接地まで 2 フレームかかる)。
      const g = Math.max(0.01, TetrisEngine.gravityMs(this.level));
      let steps = 0;
      while (nowMs >= this.fallAt && steps < TOTAL_ROWS) {
        const next: ActivePiece = { ...this.active, y: this.active.y + 1 };
        if (this.collides(next)) break;
        this.active = next;
        this.lastRotate = false;
        this.fallAt += g;
        steps++;
      }
      if (steps === 0 || nowMs >= this.fallAt) this.fallAt = nowMs + g;
    }
    return null;
  }

  // ---- T-Spin 判定 (3コーナー法) ----
  // T の中心 (枠の (1,1)) の四隅のうち、壁・床・固定ブロックで
  // 埋まっている数を数える。3 つ以上で T-Spin。
  // フル: front 2 コーナーが両方埋まっている場合。
  // ミニ: 3 コーナー以上埋まっているが front が 1 つだけの場合。
  // ただし 5 番目のキック (index 4) で回転成功した場合は常にフル。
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
    // ガイドライン: 4 隅のうち 3 つ以上が埋まっていないと T-Spin ではない。
    // 3 つ以上のとき、front (T の向いている側) の 2 隅が両方埋まっていれば
    // フル、front が 1 つだけ (back 2 つ + front 1 つ) ならミニ。
    // 5 番目のキック (index 4) で入った場合は常にフル。
    // (2026-12-15 修正: 以前はミニ/フルが逆で、典型的な T-Spin Double が
    //  ミニ扱い (0 点・攻撃 1 行) になり、2 隅だけでもミニ判定されていた。)
    if (filledCount < 3) return "none";
    if (this.lastKickIndex === 4) return "full";
    return frontFilled ? "full" : "mini";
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
      // B2B 判定には消去前の状態 (b2bActive) が要るためここで計算する。
      // garbageForClear(ev) だけでは ev.backToBack が消去後の状態で
      // 判定できない (初回 Tetris でも true になる)。
      garbage: 0,
      garbageCancelled: 0,
      garbageRisen: 0,
    };
    const attack = garbageForClear(ev, b2bActive);
    if (linesCleared > 0) {
      // 相殺 (カウンター): 自分の攻撃はまず受け予定ガベージを古い順に
      // 消し、余った分だけが相手へ行く (本家準拠)。
      ev.garbageCancelled = this.cancelPendingGarbage(attack);
      ev.garbage = attack - ev.garbageCancelled;
    } else {
      ev.garbage = 0;
      // ライン消去なしの固定直後に、到着済み (遅延経過) の受け予定分が
      // 盤面下部からせり上がる。まだ遅延中の分は次の固定まで待つ。
      ev.garbageRisen = this.applyDueGarbage(this.lastNow);
    }
    this.lastClear = ev;

    // ロックアウト: 固定したピースが完全に画面外 (隠し行のみ)。
    if (allAboveVisible) {
      this.phase = "over";
      return ev;
    }
    // ガベージせり上がりで天井到達していたら次は出さない。
    if (this.phase !== "playing") return ev;
    // 次のピースを出す。置けなければブロックアウトでゲームオーバー。
    this.canHoldFlag = true;
    this.spawnNext();
    return ev;
  }

  // ---- ガベージ (対戦) ----
  // ガベージ行: 9 セルが "G"、1 セルが穴 (null)。穴の列は 1 回の
  // 攻撃 (せり上がり) の中では揃い、8 行ごとに新しい列へ切り替わる
  // (ガイドライン系の本家仕様。行ごとにバラバラの「チーズ」には
  // しない)。挿入で既存行が上に押し出され、
  // 上から押し出される行にブロックがあれば天井到達でゲームオーバー。
  // 注意: 挿入時にアクティブピースの座標は変わらない。押し上げで
  // ピースが固定ブロックと重なった場合、次の tick で接地判定により
  // ロックディレイが進み、そのまま固定される (ガイドライン系の
  // 多くの実装と同じ扱い)。

  /** ガベージを指定行数だけ即座に盤面下部へ挿入する。 */
  addGarbage(lines: number): void {
    if (this.phase !== "playing") return;
    const n = Math.min(Math.max(0, Math.floor(lines)), TOTAL_ROWS);
    if (n === 0) return;
    // 天井到達判定: 上から押し出される n 行にブロックがあれば over。
    let topOut = false;
    for (let y = 0; y < n; y++) {
      if (this.board[y].some((c) => c !== null)) {
        topOut = true;
        break;
      }
    }
    const garbageRows: CellValue[][] = [];
    let hole = Math.floor(this.garbageRng() * COLS);
    for (let i = 0; i < n; i++) {
      if (i > 0 && i % GARBAGE_HOLE_CHANGE_EVERY === 0) {
        hole = Math.floor(this.garbageRng() * COLS);
      }
      const row: CellValue[] = Array<CellValue>(COLS).fill("G");
      row[hole] = null;
      garbageRows.push(row);
    }
    this.board = [...this.board.slice(n), ...garbageRows];
    if (topOut) {
      this.active = null;
      this.phase = "over";
    }
  }

  /**
   * 相手からのガベージを受け取る。すぐには盤面に反映せず、
   * GARBAGE_DELAY_MS 後に tick 内で applyDueGarbage が落とす。
   * nowMs は tick(nowMs) と同じ時刻基準。lines <= 0 は無視する。
   */
  queueGarbage(lines: number, nowMs: number): void {
    const n = Math.floor(lines);
    if (n <= 0) return;
    // 受け予定は最大 12 行まで (テトリス99)。超過分は消える。
    const room = GARBAGE_PENDING_MAX - this.pendingGarbageLines();
    if (room <= 0) return;
    this.garbageQueue.push({
      lines: Math.min(n, room),
      arrivesAtMs: nowMs + GARBAGE_DELAY_MS,
    });
  }

  /**
   * 受け予定ガベージを古い順に最大 amount 行まで相殺し、実際に
   * 消した行数を返す (本家のカウンター)。遅延中・到着済みを問わない。
   */
  cancelPendingGarbage(amount: number): number {
    let rest = Math.max(0, Math.floor(amount));
    let cancelled = 0;
    while (rest > 0 && this.garbageQueue.length > 0) {
      const head = this.garbageQueue[0];
      const take = Math.min(head.lines, rest);
      head.lines -= take;
      rest -= take;
      cancelled += take;
      if (head.lines <= 0) this.garbageQueue.shift();
    }
    return cancelled;
  }

  /**
   * 到着時刻を過ぎたガベージを盤面にせり上げる。lockPiece の
   * ライン消去なし固定直後に自動で呼ばれる (落下中には呼ばれない)。
   * 適用した行数を返す (0 なら未到着・なし・非 playing)。
   * 適用中に天井到達でゲームオーバーになったら残りは落とさない。
   */
  applyDueGarbage(nowMs: number): number {
    if (this.phase !== "playing" || this.garbageQueue.length === 0) return 0;
    let applied = 0;
    while (this.garbageQueue.length > 0) {
      const head = this.garbageQueue[0];
      if (head.arrivesAtMs > nowMs) break;
      this.garbageQueue.shift();
      this.addGarbage(head.lines);
      applied += head.lines;
      if (this.phase !== "playing") break;
    }
    return applied;
  }

  /** 到着待ちガベージをすべて破棄する (投了・リセット用)。 */
  clearPendingGarbage(): void {
    this.garbageQueue = [];
  }

  /**
   * 到着待ちガベージの集計 (A 班の表示用)。null なら待ちなし。
   * lines = 合計行数、arrivesAtMs = 最も早く到着する分の到着時刻。
   */
  get pendingGarbage(): PendingGarbage | null {
    if (this.garbageQueue.length === 0) return null;
    let lines = 0;
    let arrivesAtMs = Infinity;
    for (const g of this.garbageQueue) {
      lines += g.lines;
      if (g.arrivesAtMs < arrivesAtMs) arrivesAtMs = g.arrivesAtMs;
    }
    return { lines, arrivesAtMs };
  }

  /** 到着待ちガベージの合計行数。待ちがなければ 0。 */
  pendingGarbageLines(): number {
    let lines = 0;
    for (const g of this.garbageQueue) lines += g.lines;
    return lines;
  }

  /**
   * 最も早く到着するガベージまでの残りミリ秒。待ちがなければ 0。
   * 到着済み (tick 未処理) なら 0 を返す。A 班は
   * `pendingGarbageMsUntil(nowMs)` を表示用のカウントダウンに使う。
   */
  pendingGarbageMsUntil(nowMs: number): number {
    const p = this.pendingGarbage;
    if (p === null) return 0;
    return Math.max(0, p.arrivesAtMs - nowMs);
  }

  /** 対戦相手プレビュー用の軽量スナップショット。 */
  toVersusSnapshot(): TetrisVersusSnapshot {
    return {
      board: versusBoardToStrings(this.board),
      active: this.active ? { ...this.active } : null,
      hold: this.holdKind,
      canHold: this.canHoldFlag,
      next: this.queue.slice(0, NEXT_COUNT),
      score: this.score,
      lines: this.lines,
      level: this.level,
      combo: this.combo,
      backToBack: this.backToBack,
      phase: this.phase,
      pendingGarbage: this.pendingGarbageLines(),
    };
  }

  /** 現在のフェーズ (getSnapshot のコピーなしで読める)。 */
  get currentPhase(): TetrisSnapshot["phase"] {
    return this.phase;
  }

  /**
   * 描画が変わるかを調べるための 32bit 署名 (盤面・落下中ミノ・ホールド・NEXT・フェーズ)。
   * 配列も文字列も作らないので毎フレーム呼んでもGCが出ない。ゴーストは盤面と
   * 落下中ミノから決まるため含めない。署名が前回と同じなら描画をまるごと省ける。
   */
  stateKey(): number {
    let h = 2166136261;
    for (let r = 0; r < TOTAL_ROWS; r++) {
      const row = this.board[r];
      for (let x = 0; x < COLS; x++) {
        const c = row[x];
        h = Math.imul(h ^ (c === null ? 0 : c.charCodeAt(0)), 16777619);
      }
    }
    const a = this.active;
    if (a) {
      h = Math.imul(h ^ a.kind.charCodeAt(0), 16777619);
      h = Math.imul(h ^ (a.rot + 1), 16777619);
      h = Math.imul(h ^ (a.x + 8), 16777619);
      h = Math.imul(h ^ (a.y + 8), 16777619);
    } else {
      h = Math.imul(h ^ 0x55, 16777619);
    }
    h = Math.imul(h ^ (this.holdKind === null ? 0 : this.holdKind.charCodeAt(0)), 16777619);
    h = Math.imul(h ^ (this.canHoldFlag ? 1 : 2), 16777619);
    const n = Math.min(NEXT_COUNT, this.queue.length);
    for (let i = 0; i < n; i++) h = Math.imul(h ^ this.queue[i].charCodeAt(0), 16777619);
    h = Math.imul(h ^ (this.phase.charCodeAt(0) + this.phase.length), 16777619);
    return h >>> 0;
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
