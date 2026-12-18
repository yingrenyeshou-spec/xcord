"use client";
// 数独 (9×9)。問題は端末内で生成し、どれも解がちょうど 1 つになるよう検証している。
// - 3 難易度 (かんたん / ふつう / むずかしい)・メモ・もどす・ヒント・同じ数字のハイライト・重複の赤表示
// - キーボード: 1〜9 で入力 / Backspace・Delete で消す / 矢印で移動 / N でメモ切替
// - 途中保存あり (ハブの「つづきから再開」)。ヒントを使うとベスト記録の対象外
// - 戦績は端末内のみ (全体ランキングには載せない)
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Eraser, Eye, Lightbulb, Pencil, RotateCcw, Undo2 } from "lucide-react";
import { reportLocalGameResult } from "@/lib/gameStats";
import { clearResume, loadResume, saveResume } from "@/lib/gameResume";
import { playGameSfx } from "@/lib/gameSfx";

export type SudokuDifficulty = "easy" | "normal" | "hard";
const LEVELS: { id: SudokuDifficulty; label: string; clues: number }[] = [
  { id: "easy", label: "かんたん", clues: 40 },
  { id: "normal", label: "ふつう", clues: 32 },
  { id: "hard", label: "むずかしい", clues: 26 },
];

const rowOf = (i: number) => Math.floor(i / 9);
const colOf = (i: number) => i % 9;
const boxOf = (i: number) => Math.floor(rowOf(i) / 3) * 3 + Math.floor(colOf(i) / 3);

