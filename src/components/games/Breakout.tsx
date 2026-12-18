"use client";
// ブロック崩し。マウス / タッチのドラッグ / ← → (A D) でパドルを動かし、クリック・タップ / スペースでボールを発射。
// - 全 5 ステージ・ライフ 3・ブロックを連続で壊すとコンボ倍率 (最大 x5。パドルに当たると途切れる)
// - 一部のブロックから「パドル拡大」「スロー」「ライフ+1」のアイテムが落ちる
// - Esc / P / タブを離れると一時停止。戦績は端末内のみ (全体ランキングには載せない)
import { useCallback, useEffect, useRef, useState } from "react";
import { Pause, Play, RotateCcw } from "lucide-react";
import { reportLocalGameResult } from "@/lib/gameStats";
import { playGameSfx } from "@/lib/gameSfx";

const W = 480;
const H = 640;
const COLS = 10;
const BRICK_W = W / COLS;
const BRICK_H = 24;
const TOP = 70;
const PADDLE_Y = H - 46;
const BALL_R = 7;
const ROW_COLORS = ["#f43f5e", "#fb923c", "#facc15", "#4ade80", "#38bdf8", "#a78bfa"];
const STAGES = 5;

type Brick = { x: number; y: number; hp: number; maxHp: number; color: string; item: ItemKind | null };
type ItemKind = "wide" | "slow" | "life";
type Drop = { x: number; y: number; kind: ItemKind };
type Status = "ready" | "playing" | "paused" | "over" | "cleared";

// 1 = 通常ブロック / 2 = 2 回で壊れる / 0 = なし。'#' 3 行目以降は stage ごとに増やす。
function makeBricks(stage: number): Brick[] {
  const bricks: Brick[] = [];
  const rows = Math.min(6, 3 + stage);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < COLS; c++) {
      let present = true;
      if (stage === 2) present = (r + c) % 2 === 0 || r === 0;
      if (stage === 3) present = c !== 4 && c !== 5 || r < 2;
      if (stage === 4) present = Math.abs(c - 4.5) + r < 8;
      if (!present) continue;
      const tough = stage >= 2 && (r === 0 || (stage >= 5 && r % 2 === 0));
      const hp = tough ? 2 : 1;
      const roll = (r * 31 + c * 17 + stage * 7) % 13;
      const item: ItemKind | null = roll === 0 ? "wide" : roll === 5 ? "slow" : roll === 9 && stage >= 2 ? "life" : null;
      bricks.push({ x: c * BRICK_W, y: TOP + r * BRICK_H, hp, maxHp: hp, color: ROW_COLORS[r % ROW_COLORS.length], item });
    }
  }
  return bricks;
}

type Game = {
  paddleX: number;
  paddleW: number;
  wideUntil: number;
  slowUntil: number;
  ball: { x: number; y: number; vx: number; vy: number; stuck: boolean };
  bricks: Brick[];
  drops: Drop[];
  score: number;
  lives: number;
  stage: number;
  combo: number;
  status: Status;
  particles: { x: number; y: number; vx: number; vy: number; life: number; color: string }[];
  keys: { left: boolean; right: boolean };
  now: number;
};

const baseSpeed = (stage: number) => 330 + (stage - 1) * 38;

function newGame(): Game {
  return {
    paddleX: W / 2,
    paddleW: 84,
    wideUntil: 0,
    slowUntil: 0,
    ball: { x: W / 2, y: PADDLE_Y - BALL_R - 1, vx: 0, vy: 0, stuck: true },
    bricks: makeBricks(1),
    drops: [],
    score: 0,
    lives: 3,
    stage: 1,
    combo: 0,
    status: "ready",
    particles: [],
    keys: { left: false, right: false },
    now: 0,
  };
}

