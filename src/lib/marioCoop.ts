// マリオ協力プレイ: ホスト権威スナップショット層 (pure モジュール)。
// React / DOM / 音声は一切使わない。MarioBros.tsx 側の World とは
// 構造的部分型 CoopWorldLike でつながる (循環 import 禁止のため、
// MarioBros.tsx からこちらを import する一方通行にする)。
// 契約: P1 (ホスト) のブラウザがシミュレーションを回し、P2 (ゲスト) は
// 入力だけ送る。ホストが 30Hz でスナップショットを送り、ゲストはそれを
// 描画する (ロールバック無し。ファイターのオンライン設計にならう)。
// ネット層は src/lib/marioCoopNet.ts (ネット・ロビー班が実装済み) の関数を
// 直接使う: onInput(cb) でゲスト入力を受け取り、sendSnapshot(snap) で
// 30Hz 送信、ゲストは sendInput(bits) で 30Hz 送信・onSnapshot(cb) で受信。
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

/** ホストがスナップショットを送る頻度 (Hz)。
 *  LAT-COOP30 (2026-11-20): 15Hz → 30Hz。実測サイズは 3.2〜7.7KB/回
 *  (敵 14〜29 体が大半。busy 時 ~6.8KB) で、30Hz でも下り ~100〜230 KiB/s
 *  と小さいため頻度を上げた。ゲストの描画補間は 33ms 間隔でも
 *  COOP_INTERP_DELAY_MS (約2区間分) で滑らかに動く。 */
export const COOP_SNAPSHOT_HZ = 30;
/** ゲストが入力を送る頻度 (Hz)。 */
export const COOP_INPUT_HZ = 30;
/** P2 (ゲスト側キャラ) のコヨーテタイム (秒)。ホスト権威・30Hz + 往復遅延では
 *  ゲストのジャンプ入力がホストに届く頃には P2 が崖端を過ぎていることがある
 *  (到着時にコヨーテ 0.1s が既に切れてジャンプが消える。2026-11-24 夜班の
 *  プローブで確認: 縁 20px/10px 手前のジャンプがホストで 0/1 回しか離陸しない)。
 *  ネット遅延の吸収用に P2 だけ 0.25s に延ばす。P1 は本家通り 0.1s のまま。
 *  updatePlayer は P1/P2 共通のため、スロットで窓を切り替える
 *  (ホスト側 sim とゲスト側ローカル sim の両方で同じ値になり、一致が保たれる)。 */
export const COOP_P2_COYOTE_SECONDS = 0.25; // 2026-11-25: 0.2→0.25 (ゲストのジャンプをさらに拾いやすくする)
/** スイッチでゲートが開いている時間 (秒)。 */
export const COOP_GATE_OPEN_SECONDS = 8; // 2026-11-25: 6→8 (スイッチで開くゲートの開放時間を延ばし、ゲストの通過余裕を増やす)
/** 旗で先に着いたプレイヤーが相方を待つ時間 (秒)。 */
export const COOP_FLAG_WAIT_SECONDS = 10;
/** シャボン玉で復活するまでの時間 (秒)。 */
export const COOP_BUBBLE_SECONDS = 3;
/** チームブロックが光っている時間 (秒)。2人目の突きの猶予。 */
export const COOP_TEAM_LIT_SECONDS = 1.5; // 2026-11-25: 1→1.5 (同時押しの猶予を増やす)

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

/** ホスト→ゲストのスナップショット (30Hz)。JSON で送れる形だけにする。 */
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

/** スナップショットの形の検証 (2026-11-20)。ホストはゲストにとって信頼できない
 *  相手のため、applyCoopSnapshot の入り口で弾く。異常なら false
 *  (そのスナップショットは捨てる)。数値は有限値のみ、配列は件数上限付き。
 *  サーバー側でもレート・件数・バイト数を制限しているが、ここが最後の砦。 */
