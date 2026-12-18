"use client";

// テトリス (ソロ)。エンジンは src/lib/tetrisEngine.ts (エンジン班)。
// このコンポーネントはエンジンの公開 API 契約だけに依存する
// (TetrisEngine / TetrisSnapshot / LockEvent / TETRIS_COLORS)。
//
// 描画は Canvas。requestAnimationFrame は 1 つだけ。
// React の state 更新は HUD (スコア・レベル・ライン・フェーズ・
// ベスト・消去メッセージ) に絞り、LockEvent が返ったときと
// フェーズ変化のときにだけ更新する (毎フレーム setState しない)。
//
//
// 毎フレーム、スナップショットから軽い署名文字列 (盤面 220 マス＋
// アクティブピース＋ゴースト＋ホールド＋NEXT＋フェーズ) を作り、
// 前回と変わっていなければ描画をまるごとスキップする。ゴースト・
// アクティブピースの移動時は署名が変わるためそのフレームだけ描画
// される。ライン消去フラッシュ中 (約 160ms) だけは毎フレーム描画
// して白さをフェードさせる。署名の組み立ては 220 文字程度の
// 文字列連結のみで、毎フレームの全フィールド再描画よりずっと軽い。
//
//
// 描画用のピース形状はエンジンから SRS_SHAPES を import して使う
// (ローカル SHAPES は廃止。O ミノの 1 マスずれを解消)。
// 消去行は LockEvent.clearedRows (board 行 index) で受け取る。
// 座標系の前提: board は TOTAL_ROWS(22) 行で上 HIDDEN_ROWS(2) 行が
// 隠し行。アクティブピースの x/y は board と同じ座標系。

