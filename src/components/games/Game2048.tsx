"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { reportGameResult, updateScoreRecord } from "@/lib/gameStats";
import { clearResume, loadResume } from "@/lib/gameResume";
import { useGameResume } from "@/lib/useGameResume";
import { Confetti, CountUp, NewBestBadge } from "./CraftBits";

// 2048 (ソロ)。サーバー通信なし・ローカルのみ。
// ベストスコアは localStorage (xcord.2048.best) に保存する。
// タイルは id 付きオブジェクトで管理し、同じ id のタイルは
// CSS transition でスライドして見える。合体・出現はポップアニメーション。

const SIZE = 4;
const BEST_KEY = "xcord.2048.best";

type Direction = "up" | "down" | "left" | "right";

type Tile = {
  id: number;
  value: number;
  row: number;
  col: number;
  /** 出現したばかり (ポップイン) */
  isNew: boolean;
  /** 合体して生まれた (ポップ) */
  isMerged: boolean;
};

type Popup = { id: number; value: number; row: number; col: number };

function emptyCells(tiles: Tile[]): [number, number][] {
  const occupied = new Set(tiles.map((t) => t.row * SIZE + t.col));
  const cells: [number, number][] = [];
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      if (!occupied.has(r * SIZE + c)) cells.push([r, c]);
    }
  }
  return cells;
}

function spawnTile(tiles: Tile[], newId: () => number): Tile[] {
  const cells = emptyCells(tiles);
  if (cells.length === 0) return tiles;
  const [r, c] = cells[Math.floor(Math.random() * cells.length)];
  // 2 が 90%、4 が 10%
  return [...tiles, { id: newId(), value: Math.random() < 0.9 ? 2 : 4, row: r, col: c, isNew: true, isMerged: false }];
}

function startTiles(newId: () => number): Tile[] {
  return spawnTile(spawnTile([], newId), newId);
}

type MoveResult = {
  tiles: Tile[];
  gained: number;
  moved: boolean;
  merges: { row: number; col: number; value: number }[];
};

/** タイルを dir 方向へスライド＆合体。合体は 1 移動につき 1 回まで。 */
function moveTiles(tiles: Tile[], dir: Direction, newId: () => number): MoveResult {
  const grid: (Tile | null)[][] = Array.from({ length: SIZE }, () => Array<Tile | null>(SIZE).fill(null));
  for (const t of tiles) grid[t.row][t.col] = t;

  const result: Tile[] = [];
  const merges: { row: number; col: number; value: number }[] = [];
  let gained = 0;
  let moved = false;

  // 移動方向へ向かう順に並べたライン (行 or 列)
  const lines: { r: number; c: number }[][] = [];
  if (dir === "left" || dir === "right") {
    for (let r = 0; r < SIZE; r++) {
      const line = [0, 1, 2, 3].map((c) => ({ r, c }));
      lines.push(dir === "left" ? line : [...line].reverse());
    }
  } else {
    for (let c = 0; c < SIZE; c++) {
      const line = [0, 1, 2, 3].map((r) => ({ r, c }));
      lines.push(dir === "up" ? line : [...line].reverse());
    }
  }

  for (const line of lines) {
    const lineTiles = line.map(({ r, c }) => grid[r][c]).filter((t): t is Tile => t !== null);
    let targetIdx = 0;
    let i = 0;
    while (i < lineTiles.length) {
      const cur = lineTiles[i];
      const target = line[targetIdx];
      const next = lineTiles[i + 1];
      if (next && next.value === cur.value) {
        // 合体: 新しいタイルが目標マスにポップする
        const value = cur.value * 2;
        gained += value;
        merges.push({ row: target.r, col: target.c, value });
        result.push({ id: newId(), value, row: target.r, col: target.c, isNew: false, isMerged: true });
        moved = true; // 合体は必ず盤面を変える
        i += 2;
      } else {
        result.push({ ...cur, row: target.r, col: target.c, isNew: false, isMerged: false });
        if (cur.row !== target.r || cur.col !== target.c) moved = true;
        i += 1;
      }
      targetIdx += 1;
    }
  }
  return { tiles: result, gained, moved, merges };
}

