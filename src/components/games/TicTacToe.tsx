"use client";

import { useEffect, useRef, useState } from "react";
import { pickTicTacToeMove, type CpuLevel } from "@/lib/gameAi";
import { reportGameResult } from "@/lib/gameStats";
// サイトの工夫ラウンド B班 (2026-11-26 再開): 人間のプレイヤーが勝ったときだけ紙吹雪。
import { Confetti } from "./CraftBits";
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

/** CPU レベルの短い名前 (スコア欄の見出し用)。 */
const LEVEL_LABEL: Record<CpuLevel, string> = { easy: "よわい", normal: "ふつう", hard: "つよい" };

/** CPU の強さの説明 (1行ずつ)。 */
const LEVEL_DESC: Record<CpuLevel, string> = {
  easy: "よわい：たまにミスするよ。気軽にどうぞ",
  normal: "ふつう：バランスよく打つよ",
  hard: "つよい：完全読み。引き分けが最善",
};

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

/** 「考え中…」の跳ねる3点リーダー。 */
function ThinkingDots() {
  return (
    <span className="inline-flex items-end gap-1" aria-hidden="true">
      {[0, 1, 2].map((d) => (
        <span
          key={d}
          className="inline-block h-1.5 w-1.5 animate-bounce rounded-full bg-current"
          style={{ animationDelay: `${d * 0.15}s` }}
        />
      ))}
    </span>
  );
}

