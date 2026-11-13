// リバーシ (オセロ)。完全ローカル・サーバー通信なし。
// 「CPUと対戦」(自分が黒・先手) と「2人で遊ぶ」(同じ画面で交互に置く) の2モード。
// 置ける場所にドットを表示し、挟んだ石を全8方向にひっくり返す。
"use client";

import { useEffect, useMemo, useState } from "react";
import { pickReversiMove, type CpuLevel } from "@/lib/gameAi";
import { reportGameResult } from "@/lib/gameStats";
import CpuLevelPicker from "./CpuLevelPicker";

const BLACK = 1 as const;
const WHITE = 2 as const;
const EMPTY = 0 as const;
type Disc = typeof EMPTY | typeof BLACK | typeof WHITE;
type Player = typeof BLACK | typeof WHITE;
type Board = Disc[][];
type Mode = "cpu" | "two";

const SIZE = 8;
const COLS = ["A", "B", "C", "D", "E", "F", "G", "H"];

const DIRS: ReadonlyArray<readonly [number, number]> = [
  [-1, -1], [-1, 0], [-1, 1],
  [0, -1], [0, 1],
  [1, -1], [1, 0], [1, 1],
];

function initialBoard(): Board {
  const b: Board = Array.from({ length: SIZE }, () => Array<Disc>(SIZE).fill(EMPTY));
  // 標準の初期配置 (中央4マス)
  b[3][3] = WHITE;
  b[3][4] = BLACK;
  b[4][3] = BLACK;
  b[4][4] = WHITE;
  return b;
}

function inBoard(r: number, c: number): boolean {
  return r >= 0 && r < SIZE && c >= 0 && c < SIZE;
}

function opponentOf(p: Player): Player {
  return p === BLACK ? WHITE : BLACK;
}

/** (r, c) に置いたときにひっくり返る石。置けない場所なら空配列。 */
function flipsFor(board: Board, r: number, c: number, player: Player): Array<[number, number]> {
  if (!inBoard(r, c) || board[r][c] !== EMPTY) return [];
  const opp = opponentOf(player);
  const out: Array<[number, number]> = [];
  for (const [dr, dc] of DIRS) {
    const line: Array<[number, number]> = [];
    let nr = r + dr;
    let nc = c + dc;
    while (inBoard(nr, nc) && board[nr][nc] === opp) {
      line.push([nr, nc]);
      nr += dr;
      nc += dc;
    }
    if (line.length > 0 && inBoard(nr, nc) && board[nr][nc] === player) out.push(...line);
  }
  return out;
}

/** 置ける場所の一覧 ("r,c" -> ひっくり返る石)。 */
function validMoves(board: Board, player: Player): Map<string, Array<[number, number]>> {
  const m = new Map<string, Array<[number, number]>>();
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      const f = flipsFor(board, r, c, player);
      if (f.length > 0) m.set(`${r},${c}`, f);
    }
  }
  return m;
}

function countDiscs(board: Board): { black: number; white: number } {
  let black = 0;
  let white = 0;
  for (const row of board) {
    for (const d of row) {
      if (d === BLACK) black++;
      else if (d === WHITE) white++;
    }
  }
  return { black, white };
}

const playerName = (p: Player): string => (p === BLACK ? "黒" : "白");

// CPU レベルの違いを一言で説明する (gameAi.ts の実装に即した内容)。
const LEVEL_INFO: ReadonlyArray<{ id: CpuLevel; title: string; desc: string }> = [
  { id: "easy", title: "よわい", desc: "たまに適当な手を打つ。気軽にどうぞ" },
  { id: "normal", title: "ふつう", desc: "角をねらって1手先を読む。ほどよい相手" },
  { id: "hard", title: "つよい", desc: "4手先まで深く読む。本気の相手" },
];