function hasWon(tiles: Tile[]): boolean {
  return tiles.some((t) => t.value >= 2048);
}

function canMove(tiles: Tile[]): boolean {
  if (tiles.length < SIZE * SIZE) return true;
  const byPos = new Map<number, number>();
  for (const t of tiles) byPos.set(t.row * SIZE + t.col, t.value);
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      const v = byPos.get(r * SIZE + c)!;
      if (c + 1 < SIZE && byPos.get(r * SIZE + c + 1) === v) return true;
      if (r + 1 < SIZE && byPos.get((r + 1) * SIZE + c) === v) return true;
    }
  }
  return false;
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

/** 途中再開用の保存内容。アンドゥ履歴も一緒に残す。 */
type Game2048Save = {
  tiles: Tile[];
  score: number;
  won: boolean;
  keepPlaying: boolean;
  undosUsed: number;
  undoStack: { tiles: Tile[]; score: number }[];
};

/** 保存された盤面を検証する。壊れていたら null (新規開始になる)。 */
function loadSaved2048(): Game2048Save | null {
  const session = loadResume<Game2048Save>("game2048");
  if (!session) return null;
  const s = session.state;
  if (typeof s !== "object" || s === null) return null;
  const tiles = (s as Game2048Save).tiles;
  if (!Array.isArray(tiles) || tiles.length === 0 || tiles.length > SIZE * SIZE) return null;
  const seen = new Set<number>();
  for (const t of tiles) {
    if (
      typeof t !== "object" ||
      t === null ||
      !Number.isInteger(t.id) ||
      !Number.isInteger(t.value) ||
      t.value <= 0 ||
      !Number.isInteger(t.row) ||
      t.row < 0 ||
      t.row >= SIZE ||
      !Number.isInteger(t.col) ||
      t.col < 0 ||
      t.col >= SIZE
    )
      return null;
    const cell = t.row * SIZE + t.col;
    if (seen.has(cell)) return null;
    seen.add(cell);
  }
  if (!Number.isFinite((s as Game2048Save).score) || (s as Game2048Save).score < 0) return null;
  const undoStack = Array.isArray((s as Game2048Save).undoStack) ? (s as Game2048Save).undoStack : [];
  if (undoStack.length > 3) return null;
  for (const u of undoStack) {
    if (typeof u !== "object" || u === null || !Array.isArray(u.tiles) || !Number.isFinite(u.score)) return null;
  }
  return {
    tiles: tiles.map((t) => ({ ...t, isNew: false, isMerged: false })),
    score: (s as Game2048Save).score,
    won: (s as Game2048Save).won === true,
    keepPlaying: (s as Game2048Save).keepPlaying === true,
    undosUsed: Number.isInteger((s as Game2048Save).undosUsed) ? (s as Game2048Save).undosUsed : 0,
    undoStack: undoStack.map((u) => ({
      tiles: u.tiles.map((t) => ({ ...t, isNew: false, isMerged: false })),
      score: u.score,
    })),
  };
}

