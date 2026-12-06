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

import { useCallback, useEffect, useRef, useState} from "react";
import {
TetrisEngine,
COLS,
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
isTetrisMuted,
playTetrisSfx,
setTetrisMuted,
} from "@/lib/tetrisSound";

// 勝利ライン: スコア 10000 以上で "win"、未満で "draw"。
// Snake.tsx は WIN_SCORE=200 で win/draw を分けている。テトリスは
// 1 ゲームのスコアが数千〜数万になりやすいため 10000 をラインにした。
// 報告は Snake と同じくゲームオーバー時に 1 回だけ (#19 方式)。
const WIN_SCORE = 10000;

const CELL = 24;
const BOARD_W = COLS * CELL; // 240
const BOARD_H = VISIBLE_ROWS * CELL; // 480
const MINI = 18; // ホールド / NEXT 欄の 1 マス
const DAS_MS = 150; // キー長押し: 最初のリピートまでの遅延
const ARR_MS = 33; // キー長押し: リピート間隔
const FLASH_MS = 160; // ライン消去フラッシュの長さ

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

function drawBoard(
canvas: HTMLCanvasElement | null,
snap: TetrisSnapshot,
flashRows: ReadonlySet<number>,
flashAlpha: number,
): void {
const ctx = canvas?.getContext("2d");
if (!canvas ||!ctx) return;
ctx.clearRect(0, 0, BOARD_W, BOARD_H);
ctx.fillStyle = "#0b1220";
ctx.fillRect(0, 0, BOARD_W, BOARD_H);
// グリッド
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
// 固定ブロック (隠し行は描かない)
for (let r = HIDDEN_ROWS; r < TOTAL_ROWS; r++) {
const row = snap.board[r];
if (!row) continue;
for (let x = 0; x < COLS; x++) {
const c = row[x];
if (!c) continue;
drawCell(ctx, x * CELL, (r - HIDDEN_ROWS) * CELL, CELL, TETRIS_COLORS[c]);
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

/** 描画スキップ判定用の軽い署名 (盤面＋ピース＋フェーズ)。 */
function boardSig(snap: TetrisSnapshot): string {
let s = `${snap.phase}|`;
s += snap.active? `${snap.active.kind}${snap.active.rot},${snap.active.x},${snap.active.y}`: "none";
s += `|${snap.ghostY}|${snap.hold?? "-"}|${snap.next.join("")}|`;
for (const row of snap.board) {
for (const c of row) s += c? c[0]: ".";
}
return s;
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

export default function TetrisGame() {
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
const lastScoreRef = useRef(0);
const prevLevelRef = useRef(1);
// このゲームの結果はまだ 1 回も報告していない (Snake.tsx #19 と同じ)。
const reportedRef = useRef(false);
const flashRef = useRef<{ rows: Set<number>; until: number}>({ rows: new Set(), until: 0});
const lastSigRef = useRef("");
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
const s = lastScoreRef.current;
playTetrisSfx("gameover");
if (s > 0) {
// ベスト記録の更新 (ベスト更新時のみサーバーへも送られる)。
updateScoreRecord("tetris:score", s);
reportGameResult("tetris", s >= WIN_SCORE? "win": "draw", {
record: { key: "tetris:score", value: s},
});
setBest((b) => Math.max(b, s));
}
}, []);

/** LockEvent (固定・ライン消去) の共通処理: 音・フラッシュ・HUD。 */
const handleLockEvent = useCallback((ev: LockEvent) => {
lastScoreRef.current = ev.score;
// 音: 固定音は常時。消去があれば消去音 (4 ラインはテトリス音)。
if (ev.linesCleared >= 4) playTetrisSfx("tetris");
else if (ev.linesCleared > 0) playTetrisSfx("clear");
else playTetrisSfx("lock");
if (ev.level > prevLevelRef.current) playTetrisSfx("levelup");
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
lastSigRef.current = "";
next.start();
setHud({ score: 0, lines: 0, level: 1, combo: 0, b2b: false, lastClear: null});
setPhase("playing");
return;
}
if (phaseRef.current === "idle") {
reportedRef.current = false;
eng.start();
setPhase("playing");
} else if (phaseRef.current === "paused") {
eng.resume();
setPhase("playing");
}
}, [setPhase]);

/** 途中での「最初から」: Snake と同じく、進行中のゲームの放棄は
* 1 回だけ "lose" として報告する (スコアはランキングに入れない)。
* まだ何もしていないゲームは未報告のままリセットする。 */
const restart = useCallback(() => {
const p = phaseRef.current;
if ((p === "playing" || p === "paused") &&!reportedRef.current && lastScoreRef.current > 0) {
reportedRef.current = true;
reportGameResult("tetris", "lose");
}
const next = new TetrisEngine(makeSeed());
engineRef.current = next;
reportedRef.current = false;
prevLevelRef.current = 1;
lastScoreRef.current = 0;
flashRef.current = { rows: new Set(), until: 0};
lastSigRef.current = "";
lastHoldSigRef.current = "";
lastNextSigRef.current = "";
ensureTetrisAudio();
next.start();
setHud({ score: 0, lines: 0, level: 1, combo: 0, b2b: false, lastClear: null});
setPhase("playing");
}, [setPhase]);

const togglePause = useCallback(() => {
const eng = engineRef.current;
if (!eng) return;
if (phaseRef.current === "playing") {
eng.pause();
setPhase("paused");
} else if (phaseRef.current === "paused") {
eng.resume();
setPhase("playing");
}
}, [setPhase]);

// ---- 入力アクション (キーボード・タップボタン共通) ----
const doMove = useCallback((dx: -1 | 1): boolean => {
const eng = engineRef.current;
if (!eng || phaseRef.current!== "playing") return false;
const ok = eng.move(dx);
if (ok) playTetrisSfx("move");
return ok;
}, []);

const doRotate = useCallback((dir: 1 | -1): boolean => {
const eng = engineRef.current;
if (!eng || phaseRef.current!== "playing") return false;
const ok = eng.rotate(dir);
if (ok) playTetrisSfx("rotate");
return ok;
}, []);

const doSoftDrop = useCallback((): boolean => {
const eng = engineRef.current;
if (!eng || phaseRef.current!== "playing") return false;
return eng.softDrop();
}, []);

const doHardDrop = useCallback(() => {
const eng = engineRef.current;
if (!eng || phaseRef.current!== "playing") return;
const ev = eng.hardDrop();
if (ev) handleLockEvent(ev);
}, [handleLockEvent]);

const doHold = useCallback(() => {
const eng = engineRef.current;
if (!eng || phaseRef.current!== "playing") return;
if (eng.hold()) playTetrisSfx("hold");
}, []);

// 長押しの開始・終了 (←→・↓)。最新に押した左右方向を優先する。
const pressDir = useCallback(
(dx: -1 | 1) => {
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
const now = performance.now();
doSoftDrop();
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
// DAS / ARR の自動リピート (プレイ中のみ)。
if (phaseRef.current === "playing") {
const h = heldRef.current;
if (h.lastDir!== null) {
const held = h.lastDir === -1? h.left: h.right;
if (held && now - held.since >= DAS_MS && now - held.last >= ARR_MS) {
if (eng.move(h.lastDir)) playTetrisSfx("move");
held.last = now;
}
}
if (h.down && now - h.down.since >= DAS_MS && now - h.down.last >= ARR_MS) {
eng.softDrop();
h.down.last = now;
}
}
// 重力・固定。LockEvent が返ったときだけ音・フラッシュ・HUD を更新。
const ev = eng.tick(now);
if (ev) handleLockEvent(ev);
const snap = eng.getSnapshot();
// フェーズ変化 (over への遷移で 1 回だけ報告)。
if (snap.phase!== prevPhaseRef.current) {
prevPhaseRef.current = snap.phase;
setPhase(snap.phase);
if (snap.phase === "over") reportGameOver();
}
// 描画: 署名が変わったフレーム＋フラッシュ中だけ描く。
const sig = boardSig(snap);
const flashing = now < flashRef.current.until;
if (sig!== lastSigRef.current || flashing) {
lastSigRef.current = sig;
const alpha = flashing
? Math.max(0, (flashRef.current.until - now) / FLASH_MS) * 0.85
: 0;
drawBoard(boardRef.current, snap, flashRef.current.rows, alpha);
}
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
};
raf = requestAnimationFrame(loop);
return () => cancelAnimationFrame(raf);
}, [handleLockEvent, reportGameOver, setPhase]);

// ---- キーボード ----
useEffect(() => {
const onKeyDown = (e: KeyboardEvent) => {
const target = e.target as HTMLElement | null;
if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT")) return;
// Space・矢印キーでのページスクロールを防ぐ。
if (e.code === "Space" || e.code.startsWith("Arrow")) e.preventDefault();
if (e.repeat) return; // 長押しリピートは自前の DAS / ARR で管理する。
switch (e.code) {
case "ArrowLeft":
pressDir(-1);
break;
case "ArrowRight":
pressDir(1);
break;
case "ArrowDown":
pressDown();
break;
case "ArrowUp":
case "KeyX":
doRotate(1);
break;
case "KeyZ":
doRotate(-1);
break;
case "Space":
doHardDrop();
break;
case "KeyC":
case "ShiftLeft":
case "ShiftRight":
doHold();
break;
case "KeyP":
case "Escape":
togglePause();
break;
case "KeyR":
if (phaseRef.current === "idle" || phaseRef.current === "over") startGame();
else restart();
break;
case "Enter":
if (phaseRef.current === "idle" || phaseRef.current === "over") startGame();
break;
default:
break;
}
};
const onKeyUp = (e: KeyboardEvent) => {
switch (e.code) {
case "ArrowLeft":
releaseDir(-1);
break;
case "ArrowRight":
releaseDir(1);
break;
case "ArrowDown":
releaseDown();
break;
default:
break;
}
};
// ウィンドウからフォーカスが外れたら一時停止する (誤って進まないように)。
const onBlur = () => {
if (phaseRef.current === "playing") togglePause();
};
window.addEventListener("keydown", onKeyDown);
window.addEventListener("keyup", onKeyUp);
window.addEventListener("blur", onBlur);
return () => {
window.removeEventListener("keydown", onKeyDown);
window.removeEventListener("keyup", onKeyUp);
window.removeEventListener("blur", onBlur);
};
}, [pressDir, releaseDir, pressDown, releaseDown, doRotate, doHardDrop, doHold, togglePause, startGame, restart]);

const toggleMute = () => {
const next =!muted;
setTetrisMuted(next);
setMutedState(next);
};

const isNewBestLive = hud.score > 0 && hud.score > best;

return (
<div className="mx-auto w-full max-w-[560px] rounded-2xl bg-slate-900/80 p-4 text-white shadow-xl sm:p-5">
<div className="flex items-start justify-between gap-3">
<div>
<h2 className="text-lg font-black">🧱 テトリス</h2>
<p className="mt-0.5 text-xs text-white/75">
←→ 移動・↓ ソフトドロップ・↑/X 回転・Z 逆回転・Space ハードドロップ・C ホールド・P 一時停止
</p>
</div>
<div className="flex shrink-0 items-center gap-2">
{isNewBestLive && (
<span className="rounded-full bg-amber-400 px-2.5 py-1 text-xs font-black text-amber-950">
NEW BEST!
</span>
)}
<button
type="button"
onClick={toggleMute}
aria-label={muted? "音を出す": "ミュート"}
className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-white/80 hover:bg-white/20"
>
{muted? "🔇 ミュート中": "🔊 音あり"}
</button>
<button
type="button"
onClick={togglePause}
disabled={phase!== "playing" && phase!== "paused"}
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
<div className="mt-1 text-[10px] text-white/50">C / Shift</div>
{(phase === "playing" || phase === "paused") && (
<button
type="button"
onClick={restart}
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
{phase === "idle" && (
<div className="absolute inset-0 flex flex-col items-center justify-center gap-3 rounded-xl bg-black/60">
<div className="text-4xl">🧱</div>
<p className="text-sm font-bold">ブロックをそろえて消そう！</p>
<p className="text-xs text-white/75">4ライン同時消しは「テトリス」で高得点</p>
<p className="text-xs font-bold text-cyan-300">スコア10000で勝利！デイリー達成になるよ</p>
{best > 0 && <p className="text-xs text-white/75">ベスト: {best}</p>}
<button
type="button"
onClick={startGame}
className="rounded-full bg-cyan-500 px-6 py-2 text-sm font-black text-white hover:bg-cyan-400"
>
はじめる
</button>
</div>
)}
{phase === "paused" && (
<div className="absolute inset-0 flex flex-col items-center justify-center gap-3 rounded-xl bg-black/60">
<p className="text-lg font-black">一時停止中</p>
<button
type="button"
onClick={togglePause}
className="rounded-full bg-cyan-500 px-6 py-2 text-sm font-black text-white hover:bg-cyan-400"
>
つづける
</button>
</div>
)}
{phase === "over" && (
<div className="absolute inset-0 flex flex-col items-center justify-center gap-2 rounded-xl bg-black/70">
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
もう一度 (R)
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
pressDir(-1);
}}
onPointerUp={() => releaseDir(-1)}
onPointerLeave={() => releaseDir(-1)}
onPointerCancel={() => releaseDir(-1)}
onContextMenu={(e) => e.preventDefault()}
className="flex h-12 touch-none select-none items-center justify-center rounded-xl bg-white/10 text-lg font-black active:bg-cyan-500"
>
◀
</button>
<button
type="button"
aria-label="右へ移動"
onPointerDown={(e) => {
e.preventDefault();
pressDir(1);
}}
onPointerUp={() => releaseDir(1)}
onPointerLeave={() => releaseDir(1)}
onPointerCancel={() => releaseDir(1)}
onContextMenu={(e) => e.preventDefault()}
className="flex h-12 touch-none select-none items-center justify-center rounded-xl bg-white/10 text-lg font-black active:bg-cyan-500"
>
▶
</button>
<button
type="button"
aria-label="ソフトドロップ"
onPointerDown={(e) => {
e.preventDefault();
pressDown();
}}
onPointerUp={releaseDown}
onPointerLeave={releaseDown}
onPointerCancel={releaseDown}
onContextMenu={(e) => e.preventDefault()}
className="flex h-12 touch-none select-none items-center justify-center rounded-xl bg-white/10 text-lg font-black active:bg-cyan-500"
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
className="flex h-12 touch-none select-none items-center justify-center rounded-xl bg-white/10 text-lg font-black active:bg-cyan-500"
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
className="flex h-12 touch-none select-none items-center justify-center rounded-xl bg-white/10 text-lg font-black active:bg-cyan-500"
>
⟲
</button>
<button
type="button"
aria-label="ハードドロップ"
onPointerDown={(e) => {
e.preventDefault();
doHardDrop();
}}
onContextMenu={(e) => e.preventDefault()}
className="flex h-12 touch-none select-none items-center justify-center rounded-xl bg-white/10 text-lg font-black active:bg-cyan-500"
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
className="col-span-2 flex h-12 touch-none select-none items-center justify-center rounded-xl bg-white/10 text-sm font-black active:bg-cyan-500"
>
ホールド
</button>
</div>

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
⏸ 一時停止 (P)
</button>
): (
<button
type="button"
onClick={togglePause}
className="rounded-full bg-cyan-500 px-5 py-2 text-sm font-black text-white hover:bg-cyan-400"
>
▶ つづける (P)
</button>
)}
</div>

<p className="mt-3 text-center text-xs leading-relaxed text-white/75">
ラインを消すとスコアが入るよ。4ライン同時消し (テトリス) は高得点。
コンボや B2B (連続テトリス) でもボーナスが付くよ。
</p>
</div>
);
}
