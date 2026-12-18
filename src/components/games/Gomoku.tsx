"use client";
// 五目並べ (自由ルール: 先に縦・横・斜めに 5 つ以上並べた方の勝ち)。
// - 15×15 の盤。CPU 戦 (よわい / ふつう / つよい・先手後手を選べる) と同じ画面での 2 人対戦
// - 盤面はすべて「着手の履歴 (moves)」から導出する。もどす・CPU の思考が単純になり、状態のズレが起きない
// - 戦績は CPU 戦だけ記録 (2 人対戦は XP 稼ぎ防止のため記録しない)。もどすを使った勝ちは「つよい勝利」実績に数えない
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RotateCcw, Undo2 } from "lucide-react";
import { reportLocalGameResult } from "@/lib/gameStats";
import { playGameSfx } from "@/lib/gameSfx";
import type { CpuLevel } from "@/lib/gameAi";
import CpuLevelPicker from "./CpuLevelPicker";

export const GOMOKU_N = 15;
type Cell = 0 | 1 | 2; // 0 空 / 1 黒 / 2 白
const DIRS: [number, number][] = [[1, 0], [0, 1], [1, 1], [1, -1]];

const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < GOMOKU_N && y < GOMOKU_N;

/** 着手の履歴から盤面を作る (偶数手目 = 黒、奇数手目 = 白)。 */
export function boardFromMoves(moves: number[]): Cell[] {
  const b: Cell[] = new Array(GOMOKU_N * GOMOKU_N).fill(0);
  moves.forEach((idx, i) => {
    b[idx] = i % 2 === 0 ? 1 : 2;
  });
  return b;
}

/** idx に置いた石から 5 つ以上そろっていれば、その並びのマス (端から端) を返す。 */
export function findWinLine(board: Cell[], idx: number): number[] | null {
  const p = board[idx];
  if (!p) return null;
  const x0 = idx % GOMOKU_N;
  const y0 = Math.floor(idx / GOMOKU_N);
  for (const [dx, dy] of DIRS) {
    const line = [idx];
    for (const s of [1, -1]) {
      let x = x0 + dx * s;
      let y = y0 + dy * s;
      while (inside(x, y) && board[y * GOMOKU_N + x] === p) {
        if (s === 1) line.push(y * GOMOKU_N + x);
        else line.unshift(y * GOMOKU_N + x);
        x += dx * s;
        y += dy * s;
      }
    }
    if (line.length >= 5) return line;
  }
  return null;
}

// 5 マスの窓ごとに「自分の石が何個入っているか」で点を付ける (相手の石が入る窓は無効)。
// 連続していない形 (X_XX など) も数えられ、両端が空いた三は窓が 3 つ重なって高得点になる。
const WINDOW_SCORE = [0, 1, 10, 100, 2000, 1_000_000];

function cellScore(board: Cell[], x0: number, y0: number, p: Cell): number {
  const opp: Cell = p === 1 ? 2 : 1;
  let total = 0;
  for (const [dx, dy] of DIRS) {
    for (let start = -4; start <= 0; start++) {
      let mine = 1; // (x0, y0) に p を置いた想定
      let ok = true;
      for (let k = 0; k < 5; k++) {
        if (k === -start) continue;
        const x = x0 + dx * (start + k);
        const y = y0 + dy * (start + k);
        if (!inside(x, y)) {
          ok = false;
          break;
        }
        const c = board[y * GOMOKU_N + x];
        if (c === opp) {
          ok = false;
          break;
        }
        if (c === p) mine++;
      }
      if (ok) total += WINDOW_SCORE[mine];
    }
  }
  return total;
}

/** 石の近く (2 マス以内) の空きマス。 */
function candidateCells(board: Cell[]): number[] {
  const near = new Set<number>();
  for (let i = 0; i < board.length; i++) {
    if (!board[i]) continue;
    const x = i % GOMOKU_N;
    const y = Math.floor(i / GOMOKU_N);
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        if (inside(x + dx, y + dy) && !board[(y + dy) * GOMOKU_N + x + dx]) near.add((y + dy) * GOMOKU_N + x + dx);
      }
    }
  }
  return [...near];
}

