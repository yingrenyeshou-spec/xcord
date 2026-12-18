"use client";

// テトリス CPU 対戦 (オフライン・1 対 1)。
// 自分の盤面は TetrisGame の versus 埋め込みをそのまま使い、CPU 側は
// 画面外の TetrisEngine を一定間隔で進める。ガベージはオンライン対戦と
// 同じ規則 (LockEvent.garbage を相手へ送り、相殺・せり上がりはエンジンが処理)。
// 戦闘力・ランキング・一般戦績には一切影響しない (端末内の勝敗記録のみ)。

import { useCallback, useEffect, useRef, useState } from "react";
import TetrisGame, { type TetrisVersusHooks } from "./TetrisGame";
import {
  CPU_AUTO_DESC,
  CPU_AUTO_LABEL,
  CPU_LEVELS,
  boardHeight,
  choosePlan,
  inMatchTargetStrength,
  loadCpuAuto,
  loadCpuLevel,
  loadCpuRecord,
  ratingFromStrength,
  sampleApm,
  saveCpuAuto,
  saveCpuLevel,
  saveCpuRecord,
  strengthFromRating,
  strengthToConfig,
  updateAutoAfterMatch,
  type CpuAutoState,
  type CpuFixedLevel,
  type CpuLevel,
  type CpuLevelConfig,
  type CpuPlan,
  type CpuRecord,
  type MatchSample,
} from "@/lib/tetrisCpu";
import {
  GARBAGE_DELAY_MS,
  GARBAGE_COLOR,
  HIDDEN_ROWS,
  SRS_SHAPES,
  TETRIS_COLORS,
  TetrisEngine,
  type LockEvent,
  type TetrisSnapshot,
  type TetrisVersusSnapshot,
} from "@/lib/tetrisEngine";

const OPP_CELL = 14;
const OPP_W = 10 * OPP_CELL;
const OPP_H = 20 * OPP_CELL;
const COUNTDOWN_SEC = 3;

type Stage = "lobby" | "countdown" | "playing" | "result";

function CpuBoard({ snap }: { snap: TetrisVersusSnapshot | null }) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    ctx.fillStyle = "#0b1220";
    ctx.fillRect(0, 0, OPP_W, OPP_H);
    if (!snap) return;
    const draw = (x: number, y: number, color: string) => {
      ctx.fillStyle = color;
      ctx.fillRect(x * OPP_CELL + 1, y * OPP_CELL + 1, OPP_CELL - 2, OPP_CELL - 2);
      ctx.fillStyle = "rgba(255,255,255,0.28)";
      ctx.fillRect(x * OPP_CELL + 1, y * OPP_CELL + 1, OPP_CELL - 2, 3);
    };
    for (let r = 0; r < 20; r++) {
      const line = snap.board[r + HIDDEN_ROWS];
      if (!line) continue;
      for (let x = 0; x < 10; x++) {
        const ch = line[x];
        if (!ch || ch === ".") continue;
        const color =
          ch === "G" ? GARBAGE_COLOR : TETRIS_COLORS[ch as keyof typeof TETRIS_COLORS];
        if (color) draw(x, r, color);
      }
    }
    const a = snap.active;
    if (a) {
      const color = TETRIS_COLORS[a.kind];
      const cells = SRS_SHAPES[a.kind]?.[a.rot] ?? [];
      for (const [cx, cy] of cells) {
        const bx = a.x + cx;
        const vy = a.y + cy - HIDDEN_ROWS;
        if (bx < 0 || bx >= 10 || vy < 0 || vy >= 20) continue;
        draw(bx, vy, color);
      }
    }
  }, [snap]);
  return (
    <canvas
      ref={ref}
      width={OPP_W}
      height={OPP_H}
      className="block rounded-xl border border-white/10"
      aria-label="CPUの盤面"
    />
  );
}

