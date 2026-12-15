// 卓球 (対 CPU)。Canvas 2D のサイドビュー。
// マウス移動 / タッチドラッグ / 矢印キー・WASD でラケットを動かす。
// 物理・ルールは src/lib/tableTennis.ts が持つ (このファイルは描画・入力・音だけ)。
"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { reportGameResult, tableTennisRecordKey } from "@/lib/gameStats";
import {
  createTableTennisRoom,
  getTableTennisDisplaySnapshot,
  isTableTennisPredictionEnabled,
  joinTableTennisRoom,
  leaveTableTennisRoom,
  offTableTennisError,
  offTableTennisForfeit,
  offTableTennisPeerJoined,
  offTableTennisPeerLeft,
  offTableTennisSnapshot,
  onTableTennisError,
  onTableTennisForfeit,
  onTableTennisPeerJoined,
  onTableTennisPeerLeft,
  onTableTennisSnapshot,
  sendTableTennisInput,
  sendTableTennisReady,
  tableTennisCodeFromSearch,
  tableTennisInviteLink,
  type TableTennisSnapshot,
} from "@/lib/tableTennisNet";
import {
  TT_ONLINE_BALL_RADIUS_CM,
  TT_ONLINE_PADDLE_RADIUS_CM,
  TT_ONLINE_VIEW_H,
  TT_ONLINE_VIEW_W,
  canvasToDisplay,
  displayTargetToInput,
  displayToCanvas,
  serverToCanvas,
  tableTennisOnlineLayout,
} from "@/lib/tableTennisOnlineView";
import {
  BALL_R,
  CPU_X,
  NET_HEIGHT,
  NET_TOP_Y,
  NET_X,
  PADDLE_H,
  PADDLE_W,
  PLAYER_MAX_X,
  PLAYER_MIN_X,
  TABLE_LEFT,
  TABLE_RIGHT,
  TABLE_Y,
  VIEW_H,
  VIEW_W,
  createGame,
  difficultyLabel,
  step,
  tossServe,
  type GameState,
  type TableTennisDifficulty,
} from "@/lib/tableTennis";
import type { TableTennis3dRenderer } from "@/lib/tableTennis3d";

type Screen = "menu" | "playing" | "paused" | "over";

// ---- オンライン対戦 (トップビュー。サーバー権威・20Hz) ----
type OnlineMode = "cpu" | "online";
type OnlineStage = "menu" | "lobby" | "playing" | "over";
type OnlineResult = { won: boolean; myScore: number; oppScore: number; reason: string };
/** オンラインの入力送信間隔 (ms。サーバーの 20Hz ティックに合わせる)。 */
const ONLINE_INPUT_MS = 50;
/** キー操作でのラケット移動速度 (表示座標 cm/s)。 */
const ONLINE_KEY_SPEED = 420;

const DIFFICULTIES: TableTennisDifficulty[] = ["easy", "normal", "hard"];
const DIFFICULTY_DESC: Record<TableTennisDifficulty, string> = {
  easy: "ゆっくり・ミス多め。まずはここから",
  normal: "ほどよい速さ。慣れてきたら",
  hard: "速い・ミス少なめ。上級者向け",
};
const STATS_KEY = "xcord.tabletennis.stats.v1";

// ---- 効果音 (WebAudio の短いシンセ音。失敗しても遊べる) ----

let audioCtx: AudioContext | null = null;

function ensureAudio(): AudioContext | null {
  try {
    if (typeof window === "undefined") return null;
    if (!audioCtx) {
      const AC =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return null;
      audioCtx = new AC();
    }
    if (audioCtx.state === "suspended") void audioCtx.resume();
    return audioCtx;
  } catch {
    return null;
  }
}

function tone(freq: number, dur: number, type: OscillatorType, vol: number, when = 0): void {
  const ctx = ensureAudio();
  if (!ctx) return;
  try {
    const t0 = ctx.currentTime + when;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    gain.gain.setValueAtTime(vol, t0);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  } catch {
    /* 音が出なくても遊べる */
  }
}

function playHit(): void {
  tone(1900, 0.05, "triangle", 0.25);
}
function playBounce(): void {
  tone(950, 0.05, "sine", 0.18);
}
function playNet(): void {
  tone(320, 0.08, "square", 0.12);
}
function playPoint(win: boolean): void {
  if (win) {
    tone(660, 0.09, "sine", 0.25);
    tone(880, 0.14, "sine", 0.25, 0.09);
  } else {
    tone(330, 0.12, "sine", 0.22);
    tone(220, 0.18, "sine", 0.22, 0.11);
  }
}
function playWin(): void {
  [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.16, "sine", 0.25, i * 0.11));
}
function playLose(): void {
  [392, 330, 262].forEach((f, i) => tone(f, 0.18, "sine", 0.22, i * 0.13));
}

type LocalStats = {
  played: number;
  wins: number;
  losses: number;
  best: Record<TableTennisDifficulty, number>; // その難易度での最多得点
};

function loadLocalStats(): LocalStats {
  const empty: LocalStats = { played: 0, wins: 0, losses: 0, best: { easy: 0, normal: 0, hard: 0 } };
  try {
    const raw = window.localStorage.getItem(STATS_KEY);
    if (!raw) return empty;
    const p = JSON.parse(raw) as Partial<LocalStats>;
    return {
      played: typeof p.played === "number" ? p.played : 0,
      wins: typeof p.wins === "number" ? p.wins : 0,
      losses: typeof p.losses === "number" ? p.losses : 0,
      best: {
        easy: p.best?.easy ?? 0,
        normal: p.best?.normal ?? 0,
        hard: p.best?.hard ?? 0,
      },
    };
  } catch {
    return empty;
  }
}

/**
 * 結果の送信。reportGameResult に統一する。
 * 旧式の直接 fetch は difficulty を body に含むため /api/games/results が
 * 400 を返していた (difficulty はマインスイーパー専用)。reportGameResult は
 * ローカル記録 (record キー tabletennis:<難易度>) とサーバー送信の両方を行う。
 * result は "win" | "lose" (サーバー側で "loss" に読み替えられる)。
 * 対戦ゲームは勝敗だけ送る (gameStats.ts の syncResultToServer)。
 * record (最多得点) は勝利時のみ付ける。敗北時の得点を送るとサーバーの
 * bestScore が「1 試合の最多得点」になってしまう (10-11 の敗北で 10)。
 */
function sendTableTennisResult(
  difficulty: TableTennisDifficulty,
  result: "win" | "lose",
  playerScore: number,
): void {
  try {
    reportGameResult(
      "tabletennis",
      result,
      result === "win"
        ? { record: { key: tableTennisRecordKey(difficulty), value: playerScore } }
        : {},
    );
  } catch {
    /* 送信できなくても遊べる */
  }
}