/** p が次の 1 手で作れる最大の形の点数 (相手の反撃の強さを測るのに使う)。 */
function bestReplyScore(board: Cell[], p: Cell): number {
  let best = 0;
  for (const i of candidateCells(board)) {
    const s = cellScore(board, i % GOMOKU_N, Math.floor(i / GOMOKU_N), p);
    if (s > best) best = s;
  }
  return best;
}

/** CPU の手を選ぶ。盤が空なら中央。つよいは上位候補について「自分が打ったあとの相手の最善の反撃」まで見て選ぶ。 */
export function pickGomokuMove(board: Cell[], cpu: Cell, level: CpuLevel, rnd: () => number = Math.random): number {
  const human: Cell = cpu === 1 ? 2 : 1;
  const mid = Math.floor(GOMOKU_N / 2);
  if (!board.some((c) => c !== 0)) return mid * GOMOKU_N + mid;

  const attack = level === "easy" ? 0.7 : level === "normal" ? 1.05 : 1.35;
  const defend = level === "easy" ? 0.6 : level === "normal" ? 0.95 : 1.0;
  const noise = level === "easy" ? 0.6 : level === "normal" ? 0.12 : 0.02;
  const scored = candidateCells(board).map((i) => {
    const x = i % GOMOKU_N;
    const y = Math.floor(i / GOMOKU_N);
    const centerBias = 3 - (Math.abs(x - mid) + Math.abs(y - mid)) * 0.1;
    const s = cellScore(board, x, y, cpu) * attack + cellScore(board, x, y, human) * defend + centerBias;
    return { i, s: s * (1 + rnd() * noise) };
  });
  scored.sort((a, b) => b.s - a.s);
  // よわいは 25% の確率で上位 5 手からでたらめに選ぶ (勝ち筋を見逃すこともある)。
  if (level === "easy" && rnd() < 0.25) return scored[Math.floor(rnd() * Math.min(5, scored.length))].i;

  if (level === "hard") {
    // すぐ勝てる手・相手の五を止める手 (100 万点級) は読むまでもなく即決する。
    if (scored[0].s >= WINDOW_SCORE[5]) return scored[0].i;
    let bestI = scored[0].i;
    let bestV = -Infinity;
    for (const c of scored.slice(0, 8)) {
      const trial = board.slice();
      trial[c.i] = cpu;
      // 自分の手のあとで相手が作れる最強の形 (五なら致命的) を差し引く。
      const v = c.s - bestReplyScore(trial, human) * 0.4;
      if (v > bestV) {
        bestV = v;
        bestI = c.i;
      }
    }
    return bestI;
  }
  return scored[0].i;
}

type Mode = "cpu" | "two";
const LEVEL_NOTE: Record<CpuLevel, string> = {
  easy: "よわい：ときどきうっかりします",
  normal: "ふつう：攻めと守りのバランス型",
  hard: "つよい：先を読んで囲い込みます",
};