const COOP_SNAPSHOT_EVENT_KINDS: readonly string[] = ["coin", "stomp", "power", "death", "goal", "switch", "teambreak", "1up"];
const COOP_SNAPSHOT_PHASES: readonly string[] = ["title", "playing", "paused", "clear", "gameover"];
function isFiniteNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}
function isValidCoopPlayerSnap(p: unknown): boolean {
  if (!p || typeof p !== "object") return false;
  const s = p as CoopPlayerSnap;
  return (
    isFiniteNum(s.x) && isFiniteNum(s.y) && isFiniteNum(s.vx) && isFiniteNum(s.vy) &&
    isFiniteNum(s.w) && isFiniteNum(s.h) && isFiniteNum(s.star) && isFiniteNum(s.invuln) &&
    isFiniteNum(s.bubbleT) && (s.facing === 1 || s.facing === -1) &&
    typeof s.big === "boolean" && typeof s.fire === "boolean" && typeof s.dead === "boolean" &&
    typeof s.onGround === "boolean" && typeof s.crouching === "boolean" && typeof s.climbing === "boolean"
  );
}
export function isValidCoopSnapshot(snap: unknown): snap is CoopSnapshot {
  if (!snap || typeof snap !== "object") return false;
  const s = snap as CoopSnapshot;
  if (!isFiniteNum(s.seq) || !isFiniteNum(s.at)) return false;
  if (!Array.isArray(s.players) || s.players.length !== 2) return false;
  if (s.players[0] !== null && !isValidCoopPlayerSnap(s.players[0])) return false;
  if (s.players[1] !== null && !isValidCoopPlayerSnap(s.players[1])) return false;
  const arrOk = (a: unknown, max: number) => Array.isArray(a) && a.length <= max;
  if (!arrOk(s.enemies, 200) || !arrOk(s.mushrooms, 200) || !arrOk(s.fireballs, 200)) return false;
  if (!arrOk(s.coinsTaken, 1000) || !arrOk(s.gridDiff, 5000)) return false;
  if (!arrOk(s.gates, 100) || !arrOk(s.lifts, 100) || !arrOk(s.events, 100)) return false;
  for (const e of s.enemies as CoopEnemySnap[]) {
    if (!e || typeof e !== "object" || !isFiniteNum(e.x) || !isFiniteNum(e.y) || !isFiniteNum(e.vx) || !isFiniteNum(e.vy)) return false;
  }
  for (const m of s.mushrooms as CoopMushroomSnap[]) {
    if (!m || typeof m !== "object" || !isFiniteNum(m.x) || !isFiniteNum(m.y) || !isFiniteNum(m.vx) || !isFiniteNum(m.vy)) return false;
  }
  for (const f of s.fireballs as CoopFireballSnap[]) {
    if (!f || typeof f !== "object" || !isFiniteNum(f.x) || !isFiniteNum(f.y) || !isFiniteNum(f.vx) || !isFiniteNum(f.vy)) return false;
  }
  if (!s.coinsTaken.every((c) => isFiniteNum(c))) return false;
  for (const d of s.gridDiff as [number, number, string][]) {
    if (!Array.isArray(d) || d.length !== 3 || !isFiniteNum(d[0]) || !isFiniteNum(d[1]) || typeof d[2] !== "string" || d[2].length !== 1) return false;
  }
  for (const l of s.lifts as CoopLiftSnap[]) {
    if (!l || typeof l !== "object" || !isFiniteNum(l.x) || !isFiniteNum(l.y) || !isFiniteNum(l.dx) || !isFiniteNum(l.dy)) return false;
  }
  if (s.boss !== null && s.boss !== undefined) {
    const b = s.boss as CoopBossSnap;
    if (typeof b !== "object" || !isFiniteNum(b.x) || !isFiniteNum(b.y) || !isFiniteNum(b.vx) || !isFiniteNum(b.vy) || !isFiniteNum(b.hp)) return false;
  }
  if (!s.flag || typeof s.flag !== "object" || typeof s.flag.p1 !== "boolean" || typeof s.flag.p2 !== "boolean" || !isFiniteNum(s.flag.tLeft)) return false;
  if (!isFiniteNum(s.score) || !isFiniteNum(s.coinCount) || !isFiniteNum(s.lives) || !isFiniteNum(s.timeLeft) || !isFiniteNum(s.cameraX)) return false;
  if (typeof s.phase !== "string" || !COOP_SNAPSHOT_PHASES.includes(s.phase)) return false;
  for (const ev of s.events as CoopEvent[]) {
    if (!ev || typeof ev !== "object" || !COOP_SNAPSHOT_EVENT_KINDS.includes(ev.kind)) return false;
  }
  return true;
}

