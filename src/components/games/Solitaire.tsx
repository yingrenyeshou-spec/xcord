"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { loadStats, mergeGameRecord, reportGameResult, subscribeGameStats } from "@/lib/gameStats";
// サイトの工夫ラウンド B班 (2026-11-26 再開): 勝利モーダルのカウントアップ・新記録バッジ。
// 紙吹雪は既存のトランプ落下演出 (sol-fall) があるため追加しない。
import { CountUp, NewBestBadge } from "./CraftBits";
import {
  autoPlaceWaste,
  canFoundation,
  canTableau,
  findTableauDest,
  isSafeToCollect,
} from "@/lib/solitaireAuto";
import type { SolAutoMove } from "@/lib/solitaireAuto";

// ソリティア (クロンダイク・ソロ)。ローカルのみ。
// - 52 枚・場 7 列 (1〜7 枚・一番上だけ表向き)・組札 4 つ (同じマークで A→K)
// - 場は赤黒交互に降順、空の列には K (K から始まる並び) だけ置ける
// - 山札はイージー (1 枚引き) / ハード (3 枚引き) を切替可 (切り替えると新しいゲーム)。
//   イージーは配り直し無制限、ハードは配り直し 2 回まで (3 パス分)
// - 操作: タップで選んでタップで置く (タップ移動が基本・スマホ対応)、
//   デスクトップはドラッグ＆ドロップ可。イージーはカードのシングルクリックで
//   自動配置 (組札優先・曖昧なときは置かない)、ハードはドラッグのみで自動配置なし。
//   山札をめくった直後の自動配置もイージーのみ。
// - 効果音は WebAudio 合成 (MarioBros3.tsx と同じ方式。音声ファイルは使わない)。
//   サウンドボタンで ON/OFF (localStorage に保存)。
// - スコア (Microsoft Solitaire 準拠): 山札→場 +5 / 山札→組札 +10 / 場→組札 +10 /
//   カードをめくる +5 / 組札→場 -15 / 配り直し -100 (1 枚引き)・-20 (3 枚引き)
//   (0 未満にはならない)
// - 戦績はハブ共通の gameStats に集計する (勝ちだけ reportGameResult で送る。
//   途中でやめても敗戦には数えない)。画面内の勝率はハブの戦績タブと同一の数字になる。
// - クリアで reportGameResult("solitaire", "win", { record: { key: "solitaire:time", value: 秒数, lowerIsBetter: true } })
//   タイマーは開始時刻 (Date.now()) からの実経過で計測する (1 秒刻みの加算ではない)。
// - ダブルクリック／ダブルタップの自動送りはイージーのみ (ハードは無効)。
//   600ms 以内の重複実行を 1 回にまとめる
//   (click×2 + dblclick の両方が発火してもスコア・手数が 2 重に数えられない)。

const SUITS = ["spade", "heart", "diamond", "club"] as const;
type Suit = (typeof SUITS)[number];

const SUIT_SYMBOL: Record<Suit, string> = { spade: "♠", heart: "♥", diamond: "♦", club: "♣" };
const SUIT_LABEL: Record<Suit, string> = { spade: "スペード", heart: "ハート", diamond: "ダイヤ", club: "クラブ" };
const SUIT_RED: Record<Suit, boolean> = { spade: false, heart: true, diamond: true, club: false };
const RANK_LABEL = ["", "A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];

// 数字カード (2〜10) の中央ピップ配置 (本物のトランプと同じ並び)。
// [x%, y%] (カード全体に対する割合。角のランク表示と重ならないよう y は 26〜74%)。
// Google ソリティアのカードも数字の数だけスートが並ぶため、1 個だけの表示から変更。
const PIPS: Record<number, [number, number][]> = {
  2: [[50, 26], [50, 74]],
  3: [[50, 26], [50, 50], [50, 74]],
  4: [[30, 26], [70, 26], [30, 74], [70, 74]],
  5: [[30, 26], [70, 26], [50, 50], [30, 74], [70, 74]],
  6: [[30, 26], [70, 26], [30, 50], [70, 50], [30, 74], [70, 74]],
  7: [[30, 26], [70, 26], [50, 38], [30, 50], [70, 50], [30, 74], [70, 74]],
  8: [[30, 26], [70, 26], [50, 38], [30, 50], [70, 50], [50, 62], [30, 74], [70, 74]],
  9: [[30, 26], [70, 26], [30, 38], [70, 38], [50, 50], [30, 62], [70, 62], [30, 74], [70, 74]],
  10: [[30, 26], [70, 26], [50, 32], [30, 38], [70, 38], [30, 62], [70, 62], [50, 68], [30, 74], [70, 74]],
};

// ---- 効果音 (WebAudio の短い合成音。MarioBros3.tsx の方式にならう。音声ファイルは使わない) ----
let solAudioCtx: AudioContext | null = null;

function ensureSolAudio(): AudioContext | null {
  try {
    if (typeof window === "undefined") return null;
    if (!solAudioCtx) {
      const AC =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return null;
      solAudioCtx = new AC();
    }
    if (solAudioCtx.state === "suspended") void solAudioCtx.resume();
    return solAudioCtx;
  } catch {
    return null;
  }
}

function solTone(
  ctx: AudioContext,
  freq: number,
  dur: number,
  type: OscillatorType,
  vol: number,
  slideTo?: number,
  delay = 0,
) {
  try {
    const t0 = ctx.currentTime + delay;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t0);
    if (slideTo !== undefined) o.frequency.exponentialRampToValueAtTime(Math.max(1, slideTo), t0 + dur);
    g.gain.setValueAtTime(vol, t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g);
    g.connect(ctx.destination);
    o.start(t0);
    o.stop(t0 + dur + 0.02);
  } catch {
    /* 音が出なくても遊べる */
  }
}

type SolSfx = "place" | "foundation" | "flip" | "draw" | "win" | "error" | "undo";

/** 効果音 1 つ分を鳴らす (ctx は ensureSolAudio() 済みのもの)。 */
function playSolSfx(ctx: AudioContext, name: SolSfx) {
  switch (name) {
    case "place":
      solTone(ctx, 520, 0.07, "triangle", 0.15, 380);
      break;
    case "foundation":
      solTone(ctx, 660, 0.06, "triangle", 0.15);
      solTone(ctx, 880, 0.09, "triangle", 0.15, undefined, 0.06);
      break;
    case "flip":
      solTone(ctx, 300, 0.09, "sine", 0.12, 720);
      break;
    case "draw":
      solTone(ctx, 420, 0.06, "sine", 0.12, 940);
      break;
    case "undo":
      solTone(ctx, 500, 0.08, "sine", 0.12, 300);
      break;
    case "win":
      [523, 659, 784, 1047].forEach((f, i) =>
        solTone(ctx, f, 0.14, "triangle", 0.16, undefined, i * 0.09),
      );
      break;
    case "error":
      solTone(ctx, 140, 0.12, "square", 0.07, 110);
      break;
  }
}

type CardT = { id: number; suit: Suit; rank: number; faceUp: boolean };
type GameState = { tableau: CardT[][]; foundations: CardT[][]; stock: CardT[]; waste: CardT[] };
type Selection =
  | { from: "waste" }
  | { from: "tableau"; col: number; idx: number }
  | { from: "foundation"; suit: Suit };
type Dest = { type: "tableau"; col: number } | { type: "foundation"; suit: Suit };
type Snapshot = { game: GameState; score: number; moves: number; redealsLeft: number | null };
type DrawCount = 1 | 3;
type Phase = "playing" | "won";

const DRAW3_REDEALS = 2; // 3 枚引きの配り直し回数 (3 パス分)

// ---- 場の重なり (step = 下のカードの見える幅 px) ----
// 裏向きカードは裏面の端だけ見えれば十分 (8〜10px)。表向きもランク＋マークの
// 角が見えれば十分 (22〜28px)。旧値は表 32px・裏 18px (デスクトップ) で、
// 19 枚の列が約 630px になり、720px の学校 PC 画面では場だけで画面の
// ほとんどを占めていた。さらに列が長いときは動的圧縮で画面内に収める。
const STEP_UP_MOBILE = 22;
const STEP_UP_DESKTOP = 28;
const STEP_DOWN_MOBILE = 8;
const STEP_DOWN_DESKTOP = 10;
const STEP_MIN = 5; // 動的圧縮の下限 (19 枚列でも カード高+18*5 ≒ 230px 以下に収まる)

/** 列の 1 段あたりの重なり step (px)。列が画面に収まらないときは全体を圧縮する。
 *  n: 列の枚数、downCount: 裏向きの枚数 (常に先頭側の連なり)。 */
