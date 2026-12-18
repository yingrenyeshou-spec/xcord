"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { loadStats, LEADERBOARD_JUMP_STORAGE_KEY, reportGameResult } from "@/lib/gameStats";
import { clearResume, loadResume } from "@/lib/gameResume";
import { useGameResume } from "@/lib/useGameResume";
import { Confetti, CountUp, NewBestBadge } from "./CraftBits";

// マインスイーパー (ソロ)。ローカルのみ。
// - 最初のクリックと周囲 8 マスは必ず安全 (最初のクリックで地雷を配置)
// - 数字マスをクリックすると、周囲の旗の数が一致していれば残りを一括で開く (チョーディング)
// - タッチ操作向けに「旗モード」と、長押しで旗を立てる操作に対応
// - タイムはゲームを始めた最初のクリックから計測。クリア時に難易度別ベストを保存

type Difficulty = "easy" | "normal" | "hard";

const LEVELS: Record<Difficulty, { label: string; desc: string; rows: number; cols: number; mines: number }> = {
  easy: { label: "かんたん", desc: "9×9・地雷10個。まずはここから", rows: 9, cols: 9, mines: 10 },
  normal: { label: "ふつう", desc: "12×12・地雷24個。慣れてきたら", rows: 12, cols: 12, mines: 24 },
  hard: { label: "むずかしい", desc: "16×16・地雷40個。上級者向け", rows: 16, cols: 16, mines: 40 },
};

type Cell = { mine: boolean; adj: number; open: boolean; flag: boolean };
type Phase = "ready" | "playing" | "won" | "lost";

const NUM_COLORS = ["", "#60a5fa", "#4ade80", "#f87171", "#a78bfa", "#fb923c", "#2dd4bf", "#e5e7eb", "#9ca3af"];

function emptyBoard(rows: number, cols: number): Cell[] {
  return Array.from({ length: rows * cols }, () => ({ mine: false, adj: 0, open: false, flag: false }));
}

function neighbors(i: number, rows: number, cols: number): number[] {
  const r = Math.floor(i / cols);
  const c = i % cols;
  const out: number[] = [];
  for (let dr = -1; dr <= 1; dr++) {
    for (let dc = -1; dc <= 1; dc++) {
      if (dr === 0 && dc === 0) continue;
      const nr = r + dr;
      const nc = c + dc;
      if (nr >= 0 && nr < rows && nc >= 0 && nc < cols) out.push(nr * cols + nc);
    }
  }
  return out;
}

/** 最初に開くマス (safe) とその周囲を避けて地雷を配置し、隣接数を計算する。 */
function placeMines(rows: number, cols: number, mines: number, safe: number): Cell[] {
  const board = emptyBoard(rows, cols);
  const forbidden = new Set<number>([safe, ...neighbors(safe, rows, cols)]);
  const candidates: number[] = [];
  for (let i = 0; i < rows * cols; i++) if (!forbidden.has(i)) candidates.push(i);
  // Fisher-Yates で先頭 mines 個を地雷にする
  for (let i = candidates.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
  }
  for (const idx of candidates.slice(0, mines)) board[idx].mine = true;
  for (let i = 0; i < board.length; i++) {
    if (board[i].mine) continue;
    board[i].adj = neighbors(i, rows, cols).filter((n) => board[n].mine).length;
  }
  return board;
}

/** 0 のマスから連鎖して開く (キューで処理するので再帰の深さ制限に当たらない)。 */
function floodOpen(board: Cell[], start: number, rows: number, cols: number): Cell[] {
  const next = board.map((c) => ({ ...c }));
  const queue = [start];
  while (queue.length) {
    const i = queue.pop()!;
    const cell = next[i];
    if (cell.open || cell.flag) continue;
    cell.open = true;
    if (cell.adj === 0 && !cell.mine) {
      for (const n of neighbors(i, rows, cols)) if (!next[n].open && !next[n].flag) queue.push(n);
    }
  }
  return next;
}

