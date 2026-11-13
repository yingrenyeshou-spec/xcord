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

  const counts = useMemo(() => countDiscs(board), [board]);
  const moves = useMemo(() => (over ? new Map<string, Array<[number, number]>>() : validMoves(board, turn)), [board, turn, over]);
  // CPU戦では自分の番 (黒) のときだけ操作できる
  const humanTurn = mode === "two" || turn === BLACK;

  const finishGame = (b: Board) => {
    const { black, white } = countDiscs(b);
    const w: Player | 0 = black > white ? BLACK : white > black ? WHITE : 0;
    setWinner(w);
    setOver(true);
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
    const opp = opponentOf(player);
    if (validMoves(next, opp).size > 0) {
      // 相手に置ける場所があるので手番を渡す
      setTurn(opp);
      setNotice(null);
    } else if (validMoves(next, player).size > 0) {
      // 相手は置けないのでパス。同じプレイヤーが続ける
      setTurn(player);
      setNotice(`${playerName(opp)}に置ける場所がありません。パスします。`);
    } else {
      // 両方置けないので終了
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

  const restart = () => {
    setBoard(initialBoard());
    setTurn(BLACK);
    setOver(false);
    setWinner(null);
    setNotice(null);
    setLastMove(null);
    setCpuThinking(false);
  };

  const changeLevel = (l: CpuLevel) => {
    setLevel(l);
    setBoard(initialBoard());
    setTurn(BLACK);
    setOver(false);
    setWinner(null);
    setNotice(null);
    setLastMove(null);
    setCpuThinking(false);
  };

  const changeMode = (m: Mode) => {
    if (m === mode) return;
    setMode(m);
    setBoard(initialBoard());
    setTurn(BLACK);
    setOver(false);
    setWinner(null);
    setNotice(null);
    setLastMove(null);
    setCpuThinking(false);
  };

  const onCell = (r: number, c: number) => {
    if (over || cpuThinking || !humanTurn) return;
    if (!moves.has(`${r},${c}`)) return;
    commitMove(r, c, turn);
  };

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

  return (
    <div className="w-full max-w-md mx-auto rounded-3xl bg-white/10 p-4 sm:p-5 text-white shadow-xl backdrop-blur">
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
      {mode === "cpu" && <CpuLevelPicker level={level} onChange={changeLevel} />}

      {/* 石の数 + 通算成績 */}
      <div className="mt-4 flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
        <span className="flex items-center gap-1.5 text-sm font-bold">
          <DiscIcon player={BLACK} /> 黒 {counts.black}
        </span>
        <span className="text-white/40 text-xs">|</span>
        <span className="flex items-center gap-1.5 text-sm font-bold">
          <DiscIcon player={WHITE} /> 白 {counts.white}
        </span>
        <span className="text-white/40 text-xs">|</span>
        <span className="text-xs text-white/60">
          通算 黒{scores.black}勝・白{scores.white}勝・引き分け{scores.draws}
        </span>
      </div>

      {/* 手番 */}
      <div className="mt-2 text-center text-sm font-bold min-h-[1.5rem]">{statusText}</div>

      {/* 盤面 */}
      <div className="mt-2 rounded-2xl bg-emerald-800 p-1.5 sm:p-2 shadow-inner">
        <div className="grid grid-cols-8 gap-[2px] aspect-square w-full touch-manipulation" role="grid" aria-label="リバーシの盤面">
          {board.map((row, r) =>
            row.map((disc, c) => {
              const key = `${r},${c}`;
              const isValid = humanTurn && !over && !cpuThinking && moves.has(key);
              const isLast = lastMove !== null && lastMove[0] === r && lastMove[1] === c;
              return (
                <button
                  key={key}
                  type="button"
                  role="gridcell"
                  aria-label={`${r + 1}行${c + 1}列${disc === BLACK ? " 黒" : disc === WHITE ? " 白" : isValid ? " 置ける" : ""}`}
                  onClick={() => onCell(r, c)}
                  className={`relative flex items-center justify-center rounded-[4px] ${
                    (r + c) % 2 === 0 ? "bg-emerald-600" : "bg-emerald-500/80"
                  } ${isValid ? "cursor-pointer" : "cursor-default"}`}
                >
                  {disc !== EMPTY ? (
                    <span
                      className={`block w-[80%] h-[80%] rounded-full shadow-[0_2px_4px_rgba(0,0,0,0.45)] ${
                        disc === BLACK
                          ? "bg-[radial-gradient(circle_at_35%_30%,#6b7280,#111827_75%)]"
                          : "bg-[radial-gradient(circle_at_35%_30%,#ffffff,#cbd5e1_75%)]"
                      } ${isLast ? "ring-2 ring-amber-300" : ""}`}
                    />
                  ) : isValid ? (
                    <span className="block w-[30%] h-[30%] rounded-full bg-white/70 ring-2 ring-white/40" />
                  ) : null}
                </button>
              );
            }),
          )}
        </div>
      </div>

      {/* お知らせ */}
      <div className="mt-3 min-h-[1.75rem] text-center text-sm">
        {notice ? (
          <span className={over ? "font-black text-base" : "text-amber-200"}>{notice}</span>
        ) : (
          <span className="text-white/50">{mode === "cpu" ? "置ける場所にドットが表示されます" : "同じ画面で交互に置いてください"}</span>
        )}
      </div>

      {/* もう一度 */}
      <div className="mt-2 flex justify-center">
        <button type="button" onClick={restart} className="game-btn-primary rounded-2xl px-8 py-3 text-base font-black">
          もう一度
        </button>
      </div>
    </div>
  );
}
