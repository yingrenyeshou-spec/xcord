import { useEffect, useMemo, useRef, useState } from "react";
import { pickConnectFourColumn, type CpuLevel } from "@/lib/gameAi";
import { reportGameResult } from "@/lib/gameStats";
import CpuLevelPicker from "./CpuLevelPicker";

// 四目並べ (Connect Four) — 7列 x 6行。ローカル専用 (サーバー通信なし)。
// CPU対戦 (デフォルト) / 2人対戦 (同じ画面で交互) を切り替えられる。

const COLS = 7;
const ROWS = 6;
const EMPTY = 0;
const P1 = 1; // 先手 (あなた / 黄)
const P2 = 2; // 後手 (CPU / 赤)

type Cell = 0 | 1 | 2;
type Mode = "cpu" | "local";

function emptyBoard(): Cell[] {
  return Array<Cell>(COLS * ROWS).fill(EMPTY);
}

function idx(row: number, col: number): number {
  return row * COLS + col;
}

function lowestEmptyRow(board: Cell[], col: number): number {
  for (let r = ROWS - 1; r >= 0; r--) {
    if (board[idx(r, col)] === EMPTY) return r;
  }
  return -1;
}

/** 4つ並んだセルの index 配列を返す。なければ null。 */
function findWin(board: Cell[]): number[] | null {
  const dirs = [
    [0, 1], // 横
    [1, 0], // 縦
    [1, 1], // 斜め (右下)
    [1, -1], // 斜め (左下)
  ];
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const v = board[idx(r, c)];
      if (v === EMPTY) continue;
      for (const [dr, dc] of dirs) {
        const cells = [idx(r, c)];
        for (let k = 1; k < 4; k++) {
          const nr = r + dr * k;
          const nc = c + dc * k;
          if (nr < 0 || nr >= ROWS || nc < 0 || nc >= COLS) break;
          if (board[idx(nr, nc)] !== v) break;
          cells.push(idx(nr, nc));
        }
        if (cells.length === 4) return cells;
      }
    }
  }
  return null;
}

function discClass(v: Cell, highlighted: boolean): string {
  const base = "w-full aspect-square rounded-full transition-transform";
  const ring = highlighted ? " ring-4 ring-white/90 scale-110 z-10" : "";
  if (v === P1) return `${base} bg-gradient-to-br from-yellow-300 to-amber-500 shadow-[inset_0_-3px_6px_rgba(0,0,0,0.35),0_2px_6px_rgba(0,0,0,0.5)]${ring}`;
  if (v === P2) return `${base} bg-gradient-to-br from-rose-400 to-red-600 shadow-[inset_0_-3px_6px_rgba(0,0,0,0.35),0_2px_6px_rgba(0,0,0,0.5)]${ring}`;
  return `${base} bg-black/40 shadow-[inset_0_2px_5px_rgba(0,0,0,0.6)]`;
}

