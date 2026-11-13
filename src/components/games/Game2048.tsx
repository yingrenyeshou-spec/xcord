"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { reportGameResult, updateScoreRecord } from "@/lib/gameStats";

// 2048 (ソロ)。サーバー通信なし・ローカルのみ。
// ベストスコアは localStorage (xcord.2048.best) に保存する。

const SIZE = 4;
const BEST_KEY = "xcord.2048.best";

type Grid = number[][];
type Direction = "up" | "down" | "left" | "right";

function emptyGrid(): Grid {
  return Array.from({ length: SIZE }, () => Array(SIZE).fill(0));
}

function randomEmptyCell(grid: Grid): [number, number] | null {
  const cells: [number, number][] = [];
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      if (grid[r][c] === 0) cells.push([r, c]);
    }
  }
  if (cells.length === 0) return null;
  return cells[Math.floor(Math.random() * cells.length)];
}

function spawnTile(grid: Grid): Grid {
  const next = grid.map((row) => [...row]);
  const cell = randomEmptyCell(next);
  if (!cell) return next;
  // 2 が 90%、4 が 10%
  next[cell[0]][cell[1]] = Math.random() < 0.9 ? 2 : 4;
  return next;
}

function startGrid(): Grid {
  return spawnTile(spawnTile(emptyGrid()));
}

/** 1 行を左へスライド＆合体。合体は 1 移動につき 1 回まで。 */
function slideRow(row: number[]): { row: number[]; gained: number } {
  const tiles = row.filter((v) => v !== 0);
  const merged: number[] = [];
  let gained = 0;
  for (let i = 0; i < tiles.length; i++) {
    if (i + 1 < tiles.length && tiles[i] === tiles[i + 1]) {
      const v = tiles[i] * 2;
      merged.push(v);
      gained += v;
      i++;
    } else {
      merged.push(tiles[i]);
    }
  }
  while (merged.length < SIZE) merged.push(0);
  return { row: merged, gained };
}

function gridsEqual(a: Grid, b: Grid): boolean {
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      if (a[r][c] !== b[r][c]) return false;
    }
  }
  return true;
}

function hasWon(grid: Grid): boolean {
  return grid.some((row) => row.includes(2048));
}

function canMove(grid: Grid): boolean {
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      if (grid[r][c] === 0) return true;
      if (c + 1 < SIZE && grid[r][c] === grid[r][c + 1]) return true;
      if (r + 1 < SIZE && grid[r][c] === grid[r + 1][c]) return true;
    }
  }
  return false;
}

function moveGrid(grid: Grid, dir: Direction): { grid: Grid; gained: number; moved: boolean } {
  let gained = 0;
  let next: Grid;
  if (dir === "left") {
    next = grid.map((row) => {
      const s = slideRow(row);
      gained += s.gained;
      return s.row;
    });
  } else if (dir === "right") {
    next = grid.map((row) => {
      const s = slideRow([...row].reverse());
      gained += s.gained;
      return s.row.reverse();
    });
  } else {
    // up / down は転置して行方向に処理する
    const transposed: Grid = Array.from({ length: SIZE }, (_, c) => grid.map((row) => row[c]));
    const slid = transposed.map((row) => {
      const s = dir === "up" ? slideRow(row) : slideRow([...row].reverse());
      gained += s.gained;
      return dir === "up" ? s.row : s.row.reverse();
    });
    next = Array.from({ length: SIZE }, (_, r) => slid.map((row) => row[r]));
  }
  return { grid: next, gained, moved: !gridsEqual(grid, next) };
}

function tileStyle(value: number): { bg: string; fg: string } {
  switch (value) {
    case 2:
      return { bg: "#eee4da", fg: "#776e65" };
    case 4:
      return { bg: "#ede0c8", fg: "#776e65" };
    case 8:
      return { bg: "#f2b179", fg: "#f9f6f2" };
    case 16:
      return { bg: "#f59563", fg: "#f9f6f2" };
    case 32:
      return { bg: "#f67c5f", fg: "#f9f6f2" };
    case 64:
      return { bg: "#f65e3b", fg: "#f9f6f2" };
    case 128:
      return { bg: "#edcf72", fg: "#f9f6f2" };
    case 256:
      return { bg: "#edcc61", fg: "#f9f6f2" };
    case 512:
      return { bg: "#edc850", fg: "#f9f6f2" };
    case 1024:
      return { bg: "#edc53f", fg: "#f9f6f2" };
    case 2048:
      return { bg: "#edc22e", fg: "#f9f6f2" };
    default:
      return { bg: "#3c3a32", fg: "#f9f6f2" };
  }
}

