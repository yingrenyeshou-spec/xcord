"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { loadStats, reportGameResult } from "@/lib/gameStats";

// 神経衰弱 (ソロ)。ローカルのみ。
// 難易度ごとに「最短タイム」と「最少手数」のベストを保存する。

type Difficulty = "easy" | "normal" | "hard";

const LEVELS: Record<Difficulty, { label: string; pairs: number; cols: number }> = {
  easy: { label: "かんたん", pairs: 6, cols: 4 },
  normal: { label: "ふつう", pairs: 8, cols: 4 },
  hard: { label: "むずかしい", pairs: 12, cols: 6 },
};

const SYMBOLS = ["🎮", "🕹️", "👾", "🎲", "🃏", "🧩", "♟️", "🎯", "🏆", "⚔️", "🛡️", "🐉", "🦄", "🍄", "⭐", "💎"];

type Card = { id: number; symbol: string; matched: boolean };

function buildDeck(pairs: number): Card[] {
  const pool = [...SYMBOLS];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const chosen = pool.slice(0, pairs);
  const deck = [...chosen, ...chosen].map((symbol, i) => ({ id: i, symbol, matched: false }));
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck.map((c, i) => ({ ...c, id: i }));
}

export default function Memory() {
  const [difficulty, setDifficulty] = useState<Difficulty>("easy");
  const level = LEVELS[difficulty];
  const [deck, setDeck] = useState<Card[]>(() => buildDeck(LEVELS.easy.pairs));
  const [flipped, setFlipped] = useState<number[]>([]);
  const [moves, setMoves] = useState(0);
  const [seconds, setSeconds] = useState(0);
  const [started, setStarted] = useState(false);
  const [done, setDone] = useState(false);
  const [bestTime, setBestTime] = useState<number | null>(null);
  const [bestMoves, setBestMoves] = useState<number | null>(null);
  const startedAt = useRef<number | null>(null);
  const lock = useRef(false);
  const timeouts = useRef<ReturnType<typeof setTimeout>[]>([]);

  const clearTimeouts = () => {
    timeouts.current.forEach(clearTimeout);
    timeouts.current = [];
  };

  useEffect(() => clearTimeouts, []);

  useEffect(() => {
    const r = loadStats().records;
    const t = r[`memory:${difficulty}:time`];
    const m = r[`memory:${difficulty}:moves`];
    setBestTime(typeof t === "number" ? t : null);
    setBestMoves(typeof m === "number" ? m : null);
  }, [difficulty, done]);

  useEffect(() => {
    if (!started || done) return;
    const t = setInterval(() => {
      if (startedAt.current) setSeconds(Math.floor((Date.now() - startedAt.current) / 1000));
    }, 250);
    return () => clearInterval(t);
  }, [started, done]);

  const reset = useCallback((d: Difficulty) => {
    clearTimeouts();
    lock.current = false;
    setDeck(buildDeck(LEVELS[d].pairs));
    setFlipped([]);
    setMoves(0);
    setSeconds(0);
    setStarted(false);
    setDone(false);
    startedAt.current = null;
  }, []);

  const changeDifficulty = (d: Difficulty) => {
    setDifficulty(d);
    reset(d);
  };

  const flip = (id: number) => {
    if (lock.current || done) return;
    const card = deck[id];
    if (card.matched || flipped.includes(id)) return;
    if (!started) {
      setStarted(true);
      startedAt.current = Date.now();
    }
    const nextFlipped = [...flipped, id];
    setFlipped(nextFlipped);
    if (nextFlipped.length < 2) return;

    // 2 枚めくった: 判定
    lock.current = true;
    const newMoves = moves + 1;
    setMoves(newMoves);
    const [a, b] = nextFlipped;
    if (deck[a].symbol === deck[b].symbol) {
      const t = setTimeout(() => {
        const nextDeck = deck.map((c) => (c.id === a || c.id === b ? { ...c, matched: true } : c));
        setDeck(nextDeck);
        setFlipped([]);
        lock.current = false;
        if (nextDeck.every((c) => c.matched)) {
          const final = startedAt.current ? Math.floor((Date.now() - startedAt.current) / 1000) : seconds;
          setSeconds(final);
          setDone(true);
          reportGameResult("memory", "win", {
            record: { key: `memory:${difficulty}:time`, value: Math.max(1, final), lowerIsBetter: true },
            extraRecords: [{ key: `memory:${difficulty}:moves`, value: newMoves, lowerIsBetter: true }],
          });
        }
      }, 350);
      timeouts.current.push(t);
    } else {
      const t = setTimeout(() => {
        setFlipped([]);
        lock.current = false;
      }, 750);
      timeouts.current.push(t);
    }
  };

  return (
    <div className="w-full max-w-md mx-auto rounded-3xl border border-white/10 bg-white/5 p-4 sm:p-5 text-white select-none">
      <h2 className="text-center text-2xl font-black tracking-tight">神経衰弱</h2>
      <p className="mt-1 text-center text-xs text-white/60">同じ絵柄のペアを全部見つけよう</p>

      <div className="mt-4 grid grid-cols-3 gap-2">
        {(Object.keys(LEVELS) as Difficulty[]).map((d) => (
          <button
            key={d}
            type="button"
            onClick={() => changeDifficulty(d)}
            className={`rounded-2xl px-2 py-2 text-xs sm:text-sm font-black ${
              difficulty === d ? "game-btn-primary" : "bg-white/10 text-white/80 hover:bg-white/20"
            }`}
          >
            {LEVELS[d].label}
          </button>
        ))}
      </div>

      <div className="mt-3 grid grid-cols-4 gap-2 text-center">
        <div className="rounded-2xl bg-white/10 px-1 py-2">
          <div className="text-[10px] text-white/60">手数</div>
          <div className="text-lg font-black tabular-nums">{moves}</div>
        </div>
        <div className="rounded-2xl bg-white/10 px-1 py-2">
          <div className="text-[10px] text-white/60">タイム</div>
          <div className="text-lg font-black tabular-nums">{seconds}</div>
        </div>
        <div className="rounded-2xl bg-white/10 px-1 py-2">
          <div className="text-[10px] text-white/60">ベスト秒</div>
          <div className="text-lg font-black tabular-nums">{bestTime ?? "-"}</div>
        </div>
        <div className="rounded-2xl bg-white/10 px-1 py-2">
          <div className="text-[10px] text-white/60">最少手数</div>
          <div className="text-lg font-black tabular-nums">{bestMoves ?? "-"}</div>
        </div>
      </div>

      {done && (
        <p className="mt-3 text-center text-sm font-black text-amber-300">
          クリア！ {moves} 手 / {seconds} 秒 🎉
        </p>
      )}

      <div className="mt-3 grid gap-2" style={{ gridTemplateColumns: `repeat(${level.cols}, minmax(0, 1fr))` }}>
        {deck.map((card) => {
          const open = card.matched || flipped.includes(card.id);
          return (
            <button
              key={card.id}
              type="button"
              onClick={() => flip(card.id)}
              aria-label={open ? card.symbol : "伏せたカード"}
              aria-pressed={open}
              className={`aspect-square rounded-2xl flex items-center justify-center text-2xl sm:text-3xl transition-colors touch-manipulation ${
                card.matched
                  ? "bg-emerald-500/30"
                  : open
                    ? "bg-white/25"
                    : "bg-gradient-to-br from-violet-500/70 to-pink-500/70 hover:brightness-110 active:brightness-95"
              }`}
            >
              {open ? card.symbol : "?"}
            </button>
          );
        })}
      </div>

      <button type="button" onClick={() => reset(difficulty)} className="game-btn-primary mt-4 w-full rounded-2xl px-4 py-3 text-base font-black">
        {done ? "もう一度" : "最初からやり直す"}
      </button>
    </div>
  );
}