import { memo, useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import dynamic from "next/dynamic";
import {
TetrisEngine,
COLS,
GARBAGE_COLOR,
GARBAGE_DELAY_MS,
HIDDEN_ROWS,
TOTAL_ROWS,
TETRIS_COLORS,
VISIBLE_ROWS,
SRS_SHAPES,
type LockEvent,
type TetrominoKind,
type TetrisSnapshot,
} from "@/lib/tetrisEngine";
import { loadStats, reportGameResult, updateScoreRecord} from "@/lib/gameStats";
import {
  ensureTetrisAudio,
  getTetrisBgmVolume,
  isTetrisMuted,
  playTetrisSfx,
  setTetrisBgmLevel,
  setTetrisBgmVolume,
  setTetrisMuted,
  startTetrisBgm,
  stopTetrisBgm,
} from "@/lib/tetrisSound";
import {
  DEFAULT_TETRIS_HANDLING,
  DEFAULT_TETRIS_KEYS,
  TETRIS_ACTION_LABELS,
  TETRIS_ACTION_ORDER,
  TETRIS_HANDLING_RANGES,
  cloneTetrisKeys,
  findKeyOwner,
  keyLabel,
  loadTetrisHandling,
  loadTetrisKeys,
  normalizeTetrisHandling,
  saveTetrisHandling,
  saveTetrisKeys,
  tetrisRepeatSteps,
  type TetrisAction,
  type TetrisHandling,
  type TetrisKeyMap,
} from "@/lib/tetrisKeys";

// 勝利ライン: スコア 10000 以上で "win"、未満で "draw"。
// Snake.tsx は WIN_SCORE=200 で win/draw を分けている。テトリスは
// 1 ゲームのスコアが数千〜数万になりやすいため 10000 をラインにした。
// 報告は Snake と同じくゲームオーバー時に 1 回だけ (#19 方式)。
const WIN_SCORE = 10000;

const CELL = 24;
const BOARD_W = COLS * CELL; // 240
const BOARD_H = VISIBLE_ROWS * CELL; // 480
const MINI = 18; // ホールド / NEXT 欄の 1 マス
// DAS / ARR / ソフトドロップ速度は設定 (tetrisKeys.ts の
// TetrisHandling、既定 120ms / 20ms / 20ms) に従う。
const FLASH_MS = 160; // ライン消去フラッシュの長さ
// 対戦中のスナップショット送信間隔 (契約の 10Hz 上限に合わせる)。
const VERSUS_SNAPSHOT_MS = 100;

// オンライン対戦 (TetrisOnline.tsx) から埋め込むときのフック。
// versus が無いときは従来のソロ動作 (変更なし)。
export type TetrisVersusHooks = {
  /** tetris:start の seed (両者の 7-bag を一致させる)。 */
  seed: number | null;
  /** 0 = 未開始。GO! で増えるたびに seed でエンジンを作り直して開始する。 */
  startSignal: number;
  /** 受け予定ガベージの累計行数 (lines) と最新分のせり上がり可能時刻 at
   *  (epoch ms)。累計との差分だけエンジンのキューへ入れるため、
   *  連続で届いても取りこぼさない。相殺・せり上がりはエンジンが行う。 */
  garbageSignal: { lines: number; tick: number; at: number } | null;
  /** 勝敗決定後 (結果表示中・相手KO確定) は true。入力・重力・固定を
   *  完全に止め、グレーアウトした盤面でミノが動かないようにする。 */
  locked?: boolean;
  onLockEvent: (ev: LockEvent) => void;
  onSnapshot: (snap: TetrisSnapshot) => void;
  onPhaseChange: (phase: Phase) => void;
};

export type TetrisGameProps = {
  /** モード選択の初期値 (未指定ならモード選択画面)。 */
  initialMode?: "solo" | "online" | "cpu";
  /** 招待リンク (?tetrisRoom=CODE) のコード。指定時はオンラインから始める。 */
  initialRoomCode?: string | null;
  /** オンライン対戦の埋め込み (TetrisOnline が渡す)。 */
  versus?: TetrisVersusHooks;
};

// オンライン対戦画面は動的読み込み (TetrisOnline が TetrisGame を import
// するため、静的 import だと循環になる)。
const TetrisOnline = dynamic(() => import("./TetrisOnline"), {
  ssr: false,
  loading: () => (
    <div className="py-16 text-center text-sm font-bold text-white/70">読み込み中…</div>
  ),
});

// CPU 対戦画面も動的読み込み (TetrisCpu も TetrisGame を import するため循環回避)。
const TetrisCpu = dynamic(() => import("./TetrisCpu"), {
  ssr: false,
  loading: () => (
    <div className="py-16 text-center text-sm font-bold text-white/70">読み込み中…</div>
  ),
});

type Phase = TetrisSnapshot["phase"];

// ---- 描画用の SRS 回転表はエンジンから import (SRS_SHAPES) ----
// 旧ローカル SHAPES は O ミノが (0,0) 起点でエンジンと 1 マス
// ずれていたため削除。エンジンの SRS_SHAPES を使うことで描画セル
// がエンジンの衝突判定と完全一致する (O は 4x4 枠内の (1,0)-(2,1))。
// スポーン位置はエンジン内部 (SPAWN_X, SPAWN_Y) = (3, 0) で、
// UI 側にスポーン位置の独自の仮定はない。

function makeSeed(): number {
return (Date.now() % 2147483646) + 1;
}

function drawCell(
ctx: CanvasRenderingContext2D,
px: number,
py: number,
size: number,
color: string,
alpha = 1,
): void {
ctx.globalAlpha = alpha;
ctx.fillStyle = color;
ctx.fillRect(px + 1, py + 1, size - 2, size - 2);
// 上辺のハイライト (立体感のため。重い影は付けない)。
ctx.fillStyle = "rgba(255,255,255,0.28)";
ctx.fillRect(px + 1, py + 1, size - 2, 3);
ctx.globalAlpha = 1;
}

/** アクティブ / ゴーストピースを盤面に描く (board 座標系)。 */
function drawPiece(
ctx: CanvasRenderingContext2D,
kind: TetrominoKind,
rot: number,
x: number,
y: number,
alpha: number,
): void {
const cells = SRS_SHAPES[kind][rot] ?? SRS_SHAPES[kind][0];
const color = TETRIS_COLORS[kind];
for (const [cx, cy] of cells) {
const bx = x + cx;
const by = y + cy;
const vy = by - HIDDEN_ROWS;
if (bx < 0 || bx >= COLS || vy < 0 || vy >= VISIBLE_ROWS) continue;
drawCell(ctx, bx * CELL, vy * CELL, CELL, color, alpha);
}
}

// 背景 (地色 + グリッド) は変わらないので 1 回だけ作って drawImage で貼る。
// 毎回 40 本の線を stroke し直すより安い。
let boardBgCache: HTMLCanvasElement | null = null;
function getBoardBg(): HTMLCanvasElement | null {
if (boardBgCache) return boardBgCache;
if (typeof document === "undefined") return null;
const c = document.createElement("canvas");
c.width = BOARD_W;
c.height = BOARD_H;
const ctx = c.getContext("2d");
if (!ctx) return null;
ctx.fillStyle = "#0b1220";
ctx.fillRect(0, 0, BOARD_W, BOARD_H);
ctx.strokeStyle = "rgba(255,255,255,0.05)";
ctx.lineWidth = 1;
ctx.beginPath();
for (let i = 1; i < COLS; i++) {
ctx.moveTo(i * CELL + 0.5, 0);
ctx.lineTo(i * CELL + 0.5, BOARD_H);
}
for (let j = 1; j < VISIBLE_ROWS; j++) {
ctx.moveTo(0, j * CELL + 0.5);
ctx.lineTo(BOARD_W, j * CELL + 0.5);
}
ctx.stroke();
boardBgCache = c;
return c;
}

function drawBoard(
canvas: HTMLCanvasElement | null,
snap: TetrisSnapshot,
flashRows: ReadonlySet<number>,
flashAlpha: number,
): void {
const ctx = canvas?.getContext("2d", { alpha: false });
if (!canvas ||!ctx) return;
const bg = getBoardBg();
if (bg) {
ctx.drawImage(bg, 0, 0);
} else {
ctx.fillStyle = "#0b1220";
ctx.fillRect(0, 0, BOARD_W, BOARD_H);
}
// 固定ブロック (隠し行は描かない)
for (let r = HIDDEN_ROWS; r < TOTAL_ROWS; r++) {
const row = snap.board[r];
if (!row) continue;
for (let x = 0; x < COLS; x++) {
const c = row[x];
if (!c) continue;
drawCell(ctx, x * CELL, (r - HIDDEN_ROWS) * CELL, CELL, c === "G" ? GARBAGE_COLOR : TETRIS_COLORS[c]);
}
}
// ゴーストピース (半透明。アクティブと重なる位置なら描かない)
if (snap.phase === "playing" && snap.active && snap.ghostY!== snap.active.y) {
drawPiece(ctx, snap.active.kind, snap.active.rot, snap.active.x, snap.ghostY, 0.22);
}
// アクティブピース
if (snap.active) {
drawPiece(ctx, snap.active.kind, snap.active.rot, snap.active.x, snap.active.y, 1);
}
// ライン消去フラッシュ (消えた行を一瞬白く光らせる)
if (flashAlpha > 0) {
ctx.fillStyle = `rgba(255,255,255,${flashAlpha})`;
for (const vr of flashRows) {
ctx.fillRect(0, vr * CELL, BOARD_W, CELL);
}
}
}

/** ホールド / NEXT 欄用の小さいピース (rot 0・4x2 マスの枠に中央寄せ)。 */
function drawMiniPiece(
ctx: CanvasRenderingContext2D,
kind: TetrominoKind,
slotX: number,
slotY: number,
alpha = 1,
): void {
const cells = SRS_SHAPES[kind][0];
let minX = 99;
let maxX = -1;
let minY = 99;
let maxY = -1;
for (const [cx, cy] of cells) {
minX = Math.min(minX, cx);
maxX = Math.max(maxX, cx);
minY = Math.min(minY, cy);
maxY = Math.max(maxY, cy);
}
const w = maxX - minX + 1;
const h = maxY - minY + 1;
const ox = slotX + ((4 - w) / 2 - minX) * MINI;
const oy = slotY + ((2 - h) / 2 - minY) * MINI;
for (const [cx, cy] of cells) {
drawCell(ctx, ox + cx * MINI, oy + cy * MINI, MINI, TETRIS_COLORS[kind], alpha);
}
}

function drawHold(canvas: HTMLCanvasElement | null, hold: TetrominoKind | null, canHold: boolean): void {
const ctx = canvas?.getContext("2d");
if (!canvas ||!ctx) return;
ctx.clearRect(0, 0, canvas.width, canvas.height);
if (hold) drawMiniPiece(ctx, hold, 0, 0, canHold? 1: 0.35);
}

function drawNext(canvas: HTMLCanvasElement | null, next: TetrominoKind[]): void {
const ctx = canvas?.getContext("2d");
if (!canvas ||!ctx) return;
ctx.clearRect(0, 0, canvas.width, canvas.height);
for (let i = 0; i < 5; i++) {
const kind = next[i];
if (!kind) continue;
// 1 個目だけ少し大きく見せたいが、枠を揃えるため全て同じ大きさにする。
drawMiniPiece(ctx, kind, 0, i * 2 * MINI, i === 0? 1: 0.75);
}
}

/** 消去フラッシュ用: LockEvent.clearedRows (board 行 index 0〜21)
 * を可視行番号 (0〜19) に変換する。隠し行 (0〜1) が消えた場合は
 * 描画範囲外なので除外する。 */
function clearedRowsToVisible(clearedRows: readonly number[]): Set<number> {
const rows = new Set<number>();
for (const y of clearedRows) {
const vr = y - HIDDEN_ROWS;
if (vr >= 0 && vr < VISIBLE_ROWS) rows.add(vr);
}
return rows;
}

type Hud = {
score: number;
lines: number;
level: number;
combo: number;
b2b: boolean;
lastClear: string | null;
};

function clearText(ev: LockEvent): string | null {
if (ev.linesCleared <= 0 && ev.tspin === "none") return null;
const parts: string[] = [];
if (ev.perfectClear) parts.push("パーフェクトクリア！");
if (ev.tspin === "full") parts.push("Tスピン！");
else if (ev.tspin === "mini") parts.push("Tスピン ミニ");
if (ev.linesCleared === 4) parts.push("テトリス！");
else if (ev.linesCleared === 3) parts.push("トリプル");
else if (ev.linesCleared === 2) parts.push("ダブル");
else if (ev.linesCleared === 1) parts.push("シングル");
if (parts.length === 0) parts.push("ライン消去");
if (ev.points > 0) parts.push(`+${ev.points}`);
return parts.join(" ");
}

/** 操作方法の一覧 (現在のキー設定で表示する)。スタート画面・ポーズ画面・ヘルプで共用。 */
function ControlsTable({ bindings }: { bindings: TetrisKeyMap }) {
  return (
    <div className="grid w-full max-w-[320px] grid-cols-2 gap-x-4 gap-y-0.5 text-left text-[11px] text-white/75">
      {TETRIS_ACTION_ORDER.map((a) => (
        <div key={a} className="flex items-center justify-between gap-2">
          <span>{TETRIS_ACTION_LABELS[a]}</span>
          <span className="font-bold text-white">
            {bindings[a].map((c) => keyLabel(c)).join(" / ")}
          </span>
        </div>
      ))}
    </div>
  );
}

function TetrisGame({ initialRoomCode, initialMode, versus }: TetrisGameProps = {}) {
// 招待リンク (?tetrisRoom=CODE) から来たときの部屋コード。
// オンライン対戦の配線 (A班) が tetrisNet.joinRoom(initialRoomCode) で使う受け口。
// B班は受け口だけ用意し、参加処理自体は実装しない。
const initialRoomCodeRef = useRef<string | null>(initialRoomCode ?? null);
if (initialRoomCode && initialRoomCodeRef.current !== initialRoomCode) initialRoomCodeRef.current = initialRoomCode;
// モード選択 (versus 埋め込み時はモード選択を出さず盤面だけを出す)。
const [mode, setMode] = useState<"select" | "solo" | "online" | "cpu">(() =>
  versus ? "solo" : initialRoomCode ? "online" : (initialMode ?? "select"),
);
const versusRef = useRef(versus);
versusRef.current = versus;
// 勝敗決定後の凍結 (2026-12-15)。結果オーバーレイはクリックを塞ぐが
// キーボードは window で受けるため、ここで明示的に止める。
const versusLockedRef = useRef(false);
versusLockedRef.current = versus?.locked === true;
const modeRef = useRef(mode);
modeRef.current = mode;
// 対戦中のスナップショット送信の最終送信時刻。
const lastVersusSentRef = useRef(0);
// startSignal の適用済み値 (GO! での開始は 1 回だけ)。
const appliedStartSignalRef = useRef(versus?.startSignal ?? 0);
const boardRef = useRef<HTMLCanvasElement | null>(null);
const holdRef = useRef<HTMLCanvasElement | null>(null);
const nextRef = useRef<HTMLCanvasElement | null>(null);

const engineRef = useRef<TetrisEngine | null>(null);
if (engineRef.current === null) engineRef.current = new TetrisEngine(makeSeed());

const [phase, setPhaseState] = useState<Phase>("idle");
const phaseRef = useRef<Phase>(phase);
phaseRef.current = phase;
// 前フレームのスナップショットのフェーズ (over への遷移検出用)。
const prevPhaseRef = useRef<Phase>("idle");
const [hud, setHud] = useState<Hud>({ score: 0, lines: 0, level: 1, combo: 0, b2b: false, lastClear: null});
const [best, setBest] = useState<number>(() => {
try {
return loadStats().records["tetris:score"]?? 0;
} catch {
return 0;
}
});
const [muted, setMutedState] = useState<boolean>(() => isTetrisMuted());
// キー設定 (localStorage に保存。次回起動時に復元される)。
const [bindings, setBindings] = useState<TetrisKeyMap>(() => loadTetrisKeys());
const bindingsRef = useRef(bindings);
bindingsRef.current = bindings;
// ハンドリング設定 (DAS / ARR / ソフトドロップ速度。localStorage 保存)。
const [handling, setHandling] = useState<TetrisHandling>(() => loadTetrisHandling());
const handlingRef = useRef(handling);
handlingRef.current = handling;
// BGM の音量 (効果音と別。localStorage に保存)。
const [bgmVolume, setBgmVolumeState] = useState<number>(() => getTetrisBgmVolume());
// 設定パネル・ヘルプの開閉。開いている間はゲーム操作を受け付けない。
const [settingsOpen, setSettingsOpen] = useState(false);
const [helpOpen, setHelpOpen] = useState(false);
const settingsOpenRef = useRef(false);
settingsOpenRef.current = settingsOpen;
const helpOpenRef = useRef(false);
helpOpenRef.current = helpOpen;
// キー設定のキャプチャ中 (どのアクションに割り当てようとしているか)。
const [capturing, setCapturing] = useState<TetrisAction | null>(null);
// 重複キーの警告 (置き換えるかキャンセルするか選ぶ)。
const [conflict, setConflict] = useState<{
  action: TetrisAction;
  code: string;
  from: TetrisAction;
} | null>(null);
const lastScoreRef = useRef(0);
const prevLevelRef = useRef(1);
// このゲームの結果はまだ 1 回も報告していない (Snake.tsx #19 と同じ)。
const reportedRef = useRef(false);
const flashRef = useRef<{ rows: Set<number>; until: number}>({ rows: new Set(), until: 0});
const lastSigRef = useRef(-1);
const lastHoldSigRef = useRef("");
const lastNextSigRef = useRef("");
// キー長押し (DAS / ARR) の状態。
const heldRef = useRef<{
left: { since: number; last: number} | null;
right: { since: number; last: number} | null;
down: { since: number; last: number} | null;
lastDir: -1 | 1 | null;
}>({ left: null, right: null, down: null, lastDir: null});

const setPhase = useCallback((p: Phase) => {
phaseRef.current = p;
setPhaseState(p);
}, []);

/** ゲームオーバー時の報告 (1 ゲーム 1 回だけ)。 */
const reportGameOver = useCallback(() => {
if (reportedRef.current) return;
reportedRef.current = true;
stopTetrisBgm();
const s = lastScoreRef.current;
playTetrisSfx("gameover");
// #18 (2026-12-11 日次スイープ): ゲームオーバー時は常に報告する
// (10000 点以上のみ win、それ以外は lose)。以前は s > 0 のゲートで
// 0 点のゲームオーバーがどこにも記録されず、10000 点未満はすべて
// draw 扱いだった。s > 0 の条件はベスト記録の同期だけに残す。
if (s > 0) {
// ベスト記録の更新 (ベスト更新時のみサーバーへも送られる)。
updateScoreRecord("tetris:score", s);
setBest((b) => Math.max(b, s));
}
reportGameResult("tetris", s >= WIN_SCORE ? "win" : "lose", {
record: { key: "tetris:score", value: s },
});
}, []);

/** LockEvent (固定・ライン消去) の共通処理: 音・フラッシュ・HUD。 */
const handleLockEvent = useCallback((ev: LockEvent) => {
lastScoreRef.current = ev.score;
// 音: 固定音は常時。消去があれば消去音 (4 ラインはテトリス音)。
if (ev.linesCleared >= 4) playTetrisSfx("tetris");
else if (ev.linesCleared > 0) playTetrisSfx("clear");
else playTetrisSfx("lock");
if (ev.level > prevLevelRef.current) {
playTetrisSfx("levelup");
setTetrisBgmLevel(ev.level); // BGM のテンポも上げる
}
prevLevelRef.current = ev.level;
// フラッシュ: エンジンが報告した消去行 (clearedRows) を使う。
if (ev.linesCleared > 0) {
const rows = clearedRowsToVisible(ev.clearedRows);
if (rows.size > 0) {
flashRef.current = { rows, until: performance.now() + FLASH_MS};
}
}
const text = clearText(ev);
setHud((h) => ({
score: ev.score,
lines: ev.lines,
level: ev.level,
combo: ev.combo,
b2b: ev.backToBack,
lastClear: text?? h.lastClear,
}));
// 対戦中: ロックを TetrisOnline へ渡す (ガベージ報告・スナップショット送信)。
const v = versusRef.current;
if (v) {
v.onLockEvent(ev);
const eng = engineRef.current;
if (eng) v.onSnapshot(eng.getSnapshot());
}
}, []);

const startGame = useCallback(() => {
const eng = engineRef.current;
if (!eng) return;
ensureTetrisAudio();
if (phaseRef.current === "over") {
// ゲームオーバーからの再開は新しいエンジンで最初から。
const next = new TetrisEngine(makeSeed());
engineRef.current = next;
reportedRef.current = false;
prevLevelRef.current = 1;
lastScoreRef.current = 0;
flashRef.current = { rows: new Set(), until: 0};
lastSigRef.current = -1;
next.start();
setHud({ score: 0, lines: 0, level: 1, combo: 0, b2b: false, lastClear: null});
setPhase("playing");
startTetrisBgm(1);
return;
}
if (phaseRef.current === "idle") {
reportedRef.current = false;
eng.start();
setPhase("playing");
startTetrisBgm(1);
} else if (phaseRef.current === "paused") {
eng.resume();
setPhase("playing");
startTetrisBgm(prevLevelRef.current);
}
}, [setPhase]);

/** 途中での「最初から」: Snake と同じく、進行中のゲームの放棄は
* 1 回だけ "lose" として報告する (スコアはランキングに入れない)。
* まだ何もしていないゲームは未報告のままリセットする。
* 対戦中は放棄報告をしない (勝敗は tetris:result で決まる)。
* seed 指定時はその seed でエンジンを作る (対戦の GO! 用)。 */
const restart = useCallback((seed?: number) => {
const p = phaseRef.current;
if (!versusRef.current && (p === "playing" || p === "paused") &&!reportedRef.current && lastScoreRef.current > 0) {
reportedRef.current = true;
reportGameResult("tetris", "lose");
}
const next = new TetrisEngine(seed ?? makeSeed());
engineRef.current = next;
reportedRef.current = false;
prevLevelRef.current = 1;
lastScoreRef.current = 0;
flashRef.current = { rows: new Set(), until: 0};
lastSigRef.current = -1;
lastHoldSigRef.current = "";
lastNextSigRef.current = "";
ensureTetrisAudio();
next.start();
setHud({ score: 0, lines: 0, level: 1, combo: 0, b2b: false, lastClear: null});
setPhase("playing");
startTetrisBgm(1);
}, [setPhase]);

const togglePause = useCallback(() => {
// 対戦中に一時停止は無い (両者の進行がずれるため)。
if (versusRef.current) return;
const eng = engineRef.current;
if (!eng) return;
if (phaseRef.current === "playing") {
eng.pause();
setPhase("paused");
stopTetrisBgm();
} else if (phaseRef.current === "paused") {
eng.resume();
setPhase("playing");
startTetrisBgm(prevLevelRef.current);
}
}, [setPhase]);

/** ソロからオンライン対戦へ移る (2026-12-15 ユーザー報告「ソロから
 * オンラインに行けない」)。ソロ画面にはモード選択へ戻る導線が無く、
 * 一覧に戻って開き直すしかなかった。外側インスタンスはオンライン中も
 * マウントされたまま RAF が回るため、ソロのエンジン・BGM・長押し入力を
 * 止めて初期状態に戻してから切り替える (止めないとオンライン中に
 * ソロが勝手に進んでゲームオーバー報告まで出る)。
 * 進行中ゲームの放棄は restart と同じく 1 回だけ lose 報告する。 */
const goToOnline = useCallback(() => {
if (versusRef.current) return;
const p = phaseRef.current;
if ((p === "playing" || p === "paused") && !reportedRef.current && lastScoreRef.current > 0) {
reportedRef.current = true;
reportGameResult("tetris", "lose");
}
stopTetrisBgm();
heldRef.current = { left: null, right: null, down: null, lastDir: null };
engineRef.current = new TetrisEngine(makeSeed());
reportedRef.current = false;
prevLevelRef.current = 1;
lastScoreRef.current = 0;
flashRef.current = { rows: new Set(), until: 0 };
lastSigRef.current = -1;
lastHoldSigRef.current = "";
lastNextSigRef.current = "";
prevPhaseRef.current = "idle";
setHud({ score: 0, lines: 0, level: 1, combo: 0, b2b: false, lastClear: null});
setSettingsOpen(false);
setHelpOpen(false);
setCapturing(null);
setConflict(null);
setPhase("idle");
setMode("online");
}, [setPhase]);

// 勝敗が決まったら長押し入力を捨てて BGM を止める (再戦の GO! で再開)。
const versusLocked = versus?.locked === true;
useEffect(() => {
if (!versusLocked) return;
heldRef.current = { left: null, right: null, down: null, lastDir: null };
stopTetrisBgm();
}, [versusLocked]);

// ---- 対戦用の外部シグナル ----
// GO! (startSignal が増えた) ら seed でエンジンを作り直して開始する。
const versusStartSignal = versus?.startSignal ?? 0;
useEffect(() => {
const v = versusRef.current;
if (!v) return;
if (versusStartSignal <= 0 || versusStartSignal === appliedStartSignalRef.current) return;
appliedStartSignalRef.current = versusStartSignal;
restart(v.seed ?? undefined);
}, [versusStartSignal, restart]);

// サーバーからのガベージ予告。lines は累計なので差分だけキューへ入れる。
// キューに入った分は、ライン消去で相殺されるか、消去なし固定の直後に
// せり上がる (エンジン側 lockPiece。本家準拠で落下中には割り込まない)。
const versusGarbage = versus?.garbageSignal ?? null;
const appliedGarbageTotalRef = useRef(0);
useEffect(() => {
if (!versusGarbage || versusGarbage.tick <= 0) return;
if (versusLockedRef.current) return; // 勝敗決定後はガベージも入れない
const diff = versusGarbage.lines - appliedGarbageTotalRef.current;
if (diff <= 0) return;
appliedGarbageTotalRef.current = versusGarbage.lines;
const eng = engineRef.current;
if (!eng) return;
// queueGarbage の時刻基準は tick(nowMs) と同じ performance.now() 系。
// サーバーの at (epoch ms、せり上がり可能時刻) に合うよう換算する
// (arrivesAtMs = nowMs + GARBAGE_DELAY_MS)。
const delayMs = versusGarbage.at - Date.now();
eng.queueGarbage(diff, performance.now() + delayMs - GARBAGE_DELAY_MS);
}, [versusGarbage]);

// ---- 入力アクション (キーボード・タップボタン共通) ----
const doMove = useCallback((dx: -1 | 1): boolean => {
const eng = engineRef.current;
if (!eng || phaseRef.current!== "playing" || versusLockedRef.current) return false;
const ok = eng.move(dx);
if (ok) playTetrisSfx("move");
return ok;
}, []);

const doRotate = useCallback((dir: 1 | -1): boolean => {
const eng = engineRef.current;
if (!eng || phaseRef.current!== "playing" || versusLockedRef.current) return false;
const ok = eng.rotate(dir);
if (ok) playTetrisSfx("rotate");
return ok;
}, []);

const doRotate180 = useCallback((): boolean => {
const eng = engineRef.current;
if (!eng || phaseRef.current!== "playing" || versusLockedRef.current) return false;
const ok = eng.rotate180();
if (ok) playTetrisSfx("rotate");
return ok;
}, []);

const doSoftDrop = useCallback((): boolean => {
const eng = engineRef.current;
if (!eng || phaseRef.current!== "playing" || versusLockedRef.current) return false;
return eng.softDrop();
}, []);

const doHardDrop = useCallback(() => {
const eng = engineRef.current;
if (!eng || phaseRef.current!== "playing" || versusLockedRef.current) return;
const ev = eng.hardDrop();
if (ev) handleLockEvent(ev);
}, [handleLockEvent]);

const doHold = useCallback(() => {
const eng = engineRef.current;
if (!eng || phaseRef.current!== "playing" || versusLockedRef.current) return;
if (eng.hold()) playTetrisSfx("hold");
}, []);

// 長押しの開始・終了 (←→・↓)。最新に押した左右方向を優先する。
const pressDir = useCallback(
(dx: -1 | 1) => {
if (versusLockedRef.current) return;
const now = performance.now();
doMove(dx);
const h = heldRef.current;
if (dx === -1) h.left = { since: now, last: now};
else h.right = { since: now, last: now};
h.lastDir = dx;
},
[doMove],
);
const releaseDir = useCallback((dx: -1 | 1) => {
const h = heldRef.current;
if (dx === -1) h.left = null;
else h.right = null;
if (h.lastDir === dx) h.lastDir = h.left? -1: h.right? 1: null;
}, []);
const pressDown = useCallback(() => {
if (versusLockedRef.current) return;
const now = performance.now();
// ソフトドロップは押した瞬間から一定速度で落ちる (2026-12-15)。
// 以前は 1 マス落ちてから DAS 150ms 待って連続落下していた。
// 速度を 0ms に設定した人だけ、押した瞬間に接地位置まで落ちる
// (固定はしない。ロックディレイは従来通り)。
if (handlingRef.current.softDropMs <= 0) {
while (doSoftDrop()) { /* 接地まで */ }
} else {
doSoftDrop();
}
heldRef.current.down = { since: now, last: now};
}, [doSoftDrop]);
const releaseDown = useCallback(() => {
heldRef.current.down = null;
}, []);

// ---- メインループ (requestAnimationFrame 1 つだけ) ----
useEffect(() => {
let raf = 0;
const loop = (now: number) => {
raf = requestAnimationFrame(loop);
const eng = engineRef.current;
if (!eng) return;
// DAS / ARR の自動リピート (プレイ中のみ。勝敗決定後は凍結)。
if (phaseRef.current === "playing" && !versusLockedRef.current) {
const h = heldRef.current;
const hd = handlingRef.current;
if (h.lastDir!== null) {
const held = h.lastDir === -1? h.left: h.right;
if (held) {
const r = tetrisRepeatSteps(now, held.since, held.last, hd.dasMs, hd.arrMs);
held.last = r.last;
let moved = false;
for (let i = 0; i < r.steps; i++) {
if (!eng.move(h.lastDir)) break;
moved = true;
}
if (moved) playTetrisSfx("move");
}
}
if (h.down) {
// ソフトドロップに DAS は付けない (押した時刻から一定間隔)。
const r = tetrisRepeatSteps(now, h.down.since, h.down.last, 0, hd.softDropMs);
h.down.last = r.last;
for (let i = 0; i < r.steps; i++) {
if (!eng.softDrop()) break;
}
}
}
// 重力・固定。LockEvent が返ったときだけ音・フラッシュ・HUD を更新。
// 勝敗決定後 (locked) は tick 自体を止め、盤面をそのまま凍らせる。
const ev = versusLockedRef.current ? null : eng.tick(now);
if (ev) handleLockEvent(ev);
// 毎フレームのスナップショット生成 (盤面コピー + ゴースト計算) は、
// 状態が変わったフレームだけにする。署名は配列も文字列も作らない。
const phaseNow = eng.currentPhase;
const key = eng.stateKey();
const flashing = now < flashRef.current.until;
const v = versusRef.current;
const sendDue = !!v && phaseNow === "playing" && now - lastVersusSentRef.current >= VERSUS_SNAPSHOT_MS;
const phaseChanged = phaseNow!== prevPhaseRef.current;
const changed = key!== lastSigRef.current;
if (!phaseChanged &&!changed &&!flashing &&!sendDue) return;
const snap = eng.getSnapshot();
// フェーズ変化 (over への遷移で 1 回だけ報告)。
if (phaseChanged) {
prevPhaseRef.current = snap.phase;
setPhase(snap.phase);
if (versusRef.current) versusRef.current.onPhaseChange(snap.phase);
else if (snap.phase === "over") reportGameOver();
}
// 対戦中は自分のスナップショットを 100ms 間隔で送る (契約の 10Hz 上限)。
if (v && phaseRef.current === "playing" && now - lastVersusSentRef.current >= VERSUS_SNAPSHOT_MS) {
lastVersusSentRef.current = now;
v.onSnapshot(snap);
}
// 描画: 署名が変わったフレーム＋フラッシュ中だけ描く。
if (changed || flashing) {
lastSigRef.current = key;
const alpha = flashing
? Math.max(0, (flashRef.current.until - now) / FLASH_MS) * 0.85
: 0;
drawBoard(boardRef.current, snap, flashRef.current.rows, alpha);
const holdSig = `${snap.hold?? "-"}|${snap.canHold}`;
if (holdSig!== lastHoldSigRef.current) {
lastHoldSigRef.current = holdSig;
drawHold(holdRef.current, snap.hold, snap.canHold);
}
const nextSig = snap.next.join("");
if (nextSig!== lastNextSigRef.current) {
lastNextSigRef.current = nextSig;
drawNext(nextRef.current, snap.next);
}
}
};
raf = requestAnimationFrame(loop);
return () => cancelAnimationFrame(raf);
}, [handleLockEvent, reportGameOver, setPhase]);

/** キー設定の更新 (保存つき)。キーボード effect より前で定義すること
 * (effect の依存配列で使うため。後だと TDZ エラーになる)。 */
const updateBindings = useCallback((next: TetrisKeyMap) => {
  saveTetrisKeys(next);
  setBindings(next);
}, []);

/** ハンドリング設定の更新 (範囲内に丸めて保存つき)。 */
const updateHandling = useCallback((patch: Partial<TetrisHandling>) => {
  setHandling((prev) => {
    const next = normalizeTetrisHandling({ ...prev, ...patch });
    saveTetrisHandling(next);
    return next;
  });
}, []);

// ---- キーボード (キー設定に従う) ----
useEffect(() => {
const onKeyDown = (e: KeyboardEvent) => {
// モード選択・オンライン画面 (外側のインスタンス) ではゲーム操作を受け付けない。
// 対戦中の盤面は versus 埋め込みの別インスタンスが受け持つ。
if (!versusRef.current && modeRef.current !== "solo" && !(modeRef.current === "select" && (settingsOpenRef.current || helpOpenRef.current))) return;
const target = e.target as HTMLElement | null;
if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT")) return;
// キー設定のキャプチャ中: 押したキーをそのアクションに割り当てる。
if (capturing) {
e.preventDefault();
if (e.repeat) return;
if (e.code === "Escape") {
setCapturing(null); // Esc はキャンセル (割り当てない)
return;
}
const b = bindingsRef.current;
if (b[capturing].includes(e.code)) {
setCapturing(null); // 既にそのアクションにあるキー
return;
}
const owner = findKeyOwner(b, e.code);
if (owner && owner !== capturing) {
// 他のアクションに割り当て済み: 置き換えるかキャンセルか選んでもらう。
setConflict({ action: capturing, code: e.code, from: owner });
} else {
updateBindings({ ...b, [capturing]: [...b[capturing], e.code] });
}
setCapturing(null);
return;
}
// 設定・ヘルプを開いている間はゲーム操作を受け付けない (Esc で閉じる)。
if (settingsOpen || helpOpen) {
if (e.code === "Escape") {
setSettingsOpen(false);
setHelpOpen(false);
}
return;
}
const b = bindingsRef.current;
// 割り当て済みのキーでのページスクロールを防ぐ (Space・矢印キーなど)。
if (
b.left.includes(e.code) ||
b.right.includes(e.code) ||
b.softDrop.includes(e.code) ||
b.rotateCW.includes(e.code) ||
b.rotateCCW.includes(e.code) ||
b.rotate180.includes(e.code) ||
b.hardDrop.includes(e.code) ||
b.hold.includes(e.code) ||
b.pause.includes(e.code)
) {
e.preventDefault();
}
if (e.repeat) return; // 長押しリピートは自前の DAS / ARR で管理する。
if (b.left.includes(e.code)) pressDir(-1);
else if (b.right.includes(e.code)) pressDir(1);
else if (b.softDrop.includes(e.code)) pressDown();
else if (b.rotateCW.includes(e.code)) doRotate(1);
else if (b.rotateCCW.includes(e.code)) doRotate(-1);
else if (b.rotate180.includes(e.code)) doRotate180();
else if (b.hardDrop.includes(e.code)) doHardDrop();
else if (b.hold.includes(e.code)) doHold();
else if (b.pause.includes(e.code)) { if (!versusRef.current) togglePause(); }
else if (e.code === "KeyR") {
if (versusRef.current) return;
if (phaseRef.current === "idle" || phaseRef.current === "over") startGame();
else restart();
} else if (e.code === "Enter") {
if (versusRef.current) return;
if (phaseRef.current === "idle" || phaseRef.current === "over") startGame();
}
};
const onKeyUp = (e: KeyboardEvent) => {
const b = bindingsRef.current;
if (b.left.includes(e.code)) releaseDir(-1);
else if (b.right.includes(e.code)) releaseDir(1);
else if (b.softDrop.includes(e.code)) releaseDown();
};
// ウィンドウからフォーカスが外れたら一時停止する (誤って進まないように)。
// フォーカスが外れている間の keyup は届かないため、押しっぱなし扱いが残って
// 戻ったときに勝手に動き続ける。外れたら必ず長押し状態を捨てる (対戦中も)。
const clearHeld = () => {
const h = heldRef.current;
h.left = null;
h.right = null;
h.down = null;
h.lastDir = null;
};
const onBlur = () => {
clearHeld();
if (phaseRef.current === "playing") togglePause();
};
const onVisibility = () => {
if (document.hidden) clearHeld();
};
window.addEventListener("keydown", onKeyDown);
window.addEventListener("keyup", onKeyUp);
window.addEventListener("blur", onBlur);
document.addEventListener("visibilitychange", onVisibility);
return () => {
window.removeEventListener("keydown", onKeyDown);
window.removeEventListener("keyup", onKeyUp);
window.removeEventListener("blur", onBlur);
document.removeEventListener("visibilitychange", onVisibility);
};
}, [pressDir, releaseDir, pressDown, releaseDown, doRotate, doRotate180, doHardDrop, doHold, togglePause, startGame, restart, capturing, settingsOpen, helpOpen, updateBindings]);

const toggleMute = () => {
const next =!muted;
setTetrisMuted(next);
setMutedState(next);
};

/** アクションからキーを1つ外す (最後の1つは外せない)。 */
const removeKey = useCallback(
  (action: TetrisAction, code: string) => {
    const b = bindingsRef.current;
    if (b[action].length <= 1) return;
    updateBindings({ ...b, [action]: b[action].filter((c) => c !== code) });
  },
  [updateBindings],
);

/** キー設定をデフォルトに戻す。 */
const resetBindings = useCallback(() => {
  updateBindings(cloneTetrisKeys(DEFAULT_TETRIS_KEYS));
  setCapturing(null);
  setConflict(null);
}, [updateBindings]);

/** 重複キーの「置き換える」を選んだとき: 元のアクションから外してこちらに付ける。 */
const resolveConflictReplace = useCallback(() => {
  if (!conflict) return;
  const b = bindingsRef.current;
  // 元のアクションの唯一のキーは置き換えられない (UI 側でもボタンを出さない)。
  if (b[conflict.from].length <= 1) return;
  const next = { ...b };
  next[conflict.from] = b[conflict.from].filter((c) => c !== conflict.code);
  next[conflict.action] = [...b[conflict.action], conflict.code];
  updateBindings(next);
  setConflict(null);
}, [conflict, updateBindings]);

/** BGM の音量変更 (効果音と別。保存つき)。 */
const changeBgmVolume = useCallback((v: number) => {
  setTetrisBgmVolume(v);
  setBgmVolumeState(v);
}, []);

/** 設定パネルを開く (プレイ中なら一時停止してから開く)。 */
const openSettings = useCallback(() => {
  if (phaseRef.current === "playing") togglePause();
  setHelpOpen(false);
  setCapturing(null);
  setConflict(null);
  setSettingsOpen(true);
}, [togglePause]);

/** ヘルプを開く (プレイ中なら一時停止してから開く)。 */
const openHelp = useCallback(() => {
  if (phaseRef.current === "playing") togglePause();
  setSettingsOpen(false);
  setHelpOpen(true);
}, [togglePause]);

// 画面を離れたら BGM を止める (アンマウント時)。
useEffect(() => () => {
  stopTetrisBgm();
}, []);

const isNewBestLive = hud.score > 0 && hud.score > best;

const settingsPanel = (
<>
{settingsOpen && (
<div className="absolute inset-0 z-20 flex flex-col items-center justify-start gap-4 overflow-y-auto overscroll-contain rounded-2xl bg-black/85 p-4">
<div className="flex w-full items-center justify-between">
<h3 className="text-base font-black">⚙ 設定</h3>
<button
type="button"
onClick={() => setSettingsOpen(false)}
className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-white/80 hover:bg-white/20"
>
✕ 閉じる
</button>
</div>
{/* BGM の音量 (効果音と別) */}
<div className="w-full rounded-xl bg-white/5 p-3">
<div className="flex items-center justify-between text-sm font-bold">
<span>🎵 BGMの音量</span>
<span className="tabular-nums">{Math.round(bgmVolume * 100)}%</span>
</div>
<input
type="range"
min={0}
max={100}
value={Math.round(bgmVolume * 100)}
onChange={(e) => changeBgmVolume(Number(e.target.value) / 100)}
className="mt-2 w-full"
aria-label="BGMの音量"
/>
<p className="mt-1 text-[11px] leading-relaxed text-white/60">
0% で BGM オフ。🔊ボタンで効果音と一緒に消せます。
</p>
</div>
{/* ハンドリング設定 (DAS / ARR / ソフトドロップ速度) */}
<div className="w-full rounded-xl bg-white/5 p-3">
<div className="flex items-center justify-between">
<span className="text-sm font-bold">🎚️ 操作感 (DAS / ARR)</span>
<button
type="button"
onClick={() => updateHandling({ ...DEFAULT_TETRIS_HANDLING })}
className="rounded-full bg-white/10 px-2.5 py-1 text-[11px] font-bold text-white/80 hover:bg-white/20"
>
デフォルトに戻す
</button>
</div>
{([
["dasMs", "DAS (長押しで動き出すまで)", "小さいほど長押しが早く効く"],
["arrMs", "ARR (動き続ける間隔)", "0ms で壁まで一気に移動"],
["softDropMs", "ソフトドロップ (1マスの間隔)", "0ms で押した瞬間に接地まで落下"],
] as const).map(([key, label, hint]) => (
<div key={key} className="mt-3">
<div className="flex items-center justify-between text-xs font-bold">
<span>{label}</span>
<span className="tabular-nums">
{handling[key] === 0 && key !== "dasMs" ? "即時 (0ms)" : `${handling[key]}ms`}
</span>
</div>
<input
type="range"
min={TETRIS_HANDLING_RANGES[key].min}
max={TETRIS_HANDLING_RANGES[key].max}
step={key === "dasMs" ? 5 : 1}
value={handling[key]}
onChange={(e) => updateHandling({ [key]: Number(e.target.value) })}
className="mt-1 w-full"
aria-label={label}
/>
<p className="text-[11px] leading-relaxed text-white/60">{hint}</p>
</div>
))}
<p className="mt-2 text-[11px] leading-relaxed text-white/60">
デフォルトは DAS 120ms / ARR 20ms / ソフトドロップ 20ms。設定はこの端末に保存されます。
</p>
</div>
{/* キー設定 */}
<div className="w-full rounded-xl bg-white/5 p-3">
<div className="flex items-center justify-between">
<span className="text-sm font-bold">⌨️ キー設定</span>
<button
type="button"
onClick={resetBindings}
className="rounded-full bg-white/10 px-2.5 py-1 text-[11px] font-bold text-white/80 hover:bg-white/20"
>
デフォルトに戻す
</button>
</div>
{TETRIS_ACTION_ORDER.map((a) => (
<div key={a} className="mt-2.5 flex items-center justify-between gap-2">
<span className="shrink-0 text-xs">{TETRIS_ACTION_LABELS[a]}</span>
<div className="flex flex-wrap items-center justify-end gap-1">
{bindings[a].map((code) => (
<span
key={code}
className="flex items-center gap-1 rounded-md bg-white/10 px-2 py-1 text-xs font-bold"
>
{keyLabel(code)}
{bindings[a].length > 1 && (
<button
type="button"
onClick={() => removeKey(a, code)}
aria-label={`${TETRIS_ACTION_LABELS[a]}の${keyLabel(code)}を外す`}
className="text-white/50 hover:text-white"
>
×
</button>
)}
</span>
))}
<button
type="button"
onClick={() => {
setConflict(null);
setCapturing(capturing === a ? null : a);
}}
className="rounded-md bg-cyan-500/20 px-2 py-1 text-xs font-bold text-cyan-300 hover:bg-cyan-500/30"
>
{capturing === a ? "キーを押してね… (Escでやめる)" : "＋ 追加"}
</button>
</div>
</div>
))}
{conflict && (
<div className="mt-3 rounded-lg bg-amber-500/20 p-2.5 text-xs leading-relaxed">
<p>
「{keyLabel(conflict.code)}」はすでに「{TETRIS_ACTION_LABELS[conflict.from]}」に割り当てられています。
</p>
{bindings[conflict.from].length > 1 ? (
<div className="mt-2 flex gap-2">
<button
type="button"
onClick={resolveConflictReplace}
className="rounded-full bg-amber-400 px-3 py-1 text-xs font-black text-amber-950"
>
置き換える
</button>
<button
type="button"
onClick={() => setConflict(null)}
className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold"
>
キャンセル
</button>
</div>
) : (
<div className="mt-2 flex items-center gap-2">
<p className="text-white/75">
「{TETRIS_ACTION_LABELS[conflict.from]}」の唯一のキーなので置き換えられません。
</p>
<button
type="button"
onClick={() => setConflict(null)}
className="shrink-0 rounded-full bg-white/10 px-3 py-1 text-xs font-bold"
>
キャンセル
</button>
</div>
)}
</div>
)}
<p className="mt-2 text-[11px] leading-relaxed text-white/60">
設定は保存され、次回もそのまま使えます。追加は「＋ 追加」を押してからキーを押してください。
</p>
</div>
</div>
)}
</>
);

// モード選択画面 (ソロ / オンライン対戦)。
// 入口の見た目だけ: 大きなタイトル + ミノ色の帯 + 大きめの主ボタン
// (他ゲームの入口と共通の言語。CSS のみで操作感には触らない)。
if (!versus && mode === "select") {
return (
<div className="relative mx-auto w-full max-w-[560px] overflow-hidden rounded-3xl border border-white/10 bg-gradient-to-b from-slate-800/90 via-slate-900/90 to-slate-950/95 px-4 pb-7 pt-8 text-center text-white shadow-2xl sm:px-6">
<div aria-hidden className="mx-auto mb-5 flex w-fit gap-1">
{["bg-cyan-400", "bg-yellow-400", "bg-purple-500", "bg-green-400", "bg-red-500", "bg-blue-500", "bg-orange-400"].map((c) => (
<span key={c} className={`h-3 w-3 rounded-[3px] shadow-[inset_0_2px_0_rgba(255,255,255,0.35)] ${c}`} />
))}
</div>
<h2 className="text-5xl font-black italic leading-none tracking-tight drop-shadow-[0_4px_0_rgba(0,0,0,0.45)] sm:text-6xl">
<span className="text-cyan-400">T</span>
<span className="text-yellow-400">E</span>
<span className="text-purple-400">T</span>
<span className="text-green-400">R</span>
<span className="text-red-400">I</span>
<span className="text-orange-400">S</span>
</h2>
<p className="mt-2 text-xs font-black tracking-[0.6em] text-white/70">テトリス</p>
{best > 0 && (
<p className="mx-auto mt-4 w-fit rounded-full bg-white/10 px-3.5 py-1 text-xs font-bold text-white/85">
ベスト <span className="font-black tabular-nums text-amber-300">{best}</span>
</p>
)}
<div className="mt-7 flex flex-col items-center gap-3">
<button
type="button"
onClick={() => setMode("solo")}
className="min-h-[56px] w-full max-w-[340px] rounded-2xl bg-gradient-to-b from-cyan-400 to-sky-600 px-6 text-base font-black text-white shadow-lg shadow-cyan-500/30 transition hover:brightness-110 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-cyan-300/70 active:scale-[0.98] motion-safe:hover:-translate-y-0.5"
>
▶ ソロ
</button>
<button
type="button"
onClick={() => setMode("online")}
className="min-h-[56px] w-full max-w-[340px] rounded-2xl border border-white/15 bg-white/10 px-6 text-base font-black text-white transition hover:bg-white/20 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-white/40 active:scale-[0.98] motion-safe:hover:-translate-y-0.5"
>
⚔️ オンライン対戦
</button>
<button
type="button"
onClick={() => setMode("cpu")}
className="min-h-[56px] w-full max-w-[340px] rounded-2xl border border-white/15 bg-white/10 px-6 text-base font-black text-white transition hover:bg-white/20 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-white/40 active:scale-[0.98] motion-safe:hover:-translate-y-0.5"
>
🤖 CPU対戦
</button>
<div className="flex w-full max-w-[340px] items-center justify-center gap-2">
<button
type="button"
onClick={() => {
  setHelpOpen(false);
  setCapturing(null);
  setConflict(null);
  setSettingsOpen(true);
}}
className="min-h-[44px] flex-1 rounded-xl border border-white/10 bg-white/5 px-4 text-sm font-bold text-white/85 transition hover:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50 active:scale-[0.98]"
>
⚙ 設定
</button>
<button
type="button"
onClick={() => {
  setSettingsOpen(false);
  setHelpOpen(true);
}}
className="min-h-[44px] flex-1 rounded-xl border border-white/10 bg-white/5 px-4 text-sm font-bold text-white/85 transition hover:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50 active:scale-[0.98]"
>
？ 操作方法
</button>
</div>
</div>
{settingsPanel}
{helpOpen && (
<div className="absolute inset-0 z-20 flex flex-col items-center justify-start gap-4 overflow-y-auto overscroll-contain rounded-3xl bg-black/85 p-4 text-left">
<div className="flex w-full items-center justify-between">
<h3 className="text-base font-black">？ 操作方法</h3>
<button
type="button"
onClick={() => setHelpOpen(false)}
className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-white/80 hover:bg-white/20"
>
✕ 閉じる
</button>
</div>
<ControlsTable bindings={bindings} />
</div>
)}
</div>
);
}

// CPU 対戦画面。
if (!versus && mode === "cpu") {
return <TetrisCpu onExit={() => setMode("select")} />;
}

// オンライン対戦画面 (モード選択から / 招待リンクから)。
if (!versus && mode === "online") {
return (
<TetrisOnline
initialRoomCode={initialRoomCodeRef.current}
onExit={() => setMode("select")}
/>
);
}

return (
<div className="relative mx-auto w-full max-w-[560px] rounded-2xl bg-slate-900/80 p-4 text-white shadow-xl sm:p-5">
<div className="flex items-start justify-between gap-3">
<div>
<h2 className="text-lg font-black">🧱 テトリス</h2>
</div>
<div className="flex shrink-0 items-center gap-2">
{!versus && isNewBestLive && (
<span className="rounded-full bg-amber-400 px-2.5 py-1 text-xs font-black text-amber-950">
NEW BEST!
</span>
)}
<button
type="button"
onClick={openHelp}
aria-label="操作方法を見る"
className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-white/80 hover:bg-white/20"
>
？
</button>
<button
type="button"
onClick={openSettings}
aria-label="設定を開く"
className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-white/80 hover:bg-white/20"
>
⚙ 設定
</button>
<button
type="button"
onClick={toggleMute}
aria-label={muted? "音を出す": "ミュート"}
className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-white/80 hover:bg-white/20"
>
{muted? "🔇 ミュート中": "🔊 音あり"}
</button>
{!versus && (
<button
type="button"
onClick={goToOnline}
title="ソロをやめてオンライン対戦へ (進行中のゲームは放棄として1敗になります)"
className="rounded-full bg-cyan-500 px-3 py-1 text-xs font-black text-white hover:bg-cyan-400"
>
⚔️ オンライン対戦
</button>
)}
<button
type="button"
onClick={togglePause}
disabled={!!versus || (phase!== "playing" && phase!== "paused")}
aria-label={phase === "paused"? "つづける": "一時停止"}
className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-white/80 hover:bg-white/20 disabled:opacity-40"
>
{phase === "paused"? "▶ つづける": "⏸ 一時停止"}
</button>
</div>
</div>

{/* HUD (LockEvent・フェーズ変化のときだけ更新される) */}
<div className="mt-3 grid grid-cols-4 gap-2 text-center">
<div className="rounded-xl bg-white/5 px-2 py-2">
<div className="text-xs text-white/70">スコア</div>
<div className="text-2xl font-black tabular-nums">{hud.score}</div>
</div>
<div className="rounded-xl bg-white/5 px-2 py-2">
<div className="text-xs text-white/70">ベスト</div>
<div className="text-2xl font-black tabular-nums">{Math.max(best, hud.score)}</div>
</div>
<div className="rounded-xl bg-white/5 px-2 py-2">
<div className="text-xs text-white/70">レベル</div>
<div className="text-2xl font-black tabular-nums text-cyan-300">{hud.level}</div>
</div>
<div className="rounded-xl bg-white/5 px-2 py-2">
<div className="text-xs text-white/70">ライン</div>
<div className="text-2xl font-black tabular-nums">{hud.lines}</div>
</div>
</div>
<div className="mt-2 flex items-center justify-center gap-3 text-xs font-bold text-white/75 min-h-[1rem]">
{hud.combo >= 2 && <span className="text-amber-300">{hud.combo}コンボ！</span>}
{hud.b2b && <span className="text-cyan-300">B2B</span>}
{hud.lastClear && <span className="text-emerald-300">{hud.lastClear}</span>}
{phase === "paused" && <span>一時停止中</span>}
</div>

{/* 盤面＋ホールド / NEXT */}
<div className="mt-2 flex items-start justify-center gap-3">
<div className="w-[72px] shrink-0 text-center">
<div className="text-xs font-bold text-white/70">ホールド</div>
<canvas
ref={holdRef}
width={4 * MINI}
height={2 * MINI}
className="mx-auto mt-1 block rounded-lg bg-black/30"
aria-label="ホールド中のブロック"
/>
{!versus && (phase === "playing" || phase === "paused") && (
<button
type="button"
onClick={() => restart()}
title="進行中のゲームをやめて最初から (放棄として1敗になります)"
className="mt-3 rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-white/80 hover:bg-white/20"
>
↺ 最初から
</button>
)}
</div>
<div className="relative shrink-0">
<canvas
ref={boardRef}
width={BOARD_W}
height={BOARD_H}
className="block rounded-xl border border-white/10"
aria-label="テトリスの画面"
/>
{phase === "idle" && !versus && (
<div className="absolute inset-0 flex flex-col items-center gap-3 overflow-y-auto overscroll-contain rounded-xl bg-black/65 p-3 [justify-content:safe_center]">
<p aria-hidden className="text-3xl font-black italic leading-none tracking-tight drop-shadow-[0_3px_0_rgba(0,0,0,0.5)]">
<span className="text-cyan-400">T</span>
<span className="text-yellow-400">E</span>
<span className="text-purple-400">T</span>
<span className="text-green-400">R</span>
<span className="text-red-400">I</span>
<span className="text-orange-400">S</span>
</p>
<div className="flex flex-wrap items-center justify-center gap-1.5 text-[11px] font-bold">
<span className="rounded-full bg-cyan-500/25 px-2.5 py-1 text-cyan-200">目標 {WIN_SCORE.toLocaleString("ja-JP")}</span>
{best > 0 && (
<span className="rounded-full bg-white/10 px-2.5 py-1 text-white/85">
ベスト <span className="font-black tabular-nums text-amber-300">{best}</span>
</span>
)}
</div>
<button
type="button"
onClick={startGame}
className="min-h-[52px] w-full max-w-[200px] rounded-2xl bg-gradient-to-b from-cyan-400 to-sky-600 px-6 text-base font-black text-white shadow-lg shadow-cyan-500/30 transition hover:brightness-110 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-cyan-300/70 active:scale-[0.98] motion-safe:hover:-translate-y-0.5"
>
▶ はじめる
</button>
{/* 操作説明は開始画面の下側に寄せ、入口ではタイトルと開始を主役にする
(ポーズ画面・？ヘルプにも同じ表がある)。 */}
<div className="mt-1 opacity-80">
<ControlsTable bindings={bindings} />
</div>
</div>
)}
{phase === "paused" && !versus && (
<div className="absolute inset-0 flex flex-col items-center gap-3 overflow-y-auto overscroll-contain rounded-xl bg-black/60 p-3 [justify-content:safe_center]">
<p className="text-lg font-black">一時停止中</p>
<ControlsTable bindings={bindings} />
<button
type="button"
onClick={togglePause}
className="rounded-full bg-cyan-500 px-6 py-2 text-sm font-black text-white hover:bg-cyan-400"
>
つづける
</button>
<button
type="button"
onClick={goToOnline}
className="rounded-full bg-white/10 px-6 py-2 text-sm font-bold text-white hover:bg-white/20"
>
⚔️ オンライン対戦へ
</button>
</div>
)}
{phase === "over" && !versus && (
<div className="absolute inset-0 flex flex-col items-center gap-2 overflow-y-auto overscroll-contain rounded-xl bg-black/70 p-3 [justify-content:safe_center]">
<p className="text-lg font-black">ゲームオーバー</p>
<p className="text-sm text-white/80">
スコア <span className="text-xl font-black text-white tabular-nums">{hud.score}</span>
</p>
<p className="text-xs text-white/75">ベスト: {Math.max(best, hud.score)}</p>
<p className="text-xs text-white/75">ライン: {hud.lines} / レベル: {hud.level}</p>
{hud.score >= WIN_SCORE && (
<p className="rounded-full bg-emerald-400 px-3 py-1 text-xs font-black text-emerald-950">
🎉 デイリー達成！
</p>
)}
<button
type="button"
onClick={startGame}
className="mt-2 rounded-full bg-cyan-500 px-6 py-2 text-sm font-black text-white hover:bg-cyan-400"
>
もう一度
</button>
<button
type="button"
onClick={goToOnline}
className="rounded-full bg-white/10 px-6 py-2 text-sm font-bold text-white hover:bg-white/20"
>
⚔️ オンライン対戦へ
</button>
</div>
)}
</div>
<div className="w-[72px] shrink-0 text-center">
<div className="text-xs font-bold text-white/70">NEXT</div>
<canvas
ref={nextRef}
width={4 * MINI}
height={10 * MINI}
className="mx-auto mt-1 block rounded-lg bg-black/30"
aria-label="次のブロック"
/>
</div>
</div>

{/* スマホ用タップボタン (←→・↓ は長押しで DAS/ARR リピート) */}
<div className="mx-auto mt-4 grid max-w-[340px] grid-cols-4 gap-2 sm:hidden" aria-label="テトリスの操作ボタン">
<button
type="button"
aria-label="左へ移動"
onPointerDown={(e) => {
e.preventDefault();
try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 非対応でも動く */ }
pressDir(-1);
}}
onPointerUp={() => releaseDir(-1)}
onPointerLeave={() => releaseDir(-1)}
onPointerCancel={() => releaseDir(-1)}
onContextMenu={(e) => e.preventDefault()}
className="flex h-12 touch-none select-none [-webkit-tap-highlight-color:transparent] items-center justify-center rounded-xl bg-white/10 text-lg font-black active:bg-cyan-500"
>
◀
</button>
<button
type="button"
aria-label="右へ移動"
onPointerDown={(e) => {
e.preventDefault();
try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 非対応でも動く */ }
pressDir(1);
}}
onPointerUp={() => releaseDir(1)}
onPointerLeave={() => releaseDir(1)}
onPointerCancel={() => releaseDir(1)}
onContextMenu={(e) => e.preventDefault()}
className="flex h-12 touch-none select-none [-webkit-tap-highlight-color:transparent] items-center justify-center rounded-xl bg-white/10 text-lg font-black active:bg-cyan-500"
>
▶
</button>
<button
type="button"
aria-label="ソフトドロップ"
onPointerDown={(e) => {
e.preventDefault();
try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 非対応でも動く */ }
pressDown();
}}
onPointerUp={releaseDown}
onPointerLeave={releaseDown}
onPointerCancel={releaseDown}
onContextMenu={(e) => e.preventDefault()}
className="flex h-12 touch-none select-none [-webkit-tap-highlight-color:transparent] items-center justify-center rounded-xl bg-white/10 text-lg font-black active:bg-cyan-500"
>
▼
</button>
<button
type="button"
aria-label="回転"
onPointerDown={(e) => {
e.preventDefault();
doRotate(1);
}}
onContextMenu={(e) => e.preventDefault()}
className="flex h-12 touch-none select-none [-webkit-tap-highlight-color:transparent] items-center justify-center rounded-xl bg-white/10 text-lg font-black active:bg-cyan-500"
>
⟳
</button>
<button
type="button"
aria-label="逆回転"
onPointerDown={(e) => {
e.preventDefault();
doRotate(-1);
}}
onContextMenu={(e) => e.preventDefault()}
className="flex h-12 touch-none select-none [-webkit-tap-highlight-color:transparent] items-center justify-center rounded-xl bg-white/10 text-lg font-black active:bg-cyan-500"
>
⟲
</button>
<button
type="button"
aria-label="180度回転"
onPointerDown={(e) => {
e.preventDefault();
doRotate180();
}}
onContextMenu={(e) => e.preventDefault()}
className="flex h-12 touch-none select-none [-webkit-tap-highlight-color:transparent] items-center justify-center rounded-xl bg-white/10 text-lg font-black active:bg-cyan-500"
>
⟲⟳
</button>
<button
type="button"
aria-label="ハードドロップ"
onPointerDown={(e) => {
e.preventDefault();
doHardDrop();
}}
onContextMenu={(e) => e.preventDefault()}
className="flex h-12 touch-none select-none [-webkit-tap-highlight-color:transparent] items-center justify-center rounded-xl bg-white/10 text-lg font-black active:bg-cyan-500"
>
⤓
</button>
<button
type="button"
aria-label="ホールド"
onPointerDown={(e) => {
e.preventDefault();
doHold();
}}
onContextMenu={(e) => e.preventDefault()}
className="flex h-12 touch-none select-none [-webkit-tap-highlight-color:transparent] items-center justify-center rounded-xl bg-white/10 text-sm font-black active:bg-cyan-500"
>
ホールド
</button>
</div>

