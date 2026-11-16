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
  stageIndexById,
  type BuiltLevel,
  type EnemyKind,
  type LevelTheme,
} from "@/lib/marioLevels";

// 画面サイズ (内部解像度。CSS で横幅いっぱいに伸ばす)
const VIEW_W = 960;
const VIEW_H = 480;

// 物理定数 (px, 秒)。本家スーパーマリオブラザーズの感覚に寄せた値:
// 上昇は軽い重力でふわりと、下降は重い重力でキビキビと落ちる。
// 立ちジャンプで約4.2タイル、ダッシュジャンプで約5.3タイル届く。
const GRAV_RISE = 900; // 上昇中 (ジャンプボタン押下中)
const GRAV_FALL = 2600; // 下降中 / ボタンを離した後
const JUMP_VEL_WALK = 490; // 立ち〜歩きジャンプの初速
const JUMP_VEL_RUN = 550; // フルダッシュ時のジャンプ初速
const JUMP_CUT_VY = -190; // ジャンプボタンを離したときの上昇速度上限
const MAX_FALL = 900;
const WALK_MAX = 185;
const RUN_MAX = 305;
const ACCEL = 1600;
const AIR_ACCEL = 1150;
const FRICTION = 2200;
const SKID_DECEL = 2600; // 逆方向入力時の急ブレーキ (スキッド)
const COYOTE = 0.1;
const JUMP_BUFFER = 0.12;
const SWIM_GRAV = 420; // 水中の重力 (ゆっくり沈む)
const SWIM_MAX_FALL = 150;
const SWIM_STROKE = 300; // 泳ぎの一かきの初速
const SWIM_STROKE_CD = 0.16;
const FIREBALL_SPEED = 380;
const FIREBALL_MAX = 2; // 同時に出せる火の玉 (本家通り2発)
const FIRE_COOLDOWN = 0.25;
const STAR_TIME = 10; // スターの無敵時間 (秒)
const BOWSER_HP = 5; // クッパを倒すのに必要な火の玉の数 (本家通り5発)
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
  fire: boolean; // ファイアマリオ (火の玉が撃てる)
  star: number; // スター無敵の残り時間 (秒)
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
  kind: "mushroom" | "fire" | "star"; // キノコ / ファイアフラワー / スター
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

interface Fireball {
  x: number;
  y: number;
  vx: number;
  vy: number;
  w: number;
  h: number;
  active: boolean;
  bounces: number;
}

interface BossShot {
  x: number;
  y: number;
  vx: number;
  vy: number;
  kind: "hammer" | "fire";
  active: boolean;
  t: number;
}