/** 秒を m:ss 形式にする。 */
function fmtTime(s: number): string {
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** 途中再開用の保存内容。地雷の配置ごと残す (再抽選しない)。 */
type MinesweeperSave = {
  difficulty: Difficulty;
  board: Cell[];
  seconds: number;
  flagMode: boolean;
};

/** 保存された盤面を検証する。壊れていたら null (新規開始になる)。 */
function loadSavedMinesweeper(): MinesweeperSave | null {
  const session = loadResume<MinesweeperSave>("minesweeper");
  if (!session) return null;
  const s = session.state;
  if (typeof s !== "object" || s === null) return null;
  const difficulty = (s as MinesweeperSave).difficulty;
  if (difficulty !== "easy" && difficulty !== "normal" && difficulty !== "hard") return null;
  const level = LEVELS[difficulty];
  const board = (s as MinesweeperSave).board;
  if (!Array.isArray(board) || board.length !== level.rows * level.cols) return null;
  let mines = 0;
  let opened = 0;
  for (const c of board) {
    if (
      typeof c !== "object" ||
      c === null ||
      typeof c.mine !== "boolean" ||
      !Number.isInteger(c.adj) ||
      c.adj < 0 ||
      c.adj > 8 ||
      typeof c.open !== "boolean" ||
      typeof c.flag !== "boolean"
    )
      return null;
    if (c.mine) mines++;
    if (c.open) opened++;
  }
  // 地雷数が合わない・1マスも開いていない (まだ始まっていない) 保存は使わない。
  if (mines !== level.mines || opened === 0) return null;
  const seconds = (s as MinesweeperSave).seconds;
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > 999) return null;
  return {
    difficulty,
    board: board.map((c) => ({ ...c })),
    seconds,
    flagMode: (s as MinesweeperSave).flagMode === true,
  };
}

