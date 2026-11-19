// マリオ協力プレイ: ホスト権威スナップショット層 (pure モジュール)。
// React / DOM / 音声は一切使わない。MarioBros.tsx 側の World とは
// 構造的部分型 CoopWorldLike でつながる (循環 import 禁止のため、
// MarioBros.tsx からこちらを import する一方通行にする)。
// 契約: P1 (ホスト) のブラウザがシミュレーションを回し、P2 (ゲスト) は
// 入力だけ送る。ホストが 15Hz でスナップショットを送り、ゲストはそれを
// 描画する (ロールバック無し。ファイターのオンライン設計にならう)。
// ネット層は src/lib/marioCoopNet.ts (ネット・ロビー班が実装済み) の関数を
// 直接使う: onInput(cb) でゲスト入力を受け取り、sendSnapshot(snap) で
// 15Hz 送信、ゲストは sendInput(bits) で 30Hz 送信・onSnapshot(cb) で受信。
// 離散アクション (ファイアボタンの一撃・ポーズ・ステージ開始) は
// sendEvent/onEvent ({type:"fire"|"pause"|"stage-start", ...}) 経由。
// このファイルはネット層を import しない (pure を保つ)。

import {
  type CoopGateSpec,
  type CoopSwitchSpec,
  type CoopTeamBlockSpec,
  type EnemyKind,
  type LevelSpec,
} from "./marioLevels";

/** 協力プレイ専用ステージ (6つ。src/lib/marioCoopLevels.ts が所有)。
 *  統合前は MARIO_LEVELS 全ステージの暫定リストだったが、専用ステージへ
 *  置き換えた (ロビーで選べるのは協力専用の 6 ステージ)。 */
export { COOP_LEVELS } from "./marioCoopLevels";
export type { CoopLevelSpec } from "./marioCoopLevels";

/** ホストがスナップショットを送る頻度 (Hz)。 */
export const COOP_SNAPSHOT_HZ = 15;
/** ゲストが入力を送る頻度 (Hz)。 */
export const COOP_INPUT_HZ = 30;
/** スイッチでゲートが開いている時間 (秒)。 */
export const COOP_GATE_OPEN_SECONDS = 6;
/** 旗で先に着いたプレイヤーが相方を待つ時間 (秒)。 */
export const COOP_FLAG_WAIT_SECONDS = 10;
/** シャボン玉で復活するまでの時間 (秒)。 */
export const COOP_BUBBLE_SECONDS = 3;
/** チームブロックが光っている時間 (秒)。2人目の突きの猶予。 */
export const COOP_TEAM_LIT_SECONDS = 1;

/** ゲスト→ホストの入力。jumpQueued は押した瞬間の1フレームだけ立つ。
 *  ビット割当ては marioCoopNet.ts との契約 (6ビット。sendInput が 0x3f で
 *  マスクするため、これ以上増やせない)。ファイアボタンの一撃はビットに
 *  載せられないので、別途 sendEvent({type:"fire"}) で送る。 */
export interface MarioCoopInput {
  left: boolean;
  right: boolean;
  jump: boolean;
  run: boolean;
  down: boolean;
  jumpQueued: boolean;
}

/** 入力ビットマスク: 1=left 2=right 4=jump 8=run 16=down 32=jumpQueued。 */
export function encodeMarioCoopInput(inp: MarioCoopInput): number {
  let bits = 0;
  if (inp.left) bits |= 1;
  if (inp.right) bits |= 2;
  if (inp.jump) bits |= 4;
  if (inp.run) bits |= 8;
  if (inp.down) bits |= 16;
  if (inp.jumpQueued) bits |= 32;
  return bits & 0x3f;
}

export function decodeMarioCoopInput(bits: number): MarioCoopInput {
  return {
    left: (bits & 1) !== 0,
    right: (bits & 2) !== 0,
    jump: (bits & 4) !== 0,
    run: (bits & 8) !== 0,
    down: (bits & 16) !== 0,
    jumpQueued: (bits & 32) !== 0,
  };
}