/** スナップショットを World へ適用する (ゲスト側)。既存の World オブジェクトを
 *  その場で書き換える (参照を保つため再生成しない)。古い seq は無視する。
 *  戻り値は適用したイベント (ゲストはこれで SFX だけ鳴らす)。 */
export function applyCoopSnapshot(
  w: CoopWorldLike,
  snap: CoopSnapshot,
  lastSeq: number,
  opts?: { skipPlayer2Pos?: boolean },
): { applied: boolean; events: CoopEvent[] } {
  if (snap.seq <= lastSeq) return { applied: false, events: [] };
  // 形の壊れたスナップショット (非配列・NaN・巨大配列など) は捨てる。
  // そのまま適用すると .map / new Set / 直接参照で例外になり、ワールドが
  // 半更新の壊れた状態になる。seq の古さ判定の後に置く (古いものは先に捨てる)。
  if (!isValidCoopSnapshot(snap)) return { applied: false, events: [] };
  // skipPos: P2 (ゲスト自身) は位置・速度を上書きしない。ゲストはローカル入力で
  // P2 を動かしており、ホストの遅れた位置で毎回上書きするとワープして見える
  // ため、位置の寄せは別途 CoopP2Recon (リコンシリエーション) に任せる。
  // 離散フィールド (big/fire/dead 等) はホスト権威でそのまま適用する。
  const writePlayer = (dst: CoopPlayerLike | null, src: CoopPlayerSnap | null, skipPos = false) => {
    if (!dst || !src) return;
    if (!skipPos) {
      dst.x = src.x;
      dst.y = src.y;
      dst.vx = src.vx;
      dst.vy = src.vy;
    }
    dst.w = src.w;
    dst.h = src.h;
    dst.big = src.big;
    dst.fire = src.fire;
    dst.star = src.star;
    dst.dead = src.dead;
    dst.facing = src.facing;
    // onGround は物理状態 (位置・速度と同じくローカル sim が持つ)。
    // skipPos (P2) のときはホストの遅れた値で上書きしない (空中で
    // true に戻るとジャンプ中の判定・リコンシリエーションが壊れる)。
    if (!skipPos) dst.onGround = src.onGround;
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
    writePlayer(w.player2, snap.players[1], opts?.skipPlayer2Pos === true);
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

/** ゲスト側の補間 (デッドレコニング)。スナップショットは 30Hz しか来ないため、
 *  そのままではホスト側のマリオ (P1) や敵が 33ms ごとにテレポートして見える。
 *  最後のスナップショットの位置＋速度から、経過時間だけ進めた位置を World へ
 *  書き込む。COOP_EXTRAPOLATE_MAX_SEC (100ms = 3区間) でクランプし、外挿の
 *  行き過ぎを防ぐ。P2 (ゲスト自身) はローカル入力で滑らかに動くため触らない。
 *  呼び出し側は毎フレーム update() の後・draw の前に呼ぶこと。 */
export function extrapolateCoopSnapshot(w: CoopWorldLike, snap: CoopSnapshot, elapsedSec: number): void {
  const t = Math.max(0, Math.min(elapsedSec, COOP_EXTRAPOLATE_MAX_SEC));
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

// ---- ゲスト側の描画補間 (スナップショット間補間 + P2 リコンシリエーション) ----

/** 描画補間用のスナップショット枠。snap.at はホストの送信時刻
 *  (Date.now() 相当)、arrivedAt はゲストの到着時刻 (同じく Date.now() 相当)。
 *  両者の差 (arrivedAt - at) は片道遅延＋時計ずれで、時計オフセットの
 *  推定に使う。 */
export interface CoopSnapFrame {
  snap: CoopSnapshot;
  arrivedAt: number;
}

/** 描画補間の基準遅延 (ms)。スナップショット間隔 33ms (30Hz) の約3区間分。
 *  描画時刻をこの分だけ過去に置くことで、挟む2点が揃う確率を上げる。
 *  遅延が長いほど滑らかだが、ホストの動きに対する見た目の遅れが増える
 *  (リモートのキャラなので、一定の遅れ自体は気にならない)。
 *  LAT-COOP30 (2026-11-20): 30Hz 化に合わせて 100ms (15Hz 時の約1.5区間)
 *  から 67ms (約2区間) へ。適応目標 (coopInterpDelayTargetMs) が
 *  maxGap + jitter + 10 で決まるため、ジッタの大きい回線では自動で延びる。
 *  チケット2 (2026-11-25): 67→100ms。サーバーの到着間隔が 100ms 級に
 *  広がったとき、67ms では描画時刻が最新スナップを追い越して外挿・
 *  フリーズを繰り返す (シミュレーション G: 切替直後 1秒で外挿 3.3%→
 *  100ms 化で 0%)。代償は見た目の遅れ +33ms。 */
export const COOP_INTERP_DELAY_MS = 100;
/** 描画補間で保持するスナップショット数。 */
export const COOP_SNAP_BUFFER_SIZE = 9; // 2026-11-25: 6→9 (ジッター耐性を上げる)
/** 描画補間の遅延の上限 (ms)。パケットが遅れてもこれ以上は遅らせない。 */
export const COOP_INTERP_DELAY_MAX_MS = 250;
/** 描画補間の遅延・時計オフセットの1フレームあたりの追従量 (ms)。
 *  急に変えると描画時刻が跳んで位置が前後に跳ぶため、ゆっくり寄せる。
 *  ただし遅延は「増やすのは速く・減らすのは遅く」が鉄則 (ジッタが来た
 *  ときに遅延が追いつかないと外挿・フリーズになるが、ジッタが収まった
 *  あと遅延が急に縮むと描画時刻が前に跳んで位置が前に跳ぶため)。
 *  チケット2 (2026-11-25): 2→4 (2026-11-25 バッチ1) から、増やす側
 *  だけ 8ms/frame へ。60fps で 480ms/秒の追従 (67→223ms の適応が
 *  約 0.3秒)。減らす側は 4ms/frame のまま。1フレーム 8ms の遅延変化は
 *  走行 200px/s で 1.6px/frame の描画シフトにしかならない。 */
const COOP_INTERP_SLEW_UP_PER_FRAME_MS = 8;
const COOP_INTERP_SLEW_DOWN_PER_FRAME_MS = 4;
/** 外挿の上限 (秒)。パケット待ちで最新スナップから速度で進めるが、
 *  これ以上は進めない (行き過ぎると方向転換・着地で大きく外れる)。
 *  チケット2 (2026-11-25): 1区間 (33ms) → 3区間 (100ms)。33ms では
 *  300ms の途絶で 13/60 フレームがフリーズし、復帰時に最大 46.5px の
 *  瞬間移動になっていた (シミュレーション F)。100ms 化でフリーズ 7/60・
 *  最大 25.7px まで改善。300ms 途絶を完全には吸収できない (残りは
 *  到着データが無いので原理的に不可) が、途絶の前半 100ms は速度で
 *  滑らかに進む。 */
const COOP_EXTRAPOLATE_MAX_SEC = 3 / COOP_SNAPSHOT_HZ;

/** スナップショット枠列から時計オフセット (ゲスト時計 - ホスト時計) の
 *  推定値を返す。min(arrivedAt - at) は最小片道遅延＋オフセットにほぼ等しく、
 *  これを引くことでゲスト時計をホスト時計に直せる。枠が無ければ 0。 */
export function coopInterpOffsetTargetMs(buf: readonly CoopSnapFrame[]): number {
  let m = Infinity;
  for (const f of buf) {
    const d = f.arrivedAt - f.snap.at;
    if (d < m) m = d;
  }
  return m === Infinity ? 0 : m;
}

/** 描画補間の目標遅延 (ms)。到着間隔の最大値とジッタ幅から決める。
 *  パケットが遅れて描画時刻を挟む2点が無くなると外挿に頼る場面が増えるため、
 *  間隔が広い・ジッタが大きい回線では遅延を大きくする。 */
export function coopInterpDelayTargetMs(buf: readonly CoopSnapFrame[]): number {
  if (buf.length < 2) return COOP_INTERP_DELAY_MS;
  let maxGap = 0;
  for (let i = 1; i < buf.length; i++) {
    maxGap = Math.max(maxGap, buf[i].arrivedAt - buf[i - 1].arrivedAt);
  }
  let lo = Infinity;
  let hi = -Infinity;
  for (const f of buf) {
    const d = f.arrivedAt - f.snap.at;
    if (d < lo) lo = d;
    if (d > hi) hi = d;
  }
  const jitter = hi - lo;
  return Math.max(
    COOP_INTERP_DELAY_MS,
    Math.min(COOP_INTERP_DELAY_MAX_MS, maxGap + jitter + 10),
  );
}

/** 2スナップショット間の線形補間を World の位置系へ書く。
 *  alpha=0 で a、alpha=1 で b。速度も区間速度で書く (描画アニメーション・
 *  ローカル sim の次のステップ用)。a === b のときは a の値をそのまま書く。
 *  P2 は触らない (別途リコンシリエーション)。 */
function writeInterpPos(w: CoopWorldLike, a: CoopSnapshot, b: CoopSnapshot, alpha: number): void {
  const spanSec = (b.at - a.at) / 1000;
  type XYV = { x: number; y: number; vx: number; vy: number };
  const lerpXY = (dst: XYV, ea: XYV | null, eb: XYV | null) => {
    const e = eb ?? ea;
    if (!e) return;
    if (!ea || !eb || alpha === 0 || spanSec <= 0) {
      dst.x = e.x;
      dst.y = e.y;
      dst.vx = e.vx;
      dst.vy = e.vy;
      return;
    }
    dst.x = ea.x + (eb.x - ea.x) * alpha;
    dst.y = ea.y + (eb.y - ea.y) * alpha;
    dst.vx = (eb.x - ea.x) / spanSec;
    dst.vy = (eb.y - ea.y) / spanSec;
  };
  lerpXY(w.player, a.players[0], b.players[0]);
  const lerpList = (dst: XYV[], sa: XYV[], sb: XYV[]) => {
    const n = Math.min(dst.length, sa.length, sb.length);
    for (let i = 0; i < n; i++) lerpXY(dst[i], sa[i], sb[i]);
    // b にだけある要素 (新規出現) は b の位置をそのまま使う。
    for (let i = n; i < Math.min(dst.length, sb.length); i++) {
      dst[i].x = sb[i].x;
      dst[i].y = sb[i].y;
      dst[i].vx = sb[i].vx;
      dst[i].vy = sb[i].vy;
    }
  };
  lerpList(w.enemies, a.enemies, b.enemies);
  lerpList(w.mushrooms, a.mushrooms, b.mushrooms);
  lerpList(w.fireballs, a.fireballs, b.fireballs);
  if (w.boss && a.boss && b.boss) lerpXY(w.boss, a.boss, b.boss);
  else if (w.boss && b.boss) {
    w.boss.x = b.boss.x;
    w.boss.y = b.boss.y;
    w.boss.vx = b.boss.vx;
    w.boss.vy = b.boss.vy;
  }
  const ln = Math.min(w.lifts.length, a.lifts.length, b.lifts.length);
  for (let i = 0; i < ln; i++) {
    w.lifts[i].x = a.lifts[i].x + (b.lifts[i].x - a.lifts[i].x) * alpha;
    w.lifts[i].y = a.lifts[i].y + (b.lifts[i].y - a.lifts[i].y) * alpha;
  }
  w.cameraX = a.cameraX + (b.cameraX - a.cameraX) * alpha;
}

/** 描画補間の本体 (純粋関数)。buf は到着順のスナップショット枠列。
 *  nowMs はゲスト時計 (Date.now() 相当)、delayMs は描画遅延、
 *  offsetMs は時計オフセット推定 (ゲスト時計 - ホスト時計)。
 *  描画時刻 (ホスト時計) = nowMs - offsetMs - delayMs。
 *  その時刻を挟む2スナップショット間を線形補間し、位置系 (P1・敵・
 *  キノコ・火の玉・ボス・リフト・cameraX) を World へ書く。P2 は触らない。
 *  挟む2点が無い場合: 描画時刻が最新より後なら最新からの外挿
 *  (extrapolateCoopSnapshot、100ms = 3区間でクランプ)、最古より前なら最古でホールド。
 *  戻り値は使った経路。 */
export function interpolateCoopSnapshot(
  w: CoopWorldLike,
  buf: readonly CoopSnapFrame[],
  nowMs: number,
  delayMs: number,
  offsetMs: number,
): "lerp" | "extrapolate" | "hold" | "none" {
  if (buf.length === 0) return "none";
  const renderHost = nowMs - offsetMs - delayMs;
  const latest = buf[buf.length - 1];
  if (renderHost > latest.snap.at) {
    // パケット待ち: 最新スナップから外挿 (ホールドすると止まって見える)。
    const t = Math.min((renderHost - latest.snap.at) / 1000, COOP_EXTRAPOLATE_MAX_SEC);
    extrapolateCoopSnapshot(w, latest.snap, t);
    return "extrapolate";
  }
  // 描画時刻を挟む2点を探す (送信時刻 at 基準。受信時刻基準だと到着のたびに
  // α が 0 に戻って逆向きに跳ぶ)。
  let a: CoopSnapshot | null = null;
  let b: CoopSnapshot | null = null;
  for (let i = 0; i < buf.length; i++) {
    if (buf[i].snap.at <= renderHost) {
      a = buf[i].snap;
      b = i + 1 < buf.length ? buf[i + 1].snap : null;
    } else break;
  }
  if (!a) {
    // 描画時刻が最古より前: 最古の位置でホールド (起動直後のみ)。
    writeInterpPos(w, buf[0].snap, buf[0].snap, 0);
    return "hold";
  }
  if (!b) {
    // a が最新 (描画時刻がちょうど最新と一致)。最新位置をそのまま使う。
    writeInterpPos(w, a, a, 0);
    return "lerp";
  }
  const span = b.at - a.at;
  const alpha = span > 0 ? Math.max(0, Math.min(1, (renderHost - a.at) / span)) : 0;
  writeInterpPos(w, a, b, alpha);
  return "lerp";
}

/** ゲスト側の描画補間器。スナップショット列を保持し、描画時刻のホスト状態を
 *  線形補間で再現する。MarioBros.tsx のゲスト側が1個だけ持つ。
 *  (React の ref に置く。DOM は使わないので Node のプローブからも使える。) */
export interface CoopGuestInterp {
  /** 保持中のスナップショット枠 (到着順)。 */
  buf: CoopSnapFrame[];
  /** 現在の時計オフセット推定 (ms)。目標へゆっくり寄せる。 */
  offsetMs: number;
  /** 現在の描画遅延 (ms)。目標へゆっくり寄せる。 */
  delayMs: number;
  /** スナップショット到着時に呼ぶ。古い seq は捨て、最新6件だけ残す。 */
  push(snap: CoopSnapshot, arrivedAt: number): void;
  /** 毎フレーム呼ぶ。描画時刻の位置系を World へ書く。
   *  戻り値は使った経路 ("lerp" | "extrapolate" | "hold" | "none")。 */
  render(w: CoopWorldLike, nowMs: number): "lerp" | "extrapolate" | "hold" | "none";
}

export function createCoopGuestInterp(): CoopGuestInterp {
  const interp: CoopGuestInterp = {
    buf: [],
    offsetMs: 0,
    delayMs: COOP_INTERP_DELAY_MS,
    push(snap, arrivedAt) {
      const last = this.buf[this.buf.length - 1];
      if (last && snap.seq <= last.snap.seq) return;
      if (this.buf.length === 0) {
        // 初回はオフセットを即決めする (0 から寄せると最初の数百msは
        // 描画時刻が未来になり、外挿に頼り続けるため)。
        this.offsetMs = arrivedAt - snap.at;
      }
      this.buf.push({ snap, arrivedAt });
      while (this.buf.length > COOP_SNAP_BUFFER_SIZE) this.buf.shift();
    },
    render(w, nowMs) {
      // 目標へゆっくり寄せる (急変は描画時刻の跳び＝位置の前後跳びになる)。
      // 増やすのは速く (8ms/frame)、減らすのは遅く (4ms/frame)。
      const slewToward = (cur: number, target: number) => {
        const d = target - cur;
        const step = d > 0 ? COOP_INTERP_SLEW_UP_PER_FRAME_MS : COOP_INTERP_SLEW_DOWN_PER_FRAME_MS;
        return cur + Math.max(-step, Math.min(step, d));
      };
      const offT = coopInterpOffsetTargetMs(this.buf);
      this.offsetMs = slewToward(this.offsetMs, offT);
      const delT = coopInterpDelayTargetMs(this.buf);
      this.delayMs = slewToward(this.delayMs, delT);
      return interpolateCoopSnapshot(w, this.buf, nowMs, this.delayMs, this.offsetMs);
    },
  };
  return interp;
}

/** P2 (ゲスト自身) のリコンシリエーション用定数。
 *  X のスナップしきい値 100px: 横のズレは入力ロスト等の本物の誤差なので、
 *  100px を超えれば即スナップ、それ以下は 200ms かけて寄せる。
 *  Y は別扱い: どちらかが空中にいるときの縦ズレはジャンプのタイミングずれ
 *  (想定内の遅れ。最大で約 90px) なので寄せない (寄せるとジャンプが潰れる)。
 *  両方とも地上にいる場合だけ X と同じ 100px 規則で寄せる/スナップする。
 *  空中でも 240px (最大ジャンプ高 160px の 1.5 倍) を超えればリスポーン等の
 *  本物のワープとしてスナップする。寄せ時間 200ms: 70px のズレでも
 *  6px/フレーム以下の滑らかな寄せになる。真の乖離は約 600ms で収束する。 */
export const COOP_P2_RECON_SNAP_PX = 100;
export const COOP_P2_RECON_MS = 200;
/** 空中での Y スナップしきい値 (px)。最大ジャンプ高 160px の 1.5 倍。
 *  ジャンプのタイミングずれ (最大 ~90px) ではスナップしないが、
 *  リスポーン等の本物のワープはこれを超えるのでスナップする。 */
export const COOP_P2_RECON_AIR_SNAP_PX = 240;

/** P2 リコンシリエーションの状態。未適用の補正ベクトル (px) を持つ。
 *  ゲストはローカル入力で P2 を即時に動かす (入力遅延 0) が、ホストの
 *  権威位置とは RTT/2＋30Hz 量子化だけずれる。スナップショットでいきなり
 *  上書きするとワープして見えるため、ズレを COOP_P2_RECON_MS かけて寄せる。
 *  大きなズレ (リスポーン等) はその場でスナップする。 */
export interface CoopP2Recon {
  cx: number;
  cy: number;
  /** スナップショット到着時に呼ぶ。ホストの P2 位置とローカル P2 位置の差を
   *  補正ベクトルとして記録する。 */
  onSnapshot(p: CoopPlayerLike | null, host: CoopPlayerSnap | null): void;
  /** 毎フレーム呼ぶ。補正を COOP_P2_RECON_MS かけて適用する。 */
  step(p: CoopPlayerLike | null, dt: number): void;
}

export function createCoopP2Recon(): CoopP2Recon {
  const recon: CoopP2Recon = {
    cx: 0,
    cy: 0,
    onSnapshot(p, host) {
      if (!p || !host) {
        this.cx = 0;
        this.cy = 0;
        return;
      }
      if (p.dead || host.dead) {
        this.cx = 0;
        this.cy = 0;
        return;
      }
      const dx = host.x - p.x;
      const dy = host.y - p.y;
      // X と Y は別扱い。X のズレは入力ロスト等の本物の誤差なので従来通り。
      if (Math.abs(dx) > COOP_P2_RECON_SNAP_PX) {
        p.x = host.x;
        p.vx = host.vx;
        this.cx = 0;
      } else {
        this.cx = dx;
      }
      // Y: どちらかが空中なら、ズレはジャンプのタイミングずれ (想定内の遅れ)
      // なので寄せない (寄せるとジャンプが潰れる)。両方とも地上にいる場合だけ
      // 従来通り寄せる。空中でも 240px を超えれば本物のワープとしてスナップする。
      const airborne = !p.onGround || !host.onGround;
      if (airborne) {
        if (Math.abs(dy) > COOP_P2_RECON_AIR_SNAP_PX) {
          p.y = host.y;
          p.vy = host.vy;
          this.cy = 0;
        } else {
          this.cy = 0;
        }
      } else if (Math.abs(dy) > COOP_P2_RECON_SNAP_PX) {
        p.y = host.y;
        p.vy = host.vy;
        this.cy = 0;
      } else {
        this.cy = dy;
      }
    },
    step(p, dt) {
      if (!p) return;
      if (p.dead) {
        this.cx = 0;
        this.cy = 0;
        return;
      }
      const f = Math.min(1, Math.max(0, dt / (COOP_P2_RECON_MS / 1000)));
      p.x += this.cx * f;
      p.y += this.cy * f;
      this.cx *= 1 - f;
      this.cy *= 1 - f;
    },
  };
  return recon;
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