export default function TableTennis({ resumeFromSave = false }: { resumeFromSave?: boolean } = {}) {
  void resumeFromSave; // 途中再開なし (1 試合が短いため)。他ゲームと同じ props 規約のため引数だけ受ける。
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const gameRef = useRef<GameState | null>(null);
  const inputRef = useRef<{ targetX?: number; targetY?: number }>({});
  const keysRef = useRef<Set<string>>(new Set());
  const screenRef = useRef<Screen>("menu");
  const reportedRef = useRef(false);
  const rafRef = useRef(0);
  const lastTRef = useRef(0);

  const [screen, setScreen] = useState<Screen>("menu");
  const [difficulty, setDifficulty] = useState<TableTennisDifficulty>("normal");
  const [score, setScore] = useState({ player: 0, cpu: 0 });
  const [server, setServer] = useState<"player" | "cpu">("player");
  const [rally, setRally] = useState(0);
  const [maxRally, setMaxRally] = useState(0);
  const [winner, setWinner] = useState<"player" | "cpu" | null>(null);
  const [pointMsg, setPointMsg] = useState<string | null>(null);
  const [muted, setMuted] = useState(false);
  const [stats, setStats] = useState<LocalStats>({ played: 0, wins: 0, losses: 0, best: { easy: 0, normal: 0, hard: 0 } });
  const [newBest, setNewBest] = useState(false);
  const mutedRef = useRef(false);

  // ---- 3D 描画（three.js。読み込めなければ Canvas 2D にフォールバック） ----
  const localWrapRef = useRef<HTMLDivElement | null>(null);
  const mount3dRef = useRef<HTMLDivElement | null>(null);
  const renderer3dRef = useRef<TableTennis3dRenderer | null>(null);
  const [r3Ready, setR3Ready] = useState(false);
  const serveHintRef = useRef<string | null>(null);
  const [serveHint, setServeHint] = useState<string | null>(null);

  // ---- オンライン対戦の状態 ----
  const onlineCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const onlineWrapRef = useRef<HTMLDivElement | null>(null);
  const onlineMount3dRef = useRef<HTMLDivElement | null>(null);
  const onlineRenderer3dRef = useRef<TableTennis3dRenderer | null>(null);
  const [onlineR3Ready, setOnlineR3Ready] = useState(false);
  /** 表示座標での自分のラケット目標位置 (dx 横・dy 縦、+dy が手前＝下側)。 */
  const onlineTargetRef = useRef({ dx: 0, dy: 120 });
  const onlineKeysRef = useRef<Set<string>>(new Set());
  const onlineSlotRef = useRef<0 | 1>(0);
  const onlineSnapRef = useRef<TableTennisSnapshot | null>(null);
  /** 現行の部屋 ID (create / join の返り値)。ロビー effect が前試合の
   * スナップショットで誤作動しないよう、現行の部屋のものか照合する。 */
  const onlineRoomRef = useRef<string | null>(null);
  /** 相手が切断し、サーバーの 30 秒没収待ちの間 true。 */
  const onlinePeerWaitingRef = useRef(false);
  const onlineServeQueuedRef = useRef(false);
  const onlineReportedRef = useRef(false);
  const onlineAutoJoinRef = useRef(false);
  const onlineStageRef = useRef<OnlineStage>("menu");
  const [mode, setMode] = useState<OnlineMode>("cpu");
  const modeRef = useRef<OnlineMode>("cpu");
  const [onlineStage, setOnlineStage] = useState<OnlineStage>("menu");
  const [onlineCode, setOnlineCode] = useState("");
  const [onlineJoinCode, setOnlineJoinCode] = useState("");
  const [onlinePeerName, setOnlinePeerName] = useState<string | null>(null);
  const [onlineError, setOnlineError] = useState<string | null>(null);
  const [onlineBusy, setOnlineBusy] = useState(false);
  const [onlineCopied, setOnlineCopied] = useState(false);
  const [onlineSnap, setOnlineSnap] = useState<TableTennisSnapshot | null>(null);
  const [onlineResult, setOnlineResult] = useState<OnlineResult | null>(null);
  const [onlinePeerWaiting, setOnlinePeerWaiting] = useState(false);
  const [onlinePredict] = useState(() => isTableTennisPredictionEnabled());

  const setOnlinePeerWaitingBoth = useCallback((v: boolean) => {
    onlinePeerWaitingRef.current = v;
    setOnlinePeerWaiting(v);
  }, []);

  const setOnlineStageBoth = useCallback((s: OnlineStage) => {
    onlineStageRef.current = s;
    setOnlineStage(s);
  }, []);
  const setModeBoth = useCallback((m: OnlineMode) => {
    modeRef.current = m;
    setMode(m);
  }, []);

  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);
  useEffect(() => {
    setStats(loadLocalStats());
  }, []);

  const setScreenBoth = useCallback((s: Screen) => {
    screenRef.current = s;
    setScreen(s);
  }, []);

  /** CPU 戦の開始済み・未完了の試合をやめるときは敗北として記録する (ソリティアのギブアップと同じ)。 */
  const reportCpuForfeit = useCallback(() => {
    const g = gameRef.current;
    if (!g) return;
    if (screenRef.current !== "playing" && screenRef.current !== "paused") return;
    if (reportedRef.current) return;
    reportedRef.current = true;
    try {
      reportGameResult("tabletennis", "lose");
    } catch {
      /* 記録できなくても遊べる */
    }
    setStats((prev) => {
      const next: LocalStats = { ...prev, played: prev.played + 1, losses: prev.losses + 1 };
      try {
        window.localStorage.setItem(STATS_KEY, JSON.stringify(next));
      } catch {
        /* 保存できなくても結果は表示する */
      }
      return next;
    });
  }, []);

  const startGame = useCallback(
    (d: TableTennisDifficulty) => {
      // プレイ中の「はじめから」は開始済み試合の放棄として敗北を記録する。
      // メニューからの開始・結果画面からの「もう一度」は対象外
      // (screen が menu / reportedRef が true のため reportCpuForfeit が何もしない)。
      reportCpuForfeit();
      setDifficulty(d);
      gameRef.current = createGame(d);
      inputRef.current = { targetX: 92, targetY: 220 };
      reportedRef.current = false;
      setScore({ player: 0, cpu: 0 });
      setServer("player");
      setRally(0);
      setMaxRally(0);
      setWinner(null);
      setPointMsg(null);
      setNewBest(false);
      setScreenBoth("playing");
    },
    [reportCpuForfeit, setScreenBoth],
  );

  /** CPU 戦をあきらめてメニューに戻る (敗北として記録)。 */
  const quitCpuGame = useCallback(() => {
    reportCpuForfeit();
    setScreenBoth("menu");
  }, [reportCpuForfeit, setScreenBoth]);

  const finishGame = useCallback(
    (g: GameState) => {
      if (reportedRef.current || !g.winner) return;
      reportedRef.current = true;
      const won = g.winner === "player";
      const myScore = g.scores.player;
      sendTableTennisResult(g.difficulty, won ? "win" : "lose", myScore);
      setStats((prev) => {
        const next: LocalStats = {
          played: prev.played + 1,
          wins: prev.wins + (won ? 1 : 0),
          losses: prev.losses + (won ? 0 : 1),
          best: { ...prev.best, [g.difficulty]: Math.max(prev.best[g.difficulty], myScore) },
        };
        setNewBest(won && myScore > prev.best[g.difficulty] && myScore > 0);
        try {
          window.localStorage.setItem(STATS_KEY, JSON.stringify(next));
        } catch {
          /* 保存できなくても結果は表示する */
        }
        return next;
      });
      setWinner(g.winner);
      setScreenBoth("over");
      if (!mutedRef.current) {
        if (won) playWin();
        else playLose();
      }
    },
    [setScreenBoth],
  );

  // ---- 3D 描画の初期化（CPU 戦） ----
  // three は動的 import（フォートナイトと同じ方式）。mode が cpu の間だけ
  // レンダラーを保持し、menu では mount から外すだけ（再生成しない）。
  useEffect(() => {
    if (mode !== "cpu") return;
    let alive = true;
    let r: TableTennis3dRenderer | null = null;
    void (async () => {
      try {
        const mod = await import("@/lib/tableTennis3d");
        if (!alive) return;
        r = mod.createTableTennis3dRenderer();
        const ok = await r.load();
        if (!alive) {
          r.dispose();
          return;
        }
        if (!ok) return; // WebGL 不可 → Canvas 2D のまま。
        renderer3dRef.current = r;
        setR3Ready(true);
      } catch {
        r?.dispose();
      }
    })();
    return () => {
      alive = false;
      renderer3dRef.current = null;
      r?.dispose();
      setR3Ready(false);
    };
  }, [mode]);

  // 3D canvas の装着（mount が表示されている間だけ）。
  useEffect(() => {
    if (!r3Ready) return;
    const mount = mount3dRef.current;
    const r = renderer3dRef.current;
    if (!mount || !r) return;
    r.attach(mount);
    return () => r.detach();
  }, [r3Ready, screen]);

  // ---- 3D 描画の初期化（オンライン対戦） ----
  useEffect(() => {
    if (mode !== "online") return;
    let alive = true;
    let r: TableTennis3dRenderer | null = null;
    void (async () => {
      try {
        const mod = await import("@/lib/tableTennis3d");
        if (!alive) return;
        r = mod.createTableTennis3dRenderer();
        const ok = await r.load();
        if (!alive) {
          r.dispose();
          return;
        }
        if (!ok) return;
        onlineRenderer3dRef.current = r;
        setOnlineR3Ready(true);
      } catch {
        r?.dispose();
      }
    })();
    return () => {
      alive = false;
      onlineRenderer3dRef.current = null;
      r?.dispose();
      setOnlineR3Ready(false);
    };
  }, [mode]);

  useEffect(() => {
    if (!onlineR3Ready) return;
    const mount = onlineMount3dRef.current;
    const r = onlineRenderer3dRef.current;
    if (!mount || !r) return;
    r.attach(mount);
    return () => r.detach();
  }, [onlineR3Ready, onlineStage]);

  // ---- 描画 ----
  const draw = useCallback((g: GameState | null) => {
    // 3D が使えるときは WebGL で描く（2D はフォールバック）。
    const r3 = renderer3dRef.current;
    if (r3?.isReady && mount3dRef.current) {
      r3.renderLocal(g);
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, VIEW_W, VIEW_H);

    // 背景 (体育館の床っぽいグラデーション)。
    const bg = ctx.createLinearGradient(0, 0, 0, VIEW_H);
    bg.addColorStop(0, "#1e3a5f");
    bg.addColorStop(1, "#12263f");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, VIEW_W, VIEW_H);

    if (!g) {
      ctx.fillStyle = "rgba(255,255,255,0.85)";
      ctx.font = "bold 28px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("🏓 卓球", VIEW_W / 2, VIEW_H / 2 - 10);
      ctx.font = "15px sans-serif";
      ctx.fillStyle = "rgba(255,255,255,0.6)";
      ctx.fillText("難易度を選んでスタート", VIEW_W / 2, VIEW_H / 2 + 24);
      return;
    }

    // 台の脚と天板。
    ctx.fillStyle = "#0f2a4a";
    ctx.fillRect(TABLE_LEFT + 30, TABLE_Y + 8, 14, 90);
    ctx.fillRect(TABLE_RIGHT - 44, TABLE_Y + 8, 14, 90);
    ctx.fillStyle = "#2563eb";
    ctx.fillRect(TABLE_LEFT - 6, TABLE_Y - 6, TABLE_RIGHT - TABLE_LEFT + 12, 14);
    ctx.fillStyle = "#1d4ed8";
    ctx.fillRect(TABLE_LEFT - 6, TABLE_Y + 8, TABLE_RIGHT - TABLE_LEFT + 12, 4);
    // 白線 (エンドライン・センターライン)。
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(TABLE_LEFT - 6, TABLE_Y - 6, 4, 14);
    ctx.fillRect(TABLE_RIGHT + 2, TABLE_Y - 6, 4, 14);
    ctx.fillRect(NET_X - 1, TABLE_Y - 6, 2, 14);

    // ネット (メッシュ)。
    ctx.fillStyle = "rgba(255,255,255,0.92)";
    ctx.fillRect(NET_X - 2, NET_TOP_Y, 4, NET_HEIGHT);
    ctx.fillStyle = "rgba(255,255,255,0.25)";
    for (let y = NET_TOP_Y + 6; y < TABLE_Y - 4; y += 8) {
      ctx.fillRect(NET_X - 14, y, 28, 1);
    }
    for (let x = NET_X - 12; x <= NET_X + 12; x += 6) {
      ctx.fillRect(x, NET_TOP_Y + 2, 1, NET_HEIGHT - 4);
    }
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(NET_X - 16, NET_TOP_Y - 3, 32, 4);

    // ボールの影 (台の上)。
    const b = g.ball;
    if (b.y < TABLE_Y && b.x >= TABLE_LEFT && b.x <= TABLE_RIGHT) {
      ctx.fillStyle = "rgba(0,0,0,0.25)";
      ctx.beginPath();
      ctx.ellipse(b.x, TABLE_Y + 2, BALL_R * 0.9, 3, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // CPU ラケット (黒)。
    drawPaddle(ctx, CPU_X, g.cpuY, "#111827", "#4b5563");
    // プレイヤーラケット (赤)。
    drawPaddle(ctx, g.playerX, g.playerY, "#dc2626", "#7f1d1d");

    // ボール (スピンで色を少し変える)。
    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = b.spin > 0.15 ? "#fbbf24" : b.spin < -0.15 ? "#7dd3fc" : "#cbd5e1";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(b.x, b.y, BALL_R, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // サーブ待ちのヒント。
    if (g.phase === "serve" && !g.serveToss) {
      ctx.fillStyle = "rgba(255,255,255,0.9)";
      ctx.font = "bold 15px sans-serif";
      ctx.textAlign = "center";
      const msg =
        g.server === "player" ? "あなたのサーブ — スペースキー / タップでトス" : "相手のサーブ…";
      ctx.fillText(msg, VIEW_W / 2, 52);
    }
    if (g.phase === "serve" && g.serveToss && g.server === "player") {
      ctx.fillStyle = "rgba(255,255,255,0.9)";
      ctx.font = "bold 15px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("ラケットをボールに当ててサーブ！", VIEW_W / 2, 52);
    }
  }, []);

  // ---- ゲームループ ----
  useEffect(() => {
    const loop = (t: number) => {
      rafRef.current = requestAnimationFrame(loop);
      const g = gameRef.current;
      if (!g || screenRef.current === "paused" || screenRef.current === "menu") {
        draw(g);
        lastTRef.current = t;
        return;
      }
      const dt = Math.min(Math.max((t - lastTRef.current) / 1000, 0), 1 / 30);
      lastTRef.current = t;

      // キー入力 (長押しで連続移動)。
      const keys = keysRef.current;
      const inp = inputRef.current;
      const stepPx = 620 * dt;
      let tx = inp.targetX ?? g.playerX;
      let ty = inp.targetY ?? g.playerY;
      if (keys.has("ArrowLeft") || keys.has("KeyA")) tx -= stepPx;
      if (keys.has("ArrowRight") || keys.has("KeyD")) tx += stepPx;
      if (keys.has("ArrowUp") || keys.has("KeyW")) ty -= stepPx;
      if (keys.has("ArrowDown") || keys.has("KeyS")) ty += stepPx;
      inputRef.current = { targetX: tx, targetY: ty };

      const prevScore = { ...g.scores };
      const events = step(g, dt, inputRef.current);
      for (const ev of events) {
        if (mutedRef.current) continue;
        if (ev.type === "hit") playHit();
        else if (ev.type === "bounce") playBounce();
        else if (ev.type === "net") playNet();
        else if (ev.type === "point") playPoint(ev.winner === "player");
      }
      if (g.scores.player !== prevScore.player || g.scores.cpu !== prevScore.cpu) {
        setScore({ ...g.scores });
        setServer(g.server);
        const last = events.find((e) => e.type === "point");
        if (last && last.type === "point") {
          setPointMsg(last.winner === "player" ? `あなたの得点！ ${last.reason}` : `相手の得点… ${last.reason}`);
        }
      }
      setRally(g.rally);
      setMaxRally(g.maxRally);
      // 3D 時のサーブヒント（DOM 表示用。2D はキャンバス内に描く）。
      const hint =
        g.phase === "serve"
          ? g.server === "player"
            ? g.serveToss
              ? "ラケットをボールに当ててサーブ！"
              : "あなたのサーブ — スペースキー / タップでトス"
            : "相手のサーブ…"
          : null;
      if (hint !== serveHintRef.current) {
        serveHintRef.current = hint;
        setServeHint(hint);
      }
      draw(g);
      if (g.phase === "over") finishGame(g);
    };
    rafRef.current = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(rafRef.current);
  }, [draw, finishGame]);

  // ---- 入力 ----
  const canvasPos = useCallback((e: React.PointerEvent<HTMLElement> | React.MouseEvent<HTMLElement>) => {
    const wrap = localWrapRef.current;
    const canvas = canvasRef.current;
    const el = wrap ?? canvas;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    // 3D のときはレイキャストでラケットの動く面との交点を求める。
    const r3 = renderer3dRef.current;
    if (r3?.isReady && mount3dRef.current) {
      const p = r3.localPointer(e.clientX, e.clientY, rect);
      if (p) return p;
    }
    return {
      x: ((e.clientX - rect.left) / rect.width) * VIEW_W,
      y: ((e.clientY - rect.top) / rect.height) * VIEW_H,
    };
  }, []);

  const onPointer = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      const p = canvasPos(e);
      if (!p) return;
      inputRef.current = {
        targetX: Math.max(PLAYER_MIN_X, Math.min(PLAYER_MAX_X, p.x)),
        targetY: p.y,
      };
      const g = gameRef.current;
      if (g && screenRef.current === "playing" && g.phase === "serve" && g.server === "player" && !g.serveToss) {
        tossServe(g);
      }
    },
    [canvasPos],
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (screenRef.current !== "playing" && screenRef.current !== "paused") return;
      if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space"].includes(e.code)) e.preventDefault();
      if (e.code === "Space") {
        const g = gameRef.current;
        if (g && screenRef.current === "playing" && g.phase === "serve" && g.server === "player" && !g.serveToss) {
          tossServe(g);
        }
        return;
      }
      if (e.code === "KeyP" || e.code === "Escape") {
        setScreenBoth(screenRef.current === "paused" ? "playing" : "paused");
        return;
      }
      keysRef.current.add(e.code);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      keysRef.current.delete(e.code);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [setScreenBoth]);

  const togglePause = () => {
    if (screen === "playing") setScreenBoth("paused");
    else if (screen === "paused") setScreenBoth("playing");
  };

  // ---- オンライン対戦：結果記録（1 回だけ。record なし）
  // opponentId は負けたときだけ分かる。スナップショットの winnerId は
  // 勝者の userId で、負ければ勝者＝相手、勝てば勝者＝自分になる。
  // 勝ったときの相手の userId はネット層に出てこない (peerName のみ)。
  const reportOnlineResult = useCallback(
    (snap: TableTennisSnapshot, reason: string) => {
      if (onlineReportedRef.current) return;
      onlineReportedRef.current = true;
      const mySlot = onlineSlotRef.current;
      const myScore = snap.scores[mySlot] ?? 0;
      const oppScore = snap.scores[mySlot === 0 ? 1 : 0] ?? 0;
      const won = snap.winnerSlot === mySlot;
      try {
        // opponentId は送らない (2026-12-15): 勝者は相手IDを知らず相補記録が
        // 作られないため、敗北報告が常に 400 で弾かれていた。
        reportGameResult("tabletennis", won ? "win" : "lose");
      } catch {
        /* 記録できなくても結果は表示する */
      }
      setOnlinePeerWaitingBoth(false);
      setOnlineResult({ won, myScore, oppScore, reason });
      setOnlineStageBoth("over");
    },
    [setOnlineStageBoth, setOnlinePeerWaitingBoth],
  );

  /** スナップショット未着の切断／没収でも記録するための合成スナップショット (0-0。スコアは不明のため作らない)。 */
  const syntheticOnlineSnap = useCallback((won: boolean): TableTennisSnapshot => {
    const mySlot = onlineSlotRef.current;
    return {
      roomId: onlineRoomRef.current ?? "",
      seq: 0,
      time: Date.now(),
      phase: "ended",
      countdownLeft: 0,
      pointLeft: 0,
      round: 0,
      scores: [0, 0],
      serveBy: 0,
      winnerId: null,
      winnerSlot: won ? mySlot : 1 - mySlot,
      ball: { x: 0, y: 0, vx: 0, vy: 0, spin: 0, heldBy: 0 },
      paddles: [null, null],
      events: [],
    };
  }, []);

  // ---- オンライン対戦：部屋を抜ける ----
  const leaveOnline = useCallback(() => {
    // 開始済み・未完了の試合をやめるときは敗北として記録する
    // (ソリティアのギブアップと同じ)。相手が既に切断済み
    // (再接続待ち) の場合は相手の離脱による終了のため数えない。
    if (
      onlineStageRef.current === "playing" &&
      !onlineReportedRef.current &&
      !onlinePeerWaitingRef.current
    ) {
      onlineReportedRef.current = true;
      try {
        reportGameResult("tabletennis", "lose");
      } catch {
        /* 記録できなくても画面は戻る */
      }
    }
    try {
      leaveTableTennisRoom();
    } catch {
      /* 抜けられなくても画面は戻る */
    }
    onlineSnapRef.current = null;
    onlineReportedRef.current = false;
    onlineServeQueuedRef.current = false;
    onlineRoomRef.current = null;
    setOnlinePeerWaitingBoth(false);
    setOnlineSnap(null);
    setOnlineResult(null);
    setOnlinePeerName(null);
    setOnlineError(null);
    setOnlineCode("");
    setOnlineJoinCode("");
    setOnlineStageBoth("menu");
    // 招待リンクの ?tableTennis= を URL から消す（再入場での自動参加を防ぐ）。
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has("tableTennis")) {
        url.searchParams.delete("tableTennis");
        window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
      }
    } catch {
      /* URL が直せなくても遊べる */
    }
  }, [setOnlineStageBoth, setOnlinePeerWaitingBoth]);

  // ---- オンライン対戦：トップビュー描画 ----
  const drawOnline = useCallback((snap: TableTennisSnapshot | null) => {
    // 3D が使えるときは WebGL で描く（2D はフォールバック）。
    const r3 = onlineRenderer3dRef.current;
    if (r3?.isReady && onlineMount3dRef.current) {
      const slot = onlineSlotRef.current;
      const target = displayTargetToInput(onlineTargetRef.current.dx, onlineTargetRef.current.dy, slot);
      const disp = getTableTennisDisplaySnapshot({ px: target.px, py: target.py }) ?? snap;
      r3.renderOnline(disp, slot, onlineTargetRef.current);
      return;
    }
    const canvas = onlineCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const W = TT_ONLINE_VIEW_W;
    const H = TT_ONLINE_VIEW_H;
    const slot = onlineSlotRef.current;
    ctx.clearRect(0, 0, W, H);
    const bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, "#1e3a5f");
    bg.addColorStop(1, "#12263f");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);
    const layout = tableTennisOnlineLayout(W, H);
    const tableX = layout.centerX - layout.tableW / 2;
    const tableY = layout.centerY - layout.tableH / 2;
    // 台（上から見た長方形・縦長）。
    ctx.fillStyle = "#2563eb";
    ctx.fillRect(tableX, tableY, layout.tableW, layout.tableH);
    ctx.fillStyle = "#1d4ed8";
    ctx.fillRect(tableX, tableY + layout.tableH / 2 - 2, layout.tableW, 4);
    // 白線：外枠・ネット線（中央の横線）・センターライン（縦線）。
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 2;
    ctx.strokeRect(tableX + 1, tableY + 1, layout.tableW - 2, layout.tableH - 2);
    ctx.beginPath();
    ctx.moveTo(tableX, layout.centerY);
    ctx.lineTo(tableX + layout.tableW, layout.centerY);
    ctx.stroke();
    ctx.strokeStyle = "rgba(255,255,255,0.5)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(layout.centerX, tableY);
    ctx.lineTo(layout.centerX, tableY + layout.tableH);
    ctx.stroke();
    // 自分の可動域（下側の点線）。
    ctx.strokeStyle = "rgba(255,255,255,0.25)";
    ctx.setLineDash([4, 4]);
    ctx.strokeRect(tableX - 6, layout.centerY + 8, layout.tableW + 12, layout.tableH / 2 + 2);
    ctx.setLineDash([]);
    if (!snap) {
      ctx.fillStyle = "rgba(255,255,255,0.85)";
      ctx.font = "bold 20px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("相手を待っています…", W / 2, H / 2);
      return;
    }
    // 表示用スナップショット（自分のラケット＝ローカル目標・ボール外挿・相手補間）。
    const target = displayTargetToInput(onlineTargetRef.current.dx, onlineTargetRef.current.dy, slot);
    const disp = getTableTennisDisplaySnapshot({ px: target.px, py: target.py }) ?? snap;
    // ボール（白い円。スピンで縁の色を変える）。
    const ballPos = serverToCanvas(disp.ball.x, disp.ball.y, slot, W, H);
    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = disp.ball.spin > 0.15 ? "#fbbf24" : disp.ball.spin < -0.15 ? "#7dd3fc" : "#cbd5e1";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(ballPos.cx, ballPos.cy, Math.max(TT_ONLINE_BALL_RADIUS_CM * layout.scale, 4), 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    // ラケット（円。自分＝赤・相手＝黒）。
    for (let i = 0; i < 2; i++) {
      const p = disp.paddles[i];
      if (!p) continue;
      const pos = serverToCanvas(p.x, p.y, slot, W, H);
      const r = TT_ONLINE_PADDLE_RADIUS_CM * layout.scale;
      ctx.fillStyle = i === slot ? "#dc2626" : "#111827";
      ctx.beginPath();
      ctx.arc(pos.cx, pos.cy, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = i === slot ? "#7f1d1d" : "#4b5563";
      ctx.lineWidth = 2;
      ctx.stroke();
      // グリップ（自分の側＝下向き・相手＝上向き）。
      ctx.fillStyle = "#92400e";
      const gy = i === slot ? pos.cy + r : pos.cy - r - 10;
      ctx.fillRect(pos.cx - 3, gy, 6, 10);
    }
    // フェーズ表示。
    ctx.fillStyle = "rgba(255,255,255,0.9)";
    ctx.font = "bold 16px sans-serif";
    ctx.textAlign = "center";
    if (disp.phase === "countdown") {
      ctx.font = "bold 44px sans-serif";
      ctx.fillText(String(Math.max(1, Math.ceil(disp.countdownLeft))), W / 2, H / 2);
    } else if (disp.phase === "serve") {
      ctx.fillText(
        disp.serveBy === slot ? "あなたのサーブ — スペース / タップ" : "相手のサーブ…",
        W / 2,
        28,
      );
    } else if (disp.phase === "point") {
      ctx.fillText("ポイント！", W / 2, 28);
    } else if (disp.phase === "waiting") {
      ctx.fillText("相手を待っています…", W / 2, 28);
    }
    // 自分のラケット目標（薄いマーカー。ポインター位置の目安）。
    const myPos = displayToCanvas(onlineTargetRef.current.dx, onlineTargetRef.current.dy, W, H);
    ctx.strokeStyle = "rgba(255,255,255,0.35)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(myPos.cx, myPos.cy, TT_ONLINE_PADDLE_RADIUS_CM * layout.scale + 3, 0, Math.PI * 2);
    ctx.stroke();
  }, []);

  // ---- オンライン対戦：スナップショット購読・切断・降参 ----
  useEffect(() => {
    const onSnap = (snap: TableTennisSnapshot) => {
      // 前の部屋の遅れて届いたスナップショットは無視する。
      if (onlineRoomRef.current && snap.roomId !== onlineRoomRef.current) return;
      onlineSnapRef.current = snap;
      setOnlineSnap(snap);
      // 生きたスナップショットが届いた＝相手はつながっている。
      if (snap.phase !== "ended" && snap.phase !== "waiting") setOnlinePeerWaitingBoth(false);
      if (snap.phase === "ended" && onlineStageRef.current === "playing") {
        reportOnlineResult(snap, "試合終了");
      }
    };
    const onJoined = (info: { slot: number; name?: string }) => {
      if (typeof info.name === "string" && info.name) setOnlinePeerName(info.name);
      // 相手が (再) 参加したので再接続待ちを解除する。
      setOnlinePeerWaitingBoth(false);
      // 両者揃ったら準備完了を送る（サーバーがカウントダウンを始める）。
      sendTableTennisReady();
    };
    const onLeft = (info: { slot: number }) => {
      if (info.slot === onlineSlotRef.current) return;
      setOnlinePeerName(null);
      if (onlineStageRef.current === "playing") {
        // ここで即勝利にしない。サーバーは切断直後に peer-left を送るが、
        // 没収は 30 秒の猶予後 (tableTennisServer.js DISCONNECT_GRACE_MS)。
        // 猶予内に相手が戻れば peer-joined で復帰する。報告は forfeit /
        // ended スナップショット到着時に行う。
        setOnlinePeerWaitingBoth(true);
      }
    };
    const onForfeit = (info: { winnerSlot?: number }) => {
      if (onlineStageRef.current !== "playing") return;
      const snap = onlineSnapRef.current;
      const won = typeof info.winnerSlot === "number" ? info.winnerSlot === onlineSlotRef.current : true;
      if (snap) {
        reportOnlineResult({ ...snap, phase: "ended", winnerSlot: won ? onlineSlotRef.current : 1 - onlineSlotRef.current }, "相手が降参しました");
      } else {
        // スナップショット未着でも合成スナップショットで記録する。
        reportOnlineResult(syntheticOnlineSnap(won), "相手が降参しました");
      }
    };
    const onError = (message: string) => {
      setOnlineError(message);
      setOnlineBusy(false);
    };
    onTableTennisSnapshot(onSnap);
    onTableTennisPeerJoined(onJoined);
    onTableTennisPeerLeft(onLeft);
    onTableTennisForfeit(onForfeit);
    onTableTennisError(onError);
    return () => {
      offTableTennisSnapshot(onSnap);
      offTableTennisPeerJoined(onJoined);
      offTableTennisPeerLeft(onLeft);
      offTableTennisForfeit(onForfeit);
      offTableTennisError(onError);
    };
  }, [reportOnlineResult, setOnlineStageBoth, setOnlinePeerWaitingBoth, syntheticOnlineSnap]);

  // ---- オンライン対戦：アンマウント時に部屋から抜ける ----
  // 別ゲームへ移動してもソケット自体は生きているため、ここで抜けないと
  // サーバー側は切断に気づかず、相手が動かない試合で放置掃除（30 分）まで
  // 待たされる。leaveTableTennisRoom は部屋にいないときは無害な no-op。
  useEffect(() => {
    return () => {
      // 開始済み・未完了の試合を放置して離れるときは敗北として記録する。
      try {
        const g = gameRef.current;
        if (
          (screenRef.current === "playing" || screenRef.current === "paused") &&
          g &&
          !reportedRef.current
        ) {
          reportedRef.current = true;
          reportGameResult("tabletennis", "lose");
        }
      } catch {
        /* 記録できなくても画面遷移は止めない */
      }
      try {
        if (
          onlineStageRef.current === "playing" &&
          !onlineReportedRef.current &&
          !onlinePeerWaitingRef.current
        ) {
          onlineReportedRef.current = true;
          reportGameResult("tabletennis", "lose");
        }
      } catch {
        /* 記録できなくても画面遷移は止めない */
      }
      try {
        leaveTableTennisRoom();
      } catch {
        /* 抜けられなくても画面遷移は止めない */
      }
    };
  }, []);

  // ---- オンライン対戦：描画ループ（rAF。スナップショットが無くても待機画面を描く） ----
  useEffect(() => {
    if (mode !== "online") return;
    let raf = 0;
    const loop = () => {
      raf = requestAnimationFrame(loop);
      if (onlineStageRef.current === "playing" || onlineStageRef.current === "lobby") {
        drawOnline(onlineSnapRef.current);
      }
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [mode, onlineStage, drawOnline]);

  // ---- オンライン対戦：20Hz 入力送信＋キー移動 ----
  useEffect(() => {
    if (mode !== "online" || onlineStage !== "playing") return;
    const timer = window.setInterval(() => {
      const keys = onlineKeysRef.current;
      const t = onlineTargetRef.current;
      const stepCm = (ONLINE_KEY_SPEED * ONLINE_INPUT_MS) / 1000;
      let { dx, dy } = t;
      if (keys.has("ArrowLeft") || keys.has("KeyA")) dx -= stepCm;
      if (keys.has("ArrowRight") || keys.has("KeyD")) dx += stepCm;
      if (keys.has("ArrowUp") || keys.has("KeyW")) dy -= stepCm;
      if (keys.has("ArrowDown") || keys.has("KeyS")) dy += stepCm;
      dx = Math.max(-90, Math.min(90, dx));
      dy = Math.max(-170, Math.min(170, dy));
      onlineTargetRef.current = { dx, dy };
      const snap = onlineSnapRef.current;
      const slot = onlineSlotRef.current;
      const myServeTurn = !!snap && snap.phase === "serve" && snap.serveBy === slot;
      const serve = myServeTurn && onlineServeQueuedRef.current;
      if (serve) onlineServeQueuedRef.current = false;
      const input = displayTargetToInput(dx, dy, slot);
      const aimY = Math.max(-1, Math.min(1, dx / 76.25));
      sendTableTennisInput({ px: input.px, py: input.py, serve, aimY });
    }, ONLINE_INPUT_MS);
    return () => window.clearInterval(timer);
  }, [mode, onlineStage]);

  // ---- オンライン対戦：キー入力（矢印・WASD・Space＝サーブ） ----
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (modeRef.current !== "online" || onlineStageRef.current !== "playing") return;
      if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space"].includes(e.code)) e.preventDefault();
      if (e.code === "Space") {
        onlineServeQueuedRef.current = true;
        return;
      }
      onlineKeysRef.current.add(e.code);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      onlineKeysRef.current.delete(e.code);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, []);

  // ---- オンライン対戦：部屋作成 ----
  const createOnlineRoom = useCallback(async () => {
    setOnlineError(null);
    setOnlineBusy(true);
    try {
      const room = await createTableTennisRoom();
      if (!room) {
        setOnlineBusy(false);
        return;
      }
      onlineSlotRef.current = 0;
      onlineRoomRef.current = room.roomId;
      onlineTargetRef.current = { dx: 0, dy: 120 };
      // 前試合のスナップショット／結果を残さない。残すとロビー effect が
      // 前試合の ended スナップショットで相手が来る前に playing に飛ぶ。
      onlineSnapRef.current = null;
      onlineReportedRef.current = false;
      onlineServeQueuedRef.current = false;
      setOnlineSnap(null);
      setOnlineResult(null);
      setOnlinePeerWaitingBoth(false);
      setOnlineCode(room.code);
      setOnlinePeerName(null);
      setOnlineStageBoth("lobby");
    } finally {
      setOnlineBusy(false);
    }
  }, [setOnlineStageBoth, setOnlinePeerWaitingBoth]);

  // ---- オンライン対戦：コード参加 ----
  const joinOnlineRoom = useCallback(
    async (code: string) => {
      const c = code.trim().toUpperCase();
      if (!c) {
        setOnlineError("コードを入力してください。");
        return false;
      }
      setOnlineError(null);
      setOnlineBusy(true);
      try {
        const session = await joinTableTennisRoom(c);
        if (!session) {
          setOnlineBusy(false);
          return false;
        }
        onlineSlotRef.current = session.slot;
        onlineRoomRef.current = session.roomId;
        onlineTargetRef.current = { dx: 0, dy: 120 };
        // 前試合のスナップショット／結果を残さない (createOnlineRoom と同じ理由)。
        onlineSnapRef.current = null;
        onlineReportedRef.current = false;
        onlineServeQueuedRef.current = false;
        setOnlineSnap(null);
        setOnlineResult(null);
        setOnlinePeerWaitingBoth(false);
        setOnlineCode(session.code);
        setOnlinePeerName(session.peerName);
        setOnlineStageBoth("lobby");
        // 相手（ホスト）が既にいれば準備完了を送る。
        if (session.peerName) sendTableTennisReady();
        return true;
      } finally {
        setOnlineBusy(false);
      }
    },
    [setOnlineStageBoth, setOnlinePeerWaitingBoth],
  );

  // ---- オンライン対戦：招待リンク（?tableTennis=CODE）からの自動参加 ----
  useEffect(() => {
    if (onlineAutoJoinRef.current) return;
    const code = tableTennisCodeFromSearch();
    if (!code) return;
    onlineAutoJoinRef.current = true;
    setModeBoth("online");
    void joinOnlineRoom(code);
  }, [joinOnlineRoom, setModeBoth]);

  // ---- オンライン対戦：ロビーで相手が揃ったら対戦画面へ ----
  useEffect(() => {
    if (mode !== "online" || onlineStage !== "lobby") return;
    if (!onlineSnap) return;
    // 現行の部屋のスナップショットだけを見る (前試合の ended は無視)。
    if (onlineRoomRef.current && onlineSnap.roomId !== onlineRoomRef.current) return;
    if (onlineSnap.phase !== "waiting") setOnlineStageBoth("playing");
  }, [mode, onlineStage, onlineSnap, setOnlineStageBoth]);

  // ---- オンライン対戦：ポインター入力（マウス／タッチ） ----
  const onOnlinePointer = useCallback((e: React.PointerEvent<HTMLElement>) => {
    const wrap = onlineWrapRef.current;
    const canvas = onlineCanvasRef.current;
    const el = wrap ?? canvas;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    // 3D のときはレイキャストでラケットの動く面との交点を求める。
    const r3 = onlineRenderer3dRef.current;
    if (r3?.isReady && onlineMount3dRef.current) {
      const p = r3.onlinePointer(e.clientX, e.clientY, rect);
      if (p) {
        onlineTargetRef.current = {
          dx: Math.max(-90, Math.min(90, p.dx)),
          dy: Math.max(-170, Math.min(170, p.dy)),
        };
        const snap = onlineSnapRef.current;
        if (snap && snap.phase === "serve" && snap.serveBy === onlineSlotRef.current) {
          onlineServeQueuedRef.current = true;
        }
        return;
      }
    }
    const cx = ((e.clientX - rect.left) / rect.width) * TT_ONLINE_VIEW_W;
    const cy = ((e.clientY - rect.top) / rect.height) * TT_ONLINE_VIEW_H;
    const d = canvasToDisplay(cx, cy, TT_ONLINE_VIEW_W, TT_ONLINE_VIEW_H);
    onlineTargetRef.current = {
      dx: Math.max(-90, Math.min(90, d.dx)),
      dy: Math.max(-170, Math.min(170, d.dy)),
    };
    // 自分のサーブ番ならタップでサーブする。
    const snap = onlineSnapRef.current;
    if (snap && snap.phase === "serve" && snap.serveBy === onlineSlotRef.current) {
      onlineServeQueuedRef.current = true;
    }
  }, []);

  const copyOnlineInvite = useCallback(async () => {
    if (!onlineCode) return;
    const link = tableTennisInviteLink(onlineCode);
    try {
      await navigator.clipboard.writeText(link);
      setOnlineCopied(true);
      window.setTimeout(() => setOnlineCopied(false), 2000);
    } catch {
      setOnlineError(`コピーできませんでした。リンク：${link}`);
    }
  }, [onlineCode]);

  const copyOnlineCode = useCallback(async () => {
    if (!onlineCode) return;
    try {
      await navigator.clipboard.writeText(onlineCode);
      setOnlineCopied(true);
      window.setTimeout(() => setOnlineCopied(false), 2000);
    } catch {
      setOnlineError(`コピーできませんでした。コード：${onlineCode}`);
    }
  }, [onlineCode]);

  // オンライン対戦中のスコア（自分視点）。
  const onlineMyScore = onlineSnap ? (onlineSnap.scores[onlineSlotRef.current] ?? 0) : 0;
  const onlineOppScore = onlineSnap ? (onlineSnap.scores[1 - onlineSlotRef.current] ?? 0) : 0;
  const onlineMyServe = !!onlineSnap && onlineSnap.phase === "serve" && onlineSnap.serveBy === onlineSlotRef.current;

  return (
    <div className="w-full max-w-2xl mx-auto rounded-3xl border border-white/10 bg-white/5 p-4 sm:p-5 text-white select-none">
      <h2 className="text-center text-2xl font-black tracking-tight">🏓 卓球</h2>
      <p className="mt-1 text-center text-xs text-white/75">11点先取・デュースあり。マウス / タッチ / 矢印キー・WASD でラケットを動かす</p>

      {screen === "menu" && (
        <div className="mt-4">
          <div className="grid grid-cols-2 gap-2" role="tablist" aria-label="対戦モード">
            <button
              type="button"
              role="tab"
              aria-selected={mode === "cpu"}
              onClick={() => setModeBoth("cpu")}
              disabled={mode === "online" && onlineStage === "playing"}
              className={`rounded-2xl px-3 py-2.5 text-sm font-black disabled:opacity-50 ${
                mode === "cpu" ? "game-btn-primary" : "bg-white/10 text-white/80 hover:bg-white/20"
              }`}
            >
              🤖 CPU対戦
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "online"}
              onClick={() => setModeBoth("online")}
              disabled={mode === "online" && onlineStage === "playing"}
              className={`rounded-2xl px-3 py-2.5 text-sm font-black disabled:opacity-50 ${
                mode === "online" ? "game-btn-primary" : "bg-white/10 text-white/80 hover:bg-white/20"
              }`}
            >
              🌐 オンライン対戦
            </button>
          </div>
          {mode === "cpu" && (
            <>
          <p className="mt-4 text-center text-sm font-bold text-white/80">CPU のつよさを選んでね</p>
          <div className="mt-3 grid grid-cols-3 gap-2">
            {DIFFICULTIES.map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => startGame(d)}
                aria-pressed={difficulty === d}
                className={`rounded-2xl px-2 py-3 text-sm font-black ${
                  difficulty === d ? "game-btn-primary" : "bg-white/10 text-white/80 hover:bg-white/20"
                }`}
              >
                {difficulty === d ? "✓ " : ""}{difficultyLabel(d)}
                <span className="mt-1 block text-xs font-bold opacity-90">{DIFFICULTY_DESC[d]}</span>
              </button>
            ))}
          </div>
          <div className="mt-4 rounded-2xl bg-white/10 px-3 py-3 text-xs leading-relaxed text-white/70">
            <p>・サーブは自分のコートで 1 回バウンドさせてから相手コートへ。スペースキー / タップでトスして、落ちてくるボールをラケットで打つ。</p>
            <p className="mt-1">・ラケットを上へ振りながら打つとトップスピン、下へ振るとバックスピン。トップスピンは速く低く、バックスピンは高く跳ねる。</p>
            <p className="mt-1">・サーブは 2 点ごと、10-10 のデュースからは 1 点ごとに交代するよ。</p>
          </div>
          {stats.played > 0 && (
            <p className="mt-3 text-center text-xs text-white/75 tabular-nums">
              通算 {stats.played} 戦 {stats.wins} 勝 {stats.losses} 敗 ・ ベスト得点 かんたん {stats.best.easy} / ふつう {stats.best.normal} / つよい {stats.best.hard}
            </p>
          )}
            </>
          )}
          {mode === "online" && onlineStage === "menu" && (
            <div className="mt-4">
              <p className="text-center text-sm font-bold text-white/80">友だちと 1 対 1 で対戦するよ（11点先取・デュースあり）</p>
              {onlineError && (
                <p className="mt-3 rounded-2xl bg-red-500/20 px-3 py-2 text-center text-xs font-bold text-red-200">{onlineError}</p>
              )}
              <button
                type="button"
                onClick={() => void createOnlineRoom()}
                disabled={onlineBusy}
                className="game-btn-primary mt-3 w-full rounded-2xl px-3 py-3 text-sm font-black disabled:opacity-50"
              >
                {onlineBusy ? "部屋を作っています…" : "部屋を作る"}
              </button>
              <div className="mt-4 rounded-2xl bg-white/10 px-3 py-3">
                <p className="text-xs font-bold text-white/80">コードで参加する</p>
                <div className="mt-2 flex gap-2">
                  <input
                    value={onlineJoinCode}
                    onChange={(e) => setOnlineJoinCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6))}
                    placeholder="コード（6文字）"
                    maxLength={6}
                    inputMode="text"
                    autoCapitalize="characters"
                    className="min-w-0 flex-1 rounded-xl bg-black/30 px-3 py-2.5 text-sm font-black tracking-[0.3em] text-white placeholder:text-white/75 placeholder:tracking-normal"
                    aria-label="参加コード"
                  />
                  <button
                    type="button"
                    onClick={() => void joinOnlineRoom(onlineJoinCode)}
                    disabled={onlineBusy || onlineJoinCode.length !== 6}
                    className="game-btn-primary shrink-0 rounded-xl px-4 py-2.5 text-sm font-black disabled:opacity-50"
                  >
                    参加する
                  </button>
                </div>
                <p className="mt-2 text-xs leading-relaxed text-white/70">招待リンク（/games?tableTennis=コード）で開くと自動で参加するよ。対戦中は上から見た画面で、自分のラケットは常に下側に表示されるよ。</p>
              </div>
            </div>
          )}
          {mode === "online" && onlineStage === "lobby" && (
            <div className="mt-4">
              <p className="text-center text-sm font-bold text-white/80">部屋ができたよ。相手を待っています…</p>
              {onlineError && (
                <p className="mt-3 rounded-2xl bg-red-500/20 px-3 py-2 text-center text-xs font-bold text-red-200">{onlineError}</p>
              )}
              <div className="mt-3 rounded-2xl bg-white/10 px-3 py-3 text-center">
                <p className="text-xs text-white/75">参加コード</p>
                <p className="mt-1 text-3xl font-black tracking-[0.4em] tabular-nums">{onlineCode}</p>
                <div className="mt-3 flex justify-center gap-2">
                  <button type="button" onClick={() => void copyOnlineCode()} className="rounded-xl bg-white/10 px-3 py-2 text-xs font-black text-white/80 hover:bg-white/20">
                    コードをコピー
                  </button>
                  <button type="button" onClick={() => void copyOnlineInvite()} className="game-btn-primary rounded-xl px-3 py-2 text-xs font-black">
                    招待リンクをコピー
                  </button>
                </div>
                {onlineCopied && <p className="mt-2 text-xs font-bold text-emerald-300">コピーしたよ！</p>}
                <p className="mt-2 break-all text-xs text-white/70">{onlineCode ? tableTennisInviteLink(onlineCode) : ""}</p>
              </div>
              <p className="mt-3 text-center text-sm font-bold text-white/80">
                {onlinePeerName ? `相手：${onlinePeerName} さんが来たよ！まもなく始まるよ…` : "相手が参加するのを待っています…"}
              </p>
              <button
                type="button"
                onClick={leaveOnline}
                className="mt-3 w-full rounded-2xl bg-white/10 px-3 py-2.5 text-sm font-black text-white/80 hover:bg-white/20"
              >
                部屋を出る
              </button>
            </div>
          )}
          {mode === "online" && onlineStage === "over" && onlineResult && (
            <div className="mt-4 rounded-2xl bg-white/10 px-4 py-5 text-center">
              <div className="text-4xl">{onlineResult.won ? "🏆" : "😖"}</div>
              <p className={`mt-2 text-2xl font-black ${onlineResult.won ? "text-amber-300" : "text-white/90"}`}>
                {onlineResult.won ? "あなたの勝ち！" : "相手の勝ち…"}
              </p>
              <p className="mt-1 text-sm font-bold text-white/90 tabular-nums">
                {onlineResult.myScore} - {onlineResult.oppScore}（オンライン対戦）
              </p>
              <p className="mt-1 text-xs text-white/70">{onlineResult.reason}</p>
              <div className="mt-4 flex justify-center gap-2">
                <button type="button" onClick={() => void createOnlineRoom()} className="game-btn-primary rounded-2xl px-4 py-2.5 text-sm font-black">
                  新しい部屋を作る
                </button>
                <button
                  type="button"
                  onClick={leaveOnline}
                  className="rounded-2xl bg-white/10 px-4 py-2.5 text-sm font-black text-white/80 hover:bg-white/20"
                >
                  メニューへ
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {mode === "online" && screen === "menu" && (onlineStage === "playing" || onlineStage === "lobby") && (
        <div className="mt-4">
          <div className="grid grid-cols-3 gap-2 text-center">
            <div className="rounded-2xl bg-white/10 px-2 py-2">
              <div className="text-xs text-white/75">あなた {onlineMyServe ? "🎾サーブ" : ""}</div>
              <div className="text-2xl font-black tabular-nums">{onlineMyScore}</div>
            </div>
            <div className="rounded-2xl bg-white/10 px-2 py-2">
              <div className="text-xs text-white/75">相手 {onlinePeerName ? `（${onlinePeerName}）` : ""}</div>
              <div className="text-2xl font-black tabular-nums">{onlineOppScore}</div>
            </div>
            <div className="rounded-2xl bg-white/10 px-2 py-2">
              <div className="text-xs text-white/75">状態</div>
              <div className="text-sm font-black leading-8">
                {onlineStage === "lobby" ? "待機中" : onlineSnap?.phase === "countdown" ? "カウントダウン" : onlineSnap?.phase === "serve" ? "サーブ待ち" : onlineSnap?.phase === "rally" ? "ラリー中" : onlineSnap?.phase === "point" ? "ポイント" : "対戦中"}
              </div>
            </div>
          </div>
          {onlinePeerWaiting && (
            <p className="mt-2 rounded-2xl bg-amber-500/20 px-3 py-2 text-center text-xs font-bold text-amber-200">
              相手の接続が切れました。再接続を待っています…（30秒以内に戻らなければ相手の負けになります）
            </p>
          )}
          {onlineError && (
            <p className="mt-2 rounded-2xl bg-red-500/20 px-3 py-2 text-center text-xs font-bold text-red-200">{onlineError}</p>
          )}
          <div ref={onlineWrapRef} className="relative mt-2 flex justify-center">
            {onlineR3Ready ? (
              <div
                ref={onlineMount3dRef}
                onPointerMove={onOnlinePointer}
                onPointerDown={onOnlinePointer}
                className="w-full max-w-[420px] touch-none overflow-hidden rounded-2xl"
                style={{ aspectRatio: `${TT_ONLINE_VIEW_W} / ${TT_ONLINE_VIEW_H}` }}
                aria-label="卓球オンライン・3Dコート"
              />
            ) : (
              <canvas
                ref={onlineCanvasRef}
                width={TT_ONLINE_VIEW_W}
                height={TT_ONLINE_VIEW_H}
                onPointerMove={onOnlinePointer}
                onPointerDown={onOnlinePointer}
                className="w-full max-w-[420px] touch-none rounded-2xl"
                aria-label="卓球オンライン・上から見たコート"
              />
            )}
            {onlineR3Ready && (
              <div className="pointer-events-none absolute inset-0 z-[5] flex flex-col items-center justify-start pt-2">
                {!onlineSnap ? (
                  <p className="text-base font-black text-white drop-shadow">相手を待っています…</p>
                ) : onlineSnap.phase === "countdown" ? (
                  <p className="mt-24 text-5xl font-black text-white drop-shadow">
                    {Math.max(1, Math.ceil(onlineSnap.countdownLeft))}
                  </p>
                ) : onlineSnap.phase === "serve" ? (
                  <p className="text-base font-black text-white drop-shadow">
                    {onlineSnap.serveBy === onlineSlotRef.current ? "あなたのサーブ — スペース / タップ" : "相手のサーブ…"}
                  </p>
                ) : onlineSnap.phase === "point" ? (
                  <p className="text-base font-black text-white drop-shadow">ポイント！</p>
                ) : onlineSnap.phase === "waiting" ? (
                  <p className="text-base font-black text-white drop-shadow">相手を待っています…</p>
                ) : null}
              </div>
            )}
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => {
                onlineServeQueuedRef.current = true;
              }}
              disabled={!onlineMyServe}
              className="game-btn-primary rounded-2xl px-3 py-2.5 text-sm font-black disabled:opacity-50"
            >
              🎾 サーブする
            </button>
            <button
              type="button"
              onClick={leaveOnline}
              className="rounded-2xl bg-white/10 px-3 py-2.5 text-sm font-black text-white/80 hover:bg-white/20"
            >
              🚪 部屋を出る
            </button>
          </div>
          <p className="mt-2 text-center text-xs text-white/70">
            マウス・タッチでラケットを動かす / 矢印キー・WASD でも動く / スペース：サーブ{onlinePredict ? "" : "（予測 OFF）"}
          </p>
        </div>
      )}

      {screen !== "menu" && mode === "cpu" && (
        <>
          <div className="mt-4 grid grid-cols-3 gap-2 text-center">
            <div className="rounded-2xl bg-white/10 px-2 py-2">
              <div className="text-xs text-white/75">あなた {server === "player" ? "🎾サーブ" : ""}</div>
              <div className="text-2xl font-black tabular-nums">{score.player}</div>
            </div>
            <div className="rounded-2xl bg-white/10 px-2 py-2">
              <div className="text-xs text-white/75">ラリー</div>
              <div className="text-2xl font-black tabular-nums">{rally}</div>
              <div className="text-xs text-white/75">最大 {maxRally}</div>
            </div>
            <div className="rounded-2xl bg-white/10 px-2 py-2">
              <div className="text-xs text-white/75">CPU ({difficultyLabel(difficulty)}) {server === "cpu" ? "🎾サーブ" : ""}</div>
              <div className="text-2xl font-black tabular-nums">{score.cpu}</div>
            </div>
          </div>
          <p className="mt-2 min-h-5 text-center text-sm font-bold text-white/80">{pointMsg ?? "　"}</p>

          <div ref={localWrapRef} className="relative mt-1">
            {r3Ready ? (
              <div
                ref={mount3dRef}
                onPointerMove={onPointer}
                onPointerDown={onPointer}
                className="w-full touch-none overflow-hidden rounded-2xl"
                style={{ aspectRatio: `${VIEW_W} / ${VIEW_H}` }}
                aria-label="卓球の3Dコート"
              />
            ) : (
              <canvas
                ref={canvasRef}
                width={VIEW_W}
                height={VIEW_H}
                onPointerMove={onPointer}
                onPointerDown={onPointer}
                className="w-full touch-none rounded-2xl"
                aria-label="卓球のコート"
              />
            )}
            {r3Ready && serveHint && (
              <div className="pointer-events-none absolute inset-x-0 top-3 z-[5] text-center text-sm font-black text-white drop-shadow">
                {serveHint}
              </div>
            )}
            {screen === "paused" && (
              <div className="absolute inset-0 z-10 flex flex-col items-center gap-3 overflow-y-auto overscroll-contain rounded-2xl bg-black/60 p-4 text-center [justify-content:safe_center]">
                <p className="text-xl font-black">ポーズ中</p>
                <button type="button" onClick={togglePause} className="game-btn-primary rounded-2xl px-5 py-2.5 text-sm font-black">
                  つづける
                </button>
                <button
                  type="button"
                  onClick={() => startGame(difficulty)}
                  className="rounded-2xl bg-white/10 px-5 py-2.5 text-sm font-black text-white/80 hover:bg-white/20"
                >
                  はじめから
                </button>
                <button
                  type="button"
                  onClick={quitCpuGame}
                  className="rounded-2xl bg-white/10 px-5 py-2.5 text-sm font-black text-white/80 hover:bg-white/20"
                >
                  🏳 あきらめる（敗北として記録）
                </button>
              </div>
            )}
            {screen === "over" && winner && (
              <div className="absolute inset-0 z-10 flex flex-col items-center gap-2 overflow-y-auto overscroll-contain rounded-2xl bg-black/60 p-4 text-center [justify-content:safe_center]">
                <div className="text-4xl">{winner === "player" ? "🏆" : "😖"}</div>
                <p className={`text-2xl font-black ${winner === "player" ? "text-amber-300" : "text-white/90"}`}>
                  {winner === "player" ? "あなたの勝ち！" : "CPU の勝ち…"}
                </p>
                <p className="text-sm font-bold text-white/90 tabular-nums">
                  {score.player} - {score.cpu}（{difficultyLabel(difficulty)}）
                </p>
                <p className="text-xs text-white/70 tabular-nums">最大ラリー {maxRally} ・ 通算 {stats.played} 戦 {stats.wins} 勝 {stats.losses} 敗</p>
                {newBest && (
                  <span className="rounded-full bg-amber-400 px-3 py-1 text-xs font-black text-black">🏆 新記録！</span>
                )}
                <div className="mt-1 flex gap-2">
                  <button type="button" onClick={() => startGame(difficulty)} className="game-btn-primary rounded-2xl px-4 py-2.5 text-sm font-black">
                    もう一度
                  </button>
                  <button
                    type="button"
                    onClick={() => setScreenBoth("menu")}
                    className="rounded-2xl bg-white/10 px-4 py-2.5 text-sm font-black text-white/80 hover:bg-white/20"
                  >
                    難易度を変える
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="mt-3 grid grid-cols-3 gap-2">
            <button type="button" onClick={togglePause} className="rounded-2xl bg-white/10 px-3 py-2.5 text-sm font-black text-white/80 hover:bg-white/20">
              {screen === "paused" ? "▶ つづける" : "⏸ ポーズ"}
            </button>
            <button type="button" onClick={() => startGame(difficulty)} className="game-btn-primary rounded-2xl px-3 py-2.5 text-sm font-black">
              はじめから
            </button>
            <button
              type="button"
              onClick={() => setMuted((v) => !v)}
              aria-pressed={muted}
              className="rounded-2xl bg-white/10 px-3 py-2.5 text-sm font-black text-white/80 hover:bg-white/20"
            >
              {muted ? "🔇 音なし" : "🔊 音あり"}
            </button>
          </div>
          <p className="mt-2 text-center text-xs text-white/70">スペース: サーブのトス / P・Esc: ポーズ / ラケットはマウス・タッチ・矢印キー・WASD</p>
        </>
      )}
    </div>
  );
}

function drawPaddle(ctx: CanvasRenderingContext2D, x: number, y: number, color: string, edge: string): void {
  ctx.fillStyle = edge;
  ctx.beginPath();
  ctx.roundRect(x - PADDLE_W / 2 - 1.5, y - PADDLE_H / 2 - 1.5, PADDLE_W + 3, PADDLE_H + 3, 7);
  ctx.fill();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(x - PADDLE_W / 2, y - PADDLE_H / 2, PADDLE_W, PADDLE_H, 6);
  ctx.fill();
  // グリップ。
  ctx.fillStyle = "#92400e";
  ctx.fillRect(x - 3, y + PADDLE_H / 2, 6, 14);
}