interface Boss {
  x: number;
  y: number;
  vx: number;
  vy: number;
  w: number;
  h: number;
  hp: number;
  alive: boolean;
  active: boolean; // プレイヤーが近づくまで待機
  falling: boolean; // 橋が崩れて溶岩に落ちる最中
  t: number;
  hammerT: number;
  fireT: number;
  jumpT: number;
  flash: number; // 火の玉が当たったときの点滅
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
  fireballs: Fireball[];
  bossShots: BossShot[];
  boss: Boss | null;
  bossClear: { t: number } | null; // クッパ撃破・斧クリアの演出中
  warping: { toWorld: number; t: number } | null; // ワープ土管に入った
  fireCooldown: number;
  swimT: number;
  fireQueued: boolean;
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
  input: { left: boolean; right: boolean; jump: boolean; run: boolean; down: boolean };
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
  | "oneup"
  | "fire"
  | "warp"
  | "star";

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
    case "fire":
      tone(ctx, 900, 0.1, "square", 0.07, 300);
      break;
    case "warp":
      [440, 554, 659, 880, 1109].forEach((f, i) =>
        tone(ctx, f, 0.1, "square", 0.07, undefined, i * 0.06),
      );
      break;
    case "star":
      [1047, 1319, 1568, 2093, 1568, 2093].forEach((f, i) =>
        tone(ctx, f, 0.09, "square", 0.07, undefined, i * 0.07),
      );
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
    fire: false,
    star: 0,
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
  const swim = level.spec.theme === "water";
  const enemies: Enemy[] = level.enemies.map((e) => {
    const size = ENEMY_SIZE[e.kind];
    const baseVx = e.kind === "flyer" ? -70 : e.kind === "turtle" ? -55 : e.kind === "piranha" ? 0 : -45;
    return {
      kind: e.kind,
      x: e.x,
      y: e.y,
      vx: swim ? baseVx * 0.5 : baseVx, // 水中では敵もゆっくり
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
    fireballs: [],
    bossShots: [],
    boss: level.spec.boss
      ? {
          x: level.spec.boss.bowserX * TILE,
          y: (GROUND_ROW - 1) * TILE - 58,
          vx: 0,
          vy: 0,
          w: 46,
          h: 58,
          hp: BOWSER_HP,
          alive: true,
          active: false,
          falling: false,
          t: 0,
          hammerT: 1.2,
          fireT: 2,
          jumpT: 2.5,
          flash: 0,
        }
      : null,
    bossClear: null,
    warping: null,
    fireCooldown: 0,
    swimT: 0,
    fireQueued: false,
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
    input: { left: false, right: false, jump: false, run: false, down: false },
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
  return (
    ch === "#" || ch === "B" || ch === "?" || ch === "M" || ch === "=" || ch === "P" || ch === "U" ||
    ch === "F" || ch === "S"
  );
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

function spawnPowerUp(w: World, tx: number, ty: number, kind: "mushroom" | "fire" | "star") {
  w.mushrooms.push({
    kind,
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
    spawnPowerUp(w, tx, ty, "mushroom");
  } else if (ch === "F") {
    setTile(w, tx, ty, "U");
    w.bumps.push({ tx, ty, t: 0 });
    spawnPowerUp(w, tx, ty, "fire");
  } else if (ch === "S") {
    setTile(w, tx, ty, "U");
    w.bumps.push({ tx, ty, t: 0 });
    spawnPowerUp(w, tx, ty, "star");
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
  if (p.star > 0) return; // スター無敵中はダメージなし
  if (p.fire) {
    // ファイアマリオ → 大きいマリオに格下げ (小さくならない)
    p.fire = false;
    p.invuln = 2;
    playSfx(w.muted, "shrink");
  } else if (p.big) {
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

/** クッパを倒す (火の玉5発 or スター接触)。橋が崩れてクリア演出へ。 */
function killBowser(w: World) {
  const b = w.boss;
  if (!b || !b.alive || b.hp > 0) return;
  addScore(w, 5000, b.x + b.w / 2, b.y, "+5000");
  playSfx(w.muted, "clear");
  startBossClear(w);
}

/** 斧に触れた or クッパ撃破: 橋を崩し、クッパを溶岩に落としてクリア演出へ。 */
function startBossClear(w: World) {
  if (w.bossClear) return;
  const spec = w.level.spec.boss;
  if (spec) {
    for (let x = spec.bridgeStart; x <= spec.bridgeEnd; x++) {
      setTile(w, x, GROUND_ROW - 1, ".");
    }
  }
  if (w.boss && w.boss.alive) w.boss.falling = true;
  w.bossClear = { t: 0 };
  w.player.invuln = 2;
  playSfx(w.muted, "clear");
}

function finishBossClear(w: World): { heightBonus: number; timeBonus: number } {
  const timeBonus = Math.max(0, Math.ceil(w.timeLeft)) * 10;
  const heightBonus = 1000; // クッパ撃破ボーナス
  w.score += heightBonus + timeBonus;
  return { heightBonus, timeBonus };
}

/** クッパの行動 (橋の上をうろうろ、ハンマー投げ、火炎ブレス、たまにジャンプ)。 */
function updateBoss(w: World, dt: number) {
  const b = w.boss;
  if (!b || !b.alive || w.bossClear) return;
  const spec = w.level.spec.boss;
  if (!spec) return;
  const p = w.player;
  b.t += dt;
  if (b.flash > 0) b.flash -= dt;
  if (!b.active) {
    // プレイヤーが橋に近づくまで待機
    if (p.x > (spec.bridgeStart - 8) * TILE) b.active = true;
    else return;
  }
  if (b.falling) {
    b.vy = Math.min(b.vy + GRAV_FALL * dt, MAX_FALL);
    b.y += b.vy * dt;
    if (b.y > LEVEL_ROWS * TILE + 80) b.alive = false;
    return;
  }
  // 橋の上をうろうろする (ワールドが進むほど速い)
  const speed = 30 + spec.difficulty * 5;
  if (b.vx === 0) b.vx = -speed;
  if (b.x < spec.bridgeStart * TILE + 4) b.vx = speed;
  if (b.x + b.w > (spec.bridgeEnd + 1) * TILE - 4) b.vx = -speed;
  b.vy = Math.min(b.vy + GRAV_FALL * dt, MAX_FALL);
  moveX(w, b, dt);
  const r = moveY(w, b, dt);
  // たまにジャンプ
  b.jumpT -= dt;
  if (b.jumpT <= 0) {
    b.jumpT = 2.5 + Math.random() * 1.5;
    if (r.landed || b.vy === 0) b.vy = -380;
  }
  // ハンマー投げ (ワールドが進むほど速い)
  b.hammerT -= dt;
  if (b.hammerT <= 0) {
    b.hammerT = Math.max(0.9, 2.2 - 0.15 * spec.difficulty);
    const dir = p.x + p.w / 2 < b.x + b.w / 2 ? -1 : 1;
    w.bossShots.push({
      x: b.x + b.w / 2,
      y: b.y + 6,
      vx: dir * 150,
      vy: -330,
      kind: "hammer",
      active: true,
      t: 0,
    });
  }
  // 火炎ブレス
  b.fireT -= dt;
  if (b.fireT <= 0) {
    b.fireT = Math.max(1.6, 3.2 - 0.2 * spec.difficulty);
    const dir = p.x + p.w / 2 < b.x + b.w / 2 ? -1 : 1;
    w.bossShots.push({
      x: b.x + (dir > 0 ? b.w : 0),
      y: b.y + b.h * 0.55,
      vx: dir * 210,
      vy: 0,
      kind: "fire",
      active: true,
      t: 0,
    });
    playSfx(w.muted, "fire");
  }
  // プレイヤーとの接触 (踏んでもダメージ。本家通り)
  if (rectsOverlap(p.x, p.y, p.w, p.h, b.x, b.y, b.w, b.h)) {
    if (p.star > 0) {
      b.hp = 0;
      killBowser(w);
    } else {
      hurtPlayer(w);
      p.vy = -320; // 少し跳ね返す
    }
  }
  // 斧のラインを越えたら橋が崩れる (斧に触れたのと同じ)
  if (p.x >= spec.axeX * TILE - 4) startBossClear(w);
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
  onWarp: (stageIdx: number) => void,
) {
  w.time += dt;
  w.stageT += dt;
  updateFx(w, dt);
  const p = w.player;

  // 死亡アニメ
  if (p.dead) {
    p.deadT += dt;
    p.vy = Math.min(p.vy + GRAV_FALL * dt, MAX_FALL);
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

  // クッパ撃破後の演出 (橋が崩れ、右の足場へ滑ってクリア)
  if (w.bossClear) {
    w.bossClear.t += dt;
    const spec = w.level.spec.boss;
    const targetX = spec ? (spec.bridgeEnd + 2) * TILE : p.x + 200;
    p.vy = 0;
    p.x = Math.min(targetX, p.x + 400 * dt);
    p.runPhase += dt * 10;
    if (w.boss && w.boss.falling) {
      const b = w.boss;
      b.vy = Math.min(b.vy + GRAV_FALL * dt, MAX_FALL);
      b.y += b.vy * dt;
      if (b.y > LEVEL_ROWS * TILE + 80) b.alive = false;
    }
    updateFx(w, dt);
    if (w.bossClear.t > 1.2) onClear(finishBossClear(w));
    return;
  }

  // ワープ中 (土管に入った)
  if (w.warping) {
    w.warping.t += dt;
    updateFx(w, dt);
    if (w.warping.t > 1.0) {
      const to = w.warping.toWorld;
      w.warping = null;
      onWarp(stageIndexById(`${to}-1`));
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
  if (p.star > 0) p.star -= dt;
  if (w.fireCooldown > 0) w.fireCooldown -= dt;
  if (w.swimT > 0) w.swimT -= dt;

  // 横移動 (逆方向に入力するとスキッド: 急ブレーキ + 土煙)
  const inp = w.input;
  const swim = w.level.spec.theme === "water";
  const maxSpeed = (inp.run ? RUN_MAX : WALK_MAX) * (swim ? 0.65 : 1); // 水中はゆっくり
  const accel = p.onGround ? ACCEL : AIR_ACCEL;
  if (inp.left && !inp.right) {
    if (p.onGround && p.vx > 60) {
      p.vx = Math.max(p.vx - SKID_DECEL * dt, -maxSpeed);
      if (Math.random() < dt * 14) {
        w.particles.push({
          x: p.x + p.w - 2,
          y: p.y + p.h - 3,
          vx: 40 + Math.random() * 40,
          vy: -20 - Math.random() * 40,
          life: 0.3,
          maxLife: 0.3,
          size: 3,
          color: "#e8d8b0",
          grav: 200,
        });
      }
    } else {
      p.vx = Math.max(p.vx - accel * dt, -maxSpeed);
    }
    p.facing = -1;
  } else if (inp.right && !inp.left) {
    if (p.onGround && p.vx < -60) {
      p.vx = Math.min(p.vx + SKID_DECEL * dt, maxSpeed);
      if (Math.random() < dt * 14) {
        w.particles.push({
          x: p.x + 2,
          y: p.y + p.h - 3,
          vx: -40 - Math.random() * 40,
          vy: -20 - Math.random() * 40,
          life: 0.3,
          maxLife: 0.3,
          size: 3,
          color: "#e8d8b0",
          grav: 200,
        });
      }
    } else {
      p.vx = Math.min(p.vx + accel * dt, maxSpeed);
    }
    p.facing = 1;
  } else if (p.onGround) {
    const s = Math.sign(p.vx);
    p.vx -= s * FRICTION * dt;
    if (Math.sign(p.vx) !== s) p.vx = 0;
  }

  // ジャンプ (速度で初速が変わる = 走っているほど高く遠く跳べる)
  if (p.jumpBuffer > 0 && (p.onGround || p.coyote > 0)) {
    const speedFrac = Math.min(1, Math.abs(p.vx) / RUN_MAX);
    p.vy = -(JUMP_VEL_WALK + (JUMP_VEL_RUN - JUMP_VEL_WALK) * speedFrac);
    p.onGround = false;
    p.coyote = 0;
    p.jumpBuffer = 0;
    playSfx(w.muted, "jump");
  } else if (swim && p.jumpBuffer > 0 && w.swimT <= 0) {
    // 水中: 地面がなくてもジャンプボタンで一かき泳ぐ
    p.vy = -SWIM_STROKE;
    p.jumpBuffer = 0;
    w.swimT = SWIM_STROKE_CD;
    playSfx(w.muted, "jump");
  }

  // ファイアボール発射 (ファイアマリオ時、Xキー / 🔥ボタン)
  if (w.fireQueued) {
    w.fireQueued = false;
    if (p.fire && !p.dead && w.fireCooldown <= 0) {
      const active = w.fireballs.filter((f) => f.active).length;
      if (active < FIREBALL_MAX) {
        w.fireballs.push({
          x: p.x + p.w / 2 + p.facing * 14,
          y: p.y + 8,
          vx: p.facing * FIREBALL_SPEED,
          vy: -60,
          w: 10,
          h: 10,
          active: true,
          bounces: 0,
        });
        w.fireCooldown = FIRE_COOLDOWN;
        playSfx(w.muted, "fire");
      }
    }
  }

  // 重力: 上昇中はボタン押下中だけ軽く、離すと重くしてジャンプを短く切る。
  // 下降中は常に重い重力で、着地がキビキビする。水中はゆっくり沈むだけ。
  const grav = swim ? SWIM_GRAV : p.vy < 0 ? (inp.jump ? GRAV_RISE : GRAV_FALL) : GRAV_FALL;
  p.vy = Math.min(p.vy + grav * dt, swim ? SWIM_MAX_FALL : MAX_FALL);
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
    if (e.kind === "piranha") {
      // 土管から出たり入ったりする (出ている 2.2 秒 / 隠れている 2.3 秒)。
      // プレイヤーが土管の上に立っている間は出てこない (本家通り)。
      const cycle = e.t % 4.5;
      const onPipe =
        p.x + p.w > e.x - 4 && p.x < e.x + e.w + 4 && p.y + p.h <= e.baseY + 6;
      const out = cycle < 2.2 && !onPipe;
      const targetY = e.baseY - e.h + (out ? 0 : 34);
      e.y += (targetY - e.y) * Math.min(1, dt * 10);
      continue;
    }
    e.vy = Math.min(e.vy + GRAV_FALL * dt, MAX_FALL);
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

  // クッパの更新
  updateBoss(w, dt);

  // プレイヤーと敵の接触
  for (const e of w.enemies) {
    if (!e.alive) continue;
    if (!rectsOverlap(p.x, p.y, p.w, p.h, e.x, e.y, e.w, e.h)) continue;
    // スター無敵: 触れた敵はすべて倒す (パックンも)
    if (p.star > 0) {
      e.alive = false;
      w.squashes.push({ x: e.x, y: e.y + e.h - 8, w: e.w, t: 0 });
      addScore(w, 100, e.x + e.w / 2, e.y, "+100");
      playSfx(w.muted, "stomp");
      continue;
    }
    // パックンフラワーは踏めない (本家通り、触れたらダメージ)
    if (e.kind === "piranha") {
      hurtPlayer(w);
      if (p.dead) return;
      continue;
    }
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
    m.vy = Math.min(m.vy + GRAV_FALL * dt, MAX_FALL);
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
      if (m.kind === "star") {
        playSfx(w.muted, "star");
        p.star = STAR_TIME;
        w.texts.push({
          x: p.x + p.w / 2,
          y: p.y - 20,
          text: "スター！無敵！",
          life: 1.2,
          color: "#ffd94a",
        });
      } else if (m.kind === "fire") {
        playSfx(w.muted, "power");
        if (!p.big) {
          p.big = true;
          p.y -= BIG_H - SMALL_H;
          p.h = BIG_H;
        }
        p.fire = true;
        w.texts.push({
          x: p.x + p.w / 2,
          y: p.y - 20,
          text: "ファイアマリオ！",
          life: 1.2,
          color: "#ff7b1c",
        });
      } else {
        playSfx(w.muted, "power");
        if (!p.big) {
          p.big = true;
          p.y -= BIG_H - SMALL_H;
          p.h = BIG_H;
        }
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

  // ファイアボール
  for (const f of w.fireballs) {
    if (!f.active) continue;
    f.vy = Math.min(f.vy + 900 * dt, 700);
    const hitWall = moveX(w, f, dt);
    const r = moveY(w, f, dt);
    if (hitWall) {
      f.active = false;
      continue;
    }
    if (r.landed) {
      f.vy = -280; // 地面でバウンド
      f.bounces++;
      if (f.bounces > 2) f.active = false;
    }
    if (r.bump) f.active = false;
    if (f.y > LEVEL_ROWS * TILE + 40) f.active = false;
    if (!f.active) continue;
    for (const e of w.enemies) {
      if (!e.alive) continue;
      if (rectsOverlap(f.x, f.y, f.w, f.h, e.x, e.y, e.w, e.h)) {
        f.active = false;
        if (e.shell && !e.shellMoving) {
          e.shellMoving = true;
          e.vx = (f.vx > 0 ? 1 : -1) * 330;
          playSfx(w.muted, "kick");
        } else {
          e.alive = false;
          w.squashes.push({ x: e.x, y: e.y + e.h - 8, w: e.w, t: 0 });
          addScore(w, 100, e.x + e.w / 2, e.y, "+100");
          playSfx(w.muted, "stomp");
        }
        break;
      }
    }
    if (f.active && w.boss && w.boss.alive && !w.boss.falling) {
      const b = w.boss;
      if (rectsOverlap(f.x, f.y, f.w, f.h, b.x, b.y, b.w, b.h)) {
        f.active = false;
        b.hp -= 1;
        b.flash = 0.25;
        playSfx(w.muted, "stomp");
        if (b.hp <= 0) killBowser(w);
      }
    }
  }
  w.fireballs = w.fireballs.filter((f) => f.active);

  // クッパのハンマー・火炎
  for (const s of w.bossShots) {
    if (!s.active) continue;
    s.t += dt;
    if (s.kind === "hammer") s.vy = Math.min(s.vy + 900 * dt, 700);
    s.x += s.vx * dt;
    s.y += s.vy * dt;
    const tx = Math.floor((s.x + 6) / TILE);
    const ty = Math.floor((s.y + 6) / TILE);
    if (isSolid(tileAt(w, tx, ty)) || s.y > LEVEL_ROWS * TILE + 40 || s.t > 4) {
      s.active = false;
      continue;
    }
    if (rectsOverlap(p.x, p.y, p.w, p.h, s.x, s.y, 12, 12)) {
      s.active = false;
      if (p.star > 0) addScore(w, 100, s.x, s.y, "+100");
      else hurtPlayer(w);
    }
  }
  w.bossShots = w.bossShots.filter((s) => s.active);

  // コイン
  for (const c of w.coins) {
    if (c.taken) continue;
    if (rectsOverlap(p.x, p.y, p.w, p.h, c.x - 10, c.y - 10, 20, 20)) {
      c.taken = true;
      collectCoin(w, c.x, c.y);
    }
  }

  // ゴール (城ステージは旗ではなく斧/クッパ撃破がクリア条件)
  if (!w.clearing && !w.level.spec.boss && p.x + p.w >= w.flagPx + 10) startClear(w);

  // ワープ土管: 下を押しながら土管の上に立つと指定ワールドへ
  if (!w.warping && inp.down && p.onGround) {
    const warps = w.level.spec.warps ?? [];
    for (const wp of warps) {
      const pipe = w.level.spec.pipes.find((pp) => pp.x === wp.pipeX);
      if (!pipe) continue;
      const topY = (GROUND_ROW - pipe.h) * TILE;
      const px0 = wp.pipeX * TILE;
      if (p.x + p.w > px0 && p.x < px0 + 2 * TILE && Math.abs(p.y + p.h - topY) < 10) {
        w.warping = { toWorld: wp.toWorld, t: 0 };
        playSfx(w.muted, "warp");
        break;
      }
    }
  }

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

/** ステージのテーマごとの配色。 */
const THEMES: Record<
  LevelTheme,
  {
    sky: [string, string, string];
    hill: string;
    bush: string;
    ground: string;
    groundTop: string;
    groundTopLine: string;
    groundDot: string;
    brick: string;
  }
> = {
  day: {
    sky: ["#4f9fe0", "#8ec9ee", "#d8f2fd"],
    hill: "#58b368",
    bush: "#3f9e4d",
    ground: "#c17a3a",
    groundTop: "#4caf50",
    groundTopLine: "#388e3c",
    groundDot: "#8a5220",
    brick: "#c96a2e",
  },
  underground: {
    sky: ["#0b1526", "#14263f", "#1e3a5c"],
    hill: "#1e3a5f",
    bush: "#16324a",
    ground: "#6b4a2f",
    groundTop: "#8a6a42",
    groundTopLine: "#54371f",
    groundDot: "#4a2f1a",
    brick: "#8a5a34",
  },
  night: {
    sky: ["#070d29", "#141c48", "#2a3568"],
    hill: "#2c4a3a",
    bush: "#22402e",
    ground: "#a06a32",
    groundTop: "#3f8e4d",
    groundTopLine: "#2c6e38",
    groundDot: "#7a4d20",
    brick: "#b05a28",
  },
  castle: {
    sky: ["#160808", "#2b1214", "#3d1a1c"],
    hill: "#4a2a2a",
    bush: "#3a2020",
    ground: "#6f6f7d",
    groundTop: "#8a8a99",
    groundTopLine: "#55555f",
    groundDot: "#4a4a55",
    brick: "#8a4a3a",
  },
  water: {
    sky: ["#0a4d8c", "#1a7ac9", "#3fb3e8"],
    hill: "#1a6a5a",
    bush: "#14604a",
    ground: "#c9a35a",
    groundTop: "#e8c87a",
    groundTopLine: "#a8873a",
    groundDot: "#8a6a2a",
    brick: "#b0813a",
  },
};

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

function drawStars(ctx: CanvasRenderingContext2D, w: World) {
  const levelPx = w.level.width * TILE;
  for (let i = 0; i < 70; i++) {
    const wx = hash2(i, 3) * (levelPx + 200) - 100;
    const sx = wx - w.cameraX * 0.2;
    if (sx < -4 || sx > VIEW_W + 4) continue;
    const sy = 12 + hash2(i, 11) * 180;
    const s = hash2(i, 23) > 0.7 ? 2.5 : 1.5;
    ctx.globalAlpha = 0.35 + hash2(i, 31) * 0.65;
    ctx.fillStyle = "#fff";
    ctx.fillRect(sx, sy, s, s);
  }
  ctx.globalAlpha = 1;
}

function drawUnderground(ctx: CanvasRenderingContext2D, w: World) {
  const cam = w.cameraX;
  // 背景のレンガ壁 (薄い格子)
  ctx.strokeStyle = "rgba(255,255,255,0.06)";
  ctx.lineWidth = 1;
  const offX = -(((cam * 0.6) % 64) + 64) % 64;
  ctx.beginPath();
  for (let x = offX; x < VIEW_W; x += 64) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x, VIEW_H);
  }
  for (let y = 64; y < VIEW_H; y += 64) {
    ctx.moveTo(0, y);
    ctx.lineTo(VIEW_W, y);
  }
  ctx.stroke();
  // 天井の岩 + ツララ
  ctx.fillStyle = "#0a1220";
  ctx.fillRect(0, 0, VIEW_W, 46);
  ctx.fillStyle = "#1a2c44";
  for (let i = 0; i < 48; i++) {
    const wx = i * 90 + 30;
    const sx = wx - cam * 0.6;
    if (sx < -40 || sx > VIEW_W + 40) continue;
    const len = 18 + hash2(i, 5) * 26;
    ctx.beginPath();
    ctx.moveTo(sx - 12, 46);
    ctx.lineTo(sx + 12, 46);
    ctx.lineTo(sx, 46 + len);
    ctx.closePath();
    ctx.fill();
  }
}

function drawCastleBg(ctx: CanvasRenderingContext2D, w: World, nowSec: number) {
  const cam = w.cameraX;
  const groundY = GROUND_ROW * TILE;
  // 背景のレンガ柱 (遠景)
  for (let cx = 0; cx < w.level.width; cx += 12) {
    const sx = cx * TILE - cam * 0.7;
    if (sx < -80 || sx > VIEW_W + 80) continue;
    ctx.fillStyle = "#241014";
    ctx.fillRect(sx, 0, 48, VIEW_H);
    ctx.fillStyle = "rgba(255,255,255,0.05)";
    ctx.fillRect(sx, 0, 4, VIEW_H);
  }
  // 松明 (炎がゆらぐ)
  for (let tx = 10; tx < w.level.width; tx += 20) {
    const sx = tx * TILE - cam * 0.85;
    if (sx < -20 || sx > VIEW_W + 20) continue;
    const fy = groundY - 74;
    ctx.fillStyle = "#5a3a1a";
    ctx.fillRect(sx - 2, fy + 10, 4, 22);
    const flick = Math.sin(nowSec * 9 + tx) * 2;
    ctx.fillStyle = "#ff7b1c";
    ctx.beginPath();
    ctx.ellipse(sx, fy + 2 + flick * 0.4, 6, 10 + flick, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#ffd94a";
    ctx.beginPath();
    ctx.ellipse(sx, fy + 5, 3.5, 6 + flick * 0.5, 0, 0, Math.PI * 2);
    ctx.fill();
  }
}

/** 水中: 光の筋・泡・海藻・サンゴ。 */
function drawWaterBg(ctx: CanvasRenderingContext2D, w: World, nowSec: number) {
  const cam = w.cameraX;
  const groundY = GROUND_ROW * TILE;
  // 光の筋
  ctx.fillStyle = "rgba(255,255,255,0.10)";
  for (let i = 0; i < 5; i++) {
    const sx = ((i * 260 + 100 - cam * 0.4) % (VIEW_W + 200) + VIEW_W + 200) % (VIEW_W + 200) - 100;
    ctx.save();
    ctx.translate(sx, 0);
    ctx.rotate(0.25);
    ctx.fillRect(0, -20, 26, VIEW_H + 40);
    ctx.restore();
  }
  // 泡 (上昇する)
  ctx.fillStyle = "rgba(255,255,255,0.55)";
  for (let i = 0; i < 18; i++) {
    const wx = hash2(i, 7) * (w.level.width * TILE + 200) - 100;
    const sx = wx - cam * 0.7;
    if (sx < -8 || sx > VIEW_W + 8) continue;
    const rise = ((nowSec * 26 + hash2(i, 13) * 400) % 460);
    const sy = groundY - 10 - rise;
    const r = 2 + hash2(i, 17) * 3;
    ctx.beginPath();
    ctx.arc(sx, sy, r, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(255,255,255,0.7)";
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }
  // 海藻 (ゆらゆら)
  for (let i = 0; i < 14; i++) {
    const wx = i * 170 + 60;
    const sx = wx - cam * 0.9;
    if (sx < -30 || sx > VIEW_W + 30) continue;
    const sway = Math.sin(nowSec * 1.6 + i) * 8;
    ctx.strokeStyle = "#1a8a5a";
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(sx, groundY);
    ctx.quadraticCurveTo(sx + sway, groundY - 40, sx + sway * 1.6, groundY - 66 - (i % 3) * 10);
    ctx.stroke();
  }
  // サンゴ
  ctx.fillStyle = "#ff7b9c";
  for (let i = 0; i < 8; i++) {
    const wx = i * 320 + 200;
    const sx = wx - cam * 0.9;
    if (sx < -30 || sx > VIEW_W + 30) continue;
    ctx.beginPath();
    ctx.arc(sx, groundY - 6, 12, Math.PI, 0);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(sx + 14, groundY - 4, 8, Math.PI, 0);
    ctx.fill();
  }
}

/** テーマごとの背景 (空・太陽・月・星・雲・丘・茂み・天井・松明)。 */
function drawBackground(ctx: CanvasRenderingContext2D, w: World, nowSec: number) {
  const theme = w.level.spec.theme ?? "day";
  const th = THEMES[theme];
  const sky = ctx.createLinearGradient(0, 0, 0, VIEW_H);
  sky.addColorStop(0, th.sky[0]);
  sky.addColorStop(0.65, th.sky[1]);
  sky.addColorStop(1, th.sky[2]);
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, VIEW_W, VIEW_H);
  if (theme === "day") {
    ctx.fillStyle = "rgba(255,243,160,0.4)";
    ctx.beginPath();
    ctx.arc(VIEW_W - 88, 60, 46, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#fff3a0";
    ctx.beginPath();
    ctx.arc(VIEW_W - 88, 60, 30, 0, Math.PI * 2);
    ctx.fill();
    drawClouds(ctx, w, nowSec);
    drawHills(ctx, w, th);
  } else if (theme === "night") {
    drawStars(ctx, w);
    ctx.fillStyle = "rgba(230,235,255,0.25)";
    ctx.beginPath();
    ctx.arc(VIEW_W - 88, 60, 40, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#e8ecff";
    ctx.beginPath();
    ctx.arc(VIEW_W - 88, 60, 26, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = th.sky[1];
    ctx.beginPath();
    ctx.arc(VIEW_W - 78, 52, 22, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 0.22;
    drawClouds(ctx, w, nowSec);
    ctx.globalAlpha = 1;
    drawHills(ctx, w, th);
  } else if (theme === "underground") {
    drawUnderground(ctx, w);
  } else if (theme === "water") {
    drawWaterBg(ctx, w, nowSec);
  } else {
    drawCastleBg(ctx, w, nowSec);
  }
}

function drawHills(ctx: CanvasRenderingContext2D, w: World, th: (typeof THEMES)["day"]) {
  const groundY = GROUND_ROW * TILE;
  ctx.fillStyle = th.hill;
  for (let hx = 0; hx < w.level.width; hx += 26) {
    const sx = hx * TILE - w.cameraX * 0.5;
    if (sx < -220 || sx > VIEW_W + 220) continue;
    const hh = 64 + (hx % 3) * 22;
    ctx.beginPath();
    ctx.ellipse(sx, groundY + 2, 110, hh, 0, Math.PI, 0);
    ctx.fill();
  }
  // 茂み (地面に沿う)
  ctx.fillStyle = th.bush;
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
  th: (typeof THEMES)["day"],
) {
  switch (ch) {
    case "#": {
      // 地面
      ctx.fillStyle = th.ground;
      ctx.fillRect(px, py, TILE, TILE);
      if (ty === GROUND_ROW) {
        ctx.fillStyle = th.groundTop;
        ctx.fillRect(px, py, TILE, 10);
        ctx.fillStyle = th.groundTopLine;
        ctx.fillRect(px, py + 8, TILE, 2);
      }
      ctx.fillStyle = th.groundDot;
      const r = hash2(tx, ty);
      ctx.fillRect(px + 6 + r * 14, py + 14, 4, 4);
      ctx.fillRect(px + 4 + ((r * 7) % 1) * 18, py + 22, 3, 3);
      break;
    }
    case "B": {
      // レンガ
      ctx.fillStyle = th.brick;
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
    case "F": {
      // ファイアフラワー入りのはてなブロック (赤い ?)
      ctx.fillStyle = "#ff6b35";
      ctx.fillRect(px, py, TILE, TILE);
      ctx.strokeStyle = "#8a2a00";
      ctx.lineWidth = 2;
      ctx.strokeRect(px + 1, py + 1, TILE - 2, TILE - 2);
      ctx.fillStyle = "#fff";
      ctx.font = "bold 20px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("F", px + TILE / 2, py + TILE / 2 + 1);
      break;
    }
    case "S": {
      // スター入りのはてなブロック (金色の ★)
      const pulse = Math.sin(nowSec * 5 + tx * 0.7) > 0;
      ctx.fillStyle = pulse ? "#ffe95e" : "#ffd23d";
      ctx.fillRect(px, py, TILE, TILE);
      ctx.strokeStyle = "#8a6a00";
      ctx.lineWidth = 2;
      ctx.strokeRect(px + 1, py + 1, TILE - 2, TILE - 2);
      ctx.fillStyle = "#8a5a00";
      ctx.font = "bold 20px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("★", px + TILE / 2, py + TILE / 2 + 1);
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
  const th = THEMES[w.level.spec.theme ?? "day"];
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
          // ワープ土管は行き先のワールド番号を表示
          const warp = (w.level.spec.warps ?? []).find((wp) => wp.pipeX === tx);
          if (warp) {
            ctx.fillStyle = "#0d2b52";
            ctx.beginPath();
            ctx.arc(px + TILE / 2, py + offY - 16, 13, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = "#fff";
            ctx.font = "bold 16px sans-serif";
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillText(String(warp.toWorld), px + TILE / 2, py + offY - 15);
          }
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
      drawTile(ctx, ch, px, py + offY, tx, ty, nowSec, th);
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
  // 城ステージは旗ではなくクッパ戦 (溶岩の橋 + 斧) なので旗・城は描かない
  if (w.level.spec.boss) return;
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

function drawPiranha(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, t: number) {
  // 茎 (土管の中から伸びる)
  ctx.fillStyle = "#1f9e4d";
  ctx.fillRect(x + w / 2 - 4, y + 12, 8, h - 12);
  ctx.fillStyle = "#7be495";
  ctx.fillRect(x + w / 2 - 4, y + 12, 3, h - 12);
  // 葉
  ctx.fillStyle = "#27ae4f";
  ctx.beginPath();
  ctx.ellipse(x + 3, y + h - 8, 7, 4, -0.6, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(x + w - 3, y + h - 8, 7, 4, 0.6, 0, Math.PI * 2);
  ctx.fill();
  // 頭 (赤い球 + 白い斑点 + 口)
  const chomp = Math.sin(t * 6) * 2.5;
  ctx.fillStyle = "#e52521";
  ctx.beginPath();
  ctx.arc(x + w / 2, y + 10, 11, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.arc(x + w / 2 - 6, y + 3, 2.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x + w / 2 + 6, y + 5, 2.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x + w / 2 + 2, y + 13, 2, 0, Math.PI * 2);
  ctx.fill();
  // 口 (パクパク開閉)
  ctx.fillStyle = "#7a0d0d";
  ctx.beginPath();
  ctx.ellipse(x + w / 2, y + 12, 8, 3 + chomp, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#fff";
  ctx.fillRect(x + w / 2 - 7, y + 8, 4, 2.5);
  ctx.fillRect(x + w / 2 + 3, y + 8, 4, 2.5);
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

function drawFireFlower(ctx: CanvasRenderingContext2D, x: number, y: number, nowSec: number) {
  // オレンジの花 (茎 + 花びら + 顔)
  const sway = Math.sin(nowSec * 4) * 2;
  ctx.fillStyle = "#1f9e4d";
  ctx.fillRect(x + 11, y + 14, 4, 12);
  ctx.fillStyle = "#ff7b1c";
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    ctx.beginPath();
    ctx.arc(x + 13 + Math.cos(a) * 8, y + 10 + Math.sin(a) * 8, 4, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = "#fff3d6";
  ctx.beginPath();
  ctx.arc(x + 13 + sway * 0.3, y + 10, 6, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#222";
  ctx.beginPath();
  ctx.arc(x + 11 + sway * 0.3, y + 9, 1.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x + 15 + sway * 0.3, y + 9, 1.5, 0, Math.PI * 2);
  ctx.fill();
}

function drawStar(ctx: CanvasRenderingContext2D, x: number, y: number, nowSec: number) {
  // 金色のスター (回転しながら光る)
  const cx = x + 13;
  const cy = y + 13;
  const rot = Math.sin(nowSec * 3) * 0.3;
  const tw = 0.85 + Math.sin(nowSec * 6) * 0.15;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rot);
  ctx.scale(tw, tw);
  ctx.fillStyle = "#ffd94a";
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2 - Math.PI / 2;
    const r = i % 2 === 0 ? 13 : 6;
    const px = Math.cos(a) * r;
    const py = Math.sin(a) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#fff3a0";
  ctx.beginPath();
  ctx.arc(0, -2, 4, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawBowser(ctx: CanvasRenderingContext2D, b: Boss, camX: number, nowSec: number) {
  const x = b.x - camX;
  const y = b.y;
  const w = b.w;
  const h = b.h;
  if (b.flash > 0 && Math.floor(nowSec * 20) % 2 === 0) return; // 火の玉が当たった点滅
  const dir = b.vx >= 0 ? 1 : -1;
  // しっぽ
  ctx.fillStyle = "#e8a33d";
  ctx.beginPath();
  ctx.moveTo(x + (dir > 0 ? 2 : w - 2), y + h - 18);
  ctx.lineTo(x + (dir > 0 ? -14 : w + 14), y + h - 6);
  ctx.lineTo(x + (dir > 0 ? 2 : w - 2), y + h - 8);
  ctx.closePath();
  ctx.fill();
  // 足
  ctx.fillStyle = "#8a5a2b";
  ctx.fillRect(x + 6, y + h - 10, 12, 10);
  ctx.fillRect(x + w - 18, y + h - 10, 12, 10);
  // 甲羅 (赤いトゲ付き)
  ctx.fillStyle = "#c0392b";
  ctx.beginPath();
  ctx.ellipse(x + w / 2, y + h - 16, w / 2 + 2, h / 2 - 6, 0, Math.PI, 0);
  ctx.fill();
  ctx.fillStyle = "#fff";
  for (let i = -1; i <= 1; i++) {
    ctx.beginPath();
    ctx.moveTo(x + w / 2 + i * 14 - 5, y + 22);
    ctx.lineTo(x + w / 2 + i * 14, y + 10);
    ctx.lineTo(x + w / 2 + i * 14 + 5, y + 22);
    ctx.closePath();
    ctx.fill();
  }
  // 体 (クリーム色のお腹)
  ctx.fillStyle = "#f5e6c8";
  ctx.beginPath();
  ctx.ellipse(x + w / 2, y + h - 14, w / 2 - 6, 14, 0, 0, Math.PI * 2);
  ctx.fill();
  // 頭
  const hx = dir > 0 ? x + w - 8 : x + 8;
  ctx.fillStyle = "#e8a33d";
  ctx.beginPath();
  ctx.arc(hx, y + 12, 13, 0, Math.PI * 2);
  ctx.fill();
  // 角
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.moveTo(hx - 8, y + 4);
  ctx.lineTo(hx - 4, y - 8);
  ctx.lineTo(hx, y + 4);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(hx + 2, y + 2);
  ctx.lineTo(hx + 8, y - 8);
  ctx.lineTo(hx + 10, y + 4);
  ctx.closePath();
  ctx.fill();
  // 目 (怒り目)
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.arc(hx + dir * 3, y + 10, 4, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#c0392b";
  ctx.beginPath();
  ctx.arc(hx + dir * 4, y + 10, 2, 0, Math.PI * 2);
  ctx.fill();
  // 口 (キバ)
  ctx.fillStyle = "#7a0d0d";
  ctx.fillRect(hx - 8, y + 18, 16, 5);
  ctx.fillStyle = "#fff";
  ctx.fillRect(hx - 6, y + 18, 3, 4);
  ctx.fillRect(hx + 3, y + 18, 3, 4);
  // 腕
  ctx.fillStyle = "#e8a33d";
  ctx.fillRect(x + (dir > 0 ? w - 8 : 2), y + 26, 8, 16);
}

function drawLava(ctx: CanvasRenderingContext2D, w: World, nowSec: number) {
  const spec = w.level.spec.boss;
  if (!spec) return;
  const cam = w.cameraX;
  const x0 = spec.bridgeStart * TILE - cam;
  const x1 = (spec.bridgeEnd + 1) * TILE - cam;
  const topY = GROUND_ROW * TILE + 4;
  // 溶岩 (オレンジの海 + 波打つ表面)
  ctx.fillStyle = "#ff4d00";
  ctx.fillRect(x0, topY, x1 - x0, LEVEL_ROWS * TILE - topY);
  ctx.fillStyle = "#ffb300";
  ctx.beginPath();
  ctx.moveTo(x0, topY + 6);
  for (let x = x0; x <= x1; x += 16) {
    ctx.lineTo(x, topY + Math.sin(nowSec * 3 + x * 0.05) * 3);
  }
  ctx.lineTo(x1, topY + 10);
  ctx.lineTo(x0, topY + 10);
  ctx.closePath();
  ctx.fill();
  // 泡
  ctx.fillStyle = "#ffd94a";
  for (let i = 0; i < 6; i++) {
    const bx = x0 + ((i * 37 + nowSec * 20) % (x1 - x0));
    const by = topY + 14 + hash2(i, 41) * 26;
    ctx.beginPath();
    ctx.arc(bx, by, 3 + hash2(i, 43) * 3, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawAxe(ctx: CanvasRenderingContext2D, w: World) {
  const spec = w.level.spec.boss;
  if (!spec || w.bossClear) return;
  const cam = w.cameraX;
  const ax = spec.axeX * TILE - cam;
  const topY = 3 * TILE;
  const ay = (GROUND_ROW - 1) * TILE - 30;
  // 鎖 (天井から斧まで)
  ctx.fillStyle = "#9aa5b1";
  for (let y = topY; y < ay; y += 10) {
    ctx.fillRect(ax + 5, y, 4, 7);
  }
  // 斧 (灰色の刃 + 茶色の柄)
  ctx.fillStyle = "#8a5a2b";
  ctx.fillRect(ax + 4, ay - 14, 5, 26);
  ctx.fillStyle = "#c0c8d0";
  ctx.beginPath();
  ctx.moveTo(ax + 6, ay - 14);
  ctx.lineTo(ax + 20, ay - 20);
  ctx.lineTo(ax + 20, ay - 2);
  ctx.lineTo(ax + 6, ay - 2);
  ctx.closePath();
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
  // スター無敵: 虹色のオーラ
  if (p.star > 0) {
    const cols = ["#ff5252", "#ffd94a", "#69f0ae", "#40c4ff", "#e040fb"];
    ctx.fillStyle = cols[Math.floor(nowSec * 8) % cols.length];
    ctx.globalAlpha = 0.35;
    ctx.beginPath();
    ctx.ellipse(cx, py + h / 2, p.w + 8, h / 2 + 8, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
  }
  // ファイアマリオは白いオーバーオール (本家通り)
  const overalls = p.fire ? "#f8f8f8" : "#2b5cff";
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
  ctx.fillStyle = overalls;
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
  ctx.fillStyle = overalls;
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
  drawBackground(ctx, w, nowSec);
  drawLava(ctx, w, nowSec);
  drawAxe(ctx, w);
  drawFlagAndCastle(ctx, w);
  drawCheckpoint(ctx, w);
  drawTiles(ctx, w, nowSec);
  // コイン
  for (const c of w.coins) {
    if (c.taken) continue;
    drawCoin(ctx, c.x - cam, c.y, nowSec, c.phase);
  }
  // パワーアップ (キノコ / ファイアフラワー / スター)
  for (const m of w.mushrooms) {
    if (!m.active) continue;
    if (m.kind === "fire") drawFireFlower(ctx, m.x - cam, m.y, nowSec);
    else if (m.kind === "star") drawStar(ctx, m.x - cam, m.y, nowSec);
    else drawMushroom(ctx, m.x - cam, m.y);
  }
  // ファイアボール
  for (const f of w.fireballs) {
    if (!f.active) continue;
    const fx = f.x - cam;
    const fy = f.y;
    ctx.fillStyle = "#ff7b1c";
    ctx.beginPath();
    ctx.arc(fx + 5, fy + 5, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#ffd94a";
    ctx.beginPath();
    ctx.arc(fx + 5, fy + 5, 3.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "rgba(255,123,28,0.5)";
    ctx.beginPath();
    ctx.arc(fx + 5 - Math.sign(f.vx) * 8, fy + 5, 3.5, 0, Math.PI * 2);
    ctx.fill();
  }
  // クッパのハンマー・火炎
  for (const sh of w.bossShots) {
    if (!sh.active) continue;
    const sx = sh.x - cam;
    const sy = sh.y;
    if (sh.kind === "hammer") {
      ctx.save();
      ctx.translate(sx + 6, sy + 6);
      ctx.rotate(sh.t * 10);
      ctx.fillStyle = "#8a5a2b";
      ctx.fillRect(-2, -8, 4, 16);
      ctx.fillStyle = "#9aa5b1";
      ctx.fillRect(-8, -12, 16, 8);
      ctx.restore();
    } else {
      ctx.fillStyle = "#ff4d00";
      ctx.beginPath();
      ctx.ellipse(sx + 6, sy + 6, 9, 5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#ffd94a";
      ctx.beginPath();
      ctx.ellipse(sx + 6, sy + 6, 5, 3, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  // クッパ
  if (w.boss && w.boss.alive) {
    const b = w.boss;
    const bx = b.x - cam;
    if (bx > -80 && bx < VIEW_W + 80) drawBowser(ctx, b, cam, nowSec);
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
    else if (e.kind === "piranha") {
      // 土管の中に隠れている部分は描かない (天面でクリップ)
      ctx.save();
      ctx.beginPath();
      ctx.rect(ex - 2, -40, e.w + 4, e.baseY + 40);
      ctx.clip();
      drawPiranha(ctx, ex, e.y, e.w, e.h, e.t);
      ctx.restore();
    } else drawFlyer(ctx, ex, e.y, e.w, e.h, e.t);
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
    ctx.fillText(
      w.level.spec.boss ? "クッパを倒すか、斧に触れよう！" : "スタート！",
      VIEW_W / 2,
      VIEW_H / 2 + 24,
    );
    ctx.globalAlpha = 1;
  }
  // ワープ中バナー
  if (w.warping) {
    ctx.fillStyle = "rgba(0,0,0,0.55)";
    ctx.fillRect(0, VIEW_H / 2 - 40, VIEW_W, 80);
    ctx.fillStyle = "#7dd3fc";
    ctx.font = "bold 28px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("ワープゾーン！", VIEW_W / 2, VIEW_H / 2 - 10);
    ctx.fillStyle = "#fff";
    ctx.font = "bold 18px sans-serif";
    ctx.fillText(`ワールド ${w.warping.toWorld} へ！`, VIEW_W / 2, VIEW_H / 2 + 20);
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
    stage: MARIO_LEVELS[0].id,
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

  const setTouch = useCallback((key: "left" | "right" | "jump" | "run" | "down" | "fire", v: boolean) => {
    const w = worldRef.current;
    if (!w) return;
    if (key === "fire") {
      if (v) w.fireQueued = true;
      return;
    }
    if (key === "down") {
      w.input.down = v;
      return;
    }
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
          (toIdx) => {
            // ワープ土管: 指定ワールドの 1 面へ (スコア・コイン・残機は引き継ぐ)
            worldRef.current = createWorld(
              toIdx,
              { score: w.score, coins: w.coinCount, lives: w.lives },
              w.muted,
            );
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
          stage: MARIO_LEVELS[w.stageIdx].id,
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
      "KeyX",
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
        case "ArrowDown":
        case "KeyS":
          w.input.down = true;
          break;
        case "KeyX":
          if (!e.repeat) w.fireQueued = true;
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
        case "ArrowDown":
        case "KeyS":
          w.input.down = false;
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
            <span className="whitespace-nowrap">ステージ {hud.stage}</span>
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
                8ワールド・全{MARIO_LEVELS.length}ステージを駆け抜けよう！敵を踏んで、コインを集めて、旗を目指せ。城ではクッパを倒そう！
              </p>
              {/* ワールドマップ (ワールド別。クリア済みステージには ✓) */}
              <div className="flex max-h-44 flex-col gap-1 overflow-y-auto px-1">
                {[1, 2, 3, 4, 5, 6, 7, 8].map((world) => (
                  <div key={world} className="flex flex-wrap items-center justify-center gap-1.5">
                    <span className="mr-1 w-10 text-left text-xs font-black text-yellow-300">
                      W{world}
                    </span>
                    {MARIO_LEVELS.map((lv, i) =>
                      lv.id.startsWith(`${world}-`) ? (
                        <button
                          key={lv.id}
                          type="button"
                          onClick={(e) => {
                            setStartStage(i);
                            startStageRef.current = i;
                            blurButton(e);
                          }}
                          className={`relative rounded-lg px-2.5 py-1 text-xs font-bold ${
                            startStage === i
                              ? "bg-yellow-400 text-black"
                              : "bg-white/15 hover:bg-white/25"
                          }`}
                        >
                          {lv.id}
                          {lv.id.endsWith("-4") && " 🏰"}
                          {cleared.includes(lv.id) && (
                            <span
                              className="absolute -right-1.5 -top-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-green-500 text-[10px] font-black text-white"
                              title="クリア済み"
                            >
                              ✓
                            </span>
                          )}
                        </button>
                      ) : null,
                    )}
                  </div>
                ))}
              </div>
              <p className="text-xs text-white/60">
                {cleared.length > 0
                  ? `クリア済み: ${cleared.join("・")} (${cleared.length}/${MARIO_LEVELS.length})`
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
                Shift: ダッシュ　X: ファイアボール（ファイアマリオ時）　↓: 土管に入る
                <br />
                P: 一時停止　？ブロックは下から叩くとコイン！Fブロックでファイア、★ブロックでスター！
                <br />
                キノコを取ると大きくなって1回だけ耐えられるよ。ワープ土管に入ると別のワールドへ行けるよ。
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
                {clearInfo.last ? "👑 ピーチ姫を救った！" : "ステージクリア！"}
              </h2>
              {clearInfo.last && (
                <p className="text-sm text-white/85">
                  8ワールド・全{MARIO_LEVELS.length}ステージ制覇！ありがとうマリオ！
                </p>
              )}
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
            <TouchBtn label="▼" onChange={(v) => setTouch("down", v)} className="h-14 w-14 text-sm" />
          </div>
          <div className="flex gap-3">
            <TouchBtn label="ダッシュ" onChange={(v) => setTouch("run", v)} className="h-14 w-14 text-sm" />
            <TouchBtn label="🔥" onChange={(v) => setTouch("fire", v)} className="h-14 w-14 text-sm" />
            <TouchBtn label="ジャンプ" onChange={(v) => setTouch("jump", v)} className="h-20 w-20 text-base" />
          </div>
        </div>

        <p className="mt-2 text-center text-xs leading-relaxed text-white/60">
          ←→ / A D: 移動　Space / W / ↑: ジャンプ（長押しで高く）　Shift: ダッシュ　X: 火の玉　↓: 土管
          <br />
          緑の旗のチェックポイントを越えると、やられてもそこから再開できるよ。城ではクッパを倒すか斧に触れよう。
        </p>
      </div>
    </div>
  );
}