function columnSteps(
  n: number,
  downCount: number,
  cardH: number,
  availH: number,
  desktop: boolean,
): { up: number; down: number } {
  const upBase = desktop ? STEP_UP_DESKTOP : STEP_UP_MOBILE;
  const downBase = desktop ? STEP_DOWN_DESKTOP : STEP_DOWN_MOBILE;
  if (n <= 1) return { up: upBase, down: downBase };
  // カード i の直後の step はカード i の表裏で決まる。裏向きは先頭の連なりなので
  // 裏向き step 数 = min(downCount, n-1)、残りが表向き step 数。
  const downSteps = Math.min(downCount, n - 1);
  const upSteps = n - 1 - downSteps;
  const natural = cardH + downSteps * downBase + upSteps * upBase;
  if (natural <= availH) return { up: upBase, down: downBase };
  const room = Math.max(0, availH - cardH);
  const scale = room / Math.max(1, natural - cardH);
  return {
    up: Math.max(STEP_MIN, Math.floor(upBase * scale)),
    down: Math.max(STEP_MIN, Math.floor(downBase * scale)),
  };
}

function suitIndex(s: Suit): number {
  return SUITS.indexOf(s);
}

function makeDeck(): CardT[] {
  const deck: CardT[] = [];
  for (let s = 0; s < 4; s++) {
    for (let r = 1; r <= 13; r++) {
      deck.push({ id: s * 13 + (r - 1), suit: SUITS[s], rank: r, faceUp: false });
    }
  }
  return deck;
}

function shuffled<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function dealGame(): GameState {
  const deck = shuffled(makeDeck());
  const tableau: CardT[][] = Array.from({ length: 7 }, () => []);
  for (let col = 0; col < 7; col++) {
    for (let i = 0; i <= col; i++) {
      const c = deck.pop()!;
      tableau[col].push({ ...c, faceUp: i === col });
    }
  }
  return { tableau, foundations: [[], [], [], []], stock: deck, waste: [] };
}

function cloneGame(g: GameState): GameState {
  return {
    tableau: g.tableau.map((col) => col.map((c) => ({ ...c }))),
    foundations: g.foundations.map((pile) => pile.map((c) => ({ ...c }))),
    stock: g.stock.map((c) => ({ ...c })),
    waste: g.waste.map((c) => ({ ...c })),
  };
}

// 場・組札への配置ルール (canTableau / canFoundation / isSafeToCollect /
// 自動配置) は src/lib/solitaireAuto.ts の純粋関数を使う (テスト可能にするため)。
// ここでは置かない。