/** スナップショットに載せるイベント。ゲストはこれを見て SFX だけ鳴らす
 *  (ホストが既に鳴らしているので、ゲスト側でエンジン音は鳴らさない)。 */
export type CoopEventKind =
  | "coin"
  | "stomp"
  | "power"
  | "death"
  | "goal"
  | "switch"
  | "teambreak"
  | "1up";

export interface CoopEvent {
  kind: CoopEventKind;
  x?: number;
  y?: number;
  /** イベントを起こしたプレイヤー (1 | 2)。 */
  by?: 1 | 2;
}

/** スナップショットに載せるプレイヤー1人分。null = そのスロットは不在。 */
export interface CoopPlayerSnap {
  x: number;
  y: number;
  vx: number;
  vy: number;
  w: number;
  h: number;
  big: boolean;
  fire: boolean;
  star: number;
  dead: boolean;
  facing: 1 | -1;
  onGround: boolean;
  invuln: number;
  crouching: boolean;
  climbing: boolean;
  /** シャボン玉中の残り時間 (秒)。0 = 通常。 */
  bubbleT: number;
}

export interface CoopEnemySnap {
  kind: EnemyKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  w: number;
  h: number;
  alive: boolean;
  shell: boolean;
  shellMoving: boolean;
  t: number;
  baseY: number;
  state: number;
  /** 実行時フィールド (ホスト昇格後にそのまま simulate するため)。 */
  onGround?: boolean;
  active?: boolean;
  t2?: number;
}

export interface CoopMushroomSnap {
  kind: "mushroom" | "fire" | "star" | "oneup";
  x: number;
  y: number;
  vx: number;
  vy: number;
  w: number;
  h: number;
  rising: number;
  active: boolean;
  /** 実行時フィールド (ホスト昇格後にそのまま simulate するため)。 */
  onGround?: boolean;
}

export interface CoopFireballSnap {
  x: number;
  y: number;
  vx: number;
  vy: number;
  active: boolean;
  bounces: number;
  owner: 1 | 2;
}

export interface CoopGateSnap {
  id: string;
  open: boolean;
  /** 開いている残り時間 (秒)。閉じているときは 0。 */
  remain: number;
}

export interface CoopLiftSnap {
  x: number;
  y: number;
  dx: number;
  dy: number;
}

export interface CoopBossSnap {
  x: number;
  y: number;
  vx: number;
  vy: number;
  hp: number;
  alive: boolean;
  falling: boolean;
  flash: number;
}

export type CoopPhase = "title" | "playing" | "paused" | "clear" | "gameover";

/** ホスト→ゲストのスナップショット (15Hz)。JSON で送れる形だけにする。 */
export interface CoopSnapshot {
  /** 送信側の通し番号。ゲストは古いスナップショットを捨てる目安に使う。 */
  seq: number;
  /** 送信時刻 (performance.now() 相当の ms。無ければ Date.now())。 */
  at: number;
  players: [CoopPlayerSnap | null, CoopPlayerSnap | null];
  enemies: CoopEnemySnap[];
  mushrooms: CoopMushroomSnap[];
  fireballs: CoopFireballSnap[];
  /** 取ったコインの index (LevelSpec.coins の順番)。 */
  coinsTaken: number[];
  /** 変わったタイルだけ [x, y, ch]。ブロック破壊・ゲート開閉など。 */
  gridDiff: [number, number, string][];
  gates: CoopGateSnap[];
  lifts: CoopLiftSnap[];
  boss: CoopBossSnap | null;
  score: number;
  coinCount: number;
  lives: number;
  timeLeft: number;
  cameraX: number;
  phase: CoopPhase;
  /** 旗の到着状態。p1/p2 = 旗に触れたか、tLeft = 相方待ちの残り秒。 */
  flag: { p1: boolean; p2: boolean; tLeft: number };
  /** このスナップショットまでの間に起きたイベント (送信後に空になる)。 */
  events: CoopEvent[];
}

// ---- World の構造的部分型 (MarioBros.tsx の World と構造で一致させる) ----

