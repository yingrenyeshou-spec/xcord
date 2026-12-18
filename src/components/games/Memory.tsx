"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { loadStats, reportGameResult } from "@/lib/gameStats";
import { clearResume, loadResume } from "@/lib/gameResume";
import { useGameResume } from "@/lib/useGameResume";
import { Confetti, CountUp, NewBestBadge } from "./CraftBits";

// 神経衰弱 (ソロ)。ローカルのみ。
// 難易度ごとに「最短タイム」と「最少手数」のベストを保存する。

type Difficulty = "easy" | "normal" | "hard";

const LEVELS: Record<Difficulty, { label: string; desc: string; pairs: number; cols: number }> = {
  easy: { label: "かんたん", desc: "6ペア・4列。サクッと遊べる", pairs: 6, cols: 4 },
  normal: { label: "ふつう", desc: "8ペア・4列。ほどよい歯ごたえ", pairs: 8, cols: 4 },
  hard: { label: "むずかしい", desc: "12ペア・6列。本気の記憶力勝負", pairs: 12, cols: 6 },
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

/** 秒を m:ss 形式にする。 */
function fmtTime(s: number): string {
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** カードの裏柄テーマ (3 色)。裏向きのカードのグラデーションに使う。 */
const CARD_BACKS = {
  violet: { label: "バイオレット", back: "from-violet-500/70 to-pink-500/70", chip: "bg-gradient-to-br from-violet-500 to-pink-500" },
  ocean: { label: "オーシャン", back: "from-sky-500/70 to-cyan-400/70", chip: "bg-gradient-to-br from-sky-500 to-cyan-400" },
  forest: { label: "フォレスト", back: "from-emerald-500/70 to-lime-400/70", chip: "bg-gradient-to-br from-emerald-500 to-lime-400" },
} as const;
type CardBack = keyof typeof CARD_BACKS;
const CARD_BACK_KEY = "xcord.memory.cardback";

function loadCardBack(): CardBack {
  try {
    const v = localStorage.getItem(CARD_BACK_KEY);
    if (v === "ocean" || v === "forest" || v === "violet") return v;
  } catch {
    /* localStorage が使えなくても遊べる */
  }
  return "violet";
}

/** 途中再開用の保存内容。めくりかけの2枚は残さない (判定中の復元を避ける)。 */
type MemorySave = {
  difficulty: Difficulty;
  deck: Card[];
  moves: number;
  seconds: number;
};

/** 保存された山札を検証する。壊れていたら null (新規開始になる)。 */
function loadSavedMemory(): MemorySave | null {
  const session = loadResume<MemorySave>("memory");
  if (!session) return null;
  const s = session.state;
  if (typeof s !== "object" || s === null) return null;
  const difficulty = (s as MemorySave).difficulty;
  if (difficulty !== "easy" && difficulty !== "normal" && difficulty !== "hard") return null;
  const pairs = LEVELS[difficulty].pairs;
  const deck = (s as MemorySave).deck;
  if (!Array.isArray(deck) || deck.length !== pairs * 2) return null;
  const counts = new Map<string, number>();
  const ids = new Set<number>();
  for (const c of deck) {
    if (
      typeof c !== "object" ||
      c === null ||
      !Number.isInteger(c.id) ||
      typeof c.symbol !== "string" ||
      typeof c.matched !== "boolean"
    )
      return null;
    if (ids.has(c.id)) return null;
    ids.add(c.id);
    counts.set(c.symbol, (counts.get(c.symbol) ?? 0) + 1);
  }
  // 各絵柄がちょうど2枚ずつなければ壊れている。
  if (counts.size !== pairs) return null;
  for (const n of counts.values()) if (n !== 2) return null;
  const moves = (s as MemorySave).moves;
  const seconds = (s as MemorySave).seconds;
  if (!Number.isInteger(moves) || moves < 0) return null;
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > 3600) return null;
  return {
    difficulty,
    deck: deck.map((c) => ({ ...c })),
    moves,
    seconds,
  };
}

export default function Memory({ resumeFromSave = false }: { resumeFromSave?: boolean } = {}) {
  // 途中再開: 初回マウント時に一度だけ保存を読む (resumeFromSave のときだけ)。
  const [saved] = useState<MemorySave | null>(() => (resumeFromSave ? loadSavedMemory() : null));
  const [difficulty, setDifficulty] = useState<Difficulty>(saved?.difficulty ?? "easy");
  const level = LEVELS[difficulty];
  const [deck, setDeck] = useState<Card[]>(() => (saved ? saved.deck : buildDeck(LEVELS.easy.pairs)));
  const [flipped, setFlipped] = useState<number[]>([]);
  const [moves, setMoves] = useState(saved?.moves ?? 0);
  const [seconds, setSeconds] = useState(saved?.seconds ?? 0);
  const [started, setStarted] = useState(saved !== null);
  const [done, setDone] = useState(false);
  const [bestTime, setBestTime] = useState<number | null>(null);
  const [bestMoves, setBestMoves] = useState<number | null>(null);
  // 演出用ステート
  const [justMatched, setJustMatched] = useState<number[]>([]);
  const [shakePair, setShakePair] = useState<number[]>([]);
  const [newRecord, setNewRecord] = useState<{ time: boolean; moves: boolean } | null>(null);
  const [overlayHidden, setOverlayHidden] = useState(false);
  const [cardBack, setCardBack] = useState<CardBack>(loadCardBack);
  const startedAt = useRef<number | null>(null);
  // #22 (2026-12-11 日次スイープ): タブを隠していた時刻 (復帰時の時計ずらし用)。
  const hiddenAtRef = useRef<number | null>(null);
  // reset() は useCallback([]) のため state を直接読むと古くなる。
  // 開始済み・クリア済みの判定は ref 経由で行う (#51)。
  const startedRef = useRef(started);
  startedRef.current = started;
  const doneRef = useRef(done);
  doneRef.current = done;
  const lock = useRef(false);
  // 最終ペア成立から勝利確定 (350ms 後) までの間にリセットされても、
  // 勝ちが敗北に化けないよう確定待ちの勝利を保持する。
  const pendingWinRef = useRef<{ final: number; moves: number; difficulty: Difficulty } | null>(null);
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

  // 途中再開: タイマーの起点を保存された経過秒数から復元する。
  useEffect(() => {
    if (saved) startedAt.current = Date.now() - saved.seconds * 1000;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 全カード揃い・done === false のセーブは、最終ペア直後の 350ms 窓
  // (勝利判定の setTimeout の前) に保存されたもの (#53)。flip は揃い済み
  // カードを早期 return するため、このままでは入力で二度と done にならず
  // ソフトロックする。破棄するのではなく、勝ち取ったクリアとして
  // マウント時に自動完了させ、勝利を 1 回だけ報告する。
  const autoCompletedRef = useRef(false);
  useEffect(() => {
    if (!saved || autoCompletedRef.current) return;
    if (!saved.deck.every((c) => c.matched)) return;
    autoCompletedRef.current = true;
    const final = saved.seconds;
    const r = loadStats().records;
    const bt = r[`memory:${difficulty}:time`];
    const bm = r[`memory:${difficulty}:moves`];
    setSeconds(final);
    setDone(true);
    setNewRecord({
      time: typeof bt !== "number" || final < bt,
      moves: typeof bm !== "number" || saved.moves < bm,
    });
    reportGameResult("memory", "win", {
      record: { key: `memory:${difficulty}:time`, value: Math.max(1, final), lowerIsBetter: true },
      extraRecords: [{ key: `memory:${difficulty}:moves`, value: saved.moves, lowerIsBetter: true }],
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 途中再開の自動保存: 始まっていて未クリアのときだけ山札・手数・経過秒数を残す。
  const snapRef = useRef({ difficulty, deck, moves, seconds, started, done });
  snapRef.current = { difficulty, deck, moves, seconds, started, done };
  useGameResume<MemorySave>("memory", () => {
    const s = snapRef.current;
    if (!s.started || s.done) return null;
    const elapsed = startedAt.current ? Math.floor((Date.now() - startedAt.current) / 1000) : s.seconds;
    return { difficulty: s.difficulty, deck: s.deck, moves: s.moves, seconds: elapsed };
  });

  // クリアしたら結果オーバーレイを出す
  useEffect(() => {
    if (done) setOverlayHidden(false);
  }, [done]);

  const reset = useCallback((d: Difficulty) => {
    // 開始済み・未クリアのゲームをやめる場合は敗北として記録する (#51)。
    // ソリティア (Solitaire.tsx:416) と同じ扱いで、ハブの勝率が恒久的に
    // 100% になるのを防ぐ。未開始 (1 枚もめくっていない) やクリア済みは
    // 数えない。難易度切替もこの reset 経由のため、未開始での切替は
    // 報告されない。
    if (pendingWinRef.current) {
      const pw = pendingWinRef.current;
      pendingWinRef.current = null;
      reportGameResult("memory", "win", {
        record: { key: `memory:${pw.difficulty}:time`, value: Math.max(1, pw.final), lowerIsBetter: true },
        extraRecords: [{ key: `memory:${pw.difficulty}:moves`, value: pw.moves, lowerIsBetter: true }],
      });
    } else if (startedRef.current && !doneRef.current) {
      reportGameResult("memory", "lose");
    }
    // 新しい山札を始めたら途中保存は破棄する (古い山札に戻らないように)。
    clearResume("memory");
    clearTimeouts();
    lock.current = false;
    setDeck(buildDeck(LEVELS[d].pairs));
    setFlipped([]);
    setMoves(0);
    setSeconds(0);
    setStarted(false);
    setDone(false);
    setJustMatched([]);
    setShakePair([]);
    setNewRecord(null);
    setOverlayHidden(false);
    startedAt.current = null;
  }, []);

  const changeDifficulty = (d: Difficulty) => {
    setDifficulty(d);
    reset(d);
  };

  const changeCardBack = (b: CardBack) => {
    setCardBack(b);
    try {
      localStorage.setItem(CARD_BACK_KEY, b);
    } catch {
      /* 保存できなくても遊べる */
    }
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
      // ペア成立: 光って弾む
      setJustMatched([a, b]);
      const pop = setTimeout(() => setJustMatched([]), 600);
      timeouts.current.push(pop);
      // 最終ペアなら勝利確定待ちとして保持する (350ms 内のリセット対策)。
      if (deck.every((c) => c.matched || c.id === a || c.id === b)) {
        pendingWinRef.current = {
          final: startedAt.current ? Math.floor((Date.now() - startedAt.current) / 1000) : seconds,
          moves: newMoves,
          difficulty,
        };
      }
      const t = setTimeout(() => {
        pendingWinRef.current = null;
        const nextDeck = deck.map((c) => (c.id === a || c.id === b ? { ...c, matched: true } : c));
        setDeck(nextDeck);
        setFlipped([]);
        lock.current = false;
        if (nextDeck.every((c) => c.matched)) {
          const final = startedAt.current ? Math.floor((Date.now() - startedAt.current) / 1000) : seconds;
          setSeconds(final);
          setDone(true);
          setNewRecord({
            time: bestTime === null || final < bestTime,
            moves: bestMoves === null || newMoves < bestMoves,
          });
          reportGameResult("memory", "win", {
            record: { key: `memory:${difficulty}:time`, value: Math.max(1, final), lowerIsBetter: true },
            extraRecords: [{ key: `memory:${difficulty}:moves`, value: newMoves, lowerIsBetter: true }],
          });
        }
      }, 350);
      timeouts.current.push(t);
    } else {
      // ハズレ: 2 枚ともブルッと震えてから裏返す
      setShakePair([a, b]);
      const t = setTimeout(() => {
        setFlipped([]);
        setShakePair([]);
        lock.current = false;
      }, 800);
      timeouts.current.push(t);
    }
  };

  const matchedPairs = deck.filter((c) => c.matched).length / 2;

  return (
    <div className="w-full max-w-md mx-auto rounded-3xl border border-white/10 bg-white/5 p-4 sm:p-5 text-white select-none">
      <style>{`@keyframes memshake{0%,100%{transform:translateX(0)}20%{transform:translateX(-5px)}40%{transform:translateX(5px)}60%{transform:translateX(-3px)}80%{transform:translateX(3px)}}`}</style>
      <h2 className="text-center text-2xl font-black tracking-tight">神経衰弱</h2>
      <p className="mt-1 text-center text-xs text-white/75">同じ絵柄のペアを全部見つけよう</p>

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

      <div className="mt-3 flex items-center justify-center gap-2">
        <span className="text-xs font-bold text-white/75">カードの裏柄</span>
        {(Object.keys(CARD_BACKS) as CardBack[]).map((b) => (
          <button
            key={b}
            type="button"
            onClick={() => changeCardBack(b)}
            aria-label={`裏柄: ${CARD_BACKS[b].label}`}
            title={CARD_BACKS[b].label}
            className={`h-9 w-9 rounded-full transition active:scale-90 ${CARD_BACKS[b].chip} ${
              cardBack === b ? "scale-110 ring-2 ring-white" : "ring-2 ring-white/20 hover:ring-white/50"
            }`}
          />
        ))}
        <span className="min-w-[72px] text-left text-xs font-bold text-white/75 tabular-nums">{CARD_BACKS[cardBack].label}</span>
      </div>

      <div className="mt-3 grid grid-cols-4 gap-2 text-center">
        <div className="rounded-2xl bg-white/10 px-1 py-2">
          <div className="text-xs text-white/75">手数</div>
          <div className="text-lg font-black tabular-nums">{moves}</div>
        </div>
        <div className="rounded-2xl bg-white/10 px-1 py-2">
          <div className="text-xs text-white/75">タイム</div>
          <div className="text-lg font-black tabular-nums">{fmtTime(seconds)}</div>
        </div>
        <div className="rounded-2xl bg-white/10 px-1 py-2">
          <div className="text-xs text-white/75">ベスト秒</div>
          <div className="text-lg font-black tabular-nums">{bestTime !== null ? fmtTime(bestTime) : "-"}</div>
        </div>
        <div className="rounded-2xl bg-white/10 px-1 py-2">
          <div className="text-xs text-white/75">最少手数</div>
          <div className="text-lg font-black tabular-nums">{bestMoves ?? "-"}</div>
        </div>
      </div>

      <div className="mt-3 flex items-center gap-2">
        <span className="whitespace-nowrap text-xs font-bold text-white/75">ペア</span>
        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/10">
          <div
            className="h-full rounded-full bg-gradient-to-r from-violet-400 to-pink-400 transition-all duration-300"
            style={{ width: `${level.pairs > 0 ? (matchedPairs / level.pairs) * 100 : 0}%` }}
          />
        </div>
        <span className="text-xs font-bold text-white/75 tabular-nums">
          {matchedPairs}/{level.pairs}
        </span>
      </div>

      {done && overlayHidden && (
        <p className="mt-3 text-center text-sm font-black text-amber-300">
          クリア！ {moves} 手 / {fmtTime(seconds)} 🎉
        </p>
      )}

      <div className="relative mt-3">
        <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${level.cols}, minmax(0, 1fr))` }}>
          {deck.map((card) => {
            const open = card.matched || flipped.includes(card.id);
            const shaking = shakePair.includes(card.id);
            const popping = justMatched.includes(card.id);
            return (
              <button
                key={card.id}
                type="button"
                onClick={() => flip(card.id)}
                aria-label={open ? card.symbol : "伏せたカード"}
                aria-pressed={open}
                className={`aspect-square touch-manipulation [perspective:600px] ${shaking ? "animate-[memshake_.4s_ease]" : ""}`}
              >
                <span
                  className={`relative block h-full w-full [transform-style:preserve-3d] transition-transform duration-500 ease-out ${
                    open ? "[transform:rotateY(180deg)]" : ""
                  } ${popping ? "animate-scale-in" : ""}`}
                >
                  {/* 表面 (裏向き) */}
                  <span
                    className={`absolute inset-0 flex items-center justify-center rounded-2xl bg-gradient-to-br ${CARD_BACKS[cardBack].back} text-2xl font-black text-white/80 [backface-visibility:hidden] hover:brightness-110 active:brightness-95`}
                  >
                    ?
                  </span>
                  {/* 裏面 (絵柄) */}
                  <span
                    className={`absolute inset-0 flex items-center justify-center rounded-2xl text-2xl sm:text-3xl [backface-visibility:hidden] [transform:rotateY(180deg)] ${
                      card.matched
                        ? "bg-emerald-500/40 ring-2 ring-emerald-300 shadow-[0_0_18px_rgba(52,211,153,.45)]"
                        : "bg-white/25"
                    }`}
                  >
                    {card.symbol}
                  </span>
                </span>
              </button>
            );
          })}
        </div>

        {done && !overlayHidden && (
          <div className="absolute inset-0 z-10 flex animate-fade-in flex-col items-center gap-2 overflow-y-auto overscroll-contain rounded-2xl bg-black/60 p-4 text-center backdrop-blur-[2px] [justify-content:safe_center]">
            <Confetti />
            <div className="text-4xl">🎉</div>
            <p className="text-xl font-black text-amber-300">クリア！</p>
            <p className="text-sm font-bold text-white/90 tabular-nums">
              {LEVELS[difficulty].label} ・ <CountUp value={moves} /> 手 / <CountUp value={seconds} format={(v) => fmtTime(v)} />
            </p>
            <div className="flex flex-wrap justify-center gap-2">
              {newRecord?.time && <NewBestBadge>🏆 タイム新記録！</NewBestBadge>}
              {newRecord?.moves && <NewBestBadge>🏆 手数新記録！</NewBestBadge>}
            </div>
            <div className="mt-1 flex gap-2">
              <button type="button" onClick={() => reset(difficulty)} className="game-btn-primary rounded-2xl px-4 py-2.5 text-sm font-black">
                もう一度遊ぶ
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

      <button type="button" onClick={() => reset(difficulty)} className="game-btn-primary mt-4 w-full rounded-2xl px-4 py-3 text-base font-black">
        {done ? "もう一度" : "最初からやり直す"}
      </button>
    </div>
  );
}
