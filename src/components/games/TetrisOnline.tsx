// テトリス・オンライン対戦画面 (A班)。
// 通信は B班の src/lib/tetrisNet.ts (TetrisNetClient クラス)。
// 契約: ~/workspace/xcord-impl/tetris-online-contract.md (暫定 v1 + §12 付録)。
// 自分のボードは TetrisGame (versus 埋め込み) のローカルエンジンで即時反映し、
// 相手ボードはサーバー経由のスナップショットだけを描く。
// ガベージは tetris:garbage-incoming の予告を即時にエンジンのキューへ
// 入れ、ライン消去で相殺・消去なし固定直後にせり上がる (本家準拠)。
// 結果の戦績報告はここで行う (TetrisNetClient の handleResult は
// myUserId 未設定のため動かない。A班は opponentId 比較で勝敗を決める)。
"use client";

import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import {
  TetrisNetClient,
  buildTetrisInviteLink,
  getTetrisInviteCodeFromUrl,
  type TetrisMatchResult,
  type TetrisMatchStart,
  type TetrisNetState,
  type TetrisPlayerInfo,
} from "@/lib/tetrisNet";
import { GARBAGE_COLOR, HIDDEN_ROWS, SRS_SHAPES, TETRIS_COLORS } from "@/lib/tetrisEngine";
import type { LockEvent, TetrisSnapshot } from "@/lib/tetrisEngine";
import { reportGameResult, updateScoreRecord } from "@/lib/gameStats";
import TetrisGame, { type TetrisVersusHooks } from "./TetrisGame";
import {
  TETRIS_PROVISIONAL_GAMES,
  TETRIS_RATING_DEFAULT,
  tetrisExpectedWin,
  tetrisNextRank,
  tetrisUpsetBonusPreview,
  tetrisRankOf,
  type TetrisRatingDelta,
  type TetrisRatingInfo,
} from "@/lib/tetrisRank";
import { ratingBreakdownText } from "@/lib/ratingFun";
import {
  ONLINE_RESULT_FALLBACK_MS,
  clearReportFromLock,
  countdownNumber,
  initialOnlineState,
  netStateFromSnapshot,
  onlineReducer,
} from "./tetrisOnlineState";

const OPP_CELL = 12;
const OPP_W = 10 * OPP_CELL; // 120
const OPP_H = 20 * OPP_CELL; // 240

type TetrisRankTopEntry = {
  rank: number;
  userId: string;
  displayName: string;
  avatarUrl: string | null;
  rating: number;
  wins: number;
  losses: number;
  streak: number;
  isGuest?: boolean;
  isMe: boolean;
};