export interface CoopPlayerLike {
  x: number;
  y: number;
  vx: number;
  vy: number;
  w: number;
  h: number;
  big: boolean;
  fire: boolean;
  star: number;
  dead: boolean;
  facing: 1 | -1;
  onGround: boolean;
  invuln: number;
  crouching: boolean;
  climbing: boolean;
  bubbleT: number;
}

export interface CoopEnemyLike {
  kind: EnemyKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  w: number;
  h: number;
  alive: boolean;
  shell: boolean;
  shellMoving: boolean;
  t: number;
  baseY: number;
  state: number;
  /** 実行時フィールド。スナップショット適用時に無ければ既定値を入れる。 */
  onGround?: boolean;
  active?: boolean;
  t2?: number;
}

export interface CoopMushroomLike {
  kind: "mushroom" | "fire" | "star" | "oneup";
  x: number;
  y: number;
  vx: number;
  vy: number;
  w: number;
  h: number;
  rising: number;
  active: boolean;
  /** 実行時フィールド。スナップショット適用時に無ければ false。 */
  onGround?: boolean;
}

export interface CoopFireballLike {
  x: number;
  y: number;
  vx: number;
  vy: number;
  active: boolean;
  bounces: number;
  owner: 1 | 2;
}

export interface CoopLiftLike {
  x: number;
  y: number;
  dx: number;
  dy: number;
}

export interface CoopBossLike {
  x: number;
  y: number;
  vx: number;
  vy: number;
  hp: number;
  alive: boolean;
  falling: boolean;
  flash: number;
}

export interface CoopGateLike {
  id: string;
  open: boolean;
  remain: number;
}

export interface CoopFlagLike {
  p1: boolean;
  p2: boolean;
  tLeft: number;
}

/** serialize / apply が読む・書く World の最小構造。MarioBros.tsx の
 *  World はこの構造を満たす (余分なフィールドがあってもよい)。 */
export interface CoopWorldLike {
  player: CoopPlayerLike;
  player2: CoopPlayerLike | null;
  enemies: CoopEnemyLike[];
  mushrooms: CoopMushroomLike[];
  fireballs: CoopFireballLike[];
  coins: { x: number; y: number; taken: boolean }[];
  /** 基準グリッド (buildLevel の結果。gridDiff の差分元)。 */
  baseGrid: string[];
  /** 現在の書き換え可能グリッド。 */
  grid: string[];
  /** ゲートの実行時状態 (MarioBros.tsx の World.coopGates と同じ名前)。 */
  coopGates: CoopGateLike[];
  lifts: CoopLiftLike[];
  boss: CoopBossLike | null;
  score: number;
  coinCount: number;
  lives: number;
  timeLeft: number;
  cameraX: number;
  phase: CoopPhase;
  /** 旗の到着状態 (MarioBros.tsx の World.coopFlag と同じ名前)。 */
  coopFlag: CoopFlagLike;
  /** 未送信のイベントキュー。serialize が吸い出して空にする。 */
  coopEvents: CoopEvent[];
  coopSeq: number;
}

// ---- ネット層の契約 (実装は src/lib/marioCoopNet.ts。ここは型の注記だけ) ----
// MarioBros.tsx は marioCoopNet.ts の関数を直接使う:
//   onInput(cb: (bits) => void) / sendSnapshot(snap: unknown) /
//   sendInput(bits: number) / onSnapshot(cb: (snap: unknown) => void) /
//   sendEvent(evt: {type: string, ...}) / onEvent(cb) / onPeerLeft(cb)。
// セッションの形は MarioCoopSession {roomId, slot, stageId, peerName}
// (marioCoopNet.ts)。このファイルに同形の型を置かない (二重契約を避ける)。
// イベント種別 (MarioBros <-> marioCoopNet の合意):
//   {type:"fire"} … ゲストのファイアボタン一撃 (ホストが fireQueued2 へ)。
//   {type:"pause", paused: boolean} … ホストのポーズ (ゲストへ反映)。
//   {type:"stage-start", stageId: string} … ホストのステージ開始 (ゲストを自動開始)。