export default function TicTacToe() {
  const [mode, setMode] = useState<Mode>("cpu");
  const [level, setLevel] = useState<CpuLevel>("normal");
  const [board, setBoard] = useState<Cell[]>(EMPTY_BOARD);
  const [turn, setTurn] = useState<Mark>("○");
  const [scores, setScores] = useState({ first: 0, second: 0, draws: 0 });
  // もどる用の履歴 (人間の手の直前の盤面・手番・スコアを積む。CPUの返しは積まないので、
  // CPU戦では1回の「もどる」で自分の手＋CPUの返しをまとめて取り消す)。
  const [history, setHistory] = useState<{ board: Cell[]; turn: Mark; scores: { first: number; second: number; draws: number } }[]>([]);
  const [hint, setHint] = useState<number | null>(null);
  // 直前に置かれたマス (ポップインアニメーション用) とホバー中のマス (ゴースト表示用)。
  const [lastPlaced, setLastPlaced] = useState<number | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  // undo / ヒントを使った局は「つよい勝利」実績に数えない (五目並べと同じ)。
  const assistedRef = useRef(false);

  const { winner, line } = getWinner(board);
  const over = winner !== null;
  const winSet = new Set(line);
  const cpuThinking = mode === "cpu" && !over && turn === "×";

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
      setLastPlaced(i);
      if (r.winner) {
        setScores((s) =>
          r.winner === "draw" ? { ...s, draws: s.draws + 1 } : { ...s, second: s.second + 1 },
        );
        reportGameResult("tictactoe", r.winner === "draw" ? "draw" : "lose", { cpuHard: level === "hard" && !assistedRef.current });
      } else {
        setTurn("○");
      }
    }, 450);
    return () => clearTimeout(t);
  }, [mode, over, turn, board, level]);

  const place = (i: number) => {
    if (board[i] || over) return;
    if (mode === "cpu" && turn !== "○") return; // CPU の番は触れない
    setHistory((h) => [...h, { board, turn, scores }]);
    setHint(null);
    const next = [...board];
    next[i] = turn;
    const r = getWinner(next);
    setBoard(next);
    setLastPlaced(i);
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
        reportGameResult("tictactoe", r.winner === "draw" ? "draw" : "win", { cpuHard: level === "hard" && !assistedRef.current });
      }
    } else {
      setTurn(turn === "○" ? "×" : "○");
    }
  };

  /** 開始済み・未完了の CPU 戦をやめるときは敗北として記録する (負け逃げ防止。ソリティアのギブアップと同じ)。 */
  const reportAbandon = () => {
    if (mode === "cpu" && !over && board.some((c) => c !== null)) {
      reportGameResult("tictactoe", "lose", { cpuHard: level === "hard" });
    }
  };

  const restart = () => {
    reportAbandon();
    assistedRef.current = false;
    setBoard(EMPTY_BOARD);
    setTurn("○");
    setLastPlaced(null);
    setHoverIdx(null);
    setHistory([]);
    setHint(null);
  };

  /** 1手もどる。CPU戦では自分の手＋CPUの返しをまとめて取り消す。終局後は使えない。 */
  const undo = () => {
    if (over || history.length === 0) return;
    assistedRef.current = true;
    const prev = history[history.length - 1];
    setHistory(history.slice(0, -1));
    setBoard(prev.board);
    setTurn(prev.turn);
    setScores(prev.scores);
    setLastPlaced(null);
    setHoverIdx(null);
    setHint(null);
  };

  /** 今の手番の最善手（完全読み）をハイライトする。 */
  const showHint = () => {
    if (over) return;
    if (mode === "cpu" && turn !== "○") return;
    const i = pickTicTacToeMove(board, turn, turn === "○" ? "×" : "○", "hard");
    if (i >= 0) { assistedRef.current = true; setHint(i); }
  };

  const changeLevel = (l: CpuLevel) => {
    if (l === level) return;
    reportAbandon();
    assistedRef.current = false;
    setLevel(l);
    setBoard(EMPTY_BOARD);
    setTurn("○");
    setScores({ first: 0, second: 0, draws: 0 });
    setLastPlaced(null);
    setHoverIdx(null);
    setHistory([]);
    setHint(null);
  };

  const changeMode = (m: Mode) => {
    if (m === mode) return;
    reportAbandon();
    assistedRef.current = false;
    setMode(m);
    setBoard(EMPTY_BOARD);
    setTurn("○");
    setScores({ first: 0, second: 0, draws: 0 });
    setLastPlaced(null);
    setHoverIdx(null);
    setHistory([]);
    setHint(null);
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

  const resultEmoji =
    winner === "draw" ? "🤝" : winner === "○" ? "🏆" : mode === "cpu" ? "😢" : "🏆";
  const resultSub =
    winner === "draw"
      ? "互角の勝負だったね"
      : winner === "○"
        ? mode === "cpu"
          ? "お見事！CPUに勝ったよ"
          : "おつかれさま！"
        : mode === "cpu"
          ? "次は勝てるよ！もう一度挑戦"
          : "おつかれさま！";

  const statusText = over
    ? resultText
    : mode === "cpu"
      ? turn === "○"
        ? "あなたの番（○）"
        : "CPUが考え中"
      : `「${turn}」の番です`;

  const firstLabel = mode === "cpu" ? "あなた（○）" : "先手（○）";
  const secondLabel = mode === "cpu" ? "CPU（×）" : "後手（×）";
  const leading =
    scores.first > scores.second ? "first" : scores.second > scores.first ? "second" : null;

  return (
    <div className="w-full max-w-sm mx-auto rounded-3xl border border-white/10 bg-white/5 p-4 sm:p-5 text-white">
      <style>{`
        @keyframes ttt-pop { 0% { transform: scale(.2); opacity: 0; } 60% { transform: scale(1.18); opacity: 1; } 100% { transform: scale(1); opacity: 1; } }
        .ttt-pop { display: inline-block; animation: ttt-pop .28s cubic-bezier(.2,.9,.3,1.4) both; }
        @keyframes ttt-win-pulse { 0%,100% { transform: scale(1); filter: brightness(1); } 50% { transform: scale(1.05); filter: brightness(1.3); } }
        .ttt-win { animation: ttt-win-pulse .9s ease-in-out infinite; }
        @keyframes ttt-hint { 0%,100% { box-shadow: 0 0 0 0 rgba(250,204,21,.75); } 50% { box-shadow: 0 0 0 7px rgba(250,204,21,0); } }
        .ttt-hint { animation: ttt-hint 1s ease-in-out infinite; }
        @keyframes ttt-draw { 0%,100% { opacity: 1; } 50% { opacity: .7; } }
        .ttt-draw { animation: ttt-draw 1.2s ease-in-out infinite; }
        @keyframes ttt-card-in { from { transform: scale(.92) translateY(6px); opacity: 0; } to { transform: scale(1) translateY(0); opacity: 1; } }
        .ttt-card-in { animation: ttt-card-in .3s ease-out both; }
      `}</style>

      <h2 className="text-center text-2xl font-black tracking-tight">三目並べ</h2>
      <p className="mt-1 text-center text-xs text-white/75">○が先手です。3つ並べたら勝ち！</p>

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
      {mode === "cpu" && (
        <p className="mt-1 text-center text-xs text-white/70">{LEVEL_DESC[level]}</p>
      )}

      {/* 状態表示 */}
      <div
        aria-live="polite"
        className={`mt-4 flex items-center justify-center gap-2 rounded-full px-4 py-2 text-base font-black ${
          over
            ? "bg-amber-400/20 text-amber-300"
            : turn === "○"
              ? "bg-sky-400/15 text-sky-200"
              : "bg-rose-400/15 text-rose-200"
        }`}
      >
        {!over && (
          <span
            className={`inline-block h-3.5 w-3.5 rounded-full ${
              turn === "○"
                ? "bg-gradient-to-br from-sky-300 to-sky-500"
                : "bg-gradient-to-br from-rose-300 to-rose-500"
            }`}
          />
        )}
        <span>{statusText}</span>
        {cpuThinking && <ThinkingDots />}
      </div>

      {/* 盤面 */}
      <div
        className={`mt-3 grid grid-cols-3 gap-2 transition-opacity ${
          cpuThinking ? "opacity-80" : ""
        } ${winner === "draw" ? "ttt-draw" : ""}`}
      >
        {board.map((cell, i) => {
          const isWinCell = winSet.has(i);
          const playable = !cell && !over && (mode === "two" || turn === "○");
          const showGhost = playable && hoverIdx === i;
          return (
            <button
              key={i}
              type="button"
              onClick={() => place(i)}
              onMouseEnter={() => setHoverIdx(i)}
              onMouseLeave={() => setHoverIdx(null)}
              onFocus={() => setHoverIdx(i)}
              onBlur={() => setHoverIdx(null)}
              disabled={!playable}
              aria-label={`マス ${i + 1}${cell ? `（${cell}）` : ""}`}
              className={`flex aspect-square items-center justify-center rounded-2xl text-5xl font-black transition-colors sm:text-6xl ${
                isWinCell
                  ? "ttt-win bg-gradient-to-br from-violet-500 to-pink-500 text-white shadow-lg shadow-violet-500/40"
                  : cell === "○"
                    ? "bg-white/10 text-sky-300"
                    : cell === "×"
                      ? "bg-white/10 text-rose-300"
                      : "bg-white/10 text-white hover:bg-white/20 active:bg-white/25"
              } ${hint === i && !isWinCell ? "ttt-hint ring-2 ring-amber-300" : ""} ${playable ? "cursor-pointer" : "cursor-default"}`}
            >
              {cell ? (
                <span className={i === lastPlaced ? "ttt-pop" : undefined}>{cell}</span>
              ) : showGhost ? (
                <span className="opacity-25">{turn}</span>
              ) : (
                ""
              )}
            </button>
          );
        })}
      </div>

      {/* ヒント表示 (高さを確保してレイアウトが動かないようにする) */}
      <p className="mt-2 flex min-h-[1.25rem] items-center justify-center text-center text-xs font-bold text-amber-300" aria-live="polite">
        {hint !== null && !over ? `💡 ヒント：${hint + 1}番目のマスが最善手だよ` : ""}
      </p>

      {/* 結果セレブレーション */}
      {over && (
        <div className="ttt-card-in relative mt-3 overflow-hidden rounded-3xl border border-amber-300/30 bg-gradient-to-br from-violet-500/25 to-pink-500/25 p-4 text-center">
          {/* B班: 人間のプレイヤーが勝ったときだけ紙吹雪 (CPUの勝ち・引き分けでは出ない)。 */}
          {resultEmoji === "🏆" && <Confetti count={16} />}
          <div className="text-4xl leading-none">{resultEmoji}</div>
          <div className="mt-2 text-xl font-black">{resultText}</div>
          <p className="mt-1 text-xs text-white/75">{resultSub}</p>
          <button
            type="button"
            onClick={restart}
            className="game-btn-primary mt-3 w-full rounded-2xl px-4 py-3 text-base font-black"
          >
            もう一度遊ぶ
          </button>
        </div>
      )}

      {/* スコア (CPU戦は今のレベルとの対戦成績) */}
      <p className="mt-4 text-center text-xs font-bold text-white/70">
        {mode === "cpu" ? `${LEVEL_LABEL[level]}との対戦成績` : "このセッションの成績"}
      </p>
      <div className="mt-1.5 grid grid-cols-3 gap-2 text-center">
        <div
          className={`rounded-2xl bg-white/10 px-2 py-2 ${
            leading === "first" ? "ring-2 ring-amber-300/70" : ""
          }`}
        >
          <div className="text-xs text-white/75">{firstLabel}</div>
          <div className="text-xl font-black tabular-nums">{scores.first}</div>
        </div>
        <div className="rounded-2xl bg-white/10 px-2 py-2">
          <div className="text-xs text-white/75">引き分け</div>
          <div className="text-xl font-black tabular-nums">{scores.draws}</div>
        </div>
        <div
          className={`rounded-2xl bg-white/10 px-2 py-2 ${
            leading === "second" ? "ring-2 ring-amber-300/70" : ""
          }`}
        >
          <div className="text-xs text-white/75">{secondLabel}</div>
          <div className="text-xl font-black tabular-nums">{scores.second}</div>
        </div>
      </div>

      {/* もどる・ヒント */}
      <div className="mt-3 grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={undo}
          disabled={over || history.length === 0}
          className="min-h-[44px] rounded-2xl bg-white/10 px-3 py-2.5 text-sm font-black text-white/90 transition-colors hover:bg-white/20 disabled:cursor-not-allowed disabled:opacity-40"
        >
          ↩️ もどる
        </button>
        <button
          type="button"
          onClick={showHint}
          disabled={over || (mode === "cpu" && turn !== "○")}
          className="min-h-[44px] rounded-2xl bg-white/10 px-3 py-2.5 text-sm font-black text-white/90 transition-colors hover:bg-white/20 disabled:cursor-not-allowed disabled:opacity-40"
        >
          💡 ヒント
        </button>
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