/** ランクチップ (色帯＋ランク名＋戦闘力)。 */
function RankChip({ rating, small }: { rating: number; small?: boolean }) {
  const band = tetrisRankOf(rating);
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full font-black text-slate-950 ${small ? "px-2 py-0.5 text-[11px]" : "px-3 py-1 text-xs"}`}
      style={{ background: band.gradient }}
    >
      <span aria-hidden>{band.icon}</span>
      {band.name}
      <span className="tabular-nums">{rating.toLocaleString()}</span>
    </span>
  );
}

/** ゲスト表示バッジ (相手が独立サイトのゲストのとき)。 */
function GuestBadge() {
  return (
    <span className="rounded-full bg-white/10 px-2 py-0.5 text-[11px] font-black text-white/70">
      ゲスト
    </span>
  );
}

/** 自分の戦闘力カード (メニュー上部)。 */
function MyRankCard({ me, myRank }: { me: TetrisRatingInfo; myRank: number | null }) {
  const band = tetrisRankOf(me.rating);
  const next = tetrisNextRank(me.rating);
  const games = me.wins + me.losses;
  const winRate = games > 0 ? Math.round((me.wins / games) * 100) : null;
  return (
    <div className="w-full max-w-[420px] rounded-2xl border border-white/10 bg-white/5 p-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <div className="text-[11px] font-bold text-white/60">戦闘力{myRank ? ` ・ ${myRank}位` : ""}</div>
          <div className="text-4xl font-black tabular-nums" style={{ color: band.color }}>
            {me.rating.toLocaleString()}
          </div>
        </div>
        <div className="text-right">
          <RankChip rating={me.rating} />
          <div className="mt-1 text-xs font-bold text-white/70">{band.title}</div>
          {games < TETRIS_PROVISIONAL_GAMES && (
            <div className="mt-0.5 text-[11px] font-bold text-amber-300">
              認定戦 {games}/{TETRIS_PROVISIONAL_GAMES}
            </div>
          )}
        </div>
      </div>
      {next && (
        <div className="mt-3">
          <div className="h-2 overflow-hidden rounded-full bg-white/10">
            <div
              className="h-full rounded-full transition-all"
              style={{ width: `${Math.round(next.progress * 100)}%`, background: next.band.gradient }}
            />
          </div>
          <div className="mt-1 text-right text-[11px] font-bold text-white/60">
            {next.band.name}まであと{next.remain}
          </div>
        </div>
      )}
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs font-bold text-white/75">
        <span className="tabular-nums">{me.wins}勝 {me.losses}敗{winRate !== null ? ` (${winRate}%)` : ""}</span>
        {me.streak >= 2 && <span className="text-orange-300">🔥{me.streak}連勝中</span>}
        <span className="tabular-nums">最高 {me.peak.toLocaleString()}</span>
        {me.bestStreak >= 2 && <span>最長{me.bestStreak}連勝</span>}
      </div>
    </div>
  );
}

/** 戦闘力ランキング (上位)。 */
function RankRanking({ top }: { top: TetrisRankTopEntry[] }) {
  if (top.length === 0) return null;
  return (
    <div className="w-full max-w-[420px] rounded-2xl border border-white/10 bg-white/5 p-3">
      <div className="mb-2 text-xs font-black text-white/70">🏆 戦闘力ランキング</div>
      <ol className="flex flex-col gap-1">
        {top.slice(0, 10).map((e) => {
          const band = tetrisRankOf(e.rating);
          return (
            <li
              key={e.userId}
              className={`flex items-center gap-2 rounded-lg px-2 py-1 text-sm ${e.isMe ? "bg-cyan-500/20 font-black" : ""}`}
            >
              <span className="w-6 shrink-0 text-center font-black tabular-nums text-white/70">
                {e.rank === 1 ? "👑" : e.rank}
              </span>
              {e.avatarUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={e.avatarUrl} alt="" className="h-6 w-6 shrink-0 rounded-full object-cover" />
              ) : (
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-white/10 text-[11px] font-black">
                  {e.displayName.slice(0, 1)}
                </span>
              )}
              <span className="min-w-0 flex-1 truncate font-bold">{e.displayName}</span>
              {e.isGuest && (
                <span className="shrink-0 rounded-full bg-white/10 px-1.5 py-0.5 text-[10px] font-black text-white/70">ゲスト</span>
              )}
              {e.streak >= 3 && <span className="shrink-0 text-xs text-orange-300">🔥{e.streak}</span>}
              <span className="shrink-0 text-xs font-black" style={{ color: band.color }}>{band.name}</span>
              <span className="w-14 shrink-0 text-right font-black tabular-nums">{e.rating.toLocaleString()}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** 相手ボード (サーバー経由のスナップショットのみ描く)。 */
function OpponentBoard({ state }: { state: TetrisNetState | null }) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    ctx.clearRect(0, 0, OPP_W, OPP_H);
    ctx.fillStyle = "#0b1220";
    ctx.fillRect(0, 0, OPP_W, OPP_H);
    if (!state) return;
    for (let r = 0; r < 20; r++) {
      const line = state.board[r];
      if (!line) continue;
      for (let x = 0; x < 10; x++) {
        const ch = line[x];
        if (!ch || ch === ".") continue;
        const color =
          ch === "G"
            ? GARBAGE_COLOR
            : TETRIS_COLORS[ch as keyof typeof TETRIS_COLORS];
        if (!color) continue;
        ctx.fillStyle = color;
        ctx.fillRect(x * OPP_CELL + 1, r * OPP_CELL + 1, OPP_CELL - 2, OPP_CELL - 2);
        ctx.fillStyle = "rgba(255,255,255,0.28)";
        ctx.fillRect(x * OPP_CELL + 1, r * OPP_CELL + 1, OPP_CELL - 2, 3);
      }
    }
    // 落下中のピース。board は固定ブロックのみのため、これを描かないと
    // 相手ボードはピースが固定されるまで何も見えず止まって見える。
    // active の x/y は board 座標系 (上 HIDDEN_ROWS 行は隠し行) のため、
    // 自分の盤面 (TetrisGame drawPiece) と同じく HIDDEN_ROWS を引く。
    const active = state.active ?? null;
    if (active) {
      const kind = active.kind as keyof typeof TETRIS_COLORS;
      const color = TETRIS_COLORS[kind];
      const shapes = SRS_SHAPES[kind];
      const cells = shapes?.[active.rot] ?? shapes?.[0] ?? [];
      if (color) {
        for (const [cx, cy] of cells) {
          const bx = active.x + cx;
          const vy = active.y + cy - HIDDEN_ROWS;
          if (bx < 0 || bx >= 10 || vy < 0 || vy >= 20) continue;
          ctx.fillStyle = color;
          ctx.fillRect(bx * OPP_CELL + 1, vy * OPP_CELL + 1, OPP_CELL - 2, OPP_CELL - 2);
          ctx.fillStyle = "rgba(255,255,255,0.28)";
          ctx.fillRect(bx * OPP_CELL + 1, vy * OPP_CELL + 1, OPP_CELL - 2, 3);
        }
      }
    }
  }, [state]);
  return (
    <canvas
      ref={ref}
      width={OPP_W}
      height={OPP_H}
      className="block rounded-xl border border-white/10"
      aria-label="相手の盤面"
    />
  );
}

/** ガベージ予告インジケーター (本家準拠)。受け予定行数を枠で表示し、
 *  せり上がりが近いほど灰→黄→赤に変わる。消去で相殺すると減る。 */
function GarbageIndicator({
  incoming,
  nextAt,
}: {
  incoming: number;
  nextAt: number | null;
}) {
  const [, setNowTick] = useState(0);
  useEffect(() => {
    if (incoming <= 0) return;
    const id = setInterval(() => setNowTick((t) => t + 1), 100);
    return () => clearInterval(id);
  }, [incoming]);
  if (incoming <= 0) {
    return (
      <div className="flex items-center justify-center gap-2 text-xs font-bold text-white/50">
        <span>ガベージ</span>
        <span className="tabular-nums">0</span>
      </div>
    );
  }
  const remainMs = nextAt === null ? 0 : nextAt - Date.now();
  const cellClass =
    remainMs > 400
      ? "border-slate-400/70 bg-slate-400/25"
      : remainMs > 150
        ? "border-yellow-300/80 bg-yellow-400/30"
        : "border-red-400/80 bg-red-500/40 animate-pulse";
  const labelClass =
    remainMs > 400 ? "text-slate-300" : remainMs > 150 ? "text-yellow-200" : "text-red-300";
  const cells = [];
  for (let i = 0; i < Math.min(incoming, 12); i++) {
    cells.push(
      <span
        key={i}
        className={`inline-block h-3 w-3 rounded-[2px] border ${cellClass}`}
      />,
    );
  }
  return (
    <div className="flex flex-wrap items-center justify-center gap-1.5 text-xs font-bold">
      <span className={labelClass}>ガベージ</span>
      {cells}
      <span className="tabular-nums text-white">×{incoming}</span>
    </div>
  );
}

export default function TetrisOnline({
  initialRoomCode,
  onExit,
}: {
  initialRoomCode?: string | null;
  onExit: () => void;
}) {
  const [state, dispatch] = useReducer(onlineReducer, undefined, initialOnlineState);
  const stateRef = useRef(state);
  stateRef.current = state;

  // B班のネットクライアント (1 画面 1 インスタンス)。
  const netRef = useRef<TetrisNetClient | null>(null);
  if (netRef.current === null) netRef.current = new TetrisNetClient();

  const [joinCode, setJoinCode] = useState("");
  // 戦闘力 (2026-12-14)。me/top は API、delta は tetris:rating で受け取る。
  const [myRating, setMyRating] = useState<TetrisRatingInfo>(TETRIS_RATING_DEFAULT);
  const [myRank, setMyRank] = useState<number | null>(null);
  const [rankTop, setRankTop] = useState<TetrisRankTopEntry[]>([]);
  const [oppInfo, setOppInfo] = useState<TetrisPlayerInfo | null>(null);
  const oppInfoRef = useRef<TetrisPlayerInfo | null>(null);
  oppInfoRef.current = oppInfo;
  const [ranked, setRanked] = useState(false);
  const [ratingDelta, setRatingDelta] = useState<(TetrisRatingDelta & { voidMatch?: boolean; voidReason?: string }) | null>(null);
  const refreshRank = useCallback(async () => {
    try {
      const res = await fetch("/api/games/tetris-rank");
      if (!res.ok) return;
      const data = await res.json();
      if (data?.me) setMyRating(data.me as TetrisRatingInfo);
      setMyRank(typeof data?.myRank === "number" ? data.myRank : null);
      if (Array.isArray(data?.top)) setRankTop(data.top as TetrisRankTopEntry[]);
    } catch { /* 表示だけなので失敗しても対戦は続行 */ }
  }, []);
  useEffect(() => { void refreshRank(); }, [refreshRank]);
  const [copied, setCopied] = useState(false);
  // GO! で TetrisGame のエンジンを seed で開始させる合図 (増えるたびに開始)。
  const [startTick, setStartTick] = useState(0);
  // 受け予定ガベージの累計を TetrisGame へ渡す合図 (差分だけキューへ)。
  const [garbageSignal, setGarbageSignal] = useState<{
    lines: number;
    tick: number;
    at: number;
  } | null>(null);
  const garbageTotalRef = useRef(0);

  const lastScoreRef = useRef(0);
  // KO 申告は 1 試合 1 回 (self / opponent それぞれ)。
  const koSentRef = useRef<{ key: number; self: boolean; opp: boolean }>({
    key: -1,
    self: false,
    opp: false,
  });
  // ready 送信は 1 試合 1 回。
  const readySentRef = useRef<string | null>(null);
  // 結果報告は 1 試合 1 回。
  const reportedRef = useRef<number>(-1);
  // フォールバック用タイマー。
  const fallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoJoinRef = useRef(false);

  const clearFallbackTimer = useCallback(() => {
    if (fallbackTimerRef.current) {
      clearTimeout(fallbackTimerRef.current);
      fallbackTimerRef.current = null;
    }
  }, []);

  const armFallbackTimer = useCallback(
    (fn: () => void) => {
      clearFallbackTimer();
      fallbackTimerRef.current = setTimeout(fn, ONLINE_RESULT_FALLBACK_MS);
    },
    [clearFallbackTimer],
  );

  // ---- ネット購読 (マウント時に 1 回だけ) ----
  useEffect(() => {
    const net = netRef.current as TetrisNetClient;
    const unsubs = [
      net.on("tetris:matched", (info) => {
        setOppInfo(info.opponent);
        setRanked(info.ranked === true);
        setRatingDelta(null);
        dispatch({
          type: "matched",
          matchId: info.matchId,
          code: info.code,
          youAre: info.youAre,
          opponent: info.opponent,
        });
      }),
      net.on("tetris:opponent-joined", (info) => {
        if (info.matchId !== stateRef.current.matchId) return;
        setOppInfo(info.opponent);
        dispatch({ type: "opponentJoined", opponent: info.opponent });
      }),
      net.on("tetris:start", (info: TetrisMatchStart) => {
        if (
          stateRef.current.matchId &&
          info.matchId !== stateRef.current.matchId
        ) {
          return;
        }
        setOppInfo(info.opponent);
        setRanked(info.ranked === true);
        setRatingDelta(null);
        koSentRef.current = { key: stateRef.current.matchKey + 1, self: false, opp: false };
        readySentRef.current = null;
        garbageTotalRef.current = 0;
        setGarbageSignal(null);
        dispatch({
          type: "start",
          seed: info.seed,
          startsAt: info.startsAt,
          youAre: info.youAre,
          opponent: info.opponent,
        });
      }),
      net.on("tetris:opponent-state", (snap: TetrisNetState) => {
        const s = stateRef.current;
        if (s.matchId && snap.matchId !== s.matchId) return;
        dispatch({ type: "opponentState", state: snap });
        // 相手がトップアウト済みなら KO 申告 (1 回だけ)。サーバーの result が
        // 来なければ 3 秒後にローカルで勝ちにする。
        if (
          s.stage === "playing" &&
          snap.alive === false &&
          koSentRef.current.key === s.matchKey &&
          !koSentRef.current.opp
        ) {
          koSentRef.current.opp = true;
          void net.reportKo("opponent-topout");
          armFallbackTimer(() => {
            const cur = stateRef.current;
            if (!cur.result && cur.stage === "playing") {
              dispatch({
                type: "localKoWin",
                myScore: lastScoreRef.current,
                oppScore: cur.opponent?.score ?? 0,
              });
            }
          });
        }
      }),
      net.on("tetris:garbage-incoming", (info) => {
        if (stateRef.current.matchId && info.matchId !== stateRef.current.matchId) return;
        dispatch({ type: "garbageIncoming", amount: info.amount, at: info.at });
        // 予告の時点でエンジンのキューへ入れる (この間に相殺できる)。
        garbageTotalRef.current += info.amount;
        setGarbageSignal({
          lines: garbageTotalRef.current,
          tick: Date.now(),
          at: info.at,
        });
      }),
      net.on("tetris:result", (info: TetrisMatchResult) => {
        if (stateRef.current.matchId && info.matchId !== stateRef.current.matchId) return;
        clearFallbackTimer();
        dispatch({ type: "serverResult", info });
      }),
      net.on("tetris:rating", (info) => {
        if (stateRef.current.matchId && info.matchId !== stateRef.current.matchId) return;
        setRatingDelta(info);
        setMyRating((prev) => ({
          ...prev,
          rating: info.after,
          wins: info.wins,
          losses: info.losses,
          streak: info.streak,
          peak: Math.max(prev.peak, info.after),
        }));
        void refreshRank();
      }),
      net.on("tetris:rematch-request", (info) => {
        if (stateRef.current.matchId && info.matchId !== stateRef.current.matchId) return;
        dispatch({ type: "rematchRequested" });
      }),
      net.on("tetris:rematch-declined", (info) => {
        if (stateRef.current.matchId && info.matchId !== stateRef.current.matchId) return;
        dispatch({ type: "rematchDeclinedByPeer" });
      }),
      net.on("tetris:opponent-left", (info) => {
        if (stateRef.current.matchId && info.matchId !== stateRef.current.matchId) return;
        dispatch({ type: "opponentLeft", reason: info.reason });
        // 試合中ならサーバーの result を待つ。来なければ 3 秒後に勝ちにする。
        const s = stateRef.current;
        if (s.stage === "playing" || s.stage === "countdown") {
          armFallbackTimer(() => dispatch({ type: "opponentLeftTimeout" }));
        }
      }),
      net.on("tetris:opponent-rejoined", (info) => {
        if (stateRef.current.matchId && info.matchId !== stateRef.current.matchId) return;
        clearFallbackTimer();
        dispatch({ type: "opponentRejoined", opponent: info.opponent });
      }),
    ];
    return () => {
      for (const unsub of unsubs) unsub();
    };
  }, [armFallbackTimer, clearFallbackTimer, refreshRank]);

  // アンマウント時に部屋から抜ける・購読を外す・タイマーを止める。
  useEffect(() => {
    const net = netRef.current as TetrisNetClient;
    return () => {
      clearFallbackTimer();
      void net.leave();
      net.dispose();
    };
  }, [clearFallbackTimer]);

  // ---- 招待リンク / DM のコードで自動参加 ----
  useEffect(() => {
    const net = netRef.current as TetrisNetClient;
    const code = (initialRoomCode ?? getTetrisInviteCodeFromUrl() ?? "").trim();
    if (!code || autoJoinRef.current) return;
    autoJoinRef.current = true;
    void (async () => {
      dispatch({ type: "setBusy", busy: true });
      const res = await net.joinRoom(code);
      if (!res.ok || typeof res.matchId !== "string") {
        dispatch({ type: "error", message: "部屋が見つかりませんでした。コードを確認してください。" });
        return;
      }
      dispatch({
        type: "roomJoined",
        matchId: res.matchId,
        code: code.toUpperCase(),
        youAre: res.youAre === 2 ? 2 : 1,
        opponent: (res.opponent as TetrisPlayerInfo | undefined) ?? null,
      });
    })();
  }, [initialRoomCode]);

  // ---- 両者揃ったら自動で ready を送る (1 試合 1 回) ----
  useEffect(() => {
    if (state.stage !== "waiting-room" || !state.matchId || !state.peerName) return;
    if (readySentRef.current === state.matchId) return;
    readySentRef.current = state.matchId;
    void (netRef.current as TetrisNetClient).ready();
  }, [state.stage, state.matchId, state.peerName]);

  // ---- カウントダウン (startsAt から 3・2・1・GO!) ----
  useEffect(() => {
    if (state.stage !== "countdown" || state.startsAt === null) return;
    const tick = () => {
      const n = countdownNumber(state.startsAt as number, Date.now());
      if (n === 0) {
        dispatch({ type: "go" });
        setStartTick((t) => t + 1);
      } else {
        dispatch({ type: "countdown", n });
      }
    };
    tick();
    const id = setInterval(tick, 100);
    return () => clearInterval(id);
  }, [state.stage, state.startsAt]);

  // ---- 結果が出たら 1 回だけ戦績を報告する ----
  useEffect(() => {
    if (!state.result) return;
    if (reportedRef.current === state.matchKey) return;
    reportedRef.current = state.matchKey;
    clearFallbackTimer();
    // opponentId は送らない (2026-12-15): サーバーは相補記録が無いと 400 で
    // 弾くため、先に送った側・相手が送らない場合は永久に記録されなかった。
    // ゲスト相手の試合も勝敗として記録する (2026-12-15)。
    // 戦闘力の増減はサーバー側で確定し、量産対策の倍率も
    // サーバーが掛けるため、ここは通常どおり報告する。
    reportGameResult("tetris", state.result.win ? "win" : "lose");
    if (state.result.myScore > 0) updateScoreRecord("tetris:score", state.result.myScore);
  }, [state.result, state.matchKey, state.opponentId, clearFallbackTimer]);

  // ---- TetrisGame (versus 埋め込み) へのフック ----
  const handleLockEvent = useCallback((ev: LockEvent) => {
    const s = stateRef.current;
    if (!s.matchId || s.stage !== "playing") return;
    void (netRef.current as TetrisNetClient).reportClear(clearReportFromLock(ev));
    lastScoreRef.current = ev.score;
    // 相殺・せり上がりで減った分を予告表示へ反映する。
    if (ev.garbageCancelled > 0 || ev.garbageRisen > 0) {
      dispatch({
        type: "garbageResolve",
        cancelled: ev.garbageCancelled,
        risen: ev.garbageRisen,
      });
    }
    dispatch({ type: "myScore", score: ev.score });
  }, []);

  const handleSnapshot = useCallback((snap: TetrisSnapshot) => {
    const s = stateRef.current;
    if (!s.matchId) return;
    if (s.stage !== "playing" && s.stage !== "countdown") return;
    lastScoreRef.current = snap.score;
    // これから降るガベージ行数 (予告中の合計) を相手へ知らせる。
    const pending = s.garbageIncoming.reduce((a, g) => a + g.amount, 0);
    (netRef.current as TetrisNetClient).sendState(netStateFromSnapshot(snap, pending));
  }, []);

  const handlePhaseChange = useCallback(
    (phase: TetrisSnapshot["phase"]) => {
      const s = stateRef.current;
      if (phase !== "over") return;
      if (!s.matchId || s.stage !== "playing") return;
      if (koSentRef.current.key !== s.matchKey || koSentRef.current.self) return;
      koSentRef.current.self = true;
      void (netRef.current as TetrisNetClient).reportKo("self-topout");
      // サーバーの result が来なければ 3 秒後にローカルで負けにする。
      armFallbackTimer(() => {
        const cur = stateRef.current;
        if (!cur.result && cur.stage === "playing") {
          dispatch({
            type: "localKoLose",
            myScore: lastScoreRef.current,
            oppScore: cur.opponent?.score ?? 0,
          });
        }
      });
    },
    [armFallbackTimer],
  );

  const versus: TetrisVersusHooks = {
    seed: state.seed,
    startSignal: startTick,
    garbageSignal,
    // 勝敗決定後 (結果表示中、または相手トップアウト確定) は自分の盤面を
    // 凍結する。グレーアウト画面でキー入力・重力でミノが動くのを止める。
    locked: state.stage === "result" || (state.opponent !== null && !state.opponent.alive),
    onLockEvent: handleLockEvent,
    onSnapshot: handleSnapshot,
    onPhaseChange: handlePhaseChange,
  };

  // ---- ロビー操作 ----
  const doQuickplay = useCallback(async () => {
    dispatch({ type: "queueStart" });
    const res = await (netRef.current as TetrisNetClient).queue();
    if (!res.ok) {
      dispatch({ type: "error", message: "通信に失敗しました。もう一度お試しください。" });
      dispatch({ type: "queueCancelled" });
      return;
    }
    // tetris:matched を待つ (即マッチの場合もイベントで来る)。
  }, []);

  const doCreateRoom = useCallback(async () => {
    dispatch({ type: "setBusy", busy: true });
    const res = await (netRef.current as TetrisNetClient).createRoom();
    if (!res.ok || typeof res.matchId !== "string" || typeof res.code !== "string") {
      dispatch({ type: "error", message: "部屋を作れませんでした。もう一度お試しください。" });
      return;
    }
    dispatch({ type: "roomCreated", matchId: res.matchId, code: res.code });
  }, []);

  const doJoin = useCallback(async (code: string) => {
    const c = code.trim().toUpperCase();
    if (!c) return;
    dispatch({ type: "setBusy", busy: true });
    const res = await (netRef.current as TetrisNetClient).joinRoom(c);
    if (!res.ok || typeof res.matchId !== "string") {
      dispatch({ type: "error", message: "部屋が見つかりませんでした。コードを確認してください。" });
      return;
    }
    dispatch({
      type: "roomJoined",
      matchId: res.matchId,
      code: c,
      youAre: res.youAre === 2 ? 2 : 1,
      opponent: (res.opponent as TetrisPlayerInfo | undefined) ?? null,
    });
  }, []);

  const doCancelQueue = useCallback(() => {
    void (netRef.current as TetrisNetClient).queueCancel();
    dispatch({ type: "queueCancelled" });
  }, []);

  const doCancelRoom = useCallback(() => {
    void (netRef.current as TetrisNetClient).leave();
    dispatch({ type: "toMenu" });
  }, []);

  const doExit = useCallback(() => {
    void (netRef.current as TetrisNetClient).leave();
    onExit();
  }, [onExit]);

  const doRematch = useCallback(() => {
    const s = stateRef.current;
    if (!s.matchId || s.stage !== "result") return;
    const net = netRef.current as TetrisNetClient;
    if (s.rematch === "requested") {
      void net.answerRematch(true);
    } else {
      void net.requestRematch();
    }
    dispatch({ type: "rematchSent" });
  }, []);

  const doDeclineRematch = useCallback(() => {
    const s = stateRef.current;
    if (!s.matchId || s.stage !== "result") return;
    void (netRef.current as TetrisNetClient).answerRematch(false);
    dispatch({ type: "rematchDeclined" });
  }, []);

  const copyCode = useCallback(async () => {
    const code = stateRef.current.code;
    if (!code) return;
    try {
      await navigator.clipboard.writeText(buildTetrisInviteLink(code));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      try {
        await navigator.clipboard.writeText(code);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      } catch {
        /* コピーできなくてもコード表示は残る */
      }
    }
  }, []);

  const inMatch =
    state.stage === "countdown" || state.stage === "playing" || state.stage === "result";
  const incomingTotal = state.garbageIncoming.reduce((a, g) => a + g.amount, 0);
  const opp = state.opponent;

  return (
    <div className="relative mx-auto w-full max-w-[760px] rounded-2xl bg-slate-900/80 p-4 text-white shadow-xl sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-black">🧱 テトリス オンライン対戦</h2>
          {state.peerName && inMatch && (
            <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-white/70">
              <span>相手: {state.peerName}</span>
              {oppInfo?.isGuest && <GuestBadge />}
              {typeof oppInfo?.rating === "number" && <RankChip rating={oppInfo.rating} small />}
              <span className={`rounded-full px-2 py-0.5 font-black ${ranked ? "bg-amber-400/20 text-amber-300" : "bg-white/10 text-white/60"}`}>
                {ranked ? "⚔️ ランク戦" : "オンライン対戦（戦闘力変動なし）"}
              </span>
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={doExit}
          className="shrink-0 rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-white/80 hover:bg-white/20"
        >
          退出
        </button>
      </div>

      {state.error && (
        <p className="mt-3 rounded-xl bg-red-500/20 px-3 py-2 text-sm font-bold text-red-200">
          {state.error}
        </p>
      )}

      {/* ---- メニュー ---- */}
      {state.stage === "menu" && (
        <div className="mt-4 flex flex-col items-center gap-3">
          <MyRankCard me={myRating} myRank={myRank} />
          <button
            type="button"
            onClick={doQuickplay}
            disabled={state.busy}
            className="w-full max-w-[320px] rounded-full bg-cyan-500 px-6 py-3 text-sm font-black text-white hover:bg-cyan-400 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-cyan-300/70 disabled:opacity-40"
          >
            ⚔️ クイックマッチ
          </button>
          <button
            type="button"
            onClick={doCreateRoom}
            disabled={state.busy}
            className="w-full max-w-[320px] rounded-full bg-white/10 px-6 py-3 text-sm font-bold hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50 disabled:opacity-40"
          >
            部屋を作る
          </button>
          <div className="mt-2 flex w-full max-w-[320px] gap-2">
            <input
              value={joinCode}
              onChange={(e) => setJoinCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6))}
              placeholder="コード (6文字)"
              maxLength={6}
              inputMode="text"
              autoCapitalize="characters"
              autoComplete="off"
              aria-label="部屋コード"
              className="min-w-0 flex-1 rounded-full bg-white/10 px-4 py-2 text-center text-sm font-black tracking-[0.3em] text-white placeholder:text-white/40 focus:outline-none focus:ring-2 focus:ring-cyan-400"
            />
            <button
              type="button"
              onClick={() => void doJoin(joinCode)}
              disabled={state.busy || joinCode.trim().length === 0}
              className="shrink-0 rounded-full bg-cyan-500 px-5 py-2 text-sm font-black text-white hover:bg-cyan-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/70 disabled:opacity-40"
            >
              参加する
            </button>
          </div>
          <p className="max-w-[320px] text-center text-[11px] leading-relaxed text-white/55">
            ⚔️ クイックマッチ・部屋・招待対戦はすべてランク戦です（勝敗で戦闘力が変動します）。
          </p>
          <RankRanking top={rankTop} />
        </div>
      )}

      {/* ---- クイックマッチ待機 ---- */}
      {state.stage === "waiting-queue" && (
        <div className="mt-8 flex flex-col items-center gap-4">
          <div className="text-4xl">
            <span className="animate-pulse">🔍</span>
          </div>
          <RankChip rating={myRating.rating} />
          <p className="text-sm font-bold">近い戦闘力の相手を探しています…</p>
          <button
            type="button"
            onClick={doCancelQueue}
            className="rounded-full bg-white/10 px-5 py-2 text-sm font-bold hover:bg-white/20"
          >
            キャンセル
          </button>
        </div>
      )}

      {/* ---- 部屋待機 (コード表示・コピー) ---- */}
      {state.stage === "waiting-room" && (
        <div className="mt-8 flex flex-col items-center gap-4">
          <div className="text-center">
            <div className="text-xs font-bold text-white/70">部屋コード</div>
            <div className="mt-1 text-4xl font-black tracking-[0.3em] tabular-nums">
              {state.code ?? "------"}
            </div>
            <button
              type="button"
              onClick={copyCode}
              className="mt-2 rounded-full bg-white/10 px-4 py-1.5 text-xs font-bold hover:bg-white/20"
            >
              {copied ? "コピー済み" : "招待リンクをコピー"}
            </button>
          </div>
          <p className="flex items-center gap-2 text-sm font-bold">
            {state.peerName ? `相手: ${state.peerName}` : "相手を待っています…"}
            {state.peerName && oppInfo?.isGuest && <GuestBadge />}
            {state.peerName && typeof oppInfo?.rating === "number" && <RankChip rating={oppInfo.rating} small />}
          </p>
          <button
            type="button"
            onClick={doCancelRoom}
            className="rounded-full bg-white/10 px-5 py-2 text-sm font-bold hover:bg-white/20"
          >
            キャンセル
          </button>
        </div>
      )}

      {/* ---- 試合 (自分のボード + 相手ボード) ---- */}
      {inMatch && (
        <div className="relative mt-3">
          <GarbageIndicator
            incoming={incomingTotal}
            nextAt={state.garbageIncoming[0]?.at ?? null}
          />
          <div className="mt-2 flex flex-wrap items-start justify-center gap-3">
            <div className={`min-w-0 shrink-0 ${state.stage === "result" ? "pointer-events-none grayscale" : ""}`}>
              <TetrisGame key={`tetris-versus-${state.matchKey}`} versus={versus} />
            </div>
            <div className="w-[140px] shrink-0 text-center">
              <div className="flex items-center justify-center gap-1.5 text-xs font-bold text-white/70">
                <span className="min-w-0 truncate">{state.peerName ?? "相手"}</span>
                {oppInfo?.isGuest && <GuestBadge />}
              </div>
              <div className="relative mx-auto mt-1 w-fit">
                <OpponentBoard state={opp} />
                {opp && !opp.alive && (
                  <div className="absolute inset-0 flex items-center justify-center rounded-xl bg-black/60">
                    <span className="text-lg font-black text-red-400">KO</span>
                  </div>
                )}
              </div>
              <div className="mt-2 grid grid-cols-2 gap-1 text-center">
                <div className="rounded-lg bg-white/5 px-1 py-1">
                  <div className="text-[10px] text-white/60">スコア</div>
                  <div className="text-sm font-black tabular-nums">{opp?.score ?? 0}</div>
                </div>
                <div className="rounded-lg bg-white/5 px-1 py-1">
                  <div className="text-[10px] text-white/60">ライン</div>
                  <div className="text-sm font-black tabular-nums">{opp?.lines ?? 0}</div>
                </div>
                <div className="rounded-lg bg-white/5 px-1 py-1">
                  <div className="text-[10px] text-white/60">レベル</div>
                  <div className="text-sm font-black tabular-nums">{opp?.level ?? 1}</div>
                </div>
                <div className="rounded-lg bg-white/5 px-1 py-1">
                  <div className="text-[10px] text-white/60">コンボ</div>
                  <div className="text-sm font-black tabular-nums">{opp?.combo ?? 0}</div>
                </div>
              </div>
              {(opp?.garbagePending ?? 0) > 0 && (
                <p className="mt-1 text-[11px] font-bold text-red-300">
                  ガベージ +{opp.garbagePending}
                </p>
              )}
              {state.opponentLeft && !state.result && (
                <p className="mt-1 text-[11px] font-bold text-amber-300">
                  相手が切断しました…
                </p>
              )}
            </div>
          </div>

          {/* カウントダウン */}
          {state.stage === "countdown" && (
            <div className="absolute inset-0 z-10 flex flex-col items-center gap-4 overflow-y-auto overscroll-contain rounded-2xl bg-black/50 p-4 [justify-content:safe_center]">
              <div className="flex flex-wrap items-center justify-center gap-3 text-center">
                <div>
                  <div className="text-sm font-black">あなた</div>
                  <RankChip rating={myRating.rating} />
                </div>
                <div className="text-2xl font-black text-amber-300">VS</div>
                <div>
                  <div className="text-sm font-black">{state.peerName ?? "相手"}</div>
                  <span className="flex items-center justify-center gap-1.5">
                    {oppInfo?.isGuest && <GuestBadge />}
                    {typeof oppInfo?.rating === "number" ? (
                      <RankChip rating={oppInfo.rating} />
                    ) : (
                      <span className="text-xs font-bold text-white/60">戦闘力 ?</span>
                    )}
                  </span>
                </div>
              </div>
              {ranked && typeof oppInfo?.rating === "number" && (
                <div className="text-center text-xs font-bold text-white/75">
                  勝率予想 {Math.round(tetrisExpectedWin(myRating.rating, oppInfo.rating) * 100)}%
                  {oppInfo.rating > myRating.rating && (
                    <div className="mt-1 text-amber-300">
                      ⚔️ 格上挑戦！ KOで勝てば戦闘力ボーナス最大+
                      {tetrisUpsetBonusPreview(
                        myRating.rating,
                        oppInfo.rating,
                        myRating.wins + myRating.losses,
                      )}
                    </div>
                  )}
                </div>
              )}
              <span className="text-8xl font-black tabular-nums text-white drop-shadow-lg">
                {state.countdown === 0 ? "GO!" : state.countdown}
              </span>
            </div>
          )}

          {/* 結果 */}
          {state.stage === "result" && state.result && (
            <div className="absolute inset-0 z-10 flex flex-col items-center gap-3 overflow-y-auto overscroll-contain rounded-2xl bg-black/70 p-4 [justify-content:safe_center]">
              <p
                className={`text-4xl font-black ${
                  state.result.win ? "text-emerald-300" : "text-red-300"
                }`}
              >
                {state.result.win ? "勝ち" : "負け"}
              </p>
              <p className="text-sm font-bold text-white/80">
                {state.result.reason === "ko"
                  ? "KO"
                  : state.result.reason === "leave"
                    ? "相手が退出"
                    : "相手が切断"}
              </p>
              <p className="text-sm tabular-nums text-white/80">
                自分 {state.result.myScore} / 相手 {state.result.oppScore}
              </p>
              {ranked && ratingDelta && (
                <div className="flex flex-col items-center gap-1">
                  {ratingDelta.voidMatch ? (
                    <span className="text-xs font-bold text-white/60">
                      {ratingDelta.voidReason === "idle"
                        ? "どちらかの操作が極端に少なかったため、戦闘力は動きませんでした"
                        : ratingDelta.voidReason === "short"
                          ? "短すぎる試合のため、戦闘力は動きませんでした"
                          : "戦闘力は動きませんでした"}
                    </span>
                  ) : (
                    <>
                      <span className={`text-2xl font-black tabular-nums ${ratingDelta.delta >= 0 ? "text-emerald-300" : "text-red-300"}`}>
                        戦闘力 {ratingDelta.before.toLocaleString()} → {ratingDelta.after.toLocaleString()}
                        <span className="ml-2">{ratingDelta.delta >= 0 ? "+" : ""}{ratingDelta.delta}</span>
                      </span>
                      {(ratingDelta.upsetBonus ?? 0) > 0 && (
                        <span className="text-xs font-black text-amber-300">
                          ⚔️ 格上撃破ボーナス +{ratingDelta.upsetBonus}
                        </span>
                      )}
                      {(ratingDelta.protection ?? 0) > 0 && (
                        <span className="text-xs font-black text-cyan-300">
                          🛡️ 格上相手のため減少を{ratingDelta.protection}おさえた
                        </span>
                      )}
                      {ratingDelta.streakBonus > 0 && (
                        <span className="text-xs font-black text-orange-300">
                          🔥{ratingDelta.streak}連勝ボーナス +{ratingDelta.streakBonus}
                        </span>
                      )}
                      {(ratingDelta.comebackBonus ?? 0) > 0 && (
                        <span className="text-xs font-black text-emerald-300">
                          🌱 連敗からの復活ボーナス +{ratingDelta.comebackBonus}
                        </span>
                      )}
                      {(ratingDelta.returnBonus ?? 0) > 0 && (
                        <span className="text-xs font-black text-teal-300">
                          ↩️ 復帰ボーナス +{ratingDelta.returnBonus}
                        </span>
                      )}
                      {(ratingDelta.lossCushion ?? 0) > 0 && (
                        <span className="text-xs font-black text-sky-300">
                          🛟 連敗緩和で減少を{ratingDelta.lossCushion}おさえた
                        </span>
                      )}
                      {(ratingDelta.disconnectPenalty ?? 0) > 0 && (
                        <span className="text-xs font-black text-red-300">
                          ⚠️ 繰り返し切断により -{ratingDelta.disconnectPenalty}
                        </span>
                      )}
                      {(ratingDelta.disconnectBonus ?? 0) > 0 && (
                        <span className="text-xs font-black text-emerald-300">
                          相手の繰り返し切断により +{ratingDelta.disconnectBonus}
                        </span>
                      )}
                      {ratingBreakdownText(ratingDelta) && (
                        <span className="text-[11px] font-bold text-white/55 tabular-nums">
                          {ratingBreakdownText(ratingDelta)}
                        </span>
                      )}
                      {typeof ratingDelta.opponentDelta === "number" && (
                        <span className="text-xs font-bold text-white/70 tabular-nums">
                          {ratingDelta.opponentName ?? "相手"}
                          {ratingDelta.opponentIsGuest ? "（ゲスト）" : ""}：
                          {ratingDelta.opponentBefore?.toLocaleString()} → {ratingDelta.opponentAfter?.toLocaleString()}
                          （{ratingDelta.opponentDelta >= 0 ? "+" : ""}{ratingDelta.opponentDelta}）
                        </span>
                      )}
                      {(ratingDelta.provisionalLeft ?? 0) > 0 && (
                        <span className="text-[11px] font-black text-amber-300">
                          認定戦あと{ratingDelta.provisionalLeft}戦（大きく動く）
                        </span>
                      )}
                      {(() => { const nx = tetrisNextRank(ratingDelta.after); return nx ? (
                        <span className="text-[11px] font-bold text-white/60">
                          {nx.band.name}まであと{nx.remain}
                        </span>
                      ) : (
                        <span className="text-[11px] font-black text-amber-300">最高ランク</span>
                      ); })()}
                      {ratingDelta.rankUp && (
                        <span className="animate-bounce text-lg font-black text-amber-300">
                          🎉 {ratingDelta.rankUp}にランクアップ！
                        </span>
                      )}
                      {ratingDelta.rankDown && (
                        <span className="text-sm font-black text-white/60">
                          {ratingDelta.rankDown}にランクダウン…
                        </span>
                      )}
                    </>
                  )}
                  <RankChip rating={ratingDelta.after} />
                </div>
              )}
              {ranked && !ratingDelta && (
                <p className="text-xs font-bold text-white/60">戦闘力更新中…</p>
              )}
              {state.rematchDeclined && (
                <p className="text-xs font-bold text-white/70">相手が断りました</p>
              )}
              {state.rematch === "waiting" && (
                <p className="text-xs font-bold text-white/70">相手の返事待ち…</p>
              )}
              {state.rematch === "requested" && (
                <p className="text-xs font-bold text-amber-300">
                  相手がリマッチを希望しています
                </p>
              )}
              <div className="mt-1 flex flex-wrap justify-center gap-2">
                {state.rematch === "requested" ? (
                  <>
                    <button
                      type="button"
                      onClick={doRematch}
                      className="rounded-full bg-cyan-500 px-6 py-2 text-sm font-black text-white hover:bg-cyan-400 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-cyan-300/70"
                    >
                      受ける
                    </button>
                    <button
                      type="button"
                      onClick={doDeclineRematch}
                      className="rounded-full bg-white/10 px-5 py-2 text-sm font-bold hover:bg-white/20"
                    >
                      断る
                    </button>
                  </>
                ) : state.rematch === "waiting" ? (
                  <button
                    type="button"
                    onClick={doExit}
                    className="rounded-full bg-white/10 px-5 py-2 text-sm font-bold hover:bg-white/20"
                  >
                    メニューに戻る
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={doRematch}
                      className="rounded-full bg-cyan-500 px-6 py-2 text-sm font-black text-white hover:bg-cyan-400 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-cyan-300/70"
                    >
                      リマッチ
                    </button>
                    <button
                      type="button"
                      onClick={doExit}
                      className="rounded-full bg-white/10 px-5 py-2 text-sm font-bold hover:bg-white/20"
                    >
                      メニューに戻る
                    </button>
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