{!versus && (
<div className="mt-3 flex items-center justify-center gap-2">
{phase === "idle" || phase === "over"? (
<button
type="button"
onClick={startGame}
className="rounded-full bg-cyan-500 px-5 py-2 text-sm font-black text-white hover:bg-cyan-400"
>
▶ {phase === "over"? "もう一度": "はじめる"}
</button>
): phase === "playing"? (
<button
type="button"
onClick={togglePause}
className="rounded-full bg-white/10 px-5 py-2 text-sm font-bold hover:bg-white/20"
>
⏸ 一時停止
</button>
): (
<button
type="button"
onClick={togglePause}
className="rounded-full bg-cyan-500 px-5 py-2 text-sm font-black text-white hover:bg-cyan-400"
>
▶ つづける
</button>
)}
</div>
)}

{/* 設定パネル */}
{settingsPanel}

{/* ヘルプ (操作方法) */}
{helpOpen && (
<div className="absolute inset-0 z-20 flex flex-col items-center justify-start gap-4 overflow-y-auto overscroll-contain rounded-2xl bg-black/85 p-4">
<div className="flex w-full items-center justify-between">
<h3 className="text-base font-black">？ 操作方法</h3>
<button
type="button"
onClick={() => setHelpOpen(false)}
className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-white/80 hover:bg-white/20"
>
✕ 閉じる
</button>
</div>
<ControlsTable bindings={bindings} />
<div className="w-full max-w-[320px] text-[11px] leading-relaxed text-white/75">
<p>ラインを消すとスコアが入るよ。4ライン同時消し (テトリス) は高得点。コンボや B2B (連続テトリス) でもボーナスが付くよ。</p>
<p className="mt-2">キーの割り当ては ⚙ 設定から変えられるよ。</p>
</div>
</div>
)}
</div>
);
}

// 親 (TetrisOnline / TetrisCpu) は相手の盤面などで 10Hz 前後に再描画される。
// コールバックは親側で安定 (useCallback) なので、実際に使う値が変わったとき
// だけ再描画すれば足りる。盤面そのものは Canvas に直接描くため影響しない。
function areTetrisGamePropsEqual(a: TetrisGameProps, b: TetrisGameProps): boolean {
  if (a.initialMode !== b.initialMode || a.initialRoomCode !== b.initialRoomCode) return false;
  const x = a.versus;
  const y = b.versus;
  if (x === y) return true;
  if (!x || !y) return false;
  return (
    x.seed === y.seed &&
    x.startSignal === y.startSignal &&
    x.garbageSignal === y.garbageSignal &&
    x.locked === y.locked &&
    x.onLockEvent === y.onLockEvent &&
    x.onSnapshot === y.onSnapshot &&
    x.onPhaseChange === y.onPhaseChange
  );
}

// (引数の既定値 `= {}` があると memo が props 型を推論できないため明示する)
export default memo(
  TetrisGame as (props: TetrisGameProps) => ReactElement | null,
  areTetrisGamePropsEqual,
);