function IncomingBar({ lines }: { lines: number }) {
  const n = Math.max(0, Math.min(12, lines));
  return (
    <div className="flex min-h-[20px] flex-wrap items-center justify-center gap-1.5 text-xs font-bold">
      <span className={n > 0 ? "text-red-300" : "text-white/50"}>ガベージ</span>
      {Array.from({ length: n }, (_, i) => (
        <span
          key={i}
          className="inline-block h-3 w-3 rounded-[2px] border border-red-400/80 bg-red-500/40"
        />
      ))}
      <span className="tabular-nums text-white">×{n}</span>
    </div>
  );
}

/** 戦闘力を取得できれば自動調整の初期強さに使う (取れなければ null)。 */
async function fetchSeedRating(): Promise<number | null> {
  let guestId = "";
  try {
    guestId = localStorage.getItem("tetris-standalone:guest-id") ?? "";
  } catch {
    /* 読めなくてもよい */
  }
  const headers: Record<string, string> = guestId
    ? { "X-Tetris-Guest-Id": guestId }
    : {};
  for (const url of ["/api/games/tetris-rank", "/api/ranking"]) {
    try {
      const res = await fetch(url, { headers, credentials: "same-origin" });
      if (!res.ok) continue;
      const data = (await res.json()) as {
        me?: { rating?: number; wins?: number; losses?: number } | null;
      };
      const me = data.me;
      if (me && typeof me.rating === "number" && (me.wins ?? 0) + (me.losses ?? 0) > 0) {
        return me.rating;
      }
    } catch {
      /* 次の候補へ */
    }
  }
  return null;
}

