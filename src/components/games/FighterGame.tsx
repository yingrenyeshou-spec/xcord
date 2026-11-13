"use client";
// スマブラ風 対戦アクションの基盤 UI。
// ロジックは src/lib/fighterEngine.ts (DOM 非依存 / 120Hz 固定ステップ)。
// ここは「入力 → ステップ → Canvas 描画 → HUD」だけを担当する。
// - ローカル 2P (同じキーボード) / CPU 対戦
// - ストック制・ダメージ % による吹っ飛び・場外 KO・復帰
// - オンライン対戦への拡張点: inputs をソケットから差し替えるだけで動くよう
//   stepMatch(state, dt, [p1, p2]) の形に固定してある。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ATTACKS, EMPTY_INPUT, STAGES, createMatch, cpuInput, damageColor, drainEvents, getStage,
  hitboxCenter, stepMatch, type CpuLevel, type FighterInput, type MatchState,
} from "@/lib/fighterEngine";
import { reportGameResult } from "@/lib/gameStats";

type Mode = "cpu" | "two";
type Phase = "ready" | "fight" | "result";

const P1_KEYS = { left: "KeyA", right: "KeyD", jump: "KeyW", shield: "KeyS", attack: "KeyF", down: "KeyS" };
const P2_KEYS = { left: "ArrowLeft", right: "ArrowRight", jump: "ArrowUp", shield: "ArrowDown", attack: "Slash", down: "ArrowDown" };

const STAGE_W = 1280;
const STAGE_H = 720;