export default function Minesweeper({ resumeFromSave = false }: { resumeFromSave?: boolean } = {}) {
  // 途中再開: 初回マウント時に一度だけ保存を読む (resumeFromSave のときだけ)。
  const [saved] = useState<MinesweeperSave | null>(() => (resumeFromSave ? loadSavedMinesweeper() : null));
  const [difficulty, setDifficulty] = useState<Difficulty>(saved?.difficulty ?? "easy");
  const level = LEVELS[difficulty];
  const [board, setBoard] = useState<Cell[]>(() => (saved ? saved.board : emptyBoard(level.rows, level.cols)));
  const [phase, setPhase] = useState<Phase>(saved ? "playing" : "ready");
  const [flagMode, setFlagMode] = useState(saved?.flagMode ?? false);
  const [seconds, setSeconds] = useState(saved?.seconds ?? 0);
  const [best, setBest] = useState<number | null>(null);
  // 演出用ステート
  const [blownMine, setBlownMine] = useState<number | null>(null);
  const [popCells, setPopCells] = useState<number[]>([]);
  const [shakeCell, setShakeCell] = useState<number | null>(null);
  const [pressing, setPressing] = useState<number | null>(null);
  const [overlayHidden, setOverlayHidden] = useState(false);
  const [newBest, setNewBest] = useState(false);
  const startedAt = useRef<number | null>(null);
  // #22 (2026-12-11 日次スイープ): タブを隠していた時刻 (復帰時の時計ずらし用)。
  const hiddenAtRef = useRef<number | null>(null);
  const reported = useRef(false);
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const popTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shakeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressed = useRef(false);
  // 長押しタイマーのコールバックから最新の盤面・進行状態を読むための ref
  const phaseRef = useRef<Phase>(phase);
  const boardRef = useRef<Cell[]>(board);

  // 難易度ごとのベストタイムを読み込む
  useEffect(() => {
    const v = loadStats().records[`minesweeper:${difficulty}`];
    setBest(typeof v === "number" ? v : null);
  }, [difficulty, phase]);

  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);
  useEffect(() => {
    boardRef.current = board;
  }, [board]);

  // 途中再開: タイマーの起点を保存された経過秒数から復元する。
  // (タイマー effect より先に宣言してあるため、最初の tick より前に設定される。)
  useEffect(() => {
    if (saved) startedAt.current = Date.now() - saved.seconds * 1000;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 途中再開の自動保存: プレイ中だけ盤面・経過秒数・旗モードを残す。
  // まだ始まっていない・勝敗が決まった盤面は保存しない (null で保存を消す)。
  const snapRef = useRef({ difficulty, board, phase, seconds, flagMode });
  snapRef.current = { difficulty, board, phase, seconds, flagMode };
  useGameResume<MinesweeperSave>("minesweeper", () => {
    const s = snapRef.current;
    if (s.phase !== "playing") return null;
    const elapsed = startedAt.current
      ? Math.min(999, Math.floor((Date.now() - startedAt.current) / 1000))
      : s.seconds;
    return { difficulty: s.difficulty, board: s.board, seconds: elapsed, flagMode: s.flagMode };
  });

  const reset = useCallback((d: Difficulty) => {
    // 新しい盤面を始めたら途中保存は破棄する (古い盤面に戻らないように)。
    clearResume("minesweeper");
    const l = LEVELS[d];
    setBoard(emptyBoard(l.rows, l.cols));
    setPhase("ready");
    setSeconds(0);
    setBlownMine(null);
    setPopCells([]);
    setShakeCell(null);
    setPressing(null);
    setOverlayHidden(false);
    setNewBest(false);
    startedAt.current = null;
    reported.current = false;
    if (popTimer.current) clearTimeout(popTimer.current);
    if (shakeTimer.current) clearTimeout(shakeTimer.current);
  }, []);

  const changeDifficulty = (d: Difficulty) => {
    setDifficulty(d);
    reset(d);
  };

  // 勝敗が決まったら結果オーバーレイを出す
  useEffect(() => {
    if (phase === "won" || phase === "lost") setOverlayHidden(false);
  }, [phase]);

  // タイマー (プレイ中だけ動かす。アンマウント時に必ず解除)
  useEffect(() => {
    if (phase !== "playing") return;
    const t = setInterval(() => {
      if (startedAt.current) setSeconds(Math.min(999, Math.floor((Date.now() - startedAt.current) / 1000)));
    }, 250);
    return () => clearInterval(t);
  }, [phase]);

  // #22 (2026-12-11 日次スイープ): タブを隠している間は時計を止める。
  // 復帰時に startedAt を隠れていた分だけ後ろへずらす。
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) {
        hiddenAtRef.current = Date.now();
      } else if (hiddenAtRef.current !== null) {
        const hiddenMs = Date.now() - hiddenAtRef.current;
        hiddenAtRef.current = null;
        if (startedAt.current) startedAt.current += hiddenMs;
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  useEffect(() => {
    return () => {
      if (pressTimer.current) clearTimeout(pressTimer.current);
      if (popTimer.current) clearTimeout(popTimer.current);
      if (shakeTimer.current) clearTimeout(shakeTimer.current);
    };
  }, []);

  /** 開いたばかりのマスをポンっと弾ませる。 */
  const flashPop = useCallback((cells: number[]) => {
    if (!cells.length) return;
    setPopCells(cells);
    if (popTimer.current) clearTimeout(popTimer.current);
    popTimer.current = setTimeout(() => setPopCells([]), 380);
  }, []);

  /** チョーディング失敗時にマスをブルッと震わせる。 */
  const flashShake = useCallback((i: number) => {
    setShakeCell(i);
    if (shakeTimer.current) clearTimeout(shakeTimer.current);
    shakeTimer.current = setTimeout(() => setShakeCell(null), 400);
  }, []);

  const finish = useCallback(
    (result: "win" | "lose", finalSeconds: number) => {
      if (reported.current) return;
      reported.current = true;
      if (result === "win") {
        reportGameResult("minesweeper", "win", {
          record: { key: `minesweeper:${difficulty}`, value: Math.max(1, finalSeconds), lowerIsBetter: true },
          // 難易度別ランキング用 (GameResult.reason 列に保存される)。
          difficulty,
        });
      } else {
        // 負けも難易度付きで送る (難易度別タブの「○戦」が正しく数えられるように)。
        reportGameResult("minesweeper", "lose", { difficulty });
      }
    },
    [difficulty],
  );

  const checkWin = (b: Cell[]) => b.every((c) => c.mine || c.open);

  const openCell = (i: number) => {
    if (phase === "won" || phase === "lost") return;
    let working = board;
    if (phase === "ready") {
      working = placeMines(level.rows, level.cols, level.mines, i);
      startedAt.current = Date.now();
      setPhase("playing");
    }
    const cell = working[i];
    if (cell.flag || cell.open) {
      if (cell.open && cell.adj > 0) {
        // 旗の数が合わなければ震わせて教えて、合えばチョーディング
        const ns = neighbors(i, level.rows, level.cols);
        const flags = ns.filter((n) => working[n].flag).length;
        if (flags !== cell.adj) flashShake(i);
        else chord(i, working);
      }
      return;
    }
    if (cell.mine) {
      // 地雷を全部見せて負け (踏んだ地雷は目立たせる)
      const shown = working.map((c) => (c.mine ? { ...c, open: true } : c));
      setBoard(shown);
      setBlownMine(i);
      setPhase("lost");
      finish("lose", seconds);
      return;
    }
    const next = floodOpen(working, i, level.rows, level.cols);
    const newly = next.map((c, idx) => (c.open && !working[idx].open ? idx : -1)).filter((idx) => idx >= 0);
    flashPop(newly);
    setBoard(next);
    if (checkWin(next)) {
      const final = startedAt.current ? Math.min(999, Math.floor((Date.now() - startedAt.current) / 1000)) : seconds;
      setSeconds(final);
      setPhase("won");
      setNewBest(best === null || final < best);
      // 勝ったら地雷に自動で旗を立てる
      setBoard(next.map((c) => (c.mine ? { ...c, flag: true } : c)));
      finish("win", final);
    }
  };

  /** 開いた数字マスの周囲の旗数が一致していれば、残りの隣接マスを一括で開く。 */
  const chord = (i: number, working: Cell[]) => {
    const ns = neighbors(i, level.rows, level.cols);
    const flags = ns.filter((n) => working[n].flag).length;
    if (flags !== working[i].adj) return;
    let next = working;
    let hitMine = false;
    let blown: number | null = null;
    for (const n of ns) {
      if (next[n].flag || next[n].open) continue;
      if (next[n].mine) {
        hitMine = true;
        blown = n;
        continue;
      }
      next = floodOpen(next, n, level.rows, level.cols);
    }
    if (hitMine) {
      setBoard(next.map((c) => (c.mine ? { ...c, open: true } : c)));
      setBlownMine(blown);
      setPhase("lost");
      finish("lose", seconds);
      return;
    }
    const newly = next.map((c, idx) => (c.open && !working[idx].open ? idx : -1)).filter((idx) => idx >= 0);
    flashPop(newly);
    setBoard(next);
    if (checkWin(next)) {
      const final = startedAt.current ? Math.min(999, Math.floor((Date.now() - startedAt.current) / 1000)) : seconds;
      setSeconds(final);
      setPhase("won");
      setNewBest(best === null || final < best);
      setBoard(next.map((c) => (c.mine ? { ...c, flag: true } : c)));
      finish("win", final);
    }
  };

  const toggleFlag = (i: number) => {
    // ref 経由で最新の状態を見る (長押しタイマーからの呼び出しでも正しく判定できる)
    if (phaseRef.current === "won" || phaseRef.current === "lost" || phaseRef.current === "ready") return;
    if (boardRef.current[i].open) return;
    // 旗は地雷数まで (それ以上立てると「残り地雷」が負数になる)。
    if (!boardRef.current[i].flag && boardRef.current.filter((c) => c.flag).length >= level.mines) return;
    setBoard((b) => b.map((cell, idx) => (idx === i ? { ...cell, flag: !cell.flag } : cell)));
  };

  const flagsUsed = useMemo(() => board.filter((c) => c.flag).length, [board]);
  const minesLeft = Math.max(0, level.mines - flagsUsed);
  const openedSafe = useMemo(() => board.filter((c) => c.open && !c.mine).length, [board]);
  const safeTotal = level.rows * level.cols - level.mines;

  const onCellClick = (i: number) => {
    if (longPressed.current) {
      longPressed.current = false;
      return;
    }
    if (flagMode && phase !== "ready") toggleFlag(i);
    else openCell(i);
  };

  const startPress = (i: number) => {
    longPressed.current = false;
    setPressing(i);
    if (pressTimer.current) clearTimeout(pressTimer.current);
    pressTimer.current = setTimeout(() => {
      // 長押しで旗を立てるのは、旗が実際に立てられるときだけ。
      // まだ始まっていない盤面 (最初のタップ) では旗を立てず、タップを通して
      // 必ずマスを開く。開いたマスも旗を立てられないので、タップ
      // (数字マスのチョーディング) を通す。
      if (phaseRef.current !== "playing") return;
      if (boardRef.current[i].open) return;
      longPressed.current = true;
      toggleFlag(i);
      if (typeof navigator !== "undefined" && "vibrate" in navigator) {
        try {
          navigator.vibrate(15);
        } catch {
          /* noop */
        }
      }
    }, 380);
  };
  const endPress = () => {
    setPressing(null);
    if (pressTimer.current) {
      clearTimeout(pressTimer.current);
      pressTimer.current = null;
    }
  };

  const status =
    phase === "won" ? "クリア！🎉" : phase === "lost" ? "ドカーン…💥" : phase === "ready" ? "好きなマスをクリックして開始" : "地雷を避けて全部開こう";

  return (
    <div className="w-full max-w-md mx-auto rounded-3xl border border-white/10 bg-white/5 p-4 sm:p-5 text-white select-none">
      <style>{`@keyframes ms-shake{0%,100%{transform:translateX(0)}20%{transform:translateX(-4px)}40%{transform:translateX(4px)}60%{transform:translateX(-3px)}80%{transform:translateX(3px)}}`}</style>
      <h2 className="text-center text-2xl font-black tracking-tight">マインスイーパー</h2>
      <p className="mt-1 text-center text-xs text-white/75">右クリック / 長押し / 旗モードで旗を立てる ・ 最初のタップは必ず安全</p>

      <div className="mt-4 grid grid-cols-3 gap-2">
        {(Object.keys(LEVELS) as Difficulty[]).map((d) => (
          <button
            key={d}
            type="button"
            onClick={() => changeDifficulty(d)}
            aria-pressed={difficulty === d}
            className={`rounded-2xl px-2 py-2.5 text-sm font-black ${
              difficulty === d ? "game-btn-primary" : "bg-white/10 text-white/80 hover:bg-white/20"
            }`}
          >
            {difficulty === d ? "✓ " : ""}{difficulty === d ? "✓ " : ""}{LEVELS[d].label}
          </button>
        ))}
      </div>
      <p className="mt-2 text-center text-xs text-white/75">{level.desc}</p>

      <div className="mt-3 grid grid-cols-3 gap-2 text-center">
        <div className="rounded-2xl bg-white/10 px-2 py-2">
          <div className="text-xs text-white/75">残り地雷</div>
          <div className={`text-lg font-black tabular-nums ${phase === "playing" && minesLeft <= 3 ? "text-rose-300 animate-pulse" : ""}`}>
            {minesLeft}
          </div>
        </div>
        <div className="rounded-2xl bg-white/10 px-2 py-2">
          <div className="text-xs text-white/75">タイム</div>
          <div className="text-lg font-black tabular-nums">{fmtTime(seconds)}</div>
        </div>
        <div className="rounded-2xl bg-white/10 px-2 py-2">
          <div className="text-xs text-white/75">ベスト</div>
          <div className="text-lg font-black tabular-nums">{best !== null ? fmtTime(best) : "-"}</div>
        </div>
      </div>

      <p className={`mt-3 flex items-center justify-center gap-1.5 text-center text-sm font-black ${phase === "won" ? "text-amber-300" : phase === "lost" ? "text-rose-300" : "text-white/80"}`}>
        {phase === "playing" && <span className="inline-block h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />}
        {status}
      </p>
      <div className="mt-2 flex items-center gap-2">
        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/10">
          <div
            className="h-full rounded-full bg-gradient-to-r from-sky-400 to-emerald-400 transition-all duration-300"
            style={{ width: `${safeTotal > 0 ? (openedSafe / safeTotal) * 100 : 0}%` }}
          />
        </div>
        <span className="text-xs font-bold text-white/75 tabular-nums">
          {openedSafe}/{safeTotal}
        </span>
      </div>

      {flagMode && phase !== "won" && phase !== "lost" && (
        <p className="mt-3 animate-fade-in rounded-full bg-amber-400/20 px-3 py-1.5 text-center text-xs font-black text-amber-200 ring-1 ring-amber-300/50">
          🚩 旗モード中 — タップで旗を立てる・外す
        </p>
      )}

      <div className="relative mt-3" onContextMenu={(e) => e.preventDefault()}>
        <div className="grid w-full gap-[3px]" style={{ gridTemplateColumns: `repeat(${level.cols}, minmax(0, 1fr))` }}>
          {board.map((c, i) => {
            const revealedMine = c.open && c.mine;
            const isBlown = revealedMine && i === blownMine;
            const wrongFlag = phase === "lost" && c.flag && !c.mine;
            const popping = popCells.includes(i);
            const popDelay = popping ? Math.min(popCells.indexOf(i) * 12, 120) : 0;
            return (
              <button
                key={i}
                type="button"
                aria-label={c.open ? (c.mine ? "地雷" : `数字 ${c.adj}`) : c.flag ? "旗" : "未開封"}
                onClick={() => onCellClick(i)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  // 長押しで既に旗をトグル済みの端末では contextmenu でも
                  // 発火し二重トグルで相殺されるため、その場合はスキップする
                  // (longPressed の解除は直後の click 側で行う)。
                  if (longPressed.current) return;
                  toggleFlag(i);
                }}
                onPointerDown={(e) => {
                  // 長押しで旗を立てるのはタッチ/ペンのみ (マウスは右クリックを使う)
                  if (e.pointerType !== "mouse") startPress(i);
                }}
                onPointerUp={endPress}
                onPointerLeave={endPress}
                onPointerCancel={endPress}
                className={`flex aspect-square w-full touch-manipulation items-center justify-center rounded-md font-black leading-none transition-transform duration-100 active:scale-90 ${
                  level.cols >= 16 ? "text-xs" : "text-sm"
                } ${isBlown ? "z-10 scale-110 bg-rose-600 ring-2 ring-rose-300" : revealedMine ? "bg-rose-500/70" : c.open ? "bg-white/5" : "bg-white/20 hover:bg-white/30 active:bg-white/35"} ${
                  popping ? "animate-scale-in" : ""
                } ${shakeCell === i ? "animate-[ms-shake_.35s_ease]" : ""} ${pressing === i ? "scale-90 ring-2 ring-amber-300" : ""}`}
                style={{
                  ...(c.open && !c.mine && c.adj > 0 ? { color: NUM_COLORS[c.adj] } : undefined),
                  ...(popping ? { animationDelay: `${popDelay}ms` } : undefined),
                }}
              >
                {wrongFlag ? (
                  <span className="text-rose-400">✕</span>
                ) : c.open ? (
                  c.mine ? (
                    "💣"
                  ) : c.adj > 0 ? (
                    c.adj
                  ) : (
                    ""
                  )
                ) : c.flag ? (
                  "🚩"
                ) : (
                  ""
                )}
              </button>
            );
          })}
        </div>

        {(phase === "won" || phase === "lost") && !overlayHidden && (
          <div className="absolute inset-0 z-10 flex animate-fade-in flex-col items-center gap-2 overflow-y-auto overscroll-contain rounded-2xl bg-black/60 p-4 text-center backdrop-blur-[2px] [justify-content:safe_center]">
            {phase === "won" ? (
              <>
                <Confetti />
                <div className="text-4xl">🎉</div>
                <p className="text-xl font-black text-amber-300">クリア！</p>
                <p className="text-sm font-bold text-white/90 tabular-nums">
                  {LEVELS[difficulty].label} ・ <CountUp value={seconds} format={(v) => fmtTime(v)} />
                </p>
                {newBest && <NewBestBadge />}
              </>
            ) : (
              <>
                <div className="text-4xl">💥</div>
                <p className="text-xl font-black text-rose-300">ドカーン…</p>
                <p className="text-sm font-bold text-white/90">
                  {LEVELS[difficulty].label} ・ {openedSafe}/{safeTotal} マス開いたよ
                </p>
              </>
            )}
            <div className="mt-1 flex gap-2">
              <button type="button" onClick={() => reset(difficulty)} className="game-btn-primary rounded-2xl px-4 py-2.5 text-sm font-black">
                もう一度
              </button>
              <button
                type="button"
                onClick={() => setOverlayHidden(true)}
                className="rounded-2xl bg-white/10 px-4 py-2.5 text-sm font-black text-white/80 hover:bg-white/20"
              >
                盤面を見る
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="mt-4 grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => setFlagMode((v) => !v)}
          className={`rounded-2xl px-3 py-2.5 text-sm font-black ${flagMode ? "game-btn-primary ring-2 ring-amber-300" : "bg-white/10 text-white/80 hover:bg-white/20"}`}
        >
          🚩 旗モード {flagMode ? "ON" : "OFF"}
        </button>
        <button type="button" onClick={() => reset(difficulty)} className="game-btn-primary rounded-2xl px-3 py-2.5 text-sm font-black">
          もう一度
        </button>
      </div>

      {/* 難易度別ランキングへ (今の難易度タブで開く)。 */}
      <button
        type="button"
        onClick={() => {
          try {
            window.sessionStorage.setItem(
              LEADERBOARD_JUMP_STORAGE_KEY,
              JSON.stringify({ game: "minesweeper", difficulty }),
            );
          } catch {
            /* 保存できなくてもランキングタブは開く (難易度タブは既定の全体になる) */
          }
          window.location.hash = "leaderboard";
        }}
        className="mt-2 w-full rounded-2xl bg-white/10 px-3 py-2.5 text-sm font-black text-white/80 hover:bg-white/20"
      >
        🏆 ランキングを見る（{LEVELS[difficulty].label}）
      </button>
    </div>
  );
}
