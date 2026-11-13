"use client";

import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { reportGameResult } from "@/lib/gameStats";
import {
  TILE,
  LEVEL_ROWS,
  GROUND_ROW,
  MARIO_LEVELS,
  ENEMY_SIZE,
  buildLevel,
  type BuiltLevel,
  type EnemyKind,
} from "@/lib/marioLevels";

// 画面サイズ (内部解像度。CSS で横幅いっぱいに伸ばす)
const VIEW_W = 960;
const VIEW_H = 480;

// 物理定数 (px, 秒)
const GRAV = 2000;
const JUMP_VEL = 640;
const JUMP_CUT_VY = -240; // ジャンプボタンを離したときの最低上昇速度
const MAX_FALL = 780;
const WALK_MAX = 175;
const RUN_MAX = 285;
const ACCEL = 1500;
const AIR_ACCEL = 1000;
const FRICTION = 1800;
const COYOTE = 0.1;
const JUMP_BUFFER = 0.12;
const SMALL_H = 28;
const BIG_H = 50;
const PLAYER_W = 22;
const START_LIVES = 3;
const COINS_PER_1UP = 100;

type Phase = "title" | "playing" | "paused" | "clear" | "gameover";

interface Player {
  x: number;
  y: number;
  vx: number;
  vy: number;
  w: number;
  h: number;
  big: boolean;
  onGround: boolean;
  coyote: number;
  jumpBuffer: number;
  facing: 1 | -1;
  invuln: number;
  runPhase: number;
  dead: boolean;
  deadT: number;
}

interface Enemy {
  kind: EnemyKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  w: number;
  h: number;
  alive: boolean;
  onGround: boolean;
  shell: boolean; // カメ: 甲羅状態
  shellMoving: boolean; // 甲羅が滑っている
  t: number;
  baseY: number; // 飛行型の上下運動の中心 y
}

interface Mushroom {
  x: number;
  y: number;
  vx: number;
  vy: number;
  w: number;
  h: number;
  rising: number; // ブロックから出てくる最中の残り時間
  active: boolean;
  onGround: boolean;
}

interface CoinEnt {
  x: number;
  y: number;
  taken: boolean;
  phase: number;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  color: string;
  grav: number;
}

interface FloatText {
  x: number;
  y: number;
  text: string;
  life: number;
  color: string;
}

interface Bump {
  tx: number;
  ty: number;
  t: number;
}

interface CoinPop {
  x: number;
  y: number;
  vy: number;
  t: number;
}

interface Squash {
  x: number;
  y: number;
  w: number;
  t: number;
}

interface World {
  level: BuiltLevel;
  grid: string[]; // 書き換え可能なコピー
  player: Player;
  enemies: Enemy[];
  mushrooms: Mushroom[];
  coins: CoinEnt[];
  particles: Particle[];
  texts: FloatText[];
  bumps: Bump[];
  pops: CoinPop[];
  squashes: Squash[];
  score: number;
  coinCount: number;
  lives: number;
  timeLeft: number;
  stageIdx: number;
  cameraX: number;
  flagPx: number; // 旗の x (px)。level.flagPx のコピー (毎フレーム参照するため)
  respawnX: number; // チェックポイント (未通過ならスタート地点) の x (px)
  respawnY: number; // チェックポイント (未通過ならスタート地点) の y (px)
  checkpointHit: boolean; // チェックポイントを通過したか
  time: number;
  stageT: number;
  clearing: boolean;
  clearT: number;
  clearPhase: number; // 0: 旗を滑り降りる, 1: 城へ歩く
  flagDrop: number;
  touchY: number;
  stompChain: number;
  input: { left: boolean; right: boolean; jump: boolean; run: boolean };
  jumpQueued: boolean;
  muted: boolean;
}

// ---- 効果音 (WebAudio の短いビープ音。失敗しても遊べる) ----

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