export default function TetrisCpu({ onExit }: { onExit: () => void }) {
  const [level, setLevel] = useState<CpuLevel>(0);
  const [auto, setAuto] = useState<CpuAutoState | null>(null);
  const [strengthNow, setStrengthNow] = useState(40);
  const [record, setRecord] = useState<CpuRecord>({ win: 0, lose: 0 });
  const [stage, setStage] = useState<Stage>("lobby");
  const [matchKey, setMatchKey] = useState(0);
  const [seed, setSeed] = useState<number | null>(null);
  const [startTick, setStartTick] = useState(0);
  const [countdown, setCountdown] = useState(COUNTDOWN_SEC);
  const [garbageSignal, setGarbageSignal] = useState<{
    lines: number;
    tick: number;
    at: number;
  } | null>(null);
  const [incoming, setIncoming] = useState(0);
  const [cpuSnap, setCpuSnap] = useState<TetrisVersusSnapshot | null>(null);
  const [outcome, setOutcome] = useState<"win" | "lose" | null>(null);
  const [myScore, setMyScore] = useState(0);

  const stageRef = useRef<Stage>("lobby");
  stageRef.current = stage;
  const levelRef = useRef<CpuLevel>(0);
  levelRef.current = level;
  const autoRef = useRef<CpuAutoState | null>(null);
  const strengthRef = useRef(40);
  const baseStrengthRef = useRef(40);
  const matchStartRef = useRef(0);
  const playerSampleRef = useRef<MatchSample>({ pieces: 0, attack: 0, durationSec: 0 });
  const cpuSampleRef = useRef<MatchSample>({ pieces: 0, attack: 0, durationSec: 0 });
  const playerHeightRef = useRef(0);
  const cpuHeightRef = useRef(0);
  const cpuRef = useRef<TetrisEngine | null>(null);
  const sentToMeRef = useRef(0);
  const signalTickRef = useRef(0);
  const finishedRef = useRef(false);

  useEffect(() => {
    const lv = loadCpuLevel();
    setLevel(lv);
    setRecord(loadCpuRecord(lv));
    const saved = loadCpuAuto();
    autoRef.current = saved;
    setAuto(saved);
    strengthRef.current = saved.strength;
    baseStrengthRef.current = saved.strength;
    setStrengthNow(saved.strength);
    // まだ自動調整の実績がないときだけ、戦闘力から初期の強さを決める。
    if (saved.matches === 0) {
      void fetchSeedRating().then((rating) => {
        if (rating === null || !autoRef.current || autoRef.current.matches > 0) return;
        const seeded = { ...autoRef.current, strength: strengthFromRating(rating) };
        autoRef.current = seeded;
        setAuto(seeded);
        strengthRef.current = seeded.strength;
        baseStrengthRef.current = seeded.strength;
        setStrengthNow(seeded.strength);
        saveCpuAuto(seeded);
      });
    }
  }, []);

  const pickLevel = useCallback((lv: CpuLevel) => {
    setLevel(lv);
    saveCpuLevel(lv);
    setRecord(loadCpuRecord(lv));
  }, []);

  const finish = useCallback((result: "win" | "lose") => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    const durationSec = matchStartRef.current
      ? (performance.now() - matchStartRef.current) / 1000
      : 0;
    if (levelRef.current === 0 && autoRef.current) {
      const next = updateAutoAfterMatch(
        autoRef.current,
        result === "win",
        { ...playerSampleRef.current, durationSec },
        { ...cpuSampleRef.current, durationSec },
      );
      autoRef.current = next;
      setAuto(next);
      strengthRef.current = next.strength;
      baseStrengthRef.current = next.strength;
      setStrengthNow(next.strength);
      saveCpuAuto(next);
      setRecord({ win: next.win, lose: next.lose });
      setOutcome(result);
      setStage("result");
      return;
    }
    const lv = levelRef.current;
    const rec = loadCpuRecord(lv);
    const next: CpuRecord =
      result === "win" ? { win: rec.win + 1, lose: rec.lose } : { win: rec.win, lose: rec.lose + 1 };
    saveCpuRecord(lv, next);
    setRecord(next);
    setOutcome(result);
    setStage("result");
  }, []);

  const startMatch = useCallback(() => {
    finishedRef.current = false;
    sentToMeRef.current = 0;
    signalTickRef.current = 0;
    cpuRef.current = null;
    setGarbageSignal(null);
    setIncoming(0);
    setCpuSnap(null);
    setOutcome(null);
    setMyScore(0);
    setStartTick(0);
    playerSampleRef.current = { pieces: 0, attack: 0, durationSec: 0 };
    cpuSampleRef.current = { pieces: 0, attack: 0, durationSec: 0 };
    playerHeightRef.current = 0;
    cpuHeightRef.current = 0;
    matchStartRef.current = 0;
    if (autoRef.current) {
      strengthRef.current = autoRef.current.strength;
      baseStrengthRef.current = autoRef.current.strength;
      setStrengthNow(autoRef.current.strength);
    }
    setSeed((Math.random() * 2147483646 + 1) | 0);
    setMatchKey((k) => k + 1);
    setCountdown(COUNTDOWN_SEC);
    setStage("countdown");
  }, []);

  // カウントダウン → GO!
  useEffect(() => {
    if (stage !== "countdown") return;
    if (countdown <= 0) {
      const eng = new TetrisEngine((Math.random() * 2147483646 + 1) | 0);
      eng.start();
      cpuRef.current = eng;
      matchStartRef.current = performance.now();
      setCpuSnap(eng.toVersusSnapshot());
      setStartTick((t) => t + 1);
      setStage("playing");
      return;
    }
    const id = setTimeout(() => setCountdown((c) => c - 1), 1000);
    return () => clearTimeout(id);
  }, [stage, countdown]);

  // CPU の思考・操作ループ。
  useEffect(() => {
    if (stage !== "playing") return;
    const eng = cpuRef.current;
    if (!eng) return;
    const cfgForNow = (): CpuLevelConfig =>
      levelRef.current === 0
        ? strengthToConfig(strengthRef.current)
        : CPU_LEVELS[levelRef.current as CpuFixedLevel];
    // 人間らしく、考える時間に少しばらつきを持たせる。
    const thinkDelay = () => cfgForNow().thinkMs * (0.85 + Math.random() * 0.4);
    let plan: CpuPlan | null = null;
    let pendingHold = false;
    let nextActAt = performance.now() + thinkDelay();
    let lastView = 0;
    let lastAdjustAt = performance.now();

    const onCpuLock = (ev: LockEvent | null) => {
      if (!ev) return;
      plan = null;
      pendingHold = false;
      cpuSampleRef.current.pieces += 1;
      cpuSampleRef.current.attack += ev.garbage + ev.garbageCancelled;
      nextActAt = performance.now() + thinkDelay();
      if (ev.garbage > 0 && stageRef.current === "playing") {
        sentToMeRef.current += ev.garbage;
        signalTickRef.current += 1;
        setGarbageSignal({
          lines: sentToMeRef.current,
          tick: signalTickRef.current,
          at: Date.now() + GARBAGE_DELAY_MS,
        });
        setIncoming((n) => Math.min(12, n + ev.garbage));
      }
    };

    const id = setInterval(() => {
      if (stageRef.current !== "playing") return;
      const now = performance.now();
      onCpuLock(eng.tick(now));
      if (eng.isGameOver()) {
        setCpuSnap(eng.toVersusSnapshot());
        finish("win");
        return;
      }
      if (now >= nextActAt) {
        const snap: TetrisSnapshot = eng.getSnapshot();
        const active = snap.active;
        if (active) {
          if (!plan) {
            // ホールド済みの手番ではホールドを使えないので、案も使わない設定で作る。
            const cfg = cfgForNow();
            const r = choosePlan(
              snap.board,
              active,
              snap.hold,
              snap.next,
              snap.canHold ? cfg : { ...cfg, useHold: false },
            );
            plan = r.plan;
            pendingHold = r.useHold;
            if (!plan) {
              // 置ける場所がない: そのまま落として終わらせる。
              onCpuLock(eng.hardDrop());
              nextActAt = now + cfgForNow().stepMs;
            }
          }
          if (plan) {
            if (pendingHold) {
              pendingHold = false;
              eng.hold();
              nextActAt = now + cfgForNow().stepMs;
            } else if (active.rot !== plan.rot && active.kind !== "O") {
              // 3 回転が必要なときは逆回しの 1 手にする。
              const diff = (plan.rot - active.rot + 4) % 4;
              eng.rotate(diff === 3 ? -1 : 1);
              nextActAt = now + cfgForNow().stepMs;
              // 回転で形が変わるので、横位置は回転後に合わせ直す。
              const after = eng.getSnapshot().active;
              if (after && after.rot === active.rot) {
                // 回転に失敗 (壁際など): 諦めて今の向きで落とす。
                onCpuLock(eng.hardDrop());
              }
            } else if (active.x !== plan.x) {
              const moved = eng.move(active.x < plan.x ? 1 : -1);
              nextActAt = now + cfgForNow().stepMs;
              if (!moved) onCpuLock(eng.hardDrop());
            } else {
              onCpuLock(eng.hardDrop());
              nextActAt = now + cfgForNow().stepMs;
            }
            if (eng.isGameOver()) {
              setCpuSnap(eng.toVersusSnapshot());
              finish("win");
              return;
            }
          }
        }
      }
      if (now - lastView >= 100) {
        lastView = now;
        const snap2 = eng.toVersusSnapshot();
        cpuHeightRef.current = boardHeight(eng.getSnapshot().board);
        setCpuSnap(snap2);
      }
      // おまかせ: 圧力差を見て強さをゆっくり追従させる (4 秒ごとに最大 1.2)。
      if (levelRef.current === 0 && now - lastAdjustAt >= 4000) {
        lastAdjustAt = now;
        const elapsed = matchStartRef.current
          ? (now - matchStartRef.current) / 1000
          : 0;
        if (elapsed >= 15) {
          const target = inMatchTargetStrength(baseStrengthRef.current, {
            playerApm: sampleApm({ ...playerSampleRef.current, durationSec: elapsed }),
            cpuApm: sampleApm({ ...cpuSampleRef.current, durationSec: elapsed }),
            playerHeight: playerHeightRef.current,
            cpuHeight: cpuHeightRef.current,
          });
          const diff = target - strengthRef.current;
          if (Math.abs(diff) > 0.05) {
            strengthRef.current += Math.max(-1.2, Math.min(1.2, diff));
            setStrengthNow(strengthRef.current);
          }
        }
      }
    }, 16);
    return () => clearInterval(id);
  }, [stage, finish]);

  // 自分の盤面からのフック。
  const handleLockEvent = useCallback((ev: LockEvent) => {
    if (stageRef.current !== "playing") return;
    playerSampleRef.current.pieces += 1;
    playerSampleRef.current.attack += ev.garbage + ev.garbageCancelled;
    setMyScore(ev.score);
    const cancelled = ev.garbageCancelled + ev.garbageRisen;
    if (cancelled > 0) setIncoming((n) => Math.max(0, n - cancelled));
    if (ev.garbage > 0) cpuRef.current?.queueGarbage(ev.garbage, performance.now());
  }, []);

  const handleSnapshot = useCallback((snap: TetrisSnapshot) => {
    if (stageRef.current === "playing") {
      setMyScore(snap.score);
      playerHeightRef.current = boardHeight(snap.board);
    }
  }, []);

  const handlePhaseChange = useCallback(
    (phase: TetrisSnapshot["phase"]) => {
      if (phase === "over" && stageRef.current === "playing") finish("lose");
    },
    [finish],
  );

  // 画面を離れるときは CPU を止める。
  useEffect(
    () => () => {
      cpuRef.current = null;
    },
    [],
  );

  const versus: TetrisVersusHooks = {
    seed,
    startSignal: startTick,
    garbageSignal,
    locked: stage === "result",
    onLockEvent: handleLockEvent,
    onSnapshot: handleSnapshot,
    onPhaseChange: handlePhaseChange,
  };

  const cfg: CpuLevelConfig =
    level === 0 ? strengthToConfig(strengthNow) : CPU_LEVELS[level];
  const levelLabel =
    level === 0
      ? `${CPU_AUTO_LABEL}（戦闘力換算 約${ratingFromStrength(strengthNow)}）`
      : cfg.label;
  const inMatch = stage === "countdown" || stage === "playing" || stage === "result";

  return (
    <div className="relative mx-auto w-full max-w-[560px] rounded-2xl bg-slate-900/80 p-4 text-white shadow-xl sm:p-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-black">🤖 CPU対戦</h2>
        <button
          type="button"
          onClick={onExit}
          className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-white/80 hover:bg-white/20"
        >
          ← ホームへ
        </button>
      </div>

      {stage === "lobby" && (
        <div className="mt-5 flex flex-col items-center gap-4 pb-3">
          <p className="text-center text-xs leading-relaxed text-white/75">
            CPUと1対1。ラインを消すと相手にガベージを送れるよ。
            <br />
            戦闘力やランキングには影響しないので、気軽に練習できるよ。
          </p>
          <button
            type="button"
            onClick={() => pickLevel(0)}
            aria-pressed={level === 0}
            className={`w-full max-w-[360px] rounded-xl border px-3 py-2.5 text-left transition ${
              level === 0
                ? "border-cyan-300 bg-cyan-500/25"
                : "border-white/10 bg-white/5 hover:bg-white/10"
            }`}
          >
            <div className="text-sm font-black">🎯 {CPU_AUTO_LABEL}</div>
            <div className="text-[11px] text-white/70">
              {CPU_AUTO_DESC}
              {auto
                ? `（今のCPUは戦闘力換算 約${ratingFromStrength(strengthNow)}）`
                : ""}
            </div>
          </button>
          <div className="grid w-full max-w-[360px] grid-cols-2 gap-2">
            {([1, 2, 3, 4] as CpuFixedLevel[]).map((lv) => (
              <button
                key={lv}
                type="button"
                onClick={() => pickLevel(lv)}
                aria-pressed={level === lv}
                className={`rounded-xl border px-3 py-2 text-left transition ${
                  level === lv
                    ? "border-cyan-300 bg-cyan-500/25"
                    : "border-white/10 bg-white/5 hover:bg-white/10"
                }`}
              >
                <div className="text-sm font-black">{CPU_LEVELS[lv].label}</div>
                <div className="text-[11px] text-white/70">{CPU_LEVELS[lv].desc}</div>
              </button>
            ))}
          </div>
          <p className="text-xs text-white/70">
            {level === 0 && auto
              ? `${CPU_AUTO_LABEL} の戦績: ${auto.win}勝 ${auto.lose}敗`
              : `${cfg.label} の戦績: ${record.win}勝 ${record.lose}敗`}
          </p>
          <button
            type="button"
            onClick={startMatch}
            className="w-full max-w-[320px] rounded-full bg-cyan-500 px-6 py-3 text-sm font-black text-white hover:bg-cyan-400"
          >
            ⚔️ 対戦開始
          </button>
        </div>
      )}

      {inMatch && (
        <div className="relative mt-3">
          <IncomingBar lines={incoming} />
          <div className="mt-2 flex flex-wrap items-start justify-center gap-3">
            <div className={`min-w-0 shrink-0 ${stage === "result" ? "pointer-events-none grayscale" : ""}`}>
              <TetrisGame key={`tetris-cpu-${matchKey}`} versus={versus} />
            </div>
            <div className="w-[140px] shrink-0 text-center">
              <div className="text-xs font-bold text-white/70">CPU ({levelLabel})</div>
              <div className="relative mx-auto mt-1 w-fit">
                <CpuBoard snap={cpuSnap} />
                {stage === "result" && outcome === "win" && (
                  <div className="absolute inset-0 flex items-center justify-center rounded-xl bg-black/60">
                    <span className="text-lg font-black text-red-400">KO</span>
                  </div>
                )}
              </div>
              <div className="mt-2 grid grid-cols-2 gap-1 text-center">
                <div className="rounded-lg bg-white/5 px-1 py-1">
                  <div className="text-[10px] text-white/60">スコア</div>
                  <div className="text-sm font-black tabular-nums">{cpuSnap?.score ?? 0}</div>
                </div>
                <div className="rounded-lg bg-white/5 px-1 py-1">
                  <div className="text-[10px] text-white/60">ライン</div>
                  <div className="text-sm font-black tabular-nums">{cpuSnap?.lines ?? 0}</div>
                </div>
              </div>
              {(cpuSnap?.pendingGarbage ?? 0) > 0 && (
                <p className="mt-1 text-[11px] font-bold text-red-300">
                  ガベージ +{cpuSnap?.pendingGarbage ?? 0}
                </p>
              )}
            </div>
          </div>

          {stage === "countdown" && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-2xl bg-black/50">
              <span className="text-6xl font-black text-cyan-300">{countdown > 0 ? countdown : "GO!"}</span>
            </div>
          )}

          {stage === "result" && outcome && (
            <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 rounded-2xl bg-black/70 p-4 text-center">
              <div
                className={`text-4xl font-black ${outcome === "win" ? "text-amber-300" : "text-slate-300"}`}
              >
                {outcome === "win" ? "🏆 WIN!" : "LOSE…"}
              </div>
              <p className="text-xs text-white/75">
                あなたのスコア {myScore} ／ CPU {cpuSnap?.score ?? 0}（{levelLabel}: {record.win}勝 {record.lose}敗）
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={startMatch}
                  className="rounded-full bg-cyan-500 px-5 py-2 text-sm font-black text-white hover:bg-cyan-400"
                >
                  もう一度
                </button>
                <button
                  type="button"
                  onClick={() => setStage("lobby")}
                  className="rounded-full bg-white/10 px-5 py-2 text-sm font-bold hover:bg-white/20"
                >
                  強さ変更
                </button>
                <button
                  type="button"
                  onClick={onExit}
                  className="rounded-full bg-white/10 px-5 py-2 text-sm font-bold hover:bg-white/20"
                >
                  ホームへ
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