function shuffled<T>(arr: T[], rnd: () => number): T[] {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** 解の数を数える (limit 個見つけたら打ち切り)。solutionOut に最初の解を入れる。 */
export function countSolutions(grid: number[], limit = 2, solutionOut?: number[], rnd?: () => number): number {
  const g = grid.slice();
  const rows = new Array(9).fill(0);
  const cols = new Array(9).fill(0);
  const boxes = new Array(9).fill(0);
  for (let i = 0; i < 81; i++) {
    if (g[i]) {
      const bit = 1 << g[i];
      rows[rowOf(i)] |= bit;
      cols[colOf(i)] |= bit;
      boxes[boxOf(i)] |= bit;
    }
  }
  let found = 0;
  const popcount = (n: number) => {
    let c = 0;
    while (n) {
      n &= n - 1;
      c++;
    }
    return c;
  };
  const rec = (): void => {
    if (found >= limit) return;
    // 候補がいちばん少ない空きマスから埋める (MRV)。
    let best = -1;
    let bestMask = 0;
    let bestCount = 10;
    for (let i = 0; i < 81; i++) {
      if (g[i]) continue;
      const mask = ~(rows[rowOf(i)] | cols[colOf(i)] | boxes[boxOf(i)]) & 0x3fe;
      const n = popcount(mask);
      if (n < bestCount) {
        best = i;
        bestMask = mask;
        bestCount = n;
        if (n <= 1) break;
      }
    }
    if (best === -1) {
      found++;
      if (found === 1 && solutionOut) for (let i = 0; i < 81; i++) solutionOut[i] = g[i];
      return;
    }
    if (bestCount === 0) return;
    let digits: number[] = [];
    for (let d = 1; d <= 9; d++) if (bestMask & (1 << d)) digits.push(d);
    if (rnd) digits = shuffled(digits, rnd);
    for (const d of digits) {
      const bit = 1 << d;
      g[best] = d;
      rows[rowOf(best)] |= bit;
      cols[colOf(best)] |= bit;
      boxes[boxOf(best)] |= bit;
      rec();
      rows[rowOf(best)] &= ~bit;
      cols[colOf(best)] &= ~bit;
      boxes[boxOf(best)] &= ~bit;
      g[best] = 0;
      if (found >= limit) return;
    }
  };
  rec();
  return found;
}

/** 解がちょうど 1 つの問題を作る。clues は残すヒントの目標数 (届かなければ作れた分まで)。 */
export function generatePuzzle(clues: number, rnd: () => number = Math.random): { puzzle: number[]; solution: number[] } {
  const solution = new Array(81).fill(0);
  countSolutions(new Array(81).fill(0), 1, solution, rnd);
  const puzzle = solution.slice();
  let left = 81;
  for (const idx of shuffled([...Array(81).keys()], rnd)) {
    if (left <= clues) break;
    const keep = puzzle[idx];
    puzzle[idx] = 0;
    if (countSolutions(puzzle, 2) !== 1) puzzle[idx] = keep;
    else left--;
  }
  return { puzzle, solution };
}

type Snapshot = { cells: number[]; notes: number[] };
type Save = {
  difficulty: SudokuDifficulty;
  puzzle: number[];
  solution: number[];
  cells: number[];
  notes: number[];
  seconds: number;
  mistakes: number;
  hints: number;
};

function loadSavedSudoku(): Save | null {
  const s = loadResume<Save>("sudoku")?.state;
  if (!s) return null;
  const okArr = (a: unknown) => Array.isArray(a) && a.length === 81 && a.every((v) => Number.isInteger(v) && v >= 0 && v <= 1023);
  if (!okArr(s.puzzle) || !okArr(s.solution) || !okArr(s.cells) || !okArr(s.notes)) return null;
  if (!LEVELS.some((l) => l.id === s.difficulty)) return null;
  return {
    ...s,
    seconds: Number.isFinite(s.seconds) ? Math.max(0, Math.floor(s.seconds)) : 0,
    mistakes: Number.isFinite(s.mistakes) ? Math.max(0, Math.floor(s.mistakes)) : 0,
    hints: Number.isFinite(s.hints) ? Math.max(0, Math.floor(s.hints)) : 0,
  };
}

const fmt = (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;

export default function Sudoku({ resumeFromSave = false }: { resumeFromSave?: boolean } = {}) {
  const [saved] = useState<Save | null>(() => (resumeFromSave ? loadSavedSudoku() : null));
  const [difficulty, setDifficulty] = useState<SudokuDifficulty>(saved?.difficulty ?? "easy");
  const [puzzle, setPuzzle] = useState<number[] | null>(saved?.puzzle ?? null);
  const [solution, setSolution] = useState<number[]>(saved?.solution ?? []);
  const [cells, setCells] = useState<number[]>(saved?.cells ?? []);
  const [notes, setNotes] = useState<number[]>(saved?.notes ?? []);
  const [selected, setSelected] = useState<number | null>(null);
  const [noteMode, setNoteMode] = useState(false);
  const [seconds, setSeconds] = useState(saved?.seconds ?? 0);
  const [mistakes, setMistakes] = useState(saved?.mistakes ?? 0);
  const [hints, setHints] = useState(saved?.hints ?? 0);
  const [won, setWon] = useState(false);
  const [busy, setBusy] = useState(false);
  const [newBest, setNewBest] = useState(false);
  const history = useRef<Snapshot[]>([]);
  // 通常カードで開いた未入力の新規盤面で既存の途中保存を上書きしないための
  // フラグ。再開時は最初から true (秒数の更新保存を許可する)。
  const dirtyRef = useRef(saved !== null);
  const reported = useRef(false);
  const startTimer = useRef<number | null>(null);
  const recordTimer = useRef<number | null>(null);

  // アンマウント時に、生成待ち・記録音のタイマーを解除する
  useEffect(() => {
    return () => {
      if (startTimer.current !== null) window.clearTimeout(startTimer.current);
      if (recordTimer.current !== null) window.clearTimeout(recordTimer.current);
    };
  }, []);

  const start = useCallback((d: SudokuDifficulty) => {
    setBusy(true);
    // 連打しても生成は最後の 1 回だけにする (古い予約は取り消す)
    if (startTimer.current !== null) window.clearTimeout(startTimer.current);
    // 生成は数十 ms かかることがあるので、描画を 1 フレーム挟んでから行う。
    startTimer.current = window.setTimeout(() => {
      startTimer.current = null;
      const clues = LEVELS.find((l) => l.id === d)?.clues ?? 40;
      const { puzzle: p, solution: s } = generatePuzzle(clues);
      history.current = [];
      reported.current = false;
      dirtyRef.current = false;
      setDifficulty(d);
      setPuzzle(p);
      setSolution(s);
      setCells(p.slice());
      setNotes(new Array(81).fill(0));
      setSeconds(0);
      setMistakes(0);
      setHints(0);
      setWon(false);
      setNewBest(false);
      setNoteMode(false);
      setSelected(p.findIndex((v) => v === 0));
      setBusy(false);
    }, 30);
  }, []);

  useEffect(() => {
    if (!puzzle) start("easy");
    else if (selected === null) setSelected(Math.max(0, cells.findIndex((v) => v === 0)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // タイマー (遊んでいる間・タブが見えている間だけ進める)。
  useEffect(() => {
    if (!puzzle || won) return;
    const t = window.setInterval(() => {
      if (!document.hidden) setSeconds((s) => s + 1);
    }, 1000);
    return () => window.clearInterval(t);
  }, [puzzle, won]);

  // 途中保存 (入力・メモが変わったとき)。クリアしたら消す。
  useEffect(() => {
    if (!puzzle || cells.length !== 81 || !dirtyRef.current) return;
    if (won) {
      clearResume("sudoku");
      return;
    }
    saveResume<Save>("sudoku", { difficulty, puzzle, solution, cells, notes, seconds, mistakes, hints });
    // seconds は含めない (毎秒の書き込みを避ける)。代わりに下の
    // visibilitychange / pagehide / アンマウントで最新秒数を保存する。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cells, notes, won, mistakes, hints]);

  // 考えている間 (入力なし) の経過時間も消えないよう、離脱時に現在秒数で
  // 保存し直す。最新状態は ref 経由で読む。
  const saveRef = useRef<Save | null>(null);
  saveRef.current =
    puzzle && cells.length === 81 && !won && dirtyRef.current
      ? { difficulty, puzzle, solution, cells, notes, seconds, mistakes, hints }
      : null;
  useEffect(() => {
    const saveNow = () => {
      if (saveRef.current) saveResume<Save>("sudoku", saveRef.current);
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") saveNow();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", saveNow);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", saveNow);
      saveNow();
    };
  }, []);

  const given = useCallback((i: number) => !!puzzle && puzzle[i] !== 0, [puzzle]);

  const conflicts = useMemo(() => {
    const set = new Set<number>();
    for (let i = 0; i < cells.length; i++) {
      const v = cells[i];
      if (!v) continue;
      for (let j = i + 1; j < 81; j++) {
        if (cells[j] === v && (rowOf(i) === rowOf(j) || colOf(i) === colOf(j) || boxOf(i) === boxOf(j))) {
          set.add(i);
          set.add(j);
        }
      }
    }
    return set;
  }, [cells]);

  const counts = useMemo(() => {
    const c = new Array(10).fill(0);
    for (const v of cells) if (v) c[v]++;
    return c;
  }, [cells]);

  const push = () => {
    history.current.push({ cells: cells.slice(), notes: notes.slice() });
    if (history.current.length > 200) history.current.shift();
  };

  const finishIfSolved = (next: number[], hintsNow: number) => {
    if (next.some((v, i) => v !== solution[i])) return;
    setWon(true);
    if (reported.current) return;
    reported.current = true;
    playGameSfx("win");
    const o = reportLocalGameResult("sudoku", "win", hintsNow === 0 ? { record: { key: `sudoku:${difficulty}:time`, value: seconds, lowerIsBetter: true } } : {});
    if (o.newRecord) {
      setNewBest(true);
      if (recordTimer.current !== null) window.clearTimeout(recordTimer.current);
      recordTimer.current = window.setTimeout(() => playGameSfx("record"), 700);
    }
  };

  const enter = (n: number) => {
    if (selected === null || !puzzle || won || given(selected)) return;
    dirtyRef.current = true;
    if (noteMode) {
      if (cells[selected]) return;
      push();
      setNotes((arr) => arr.map((m, i) => (i === selected ? m ^ (1 << n) : m)));
      playGameSfx("tap");
      return;
    }
    if (cells[selected] === n) return;
    push();
    const next = cells.slice();
    next[selected] = n;
    // 入れた数字は、同じ行・列・ブロックのメモから消す。
    setNotes((arr) => arr.map((m, i) => (i === selected ? 0 : rowOf(i) === rowOf(selected) || colOf(i) === colOf(selected) || boxOf(i) === boxOf(selected) ? m & ~(1 << n) : m)));
    setCells(next);
    if (n !== solution[selected]) {
      setMistakes((m) => m + 1);
      playGameSfx("bad");
    } else {
      playGameSfx("place");
      finishIfSolved(next, hints);
    }
  };

  const erase = () => {
    if (selected === null || won || given(selected)) return;
    if (!cells[selected] && !notes[selected]) return;
    dirtyRef.current = true;
    push();
    setCells((arr) => arr.map((v, i) => (i === selected ? 0 : v)));
    setNotes((arr) => arr.map((v, i) => (i === selected ? 0 : v)));
    playGameSfx("tap");
  };

  const undo = () => {
    const snap = history.current.pop();
    if (!snap || won) return;
    dirtyRef.current = true;
    setCells(snap.cells);
    setNotes(snap.notes);
    playGameSfx("tap");
  };

  const hint = () => {
    if (!puzzle || won) return;
    // 選択中のマスが未入力か間違いならそこ、そうでなければ最初の未入力マスを教える。
    const target = selected !== null && !given(selected) && cells[selected] !== solution[selected] ? selected : cells.findIndex((v, i) => v !== solution[i]);
    if (target < 0) return;
    dirtyRef.current = true;
    push();
    const next = cells.slice();
    next[target] = solution[target];
    setCells(next);
    // 通常入力と同じく、同じ行・列・ブロックのメモからもその数字を消す。
    setNotes((arr) =>
      arr.map((m, i) =>
        i === target ? 0 : rowOf(i) === rowOf(target) || colOf(i) === colOf(target) || boxOf(i) === boxOf(target) ? m & ~(1 << solution[target]) : m,
      ),
    );
    setSelected(target);
    setHints((h) => h + 1);
    playGameSfx("pop");
    finishIfSolved(next, hints + 1);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) return;
    if (/^[1-9]$/.test(e.key)) {
      e.preventDefault();
      enter(Number(e.key));
    } else if (e.key === "Backspace" || e.key === "Delete" || e.key === "0") {
      e.preventDefault();
      erase();
    } else if (e.key === "n" || e.key === "N") {
      setNoteMode((v) => !v);
    } else if (e.key.startsWith("Arrow")) {
      e.preventDefault();
      const cur = selected ?? 0;
      let r = rowOf(cur);
      let c = colOf(cur);
      if (e.key === "ArrowUp") r = Math.max(0, r - 1);
      if (e.key === "ArrowDown") r = Math.min(8, r + 1);
      if (e.key === "ArrowLeft") c = Math.max(0, c - 1);
      if (e.key === "ArrowRight") c = Math.min(8, c + 1);
      setSelected(r * 9 + c);
    }
  };

  // キーボードはフォーカス位置に依らず効かせる (盤面 div の tabIndex=-1 は
  // クリックしないとフォーカスされず、実質キーボード操作ができなかった)。
  // 最新の onKeyDown を ref 経由で呼ぶ。
  const keyHandlerRef = useRef(onKeyDown);
  keyHandlerRef.current = onKeyDown;
  useEffect(() => {
    const handler = (e: KeyboardEvent) => keyHandlerRef.current(e);
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  const selValue = selected !== null ? cells[selected] : 0;

  if (!puzzle || cells.length !== 81) {
    return <div className="py-16 text-center text-sm font-bold text-white/70">問題を作っています…</div>;
  }

  return (
    <div className="mx-auto w-full max-w-[560px] select-none space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-xl bg-white/10 p-1" role="radiogroup" aria-label="難易度">
          {LEVELS.map((l) => (
            <button
              key={l.id}
              type="button"
              role="radio"
              aria-checked={difficulty === l.id}
              disabled={busy}
              onClick={() => {
                if (!won && cells.some((v, i) => v !== puzzle[i])) {
                  if (!window.confirm("いまの盤面を捨てて、新しい問題を始めますか？")) return;
                }
                playGameSfx("tap");
                start(l.id);
              }}
              className={`rounded-lg px-3 py-1.5 text-sm font-black transition-colors ${difficulty === l.id ? "game-btn-primary" : "text-white/75 hover:bg-white/10"}`}
            >
              {l.label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-3 text-sm font-black tabular-nums text-white/85" aria-live="off">
          <span>⏱ {fmt(seconds)}</span>
          <span className={mistakes > 0 ? "text-rose-300" : "text-white/60"}>ミス {mistakes}</span>
          <span className="text-white/60">ヒント {hints}</span>
        </div>
      </div>

      <div className="relative rounded-2xl bg-slate-950/70 p-1.5 ring-1 ring-white/15 shadow-[0_14px_36px_rgba(0,0,0,0.4)]">
        <div className="grid aspect-square w-full grid-cols-9 overflow-hidden rounded-xl border-2 border-white/50" role="grid" aria-label="数独の盤面">
          {cells.map((v, i) => {
            const r = rowOf(i);
            const c = colOf(i);
            const isSel = selected === i;
            const peer = selected !== null && !isSel && (rowOf(selected) === r || colOf(selected) === c || boxOf(selected) === boxOf(i));
            const same = selValue !== 0 && v === selValue && !isSel;
            const bad = conflicts.has(i) && !given(i);
            const bg = isSel ? "bg-sky-500/55" : bad ? "bg-rose-500/25" : same ? "bg-amber-400/30" : peer ? "bg-white/[0.12]" : "bg-white/[0.04]";
            const textColor = given(i) ? "text-white" : bad ? "text-rose-300" : "text-sky-300";
            return (
              <button
                key={i}
                type="button"
                role="gridcell"
                aria-label={`${r + 1}行${c + 1}列 ${v ? `数字${v}` : "空き"}${given(i) ? " 固定" : ""}`}
                aria-selected={isSel}
                onClick={() => {
                  setSelected(i);
                  playGameSfx("tap");
                }}
                className={`relative flex items-center justify-center border-white/10 outline-none transition-colors ${bg} ${c % 3 === 2 && c !== 8 ? "border-r-2 border-r-white/45" : "border-r"} ${r % 3 === 2 && r !== 8 ? "border-b-2 border-b-white/45" : "border-b"} ${c === 8 ? "!border-r-0" : ""} ${r === 8 ? "!border-b-0" : ""}`}
              >
                {v ? (
                  <span className={`font-black leading-none ${textColor} ${given(i) ? "" : "font-extrabold"}`} style={{ fontSize: "min(6vw, 30px)" }}>
                    {v}
                  </span>
                ) : notes[i] ? (
                  <span className="grid h-full w-full grid-cols-3 p-[1px] text-white/70" style={{ fontSize: "min(2.4vw, 11px)" }} aria-hidden="true">
                    {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => (
                      <span key={n} className="flex items-center justify-center leading-none">
                        {notes[i] & (1 << n) ? n : ""}
                      </span>
                    ))}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
        {won && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 rounded-2xl bg-slate-950/80 p-4 text-center backdrop-blur-[2px]">
            <div className="text-4xl" aria-hidden="true">🎉</div>
            <p className="text-xl font-black text-white">クリア！</p>
            <p className="text-sm font-bold text-white/80">
              {LEVELS.find((l) => l.id === difficulty)?.label} ・ {fmt(seconds)} ・ ミス{mistakes}回{hints > 0 ? ` ・ ヒント${hints}回` : ""}
            </p>
            {newBest && <p className="rounded-full bg-amber-400/20 px-3 py-1 text-xs font-black text-amber-300">自己ベスト更新！</p>}
            {hints > 0 && <p className="text-xs text-white/60">ヒントを使ったので、タイムの記録は残りません。</p>}
            <button type="button" onClick={() => start(difficulty)} className="game-btn-primary inline-flex items-center gap-1.5 rounded-xl px-5 py-2.5 text-sm font-black">
              <RotateCcw size={16} /> 次の問題
            </button>
          </div>
        )}
      </div>

      <div className="grid grid-cols-4 gap-2">
        <button type="button" onClick={undo} disabled={won} className="game-btn-ghost inline-flex flex-col items-center gap-0.5 rounded-xl py-2 text-xs font-black disabled:opacity-40">
          <Undo2 size={18} /> もどす
        </button>
        <button type="button" onClick={erase} disabled={won} className="game-btn-ghost inline-flex flex-col items-center gap-0.5 rounded-xl py-2 text-xs font-black disabled:opacity-40">
          <Eraser size={18} /> 消す
        </button>
        <button
          type="button"
          onClick={() => setNoteMode((v) => !v)}
          aria-pressed={noteMode}
          className={`inline-flex flex-col items-center gap-0.5 rounded-xl py-2 text-xs font-black transition-colors ${noteMode ? "game-btn-primary" : "game-btn-ghost"}`}
        >
          <Pencil size={18} /> メモ {noteMode ? "ON" : "OFF"}
        </button>
        <button type="button" onClick={hint} disabled={won} className="game-btn-ghost inline-flex flex-col items-center gap-0.5 rounded-xl py-2 text-xs font-black disabled:opacity-40">
          <Lightbulb size={18} /> ヒント
        </button>
      </div>

      <div className="grid grid-cols-9 gap-1.5" role="group" aria-label="数字パッド">
        {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => (
          <button
            key={n}
            type="button"
            disabled={won || counts[n] >= 9}
            onClick={() => enter(n)}
            className="relative rounded-xl bg-white/[0.14] py-3 text-lg font-black text-white transition-all hover:bg-white/20 active:scale-95 disabled:opacity-25"
            aria-label={`${n}を入れる (残り${9 - counts[n]})`}
          >
            {n}
            <span className="absolute bottom-0.5 right-1.5 text-[9px] font-bold text-white/50">{Math.max(0, 9 - counts[n])}</span>
          </button>
        ))}
      </div>
      <p className="flex items-center justify-center gap-1 text-center text-xs text-white/55">
        <Eye size={12} /> マスを選んで数字を入れます。キーボードは 1〜9 / 矢印 / Backspace / N（メモ）。
      </p>
    </div>
  );
}