export default function Gomoku() {
  const [mode, setMode] = useState<Mode>("cpu");
  const [level, setLevel] = useState<CpuLevel>("normal");
  const [humanBlack, setHumanBlack] = useState(true);
  const [moves, setMoves] = useState<number[]>([]);
  const [hover, setHover] = useState<number | null>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const [undoUsed, setUndoUsed] = useState(false);
  const gameIdRef = useRef(0);
  const reportedRef = useRef(-1);

  const board = useMemo(() => boardFromMoves(moves), [moves]);
  const last = moves.length > 0 ? moves[moves.length - 1] : null;
  const winLine = useMemo(() => (last === null ? null : findWinLine(board, last)), [board, last]);
  const winner: Cell = winLine ? board[last as number] : 0;
  const full = moves.length >= GOMOKU_N * GOMOKU_N;
  const over = winner !== 0 || full;
  const turn: Cell = moves.length % 2 === 0 ? 1 : 2;
  const cpuColor: Cell = humanBlack ? 2 : 1;
  const cpuTurn = mode === "cpu" && !over && turn === cpuColor;

  const newGame = useCallback(() => {
    gameIdRef.current += 1;
    setMoves([]);
    setHover(null);
    setUndoUsed(false);
  }, []);

  const place = useCallback((idx: number) => {
    setMoves((m) => (m.includes(idx) ? m : [...m, idx]));
  }, []);

  const humanPlace = (idx: number) => {
    if (over || cpuTurn || board[idx]) {
      if (!over && !cpuTurn && board[idx]) playGameSfx("bad");
      return;
    }
    playGameSfx("place");
    place(idx);
  };

  // CPU の手番。思考中を見せるため少し待つ。モード・強さ・手番が変わったらタイマーを破棄する。
  useEffect(() => {
    if (!cpuTurn) return;
    const t = window.setTimeout(() => {
      const idx = pickGomokuMove(boardFromMoves(moves), cpuColor, level);
      playGameSfx("place");
      place(idx);
    }, 420);
    return () => window.clearTimeout(t);
  }, [cpuTurn, moves, cpuColor, level, place]);

  // 決着の効果音と戦績 (CPU 戦だけ・1 局につき 1 回)。
  useEffect(() => {
    if (!over || reportedRef.current === gameIdRef.current) return;
    reportedRef.current = gameIdRef.current;
    if (mode !== "cpu") {
      playGameSfx("win");
      return;
    }
    const result = winner === 0 ? "draw" : winner === cpuColor ? "lose" : "win";
    playGameSfx(result);
    reportLocalGameResult("gomoku", result, { cpuHard: level === "hard" && !undoUsed });
  }, [over, winner, mode, cpuColor, level, undoUsed]);

  const undo = () => {
    if (over || moves.length === 0) return;
    if (mode === "cpu") {
      // 自分の直前の手まで戻す (CPU が応手済みなら 2 手、まだなら 1 手)。
      const humanMoveParity = humanBlack ? 0 : 1;
      const lastIsCpu = (moves.length - 1) % 2 !== humanMoveParity;
      const drop = lastIsCpu ? 2 : 1;
      if (moves.length < drop) return;
      setMoves((m) => m.slice(0, m.length - drop));
      setUndoUsed(true);
    } else {
      setMoves((m) => m.slice(0, -1));
    }
    playGameSfx("tap");
  };

  // 開始済み・未完了の CPU 戦をやめるときは敗北として記録する (負け逃げ防止)。
  const reportAbandon = () => {
    if (mode === "cpu" && !over && moves.length > 0 && reportedRef.current !== gameIdRef.current) {
      reportedRef.current = gameIdRef.current;
      reportLocalGameResult("gomoku", "lose");
    }
  };

  const changeMode = (m: Mode) => {
    if (m === mode) return;
    reportAbandon();
    setMode(m);
    newGame();
  };
  const changeSide = (black: boolean) => {
    if (black === humanBlack) return;
    reportAbandon();
    setHumanBlack(black);
    newGame();
  };
  const changeLevel = (l: CpuLevel) => {
    if (l === level) return;
    reportAbandon();
    setLevel(l);
    newGame();
  };

  const idxFromPointer = (e: React.PointerEvent<SVGSVGElement> | React.MouseEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = Math.round(((e.clientX - r.left) / r.width) * (GOMOKU_N + 1)) - 1;
    const y = Math.round(((e.clientY - r.top) / r.height) * (GOMOKU_N + 1)) - 1;
    return inside(x, y) ? y * GOMOKU_N + x : null;
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const mid = Math.floor(GOMOKU_N / 2) * GOMOKU_N + Math.floor(GOMOKU_N / 2);
    const cur = cursor ?? mid;
    let nx = cur % GOMOKU_N;
    let ny = Math.floor(cur / GOMOKU_N);
    if (e.key === "ArrowLeft") nx--;
    else if (e.key === "ArrowRight") nx++;
    else if (e.key === "ArrowUp") ny--;
    else if (e.key === "ArrowDown") ny++;
    else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      humanPlace(cur);
      return;
    } else return;
    e.preventDefault();
    if (inside(nx, ny)) setCursor(ny * GOMOKU_N + nx);
    else if (cursor === null) setCursor(mid);
  };

  const name = (c: Cell) => (c === 1 ? "黒" : "白");
  let status: string;
  if (winner) status = mode === "cpu" ? (winner === cpuColor ? "CPU の勝ち…もう一局！" : "あなたの勝ち！") : `${name(winner)}の勝ち！`;
  else if (full) status = "引き分け";
  else if (mode === "cpu") status = cpuTurn ? "CPU が考えています…" : `あなたの番（${name(turn)}）`;
  else status = `${name(turn)}の番`;

  const stoneAt = (i: number) => ({ cx: (i % GOMOKU_N) + 1, cy: Math.floor(i / GOMOKU_N) + 1 });
  const stars = [3, 7, 11];

  return (
    <div className="mx-auto w-full max-w-[640px] space-y-3 select-none">
      <style>{`
        @keyframes gmDrop { from { transform: scale(1.6); opacity: 0; } to { transform: scale(1); opacity: 1; } }
        .gm-stone { transform-box: fill-box; transform-origin: center; animation: gmDrop 0.16s ease-out both; }
        @media (prefers-reduced-motion: reduce) { .gm-stone { animation: none; } }
      `}</style>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-xl bg-white/10 p-1" role="radiogroup" aria-label="対戦相手">
          {(["cpu", "two"] as const).map((m) => (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={mode === m}
              onClick={() => changeMode(m)}
              className={`rounded-lg px-3 py-1.5 text-sm font-black transition-colors ${mode === m ? "game-btn-primary" : "text-white/75 hover:bg-white/10"}`}
            >
              {m === "cpu" ? "CPUと対戦" : "2人で遊ぶ"}
            </button>
          ))}
        </div>
        {mode === "cpu" && (
          <div className="inline-flex rounded-xl bg-white/10 p-1" role="radiogroup" aria-label="あなたの色">
            {([true, false] as const).map((b) => (
              <button
                key={String(b)}
                type="button"
                role="radio"
                aria-checked={humanBlack === b}
                onClick={() => changeSide(b)}
                className={`rounded-lg px-3 py-1.5 text-sm font-black transition-colors ${humanBlack === b ? "bg-white text-slate-900" : "text-white/75 hover:bg-white/10"}`}
              >
                {b ? "● 先手（黒）" : "○ 後手（白）"}
              </button>
            ))}
          </div>
        )}
      </div>
      {mode === "cpu" && (
        <div>
          <CpuLevelPicker level={level} onChange={changeLevel} />
          <p className="mt-1 text-xs text-white/60">{LEVEL_NOTE[level]}</p>
        </div>
      )}

      <div
        className={`flex items-center justify-between rounded-2xl px-4 py-2.5 text-sm font-black ${
          over ? "bg-amber-400/20 text-amber-200" : cpuTurn ? "bg-white/10 text-white/80" : "bg-sky-500/20 text-sky-100"
        }`}
        role="status"
        aria-live="polite"
      >
        <span className="inline-flex items-center gap-2">
          {!over && <span className={`inline-block h-3.5 w-3.5 rounded-full border border-white/40 ${turn === 1 ? "bg-black" : "bg-white"}`} aria-hidden="true" />}
          {status}
        </span>
        <span className="text-xs font-bold tabular-nums text-white/60">{moves.length}手目</span>
      </div>

      <div className="rounded-2xl bg-gradient-to-br from-[#e2b266] to-[#c28b3c] p-1.5 shadow-[0_14px_36px_rgba(0,0,0,0.45)] ring-1 ring-black/30">
        <svg
          viewBox={`0 0 ${GOMOKU_N + 1} ${GOMOKU_N + 1}`}
          className="block h-auto w-full touch-manipulation rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-white"
          role="application"
          aria-label="五目並べの盤。矢印キーで移動、Enterで置く"
          tabIndex={0}
          onKeyDown={onKeyDown}
          onBlur={() => setCursor(null)}
          onPointerMove={(e) => {
            if (e.pointerType === "mouse") setHover(idxFromPointer(e));
          }}
          onPointerLeave={() => setHover(null)}
          onClick={(e) => {
            const i = idxFromPointer(e);
            if (i !== null) humanPlace(i);
          }}
        >
          <defs>
            <radialGradient id="gm-black" cx="35%" cy="30%" r="75%">
              <stop offset="0%" stopColor="#6b6b73" />
              <stop offset="55%" stopColor="#1b1b20" />
              <stop offset="100%" stopColor="#050507" />
            </radialGradient>
            <radialGradient id="gm-white" cx="35%" cy="30%" r="75%">
              <stop offset="0%" stopColor="#ffffff" />
              <stop offset="70%" stopColor="#ececf0" />
              <stop offset="100%" stopColor="#b9b9c4" />
            </radialGradient>
          </defs>
          {Array.from({ length: GOMOKU_N }, (_, i) => (
            <g key={i} stroke="#5b3c12" strokeWidth={0.04}>
              <line x1={1} y1={i + 1} x2={GOMOKU_N} y2={i + 1} />
              <line x1={i + 1} y1={1} x2={i + 1} y2={GOMOKU_N} />
            </g>
          ))}
          {stars.flatMap((a) => stars.map((b) => <circle key={`s${a}-${b}`} cx={a + 1} cy={b + 1} r={0.1} fill="#5b3c12" />))}

          {hover !== null && !over && !cpuTurn && !board[hover] && (
            <circle {...stoneAt(hover)} r={0.42} fill={turn === 1 ? "#000" : "#fff"} opacity={0.35} />
          )}
          {cursor !== null && !board[cursor] && (
            <rect x={stoneAt(cursor).cx - 0.46} y={stoneAt(cursor).cy - 0.46} width={0.92} height={0.92} rx={0.12} fill="none" stroke="#2563eb" strokeWidth={0.07} />
          )}

          {moves.map((idx, n) => {
            const { cx, cy } = stoneAt(idx);
            const black = n % 2 === 0;
            return (
              <g key={idx}>
                <circle cx={cx + 0.04} cy={cy + 0.07} r={0.44} fill="rgba(0,0,0,0.28)" />
                <circle className="gm-stone" cx={cx} cy={cy} r={0.44} fill={black ? "url(#gm-black)" : "url(#gm-white)"} stroke={black ? "#000" : "#9a9aa6"} strokeWidth={0.02} />
              </g>
            );
          })}

          {last !== null && !winLine && <circle cx={stoneAt(last).cx} cy={stoneAt(last).cy} r={0.14} fill="#ef4444" />}
          {winLine && (
            <>
              <line
                x1={stoneAt(winLine[0]).cx}
                y1={stoneAt(winLine[0]).cy}
                x2={stoneAt(winLine[winLine.length - 1]).cx}
                y2={stoneAt(winLine[winLine.length - 1]).cy}
                stroke="#facc15"
                strokeWidth={0.16}
                strokeLinecap="round"
                opacity={0.9}
              />
              {winLine.map((i) => (
                <circle key={i} cx={stoneAt(i).cx} cy={stoneAt(i).cy} r={0.5} fill="none" stroke="#facc15" strokeWidth={0.08} />
              ))}
            </>
          )}
        </svg>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={undo}
          disabled={over || moves.length === 0 || (mode === "cpu" && cpuTurn)}
          className="game-btn-ghost inline-flex items-center justify-center gap-1.5 rounded-xl py-2.5 text-sm font-black disabled:opacity-40"
        >
          <Undo2 size={16} /> もどす
        </button>
        <button type="button" onClick={() => { playGameSfx("tap"); reportAbandon(); newGame(); }} className="game-btn-primary inline-flex items-center justify-center gap-1.5 rounded-xl py-2.5 text-sm font-black">
          <RotateCcw size={16} /> {over ? "もう一局" : "最初からやり直す"}
        </button>
      </div>
      <p className="text-center text-xs text-white/55">縦・横・斜めに先に5つ並べたら勝ち。キーボードは矢印キーとEnterでも置けます。</p>
    </div>
  );
}
