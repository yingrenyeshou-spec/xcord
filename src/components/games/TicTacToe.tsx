"use client";

import { useEffect, useState } from "react";
import { pickTicTacToeMove, type CpuLevel } from "@/lib/gameAi";
import { reportGameResult } from "@/lib/gameStats";
import CpuLevelPicker from "./CpuLevelPicker";

type Mark = "○" | "×";
type Cell = Mark | null;
type Mode = "cpu" | "two";

const LINES: number[][] = [
  [0, 1, 2],
  [3, 4, 5],
  [6, 7, 8],
  [0, 3, 6],
  [1, 4, 7],
  [2, 5, 8],
  [0, 4, 8],
  [2, 4, 6],
];

const EMPTY_BOARD: Cell[] = Array(9).fill(null);

/** 勝敗判定。勝者がいれば勝ちラインも返す。 */
function getWinner(board: Cell[]): { winner: Mark | "draw" | null; line: number[] } {
  for (const line of LINES) {
    const [a, b, c] = line;
    if (board[a] && board[a] === board[b] && board[a] === board[c]) {
      return { winner: board[a] as Mark, line };
    }
  }
  if (board.every(Boolean)) return { winner: "draw", line: [] };
  return { winner: null, line: [] };
}

export default function TicTacToe() {
  const [mode, setMode] = useState<Mode>("cpu");
  const [level, setLevel] = useState<CpuLevel>("normal");
  const [board, setBoard] = useState<Cell[]>(EMPTY_BOARD);
  const [turn, setTurn] = useState<Mark>("○");
  const [scores, setScores] = useState({ first: 0, second: 0, draws: 0 });

  const { winner, line } = getWinner(board);
  const over = winner !== null;
  const winSet = new Set(line);

  // CPU の番：少し待ってから打つ（考えている感を出す）。
  useEffect(() => {
    if (mode !== "cpu" || over || turn !== "×") return;
    const t = setTimeout(() => {
      const i = pickTicTacToeMove(board, "×", "○", level);
      if (i < 0) return;
      const next = [...board];
      next[i] = "×";
      const r = getWinner(next);
      setBoard(next);
      if (r.winner) {
        setScores((s) =>
          r.winner === "draw" ? { ...s, draws: s.draws + 1 } : { ...s, second: s.second + 1 },
        );
        reportGameResult("tictactoe", r.winner === "draw" ? "draw" : "lose");
      } else {
        setTurn("○");
      }
    }, 450);
    return () => clearTimeout(t);
  }, [mode, over, turn, board, level]);

  const place = (i: number) => {
    if (board[i] || over) return;
    if (mode === "cpu" && turn !== "○") return; // CPU の番は触れない
    const next = [...board];
    next[i] = turn;
    const r = getWinner(next);
    setBoard(next);
    if (r.winner) {
      setScores((s) =>
        r.winner === "draw"
          ? { ...s, draws: s.draws + 1 }
          : r.winner === "○"
            ? { ...s, first: s.first + 1 }
            : { ...s, second: s.second + 1 },
      );
      // CPU 対戦のときだけ戦績に記録する (2人対戦は XP 稼ぎに使えないよう記録しない)
      if (mode === "cpu") {
        reportGameResult("tictactoe", r.winner === "draw" ? "draw" : "win", { cpuHard: level === "hard" });
      }
    } else {
      setTurn(turn === "○" ? "×" : "○");
    }
  };

  const restart = () => {
    setBoard(EMPTY_BOARD);
    setTurn("○");
  };

  const changeLevel = (l: CpuLevel) => {
    setLevel(l);
    setBoard(EMPTY_BOARD);
    setTurn("○");
  };

  const changeMode = (m: Mode) => {
    setMode(m);
    setBoard(EMPTY_BOARD);
    setTurn("○");
    setScores({ first: 0, second: 0, draws: 0 });
  };

  const resultText =
    winner === "draw"
      ? "引き分け！"
      : winner === "○"
        ? mode === "cpu"
          ? "あなたの勝ち！"
          : "先手（○）の勝ち！"
        : mode === "cpu"
          ? "CPUの勝ち"
          : "後手（×）の勝ち！";

  const statusText = over
    ? resultText
    : mode === "cpu"
      ? turn === "○"
        ? "あなたの番（○）"
        : "CPUが考え中…"
      : `「${turn}」の番です`;

  const firstLabel = mode === "cpu" ? "あなた（○）" : "先手（○）";
  const secondLabel = mode === "cpu" ? "CPU（×）" : "後手（×）";

  return (
    <div className="w-full max-w-sm mx-auto rounded-3xl border border-white/10 bg-white/5 p-4 sm:p-5 text-white">
      <h2 className="text-center text-2xl font-black tracking-tight">三目並べ</h2>
      <p className="mt-1 text-center text-xs text-white/60">○が先手です。3つ並べたら勝ち！</p>

      {/* モード切替 */}
      <div className="mt-4 grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => changeMode("cpu")}
          className={`rounded-2xl px-3 py-2.5 text-sm font-black transition-transform ${
            mode === "cpu" ? "game-btn-primary" : "bg-white/10 text-white/80 hover:bg-white/20"
          }`}
        >
          CPUと対戦
        </button>
        <button
          type="button"
          onClick={() => changeMode("two")}
          className={`rounded-2xl px-3 py-2.5 text-sm font-black transition-transform ${
            mode === "two" ? "game-btn-primary" : "bg-white/10 text-white/80 hover:bg-white/20"
          }`}
        >
          2人で遊ぶ
        </button>
      </div>

      {mode === "cpu" && <CpuLevelPicker level={level} onChange={changeLevel} />}
      {mode === "cpu" && level === "hard" && (
        <p className="mt-1 text-center text-[11px] text-white/50">「つよい」は完全読み。引き分けが最善です</p>
      )}

      {/* 状態表示 */}
      <p
        className={`mt-4 text-center text-lg font-black ${
          over ? "text-amber-300" : "text-white/90"
        }`}
      >
        {statusText}
      </p>

      {/* 盤面 */}
      <div className="mt-3 grid grid-cols-3 gap-2">
        {board.map((cell, i) => {
          const isWinCell = winSet.has(i);
          const playable = !cell && !over && (mode === "two" || turn === "○");
          return (
            <button
              key={i}
              type="button"
              onClick={() => place(i)}
              disabled={!playable}
              aria-label={`マス ${i + 1}${cell ? `（${cell}）` : ""}`}
              className={`flex aspect-square items-center justify-center rounded-2xl text-5xl font-black transition-colors sm:text-6xl ${
                isWinCell
                  ? "bg-gradient-to-br from-violet-500 to-pink-500 text-white shadow-lg shadow-violet-500/40"
                  : cell === "○"
                    ? "bg-white/10 text-sky-300"
                    : cell === "×"
                      ? "bg-white/10 text-rose-300"
                      : "bg-white/10 text-white hover:bg-white/20 active:bg-white/25"
              }`}
            >
              {cell ?? ""}
            </button>
          );
        })}
      </div>

      {/* スコア */}
      <div className="mt-4 grid grid-cols-3 gap-2 text-center">
        <div className="rounded-2xl bg-white/10 px-2 py-2">
          <div className="text-xs text-white/60">{firstLabel}</div>
          <div className="text-xl font-black tabular-nums">{scores.first}</div>
        </div>
        <div className="rounded-2xl bg-white/10 px-2 py-2">
          <div className="text-xs text-white/60">引き分け</div>
          <div className="text-xl font-black tabular-nums">{scores.draws}</div>
        </div>
        <div className="rounded-2xl bg-white/10 px-2 py-2">
          <div className="text-xs text-white/60">{secondLabel}</div>
          <div className="text-xl font-black tabular-nums">{scores.second}</div>
        </div>
      </div>

      {/* もう一度 */}
      <button
        type="button"
        onClick={restart}
        className="game-btn-primary mt-4 w-full rounded-2xl px-4 py-3 text-base font-black"
      >
        もう一度
      </button>
    </div>
  );
}