function drawStage(ctx: CanvasRenderingContext2D, stageId: string, t: number, shake: number) {
  const stage = getStage(stageId);
  ctx.save();
  if (shake > 0.01) {
    ctx.translate((Math.random() - 0.5) * 22 * shake, (Math.random() - 0.5) * 22 * shake);
  }
  const grad = ctx.createLinearGradient(0, 0, 0, STAGE_H);
  if (stage.theme === "dusk") {
    grad.addColorStop(0, "#1b1740");
    grad.addColorStop(0.45, "#3b2a63");
    grad.addColorStop(0.75, "#7a4a74");
    grad.addColorStop(1, "#241b3c");
  } else if (stage.theme === "sky") {
    grad.addColorStop(0, "#0d2a4a");
    grad.addColorStop(0.5, "#1c5b86");
    grad.addColorStop(1, "#0b1b2e");
  } else {
    grad.addColorStop(0, "#2a0e12");
    grad.addColorStop(0.5, "#7a2413");
    grad.addColorStop(1, "#180708");
  }
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, STAGE_W, STAGE_H);

  // 背景の光 (ゆっくり動かして奥行きを出す)
  for (let i = 0; i < 5; i++) {
    const x = ((i * 293 + t * (12 + i * 5)) % (STAGE_W + 400)) - 200;
    const y = 90 + i * 62;
    const g = ctx.createRadialGradient(x, y, 0, x, y, 210);
    g.addColorStop(0, "rgba(255,255,255,0.09)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, 210, 0, Math.PI * 2);
    ctx.fill();
  }

  for (const p of stage.platforms) {
    const r = 14;
    ctx.beginPath();
    ctx.moveTo(p.x + r, p.y);
    ctx.lineTo(p.x + p.w - r, p.y);
    ctx.quadraticCurveTo(p.x + p.w, p.y, p.x + p.w, p.y + r);
    ctx.lineTo(p.x + p.w, p.y + p.h - r);
    ctx.quadraticCurveTo(p.x + p.w, p.y + p.h, p.x + p.w - r, p.y + p.h);
    ctx.lineTo(p.x + r, p.y + p.h);
    ctx.quadraticCurveTo(p.x, p.y + p.h, p.x, p.y + p.h - r);
    ctx.lineTo(p.x, p.y + r);
    ctx.quadraticCurveTo(p.x, p.y, p.x + r, p.y);
    ctx.closePath();
    if (p.oneWay) {
      ctx.fillStyle = "rgba(140,190,255,0.22)";
      ctx.fill();
      ctx.strokeStyle = "rgba(190,225,255,0.75)";
      ctx.lineWidth = 3;
      ctx.stroke();
    } else {
      ctx.fillStyle = stage.theme === "ember" ? "rgba(60,22,18,0.95)" : "rgba(22,18,44,0.95)";
      ctx.fill();
      ctx.strokeStyle = stage.theme === "ember" ? "rgba(255,150,80,0.65)" : "rgba(150,170,255,0.5)";
      ctx.lineWidth = 4;
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawFighter(
  ctx: CanvasRenderingContext2D,
  f: MatchState["fighters"][number],
  color: string,
  t: number,
) {
  if (f.stocks <= 0) return;
  if (f.respawn > 0) {
    // 復帰待ちは半透明の輪だけ描く
    ctx.save();
    ctx.globalAlpha = 0.35;
    ctx.strokeStyle = color;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(f.x + f.w / 2, f.y + f.h / 2, 30, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    return;
  }
  ctx.save();
  if (f.invuln > 0) ctx.globalAlpha = 0.45 + Math.sin(t * 30) * 0.25;
  const cx = f.x + f.w / 2;
  const cy = f.y + f.h / 2;
  const bob = f.grounded ? Math.sin(t * 9) * 1.5 : 0;

  // 影
  if (f.grounded) {
    ctx.fillStyle = "rgba(0,0,0,0.35)";
    ctx.beginPath();
    ctx.ellipse(cx, f.y + f.h + 4, f.w * 0.55, 7, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  // 体
  const bodyGrad = ctx.createLinearGradient(cx - f.w / 2, f.y, cx + f.w / 2, f.y + f.h);
  bodyGrad.addColorStop(0, color);
  bodyGrad.addColorStop(1, "#ffffff");
  ctx.fillStyle = f.flashing > 0 ? "#ffffff" : bodyGrad;
  ctx.beginPath();
  const r = 16;
  const x = f.x;
  const y = f.y + bob;
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + f.w - r, y);
  ctx.quadraticCurveTo(x + f.w, y, x + f.w, y + r);
  ctx.lineTo(x + f.w, y + f.h - r);
  ctx.quadraticCurveTo(x + f.w, y + f.h, x + f.w - r, y + f.h);
  ctx.lineTo(x + r, y + f.h);
  ctx.quadraticCurveTo(x, y + f.h, x, y + f.h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
  ctx.fill();

  // 目 (向き)
  ctx.fillStyle = "#141226";
  const eyeY = y + f.h * 0.34;
  for (let i = 0; i < 2; i++) {
    ctx.beginPath();
    ctx.arc(cx + f.facing * (6 + i * 11) - (f.facing > 0 ? 0 : 11), eyeY, 3.4, 0, Math.PI * 2);
    ctx.fill();
  }

  // 攻撃の腕 / 判定の可視化
  if (f.attack) {
    const def = ATTACKS[f.attack.kind];
    const hb = hitboxCenter(f, def);
    const inActive = f.attack.t >= def.startup && f.attack.t <= def.startup + def.active;
    const prog = Math.min(1, f.attack.t / (def.startup + def.active + def.recovery));
    ctx.save();
    ctx.globalAlpha = inActive ? 0.9 : 0.35;
    ctx.strokeStyle = f.attack.kind === "special" ? "#ffd60a" : inActive ? "#ffffff" : "rgba(255,255,255,0.5)";
    ctx.lineWidth = inActive ? 7 : 4;
    ctx.beginPath();
    ctx.arc(cx, hb.y, 22 + prog * 26, (-0.9 + f.facing) * 0.5, (0.9 + f.facing) * 0.5);
    ctx.stroke();
    if (inActive) {
      const g = ctx.createRadialGradient(hb.x, hb.y, 0, hb.x, hb.y, def.radius);
      g.addColorStop(0, "rgba(255,255,255,0.55)");
      g.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(hb.x, hb.y, def.radius, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // シールド
  if (f.shield < 100 && f.grounded) {
    ctx.save();
    ctx.globalAlpha = 0.16 + (100 - f.shield) / 320;
    ctx.fillStyle = "#67e8f9";
    ctx.beginPath();
    ctx.ellipse(cx, cy, f.w * 0.85, f.h * 0.62, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();
}

export default function FighterGame() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const matchRef = useRef<MatchState>(createMatch({ stageId: STAGES[0].id }));
  const keysRef = useRef<Set<string>>(new Set());
  const touchRef = useRef<FighterInput>({ ...EMPTY_INPUT });
  const rafRef = useRef<number | null>(null);
  const lastRef = useRef(0);
  const tRef = useRef(0);
  const reportedRef = useRef(false);
  const cpuRef = useRef<CpuLevel>("normal");
  const modeRef = useRef<Mode>("cpu");
  const pausedRef = useRef(false);
  const popRef = useRef<{ x: number; y: number; text: string; life: number; big: boolean }[]>([]);

  const [mode, setMode] = useState<Mode>("cpu");
  const [cpuLevel, setCpuLevel] = useState<CpuLevel>("normal");
  const [stageId, setStageId] = useState(STAGES[0].id);
  const [stocks, setStocks] = useState(3);
  const [phase, setPhase] = useState<Phase>("ready");
  const [paused, setPaused] = useState(false);
  const [hud, setHud] = useState(() => snapshot(createMatch({ stageId: STAGES[0].id })));

  function snapshot(m: MatchState) {
    return {
      p1: { damage: Math.round(m.fighters[0].damage), stocks: m.fighters[0].stocks },
      p2: { damage: Math.round(m.fighters[1].damage), stocks: m.fighters[1].stocks },
      over: m.over,
      winner: m.winner,
    };
  }

  const reset = useCallback(
    (nextStage = stageId, nextStocks = stocks, nextMode = modeRef.current) => {
      matchRef.current = createMatch({
        stageId: nextStage,
        p1Name: nextMode === "cpu" ? "あなた" : "プレイヤー1",
        p2Name: nextMode === "cpu" ? "CPU" : "プレイヤー2",
        stocks: nextStocks,
      });
      reportedRef.current = false;
      popRef.current = [];
      setHud(snapshot(matchRef.current));
      setPhase("fight");
    },
    [stageId, stocks],
  );

  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);
  useEffect(() => {
    cpuRef.current = cpuLevel;
  }, [cpuLevel]);
  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);

  // キーボード入力
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      const all = [...Object.values(P1_KEYS), ...Object.values(P2_KEYS)];
      if (all.includes(e.code)) e.preventDefault();
      keysRef.current.add(e.code);
    };
    const up = (e: KeyboardEvent) => keysRef.current.delete(e.code);
    const blur = () => keysRef.current.clear();
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, []);

  const readInputs = useCallback((): [FighterInput, FighterInput] => {
    const keys = keysRef.current;
    const t = touchRef.current;
    const p1: FighterInput = {
      left: keys.has(P1_KEYS.left) || t.left,
      right: keys.has(P1_KEYS.right) || t.right,
      jump: keys.has(P1_KEYS.jump) || t.jump,
      attack: keys.has(P1_KEYS.attack) || t.attack,
      down: keys.has(P1_KEYS.down),
      shield: keys.has(P1_KEYS.shield),
    };
    const m = matchRef.current;
    const p2: FighterInput =
      modeRef.current === "two"
        ? {
            left: keys.has(P2_KEYS.left),
            right: keys.has(P2_KEYS.right),
            jump: keys.has(P2_KEYS.jump),
            attack: keys.has(P2_KEYS.attack),
            down: keys.has(P2_KEYS.down),
            shield: keys.has(P2_KEYS.shield),
          }
        : cpuInput(m, m.fighters[1], cpuRef.current, tRef.current);
    return [p1, p2];
  }, []);

  // メインループ
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dpr = Math.min(2, typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1);
    canvas.width = STAGE_W * dpr;
    canvas.height = STAGE_H * dpr;
    ctx.scale(dpr, dpr);

    const render = () => {
      const m = matchRef.current;
      ctx.clearRect(0, 0, STAGE_W, STAGE_H);
      drawStage(ctx, m.stageId, m.time, m.shake);
      m.shake = Math.max(0, m.shake - 0.08);
      const colors = ["#7c5cff", "#ff5c8a"];
      m.fighters.forEach((f, i) => drawFighter(ctx, f, colors[i], m.time));

      // ダメージ数字
      popRef.current = popRef.current.filter((p) => p.life > 0);
      for (const p of popRef.current) {
        p.life -= 1;
        p.y -= 1.6;
        ctx.save();
        ctx.globalAlpha = Math.max(0, p.life / 60);
        ctx.font = `900 ${p.big ? 44 : 28}px system-ui, sans-serif`;
        ctx.textAlign = "center";
        ctx.lineWidth = 5;
        ctx.strokeStyle = "rgba(0,0,0,0.65)";
        ctx.strokeText(p.text, p.x, p.y);
        ctx.fillStyle = p.big ? "#ffd60a" : "#ffffff";
        ctx.fillText(p.text, p.x, p.y);
        ctx.restore();
      }
    };

    const loop = (now: number) => {
      rafRef.current = requestAnimationFrame(loop);
      const last = lastRef.current || now;
      const dt = now - last;
      lastRef.current = now;
      tRef.current += dt / 1000;
      const m = matchRef.current;
      if (!m.over && !pausedRef.current) {
        const inputs = readInputs();
        stepMatch(m, dt, inputs);
        const ev = drainEvents(m);
        for (const h of ev.hits) {
          popRef.current.push({ x: h.x, y: h.y - 10, text: `${h.damage}%`, life: 60, big: h.heavy });
        }
        for (const k of ev.kos) {
          popRef.current.push({ x: k.x, y: k.y, text: "KO!", life: 90, big: true });
        }
        if (m.over && !reportedRef.current) {
          reportedRef.current = true;
          setPhase("result");
          setHud(snapshot(m));
          const humanWon = modeRef.current === "cpu" ? m.winner === 1 : false;
          if (modeRef.current === "cpu") {
            reportGameResult("fighter", humanWon ? "win" : "lose", {
              cpuHard: humanWon && cpuRef.current === "hard",
              record: { key: "fighter:best_damage", value: Math.round(m.fighters[0].dealt) },
            });
          }
        }
      }
      render();
      // HUD は 10fps 程度で十分 (React 再描画を抑える)
      if (Math.floor(tRef.current * 10) % 2 === 0) {
        setHud((prev) => {
          const s = snapshot(matchRef.current);
          if (prev.p1.damage === s.p1.damage && prev.p2.damage === s.p2.damage && prev.p1.stocks === s.p1.stocks && prev.p2.stocks === s.p2.stocks && prev.over === s.over) return prev;
          return s;
        });
      }
    };
    rafRef.current = requestAnimationFrame(loop);
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      lastRef.current = 0;
    };
  }, [readInputs]);

  const start = () => {
    reset();
    setPaused(false);
  };

  const arena = useMemo(() => getStage(stageId), [stageId]);

  const touchBtn = (key: keyof FighterInput) => ({
    onPointerDown: (e: React.PointerEvent) => {
      e.preventDefault();
      touchRef.current = { ...touchRef.current, [key]: true };
    },
    onPointerUp: () => {
      touchRef.current = { ...touchRef.current, [key]: false };
    },
    onPointerLeave: () => {
      touchRef.current = { ...touchRef.current, [key]: false };
    },
  });

  return (
    <div className="space-y-3 select-none">
      {/* HUD */}
      <div className="flex items-stretch gap-2">
        {[
          { label: mode === "cpu" ? "あなた" : "P1", data: hud.p1, color: "#7c5cff" },
          { label: mode === "cpu" ? "CPU" : "P2", data: hud.p2, color: "#ff5c8a" },
        ].map((s, i) => (
          <div key={i} className="game-chip rounded-2xl px-3 py-2 flex-1 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold truncate">{s.label}</span>
              <span className="text-[11px] tabular-nums opacity-80">{"★".repeat(Math.max(0, s.data.stocks)) || "―"}</span>
            </div>
            <div className="text-2xl font-black tabular-nums leading-tight" style={{ color: damageColor(s.data.damage) }}>
              {s.data.damage}
              <span className="text-sm font-bold opacity-70">%</span>
            </div>
            <div className="h-1.5 rounded-full mt-1 overflow-hidden bg-black/30">
              <div
                className="h-full rounded-full transition-all"
                style={{ width: `${Math.min(100, s.data.damage / 2)}%`, background: s.color }}
              />
            </div>
          </div>
        ))}
      </div>

      {/* キャンバス */}
      <div className="relative rounded-3xl overflow-hidden game-shell ring-1 ring-white/15">
        <canvas ref={canvasRef} className="block w-full h-auto" style={{ aspectRatio: "16 / 9" }} />

        {phase === "ready" && (
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm flex flex-col items-center justify-center gap-3 p-4 text-center">
            <div className="text-white font-black text-xl">対戦の準備</div>
            <p className="text-white/70 text-xs max-w-sm">
              ステージ・人数・ストックを選んでスタート。相手のダメージ % が高いほど、ふっとびが大きくなります。
            </p>
            <button type="button" onClick={start} className="game-btn-primary px-6 py-2.5 rounded-xl font-bold">
              たたかう
            </button>
          </div>
        )}

        {phase === "result" && (
          <div className="absolute inset-0 bg-black/65 backdrop-blur-sm flex flex-col items-center justify-center gap-3 p-4 text-center">
            <div className="text-white font-black text-2xl">
              {mode === "cpu" ? (hud.winner === 1 ? "勝ち！" : "負け…") : `P${hud.winner} の勝ち！`}
            </div>
            <div className="text-white/70 text-xs tabular-nums">
              与ダメージ {Math.round(matchRef.current.fighters[0].dealt)}% ／ 被ダメージ {Math.round(matchRef.current.fighters[0].taken)}%
            </div>
            <div className="flex gap-2">
              <button type="button" onClick={start} className="game-btn-primary px-5 py-2 rounded-xl font-bold text-sm">
                もう一度
              </button>
              <button
                type="button"
                onClick={() => setPhase("ready")}
                className="game-btn-ghost px-5 py-2 rounded-xl font-bold text-sm"
              >
                設定に戻る
              </button>
            </div>
          </div>
        )}

        {paused && phase === "fight" && (
          <div className="absolute inset-0 bg-black/55 flex items-center justify-center">
            <span className="text-white font-black text-xl tracking-widest">PAUSE</span>
          </div>
        )}
      </div>

      {/* 操作説明 & 設定 */}
      <div className="grid gap-2 sm:grid-cols-2">
        <div className="game-chip rounded-2xl p-3 text-xs space-y-1">
          <div className="font-bold text-white/90">操作</div>
          <div className="text-white/75">P1: A / D 移動 ・ W ジャンプ ・ F 攻撃 ・ S シールド</div>
          <div className="text-white/75">P2: ← → 移動 ・ ↑ ジャンプ ・ / 攻撃 ・ ↓ シールド</div>
          <div className="text-white/50">空中で攻撃すると空中攻撃、走りながらだとダッシュ攻撃。</div>
        </div>
        <div className="game-chip rounded-2xl p-3 text-xs space-y-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-white/60">人数</span>
            {(["cpu", "two"] as Mode[]).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => {
                  setMode(m);
                  setPhase("ready");
                }}
                className={`px-2.5 py-1 rounded-full font-bold ${mode === m ? "bg-white text-slate-900" : "bg-white/10 text-white/80"}`}
              >
                {m === "cpu" ? "CPU対戦" : "2人対戦"}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-white/60">CPU</span>
            {(["easy", "normal", "hard"] as CpuLevel[]).map((l) => (
              <button
                key={l}
                type="button"
                disabled={mode !== "cpu"}
                onClick={() => setCpuLevel(l)}
                className={`px-2.5 py-1 rounded-full font-bold disabled:opacity-40 ${cpuLevel === l ? "bg-white text-slate-900" : "bg-white/10 text-white/80"}`}
              >
                {l === "easy" ? "よわい" : l === "normal" ? "ふつう" : "つよい"}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-white/60">ストック</span>
            {[1, 2, 3, 5].map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => setStocks(n)}
                className={`px-2.5 py-1 rounded-full font-bold ${stocks === n ? "bg-white text-slate-900" : "bg-white/10 text-white/80"}`}
              >
                {n}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-white/60">ステージ</span>
            {STAGES.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setStageId(s.id)}
                className={`px-2.5 py-1 rounded-full font-bold ${stageId === s.id ? "bg-white text-slate-900" : "bg-white/10 text-white/80"}`}
              >
                {s.name}
              </button>
            ))}
          </div>
          <div className="flex gap-2 pt-1">
            <button type="button" onClick={start} className="game-btn-primary px-3 py-1.5 rounded-lg font-bold text-xs">
              リスタート
            </button>
            <button
              type="button"
              onClick={() => setPaused((p) => !p)}
              className="game-btn-ghost px-3 py-1.5 rounded-lg font-bold text-xs"
            >
              {paused ? "再開" : "ポーズ"}
            </button>
          </div>
          <div className="text-white/40 text-[11px]">ステージ: {arena.name}（すり抜け足場あり）</div>
        </div>
      </div>

      {/* タッチ操作 (P1) */}
      <div className="grid grid-cols-4 gap-2 sm:hidden">
        {[
          { key: "left" as const, label: "◀" },
          { key: "right" as const, label: "▶" },
          { key: "jump" as const, label: "ジャンプ" },
          { key: "attack" as const, label: "攻撃" },
        ].map((b) => (
          <button
            key={b.key}
            type="button"
            {...touchBtn(b.key)}
            className="game-btn-ghost rounded-xl py-3 font-bold text-sm touch-none"
          >
            {b.label}
          </button>
        ))}
      </div>
    </div>
  );
}