export default function ConnectFour() {
  const [mode, setMode] = useState<Mode>("cpu");
  const [level, setLevel] = useState<CpuLevel>("normal");
  const [board, setBoard] = useState<Cell[]>(emptyBoard);
  const [turn, setTurn] = useState<Cell>(P1);
  const [hoverCol, setHoverCol] = useState<number | null>(null);
  const [score, setScore] = useState({ p1: 0, p2: 0, draws: 0 });
  const cpuTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const winCells = useMemo(() => findWin(board), [board]);
  const winner: Cell = winCells ? board[winCells[0]] : EMPTY;
  const isDraw = !winner && board.every((v) => v !== EMPTY);
  const gameOver = !!winner || isDraw;
  const winSet = useMemo(() => new Set(winCells ?? []), [winCells]);

  const drop = (col: number) => {
    if (gameOver) return;
    if (mode === "cpu" && turn === P2) return; // CPU の番は操作できない
    const r = lowestEmptyRow(board, col);
    if (r < 0) return;
    const next = board.slice();
    next[idx(r, col)] = turn;
    setBoard(next);
    setTurn(turn === P1 ? P2 : P1);
  };

  // 決着がついたらスコアに加算する (board が変わるたびに 1 回だけ)。
  const scoredRef = useRef(false);
  useEffect(() => {
    if (!gameOver || scoredRef.current) return;
    scoredRef.current = true;
    if (mode === "cpu") {
      reportGameResult("connectfour", winner === P1 ? "win" : winner === P2 ? "lose" : "draw", { cpuHard: level === "hard" });
    }
    setScore((s) =>
      winner === P1 ? { ...s, p1: s.p1 + 1 } : winner === P2 ? { ...s, p2: s.p2 + 1 } : { ...s, draws: s.draws + 1 }
    );
  }, [gameOver, winner, mode, level]);

  // CPU の番: 少し待ってから打つ。
  useEffect(() => {
    if (mode !== "cpu" || turn !== P2 || gameOver) return;
    cpuTimer.current = setTimeout(() => {
      setBoard((cur) => {
        const col = pickConnectFourColumn(cur, P2, level);
        if (col < 0) return cur;
        const r = lowestEmptyRow(cur, col);
        if (r < 0) return cur;
        const next = cur.slice();
        next[idx(r, col)] = P2;
        return next;
      });
      setTurn(P1);
    }, 600);
    return () => {
      if (cpuTimer.current) clearTimeout(cpuTimer.current);
    };
  }, [mode, turn, gameOver, board, level]);

  const restart = () => {
    if (cpuTimer.current) clearTimeout(cpuTimer.current);
    scoredRef.current = false;
    setBoard(emptyBoard());
    setTurn(P1);
    setHoverCol(null);
  };

  const changeLevel = (l: CpuLevel) => {
    if (cpuTimer.current) clearTimeout(cpuTimer.current);
    scoredRef.current = false;
    setLevel(l);
    setBoard(emptyBoard());
    setTurn(P1);
    setHoverCol(null);
  };

  const switchMode = (m: Mode) => {
    if (m === mode) return;
    if (cpuTimer.current) clearTimeout(cpuTimer.current);
    scoredRef.current = false;
    setMode(m);
    setBoard(emptyBoard());
    setTurn(P1);
    setHoverCol(null);
  };

  const p1Label = mode === "cpu" ? "あなた" : "先手";
  const p2Label = mode === "cpu" ? "CPU" : "後手";

  const statusText = gameOver
    ? winner === P1
      ? `🎉 ${p1Label}の勝ち！`
      : winner === P2
        ? `🎉 ${p2Label}の勝ち！`
        : "引き分け！"
    : mode === "cpu" && turn === P2
      ? "CPUが考え中…"
      : `${turn === P1 ? p1Label : p2Label}の番`;

  const previewCol = !gameOver && hoverCol !== null && lowestEmptyRow(board, hoverCol) >= 0 ? hoverCol : null;

  return (
    <div className="w-full max-w-md mx-auto select-none">
      {/* タイトル */}
      <div className="text-center mb-3">
        <h2 className="text-2xl font-black text-white tracking-tight">四目並べ</h2>
        <p className="text-white/60 text-xs mt-1">列をタップしてコマを落とそう。4つ並べたら勝ち！</p>
      </div>

      {/* モード切替 */}
      <div className="flex gap-2 mb-3">
        <button
          type="button"
          onClick={() => switchMode("cpu")}
          className={`flex-1 py-2 rounded-xl font-bold text-sm transition-colors ${
            mode === "cpu" ? "game-btn-primary" : "bg-white/10 text-white/80 hover:bg-white/15"
          }`}
        >
          🤖 CPUと対戦
        </button>
        <button
          type="button"
          onClick={() => switchMode("local")}
          className={`flex-1 py-2 rounded-xl font-bold text-sm transition-colors ${
            mode === "local" ? "game-btn-primary" : "bg-white/10 text-white/80 hover:bg-white/15"
          }`}
        >
          👥 2人で遊ぶ
        </button>
      </div>
      {mode === "cpu" && (
        <div className="mb-3">
          <CpuLevelPicker level={level} onChange={changeLevel} />
        </div>
      )}

      {/* スコア */}
      <div className="grid grid-cols-3 gap-2 mb-3 text-center">
        <div className="bg-white/10 rounded-xl py-2">
          <div className="text-[11px] text-white/60 font-bold flex items-center justify-center gap-1">
            <span className="inline-block w-3 h-3 rounded-full bg-gradient-to-br from-yellow-300 to-amber-500" />
            {p1Label}
          </div>
          <div className="text-white font-black text-xl leading-tight">{score.p1}</div>
        </div>
        <div className="bg-white/10 rounded-xl py-2">
          <div className="text-[11px] text-white/60 font-bold">引き分け</div>
          <div className="text-white font-black text-xl leading-tight">{score.draws}</div>
        </div>
        <div className="bg-white/10 rounded-xl py-2">
          <div className="text-[11px] text-white/60 font-bold flex items-center justify-center gap-1">
            <span className="inline-block w-3 h-3 rounded-full bg-gradient-to-br from-rose-400 to-red-600" />
            {p2Label}
          </div>
          <div className="text-white font-black text-xl leading-tight">{score.p2}</div>
        </div>
      </div>

      {/* ターン表示 */}
      <div
        className={`text-center font-black text-base mb-2 flex items-center justify-center gap-2 ${
          gameOver ? "text-emerald-300" : "text-white"
        }`}
      >
        {!gameOver && (
          <span
            className={`inline-block w-4 h-4 rounded-full ${
              turn === P1
                ? "bg-gradient-to-br from-yellow-300 to-amber-500"
                : "bg-gradient-to-br from-rose-400 to-red-600"
            }`}
          />
        )}
        {statusText}
      </div>

      {/* プレビュー (ホバー中の列の上に今の番のコマを表示) */}
      <div className="grid grid-cols-7 gap-1 sm:gap-1.5 px-1 mb-1 h-7 sm:h-9">
        {Array.from({ length: COLS }, (_, c) => (
          <div key={c} className="flex items-center justify-center">
            {previewCol === c && (
              <div
                className={`w-3/4 aspect-square rounded-full opacity-70 ${
                  turn === P1
                    ? "bg-gradient-to-br from-yellow-300 to-amber-500"
                    : "bg-gradient-to-br from-rose-400 to-red-600"
                }`}
              />
            )}
          </div>
        ))}
      </div>

      {/* 盤面 */}
      <div
        className="rounded-2xl p-1.5 sm:p-2 bg-gradient-to-b from-indigo-600/80 to-violet-800/80 shadow-[0_8px_30px_rgba(0,0,0,0.45)]"
        onMouseLeave={() => setHoverCol(null)}
      >
        <div className="grid grid-cols-7 gap-1 sm:gap-1.5">
          {Array.from({ length: COLS }, (_, c) => (
            <button
              key={c}
              type="button"
              aria-label={`${c + 1}列目に落とす`}
              onClick={() => drop(c)}
              onMouseEnter={() => setHoverCol(c)}
              onFocus={() => setHoverCol(c)}
              disabled={gameOver || (mode === "cpu" && turn === P2)}
              className="flex flex-col gap-1 sm:gap-1.5 rounded-xl py-1 px-0.5 outline-none focus-visible:ring-2 focus-visible:ring-white/70 hover:bg-white/10 transition-colors disabled:hover:bg-transparent cursor-pointer disabled:cursor-default"
            >
              {Array.from({ length: ROWS }, (_, r) => {
                const v = board[idx(r, c)];
                return (
                  <div key={r} className="w-full flex items-center justify-center">
                    <div className={discClass(v, winSet.has(idx(r, c)))} />
                  </div>
                );
              })}
            </button>
          ))}
        </div>
      </div>

      {/* 操作ボタン */}
      <div className="flex items-center gap-2 mt-4">
        <button type="button" onClick={restart} className="flex-1 py-3 rounded-2xl font-black text-base game-btn-primary">
          🔄 もう一度
        </button>
        <button
          type="button"
          onClick={() => setScore({ p1: 0, p2: 0, draws: 0 })}
          className="px-4 py-3 rounded-2xl font-bold text-sm bg-white/10 text-white/80 hover:bg-white/15 transition-colors"
        >
          スコアリセット
        </button>
      </div>

      {gameOver && (
        <p className="text-center text-white/50 text-xs mt-3">「もう一度」で新しい勝負が始まるよ</p>
      )}
    </div>
  );
}