function tone(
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

type SfxName =
  | "jump"
  | "coin"
  | "stomp"
  | "bump"
  | "break"
  | "power"
  | "shrink"
  | "death"
  | "clear"
  | "kick"
  | "oneup";

function playSfx(muted: boolean, name: SfxName) {
  if (muted) return;
  const ctx = ensureAudio();
  if (!ctx) return;
  switch (name) {
    case "jump":
      tone(ctx, 280, 0.16, "square", 0.06, 620);
      break;
    case "coin":
      tone(ctx, 988, 0.07, "sine", 0.09);
      tone(ctx, 1319, 0.18, "sine", 0.09, undefined, 0.07);
      break;
    case "stomp":
      tone(ctx, 220, 0.12, "square", 0.08, 50);
      break;
    case "bump":
      tone(ctx, 130, 0.08, "square", 0.07);
      break;
    case "break":
      tone(ctx, 180, 0.15, "sawtooth", 0.07, 60);
      break;
    case "power":
      [523, 659, 784, 1047].forEach((f, i) => tone(ctx, f, 0.1, "square", 0.07, undefined, i * 0.07));
      break;
    case "shrink":
      tone(ctx, 600, 0.25, "square", 0.07, 120);
      break;
    case "death":
      [660, 550, 440, 330, 220].forEach((f, i) => tone(ctx, f, 0.12, "square", 0.07, undefined, i * 0.1));
      break;
    case "clear":
      [523, 659, 784, 1047, 784, 1047].forEach((f, i) =>
        tone(ctx, f, 0.12, "square", 0.07, undefined, i * 0.09),
      );
      break;
    case "kick":
      tone(ctx, 300, 0.08, "square", 0.07, 900);
      break;
    case "oneup":
      [659, 784, 1319, 1047, 1175, 1568].forEach((f, i) =>
        tone(ctx, f, 0.09, "square", 0.07, undefined, i * 0.08),
      );
      break;
  }
}

// ---- ワールド生成 ----

function makePlayer(spawnX: number, spawnY: number): Player {
  return {
    x: spawnX,
    y: spawnY,
    vx: 0,
    vy: 0,
    w: PLAYER_W,
    h: SMALL_H,
    big: false,
    onGround: false,
    coyote: 0,
    jumpBuffer: 0,
    facing: 1,
    invuln: 0,
    runPhase: 0,
    dead: false,
    deadT: 0,
  };
}

/** クリア済みステージの保存キー (ワールドマップ用)。 */
const CLEARED_KEY = "xcord.mario.cleared";

function createWorld(
  stageIdx: number,
  carry: { score: number; coins: number; lives: number },
  muted: boolean,
  respawn?: { x: number; y: number },
): World {
  const level = buildLevel(MARIO_LEVELS[stageIdx]);
  const enemies: Enemy[] = level.enemies.map((e) => {
    const size = ENEMY_SIZE[e.kind];
    return {
      kind: e.kind,
      x: e.x,
      y: e.y,
      vx: e.kind === "flyer" ? -70 : e.kind === "turtle" ? -55 : -45,
      vy: 0,
      w: size.w,
      h: size.h,
      alive: true,
      onGround: false,
      shell: false,
      shellMoving: false,
      t: Math.random() * 10,
      baseY: e.baseY,
    };
  });
  const coins: CoinEnt[] = level.coins.map((c, i) => ({ x: c.x, y: c.y, taken: false, phase: i * 0.35 }));
  return {
    level,
    grid: [...level.grid],
    player: makePlayer(respawn ? respawn.x : level.spawnX, respawn ? respawn.y : level.spawnY),
    enemies,
    mushrooms: [],
    coins,
    particles: [],
    texts: [],
    bumps: [],
    pops: [],
    squashes: [],
    score: carry.score,
    coinCount: carry.coins,
    lives: carry.lives,
    timeLeft: level.spec.timeLimit,
    stageIdx,
    cameraX: respawn
      ? Math.max(
          0,
          Math.min(respawn.x + PLAYER_W / 2 - VIEW_W * 0.42, level.width * TILE - VIEW_W),
        )
      : 0,
    flagPx: level.flagPx,
    respawnX: respawn ? respawn.x : level.spawnX,
    respawnY: respawn ? respawn.y : level.spawnY,
    checkpointHit: !!respawn,
    time: 0,
    stageT: respawn ? 2 : 0, // チェックポイント復活では開始バナーを出さない
    clearing: false,
    clearT: 0,
    clearPhase: 0,
    flagDrop: 0,
    touchY: 0,
    stompChain: 0,
    input: { left: false, right: false, jump: false, run: false },
    jumpQueued: false,
    muted,
  };
}

// ---- タイル衝突 ----

function tileAt(w: World, tx: number, ty: number): string {
  if (ty < 0) return ".";
  if (ty >= LEVEL_ROWS) return "#";
  if (tx < 0) return "#";
  if (tx >= w.level.width) return ".";
  const row = w.grid[ty];
  return row ? row[tx] ?? "." : ".";
}

function isSolid(ch: string): boolean {
  return ch === "#" || ch === "B" || ch === "?" || ch === "M" || ch === "=" || ch === "P" || ch === "U";
}

function setTile(w: World, tx: number, ty: number, ch: string) {
  if (ty < 0 || ty >= LEVEL_ROWS || tx < 0 || tx >= w.level.width) return;
  const row = w.grid[ty];
  w.grid[ty] = row.slice(0, tx) + ch + row.slice(tx + 1);
}

function rectsOverlap(
  ax: number,
  ay: number,
  aw: number,
  ah: number,
  bx: number,
  by: number,
  bw: number,
  bh: number,
): boolean {
  return ax < bx + bw && ax + aw > bx && ay < by + bh && ay + ah > by;
}

interface Movable {
  x: number;
  y: number;
  vx: number;
  vy: number;
  w: number;
  h: number;
}

/** X 移動 (8px 以下の刻みで衝突判定し、すり抜けを防ぐ)。壁に当たったら true。 */
function moveX(w: World, e: Movable, dt: number): boolean {
  const dx = e.vx * dt;
  if (dx === 0) return false;
  const steps = Math.max(1, Math.ceil(Math.abs(dx) / 8));
  const sx = dx / steps;
  let hit = false;
  for (let i = 0; i < steps; i++) {
    e.x += sx;
    const top = Math.floor(e.y / TILE);
    const bottom = Math.floor((e.y + e.h - 0.01) / TILE);
    if (sx > 0) {
      const tx = Math.floor((e.x + e.w) / TILE);
      for (let ty = top; ty <= bottom; ty++) {
        if (isSolid(tileAt(w, tx, ty))) {
          // 土管の角に足先が少しだけかかった場合は、上に乗り上げる (角で引っかからない)。
          // 12px 以下の段差だけ対象なので、土管の側面や 1 マス分の段差には影響しない。
          const tileTop = ty * TILE;
          const overlapBelow = e.y + e.h - tileTop;
          if (overlapBelow > 0 && overlapBelow <= 12) {
            e.y = tileTop - e.h;
            break;
          }
          e.x = tx * TILE - e.w - 0.01;
          hit = true;
          break;
        }
      }
    } else {
      const tx = Math.floor(e.x / TILE);
      for (let ty = top; ty <= bottom; ty++) {
        if (isSolid(tileAt(w, tx, ty))) {
          const tileTop = ty * TILE;
          const overlapBelow = e.y + e.h - tileTop;
          if (overlapBelow > 0 && overlapBelow <= 12) {
            e.y = tileTop - e.h;
            break;
          }
          e.x = (tx + 1) * TILE + 0.01;
          hit = true;
          break;
        }
      }
    }
    if (hit) break;
  }
  return hit;
}

/** Y 移動 (8px 以下の刻み)。着地・頭突きを返す。 */
function moveY(
  w: World,
  e: Movable,
  dt: number,
): { landed: boolean; bump: { tx: number; ty: number } | null } {
  const dy = e.vy * dt;
  let landed = false;
  let bump: { tx: number; ty: number } | null = null;
  if (dy === 0) return { landed, bump };
  const steps = Math.max(1, Math.ceil(Math.abs(dy) / 8));
  const sy = dy / steps;
  for (let i = 0; i < steps; i++) {
    e.y += sy;
    const left = Math.floor((e.x + 0.01) / TILE);
    const right = Math.floor((e.x + e.w - 0.01) / TILE);
    if (sy > 0) {
      const ty = Math.floor((e.y + e.h) / TILE);
      for (let tx = left; tx <= right; tx++) {
        if (isSolid(tileAt(w, tx, ty))) {
          e.y = ty * TILE - e.h;
          e.vy = 0;
          landed = true;
          break;
        }
      }
    } else {
      const ty = Math.floor(e.y / TILE);
      for (let tx = left; tx <= right; tx++) {
        if (isSolid(tileAt(w, tx, ty))) {
          e.y = (ty + 1) * TILE + 0.01;
          e.vy = 0;
          if (!bump) bump = { tx, ty };
          break;
        }
      }
    }
    if (landed || bump) break;
  }
  return { landed, bump };
}

// ---- ゲームプレイ ----

function addScore(w: World, n: number, x?: number, y?: number, text?: string) {
  w.score += n;
  if (x !== undefined && y !== undefined) {
    w.texts.push({ x, y, text: text ?? `+${n}`, life: 1, color: "#fff" });
  }
}

function collectCoin(w: World, x: number, y: number) {
  w.coinCount += 1;
  addScore(w, 100, x, y, "+100");
  playSfx(w.muted, "coin");
  for (let i = 0; i < 6; i++) {
    w.particles.push({
      x,
      y,
      vx: (Math.random() - 0.5) * 160,
      vy: -Math.random() * 160 - 40,
      life: 0.5,
      maxLife: 0.5,
      size: 3,
      color: "#ffd94a",
      grav: 300,
    });
  }
  if (w.coinCount >= COINS_PER_1UP) {
    w.coinCount -= COINS_PER_1UP;
    w.lives += 1;
    w.texts.push({
      x: w.player.x + w.player.w / 2,
      y: w.player.y - 20,
      text: "1UP!",
      life: 1.4,
      color: "#7CFC00",
    });
    playSfx(w.muted, "oneup");
  }
}

function spawnMushroom(w: World, tx: number, ty: number) {
  w.mushrooms.push({
    x: tx * TILE + 3,
    y: ty * TILE - 4, // ブロックの中からせり上がる
    vx: 90,
    vy: 0,
    w: 26,
    h: 26,
    rising: 0.5,
    active: true,
    onGround: false,
  });
  playSfx(w.muted, "power");
}

/** 頭突きしたブロックの効果。 */
function activateBlock(w: World, tx: number, ty: number) {
  const ch = tileAt(w, tx, ty);
  const p = w.player;
  if (ch === "?") {
    setTile(w, tx, ty, "U");
    w.bumps.push({ tx, ty, t: 0 });
    w.pops.push({ x: tx * TILE + TILE / 2, y: ty * TILE - 8, vy: -420, t: 0 });
    collectCoin(w, tx * TILE + TILE / 2, ty * TILE - 10);
  } else if (ch === "M") {
    setTile(w, tx, ty, "U");
    w.bumps.push({ tx, ty, t: 0 });
    spawnMushroom(w, tx, ty);
  } else if (ch === "B") {
    if (p.big) {
      setTile(w, tx, ty, ".");
      addScore(w, 50, tx * TILE + 16, ty * TILE, "+50");
      playSfx(w.muted, "break");
      for (let i = 0; i < 4; i++) {
        w.particles.push({
          x: tx * TILE + 8 + (i % 2) * 16,
          y: ty * TILE + 8 + Math.floor(i / 2) * 16,
          vx: i % 2 === 0 ? -90 : 90,
          vy: -260 - i * 30,
          life: 0.7,
          maxLife: 0.7,
          size: 7,
          color: "#c96a2e",
          grav: 1400,
        });
      }
    } else {
      w.bumps.push({ tx, ty, t: 0 });
      playSfx(w.muted, "bump");
    }
  } else {
    playSfx(w.muted, "bump");
  }
}

/** 敵を踏んだときの処理。 */
function stompEnemy(w: World, e: Enemy) {
  const p = w.player;
  const bounce = w.input.jump ? -560 : -400;
  if (e.kind === "turtle" && !e.shell) {
    // 甲羅になる
    e.shell = true;
    e.shellMoving = false;
    e.vx = 0;
    e.y += e.h - 20;
    e.h = 20;
    addScore(w, 100, e.x + e.w / 2, e.y, "+100");
    playSfx(w.muted, "stomp");
    p.vy = bounce;
    return;
  }
  if (e.shell) {
    if (e.shellMoving) {
      e.shellMoving = false;
      e.vx = 0;
      addScore(w, 100, e.x + e.w / 2, e.y, "+100");
    } else {
      e.shellMoving = true;
      e.vx = (p.x + p.w / 2 < e.x + e.w / 2 ? 1 : -1) * 330;
      addScore(w, 100, e.x + e.w / 2, e.y, "+100");
      playSfx(w.muted, "kick");
    }
    playSfx(w.muted, "stomp");
    p.vy = bounce;
    return;
  }
  // 通常の敵: 倒す (連続踏みで得点アップ)
  w.stompChain = Math.min(w.stompChain + 1, 4);
  const pts = 100 * 2 ** (w.stompChain - 1);
  addScore(w, pts, e.x + e.w / 2, e.y, `+${pts}`);
  w.squashes.push({ x: e.x, y: e.y + e.h - 8, w: e.w, t: 0 });
  for (let i = 0; i < 8; i++) {
    w.particles.push({
      x: e.x + e.w / 2,
      y: e.y + e.h / 2,
      vx: (Math.random() - 0.5) * 200,
      vy: -Math.random() * 180 - 20,
      life: 0.45,
      maxLife: 0.45,
      size: 3,
      color: "#fff",
      grav: 500,
    });
  }
  e.alive = false;
  playSfx(w.muted, "stomp");
  p.vy = bounce;
}

function hurtPlayer(w: World) {
  const p = w.player;
  if (p.invuln > 0 || p.dead) return;
  if (p.big) {
    p.big = false;
    p.y += BIG_H - SMALL_H;
    p.h = SMALL_H;
    p.invuln = 2;
    playSfx(w.muted, "shrink");
  } else {
    die(w);
  }
}

function die(w: World) {
  const p = w.player;
  if (p.dead) return;
  p.dead = true;
  p.deadT = 0;
  p.vy = -560;
  p.vx = 0;
  playSfx(w.muted, "death");
}

function startClear(w: World) {
  if (w.clearing) return;
  w.clearing = true;
  w.clearT = 0;
  w.clearPhase = 0;
  w.flagDrop = 0;
  const p = w.player;
  w.touchY = p.y;
  p.x = w.flagPx + 14 - p.w - 2; // 旗の左側にくっつく
  p.vx = 0;
  p.vy = 0;
  playSfx(w.muted, "clear");
}

function finishClear(w: World): { heightBonus: number; timeBonus: number } {
  const groundY = GROUND_ROW * TILE;
  const topY = 2 * TILE;
  const frac = Math.max(0, Math.min(1, (groundY - w.touchY) / (groundY - topY)));
  const heightBonus = 100 + Math.round(frac * 1900);
  const timeBonus = Math.max(0, Math.ceil(w.timeLeft)) * 10;
  w.score += heightBonus + timeBonus;
  return { heightBonus, timeBonus };
}

function updateFx(w: World, dt: number) {
  for (const pt of w.particles) {
    pt.life -= dt;
    pt.vy += pt.grav * dt;
    pt.x += pt.vx * dt;
    pt.y += pt.vy * dt;
  }
  w.particles = w.particles.filter((pt) => pt.life > 0);
  for (const t of w.texts) {
    t.life -= dt;
    t.y -= 32 * dt;
  }
  w.texts = w.texts.filter((t) => t.life > 0);
  for (const b of w.bumps) b.t += dt;
  w.bumps = w.bumps.filter((b) => b.t < 0.25);
  for (const cp of w.pops) {
    cp.t += dt;
    cp.vy += 1400 * dt;
    cp.y += cp.vy * dt;
  }
  w.pops = w.pops.filter((cp) => cp.t < 0.7);
  for (const s of w.squashes) s.t += dt;
  w.squashes = w.squashes.filter((s) => s.t < 0.3);
}

// ---- メイン更新 ----

function update(
  w: World,
  dt: number,
  onClear: (info: { heightBonus: number; timeBonus: number }) => void,
  onDeath: () => void,
) {
  w.time += dt;
  w.stageT += dt;
  updateFx(w, dt);
  const p = w.player;

  // 死亡アニメ
  if (p.dead) {
    p.deadT += dt;
    p.vy = Math.min(p.vy + GRAV * dt, MAX_FALL);
    p.y += p.vy * dt;
    if (p.deadT > 2.4) onDeath();
    return;
  }

  // クリア演出
  if (w.clearing) {
    w.clearT += dt;
    const groundY = GROUND_ROW * TILE;
    if (w.clearPhase === 0) {
      p.y = Math.min(p.y + 150 * dt, groundY - p.h);
      w.flagDrop = Math.min(w.flagDrop + 150 * dt, groundY - 3 * TILE);
      if (p.y + p.h >= groundY - 0.5) {
        p.y = groundY - p.h;
        w.clearPhase = 1;
        w.clearT = 0;
      }
    } else {
      p.x += 90 * dt;
      p.runPhase += dt * 10;
      if (w.clearT > 1.4) {
        onClear(finishClear(w));
      }
    }
    return;
  }

  // タイマー
  w.timeLeft -= dt;
  if (w.timeLeft <= 0) {
    w.timeLeft = 0;
    die(w);
    return;
  }

  // ジャンプ入力 (バッファ + コヨーテタイム)
  if (w.jumpQueued) {
    p.jumpBuffer = JUMP_BUFFER;
    w.jumpQueued = false;
  }
  if (p.jumpBuffer > 0) p.jumpBuffer -= dt;
  if (p.coyote > 0) p.coyote -= dt;
  if (p.invuln > 0) p.invuln -= dt;

  // 横移動
  const inp = w.input;
  const maxSpeed = inp.run ? RUN_MAX : WALK_MAX;
  const accel = p.onGround ? ACCEL : AIR_ACCEL;
  if (inp.left && !inp.right) {
    p.vx = Math.max(p.vx - accel * dt, -maxSpeed);
    p.facing = -1;
  } else if (inp.right && !inp.left) {
    p.vx = Math.min(p.vx + accel * dt, maxSpeed);
    p.facing = 1;
  } else if (p.onGround) {
    const s = Math.sign(p.vx);
    p.vx -= s * FRICTION * dt;
    if (Math.sign(p.vx) !== s) p.vx = 0;
  }

  // ジャンプ
  if (p.jumpBuffer > 0 && (p.onGround || p.coyote > 0)) {
    p.vy = -JUMP_VEL;
    p.onGround = false;
    p.coyote = 0;
    p.jumpBuffer = 0;
    playSfx(w.muted, "jump");
  }

  // 重力 + 移動
  p.vy = Math.min(p.vy + GRAV * dt, MAX_FALL);
  const vyBefore = p.vy;
  p.onGround = false;
  moveX(w, p, dt);
  if (p.x < 0) p.x = 0;
  const maxX = w.level.width * TILE - p.w;
  if (p.x > maxX) p.x = maxX;
  const res = moveY(w, p, dt);
  if (res.landed) {
    p.onGround = true;
    p.coyote = COYOTE;
    w.stompChain = 0;
    if (vyBefore > 520) {
      for (let i = 0; i < 6; i++) {
        w.particles.push({
          x: p.x + p.w / 2 + (Math.random() - 0.5) * 20,
          y: p.y + p.h - 2,
          vx: (Math.random() - 0.5) * 120,
          vy: -Math.random() * 60 - 10,
          life: 0.35,
          maxLife: 0.35,
          size: 3,
          color: "#e8d8b0",
          grav: 400,
        });
      }
    }
  }
  if (res.bump) activateBlock(w, res.bump.tx, res.bump.ty);
  if (p.onGround && Math.abs(p.vx) > 20) p.runPhase += dt * Math.abs(p.vx) * 0.06;

  // 敵の更新
  for (const e of w.enemies) {
    if (!e.alive) continue;
    e.t += dt;
    if (e.kind === "flyer") {
      e.x += e.vx * dt;
      e.y = e.baseY - e.h / 2 + Math.sin(e.t * 2.4) * 36;
      if (e.x < w.cameraX - 120 || e.x > w.level.width * TILE) e.alive = false;
      continue;
    }
    e.vy = Math.min(e.vy + GRAV * dt, MAX_FALL);
    e.onGround = false;
    const hitWall = moveX(w, e, dt);
    if (hitWall) e.vx = -e.vx;
    const r = moveY(w, e, dt);
    if (r.landed) e.onGround = true;
    if (e.onGround && !e.shellMoving) {
      const aheadX = e.vx > 0 ? e.x + e.w + 2 : e.x - 2;
      const belowTy = Math.floor((e.y + e.h + 4) / TILE);
      if (!isSolid(tileAt(w, Math.floor(aheadX / TILE), belowTy))) e.vx = -e.vx;
    }
    if (e.y > LEVEL_ROWS * TILE + 80) e.alive = false;
  }
  // 滑る甲羅が敵を倒す
  for (const s of w.enemies) {
    if (!s.alive || !s.shell || !s.shellMoving) continue;
    for (const e of w.enemies) {
      if (!e.alive || e === s || e.shell) continue;
      if (rectsOverlap(s.x, s.y, s.w, s.h, e.x, e.y, e.w, e.h)) {
        e.alive = false;
        w.squashes.push({ x: e.x, y: e.y + e.h - 8, w: e.w, t: 0 });
        addScore(w, 100, e.x + e.w / 2, e.y, "+100");
        playSfx(w.muted, "stomp");
      }
    }
  }
  w.enemies = w.enemies.filter((e) => e.alive);

  // プレイヤーと敵の接触
  for (const e of w.enemies) {
    if (!e.alive) continue;
    if (!rectsOverlap(p.x, p.y, p.w, p.h, e.x, e.y, e.w, e.h)) continue;
    const stomp = p.vy > 0 && p.y + p.h - e.y < 16;
    if (stomp) {
      stompEnemy(w, e);
    } else if (e.shell && !e.shellMoving) {
      e.shellMoving = true;
      e.vx = (p.x + p.w / 2 < e.x + e.w / 2 ? 1 : -1) * 330;
      playSfx(w.muted, "kick");
    } else {
      hurtPlayer(w);
    }
    if (p.dead) return;
  }

  // キノコ
  for (const m of w.mushrooms) {
    if (!m.active) continue;
    if (m.rising > 0) {
      m.rising -= dt;
      m.y -= 44 * dt;
      continue;
    }
    m.vy = Math.min(m.vy + GRAV * dt, MAX_FALL);
    m.onGround = false;
    const hitWall = moveX(w, m, dt);
    if (hitWall) m.vx = -m.vx;
    const r = moveY(w, m, dt);
    if (r.landed) m.onGround = true;
    if (m.onGround) {
      const aheadX = m.vx > 0 ? m.x + m.w + 2 : m.x - 2;
      const belowTy = Math.floor((m.y + m.h + 4) / TILE);
      if (!isSolid(tileAt(w, Math.floor(aheadX / TILE), belowTy))) m.vx = -m.vx;
    }
    if (m.y > LEVEL_ROWS * TILE + 80) m.active = false;
    if (rectsOverlap(p.x, p.y, p.w, p.h, m.x, m.y, m.w, m.h)) {
      m.active = false;
      addScore(w, 1000, m.x, m.y, "+1000");
      playSfx(w.muted, "power");
      if (!p.big) {
        p.big = true;
        p.y -= BIG_H - SMALL_H;
        p.h = BIG_H;
      }
      for (let i = 0; i < 10; i++) {
        w.particles.push({
          x: p.x + p.w / 2,
          y: p.y + p.h / 2,
          vx: (Math.random() - 0.5) * 220,
          vy: -Math.random() * 200 - 40,
          life: 0.5,
          maxLife: 0.5,
          size: 3,
          color: "#ff8fb0",
          grav: 400,
        });
      }
    }
  }
  w.mushrooms = w.mushrooms.filter((m) => m.active);

  // コイン
  for (const c of w.coins) {
    if (c.taken) continue;
    if (rectsOverlap(p.x, p.y, p.w, p.h, c.x - 10, c.y - 10, 20, 20)) {
      c.taken = true;
      collectCoin(w, c.x, c.y);
    }
  }

  // ゴール
  if (!w.clearing && p.x + p.w >= w.flagPx + 10) startClear(w);

  // チェックポイント (中間の旗を越えると、やられたときここから復活する)
  const cp = w.level.checkpointPx;
  if (cp != null && !w.checkpointHit && p.x + p.w >= cp) {
    w.checkpointHit = true;
    w.respawnX = cp;
    w.respawnY = GROUND_ROW * TILE - SMALL_H;
    w.texts.push({
      x: cp,
      y: GROUND_ROW * TILE - 110,
      text: "チェックポイント！",
      life: 1.4,
      color: "#7CFC00",
    });
    for (let i = 0; i < 12; i++) {
      w.particles.push({
        x: cp + (Math.random() - 0.5) * 24,
        y: GROUND_ROW * TILE - 60 - Math.random() * 60,
        vx: (Math.random() - 0.5) * 80,
        vy: -Math.random() * 120 - 20,
        life: 0.6,
        maxLife: 0.6,
        size: 3,
        color: "#4ade80",
        grav: 200,
      });
    }
    playSfx(w.muted, "power");
  }

  // 穴に落ちた
  if (p.y > LEVEL_ROWS * TILE + 40) die(w);

  // カメラ
  const target = Math.max(
    0,
    Math.min(p.x + p.w / 2 - VIEW_W * 0.42, w.level.width * TILE - VIEW_W),
  );
  w.cameraX += (target - w.cameraX) * Math.min(1, dt * 8);
}

// ---- 描画 (すべてオリジナルのキャンバス描画) ----

function hash2(x: number, y: number): number {
  const h = (x * 374761393 + y * 668265263) ^ (x * y * 974634211);
  return ((h >>> 0) % 1000) / 1000;
}

function drawClouds(ctx: CanvasRenderingContext2D, w: World, nowSec: number) {
  const levelPx = w.level.width * TILE;
  ctx.fillStyle = "rgba(255,255,255,0.92)";
  for (let i = 0; i < 6; i++) {
    const baseX = i * 340 + 80;
    const wx = ((baseX + nowSec * 14) % (levelPx + 360)) - 180;
    const sx = wx - w.cameraX * 0.35;
    const sy = 44 + (i % 3) * 38;
    if (sx < -120 || sx > VIEW_W + 120) continue;
    ctx.beginPath();
    ctx.ellipse(sx, sy, 34, 16, 0, 0, Math.PI * 2);
    ctx.ellipse(sx + 26, sy + 4, 24, 12, 0, 0, Math.PI * 2);
    ctx.ellipse(sx - 26, sy + 5, 22, 11, 0, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawHills(ctx: CanvasRenderingContext2D, w: World) {
  const groundY = GROUND_ROW * TILE;
  ctx.fillStyle = "#58b368";
  for (let hx = 0; hx < w.level.width; hx += 26) {
    const sx = hx * TILE - w.cameraX * 0.5;
    if (sx < -220 || sx > VIEW_W + 220) continue;
    const hh = 64 + (hx % 3) * 22;
    ctx.beginPath();
    ctx.ellipse(sx, groundY + 2, 110, hh, 0, Math.PI, 0);
    ctx.fill();
  }
  // 茂み (地面に沿う)
  ctx.fillStyle = "#3f9e4d";
  for (let bx = 8; bx < w.level.width; bx += 22) {
    const sx = bx * TILE - w.cameraX;
    if (sx < -140 || sx > VIEW_W + 140) continue;
    ctx.beginPath();
    ctx.ellipse(sx, groundY, 44, 18, 0, Math.PI, 0);
    ctx.ellipse(sx + 30, groundY, 30, 13, 0, Math.PI, 0);
    ctx.ellipse(sx - 30, groundY, 28, 12, 0, Math.PI, 0);
    ctx.fill();
  }
}

function drawTile(
  ctx: CanvasRenderingContext2D,
  ch: string,
  px: number,
  py: number,
  tx: number,
  ty: number,
  nowSec: number,
) {
  switch (ch) {
    case "#": {
      // 地面
      ctx.fillStyle = "#c17a3a";
      ctx.fillRect(px, py, TILE, TILE);
      if (ty === GROUND_ROW) {
        ctx.fillStyle = "#4caf50";
        ctx.fillRect(px, py, TILE, 10);
        ctx.fillStyle = "#388e3c";
        ctx.fillRect(px, py + 8, TILE, 2);
      }
      ctx.fillStyle = "#8a5220";
      const r = hash2(tx, ty);
      ctx.fillRect(px + 6 + r * 14, py + 14, 4, 4);
      ctx.fillRect(px + 4 + ((r * 7) % 1) * 18, py + 22, 3, 3);
      break;
    }
    case "B": {
      // レンガ
      ctx.fillStyle = "#c96a2e";
      ctx.fillRect(px, py, TILE, TILE);
      ctx.strokeStyle = "#7a3c14";
      ctx.lineWidth = 2;
      ctx.strokeRect(px + 1, py + 1, TILE - 2, TILE - 2);
      ctx.beginPath();
      ctx.moveTo(px, py + TILE / 2);
      ctx.lineTo(px + TILE, py + TILE / 2);
      ctx.moveTo(px + (ty % 2 === 0 ? TILE / 2 : TILE / 4), py);
      ctx.lineTo(px + (ty % 2 === 0 ? TILE / 2 : TILE / 4), py + TILE / 2);
      ctx.moveTo(px + (ty % 2 === 0 ? TILE / 4 : TILE / 2), py + TILE / 2);
      ctx.lineTo(px + (ty % 2 === 0 ? TILE / 4 : TILE / 2), py + TILE);
      ctx.stroke();
      break;
    }
    case "?":
    case "M": {
      // はてなブロック (キノコ入りも見た目は同じ)
      const pulse = Math.sin(nowSec * 3 + tx * 0.7) > 0.3;
      ctx.fillStyle = pulse ? "#ffd23d" : "#f8b800";
      ctx.fillRect(px, py, TILE, TILE);
      ctx.strokeStyle = "#8a5a00";
      ctx.lineWidth = 2;
      ctx.strokeRect(px + 1, py + 1, TILE - 2, TILE - 2);
      ctx.fillStyle = "#8a5a00";
      ctx.beginPath();
      ctx.arc(px + 5, py + 5, 1.8, 0, Math.PI * 2);
      ctx.arc(px + TILE - 5, py + 5, 1.8, 0, Math.PI * 2);
      ctx.arc(px + 5, py + TILE - 5, 1.8, 0, Math.PI * 2);
      ctx.arc(px + TILE - 5, py + TILE - 5, 1.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#7a4d00";
      ctx.font = "bold 20px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("?", px + TILE / 2, py + TILE / 2 + 1);
      break;
    }
    case "U": {
      // 使い済みブロック
      ctx.fillStyle = "#9c5a24";
      ctx.fillRect(px, py, TILE, TILE);
      ctx.strokeStyle = "#6e3d16";
      ctx.lineWidth = 2;
      ctx.strokeRect(px + 1, py + 1, TILE - 2, TILE - 2);
      ctx.fillStyle = "#6e3d16";
      ctx.beginPath();
      ctx.arc(px + 9, py + 9, 1.8, 0, Math.PI * 2);
      ctx.arc(px + 23, py + 9, 1.8, 0, Math.PI * 2);
      ctx.arc(px + 9, py + 23, 1.8, 0, Math.PI * 2);
      ctx.arc(px + 23, py + 23, 1.8, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case "=": {
      // かたいブロック
      ctx.fillStyle = "#8d9bb5";
      ctx.fillRect(px, py, TILE, TILE);
      ctx.strokeStyle = "#5a6a86";
      ctx.lineWidth = 2;
      ctx.strokeRect(px + 1, py + 1, TILE - 2, TILE - 2);
      ctx.strokeStyle = "rgba(255,255,255,0.4)";
      ctx.beginPath();
      ctx.moveTo(px + 4, py + 8);
      ctx.lineTo(px + TILE - 4, py + 8);
      ctx.stroke();
      break;
    }
    default:
      break;
  }
}

function drawTiles(ctx: CanvasRenderingContext2D, w: World, nowSec: number) {
  const cam = w.cameraX;
  const tx0 = Math.max(0, Math.floor(cam / TILE) - 1);
  const tx1 = Math.min(w.level.width - 1, Math.ceil((cam + VIEW_W) / TILE) + 1);
  for (let ty = 0; ty < LEVEL_ROWS; ty++) {
    for (let tx = tx0; tx <= tx1; tx++) {
      const ch = w.grid[ty][tx];
      if (ch === ".") continue;
      const px = tx * TILE - cam;
      const py = ty * TILE;
      let offY = 0;
      for (const b of w.bumps) {
        if (b.tx === tx && b.ty === ty) {
          offY = -7 * Math.sin(Math.PI * Math.min(1, b.t / 0.25));
          break;
        }
      }
      if (ch === "P") {
        // 土管: 一番上の段だけ縁を広く描く
        const above = tileAt(w, tx, ty - 1);
        ctx.fillStyle = "#27ae4f";
        ctx.fillRect(px, py + offY, TILE, TILE);
        ctx.fillStyle = "#7be495";
        ctx.fillRect(px + 4, py + offY, 6, TILE);
        ctx.fillStyle = "#157a33";
        ctx.fillRect(px + TILE - 8, py + offY, 6, TILE);
        ctx.strokeStyle = "#0d5c26";
        ctx.lineWidth = 2;
        ctx.strokeRect(px + 1, py + offY + 1, TILE - 2, TILE - 2);
        if (above !== "P") {
          ctx.fillStyle = "#27ae4f";
          ctx.fillRect(px - 3, py + offY, TILE + 6, 12);
          ctx.fillStyle = "#7be495";
          ctx.fillRect(px + 1, py + offY, 6, 12);
          ctx.fillStyle = "#157a33";
          ctx.fillRect(px + TILE - 5, py + offY, 6, 12);
          ctx.strokeStyle = "#0d5c26";
          ctx.strokeRect(px - 3, py + offY, TILE + 6, 12);
        }
        continue;
      }
      drawTile(ctx, ch, px, py + offY, tx, ty, nowSec);
    }
  }
}

function drawCastle(ctx: CanvasRenderingContext2D, x: number, groundY: number) {
  ctx.fillStyle = "#d98a4a";
  ctx.fillRect(x, groundY - 64, 96, 64);
  for (let i = 0; i < 3; i++) ctx.fillRect(x + 6 + i * 30, groundY - 76, 18, 12);
  ctx.fillRect(x + 34, groundY - 96, 28, 32);
  ctx.fillRect(x + 30, groundY - 106, 36, 10);
  ctx.fillStyle = "#5a3a1a";
  ctx.beginPath();
  ctx.arc(x + 48, groundY, 12, Math.PI, 0);
  ctx.fill();
  ctx.fillRect(x + 36, groundY - 12, 24, 12);
  ctx.fillStyle = "#3a2a1a";
  ctx.fillRect(x + 14, groundY - 44, 10, 12);
  ctx.fillRect(x + 72, groundY - 44, 10, 12);
  ctx.fillStyle = "#9aa5b1";
  ctx.fillRect(x + 47, groundY - 122, 2, 16);
  ctx.fillStyle = "#e52521";
  ctx.beginPath();
  ctx.moveTo(x + 49, groundY - 122);
  ctx.lineTo(x + 49, groundY - 112);
  ctx.lineTo(x + 63, groundY - 117);
  ctx.closePath();
  ctx.fill();
}

function drawFlagAndCastle(ctx: CanvasRenderingContext2D, w: World) {
  const cam = w.cameraX;
  const poleX = w.flagPx + 14 - cam;
  const topY = 2 * TILE;
  const groundY = GROUND_ROW * TILE;
  if (poleX >= -60 && poleX <= VIEW_W + 60) {
    ctx.fillStyle = "#9aa5b1";
    ctx.fillRect(poleX - 2, topY, 4, groundY - topY);
    ctx.fillStyle = "#ffd94a";
    ctx.beginPath();
    ctx.arc(poleX, topY - 4, 6, 0, Math.PI * 2);
    ctx.fill();
    const fy = topY + 12 + w.flagDrop;
    ctx.fillStyle = "#2fae4e";
    ctx.beginPath();
    ctx.moveTo(poleX - 2, fy);
    ctx.lineTo(poleX - 2, fy + 22);
    ctx.lineTo(poleX - 28, fy + 11);
    ctx.closePath();
    ctx.fill();
  }
  const castleX = w.flagPx + 4 * TILE - cam;
  if (castleX > -140 && castleX < VIEW_W + 40) drawCastle(ctx, castleX, groundY);
}

function drawCheckpoint(ctx: CanvasRenderingContext2D, w: World) {
  const cp = w.level.checkpointPx;
  if (cp == null) return;
  const cam = w.cameraX;
  const poleX = cp - cam;
  const topY = GROUND_ROW * TILE - 3 * TILE;
  const groundY = GROUND_ROW * TILE;
  if (poleX < -60 || poleX > VIEW_W + 60) return;
  const hit = w.checkpointHit;
  // 旗竿 (ゴール旗より 1 マス低い)
  ctx.fillStyle = "#9aa5b1";
  ctx.fillRect(poleX - 2, topY, 4, groundY - topY);
  ctx.fillStyle = "#ffd94a";
  ctx.beginPath();
  ctx.arc(poleX, topY - 4, 5, 0, Math.PI * 2);
  ctx.fill();
  // 旗 (通過前はグレー、通過後は緑)
  ctx.fillStyle = hit ? "#22c55e" : "#94a3b8";
  ctx.beginPath();
  ctx.moveTo(poleX + 2, topY + 8);
  ctx.lineTo(poleX + 2, topY + 26);
  ctx.lineTo(poleX + 24, topY + 17);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#5a3a1a";
  ctx.fillRect(poleX - 8, groundY - 6, 16, 6);
}

function drawCoin(ctx: CanvasRenderingContext2D, x: number, y: number, nowSec: number, phase: number) {
  const s = Math.abs(Math.cos(nowSec * 4 + phase));
  const wdt = 4 + 8 * s;
  ctx.fillStyle = "#c99300";
  ctx.beginPath();
  ctx.ellipse(x, y, wdt, 12, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#ffd94a";
  ctx.beginPath();
  ctx.ellipse(x, y, Math.max(2, wdt - 2), 9, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#fff3a0";
  ctx.fillRect(x - 1, y - 6, 2, 8);
}

function drawGoomba(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, t: number) {
  const wob = Math.sin(t * 10) * 1.5;
  ctx.fillStyle = "#3a2408";
  ctx.beginPath();
  ctx.ellipse(x + 7 + wob, y + h - 2, 6, 3.5, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(x + w - 7 - wob, y + h - 2, 6, 3.5, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#a85b16";
  ctx.beginPath();
  ctx.ellipse(x + w / 2, y + h / 2 + 1, w / 2, h / 2 - 1, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.ellipse(x + w / 2 - 5, y + 9, 4, 5, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(x + w / 2 + 5, y + 9, 4, 5, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#222";
  ctx.beginPath();
  ctx.arc(x + w / 2 - 4, y + 10, 2, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x + w / 2 + 6, y + 10, 2, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#3a2408";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(x + w / 2 - 9, y + 2);
  ctx.lineTo(x + w / 2 - 2, y + 5);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x + w / 2 + 9, y + 2);
  ctx.lineTo(x + w / 2 + 2, y + 5);
  ctx.stroke();
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.moveTo(x + w / 2 - 4, y + h - 8);
  ctx.lineTo(x + w / 2 - 1, y + h - 8);
  ctx.lineTo(x + w / 2 - 2.5, y + h - 4);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(x + w / 2 + 2, y + h - 8);
  ctx.lineTo(x + w / 2 + 5, y + h - 8);
  ctx.lineTo(x + w / 2 + 3.5, y + h - 4);
  ctx.closePath();
  ctx.fill();
}

function drawTurtle(ctx: CanvasRenderingContext2D, x: number, y: number, e: Enemy) {
  const w = e.w;
  const h = e.h;
  const dir = e.vx >= 0 ? 1 : -1;
  if (e.shell) {
    // 甲羅だけ
    ctx.fillStyle = "#1f9e4d";
    ctx.beginPath();
    ctx.ellipse(x + w / 2, y + h, w / 2, h, 0, Math.PI, 0);
    ctx.fill();
    ctx.strokeStyle = "#0d5c26";
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = "#fff";
    ctx.beginPath();
    ctx.arc(x + w / 2, y + 4, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#e8f5e9";
    ctx.fillRect(x + 2, y + h - 4, w - 4, 4);
    return;
  }
  const wob = Math.sin(e.t * 8) * 2;
  // 足
  ctx.fillStyle = "#e8b93c";
  ctx.beginPath();
  ctx.ellipse(x + 7 + wob, y + h - 2, 5, 3, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(x + w - 7 - wob, y + h - 2, 5, 3, 0, 0, Math.PI * 2);
  ctx.fill();
  // 甲羅
  ctx.fillStyle = "#1f9e4d";
  ctx.beginPath();
  ctx.ellipse(x + w / 2, y + h - 8, w / 2, h / 2 - 2, 0, Math.PI, 0);
  ctx.fill();
  ctx.strokeStyle = "#0d5c26";
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.arc(x + w / 2, y + 6, 3, 0, Math.PI * 2);
  ctx.fill();
  // 頭 (進行方向側)
  const hx = dir > 0 ? x + w - 2 : x + 2;
  ctx.fillStyle = "#ffe9b0";
  ctx.beginPath();
  ctx.arc(hx, y + h - 14, 7, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#222";
  ctx.beginPath();
  ctx.arc(hx + dir * 2, y + h - 16, 1.8, 0, Math.PI * 2);
  ctx.fill();
}

function drawFlyer(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, t: number) {
  const flap = Math.sin(t * 12) * 0.5;
  ctx.fillStyle = "#7b5cff";
  ctx.save();
  ctx.translate(x + 6, y + h / 2);
  ctx.rotate(-0.4 - flap);
  ctx.beginPath();
  ctx.ellipse(0, 0, 12, 5, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  ctx.save();
  ctx.translate(x + w - 6, y + h / 2);
  ctx.rotate(0.4 + flap);
  ctx.beginPath();
  ctx.ellipse(0, 0, 12, 5, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  ctx.fillStyle = "#8e44ad";
  ctx.beginPath();
  ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#ff9f1a";
  ctx.beginPath();
  ctx.moveTo(x + 2, y + h / 2 - 2);
  ctx.lineTo(x + 2, y + h / 2 + 4);
  ctx.lineTo(x - 6, y + h / 2 + 1);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.arc(x + 9, y + h / 2 - 3, 3.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#222";
  ctx.beginPath();
  ctx.arc(x + 8, y + h / 2 - 3, 1.8, 0, Math.PI * 2);
  ctx.fill();
}

function drawMushroom(ctx: CanvasRenderingContext2D, x: number, y: number) {
  ctx.fillStyle = "#fff3d6";
  ctx.fillRect(x + 6, y + 12, 14, 14);
  ctx.fillStyle = "#e52521";
  ctx.beginPath();
  ctx.ellipse(x + 13, y + 13, 13, 11, 0, Math.PI, 0);
  ctx.fill();
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.arc(x + 8, y + 7, 3, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x + 18, y + 5, 2.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x + 20, y + 11, 2, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#222";
  ctx.beginPath();
  ctx.arc(x + 9, y + 19, 1.8, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x + 17, y + 19, 1.8, 0, Math.PI * 2);
  ctx.fill();
}

function drawPlayer(ctx: CanvasRenderingContext2D, w: World, nowSec: number) {
  const p = w.player;
  if (p.invuln > 0 && Math.floor(nowSec * 14) % 2 === 0) return; // やられ後の点滅
  const px = p.x - w.cameraX;
  const py = p.y;
  const h = p.h;
  const s = h / 28; // 小さい状態を基準にした倍率
  const cx = px + p.w / 2;
  ctx.save();
  ctx.translate(cx, py);
  ctx.scale(p.facing, 1);
  const legSwing = p.onGround && Math.abs(p.vx) > 20 ? Math.sin(p.runPhase) * 3 * s : 0;
  const air = !p.onGround;
  // 靴
  ctx.fillStyle = "#6b3f17";
  if (air) {
    ctx.fillRect(-7 * s, h - 6 * s, 7 * s, 4 * s);
    ctx.fillRect(0, h - 8 * s, 7 * s, 4 * s);
  } else {
    ctx.fillRect(-8 * s + legSwing, h - 4 * s, 7 * s, 4 * s);
    ctx.fillRect(1 * s - legSwing, h - 4 * s, 7 * s, 4 * s);
  }
  // 脚 (オーバーオール)
  ctx.fillStyle = "#2b5cff";
  if (air) {
    ctx.fillRect(-6 * s, h - 12 * s, 5 * s, 7 * s);
    ctx.fillRect(1 * s, h - 12 * s, 5 * s, 7 * s);
  } else {
    ctx.fillRect(-6 * s + legSwing * 0.7, h - 12 * s, 5 * s, 8 * s);
    ctx.fillRect(1 * s - legSwing * 0.7, h - 12 * s, 5 * s, 8 * s);
  }
  // 体 (シャツ + オーバーオール)
  ctx.fillStyle = "#e52521";
  ctx.fillRect(-9 * s, h * 0.42, 18 * s, h * 0.22);
  ctx.fillStyle = "#2b5cff";
  ctx.fillRect(-8 * s, h * 0.55, 16 * s, h * 0.2);
  // 腕
  ctx.fillStyle = "#e52521";
  ctx.fillRect(-11 * s, h * 0.44, 3 * s, h * 0.16);
  ctx.fillRect(8 * s, h * 0.44, 3 * s, h * 0.16);
  // 顔
  ctx.fillStyle = "#ffcf9e";
  ctx.fillRect(-8 * s, h * 0.08, 16 * s, h * 0.34);
  // ヒゲ
  ctx.fillStyle = "#3a2408";
  ctx.fillRect(1 * s, h * 0.3, 7 * s, 2.5 * s);
  // 目
  ctx.fillStyle = "#222";
  ctx.fillRect(3 * s, h * 0.16, 2.5 * s, 3.5 * s);
  // 帽子
  ctx.fillStyle = "#e52521";
  ctx.beginPath();
  ctx.arc(0, h * 0.1, 8 * s, Math.PI, 0);
  ctx.fill();
  ctx.fillRect(-9 * s, h * 0.08, 18 * s, 2.5 * s);
  ctx.fillRect(4 * s, h * 0.08, 7 * s, 2.5 * s); // つば
  // 帽子の白丸
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.arc(-1 * s, h * 0.02, 3 * s, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function draw(ctx: CanvasRenderingContext2D, w: World, nowSec: number, phase: Phase) {
  const cam = w.cameraX;
  // 空
  const sky = ctx.createLinearGradient(0, 0, 0, VIEW_H);
  sky.addColorStop(0, "#4f9fe0");
  sky.addColorStop(0.65, "#8ec9ee");
  sky.addColorStop(1, "#d8f2fd");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, VIEW_W, VIEW_H);
  // 太陽
  ctx.fillStyle = "rgba(255,243,160,0.4)";
  ctx.beginPath();
  ctx.arc(VIEW_W - 88, 60, 46, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#fff3a0";
  ctx.beginPath();
  ctx.arc(VIEW_W - 88, 60, 30, 0, Math.PI * 2);
  ctx.fill();
  drawClouds(ctx, w, nowSec);
  drawHills(ctx, w);
  drawFlagAndCastle(ctx, w);
  drawCheckpoint(ctx, w);
  drawTiles(ctx, w, nowSec);
  // コイン
  for (const c of w.coins) {
    if (c.taken) continue;
    drawCoin(ctx, c.x - cam, c.y, nowSec, c.phase);
  }
  // キノコ
  for (const m of w.mushrooms) {
    if (!m.active) continue;
    drawMushroom(ctx, m.x - cam, m.y);
  }
  // つぶれた敵
  for (const s of w.squashes) {
    ctx.fillStyle = "#a85b16";
    ctx.beginPath();
    ctx.ellipse(s.x + s.w / 2 - cam, s.y + 4, s.w / 2, 4, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  // 敵
  for (const e of w.enemies) {
    if (!e.alive) continue;
    const ex = e.x - cam;
    if (ex < -60 || ex > VIEW_W + 60) continue;
    if (e.kind === "goomba") drawGoomba(ctx, ex, e.y, e.w, e.h, e.t);
    else if (e.kind === "turtle") drawTurtle(ctx, ex, e.y, e);
    else drawFlyer(ctx, ex, e.y, e.w, e.h, e.t);
  }
  // はてなブロックから飛び出したコイン
  for (const cp of w.pops) {
    drawCoin(ctx, cp.x - cam, cp.y, nowSec, cp.t * 9);
  }
  // プレイヤー
  drawPlayer(ctx, w, nowSec);
  // パーティクル
  for (const pt of w.particles) {
    ctx.globalAlpha = Math.max(0, pt.life / pt.maxLife);
    ctx.fillStyle = pt.color;
    ctx.fillRect(pt.x - cam - pt.size / 2, pt.y - pt.size / 2, pt.size, pt.size);
  }
  ctx.globalAlpha = 1;
  // フローティングテキスト
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = "bold 14px sans-serif";
  for (const t of w.texts) {
    ctx.globalAlpha = Math.max(0, Math.min(1, t.life));
    ctx.lineWidth = 3;
    ctx.strokeStyle = "rgba(0,0,0,0.6)";
    ctx.strokeText(t.text, t.x - cam, t.y);
    ctx.fillStyle = t.color;
    ctx.fillText(t.text, t.x - cam, t.y);
  }
  ctx.globalAlpha = 1;
  // ステージバナー
  if (phase === "playing" && w.stageT < 1.6) {
    const a = w.stageT > 1.2 ? Math.max(0, (1.6 - w.stageT) / 0.4) : 1;
    ctx.globalAlpha = a;
    ctx.fillStyle = "rgba(0,0,0,0.45)";
    ctx.fillRect(0, VIEW_H / 2 - 46, VIEW_W, 92);
    ctx.fillStyle = "#fff";
    ctx.font = "bold 30px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(w.level.spec.name, VIEW_W / 2, VIEW_H / 2 - 6);
    ctx.font = "bold 16px sans-serif";
    ctx.fillStyle = "#ffe27a";
    ctx.fillText("スタート！", VIEW_W / 2, VIEW_H / 2 + 24);
    ctx.globalAlpha = 1;
  }
}

// ---- React コンポーネント ----

/** タッチボタン (押し続けている間だけ true)。 */
function TouchBtn({
  label,
  onChange,
  className,
}: {
  label: string;
  onChange: (v: boolean) => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      className={`flex h-16 w-16 touch-none items-center justify-center rounded-full border border-white/30 bg-white/15 text-xl font-black text-white select-none active:bg-white/35 ${className ?? ""}`}
      onPointerDown={(e) => {
        e.preventDefault();
        try {
          (e.target as HTMLElement).setPointerCapture(e.pointerId);
        } catch {
          /* キャプチャできなくても遊べる */
        }
        onChange(true);
      }}
      onPointerUp={() => onChange(false)}
      onPointerCancel={() => onChange(false)}
      onPointerLeave={() => onChange(false)}
      onContextMenu={(e) => e.preventDefault()}
    >
      {label}
    </button>
  );
}

export default function MarioBros() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const worldRef = useRef<World | null>(null);
  const phaseRef = useRef<Phase>("title");
  const [phase, setPhaseState] = useState<Phase>("title");
  const [hud, setHud] = useState({
    score: 0,
    coins: 0,
    lives: START_LIVES,
    time: MARIO_LEVELS[0].timeLimit,
    stage: 1,
  });
  const hudRef = useRef(hud);
  const [muted, setMutedState] = useState(false);
  const mutedRef = useRef(false);
  const [clearInfo, setClearInfo] = useState<{
    heightBonus: number;
    timeBonus: number;
    total: number;
    last: boolean;
  } | null>(null);
  const [gameOverScore, setGameOverScore] = useState(0);
  const [startStage, setStartStage] = useState(0);
  const startStageRef = useRef(0);
  const [cleared, setCleared] = useState<string[]>(() => {
    try {
      const v = JSON.parse(localStorage.getItem(CLEARED_KEY) ?? "[]");
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  });

  /** ステージをクリア済みとして記録する (ワールドマップ用)。 */
  const markCleared = useCallback((id: string) => {
    setCleared((prev) => {
      if (prev.includes(id)) return prev;
      const next = [...prev, id];
      try {
        localStorage.setItem(CLEARED_KEY, JSON.stringify(next));
      } catch {
        /* 保存できなくても遊べる */
      }
      return next;
    });
  }, []);

  const changePhase = useCallback((p: Phase) => {
    phaseRef.current = p;
    setPhaseState(p);
  }, []);

  const setMuted = useCallback((m: boolean) => {
    mutedRef.current = m;
    setMutedState(m);
    if (worldRef.current) worldRef.current.muted = m;
  }, []);

  const startGame = useCallback(
    (stageIdx: number) => {
      const w = createWorld(
        stageIdx,
        { score: 0, coins: 0, lives: START_LIVES },
        mutedRef.current,
      );
      worldRef.current = w;
      setClearInfo(null);
      setGameOverScore(0);
      changePhase("playing");
      playSfx(mutedRef.current, "power");
    },
    [changePhase],
  );

  const nextStage = useCallback(() => {
    const w = worldRef.current;
    if (!w) return;
    const next = w.stageIdx + 1;
    if (next >= MARIO_LEVELS.length) {
      worldRef.current = createWorld(
        0,
        { score: 0, coins: 0, lives: START_LIVES },
        mutedRef.current,
      );
      setClearInfo(null);
      changePhase("title");
      return;
    }
    worldRef.current = createWorld(
      next,
      { score: w.score, coins: w.coinCount, lives: w.lives },
      w.muted,
    );
    setClearInfo(null);
    changePhase("playing");
  }, [changePhase]);

  const togglePause = useCallback(() => {
    if (phaseRef.current === "playing") changePhase("paused");
    else if (phaseRef.current === "paused") changePhase("playing");
  }, [changePhase]);

  /** ステージを最初からやり直す (スコア・コイン・残機はリセット)。 */
  const restartStage = useCallback(() => {
    const w = worldRef.current;
    startGame(w ? w.stageIdx : 0);
  }, [startGame]);

  const quitToTitle = useCallback(() => {
    worldRef.current = createWorld(
      0,
      { score: 0, coins: 0, lives: START_LIVES },
      mutedRef.current,
    );
    setClearInfo(null);
    changePhase("title");
  }, [changePhase]);

  const setTouch = useCallback((key: "left" | "right" | "jump" | "run", v: boolean) => {
    const w = worldRef.current;
    if (!w) return;
    if (key === "jump") {
      if (v && !w.input.jump) w.jumpQueued = true;
      w.input.jump = v;
      if (!v && w.player.vy < JUMP_CUT_VY) w.player.vy = JUMP_CUT_VY;
    } else {
      w.input[key] = v;
    }
  }, []);

  // ゲームループ + キーボード
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = VIEW_W * dpr;
    canvas.height = VIEW_H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (!worldRef.current) {
      worldRef.current = createWorld(
        0,
        { score: 0, coins: 0, lives: START_LIVES },
        mutedRef.current,
      );
    }

    let raf = 0;
    let last = performance.now();
    const loop = (now: number) => {
      const dt = Math.min(0.033, (now - last) / 1000);
      last = now;
      const w = worldRef.current;
      if (w && phaseRef.current === "playing") {
        update(
          w,
          dt,
          (info) => {
            // ステージクリア
            const total = w.score;
            const lastStage = w.stageIdx >= MARIO_LEVELS.length - 1;
            markCleared(MARIO_LEVELS[w.stageIdx].id);
            setClearInfo({ ...info, total, last: lastStage });
            if (total > 0) {
              reportGameResult("mario", "win", {
                record: { key: "mario:score", value: total, lowerIsBetter: false },
              });
            }
            changePhase("clear");
          },
          () => {
            // 死亡アニメ終了
            w.lives -= 1;
            if (w.lives <= 0) {
              if (w.score > 0) {
                reportGameResult("mario", "lose", {
                  record: { key: "mario:score", value: w.score, lowerIsBetter: false },
                });
              }
              setGameOverScore(w.score);
              changePhase("gameover");
            } else {
              // チェックポイントを通過していればそこから復活する
              worldRef.current = createWorld(
                w.stageIdx,
                { score: w.score, coins: w.coinCount, lives: w.lives },
                w.muted,
                w.checkpointHit ? { x: w.respawnX, y: w.respawnY } : undefined,
              );
            }
          },
        );
      }
      if (w) draw(ctx, w, now / 1000, phaseRef.current);
      if (w) {
        const next = {
          score: w.score,
          coins: w.coinCount,
          lives: w.lives,
          time: Math.max(0, Math.ceil(w.timeLeft)),
          stage: w.stageIdx + 1,
        };
        const prev = hudRef.current;
        if (
          prev.score !== next.score ||
          prev.coins !== next.coins ||
          prev.lives !== next.lives ||
          prev.time !== next.time ||
          prev.stage !== next.stage
        ) {
          hudRef.current = next;
          setHud(next);
        }
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);

    const GAME_CODES = new Set([
      "ArrowLeft",
      "ArrowRight",
      "ArrowUp",
      "ArrowDown",
      "Space",
      "KeyA",
      "KeyD",
      "KeyW",
      "KeyS",
    ]);
    const onKeyDown = (e: KeyboardEvent) => {
      if (GAME_CODES.has(e.code)) e.preventDefault();
      if (e.code === "KeyP") {
        togglePause();
        return;
      }
      if (e.code === "Enter") {
        if (phaseRef.current === "title") startGame(startStageRef.current);
        else if (phaseRef.current === "clear") nextStage();
        else if (phaseRef.current === "gameover") startGame(0);
        return;
      }
      const w = worldRef.current;
      if (!w || phaseRef.current !== "playing") return;
      switch (e.code) {
        case "ArrowLeft":
        case "KeyA":
          w.input.left = true;
          break;
        case "ArrowRight":
        case "KeyD":
          w.input.right = true;
          break;
        case "ArrowUp":
        case "KeyW":
        case "Space":
          if (!e.repeat) {
            w.input.jump = true;
            w.jumpQueued = true;
          }
          break;
        case "ShiftLeft":
        case "ShiftRight":
          w.input.run = true;
          break;
        default:
          break;
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      const w = worldRef.current;
      if (!w) return;
      switch (e.code) {
        case "ArrowLeft":
        case "KeyA":
          w.input.left = false;
          break;
        case "ArrowRight":
        case "KeyD":
          w.input.right = false;
          break;
        case "ArrowUp":
        case "KeyW":
        case "Space":
          w.input.jump = false;
          if (w.player.vy < JUMP_CUT_VY) w.player.vy = JUMP_CUT_VY;
          break;
        case "ShiftLeft":
        case "ShiftRight":
          w.input.run = false;
          break;
        default:
          break;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [changePhase, startGame, nextStage, togglePause, markCleared]);

  const blurButton = (e: ReactMouseEvent<HTMLButtonElement>) => {
    e.currentTarget.blur();
  };

  return (
    <div className="mx-auto w-full max-w-3xl">
      <div className="rounded-2xl border border-white/10 bg-slate-900/80 p-3 text-white shadow-lg">
        {/* HUD (数値は幅を固定して、増減してもレイアウトが動かない) */}
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-sm">
          <div className="flex items-center gap-3 font-bold">
            <span className="inline-flex items-center gap-1 whitespace-nowrap">
              スコア
              <span className="inline-block min-w-[6ch] tabular-nums">
                {String(hud.score).padStart(6, "0")}
              </span>
            </span>
            <span className="inline-flex items-center gap-1 whitespace-nowrap">
              🪙×<span className="inline-block min-w-[2ch] tabular-nums">{hud.coins}</span>
            </span>
            <span className="inline-flex items-center gap-1 whitespace-nowrap">
              ❤️×<span className="inline-block min-w-[2ch] tabular-nums">{hud.lives}</span>
            </span>
          </div>
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1 whitespace-nowrap">
              タイム
              <span className="inline-block min-w-[3ch] tabular-nums">{hud.time}</span>
            </span>
            <span className="whitespace-nowrap">ステージ 1-{hud.stage}</span>
            <button
              type="button"
              onClick={(e) => {
                setMuted(!muted);
                blurButton(e);
              }}
              className="rounded-lg bg-white/10 px-2 py-1 text-xs font-bold hover:bg-white/20"
            >
              {muted ? "🔇 音オフ" : "🔊 音オン"}
            </button>
            <button
              type="button"
              onClick={(e) => {
                togglePause();
                blurButton(e);
              }}
              className="rounded-lg bg-white/10 px-2 py-1 text-xs font-bold hover:bg-white/20"
            >
              {phase === "paused" ? "▶ 再開" : "⏸ 一時停止"}
            </button>
            <button
              type="button"
              onClick={(e) => {
                quitToTitle();
                blurButton(e);
              }}
              className="rounded-lg bg-white/10 px-2 py-1 text-xs font-bold hover:bg-white/20"
            >
              タイトル
            </button>
          </div>
        </div>

        {/* キャンバス + オーバーレイ */}
        <div className="relative overflow-hidden rounded-xl">
          <canvas
            ref={canvasRef}
            className="block h-auto w-full touch-none select-none"
            style={{ aspectRatio: "2 / 1" }}
          />

          {phase === "title" && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/55 p-4 text-center">
              <h2 className="text-3xl font-black tracking-wide text-yellow-300 drop-shadow">
                マリオブラザーズ
              </h2>
              <p className="text-sm text-white/85">
                3つのステージを駆け抜けよう！敵を踏んで、コインを集めて、旗を目指せ。
              </p>
              {/* ワールドマップ (クリア済みステージには ✓) */}
              <div className="flex flex-wrap items-center justify-center gap-1.5">
                {MARIO_LEVELS.map((lv, i) => (
                  <span key={lv.id} className="flex items-center gap-1.5">
                    {i > 0 && <span className="text-white/50" aria-hidden>———</span>}
                    <button
                      type="button"
                      onClick={(e) => {
                        setStartStage(i);
                        startStageRef.current = i;
                        blurButton(e);
                      }}
                      className={`relative rounded-lg px-3 py-1.5 text-sm font-bold ${
                        startStage === i ? "bg-yellow-400 text-black" : "bg-white/15 hover:bg-white/25"
                      }`}
                    >
                      {lv.name}
                      {cleared.includes(lv.id) && (
                        <span
                          className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-green-500 text-[11px] font-black text-white"
                          title="クリア済み"
                        >
                          ✓
                        </span>
                      )}
                    </button>
                  </span>
                ))}
              </div>
              <p className="text-xs text-white/60">
                {cleared.length > 0
                  ? `クリア済み: ${cleared.join("・")} (${cleared.length}/3)`
                  : "まだクリアしたステージはありません"}
              </p>
              <button
                type="button"
                onClick={(e) => {
                  startGame(startStage);
                  blurButton(e);
                }}
                className="rounded-xl bg-red-500 px-8 py-2.5 text-lg font-black shadow-lg hover:bg-red-400"
              >
                ▶ スタート
              </button>
              <p className="text-xs leading-relaxed text-white/70">
                ←→ / A D: 移動　Space / W / ↑: ジャンプ（長押しで高くジャンプ）
                <br />
                Shift: ダッシュ　P: 一時停止　？ブロックは下から叩くとコイン！
                <br />
                キノコを取ると大きくなって1回だけ耐えられるよ。
              </p>
              <p className="text-[11px] text-white/45">※ファンメイドのオリジナル描画ゲームです</p>
            </div>
          )}

          {phase === "paused" && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/55">
              <h2 className="text-2xl font-black">一時停止中</h2>
              <button
                type="button"
                onClick={(e) => {
                  togglePause();
                  blurButton(e);
                }}
                className="rounded-xl bg-green-500 px-6 py-2 font-black hover:bg-green-400"
              >
                ▶ 再開する
              </button>
              <button
                type="button"
                onClick={(e) => {
                  restartStage();
                  blurButton(e);
                }}
                className="rounded-xl bg-white/15 px-6 py-2 font-black hover:bg-white/25"
              >
                🔁 ステージを最初から
              </button>
              <button
                type="button"
                onClick={(e) => {
                  quitToTitle();
                  blurButton(e);
                }}
                className="rounded-xl bg-white/15 px-6 py-2 font-black hover:bg-white/25"
              >
                🗺 ステージ選択
              </button>
              <button
                type="button"
                onClick={(e) => {
                  setMuted(!muted);
                  blurButton(e);
                }}
                className="rounded-xl bg-white/15 px-6 py-2 font-black hover:bg-white/25"
              >
                {muted ? "🔇 音オフ" : "🔊 音オン"}
              </button>
              <p className="text-xs text-white/60">Pキーでも再開できます</p>
            </div>
          )}

          {phase === "clear" && clearInfo && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/55 text-center">
              <h2 className="text-3xl font-black text-yellow-300">
                {clearInfo.last ? "全ステージクリア！" : "ステージクリア！"}
              </h2>
              <div className="text-sm leading-relaxed">
                <p>旗の高さボーナス: +{clearInfo.heightBonus}</p>
                <p>タイムボーナス: +{clearInfo.timeBonus}</p>
                <p className="mt-1 text-lg font-bold">スコア: {clearInfo.total}</p>
              </div>
              <button
                type="button"
                onClick={(e) => {
                  nextStage();
                  blurButton(e);
                }}
                className="rounded-xl bg-green-500 px-6 py-2 font-black hover:bg-green-400"
              >
                {clearInfo.last ? "タイトルへ戻る" : "次のステージへ ▶"}
              </button>
            </div>
          )}

          {phase === "gameover" && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/60 text-center">
              <h2 className="text-3xl font-black text-red-400">ゲームオーバー</h2>
              <p className="text-sm">スコア: {gameOverScore}</p>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={(e) => {
                    startGame(0);
                    blurButton(e);
                  }}
                  className="rounded-xl bg-red-500 px-6 py-2 font-black hover:bg-red-400"
                >
                  もう一度遊ぶ
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    quitToTitle();
                    blurButton(e);
                  }}
                  className="rounded-xl bg-white/15 px-6 py-2 font-black hover:bg-white/25"
                >
                  タイトルへ
                </button>
              </div>
            </div>
          )}
        </div>

        {/* タッチボタン (スマホ・タブレット向け) */}
        <div className="mt-3 flex items-end justify-between md:hidden">
          <div className="flex gap-3">
            <TouchBtn label="◀" onChange={(v) => setTouch("left", v)} />
            <TouchBtn label="▶" onChange={(v) => setTouch("right", v)} />
          </div>
          <div className="flex gap-3">
            <TouchBtn label="ダッシュ" onChange={(v) => setTouch("run", v)} className="h-14 w-14 text-sm" />
            <TouchBtn label="ジャンプ" onChange={(v) => setTouch("jump", v)} className="h-20 w-20 text-base" />
          </div>
        </div>

        <p className="mt-2 text-center text-xs leading-relaxed text-white/60">
          ←→ / A D: 移動　Space / W / ↑: ジャンプ（長押しで高く）　Shift: ダッシュ　P: 一時停止
          <br />
          緑の旗のチェックポイントを越えると、やられてもそこから再開できるよ。
        </p>
      </div>
    </div>
  );
}