function DiscIcon({ player, size = "w-4 h-4" }: { player: Player; size?: string }) {
  return (
    <span
      className={`inline-block rounded-full ${size} ${
        player === BLACK
          ? "bg-[radial-gradient(circle_at_35%_30%,#6b7280,#111827_75%)] ring-1 ring-white/30"
          : "bg-[radial-gradient(circle_at_35%_30%,#ffffff,#cbd5e1_75%)] ring-1 ring-black/20"
      }`}
    />
  );
}

// このファイルだけの演出用キーフレーム (globals.css は触らない)。
const REVERSI_FX = `
@keyframes rev-flip { 0% { transform: scaleX(1); } 50% { transform: scaleX(0.08); } 100% { transform: scaleX(1); } }
@keyframes rev-place { 0% { transform: scale(0.2); opacity: 0; } 60% { transform: scale(1.18); opacity: 1; } 100% { transform: scale(1); opacity: 1; } }
@keyframes rev-bump { 0% { transform: scale(1); } 40% { transform: scale(1.45); } 100% { transform: scale(1); } }
@keyframes rev-think { 0%, 60%, 100% { transform: translateY(0); opacity: .4; } 30% { transform: translateY(-4px); opacity: 1; } }
@keyframes rev-fade-up { from { opacity: 0; transform: translateY(10px) scale(.96); } to { opacity: 1; transform: translateY(0) scale(1); } }
@keyframes rev-hint-pulse { 0%, 100% { transform: scale(1); opacity: .75; } 50% { transform: scale(1.35); opacity: 1; } }
`;