// ---- スナップショット ----

function snapPlayer(p: CoopPlayerLike | null): CoopPlayerSnap | null {
  if (!p) return null;
  return {
    x: p.x,
    y: p.y,
    vx: p.vx,
    vy: p.vy,
    w: p.w,
    h: p.h,
    big: p.big,
    fire: p.fire,
    star: p.star,
    dead: p.dead,
    facing: p.facing,
    onGround: p.onGround,
    invuln: p.invuln,
    crouching: p.crouching,
    climbing: p.climbing,
    bubbleT: p.bubbleT,
  };
}

/** World からスナップショットを作る。イベントキューを吸い出して空にする。
 *  gridDiff は baseGrid との差分だけを載せる (毎回全グリッドを送らない)。 */
export function serializeCoopSnapshot(w: CoopWorldLike, at = Date.now()): CoopSnapshot {
  w.coopSeq += 1;
  const gridDiff: [number, number, string][] = [];
  for (let y = 0; y < w.grid.length; y++) {
    const row = w.grid[y];
    const base = w.baseGrid[y] ?? "";
    const len = Math.max(row.length, base.length);
    for (let x = 0; x < len; x++) {
      const ch = row[x] ?? ".";
      if (ch !== (base[x] ?? ".")) gridDiff.push([x, y, ch]);
    }
  }
  const events = w.coopEvents.splice(0, w.coopEvents.length);
  return {
    seq: w.coopSeq,
    at,
    players: [snapPlayer(w.player), snapPlayer(w.player2)],
    enemies: w.enemies.map((e) => ({
      kind: e.kind,
      x: e.x,
      y: e.y,
      vx: e.vx,
      vy: e.vy,
      w: e.w,
      h: e.h,
      alive: e.alive,
      shell: e.shell,
      shellMoving: e.shellMoving,
      t: e.t,
      baseY: e.baseY,
      state: e.state,
      onGround: e.onGround ?? false,
      active: e.active ?? true,
      t2: e.t2 ?? 0,
    })),
    mushrooms: w.mushrooms.map((m) => ({
      kind: m.kind,
      x: m.x,
      y: m.y,
      vx: m.vx,
      vy: m.vy,
      w: m.w,
      h: m.h,
      rising: m.rising,
      active: m.active,
      onGround: m.onGround ?? false,
    })),
    fireballs: w.fireballs.map((f) => ({
      x: f.x,
      y: f.y,
      vx: f.vx,
      vy: f.vy,
      active: f.active,
      bounces: f.bounces,
      owner: f.owner,
    })),
    coinsTaken: w.coins.map((c, i) => (c.taken ? i : -1)).filter((i) => i >= 0),
    gridDiff,
    gates: w.coopGates.map((g) => ({ id: g.id, open: g.open, remain: g.remain })),
    lifts: w.lifts.map((l) => ({ x: l.x, y: l.y, dx: l.dx, dy: l.dy })),
    boss: w.boss
      ? {
          x: w.boss.x,
          y: w.boss.y,
          vx: w.boss.vx,
          vy: w.boss.vy,
          hp: w.boss.hp,
          alive: w.boss.alive,
          falling: w.boss.falling,
          flash: w.boss.flash,
        }
      : null,
    score: w.score,
    coinCount: w.coinCount,
    lives: w.lives,
    timeLeft: w.timeLeft,
    cameraX: w.cameraX,
    phase: w.phase,
    flag: { p1: w.coopFlag.p1, p2: w.coopFlag.p2, tLeft: w.coopFlag.tLeft },
    events,
  };
}

/** スナップショットを World へ適用する (ゲスト側)。既存の World オブジェクトを
 *  その場で書き換える (参照を保つため再生成しない)。古い seq は無視する。
 *  戻り値は適用したイベント (ゲストはこれで SFX だけ鳴らす)。 */