function fmtTime(s: number): string {
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function CardView(props: {
  card: CardT;
  selected?: boolean;
  dimmed?: boolean;
  justMoved?: boolean;
  justFlipped?: boolean;
  justDrew?: boolean;
  className?: string;
  style?: React.CSSProperties;
  onClick?: () => void;
  onDoubleClick?: () => void;
  onDragStart?: (e: React.DragEvent) => void;
  onDragEnd?: () => void;
  onPointerDown?: (e: React.PointerEvent) => void;
  onPointerMove?: (e: React.PointerEvent) => void;
  onPointerUp?: (e: React.PointerEvent) => void;
  onPointerCancel?: (e: React.PointerEvent) => void;
}) {
  const { card } = props;
  if (!card.faceUp) {
    return (
      <div
        onClick={props.onClick}
        style={props.style}
        // 裏面は定番の赤 (紫のグラデーションは盤面の緑と合わず安っぽく見えたため)。
        className={`relative w-full aspect-[5/7] rounded-md sm:rounded-lg border border-red-300/70 bg-gradient-to-br from-red-700 via-red-800 to-red-900 shadow-md flex items-center justify-center select-none overflow-hidden ${props.className ?? ""}`}
      >
        <div
          className="absolute inset-0 opacity-20"
          style={{
            backgroundImage:
              "repeating-linear-gradient(45deg, rgba(255,255,255,0.35) 0 2px, transparent 2px 9px), repeating-linear-gradient(-45deg, rgba(255,255,255,0.35) 0 2px, transparent 2px 9px)",
          }}
        />
        <div className="absolute inset-1 rounded sm:rounded-md border border-amber-200/50" />
        <span className="relative text-white/50 text-xl sm:text-3xl font-black">♠</span>
      </div>
    );
  }
  const red = SUIT_RED[card.suit];
  const color = red ? "text-red-600" : "text-slate-800";
  const isFace = card.rank >= 11;
  return (
    <div
      draggable={!!props.onDragStart}
      onDragStart={props.onDragStart}
      onDragEnd={props.onDragEnd}
      onClick={props.onClick}
      onDoubleClick={props.onDoubleClick}
      onPointerDown={props.onPointerDown}
      onPointerMove={props.onPointerMove}
      onPointerUp={props.onPointerUp}
      onPointerCancel={props.onPointerCancel}
      style={props.style}
      className={`relative w-full aspect-[5/7] rounded-md sm:rounded-lg border border-slate-300 bg-white shadow-md select-none cursor-grab active:cursor-grabbing ${
        props.onPointerDown ? "touch-none" : ""
      } ${color} ${props.selected ? "ring-4 ring-amber-300 z-10" : ""} ${
        props.dimmed ? "opacity-60" : ""
      } ${props.justMoved ? "sol-arrive" : ""} ${props.justFlipped ? "sol-flip" : ""} ${
        props.justDrew ? "sol-draw" : ""
      } ${props.className ?? ""}`}
    >
      <div className="absolute top-0.5 left-1 sm:top-1 sm:left-1.5 flex flex-col items-center leading-none">
        <span className="text-xs sm:text-base font-black">{RANK_LABEL[card.rank]}</span>
        <span className="text-xs sm:text-base leading-none">{SUIT_SYMBOL[card.suit]}</span>
      </div>
      <div className="absolute inset-0 flex items-center justify-center">
        {isFace ? (
          // 絵札 (J・Q・K) は肖像画風の額縁デザインにする (バッジ風はやめる)。
          // 二重の額縁の中に大きなランク文字とスートを重ね、本物のトランプの
          // コートカードらしい見た目にする。
          <div
            className={`absolute inset-x-[15%] top-[22%] bottom-[22%] flex flex-col items-center justify-center rounded-[3px] border-2 ${
              red
                ? "border-red-400/80 bg-gradient-to-b from-red-50 via-white to-red-100/80"
                : "border-slate-400/80 bg-gradient-to-b from-slate-50 via-white to-slate-100/80"
            }`}
          >
            <span
              className={`absolute inset-[3px] rounded-[2px] border ${
                red ? "border-red-300/70" : "border-slate-300/70"
              }`}
              aria-hidden
            />
            <span className="absolute left-1 top-0.5 text-[9px] leading-none sm:text-xs" aria-hidden>
              {SUIT_SYMBOL[card.suit]}
            </span>
            <span className="absolute right-1 bottom-0.5 text-[9px] leading-none sm:text-xs" aria-hidden>
              {SUIT_SYMBOL[card.suit]}
            </span>
            <span
              className="text-2xl sm:text-4xl font-black leading-none"
              style={{ fontFamily: "Georgia, 'Times New Roman', serif" }}
            >
              {RANK_LABEL[card.rank]}
            </span>
            <span className="mt-0.5 text-xl sm:text-3xl leading-none">
              {SUIT_SYMBOL[card.suit]}
            </span>
          </div>
        ) : card.rank === 1 ? (
          <span className="text-2xl sm:text-4xl">{SUIT_SYMBOL[card.suit]}</span>
        ) : (
          <div className="absolute inset-0" aria-hidden>
            {PIPS[card.rank].map(([x, y], i) => (
              <span
                key={i}
                className="absolute text-[11px] leading-none sm:text-base"
                style={{ left: `${x}%`, top: `${y}%`, transform: "translate(-50%,-50%)" }}
              >
                {SUIT_SYMBOL[card.suit]}
              </span>
            ))}
          </div>
        )}
      </div>
      <div className="absolute bottom-0.5 right-1 sm:bottom-1 sm:right-1.5 flex flex-col items-center leading-none rotate-180">
        <span className="text-xs sm:text-base font-black">{RANK_LABEL[card.rank]}</span>
        <span className="text-xs sm:text-base leading-none">{SUIT_SYMBOL[card.suit]}</span>
      </div>
    </div>
  );
}

export default function Solitaire() {
  const [game, setGame] = useState<GameState>(() => dealGame());
  const [score, setScore] = useState(0);
  const [moves, setMoves] = useState(0);
  const [redealsLeft, setRedealsLeft] = useState<number | null>(null); // 1 枚引きは無制限 (null)
  const [drawCount, setDrawCount] = useState<DrawCount>(1);
  const [phase, setPhase] = useState<Phase>("playing");
  const [seconds, setSeconds] = useState(0);
  const [started, setStarted] = useState(false);
  const [sel, setSel] = useState<Selection | null>(null);
  const [notice, setNotice] = useState("");
  // 効果音 ON/OFF (localStorage に保存。既定 ON)。
  const [soundOn, setSoundOn] = useState<boolean>(() => {
    try {
      return localStorage.getItem("xcord.solitaire.sound") !== "0";
    } catch {
      return true;
    }
  });
  const soundOnRef = useRef(soundOn);
  useEffect(() => {
    soundOnRef.current = soundOn;
  }, [soundOn]);
  // フルスクリーン表示中か (fullscreenchange で追う)。
  const [isFullscreen, setIsFullscreen] = useState(false);
  useEffect(() => {
    const onFs = () =>
      setIsFullscreen(typeof document !== "undefined" && !!document.fullscreenElement);
    if (typeof document !== "undefined") document.addEventListener("fullscreenchange", onFs);
    return () => {
      if (typeof document !== "undefined") document.removeEventListener("fullscreenchange", onFs);
    };
  }, []);
  const [history, setHistory] = useState<Snapshot[]>([]);
  const [bestSec, setBestSec] = useState<number | null>(() => {
    const v = loadStats().records["solitaire:time"];
    return typeof v === "number" ? v : null;
  });
  // 戦績はハブ共通の gameStats が唯一の集計元 (画面内と戦績タブで同じ数字)。
  // 旧版のローカル集計 (xcord.solitaire.stats) は 1 回だけハブへ移行する。
  const [hubSolitaire, setHubSolitaire] = useState(() => loadStats().games.solitaire);
  useEffect(() => subscribeGameStats(() => setHubSolitaire(loadStats().games.solitaire)), []);
  useEffect(() => {
    try {
      if (localStorage.getItem("xcord.solitaire.migrated-v1")) return;
      const raw = localStorage.getItem("xcord.solitaire.stats");
      if (raw) {
        const v = JSON.parse(raw) as { played?: number; won?: number };
        const played = Math.max(0, v.played ?? 0);
        const won = Math.max(0, Math.min(v.won ?? 0, played));
        if (played > 0) mergeGameRecord("solitaire", { played, wins: won, losses: played - won });
      }
      localStorage.setItem("xcord.solitaire.migrated-v1", "1");
    } catch {
      /* 移行できなくても遊べる */
    }
  }, []);
  // クリア時に新記録だったか (勝利モーダルで「新記録！」を出す)。
  const [isNewRecord, setIsNewRecord] = useState(false);
  // ヒントで指し示している 1 手 (選択と一致しているときだけ目的地を強調する)。
  const [hint, setHint] = useState<{ from: Selection; dest: Dest } | null>(null);
  // ヒントで「山札をめくるしかない」ときに山札を光らせる (Google ソリティアのヒントと同じ)。
  const [hintStock, setHintStock] = useState(false);
  const reportedRef = useRef(false);
  const dragSelRef = useRef<Selection | null>(null);
  // タイマーの開始時刻 (実経過で計測するため Date.now() を保持する)。
  const startedAtRef = useRef<number | null>(null);
  // ダブルクリック／ダブルタップの組札自動送りの重複実行防止
  // (click×2 + dblclick の両方が発火しても 1 回にする)。
  const autoSentRef = useRef<{ key: string; at: number } | null>(null);
  // ドラッグ後の互換 click 抑止を解除するタイマー (pointerUp で立て直す)。
  const suppressTimerRef = useRef<number | null>(null);
  // タッチドラッグ (ポインタイベント。HTML5 DnD はスマホで動かないため)。
  type DragGhost = { sel: Selection; cards: CardT[]; x: number; y: number; over: Dest | null };
  const [drag, setDrag] = useState<DragGhost | null>(null);
  const dragInfoRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    sel: Selection;
    active: boolean;
  } | null>(null);
  const suppressClickRef = useRef(false);
  // 置いたばかりのカード (ポップアニメ用)。
  const [lastMove, setLastMove] = useState<{ ids: number[]; at: number } | null>(null);
  // めくれたばかりのカード (フリップアニメ用)・山札から引いたばかりのカード (スライド用)。
  const [flipped, setFlipped] = useState<{ ids: number[]; at: number } | null>(null);
  const [drew, setDrew] = useState<{ ids: number[]; at: number } | null>(null);
  // ダブルタップ検出 (スマホの組札自動送り用)。
  const lastTapRef = useRef<{ key: string; at: number } | null>(null);
  // ---- 動的レイアウト: 盤面幅と場の表示可能高さを測り、列の重なりを調整する ----
  const boardRef = useRef<HTMLDivElement | null>(null);
  const tableauRef = useRef<HTMLDivElement | null>(null);
  const lastLayoutRef = useRef<{ cardW: number; availH: number; desktop: boolean } | null>(null);
  const [layout, setLayout] = useState<{ cardW: number; availH: number; desktop: boolean }>(() => {
    if (typeof window === "undefined") return { cardW: 90, availH: 480, desktop: false };
    const w = Math.min(window.innerWidth, 768);
    return {
      cardW: Math.max(40, (w - 48) / 7),
      availH: Math.max(240, window.innerHeight - 320),
      desktop: window.innerWidth >= 640,
    };
  });
  useEffect(() => {
    const measure = () => {
      const el = tableauRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const desktop = window.innerWidth >= 640;
      const gap = desktop ? 8 : 4;
      const cardW = Math.max(30, (el.clientWidth - 6 * gap) / 7);
      // 場の上端から画面下までの余り (下の説明文ぶん 96px を引く)。
      const availH = Math.max(200, window.innerHeight - Math.max(0, rect.top) - 96);
      const prev = lastLayoutRef.current;
      if (
        prev &&
        Math.abs(prev.cardW - cardW) <= 1 &&
        Math.abs(prev.availH - availH) <= 8 &&
        prev.desktop === desktop
      ) {
        return; // スクロール中の微振動で再描画しない
      }
      const next = { cardW, availH, desktop };
      lastLayoutRef.current = next;
      setLayout(next);
    };
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, { passive: true });
    const ro =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    if (ro && boardRef.current) ro.observe(boardRef.current);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure);
      ro?.disconnect();
    };
  }, []);

  // タイマー: 最初のアクションの時刻から実経過で計測する
  // (1 秒刻みの加算だとクリア時の端数が切り捨てられ、最大 ~1 秒短くなるため)。
  useEffect(() => {
    if (!started || phase !== "playing") return;
    const id = setInterval(() => {
      if (startedAtRef.current != null) {
        setSeconds(Math.floor((Date.now() - startedAtRef.current) / 1000));
      }
    }, 250);
    return () => clearInterval(id);
  }, [started, phase]);

  // お知らせは数秒で消す
  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => setNotice(""), 3000);
    return () => clearTimeout(id);
  }, [notice]);

  /** 開始時刻からの実経過秒 (クリア時の記録用。未開始なら表示中の秒数)。 */
  const elapsedSeconds = (): number =>
    startedAtRef.current != null
      ? Math.floor((Date.now() - startedAtRef.current) / 1000)
      : seconds;

  const ensureStarted = () => {
    if (!started) {
      startedAtRef.current = Date.now();
      setStarted(true);
    }
  };

  /** 効果音を鳴らす (OFF なら何もしない。AudioContext がなければ何もしない)。 */
  const playSfx = (name: SolSfx) => {
    if (!soundOnRef.current) return;
    const ctx = ensureSolAudio();
    if (ctx) playSolSfx(ctx, name);
  };

  /** サウンド ON/OFF を切り替える (ON にした直後は確認の音を鳴らす)。 */
  const toggleSound = () => {
    const nv = !soundOnRef.current;
    soundOnRef.current = nv;
    setSoundOn(nv);
    try {
      localStorage.setItem("xcord.solitaire.sound", nv ? "1" : "0");
    } catch {
      /* 保存できなくても遊べる */
    }
    if (nv) playSfx("place");
  };

  /** フルスクリーンの入・切 (失敗したらお知らせする)。 */
  const toggleFullscreen = () => {
    try {
      if (typeof document === "undefined") return;
      if (document.fullscreenElement) {
        void document.exitFullscreen();
      } else {
        void document.documentElement.requestFullscreen();
      }
    } catch {
      setNotice("フルスクリーンにできませんでした");
    }
  };

  const pushHistory = () => {
    // Undo の上限は撤廃 (実質無制限。1 手ぶんは 52 枚の小さいオブジェクトだけなので
    // 数百手でもメモリは問題にならない)。
    setHistory((h) => [...h, { game: cloneGame(game), score, moves, redealsLeft }]);
  };

  const newGame = (draw: DrawCount) => {
    // 進行中のゲームをやめても戦績には数えない (本家と同じ。勝ちだけ数える)。
    setDrawCount(draw);
    setGame(dealGame());
    setScore(0);
    setMoves(0);
    setRedealsLeft(draw === 3 ? DRAW3_REDEALS : null);
    setHistory([]);
    setSel(null);
    setHint(null);
    setHintStock(false);
    setLastMove(null);
    setFlipped(null);
    setDrew(null);
    setPhase("playing");
    setSeconds(0);
    setStarted(false);
    setIsNewRecord(false);
    startedAtRef.current = null;
    reportedRef.current = false;
    dragSelRef.current = null;
    setNotice("");
  };

  const undo = () => {
    if (history.length === 0 || phase === "won") return;
    const snap = history[history.length - 1];
    setHistory((h) => h.slice(0, -1));
    setGame(snap.game);
    setScore(snap.score);
    setMoves(snap.moves);
    setRedealsLeft(snap.redealsLeft);
    setSel(null);
    setHint(null);
    setHintStock(false);
    setLastMove(null);
    setFlipped(null);
    setDrew(null);
    setNotice("1 手戻しました");
    playSfx("undo");
  };

  /** 選択中のカード (場の並びは先頭から末尾まで全部)。 */
  const selectedCards = (s: Selection | null): CardT[] | null => {
    if (!s) return null;
    if (s.from === "waste") return game.waste.length ? [game.waste[game.waste.length - 1]] : null;
    if (s.from === "foundation") {
      const pile = game.foundations[suitIndex(s.suit)];
      return pile.length ? [pile[pile.length - 1]] : null;
    }
    return game.tableau[s.col].slice(s.idx);
  };

  /** クリア時の共通処理 (戦績記録・ベスト更新は 1 回だけ)。 */
  const onWin = () => {
    setPhase("won");
    playSfx("win");
    if (!reportedRef.current) {
      reportedRef.current = true;
      const finalSec = elapsedSeconds();
      setSeconds(finalSec);
      const outcome = reportGameResult("solitaire", "win", { record: { key: "solitaire:time", value: finalSec, lowerIsBetter: true } });
      if (outcome.newRecord) setIsNewRecord(true);
      const v = loadStats().records["solitaire:time"];
      if (typeof v === "number") setBestSec(v);
    }
  };

  /** 選択中の移動を試みる。成功したら true。 */
  const doMove = (from: Selection, dest: Dest): boolean => {
    if (phase === "won") return false;
    const cards = selectedCards(from);
    if (!cards || cards.length === 0) return false;
    const moving = cards[0];
    if (dest.type === "tableau") {
      if (from.from === "tableau" && from.col === dest.col) return false;
      const col = game.tableau[dest.col];
      if (!canTableau(moving, col[col.length - 1])) return false;
    } else {
      if (cards.length !== 1) return false;
      if (moving.suit !== dest.suit) return false;
      if (!canFoundation(moving, game.foundations[suitIndex(dest.suit)])) return false;
    }
    pushHistory();
    const next = cloneGame(game);
    let flipBonus = 0;
    let flippedId: number | null = null;
    if (from.from === "waste") {
      next.waste.pop();
    } else if (from.from === "foundation") {
      next.foundations[suitIndex(from.suit)].pop();
    } else {
      const src = next.tableau[from.col];
      src.splice(from.idx);
      const newTop = src[src.length - 1];
      if (newTop && !newTop.faceUp) {
        newTop.faceUp = true;
        flipBonus = 5;
        flippedId = newTop.id;
      }
    }
    if (dest.type === "tableau") {
      next.tableau[dest.col].push(...cards);
    } else {
      next.foundations[suitIndex(dest.suit)].push(...cards);
    }
    let delta = 0;
    // Microsoft Solitaire 準拠: 山札→組札 +10 / 場→組札 +10 /
    // 山札→場 +5 / 組札→場 -15 (めくる +5 は flipBonus で加算)。
    if (dest.type === "foundation") delta = 10;
    else if (from.from === "waste") delta = 5;
    else if (from.from === "foundation") delta = -15;
    delta += flipBonus;
    setGame(next);
    setLastMove({ ids: cards.map((c) => c.id), at: Date.now() });
    if (flippedId != null) setFlipped({ ids: [flippedId], at: Date.now() });
    setScore((s) => Math.max(0, s + delta));
    setMoves((m) => m + 1);
    setSel(null);
    setHint(null);
    setHintStock(false);
    ensureStarted();
    playSfx(dest.type === "foundation" ? "foundation" : "place");
    if (flippedId != null) playSfx("flip");
    if (next.foundations.every((f) => f.length === 13)) {
      onWin();
    }
    return true;
  };

  /** 山札をめくる / 空なら配り直す。 */
  const draw = () => {
    if (consumeSuppressClick()) return;
    if (phase === "won") return;
    setSel(null);
    setHint(null);
    setHintStock(false);
    if (game.stock.length === 0) {
      if (game.waste.length === 0) {
        setNotice("山札も捨て札もありません");
        return;
      }
      if (drawCount === 3 && (redealsLeft ?? 0) <= 0) {
        setNotice("配り直しの回数を使い切りました");
        return;
      }
      pushHistory();
      const next = cloneGame(game);
      next.stock = next.waste
        .slice()
        .reverse()
        .map((c) => ({ ...c, faceUp: false }));
      next.waste = [];
      setGame(next);
      // 配り直しのペナルティ (Microsoft Solitaire 準拠: 1 枚引き -100 / 3 枚引き -20)。
      const redealPenalty = drawCount === 3 ? 20 : 100;
      setScore((s) => Math.max(0, s - redealPenalty));
      if (drawCount === 3) setRedealsLeft((r) => (r ?? 0) - 1);
      setNotice(
        drawCount === 3
          ? `山札を配り直しました (残り ${(redealsLeft ?? 0) - 1} 回・スコア -20)`
          : "山札を配り直しました (スコア -100)",
      );
      ensureStarted();
      playSfx("draw");
      return;
    }
    pushHistory();
    const next = cloneGame(game);
    const n = Math.min(drawCount, next.stock.length);
    for (let i = 0; i < n; i++) {
      const c = next.stock.pop()!;
      next.waste.push({ ...c, faceUp: true });
    }
    // めくったカードはイージーのみ自動で置く (組札優先・安全なものだけ、
    // 次に置ける場の列が 1 つだけのとき。置けなければ捨て札に残る)。
    // ハードはドラッグのみで自動配置なし (本家と同じ)。
    // カスケードする (置いたことで次の捨て札が置けるようになればそれも置く)。
    const placed =
      drawCount === 1
        ? autoPlaceWaste(next)
        : { game: next, moved: [] as SolAutoMove[], scoreDelta: 0 };
    const finalGame = placed.game;
    setGame(finalGame);
    setDrew({ ids: next.waste.slice(-n).map((c) => c.id), at: Date.now() });
    playSfx("draw");
    if (placed.moved.length > 0) {
      setLastMove({ ids: placed.moved.map((m) => m.card.id), at: Date.now() });
      setScore((s) => Math.max(0, s + placed.scoreDelta));
      setNotice(
        placed.moved.length === 1
          ? `めくった ${RANK_LABEL[placed.moved[0].card.rank]}${SUIT_SYMBOL[placed.moved[0].card.suit]} を自動で置きました`
          : `${placed.moved.length} 枚を自動で置きました`,
      );
    }
    setMoves((m) => m + 1 + placed.moved.length);
    ensureStarted();
    if (finalGame.foundations.every((f) => f.length === 13)) {
      onWin();
    }
  };

  /** 選択中 (または指定) のカード 1 枚を置ける場所へ自動で送る
   * (イージーのシングルクリック／ダブルクリック／ダブルタップ用)。
   * ハードはドラッグのみで自動配置なし (本家と同じ) ため false を返す。
   * 組札に入れば組札へ、ダメなら置ける場の列が 1 つだけ (または裏向きカードが
   * めくれる列が 1 つだけ) のときはそこへ。どこにも置けなければ false。
   * click×2 と dblclick の両方が発火する (ブラウザ仕様) ため、同じカードへの
   * 600ms 以内の 2 回目の呼び出しは無視する。無視しないとスコア・手数が 2 重に数えられる。
   * 成功したら true、置けなければ (重複抑止を含む) false を返す。 */
  const autoPlace = (from: Selection): boolean => {
    // ハード (3 枚引き) では自動配置は無効 (ドラッグのみ)。
    if (drawCount === 3) {
      setNotice("ハードでは自動配置はありません。ドラッグで動かしてください");
      playSfx("error");
      return false;
    }
    const cards = selectedCards(from);
    if (!cards || cards.length !== 1) return false;
    const card = cards[0];
    const key = `${from.from}:${card.id}`;
    const now = Date.now();
    if (autoSentRef.current && autoSentRef.current.key === key && now - autoSentRef.current.at < 600) {
      return false;
    }
    autoSentRef.current = { key, at: now };
    // 組札へ (ダブルクリックの従来の挙動。合法なら送る)。
    if (doMove(from, { type: "foundation", suit: card.suit })) return true;
    // 組札にダメなら場へ (曖昧なときは置かない)。
    const excludeCol = from.from === "tableau" ? from.col : -1;
    const dest = findTableauDest(card, game, excludeCol);
    if (dest && doMove(from, dest)) return true;
    setNotice("今は置ける場所がありません");
    playSfx("error");
    return false;
  };

  /** 2 つの選択が同じカードを指しているか。 */
  const sameSelection = (a: Selection | null, b: Selection | null): boolean => {
    if (!a || !b) return false;
    if (a.from !== b.from) return false;
    if (a.from === "tableau" && b.from === "tableau") return a.col === b.col && a.idx === b.idx;
    if (a.from === "foundation" && b.from === "foundation") return a.suit === b.suit;
    return true;
  };

  /** 合法な 1 手を探す (組札優先)。見つからなければ null。 */
  const findHintMove = (): { from: Selection; dest: Dest } | null => {
    const waste = game.waste[game.waste.length - 1];
    if (waste && canFoundation(waste, game.foundations[suitIndex(waste.suit)])) {
      return { from: { from: "waste" }, dest: { type: "foundation", suit: waste.suit } };
    }
    for (let col = 0; col < 7; col++) {
      const top = game.tableau[col][game.tableau[col].length - 1];
      if (top?.faceUp && canFoundation(top, game.foundations[suitIndex(top.suit)])) {
        return {
          from: { from: "tableau", col, idx: game.tableau[col].length - 1 },
          dest: { type: "foundation", suit: top.suit },
        };
      }
    }
    if (waste) {
      for (let col = 0; col < 7; col++) {
        const target = game.tableau[col];
        if (canTableau(waste, target[target.length - 1])) {
          return { from: { from: "waste" }, dest: { type: "tableau", col } };
        }
      }
    }
    let fallback: { from: Selection; dest: Dest } | null = null;
    for (let col = 0; col < 7; col++) {
      const c = game.tableau[col];
      for (let idx = 0; idx < c.length; idx++) {
        if (!c[idx].faceUp) continue;
        const moving = c[idx];
        for (let d = 0; d < 7; d++) {
          if (d === col) continue;
          const target = game.tableau[d];
          if (!canTableau(moving, target[target.length - 1])) continue;
          const mv: { from: Selection; dest: Dest } = {
            from: { from: "tableau", col, idx },
            dest: { type: "tableau", col: d },
          };
          // 並びを動かして裏向きカードがめくれるなら最優先
          if (idx > 0 && !c[idx - 1].faceUp) return mv;
          if (!fallback) fallback = mv;
        }
      }
    }
    if (fallback) return fallback;
    for (let si = 0; si < 4; si++) {
      const pile = game.foundations[si];
      const top = pile[pile.length - 1];
      if (!top) continue;
      for (let col = 0; col < 7; col++) {
        const target = game.tableau[col];
        if (canTableau(top, target[target.length - 1])) {
          return { from: { from: "foundation", suit: SUITS[si] }, dest: { type: "tableau", col } };
        }
      }
    }
    return null;
  };

  /** ヒントを表示する (動かせるカードと置き場所を光らせる)。 */
  const showHint = () => {
    if (phase === "won") return;
    const mv = findHintMove();
    if (!mv) {
      // 動かせるカードがないとき、山札をめくれるなら山札を光らせる
      // (Google ソリティアのヒントと同じ)。めくれもしないなら詰み。
      const canDrawMore =
        game.stock.length > 0 ||
        (game.waste.length > 0 && (drawCount === 1 || (redealsLeft ?? 0) > 0));
      if (canDrawMore) {
        setHintStock(true);
        setNotice("動かせるカードがありません。山札をめくってみてください");
      } else {
        setHintStock(false);
        setNotice("動かせるカードがもうありません。新しいゲームを始めてください");
      }
      return;
    }
    setHintStock(false);
    setHint(mv);
    setSel(mv.from);
    const card = selectedCards(mv.from)?.[0];
    const destLabel =
      mv.dest.type === "foundation" ? `${SUIT_LABEL[mv.dest.suit]}の組札` : `場の ${mv.dest.col + 1} 列目`;
    setNotice(
      card
        ? `${RANK_LABEL[card.rank]}${SUIT_SYMBOL[card.suit]} → ${destLabel} に置けます`
        : "置ける場所が光っています",
    );
  };

  /** 安全なカードをまとめて組札へ送る (1 手分の履歴として記録)。 */
  const collectAll = () => {
    if (phase === "won") return;
    const next = cloneGame(game);
    let moved = 0;
    let delta = 0;
    let flips = 0;
    const movedIds: number[] = [];
    const flippedIds: number[] = [];
    for (;;) {
      let didMove = false;
      const waste = next.waste[next.waste.length - 1];
      if (waste && isSafeToCollect(waste, next.foundations)) {
        next.waste.pop();
        next.foundations[suitIndex(waste.suit)].push(waste);
        delta += 10;
        moved++;
        movedIds.push(waste.id);
        didMove = true;
      }
      if (!didMove) {
        for (let col = 0; col < 7; col++) {
          const c = next.tableau[col];
          const top = c[c.length - 1];
          if (top?.faceUp && isSafeToCollect(top, next.foundations)) {
            c.pop();
            next.foundations[suitIndex(top.suit)].push(top);
            delta += 10;
            moved++;
            movedIds.push(top.id);
            didMove = true;
            const newTop = c[c.length - 1];
            if (newTop && !newTop.faceUp) {
              newTop.faceUp = true;
              flips++;
              flippedIds.push(newTop.id);
              delta += 5;
            }
            break;
          }
        }
      }
      if (!didMove) break;
    }
    if (moved === 0) {
      setNotice("今は安全に組札へ送れるカードがありません");
      return;
    }
    pushHistory();
    setGame(next);
    setLastMove({ ids: movedIds, at: Date.now() });
    if (flippedIds.length > 0) setFlipped({ ids: flippedIds, at: Date.now() });
    setScore((s) => Math.max(0, s + delta));
    setMoves((m) => m + moved);
    setSel(null);
    setHint(null);
    setHintStock(false);
    ensureStarted();
    playSfx("foundation");
    setNotice(
      `${moved} 枚を組札へ送りました${flips > 0 ? ` (カードを ${flips} 枚めくりました)` : ""}`,
    );
    if (next.foundations.every((f) => f.length === 13)) onWin();
  };

  // ---- クリック操作 ----
  const onTableauCardClick = (col: number, idx: number) => {
    if (consumeSuppressClick()) return;
    const card = game.tableau[col][idx];
    if (!card.faceUp) return;
    const isTop = idx === game.tableau[col].length - 1;
    // イージーは一番上のカードのシングルクリックで自動配置 (本家と同じ)。
    // 置けなければ (曖昧・置き場所なし) そのまま選択に進む。
    // ハードは自動配置なし (autoPlace 内で断る)。
    if (isTop && drawCount === 1 && autoPlace({ from: "tableau", col, idx })) return;
    // 一番上のカードをダブルタップ → 組札へ自動送り (スマホ用。PC は dblclick)。
    if (isTop && isDoubleTap(`t:${card.id}`)) {
      autoPlace({ from: "tableau", col, idx });
      return;
    }
    if (sel) {
      if (sel.from === "tableau" && sel.col === col && idx >= sel.idx) {
        setSel(null); // 選択中の並びをもう一度タップ → 選択解除
        return;
      }
      if (doMove(sel, { type: "tableau", col })) return;
    }
    setSel({ from: "tableau", col, idx });
  };

  const onWasteClick = () => {
    if (consumeSuppressClick()) return;
    if (game.waste.length === 0) return;
    const top = game.waste[game.waste.length - 1];
    // イージーは捨て札の一番上のシングルクリックで自動配置 (本家と同じ)。
    // 置けなければそのまま選択に進む。
    if (drawCount === 1 && autoPlace({ from: "waste" })) return;
    if (isDoubleTap(`w:${top.id}`)) {
      autoPlace({ from: "waste" });
      return;
    }
    if (sel?.from === "waste") {
      setSel(null);
      return;
    }
    setSel({ from: "waste" });
  };

  const onFoundationClick = (suit: Suit) => {
    if (consumeSuppressClick()) return;
    const pile = game.foundations[suitIndex(suit)];
    if (sel?.from === "foundation" && sel.suit === suit) {
      setSel(null); // 選択中の組札をもう一度タップ → 選択解除
      return;
    }
    if (sel) {
      if (!doMove(sel, { type: "foundation", suit })) {
        setNotice("組札には置けません");
        playSfx("error");
      }
      return;
    }
    if (pile.length > 0) setSel({ from: "foundation", suit });
  };

  const onEmptyColumnClick = (col: number) => {
    if (consumeSuppressClick()) return;
    if (!sel) return;
    if (!doMove(sel, { type: "tableau", col })) {
      setNotice("空の列には K からしか置けません");
      playSfx("error");
    }
  };

  // ---- ドラッグ＆ドロップ (デスクトップ) ----
  const dragStart = (s: Selection) => (e: React.DragEvent) => {
    dragSelRef.current = s;
    setSel(s);
    e.dataTransfer.effectAllowed = "move";
    try {
      e.dataTransfer.setData("text/plain", "card");
    } catch {
      /* noop */
    }
  };
  const dragEnd = () => {
    dragSelRef.current = null;
  };

  const canDropOnTableau = (s: Selection, col: number): boolean => {
    const cards = selectedCards(s);
    if (!cards || cards.length === 0) return false;
    if (s.from === "tableau" && s.col === col) return false;
    const target = game.tableau[col];
    return canTableau(cards[0], target[target.length - 1]);
  };
  const canDropOnFoundation = (s: Selection, suit: Suit): boolean => {
    const cards = selectedCards(s);
    if (!cards || cards.length !== 1) return false;
    return cards[0].suit === suit && canFoundation(cards[0], game.foundations[suitIndex(suit)]);
  };

  // ---- タッチドラッグ (ポインタイベント) ----
  /** 座標の下にあるドロップ先 ([data-drop] 属性を持つ要素)。 */
  const dropTargetAt = (x: number, y: number): Dest | null => {
    if (typeof document === "undefined") return null;
    const el = document.elementFromPoint(x, y) as HTMLElement | null;
    const t = el?.closest?.("[data-drop]") as HTMLElement | null;
    if (!t) return null;
    const v = t.dataset.drop ?? "";
    if (v.startsWith("tableau:")) return { type: "tableau", col: Number(v.slice(8)) };
    if (v.startsWith("foundation:"))
      return { type: "foundation", suit: v.slice(11) as Suit };
    return null;
  };

  /** ドラッグ直後の click (互換イベント) を 1 回だけ抑止する。 */
  const consumeSuppressClick = (): boolean => {
    if (!suppressClickRef.current) return false;
    suppressClickRef.current = false;
    return true;
  };

  const pointerDown = (s: Selection) => (e: React.PointerEvent) => {
    if (e.pointerType !== "touch") return; // マウスは HTML5 DnD のまま
    const cards = selectedCards(s);
    if (!cards || cards.length === 0) return;
    dragInfoRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      sel: s,
      active: false,
    };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* noop */
    }
  };

  const pointerMove = (e: React.PointerEvent) => {
    const info = dragInfoRef.current;
    if (!info || info.pointerId !== e.pointerId) return;
    if (!info.active) {
      if (Math.hypot(e.clientX - info.startX, e.clientY - info.startY) < 10) return;
      info.active = true;
      suppressClickRef.current = true;
      const cards = selectedCards(info.sel) ?? [];
      setSel(info.sel);
      setHint(null);
      setHintStock(false);
      setDrag({ sel: info.sel, cards, x: e.clientX, y: e.clientY, over: null });
      return;
    }
    const over = dropTargetAt(e.clientX, e.clientY);
    setDrag((d) => (d ? { ...d, x: e.clientX, y: e.clientY, over } : d));
  };

  const pointerUp = (e: React.PointerEvent) => {
    const info = dragInfoRef.current;
    if (!info || info.pointerId !== e.pointerId) return;
    dragInfoRef.current = null;
    if (!info.active) return; // タップは onClick に任せる
    const over = dropTargetAt(e.clientX, e.clientY);
    setDrag(null);
    if (over) {
      if (!doMove(info.sel, over)) {
        setNotice("そこには置けません");
        playSfx("error");
      }
    }
    setSel(null);
    // ドラッグ終了直後の互換 click を抑止する。解除はドラッグ開始から
    // 400ms の固定タイマーではなく、ここ (pointerUp) から 120ms 後にする。
    // 開始から 400ms で切れると、長いドラッグのあと置いた先のカードが
    // 選択ハイライトされてしまう (196T P2-13)。
    suppressClickRef.current = true;
    if (suppressTimerRef.current != null) window.clearTimeout(suppressTimerRef.current);
    suppressTimerRef.current = window.setTimeout(() => {
      suppressClickRef.current = false;
      suppressTimerRef.current = null;
    }, 120);
  };

  /** ポインタがキャンセルされた (割り込み等) ときもドラッグを破棄する。 */
  const pointerCancel = (e: React.PointerEvent) => {
    const info = dragInfoRef.current;
    if (!info || info.pointerId !== e.pointerId) return;
    dragInfoRef.current = null;
    if (!info.active) return;
    setDrag(null);
    setSel(null);
    suppressClickRef.current = false;
  };

  /** ダブルタップ (350ms 以内の同じカード 2 回) なら true。 */
  const isDoubleTap = (key: string): boolean => {
    const now = Date.now();
    const last = lastTapRef.current;
    lastTapRef.current = { key, at: now };
    return !!last && last.key === key && now - last.at < 350;
  };

  // ---- 選択中の合法な置き場所 (ヒント表示用) ----
  const selCards = selectedCards(sel);
  const selTop = selCards?.[0] ?? null;
  const hintTableau = game.tableau.map((col, i) => {
    if (!selTop || !selCards) return false;
    if (sel?.from === "tableau" && sel.col === i) return false;
    return canTableau(selTop, col[col.length - 1]);
  });
  const hintFoundation = SUITS.map((s) => {
    if (!selTop || !selCards || selCards.length !== 1) return false;
    return selTop.suit === s && canFoundation(selTop, game.foundations[suitIndex(s)]);
  });

  // ヒントの目的地 (選択がヒントの元カードと一致しているときだけ強調する)。
  const hintActive = hint != null && sameSelection(hint.from, sel);
  const hintDest = hintActive ? hint.dest : null;
  const isHintDestTableau = (col: number) =>
    hintDest?.type === "tableau" && hintDest.col === col;
  const isHintDestFoundation = (suit: Suit) =>
    hintDest?.type === "foundation" && hintDest.suit === suit;

  const wasteTop = game.waste[game.waste.length - 1];

  // ドラッグ中に指の下にある置き場所 (合法なものだけ光らせる)。
  const dragOver = drag?.over ?? null;
  const dragOverLegal =
    drag && dragOver
      ? dragOver.type === "tableau"
        ? canDropOnTableau(drag.sel, dragOver.col)
        : canDropOnFoundation(drag.sel, dragOver.suit)
      : false;
  const isDragOverTableau = (col: number) =>
    dragOverLegal && dragOver?.type === "tableau" && dragOver.col === col;
  const isDragOverFoundation = (suit: Suit) =>
    dragOverLegal && dragOver?.type === "foundation" && dragOver.suit === suit;
  // ドラッグ中のカード (元の場所を薄くする)。
  const isDraggedTableauCard = (col: number, idx: number): boolean =>
    drag?.sel.from === "tableau" && drag.sel.col === col && idx >= drag.sel.idx;
  const isDraggedWaste = (): boolean => drag?.sel.from === "waste";
  const isDraggedFoundation = (suit: Suit): boolean =>
    drag?.sel.from === "foundation" && drag.sel.suit === suit;
  const justMoved = (id: number): boolean =>
    lastMove != null && lastMove.ids.includes(id);
  const justFlipped = (id: number): boolean =>
    flipped != null && flipped.ids.includes(id);
  const justDrew = (id: number): boolean => drew != null && drew.ids.includes(id);

  // 勝利演出: トランプが舞い落ちる (本家のクリア時のカードの舞い)。
  // ミニカード 30 枚 + 絵文字 10 個が回転しながら落ち続ける。
  const confetti = useMemo(() => {
    if (phase !== "won") return [];
    const ranks = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];
    const suits: { s: string; red: boolean }[] = [
      { s: "♠", red: false },
      { s: "♥", red: true },
      { s: "♦", red: true },
      { s: "♣", red: false },
    ];
    const emojis = ["🎉", "✨", "⭐", "🎊"];
    return Array.from({ length: 40 }, (_, i) => {
      const isCard = i < 30;
      const suit = suits[Math.floor(Math.random() * 4)];
      return {
        id: i,
        left: Math.random() * 100,
        delay: Math.random() * 2.5,
        dur: 2.5 + Math.random() * 2.5,
        size: 14 + Math.random() * 16,
        isCard,
        rank: ranks[Math.floor(Math.random() * 13)],
        suit: suit.s,
        red: suit.red,
        ch: emojis[i % emojis.length],
      };
    });
  }, [phase]);

  return (
    <div
      ref={boardRef}
      className="mx-auto max-w-3xl rounded-2xl p-2 sm:p-4 text-white shadow-lg"
      style={{
        // フェルトは少し深めの緑に (上部の明るいエメラルドがきつかったため)。
        background:
          "radial-gradient(120% 90% at 50% 0%, #0b7a5e 0%, #065f46 45%, #043d2e 100%)",
      }}
    >
      <style>{`@keyframes sol-fall { from { transform: translateY(-5vh) rotate(0deg); } to { transform: translateY(110vh) rotate(720deg); } } @keyframes sol-arrive { 0% { transform: translateY(-10px) scale(1.05); opacity: .65; } 100% { transform: translateY(0) scale(1); opacity: 1; } } .sol-arrive { animation: sol-arrive .28s ease-out; } @keyframes sol-flip { 0% { transform: perspective(420px) rotateY(88deg); } 100% { transform: perspective(420px) rotateY(0deg); } } .sol-flip { animation: sol-flip .3s ease-out; } @keyframes sol-draw { 0% { transform: translateX(-48px) rotate(-4deg); opacity: .4; } 100% { transform: translateX(0) rotate(0deg); opacity: 1; } } .sol-draw { animation: sol-draw .25s ease-out; } @keyframes sol-dest-pulse { 0%, 100% { box-shadow: 0 0 0 0 rgba(252,211,77,.55); } 50% { box-shadow: 0 0 0 7px rgba(252,211,77,0); } } .sol-dest { animation: sol-dest-pulse 1.2s ease-out infinite; } .sol-col-card { transition: margin-top .18s ease; }`}</style>

      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-lg sm:text-xl font-black">🃏 ソリティア</h2>
        <span className="text-xs text-white/70">クロンダイク</span>
        <div className="ml-auto flex gap-2">
          <button
            type="button"
            onClick={toggleSound}
            aria-label={soundOn ? "サウンドをオフにする" : "サウンドをオンにする"}
            title={soundOn ? "サウンド OFF" : "サウンド ON"}
            className="rounded-lg bg-white/10 px-3 py-1.5 text-xs sm:text-sm font-bold hover:bg-white/20"
          >
            {soundOn ? "🔊 サウンド" : "🔇 サウンド"}
          </button>
          <button
            type="button"
            onClick={toggleFullscreen}
            aria-label={isFullscreen ? "フルスクリーンを終了する" : "フルスクリーンにする"}
            title={isFullscreen ? "フルスクリーン終了" : "フルスクリーン"}
            className="rounded-lg bg-white/10 px-3 py-1.5 text-xs sm:text-sm font-bold hover:bg-white/20"
          >
            {isFullscreen ? "⛶ 全画面終了" : "⛶ 全画面"}
          </button>
          <button
            type="button"
            onClick={showHint}
            disabled={phase === "won"}
            className="rounded-lg bg-white/10 px-3 py-1.5 text-xs sm:text-sm font-bold hover:bg-white/20 disabled:opacity-40"
          >
            💡 ヒント
          </button>
          <button
            type="button"
            onClick={collectAll}
            disabled={phase === "won"}
            className="rounded-lg bg-white/10 px-3 py-1.5 text-xs sm:text-sm font-bold hover:bg-white/20 disabled:opacity-40"
          >
            🃏 組札へまとめる
          </button>
          <button
            type="button"
            onClick={undo}
            disabled={history.length === 0 || phase === "won"}
            className="rounded-lg bg-white/10 px-3 py-1.5 text-xs sm:text-sm font-bold hover:bg-white/20 disabled:opacity-40"
          >
            ↩ 元に戻す
          </button>
          <button
            type="button"
            onClick={() => newGame(drawCount)}
            className="rounded-lg bg-white px-3 py-1.5 text-xs sm:text-sm font-bold text-emerald-900 hover:bg-emerald-100"
          >
            新しいゲーム
          </button>
        </div>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <span>
          スコア <b className="text-amber-200">{score}</b>
        </span>
        <span>
          手数 <b>{moves}</b>
        </span>
        <span>
          タイム <b>{fmtTime(seconds)}</b>
        </span>
        <span>
          ベスト <b>{bestSec != null ? fmtTime(bestSec) : "—"}</b>
        </span>
        <span className="whitespace-nowrap">
          勝率{" "}
          <b>
            {hubSolitaire.played > 0
              ? `${Math.round((hubSolitaire.wins / hubSolitaire.played) * 100)}%`
              : "—"}
          </b>{" "}
          <span className="text-xs text-white/60">
            ({hubSolitaire.wins}勝/{hubSolitaire.played}戦)
          </span>
        </span>
        <span className="ml-auto flex items-center gap-1">
          <button
            type="button"
            onClick={() => drawCount !== 1 && newGame(1)}
            className={`rounded-lg px-2.5 py-1 text-xs font-bold ${
              drawCount === 1 ? "bg-white text-emerald-900" : "bg-white/10 hover:bg-white/20"
            }`}
          >
            イージー
            <span className="ml-1 text-[10px] font-normal opacity-70">1枚引き</span>
          </button>
          <button
            type="button"
            onClick={() => drawCount !== 3 && newGame(3)}
            className={`rounded-lg px-2.5 py-1 text-xs font-bold ${
              drawCount === 3 ? "bg-white text-emerald-900" : "bg-white/10 hover:bg-white/20"
            }`}
          >
            ハード
            <span className="ml-1 text-[10px] font-normal opacity-70">3枚引き</span>
          </button>
        </span>
      </div>
      <p className="mt-1 text-[11px] leading-relaxed text-white/60">
        スコア: 山札→場 +5 / 山札→組札 +10 / 場→組札 +10 / めくる +5 / 組札→場
        −15 / 配り直し −100 (イージー)・−20 (ハード)。ハードは配り直し 2 回まで
        (イージーは無制限)。引き方を切り替えると新しいゲームになります。
        途中でやめても戦績には数えません。
      </p>
      <p className="mt-1 min-h-[16px] text-xs text-amber-200">{notice}</p>

      {/* 山札・捨て札・組札 */}
      <div className="mt-1 grid grid-cols-7 gap-1 sm:gap-2">
        <div className="relative">
          {game.stock.length > 0 ? (
            <button
              type="button"
              onClick={draw}
              aria-label="山札をめくる"
              className={`relative block w-full aspect-[5/7] rounded-md sm:rounded-lg border border-red-300/60 bg-gradient-to-br from-red-700 via-red-800 to-red-900 shadow-md hover:brightness-110${
                hintStock ? " ring-2 ring-amber-300 sol-dest" : ""
              }`}
            >
              <span className="text-white/25 text-lg sm:text-2xl font-black">♠</span>
              <span className="absolute bottom-1 right-1 rounded bg-black/50 px-1 text-[10px] font-bold">
                {game.stock.length}
              </span>
            </button>
          ) : (
            <button
              type="button"
              onClick={draw}
              disabled={game.waste.length === 0 || (drawCount === 3 && (redealsLeft ?? 0) <= 0)}
              className={`flex w-full aspect-[5/7] flex-col items-center justify-center rounded-md sm:rounded-lg border-2 border-dashed border-white/40 text-white/70 hover:bg-white/5 disabled:opacity-40${
                hintStock ? " ring-2 ring-amber-300 sol-dest" : ""
              }`}
            >
              <span className="text-lg leading-none">↻</span>
              <span className="mt-1 px-0.5 text-center text-[10px] leading-tight">
                {drawCount === 3 ? `配り直し残り ${redealsLeft ?? 0} 回` : "配り直す"}
              </span>
            </button>
          )}
        </div>

        <div className="relative">
          {wasteTop ? (
            // 捨て札は扇形に並べる (一番上だけ操作できる)。
            // イージー (1 枚引き) は 1 枚表示、ハード (3 枚引き) は直近 3 枚表示 (本家と同じ)。
            <div className="relative w-full aspect-[5/7]">
              {game.waste.slice(-(drawCount === 1 ? 1 : 3)).map((card, i, arr) => {
                const isTop = i === arr.length - 1;
                return (
                  <div
                    key={card.id}
                    className="absolute inset-y-0"
                    style={{ left: i * 12, right: -i * 12, zIndex: i + 1 }}
                  >
                    <CardView
                      card={card}
                      selected={isTop && sel?.from === "waste"}
                      dimmed={!isTop || (isTop && isDraggedWaste())}
                      justMoved={justMoved(card.id)}
                      justDrew={isTop && justDrew(card.id)}
                      onClick={isTop ? onWasteClick : undefined}
                      onDoubleClick={isTop ? () => autoPlace({ from: "waste" }) : undefined}
                      onDragStart={isTop ? dragStart({ from: "waste" }) : undefined}
                      onDragEnd={isTop ? dragEnd : undefined}
                      onPointerDown={isTop ? pointerDown({ from: "waste" }) : undefined}
                      onPointerMove={isTop ? pointerMove : undefined}
                      onPointerUp={isTop ? pointerUp : undefined}
                      onPointerCancel={isTop ? pointerCancel : undefined}
                    />
                  </div>
                );
              })}
              {game.waste.length > (drawCount === 1 ? 1 : 3) && (
                <span className="absolute -bottom-1 -right-1 z-10 rounded-full bg-black/60 px-1.5 text-[10px] font-bold">
                  ×{game.waste.length - (drawCount === 1 ? 1 : 3)}
                </span>
              )}
            </div>
          ) : (
            <div className="w-full aspect-[5/7] rounded-md sm:rounded-lg border-2 border-dashed border-white/25" />
          )}
        </div>

        <div />

        {SUITS.map((suit, si) => {
          const pile = game.foundations[si];
          const top = pile[pile.length - 1];
          return (
            <div
              key={suit}
              data-drop={`foundation:${suit}`}
              className={`relative ${
                isHintDestFoundation(suit) || isDragOverFoundation(suit) || hintFoundation[si]
                  ? "rounded-lg ring-2 ring-amber-300 sol-dest"
                  : ""
              }`}
              onDragOver={(e) => {
                const s = dragSelRef.current;
                if (s && canDropOnFoundation(s, suit)) e.preventDefault();
              }}
              onDrop={(e) => {
                e.preventDefault();
                const s = dragSelRef.current;
                dragSelRef.current = null;
                if (s) doMove(s, { type: "foundation", suit });
              }}
            >
              {top ? (
                <CardView
                  card={top}
                  selected={sel?.from === "foundation" && sel.suit === suit}
                  dimmed={isDraggedFoundation(suit)}
                  justMoved={justMoved(top.id)}
                  onClick={() => onFoundationClick(suit)}
                  onDragStart={dragStart({ from: "foundation", suit })}
                  onDragEnd={dragEnd}
                  onPointerDown={pointerDown({ from: "foundation", suit })}
                  onPointerMove={pointerMove}
                  onPointerUp={pointerUp}
                  onPointerCancel={pointerCancel}
                />
              ) : (
                <button
                  type="button"
                  onClick={() => onFoundationClick(suit)}
                  aria-label={`${SUIT_LABEL[suit]}の組札`}
                  className={`flex w-full aspect-[5/7] items-center justify-center rounded-md sm:rounded-lg border-2 border-dashed text-xl sm:text-2xl ${
                    hintFoundation[si]
                      ? "border-amber-300 bg-amber-300/15 text-amber-200"
                      : "border-white/25 text-white/30"
                  }`}
                >
                  {SUIT_SYMBOL[suit]}
                </button>
              )}
            </div>
          );
        })}
      </div>

      {/* 場 (7 列) */}
      <div ref={tableauRef} className="mt-2 grid grid-cols-7 gap-1 sm:gap-2 sm:mt-3">
        {game.tableau.map((col, ci) => (
          <div
            key={ci}
            data-drop={`tableau:${ci}`}
            className={
              isHintDestTableau(ci) || isDragOverTableau(ci) || hintTableau[ci]
                ? "rounded-lg ring-2 ring-amber-300 sol-dest"
                : undefined
            }
            onDragOver={(e) => {
              const s = dragSelRef.current;
              if (s && canDropOnTableau(s, ci)) e.preventDefault();
            }}
            onDrop={(e) => {
              e.preventDefault();
              const s = dragSelRef.current;
              dragSelRef.current = null;
              if (s) doMove(s, { type: "tableau", col: ci });
            }}
          >
            {col.length === 0 ? (
              <button
                type="button"
                onClick={() => onEmptyColumnClick(ci)}
                aria-label={`空の列 ${ci + 1}`}
                className={`flex w-full aspect-[5/7] items-center justify-center rounded-md sm:rounded-lg border-2 border-dashed text-lg sm:text-xl font-black ${
                  hintTableau[ci]
                    ? "border-amber-300 bg-amber-300/15 text-amber-200"
                    : "border-white/25 text-white/30"
                }`}
              >
                K
              </button>
            ) : (
              // 列の重なりは動的: カード幅から高さを出し、列が画面に収まるよう
              // step を縮める (長い列ほど深く重なる)。裏向きは端だけ、表向きは
              // ランク＋マークの角だけ見せる。
              (() => {
                const cardH = layout.cardW * 1.4;
                const steps = columnSteps(
                  col.length,
                  col.filter((c) => !c.faceUp).length,
                  cardH,
                  layout.availH,
                  layout.desktop,
                );
                return col.map((card, idx) => {
                  const inSelection =
                    sel?.from === "tableau" && sel.col === ci && idx >= sel.idx;
                  const step =
                    idx === 0
                      ? 0
                      : col[idx - 1].faceUp
                        ? steps.up
                        : steps.down;
                  const isTop = idx === col.length - 1;
                  return (
                    <CardView
                      key={`${card.id}:${justMoved(card.id) ? lastMove?.at : 0}`}
                      card={card}
                      selected={inSelection}
                      dimmed={isDraggedTableauCard(ci, idx)}
                      justMoved={justMoved(card.id)}
                      justFlipped={justFlipped(card.id)}
                      className="sol-col-card"
                      style={idx === 0 ? undefined : { marginTop: -(cardH - step) }}
                      onClick={() => onTableauCardClick(ci, idx)}
                      onDoubleClick={
                        isTop
                          ? () => autoPlace({ from: "tableau", col: ci, idx })
                          : undefined
                      }
                      onDragStart={
                        card.faceUp ? dragStart({ from: "tableau", col: ci, idx }) : undefined
                      }
                      onDragEnd={card.faceUp ? dragEnd : undefined}
                      onPointerDown={
                        card.faceUp ? pointerDown({ from: "tableau", col: ci, idx }) : undefined
                      }
                      onPointerMove={card.faceUp ? pointerMove : undefined}
                      onPointerUp={card.faceUp ? pointerUp : undefined}
                      onPointerCancel={card.faceUp ? pointerCancel : undefined}
                    />
                  );
                });
              })()
            )}
          </div>
        ))}
      </div>

      <p className="mt-3 text-[11px] leading-relaxed text-white/60">
        遊び方: イージーではカードをシングルクリックすると自動で置かれます
        (組札優先・曖昧なときは置かない)。ハードはドラッグのみで自動配置はありません。
        山札をめくった直後の自動配置もイージーのみです。
        カードをタップして選び、置きたい場所をタップすることもできます。選ぶと置ける場所が金色に光ります。
        スマホではカードを指でドラッグして動かせます。PC はドラッグ＆ドロップもできます。
        場は赤黒交互に降順、組札は同じマークで A→K、空の列には K から置けます。
        「ヒント」で次の一手を探せます。「組札へまとめる」で安全なカードを一気に送れます。
        捨て札はイージー 1 枚・ハード直近 3 枚が扇形に並びます。
      </p>

      {/* タッチドラッグ中のゴースト (transform で追従し、少し傾けて持ち上げ表示) */}
      {drag && (
        <div
          className="pointer-events-none fixed left-0 top-0 z-[60] will-change-transform"
          style={{ transform: `translate(${drag.x}px, ${drag.y}px)` }}
        >
          <div className="w-16 -translate-x-8 -translate-y-[22px] rotate-2 scale-[1.04] opacity-95 drop-shadow-xl">
            {drag.cards.map((c, i) => (
              <div key={c.id} style={{ marginTop: i === 0 ? 0 : -36 }}>
                <CardView card={c} />
              </div>
            ))}
          </div>
        </div>
      )}

      {phase === "won" && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="pointer-events-none fixed inset-0 overflow-hidden" aria-hidden>
            {confetti.map((p) => (
              <span
                key={p.id}
                style={{
                  left: `${p.left}%`,
                  animation: `sol-fall ${p.dur}s linear ${p.delay}s infinite`,
                }}
                className="absolute -top-10"
              >
                {p.isCard ? (
                  <span
                    className={`flex flex-col items-center justify-center rounded border border-slate-300 bg-white font-black leading-none shadow-md ${
                      p.red ? "text-red-600" : "text-slate-800"
                    }`}
                    style={{ width: p.size + 14, height: (p.size + 14) * 1.4, fontSize: p.size * 0.62 }}
                  >
                    <span>{p.rank}</span>
                    <span style={{ fontSize: p.size * 0.55 }}>{p.suit}</span>
                  </span>
                ) : (
                  <span style={{ fontSize: p.size }}>{p.ch}</span>
                )}
              </span>
            ))}
          </div>
          <div className="relative w-full max-w-xs rounded-2xl bg-white p-6 text-center text-slate-900 shadow-2xl">
            <div className="text-4xl">🎉</div>
            <h3 className="mt-2 text-xl font-black">ソリティア クリア！</h3>
            {isNewRecord && (
              <p className="mt-2">
                <NewBestBadge>🏆 新記録！</NewBestBadge>
              </p>
            )}
            <p className="mt-2 text-sm text-slate-600">
              タイム {fmtTime(seconds)} ・ スコア <CountUp value={score} /> ・ 手数 {moves}
            </p>
            {bestSec != null && (
              <p className="mt-1 text-xs text-slate-500">ベストタイム {fmtTime(bestSec)}</p>
            )}
            <button
              type="button"
              onClick={() => newGame(drawCount)}
              className="mt-4 w-full rounded-xl bg-emerald-600 px-4 py-2.5 font-bold text-white hover:bg-emerald-500"
            >
              もう一度遊ぶ
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
