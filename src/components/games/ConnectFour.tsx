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

/** CPU の強さの説明 (1行ずつ)。 */
const LEVEL_DESC: Record<CpuLevel, string> = {
  easy: "よわい：たまにミスするよ。気軽にどうぞ",
  normal: "ふつう：バランスよく打つよ",
  hard: "つよい：先読みが深いよ。勝つのは大変！",
};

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

export default function ConnectFour() {
  const [mode, setMode] = useState<Mode>("cpu");
  const [level, setLevel] = useState<CpuLevel>("normal");
  const [board, setBoard] = useState<Cell[]>(emptyBoard);
  const [turn, setTurn] = useState<Cell>(P1);
  const [hoverCol, setHoverCol] = useState<number | null>(null);
  const [score, setScore] = useState({ p1: 0, p2: 0, draws: 0 });
  // もどる用の履歴 (人間の手の直前の盤面・手番・スコアを積む。CPUの返しは積まないので、
  // CPU戦では1回の「もどる」で自分の手＋CPUの返しをまとめて取り消す)。
  const [history, setHistory] = useState<{ board: Cell[]; turn: Cell; score: { p1: number; p2: number; draws: number } }[]>([]);
  // 直前に落としたコマ (落下アニメーション用)。
  const [lastMove, setLastMove] = useState<number | null>(null);
  const cpuTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // undo を使った局は「つよい勝利」実績に数えない (五目並べと同じ)。
  const assistedRef = useRef(false);

  const winCells = useMemo(() => findWin(board), [board]);
  const winner: Cell = winCells ? board[winCells[0]] : EMPTY;
  const isDraw = !winner && board.every((v) => v !== EMPTY);
  const gameOver = !!winner || isDraw;
  const winSet = useMemo(() => new Set(winCells ?? []), [winCells]);
  const cpuTurn = mode === "cpu" && turn === P2 && !gameOver;
  const playable = !gameOver && !cpuTurn;

  const drop = (col: number) => {
    if (gameOver) return;
    if (mode === "cpu" && turn === P2) return; // CPU の番は操作できない
    const r = lowestEmptyRow(board, col);
    if (r < 0) return;
    setHistory((h) => [...h, { board, turn, score }]);
    const next = board.slice();
    next[idx(r, col)] = turn;
    setBoard(next);
    setLastMove(idx(r, col));
    setTurn(turn === P1 ? P2 : P1);
  };

  /** 1手もどる。CPU戦では自分の手＋CPUの返しをまとめて取り消す。終局後は使えない。 */
  const undo = () => {
    if (gameOver || history.length === 0) return;
    assistedRef.current = true;
    if (cpuTimer.current) clearTimeout(cpuTimer.current);
    const prev = history[history.length - 1];
    setHistory(history.slice(0, -1));
    setBoard(prev.board);
    setTurn(prev.turn);
    setScore(prev.score);
    setLastMove(null);
    setHoverCol(null);
  };

  // 決着がついたらスコアに加算する (board が変わるたびに 1 回だけ)。
  const scoredRef = useRef(false);
  useEffect(() => {
    if (!gameOver || scoredRef.current) return;
    scoredRef.current = true;
    if (mode === "cpu") {
      reportGameResult("connectfour", winner === P1 ? "win" : winner === P2 ? "lose" : "draw", { cpuHard: level === "hard" && !assistedRef.current });
    }
    setScore((s) =>
      winner === P1 ? { ...s, p1: s.p1 + 1 } : winner === P2 ? { ...s, p2: s.p2 + 1 } : { ...s, draws: s.draws + 1 }
    );
  }, [gameOver, winner, mode, level]);

  // CPU の番: 少し待ってから打つ。
  useEffect(() => {
    if (mode !== "cpu" || turn !== P2 || gameOver) return;
    cpuTimer.current = setTimeout(() => {
      const col = pickConnectFourColumn(board, P2, level);
      if (col < 0) return;
      const r = lowestEmptyRow(board, col);
      if (r < 0) return;
      const next = board.slice();
      next[idx(r, col)] = P2;
      setBoard(next);
      setLastMove(idx(r, col));
      setTurn(P1);
    }, 600);
    return () => {
      if (cpuTimer.current) clearTimeout(cpuTimer.current);
    };
  }, [mode, turn, gameOver, board, level]);

  /** 開始済み・未完了の CPU 戦をやめるときは敗北として記録する (負け逃げ防止。ソリティアのギブアップと同じ)。 */
  const reportAbandon = () => {
    if (mode === "cpu" && !gameOver && board.some((v) => v !== EMPTY)) {
      reportGameResult("connectfour", "lose", { cpuHard: level === "hard" });
    }
  };

  const restart = () => {
    reportAbandon();
    assistedRef.current = false;
    if (cpuTimer.current) clearTimeout(cpuTimer.current);
    scoredRef.current = false;
    setBoard(emptyBoard());
    setTurn(P1);
    setHoverCol(null);
    setLastMove(null);
    setHistory([]);
  };

  const changeLevel = (l: CpuLevel) => {
    if (l === level) return;
    reportAbandon();
    assistedRef.current = false;
    if (cpuTimer.current) clearTimeout(cpuTimer.current);
    scoredRef.current = false;
    setLevel(l);
    setBoard(emptyBoard());
    setTurn(P1);
    setHoverCol(null);
    setLastMove(null);
    setHistory([]);
  };

  const switchMode = (m: Mode) => {
    if (m === mode) return;
    reportAbandon();
    assistedRef.current = false;
    if (cpuTimer.current) clearTimeout(cpuTimer.current);
    scoredRef.current = false;
    setMode(m);
    setBoard(emptyBoard());
    setTurn(P1);
    setHoverCol(null);
    setLastMove(null);
    setHistory([]);
  };

  const p1Label = mode === "cpu" ? "あなた" : "先手";
  const p2Label = mode === "cpu" ? "CPU" : "後手";

  const resultText = gameOver
    ? winner === P1
      ? `${p1Label}の勝ち！`
      : winner === P2
        ? `${p2Label}の勝ち！`
        : "引き分け！"
    : "";
  const resultSub = gameOver
    ? winner === P1
      ? mode === "cpu"
        ? "お見事！4つ並べたよ"
        : "おつかれさま！"
      : winner === P2
        ? mode === "cpu"
          ? "次は勝てるよ！もう一度挑戦"
          : "おつかれさま！"
        : "互角の勝負だったね"
    : "";

  const statusText = gameOver
    ? `🎉 ${resultText}`
    : cpuTurn
      ? "CPUが考え中"
      : `${turn === P1 ? p1Label : p2Label}の番`;

  const previewCol = !gameOver && hoverCol !== null && lowestEmptyRow(board, hoverCol) >= 0 ? hoverCol : null;
  const leading = score.p1 > score.p2 ? "p1" : score.p2 > score.p1 ? "p2" : null;
  const moveCount = board.filter((v) => v !== EMPTY).length;

  return (
    <div className="w-full max-w-md mx-auto select-none">
      <style>{`
        @keyframes cf-drop { 0% { transform: translateY(-330px); } 72% { transform: translateY(0); } 84% { transform: translateY(-12px); } 100% { transform: translateY(0); } }
        .cf-drop { animation: cf-drop .45s cubic-bezier(.3,.7,.4,1) both; }
        @keyframes cf-win-pulse { 0%,100% { filter: brightness(1); } 50% { filter: brightness(1.5); } }
        .cf-win { animation: cf-win-pulse 1s ease-in-out infinite; }
        @keyframes cf-card-in { from { transform: scale(.92) translateY(6px); opacity: 0; } to { transform: scale(1) translateY(0); opacity: 1; } }
        .cf-card-in { animation: cf-card-in .3s ease-out both; }
      `}</style>

      {/* タイトル */}
      <div className="text-center mb-3">
        <h2 className="text-2xl font-black text-white tracking-tight">四目並べ</h2>
        <p className="text-white/75 text-xs mt-1">列をタップしてコマを落とそう。4つ並べたら勝ち！</p>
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
          <p className="mt-1 text-center text-xs text-white/70">{LEVEL_DESC[level]}</p>
        </div>
      )}

      {/* スコア */}
      <div className="grid grid-cols-3 gap-2 mb-3 text-center">
        <div className={`bg-white/10 rounded-xl py-2 ${leading === "p1" ? "ring-2 ring-amber-300/70" : ""}`}>
          <div className="text-xs text-white/75 font-bold flex items-center justify-center gap-1">
            <span className="inline-block w-3 h-3 rounded-full bg-gradient-to-br from-yellow-300 to-amber-500" />
            {p1Label}
          </div>
          <div className="text-white font-black text-xl leading-tight">{score.p1}</div>
        </div>
        <div className="bg-white/10 rounded-xl py-2">
          <div className="text-xs text-white/75 font-bold">引き分け</div>
          <div className="text-white font-black text-xl leading-tight">{score.draws}</div>
        </div>
        <div className={`bg-white/10 rounded-xl py-2 ${leading === "p2" ? "ring-2 ring-amber-300/70" : ""}`}>
          <div className="text-xs text-white/75 font-bold flex items-center justify-center gap-1">
            <span className="inline-block w-3 h-3 rounded-full bg-gradient-to-br from-rose-400 to-red-600" />
            {p2Label}
          </div>
          <div className="text-white font-black text-xl leading-tight">{score.p2}</div>
        </div>
      </div>

      {/* ターン表示 */}
      <div
        aria-live="polite"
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
        {cpuTurn && <ThinkingDots />}
        <span className="text-sm font-bold text-white/70">手数 {moveCount}</span>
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
        className={`rounded-2xl p-1.5 sm:p-2 bg-gradient-to-b from-indigo-600/80 to-violet-800/80 shadow-[0_8px_30px_rgba(0,0,0,0.45)] overflow-hidden transition-opacity ${
          cpuTurn ? "opacity-70" : ""
        }`}
        onMouseLeave={() => setHoverCol(null)}
      >
        <div className="grid grid-cols-7 gap-1 sm:gap-1.5">
          {Array.from({ length: COLS }, (_, c) => {
            const landingRow = lowestEmptyRow(board, c);
            return (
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
                  const isGhost =
                    v === EMPTY && playable && hoverCol === c && r === landingRow;
                  const isWin = winSet.has(idx(r, c));
                  let cls = discClass(v, isWin);
                  if (lastMove === idx(r, c)) cls += " cf-drop";
                  if (isWin) cls += " cf-win";
                  return (
                    <div key={r} className="w-full flex items-center justify-center">
                      {isGhost ? (
                        <div
                          className={`w-full aspect-square rounded-full opacity-30 ${
                            turn === P1
                              ? "bg-gradient-to-br from-yellow-300 to-amber-500"
                              : "bg-gradient-to-br from-rose-400 to-red-600"
                          }`}
                        />
                      ) : (
                        <div className={cls} />
                      )}
                    </div>
                  );
                })}
              </button>
            );
          })}
        </div>
      </div>

      {/* 結果セレブレーション */}
      {gameOver && (
        <div className="cf-card-in mt-3 rounded-3xl border border-emerald-300/30 bg-gradient-to-br from-indigo-500/25 to-violet-500/25 p-4 text-center">
          <div className="text-4xl leading-none">{winner ? "🏆" : "🤝"}</div>
          <div className="mt-2 text-xl font-black text-white">{resultText}</div>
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

      {/* 操作ボタン */}
      <div className="flex items-center gap-2 mt-4">
        <button type="button" onClick={restart} className="flex-1 min-h-[44px] py-3 rounded-2xl font-black text-base game-btn-primary">
          🔄 もう一度
        </button>
        <button
          type="button"
          onClick={undo}
          disabled={gameOver || history.length === 0}
          className="px-4 min-h-[44px] py-3 rounded-2xl font-bold text-sm bg-white/10 text-white/80 hover:bg-white/15 transition-colors disabled:cursor-not-allowed disabled:opacity-40"
        >
          ↩️ もどる
        </button>
        <button
          type="button"
          onClick={() => setScore({ p1: 0, p2: 0, draws: 0 })}
          className="px-4 min-h-[44px] py-3 rounded-2xl font-bold text-sm bg-white/10 text-white/80 hover:bg-white/15 transition-colors"
        >
          スコアリセット
        </button>
      </div>

      {gameOver && (
        <p className="text-center text-white/70 text-xs mt-3">「もう一度」で新しい勝負が始まるよ</p>
      )}
    </div>
  );
}