export default function Game2048({ resumeFromSave = false }: { resumeFromSave?: boolean } = {}) {
  // 途中再開: 初回マウント時に一度だけ保存を読む (resumeFromSave のときだけ)。
  const [saved] = useState<Game2048Save | null>(() => (resumeFromSave ? loadSaved2048() : null));
  const idRef = useRef(saved ? Math.max(...saved.tiles.map((t) => t.id)) + 1 : 1);
  const newId = useCallback(() => idRef.current++, []);
  const [tiles, setTiles] = useState<Tile[]>(() => (saved ? saved.tiles : startTiles(() => idRef.current++)));
  const [score, setScore] = useState(saved?.score ?? 0);
  const [best, setBest] = useState(0);
  // 2026-12-18 日次 #3: best の読み込みが終わるまで保存 effect を止める。
  // best 初期値 0 のまま初回コミットで保存 effect が走ると、途中再開の
  // スコア (>0) で保存済みベストを上書きして消してしまう。
  const [bestLoaded, setBestLoaded] = useState(false);
  // 再開直後のスコアは既に達成済みの記録なので「新記録！」は出さない。
  const initialScoreRef = useRef(saved?.score ?? 0);
  const [newBest, setNewBest] = useState(false);
  const [won, setWon] = useState(saved?.won ?? false);
  const [keepPlaying, setKeepPlaying] = useState(saved?.keepPlaying ?? false);
  const [over, setOver] = useState(false);
  const [popups, setPopups] = useState<Popup[]>([]);
  // 動けない方向への入力フィードバック (ボードを揺らす + ヒント)
  const [shake, setShake] = useState(false);
  const [invalidHint, setInvalidHint] = useState(false);
  const invalidTimer = useRef<number | null>(null);
  const shakeRaf = useRef<number | null>(null);
  // アンドゥ: 1 手前の盤面とスコアを最大 3 手分だけ残す (1 ゲーム 3 回まで)
  const [undoStack, setUndoStack] = useState<{ tiles: Tile[]; score: number }[]>(saved?.undoStack ?? []);
  const [undosUsed, setUndosUsed] = useState(saved?.undosUsed ?? 0);
  // 「新しいゲーム」の誤タップ防止: 進行中のゲームでは 1 回目で確認状態にする
  const [confirmNew, setConfirmNew] = useState(false);
  const confirmTimer = useRef<number | null>(null);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  // 連打でも最新の盤面で判定できるよう、盤面を ref でも持つ
  const tilesRef = useRef<Tile[]>(tiles);
  const scoreRef = useRef(saved?.score ?? 0);
  const winReported = useRef(false); // 2048 達成の勝利は 1 ゲームに 1 回だけ記録する
  const overReported = useRef(false);
  // 途中再開: 復元したゲームで 2048 達成済みなら、再開後に再度勝利を報告しない。
  // マウント時に1回だけ復元する。レンダー中に代入すると、saved.won === false の
  // 再開ゲームで「このまま続ける」後の毎レンダーで winReported が false に戻り、
  // 2048 タイルが残る限り毎手 win が再報告される (同じく undo 後の再ゲームオーバーで
  // lose が再報告される)。saved は useState の初期値で変わらない。
  useEffect(() => {
    if (saved) {
      winReported.current = saved.won;
      overReported.current = false;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    tilesRef.current = tiles;
  }, [tiles]);

  // 途中再開の自動保存: まだ1手も動かしていない初期盤面・ゲームオーバー後は保存しない
  // (null を返すとフックが保存を消す)。それ以外は盤面・スコア・アンドゥ履歴を残す。
  const snapRef = useRef({ tiles, score, won, keepPlaying, over, undoStack, undosUsed });
  snapRef.current = { tiles, score, won, keepPlaying, over, undoStack, undosUsed };
  useGameResume<Game2048Save>("game2048", () => {
    const s = snapRef.current;
    if (s.over) return null;
    if (s.score === 0 && s.tiles.length <= 2 && !s.won) return null;
    return {
      tiles: s.tiles,
      score: s.score,
      won: s.won,
      keepPlaying: s.keepPlaying,
      undosUsed: s.undosUsed,
      undoStack: s.undoStack,
    };
  });

  // ベストスコアを読み込む
  useEffect(() => {
    try {
      const saved = Number(localStorage.getItem(BEST_KEY) || 0);
      if (Number.isFinite(saved) && saved > 0) setBest(saved);
    } catch {
      /* localStorage が使えなくても遊べる */
    } finally {
      setBestLoaded(true);
    }
  }, []);

  // スコアがベストを超えたら保存する (best 読み込み完了後だけ)
  useEffect(() => {
    if (!bestLoaded) return;
    if (score > best) {
      if (score > initialScoreRef.current) setNewBest(true);
      setBest(score);
      try {
        localStorage.setItem(BEST_KEY, String(score));
      } catch {
        /* 保存できなくても遊べる */
      }
    }
  }, [score, best, bestLoaded]);

  // アンマウント時に確認タイマーを解除
  useEffect(() => {
    return () => {
      if (confirmTimer.current) window.clearTimeout(confirmTimer.current);
      if (invalidTimer.current) window.clearTimeout(invalidTimer.current);
      if (shakeRaf.current !== null) cancelAnimationFrame(shakeRaf.current);
    };
  }, []);

  // 動けない方向に入力されたときのフィードバック
  const flashInvalid = useCallback(() => {
    setInvalidHint(true);
    // アニメーションを一度外してから付け直すことで、連打でも毎回揺れる
    setShake(false);
    if (shakeRaf.current !== null) cancelAnimationFrame(shakeRaf.current);
    shakeRaf.current = requestAnimationFrame(() => {
      shakeRaf.current = requestAnimationFrame(() => {
        shakeRaf.current = null;
        setShake(true);
      });
    });
    if (invalidTimer.current) window.clearTimeout(invalidTimer.current);
    invalidTimer.current = window.setTimeout(() => {
      setShake(false);
      setInvalidHint(false);
    }, 700);
  }, []);

  const doMove = useCallback(
    (dir: Direction) => {
      // 勝利メッセージが出ている間は、続ける/やめるを選ぶまで動かさない
      if (over || won) return;
      const { tiles: next, gained, moved, merges } = moveTiles(tilesRef.current, dir, newId);
      if (!moved) {
        flashInvalid();
        return;
      }
      // アンドゥ用に 1 手前の盤面とスコアを残す (最大 3 手分)
      setUndoStack((prev) => [...prev.slice(-2), { tiles: tilesRef.current, score: scoreRef.current }]);
      const withTile = spawnTile(next, newId);
      setTiles(withTile);
      const newScore = scoreRef.current + gained;
      scoreRef.current = newScore;
      setScore(newScore);
      // 合体した場所に +N のポップアップを出す
      if (merges.length > 0) {
        const fresh: Popup[] = merges.map((m) => ({ id: newId(), value: m.value, row: m.row, col: m.col }));
        setPopups((prev) => [...prev, ...fresh]);
        window.setTimeout(() => {
          setPopups((prev) => prev.filter((p) => !fresh.some((f) => f.id === p.id)));
        }, 800);
      }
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
    [over, won, keepPlaying, newId, flashInvalid]
  );

  /** 1 手前に戻る (1 ゲーム 3 回まで)。ゲームオーバー直後からの復帰にも使える。 */
  const undo = useCallback(() => {
    if (undosUsed >= 3) return;
    const snap = undoStack[undoStack.length - 1];
    if (!snap) return;
    setUndoStack((prev) => prev.slice(0, -1));
    setUndosUsed((n) => n + 1);
    tilesRef.current = snap.tiles;
    scoreRef.current = snap.score;
    setTiles(snap.tiles);
    setScore(snap.score);
    setPopups([]);
    setWon(false);
    setOver(false);
    setShake(false);
    setInvalidHint(false);
    // 報告フラグは戻さない。ゲームオーバー / 2048 達成後に「もどる」で復帰し、
    // 再度ゲームオーバー / 2048 達成しても、同じゲームの結果は 1 回だけ記録する。
    // (戻すと GameResult 行が重複し、ランキングのプレイ数が水増しされる。
    // #21 2026-11-20)
  }, [undoStack, undosUsed]);

  const newGame = useCallback(() => {
    // 途中でやめた場合も、これまでのスコアは最高記録に反映しておく
    if (scoreRef.current > 0) updateScoreRecord("game2048:score", scoreRef.current);
    // 新しいゲームを始めたら途中保存は破棄する (古い盤面に戻らないように)。
    clearResume("game2048");
    scoreRef.current = 0;
    winReported.current = false;
    overReported.current = false;
    setTiles(startTiles(newId));
    setPopups([]);
    setScore(0);
    setNewBest(false);
    setWon(false);
    setKeepPlaying(false);
    setOver(false);
    setShake(false);
    setInvalidHint(false);
    setUndoStack([]);
    setUndosUsed(0);
    setConfirmNew(false);
    if (confirmTimer.current) {
      window.clearTimeout(confirmTimer.current);
      confirmTimer.current = null;
    }
  }, [newId]);

  /** 進行中のゲームで「新しいゲーム」を押したら、1 回目は確認状態にする。 */
  const requestNewGame = useCallback(() => {
    const inProgress = !over && !won && (scoreRef.current > 0 || tilesRef.current.length > 2);
    if (inProgress && !confirmNew) {
      setConfirmNew(true);
      if (confirmTimer.current) window.clearTimeout(confirmTimer.current);
      confirmTimer.current = window.setTimeout(() => setConfirmNew(false), 3000);
      return;
    }
    newGame();
  }, [confirmNew, over, won, newGame]);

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

  const maxTile = tiles.reduce((m, t) => Math.max(m, t.value), 0);

  return (
    <div className="w-full max-w-md mx-auto select-none">
      <style>{`
        @keyframes spawn-pop-2048 { 0% { transform: scale(0.3); opacity: 0.3; } 100% { transform: scale(1); opacity: 1; } }
        @keyframes merge-pop-2048 { 0% { transform: scale(1); } 40% { transform: scale(1.2); } 100% { transform: scale(1); } }
        @keyframes float-up-2048 { 0% { opacity: 0; transform: translate(-50%, -50%) translateY(8px); } 15% { opacity: 1; } 100% { opacity: 0; transform: translate(-50%, -50%) translateY(-30px); } }
        @keyframes shake-2048 { 0%, 100% { transform: translateX(0); } 20% { transform: translateX(-7px); } 40% { transform: translateX(7px); } 60% { transform: translateX(-5px); } 80% { transform: translateX(4px); } }
        @keyframes score-pop-2048 { 0% { transform: scale(1.4); } 100% { transform: scale(1); } }
        @keyframes sparkle-2048 { 0%, 100% { transform: translateY(0) scale(1); opacity: 0.5; } 50% { transform: translateY(-12px) scale(1.25); opacity: 1; } }
        @keyframes win-glow-2048 { 0%, 100% { text-shadow: 0 0 18px rgba(250, 204, 21, 0.9); } 50% { text-shadow: 0 0 34px rgba(250, 204, 21, 1), 0 0 60px rgba(250, 204, 21, 0.6); } }
      `}</style>

      {/* ヘッダー: タイトル + スコア */}
      <div className="flex items-end justify-between gap-3 mb-3">
        <div>
          <h2 className="text-4xl font-black leading-none text-gray-800 dark:text-white">2048</h2>
          <p className="text-xs text-gray-500 dark:text-gray-400 mt-1.5">同じ数字を合体させて 2048 を作ろう</p>
        </div>
        <div className="flex gap-2 shrink-0">
          <div className="rounded-xl bg-gray-100 dark:bg-white/10 px-3 py-1.5 text-center min-w-[72px] relative">
            <div className="text-xs font-bold tracking-wider text-gray-500 dark:text-gray-400">スコア</div>
            <div className="text-lg font-black leading-tight tabular-nums text-gray-800 dark:text-white">
              <span key={score} className="inline-block" style={{ animation: "score-pop-2048 200ms ease-out" }}>
                {score}
              </span>
            </div>
            {newBest && score > 0 && (
              <div className="absolute -top-2.5 -right-1 rounded-full bg-amber-400 px-2 py-0.5 text-xs font-black text-amber-900 shadow">
                新記録！
              </div>
            )}
          </div>
          <div className="rounded-xl bg-gray-100 dark:bg-white/10 px-3 py-1.5 text-center min-w-[72px]">
            <div className="text-xs font-bold tracking-wider text-gray-500 dark:text-gray-400">ベスト</div>
            <div className="text-lg font-black leading-tight tabular-nums text-gray-800 dark:text-white">{best}</div>
          </div>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 mb-3">
        <p className="text-xs text-gray-500 dark:text-gray-400">矢印キー / WASD / スワイプで操作</p>
        <div className="flex gap-2 shrink-0">
          <button
            onClick={undo}
            disabled={undoStack.length === 0 || undosUsed >= 3}
            className="min-w-[104px] rounded-xl bg-gray-200 px-3 py-2 text-sm font-black text-gray-700 transition hover:bg-gray-300 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-white/10 dark:text-white dark:hover:bg-white/20"
          >
            ↩ もどる <span className="tabular-nums">あと{3 - undosUsed}</span>
          </button>
          <button
            onClick={requestNewGame}
            className={`rounded-xl px-4 py-2 text-sm font-black shrink-0 transition ${
              confirmNew ? "bg-rose-500 text-white hover:bg-rose-600" : "game-btn-primary"
            }`}
          >
            {confirmNew ? "ほんとうに最初から？" : "新しいゲーム"}
          </button>
        </div>
      </div>

      {/* ボード */}
      <div
        className="relative rounded-2xl bg-[#bbada0] dark:bg-[#3a3a3a] p-2 sm:p-2.5 touch-none"
        style={shake ? { animation: "shake-2048 300ms ease-in-out" } : undefined}
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
      >
        <div className="relative aspect-square w-full">
          {/* 空マス */}
          <div className="absolute inset-0 grid grid-cols-4 gap-2 sm:gap-2.5">
            {Array.from({ length: 16 }, (_, i) => (
              <div key={i} className="rounded-xl" style={{ backgroundColor: "rgba(238, 228, 218, 0.35)" }} />
            ))}
          </div>

          {/* タイル: 同じ id は transform の transition でスライドする */}
          <div className="absolute inset-0">
            {tiles.map((t) => {
              const style = tileStyle(t.value);
              return (
                <div
                  key={t.id}
                  className="absolute left-0 top-0 h-1/4 w-1/4 p-1 sm:p-[5px]"
                  style={{
                    transform: `translate(${t.col * 100}%, ${t.row * 100}%)`,
                    transition: "transform 110ms ease-in-out",
                    zIndex: t.isMerged ? 3 : 2,
                  }}
                >
                  <div
                    className="flex h-full w-full items-center justify-center rounded-xl font-black tabular-nums"
                    style={{
                      backgroundColor: style.bg,
                      color: style.fg,
                      boxShadow:
                        t.value === 2048
                          ? "0 0 24px rgba(237, 194, 46, 0.8), 0 0 48px rgba(237, 194, 46, 0.4)"
                          : t.value >= 1024
                            ? "0 0 16px rgba(237, 197, 63, 0.5)"
                            : undefined,
                      animation: t.isMerged
                        ? "merge-pop-2048 180ms ease-out"
                        : t.isNew
                          ? "spawn-pop-2048 150ms ease-out"
                          : undefined,
                    }}
                  >
                    <span className={tileFontSize(t.value)}>{t.value}</span>
                  </div>
                </div>
              );
            })}
          </div>

          {/* 合体時の +N ポップアップ */}
          <div className="pointer-events-none absolute inset-0 z-20">
            {popups.map((p) => (
              <div
                key={p.id}
                className="absolute text-xl font-black text-amber-500 dark:text-amber-300 tabular-nums"
                style={{
                  left: `${(p.col + 0.5) * 25}%`,
                  top: `${(p.row + 0.5) * 25}%`,
                  animation: "float-up-2048 750ms ease-out forwards",
                }}
              >
                +{p.value}
              </div>
            ))}
          </div>

          {/* 勝利・ゲームオーバーのオーバーレイ */}
          {(won || over) && (
            <div className="absolute inset-0 z-30 rounded-2xl bg-black/60 backdrop-blur-[2px] flex flex-col items-center gap-3 overflow-y-auto overscroll-contain p-4 text-center [justify-content:safe_center]">
              {won && !over && (
                <>
                  <Confetti />
                  <div className="relative">
                    <span className="absolute -left-9 top-0 text-2xl" style={{ animation: "sparkle-2048 1.2s ease-in-out infinite" }}>
                      ✨
                    </span>
                    <span
                      className="absolute -right-9 top-2 text-2xl"
                      style={{ animation: "sparkle-2048 1.2s ease-in-out infinite", animationDelay: "0.4s" }}
                    >
                      ✨
                    </span>
                    <span
                      className="absolute -left-7 bottom-0 text-xl"
                      style={{ animation: "sparkle-2048 1.2s ease-in-out infinite", animationDelay: "0.8s" }}
                    >
                      🎉
                    </span>
                    <div
                      className="text-4xl font-black text-yellow-300"
                      style={{ animation: "win-glow-2048 1.6s ease-in-out infinite" }}
                    >
                      2048達成！
                    </div>
                  </div>
                  <p className="text-sm text-white/85">おめでとう！2048 を作れたよ</p>
                  <p className="text-sm text-white/85">
                    スコア <span className="font-black tabular-nums text-white"><CountUp value={score} /></span>
                    {newBest && " ・ 新記録！"}
                  </p>
                  <div className="flex gap-2 mt-1">
                    <button
                      onClick={() => {
                        setWon(false);
                        setKeepPlaying(true);
                      }}
                      className="game-btn-primary px-5 py-2.5 rounded-xl font-black text-sm"
                    >
                      このまま続ける
                    </button>
                    <button
                      onClick={newGame}
                      className="px-5 py-2.5 rounded-xl font-black text-sm bg-white/15 text-white hover:bg-white/25 active:scale-95 transition"
                    >
                      新しいゲーム
                    </button>
                  </div>
                </>
              )}
              {over && (
                <>
                  <div className="text-3xl font-black text-white">ゲームオーバー</div>
                  {newBest && <NewBestBadge>🎉 新記録達成！</NewBestBadge>}
                  <div className="flex gap-2">
                    <div className="rounded-xl bg-white/10 px-4 py-2 text-center min-w-[84px]">
                      <div className="text-xs font-bold tracking-wider text-white/75">スコア</div>
                      <div className="text-xl font-black tabular-nums text-white"><CountUp value={score} /></div>
                    </div>
                    <div className="rounded-xl bg-white/10 px-4 py-2 text-center min-w-[84px]">
                      <div className="text-xs font-bold tracking-wider text-white/75">ベスト</div>
                      <div className="text-xl font-black tabular-nums text-white">{best}</div>
                    </div>
                    <div className="rounded-xl bg-white/10 px-4 py-2 text-center min-w-[84px]">
                      <div className="text-xs font-bold tracking-wider text-white/75">最大タイル</div>
                      <div className="text-xl font-black tabular-nums text-white">{maxTile}</div>
                    </div>
                  </div>
                  <button onClick={newGame} className="game-btn-primary px-6 py-2.5 rounded-xl font-black text-sm mt-1">
                    もう一度
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 動けない方向へのヒント (高さ固定でレイアウトが揺れない) */}
      <div className="h-5 mt-2 text-center text-xs font-bold text-amber-600 dark:text-amber-400">
        {invalidHint ? "その方向には動けないよ" : ""}
      </div>

      {/* 画面上の矢印ボタン (モバイル / タッチ用) */}
      <div className="mt-1 flex flex-col items-center gap-2">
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