export function applyCoopSnapshot(
  w: CoopWorldLike,
  snap: CoopSnapshot,
  lastSeq: number,
): { applied: boolean; events: CoopEvent[] } {
  if (snap.seq <= lastSeq) return { applied: false, events: [] };
  const writePlayer = (dst: CoopPlayerLike | null, src: CoopPlayerSnap | null) => {
    if (!dst || !src) return;
    dst.x = src.x;
    dst.y = src.y;
    dst.vx = src.vx;
    dst.vy = src.vy;
    dst.w = src.w;
    dst.h = src.h;
    dst.big = src.big;
    dst.fire = src.fire;
    dst.star = src.star;
    dst.dead = src.dead;
    dst.facing = src.facing;
    dst.onGround = src.onGround;
    dst.invuln = src.invuln;
    dst.crouching = src.crouching;
    dst.climbing = src.climbing;
    dst.bubbleT = src.bubbleT;
  };
  writePlayer(w.player, snap.players[0]);
  if (snap.players[1] === null) {
    // ホスト側で相方が消えた (切断でソロ継続)。ゲスト側も消す。
    w.player2 = null;
  } else {
    // player2 が無い World (ソロから作った等) には書き込めない。
    // ホスト昇格時は rebuildWorldFromSnapshot が協力 World を作り直すので、
    // そちらでは player2 が存在する。
    writePlayer(w.player2, snap.players[1]);
  }
  // 敵・キノコ・火の玉は配列ごと置き換え (ホスト権威。ゲストは生成しない)。
  // ただし World 側の他のフィールド (active など) を壊さないよう、スナップの
  // 形に合わせて作り直す。呼び出し側が CoopWorldLike の配列を差し替える。
  (w as { enemies: CoopEnemyLike[] }).enemies = snap.enemies.map((e) => ({
    kind: e.kind,
    x: e.x,
    y: e.y,
    vx: e.vx,
    vy: e.vy,
    w: e.w,
    h: e.h,
    alive: e.alive,
    shell: e.shell,
    shellMoving: e.shellMoving,
    t: e.t,
    baseY: e.baseY,
    state: e.state,
    onGround: e.onGround ?? false,
    active: e.active ?? true,
    t2: e.t2 ?? 0,
  }));
  (w as { mushrooms: CoopMushroomLike[] }).mushrooms = snap.mushrooms.map((m) => ({
    kind: m.kind,
    x: m.x,
    y: m.y,
    vx: m.vx,
    vy: m.vy,
    w: m.w,
    h: m.h,
    rising: m.rising,
    active: m.active,
    onGround: m.onGround ?? false,
  }));
  (w as { fireballs: CoopFireballLike[] }).fireballs = snap.fireballs.map((f) => ({
    x: f.x,
    y: f.y,
    vx: f.vx,
    vy: f.vy,
    active: f.active,
    bounces: f.bounces,
    owner: f.owner,
  }));
  const taken = new Set(snap.coinsTaken);
  w.coins.forEach((c, i) => {
    c.taken = taken.has(i);
  });
  // グリッドは基準 + 差分で復元する。
  w.grid = w.baseGrid.map((row) => row);
  for (const [x, y, ch] of snap.gridDiff) {
    if (y < 0 || y >= w.grid.length) continue;
    const row = w.grid[y];
    if (x < 0 || x >= row.length) continue;
    w.grid[y] = row.slice(0, x) + ch + row.slice(x + 1);
  }
  for (const g of snap.gates) {
    const dst = w.coopGates.find((d) => d.id === g.id);
    if (dst) {
      dst.open = g.open;
      dst.remain = g.remain;
    }
  }
  snap.lifts.forEach((l, i) => {
    const dst = w.lifts[i];
    if (dst) {
      dst.x = l.x;
      dst.y = l.y;
      dst.dx = l.dx;
      dst.dy = l.dy;
    }
  });
  if (snap.boss && w.boss) {
    w.boss.x = snap.boss.x;
    w.boss.y = snap.boss.y;
    w.boss.vx = snap.boss.vx;
    w.boss.vy = snap.boss.vy;
    w.boss.hp = snap.boss.hp;
    w.boss.alive = snap.boss.alive;
    w.boss.falling = snap.boss.falling;
    w.boss.flash = snap.boss.flash;
  } else if (!snap.boss) {
    w.boss = null;
  }
  w.score = snap.score;
  w.coinCount = snap.coinCount;
  w.lives = snap.lives;
  w.timeLeft = snap.timeLeft;
  w.cameraX = snap.cameraX;
  w.phase = snap.phase;
  w.coopFlag.p1 = snap.flag.p1;
  w.coopFlag.p2 = snap.flag.p2;
  w.coopFlag.tLeft = snap.flag.tLeft;
  return { applied: true, events: snap.events };
}