export default function Breakout() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const gameRef = useRef<Game>(newGame());
  const [hud, setHud] = useState({ score: 0, lives: 3, stage: 1, status: "ready" as Status, best: 0, newBest: false });
  const reportedRef = useRef(false);

  const sync = useCallback(() => {
    const g = gameRef.current;
    setHud((h) => ({ ...h, score: g.score, lives: g.lives, stage: g.stage, status: g.status }));
  }, []);

  const readBest = () => {
    try {
      const raw = JSON.parse(localStorage.getItem("xcord.gamestats.v1") || "{}");
      const v = raw?.records?.["breakout:score"];
      return typeof v === "number" ? v : 0;
    } catch {
      return 0;
    }
  };

  const launch = useCallback(() => {
    const g = gameRef.current;
    if (g.status === "ready" || (g.status === "playing" && g.ball.stuck)) {
      const ang = (-Math.PI / 2) + (Math.random() - 0.5) * 0.7;
      const sp = baseSpeed(g.stage);
      g.ball.vx = Math.cos(ang) * sp;
      g.ball.vy = Math.sin(ang) * sp;
      g.ball.stuck = false;
      g.status = "playing";
      playGameSfx("tap");
      sync();
    } else if (g.status === "paused") {
      g.status = "playing";
      sync();
    }
  }, [sync]);

  const togglePause = useCallback(() => {
    const g = gameRef.current;
    if (g.status === "playing") g.status = "paused";
    else if (g.status === "paused") g.status = "playing";
    sync();
  }, [sync]);

  const restart = useCallback(() => {
    gameRef.current = newGame();
    reportedRef.current = false;
    setHud({ score: 0, lives: 3, stage: 1, status: "ready", best: readBest(), newBest: false });
  }, []);

  // 進行中ランのリスタート。開始済みなら放棄敗北として記録してから戻す
  // (負け逃げ防止。未開始・終了後はそのまま)。
  const requestRestart = () => {
    const g = gameRef.current;
    const inProgress = (g.status === "playing" || g.status === "paused") && (g.score > 0 || g.stage > 1 || g.lives < 3 || !g.ball.stuck);
    if (inProgress && !window.confirm("いまのランをやめて最初からやり直しますか？（敗北として記録されます）")) return;
    if (inProgress && !reportedRef.current) {
      reportedRef.current = true;
      reportLocalGameResult("breakout", "lose", { record: { key: "breakout:score", value: g.score } });
    }
    restart();
  };


  useEffect(() => {
    setHud((h) => ({ ...h, best: readBest() }));
  }, []);

  // メインループ。
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    ctx.scale(dpr, dpr);
    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    let raf = 0;
    let last = performance.now();

    const finish = (g: Game) => {
      g.status = "over";
      if (reportedRef.current) return;
      reportedRef.current = true;
      // ステージ 4 に到達 (= 3 ステージ以上クリア) したら勝ち扱い。
      const result = g.stage >= 4 ? "win" : "lose";
      const o = reportLocalGameResult("breakout", result, { record: { key: "breakout:score", value: g.score } });
      playGameSfx(o.newRecord ? "record" : result === "win" ? "win" : "lose");
      setHud((h) => ({ ...h, newBest: o.newRecord, best: Math.max(h.best, g.score) }));
    };

    const loseBall = (g: Game) => {
      g.lives -= 1;
      g.combo = 0;
      playGameSfx("bad");
      if (g.lives <= 0) {
        finish(g);
      } else {
        g.ball = { x: g.paddleX, y: PADDLE_Y - BALL_R - 1, vx: 0, vy: 0, stuck: true };
        g.status = "playing";
      }
      sync();
    };

    const burst = (g: Game, x: number, y: number, color: string) => {
      if (reduceMotion) return;
      for (let i = 0; i < 8; i++) {
        const a = Math.random() * Math.PI * 2;
        const s = 60 + Math.random() * 140;
        g.particles.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: 0.45, color });
      }
    };

    const step = (g: Game, dt: number) => {
      g.now += dt;
      const pw = g.now < g.wideUntil ? 132 : 84;
      g.paddleW += (pw - g.paddleW) * Math.min(1, dt * 12);
      const move = (g.keys.right ? 1 : 0) - (g.keys.left ? 1 : 0);
      if (move) g.paddleX = Math.max(g.paddleW / 2, Math.min(W - g.paddleW / 2, g.paddleX + move * 520 * dt));
      const b = g.ball;
      if (b.stuck) {
        b.x = g.paddleX;
        b.y = PADDLE_Y - BALL_R - 1;
      } else {
        const slow = g.now < g.slowUntil ? 0.65 : 1;
        // 1 フレームで壁抜けしないよう細かく刻む。
        const sub = Math.ceil((Math.hypot(b.vx, b.vy) * dt * slow) / 6) || 1;
        for (let s = 0; s < sub && g.status === "playing"; s++) {
          b.x += (b.vx * dt * slow) / sub;
          b.y += (b.vy * dt * slow) / sub;
          if (b.x < BALL_R) { b.x = BALL_R; b.vx = Math.abs(b.vx); playGameSfx("bounce"); }
          if (b.x > W - BALL_R) { b.x = W - BALL_R; b.vx = -Math.abs(b.vx); playGameSfx("bounce"); }
          if (b.y < BALL_R) { b.y = BALL_R; b.vy = Math.abs(b.vy); playGameSfx("bounce"); }
          // パドル
          if (b.vy > 0 && b.y + BALL_R >= PADDLE_Y && b.y + BALL_R <= PADDLE_Y + 16 && Math.abs(b.x - g.paddleX) <= g.paddleW / 2 + BALL_R) {
            const off = Math.max(-1, Math.min(1, (b.x - g.paddleX) / (g.paddleW / 2)));
            const sp = Math.min(baseSpeed(g.stage) * 1.35, Math.hypot(b.vx, b.vy) * 1.012);
            const ang = -Math.PI / 2 + off * 1.1;
            b.vx = Math.cos(ang) * sp;
            b.vy = Math.sin(ang) * sp;
            b.y = PADDLE_Y - BALL_R;
            g.combo = 0;
            playGameSfx("bounce");
          }
          // ブロック
          for (const br of g.bricks) {
            if (br.hp <= 0) continue;
            const nx = Math.max(br.x, Math.min(b.x, br.x + BRICK_W));
            const ny = Math.max(br.y, Math.min(b.y, br.y + BRICK_H));
            const dx = b.x - nx;
            const dy = b.y - ny;
            if (dx * dx + dy * dy > BALL_R * BALL_R) continue;
            // 重なりの浅い軸で反射する。
            const overlapX = Math.min(b.x + BALL_R - br.x, br.x + BRICK_W - (b.x - BALL_R));
            const overlapY = Math.min(b.y + BALL_R - br.y, br.y + BRICK_H - (b.y - BALL_R));
            if (overlapX < overlapY) {
              const dir = b.x < br.x + BRICK_W / 2 ? -1 : 1;
              b.vx = dir * Math.abs(b.vx);
              b.x = dir < 0 ? br.x - BALL_R : br.x + BRICK_W + BALL_R;
            } else {
              const dir = b.y < br.y + BRICK_H / 2 ? -1 : 1;
              b.vy = dir * Math.abs(b.vy);
              b.y = dir < 0 ? br.y - BALL_R : br.y + BRICK_H + BALL_R;
            }
            br.hp -= 1;
            if (br.hp <= 0) {
              g.combo = Math.min(5, g.combo + 1);
              g.score += 10 * g.stage * g.combo;
              burst(g, br.x + BRICK_W / 2, br.y + BRICK_H / 2, br.color);
              if (br.item) g.drops.push({ x: br.x + BRICK_W / 2, y: br.y + BRICK_H / 2, kind: br.item });
              playGameSfx("break");
            } else {
              g.score += 5;
              playGameSfx("bounce");
            }
            sync();
            break;
          }
          if (b.y - BALL_R > H) {
            loseBall(g);
            break;
          }
        }
      }
      // アイテム
      for (const d of g.drops) d.y += 150 * dt;
      g.drops = g.drops.filter((d) => {
        if (d.y > PADDLE_Y - 8 && d.y < PADDLE_Y + 18 && Math.abs(d.x - g.paddleX) < g.paddleW / 2 + 12) {
          if (d.kind === "wide") g.wideUntil = g.now + 12;
          if (d.kind === "slow") g.slowUntil = g.now + 8;
          if (d.kind === "life") g.lives = Math.min(5, g.lives + 1);
          g.score += 50;
          playGameSfx("pop");
          sync();
          return false;
        }
        return d.y < H + 20;
      });
      for (const p of g.particles) {
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.life -= dt;
      }
      g.particles = g.particles.filter((p) => p.life > 0);
      // ステージクリア
      if (g.status === "playing" && g.bricks.every((x) => x.hp <= 0)) {
        playGameSfx("win");
        if (g.stage >= STAGES) {
          g.score += g.lives * 200;
          g.status = "cleared";
          if (!reportedRef.current) {
            reportedRef.current = true;
            const o = reportLocalGameResult("breakout", "win", { record: { key: "breakout:score", value: g.score } });
            setHud((h) => ({ ...h, newBest: o.newRecord, best: Math.max(h.best, g.score) }));
          }
        } else {
          g.stage += 1;
          g.bricks = makeBricks(g.stage);
          g.drops = [];
          g.combo = 0;
          g.ball = { x: g.paddleX, y: PADDLE_Y - BALL_R - 1, vx: 0, vy: 0, stuck: true };
        }
        sync();
      }
    };

    const draw = (g: Game) => {
      const bg = ctx.createLinearGradient(0, 0, 0, H);
      bg.addColorStop(0, "#14122e");
      bg.addColorStop(1, "#0a0918");
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, W, H);
      for (const br of g.bricks) {
        if (br.hp <= 0) continue;
        ctx.globalAlpha = br.maxHp > 1 && br.hp === 1 ? 0.6 : 1;
        ctx.fillStyle = br.color;
        ctx.beginPath();
        ctx.roundRect(br.x + 1.5, br.y + 1.5, BRICK_W - 3, BRICK_H - 3, 5);
        ctx.fill();
        ctx.fillStyle = "rgba(255,255,255,0.28)";
        ctx.fillRect(br.x + 4, br.y + 3.5, BRICK_W - 8, 3);
        if (br.maxHp > 1) {
          ctx.strokeStyle = "rgba(255,255,255,0.7)";
          ctx.lineWidth = 2;
          ctx.stroke();
        }
        if (br.item) {
          ctx.fillStyle = "rgba(255,255,255,0.9)";
          ctx.beginPath();
          ctx.arc(br.x + BRICK_W / 2, br.y + BRICK_H / 2 + 2, 2.6, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.globalAlpha = 1;
      }
      for (const p of g.particles) {
        ctx.globalAlpha = Math.max(0, p.life / 0.45);
        ctx.fillStyle = p.color;
        ctx.fillRect(p.x - 2, p.y - 2, 4, 4);
      }
      ctx.globalAlpha = 1;
      for (const d of g.drops) {
        ctx.fillStyle = d.kind === "life" ? "#fb7185" : d.kind === "wide" ? "#38bdf8" : "#a3e635";
        ctx.beginPath();
        ctx.roundRect(d.x - 14, d.y - 9, 28, 18, 9);
        ctx.fill();
        ctx.fillStyle = "#0b1020";
        ctx.font = "bold 12px system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(d.kind === "life" ? "+1" : d.kind === "wide" ? "W" : "S", d.x, d.y + 4);
      }
      // パドル
      const px = g.paddleX - g.paddleW / 2;
      const pg = ctx.createLinearGradient(0, PADDLE_Y, 0, PADDLE_Y + 14);
      pg.addColorStop(0, "#e0e7ff");
      pg.addColorStop(1, g.now < g.wideUntil ? "#38bdf8" : "#818cf8");
      ctx.fillStyle = pg;
      ctx.beginPath();
      ctx.roundRect(px, PADDLE_Y, g.paddleW, 14, 7);
      ctx.fill();
      // ボール
      ctx.shadowColor = "rgba(255,255,255,0.7)";
      ctx.shadowBlur = 12;
      ctx.fillStyle = "#fff";
      ctx.beginPath();
      ctx.arc(g.ball.x, g.ball.y, BALL_R, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;
      if (g.combo >= 2) {
        ctx.fillStyle = "rgba(250,204,21,0.95)";
        ctx.font = "900 20px system-ui, sans-serif";
        ctx.textAlign = "left";
        ctx.fillText(`COMBO x${g.combo}`, 12, H - 14);
      }
    };

    const frame = (t: number) => {
      const dt = Math.min(0.033, (t - last) / 1000);
      last = t;
      const g = gameRef.current;
      if (g.status === "playing" || g.status === "ready") step(g, dt);
      draw(g);
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);

    const onBlur = () => {
      const g = gameRef.current;
      // blur 中に keyup を取りこぼすと移動キーが張り付くため必ず解除する。
      g.keys.left = false;
      g.keys.right = false;
      if (g.status === "playing" && !g.ball.stuck) {
        g.status = "paused";
        sync();
      }
    };
    const onVis = () => {
      if (document.hidden) onBlur();
    };
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [sync]);

  // キーボード。
  useEffect(() => {
    const set = (e: KeyboardEvent, down: boolean) => {
      const g = gameRef.current;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (e.key === "ArrowLeft" || e.key === "a" || e.key === "A") { g.keys.left = down; e.preventDefault(); }
      else if (e.key === "ArrowRight" || e.key === "d" || e.key === "D") { g.keys.right = down; e.preventDefault(); }
      else if (down && (e.key === " " || e.key === "ArrowUp")) { e.preventDefault(); launch(); }
      else if (down && (e.key === "Escape" || e.key === "p" || e.key === "P")) togglePause();
    };
    const kd = (e: KeyboardEvent) => set(e, true);
    const ku = (e: KeyboardEvent) => set(e, false);
    window.addEventListener("keydown", kd);
    window.addEventListener("keyup", ku);
    return () => {
      window.removeEventListener("keydown", kd);
      window.removeEventListener("keyup", ku);
    };
  }, [launch, togglePause]);

  const pointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const g = gameRef.current;
    const x = ((e.clientX - r.left) / r.width) * W;
    g.paddleX = Math.max(g.paddleW / 2, Math.min(W - g.paddleW / 2, x));
  };

  return (
    <div className="mx-auto w-full max-w-[480px] select-none space-y-3">
      <div className="flex items-center justify-between gap-2 text-sm font-black tabular-nums text-white">
        <span className="rounded-xl bg-white/10 px-3 py-1.5">スコア {hud.score}</span>
        <span className="rounded-xl bg-white/10 px-3 py-1.5">ステージ {hud.stage}/{STAGES}</span>
        <span className="rounded-xl bg-white/10 px-3 py-1.5" aria-label={`ライフ ${hud.lives}`}>{"♥".repeat(Math.max(0, hud.lives)) || "—"}</span>
        <button
          type="button"
          onClick={requestRestart}
          aria-label="最初からやり直す"
          title="最初からやり直す"
          className="game-btn-ghost rounded-xl p-2"
        >
          <RotateCcw size={16} />
        </button>
        <button
          type="button"
          onClick={togglePause}
          disabled={hud.status === "over" || hud.status === "cleared" || hud.status === "ready"}
          aria-label={hud.status === "paused" ? "再開" : "一時停止"}
          className="game-btn-ghost rounded-xl p-2 disabled:opacity-40"
        >
          {hud.status === "paused" ? <Play size={16} /> : <Pause size={16} />}
        </button>
      </div>
      <div className="relative overflow-hidden rounded-2xl ring-1 ring-white/20 shadow-[0_14px_36px_rgba(0,0,0,0.45)]">
        <canvas
          ref={canvasRef}
          className="block h-auto w-full touch-none"
          style={{ aspectRatio: `${W} / ${H}` }}
          aria-label="ブロック崩しの画面"
          onPointerMove={pointerMove}
          onPointerDown={(e) => {
            pointerMove(e);
            launch();
          }}
        />
        {(hud.status === "ready" || hud.status === "paused" || hud.status === "over" || hud.status === "cleared") && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-slate-950/65 p-4 text-center backdrop-blur-[2px]">
            {hud.status === "ready" && (
              <>
                <p className="text-2xl font-black text-white">ブロック崩し</p>
                <p className="text-sm text-white/80">マウス・指でパドルを動かし、クリック・タップで発射<br />キーボード: ← → / スペース</p>
                {hud.best > 0 && <p className="text-xs font-bold text-amber-300">ベスト {hud.best}</p>}
                <button type="button" onClick={launch} className="game-btn-primary rounded-xl px-6 py-2.5 text-sm font-black">スタート</button>
              </>
            )}
            {hud.status === "paused" && (
              <>
                <p className="text-2xl font-black text-white">一時停止</p>
                <button type="button" onClick={launch} className="game-btn-primary rounded-xl px-6 py-2.5 text-sm font-black">つづける</button>
                <button type="button" onClick={requestRestart} className="game-btn-ghost inline-flex items-center gap-1.5 rounded-xl px-5 py-2 text-sm font-black">
                  <RotateCcw size={15} /> 最初からやり直す
                </button>
              </>
            )}
            {(hud.status === "over" || hud.status === "cleared") && (
              <>
                <p className="text-2xl font-black text-white">{hud.status === "cleared" ? "全ステージクリア！" : "ゲームオーバー"}</p>
                <p className="text-lg font-black text-amber-300">スコア {hud.score}</p>
                {hud.newBest && <p className="rounded-full bg-amber-400/20 px-3 py-1 text-xs font-black text-amber-300">自己ベスト更新！</p>}
                <button type="button" onClick={restart} className="game-btn-primary inline-flex items-center gap-1.5 rounded-xl px-6 py-2.5 text-sm font-black">
                  <RotateCcw size={16} /> もう一度
                </button>
              </>
            )}
          </div>
        )}
      </div>
      <p className="text-center text-xs text-white/55">アイテム: W=パドル拡大 / S=スロー / +1=ライフ。連続でブロックを壊すとコンボ倍率が上がります。</p>
    </div>
  );
}