export default function Reversi() {
  const [mode, setMode] = useState<Mode>("cpu");
  const [level, setLevel] = useState<CpuLevel>("normal");
  const [board, setBoard] = useState<Board>(initialBoard);
  const [turn, setTurn] = useState<Player>(BLACK);
  const [over, setOver] = useState(false);
  const [winner, setWinner] = useState<Player | 0 | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [lastMove, setLastMove] = useState<[number, number] | null>(null);
  const [cpuThinking, setCpuThinking] = useState(false);
  const [scores, setScores] = useState({ black: 0, white: 0, draws: 0 });
  // 演出用: 直前の手でひっくり返った石 (波状にフリップする) と手数
  const [flipAnim, setFlipAnim] = useState<{ cells: string[]; id: number } | null>(null);
  const [moveSeq, setMoveSeq] = useState(0);
  // パスが起きたときのバナーと、結果オーバーレイの表示
  const [passInfo, setPassInfo] = useState<string | null>(null);
  const [showResult, setShowResult] = useState(false);
  // ホバー中の置けるマス (ひっくり返る枚数のプレビュー用)
  const [hoverCell, setHoverCell] = useState<string | null>(null);
  // もどる用の履歴 (人間の手の直前の盤面・手番・手数・最終手を積む。CPUの返しは積まないので
  // CPU戦では1回の「もどる」で自分の手＋CPUの返しをまとめて取り消す) とヒント・ドット表示切替。
  const [history, setHistory] = useState<{ board: Board; turn: Player; moveSeq: number; lastMove: [number, number] | null }[]>([]);
  const [showHints, setShowHints] = useState(true);
  const [hint, setHint] = useState<{ key: string; flips: number } | null>(null);

  const counts = useMemo(() => countDiscs(board), [board]);
  const moves = useMemo(() => (over ? new Map<string, Array<[number, number]>>() : validMoves(board, turn)), [board, turn, over]);
  // CPU戦では自分の番 (黒) のときだけ操作できる
  const humanTurn = mode === "two" || turn === BLACK;
  const empties = SIZE * SIZE - counts.black - counts.white;
  const moveCount = counts.black + counts.white - 4;
  const flipSet = useMemo(() => new Set(flipAnim?.cells ?? []), [flipAnim]);
  const flipIndex = useMemo(() => new Map((flipAnim?.cells ?? []).map((k, i) => [k, i])), [flipAnim]);

  const finishGame = (b: Board) => {
    const { black, white } = countDiscs(b);
    const w: Player | 0 = black > white ? BLACK : white > black ? WHITE : 0;
    setWinner(w);
    setOver(true);
    setShowResult(true);
    setScores((s) =>
      w === BLACK ? { ...s, black: s.black + 1 } : w === WHITE ? { ...s, white: s.white + 1 } : { ...s, draws: s.draws + 1 },
    );
    if (mode === "cpu") {
      reportGameResult("reversi", w === BLACK ? "win" : w === WHITE ? "lose" : "draw", { cpuHard: level === "hard" });
    }
    setNotice(w === 0 ? `引き分け！（黒 ${black} ・ 白 ${white}）` : `${playerName(w)}の勝ち！（黒 ${black} ・ 白 ${white}）`);
  };

  const commitMove = (r: number, c: number, player: Player) => {
    const flips = flipsFor(board, r, c, player);
    if (flips.length === 0) return;
    const next: Board = board.map((row) => [...row]);
    next[r][c] = player;
    for (const [fr, fc] of flips) next[fr][fc] = player;
    setBoard(next);
    setLastMove([r, c]);
    const nextId = moveSeq + 1;
    setMoveSeq(nextId);
    setFlipAnim({ cells: flips.map(([fr, fc]) => `${fr},${fc}`), id: nextId });
    setHoverCell(null);
    const opp = opponentOf(player);
    if (validMoves(next, opp).size > 0) {
      // 相手に置ける場所があるので手番を渡す
      setTurn(opp);
      setNotice(null);
      setPassInfo(null);
    } else if (validMoves(next, player).size > 0) {
      // 相手は置けないのでパス。同じプレイヤーが続ける
      setTurn(player);
      setPassInfo(`${playerName(opp)}に置ける場所がありません。パスします。`);
      setNotice(null);
    } else {
      // 両方置けないので終了
      setPassInfo(null);
      finishGame(next);
    }
  };

  // CPU の手番: 少し間を置いてランダムな有効手を置く
  useEffect(() => {
    if (mode !== "cpu" || over || turn !== WHITE) return;
    const m = validMoves(board, WHITE);
    if (m.size === 0) return; // パスは commitMove 側で処理済みのはず
    setCpuThinking(true);
    const t = setTimeout(
      () => {
        // 探索は重い場合があるので、考えている演出の後に 1 回だけ実行する
        const pick = pickReversiMove(board, WHITE, level);
        setCpuThinking(false);
        if (!pick) return;
        commitMove(pick[0], pick[1], WHITE);
      },
      450 + Math.random() * 350,
    );
    return () => {
      clearTimeout(t);
      setCpuThinking(false);
    };
    // commitMove は毎レンダー作り直されるため依存配列から外す
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [board, turn, mode, over, level]);

  const resetBoard = () => {
    setBoard(initialBoard());
    setTurn(BLACK);
    setOver(false);
    setWinner(null);
    setNotice(null);
    setLastMove(null);
    setCpuThinking(false);
    setFlipAnim(null);
    setPassInfo(null);
    setShowResult(false);
    setHoverCell(null);
    setHistory([]);
    setHint(null);
  };

  const restart = () => {
    resetBoard();
  };

  const changeLevel = (l: CpuLevel) => {
    setLevel(l);
    resetBoard();
  };

  const changeMode = (m: Mode) => {
    if (m === mode) return;
    setMode(m);
    resetBoard();
  };

  const onCell = (r: number, c: number) => {
    if (over || cpuThinking || !humanTurn) return;
    if (!moves.has(`${r},${c}`)) return;
    setHistory((h) => [...h, { board: board.map((row) => [...row]), turn, moveSeq, lastMove }]);
    setHint(null);
    commitMove(r, c, turn);
  };

  /** 1手もどる。CPU戦では自分の手＋CPUの返しをまとめて取り消す。終局後・CPU思考中は使えない。 */
  const undo = () => {
    if (over || cpuThinking || history.length === 0) return;
    const prev = history[history.length - 1];
    setHistory(history.slice(0, -1));
    setBoard(prev.board);
    setTurn(prev.turn);
    setMoveSeq(prev.moveSeq);
    setLastMove(prev.lastMove);
    setFlipAnim(null);
    setNotice(null);
    setPassInfo(null);
    setHint(null);
    setHoverCell(null);
  };

  /** 今の手番の最善手（置いた後の自分の石−相手の石が最大になる手）をハイライトする。 */
  const showHint = () => {
    if (over || cpuThinking || !humanTurn || moves.size === 0) return;
    let best: { key: string; diff: number; flips: number } | null = null;
    for (const [key, flips] of moves) {
      const [r, c] = key.split(",").map(Number);
      const sim: Board = board.map((row) => [...row]);
      sim[r][c] = turn;
      for (const [fr, fc] of flips) sim[fr][fc] = turn;
      const { black, white } = countDiscs(sim);
      const mine = turn === BLACK ? black : white;
      const theirs = turn === BLACK ? white : black;
      const diff = mine - theirs;
      if (!best || diff > best.diff || (diff === best.diff && flips.length > best.flips)) {
        best = { key, diff, flips: flips.length };
      }
    }
    if (best) setHint(best);
  };

  const hintLabel = useMemo(() => {
    if (!hint) return null;
    const [r, c] = hint.key.split(",").map(Number);
    return `${COLS[c]}${r + 1} に置くと ${hint.flips}枚返せるよ`;
  }, [hint]);

  const statusText = over
    ? winner === 0
      ? "引き分け"
      : `${playerName(winner as Player)}の勝ち`
    : cpuThinking
      ? "CPUが考え中…"
      : mode === "cpu"
        ? turn === BLACK
          ? "あなたの番（黒）"
          : "CPUの番（白）"
        : `${playerName(turn)}の番`;

  const blackShare = counts.black + counts.white > 0 ? Math.round((counts.black / (counts.black + counts.white)) * 100) : 50;

  return (
    <div className="w-full max-w-xl mx-auto rounded-3xl bg-white/10 p-4 sm:p-5 text-white shadow-xl backdrop-blur">
      <style>{REVERSI_FX}</style>
      <div className="text-center">
        <h2 className="text-2xl font-black tracking-tight">リバーシ</h2>
        <p className="text-xs text-white/60 mt-0.5">挟んだ石をひっくり返して、多く取った方の勝ち</p>
      </div>

      {/* モード切替 */}
      <div className="mt-4 grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => changeMode("cpu")}
          className={
            mode === "cpu"
              ? "game-btn-primary rounded-2xl py-2.5 text-sm font-bold"
              : "rounded-2xl py-2.5 text-sm font-bold bg-white/10 text-white/80 hover:bg-white/20"
          }
        >
          CPUと対戦
        </button>
        <button
          type="button"
          onClick={() => changeMode("two")}
          className={
            mode === "two"
              ? "game-btn-primary rounded-2xl py-2.5 text-sm font-bold"
              : "rounded-2xl py-2.5 text-sm font-bold bg-white/10 text-white/80 hover:bg-white/20"
          }
        >
          2人で遊ぶ
        </button>
      </div>

      {/* CPU の強さ + レベルごとの説明 */}
      {mode === "cpu" && (
        <>
          <CpuLevelPicker level={level} onChange={changeLevel} />
          <div className="mt-2 space-y-1">
            {LEVEL_INFO.map((info) => (
              <button
                key={info.id}
                type="button"
                onClick={() => changeLevel(info.id)}
                aria-pressed={level === info.id}
                className={`flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-xs transition-colors ${
                  level === info.id ? "bg-white/15 ring-1 ring-amber-300/60" : "bg-white/5 hover:bg-white/10"
                }`}
              >
                <span
                  className={`shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-black ${
                    level === info.id ? "bg-amber-300 text-amber-950" : "bg-white/15 text-white/80"
                  }`}
                >
                  {info.title}
                </span>
                <span className={level === info.id ? "font-bold text-white" : "text-white/70"}>{info.desc}</span>
              </button>
            ))}
          </div>
        </>
      )}

      {/* 石の数 + スコアバー */}
      <div className="mt-4">
        <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
          <span className="flex items-center gap-1.5 text-base font-black">
            <DiscIcon player={BLACK} /> 黒
            <span key={`b${counts.black}`} className="inline-block" style={{ animation: "rev-bump .35s ease" }}>
              {counts.black}
            </span>
          </span>
          <span className="text-white/40 text-xs">|</span>
          <span className="flex items-center gap-1.5 text-base font-black">
            <DiscIcon player={WHITE} /> 白
            <span key={`w${counts.white}`} className="inline-block" style={{ animation: "rev-bump .35s ease" }}>
              {counts.white}
            </span>
          </span>
          <span className="text-white/40 text-xs">|</span>
          <span className="text-xs text-white/60">
            第{Math.max(moveCount, 0)}手・残り{empties}マス
          </span>
          <span className="text-white/40 text-xs">|</span>
          <span className="text-xs text-white/60">
            通算 黒{scores.black}勝・白{scores.white}勝・引き分け{scores.draws}
          </span>
        </div>
        {/* 勢力バー: 黒白の割合がひと目で分かる */}
        <div className="mt-2 flex h-2.5 w-full overflow-hidden rounded-full bg-white/15" aria-label={`黒 ${counts.black} 対 白 ${counts.white}`}>
          <div className="h-full bg-slate-900 transition-all duration-500" style={{ width: `${blackShare}%` }} />
          <div className="h-full flex-1 bg-slate-100 transition-all duration-500" />
        </div>
      </div>

      {/* 手番ピル */}
      <div className="mt-3 flex justify-center">
        <div
          className={`flex items-center gap-2 rounded-full px-4 py-1.5 text-sm font-bold ring-1 ${
            over
              ? "bg-amber-300/20 text-amber-200 ring-amber-300/50"
              : cpuThinking
                ? "bg-white/15 text-white ring-white/25"
                : turn === BLACK
                  ? "bg-white/10 text-white ring-white/20"
                  : "bg-white/10 text-white ring-white/20"
          }`}
        >
          {over ? (
            <span className="text-base leading-none">{winner === 0 ? "🤝" : "🏆"}</span>
          ) : (
            <DiscIcon player={turn} />
          )}
          <span>{statusText}</span>
          {cpuThinking && (
            <span className="flex items-center gap-1" aria-hidden>
              {[0, 1, 2].map((i) => (
                <span
                  key={i}
                  className="block h-1.5 w-1.5 rounded-full bg-white"
                  style={{ animation: `rev-think 1s ease-in-out ${i * 0.15}s infinite` }}
                />
              ))}
            </span>
          )}
        </div>
      </div>

      {/* パスバナー */}
      {passInfo && !over && (
        <div
          className="mt-3 rounded-xl bg-amber-400/15 px-3 py-2 text-center text-sm font-bold text-amber-200 ring-1 ring-amber-300/40"
          style={{ animation: "rev-fade-up .3s ease both" }}
        >
          <span className="mr-1.5 rounded-md bg-amber-400 px-1.5 py-0.5 text-[11px] font-black text-amber-950">パス</span>
          {passInfo}
        </div>
      )}

      {/* 置ける場所ドットの表示切替 */}
      <div className="mt-2 flex justify-center">
        <button
          type="button"
          onClick={() => setShowHints((v) => !v)}
          aria-pressed={showHints}
          className="min-h-[36px] rounded-full bg-white/10 px-3 py-1.5 text-xs font-bold text-white/80 transition-colors hover:bg-white/20"
        >
          {showHints ? "● 置ける場所：表示中" : "○ 置ける場所：非表示"}
        </button>
      </div>

      {/* 盤面 (座標付き) */}
      <div className="relative mt-3 rounded-2xl bg-emerald-800 p-1.5 sm:p-2 shadow-inner">
        <div className="grid" style={{ gridTemplateColumns: "20px 1fr", gridTemplateRows: "20px 1fr" }}>
          <div />
          <div className="grid grid-cols-8 text-center text-[11px] font-black leading-5 text-emerald-100/80">
            {COLS.map((c) => (
              <span key={c}>{c}</span>
            ))}
          </div>
          <div className="grid items-center justify-items-center text-[11px] font-black text-emerald-100/80" style={{ gridTemplateRows: "repeat(8, minmax(0, 1fr))" }}>
            {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
              <span key={n}>{n}</span>
            ))}
          </div>
          <div className="grid grid-cols-8 gap-[2px] aspect-square w-full touch-manipulation" role="grid" aria-label="リバーシの盤面">
            {board.map((row, r) =>
              row.map((disc, c) => {
                const key = `${r},${c}`;
                const isValid = humanTurn && !over && !cpuThinking && moves.has(key);
                const isLast = lastMove !== null && lastMove[0] === r && lastMove[1] === c;
                const isFlipped = disc !== EMPTY && flipSet.has(key);
                const flipDelay = isFlipped ? (flipIndex.get(key) ?? 0) * 55 : 0;
                const flipCount = isValid ? (moves.get(key)?.length ?? 0) : 0;
                const isHovered = hoverCell === key && isValid;
                return (
                  <button
                    key={key}
                    type="button"
                    role="gridcell"
                    aria-label={`${COLS[c]}${r + 1}${disc === BLACK ? " 黒" : disc === WHITE ? " 白" : isValid ? ` 置ける（${flipCount}枚ひっくり返る）` : ""}`}
                    onClick={() => onCell(r, c)}
                    onMouseEnter={() => isValid && setHoverCell(key)}
                    onMouseLeave={() => setHoverCell(null)}
                    onFocus={() => isValid && setHoverCell(key)}
                    onBlur={() => setHoverCell(null)}
                    className={`group relative flex items-center justify-center rounded-[4px] ${
                      (r + c) % 2 === 0 ? "bg-emerald-600" : "bg-emerald-500/80"
                    } ${isValid ? "cursor-pointer active:scale-[0.94]" : "cursor-default"} transition-transform ${
                      hint?.key === key ? "ring-2 ring-amber-300" : ""
                    }`}
                  >
                    {disc !== EMPTY ? (
                      <span
                        key={isFlipped ? `f${flipAnim?.id ?? 0}` : isLast ? `p${moveSeq}` : "s"}
                        className={`block w-[82%] h-[82%] rounded-full shadow-[0_2px_4px_rgba(0,0,0,0.45)] ${
                          disc === BLACK
                            ? "bg-[radial-gradient(circle_at_35%_30%,#6b7280,#111827_75%)]"
                            : "bg-[radial-gradient(circle_at_35%_30%,#ffffff,#cbd5e1_75%)]"
                        } ${isLast && !isFlipped ? "ring-2 ring-amber-300" : ""}`}
                        style={
                          isFlipped
                            ? { animation: `rev-flip .45s ease ${flipDelay}ms both` }
                            : isLast
                              ? { animation: "rev-place .32s cubic-bezier(.34,1.56,.64,1) both" }
                              : undefined
                        }
                      />
                    ) : isValid && showHints ? (
                      <>
                        <span
                          className="block h-[30%] w-[30%] rounded-full bg-white/70 ring-2 ring-white/40 transition-opacity group-hover:opacity-0"
                          style={{ animation: "rev-hint-pulse 1.6s ease-in-out infinite" }}
                        />
                        {/* ホバープレビュー: 自分の色の石が半透明で見える */}
                        <span
                          className={`absolute block h-[72%] w-[72%] rounded-full opacity-0 transition-opacity duration-150 group-hover:opacity-60 ${
                            turn === BLACK
                              ? "bg-[radial-gradient(circle_at_35%_30%,#6b7280,#111827_75%)]"
                              : "bg-[radial-gradient(circle_at_35%_30%,#ffffff,#cbd5e1_75%)]"
                          }`}
                        />
                        {isHovered && flipCount > 0 && (
                          <span className="absolute -right-0.5 -top-0.5 z-10 rounded-full bg-amber-300 px-1.5 py-0.5 text-[10px] font-black leading-none text-amber-950 shadow">
                            ×{flipCount}
                          </span>
                        )}
                      </>
                    ) : null}
                  </button>
                );
              }),
            )}
          </div>
        </div>

        {/* 終局オーバーレイ */}
        {over && showResult && (
          <div
            className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 rounded-2xl bg-black/65 p-4 text-center backdrop-blur-[2px]"
            style={{ animation: "rev-fade-up .35s ease both" }}
          >
            <span className="text-5xl leading-none" aria-hidden>
              {winner === 0 ? "🤝" : "🏆"}
            </span>
            <div className="text-2xl font-black">
              {winner === 0 ? "引き分け！" : `${playerName(winner as Player)}の勝ち！`}
            </div>
            <div className="flex items-center gap-3 text-lg font-black">
              <span className="flex items-center gap-1.5">
                <DiscIcon player={BLACK} size="w-5 h-5" /> 黒 {counts.black}
              </span>
              <span className="text-white/50">—</span>
              <span className="flex items-center gap-1.5">
                <DiscIcon player={WHITE} size="w-5 h-5" /> 白 {counts.white}
              </span>
            </div>
            {mode === "cpu" && (
              <p className="text-xs text-white/70">
                {winner === BLACK ? "あなたの勝ちです。戦績・XPに記録しました" : winner === WHITE ? "CPUの勝ちです。戦績・XPに記録しました" : "引き分けです。戦績・XPに記録しました"}
              </p>
            )}
            <div className="mt-1 flex gap-2">
              <button type="button" onClick={restart} className="game-btn-primary rounded-2xl px-6 py-2.5 text-sm font-black">
                もう一度
              </button>
              <button
                type="button"
                onClick={() => setShowResult(false)}
                className="rounded-2xl bg-white/15 px-6 py-2.5 text-sm font-bold text-white hover:bg-white/25"
              >
                盤面を見る
              </button>
            </div>
          </div>
        )}
      </div>

      {/* お知らせ */}
      <div className="mt-3 min-h-[1.75rem] text-center text-sm">
        {notice ? (
          <span className={over ? "font-black text-base" : "text-amber-200"}>{notice}</span>
        ) : hintLabel ? (
          <span className="font-bold text-amber-300">💡 ヒント：{hintLabel}</span>
        ) : (
          <span className="text-white/50">
            {mode === "cpu"
              ? showHints
                ? "置ける場所にドットが表示されます。ホバーすると何枚返るか見えます"
                : "ヒントボタンでおすすめの手が見られます"
              : "同じ画面で交互に置いてください"}
          </span>
        )}
      </div>

      {/* もどる・ヒント・もう一度 */}
      <div className="mt-2 flex items-center justify-center gap-2">
        <button
          type="button"
          onClick={undo}
          disabled={over || cpuThinking || history.length === 0}
          className="min-h-[44px] shrink-0 rounded-2xl bg-white/10 px-4 py-2.5 text-sm font-black text-white/90 transition-colors hover:bg-white/20 disabled:cursor-not-allowed disabled:opacity-40"
        >
          ↩️ もどる
        </button>
        <button
          type="button"
          onClick={showHint}
          disabled={over || cpuThinking || !humanTurn || moves.size === 0}
          className="min-h-[44px] shrink-0 rounded-2xl bg-white/10 px-4 py-2.5 text-sm font-black text-white/90 transition-colors hover:bg-white/20 disabled:cursor-not-allowed disabled:opacity-40"
        >
          💡 ヒント
        </button>
        <button type="button" onClick={restart} className="game-btn-primary min-h-[44px] flex-1 rounded-2xl px-8 py-2.5 text-base font-black">
          もう一度
        </button>
      </div>
    </div>
  );
}