function tileFontSize(value: number): string {
  if (value >= 1024) return "text-xl sm:text-2xl";
  if (value >= 128) return "text-2xl sm:text-3xl";
  return "text-3xl sm:text-4xl";
}

const KEY_TO_DIR: Record<string, Direction> = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
  w: "up",
  W: "up",
  s: "down",
  S: "down",
  a: "left",
  A: "left",
  d: "right",
  D: "right",
};

export default function Game2048() {
  const [grid, setGrid] = useState<Grid>(() => startGrid());
  const [score, setScore] = useState(0);
  const [best, setBest] = useState(0);
  const [won, setWon] = useState(false);
  const [keepPlaying, setKeepPlaying] = useState(false);
  const [over, setOver] = useState(false);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  // 連打でも最新の盤面で判定できるよう、盤面を ref でも持つ
  const gridRef = useRef<Grid>(grid);
  const scoreRef = useRef(0);
  const winReported = useRef(false); // 2048 達成の勝利は 1 ゲームに 1 回だけ記録する
  const overReported = useRef(false);
  useEffect(() => {
    gridRef.current = grid;
  }, [grid]);

  // ベストスコアを読み込む
  useEffect(() => {
    try {
      const saved = Number(localStorage.getItem(BEST_KEY) || 0);
      if (Number.isFinite(saved) && saved > 0) setBest(saved);
    } catch {
      /* localStorage が使えなくても遊べる */
    }
  }, []);

  // スコアがベストを超えたら保存する
  useEffect(() => {
    if (score > best) {
      setBest(score);
      try {
        localStorage.setItem(BEST_KEY, String(score));
      } catch {
        /* 保存できなくても遊べる */
      }
    }
  }, [score, best]);

  const doMove = useCallback(
    (dir: Direction) => {
      // 勝利メッセージが出ている間は、続ける/やめるを選ぶまで動かさない
      if (over || won) return;
      const { grid: next, gained, moved } = moveGrid(gridRef.current, dir);
      if (!moved) return;
      const withTile = spawnTile(next);
      setGrid(withTile);
      const newScore = scoreRef.current + gained;
      scoreRef.current = newScore;
      setScore(newScore);
      if (!keepPlaying && hasWon(withTile)) setWon(true);
      if (hasWon(withTile) && !winReported.current) {
        winReported.current = true;
        reportGameResult("game2048", "win", { record: { key: "game2048:score", value: newScore } });
      }
      if (!canMove(withTile)) {
        setOver(true);
        if (!overReported.current) {
          overReported.current = true;
          if (winReported.current) updateScoreRecord("game2048:score", newScore);
          else reportGameResult("game2048", "lose", { record: { key: "game2048:score", value: newScore } });
        }
      }
    },
    [over, won, keepPlaying]
  );

  const newGame = useCallback(() => {
    // 途中でやめた場合も、これまでのスコアは最高記録に反映しておく
    if (scoreRef.current > 0) updateScoreRecord("game2048:score", scoreRef.current);
    scoreRef.current = 0;
    winReported.current = false;
    overReported.current = false;
    setGrid(startGrid());
    setScore(0);
    setWon(false);
    setKeepPlaying(false);
    setOver(false);
  }, []);

  // キーボード操作 (矢印キー + WASD)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
      const dir = KEY_TO_DIR[e.key];
      if (!dir) return;
      e.preventDefault();
      doMove(dir);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [doMove]);

  // スワイプ操作 (タッチ)
  const onTouchStart = (e: React.TouchEvent) => {
    const t = e.touches[0];
    touchStart.current = { x: t.clientX, y: t.clientY };
  };
  const onTouchEnd = (e: React.TouchEvent) => {
    const start = touchStart.current;
    touchStart.current = null;
    if (!start) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    if (Math.max(Math.abs(dx), Math.abs(dy)) < 24) return;
    doMove(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "right" : "left") : dy > 0 ? "down" : "up");
  };

  return (
    <div className="w-full max-w-md mx-auto select-none">
      <style>{`@keyframes tile-pop-2048 { 0% { transform: scale(0.6); opacity: 0.4; } 100% { transform: scale(1); opacity: 1; } }`}</style>

      {/* ヘッダー: タイトル + スコア */}
      <div className="flex items-end justify-between gap-3 mb-3">
        <div>
          <h2 className="text-4xl font-black leading-none text-gray-800 dark:text-white">2048</h2>
          <p className="text-xs text-gray-500 dark:text-gray-400 mt-1.5">同じ数字を合体させて 2048 を作ろう</p>
        </div>
        <div className="flex gap-2 shrink-0">
          <div className="rounded-xl bg-gray-100 dark:bg-white/10 px-3 py-1.5 text-center min-w-[72px]">
            <div className="text-[10px] font-bold tracking-wider text-gray-500 dark:text-gray-400">スコア</div>
            <div className="text-lg font-black leading-tight tabular-nums text-gray-800 dark:text-white">{score}</div>
          </div>
          <div className="rounded-xl bg-gray-100 dark:bg-white/10 px-3 py-1.5 text-center min-w-[72px]">
            <div className="text-[10px] font-bold tracking-wider text-gray-500 dark:text-gray-400">ベスト</div>
            <div className="text-lg font-black leading-tight tabular-nums text-gray-800 dark:text-white">{best}</div>
          </div>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 mb-3">
        <p className="text-xs text-gray-500 dark:text-gray-400">矢印キー / WASD / スワイプで操作</p>
        <button onClick={newGame} className="game-btn-primary px-4 py-2 rounded-xl font-black text-sm shrink-0">
          新しいゲーム
        </button>
      </div>

      {/* ボード */}
      <div
        className="relative rounded-2xl bg-[#bbada0] dark:bg-[#3a3a3a] p-2 sm:p-2.5 touch-none"
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
      >
        <div className="grid grid-cols-4 gap-2 sm:gap-2.5">
          {grid.map((row, r) =>
            row.map((value, c) => {
              const style = value === 0 ? null : tileStyle(value);
              return (
                <div
                  key={value === 0 ? `empty-${r}-${c}` : `tile-${r}-${c}-${value}`}
                  className="aspect-square rounded-xl flex items-center justify-center font-black tabular-nums"
                  style={
                    value === 0
                      ? { backgroundColor: "rgba(238, 228, 218, 0.35)" }
                      : {
                          backgroundColor: style!.bg,
                          color: style!.fg,
                          boxShadow: value === 2048 ? "0 0 24px rgba(237, 194, 46, 0.7)" : undefined,
                          animation: "tile-pop-2048 120ms ease-out",
                        }
                  }
                >
                  {value !== 0 && <span className={tileFontSize(value)}>{value}</span>}
                </div>
              );
            })
          )}
        </div>

        {/* 勝利・ゲームオーバーのオーバーレイ */}
        {(won || over) && (
          <div className="absolute inset-0 rounded-2xl bg-black/55 backdrop-blur-[2px] flex flex-col items-center justify-center gap-3 p-4 text-center">
            {won && !over && (
              <>
                <div className="text-3xl font-black text-white">2048達成！</div>
                <p className="text-sm text-white/80">おめでとう！このまま続けられるよ</p>
                <button
                  onClick={() => {
                    setWon(false);
                    setKeepPlaying(true);
                  }}
                  className="game-btn-primary px-5 py-2.5 rounded-xl font-black text-sm"
                >
                  続ける
                </button>
              </>
            )}
            {over && (
              <>
                <div className="text-3xl font-black text-white">ゲームオーバー</div>
                <p className="text-sm text-white/80">スコア: {score}</p>
                <button onClick={newGame} className="game-btn-primary px-5 py-2.5 rounded-xl font-black text-sm">
                  もう一度
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {/* 画面上の矢印ボタン (モバイル / タッチ用) */}
      <div className="mt-4 flex flex-col items-center gap-2">
        <button
          onClick={() => doMove("up")}
          aria-label="上へ"
          className="w-14 h-12 rounded-xl bg-gray-200 dark:bg-white/10 hover:bg-gray-300 dark:hover:bg-white/20 active:scale-95 text-xl font-black text-gray-700 dark:text-white transition"
        >
          ▲
        </button>
        <div className="flex gap-2">
          <button
            onClick={() => doMove("left")}
            aria-label="左へ"
            className="w-14 h-12 rounded-xl bg-gray-200 dark:bg-white/10 hover:bg-gray-300 dark:hover:bg-white/20 active:scale-95 text-xl font-black text-gray-700 dark:text-white transition"
          >
            ◀
          </button>
          <button
            onClick={() => doMove("down")}
            aria-label="下へ"
            className="w-14 h-12 rounded-xl bg-gray-200 dark:bg-white/10 hover:bg-gray-300 dark:hover:bg-white/20 active:scale-95 text-xl font-black text-gray-700 dark:text-white transition"
          >
            ▼
          </button>
          <button
            onClick={() => doMove("right")}
            aria-label="右へ"
            className="w-14 h-12 rounded-xl bg-gray-200 dark:bg-white/10 hover:bg-gray-300 dark:hover:bg-white/20 active:scale-95 text-xl font-black text-gray-700 dark:text-white transition"
          >
            ▶
          </button>
        </div>
      </div>
    </div>
  );
}