/** ゲスト側の補間 (デッドレコニング)。スナップショットは 15Hz しか来ないため、
 *  そのままではホスト側のマリオ (P1) や敵が 66ms ごとにテレポートして見える。
 *  最後のスナップショットの位置＋速度から、経過時間だけ進めた位置を World へ
 *  書き込む。次のスナップショットまでの間 (1/15秒) でクランプし、外挿の
 *  行き過ぎを防ぐ。P2 (ゲスト自身) はローカル入力で滑らかに動くため触らない。
 *  呼び出し側は毎フレーム update() の後・draw の前に呼ぶこと。 */
export function extrapolateCoopSnapshot(w: CoopWorldLike, snap: CoopSnapshot, elapsedSec: number): void {
  const t = Math.max(0, Math.min(elapsedSec, 1 / COOP_SNAPSHOT_HZ));
  if (t === 0) return;
  const p1 = snap.players[0];
  if (p1) {
    w.player.x = p1.x + p1.vx * t;
    w.player.y = p1.y + p1.vy * t;
  }
  const moveList = (
    dst: { x: number; y: number }[],
    src: { x: number; y: number; vx: number; vy: number }[],
  ) => {
    const n = Math.min(dst.length, src.length);
    for (let i = 0; i < n; i++) {
      dst[i].x = src[i].x + src[i].vx * t;
      dst[i].y = src[i].y + src[i].vy * t;
    }
  };
  moveList(w.enemies, snap.enemies);
  moveList(w.mushrooms, snap.mushrooms);
  moveList(w.fireballs, snap.fireballs);
  if (snap.boss && w.boss) {
    w.boss.x = snap.boss.x + snap.boss.vx * t;
    w.boss.y = snap.boss.y + snap.boss.vy * t;
  }
}

/** ホスト交代用: 仕様と最後のスナップショットから、新ホストの World を作る。
 *  makeWorld は呼び出し側 (MarioBros.tsx の createWorld) が渡す工場関数。
 *  作った World にスナップショットを適用して返す。 */
export function rebuildWorldFromSnapshot<T extends CoopWorldLike>(
  spec: LevelSpec,
  snap: CoopSnapshot,
  makeWorld: (spec: LevelSpec) => T,
): T {
  const w = makeWorld(spec);
  // seq は引き継ぐ (古いスナップショットを新ホストが再適用しないため)。
  w.coopSeq = snap.seq;
  applyCoopSnapshot(w, snap, snap.seq - 1);
  return w;
}

/** 協力用の仕掛け (スイッチ・ゲート・チームブロック) の初期状態を作る。
 *  仕様が無ければ空 (そのステージは協力でも通常通り遊べる)。 */
export function initCoopGizmos(spec: LevelSpec): {
  switches: (CoopSwitchSpec & { pressed: boolean })[];
  gates: (CoopGateSpec & { open: boolean; remain: number })[];
  teamBlocks: (CoopTeamBlockSpec & { lit: boolean; litT: number })[];
} {
  const coop = spec.coop;
  return {
    switches: (coop?.switches ?? []).map((s) => ({ ...s, pressed: false })),
    gates: (coop?.gates ?? []).map((g) => ({ ...g, open: false, remain: 0 })),
    teamBlocks: (coop?.teamBlocks ?? []).map((t) => ({ ...t, lit: false, litT: 0 })),
  };
}
