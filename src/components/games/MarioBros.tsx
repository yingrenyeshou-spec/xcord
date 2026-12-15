"use client";

import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { reportGameResult, updateScoreRecord } from "@/lib/gameStats";
// サイトの工夫ラウンド B班 (2026-11-26 再開): タイトル文字ポップ・クリア時の紙吹雪・スコアのカウントアップ。
import { Confetti, CountUp } from "./CraftBits";
import { useFullscreen } from "@/lib/useFullscreen";
import FullscreenButton from "@/components/FullscreenButton";
import type { MarioCoopSession } from "@/lib/marioCoopNet";
import {
  TILE,
  LEVEL_ROWS,
  GROUND_ROW,
  MARIO_LEVELS,
  COIN_ROOM_SPEC,
  ENEMY_SIZE,
  buildLevel,
  type BuiltLevel,
  type EnemyKind,
  type LevelSpec,
  type LevelTheme,
} from "@/lib/marioLevels";
import {
  ALL_MARIO_LEVELS,
  BASE_LAST_INDEX,
  BASE_LEVEL_COUNT,
  BASE_LEVEL_IDS,
  NEXT_WORLD_LEVELS,
  NEXT_WORLD_LOCK_HINT,
  SECRET_STAGE_INDEX,
  TRUE_CLEAR_INDEX,
  allStageIndexById,
  countBaseCleared,
  filterNextWorldCleared,
  isNextWorldUnlocked,
  nextWorldRemainingCount,
} from "@/lib/marioNextWorld";
import {
  SECRET_HINTS,
  SECRET_STAGE_ID,
  feedKonamiCode,
  isSecretStageUnlocked,
  unlockSecretStage,
} from "@/lib/marioSecrets";
import {
  COOP_BUBBLE_SECONDS,
  COOP_FLAG_WAIT_SECONDS,
  COOP_GATE_OPEN_SECONDS,
  COOP_INPUT_HZ,
  COOP_P2_COYOTE_SECONDS,
  COOP_SNAPSHOT_HZ,
  COOP_TEAM_LIT_SECONDS,
  applyCoopSnapshot,
  createCoopGuestInterp,
  createCoopP2Recon,
  decodeMarioCoopInput,
  encodeMarioCoopInput,
  initCoopGizmos,
  rebuildWorldFromSnapshot,
  serializeCoopSnapshot,
  type CoopEvent,
  type CoopGuestInterp,
  type CoopP2Recon,
  type CoopSnapshot,
} from "@/lib/marioCoop";
// 協力プレイのネット層 (ネット・ロビー班が実装済み。関数形式の API)。
// 離散アクション (ファイア・ポーズ・ステージ開始) は sendEvent/onEvent 経由。
import {
  onEvent,
  onInput,
  onPeerLeft,
  onSnapshot,
  sendEvent,
  sendInput,
  sendSnapshot,
} from "@/lib/marioCoopNet";
import { COOP_LEVELS } from "@/lib/marioCoopLevels";

// 画面サイズ (内部解像度。CSS で横幅いっぱいに伸ばす)
const VIEW_W = 960;
const VIEW_H = 480;

// 物理定数 (px, 秒)。本家スーパーマリオブラザーズ (NES) の逆アセンブル値から換算。
// NES は 1 タイル = 16px・60fps。本ゲームは 1 タイル = 32px (2 倍) なので、
// 速度は ×120 (2×60)、加速度は ×7200 (2×60²) で換算する。
// 出典: SMBDIS (Xkeeper0/smb1) — JumpMForceData / FallMForceData / FrictionData。
// ジャンプは離陸時の横速度で 5 段階 (しきい値 0.5625 / 1.0 / 1.5625 / 1.75 px/f)。
// ボタンを離すと重力が落下用に切り替わる (本家は速度クランプなし。切替は不可逆)。
const JUMP_SPEED_STEPS = [67.5, 120, 187.5, 210]; // px/s (離陸時の横速度のしきい値)
const JUMP_ROWS = [
  { v0: -480, gRise: 900, gFall: 3150 }, // 立ち〜ゆっくり (初速 -4 px/f)
  { v0: -480, gRise: 900, gFall: 3150 },
  { v0: -480, gRise: 844, gFall: 2700 }, // フル歩行
  { v0: -600, gRise: 1125, gFall: 4050 }, // ダッシュ (初速 -5 px/f)
  { v0: -600, gRise: 1125, gFall: 4050 }, // フルダッシュ
];
const MAX_FALL = 480; // 落下の最高速 (本家は約 4.0 px/f)
const WALK_MAX = 180; // 歩きの最高速 (本家 $18 = 1.5 px/f)
const RUN_MAX = 300; // ダッシュの最高速 (本家 $28 = 2.5 px/f)
const ACCEL_WALK = 267; // 地上加速 (歩き $98/4096 px/f²)。本家はかなり滑る
const ACCEL_RUN = 401; // 地上加速 (ダッシュ $E4/4096 px/f²)
const ACCEL_FAST = 366; // ダッシュ後にまだ速いときの加速 ($D0/4096 px/f²)
const SKID_WALK = 534; // スキッド (反転ブレーキ。摩擦値の 2 倍)
const SKID_FAST = 732; // 反対方向を押すときの摩擦は $98 か $D0 なので、最大でも 2×$D0
const RUN_GRACE = 0.15; // B を離してから 9F はダッシュ扱い (本家通り)
const GRAV_ITEM = 3150; // 敵・キノコなどの落下重力 (本家の落下重力と同じ)
const COYOTE = 0.1;
const JUMP_BUFFER = 0.12;
const SWIM_GRAV_RISE = 366; // 水中の上昇重力 (本家 $0D/256 = 0.0508 px/f²)
const SWIM_GRAV_FALL = 281; // 水中の落下重力 (本家 $0A/256 = 0.039 px/f²)
const SWIM_MAX_FALL = 240; // 水中の最大沈下速度 (約 2 px/f)
const CROUCH_H = 32; // しゃがみ時の当たり判定の高さ (大きいマリオは 1 タイルまで低くなる)
const STEP = 1 / 60; // 固定タイムステップ (本家は 60fps 固定。リフレッシュレートで物理が変わらないようにする)
const SWIM_STROKE = -240; // 泳ぎの一かきの初速 (約 -2 px/f)
const SWIM_STROKE_CD = 0.16;
const FIREBALL_SPEED = 380;
const FIREBALL_MAX = 2; // 同時に出せる火の玉 (本家通り2発)
const FIRE_COOLDOWN = 0.25;
const STAR_TIME = 10; // スターの無敵時間 (秒)
/** タイマーの進み方 (本家通り。1 タイマー秒 = 0.4 実秒。400 秒 = 160 実秒)。
 *  出典: MarioWiki「400 seconds on the timer is equal to 160 seconds in real time」、
 *  TASVideos (24F ごとにタイマーが 1 減る)。 */
const TIMER_RATE = 2.5;
const BOWSER_HP = 5; // クッパを倒すのに必要な火の玉の数 (本家通り5発)
const SMALL_H = 28;
const BIG_H = 50;
const PLAYER_W = 22;
const START_LIVES = 5; // 開始残機 (本家は 3 だが、ユーザーの「3 機は難しすぎる」を受けて 5 に)
const COINS_PER_1UP = 100;
/** 踏みつけ・甲羅キルのコンボ得点 (本家通り。10 連鎖で 1UP)。 */
const COMBO_PTS = [100, 200, 400, 500, 800, 1000, 2000, 4000, 5000, 8000];
/** 旗の高さボーナス (本家通り。てっぺん 5000)。 */
const FLAG_BONUS = [100, 200, 400, 800, 2000, 5000];

type Phase = "title" | "playing" | "paused" | "clear" | "gameover";

/** 動く足場 (リフト) の実行時エンティティ。196Z4。 */
interface LiftEnt {
  x: number; // 左上 px
  y: number; // 上端 px
  w: number; // 幅 px
  h: number; // 高さ px (16)
  axis: "x" | "y";
  min: number; // 移動範囲の最小値 (px。axis=x なら x、axis=y なら y)
  max: number; // 移動範囲の最大値 (px)
  speed: number; // px/s
  dir: 1 | -1;
  dx: number; // 今フレームの移動量 (px)
  dy: number; // 今フレームの移動量 (px)
}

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
  jumpRow: number; // 離陸時に決まったジャンプの段 (0〜4。本家の 5 段階表)
  jumpHeld: boolean; // ジャンプ中、まだ軽い重力の段階か (離すと不可逆で重くなる)
  prevJump: boolean; // 前フレームにジャンプボタンが押されていたか
  prevY: number; // 前フレームの y (踏みつけ判定用。高速落下のすり抜け防止)
  prevX: number; // 前フレームの x (相方に乗ったときの運搬用。協力プレイ専用)
  bubbleT: number; // シャボン玉中の残り時間 (秒。協力プレイ専用。0 = 通常)
  crouching: boolean; // しゃがみ中 (下キー。大きいマリオは当たり判定が 1 タイルまで低くなる)
  runningSpeed: boolean; // 本家の RunningSpeed (粘着性。1.75 px/f 以上でセット)
  climbing: boolean; // ツタ登り中 (重力なし。ジャンプキーで上、下キーで下)
  climbX: number; // 登っているツタの中心 x (px)
  standLift: LiftEnt | null; // 乗っているリフト (196Z4)。乗っている間はリフトと一緒に動く。
  safeX: number; // 最後に立っていた安全な地面の x (穴に落ちたときの復帰位置)
  safeY: number; // 最後に立っていた安全な地面の足の y (穴に落ちたときの復帰位置)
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
  active: boolean; // 本家通り、画面に入るまで動かない (画面外で歩き続けて密集するのを防ぐ)
  shell: boolean; // カメ: 甲羅状態
  shellMoving: boolean; // 甲羅が滑っている
  t: number;
  baseY: number; // 飛行型の上下運動の中心 y
  state: number; // トゲゾーの卵は 1 (着地で 0 になる)。他は 0
  t2: number; // 敵ごとのクールダウン (ジュゲムの卵投下・ハンマーの投げ・ゲッソーの脈動)
}

interface Mushroom {
  kind: "mushroom" | "fire" | "star" | "oneup"; // キノコ / ファイアフラワー / スター / 1UPキノコ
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
  owner: 1 | 2; // 撃ったプレイヤー (協力時の発射数制限用。ソロは常に 1)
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

interface FirebarEnt {
  cx: number; // 支点の中心 x (px)
  cy: number; // 支点の中心 y (px)
  len: number; // 腕の長さ (px)
  speed: number; // 角速度 (rad/s)
  dir: 1 | -1; // 回転方向 (本家の FirebarSpinDirData。1 = 時計回り)
  angle: number; // 現在の角度 (rad)
}

/** プレイヤー1人分の方向入力 (P1 の w.input / P2 の w.input2 で共有)。 */
type PlayerInput = { left: boolean; right: boolean; jump: boolean; run: boolean; down: boolean };

/** 協力プレイ: ゲートの実行時状態 (initCoopGizmos の形と一致させる)。 */
interface CoopGateRuntime {
  id: string;
  x: number; // 左上のタイル
  y: number;
  w: number; // タイル数
  h: number;
  open: boolean;
  remain: number; // 開いている残り時間 (秒)
}

/** 協力プレイ: スイッチのプレートの実行時状態。 */
interface CoopSwitchRuntime {
  x: number; // プレートのタイル座標
  y: number;
  gateId: string;
  pressed: boolean; // 今フレーム踏まれているか
}

/** 協力プレイ: チームブロックの実行時状態。 */
interface CoopTeamBlockRuntime {
  x: number;
  y: number;
  content: "1up" | "star" | "coins" | "mushroom";
  lit: boolean; // 1人が突いて光っている
  litT: number; // 光の残り時間 (秒)
}

interface World {
  level: BuiltLevel;
  grid: string[]; // 書き換え可能なコピー
  baseGrid: string[]; // buildLevel の結果 (スナップショットの gridDiff の差分元)
  player: Player;
  player2: Player | null; // 協力プレイの相方 (ルイージ)。ソロは null
  enemies: Enemy[];
  firebars: FirebarEnt[]; // ファイアバー (城ステージ)
  lifts: LiftEnt[]; // 動く足場 (196Z4)
  mushrooms: Mushroom[];
  fireballs: Fireball[];
  bossShots: BossShot[];
  boss: Boss | null;
  bossClear: { t: number } | null; // クッパ撃破・斧クリアの演出中
  warping: { toWorld: number; t: number } | null; // ワープ土管に入った
  coinRoom: { t: number } | null; // コイン部屋の土管に入った
  bonusExit: { t: number } | null; // コイン部屋の出口の土管に入った
  bonusReturn: { stageIdx: number; x: number; timeLeft: number } | null; // コイン部屋から戻る先 (残り時間も復元)
  fireCooldown: number;
  swimT: number;
  podobooT: number; // 次のポドブー出現までの時間 (城ステージ)
  multiHits: Map<string, { left: number; t0: number }>; // 複数コインブロックの残り枚数・開始時刻 (hard2)
  cannonT: number[]; // キラー砲台ごとの次の発射までの時間 (hard2)
  fireQueued: boolean;
  runT: number; // B を離してからのダッシュ猶予 (本家は 9F)
  timeUp: boolean; // タイムアップで死んだ (TIME UP 表示用)
  deathReported: boolean; // onDeath を1回だけ呼ぶためのガード (2.4秒後から毎フレーム呼ばない)
  fireworks: { x: number; y: number; t: number }[]; // 旗クリア時の花火
  fireworkT: number; // 次の花火までの時間
  fireworkLeft: number; // 残りの花火の数
  starSparkT: number; // スター無敵中のキラキラ粒子のタイマー (C ラウンド)
  starGetT: number; // スター取得時の画面フラッシュの残り時間 (C ラウンド)
  thankYou: boolean; // 城に入った (THANK YOU MARIO! 表示中)
  shellChain: number; // 滑る甲羅の連続キル数 (コンボ得点用)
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
  respawnSafeT: number; // チェックポイント復活直後の敵アクティブ化の猶予 (秒)。0 になるまで画面内の敵も動かない。
  clearing: boolean;
  clearT: number;
  clearPhase: number; // 0: 旗を滑り降りる, 1: 城へ歩く
  flagDrop: number;
  touchY: number;
  stompChain: number;
  input: PlayerInput;
  jumpQueued: boolean;
  input2: PlayerInput; // P2 (ゲスト) の入力。ホストがネット経由で入れる
  jumpQueued2: boolean;
  jumpHoldUntil2: number; // ホスト側 P2 ジャンプ保持ホールドオーバー (performance.now() の ms)。jumpQueued 受信時に +200ms をセットし、その間は inp.jump が離れていても軽い重力で上昇する (B班診断 2026-11-26)。
  fireQueued2: boolean; // P2 のファイアボタン (X)
  runT2: number; // P2 のダッシュ猶予 (P1 の runT と同じ意味)
  fireCooldown2: number; // P2 の火の玉クールダウン
  swimT2: number; // P2 の泳ぎクールダウン
  /** 協力プレイの設定。ソロは null (このとき以下の coop* は全て未使用)。 */
  coop: { mode: "coop"; slot: 1 | 2; peerName: string; peerLeft: boolean } | null;
  phase: Phase; // component の phase を写す (スナップショット用)
  coopEvents: CoopEvent[]; // 未送信のイベントキュー (serialize が吸い出す)
  coopSeq: number; // スナップショットの通し番号
  coopGates: CoopGateRuntime[];
  coopSwitches: CoopSwitchRuntime[];
  coopTeamBlocks: CoopTeamBlockRuntime[];
  /** 旗の到着状態。started = どちらかが旗に触れた (10秒カウント中)。 */
  coopFlag: { p1: boolean; p2: boolean; tLeft: number; started: boolean; touchY: number };
  coopClearReduced: boolean; // 旗の待ち時間切れでクリアした (ボーナス減)
  coopNotice: string | null; // 画面に一時表示する協力プレイの通知
  coopNoticeT: number; // 通知の残り時間 (秒)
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
  registry?: OscillatorNode[],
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
    if (registry) registry.push(o);
  } catch {
    /* 音が出なくても遊べる */
  }
}

type SfxName =
  | "jump" // 小マリオのジャンプ (本家: 38F・上昇スイープ)
  | "jumpBig" // 大マリオのジャンプ (本家: 24F・短くキレがいい)
  | "swim" // 水中の一かき (本家は踏みつけと同じ SwimStomp 音)
  | "coin"
  | "stomp"
  | "bump"
  | "break"
  | "power"
  | "shrink"
  | "death"
  | "clear"
  | "worldclear" // 城クリアのファンファーレ (本家の World Clear)
  | "gameover" // ゲームオーバーのジングル (本家通り)
  | "kick"
  | "oneup"
  | "fire"
  | "warp"
  | "flag" // 旗竿を滑り降りる音 (下降スイープ)
  | "pop" // 花火の破裂音
  | "sprout" // パワーアップがブロックからせり出る音 (上昇スイープ)
  | "checkpoint" // 中間ポイント通過のチャイム
  | "spring" // スプリングの跳ねる音 (hard2。短い上昇スイープ)
  | "note" // 音符ブロックの音 (C ラウンド。2音のポーン)
  | "tink"; // 火の玉が甲羅・メットに当たって弾かれる音

/** ホワイトノイズの短い破裂 (レンガ破壊・踏みつけ用)。 */
function noise(ctx: AudioContext, dur: number, vol: number, cutoff = 1200, delay = 0) {
  try {
    const t0 = ctx.currentTime + delay;
    const len = Math.max(1, Math.floor(ctx.sampleRate * dur));
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const f = ctx.createBiquadFilter();
    f.type = "lowpass";
    f.frequency.value = cutoff;
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(f);
    f.connect(g);
    g.connect(ctx.destination);
    src.start(t0);
  } catch {
    /* 音が出なくても遊べる */
  }
}

/** 帯域が下がっていくノイズバースト (レンガ破壊用。本家は 32F で帯域が変化する)。 */
function noiseSweep(ctx: AudioContext, dur: number, vol: number, cutoffFrom: number, cutoffTo: number, delay = 0) {
  try {
    const t0 = ctx.currentTime + delay;
    const len = Math.max(1, Math.floor(ctx.sampleRate * dur));
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const f = ctx.createBiquadFilter();
    f.type = "lowpass";
    f.frequency.setValueAtTime(cutoffFrom, t0);
    f.frequency.exponentialRampToValueAtTime(Math.max(40, cutoffTo), t0 + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(f);
    f.connect(g);
    g.connect(ctx.destination);
    src.start(t0);
  } catch {
    /* 音が出なくても遊べる */
  }
}

// ---- 本家のファンファーレ (SMB1 逆アセンブル WinLevelMusData / EndOfCastleMusData / GameOverMusData より) ----
// コースクリア / ワールドクリア / エンディングは本家では 3 チャンネル
// (square 2 メロディ + square 1 ハモリ + triangle ベース) で鳴る。196X までは
// メロディ 1ch だけだった (196X2 で全チャンネルを逆アセンブルからデコード)。
// 形式は BGM_DATA と同じ [MIDI, 長さ(F)] の平坦配列。1F = 1/60 秒。イベント音楽は
// ハリーアップ倍率がかからない (通常速度)。
// コースクリア: C→Ab→Bb→C のアルペジオ (12/8, BPM150)。「Mario Cadence」。全 324F (5.40秒)。
// 旧配列との差: 最終音 C6 は本家 36F (0.6秒) で、旧 54F (0.9秒) は 0.3 秒長かった。
const CLEAR_FANFARE: { sq2: number[]; sq1: number[]; tri: number[] } = {
  sq2: [
    0, 8, 52, 8, 55, 8, 60, 8, 64, 8, 67, 8, 72, 24, 67, 24,
    0, 8, 51, 8, 56, 8, 60, 8, 63, 8, 68, 8, 72, 24, 68, 24,
    0, 8, 53, 8, 58, 8, 62, 8, 65, 8, 70, 8, 74, 24, 74, 24,
    84, 36,
  ],
  sq1: [
    55, 8, 60, 8, 64, 8, 67, 8, 72, 8, 76, 8, 79, 24, 76, 24,
    56, 8, 60, 8, 63, 8, 68, 8, 72, 8, 75, 8, 80, 24, 75, 24,
    58, 8, 62, 8, 65, 8, 70, 8, 74, 8, 77, 8, 82, 24, 82, 8,
    82, 8, 82, 8, 76, 36,
  ],
  tri: [
    0, 24, 60, 8, 64, 8, 67, 8, 76, 24, 72, 12, 0, 12, 0, 12,
    0, 12, 60, 8, 63, 8, 68, 8, 75, 24, 72, 12, 0, 12, 0, 24,
    62, 8, 65, 8, 70, 8, 77, 24, 74, 8, 74, 8, 74, 8, 72, 36,
  ],
};
// ワールドクリア (城): C→Db→Eb→F→G のトライアド (12/8, BPM150)。全 364F (6.07秒)。
// 旧配列との差: フレーズ間の休符は本家 24F (0.4秒) で旧 8F は 3 倍短く、F5 三連は
// 本家 12F、最終音 G5 は本家 64F (1.07秒)。旧版は全体で 0.8 秒短かった。
const WORLD_CLEAR_FANFARE: { sq2: number[]; sq1: number[]; tri: number[] } = {
  sq2: [
    72, 8, 67, 8, 64, 8, 72, 8, 67, 8, 64, 8, 72, 24, 0, 24,
    73, 8, 68, 8, 65, 8, 73, 8, 68, 8, 65, 8, 73, 24, 0, 24,
    75, 8, 70, 8, 67, 8, 75, 8, 70, 8, 67, 8, 75, 24, 77, 12,
    77, 12, 77, 12, 79, 64,
  ],
  sq1: [
    64, 8, 60, 8, 55, 8, 64, 8, 60, 8, 55, 8, 64, 8, 64, 4,
    64, 4, 64, 8, 64, 8, 64, 8, 64, 8, 65, 8, 61, 8, 56, 8,
    65, 8, 61, 8, 56, 8, 65, 8, 65, 4, 65, 4, 65, 8, 65, 8,
    65, 8, 65, 8, 67, 8, 63, 8, 58, 8, 67, 8, 63, 8, 58, 8,
    67, 8, 67, 4, 67, 4, 67, 8, 69, 12, 69, 12, 69, 12, 71, 64,
  ],
  tri: [
    60, 48, 60, 8, 60, 4, 60, 4, 60, 8, 60, 8, 60, 8, 60, 8,
    61, 48, 61, 8, 61, 4, 61, 4, 61, 8, 61, 8, 61, 8, 61, 8,
    70, 8, 67, 8, 63, 8, 70, 8, 67, 8, 63, 8, 70, 8, 70, 4,
    70, 4, 70, 8, 72, 12, 72, 12, 72, 12, 74, 64,
  ],
};
// エンディング (8-4 クリア後): 本家 VictoryMusData。全 384F (6.40秒)。
// 本家では唯一ループするセカンダリ音楽
// (music-engine.asm: "check for victory music (the only secondary that loops)")。
const VICTORY_MUSIC: { sq2: number[]; sq1: number[]; tri: number[] } = {
  sq2: [
    0, 24, 55, 48, 57, 24, 58, 24, 59, 48, 64, 24, 67, 24, 65, 24,
    67, 24, 69, 24, 62, 24, 65, 24, 0, 24, 64, 24,
  ],
  sq1: [
    67, 8, 66, 8, 67, 8, 64, 48, 65, 24, 66, 24, 67, 48, 72, 24,
    76, 18, 76, 6, 74, 24, 76, 24, 77, 24, 71, 24, 74, 48, 72, 24,
  ],
  tri: [
    59, 24, 60, 24, 0, 24, 62, 24, 63, 24, 64, 24, 60, 24, 69, 24,
    67, 24, 65, 24, 64, 24, 62, 24, 65, 24, 67, 24, 55, 24, 60, 24,
  ],
};
// ゲームオーバー: 本家では 3 チャンネル (sq2 メロディ + sq1 ハモリ + tri ベース)。
// 逆アセンブル GameOverMusData より全チャンネルデコード (196Z3)。全 216F (3.60秒)。
// メロディは旧 1ch 配列と完全一致 (C5 休 休 G4 休 休 E4 A4 B4 A4 G#4 A#4 G#4 G4(長))。
// ハモリは E4→C4→G3→E4→C4、ベースは G4→E4→C4→G4→C4 のライン。
const GAME_OVER_FANFARE: { sq2: number[]; sq1: number[]; tri: number[] } = {
  sq2: [
    72, 9, 0, 9, 0, 9, 67, 9, 0, 9, 0, 9, 64, 18, 69, 12,
    71, 12, 69, 12, 68, 18, 70, 18, 68, 18, 67, 54,
  ],
  sq1: [
    64, 9, 0, 18, 60, 9, 0, 18, 55, 18, 65, 36, 65, 54, 64, 9,
    62, 9, 64, 36,
  ],
  tri: [
    67, 9, 0, 9, 0, 9, 64, 9, 0, 9, 0, 9, 60, 18, 65, 36,
    61, 54, 60, 54,
  ],
};

// 本家キノコ取得ファンファーレ (逆アセンブル PowerUpGrabFreqData。27音・0.9秒。
// 1音=2F。C5 G4 C5 E5 G5 C6 G5 G#4 C5 D#5 G#5 D#5 G#5 C6 D#6 G#6 D#6 A#4 D5 F5 A#5 F5 A#5 D6 F6 A#6 F6)
const POWER_UP_ARP = [
  523, 392, 523, 659, 784, 1047, 784, 415, 523, 622, 831, 622, 831, 1047,
  1245, 1661, 1245, 466, 587, 698, 932, 698, 932, 1175, 1397, 1865, 1397,
];
// 本家キノコ生え (逆アセンブル PUp_VGrow_FreqData。16音・0.53秒。1音=2F。0は休符)
// C4 休 G4 G#4 C#4 休 G#4 A4 D4 休 A4 A#4 D#4 休 A#4 B4
const SPROUT_ARP = [
  261, 0, 392, 415, 277, 0, 415, 440, 294, 0, 440, 466, 311, 0, 466, 494,
];
// 本家死亡ジングル: 本家では 3 チャンネル + ドラム。
// 逆アセンブル DeathMusData (sq2 は GroundM_P4CData と共有) より全チャンネルデコード (196Z3)。全 180F (3.00秒)。
// メロディは旧 1ch 配列と完全一致 (休0.6 B4 F5 休 F5 F5 E5 D5 C5 休)。
// ハモリは冒頭の Bb4→B4→C5 の速い上行 (各 3F) から始まりメロディを追う。
// ドラム (noise) は地上 4 パートと同じパターン (短・短・長・短のループ)。
const DEATH_FANFARE: { sq2: number[]; sq1: number[]; tri: number[]; noise: number[] } = {
  sq2: [
    0, 36, 71, 9, 77, 9, 0, 9, 77, 9, 77, 12, 76, 12, 74, 12,
    72, 36, 0, 36,
  ],
  sq1: [
    70, 3, 71, 3, 72, 3, 0, 27, 67, 9, 74, 18, 74, 9, 74, 12,
    72, 12, 71, 12, 67, 9, 64, 18, 64, 9, 60, 36,
  ],
  tri: [
    0, 36, 67, 27, 67, 9, 67, 12, 69, 12, 71, 12, 72, 18, 67, 18,
    60, 36,
  ],
  noise: [
    1, 27, 1, 9, 3, 18, 1, 18, 1, 27, 1, 9, 3, 18, 1, 18,
    1, 27, 1, 9,
  ],
};
// 本家タイムアップ直前ファンファーレ: 本家では 3 チャンネル (sq2 + sq1 + tri)。
// 逆アセンブル TimeRunOutMusData より全チャンネルデコード (196Z3)。全 224F (3.73秒)。
// メロディは旧 1ch 配列と完全一致。ハモリは E3→E4→F3→F4→F#3→F#4→G3→G4、
// ベースは B3→B4→C4→C5→C#4→C#5→G3→G4 のライン。残り100秒を切った瞬間に
// 1回だけ鳴り、その後BGMがハリーアップになる (bgmSuspendedUntil = 3.73秒は変更なし)。
const TIME_RUN_OUT_FANFARE: { sq2: number[]; sq1: number[]; tri: number[] } = {
  sq2: [
    64, 8, 74, 8, 0, 8, 74, 8, 74, 8, 0, 8, 65, 8, 75, 8,
    0, 8, 75, 8, 75, 8, 0, 8, 66, 8, 76, 8, 0, 8, 76, 8,
    76, 8, 0, 8, 77, 8, 0, 8, 77, 64,
  ],
  sq1: [
    52, 8, 68, 16, 68, 8, 68, 16, 53, 8, 69, 16, 69, 8, 69, 16,
    54, 8, 70, 16, 70, 8, 70, 16, 71, 8, 0, 8, 71, 64,
  ],
  tri: [
    71, 8, 83, 8, 0, 8, 83, 8, 83, 8, 0, 8, 72, 8, 84, 8,
    0, 8, 84, 8, 84, 8, 0, 8, 73, 8, 85, 8, 0, 8, 85, 8,
    85, 8, 0, 8, 67, 8, 0, 8, 67, 64,
  ],
};

/** クリア・ファンファーレの発音中ノード (エンディング曲開始時に本家通り切る用)。
 * fanfareOscs (ハリーアップ用、N13b) とは別物 — こちらは syncBgm の stopFanfare()
 * (死亡・クリア時に毎フレーム呼ばれる) に殺されないよう別レジストリにする。 */
let clearFanfareOscs: OscillatorNode[] = [];

/** クリア・ファンファーレを止める (エンディング曲開始時。本家はイベント音楽を
 * 差し替えると前の曲が切れる)。 */
function stopClearFanfare() {
  for (const o of clearFanfareOscs) {
    try {
      o.stop();
    } catch {
      /* 既に止まっている */
    }
  }
  clearFanfareOscs = [];
}

/** トライアングル 1 音の鳴る長さ (秒。ファンファーレ用)。本家はセカンダリ音楽の
 * トライアングルをリニアカウンタでゲートする: 18F 以上の長い音だけ音の長さまで
 * 鳴らし、短い音は $1f (31/240秒 ≈ 0.129秒) で切る (BGM の bgmTriDurSec と同じ規則)。 */
function fanfareTriDurSec(frames: number): number {
  const rhythmic = frames / 60;
  if (frames >= 18) return rhythmic;
  return Math.min(rhythmic, 31 / 240);
}

/**
 * 3 チャンネルのファンファーレを一斉に鳴らす (コースクリア / ワールドクリア /
 * ゲームオーバー / 死亡 / タイムアップ警告用)。死亡ジングルは noise (ドラム) 付き。
 * 音量・エンベロープは BGM と同じ (メロディ 0.055 / ハモリ 0.05 / ベース 0.045)。
 * registry を渡すと発音中ノードを登録し、あとで止められる。
 */
function playFanfare3ch(
  ctx: AudioContext,
  fanfare: { sq2: number[]; sq1: number[]; tri: number[]; noise?: number[] },
  registry?: OscillatorNode[],
) {
  const t0 = ctx.currentTime + 0.02;
  const frame = 1 / 60;
  let t = 0;
  for (let i = 0; i < fanfare.sq2.length; i += 2) {
    const m = fanfare.sq2[i];
    const f = fanfare.sq2[i + 1];
    if (m > 0) bgmSquareNote(ctx, midiFreq(m), t0 + t, f * frame, 0.055, false, registry);
    t += f * frame;
  }
  t = 0;
  for (let i = 0; i < fanfare.sq1.length; i += 2) {
    const m = fanfare.sq1[i];
    const f = fanfare.sq1[i + 1];
    if (m > 0) bgmSquareNote(ctx, midiFreq(m), t0 + t, f * frame, 0.05, false, registry);
    t += f * frame;
  }
  t = 0;
  for (let i = 0; i < fanfare.tri.length; i += 2) {
    const m = fanfare.tri[i];
    const f = fanfare.tri[i + 1];
    if (m > 0) bgmTriNote(ctx, midiFreq(m - 12), t0 + t, fanfareTriDurSec(f), 0.045, registry);
    t += f * frame;
  }
  // ドラム (noise) は本家のビート種別で鳴らす (bgmDrumTick と同じ)。
  // 死亡ジングルのみが noise を持つ。BufferSource は OscillatorNode の
  // レジストリには入らないため、registry 付きで呼んでもドラムは止められない
  // (死亡ジングルはレジストリなしで呼ぶので問題ない)。
  if (fanfare.noise) {
    t = 0;
    for (let i = 0; i < fanfare.noise.length; i += 2) {
      const ty = fanfare.noise[i];
      const f = fanfare.noise[i + 1];
      if (ty > 0) bgmDrumTick(ctx, t0 + t, ty);
      t += f * frame;
    }
  }
}

function playSfx(muted: boolean, name: SfxName) {
  if (muted) return;
  const ctx = ensureAudio();
  if (!ctx) return;
  switch (name) {
    case "jump":
      // 本家: 小マリオのジャンプは 38F (0.63秒)。A4 (439Hz) から始まり上昇するスイープ。
      tone(ctx, 440, 0.63, "square", 0.05, 1300);
      break;
    case "jumpBig":
      // 本家: 大マリオのジャンプは 24F (0.4秒)。小と同じ上昇だが短く切れる (上昇しきらない)。
      tone(ctx, 440, 0.4, "square", 0.05, 950);
      break;
    case "swim":
      // 本家: 水中の一かきは踏みつけと同じ SwimStomp 音 (矩形波 439→270Hz・0.23秒)
      tone(ctx, 439, 0.23, "square", 0.07, 270);
      break;
    case "coin":
      // 本家通り B5 (5F・0.083秒) → E6 (48F・0.8秒)。2音目が長いのが本家。
      tone(ctx, 988, 0.083, "square", 0.07);
      tone(ctx, 1319, 0.8, "square", 0.07, undefined, 0.083);
      break;
    case "stomp":
      // 本家: 踏みつけは矩形波のドン (439→270Hz・0.23秒)。ノイズは入らない。
      tone(ctx, 439, 0.23, "square", 0.09, 270);
      break;
    case "bump":
      // 本家: G3 (196Hz) 10F (0.167秒)。終わりに少し上がる。
      tone(ctx, 196, 0.167, "square", 0.09, 240);
      break;
    case "break":
      // 本家: レンガ破壊は 32F (0.53秒) のノイズバースト (帯域が下がっていく)
      noiseSweep(ctx, 0.53, 0.1, 3600, 700);
      break;
    case "power":
      // 本家: キノコ取得は 27音の高速上昇アルペジオ (0.9秒。逆アセンブル PowerUpGrabFreqData)
      POWER_UP_ARP.forEach((f, i) =>
        tone(ctx, f, 0.033, "square", 0.06, undefined, i * 0.033),
      );
      break;
    case "shrink":
      // 本家: ダメージ/土管は E6 (1316Hz) からの下降スイープ 47F (0.78秒)
      tone(ctx, 1316, 0.78, "square", 0.07, 150);
      break;
    case "death":
      // 本家死亡ジングル (3ch + ドラム。3.0秒。休→B4→F5→休→F5→F5→E5→D5→C5→休)
      playFanfare3ch(ctx, DEATH_FANFARE);
      break;
    case "clear":
      // 本家のコースクリア・ファンファーレ (3ch: メロディ+ハモリ+ベース。SMB1 逆アセンブルより)
      stopClearFanfare();
      playFanfare3ch(ctx, CLEAR_FANFARE, clearFanfareOscs);
      break;
    case "worldclear":
      // 本家のワールドクリア (城) ファンファーレ (3ch。SMB1 逆アセンブルより)
      stopClearFanfare();
      playFanfare3ch(ctx, WORLD_CLEAR_FANFARE, clearFanfareOscs);
      break;
    case "gameover":
      // 本家のゲームオーバー・ジングル (3ch。SMB1 逆アセンブル GameOverMusData より)
      playFanfare3ch(ctx, GAME_OVER_FANFARE);
      break;
    case "kick":
      // 本家: 甲羅キックは刻まれた (オンオフする) 矩形波 (466→269Hz・0.23秒)
      tone(ctx, 466, 0.1, "square", 0.09);
      tone(ctx, 269, 0.12, "square", 0.09, undefined, 0.11);
      break;
    case "fire":
      // 本家: ファイアボールは G3 (196Hz) からの速い上昇 5F (0.083秒)
      tone(ctx, 196, 0.083, "square", 0.07, 800);
      break;
    case "warp":
      // 本家: 土管は E6 (1316Hz) からの下降スイープ 47F (0.78秒)。上昇アルペジオではない。
      tone(ctx, 1316, 0.78, "square", 0.07, 150);
      break;
    case "oneup":
      // 本家通り E6 G6 E7 C7 D7 G7。各 8F (0.133秒)。(以前は1オクターブ低かった)
      [1319, 1568, 2637, 2093, 2349, 3136].forEach((f, i) =>
        tone(ctx, f, 0.133, "square", 0.07, undefined, i * 0.133),
      );
      break;
    case "flag":
      // 本家: 旗は A3 (220Hz) からの上昇スイープ 64F (1.07秒)
      tone(ctx, 220, 1.07, "square", 0.06, 1100);
      break;
    case "pop":
      // 本家: 花火は 2音の矩形波 (147Hz→294Hz。PlayBlast・32F)
      tone(ctx, 147, 0.25, "square", 0.08);
      tone(ctx, 294, 0.28, "square", 0.08, undefined, 0.25);
      break;
    case "sprout":
      // 本家: キノコ生えは階段状の上昇アルペジオ (16音・0.53秒。PUp_VGrow_FreqData)
      SPROUT_ARP.forEach((f, i) => {
        if (f > 0) tone(ctx, f, 0.033, "square", 0.06, undefined, i * 0.033);
      });
      break;
    case "checkpoint":
      // 中間ポイント通過のチャイム (C5→G5)
      tone(ctx, 523, 0.08, "square", 0.06);
      tone(ctx, 784, 0.16, "square", 0.06, undefined, 0.08);
      break;
    case "spring":
      // スプリングの跳ねる音 (短い上昇スイープ 300→900Hz・0.18秒)
      tone(ctx, 300, 0.18, "square", 0.08, 900);
      break;
    case "note":
      // 音符ブロックの音 (E5→A5 の2音。SMB3 の音符ブロック相当)
      tone(ctx, 659, 0.08, "square", 0.08);
      tone(ctx, 880, 0.16, "square", 0.08, undefined, 0.08);
      break;
    case "tink":
      tone(ctx, 1800, 0.05, "square", 0.06);
      tone(ctx, 1200, 0.05, "square", 0.05, undefined, 0.05);
      break;
  }
}

// ---- BGM (WebAudio でチップチューン合成。音声ファイルは使わない) ----
// 全 5 テーマを Xkeeper0/smb1 の逆アセンブル (src/music-data.asm /
// src/music-engine.asm) からフルデコードしたもの (196X)。各テーマは NES の
// 4 チャンネル (square 2 = メロディ、square 1 = ハーモニー、triangle = ベース、
// noise = ドラム) のイベント列 [MIDI, フレーム数] を並べたもの (MIDI 0 = 休符。
// noise は [種別, フレーム数] で 0=無音・1=短・2=強・3=長)。1 フレーム = 1/60 秒。
// デコードは NES の音楽ハンドラをフレーム単位でシミュレートしたもの
// (decoder: ~/workspace/xcord-impl/fighter-port/decode_smb1_full196x.py)。
// 196X で置き換えたもの: 190 の地上 309 音 Arduino 近似 (マルチパート構造を
// 無視していた) を本家の 33 パート構造ごと置き換え、城・水中・スターの
// ハーモニー/ベース/ドラムを追加、地下のトライアングル重ねを本家通り
// 1 オクターブ下 + 0.129 秒キャップに修正。創作のメロディ/ハモリはなし。

/** ground BGM (GROUND: 5328F = 88.80秒ループ)。 sq2 メロディ 369音 / sq1 ハーモニー 342音 / tri ベース 316音 / noise ドラム 442拍。*/
const GROUND_SQ2: number[] = [
  76, 9, 76, 18, 76, 18, 72, 9, 76, 18, 79, 36, 0, 36, 72, 27,
  67, 27, 64, 27, 69, 18, 71, 18, 70, 9, 69, 9, 0, 9, 67, 12,
  76, 12, 79, 12, 81, 9, 0, 9, 77, 9, 79, 18, 76, 18, 72, 9,
  74, 9, 71, 27, 72, 27, 67, 27, 64, 27, 69, 18, 71, 18, 70, 9,
  69, 9, 0, 9, 67, 12, 76, 12, 79, 12, 81, 9, 0, 9, 77, 9,
  79, 18, 76, 18, 72, 9, 74, 9, 71, 27, 0, 18, 79, 9, 78, 9,
  77, 9, 75, 9, 0, 9, 76, 9, 0, 9, 68, 9, 69, 9, 72, 9,
  0, 9, 69, 9, 72, 9, 74, 9, 0, 18, 79, 9, 78, 9, 77, 9,
  75, 9, 0, 9, 76, 9, 0, 9, 84, 9, 0, 9, 84, 9, 84, 36,
  0, 18, 79, 9, 78, 9, 77, 9, 75, 9, 0, 9, 76, 9, 0, 9,
  68, 9, 69, 9, 72, 9, 0, 9, 69, 9, 72, 9, 74, 9, 0, 18,
  75, 27, 74, 27, 72, 36, 0, 36, 0, 18, 79, 9, 78, 9, 77, 9,
  75, 9, 0, 9, 76, 9, 0, 9, 68, 9, 69, 9, 72, 9, 0, 9,
  69, 9, 72, 9, 74, 9, 0, 18, 79, 9, 78, 9, 77, 9, 75, 9,
  0, 9, 76, 9, 0, 9, 84, 9, 0, 9, 84, 9, 84, 36, 0, 18,
  79, 9, 78, 9, 77, 9, 75, 9, 0, 9, 76, 9, 0, 9, 68, 9,
  69, 9, 72, 9, 0, 9, 69, 9, 72, 9, 74, 9, 0, 18, 75, 27,
  74, 27, 72, 36, 0, 36, 72, 9, 72, 18, 72, 18, 72, 9, 74, 9,
  0, 9, 76, 9, 72, 9, 0, 9, 69, 9, 67, 36, 72, 9, 72, 9,
  0, 9, 72, 9, 0, 9, 72, 9, 74, 9, 76, 27, 0, 27, 0, 27,
  72, 9, 72, 18, 72, 18, 72, 9, 74, 9, 0, 9, 76, 9, 72, 9,
  0, 9, 69, 9, 67, 36, 76, 9, 76, 18, 76, 18, 72, 9, 76, 18,
  79, 36, 0, 36, 72, 27, 67, 27, 64, 27, 69, 18, 71, 18, 70, 9,
  69, 9, 0, 9, 67, 12, 76, 12, 79, 12, 81, 9, 0, 9, 77, 9,
  79, 18, 76, 18, 72, 9, 74, 9, 71, 27, 72, 27, 67, 27, 64, 27,
  69, 18, 71, 18, 70, 9, 69, 9, 0, 9, 67, 12, 76, 12, 79, 12,
  81, 9, 0, 9, 77, 9, 79, 18, 76, 18, 72, 9, 74, 9, 71, 27,
  76, 9, 72, 18, 67, 27, 68, 18, 69, 9, 77, 9, 0, 9, 77, 9,
  69, 36, 71, 12, 81, 12, 81, 12, 81, 12, 79, 12, 77, 12, 76, 9,
  72, 9, 0, 9, 69, 9, 67, 36, 76, 9, 72, 18, 67, 27, 68, 18,
  69, 9, 77, 9, 0, 9, 77, 9, 69, 36, 71, 9, 77, 9, 0, 9,
  77, 9, 77, 12, 76, 12, 74, 12, 72, 36, 0, 36, 76, 9, 72, 18,
  67, 27, 68, 18, 69, 9, 77, 9, 0, 9, 77, 9, 69, 36, 71, 12,
  81, 12, 81, 12, 81, 12, 79, 12, 77, 12, 76, 9, 72, 9, 0, 9,
  69, 9, 67, 36, 76, 9, 72, 18, 67, 27, 68, 18, 69, 9, 77, 9,
  0, 9, 77, 9, 69, 36, 71, 9, 77, 9, 0, 9, 77, 9, 77, 12,
  76, 12, 74, 12, 72, 36, 0, 36, 72, 9, 72, 18, 72, 18, 72, 9,
  74, 9, 0, 9, 76, 9, 72, 9, 0, 9, 69, 9, 67, 36, 72, 9,
  72, 9, 0, 9, 72, 9, 0, 9, 72, 9, 74, 9, 76, 27, 0, 27,
  0, 27, 72, 9, 72, 18, 72, 18, 72, 9, 74, 9, 0, 9, 76, 9,
  72, 9, 0, 9, 69, 9, 67, 36, 76, 9, 76, 18, 76, 18, 72, 9,
  76, 18, 79, 36, 0, 36, 76, 9, 72, 18, 67, 27, 68, 18, 69, 9,
  77, 9, 0, 9, 77, 9, 69, 36, 71, 12, 81, 12, 81, 12, 81, 12,
  79, 12, 77, 12, 76, 9, 72, 9, 0, 9, 69, 9, 67, 36, 76, 9,
  72, 18, 67, 27, 68, 18, 69, 9, 77, 9, 0, 9, 77, 9, 69, 36,
  71, 9, 77, 9, 0, 9, 77, 9, 77, 12, 76, 12, 74, 12, 72, 36,
  0, 36,
];
const GROUND_SQ1: number[] = [
  66, 9, 66, 18, 66, 18, 66, 9, 66, 18, 71, 18, 0, 18, 67, 36,
  64, 27, 60, 27, 55, 27, 60, 18, 62, 18, 61, 9, 60, 18, 60, 12,
  67, 12, 71, 12, 72, 18, 69, 9, 71, 18, 69, 18, 64, 9, 65, 9,
  62, 27, 64, 27, 60, 27, 55, 27, 60, 18, 62, 18, 61, 9, 60, 18,
  60, 12, 67, 12, 71, 12, 72, 18, 69, 9, 71, 18, 69, 18, 64, 9,
  65, 9, 62, 27, 0, 18, 76, 9, 75, 9, 74, 9, 71, 18, 72, 9,
  0, 9, 64, 9, 65, 9, 67, 9, 0, 9, 60, 9, 64, 9, 65, 9,
  0, 18, 76, 9, 75, 9, 74, 9, 71, 18, 72, 9, 0, 9, 77, 18,
  77, 9, 77, 9, 0, 27, 0, 18, 76, 9, 75, 9, 74, 9, 71, 18,
  72, 9, 0, 9, 64, 9, 65, 9, 67, 9, 0, 9, 60, 9, 64, 9,
  65, 9, 0, 18, 68, 9, 0, 18, 65, 9, 0, 18, 64, 36, 0, 36,
  0, 18, 76, 9, 75, 9, 74, 9, 71, 18, 72, 9, 0, 9, 64, 9,
  65, 9, 67, 9, 0, 9, 60, 9, 64, 9, 65, 9, 0, 18, 76, 9,
  75, 9, 74, 9, 71, 18, 72, 9, 0, 9, 77, 18, 77, 9, 77, 9,
  0, 27, 0, 18, 76, 9, 75, 9, 74, 9, 71, 18, 72, 9, 0, 9,
  64, 9, 65, 9, 67, 9, 0, 9, 60, 9, 64, 9, 65, 9, 0, 18,
  68, 9, 0, 18, 65, 9, 0, 18, 64, 36, 0, 36, 68, 9, 68, 18,
  68, 18, 68, 9, 70, 18, 67, 9, 64, 18, 64, 9, 60, 36, 68, 9,
  68, 18, 68, 18, 68, 9, 70, 9, 67, 27, 0, 54, 68, 9, 68, 18,
  68, 18, 68, 9, 70, 18, 67, 9, 64, 18, 64, 9, 60, 36, 66, 9,
  66, 18, 66, 18, 66, 9, 66, 18, 71, 18, 0, 18, 67, 36, 64, 27,
  60, 27, 55, 27, 60, 18, 62, 18, 61, 9, 60, 18, 60, 12, 67, 12,
  71, 12, 72, 18, 69, 9, 71, 18, 69, 18, 64, 9, 65, 9, 62, 27,
  64, 27, 60, 27, 55, 27, 60, 18, 62, 18, 61, 9, 60, 18, 60, 12,
  67, 12, 71, 12, 72, 18, 69, 9, 71, 18, 69, 18, 64, 9, 65, 9,
  62, 27, 72, 9, 69, 18, 64, 27, 64, 18, 65, 9, 72, 18, 72, 9,
  65, 36, 67, 12, 77, 12, 77, 12, 77, 12, 76, 12, 74, 12, 72, 9,
  69, 18, 65, 9, 64, 36, 72, 9, 69, 18, 64, 27, 64, 18, 65, 9,
  72, 18, 72, 9, 65, 36, 67, 9, 74, 18, 74, 9, 74, 12, 72, 12,
  71, 12, 67, 9, 64, 18, 64, 9, 60, 36, 72, 9, 69, 18, 64, 27,
  64, 18, 65, 9, 72, 18, 72, 9, 65, 36, 67, 12, 77, 12, 77, 12,
  77, 12, 76, 12, 74, 12, 72, 9, 69, 18, 65, 9, 64, 36, 72, 9,
  69, 18, 64, 27, 64, 18, 65, 9, 72, 18, 72, 9, 65, 36, 67, 9,
  74, 18, 74, 9, 74, 12, 72, 12, 71, 12, 67, 9, 64, 18, 64, 9,
  60, 36, 68, 9, 68, 18, 68, 18, 68, 9, 70, 18, 67, 9, 64, 18,
  64, 9, 60, 36, 68, 9, 68, 18, 68, 18, 68, 9, 70, 9, 67, 27,
  0, 54, 68, 9, 68, 18, 68, 18, 68, 9, 70, 18, 67, 9, 64, 18,
  64, 9, 60, 36, 66, 9, 66, 18, 66, 18, 66, 9, 66, 18, 71, 18,
  0, 18, 67, 36, 72, 9, 69, 18, 64, 27, 64, 18, 65, 9, 72, 18,
  72, 9, 65, 36, 67, 12, 77, 12, 77, 12, 77, 12, 76, 12, 74, 12,
  72, 9, 69, 18, 65, 9, 64, 36, 72, 9, 69, 18, 64, 27, 64, 18,
  65, 9, 72, 18, 72, 9, 65, 36, 67, 9, 74, 18, 74, 9, 74, 12,
  72, 12, 71, 12, 67, 9, 64, 18, 64, 9, 60, 36,
];
const GROUND_TRI: number[] = [
  62, 9, 62, 18, 62, 18, 62, 9, 62, 9, 0, 9, 79, 36, 67, 36,
  67, 27, 64, 27, 60, 27, 65, 18, 67, 18, 66, 9, 65, 9, 0, 9,
  64, 12, 72, 12, 76, 12, 77, 9, 0, 9, 74, 9, 76, 9, 0, 9,
  72, 9, 0, 9, 69, 9, 71, 9, 67, 27, 67, 27, 64, 27, 60, 27,
  65, 18, 67, 18, 66, 9, 65, 9, 0, 9, 64, 12, 72, 12, 76, 12,
  77, 9, 0, 9, 74, 9, 76, 9, 0, 9, 72, 9, 0, 9, 69, 9,
  71, 9, 67, 27, 60, 27, 67, 27, 72, 18, 65, 27, 72, 9, 72, 18,
  65, 18, 60, 27, 64, 27, 67, 9, 72, 18, 91, 18, 91, 9, 91, 18,
  67, 18, 60, 27, 67, 27, 72, 18, 65, 27, 72, 9, 72, 18, 65, 18,
  60, 18, 68, 27, 70, 27, 72, 27, 67, 9, 67, 18, 60, 18, 60, 27,
  67, 27, 72, 18, 65, 27, 72, 9, 72, 18, 65, 18, 60, 27, 64, 27,
  67, 9, 72, 18, 91, 18, 91, 9, 91, 18, 67, 18, 60, 27, 67, 27,
  72, 18, 65, 27, 72, 9, 72, 18, 65, 18, 60, 18, 68, 27, 70, 27,
  72, 27, 67, 9, 67, 18, 60, 18, 56, 27, 63, 27, 68, 18, 67, 27,
  60, 27, 55, 18, 56, 27, 63, 27, 68, 18, 67, 27, 60, 27, 55, 18,
  56, 27, 63, 27, 68, 18, 67, 27, 60, 27, 55, 18, 62, 9, 62, 18,
  62, 18, 62, 9, 62, 9, 0, 9, 79, 36, 67, 36, 67, 27, 64, 27,
  60, 27, 65, 18, 67, 18, 66, 9, 65, 9, 0, 9, 64, 12, 72, 12,
  76, 12, 77, 9, 0, 9, 74, 9, 76, 9, 0, 9, 72, 9, 0, 9,
  69, 9, 71, 9, 67, 27, 67, 27, 64, 27, 60, 27, 65, 18, 67, 18,
  66, 9, 65, 9, 0, 9, 64, 12, 72, 12, 76, 12, 77, 9, 0, 9,
  74, 9, 76, 9, 0, 9, 72, 9, 0, 9, 69, 9, 71, 9, 67, 27,
  60, 27, 66, 9, 67, 18, 72, 18, 65, 18, 65, 18, 72, 9, 72, 9,
  65, 9, 0, 9, 62, 27, 65, 9, 67, 18, 71, 18, 67, 18, 67, 18,
  72, 9, 72, 9, 67, 9, 0, 9, 60, 27, 66, 9, 67, 18, 72, 18,
  65, 18, 65, 18, 72, 9, 72, 9, 65, 9, 0, 9, 67, 27, 67, 9,
  67, 12, 69, 12, 71, 12, 72, 18, 67, 18, 60, 36, 60, 27, 66, 9,
  67, 18, 72, 18, 65, 18, 65, 18, 72, 9, 72, 9, 65, 9, 0, 9,
  62, 27, 65, 9, 67, 18, 71, 18, 67, 18, 67, 18, 72, 9, 72, 9,
  67, 9, 0, 9, 60, 27, 66, 9, 67, 18, 72, 18, 65, 18, 65, 18,
  72, 9, 72, 9, 65, 9, 0, 9, 67, 27, 67, 9, 67, 12, 69, 12,
  71, 12, 72, 18, 67, 18, 60, 36, 56, 27, 63, 27, 68, 18, 67, 27,
  60, 27, 55, 18, 56, 27, 63, 27, 68, 18, 67, 27, 60, 27, 55, 18,
  56, 27, 63, 27, 68, 18, 67, 27, 60, 27, 55, 18, 62, 9, 62, 18,
  62, 18, 62, 9, 62, 9, 0, 9, 79, 36, 67, 36, 60, 27, 66, 9,
  67, 18, 72, 18, 65, 18, 65, 18, 72, 9, 72, 9, 65, 9, 0, 9,
  62, 27, 65, 9, 67, 18, 71, 18, 67, 18, 67, 18, 72, 9, 72, 9,
  67, 9, 0, 9, 60, 27, 66, 9, 67, 18, 72, 18, 65, 18, 65, 18,
  72, 9, 72, 9, 65, 9, 0, 9, 67, 27, 67, 9, 67, 12, 69, 12,
  71, 12, 72, 18, 67, 18, 60, 36,
];
const GROUND_NOISE: number[] = [
  3, 18, 1, 9, 3, 18, 1, 9, 3, 18, 3, 27, 3, 18, 1, 9,
  1, 9, 1, 9, 2, 18, 1, 6, 0, 6, 1, 6, 3, 18, 1, 6,
  0, 6, 1, 6, 2, 18, 1, 6, 0, 6, 1, 6, 3, 18, 1, 6,
  0, 6, 1, 6, 2, 18, 1, 6, 0, 6, 1, 6, 3, 18, 1, 6,
  0, 6, 1, 6, 2, 18, 1, 6, 0, 6, 1, 6, 3, 18, 1, 6,
  0, 6, 1, 6, 2, 18, 1, 6, 0, 6, 1, 6, 3, 18, 1, 6,
  0, 6, 1, 6, 2, 18, 1, 6, 0, 6, 1, 6, 3, 18, 1, 6,
  0, 6, 1, 6, 2, 18, 1, 6, 0, 6, 1, 6, 3, 18, 1, 6,
  0, 6, 1, 6, 2, 18, 1, 6, 0, 6, 1, 6, 3, 18, 1, 6,
  0, 6, 1, 6, 2, 18, 1, 6, 0, 6, 1, 6, 3, 18, 1, 6,
  0, 6, 1, 6, 2, 18, 1, 6, 0, 6, 1, 6, 3, 18, 1, 6,
  0, 6, 1, 6, 2, 18, 1, 6, 0, 6, 1, 6, 3, 18, 1, 6,
  0, 6, 1, 6, 2, 18, 1, 6, 0, 6, 1, 6, 3, 18, 1, 6,
  0, 6, 1, 6, 2, 18, 1, 6, 0, 6, 1, 6, 3, 18, 1, 6,
  0, 6, 1, 6, 2, 18, 1, 6, 0, 6, 1, 6, 3, 18, 1, 6,
  0, 6, 1, 6, 2, 18, 1, 6, 0, 6, 1, 6, 3, 18, 1, 6,
  0, 6, 1, 6, 2, 18, 1, 6, 0, 6, 1, 6, 3, 18, 1, 6,
  0, 6, 1, 6, 2, 18, 1, 6, 0, 6, 1, 6, 3, 18, 1, 6,
  0, 6, 1, 6, 2, 18, 1, 6, 0, 6, 1, 6, 3, 18, 1, 6,
  0, 6, 1, 6, 2, 18, 1, 6, 0, 6, 1, 6, 3, 18, 1, 6,
  0, 6, 1, 6, 2, 18, 1, 6, 0, 6, 1, 6, 3, 18, 1, 6,
  0, 6, 1, 6, 2, 18, 1, 6, 0, 6, 1, 6, 3, 18, 1, 6,
  0, 6, 1, 6, 2, 18, 1, 6, 0, 6, 1, 6, 3, 18, 1, 6,
  0, 6, 1, 6, 2, 18, 1, 6, 0, 6, 1, 6, 3, 18, 1, 6,
  0, 6, 1, 6, 2, 18, 1, 6, 0, 6, 1, 6, 3, 18, 1, 6,
  0, 6, 1, 6, 3, 18, 1, 9, 3, 18, 1, 9, 3, 18, 3, 27,
  3, 18, 1, 9, 1, 9, 1, 9, 3, 18, 1, 9, 3, 18, 1, 9,
  3, 18, 3, 27, 3, 18, 1, 9, 1, 9, 1, 9, 3, 18, 1, 9,
  3, 18, 1, 9, 3, 18, 3, 27, 3, 18, 1, 9, 1, 9, 1, 9,
  3, 18, 1, 9, 3, 18, 1, 9, 3, 18, 3, 27, 3, 18, 1, 9,
  1, 9, 1, 9, 2, 18, 1, 6, 0, 6, 1, 6, 3, 18, 1, 6,
  0, 6, 1, 6, 2, 18, 1, 6, 0, 6, 1, 6, 3, 18, 1, 6,
  0, 6, 1, 6, 2, 18, 1, 6, 0, 6, 1, 6, 3, 18, 1, 6,
  0, 6, 1, 6, 2, 18, 1, 6, 0, 6, 1, 6, 3, 18, 1, 6,
  0, 6, 1, 6, 2, 18, 1, 6, 0, 6, 1, 6, 3, 18, 1, 6,
  0, 6, 1, 6, 2, 18, 1, 6, 0, 6, 1, 6, 3, 18, 1, 6,
  0, 6, 1, 6, 2, 18, 1, 6, 0, 6, 1, 6, 3, 18, 1, 6,
  0, 6, 1, 6, 2, 18, 1, 6, 0, 6, 1, 6, 3, 18, 1, 6,
  0, 6, 1, 6, 1, 27, 1, 9, 3, 18, 1, 18, 1, 27, 1, 9,
  3, 18, 1, 18, 1, 27, 1, 9, 3, 18, 1, 18, 1, 27, 1, 9,
  3, 18, 1, 18, 1, 27, 1, 9, 3, 18, 1, 18, 1, 27, 1, 9,
  3, 18, 1, 18, 1, 27, 1, 9, 3, 18, 1, 18, 1, 27, 1, 9,
  3, 18, 1, 18, 1, 27, 1, 9, 3, 18, 1, 18, 1, 27, 1, 9,
  3, 18, 1, 18, 1, 27, 1, 9, 3, 18, 1, 18, 1, 27, 1, 9,
  3, 18, 1, 18, 1, 27, 1, 9, 3, 18, 1, 18, 1, 27, 1, 9,
  3, 18, 1, 18, 1, 27, 1, 9, 3, 18, 1, 18, 1, 27, 1, 9,
  3, 18, 1, 18, 3, 18, 1, 9, 3, 18, 1, 9, 3, 18, 3, 27,
  3, 18, 1, 9, 1, 9, 1, 9, 3, 18, 1, 9, 3, 18, 1, 9,
  3, 18, 3, 27, 3, 18, 1, 9, 1, 9, 1, 9, 3, 18, 1, 9,
  3, 18, 1, 9, 3, 18, 3, 27, 3, 18, 1, 9, 1, 9, 1, 9,
  3, 18, 1, 9, 3, 18, 1, 9, 3, 18, 3, 27, 3, 18, 1, 9,
  1, 9, 1, 9, 1, 27, 1, 9, 3, 18, 1, 18, 1, 27, 1, 9,
  3, 18, 1, 18, 1, 27, 1, 9, 3, 18, 1, 18, 1, 27, 1, 9,
  3, 18, 1, 18, 1, 27, 1, 9, 3, 18, 1, 18, 1, 27, 1, 9,
  3, 18, 1, 18, 1, 27, 1, 9, 3, 18, 1, 18, 1, 27, 1, 9,
  3, 18, 1, 18,
];

/** underworld BGM (UNDER: 756F = 12.60秒ループ)。 sq2 メロディ 51音 / sq1 ハーモニー 0音 / tri ベース 51音 / noise ドラム 0拍。*/
const UNDER_SQ2: number[] = [
  60, 9, 72, 9, 57, 9, 69, 9, 58, 9, 70, 9, 0, 54, 60, 9,
  72, 9, 57, 9, 69, 9, 58, 9, 70, 9, 0, 54, 53, 9, 65, 9,
  50, 9, 62, 9, 51, 9, 63, 9, 0, 54, 53, 9, 65, 9, 50, 9,
  62, 9, 51, 9, 63, 9, 0, 36, 63, 6, 62, 6, 61, 6, 60, 18,
  63, 18, 62, 18, 56, 18, 55, 18, 61, 18, 60, 6, 66, 6, 65, 6,
  64, 6, 70, 6, 69, 6, 68, 12, 63, 12, 59, 12, 58, 12, 57, 12,
  56, 12, 0, 54, 0, 54,
];
const UNDER_SQ1: number[] = [
];
const UNDER_TRI: number[] = [
  60, 9, 72, 9, 57, 9, 69, 9, 58, 9, 70, 9, 0, 54, 60, 9,
  72, 9, 57, 9, 69, 9, 58, 9, 70, 9, 0, 54, 53, 9, 65, 9,
  50, 9, 62, 9, 51, 9, 63, 9, 0, 54, 53, 9, 65, 9, 50, 9,
  62, 9, 51, 9, 63, 9, 0, 36, 63, 6, 62, 6, 61, 6, 60, 18,
  63, 18, 62, 18, 56, 18, 55, 18, 61, 18, 60, 6, 66, 6, 65, 6,
  64, 6, 70, 6, 69, 6, 68, 12, 63, 12, 59, 12, 58, 12, 57, 12,
  56, 12, 0, 54, 0, 54,
];
const UNDER_NOISE: number[] = [
];

/** castle BGM (CASTLE: 480F = 8.00秒ループ)。 sq2 メロディ 96音 / sq1 ハーモニー 49音 / tri ベース 10音 / noise ドラム 0拍。*/
const CASTLE_SQ2: number[] = [
  67, 5, 70, 5, 67, 5, 69, 5, 67, 5, 68, 5, 67, 5, 69, 5,
  67, 5, 70, 5, 67, 5, 71, 5, 67, 5, 70, 5, 67, 5, 69, 5,
  67, 5, 70, 5, 67, 5, 69, 5, 67, 5, 68, 5, 67, 5, 69, 5,
  67, 5, 70, 5, 67, 5, 71, 5, 67, 5, 70, 5, 67, 5, 69, 5,
  66, 5, 69, 5, 66, 5, 68, 5, 66, 5, 69, 5, 66, 5, 70, 5,
  66, 5, 69, 5, 66, 5, 70, 5, 66, 5, 69, 5, 66, 5, 68, 5,
  66, 5, 69, 5, 66, 5, 68, 5, 66, 5, 69, 5, 66, 5, 70, 5,
  66, 5, 69, 5, 66, 5, 70, 5, 66, 5, 69, 5, 66, 5, 68, 5,
  70, 5, 74, 5, 70, 5, 75, 5, 70, 5, 74, 5, 70, 5, 73, 5,
  70, 5, 74, 5, 70, 5, 73, 5, 70, 5, 72, 5, 70, 5, 73, 5,
  70, 5, 74, 5, 70, 5, 75, 5, 70, 5, 74, 5, 70, 5, 73, 5,
  70, 5, 74, 5, 70, 5, 73, 5, 70, 5, 72, 5, 70, 5, 73, 5,
];
const CASTLE_SQ1: number[] = [
  0, 5, 74, 10, 73, 10, 72, 10, 73, 10, 74, 10, 75, 10, 74, 10,
  73, 10, 74, 10, 73, 10, 72, 10, 73, 10, 74, 10, 75, 10, 74, 10,
  73, 10, 73, 10, 72, 10, 73, 10, 74, 10, 73, 10, 74, 10, 73, 10,
  72, 10, 73, 10, 72, 10, 73, 10, 74, 10, 73, 10, 74, 10, 73, 10,
  72, 10, 77, 10, 78, 10, 77, 10, 76, 10, 77, 10, 76, 10, 75, 10,
  76, 10, 77, 10, 78, 10, 77, 10, 76, 10, 77, 10, 76, 10, 75, 10,
  76, 5,
];
const CASTLE_TRI: number[] = [
  63, 80, 62, 40, 66, 40, 65, 80, 64, 40, 70, 40, 69, 40, 64, 40,
  63, 40, 64, 40,
];
const CASTLE_NOISE: number[] = [
];

/** water BGM (WATER: 1536F = 25.60秒ループ)。 sq2 メロディ 67音 / sq1 ハーモニー 48音 / tri ベース 87音 / noise ドラム 112拍。*/
const WATER_SQ2: number[] = [
  62, 16, 64, 16, 66, 16, 67, 16, 69, 16, 70, 16, 71, 8, 71, 8,
  71, 8, 0, 8, 71, 8, 0, 8, 71, 32, 67, 16, 76, 48, 75, 48,
  76, 48, 0, 8, 67, 8, 69, 8, 71, 8, 72, 8, 74, 8, 76, 48,
  75, 32, 77, 16, 76, 64, 0, 24, 67, 8, 74, 48, 73, 48, 74, 48,
  0, 8, 67, 8, 69, 8, 71, 8, 72, 8, 73, 8, 74, 48, 67, 32,
  77, 16, 76, 64, 0, 24, 67, 8, 79, 48, 79, 48, 79, 48, 79, 16,
  81, 8, 0, 16, 79, 8, 77, 48, 77, 48, 77, 48, 77, 16, 79, 8,
  0, 16, 77, 8, 76, 48, 69, 16, 71, 16, 77, 16, 76, 8, 76, 8,
  76, 24, 71, 8, 72, 48,
];
const WATER_SQ1: number[] = [
  62, 16, 61, 16, 60, 16, 59, 16, 60, 16, 61, 16, 62, 8, 62, 8,
  62, 8, 0, 8, 64, 8, 0, 8, 65, 48, 67, 48, 66, 48, 67, 48,
  0, 48, 67, 48, 66, 32, 69, 16, 67, 64, 0, 32, 65, 48, 64, 48,
  65, 48, 0, 48, 65, 48, 59, 32, 69, 16, 67, 64, 0, 32, 76, 48,
  74, 48, 73, 48, 0, 48, 74, 48, 73, 48, 72, 48, 0, 48, 60, 48,
  65, 16, 67, 16, 71, 16, 71, 8, 71, 8, 71, 24, 65, 8, 64, 48,
];
const WATER_TRI: number[] = [
  0, 64, 0, 64, 67, 16, 67, 48, 60, 16, 67, 16, 72, 16, 59, 16,
  67, 16, 71, 16, 60, 16, 67, 16, 72, 16, 64, 16, 67, 16, 72, 16,
  60, 16, 67, 16, 72, 16, 59, 16, 67, 16, 71, 16, 60, 16, 67, 16,
  72, 16, 64, 16, 67, 16, 72, 16, 62, 16, 67, 16, 71, 16, 61, 16,
  66, 16, 70, 16, 62, 16, 67, 16, 71, 16, 59, 16, 67, 16, 71, 16,
  62, 16, 67, 16, 71, 16, 59, 16, 67, 16, 71, 16, 60, 16, 67, 16,
  72, 16, 55, 16, 67, 16, 72, 16, 60, 16, 67, 16, 76, 16, 59, 16,
  67, 16, 74, 16, 58, 16, 67, 16, 73, 16, 61, 16, 67, 16, 76, 16,
  62, 16, 69, 16, 77, 16, 61, 16, 69, 16, 77, 16, 60, 16, 69, 16,
  77, 16, 59, 16, 67, 16, 77, 16, 48, 16, 67, 16, 76, 16, 55, 16,
  67, 16, 67, 16, 65, 8, 65, 8, 65, 24, 59, 8, 60, 48,
];
const WATER_NOISE: number[] = [
  0, 16, 1, 16, 3, 16, 0, 16, 1, 8, 1, 8, 3, 16, 0, 16,
  1, 16, 3, 16, 0, 16, 1, 8, 1, 8, 3, 16, 0, 16, 1, 16,
  3, 16, 0, 16, 1, 8, 1, 8, 3, 16, 0, 16, 1, 16, 3, 16,
  0, 16, 1, 8, 1, 8, 3, 16, 0, 16, 1, 16, 3, 16, 0, 16,
  1, 8, 1, 8, 3, 16, 0, 16, 1, 16, 3, 16, 0, 16, 1, 8,
  1, 8, 3, 16, 0, 16, 1, 16, 3, 16, 0, 16, 1, 8, 1, 8,
  3, 16, 0, 16, 1, 16, 3, 16, 0, 16, 1, 8, 1, 8, 3, 16,
  0, 16, 1, 16, 3, 16, 0, 16, 1, 8, 1, 8, 3, 16, 0, 16,
  1, 16, 3, 16, 0, 16, 1, 8, 1, 8, 3, 16, 0, 16, 1, 16,
  3, 16, 0, 16, 1, 8, 1, 8, 3, 16, 0, 16, 1, 16, 3, 16,
  0, 16, 1, 8, 1, 8, 3, 16, 0, 16, 1, 16, 3, 16, 0, 16,
  1, 8, 1, 8, 3, 16, 0, 16, 1, 16, 3, 16, 0, 16, 1, 8,
  1, 8, 3, 16, 0, 16, 1, 16, 3, 16, 0, 16, 1, 8, 1, 8,
  3, 16, 0, 16, 1, 16, 3, 16, 0, 16, 1, 8, 1, 8, 3, 16,
];

/** star BGM (STAR: 192F = 3.20秒ループ)。 sq2 メロディ 18音 / sq1 ハーモニー 20音 / tri ベース 12音 / noise ドラム 32拍。*/
const STAR_SQ2: number[] = [
  72, 12, 72, 12, 72, 12, 0, 6, 72, 6, 0, 6, 72, 18, 72, 12,
  72, 12, 71, 12, 71, 12, 71, 12, 0, 6, 71, 6, 0, 6, 71, 18,
  71, 12, 71, 12,
];
const STAR_SQ1: number[] = [
  65, 12, 65, 12, 65, 12, 62, 6, 65, 12, 65, 12, 62, 6, 65, 6,
  62, 6, 65, 12, 64, 12, 64, 12, 64, 12, 60, 6, 64, 12, 64, 12,
  60, 6, 64, 6, 60, 6, 64, 12,
];
const STAR_TRI: number[] = [
  62, 24, 69, 18, 74, 18, 0, 12, 69, 12, 74, 12, 60, 24, 67, 18,
  72, 18, 0, 12, 67, 12, 72, 12,
];
const STAR_NOISE: number[] = [
  2, 12, 1, 4, 0, 4, 1, 4, 3, 12, 1, 4, 0, 4, 1, 4,
  2, 12, 1, 4, 0, 4, 1, 4, 3, 12, 1, 4, 0, 4, 1, 4,
  2, 12, 1, 4, 0, 4, 1, 4, 3, 12, 1, 4, 0, 4, 1, 4,
  2, 12, 1, 4, 0, 4, 1, 4, 3, 12, 1, 4, 0, 4, 1, 4,
];

type BgmTheme = "ground" | "underworld" | "castle" | "water" | "star";

/** テーマごとの 4 チャンネル・イベント列とループ開始位置 (イベント列の要素
 * インデックス)。地上だけイントロ (LeadIn) を飛ばして Part1 (frame 144) から
 * ループする (本家のエンジンが GroundMusicHeaderOfs を $11 に戻すため)。
 * 他のテーマは先頭からループする。 */
const BGM_DATA: Record<
  BgmTheme,
  {
    sq2: number[];
    sq1: number[];
    tri: number[];
    noise: number[];
    loop: { sq2: number; sq1: number; tri: number; noise: number };
  }
> = {
  ground: {
    sq2: GROUND_SQ2,
    sq1: GROUND_SQ1,
    tri: GROUND_TRI,
    noise: GROUND_NOISE,
    loop: { sq2: 14, sq1: 16, tri: 16, noise: 20 },
  },
  underworld: {
    sq2: UNDER_SQ2,
    sq1: UNDER_SQ1,
    tri: UNDER_TRI,
    noise: UNDER_NOISE,
    loop: { sq2: 0, sq1: 0, tri: 0, noise: 0 },
  },
  castle: {
    sq2: CASTLE_SQ2,
    sq1: CASTLE_SQ1,
    tri: CASTLE_TRI,
    noise: CASTLE_NOISE,
    loop: { sq2: 0, sq1: 0, tri: 0, noise: 0 },
  },
  water: {
    sq2: WATER_SQ2,
    sq1: WATER_SQ1,
    tri: WATER_TRI,
    noise: WATER_NOISE,
    loop: { sq2: 0, sq1: 0, tri: 0, noise: 0 },
  },
  star: {
    sq2: STAR_SQ2,
    sq1: STAR_SQ1,
    tri: STAR_TRI,
    noise: STAR_NOISE,
    loop: { sq2: 0, sq1: 0, tri: 0, noise: 0 },
  },
};

/** ハリーアップ (残り 100 秒未満) のテンポ倍率。本家は長さ表の行を 1 つ上げる
 * ため、テーマごとに倍率が違う (長さ表 MusicLengthLookupTbl より。各テーマで
 * 実際に使う長さコードすべてで均一になることを確認済み)。196U までの
 * 「全テーマ 2/3 倍」は地上・地下だけが正しく、水中は 3/4、城は 4/5、
 * スターは 1/2 (2 倍速) が本家通り。 */
const HURRY_FACTOR: Record<BgmTheme, number> = {
  ground: 2 / 3,
  underworld: 2 / 3,
  castle: 4 / 5,
  water: 3 / 4,
  star: 1 / 2,
};

/** square チャンネルの音量エンベロープ (本家 AreaMusicEnvData)。1 音ごとに
 * 最初から再生され、1F ごとに 8,7,6,5,5,4,4,0 と階段状に減衰する
 * (8 = 最大音量。7F で無音になり、長い音も 7F 以後は無音)。 */
const SQUARE_ENV: number[] = [8, 7, 6, 5, 5, 4, 4, 0];

/** 水中テーマの square エンベロープ (WaterEventMusEnvData。表を裏読み)。
 * 40F かけてゆっくり立ち上がり (3→6)、長く sustain してから減衰する。
 * ピークは 6/8。 */
const SQUARE_ENV_WATER: number[] = [
  3, 4, 5, 5, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 5, 5, 5, 5, 5, 5, 4, 4, 4, 4, 4, 4, 3, 3, 3, 2, 2, 1, 0,
];
function midiFreq(m: number): number {
  return 440 * 2 ** ((m - 69) / 12);
}

let bgmTimer: ReturnType<typeof setInterval> | null = null;
let bgmTheme: BgmTheme | null = null;
let bgmHurry = false;
// 4 チャンネルの予約位置。idx = イベント列の要素インデックス (2 ずつ進む)、
// next = 次のイベントの予約時刻。sq2 (メロディ) がループを駆動する。
let bgmSq2Idx = 0;
let bgmSq2Next = 0;
let bgmSq1Idx = 0;
let bgmSq1Next = 0;
let bgmTriIdx = 0;
let bgmTriNext = 0;
let bgmNoiseIdx = 0;
let bgmNoiseNext = 0;
let hurryJinglePlayed = false; // 残り100秒ファンファーレを鳴らしたか
let bgmSuspendedUntil = 0; // ファンファーレ中は BGM を止める (時刻)
let bgmSuspended = false; // ポーズ・ミュートで位置を保持して止めたか (196Z4)。再開時は続きから鳴る。
let fanfareOscs: OscillatorNode[] = []; // ハリーアップ・ファンファーレの発音中ノード (死亡時に止める用。N13b)
let titleBgmActive = false; // タイトル画面の BGM 試聴中 (196U サウンドショーケース)。syncBgm はこれが立っている間は BGM を止めない。

/** ハリーアップ・ファンファーレを止める (死亡・クリア・一時停止・ミュート時)。N13b。 */
function stopFanfare() {
  bgmSuspendedUntil = 0;
  for (const o of fanfareOscs) {
    try {
      o.stop();
    } catch {
      /* 既に止まっている */
    }
  }
  fanfareOscs = [];
}

/** 1F の長さ (秒)。ハリーアップ時のみテーマごとの倍率で短くなる。
 * (196Z: 旧実装は bgmHurry を見ず常に倍率をかけており、全テーマが常時
 * ハリーアップ速度で鳴っていた — 地上 1.5 倍・水中 1.33 倍・スター 2 倍。
 * 「音楽が早い」の原因。ハリーアップの切り替えも実質無意味だった。) */
function bgmFrameSec(): number {
  if (!bgmTheme) return 1 / 60;
  return (bgmHurry ? HURRY_FACTOR[bgmTheme] : 1) / 60;
}

/** square の 1 音を予約する。本家のエンベロープ (1F ごとの階段状減衰 /
 * 水中はゆっくりした swell) を再現する。vol はピーク時の音量。 */
function bgmSquareNote(ctx: AudioContext, freq: number, start: number, dur: number, vol: number, water: boolean, registry?: OscillatorNode[]) {
  try {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = "square";
    o.frequency.value = freq;
    const env = water ? SQUARE_ENV_WATER : SQUARE_ENV;
    const frame = 1 / 60;
    let level = 0;
    for (let i = 0; i < env.length; i++) {
      const t = start + i * frame;
      if (t >= start + dur) break;
      level = (vol * env[i]) / 8;
      g.gain.setValueAtTime(level, t);
    }
    // 音の終わりで 0 へ落とす (エンベロープが 0 になっていない短い音の
    // クリック防止)。エンベロープが既に 0 なら実質何もしない。
    g.gain.setValueAtTime(level, start + dur);
    g.gain.linearRampToValueAtTime(0.0001, start + dur + 0.005);
    o.connect(g);
    g.connect(ctx.destination);
    o.start(start);
    o.stop(start + dur + 0.02);
    if (registry) registry.push(o);
  } catch {
    /* 音が出なくても遊べる */
  }
}

/** トライアングル 1 音の鳴る長さ (秒)。本家はリニアカウンタでゲートする:
 * ふつうは $1f (31/240秒 ≈ 0.129秒) で切れ、水中・城・スター (セカンダリ
 * 音楽) の長い音 (18F以上) だけ $ff (halt) で音の長さまで鳴る。
 * (逆アセンブル HandleTriangleMusic: CMP #$12。スターはセカンダリ音楽の
 * ため 18F チェックの対象。196Z: 旧実装はスターを含めておらず、24F/18F の
 * ベース音が 0.129 秒で切れていた。) 18F の判定はハリーアップ後の長さ。 */
function bgmTriDurSec(theme: BgmTheme, frames: number, hurry: boolean): number {
  const factor = hurry ? HURRY_FACTOR[theme] : 1;
  const rhythmic = (frames / 60) * factor;
  if ((theme === "water" || theme === "castle" || theme === "star") && frames * factor >= 18) {
    return rhythmic;
  }
  return Math.min(rhythmic, 31 / 240);
}

/** トライアングル (ベース) の 1 音を予約する。音量は一定で、リニアカウンタ
 * のゲート (bgmTriDurSec) で切る。freq は鳴る音程 (MIDI-12 済みのもの)。 */
function bgmTriNote(ctx: AudioContext, freq: number, start: number, dur: number, vol: number, registry?: OscillatorNode[]) {
  try {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = "triangle";
    o.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, start);
    g.gain.linearRampToValueAtTime(vol, start + 0.005);
    g.gain.setValueAtTime(vol, Math.max(start + 0.005, start + dur - 0.008));
    g.gain.linearRampToValueAtTime(0.0001, start + dur);
    o.connect(g);
    g.connect(ctx.destination);
    o.start(start);
    o.stop(start + dur + 0.02);
    if (registry) registry.push(o);
  } catch {
    /* 音が出なくても遊べる */
  }
}

/** BGM のドラム (ノイズチャンネル)。type は本家のビート種別:
 * 1 = 短 ($1C $03 $18: 約0.017秒の高音ハイス)、2 = 強 ($1C $0C $18:
 * 約0.017秒の低音サッド)、3 = 長 ($1C $03 $58: 約0.083秒の高音ハイス)。
 * 本家は定数音量 (レジスタ $1C = 音量 12・減衰なし) で長さカウンタが
 * 切れるまで鳴る。音量 12 は square のピーク 8 より大きいため、
 * メロディ (0.055) と同程度の 0.05 にする (196Z: 旧 0.025＋指数減衰で
 * 実効 5ms 程度のクリックになっており聞こえなかった)。 */
function bgmDrumTick(ctx: AudioContext, atTime: number, type: number) {
  try {
    const dur = type === 3 ? 0.08 : 0.02;
    const len = Math.max(1, Math.floor(ctx.sampleRate * dur));
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    // 本家通り一定音量のホワイトノイズ (減衰は baked-in しない)。
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const f = ctx.createBiquadFilter();
    f.type = "lowpass";
    // $03 ≈ 3.4kHz のハイス、$0C ≈ 147Hz の低音サッド。
    f.frequency.value = type === 2 ? 500 : 3000;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.05, atTime);
    g.gain.setValueAtTime(0.05, Math.max(atTime, atTime + dur - 0.003));
    g.gain.linearRampToValueAtTime(0.0001, atTime + dur);
    src.connect(f);
    f.connect(g);
    g.connect(ctx.destination);
    src.start(atTime);
  } catch {
    /* 音が出なくても遊べる */
  }
}

/** BGM の予約時刻が現在時刻から大きく遅れているときに前に戻す
 * (タブを隠すと setInterval が 1Hz に絞られ、復帰時に溜まった音符を
 * 一気に鳴らしてしまう。N13c 関連。196U)。 */
function snapBgmForward() {
  const ctx = ensureAudio();
  if (!ctx || !bgmTheme) return;
  const ahead = ctx.currentTime + 0.05;
  if (bgmSq2Next < ctx.currentTime - 0.05) bgmSq2Next = ahead;
  if (bgmSq1Next < ctx.currentTime - 0.05) bgmSq1Next = ahead;
  if (bgmTriNext < ctx.currentTime - 0.05) bgmTriNext = ahead;
  if (bgmNoiseNext < ctx.currentTime - 0.05) bgmNoiseNext = ahead;
}

function bgmTick() {
  const ctx = ensureAudio();
  if (!ctx || !bgmTheme || bgmTimer == null) return;
  snapBgmForward();
  const ch = BGM_DATA[bgmTheme];
  const frameSec = bgmFrameSec();
  const horizon = ctx.currentTime + 0.15;
  const water = bgmTheme === "water";
  // メロディ (square 2)。ループはここが駆動する。
  while (bgmSq2Next < horizon && bgmSq2Idx < ch.sq2.length) {
    const m = ch.sq2[bgmSq2Idx];
    const f = ch.sq2[bgmSq2Idx + 1];
    const dur = f * frameSec;
    if (m > 0) bgmSquareNote(ctx, midiFreq(m), bgmSq2Next, dur, 0.055, water);
    bgmSq2Next += dur;
    bgmSq2Idx += 2;
  }
  // ハーモニー (square 1。地下は本家にないので空配列)。
  // 音量はメロディとほぼ同じ (本家は両 square ともピーク音量 8 で同量。
  // 196Z: 旧 0.03 は控えめすぎてハモリが薄かった)。
  while (bgmSq1Next < horizon && bgmSq1Idx < ch.sq1.length) {
    const m = ch.sq1[bgmSq1Idx];
    const f = ch.sq1[bgmSq1Idx + 1];
    const dur = f * frameSec;
    if (m > 0) bgmSquareNote(ctx, midiFreq(m), bgmSq1Next, dur, 0.05, water);
    bgmSq1Next += dur;
    bgmSq1Idx += 2;
  }
  // ベース (triangle)。鳴る音程は square の 1 オクターブ下 (本家: 同じ周期で
  // トライアングルは 1 オクターブ下の音になる)。地下はヘッダの
  // トライアングル・オフセット $00 のため、エンジンが square 2 と同じデータを
  // トライアングルでも読む (メロディ重ね)。
  while (bgmTriNext < horizon && bgmTriIdx < ch.tri.length) {
    const m = ch.tri[bgmTriIdx];
    const f = ch.tri[bgmTriIdx + 1];
    const dur = bgmTriDurSec(bgmTheme, f, bgmHurry);
    if (m > 0) bgmTriNote(ctx, midiFreq(m - 12), bgmTriNext, dur, bgmTheme === "underworld" ? 0.035 : 0.045);
    bgmTriNext += f * frameSec;
    bgmTriIdx += 2;
  }
  // ドラム (noise。地下・城は本家通りなし = 空配列)。
  while (bgmNoiseNext < horizon && bgmNoiseIdx < ch.noise.length) {
    const t = ch.noise[bgmNoiseIdx];
    const f = ch.noise[bgmNoiseIdx + 1];
    if (t > 0) bgmDrumTick(ctx, bgmNoiseNext, t);
    bgmNoiseNext += f * frameSec;
    bgmNoiseIdx += 2;
  }
  // ループ: 全チャンネルが尽きたらループ開始位置へ戻す。
  // (sq2 だけが尽きた時点では他のチャンネルに未予約のイベントが残っている
  // ことがあるため、全チャンネルが尽きるまで待つ。sq2 だけを見て戻すと
  // ループ末尾のドラム等が毎周落ちる。)
  if (
    bgmSq2Idx >= ch.sq2.length &&
    bgmSq1Idx >= ch.sq1.length &&
    bgmTriIdx >= ch.tri.length &&
    bgmNoiseIdx >= ch.noise.length
  ) {
    const t = Math.max(bgmSq2Next, ctx.currentTime + 0.02);
    bgmSq2Idx = ch.loop.sq2;
    bgmSq2Next = t;
    bgmSq1Idx = ch.loop.sq1;
    bgmSq1Next = t;
    bgmTriIdx = ch.loop.tri;
    bgmTriNext = t;
    bgmNoiseIdx = ch.loop.noise;
    bgmNoiseNext = t;
  }
}

function startBgm(theme: BgmTheme, hurry: boolean) {
  if (bgmTheme === theme && bgmHurry === hurry && bgmTimer != null) return;
  if (bgmSuspended && bgmTheme === theme && bgmHurry === hurry) {
    // 196Z4: ポーズ・ミュートからの再開は続きから鳴らす (予約位置を残してある)。
    const ctx = ensureAudio();
    bgmSuspended = false;
    if (ctx) {
      const t = ctx.currentTime + 0.02;
      bgmSq2Next = t;
      bgmSq1Next = t;
      bgmTriNext = t;
      bgmNoiseNext = t;
    }
    bgmTimer = setInterval(bgmTick, 30);
    bgmTick();
    return;
  }
  stopBgm();
  const ctx = ensureAudio();
  if (!ctx) return;
  bgmTheme = theme;
  bgmHurry = hurry;
  bgmSq2Idx = 0;
  bgmSq1Idx = 0;
  bgmTriIdx = 0;
  bgmNoiseIdx = 0;
  bgmSq2Next = ctx.currentTime + 0.06;
  bgmSq1Next = bgmSq2Next;
  bgmTriNext = bgmSq2Next;
  bgmNoiseNext = bgmSq2Next;
  bgmTimer = setInterval(bgmTick, 30);
  bgmTick();
}

function stopBgm() {
  if (bgmTimer != null) {
    clearInterval(bgmTimer);
    bgmTimer = null;
  }
  bgmTheme = null;
  bgmSuspended = false;
}

/** BGM を一時停止する (196Z4)。位置 (bgmIdx* / bgmTheme / bgmHurry) は残し、
 *  再開時に続きから鳴る。ポーズ・ミュート用。死亡・クリア時は stopBgm() (最初から) を使う。 */
function suspendBgm() {
  if (bgmTimer == null) return;
  clearInterval(bgmTimer);
  bgmTimer = null;
  bgmSuspended = true;
}

/** エンディング曲 (Victory) のループ予約位置。BGM と同じ tick 方式
 * (30ms 間隔で 0.15 秒先まで予約)。本家で唯一ループするセカンダリ音楽。 */
let victoryTimer: ReturnType<typeof setInterval> | null = null;
let victorySq2Idx = 0;
let victorySq2Next = 0;
let victorySq1Idx = 0;
let victorySq1Next = 0;
let victoryTriIdx = 0;
let victoryTriNext = 0;

function victoryTick() {
  const ctx = ensureAudio();
  if (!ctx || victoryTimer == null) return;
  // N13c と同じ: タブを隠すと setInterval が絞られ、復帰時に溜まった音符を
  // 一気に鳴らしてしまうので予約時刻を前に戻す。
  const ahead = ctx.currentTime + 0.05;
  if (victorySq2Next < ctx.currentTime - 0.05) victorySq2Next = ahead;
  if (victorySq1Next < ctx.currentTime - 0.05) victorySq1Next = ahead;
  if (victoryTriNext < ctx.currentTime - 0.05) victoryTriNext = ahead;
  const frame = 1 / 60;
  const horizon = ctx.currentTime + 0.15;
  while (victorySq2Next < horizon && victorySq2Idx < VICTORY_MUSIC.sq2.length) {
    const m = VICTORY_MUSIC.sq2[victorySq2Idx];
    const f = VICTORY_MUSIC.sq2[victorySq2Idx + 1];
    const dur = f * frame;
    if (m > 0) bgmSquareNote(ctx, midiFreq(m), victorySq2Next, dur, 0.055, false);
    victorySq2Next += dur;
    victorySq2Idx += 2;
  }
  while (victorySq1Next < horizon && victorySq1Idx < VICTORY_MUSIC.sq1.length) {
    const m = VICTORY_MUSIC.sq1[victorySq1Idx];
    const f = VICTORY_MUSIC.sq1[victorySq1Idx + 1];
    const dur = f * frame;
    if (m > 0) bgmSquareNote(ctx, midiFreq(m), victorySq1Next, dur, 0.05, false);
    victorySq1Next += dur;
    victorySq1Idx += 2;
  }
  while (victoryTriNext < horizon && victoryTriIdx < VICTORY_MUSIC.tri.length) {
    const m = VICTORY_MUSIC.tri[victoryTriIdx];
    const f = VICTORY_MUSIC.tri[victoryTriIdx + 1];
    if (m > 0) bgmTriNote(ctx, midiFreq(m - 12), victoryTriNext, fanfareTriDurSec(f), 0.045);
    victoryTriNext += f * frame;
    victoryTriIdx += 2;
  }
  if (
    victorySq2Idx >= VICTORY_MUSIC.sq2.length &&
    victorySq1Idx >= VICTORY_MUSIC.sq1.length &&
    victoryTriIdx >= VICTORY_MUSIC.tri.length
  ) {
    const t = Math.max(victorySq2Next, ctx.currentTime + 0.02);
    victorySq2Idx = 0;
    victorySq2Next = t;
    victorySq1Idx = 0;
    victorySq1Next = t;
    victoryTriIdx = 0;
    victoryTriNext = t;
  }
}

/** エンディング曲を開始する (8-4 クリア画面の表示中だけループする)。
 * 開始時にワールドクリアのファンファーレを切る (本家通りイベント音楽の差し替え)。 */
function startVictory() {
  if (victoryTimer != null) return;
  const ctx = ensureAudio();
  if (!ctx) return;
  stopClearFanfare();
  victorySq2Idx = 0;
  victorySq1Idx = 0;
  victoryTriIdx = 0;
  victorySq2Next = ctx.currentTime + 0.06;
  victorySq1Next = victorySq2Next;
  victoryTriNext = victorySq2Next;
  victoryTimer = setInterval(victoryTick, 30);
  victoryTick();
}

/** エンディング曲を止める (クリア画面を離れるとき・ミュート時)。予約済みの音符は
 * 最大 0.15 秒だけ鳴り続ける (stopBgm と同じ)。 */
function stopVictory() {
  if (victoryTimer != null) {
    clearInterval(victoryTimer);
    victoryTimer = null;
  }
}

/**
 * 毎フレーム呼ぶ BGM の同期。playing でなければ止め、スター中はスター BGM、
 * タイム 100 未満は速くする (本家通り「急げ！」でテンポアップ)。
 * テーマ・速さが変わったときだけ再開する。
 * 残り100秒を切った瞬間は本家通りファンファーレを1回鳴らし、その間 BGM を止める。
 * 196U (N13a/N13b): スター中でもファンファーレは鳴らす (本家通り、スター BGM を
 * 中断する)。ミュート中はフラグだけ進めて解除後の遅れ鳴りを防ぐ。死亡・クリア・
 * 一時停止時は停止時間をクリアし、ファンファーレの音も止める。
 * タイトル画面の BGM 試聴中 (titleBgmActive) は BGM を止めない。
 */
function syncBgm(muted: boolean, theme: BgmTheme, playing: boolean, star: boolean, timeLeft: number, paused = false) {
  if (muted) {
    // N13a: ミュート中に 100 秒を切ってもフラグを立てておき、解除後に遅れて鳴らないようにする。
    if (timeLeft >= 100) hurryJinglePlayed = false;
    else if (playing) hurryJinglePlayed = true;
    // 196Z4: ミュートは位置を保持して止める (解除後に続きから鳴る)。
    suspendBgm();
    stopFanfare();
    return;
  }
  if (!playing) {
    // タイトル画面の BGM 試聴中はそのまま鳴らしておく (196U)。
    if (titleBgmActive) return;
    // 196Z4: ポーズ中は位置を保持して止める (再開後に続きから鳴る)。死亡・クリアは最初から。
    if (paused) {
      suspendBgm();
      return;
    }
    stopBgm();
    // N13b: 死亡・クリアで停止時間をクリアし、ファンファーレの音も止める。
    stopFanfare();
    return;
  }
  if (timeLeft >= 100) hurryJinglePlayed = false;
  const ctx = ensureAudio();
  // N13a: スター中でも本家通りファンファーレを鳴らす (スター BGM を 3.73 秒中断し、
  // 終わったらスター BGM に戻る)。旧・!star 条件ではスターが切れたあと遅れて鳴っていた。
  if (timeLeft < 100 && !hurryJinglePlayed && ctx) {
    hurryJinglePlayed = true;
    stopBgm();
    fanfareOscs = [];
    playFanfare3ch(ctx, TIME_RUN_OUT_FANFARE, fanfareOscs);
    bgmSuspendedUntil = ctx.currentTime + 3.73;
    return;
  }
  if (ctx && ctx.currentTime < bgmSuspendedUntil) return;
  const t = star ? "star" : theme;
  const hurry = timeLeft < 100;
  startBgm(t, hurry);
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
    jumpRow: 0,
    jumpHeld: false,
    prevJump: false,
    prevY: 0,
    prevX: spawnX,
    bubbleT: 0,
    crouching: false,
    runningSpeed: false,
    climbing: false,
    climbX: 0,
    standLift: null,
    safeX: spawnX,
    safeY: spawnY + SMALL_H,
  };
}

/** クリア済みステージの保存キー (ワールドマップ用)。 */
const CLEARED_KEY = "xcord.mario.cleared";

// ---- Mario autosave (オートセーブ) ----
/** 進行中のセーブキー (バージョン付き)。 */
const SAVE_KEY = "xcord:mario:save:v1";
const SAVE_VERSION = 1;

/** ミュート設定の保存キー (サウンド調査 2026-11-19: リロードしてもミュートが残る)。 */
const MUTED_KEY = "xcord:mario:muted";

/** オートセーブの内容。checkpoint が null ならステージ最初から再開する。 */
type MarioSave = {
  v: number;
  stageIdx: number;
  score: number;
  coins: number;
  lives: number;
  big: boolean;
  fire: boolean;
  checkpoint: { x: number; y: number } | null;
  timeLeft: number;
};

function isFiniteNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

/** セーブを読み込む。壊れていたりバージョンが違えば null (最初から始める)。 */
function loadMarioSave(): MarioSave | null {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return null;
    const d: unknown = JSON.parse(raw);
    if (!d || typeof d !== "object" || Array.isArray(d)) return null;
    const o = d as Record<string, unknown>;
    if (o.v !== SAVE_VERSION) return null;
    const stageIdx = o.stageIdx;
    const score = o.score;
    const coins = o.coins;
    const lives = o.lives;
    const big = o.big;
    const fire = o.fire;
    const timeLeft = o.timeLeft;
    if (typeof stageIdx !== "number" || !Number.isInteger(stageIdx) || stageIdx < 0 || stageIdx >= ALL_MARIO_LEVELS.length) return null;
    if (!isFiniteNum(score) || score < 0) return null;
    if (!isFiniteNum(coins) || coins < 0 || !Number.isInteger(coins)) return null;
    if (typeof lives !== "number" || !Number.isInteger(lives) || lives < 1 || lives > 99) return null;
    if (typeof big !== "boolean" || typeof fire !== "boolean") return null;
    if (!isFiniteNum(timeLeft) || timeLeft <= 0 || timeLeft > 999) return null;
    let checkpoint: MarioSave["checkpoint"] = null;
    if (o.checkpoint != null) {
      if (typeof o.checkpoint !== "object" || Array.isArray(o.checkpoint)) return null;
      const c = o.checkpoint as Record<string, unknown>;
      const cx = c.x;
      const cy = c.y;
      if (!isFiniteNum(cx) || !isFiniteNum(cy) || cx < 0 || cy < 0 || cx > 20000 || cy > 2000) return null;
      checkpoint = { x: cx, y: cy };
    }
    return {
      v: SAVE_VERSION,
      stageIdx,
      score,
      coins,
      lives,
      big,
      fire,
      checkpoint,
      timeLeft,
    };
  } catch {
    return null;
  }
}

/** セーブを書き込む (失敗しても遊べる)。 */
function writeMarioSave(data: Omit<MarioSave, "v">): void {
  try {
    const save: MarioSave = { ...data, v: SAVE_VERSION };
    localStorage.setItem(SAVE_KEY, JSON.stringify(save));
  } catch {
    /* 保存できなくても遊べる */
  }
}

/** ワールドの現在状態をオートセーブする。
 *  opts.timeLeft を渡すとその値を保存する (死亡時はその面の初期時間に戻す。196T N3)。 */
function saveMarioProgress(w: World, opts?: { timeLeft?: number }): void {
  writeMarioSave({
    stageIdx: w.stageIdx,
    score: w.score,
    coins: w.coinCount,
    lives: w.lives,
    big: w.player.big,
    fire: w.player.fire,
    checkpoint: w.checkpointHit ? { x: w.respawnX, y: w.respawnY } : null,
    timeLeft: opts?.timeLeft ?? w.timeLeft,
  });
}

/** セーブを消す (ゲームオーバー・全クリ・新規ゲーム開始時)。 */
function clearMarioSave(): void {
  try {
    localStorage.removeItem(SAVE_KEY);
  } catch {
    /* 消せなくても遊べる */
  }
}
// ---- /Mario autosave ----

/** ステージ開始時の持ち越し (スコア・コイン・残機 + パワーアップ状態・残り時間)。 */
interface Carry {
  score: number;
  coins: number;
  lives: number;
  big?: boolean;
  fire?: boolean;
  timeLeft?: number;
}

/** ステージID解決：協力ステージ (COOP_LEVELS) を先に探し、無ければソロ (MARIO_LEVELS)。
 *  協力ステージは COOP_LEVELS 内の位置が stageIdx になる。 */
/** 協力時、自分が操作するキャラの入力先。ゲストは P2 (input2)。
 *  ゲストが w.input (P1) を書くとローカルのマリオがゲストのキーで動き、
 *  ホストのスナップショット (30Hz) と衝突してカクつく。 */
function myInput(w: World, role: "host" | "guest") {
  return role === "guest" ? w.input2 : w.input;
}
function myJumpQueued(w: World, role: "host" | "guest", v: boolean) {
  if (role === "guest") w.jumpQueued2 = v;
  else w.jumpQueued = v;
}
function myFireQueued(w: World, role: "host" | "guest", v: boolean) {
  if (role === "guest") w.fireQueued2 = v;
  else w.fireQueued = v;
}

function resolveStageSpec(id: string): { spec: LevelSpec; idx: number; coop: boolean } {
  const ci = COOP_LEVELS.findIndex((lv) => lv.id === id);
  if (ci >= 0) return { spec: COOP_LEVELS[ci], idx: ci, coop: true };
  const si = allStageIndexById(id);
  if (si >= 0) return { spec: ALL_MARIO_LEVELS[si], idx: si, coop: false };
  return { spec: ALL_MARIO_LEVELS[0], idx: 0, coop: false };
}

/** ワールドの属するリストの spec（HUD・復活・次ステージ用）。 */
function stageSpecOf(w: World): LevelSpec {
  return w.coop ? COOP_LEVELS[w.stageIdx] ?? ALL_MARIO_LEVELS[0] : ALL_MARIO_LEVELS[w.stageIdx] ?? ALL_MARIO_LEVELS[0];
}

function createWorld(
  spec: LevelSpec,
  stageIdx: number,
  carry: Carry,
  muted: boolean,
  respawn?: { x: number; y: number },
  bonusReturn?: { stageIdx: number; x: number; timeLeft: number },
  coop?: { slot: 1 | 2; peerName: string } | null,
): World {
  // 協力モードのときだけゲート・チームブロックをグリッドに書く (ソロは不変)。
  const level = buildLevel(spec, { coop: !!coop });
  const gizmos = initCoopGizmos(spec);
  const swim = level.spec.theme === "water";
  const enemies: Enemy[] = level.enemies
    .map((e) => {
      const size = ENEMY_SIZE[e.kind];
      // 歩行型の敵は本家 0.5 px/f = 60 px/s に ×1.2 を掛けて 72 px/s (2026-11-25: 難易度上げ。SMBDIS NormalXSpdData $f8)。
      // パックン・ジュゲム・ハンマー・ゲッソー・穴から飛び出すプクプクはその場に留まるので 0。
      // キラーは砲台から左へ 180 px/s で飛ぶ (本家 150 ×1.2)。
      const baseVx =
        e.kind === "piranha" || e.kind === "lakitu" || e.kind === "hammer" || e.kind === "blooper" || e.kind === "jumpcheep"
          ? 0
          : e.kind === "bullet"
            ? -180
            : -72;
      // 水中の敵 (地上の敵) はゆっくり。プクプク・ゲッソー・空飛ぶプクプクは水中の生き物なのでそのまま。
      const vx =
        e.kind === "cheep" || e.kind === "blooper" || e.kind === "flycheep"
          ? baseVx
          : swim
            ? baseVx * 0.5
            : baseVx;
      return {
        kind: e.kind,
        x: e.x,
        y: e.y,
        vx,
        vy: 0,
        w: size.w,
        h: size.h,
        alive: true,
        onGround: false,
        active: false, // 画面に入るまで動かない (本家通り)
        shell: false,
        shellMoving: false,
        t: Math.random() * 10,
        baseY: e.baseY,
        state: 0,
        t2: e.kind === "lakitu" ? 1.5 + Math.random() * 1.5 : e.kind === "hammer" ? 1 + Math.random() : 0,
      };
    })
    // 復活時はマリオの周囲 320px (10タイル) 以内に敵を再出現させない (リスキル防止)。
    // 160px だと亀 (72px/s) が無敵 2 秒の切れる 0.2 秒後に到達してしまい、まだリスキルされた。
    .filter((en) => !respawn || Math.abs(en.x - respawn.x) >= 320);
  const coins: CoinEnt[] = level.coins.map((c, i) => ({ x: c.x, y: c.y, taken: false, phase: i * 0.35 }));
  const player = makePlayer(respawn ? respawn.x : level.spawnX, respawn ? respawn.y : level.spawnY);
  // 協力プレイ: ルイージ (P2) を P1 の 48px 右にスポーンする。ソロは null。
  const player2 = coop
    ? makePlayer((respawn ? respawn.x : level.spawnX) + 48, respawn ? respawn.y : level.spawnY)
    : null;
  if (respawn) player.invuln = 2; // 復活直後の無敵 (本家の復活時無敵に相当。点滅表示は描画側で対応済み)
  if (carry.big || carry.fire) {
    // パワーアップ状態を引き継ぐ (ワープ・コイン部屋でも大きく・ファイアのまま)
    player.big = true;
    player.h = BIG_H;
    player.y -= BIG_H - SMALL_H;
  }
  if (carry.fire) player.fire = true;
  return {
    level,
    grid: [...level.grid],
    baseGrid: [...level.grid],
    player,
    player2,
    enemies,
    firebars: (spec.firebars ?? []).map((f) => ({
      cx: f.x * TILE + TILE / 2,
      cy: f.y * TILE + TILE / 2,
      len: f.len * TILE,
      speed: f.speed,
      dir: f.dir ?? 1,
      angle: f.phase ?? 0,
    })),
    mushrooms: [],
    lifts: (spec.lifts ?? []).map((s) => {
      // 196Z4: リフトの実行時エンティティを作る。x軸は左端から右へ、y軸は下端から上へ動き出す。
      const x0 = s.x * TILE;
      const y0 = s.y * TILE;
      const rangePx = s.range * TILE;
      const start = (s.phase ?? 0) * rangePx;
      if (s.axis === "x") {
        return {
          x: x0 + start,
          y: y0,
          w: s.w * TILE,
          h: 16,
          axis: "x" as const,
          min: x0,
          max: x0 + rangePx,
          speed: s.speed,
          dir: 1 as const,
          dx: 0,
          dy: 0,
        };
      }
      return {
        x: x0,
        y: y0 - start,
        w: s.w * TILE,
        h: 16,
        axis: "y" as const,
        min: y0 - rangePx,
        max: y0,
        speed: s.speed,
        dir: -1 as const,
        dx: 0,
        dy: 0,
      };
    }),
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
    coinRoom: null,
    bonusExit: null,
    bonusReturn: bonusReturn ?? null,
    fireCooldown: 0,
    swimT: 0,
    podobooT: 2,
    multiHits: new Map(),
    cannonT: (spec.cannons ?? []).map(() => 1 + Math.random() * 1.5),
    fireQueued: false,
    runT: 0,
    timeUp: false,
    deathReported: false,
    fireworks: [],
    fireworkT: 0,
    fireworkLeft: 0,
    starSparkT: 0,
    starGetT: 0,
    thankYou: false,
    shellChain: 0,
    coins,
    particles: [],
    texts: [],
    bumps: [],
    pops: [],
    squashes: [],
    score: carry.score,
    coinCount: carry.coins,
    lives: carry.lives,
    timeLeft: carry.timeLeft ?? level.spec.timeLimit,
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
    respawnSafeT: respawn ? 2.5 : 0, // チェックポイント復活直後は 2.5 秒間、敵をアクティブ化しない (リスキル防止)
    clearing: false,
    clearT: 0,
    clearPhase: 0,
    flagDrop: 0,
    touchY: 0,
    stompChain: 0,
    input: { left: false, right: false, jump: false, run: false, down: false },
    jumpQueued: false,
    input2: { left: false, right: false, jump: false, run: false, down: false },
    jumpQueued2: false,
    jumpHoldUntil2: 0,
    fireQueued2: false,
    runT2: 0,
    fireCooldown2: 0,
    swimT2: 0,
    coop: coop ? { mode: "coop", slot: coop.slot, peerName: coop.peerName, peerLeft: false } : null,
    phase: "title",
    coopEvents: [],
    coopSeq: 0,
    coopGates: gizmos.gates,
    coopSwitches: gizmos.switches,
    coopTeamBlocks: gizmos.teamBlocks,
    coopFlag: { p1: false, p2: false, tLeft: 0, started: false, touchY: 0 },
    coopClearReduced: false,
    coopNotice: null,
    coopNoticeT: 0,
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
    ch === "F" || ch === "S" || ch === "C" || ch === "Q" || ch === "J" || ch === "K" || ch === "N" ||
    ch === "T" || ch === "G"
  );
}

/** 隠しブロック (見えないが、頭で叩くと現れる。足場にはならない)。 */
function isHidden(ch: string): boolean {
  return ch === "H" || ch === "h";
}

/** プレイヤーの体が重なる列にツタがあるか。あればその列 (タイル x) を返す。なければ -1。
 *  中心の列だけでなく体全体で判定するので、ジャンプ中にツタへの引っかかりが良い。 */
function vineColumnAt(w: World, p: Player): number {
  const tx0 = Math.floor(p.x / TILE);
  const tx1 = Math.floor((p.x + p.w - 1) / TILE);
  const ty0 = Math.floor(p.y / TILE);
  const ty1 = Math.floor((p.y + p.h - 1) / TILE);
  for (let tx = tx0; tx <= tx1; tx++) {
    for (let ty = ty0; ty <= ty1; ty++) {
      if (tileAt(w, tx, ty) === "V") return tx;
    }
  }
  return -1;
}

/** 溶岩の列か (城テーマで、地面行に地面がない列)。城の穴と橋の下が溶岩。 */
function isLavaColumn(w: World, tx: number): boolean {
  if (w.level.spec.theme !== "castle") return false;
  return tileAt(w, tx, GROUND_ROW) !== "#";
}

/** 溶岩に触れているか (足が溶岩の水面より下で、中心の列が溶岩)。
 *  地上の穴は死なない仕様 (ユーザーの決定) だが、城の溶岩だけは死ぬ。 */
function inLava(w: World, x: number, y: number, w2: number, h2: number): boolean {
  if (y + h2 <= GROUND_ROW * TILE + 4) return false;
  const txc = Math.floor((x + w2 / 2) / TILE);
  return isLavaColumn(w, txc);
}

/** 敵が溶岩に触れたら蒸気を上げて消す (城ステージのみ)。 */
function killInLava(w: World, e: { x: number; y: number; w: number; h: number; alive: boolean }): void {
  if (!e.alive) return;
  if (!inLava(w, e.x, e.y, e.w, e.h)) return;
  e.alive = false;
  for (let i = 0; i < 5; i++) {
    w.particles.push({
      x: e.x + Math.random() * e.w,
      y: e.y + e.h - 4,
      vx: (Math.random() - 0.5) * 40,
      vy: -Math.random() * 80 - 30,
      life: 0.5,
      maxLife: 0.5,
      size: 3,
      color: "#eceff1",
      grav: -150,
    });
  }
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

/** リフトを進める (196Z4)。往復運動。dx/dy は今フレームの移動量 (運搬用)。 */
function updateLifts(w: World, dt: number): void {
  for (const l of w.lifts) {
    const ox = l.x;
    const oy = l.y;
    if (l.axis === "x") {
      l.x += l.dir * l.speed * dt;
      if (l.x >= l.max) {
        l.x = l.max;
        l.dir = -1;
      } else if (l.x <= l.min) {
        l.x = l.min;
        l.dir = 1;
      }
    } else {
      l.y += l.dir * l.speed * dt;
      if (l.y <= l.min) {
        l.y = l.min;
        l.dir = 1;
      } else if (l.y >= l.max) {
        l.y = l.max;
        l.dir = -1;
      }
    }
    l.dx = l.x - ox;
    l.dy = l.y - oy;
  }
}

/** Y 移動 (8px 以下の刻み)。着地・頭突きを返す。 */
function moveY(
  w: World,
  e: Movable,
  dt: number,
  lifts?: LiftEnt[],
): { landed: boolean; bump: { tx: number; ty: number } | null; lift: LiftEnt | null } {
  const dy = e.vy * dt;
  let landed = false;
  let bump: { tx: number; ty: number } | null = null;
  let lift: LiftEnt | null = null;
  if (dy === 0) return { landed, bump, lift };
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
      // 196Z4: リフトの上に着地 (上からのみ。横・下からはすり抜ける一方通行)。
      if (!landed && lifts) {
        const prevBottom = e.y + e.h - sy;
        for (const l of lifts) {
          if (e.x + e.w <= l.x || e.x >= l.x + l.w) continue;
          if (prevBottom <= l.y + 0.5 && e.y + e.h >= l.y) {
            e.y = l.y - e.h;
            e.vy = 0;
            landed = true;
            lift = l;
            break;
          }
        }
      }
    } else {
      const ty = Math.floor(e.y / TILE);
      for (let tx = left; tx <= right; tx++) {
        const ch = tileAt(w, tx, ty);
        if (isSolid(ch)) {
          e.y = (ty + 1) * TILE + 0.01;
          e.vy = 0;
          if (!bump) bump = { tx, ty };
          break;
        }
        if (isHidden(ch)) {
          // 隠しブロックを頭で叩いた (現れる。足場にはならない)
          e.y = (ty + 1) * TILE + 0.01;
          e.vy = 0;
          if (!bump) bump = { tx, ty };
          break;
        }
      }
    }
    if (landed || bump) break;
  }
  return { landed, bump, lift };
}

/** しゃがみから立とうとする。頭上に天井がなければ高さを戻して true、あれば false。
 * 小さいマリオのしゃがみは見た目だけ (高さは変わらない) なので常に立てる。 */
function tryStandUp(w: World, p: Player): boolean {
  const fullH = p.big ? BIG_H : SMALL_H;
  if (p.h >= fullH) return true;
  const newTop = p.y + p.h - fullH; // 立ったときの頭の y
  const left = Math.floor((p.x + 0.01) / TILE);
  const right = Math.floor((p.x + p.w - 0.01) / TILE);
  const topRow = Math.floor(newTop / TILE);
  const bottomRow = Math.floor((p.y + p.h - 0.01) / TILE);
  for (let ty = topRow; ty <= bottomRow; ty++) {
    for (let tx = left; tx <= right; tx++) {
      if (isSolid(tileAt(w, tx, ty))) return false;
    }
  }
  p.y = newTop;
  p.h = fullH;
  return true;
}

// ---- ゲームプレイ ----

function addScore(w: World, n: number, x?: number, y?: number, text?: string) {
  w.score += n;
  if (x !== undefined && y !== undefined) {
    w.texts.push({ x, y, text: text ?? `+${n}`, life: 1, color: "#fff" });
  }
}

function collectCoin(w: World, x: number, y: number, by?: 1 | 2) {
  w.coinCount += 1;
  pushCoopEvent(w, { kind: "coin", x, y, by });
  addScore(w, 200, x, y, "+200"); // 本家通りコインは 200 点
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
  // 面白み: 取ったコインが 1 枚だけ上に浮き上がって消える
  w.particles.push({
    x,
    y,
    vx: 0,
    vy: -150,
    life: 0.7,
    maxLife: 0.7,
    size: 6,
    color: "#ffd94a",
    grav: -60,
  });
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

function spawnPowerUp(w: World, tx: number, ty: number, kind: "mushroom" | "fire" | "star" | "oneup") {
  w.mushrooms.push({
    kind,
    x: tx * TILE + 3,
    y: ty * TILE - 4, // ブロックの中からせり上がる
    // ファイアフラワーは出現位置で静止する (本家通り)。キノコ・スター・1UP は歩く。
    vx: kind === "fire" ? 0 : 90,
    vy: 0,
    w: 26,
    h: 26,
    rising: 0.5,
    active: true,
    onGround: false,
  });
  // 本家通り、ブロックから出てくるときは「せり出る音」。ファンファーレは取ったときに鳴る。
  playSfx(w.muted, "sprout");
}

/** 頭突きしたブロックの効果。hitter は頭をぶつけたプレイヤー
 *  (省略時は P1。協力プレイでは P2 が叩いたブロックの中身も P2 の状態で決まる)。 */
function activateBlock(w: World, tx: number, ty: number, hitter?: Player, slot?: 1 | 2) {
  const ch = tileAt(w, tx, ty);
  const p = hitter ?? w.player;
  if (ch === "?") {
    setTile(w, tx, ty, "U");
    w.bumps.push({ tx, ty, t: 0 });
    w.pops.push({ x: tx * TILE + TILE / 2, y: ty * TILE - 8, vy: -420, t: 0 });
    collectCoin(w, tx * TILE + TILE / 2, ty * TILE - 10);
  } else if (ch === "M") {
    // 本家通り、キノコブロックの中身はマリオの状態で決まる。
    // 小さいときはキノコ、大きいときはファイアフラワー。
    setTile(w, tx, ty, "U");
    w.bumps.push({ tx, ty, t: 0 });
    spawnPowerUp(w, tx, ty, p.big ? "fire" : "mushroom");
  } else if (ch === "F") {
    setTile(w, tx, ty, "U");
    w.bumps.push({ tx, ty, t: 0 });
    spawnPowerUp(w, tx, ty, "fire");
  } else if (ch === "S") {
    setTile(w, tx, ty, "U");
    w.bumps.push({ tx, ty, t: 0 });
    spawnPowerUp(w, tx, ty, "star");
  } else if (ch === "Q") {
    // 複数コインブロック (hard2)。叩くたびにコイン 1 枚。5 枚まで、または最初の 1 撃から
    // 5 秒経つと使い済みになる (本家 SMB1 のマルチコインブロック相当)。
    const key = `${tx},${ty}`;
    let st = w.multiHits.get(key);
    if (!st) {
      st = { left: 5, t0: w.time };
      w.multiHits.set(key, st);
    }
    st.left -= 1;
    w.bumps.push({ tx, ty, t: 0 });
    w.pops.push({ x: tx * TILE + TILE / 2, y: ty * TILE - 8, vy: -420, t: 0 });
    collectCoin(w, tx * TILE + TILE / 2, ty * TILE - 10);
    if (st.left <= 0 || w.time - st.t0 >= 5) {
      setTile(w, tx, ty, "U");
      w.multiHits.delete(key);
    }
  } else if (ch === "H") {
    // 隠し 1UP ブロック (現れる)
    setTile(w, tx, ty, "U");
    w.bumps.push({ tx, ty, t: 0 });
    spawnPowerUp(w, tx, ty, "oneup");
  } else if (ch === "h") {
    // 隠しコインブロック (現れる)
    setTile(w, tx, ty, "U");
    w.bumps.push({ tx, ty, t: 0 });
    w.pops.push({ x: tx * TILE + TILE / 2, y: ty * TILE - 8, vy: -420, t: 0 });
    collectCoin(w, tx * TILE + TILE / 2, ty * TILE - 10);
  } else if (ch === "T") {
    // チームブロック (協力プレイ専用): 1人目の突きで1秒間光り、その間にもう1人が
    // 突くと壊れて中身が出る。ソロでは "T" がグリッドに無いのでここには来ない。
    const tb = w.coopTeamBlocks.find((t) => t.x === tx && t.y === ty);
    if (!tb) {
      w.bumps.push({ tx, ty, t: 0 });
      playSfx(w.muted, "bump");
    } else if (tb.lit) {
      setTile(w, tx, ty, ".");
      tb.lit = false;
      tb.litT = 0;
      playSfx(w.muted, "break");
      pushCoopEvent(w, { kind: "teambreak", x: tx * TILE, y: ty * TILE, by: slot });
      if (tb.content === "coins") {
        // コイン 5 枚 (上に飛び出す演出付き)
        for (let i = 0; i < 5; i++) {
          w.pops.push({ x: tx * TILE + TILE / 2, y: ty * TILE - 8, vy: -420 - i * 30, t: 0 });
        }
        w.coinCount += 5;
        addScore(w, 1000, tx * TILE + TILE / 2, ty * TILE, "+1000");
        playSfx(w.muted, "coin");
        if (w.coinCount >= COINS_PER_1UP) {
          w.coinCount -= COINS_PER_1UP;
          w.lives += 1;
          playSfx(w.muted, "oneup");
        }
      } else if (tb.content === "1up") {
        spawnPowerUp(w, tx, ty, "oneup");
      } else if (tb.content === "star") {
        spawnPowerUp(w, tx, ty, "star");
      } else {
        spawnPowerUp(w, tx, ty, "mushroom");
      }
    } else {
      tb.lit = true;
      tb.litT = COOP_TEAM_LIT_SECONDS;
      w.bumps.push({ tx, ty, t: 0 });
      playSfx(w.muted, "bump");
    }
  } else if (ch === "N") {
    // 音符ブロック (C ラウンド): 下から叩くとはね上がる (SMB3 通り)。
    w.bumps.push({ tx, ty, t: 0 });
    p.vy = -760;
    p.onGround = false;
    p.coyote = 0;
    playSfx(w.muted, "note");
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

/** 踏みつけ・甲羅キルのコンボ得点 (本家通り。10 連鎖で 1UP)。 */
function comboScore(w: World, chain: number, x: number, y: number) {
  if (chain >= 10) {
    w.lives += 1;
    w.texts.push({ x, y: y - 20, text: "1UP!", life: 1.4, color: "#7CFC00" });
    playSfx(w.muted, "oneup");
    return;
  }
  const pts = COMBO_PTS[Math.min(chain, COMBO_PTS.length - 1)];
  addScore(w, pts, x, y, `+${pts}`);
}

/** ポドブー (城の溶岩から飛び出す火の玉。本家通り、踏めない・火の玉が効かない・スターのみ倒せる)。
 *  画面内の溶岩の列からランダムに 1 体、初速 -800 で打ち上げる (約 3.2 タイルの高さまで飛ぶ)。 */
function spawnPodoboo(w: World) {
  if (w.level.spec.theme !== "castle") return;
  const actives = w.enemies.filter((e) => e.alive && e.kind === "podoboo").length;
  if (actives >= 3) return;
  const cols: number[] = [];
  const x0 = Math.max(0, Math.floor(w.cameraX / TILE));
  const x1 = Math.min(w.level.width - 1, Math.floor((w.cameraX + VIEW_W) / TILE));
  for (let tx = x0; tx <= x1; tx++) {
    if (isLavaColumn(w, tx)) cols.push(tx);
  }
  if (cols.length === 0) return;
  const tx = cols[Math.floor(Math.random() * cols.length)];
  w.enemies.push({
    kind: "podoboo",
    x: tx * TILE + 3,
    y: GROUND_ROW * TILE - 26,
    vx: 0,
    vy: -800,
    w: 26,
    h: 26,
    alive: true,
    onGround: false,
    active: true,
    shell: false,
    shellMoving: false,
    t: 0,
    baseY: 0,
    state: 0,
    t2: 0,
  });
}

/** 敵を踏んだときの処理。p は踏んだプレイヤー (省略時は P1)。 */
function stompEnemy(w: World, e: Enemy, p: Player = w.player, jumpHeld?: boolean, slot: 1 | 2 = 1) {
  const bounce = (jumpHeld ?? w.input.jump) ? -480 : -300;
  // トゲゾー・ゲッソー・ポドブーは踏めない (本家通り、踏むとダメージ)
  if (e.kind === "spiny" || e.kind === "blooper" || e.kind === "podoboo") {
    hurtPlayerSlot(w, p, slot);
    // 小マリオで踏んで死んだ場合、死亡ジャンプ (-560) を上書きしない
    if (!p.dead) p.vy = -320;
    return;
  }
  // パタパタは踏むとノコノコになる (本家通り)
  if (e.kind === "flyer") {
    e.kind = "turtle";
    e.vx = e.vx >= 0 ? -60 : 60;
    e.h = 32;
    e.y += 24 - 32;
    addScore(w, 100, e.x + e.w / 2, e.y, "+100");
    playSfx(w.muted, "stomp");
    p.vy = bounce;
    return;
  }
  // ジュゲムは踏むと雲から落ちる (本家通り)
  if (e.kind === "lakitu") {
    e.alive = false;
    w.squashes.push({ x: e.x, y: e.y + e.h - 8, w: e.w, t: 0 });
    addScore(w, 200, e.x + e.w / 2, e.y, "+200");
    playSfx(w.muted, "stomp");
    p.vy = bounce;
    return;
  }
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
  if (e.kind === "buzzy" && !e.shell) {
    // メットも踏むと甲羅になる (本家通り)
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
      w.shellChain = 0;
      addScore(w, 100, e.x + e.w / 2, e.y, "+100");
    } else {
      e.shellMoving = true;
      // 本家通り、蹴った甲羅はマリオの走行 (300px/s) の約2倍 = 600px/s で滑る
      e.vx = (p.x + p.w / 2 < e.x + e.w / 2 ? 1 : -1) * 600;
      w.shellChain = 0;
      addScore(w, 100, e.x + e.w / 2, e.y, "+100");
      playSfx(w.muted, "kick");
    }
    playSfx(w.muted, "stomp");
    p.vy = bounce;
    return;
  }
  // 通常の敵: 倒す (連続踏みで得点アップ。本家通り 100→200→400→500→800→1000→2000→4000→5000→8000→1UP)
  w.stompChain = Math.min(w.stompChain + 1, 11);
  comboScore(w, w.stompChain - 1, e.x + e.w / 2, e.y);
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
  hurtPlayerSlot(w, w.player, 1);
}

/** プレイヤー1人分のダメージ処理。協力プレイでは P2 も同じ扱い。
 *  小さい状態で食らうとシャボン玉 (片方だけ) / 両方死亡 (両方同時) へ。 */
function hurtPlayerSlot(w: World, p: Player, slot: 1 | 2) {
  if (p.invuln > 0 || p.dead || p.bubbleT > 0) return;
  if (p.star > 0) return; // スター無敵中はダメージなし
  if (p.fire) {
    // ファイアマリオ → 大きいマリオに格下げ (小さくならない)
    p.fire = false;
    p.invuln = 2;
    playSfx(w.muted, "shrink");
  } else if (p.big) {
    p.big = false;
    // しゃがみ中はしゃがみ高さ (32) から小さくなる
    if (p.crouching) {
      p.y += CROUCH_H - SMALL_H;
    } else {
      p.y += BIG_H - SMALL_H;
    }
    p.h = SMALL_H;
    p.invuln = 2;
    playSfx(w.muted, "shrink");
  } else {
    dieSlot(w, p, slot);
  }
}

/** 穴に落ちたときの救済 (地上の穴は死なない仕様。ユーザーの決定)。
 *  最後に立っていた安全な地面に戻し、パワーアップを1段階失う + 2秒無敵。
 *  ライフは減らない。城の溶岩は対象外 (inLava が先に dieSlot を呼ぶため、
 *  ここには来ない)。協力時はその場で復帰し、シャボン玉にはならない。 */
function pitRescue(w: World, p: Player): void {
  if (p.dead || p.bubbleT > 0 || w.clearing || w.bossClear) return;
  // 救済位置 (足元が今も地面なら最後の安全位置、そうでなければチェックポイント)
  let sx = p.safeX;
  let feetY = p.safeY;
  const belowTy = Math.floor(feetY / TILE);
  const txc = Math.floor((sx + p.w / 2) / TILE);
  if (!(belowTy < LEVEL_ROWS && isSolid(tileAt(w, txc, belowTy)))) {
    sx = w.respawnX;
    feetY = GROUND_ROW * TILE;
  }
  // 落ちた場所に煙を出す
  for (let i = 0; i < 8; i++) {
    w.particles.push({
      x: p.x + p.w / 2 + (Math.random() - 0.5) * 24,
      y: p.y + p.h - 4,
      vx: (Math.random() - 0.5) * 60,
      vy: -Math.random() * 60 - 10,
      life: 0.5,
      maxLife: 0.5,
      size: 3,
      color: "#e8d8b0",
      grav: 200,
    });
  }
  // パワーアップを1段階失う (ダメージと同じ扱い。スター中は失わない)
  if (p.star <= 0) {
    if (p.fire) {
      p.fire = false;
      playSfx(w.muted, "shrink");
    } else if (p.big) {
      p.big = false;
      p.h = SMALL_H;
      playSfx(w.muted, "shrink");
    } else {
      playSfx(w.muted, "pop");
    }
  } else {
    playSfx(w.muted, "pop");
  }
  p.invuln = 2;
  // 安全な地面へ戻す (足が地面に着くよう高さを調整)
  p.x = sx;
  p.y = feetY - p.h;
  p.vx = 0;
  p.vy = 0;
  p.crouching = false;
  p.onGround = true;
  p.coyote = 0;
  p.jumpBuffer = 0;
  p.jumpHeld = false;
  p.standLift = null;
  p.prevY = p.y;
  p.prevX = p.x;
  w.texts.push({
    x: sx,
    y: feetY - 72,
    text: "穴に落ちた！",
    life: 1.2,
    color: "#ffd54f",
  });
}

/** 協力プレイの死亡処理。片方だけ死んだらシャボン玉 (3秒後に相方の位置へ復活)、
 *  両方同時に死んだ (またはタイムアップ) ら2人とも死亡アニメへ進み、共有残機 -1
 *  してチェックポイントから復活する (onDeath 側で処理)。ソロは従来通り。 */
function dieSlot(w: World, p: Player, slot: 1 | 2, timeUp = false) {
  if (p.dead || p.bubbleT > 0) return;
  if (!w.coop) {
    // ソロ: dieSlot は P1 からしか呼ばれないので従来の die と同じ。
    die(w, timeUp);
    return;
  }
  pushCoopEvent(w, { kind: "death", x: p.x, y: p.y, by: slot });
  const other = slot === 1 ? w.player2 : w.player;
  const otherAlive = !!other && !other.dead && other.bubbleT <= 0;
  if (timeUp || !otherAlive) {
    // 両方同時に死んだ: 2人とも死亡アニメへ (共有残機は onDeath で -1)。
    for (const pp of [w.player, w.player2]) {
      if (!pp || pp.dead) continue;
      pp.dead = true;
      pp.deadT = 0;
      pp.vy = -560;
      pp.vx = 0;
      pp.crouching = false;
      pp.bubbleT = 0;
    }
    w.timeUp = timeUp;
    playSfx(w.muted, "death");
  } else {
    // 片方だけ: シャボン玉で復活 (死なない。残機は減らない)。
    startCoopBubble(w, p);
  }
}

function die(w: World, timeUp = false) {
  const p = w.player;
  if (p.dead) return;
  p.dead = true;
  p.deadT = 0;
  p.vy = -560;
  p.vx = 0;
  p.crouching = false;
  w.timeUp = timeUp;
  playSfx(w.muted, "death");
}

function startClear(w: World, opts?: { top?: boolean; fireworks?: number; reduced?: boolean }) {
  if (w.clearing) return;
  w.clearing = true;
  w.clearT = 0;
  w.clearPhase = 0;
  w.flagDrop = 0;
  const p = w.player;
  // 協力時: 旗に先に着いた方の高さでボーナスを決める。top ならてっぺん扱い。
  w.touchY = opts?.top ? 2 * TILE : w.coop && w.coopFlag.started ? w.coopFlag.touchY : p.y;
  p.x = w.flagPx + 14 - p.w - 2; // 旗の左側にくっつく
  p.vx = 0;
  p.vy = 0;
  // 協力時: 旗に着いていた P2 も旗の位置へ。
  const p2s = w.player2;
  if (w.coop && p2s && w.coopFlag.p2) {
    p2s.x = w.flagPx + 14 - p2s.w - 2;
    p2s.vx = 0;
    p2s.vy = 0;
  }
  // 本家通り、タイマーの 1 の位が 1・3・6 なら花火 (各 +500)
  const ones = Math.floor(w.timeLeft) % 10;
  w.fireworkLeft =
    opts?.fireworks ?? (ones === 1 ? 1 : ones === 3 ? 3 : ones === 6 ? 6 : 0);
  if (opts?.reduced) w.fireworkLeft = 0;
  w.fireworkT = 0.6;
  pushCoopEvent(w, { kind: "goal", x: w.flagPx, y: w.touchY });
  playSfx(w.muted, "flag");
}

function finishClear(w: World): { heightBonus: number; timeBonus: number } {
  const groundY = GROUND_ROW * TILE;
  const topY = 2 * TILE;
  const frac = Math.max(0, Math.min(1, (groundY - w.touchY) / (groundY - topY)));
  // 本家通り、旗の高い位置ほどボーナスが大きい (100〜5000)
  const tier = frac >= 0.95 ? 5 : frac >= 0.75 ? 4 : frac >= 0.5 ? 3 : frac >= 0.3 ? 2 : frac >= 0.15 ? 1 : 0;
  const heightBonus = FLAG_BONUS[tier];
  const timeBonus = Math.max(0, Math.ceil(w.timeLeft)) * 10;
  // 協力で旗の待ち時間切れ (ソロクリア): 高さボーナス半減。
  const hb = w.coopClearReduced ? Math.floor(heightBonus / 2) : heightBonus;
  w.score += hb + timeBonus;
  return { heightBonus: hb, timeBonus };
}

/** クッパを倒す (火の玉5発 or スター接触)。橋が崩れてクリア演出へ。 */
function killBowser(w: World) {
  const b = w.boss;
  if (!b || !b.alive || b.hp > 0) return;
  addScore(w, 5000, b.x + b.w / 2, b.y, "+5000");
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
  // 城クリアはコースクリアとは別のファンファーレ (本家の World Clear)
  playSfx(w.muted, "worldclear");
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
  // クッパの狙い先: 最も近い生きているプレイヤー (ソロは常に P1)。
  const p = nearestPlayerTo(w, b.x, b.y);
  b.t += dt;
  if (b.flash > 0) b.flash -= dt;
  if (!b.active) {
    // プレイヤーが橋に近づくまで待機
    if (p.x > (spec.bridgeStart - 8) * TILE) b.active = true;
    else return;
  }
  if (b.falling) {
    b.vy = Math.min(b.vy + GRAV_ITEM * dt, MAX_FALL);
    b.y += b.vy * dt;
    if (b.y > LEVEL_ROWS * TILE + 80) b.alive = false;
    return;
  }
  // 橋の上をうろうろする (ワールドが進むほど速い)
  const speed = 30 + spec.difficulty * 5;
  if (b.vx === 0) b.vx = -speed;
  if (b.x < spec.bridgeStart * TILE + 4) b.vx = speed;
  if (b.x + b.w > (spec.bridgeEnd + 1) * TILE - 4) b.vx = -speed;
  b.vy = Math.min(b.vy + GRAV_ITEM * dt, MAX_FALL);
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
  // プレイヤーとの接触 (踏んでもダメージ。本家通り)。どちらかが触れても発動。
  for (const pp of alivePlayers(w)) {
    if (!rectsOverlap(pp.x, pp.y, pp.w, pp.h, b.x, b.y, b.w, b.h)) continue;
    if (pp.star > 0) {
      b.hp = 0;
      killBowser(w);
    } else {
      hurtPlayerSlot(w, pp, pp === w.player ? 1 : 2);
      // 小マリオで触れて死んだ場合、死亡ジャンプ (-560) を上書きしない。
      // シャボン玉に入った場合も跳ね返さない。
      if (!pp.dead && pp.bubbleT <= 0) pp.vy = -320; // 少し跳ね返す
    }
  }
  // 斧に触れたとき、または斧のラインを橋の高さで越えたときだけ橋が崩れる。
  // 斧の上をジャンプで飛び越えてもクリアにならない (196T N8)。
  // 斧の当たり判定は drawAxe の描画に合わせる (刃: y = 橋-50〜橋-2、x = 斧-4〜斧+24)。
  const axePx = spec.axeX * TILE;
  const axeTop = (GROUND_ROW - 1) * TILE - 50;
  const axeBottom = (GROUND_ROW - 1) * TILE - 2;
  // どちらかのプレイヤーが斧に触れた (または橋の高さで斧のラインを越えた) ときだけ
  // 橋が崩れる。斧の上をジャンプで飛び越えてもクリアにならない (196T N8)。
  const axeHit = alivePlayers(w).some(
    (pp) =>
      rectsOverlap(pp.x, pp.y, pp.w, pp.h, axePx - 4, axeTop, 28, axeBottom - axeTop) ||
      (pp.x >= axePx - 4 && pp.y + pp.h >= (GROUND_ROW - 1) * TILE - 4),
  );
  if (axeHit) startBossClear(w);
}

/** ファイアバーの更新。腕を回し、火の玉がプレイヤーに触れたらダメージ。
 *  腕に沿って 16px 間隔に火の玉を並べ、円 vs プレイヤー矩形で判定する。
 *  スター無敵中は hurtPlayer が弾く (敵接触と同じ扱い)。 */
function updateFirebars(w: World, dt: number) {
  const targets = alivePlayers(w);
  if (targets.length === 0) return;
  for (const f of w.firebars) {
    f.angle += f.speed * f.dir * dt;
    for (let d = 16; d <= f.len; d += 16) {
      const bx = f.cx + Math.cos(f.angle) * d;
      const by = f.cy + Math.sin(f.angle) * d;
      let hit: Player | null = null;
      for (const pp of targets) {
        const nx = Math.max(pp.x, Math.min(bx, pp.x + pp.w));
        const ny = Math.max(pp.y, Math.min(by, pp.y + pp.h));
        const dx = bx - nx;
        const dy = by - ny;
        if (dx * dx + dy * dy < 10 * 10) {
          hit = pp;
          break;
        }
      }
      if (hit) {
        hurtPlayerSlot(w, hit, hit === w.player ? 1 : 2);
        break;
      }
    }
  }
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


// ---- 協力プレイ (ホスト権威。ソロでは w.coop が null で全て無効) ----

/** 協力プレイのイベントをキューに入れる (ソロでは何もしない)。
 *  ホストが serializeCoopSnapshot で吸い出してゲストへ送る。 */
function pushCoopEvent(w: World, ev: CoopEvent): void {
  if (!w.coop) return;
  w.coopEvents.push(ev);
}

/** 協力プレイの通知を画面に一時表示する (ソロでは何もしない)。 */
function coopSetNotice(w: World, text: string, secs = 4): void {
  if (!w.coop) return;
  w.coopNotice = text;
  w.coopNoticeT = secs;
}

/** 生きているプレイヤー (死・シャボン玉中を除く)。敵の狙い・接触判定用。 */
function alivePlayers(w: World): Player[] {
  const out: Player[] = [];
  if (!w.player.dead && w.player.bubbleT <= 0) out.push(w.player);
  const p2 = w.player2;
  if (p2 && !p2.dead && p2.bubbleT <= 0) out.push(p2);
  return out;
}

/** (x, y) に一番近い生きているプレイヤー。敵 AI の狙い先。ソロは常に P1。 */
function nearestPlayerTo(w: World, x: number, y: number): Player {
  const ps = alivePlayers(w);
  if (ps.length === 0) return w.player;
  let best = ps[0];
  let bestD = (best.x - x) * (best.x - x) + (best.y - y) * (best.y - y);
  for (const pp of ps.slice(1)) {
    const d = (pp.x - x) * (pp.x - x) + (pp.y - y) * (pp.y - y);
    if (d < bestD) {
      best = pp;
      bestD = d;
    }
  }
  return best;
}

/** シャボン玉に入れる (片方だけ死んだとき。残機は減らない)。 */
function startCoopBubble(w: World, p: Player): void {
  p.bubbleT = COOP_BUBBLE_SECONDS;
  p.vx = 0;
  p.vy = 0;
  p.crouching = false;
  p.climbing = false;
  p.standLift = null;
}

/** シャボン玉の進行。3秒かけて相方の位置へ漂い、着いたら無敵付きで復活する。
 *  相方も死んでいる・いない場合はその場で復活する (両方死亡は dieSlot 側で処理)。 */
function tickCoopBubble(w: World, p: Player, partner: Player | null, dt: number): void {
  if (p.bubbleT <= 0) return;
  p.bubbleT -= dt;
  p.vx = 0;
  p.vy = 0;
  if (partner && !partner.dead && partner.bubbleT <= 0) {
    const tx = partner.x;
    const ty = partner.y - 8;
    const k = Math.min(1, dt * 2.2);
    p.x += (tx - p.x) * k;
    p.y += (ty - p.y) * k;
  }
  if (p.bubbleT <= 0) {
    p.bubbleT = 0;
    if (partner && !partner.dead && partner.bubbleT <= 0) {
      p.x = partner.x;
      p.y = partner.y - 4;
    }
    p.invuln = 2;
  }
}

/** ゲートを開く (タイルを消す)。 */
function openCoopGate(w: World, g: CoopGateRuntime): void {
  g.open = true;
  g.remain = COOP_GATE_OPEN_SECONDS;
  for (let dx = 0; dx < g.w; dx++) {
    for (let dy = 0; dy < g.h; dy++) setTile(w, g.x + dx, g.y + dy, ".");
  }
}

/** ゲートを閉じる (タイルを "G" に戻す)。 */
function closeCoopGate(w: World, g: CoopGateRuntime): void {
  g.open = false;
  g.remain = 0;
  for (let dx = 0; dx < g.w; dx++) {
    for (let dy = 0; dy < g.h; dy++) setTile(w, g.x + dx, g.y + dy, "G");
  }
}

/** スイッチ・ゲート・チームブロックの光・通知の進行 (協力時のみ。毎フレーム)。 */
function updateCoopGizmos(w: World, dt: number): void {
  if (!w.coop) return;
  const players = alivePlayers(w);
  for (const sw of w.coopSwitches) {
    const px = sw.x * TILE;
    const py = sw.y * TILE;
    // プレートの上に立っている (足の下 10px がプレートのタイルに重なる)。
    const standing = players.some(
      (pp) => pp.onGround && rectsOverlap(pp.x, pp.y + pp.h - 10, pp.w, 10, px, py, TILE, TILE),
    );
    sw.pressed = standing;
    if (standing) {
      const g = w.coopGates.find((gg) => gg.id === sw.gateId);
      if (g) {
        if (!g.open) {
          openCoopGate(w, g);
          pushCoopEvent(w, { kind: "switch", x: px, y: py });
          playSfx(w.muted, "checkpoint");
        }
        // 踏んでいる間は 6 秒を保つ (離れてからカウントダウン)。
        g.remain = COOP_GATE_OPEN_SECONDS;
      }
    }
  }
  for (const g of w.coopGates) {
    if (!g.open) continue;
    // ゲート内にプレイヤーがいる間は閉じない (挟まって詰むのを防ぐ)。
    const inside = players.some((pp) =>
      rectsOverlap(pp.x, pp.y, pp.w, pp.h, g.x * TILE, g.y * TILE, g.w * TILE, g.h * TILE),
    );
    if (inside) {
      g.remain = Math.max(g.remain, 0.5);
      continue;
    }
    g.remain -= dt;
    if (g.remain <= 0) closeCoopGate(w, g);
  }
  for (const tb of w.coopTeamBlocks) {
    if (tb.lit) {
      tb.litT -= dt;
      if (tb.litT <= 0) {
        tb.lit = false;
        tb.litT = 0;
      }
    }
  }
  if (w.coopNoticeT > 0) {
    w.coopNoticeT -= dt;
    if (w.coopNoticeT <= 0) w.coopNotice = null;
  }
}

/** プレイヤー同士の当たり判定 (協力時のみ)。
 *  上から落ちてきた方は相手の上に立てる (持ち上げ。相手が動けば一緒に運ばれる)。
 *  横方向は柔らかく押し合う (めり込みの半分ずつ解消。速度は変えない)。 */
function resolvePlayerCollision(w: World): void {
  const a = w.player;
  const b = w.player2;
  if (!b || a.dead || b.dead || a.bubbleT > 0 || b.bubbleT > 0) return;
  // 接している (重なり 0 を含む) 場合だけ判定する。rectsOverlap は
  // ぴったり接した状態を「重なりなし」と返すので、ここでは自前で計算する。
  const overlapX = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const overlapY = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (overlapX <= 0 || overlapY < 0) return;
  // 上から落ちてきた方は相手の上に立つ。足が相手の上端に接している
  // (重なり 0) 場合も着地扱いにしないと、立つ→重力で少し沈む→
  // 重なりが 8px に達するまで立たない、を繰り返して沈み込みが目立つ。
  const aFallingOnB = a.vy >= 0 && a.prevY + a.h <= b.y + 12 && a.y + a.h >= b.y - 1;
  const bFallingOnA = b.vy >= 0 && b.prevY + b.h <= a.y + 12 && b.y + b.h >= a.y - 1;
  if (aFallingOnB && !bFallingOnA) {
    a.y = b.y - a.h;
    a.vy = 0;
    a.onGround = true;
    a.coyote = COYOTE;
    a.standLift = null;
    a.x += b.x - b.prevX; // 下のプレイヤーの移動に合わせて運ぶ
    return;
  }
  if (bFallingOnA && !aFallingOnB) {
    b.y = a.y - b.h;
    b.vy = 0;
    b.onGround = true;
    b.coyote = COOP_P2_COYOTE_SECONDS; // b は P2 (ゲスト側)。コヨーテ窓は P2 用。
    b.standLift = null;
    b.x += a.x - a.prevX;
    return;
  }
  // 横方向は柔らかく押し合う (かすめただけのときは押さない)。
  if (overlapY < 8) return;
  if (overlapX > 0) {
    const push = overlapX / 2;
    if (a.x < b.x) {
      a.x -= push;
      b.x += push;
    } else {
      a.x += push;
      b.x -= push;
    }
  }
}

/** ゲストがスナップショットのイベントで鳴らす SFX (ホストはエンジン側で鳴らし済み。
 *  ゲストは update() を回さないのでエンジン音は出ない。ここだけ鳴らす)。 */
function playCoopEventSfx(muted: boolean, ev: CoopEvent): void {
  switch (ev.kind) {
    case "coin":
      playSfx(muted, "coin");
      break;
    case "stomp":
      playSfx(muted, "stomp");
      break;
    case "power":
      playSfx(muted, "power");
      break;
    case "death":
      playSfx(muted, "death");
      break;
    case "goal":
      playSfx(muted, "flag");
      break;
    case "switch":
      playSfx(muted, "checkpoint");
      break;
    case "teambreak":
      playSfx(muted, "break");
      break;
    case "1up":
      playSfx(muted, "oneup");
      break;
  }
}

/** プレイヤー1人分の物理 (ジャンプ・横移動・ツタ・ファイアボール・重力・着地)。
 *  update() から抽出。ソロは P1 だけ、協力時は P1・P2 両方に同じ関数を使う。
 *  スロットごとの状態 (ジャンプキュー・火の玉・ダッシュ猶予・泳ぎ) は
 *  P1 が World の共有フィールド、P2 が *2 フィールド。 */
function updatePlayer(w: World, p: Player, inp: PlayerInput, slot: 1 | 2, dt: number): void {
  if (p.dead || p.bubbleT > 0) return;
  // P2 (ゲスト側キャラ) のコヨーテ窓だけ 0.25s に延ばす (COOP_P2_COYOTE_SECONDS)。
  // ホストへの到着遅延 (~100ms) で崖端を過ぎてからジャンプが届くため、
  // 本家通り 0.1s だと到着時にコヨーテが切れてジャンプが消える (2026-11-24 夜班)。
  const coyoteWin = slot === 2 ? COOP_P2_COYOTE_SECONDS : COYOTE;
  const getJq = () => (slot === 1 ? w.jumpQueued : w.jumpQueued2);
  const setJq = (v: boolean) => {
    if (slot === 1) w.jumpQueued = v;
    else w.jumpQueued2 = v;
  };
  const getFq = () => (slot === 1 ? w.fireQueued : w.fireQueued2);
  const setFq = (v: boolean) => {
    if (slot === 1) w.fireQueued = v;
    else w.fireQueued2 = v;
  };
  const getRunT = () => (slot === 1 ? w.runT : w.runT2);
  const setRunT = (v: number) => {
    if (slot === 1) w.runT = v;
    else w.runT2 = v;
  };
  const getFc = () => (slot === 1 ? w.fireCooldown : w.fireCooldown2);
  const setFc = (v: number) => {
    if (slot === 1) w.fireCooldown = v;
    else w.fireCooldown2 = v;
  };
  const getSwimT = () => (slot === 1 ? w.swimT : w.swimT2);
  const setSwimT = (v: number) => {
    if (slot === 1) w.swimT = v;
    else w.swimT2 = v;
  };
  // ジャンプ入力 (バッファ + コヨーテタイム)
  if (getJq()) {
    p.jumpBuffer = JUMP_BUFFER;
    setJq(false);
  }
  if (p.jumpBuffer > 0) p.jumpBuffer -= dt;
  if (p.coyote > 0) p.coyote -= dt;
  if (p.invuln > 0) p.invuln -= dt;
  if (p.star > 0) {
    p.star -= dt;
    // スター無敵中はキラキラ粒子をまき散らす (C ラウンド)
    w.starSparkT -= dt;
    if (w.starSparkT <= 0) {
      w.starSparkT = 0.07;
      const cols = ["#ffd94a", "#ff8fb0", "#69f0ae", "#40c4ff", "#e040fb"];
      w.particles.push({
        x: p.x + Math.random() * p.w,
        y: p.y + Math.random() * p.h,
        vx: (Math.random() - 0.5) * 30,
        vy: -30 - Math.random() * 40,
        life: 0.5,
        maxLife: 0.5,
        size: 3,
        color: cols[Math.floor(Math.random() * cols.length)],
        grav: -60,
      });
    }
  }
  if (getFc() > 0) setFc(getFc() - dt);
  if (getSwimT() > 0) setSwimT(getSwimT() - dt);

  // 横移動 (本家の摩擦テーブル通り)。加速はゆっくりで、離すと滑り、
  // 逆方向に入力するとスキッド (2 倍のブレーキ + 土煙)。
  const swim = w.level.spec.theme === "water";
  // ダッシュの猶予 (B を押しながら地上で進む方向を押すと 10F セットされ、
  // 条件が外れると 1F ずつ減る。本家通り)
  const dirHeld = inp.left !== inp.right; // 左右どちらかだけ押している
  const movingDir = p.vx > 0 ? 1 : p.vx < 0 ? -1 : 0;
  const inputDir = inp.right && !inp.left ? 1 : inp.left && !inp.right ? -1 : 0;
  if (inp.run && p.onGround && dirHeld) setRunT(RUN_GRACE);
  else if (getRunT() > 0) setRunT(getRunT() - dt);
  const dashing = inp.run || getRunT() > 0;
  // RunningSpeed は粘着性: 1.75 px/f 以上でセットされ、進む方向を押しながら
  // 1.75 未満に落ちたときにだけ解除される (本家通り)。
  if (Math.abs(p.vx) >= JUMP_SPEED_STEPS[3]) p.runningSpeed = true;
  else if (inputDir !== 0 && inputDir === movingDir) p.runningSpeed = false;
  const fast = p.runningSpeed;
  const maxSpeed = swim ? WALK_MAX : dashing ? RUN_MAX : WALK_MAX; // 水中は歩き速度まで
  // 地上加速: 進む方向を押すときは B/猶予中ならダッシュ加速、そうでなければ歩き加速。
  // (本家は $D0 を進む方向の加速には使わない)
  const groundAccel = swim ? ACCEL_WALK : dashing ? ACCEL_RUN : ACCEL_WALK;
  // スキッド (反転ブレーキ): 摩擦値の 2 倍。反対方向を押すときの摩擦は
  // $98 (歩き) か RunningSpeed 時の $D0 なので、最大でも 2×$D0。
  const skidDecel = swim ? SKID_WALK : fast ? SKID_FAST : SKID_WALK;
  // 空中加速: 本家は速度だけで決まる (1.5625 px/f 以上ならダッシュ加速)。B は関係ない。
  const airAccel = swim ? ACCEL_WALK : Math.abs(p.vx) >= JUMP_SPEED_STEPS[2] ? ACCEL_RUN : ACCEL_WALK;
  const airMax = Math.abs(p.vx) >= JUMP_SPEED_STEPS[3] ? RUN_MAX : WALK_MAX;
  const accel = p.onGround ? groundAccel : airAccel;
  const cap = p.onGround ? maxSpeed : airMax;
  // しゃがみ (本家通り)。地上で下キーを押すとしゃがみ、離すと立つ。
  // しゃがみ中は横移動・ジャンプできない。天井がある場所では立てない。
  const canCrouch = p.onGround && !p.dead && !swim;
  if (p.crouching && !p.onGround) {
    // 空中にいる間はしゃがみを解除する (天井があればそのまま)
    if (tryStandUp(w, p)) p.crouching = false;
  } else if (canCrouch && inp.down && !p.crouching) {
    p.crouching = true;
    if (p.big) {
      p.y += BIG_H - CROUCH_H;
      p.h = CROUCH_H;
    }
  } else if (p.crouching && !inp.down) {
    if (tryStandUp(w, p)) p.crouching = false;
  }
  if (p.crouching) {
    // しゃがみ中は横移動できない (本家通り)。速度は素早く 0 にする。
    const s = Math.sign(p.vx);
    p.vx -= s * SKID_WALK * dt;
    if (Math.sign(p.vx) !== s) p.vx = 0;
  } else if (inp.left && !inp.right) {
    if (p.onGround && p.vx > 60) {
      p.vx = Math.max(p.vx - skidDecel * dt, -cap);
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
      p.vx = Math.max(p.vx - accel * dt, -cap);
    }
    p.facing = -1;
  } else if (inp.right && !inp.left) {
    if (p.onGround && p.vx < -60) {
      p.vx = Math.min(p.vx + skidDecel * dt, cap);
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
      p.vx = Math.min(p.vx + accel * dt, cap);
    }
    p.facing = 1;
  } else if (p.onGround) {
    // 離したときは摩擦で減速する (本家通り、滑る)。B を押していても
    // 無入力時の減速は $98 か RunningSpeed 時の $D0 で、$E4 ではない。
    const s = Math.sign(p.vx);
    const decel = swim ? ACCEL_WALK : fast ? ACCEL_FAST : ACCEL_WALK;
    p.vx -= s * decel * dt;
    if (Math.sign(p.vx) !== s) p.vx = 0;
  }

  // ツタ登り (vine)
  // 空中でジャンプを押しながらツタに重なると登り始める。
  // 登り中は重力なし (下の grav=0)。ジャンプキー (上) で上、下キーで下。
  // ジャンプをもう一度押すとツタから飛び降りる。左右キーでも降りる。
  // ツタの上端は足場の端の真下に置くこと: 登り切ると足が足場の上面に来て着地する。
  if (!p.climbing && p.jumpBuffer > 0 && !p.onGround) {
    const vc = vineColumnAt(w, p);
    if (vc >= 0) {
      p.climbing = true;
      p.climbX = vc * TILE + TILE / 2;
      p.jumpBuffer = 0;
      p.vx = 0;
      p.vy = 0;
    }
  }
  if (p.climbing) {
    if (p.jumpBuffer > 0) {
      // ツタから飛び降りる (小さいホップ)
      p.climbing = false;
      p.jumpBuffer = 0;
      p.vy = JUMP_ROWS[0].v0;
      p.jumpHeld = true;
      p.prevJump = true;
    } else if (inp.left || inp.right) {
      p.climbing = false;
    } else {
      const vc = vineColumnAt(w, p);
      if (vc < 0) {
        // ツタから外れた (上端・下端に到達)。重力に任せる。
        p.climbing = false;
      } else {
        p.climbX = vc * TILE + TILE / 2;
        p.vx = 0;
        p.x = p.climbX - p.w / 2;
        // 本家 SMB1 のツタ登り速度 (SMBDIS Climb_Y_SpeedData / Climb_Y_MForceData):
        // 上 -0.875 px/f、下 +0.996 px/f (×120 換算で -105 / +120 px/s)。
        p.vy = inp.jump ? -105 : inp.down ? 120 : 0;
      }
    }
  }

  // ジャンプ (本家通り、離陸時の横速度で 5 段階の初速・重力が決まる)。
  // しゃがみ中はジャンプできない (本家通り)。
  if (p.jumpBuffer > 0 && !p.climbing && !p.crouching && (p.onGround || p.coyote > 0)) {
    const ax = Math.abs(p.vx);
    let row = 0;
    for (let i = 0; i < JUMP_SPEED_STEPS.length; i++) {
      if (ax >= JUMP_SPEED_STEPS[i]) row = i + 1;
    }
    p.jumpRow = row;
    p.jumpHeld = true;
    p.prevJump = true; // 離陸したフレームから「押している」とみなす (本家は今フレームと前フレームで判定)
    p.vy = JUMP_ROWS[row].v0;
    p.onGround = false;
    p.standLift = null; // リフトから跳んだ (196Z4)
    p.coyote = 0;
    p.jumpBuffer = 0;
    playSfx(w.muted, p.big ? "jumpBig" : "jump");
  } else if (swim && p.jumpBuffer > 0 && getSwimT() <= 0) {
    // 水中: 地面がなくてもジャンプボタンで一かき泳ぐ
    p.vy = SWIM_STROKE;
    p.jumpBuffer = 0;
    setSwimT(SWIM_STROKE_CD);
    playSfx(w.muted, "swim");
  }

  // ファイアボール発射 (ファイアマリオ時、Xキー / 🔥ボタン)
  if (getFq()) {
    setFq(false);
    if (p.fire && !p.dead && getFc() <= 0) {
      // 火の玉は1人2発まで (本家通り)。協力時はスロットごとに数える。
      const active = w.fireballs.filter((f) => f.active && f.owner === slot).length;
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
          owner: slot,
        });
        setFc(FIRE_COOLDOWN);
        playSfx(w.muted, "fire");
      }
    }
  }

  // 移動前の y を保存 (踏みつけ判定: 前フレームの足が敵の上端より上にあれば踏み)
  p.prevY = p.y;
  p.prevX = p.x;
  const vyBefore = p.vy;
  const wasGround = p.onGround;
  p.onGround = false;
  // 196Z4: リフトに乗っている間はリフトと一緒に動く (運ばれる)。
  let carried = false;
  if (p.standLift && wasGround) {
    const l = p.standLift;
    const over = p.x + p.w > l.x + 2 && p.x < l.x + l.w - 2;
    const onTop = Math.abs(p.y + p.h - l.y) <= 4;
    if (over && onTop) {
      p.x += l.dx;
      p.y += l.dy;
      carried = true;
    } else {
      p.standLift = null;
    }
  }
  moveX(w, p, dt);
  if (p.x < 0) p.x = 0;
  const maxX = w.level.width * TILE - p.w;
  if (p.x > maxX) p.x = maxX;
  const res = moveY(w, p, dt, w.lifts);
  // 重力 (本家通り、移動のあとに適用する。離陸フレームは初速のまま動くので
  // ジャンプが本家の高さになる)。ジャンプ中はボタン押下中だけ軽い重力で、
  // 離した瞬間に重い重力へ切り替わり、そのジャンプでは二度と軽くならない。
  // 下降中は常に重い重力。水中はゆっくり沈むだけ。
  // 協力プレイの P2 (ゲスト) は、ホスト側の inp.jump が 30Hz パケット＋遅延で
  // しか更新されないため、短いタップでは離陸直後に重い重力になってしまう
  // (B班診断 2026-11-26)。jumpQueued 受信時に 200ms のホールドオーバーを
  // 設け、その間はボタンが押されているものとみなす。プロトコル変更なし。
  const jumpHeldInput =
    slot === 2 ? inp.jump || performance.now() < w.jumpHoldUntil2 : inp.jump;
  let grav: number;
  if (swim) {
    grav = p.vy < 0 ? SWIM_GRAV_RISE : SWIM_GRAV_FALL;
  } else if (p.vy < 0 && p.jumpHeld && jumpHeldInput && p.prevJump) {
    grav = JUMP_ROWS[p.jumpRow].gRise;
  } else {
    if (p.vy < 0) p.jumpHeld = false;
    grav = JUMP_ROWS[p.jumpRow].gFall;
  }
  // ツタ登り中は重力なし (登り速度は climb ブロックが直接 vy に入れる)。
  if (p.climbing) grav = 0;
  p.vy = Math.min(p.vy + grav * dt, swim ? SWIM_MAX_FALL : MAX_FALL);
  if (p.vy >= 0) p.jumpHeld = false;
  p.prevJump = jumpHeldInput;
  if (res.landed) {
    p.onGround = true;
    p.standLift = res.lift; // 196Z4: リフト着地なら乗る。地面着地なら null。
    p.coyote = coyoteWin;
    p.jumpHeld = false;
    // ツタを登り切って地面・足場に着地したら登り終了。
    if (p.climbing) p.climbing = false;
    w.stompChain = 0;
    // 地面にいるときは、現在の横速度で行を決め直す。
    // 穴に落ちるときの重力も、そのときの速度の行になる (本家通り)。
    const ax = Math.abs(p.vx);
    let row = 0;
    for (let i = 0; i < JUMP_SPEED_STEPS.length; i++) {
      if (ax >= JUMP_SPEED_STEPS[i]) row = i + 1;
    }
    p.jumpRow = row;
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
  } else if (wasGround) {
    // 地面から離れた (穴に落ちた)。そのときの横速度で行を決め直す (本家通り)。
    // 落下中の重力はこの行になる。
    const ax = Math.abs(p.vx);
    let row = 0;
    for (let i = 0; i < JUMP_SPEED_STEPS.length; i++) {
      if (ax >= JUMP_SPEED_STEPS[i]) row = i + 1;
    }
    p.jumpRow = row;
  }
  // 196Z4: リフトと一緒に動いたフレームは着地扱い (下がるリフトに吸着する)。
  if (carried && !res.landed && p.standLift) {
    p.onGround = true;
    p.coyote = coyoteWin;
    p.vy = 0;
  }
  if (res.bump) activateBlock(w, res.bump.tx, res.bump.ty, p, slot);
  // スプリング (hard2): バネの上に着地すると大きく跳ねる (初速 -880)。
  // ジャンプボタンを押していればさらに高く (-960)。着地のたびに発動する。
  if (res.landed) {
    const springTx = Math.floor((p.x + p.w / 2) / TILE);
    const springTy = Math.floor((p.y + p.h) / TILE);
    if (tileAt(w, springTx, springTy) === "J") {
      p.vy = inp.jump ? -960 : -880;
      p.onGround = false;
      p.coyote = 0;
      p.jumpHeld = false;
      playSfx(w.muted, "spring");
    }
  }
  // 音符ブロック (C ラウンド): 上に着地すると大きく跳ねる (下から叩いたときと同じ)。
  if (res.landed) {
    const noteTx = Math.floor((p.x + p.w / 2) / TILE);
    const noteTy = Math.floor((p.y + p.h) / TILE);
    if (tileAt(w, noteTx, noteTy) === "N") {
      p.vy = inp.jump ? -960 : -880;
      p.onGround = false;
      p.coyote = 0;
      p.jumpHeld = false;
      playSfx(w.muted, "note");
    }
  }
  if (p.onGround && Math.abs(p.vx) > 20) p.runPhase += dt * Math.abs(p.vx) * 0.06;
  // 最後に立っていた安全な地面を記録 (穴に落ちたときの復帰位置)。
  // 足元のタイルが実在の地面 (安全床 ty>=15 は除外) のときだけ記録する。
  // リフトの上は記録しない (リフトが動くと復帰位置が穴の上になるため)。
  if (p.onGround && !p.dead && p.bubbleT <= 0 && !p.standLift) {
    const belowTy = Math.floor((p.y + p.h) / TILE);
    const txc = Math.floor((p.x + p.w / 2) / TILE);
    if (belowTy < LEVEL_ROWS && isSolid(tileAt(w, txc, belowTy))) {
      p.safeX = p.x;
      p.safeY = p.y + p.h;
    }
  }
}

/** プレイヤー1人分の敵接触 (踏み・甲羅蹴り・ダメージ)。協力時は P1・P2 両方に呼ぶ。 */
function handlePlayerEnemyContact(w: World, pp: Player, slot: 1 | 2): void {
  if (pp.dead || pp.bubbleT > 0) return;
  // P2 はジャンプ保持ホールドオーバーも見る (重力判定と同一の扱い)。
  const jumpHeld =
    slot === 1 ? w.input.jump : w.input2.jump || performance.now() < w.jumpHoldUntil2;
  let stompedThisFrame = false;
  for (const e of w.enemies) {
    if (!e.alive) continue;
    if (!rectsOverlap(pp.x, pp.y, pp.w, pp.h, e.x, e.y, e.w, e.h)) continue;
    // スター無敵: 触れた敵はすべて倒す (パックンも)
    if (pp.star > 0) {
      e.alive = false;
      w.squashes.push({ x: e.x, y: e.y + e.h - 8, w: e.w, t: 0 });
      addScore(w, 100, e.x + e.w / 2, e.y, "+100");
      playSfx(w.muted, "stomp");
      continue;
    }
    // パックンフラワーは踏めない (本家通り、触れたらダメージ)
    if (e.kind === "piranha") {
      hurtPlayerSlot(w, pp, slot);
      if (pp.dead) return;
      continue;
    }
    // 踏みつけ判定: 落下中で、次のいずれかなら踏み。
    // (1) 前フレームの足が敵の上端+14pxより上 (高速落下のすり抜け防止)。
    // (2) 今フレームに落下して、足が敵の縦範囲を横切った。従来は moveY で地面まで
    //     落ちてから判定していたため、着地と同時に敵に触れると足が地面と同じ高さに
    //     なり「横から当たった」と誤判定されていた (SMB3 のクリボー踏みで死ぬバグと同じ原因)。
    //     落下していない (地上で横から当たった) 場合は pp.y == pp.prevY なので (2) は
    //     成立しない。甲羅 (背 20px) も (2) でカバーされる。
    // (3) 今の足が敵の上半分にある。
    const sweptStomp = pp.y > pp.prevY && pp.prevY + pp.h <= e.y + e.h;
    const stomp =
      pp.vy > 0 &&
      (pp.prevY + pp.h <= e.y + 14 || sweptStomp || pp.y + pp.h - e.y < e.h * 0.5);
    // 連鎖踏み: トゲゾー・ゲッソーは踏めないので対象外 (パックンは上の分岐で処理済み)
    const chainStomp =
      stompedThisFrame && e.kind !== "spiny" && e.kind !== "blooper";
    if (stomp || chainStomp) {
      const kindBefore = e.kind;
      const shellBefore = e.shell;
      stompEnemy(w, e, pp, jumpHeld, slot);
      stompedThisFrame = true;
      if (!e.alive || e.shell !== shellBefore || e.kind !== kindBefore) {
        pushCoopEvent(w, { kind: "stomp", x: e.x, y: e.y, by: slot });
      }
    } else if (e.shell && !e.shellMoving) {
      e.shellMoving = true;
      e.vx = (pp.x + pp.w / 2 < e.x + e.w / 2 ? 1 : -1) * 600;
      playSfx(w.muted, "kick");
    } else {
      hurtPlayerSlot(w, pp, slot);
    }
    if (pp.dead) return;
  }

}

/** プレイヤー1人分のキノコ取得。移動は update() 側のループが1回だけ行う。 */
function handleMushroomPickup(w: World, pp: Player, slot: 1 | 2): void {
  if (pp.dead || pp.bubbleT > 0) return;
  for (const m of w.mushrooms) {
    if (!m.active || m.rising > 0) continue;
    if (rectsOverlap(pp.x, pp.y, pp.w, pp.h, m.x, m.y, m.w, m.h)) {
      m.active = false;
      if (m.kind === "oneup") {
        // 1UP キノコ: 残機 +1 (本家通り)
        w.lives += 1;
        w.texts.push({ x: pp.x + pp.w / 2, y: pp.y - 20, text: "1UP!", life: 1.4, color: "#7CFC00" });
        playSfx(w.muted, "oneup");
        pushCoopEvent(w, { kind: "1up", x: pp.x, y: pp.y, by: slot });
        continue;
      }
      addScore(w, 1000, m.x, m.y, "+1000");
      pushCoopEvent(w, { kind: "power", x: m.x, y: m.y, by: slot });
      if (m.kind === "star") {
        // 本家にスター取得の効果音はない。スター BGM が即始まるのが合図
        // (syncBgm が star フラグでテーマを切り替える)。196U で除去。
        pp.star = STAR_TIME;
        // C ラウンド: 取得時の画面フラッシュ (0.35 秒)
        w.starGetT = 0.35;
        w.texts.push({
          x: pp.x + pp.w / 2,
          y: pp.y - 20,
          text: "スター！無敵！",
          life: 1.2,
          color: "#ffd94a",
        });
      } else if (m.kind === "fire") {
        playSfx(w.muted, "power");
        if (!pp.big) {
          pp.big = true;
          // しゃがみ中はしゃがみ高さ (32) のまま大きくなる
          if (pp.crouching) {
            pp.y -= CROUCH_H - SMALL_H;
            pp.h = CROUCH_H;
          } else {
            pp.y -= BIG_H - SMALL_H;
            pp.h = BIG_H;
          }
        }
        pp.fire = true;
        w.texts.push({
          x: pp.x + pp.w / 2,
          y: pp.y - 20,
          text: "ファイアマリオ！",
          life: 1.2,
          color: "#ff7b1c",
        });
      } else {
        playSfx(w.muted, "power");
        if (!pp.big) {
          pp.big = true;
          // しゃがみ中はしゃがみ高さ (32) のまま大きくなる
          if (pp.crouching) {
            pp.y -= CROUCH_H - SMALL_H;
            pp.h = CROUCH_H;
          } else {
            pp.y -= BIG_H - SMALL_H;
            pp.h = BIG_H;
          }
        }
      }
      for (let i = 0; i < 10; i++) {
        w.particles.push({
          x: pp.x + pp.w / 2,
          y: pp.y + pp.h / 2,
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
}

// ---- メイン更新 ----

function update(
  w: World,
  dt: number,
  onClear: (info: { heightBonus: number; timeBonus: number }) => void,
  onDeath: () => void,
  onWarp: (stageIdx: number) => void,
  onCoinRoom: () => void,
  onBonusExit: () => void,
) {
  w.time += dt;
  w.stageT += dt;
  if (w.starGetT > 0) w.starGetT -= dt; // スター取得時の画面フラッシュ
  if (w.respawnSafeT > 0) w.respawnSafeT -= dt;
  updateFx(w, dt);
  const p = w.player;

  // 死亡アニメ
  if (w.coop) {
    // 協力: シャボン玉を進める (片方がシャボン玉でももう片方は遊び続けられる)。
    tickCoopBubble(w, p, w.player2, dt);
    if (w.player2) tickCoopBubble(w, w.player2, p, dt);
    const p2d = w.player2;
    if (p.dead && p2d && p2d.dead) {
      // 両方同時に死んだ: 2人分の死亡アニメを進め、2.4秒後に onDeath (共有残機 -1)。
      for (const pp of [p, p2d]) {
        pp.deadT += dt;
        pp.vy = Math.min(pp.vy + GRAV_ITEM * dt, MAX_FALL);
        pp.y += pp.vy * dt;
      }
      if (p.deadT > 2.4 && !w.deathReported) {
        w.deathReported = true;
        onDeath();
      }
      return;
    }
    // 片方だけ死んでいる場合 (通常は dieSlot がシャボン玉にするので起きない):
    // そのプレイヤーのアニメだけ進め、もう片方は下で通常更新する (return しない)。
    if (p.dead) {
      p.deadT += dt;
      p.vy = Math.min(p.vy + GRAV_ITEM * dt, MAX_FALL);
      p.y += p.vy * dt;
    } else if (p2d && p2d.dead) {
      p2d.deadT += dt;
      p2d.vy = Math.min(p2d.vy + GRAV_ITEM * dt, MAX_FALL);
      p2d.y += p2d.vy * dt;
    }
  } else if (p.dead) {
    p.deadT += dt;
    p.vy = Math.min(p.vy + GRAV_ITEM * dt, MAX_FALL);
    p.y += p.vy * dt;
    if (p.deadT > 2.4 && !w.deathReported) {
      w.deathReported = true;
      onDeath();
    }
    return;
  }

  // クリア演出
  if (w.clearing) {
    w.clearT += dt;
    const groundY = GROUND_ROW * TILE;
    // 花火 (タイマーの 1 の位が 1・3・6 のとき。本家通り各 +500)
    if (w.fireworkLeft > 0) {
      w.fireworkT -= dt;
      if (w.fireworkT <= 0) {
        w.fireworkT = 0.45;
        w.fireworkLeft -= 1;
        const fx = w.flagPx + 4 * TILE + (Math.random() - 0.5) * 260;
        const fy = 60 + Math.random() * 120;
        w.fireworks.push({ x: fx, y: fy, t: 0 });
        addScore(w, 500, fx, fy, "+500");
        playSfx(w.muted, "pop");
      }
    }
    for (const fw of w.fireworks) fw.t += dt;
    w.fireworks = w.fireworks.filter((fw) => fw.t < 0.9);
    if (w.clearPhase === 0) {
      p.y = Math.min(p.y + 150 * dt, groundY - p.h);
      const p2c = w.player2;
      if (w.coop && p2c && w.coopFlag.p2) {
        p2c.y = Math.min(p2c.y + 150 * dt, groundY - p2c.h);
      }
      w.flagDrop = Math.min(w.flagDrop + 150 * dt, groundY - 3 * TILE);
      if (p.y + p.h >= groundY - 0.5) {
        p.y = groundY - p.h;
        w.clearPhase = 1;
        w.clearT = 0;
        // 本家通り、旗から降りて城へ歩き始めるタイミングでクリアのファンファーレが鳴る
        playSfx(w.muted, "clear");
      }
    } else if (!w.thankYou) {
      // 城へ歩く。扉に着いたら中に入って THANK YOU MARIO!
      p.x += 90 * dt;
      p.runPhase += dt * 10;
      const p2c = w.player2;
      if (w.coop && p2c && !p2c.dead && p2c.bubbleT <= 0) {
        p2c.x += 90 * dt;
        p2c.runPhase += dt * 10;
      }
      const doorX = w.flagPx + 4 * TILE + 48;
      if (p.x + p.w / 2 >= doorX) {
        w.thankYou = true;
        w.clearT = 0;
      }
    } else if (w.clearT > 1.4) {
      onClear(finishClear(w));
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
    const p2b = w.player2;
    if (w.coop && p2b && !p2b.dead && p2b.bubbleT <= 0) {
      p2b.vy = 0;
      p2b.x = Math.min(targetX, p2b.x + 400 * dt);
      p2b.runPhase += dt * 10;
    }
    if (w.boss && w.boss.falling) {
      const b = w.boss;
      b.vy = Math.min(b.vy + GRAV_ITEM * dt, MAX_FALL);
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
    // N4: 土管に沈んでいく (1 秒で 60px。描画側で土管の上端より下を隠す)
    p.y += 60 * dt;
    updateFx(w, dt);
    if (w.warping.t > 1.0) {
      const to = w.warping.toWorld;
      w.warping = null;
      // 0-1 へは stageIndexById (既存34面のみ) では引けないため、統合リストで引く。
      // 既存面 (1-1〜8-4) の index は両方で同じ。
      onWarp(allStageIndexById(`${to}-1`));
    }
    return;
  }

  // コイン部屋に入る途中 (土管に沈む)
  if (w.coinRoom) {
    w.coinRoom.t += dt;
    // N4: 土管に沈んでいく
    p.y += 60 * dt;
    updateFx(w, dt);
    if (w.coinRoom.t > 1.0) {
      w.coinRoom = null;
      onCoinRoom();
    }
    return;
  }

  // コイン部屋の出口の土管から元のステージへ戻る途中
  if (w.bonusExit) {
    w.bonusExit.t += dt;
    // N4: 土管に沈んでいく
    p.y += 60 * dt;
    updateFx(w, dt);
    if (w.bonusExit.t > 1.0) {
      w.bonusExit = null;
      onBonusExit();
    }
    return;
  }

  // N5: ステージ開始バナー (1.6 秒) の表示中は入力・移動を止める。
  // タイマー・敵・プレイヤー全て止まる (バナーが消えてから動き出す)。
  if (w.stageT < 1.6) return;

  // 196Z4: リフトを進める (プレイヤー物理の前に動かし、運搬量 dx/dy を決める)。
  updateLifts(w, dt);

  // タイマー (本家通り、タイマー表示の 1 秒 = 0.4 実秒で進む)
  w.timeLeft -= dt * TIMER_RATE;
  // ポドブー: 城ステージで溶岩から定期的に飛び出す
  if (
    w.level.spec.theme === "castle" &&
    (!p.dead || (w.player2 && !w.player2.dead)) &&
    !w.clearing &&
    !w.bossClear
  ) {
    w.podobooT -= dt;
    if (w.podobooT <= 0) {
      w.podobooT = 2.0 + Math.random() * 1.5;
      spawnPodoboo(w);
    }
  }
  // キラー砲台 (hard2): 砲台が画面内にある間、2.2〜3.0 秒ごとにキラーを左へ発射する。
  // 画面内のキラーは 6 体まで (弾幕になりすぎないよう)。
  if ((!p.dead || (w.player2 && !w.player2.dead)) && !w.clearing && !w.bossClear) {
    const cannons = w.level.spec.cannons ?? [];
    for (let ci = 0; ci < cannons.length; ci++) {
      const c = cannons[ci];
      const cx = c.x * TILE;
      if (cx < w.cameraX - 64 || cx > w.cameraX + VIEW_W + 64) continue;
      w.cannonT[ci] -= dt;
      if (w.cannonT[ci] <= 0) {
        w.cannonT[ci] = 2.2 + Math.random() * 0.8;
        const actives = w.enemies.filter((e) => e.alive && e.kind === "bullet").length;
        if (actives < 6) {
          w.enemies.push({
            kind: "bullet",
            x: cx - 30,
            y: (GROUND_ROW - c.h) * TILE + 3,
            vx: -150,
            vy: 0,
            w: 30,
            h: 26,
            alive: true,
            onGround: false,
            active: true,
            shell: false,
            shellMoving: false,
            t: 0,
            baseY: 0,
            state: 0,
            t2: 0,
          });
          playSfx(w.muted, "pop");
        }
      }
    }
  }
  if (w.timeLeft <= 0) {
    w.timeLeft = 0;
    dieSlot(w, p, 1, true);
    return;
  }

  // プレイヤー物理 (P1・P2共通。updatePlayer に抽出済み)
  updatePlayer(w, p, w.input, 1, dt);
  const p2 = w.player2;
  if (w.coop && p2) updatePlayer(w, p2, w.input2, 2, dt);
  // プレイヤー同士の当たり判定 (協力プレイ専用)
  if (w.coop && p2) resolvePlayerCollision(w);
  // ワープ土管などの判定で使う P1 の入力 (updatePlayer に抽出する前の const inp)。
  const inp = w.input;
  // スイッチ・ゲート・チームブロックの光・通知の進行 (協力時のみ)。
  updateCoopGizmos(w, dt);

  // 敵の更新
  const spawned: Enemy[] = [];
  for (const e of w.enemies) {
    if (!e.alive) continue;
    // 敵の狙い先: 最も近い生きているプレイヤー (ソロは常に P1)。
    const tp = nearestPlayerTo(w, e.x, e.y);
    // 本家通り、画面に入るまで敵は動かない。画面外で歩き続けると亀がクリボーに
    // 追いついて密集し、復活地点に集まってリスキルになるのを防ぐ。
    if (!e.active) {
      // 復活直後の安全時間中は敵をアクティブ化しない (亀が歩いてきてリスキルになるのを防ぐ)
      if (w.respawnSafeT > 0) continue;
      if (e.x < w.cameraX + VIEW_W + 48) e.active = true;
      else continue;
    }
    e.t += dt;
    if (e.t2 > 0) e.t2 -= dt;
    if (e.kind === "flyer") {
      // パタパタ: 羽ばたきながら波状に飛ぶ
      e.x += e.vx * dt;
      e.y = e.baseY - e.h / 2 + Math.sin(e.t * 2.4) * 36;
      if (e.x < w.cameraX - 120 || e.x > w.level.width * TILE) e.alive = false;
      continue;
    }
    if (e.kind === "lakitu") {
      // ジュゲム: 雲に乗ってプレイヤーの上を漂い、トゲゾーの卵を落とす
      const targetX = tp.x + Math.sin(e.t * 0.7) * 120;
      e.x += Math.max(-60, Math.min(60, targetX - e.x)) * dt * 2;
      e.y = e.baseY - e.h / 2 + Math.sin(e.t * 1.8) * 8;
      if (e.t2 <= 0) {
        // 本家通り、ジュゲムは約 2.1 秒ごとに卵を投げる (FrenzyEnemyTimer $80 = 128F)。
        e.t2 = 2.1 + Math.random() * 0.3;
        // トゲゾーの卵を落とす (画面に 3 個まで)
        const eggs = w.enemies.filter((o) => o.alive && o.kind === "spiny" && o.state === 1).length;
        if (eggs < 3 && e.x > w.cameraX - 40 && e.x < w.cameraX + VIEW_W + 40) {
          // 本家 SMB1 の意図された仕様: 卵はマリオのいる方向へ弧を描いて飛ぶ。
          // CreateSpiny は横速度を計算するが、jsr SmallBBox が A を壊すバグで
          // 出荷版は真下に落ちる。本ゲームでは意図された挙動を再現する
          // (落下時間でマリオの位置に届く横速度 + 少しのランダム)。
          const dx = tp.x + tp.w / 2 - (e.x + e.w / 2);
          const vxEgg =
            Math.max(-180, Math.min(180, dx * 1.8)) + (Math.random() - 0.5) * 40;
          spawned.push({
            kind: "spiny",
            x: e.x + e.w / 2 - 13,
            y: e.y + e.h,
            vx: vxEgg,
            vy: -140,
            w: 26,
            h: 26,
            alive: true,
            onGround: false,
            active: true, // ジュゲムの目の前で生まれるので即アクティブ
            shell: false,
            shellMoving: false,
            t: 0,
            baseY: 0,
            state: 1, // 卵
            t2: 0,
          });
        }
      }
      continue;
    }
    if (e.kind === "piranha") {
      // 土管から出たり入ったりする (出ている 2.2 秒 / 隠れている 2.3 秒)。
      // 本家通り、プレイヤーが土管の近く (中心から 56px ≒ 1.75 タイル以内) にいると
      // 出てこない。従来は「土管の上に立っている間」だけ隠れていたため、土管を
      // 飛び越えようとした瞬間に出てきて当たることがあった。
      const cycle = e.t % 4.5;
      const nearPipe = Math.abs(tp.x + tp.w / 2 - (e.x + e.w / 2)) < 56;
      const out = cycle < 2.2 && !nearPipe;
      const targetY = e.baseY - e.h + (out ? 0 : 34);
      e.y += (targetY - e.y) * Math.min(1, dt * 10);
      continue;
    }
    if (e.kind === "cheep") {
      // プクプク: 左へ泳ぎながら上下にゆらゆら
      e.x += e.vx * dt;
      e.y = e.baseY - e.h / 2 + Math.sin(e.t * 2.2) * 26;
      if (e.x < w.cameraX - 120) e.alive = false;
      continue;
    }
    if (e.kind === "flycheep") {
      // 空飛ぶプクプク (hard2): 地上ステージの空を左へ飛びながら上下にゆらゆら。
      // プクプクと同じ動き。画面外に出たら消える。
      e.x += e.vx * dt;
      e.y = e.baseY - e.h / 2 + Math.sin(e.t * 2.2) * 26;
      if (e.x < w.cameraX - 120) e.alive = false;
      continue;
    }
    if (e.kind === "jumpcheep") {
      // 穴から飛び出すプクプク (本家 2-3/7-3): 穴の底に隠れ、プレイヤーが 14 タイル
      // 以内に来たら放物線で跳ぶ。横移動は小さく (最大 31px)、穴の上に留まる。
      // 穴の底に戻ったらクールダウンしてまた跳ぶ。踏める・火の玉が効く (プクプクと同じ)。
      const dxp = tp.x + tp.w / 2 - (e.x + e.w / 2);
      if (e.state === 0) {
        if (Math.abs(dxp) < 14 * TILE && e.t2 <= 0) {
          e.state = 1;
          // vy -820: 頂点は穴の底から約 107px 上 (地面の約 3 タイル上。ジャンプ中のマリオに届く)
          e.vy = -820;
          e.vx = Math.max(-60, Math.min(60, dxp * 0.5));
        }
      } else {
        e.vy = Math.min(e.vy + GRAV_ITEM * dt, MAX_FALL);
        e.x += e.vx * dt;
        e.y += e.vy * dt;
        if (e.vy > 0 && e.y >= e.baseY - e.h / 2) {
          e.state = 0;
          e.t2 = 1.2 + Math.random() * 0.8;
          e.y = e.baseY - e.h / 2;
          e.vy = 0;
          e.vx = 0;
        }
      }
      continue;
    }
    if (e.kind === "bullet") {
      // キラー (hard2): 砲台から左へまっすぐ飛ぶ。重力なし・壁もすり抜ける。
      // 画面外 (左) に出たら消える。
      e.x += e.vx * dt;
      if (e.x < w.cameraX - 120) e.alive = false;
      continue;
    }
    if (e.kind === "blooper") {
      // ゲッソー: プレイヤーに寄ってきて、0.5 秒ごとに勢いよく泳ぐ
      const dir = tp.x + tp.w / 2 < e.x + e.w / 2 ? -1 : 1;
      e.vx += dir * 24 * dt;
      e.vx = Math.max(-46, Math.min(46, e.vx));
      const phase = e.t % 1.4;
      e.vy = phase < 0.35 ? -110 : 55;
      e.x += e.vx * dt;
      e.y += e.vy * dt;
      // y は正味下向きに漂うため、画面下に沈んだら消す (歩行型と同じ境界)
      if (e.x < w.cameraX - 120 || e.x > w.level.width * TILE || e.y > LEVEL_ROWS * TILE + 80) e.alive = false;
      continue;
    }
    if (e.kind === "hammer") {
      // ハンマーブロス: その場でジャンプしながら、プレイヤーへハンマーを投げる
      e.vy = Math.min(e.vy + GRAV_ITEM * dt, MAX_FALL);
      e.onGround = false;
      const r = moveY(w, e, dt);
      if (r.landed) e.onGround = true;
      if (e.onGround && Math.random() < dt * 0.5) {
        e.vy = -360;
        e.onGround = false;
      }
      if (e.t2 <= 0) {
        e.t2 = 1.6 + Math.random() * 0.8;
        const dir = tp.x + tp.w / 2 < e.x + e.w / 2 ? -1 : 1;
        w.bossShots.push({
          x: e.x + e.w / 2,
          y: e.y + 4,
          vx: dir * (140 + Math.random() * 60),
          vy: -360,
          kind: "hammer",
          active: true,
          t: 0,
        });
      }
      killInLava(w, e);
      continue;
    }
    // ポドブー: 溶岩から飛び出し、放物線を描いて溶岩に戻る (壁や床とは衝突しない)
    if (e.kind === "podoboo") {
      e.vy = Math.min(e.vy + GRAV_ITEM * dt, MAX_FALL);
      e.y += e.vy * dt;
      if (e.vy > 0 && e.y + e.h >= GROUND_ROW * TILE + 4) e.alive = false;
      continue;
    }
    // 歩行型 (クリボー・ノコノコ・メット・トゲゾー・甲羅・卵)
    if (e.kind === "spiny" && e.state === 1) {
      // トゲゾーの卵: マリオの方向へ弧を描いて落ち、着地でかえる。
      // 壁やブロックに当たると跳ね返る (意図された仕様)。
      e.vy = Math.min(e.vy + GRAV_ITEM * dt, MAX_FALL);
      const hitWall = moveX(w, e, dt);
      if (hitWall) e.vx = -e.vx;
      const r = moveY(w, e, dt);
      if (r.landed) {
        e.state = 0;
        e.vx = tp.x + tp.w / 2 < e.x + e.w / 2 ? 60 : -60;
      }
      killInLava(w, e);
      if (e.y > LEVEL_ROWS * TILE + 80) e.alive = false;
      continue;
    }
    e.vy = Math.min(e.vy + GRAV_ITEM * dt, MAX_FALL);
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
    killInLava(w, e);
    if (e.y > LEVEL_ROWS * TILE + 80) e.alive = false;
  }
  if (spawned.length > 0) w.enemies.push(...spawned);

  // 敵同士の衝突: 歩行型の敵はぶつかると反転する (本家通り)。甲羅・飛行・水中・土管型は対象外。
  const walkers = w.enemies.filter(
    (e) =>
      e.alive &&
      !e.shell &&
      (e.kind === "goomba" ||
        e.kind === "turtle" ||
        e.kind === "buzzy" ||
        e.kind === "spiny" ||
        e.kind === "hammer"),
  );
  for (let i = 0; i < walkers.length; i++) {
    for (let j = i + 1; j < walkers.length; j++) {
      const a = walkers[i];
      const b = walkers[j];
      if (!rectsOverlap(a.x, a.y, a.w, a.h, b.x, b.y, b.w, b.h)) continue;
      // 重なりを半分ずつ解消してから反転 (くっつき防止)
      const overlapX =
        Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      if (overlapX > 0) {
        const push = overlapX / 2 + 0.5;
        if (a.x < b.x) {
          a.x -= push;
          b.x += push;
        } else {
          a.x += push;
          b.x -= push;
        }
      }
      a.vx = -a.vx;
      b.vx = -b.vx;
    }
  }

  // 滑る甲羅が敵を倒す (連続キルで得点アップ。本家通り)
  for (const s of w.enemies) {
    if (!s.alive || !s.shell || !s.shellMoving) continue;
    for (const e of w.enemies) {
      if (!e.alive || e === s || e.shell || e.kind === "podoboo") continue;
      if (rectsOverlap(s.x, s.y, s.w, s.h, e.x, e.y, e.w, e.h)) {
        e.alive = false;
        w.squashes.push({ x: e.x, y: e.y + e.h - 8, w: e.w, t: 0 });
        w.shellChain = Math.min(w.shellChain + 1, 11);
        comboScore(w, w.shellChain - 1, e.x + e.w / 2, e.y);
        playSfx(w.muted, "stomp");
      }
    }
  }
  w.enemies = w.enemies.filter((e) => e.alive);

  // クッパの更新
  updateBoss(w, dt);

  // ファイアバーの更新 (回転 + プレイヤーとの当たり判定)
  updateFirebars(w, dt);

  // プレイヤーと敵の接触 (P1・P2 両方。片方が死んでももう片方は続く)
  handlePlayerEnemyContact(w, p, 1);
  if (w.coop && w.player2) handlePlayerEnemyContact(w, w.player2, 2);
  if (p.dead) return;
  // キノコ
  for (const m of w.mushrooms) {
    if (!m.active) continue;
    if (m.rising > 0) {
      m.rising -= dt;
      m.y -= 44 * dt;
      continue;
    }
    // ファイアフラワーは出現位置で静止する (本家通り)。重力も移動もしない。
    if (m.kind !== "fire") {
      m.vy = Math.min(m.vy + GRAV_ITEM * dt, MAX_FALL);
      m.onGround = false;
      const hitWall = moveX(w, m, dt);
      if (hitWall) m.vx = -m.vx;
      const r = moveY(w, m, dt);
      if (r.landed) {
        m.onGround = true;
        // 面白み: キノコは着地すると小さく跳ねる (本家は滑るだけだが、跳ねる方が楽しい)
        m.vy = -330;
      }
      if (m.onGround) {
        const aheadX = m.vx > 0 ? m.x + m.w + 2 : m.x - 2;
        const belowTy = Math.floor((m.y + m.h + 4) / TILE);
        if (!isSolid(tileAt(w, Math.floor(aheadX / TILE), belowTy))) m.vx = -m.vx;
      }
      if (m.y > LEVEL_ROWS * TILE + 80) m.active = false;
    }

  }
  w.mushrooms = w.mushrooms.filter((m) => m.active);

  // キノコ取得 (P1・P2 両方)
  handleMushroomPickup(w, p, 1);
  if (w.coop && w.player2) handleMushroomPickup(w, w.player2, 2);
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
      // N10: バウンド回数の制限を撤廃 (本家通り、壁・画面外まで跳ね続ける)。
      // 画面外 (左右) に出たら消える。
    }
    if (f.x < w.cameraX - 64 || f.x > w.cameraX + VIEW_W + 64) f.active = false;
    if (r.bump) f.active = false;
    if (f.y > LEVEL_ROWS * TILE + 40) f.active = false;
    if (!f.active) continue;
    for (const e of w.enemies) {
      if (!e.alive) continue;
      if (rectsOverlap(f.x, f.y, f.w, f.h, e.x, e.y, e.w, e.h)) {
        f.active = false;
        if (e.shell || e.kind === "buzzy" || e.kind === "podoboo") {
          // 本家通り、火の玉は甲羅とメットとポドブーには効かない (弾かれて消える)
          playSfx(w.muted, "tink");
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
    for (const pp of alivePlayers(w)) {
      if (!rectsOverlap(pp.x, pp.y, pp.w, pp.h, s.x, s.y, 12, 12)) continue;
      s.active = false;
      if (pp.star > 0) addScore(w, 100, s.x, s.y, "+100");
      else hurtPlayerSlot(w, pp, pp === w.player ? 1 : 2);
      break;
    }
  }
  w.bossShots = w.bossShots.filter((s) => s.active);

  // コイン (どちらかが取っても共有のコイン数になる)
  for (const c of w.coins) {
    if (c.taken) continue;
    const taker = alivePlayers(w).find((pp) =>
      rectsOverlap(pp.x, pp.y, pp.w, pp.h, c.x - 10, c.y - 10, 20, 20),
    );
    if (taker) {
      c.taken = true;
      collectCoin(w, c.x, c.y, taker === w.player ? 1 : 2);
    }
  }

  // ゴール (城ステージは旗ではなく斧/クッパ撃破がクリア条件。
  // コイン部屋には旗がないので、ゴール判定はしない)
  if (!w.clearing && !w.level.spec.boss && w.level.spec.exitPipeX == null) {
    if (w.coop) {
      const f = w.coopFlag;
      const p2f = w.player2;
      if (!f.p1 && p.x + p.w >= w.flagPx + 10) {
        f.p1 = true;
        if (!f.started) f.touchY = p.y;
      }
      if (p2f && !f.p2 && p2f.x + p2f.w >= w.flagPx + 10) {
        f.p2 = true;
        if (!f.started) f.touchY = p2f.y;
      }
      if ((f.p1 || f.p2) && !f.started) {
        f.started = true;
        f.tLeft = COOP_FLAG_WAIT_SECONDS;
        coopSetNotice(w, "旗に到着！相方を待っています（10秒）", COOP_FLAG_WAIT_SECONDS);
        playSfx(w.muted, "flag");
      }
      if (f.started) {
        // 先に着いた方は旗の位置で待つ (それ以上進ませない)。
        if (f.p1 && !f.p2) p.x = Math.min(p.x, w.flagPx + 14 - p.w - 2);
        if (f.p2 && !f.p1 && p2f) p2f.x = Math.min(p2f.x, w.flagPx + 14 - p2f.w - 2);
        f.tLeft -= dt;
        if (f.p1 && f.p2) {
          // 2人そろった: ボーナス最大 + 花火。
          startClear(w, { top: true, fireworks: 6 });
        } else if (f.tLeft <= 0) {
          // 時間切れ: ソロクリア (ボーナス減)。
          w.coopClearReduced = true;
          startClear(w, { reduced: true });
        }
      }
    } else if (p.x + p.w >= w.flagPx + 10) {
      startClear(w);
    }
  }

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

  // コイン部屋の土管 (1-1 の 4 本目の土管): 下を押しながら上に立つとコイン部屋へ
  if (!w.warping && !w.coinRoom && inp.down && p.onGround && w.level.spec.coinPipeX != null) {
    const px0 = w.level.spec.coinPipeX * TILE;
    const pipe = w.level.spec.pipes.find((pp) => pp.x === w.level.spec.coinPipeX);
    if (pipe) {
      const topY = (GROUND_ROW - pipe.h) * TILE;
      if (p.x + p.w > px0 && p.x < px0 + 2 * TILE && Math.abs(p.y + p.h - topY) < 10) {
        w.coinRoom = { t: 0 };
        playSfx(w.muted, "warp");
      }
    }
  }

  // コイン部屋の出口の土管: 下を押しながら上に立つと元のステージへ戻る
  if (!w.warping && !w.coinRoom && !w.bonusExit && inp.down && p.onGround && w.level.spec.exitPipeX != null && w.bonusReturn) {
    const px0 = w.level.spec.exitPipeX * TILE;
    const pipe = w.level.spec.pipes.find((pp) => pp.x === w.level.spec.exitPipeX);
    if (pipe) {
      const topY = (GROUND_ROW - pipe.h) * TILE;
      if (p.x + p.w > px0 && p.x < px0 + 2 * TILE && Math.abs(p.y + p.h - topY) < 10) {
        w.bonusExit = { t: 0 };
        playSfx(w.muted, "warp");
      }
    }
  }

  // チェックポイント (中間の旗を越えると、やられたときここから復活する)
  const cp = w.level.checkpointPx;
  const cpReach = Math.max(p.x + p.w, w.player2 && !w.player2.dead ? w.player2.x + w.player2.w : 0);
  if (cp != null && !w.checkpointHit && cpReach >= cp) {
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
    // 中間ポイントはパワーアップのファンファーレではない (まぎらわしいので専用のチャイム)
    playSfx(w.muted, "checkpoint");
  }

  // 溶岩に触れた (城ステージのみ。地上の穴は死なない仕様のまま)。
  // 橋から落ちても、城の穴に落ちても、足が溶岩の水面 (y=420) を越えたら即死。
  // クリア演出中・ボス撃破演出中は updatePlayer 相当が呼ばれないため、ここには来ない。
  if (inLava(w, p.x, p.y, p.w, p.h)) dieSlot(w, p, 1);

  // 穴に落ちた (足がレベル底 480 に達した = 画面下の安全床に着いた)。
  // 従来の y > LEVEL_ROWS*TILE+40 (520) は安全床 (ty>=15 は "#") に着いた
  // y=452 で止まるため到達不能で、穴に落ちると床の上でソフトロックしていた。
  if (p.y + p.h >= LEVEL_ROWS * TILE) pitRescue(w, p);
  const p2l = w.player2;
  if (w.coop && p2l) {
    if (inLava(w, p2l.x, p2l.y, p2l.w, p2l.h)) dieSlot(w, p2l, 2);
    if (p2l.y + p2l.h >= LEVEL_ROWS * TILE) pitRescue(w, p2l);
  }

  if (w.coop && w.player2) {
    // カメラ (協力時): 2人の中点を追う。ソロと違って後ろにも戻る。
    const midX = (p.x + p.w / 2 + w.player2.x + w.player2.w / 2) / 2;
    w.cameraX = Math.max(
      0,
      Math.min(midX - VIEW_W * 0.42, w.level.width * TILE - VIEW_W),
    );
    // 画面左端に置いていかれたプレイヤーはシャボン玉で復活 (死なない)。
    // 相方も死んでいる場合は通常の死亡へ。
    const pairs: [Player, 1 | 2, Player][] = [
      [p, 1, w.player2],
      [w.player2, 2, p],
    ];
    for (const [pp, slot, other] of pairs) {
      if (pp.dead || pp.bubbleT > 0) continue;
      if (pp.x + pp.w < w.cameraX - 8) {
        if (!other.dead && other.bubbleT <= 0) startCoopBubble(w, pp);
        else dieSlot(w, pp, slot);
      }
    }
  } else {
    // カメラ (本家通り、後ろには戻らない)
    const target = Math.max(
      w.cameraX,
      Math.min(p.x + p.w / 2 - VIEW_W * 0.42, w.level.width * TILE - VIEW_W),
    );
    // カメラは本家通りマリオにぴったり付いてくる (遅れて追いかけない)。
    // 後ろには戻らない。
    w.cameraX = target;
  }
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
/** ワールドごとの空の色 (昼テーマのみ。C ラウンド)。ないワールドはテーマ既定の空。 */
const WORLD_SKY: Record<number, [string, string, string]> = {
  2: ["#5aa8e0", "#9fd0ee", "#e8f4d8"], // W2: 砂漠の乾いた青空
  5: ["#6fb2e8", "#a8d4f2", "#e0f4fd"], // W5: 冷たい青空
  6: ["#e8975a", "#f0ac72", "#fde3bb"], // W6: 夕焼け
};

/** ワールドごとの背景装飾 (C ラウンド)。地上・夜テーマのみ。
 *  W1: 丘と茂み (従来通り) / W2: 砂丘とサボテン / W3: 大きな木 /
 *  W4: 雪山 / W5: 雪の丘 / W6: 夕焼けの雲と鳥 / W7: 竹林 / W8: オーロラ。
 *  画面内だけ描くので描画コストは丘と同程度。 */
function drawWorldDecor(
  ctx: CanvasRenderingContext2D,
  w: World,
  th: (typeof THEMES)["day"],
  worldNum: number,
  nowSec: number,
) {
  const groundY = GROUND_ROW * TILE;
  const cam = w.cameraX;
  if (worldNum === 2) {
    // 砂丘 (丸い砂山) + サボテン
    ctx.fillStyle = "#d9b06a";
    for (let hx = 0; hx < w.level.width; hx += 26) {
      const sx = hx * TILE - cam * 0.5;
      if (sx < -220 || sx > VIEW_W + 220) continue;
      const hh = 56 + (hx % 3) * 20;
      ctx.beginPath();
      ctx.ellipse(sx, groundY + 2, 110, hh, 0, Math.PI, 0);
      ctx.fill();
    }
    ctx.fillStyle = "#3f7d44";
    for (let cx = 20; cx < w.level.width; cx += 34) {
      const sx = cx * TILE - cam * 0.85;
      if (sx < -20 || sx > VIEW_W + 20) continue;
      const h = 34 + (cx % 3) * 10;
      ctx.fillRect(sx - 3, groundY - h, 6, h);
      ctx.fillRect(sx - 12, groundY - h + 12, 9, 4);
      ctx.fillRect(sx + 3, groundY - h + 18, 9, 4);
    }
    return;
  }
  if (worldNum === 3) {
    // 大きな木 (幹 + 丸い樹冠)
    for (let tx = 12; tx < w.level.width; tx += 30) {
      const sx = tx * TILE - cam * 0.5;
      if (sx < -80 || sx > VIEW_W + 80) continue;
      const h = 90 + (tx % 3) * 26;
      ctx.fillStyle = "#6b4a2f";
      ctx.fillRect(sx - 5, groundY - h, 10, h);
      ctx.fillStyle = "#2f7d3a";
      ctx.beginPath();
      ctx.arc(sx, groundY - h - 18, 34, 0, Math.PI * 2);
      ctx.arc(sx - 24, groundY - h - 4, 22, 0, Math.PI * 2);
      ctx.arc(sx + 24, groundY - h - 4, 22, 0, Math.PI * 2);
      ctx.fill();
    }
    return;
  }
  if (worldNum === 4) {
    // 雪山 (暗い三角 + 白い山頂)
    for (let mx = 0; mx < w.level.width; mx += 44) {
      const sx = mx * TILE - cam * 0.5;
      if (sx < -260 || sx > VIEW_W + 260) continue;
      const h = 150 + (mx % 3) * 50;
      ctx.fillStyle = "#5a6a7d";
      ctx.beginPath();
      ctx.moveTo(sx - 130, groundY);
      ctx.lineTo(sx, groundY - h);
      ctx.lineTo(sx + 130, groundY);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = "#f4f8ff";
      ctx.beginPath();
      ctx.moveTo(sx - 34, groundY - h + 52);
      ctx.lineTo(sx, groundY - h);
      ctx.lineTo(sx + 34, groundY - h + 52);
      ctx.lineTo(sx + 14, groundY - h + 44);
      ctx.lineTo(sx, groundY - h + 56);
      ctx.lineTo(sx - 14, groundY - h + 44);
      ctx.closePath();
      ctx.fill();
    }
    return;
  }
  if (worldNum === 5) {
    // 雪の丘 (白い丘)
    ctx.fillStyle = "#e8f2f8";
    for (let hx = 0; hx < w.level.width; hx += 26) {
      const sx = hx * TILE - cam * 0.5;
      if (sx < -220 || sx > VIEW_W + 220) continue;
      const hh = 64 + (hx % 3) * 22;
      ctx.beginPath();
      ctx.ellipse(sx, groundY + 2, 110, hh, 0, Math.PI, 0);
      ctx.fill();
    }
    return;
  }
  if (worldNum === 6) {
    // 夕焼けの空を飛ぶ鳥 (丘は従来通り)
    drawHills(ctx, w, th);
    ctx.strokeStyle = "rgba(60,30,20,0.8)";
    ctx.lineWidth = 2;
    for (let i = 0; i < 5; i++) {
      const bx = ((i * 260 + 120 + nowSec * 22) % (VIEW_W + 200)) - 100;
      const by = 60 + (i % 3) * 34;
      const flap = Math.sin(nowSec * 6 + i * 2) * 3;
      ctx.beginPath();
      ctx.moveTo(bx - 10, by + flap);
      ctx.quadraticCurveTo(bx - 4, by - 4, bx, by);
      ctx.quadraticCurveTo(bx + 4, by - 4, bx + 10, by + flap);
      ctx.stroke();
    }
    return;
  }
  if (worldNum === 7) {
    // 竹林 (細い竹 + 節)
    ctx.strokeStyle = "#2f7d3a";
    ctx.lineWidth = 5;
    for (let bx = 8; bx < w.level.width; bx += 18) {
      const sx = bx * TILE - cam * 0.6;
      if (sx < -20 || sx > VIEW_W + 20) continue;
      const h = 110 + (bx % 4) * 30;
      ctx.beginPath();
      ctx.moveTo(sx, groundY);
      ctx.lineTo(sx, groundY - h);
      ctx.stroke();
      ctx.strokeStyle = "#1f5c2a";
      ctx.lineWidth = 2;
      for (let y = groundY - 30; y > groundY - h; y -= 30) {
        ctx.beginPath();
        ctx.moveTo(sx - 4, y);
        ctx.lineTo(sx + 4, y);
        ctx.stroke();
      }
      ctx.strokeStyle = "#2f7d3a";
      ctx.lineWidth = 5;
    }
    return;
  }
  if (worldNum === 8) {
    // オーロラ (夜空のゆらぐ帯。丘は従来通り)
    drawHills(ctx, w, th);
    ctx.globalAlpha = 0.22;
    for (let b = 0; b < 2; b++) {
      ctx.fillStyle = b === 0 ? "#69f0ae" : "#40c4ff";
      ctx.beginPath();
      ctx.moveTo(0, 40 + b * 36);
      for (let x = 0; x <= VIEW_W; x += 24) {
        ctx.lineTo(x, 40 + b * 36 + Math.sin(x * 0.012 + nowSec * 0.7 + b * 2) * 16);
      }
      for (let x = VIEW_W; x >= 0; x -= 24) {
        ctx.lineTo(x, 66 + b * 36 + Math.sin(x * 0.012 + nowSec * 0.7 + b * 2) * 16);
      }
      ctx.closePath();
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    return;
  }
  drawHills(ctx, w, th);
}

function drawBackground(ctx: CanvasRenderingContext2D, w: World, nowSec: number) {
  const theme = w.level.spec.theme ?? "day";
  const th = THEMES[theme];
  const worldNum = parseInt(w.level.spec.id.split("-")[0], 10) || 1;
  // ワールドごとの空の色 (昼のみ)
  const skyCols = theme === "day" ? WORLD_SKY[worldNum] ?? th.sky : th.sky;
  const sky = ctx.createLinearGradient(0, 0, 0, VIEW_H);
  sky.addColorStop(0, skyCols[0]);
  sky.addColorStop(0.65, skyCols[1]);
  sky.addColorStop(1, skyCols[2]);
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, VIEW_W, VIEW_H);
  if (theme === "day") {
    if (worldNum === 6) {
      // W6: 夕焼けの低い大きな太陽
      ctx.fillStyle = "rgba(255,120,60,0.45)";
      ctx.beginPath();
      ctx.arc(VIEW_W - 120, 130, 62, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#ffb347";
      ctx.beginPath();
      ctx.arc(VIEW_W - 120, 130, 42, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.fillStyle = "rgba(255,243,160,0.4)";
      ctx.beginPath();
      ctx.arc(VIEW_W - 88, 60, 46, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#fff3a0";
      ctx.beginPath();
      ctx.arc(VIEW_W - 88, 60, 30, 0, Math.PI * 2);
      ctx.fill();
    }
    drawClouds(ctx, w, nowSec);
    drawWorldDecor(ctx, w, th, worldNum, nowSec);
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
    drawWorldDecor(ctx, w, th, worldNum, nowSec);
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
    case "Q": {
      // 複数コインブロック (hard2。青緑のはてなブロックに金のコイン)
      const pulse = Math.sin(nowSec * 3 + tx * 0.7) > 0.3;
      ctx.fillStyle = pulse ? "#2ec4b6" : "#1fa89a";
      ctx.fillRect(px, py, TILE, TILE);
      ctx.strokeStyle = "#0b6e63";
      ctx.lineWidth = 2;
      ctx.strokeRect(px + 1, py + 1, TILE - 2, TILE - 2);
      ctx.fillStyle = "#ffd23d";
      ctx.beginPath();
      ctx.arc(px + TILE / 2, py + TILE / 2, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#8a5a00";
      ctx.font = "bold 11px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("¢", px + TILE / 2, py + TILE / 2 + 1);
      break;
    }
    case "J": {
      // スプリング (hard2。赤い台 + 銀のコイル)。バネの上に着地すると跳ねる。
      ctx.fillStyle = "#c0392b";
      ctx.fillRect(px + 2, py + TILE - 10, TILE - 4, 8);
      ctx.fillRect(px + 2, py + 2, TILE - 4, 6);
      ctx.strokeStyle = "#d5d8dc";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(px + 8, py + TILE - 10);
      ctx.lineTo(px + 24, py + TILE - 16);
      ctx.lineTo(px + 8, py + TILE - 22);
      ctx.lineTo(px + 24, py + 8);
      ctx.stroke();
      ctx.fillStyle = "#e74c3c";
      ctx.fillRect(px + 2, py + 2, TILE - 4, 6);
      break;
    }
    case "N": {
      // 音符ブロック (C ラウンド。ピンクの台 + 音符 ♪)。乗る・叩くとはねる。
      const pulse = Math.sin(nowSec * 5 + tx * 0.7) > 0;
      ctx.fillStyle = pulse ? "#ff8fb0" : "#f06292";
      ctx.fillRect(px, py, TILE, TILE);
      ctx.strokeStyle = "#8a2a4a";
      ctx.lineWidth = 2;
      ctx.strokeRect(px + 1, py + 1, TILE - 2, TILE - 2);
      ctx.fillStyle = "#fff";
      ctx.font = "bold 20px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("♪", px + TILE / 2, py + TILE / 2 + 1);
      break;
    }
    case "K": {
      // キラー砲台 (hard2。黒い大砲の砲身)。2 タイル幅 × h タイル高の塊として見える。
      ctx.fillStyle = "#2c3e50";
      ctx.fillRect(px, py, TILE, TILE);
      ctx.fillStyle = "#3d566e";
      ctx.fillRect(px + 3, py + 3, TILE - 6, TILE - 6);
      ctx.fillStyle = "#1a252f";
      ctx.fillRect(px + 3, py + TILE / 2 - 2, TILE - 6, 4);
      ctx.strokeStyle = "#1a252f";
      ctx.lineWidth = 2;
      ctx.strokeRect(px + 1, py + 1, TILE - 2, TILE - 2);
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
    case "C": {
      // 雲の足場 (白くふわふわ。見た目だけ雲で、当たり判定は hard と同じ)
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(px + 8, py + 18, 8, 0, Math.PI * 2);
      ctx.arc(px + 16, py + 12, 10, 0, Math.PI * 2);
      ctx.arc(px + 24, py + 18, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#e8f0fe";
      ctx.fillRect(px + 2, py + 18, TILE - 4, 8);
      ctx.strokeStyle = "rgba(148,163,184,0.5)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(px + 2, py + 26);
      ctx.lineTo(px + TILE - 2, py + 26);
      ctx.stroke();
      break;
    }
    case "G": {
      // ゲート (協力プレイ。閉じている間のみ表示。開くとタイルが消える)
      ctx.fillStyle = "#5a6a86";
      ctx.fillRect(px, py, TILE, TILE);
      ctx.fillStyle = "#8d9bb5";
      ctx.fillRect(px + 4, py, 5, TILE);
      ctx.fillRect(px + 14, py, 5, TILE);
      ctx.fillRect(px + 24, py, 5, TILE);
      ctx.fillStyle = "#ffd23d";
      ctx.fillRect(px, py + 4, TILE, 3);
      ctx.strokeStyle = "#2c3e50";
      ctx.lineWidth = 2;
      ctx.strokeRect(px + 1, py + 1, TILE - 2, TILE - 2);
      break;
    }
    case "T": {
      // チームブロック (協力プレイ。2人で突くと壊れる。光っている間は
      // drawCoop が枠を重ねて描く)
      ctx.fillStyle = "#7e57c2";
      ctx.fillRect(px, py, TILE, TILE);
      ctx.strokeStyle = "#4a2a86";
      ctx.lineWidth = 2;
      ctx.strokeRect(px + 1, py + 1, TILE - 2, TILE - 2);
      ctx.fillStyle = "#fff";
      ctx.font = "bold 14px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("2P", px + TILE / 2, py + TILE / 2 + 1);
      break;
    }
    case "V": {
      // ツタ (登れる。固体ではない)
      ctx.strokeStyle = "#2e9e4f";
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(px + TILE / 2, py);
      ctx.lineTo(px + TILE / 2, py + TILE);
      ctx.stroke();
      ctx.fillStyle = "#43b581";
      ctx.beginPath();
      ctx.ellipse(px + 10, py + 10, 6, 4, -0.5, 0, Math.PI * 2);
      ctx.ellipse(px + 22, py + 22, 6, 4, 0.5, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    default:
      break;
  }
}

/** 協力プレイのオーバーレイ (スイッチのプレート・ゲートの残り時間・
 *  チームブロックの光・旗の待ちカウント・通知)。ソロでは何も描かない。 */
function drawCoop(ctx: CanvasRenderingContext2D, w: World, nowSec: number) {
  if (!w.coop) return;
  const cam = w.cameraX;
  for (const sw of w.coopSwitches) {
    const sx = sw.x * TILE - cam;
    const sy = sw.y * TILE;
    if (sx < -40 || sx > VIEW_W + 40) continue;
    ctx.fillStyle = sw.pressed ? "#ffd23d" : "#f8b800";
    ctx.fillRect(sx + 2, sy + TILE - 10, TILE - 4, 8);
    ctx.strokeStyle = "#8a5a00";
    ctx.lineWidth = 2;
    ctx.strokeRect(sx + 2, sy + TILE - 10, TILE - 4, 8);
    ctx.fillStyle = "#8a5a00";
    ctx.beginPath();
    ctx.moveTo(sx + 16, sy + 8);
    ctx.lineTo(sx + 24, sy + 18);
    ctx.lineTo(sx + 8, sy + 18);
    ctx.closePath();
    ctx.fill();
  }
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const g of w.coopGates) {
    if (!g.open) continue;
    ctx.fillStyle = "#fff";
    ctx.font = "bold 13px sans-serif";
    ctx.fillText(`${Math.ceil(g.remain)}秒`, g.x * TILE + (g.w * TILE) / 2 - cam, g.y * TILE - 12);
  }
  for (const tb of w.coopTeamBlocks) {
    if (!tb.lit) continue;
    const pulse = 0.5 + 0.5 * Math.sin(nowSec * 10);
    ctx.strokeStyle = `rgba(255,210,61,${0.5 + pulse * 0.5})`;
    ctx.lineWidth = 3;
    ctx.strokeRect(tb.x * TILE - cam + 1, tb.y * TILE + 1, TILE - 2, TILE - 2);
  }
  const f = w.coopFlag;
  if (f.started && !w.clearing) {
    ctx.fillStyle = "#fff";
    ctx.font = "bold 16px sans-serif";
    ctx.fillText(`相方を待っています… ${Math.ceil(Math.max(0, f.tLeft))}秒`, VIEW_W / 2, 24);
  }
  if (w.coopNotice) {
    ctx.fillStyle = "rgba(0,0,0,0.6)";
    ctx.fillRect(VIEW_W / 2 - 220, 44, 440, 28);
    ctx.fillStyle = "#ffe27a";
    ctx.font = "bold 14px sans-serif";
    ctx.fillText(w.coopNotice, VIEW_W / 2, 58);
  }
}

/** 動く足場 (リフト) を描く。木の板 + ボルト (196Z4)。 */
function drawLift(ctx: CanvasRenderingContext2D, x: number, y: number, w: number) {
  ctx.fillStyle = "#8d6e63";
  ctx.fillRect(x, y, w, 10);
  ctx.fillStyle = "#6d4c41";
  ctx.fillRect(x, y + 10, w, 6);
  ctx.fillStyle = "#4e342e";
  ctx.fillRect(x + 4, y + 3, 4, 4);
  ctx.fillRect(x + w - 8, y + 3, 4, 4);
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
        // 土管: 本家通り 2 タイル幅の太い土管。ハイライトは左端タイルのみ、
        // 影は右端タイルのみ、縁は土管 1 本につき 1 回だけ全幅で描く
        // (タイル毎に描くと継ぎ目ができて「細い土管が 2 本」に見えた)。
        const above = tileAt(w, tx, ty - 1);
        const leftP = tileAt(w, tx - 1, ty);
        const rightP = tileAt(w, tx + 1, ty);
        ctx.fillStyle = "#27ae4f";
        ctx.fillRect(px, py + offY, TILE, TILE);
        if (leftP !== "P") {
          ctx.fillStyle = "#7be495";
          ctx.fillRect(px + 4, py + offY, 6, TILE);
        }
        if (rightP !== "P") {
          ctx.fillStyle = "#157a33";
          ctx.fillRect(px + TILE - 8, py + offY, 6, TILE);
        }
        if (above !== "P" && leftP !== "P") {
          // 土管の縁: 連続する P タイル全幅 + 両側 6px の張り出し、高さ 14px
          let runW = 1;
          while (tileAt(w, tx + runW, ty) === "P") runW++;
          const rimX = px - 6;
          const rimW = runW * TILE + 12;
          ctx.fillStyle = "#27ae4f";
          ctx.fillRect(rimX, py + offY, rimW, 14);
          ctx.fillStyle = "#7be495";
          ctx.fillRect(rimX + 4, py + offY, 6, 14);
          ctx.fillStyle = "#157a33";
          ctx.fillRect(rimX + rimW - 10, py + offY, 6, 14);
          ctx.strokeStyle = "#0d5c26";
          ctx.lineWidth = 2;
          ctx.strokeRect(rimX + 1, py + offY + 1, rimW - 2, 12);
          // ワープ土管は行き先のワールド番号を土管の中央に表示
          const warp = (w.level.spec.warps ?? []).find((wp) => wp.pipeX === tx);
          if (warp) {
            ctx.fillStyle = "#0d2b52";
            ctx.beginPath();
            ctx.arc(px + (runW * TILE) / 2, py + offY - 16, 13, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = "#fff";
            ctx.font = "bold 16px sans-serif";
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillText(String(warp.toWorld), px + (runW * TILE) / 2, py + offY - 15);
          }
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
  // N9: コイン部屋には旗・城を描かない (本家のコイン部屋に旗はない)
  if (w.bonusReturn) return;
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
  // パタパタ (ノコノコに羽): 緑の甲羅 + クリーム色の頭 + 白い羽
  const flap = Math.sin(t * 12) * 0.5;
  ctx.fillStyle = "#fff";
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
  // 甲羅 (緑)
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
  // 頭 (クリーム色、左向き)
  ctx.fillStyle = "#ffe9b0";
  ctx.beginPath();
  ctx.arc(x + 5, y + h - 16, 7, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#222";
  ctx.beginPath();
  ctx.arc(x + 3, y + h - 18, 1.8, 0, Math.PI * 2);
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

/** メット: 黒い甲羅。火の玉が効かない (本家通り)。踏むと甲羅になる。 */
function drawBuzzy(ctx: CanvasRenderingContext2D, x: number, y: number, e: Enemy) {
  const w = e.w;
  const h = e.h;
  const dir = e.vx >= 0 ? 1 : -1;
  if (e.shell) {
    ctx.fillStyle = "#2b2b2b";
    ctx.beginPath();
    ctx.ellipse(x + w / 2, y + h, w / 2, h, 0, Math.PI, 0);
    ctx.fill();
    ctx.strokeStyle = "#000";
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = "#fff";
    ctx.beginPath();
    ctx.arc(x + w / 2, y + 4, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#d8d8d8";
    ctx.fillRect(x + 2, y + h - 4, w - 4, 4);
    return;
  }
  const wob = Math.sin(e.t * 8) * 2;
  ctx.fillStyle = "#e8b93c";
  ctx.beginPath();
  ctx.ellipse(x + 7 + wob, y + h - 2, 5, 3, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(x + w - 7 - wob, y + h - 2, 5, 3, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#2b2b2b";
  ctx.beginPath();
  ctx.ellipse(x + w / 2, y + h - 8, w / 2, h / 2 - 2, 0, Math.PI, 0);
  ctx.fill();
  ctx.strokeStyle = "#000";
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.arc(x + w / 2, y + 6, 3, 0, Math.PI * 2);
  ctx.fill();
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

/** トゲゾー: 赤いトゲ玉。踏めない (本家通り)。卵 (state=1) は白い卵。 */
function drawSpiny(ctx: CanvasRenderingContext2D, x: number, y: number, e: Enemy) {
  if (e.state === 1) {
    ctx.fillStyle = "#f5f5f5";
    ctx.beginPath();
    ctx.ellipse(x + e.w / 2, y + e.h / 2, e.w / 2, e.h / 2, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#c9c9c9";
    ctx.beginPath();
    ctx.arc(x + e.w / 2 - 4, y + 8, 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x + e.w / 2 + 5, y + 14, 2, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  const cx = x + e.w / 2;
  const cy = y + e.h / 2;
  ctx.fillStyle = "#e52521";
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * 9, cy + Math.sin(a) * 9);
    ctx.lineTo(cx + Math.cos(a + 0.25) * 15, cy + Math.sin(a + 0.25) * 15);
    ctx.lineTo(cx + Math.cos(a - 0.25) * 15, cy + Math.sin(a - 0.25) * 15);
    ctx.closePath();
    ctx.fill();
  }
  ctx.beginPath();
  ctx.arc(cx, cy, 11, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.arc(cx - 4, cy - 2, 3, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#222";
  ctx.beginPath();
  ctx.arc(cx - 3, cy - 2, 1.8, 0, Math.PI * 2);
  ctx.fill();
}

/** ジュゲム: 雲に乗った緑のカメ。トゲゾーの卵を落とす。 */
function drawLakitu(ctx: CanvasRenderingContext2D, x: number, y: number, e: Enemy) {
  const w = e.w;
  const h = e.h;
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.arc(x + w / 2 - 10, y + h - 8, 8, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x + w / 2, y + h - 10, 10, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x + w / 2 + 10, y + h - 8, 8, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillRect(x + w / 2 - 16, y + h - 10, 32, 8);
  ctx.fillStyle = "#1f9e4d";
  ctx.fillRect(x + w / 2 - 7, y + 12, 14, 12);
  ctx.fillStyle = "#ffcf9e";
  ctx.beginPath();
  ctx.arc(x + w / 2, y + 9, 7, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#222";
  ctx.fillRect(x + w / 2 - 6, y + 6, 12, 4);
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.arc(x + w / 2 - 3, y + 8, 1.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x + w / 2 + 3, y + 8, 1.5, 0, Math.PI * 2);
  ctx.fill();
}

/** ハンマーブロス: ヘルメットをかぶったノコノコ。ハンマーを投げる。 */
function drawHammer(ctx: CanvasRenderingContext2D, x: number, y: number, e: Enemy) {
  const w = e.w;
  const h = e.h;
  const dir = e.vx >= 0 ? 1 : -1;
  const wob = Math.sin(e.t * 8) * 2;
  ctx.fillStyle = "#e8b93c";
  ctx.beginPath();
  ctx.ellipse(x + 7 + wob, y + h - 2, 5, 3, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(x + w - 7 - wob, y + h - 2, 5, 3, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#1f9e4d";
  ctx.beginPath();
  ctx.ellipse(x + w / 2, y + h - 8, w / 2, h / 2 - 2, 0, Math.PI, 0);
  ctx.fill();
  ctx.strokeStyle = "#0d5c26";
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = "#ffe9b0";
  ctx.beginPath();
  ctx.arc(x + w / 2, y + 8, 7, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#2b6e2b";
  ctx.beginPath();
  ctx.arc(x + w / 2, y + 6, 7, Math.PI, 0);
  ctx.fill();
  ctx.fillStyle = "#222";
  ctx.beginPath();
  ctx.arc(x + w / 2 - 2, y + 9, 1.8, 0, Math.PI * 2);
  ctx.fill();
  const hx = dir > 0 ? x + w - 4 : x + 4;
  ctx.strokeStyle = "#8a5a34";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(hx, y + 16);
  ctx.lineTo(hx, y + 4);
  ctx.stroke();
  ctx.fillStyle = "#666";
  ctx.fillRect(hx - 5, y + 1, 10, 5);
}

/** ポドブー: 溶岩から飛び出す火の玉。ゆらめく炎の球 (外側オレンジ・内側黄色)。 */
function drawPodoboo(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, t: number) {
  const cx = x + w / 2;
  const cy = y + h / 2;
  const flick = Math.sin(t * 14) * 1.5;
  ctx.fillStyle = "#ff5a00";
  ctx.beginPath();
  ctx.ellipse(cx, cy, w / 2 + flick, h / 2 + flick * 0.6, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#ff9f1a";
  ctx.beginPath();
  ctx.ellipse(cx, cy, w / 2 - 4, h / 2 - 4, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#ffd94a";
  ctx.beginPath();
  ctx.ellipse(cx, cy, w / 2 - 8, h / 2 - 8, 0, 0, Math.PI * 2);
  ctx.fill();
}

/** プクプク: オレンジの魚。左へ泳ぎながら上下にゆらゆら。 */
function drawBullet(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, t: number) {
  // キラー (hard2)。黒い弾丸に怒った目。左へ飛ぶ。
  ctx.fillStyle = "#1a1a1a";
  ctx.beginPath();
  ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#333";
  ctx.beginPath();
  ctx.ellipse(x + w / 2, y + h / 2 - 4, w / 2 - 4, h / 2 - 8, 0, 0, Math.PI * 2);
  ctx.fill();
  // 怒った目 (左を向いている)
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.arc(x + 8, y + h / 2 - 3, 3.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#222";
  ctx.beginPath();
  ctx.arc(x + 7, y + h / 2 - 3, 1.8, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(x + 3, y + h / 2 - 8);
  ctx.lineTo(x + 12, y + h / 2 - 5);
  ctx.stroke();
  // 後ろの炎 (推進)
  const flick = Math.sin(t * 20) * 2;
  ctx.fillStyle = "#ff9f1a";
  ctx.beginPath();
  ctx.moveTo(x + w - 2, y + h / 2);
  ctx.lineTo(x + w + 10 + flick, y + h / 2 - 5);
  ctx.lineTo(x + w + 10 + flick, y + h / 2 + 5);
  ctx.closePath();
  ctx.fill();
}

function drawCheep(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, t: number) {
  const flap = Math.sin(t * 8) * 2;
  ctx.fillStyle = "#ff7b1c";
  ctx.beginPath();
  ctx.moveTo(x + w - 2, y + h / 2);
  ctx.lineTo(x + w + 8, y + h / 2 - 6 - flap);
  ctx.lineTo(x + w + 8, y + h / 2 + 6 + flap);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#ff9f1a";
  ctx.beginPath();
  ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#ff7b1c";
  ctx.beginPath();
  ctx.moveTo(x + w / 2 - 4, y + 2);
  ctx.lineTo(x + w / 2 + 4, y + 2);
  ctx.lineTo(x + w / 2, y + 8);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.arc(x + 7, y + h / 2 - 3, 3.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#222";
  ctx.beginPath();
  ctx.arc(x + 6, y + h / 2 - 3, 1.8, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#e52521";
  ctx.beginPath();
  ctx.arc(x + 3, y + h / 2 + 3, 2, 0, Math.PI * 2);
  ctx.fill();
}

/** ゲッソー: 白いイカ。プレイヤーに寄ってきて、ときどき勢いよく泳ぐ。踏めない。 */
function drawBlooper(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, t: number) {
  const cx = x + w / 2;
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = 3;
  for (let i = -3; i <= 3; i++) {
    const sway = Math.sin(t * 6 + i) * 3;
    ctx.beginPath();
    ctx.moveTo(cx + i * 4, y + h / 2 + 4);
    ctx.quadraticCurveTo(cx + i * 4 + sway, y + h - 8, cx + i * 5 + sway, y + h);
    ctx.stroke();
  }
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.ellipse(cx, y + h / 2 - 2, w / 2, h / 2 - 2, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#222";
  ctx.beginPath();
  ctx.arc(cx - 5, y + h / 2 - 4, 2.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(cx + 5, y + h / 2 - 4, 2.5, 0, Math.PI * 2);
  ctx.fill();
}

/** 1UP キノコは緑の帽子 (本家通り)。 */
function drawMushroom(ctx: CanvasRenderingContext2D, x: number, y: number, oneup = false) {
  ctx.fillStyle = "#fff3d6";
  ctx.fillRect(x + 6, y + 12, 14, 14);
  ctx.fillStyle = oneup ? "#1f9e4d" : "#e52521";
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

/** 溶岩の描画 (城ステージのみ)。地面の穴はすべて溶岩で、橋の下も溶岩。
 *  溶岩の水面は y = GROUND_ROW*TILE + 4 = 420 (プレイヤーの足がここを越えると即死)。
 *  描画はタイルより前 (背景の後) なので、地面が溶岩を隠す。穴の部分だけ見える。 */
function drawLava(ctx: CanvasRenderingContext2D, w: World, nowSec: number) {
  if (w.level.spec.theme !== "castle") return;
  const cam = w.cameraX;
  const topY = GROUND_ROW * TILE + 4;
  // 溶岩の区間 = 地面の穴 (橋の区間も地面の穴として現れる)
  const intervals: [number, number][] = [];
  const ground = w.level.spec.ground;
  for (let i = 0; i + 1 < ground.length; i++) {
    const a = ground[i][1] + 1;
    const b = ground[i + 1][0] - 1;
    if (a <= b) intervals.push([a, b]);
  }
  for (const [a, b] of intervals) {
    const x0 = a * TILE - cam;
    const x1 = (b + 1) * TILE - cam;
    if (x1 < -40 || x0 > VIEW_W + 40) continue;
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
    // 泡 (区間の幅に応じて 2〜6 個)
    ctx.fillStyle = "#ffd94a";
    const nBub = Math.min(6, Math.max(2, Math.ceil((b - a + 1) / 2)));
    for (let i = 0; i < nBub; i++) {
      const bx = x0 + ((i * 37 + nowSec * 20) % (x1 - x0));
      const by = topY + 14 + hash2(i, 41) * 26;
      ctx.beginPath();
      ctx.arc(bx, by, 3 + hash2(i, 43) * 3, 0, Math.PI * 2);
      ctx.fill();
    }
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

/** プレイヤーを描く。luigi=true なら P2 のルイージ (緑の帽子・シャツ)。
 *  p を省略すると P1 (w.player)。シャボン玉中は泡だけ描く。 */
function drawPlayer(ctx: CanvasRenderingContext2D, w: World, nowSec: number, p: Player = w.player, luigi = false) {
  if (w.thankYou) return; // 城に入った (本家通り、姿が見えなくなる)
  if (p.invuln > 0 && Math.floor(nowSec * 14) % 2 === 0) return; // やられ後の点滅
  if (p.bubbleT > 0) {
    // シャボン玉 (協力プレイ): 半透明の泡に包まれて漂う。姿は描かない。
    const bx = p.x - w.cameraX + p.w / 2;
    const by = p.y + p.h / 2;
    ctx.fillStyle = "rgba(160,220,255,0.35)";
    ctx.beginPath();
    ctx.arc(bx, by, 22, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,0.9)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(bx, by, 22, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = "rgba(255,255,255,0.8)";
    ctx.beginPath();
    ctx.arc(bx - 7, by - 8, 5, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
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
  // スター無敵: 体の色も虹色に変わる (本家 SMB1 のスター中のパレット変化)。
  // シャツ・帽子の赤とオーバーオールの青が虹色に切り替わる。
  const STAR_COLS = ["#ff5252", "#ff9f1c", "#ffd94a", "#69f0ae", "#40c4ff", "#e040fb"];
  const starIdx = p.star > 0 ? Math.floor(nowSec * 10) % STAR_COLS.length : -1;
  // ルイージは緑のシャツ・帽子 (オーバーオールはマリオと同じ青)。
  const shirtCol = starIdx >= 0 ? STAR_COLS[starIdx] : luigi ? "#22a822" : "#e52521";
  const overallsCol = starIdx >= 0 ? STAR_COLS[(starIdx + 3) % STAR_COLS.length] : overalls;
  ctx.save();
  ctx.translate(cx, py);
  ctx.scale(p.facing, 1);
  const legSwing = p.onGround && Math.abs(p.vx) > 20 ? Math.sin(p.runPhase) * 3 * s : 0;
  const air = !p.onGround;
  if (p.crouching) {
    // しゃがみポーズ: 膝を曲げ、体を前にかがめた姿勢 (本家 SMB1 のしゃがみ)
    // 靴 (前後に開いた足)
    ctx.fillStyle = "#6b3f17";
    ctx.fillRect(-11 * s, h - 4 * s, 8 * s, 4 * s);
    ctx.fillRect(3 * s, h - 4 * s, 8 * s, 4 * s);
    // 脚 (曲げた膝)
    ctx.fillStyle = overallsCol;
    ctx.fillRect(-9 * s, h - 11 * s, 6 * s, 8 * s);
    ctx.fillRect(3 * s, h - 11 * s, 6 * s, 8 * s);
    // 体 (かがんだ胴体)
    ctx.fillStyle = shirtCol;
    ctx.fillRect(-7 * s, h * 0.38, 17 * s, h * 0.22);
    ctx.fillStyle = overallsCol;
    ctx.fillRect(-6 * s, h * 0.55, 16 * s, h * 0.22);
    // 腕 (前に出した腕)
    ctx.fillStyle = shirtCol;
    ctx.fillRect(7 * s, h * 0.45, 8 * s, 3 * s);
    ctx.fillRect(-11 * s, h * 0.5, 5 * s, 3 * s);
    // 顔 (低い位置)
    ctx.fillStyle = "#ffcf9e";
    ctx.fillRect(-5 * s, h * 0.06, 15 * s, h * 0.32);
    // ヒゲ
    ctx.fillStyle = "#3a2408";
    ctx.fillRect(3 * s, h * 0.28, 7 * s, 2.5 * s);
    // 目
    ctx.fillStyle = "#222";
    ctx.fillRect(5 * s, h * 0.14, 2.5 * s, 3.5 * s);
    // 帽子
    ctx.fillStyle = shirtCol;
    ctx.beginPath();
    ctx.arc(2 * s, h * 0.08, 8 * s, Math.PI, 0);
    ctx.fill();
    ctx.fillRect(-6 * s, h * 0.06, 16 * s, 2.5 * s);
    ctx.fillRect(6 * s, h * 0.06, 7 * s, 2.5 * s);
    // 帽子の白丸
    ctx.fillStyle = "#fff";
    ctx.beginPath();
    ctx.arc(1 * s, h * 0.0, 3 * s, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }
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
  ctx.fillStyle = overallsCol;
  if (air) {
    ctx.fillRect(-6 * s, h - 12 * s, 5 * s, 7 * s);
    ctx.fillRect(1 * s, h - 12 * s, 5 * s, 7 * s);
  } else {
    ctx.fillRect(-6 * s + legSwing * 0.7, h - 12 * s, 5 * s, 8 * s);
    ctx.fillRect(1 * s - legSwing * 0.7, h - 12 * s, 5 * s, 8 * s);
  }
  // 体 (シャツ + オーバーオール)
  ctx.fillStyle = shirtCol;
  ctx.fillRect(-9 * s, h * 0.42, 18 * s, h * 0.22);
  ctx.fillStyle = overallsCol;
  ctx.fillRect(-8 * s, h * 0.55, 16 * s, h * 0.2);
  // 腕
  ctx.fillStyle = shirtCol;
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
  ctx.fillStyle = shirtCol;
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

/** ワープ中に沈んでいる土管の上端 y (px)。マリオが立っている土管から決める。 */
function warpPipeTopY(w: World): number {
  const cx = w.player.x + w.player.w / 2;
  const pipe = w.level.spec.pipes.find((pp) => cx >= pp.x * TILE && cx < (pp.x + 2) * TILE);
  if (!pipe) return VIEW_H; // 土管が見つからなければクリップしない
  return (GROUND_ROW - pipe.h) * TILE;
}

function draw(ctx: CanvasRenderingContext2D, w: World, nowSec: number, phase: Phase) {
  const cam = w.cameraX;
  drawBackground(ctx, w, nowSec);
  drawLava(ctx, w, nowSec);
  drawAxe(ctx, w);
  drawFlagAndCastle(ctx, w);
  drawCheckpoint(ctx, w);
  drawTiles(ctx, w, nowSec);
  drawCoop(ctx, w, nowSec);
  // 動く足場 (リフト。196Z4)
  for (const l of w.lifts) drawLift(ctx, l.x - cam, l.y, l.w);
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
    else drawMushroom(ctx, m.x - cam, m.y, m.kind === "oneup");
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
  // ファイアバー (城ステージ。支点のブロックはタイルとして描画済み)
  for (const f of w.firebars) {
    const pcx = f.cx - cam;
    const pcy = f.cy;
    ctx.fillStyle = "#ff7b1c";
    ctx.beginPath();
    ctx.arc(pcx, pcy, 9, 0, Math.PI * 2);
    ctx.fill();
    for (let d = 16; d <= f.len; d += 16) {
      const bx = pcx + Math.cos(f.angle) * d;
      const by = pcy + Math.sin(f.angle) * d;
      ctx.fillStyle = "#ff7b1c";
      ctx.beginPath();
      ctx.arc(bx, by, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#ffd94a";
      ctx.beginPath();
      ctx.arc(bx, by, 4, 0, Math.PI * 2);
      ctx.fill();
    }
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
    else if (e.kind === "buzzy") drawBuzzy(ctx, ex, e.y, e);
    else if (e.kind === "spiny") drawSpiny(ctx, ex, e.y, e);
    else if (e.kind === "lakitu") drawLakitu(ctx, ex, e.y, e);
    else if (e.kind === "hammer") drawHammer(ctx, ex, e.y, e);
    else if (e.kind === "cheep") drawCheep(ctx, ex, e.y, e.w, e.h, e.t);
    else if (e.kind === "flycheep") drawCheep(ctx, ex, e.y, e.w, e.h, e.t);
    else if (e.kind === "jumpcheep") drawCheep(ctx, ex, e.y, e.w, e.h, e.t);
    else if (e.kind === "bullet") drawBullet(ctx, ex, e.y, e.w, e.h, e.t);
    else if (e.kind === "blooper") drawBlooper(ctx, ex, e.y, e.w, e.h, e.t);
    else if (e.kind === "podoboo") drawPodoboo(ctx, ex, e.y, e.w, e.h, e.t);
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
  // プレイヤー (N4: ワープ中は土管に沈む。土管の上端より下は描かず、土管の中に入ったように見せる)
  if (w.warping || w.coinRoom || w.bonusExit) {
    const pipeTop = warpPipeTopY(w);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, VIEW_W, pipeTop);
    ctx.clip();
    drawPlayer(ctx, w, nowSec);
    ctx.restore();
  } else {
    drawPlayer(ctx, w, nowSec);
  }
  // 協力プレイ: P2 はルイージ (緑)。
  if (w.player2) drawPlayer(ctx, w, nowSec, w.player2, true);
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
  // 花火 (旗を降りたあと、タイマーの 1 の位が 1・3・6 のとき)
  for (const fw of w.fireworks) {
    const fx = fw.x - cam;
    const fy = fw.y;
    const r = 8 + fw.t * 46;
    const a = Math.max(0, 1 - fw.t / 0.9);
    ctx.globalAlpha = a;
    ctx.strokeStyle = "#ffd94a";
    ctx.lineWidth = 2;
    for (let i = 0; i < 8; i++) {
      const ang = (i / 8) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(fx + Math.cos(ang) * r * 0.4, fy + Math.sin(ang) * r * 0.4);
      ctx.lineTo(fx + Math.cos(ang) * r, fy + Math.sin(ang) * r);
      ctx.stroke();
    }
    ctx.fillStyle = "#fff";
    ctx.beginPath();
    ctx.arc(fx, fy, 3, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  // THANK YOU MARIO! (城に入ったあと。本家通り)
  if (w.thankYou) {
    ctx.fillStyle = "rgba(0,0,0,0.55)";
    ctx.fillRect(0, VIEW_H / 2 - 52, VIEW_W, 104);
    ctx.fillStyle = "#fff";
    ctx.font = "bold 26px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("THANK YOU MARIO!", VIEW_W / 2, VIEW_H / 2 - 22);
    ctx.font = "bold 15px sans-serif";
    ctx.fillStyle = "#ffe27a";
    const final = w.level.spec.id === "8-4";
    ctx.fillText(
      final ? "YOUR QUEST IS OVER!" : "BUT OUR PRINCESS IS IN ANOTHER CASTLE!",
      VIEW_W / 2,
      VIEW_H / 2 + 8,
    );
    ctx.fillStyle = "#fff";
    ctx.font = "bold 13px sans-serif";
    ctx.fillText("THANK YOU!", VIEW_W / 2, VIEW_H / 2 + 32);
  }
  // TIME UP (タイマー切れでやられたとき)
  if (w.player.dead && w.timeUp) {
    ctx.fillStyle = "#fff";
    ctx.font = "bold 30px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineWidth = 4;
    ctx.strokeStyle = "rgba(0,0,0,0.7)";
    ctx.strokeText("TIME UP", VIEW_W / 2, VIEW_H / 2 - 40);
    ctx.fillText("TIME UP", VIEW_W / 2, VIEW_H / 2 - 40);
  }
  // スター取得時の画面フラッシュ (金色に光る)
  if (w.starGetT > 0) {
    ctx.globalAlpha = Math.max(0, (w.starGetT / 0.35) * 0.4);
    ctx.fillStyle = "#ffd94a";
    ctx.fillRect(0, 0, VIEW_W, VIEW_H);
    ctx.globalAlpha = 1;
  }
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

export default function MarioBros({
  coop,
  onOpenCoopLobby,
}: {
  /** 協力プレイのセッション (MarioCoopLobby から渡す。エンジン班が配線するまで
   *  タイトル画面の表示だけに使い、ソロの挙動は変えない)。 */
  coop?: MarioCoopSession;
  /** タイトル画面の「オンライン協力プレイ」ボタン用 (GamesHub がロビーを開く)。 */
  onOpenCoopLobby?: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  // フルスクリーン (B班 2026-11-26): ゲーム画面全体を対象にする。
  // Fキー切り替えはフック内蔵 (enableFKey 既定 true)。KeyF はマリオの
  // 操作キー (矢印・WASD・Space・X・Shift・KeyP ポーズ) と衝突しない。
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const { isFullscreen, isSupported, toggle: toggleFullscreen } = useFullscreen(wrapRef);
  const worldRef = useRef<World | null>(null);
  // #13 (2026-12-11 日次スイープ): 1 ランで勝敗を 1 回だけ報告するためのガード。
  // startGame / continueGame でリセットする。
  const reportedRef = useRef(false);
  const phaseRef = useRef<Phase>("title");
  const [phase, setPhaseState] = useState<Phase>("title");
  const [hud, setHud] = useState({
    score: 0,
    coins: 0,
    lives: START_LIVES,
    time: MARIO_LEVELS[0].timeLimit,
    stage: MARIO_LEVELS[0].id,
    combo: 0, // 196Z4: 現在のコンボ数 (踏み・甲羅の連続キル)。2以上で HUD に表示。
    flagWait: 0, // 協力プレイ: 旗で相方を待っている残り秒
    notice: "", // 協力プレイ: 画面の通知 (切断など)
  });
  const hudRef = useRef(hud);
  const [muted, setMutedState] = useState(() => {
    try {
      return localStorage.getItem(MUTED_KEY) === "1";
    } catch {
      return false;
    }
  });
  const mutedRef = useRef(muted);
  const [titleBgm, setTitleBgm] = useState<BgmTheme | null>(null); // タイトル画面で試聴中の BGM (196U サウンドショーケース)
  const [clearInfo, setClearInfo] = useState<{
    heightBonus: number;
    timeBonus: number;
    total: number;
    last: boolean;
    /** 9-4 クリア（真の全クリ）のとき true。8-4 の全クリとは別の表示にする。 */
    trueClear: boolean;
  } | null>(null);
  const [gameOverScore, setGameOverScore] = useState(0);
  const [gameOverStage, setGameOverStage] = useState(0);
  const [startStage, setStartStage] = useState(0);
  const startStageRef = useRef(0);
  /** タイトル画面で表示するステージのワールド (セーブのワールド。ユーザーが選ぶものではない)。 */
  const [selWorld, setSelWorld] = useState(1);
  const [cleared, setCleared] = useState<string[]>(() => {
    try {
      const v = JSON.parse(localStorage.getItem(CLEARED_KEY) ?? "[]");
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  });
  /** 隠しステージ 0-1 の解放状態 (Team B: コナミコマンド or 1-2 の秘密ワープで解放)。 */
  const [secretUnlocked, setSecretUnlocked] = useState<boolean>(() => isSecretStageUnlocked());
  /** 隠しコマンド成功時にタイトルへ出す短いお知らせ。 */
  const [secretMsg, setSecretMsg] = useState<string | null>(null);
  /** コナミコマンドの入力位置 (タイトル画面のみで進める)。 */
  const konamiRef = useRef(0);
  /** オートセーブ (タイトル画面の「つづきから」用。タイトルを開くたびに読み直す)。 */
  const [save, setSave] = useState<MarioSave | null>(() => loadMarioSave());
  /** 最後にチェックポイントセーブした場所 (重複保存の防止用)。 */
  const savedCpRef = useRef({ stageIdx: -1, x: -1 });

  // ---- 協力プレイ (ロビーから coop props が渡されたときだけ有効) ----
  /** セッション (ロビーが渡す。変わらない前提で ref に写す)。 */
  const coopRef = useRef<MarioCoopSession | null>(coop ?? null);
  coopRef.current = coop ?? null;
  /** 現在の役割。ホスト切断でゲストが昇格したら "host" に変わる。 */
  const coopRoleRef = useRef<"host" | "guest">(coop?.slot === 2 ? "guest" : "host");
  /** 現在の役割 (state。ホスト昇格で "host" に変わり、UI の出し分けに使う)。 */
  const [coopRole, setCoopRole] = useState<"host" | "guest">(coop?.slot === 2 ? "guest" : "host");
  /** 現在の協力ステージID (nextStage で進む。ロビーで決めた初期値から始まる)。 */
  const coopStageIdRef = useRef<string>(coop?.stageId ?? "coop-1");
  /** ゲストが最後に受けたスナップショット (ホスト昇格時の作り直し用)。 */
  const lastSnapRef = useRef<CoopSnapshot | null>(null);
  const lastSnapSeqRef = useRef(0);
  /** ゲストの描画補間器 (スナップショット列＋遅延の管理。初回だけ作る)。 */
  const coopInterpRef = useRef<CoopGuestInterp | null>(null);
  /** ゲストの P2 リコンシリエーション状態 (初回だけ作る)。 */
  const coopP2ReconRef = useRef<CoopP2Recon | null>(null);
  /** 協力ゲストの送信側ラッチ: ジャンプ/ファイアのエッジをホストへ送るためのもの。
   *  update() が w.jumpQueued2 / w.fireQueued2 を消費するため、送信ブロックで
   *  World のフラグを読むと常に false になってホストに届かない (ジャンプ不能の原因)。
   *  keydown/タッチで立て、送信時にだけ落とす。World の作り直しでも消えない。 */
  const coopJumpSendRef = useRef(false);
  const coopFireSendRef = useRef(false);
  /** 協力ゲストの jumpQueued 再送カウンタ (FIX_B)。jumpQueued は1パケットだけに
   *  載るため、その1パケットがサーバーのレート制限などで捨てられるとジャンプが
   *  丸ごと消える。次のパケットにも載せて2重化する (ホスト側は jumpQueued2=true
   *  の冪等なセットなので、2回来ても2段ジャンプにはならない。プローブで確認済み)。 */
  const coopJumpRepeatRef = useRef(0);

  /** 協力設定付きで World を作る (ソロは従来通り coop なし)。
   *  スロットは現在の役割から決める (ホスト昇格後は 1)。 */
  const createMarioWorld = useCallback(
    (
      spec: LevelSpec,
      stageIdx: number,
      carry: Carry,
      muted: boolean,
      respawn?: { x: number; y: number },
      bonusReturn?: { stageIdx: number; x: number; timeLeft: number },
    ): World =>
      createWorld(
        spec,
        stageIdx,
        carry,
        muted,
        respawn,
        bonusReturn,
        coopRef.current
          ? {
              slot: coopRoleRef.current === "host" ? 1 : 2,
              peerName: coopRef.current.peerName,
            }
          : null,
      ),
    [],
  );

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
    try {
      localStorage.setItem(MUTED_KEY, m ? "1" : "0");
    } catch {
      /* 保存できなくても遊べる */
    }
    if (worldRef.current) worldRef.current.muted = m;
    // ミュート時はタイトル画面の BGM 試聴も止める (再開はボタンで)。
    if (m) {
      titleBgmActive = false;
      setTitleBgm(null);
      // 196Z4: 位置を保持して止める (解除後に続きから鳴る)。
      suspendBgm();
    }
  }, []);

  /** タイトル画面で BGM を試聴する (196U サウンドショーケース)。同じボタンをもう一度押すと止まる。 */
  const playTitleBgm = useCallback(
    (t: BgmTheme) => {
      if (mutedRef.current) return;
      const ctx = ensureAudio();
      if (!ctx) return;
      if (titleBgm === t) {
        titleBgmActive = false;
        setTitleBgm(null);
        stopBgm();
        return;
      }
      titleBgmActive = true;
      setTitleBgm(t);
      startBgm(t, false);
    },
    [titleBgm],
  );

  const stopTitleBgm = useCallback(() => {
    titleBgmActive = false;
    setTitleBgm(null);
    stopBgm();
  }, []);

  const startGame = useCallback(
    (stageIdx: number) => {
      // #13: 新しいランなので勝敗報告フラグをリセットする。
      reportedRef.current = false;
      // タイトル画面の BGM 試聴を止め、ゲームの BGM に切り替える (196U)。
      titleBgmActive = false;
      setTitleBgm(null);
      // 協力時: ロビーで決めたステージで遊ぶ (タイトル画面の選択は無視)。
      const coopCfg = coopRef.current;
      let idx = stageIdx;
      let spec: LevelSpec = ALL_MARIO_LEVELS[idx] ?? ALL_MARIO_LEVELS[0];
      if (coopCfg) {
        // 協力時: ロビーで決めたステージ (nextStage で進んだ現在値) で遊ぶ。
        const found = resolveStageSpec(coopStageIdRef.current);
        idx = found.idx;
        spec = found.spec;
      }
      savedCpRef.current = { stageIdx: -1, x: -1 };
      const w = createMarioWorld(
        spec,
        idx,
        { score: 0, coins: 0, lives: START_LIVES },
        mutedRef.current,
      );
      worldRef.current = w;
      if (!coopCfg) {
        // ソロだけ: 新規ゲーム開始は古いセーブを消し、最初からの状態を保存する。
        // 協力ではソロのセーブを消さない・書かない。
        clearMarioSave();
        writeMarioSave({
          stageIdx: idx,
          score: 0,
          coins: 0,
          lives: START_LIVES,
          big: false,
          fire: false,
          checkpoint: null,
          timeLeft: spec.timeLimit,
        });
        setSave(loadMarioSave());
      }
      setClearInfo(null);
      setGameOverScore(0);
      changePhase("playing");
      playSfx(mutedRef.current, "power");
      // 協力時: ホストがステージ開始をゲストへ送る (ゲストはこれで自動開始)。
      if (coopCfg && coopRoleRef.current === "host") {
        sendEvent({ type: "stage-start", stageId: spec.id });
      }
    },
    [changePhase, createMarioWorld],
  );

  /** オートセーブから再開する (保存されたステージ＋チェックポイントから)。 */
  const resumeGame = useCallback(
    (s: MarioSave) => {
      titleBgmActive = false;
      setTitleBgm(null);
      const w = createMarioWorld(
        ALL_MARIO_LEVELS[s.stageIdx],
        s.stageIdx,
        { score: s.score, coins: s.coins, lives: s.lives, big: s.big, fire: s.fire, timeLeft: s.timeLeft },
        mutedRef.current,
        s.checkpoint ? { x: s.checkpoint.x, y: s.checkpoint.y } : undefined,
      );
      worldRef.current = w;
      // 再開直後にチェックポイントセーブが重複しないよう、保存済み位置を合わせておく。
      savedCpRef.current = s.checkpoint
        ? { stageIdx: s.stageIdx, x: s.checkpoint.x }
        : { stageIdx: -1, x: -1 };
      setClearInfo(null);
      setGameOverScore(0);
      changePhase("playing");
      playSfx(mutedRef.current, "power");
    },
    [changePhase],
  );

  /** コンティニュー: 現在のワールドの 1 面から再開 (スコアは引き継ぎ、残機は 5 = START_LIVES)。本家通り。 */
  const continueGame = useCallback(() => {
    // #13: コンティニューは新しい報告単位なのでフラグをリセットする。
    reportedRef.current = false;
    titleBgmActive = false;
    setTitleBgm(null);
    const w = worldRef.current;
    // 協力時、ゲストはコンティニューしない (ホストが進める)。
    if (coopRef.current && coopRoleRef.current === "guest") return;
    if (coopRef.current) {
      // 協力：現在の協力ステージからやり直す (ワールド番号計算はソロ専用)。
      const found = resolveStageSpec(coopStageIdRef.current);
      worldRef.current = createMarioWorld(
        found.spec,
        found.idx,
        { score: w ? w.score : gameOverScore, coins: w ? w.coinCount : 0, lives: START_LIVES },
        mutedRef.current,
      );
      savedCpRef.current = { stageIdx: -1, x: -1 };
      setClearInfo(null);
      setGameOverScore(0);
      changePhase("playing");
      playSfx(mutedRef.current, "power");
      return;
    }
    const stageIdx = w ? w.stageIdx : gameOverStage;
    // 0-1 (ワールド 0) は 0 が falsy なので || 1 では 1 になってしまう。NaN だけ 1 にする。
    const worldNumRaw = parseInt(ALL_MARIO_LEVELS[stageIdx].id.split("-")[0], 10);
    const worldNum = Number.isNaN(worldNumRaw) ? 1 : worldNumRaw;
    const firstIdx = allStageIndexById(`${worldNum}-1`);
    const score = w ? w.score : gameOverScore;
    const coins = w ? w.coinCount : 0;
    worldRef.current = createMarioWorld(
      ALL_MARIO_LEVELS[firstIdx],
      firstIdx,
      { score, coins, lives: START_LIVES },
      mutedRef.current,
    );
    // コンティニュー後の進行もオートセーブする (ソロだけ。協力では書かない)。
    savedCpRef.current = { stageIdx: -1, x: -1 };
    if (!coopRef.current) {
      writeMarioSave({
        stageIdx: firstIdx,
        score,
        coins,
        lives: START_LIVES,
        big: false,
        fire: false,
        checkpoint: null,
        timeLeft: ALL_MARIO_LEVELS[firstIdx].timeLimit,
      });
      setSave(loadMarioSave());
    }
    setClearInfo(null);
    setGameOverScore(0);
    changePhase("playing");
    playSfx(mutedRef.current, "power");
  }, [changePhase, gameOverScore, gameOverStage]);

  const nextStage = useCallback(() => {
    const w = worldRef.current;
    if (!w) return;
    // 協力時、ゲストはステージ進行しない (ホストの stage-start で進む)。
    if (w.coop && coopRoleRef.current === "guest") return;
    if (w.coop) {
      // 協力：COOP_LEVELS 内で進む。最後 (coop-6) まで行ったら coop-1 に戻る。
      const ni = w.stageIdx + 1 >= COOP_LEVELS.length ? 0 : w.stageIdx + 1;
      coopStageIdRef.current = COOP_LEVELS[ni].id;
      worldRef.current = createMarioWorld(
        COOP_LEVELS[ni],
        ni,
        { score: w.score, coins: w.coinCount, lives: w.lives, big: w.player.big, fire: w.player.fire },
        w.muted,
      );
      setClearInfo(null);
      changePhase("playing");
      // ゲストへ次のステージを知らせる (ゲストはこれで同じステージに切り替わる)。
      sendEvent({ type: "stage-start", stageId: COOP_LEVELS[ni].id });
      return;
    }
    const next = w.stageIdx + 1;
    // 8-4 クリア後はタイトルへ戻る（9ワールドはタイトル画面から選ぶ）。
    // 9-4 クリア時も next が統合リストの末尾を越えるので同じくタイトルへ。
    if (w.stageIdx === BASE_LAST_INDEX || next >= ALL_MARIO_LEVELS.length) {
      worldRef.current = createMarioWorld(
        MARIO_LEVELS[0],
        0,
        { score: 0, coins: 0, lives: START_LIVES },
        mutedRef.current,
      );
      setClearInfo(null);
      changePhase("title");
      return;
    }
    worldRef.current = createMarioWorld(
      ALL_MARIO_LEVELS[next],
      next,
      { score: w.score, coins: w.coinCount, lives: w.lives, big: w.player.big, fire: w.player.fire },
      w.muted,
    );
    setClearInfo(null);
    changePhase("playing");
  }, [changePhase, createMarioWorld]);

  const togglePause = useCallback(() => {
    // 協力時: ポーズはホストだけ (ゲストの P キー・ボタンは無視)。
    // ホストのポーズはイベントでゲストにも反映される。
    if (coopRef.current && coopRoleRef.current === "guest") return;
    if (phaseRef.current === "playing") {
      changePhase("paused");
      if (coopRef.current && coopRoleRef.current === "host") {
        sendEvent({ type: "pause", paused: true });
      }
    } else if (phaseRef.current === "paused") {
      changePhase("playing");
      if (coopRef.current && coopRoleRef.current === "host") {
        sendEvent({ type: "pause", paused: false });
      }
    }
  }, [changePhase]);

  /** ランを最初からやり直す (スコア・コイン・残機はリセット)。
   *  N11: ステージ単位のやり直しではなくラン全体のリセットなので、ボタン文言も実態に合わせる。 */
  const restartStage = useCallback(() => {
    // 協力時、ゲストはやり直ししない (ホストが進める)。
    if (coopRef.current && coopRoleRef.current === "guest") return;
    const w = worldRef.current;
    startGame(w ? w.stageIdx : 0);
  }, [startGame]);

  const quitToTitle = useCallback(() => {
    titleBgmActive = false;
    setTitleBgm(null);
    // 協力：タイトルに戻るときはロビーで決めたステージに戻しておく。
    if (coopRef.current) coopStageIdRef.current = coopRef.current.stageId;
    const qs = coopRef.current
      ? resolveStageSpec(coopStageIdRef.current)
      : { spec: MARIO_LEVELS[0], idx: 0 };
    worldRef.current = createMarioWorld(
      qs.spec,
      qs.idx,
      { score: 0, coins: 0, lives: START_LIVES },
      mutedRef.current,
    );
    setClearInfo(null);
    changePhase("title");
  }, [changePhase, createMarioWorld]);

  const setTouch = useCallback((key: "left" | "right" | "jump" | "run" | "down" | "fire", v: boolean) => {
    const w = worldRef.current;
    if (!w) return;
    // 協力時、ゲストのタッチは自分のキャラ (P2 = input2) へ。
    const role = coopRoleRef.current;
    const inp = myInput(w, role);
    if (key === "fire") {
      if (v) {
        myFireQueued(w, role, true);
        if (role === "guest") coopFireSendRef.current = true;
      }
      return;
    }
    if (key === "down") {
      inp.down = v;
      return;
    }
    if (key === "jump") {
      if (v && !inp.jump) {
        myJumpQueued(w, role, true);
        if (role === "guest") {
          coopJumpSendRef.current = true;
          coopJumpRepeatRef.current = 4; // FIX_B: 次の4パケットにも載せる (5重化。2026-11-26)
        }
      }
      inp.jump = v;
      // 本家通り、ジャンプの高さは重力の切り替えで決まる (速度を切らない)
    } else {
      inp[key] = v;
    }
  }, []);

  // ゲームループ + キーボード
  // タイトル画面を開くたびにセーブを読み直す (「つづきから」ボタンの表示を最新に保つ)。
  // 表示するステージのワールドもセーブのワールドに合わせる (そのワールドの 1 面を開始ステージにする)。
  useEffect(() => {
    if (phase === "title") {
      const s = loadMarioSave();
      setSave(s);
      if (s) {
        const w = parseInt(ALL_MARIO_LEVELS[s.stageIdx].id.split("-")[0], 10) || 1;
        setSelWorld(w);
        const firstIdx = ALL_MARIO_LEVELS.findIndex((lv) => lv.id.startsWith(`${w}-`));
        if (firstIdx >= 0) {
          setStartStage(firstIdx);
          startStageRef.current = firstIdx;
        }
      }
    }
  }, [phase]);

  // エンディング曲: 8-4 クリア画面 (最終ステージ) の表示中だけ Victory (本家
  // エンディング曲) をループする。画面を離れる・ミュートで止まる。
  useEffect(() => {
    if (phase === "clear" && clearInfo?.last && !muted) {
      startVictory();
    } else {
      stopVictory();
    }
    return () => stopVictory();
  }, [phase, clearInfo, muted]);

  // 協力プレイのネット受信 (ロビーで決まったセッションがあるときだけ)。
  // marioCoopNet.ts の購読は複数可 (Set)。ここで onPeerLeft を登録しても
  // ロビー側の onPeerLeft (待機画面へ戻る) は残る (統合で修正済み)。
  useEffect(() => {
    if (!coopRef.current) return;
    // ホスト: ゲストの入力 (6ビット) を input2 へ入れる。
    onInput((bits) => {
      const w = worldRef.current;
      if (!w || !w.coop || coopRoleRef.current !== "host") return;
      const inp = decodeMarioCoopInput(bits);
      w.input2 = { left: inp.left, right: inp.right, jump: inp.jump, run: inp.run, down: inp.down };
      if (inp.jumpQueued) {
        w.jumpQueued2 = true;
        // ジャンプ保持ホールドオーバー (B班診断 2026-11-26)：ゲストの短いタップでも
        // ホスト側で軽い重力が続くよう、jumpQueued 受信時から 200ms はボタンが
        // 押されているものとみなす。繰り返しパケットが届くたびに再セットされる。
        w.jumpHoldUntil2 = performance.now() + 200;
      }
    });
    // ゲスト: ホストのスナップショットを適用し、イベント分の SFX だけ鳴らす。
    onSnapshot((snap: unknown) => {
      let w = worldRef.current;
      if (!w || !w.coop || coopRoleRef.current !== "guest") return;
      const cs = snap as CoopSnapshot;
      if (!cs || typeof cs.seq !== "number" || !Array.isArray(cs.players)) return;
      // まだタイトルなら、最初のスナップショットで自動開始する
      // (ホストの stage-start を受け損ねた再参加時など)。
      if (phaseRef.current === "title") {
        // スナップショットには stageId が無いため、セッションの stageId を使う。
        coopStageIdRef.current = coopRef.current?.stageId ?? "1-1";
        startGame(0);
        w = worldRef.current;
        if (!w || !w.coop) return;
      }
      // P2 (ゲスト自身) の位置・速度は上書きしない (ローカル入力で滑らかに
      // 動いているため。ホスト位置への寄せは CoopP2Recon が 200ms かけて行う)。
      const res = applyCoopSnapshot(w, cs, lastSnapSeqRef.current, { skipPlayer2Pos: true });
      if (res.applied) {
        lastSnapSeqRef.current = cs.seq;
        lastSnapRef.current = cs;
        if (!coopInterpRef.current) coopInterpRef.current = createCoopGuestInterp();
        coopInterpRef.current.push(cs, Date.now());
        if (w.player2) {
          if (!coopP2ReconRef.current) coopP2ReconRef.current = createCoopP2Recon();
          coopP2ReconRef.current.onSnapshot(w.player2, cs.players[1]);
        }
        for (const ev of res.events) playCoopEventSfx(mutedRef.current, ev);
      }
    });
    // 離散イベント (ファイア・ポーズ・ステージ開始)。
    onEvent((evt) => {
      const w = worldRef.current;
      if (!w || !w.coop) return;
      if (evt.type === "fire" && coopRoleRef.current === "host") {
        w.fireQueued2 = true;
      } else if (evt.type === "pause" && coopRoleRef.current === "guest") {
        // ホストのポーズがゲストにも反映される。
        changePhase(evt.paused ? "paused" : "playing");
      } else if (evt.type === "stage-start" && coopRoleRef.current === "guest") {
        // stageId は協力ステージの ID のみ受け入れる。不明な ID だと
        // resolveStageSpec が 1-1 に寄せてしまい、ホストが進んでいないのに
        // ゲストだけ最初からになる。未知の ID はセッションの stageId を使う。
        const sid =
          typeof evt.stageId === "string" && COOP_LEVELS.some((l) => l.id === evt.stageId)
            ? evt.stageId
            : coopRef.current?.stageId ?? "1-1";
        if (phaseRef.current === "title") {
          coopStageIdRef.current = sid;
          startGame(0);
        } else if (
          (phaseRef.current === "playing" || phaseRef.current === "clear" || phaseRef.current === "gameover") &&
          sid !== coopStageIdRef.current
        ) {
          // ホストが次のステージへ進んだ (クリア画面の「次のステージ」等)。
          coopStageIdRef.current = sid;
          startGame(0);
        }
      }
    });
    // 相方の切断。
    onPeerLeft(() => {
      const w = worldRef.current;
      if (!w || !w.coop) return;
      if (coopRoleRef.current === "host") {
        // ゲスト切断 → ソロ継続 (player2 を消して通知)。
        w.player2 = null;
        w.coop.peerLeft = true;
        coopSetNotice(w, "相方が切断しました。ソロで続行します", 6);
      } else {
        // ホスト切断 → 最後のスナップショットから作り直してホストに昇格。
        const snap = lastSnapRef.current;
        if (!snap) return;
        const nw = rebuildWorldFromSnapshot(w.level.spec, snap, (spec: LevelSpec): World =>
          createWorld(spec, w.stageIdx, { score: snap.score, coins: snap.coinCount, lives: snap.lives }, mutedRef.current, undefined, undefined, {
            slot: 1,
            peerName: w.coop?.peerName ?? "相手",
          }),
        );
        nw.coop = { mode: "coop", slot: 1, peerName: w.coop.peerName, peerLeft: true };
        worldRef.current = nw;
        coopRoleRef.current = "host";
        setCoopRole("host");
        coopSetNotice(nw, "ホストが切断しました。あなたがホストになりました", 6);
      }
    });
  }, [startGame, changePhase]);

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
      worldRef.current = createMarioWorld(
        MARIO_LEVELS[0],
        0,
        { score: 0, coins: 0, lives: START_LIVES },
        mutedRef.current,
      );
    }

    let raf = 0;
    let last = performance.now();
    let acc = 0;
    // 協力プレイのネット送信タイマー (ホスト: 30Hz / ゲスト: 30Hz)。
    let snapAcc = 0;
    let inputAcc = 0;
    const loop = (now: number) => {
      // 固定タイムステップ (本家は 60fps 固定)。可変 dt だとジャンプの高さや
      // 加速がリフレッシュレートで変わってしまうため、1/60 秒ずつ進める。
      const frameDt = Math.min(0.1, (now - last) / 1000);
      last = now;
      acc += frameDt;
      let w = worldRef.current;
      if (w && phaseRef.current === "playing") {
        let steps = 0;
        while (acc >= STEP && steps < 5) {
          const cur = worldRef.current;
          if (!cur || phaseRef.current !== "playing") break;
          acc -= STEP;
          steps++;
          update(
            cur,
            STEP,
            (info) => {
              // ステージクリア (協力ではソロのセーブ・記録に触らない)。
              const total = cur.score;
              // 最終面は 8-4（既存の全クリ）と 9-4（真の全クリ）の2つ。
              // 8-4 の次は 9-1 だが、9ワールドはタイトル画面から選ぶので
              // ここでは次ステージへのセーブは書かず、タイトルへ戻す。
              const lastStage = cur.coop
                ? cur.stageIdx >= COOP_LEVELS.length - 1
                : cur.stageIdx === BASE_LAST_INDEX || cur.stageIdx === TRUE_CLEAR_INDEX;
              const trueClear = !cur.coop && cur.stageIdx === TRUE_CLEAR_INDEX;
              // 隠し 0-1 はボーナス面: クリア記録は残すが、次ステージのセーブは書かない
              // (次は 39 番目 = 存在しないため)。8-4/9-4 と同じくタイトルへ戻す。
              const isSecretStage = !cur.coop && cur.stageIdx === SECRET_STAGE_INDEX;
              if (!cur.coop) {
                markCleared(ALL_MARIO_LEVELS[cur.stageIdx].id);
                if (lastStage || isSecretStage) {
                  // 全クリ／真の全クリ: セーブを消す。
                  clearMarioSave();
                  setSave(null);
                } else {
                  // 次ステージの開始状態を保存する (スコア・残機・パワーアップを引き継ぎ)。
                  const next = cur.stageIdx + 1;
                  writeMarioSave({
                    stageIdx: next,
                    score: cur.score,
                    coins: cur.coinCount,
                    lives: cur.lives,
                    big: cur.player.big,
                    fire: cur.player.fire,
                    checkpoint: null,
                    timeLeft: ALL_MARIO_LEVELS[next].timeLimit,
                  });
                  setSave(loadMarioSave());
                }
              }
              setClearInfo({ ...info, total, last: lastStage, trueClear });
              // #13 (2026-12-11 日次スイープ): スコア記録は毎クリア時に同期するが、
              // 「win」は最終面クリア時のみ 1 ラン 1 回だけ報告する。以前は全ステージで
              // win (+30 XP) が付き、コンティニュー後のゲームオーバーで lose も付いて
              // 1 ランで 8 勝 + 1 敗になりえた。協力プレイは従来どおり報告しない。
              if (!cur.coop) {
                updateScoreRecord("mario:score", total);
                if (lastStage && total > 0 && !reportedRef.current) {
                  reportedRef.current = true;
                  reportGameResult("mario", "win", {
                    record: { key: "mario:score", value: total, lowerIsBetter: false },
                  });
                }
              }
              changePhase("clear");
            },
            () => {
              // 死亡アニメ終了
              cur.lives -= 1;
              if (cur.lives <= 0) {
                if (!cur.coop && cur.score > 0 && !reportedRef.current) {
                  reportedRef.current = true;
                  reportGameResult("mario", "lose", {
                    record: { key: "mario:score", value: cur.score, lowerIsBetter: false },
                  });
                }
                setGameOverScore(cur.score);
                setGameOverStage(cur.stageIdx);
                // ゲームオーバー: セーブを消す (ソロだけ)。
                if (!cur.coop) {
                  clearMarioSave();
                  setSave(null);
                }
                // 本家通り、死亡ジングルのあとにゲームオーバーのジングルが鳴る
                playSfx(cur.muted, "gameover");
                changePhase("gameover");
              } else {
                // 死亡時セーブ: 復活前の最新状態 (減った残機・スコア・チェックポイント) を残す。
                // 残り時間はその面の初期時間に戻す (196T N3。本家では死んだら時間がリセットされる)。
                // 協力では書かない (共有残機の復活はチェックポイントから。P2 も一緒に復活)。
                if (!cur.coop) saveMarioProgress(cur, { timeLeft: ALL_MARIO_LEVELS[cur.stageIdx].timeLimit });
                // チェックポイントを通過していればそこから復活する
                worldRef.current = createMarioWorld(
                  stageSpecOf(cur),
                  cur.stageIdx,
                  { score: cur.score, coins: cur.coinCount, lives: cur.lives, big: cur.player.big, fire: cur.player.fire },
                  cur.muted,
                  cur.checkpointHit ? { x: cur.respawnX, y: cur.respawnY } : undefined,
                );
                // N3 見直し: 復活後にチェックポイントセーブが再発火するよう保存済み位置を戻す。
                // (死亡時セーブはフル時間で書かれているので、復活直後の再保存もフル時間になる)
                savedCpRef.current = { stageIdx: -1, x: -1 };
              }
            },
            (toIdx) => {
              // ワープ土管: 指定ワールドの 1 面へ (スコア・コイン・残機は引き継ぐ)
              const nw = createMarioWorld(
                ALL_MARIO_LEVELS[toIdx],
                toIdx,
                { score: cur.score, coins: cur.coinCount, lives: cur.lives, big: cur.player.big, fire: cur.player.fire },
                cur.muted,
              );
              worldRef.current = nw;
              // ワープ先の進行も保存する (ソロだけ。協力では書かない)。
              if (!nw.coop) saveMarioProgress(nw);
            },
            () => {
              // コイン部屋へ (本家通り、残り時間は 400 秒にリセット。
              // 出るとき元の残り時間を復元する)
              const returnStage = cur.stageIdx;
              const exitX = cur.level.spec.coinExitX ?? 136;
              worldRef.current = createMarioWorld(
                COIN_ROOM_SPEC,
                returnStage,
                { score: cur.score, coins: cur.coinCount, lives: cur.lives, big: cur.player.big, fire: cur.player.fire },
                cur.muted,
                undefined,
                { stageIdx: returnStage, x: exitX, timeLeft: cur.timeLeft },
              );
            },
            () => {
              // コイン部屋の出口から元のステージへ戻る (残り時間を復元)
              const ret = cur.bonusReturn;
              if (!ret) return;
              worldRef.current = createMarioWorld(
                cur.coop ? COOP_LEVELS[ret.stageIdx] ?? ALL_MARIO_LEVELS[0] : ALL_MARIO_LEVELS[ret.stageIdx],
                ret.stageIdx,
                { score: cur.score, coins: cur.coinCount, lives: cur.lives, big: cur.player.big, fire: cur.player.fire, timeLeft: ret.timeLeft },
                cur.muted,
                { x: ret.x * TILE + 2 * TILE, y: GROUND_ROW * TILE - SMALL_H },
              );
            },
          );
        }
        if (steps === 5) acc = 0; // 遅れが溜まったら捨てる (スパイラル防止)
        w = worldRef.current ?? w;
        // チェックポイント通過時のオートセーブ (一度だけ。ソロだけ)。
        if (
          !w.coop &&
          w.checkpointHit &&
          (savedCpRef.current.stageIdx !== w.stageIdx || savedCpRef.current.x !== w.respawnX)
        ) {
          savedCpRef.current = { stageIdx: w.stageIdx, x: w.respawnX };
          saveMarioProgress(w);
        }
        // 協力プレイのネット送信 (ホスト: 30Hz スナップショット /
        // ゲスト: 30Hz 入力 + ファイアボタンの一撃をイベントで)。
        // ゲストも update() を回すが P1 の入力が無いため、P1・敵はローカルでは
        // 止まったままになる。BGM はスナップショットから syncBgm が鳴らし、
        // SFX はスナップショットの events 分だけ鳴らす。
        const cw = worldRef.current;
        // 協力ゲストの描画補間: 直近のスナップショット列から描画時刻
        // (約100ms前) のホスト状態を線形補間して P1・敵・カメラ等を滑らかに
        // 動かす。P2 (ゲスト自身) はリコンシリエーションで誤差を寄せる。
        // (旧方式の速度外挿は着地・バウンドでテレポートし、cameraX は
        // 毎スナップショット約20px跳んでいたため置き換えた。)
        if (cw && cw.coop && coopRoleRef.current === "guest" && coopInterpRef.current) {
          coopInterpRef.current.render(cw, Date.now());
          const p2r = cw.player2;
          if (p2r && coopP2ReconRef.current) coopP2ReconRef.current.step(p2r, frameDt);
        }
        if (cw && cw.coop) {
          if (coopRoleRef.current === "host") {
            snapAcc += frameDt;
            if (snapAcc >= 1 / COOP_SNAPSHOT_HZ) {
              snapAcc -= 1 / COOP_SNAPSHOT_HZ;
              sendSnapshot(serializeCoopSnapshot(cw));
            }
          } else {
            inputAcc += frameDt;
            // カクつき明けのバースト抑制 (B班診断 2026-11-26)：frameDt が溜まって
            // 2区間分を超えたら1区間分にクランプし、復帰直後の連射でサーバーの
            // 40/s レート制限に当たってジャンプのエッジが捨てられないようにする。
            if (inputAcc > 2 / COOP_INPUT_HZ) inputAcc = 1 / COOP_INPUT_HZ;
            if (inputAcc >= 1 / COOP_INPUT_HZ) {
              inputAcc -= 1 / COOP_INPUT_HZ;
              // ゲストは自分のキャラ (P2 = input2) の入力を送る。
              // jumpQueued/fireQueued は送信側ラッチから読む。World のフラグは
              // update() が既に消費しているため、ここで読むと常に false になる
              // (ジャンプ・ファイアがホストに届かない原因だった)。
              // FIX_B: jumpQueued はこのパケット + 次の4パケットに載せる (5重化・再送)。
              const jumpBit = coopJumpSendRef.current || coopJumpRepeatRef.current > 0;
              sendInput(encodeMarioCoopInput({ ...cw.input2, jumpQueued: jumpBit }));
              // ファイアボタンの一撃はビットに載らないのでイベントで送る。
              if (coopFireSendRef.current) sendEvent({ type: "fire" });
              if (coopJumpSendRef.current) {
                coopJumpSendRef.current = false;
              } else if (coopJumpRepeatRef.current > 0) {
                coopJumpRepeatRef.current -= 1;
              }
              coopFireSendRef.current = false;
              // FIX_A: ここで cw.jumpQueued2 / cw.fireQueued2 を消してはいけない。
              // update() がまだ消費していないフラグ (開始バナー 1.6s 中・シャボン玉中
              // に押したジャンプ) を消してしまい、ゲスト現地のジャンプだけが消える
              // (ホスト側は届いたビットで跳ぶため、両者の見え方が食い違う)。
              // World のフラグは update() の消費 (setJq(false)) に任せる。
            }
          }
        }
      } else {
        acc = 0; // 止まっている間は溜めない
      }
      // スナップショット用に World へ phase を写す (ゲストはこれで進行を知る)。
      if (w) w.phase = phaseRef.current;
      if (w) {
        // BGM (テーマ・スター・ハリーアップを毎フレーム同期)
        // 協力時は各クライアントがローカルで鳴らす。ゲストはホストの
        // ステージ開始 (stage-start イベント / 最初のスナップショット) で
        // playing になり、ここから鳴り始める。
        const theme: BgmTheme =
          w.level.spec.theme === "underground"
            ? "underworld"
            : w.level.spec.theme === "castle"
              ? "castle"
              : w.level.spec.theme === "water"
                ? "water"
                : "ground";
        syncBgm(
          mutedRef.current,
          theme,
          // 死亡・クリア・ボス撃破の演出中は BGM を止め、ジングル/ファンファーレだけ鳴らす (本家通り)
          phaseRef.current === "playing" &&
            (!w.player.dead || (w.player2 && !w.player2.dead)) &&
            !w.clearing &&
            !w.bossClear,
          w.player.star > 0 || (w.player2?.star ?? 0) > 0,
          w.timeLeft,
          // 196Z4: ポーズ中は BGM の位置を保持する (再開後に続きから鳴る)。
          phaseRef.current === "paused",
        );
      }
      if (w) draw(ctx, w, now / 1000, phaseRef.current);
      if (w) {
        const next = {
          score: w.score,
          coins: w.coinCount,
          lives: w.lives,
          time: Math.max(0, Math.ceil(w.timeLeft)),
          stage: stageSpecOf(w).id,
          combo: Math.max(w.stompChain, w.shellChain),
          flagWait:
            w.coop && w.coopFlag.started && !w.clearing ? Math.ceil(Math.max(0, w.coopFlag.tLeft)) : 0,
          notice: w.coopNotice ?? "",
        };
        const prev = hudRef.current;
        if (
          prev.score !== next.score ||
          prev.coins !== next.coins ||
          prev.lives !== next.lives ||
          prev.time !== next.time ||
          prev.stage !== next.stage ||
          prev.combo !== next.combo ||
          prev.flagWait !== next.flagWait ||
          prev.notice !== next.notice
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
      // 隠しコマンド (Team B: タイトル画面で ↑↑↓↓←→←→BA を入れると 0-1 が解放)。
      // 途中まで合っている間はキーを消費し、タイトル開始 (↑/Space/W) へ落とさない。
      // 外れたキーは通常処理へ (↑ だけならそのままスタートする)。
      if (phaseRef.current === "title" && !e.repeat && !coopRef.current) {
        const next = feedKonamiCode(konamiRef.current, e.code);
        if (next === -1) {
          konamiRef.current = 0;
          if (unlockSecretStage()) {
            setSecretUnlocked(true);
            setSecretMsg("✨ ひみつの あいことばが きいた！ 0-1「ひみつの もり」が あらわれた！");
            window.setTimeout(() => setSecretMsg(null), 6000);
          }
          return;
        }
        if (next > 0) {
          konamiRef.current = next;
          return;
        }
        konamiRef.current = 0;
      }
      if (e.code === "KeyP") {
        togglePause();
        return;
      }
      if (e.code === "Enter" || e.code === "Space" || e.code === "ArrowUp" || e.code === "KeyW") {
        // N12: タイトル・クリア・ゲームオーバー画面は Enter だけでなく
        // Space / ↑ / W でも進める (ジャンプキーで自然にスタートできる)。
        // プレイ中はここで止めず、下の switch (ジャンプ) へ落とす。
        const ph = phaseRef.current;
        if (ph === "title" || ph === "clear" || ph === "gameover") {
          if (e.repeat) return;
          // 協力時、ゲストは画面進行をしない (ホストの stage-start で進む)。
          if (coopRef.current && coopRoleRef.current === "guest") return;
          if (ph === "title") startGame(startStageRef.current);
          else if (ph === "clear") nextStage();
          else continueGame();
          return;
        }
      }
      const w = worldRef.current;
      if (!w || phaseRef.current !== "playing") return;
      // 協力時、ゲストのキーは自分のキャラ (P2 = input2) へ。
      const role = coopRoleRef.current;
      const inp = myInput(w, role);
      switch (e.code) {
        case "ArrowLeft":
        case "KeyA":
          inp.left = true;
          break;
        case "ArrowRight":
        case "KeyD":
          inp.right = true;
          break;
        case "ArrowUp":
        case "KeyW":
        case "Space":
          if (!e.repeat) {
            inp.jump = true;
            myJumpQueued(w, role, true);
            if (role === "guest") {
              coopJumpSendRef.current = true;
              coopJumpRepeatRef.current = 4; // FIX_B: 次の4パケットにも載せる (5重化。2026-11-26)
            }
          }
          break;
        case "ArrowDown":
        case "KeyS":
          inp.down = true;
          break;
        case "KeyX":
          // X は B ボタン: ダッシュ + ファイアボール (本家通り)。これまでダッシュは
          // Shift のみで X は火の玉だけだったため、ダッシュジャンプができなかった。
          inp.run = true;
          if (!e.repeat) {
            myFireQueued(w, role, true);
            if (role === "guest") coopFireSendRef.current = true;
          }
          break;
        case "ShiftLeft":
        case "ShiftRight":
          inp.run = true;
          break;
        default:
          break;
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      const w = worldRef.current;
      if (!w) return;
      const inp = myInput(w, coopRoleRef.current);
      switch (e.code) {
        case "ArrowLeft":
        case "KeyA":
          inp.left = false;
          break;
        case "ArrowRight":
        case "KeyD":
          inp.right = false;
          break;
        case "ArrowUp":
        case "KeyW":
        case "Space":
          inp.jump = false;
          // 本家通り、ジャンプの高さは重力の切り替えで決まる (速度を切らない)
          break;
        case "ArrowDown":
        case "KeyS":
          inp.down = false;
          break;
        case "KeyX":
          inp.run = false;
          break;
        case "ShiftLeft":
        case "ShiftRight":
          inp.run = false;
          break;
        default:
          break;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    // フォーカスを失ったとき (Alt+Tab など) は keyup が届かないため、
    // 押しっぱなしのキーが残らないよう入力を全てクリアする
    const onBlur = () => {
      const w = worldRef.current;
      if (!w) return;
      const role = coopRoleRef.current;
      const inp = myInput(w, role);
      inp.left = false;
      inp.right = false;
      inp.jump = false;
      inp.run = false;
      inp.down = false;
      myJumpQueued(w, role, false);
      // 送信側ラッチも落とす (フォーカス復帰時に古いジャンプが送られないように)。
      coopJumpSendRef.current = false;
      coopJumpRepeatRef.current = 0;
      coopFireSendRef.current = false;
    };
    window.addEventListener("blur", onBlur);
    // N13c: タブ切り替えでは window blur が発火しないことがある (モバイルなど)。
    // 隠れたときは入力をクリアし、AudioContext を止める。戻ったときは再開し、
    // BGM の予約時刻を前に戻して溜まった音符の一気鳴りを防ぐ。196U。
    const onVisibilityChange = () => {
      if (document.hidden) {
        const w = worldRef.current;
        if (w) {
          const role = coopRoleRef.current;
          const inp = myInput(w, role);
          inp.left = false;
          inp.right = false;
          inp.jump = false;
          inp.run = false;
          inp.down = false;
          myJumpQueued(w, role, false);
        }
        // 送信側ラッチも落とす (復帰時に古いジャンプが送られないように)。
        coopJumpSendRef.current = false;
        coopJumpRepeatRef.current = 0;
        coopFireSendRef.current = false;
        if (audioCtx && audioCtx.state === "running") void audioCtx.suspend();
      } else {
        ensureAudio();
        snapBgmForward();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      cancelAnimationFrame(raf);
      // サウンド調査 2026-11-19: 画面を離れても BGM が鳴り続けないよう全て止める。
      stopBgm();
      stopFanfare();
      stopClearFanfare();
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [changePhase, startGame, nextStage, togglePause, markCleared, continueGame, createMarioWorld]);

  const blurButton = (e: ReactMouseEvent<HTMLButtonElement>) => {
    e.currentTarget.blur();
  };

  return (
    <div ref={wrapRef} className="mx-auto w-full max-w-3xl">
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
            {/* 196Z4: コンボ表示 (踏み・甲羅の連続キルが 2 以上のときだけ)。 */}
            {hud.combo >= 2 && (
              <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-md bg-amber-400/90 px-1.5 py-0.5 text-xs font-bold text-slate-900">
                コンボ ×{hud.combo}
              </span>
            )}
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
            {/* フルスクリーン (B班 2026-11-26): HUD 右端。Fキーでも切り替え可。 */}
            <FullscreenButton isFullscreen={isFullscreen} isSupported={isSupported} onToggle={toggleFullscreen} />
          </div>
        </div>

        {/* 協力プレイ中の表示 (ロビーから coop props があるときだけ) */}
        {coop && (
          <div className="mb-2 flex flex-wrap items-center gap-2 text-xs">
            <span className="rounded-md bg-emerald-500/90 px-2 py-0.5 font-bold text-white">
              協力プレイ
            </span>
            <span>あなた: {coop.slot === 1 ? "マリオ (P1・ホスト)" : "ルイージ (P2・ゲスト)"}</span>
            <span>相方: {coop.peerName}</span>
            {hud.flagWait > 0 && (
              <span className="rounded-md bg-yellow-400/90 px-2 py-0.5 font-bold text-slate-900">
                旗で待機中 {hud.flagWait}秒
              </span>
            )}
            {hud.notice && <span className="font-bold text-yellow-200">{hud.notice}</span>}
          </div>
        )}

        {/* キャンバス + オーバーレイ */}
        <div className="relative overflow-hidden rounded-xl">
          <canvas
            ref={canvasRef}
            className="block h-auto w-full touch-none select-none"
            style={{ aspectRatio: "2 / 1" }}
          />

          {phase === "title" && (
            <div className="absolute inset-0 overflow-y-auto overscroll-contain bg-black/55">
              <div className="m-auto flex min-h-full w-full flex-col items-center justify-center gap-2 p-3 text-center">
                {/* B班: タイトル文字が1文字ずつ弾んで現れる (craft-title-letter。色は従来の黄色のまま)。 */}
                <h2 className="text-3xl font-black tracking-wide text-yellow-300 drop-shadow" aria-label="マリオブラザーズ">
                  {"マリオブラザーズ".split("").map((ch, i) => (
                    <span key={i} className="craft-title-letter" style={{ animationDelay: `${i * 60}ms` }} aria-hidden="true">
                      {ch}
                    </span>
                  ))}
                </h2>
                <p className="text-sm text-white/85">
                  8ワールド・全{MARIO_LEVELS.length}ステージを駆け抜けよう！敵を踏んで、コインを集めて、旗を目指せ。城ではクッパを倒そう！全クリすると9ワールドが開くよ！
                </p>
                {/* スタートボタン (スクロールなしで見えるよう、タイトルの直下に置く) */}
                <div className="flex flex-wrap items-center justify-center gap-2">
                  {save && !coop && (
                    <button
                      type="button"
                      onClick={(e) => {
                        resumeGame(save);
                        blurButton(e);
                      }}
                      className="rounded-xl bg-green-500 px-8 py-2.5 text-lg font-black shadow-lg hover:bg-green-400"
                    >
                      ▶ つづきから
                    </button>
                  )}
                  {coop && coopRole === "guest" ? (
                    <p className="rounded-xl bg-white/10 px-8 py-2.5 text-lg font-black text-white/80">
                      ホストの開始を待っています…
                    </p>
                  ) : (
                    <button
                      type="button"
                      onClick={(e) => {
                        startGame(startStage);
                        blurButton(e);
                      }}
                      className="rounded-xl bg-red-500 px-8 py-2.5 text-lg font-black shadow-lg hover:bg-red-400"
                    >
                      {save ? "▶ はじめから" : "▶ スタート"}
                    </button>
                  )}
                </div>
                {save && !coop && (
                  <p className="text-xs text-white/70">
                    {ALL_MARIO_LEVELS[save.stageIdx].id}
                    {save.checkpoint ? "（チェックポイント）" : "（ステージ最初）"}・スコア {save.score}・残機 {save.lives}
                    {save.fire ? "・ファイア" : save.big ? "・大きい" : ""}
                  </p>
                )}
                <div className="flex flex-wrap items-center justify-center gap-1.5">
                  {MARIO_LEVELS.map((lv, i) =>
                    lv.id.startsWith(`${selWorld}-`) ? (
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
                            ? "bg-yellow-400 text-black ring-2 ring-white ring-2 ring-white"
                            : "bg-white/15 hover:bg-white/25"
                        }`}
                      >
                        {lv.id}
                        {lv.id.endsWith("-4") && " 🏰"}
                        {cleared.includes(lv.id) && (
                          <span
                            className="absolute -right-1.5 -top-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-green-500 text-xs font-black text-white"
                            title="クリア済み"
                          >
                            ✓
                          </span>
                        )}
                      </button>
                    ) : null,
                  )}
                </div>
                <p className="text-xs text-white/75">
                  {cleared.filter((id) => BASE_LEVEL_IDS.includes(id)).length > 0
                    ? `クリア済み: ${cleared.filter((id) => BASE_LEVEL_IDS.includes(id)).join("・")} (${countBaseCleared(cleared)}/${BASE_LEVEL_COUNT})`
                    : "まだクリアしたステージはありません"}
                </p>
                {/* 9ワールド（全クリ後の次のレベル）。未解放のときは鍵付きで表示する。 */}
                {!coop && (
                  <div className="w-full max-w-md rounded-lg bg-white/10 px-3 py-2">
                    {isNextWorldUnlocked(cleared) ? (
                      <>
                        <p className="text-xs font-black text-yellow-300">
                          🌟 9ワールド解放！全クリおめでとう！
                        </p>
                        <div className="mt-1.5 flex flex-wrap items-center justify-center gap-1.5">
                          {NEXT_WORLD_LEVELS.map((lv, i) => {
                            const idx = BASE_LEVEL_COUNT + i;
                            return (
                              <button
                                key={lv.id}
                                type="button"
                                onClick={(e) => {
                                  setStartStage(idx);
                                  startStageRef.current = idx;
                                  blurButton(e);
                                }}
                                className={`relative rounded-lg px-2.5 py-1 text-xs font-bold ${
                                  startStage === idx
                                    ? "bg-yellow-400 text-black ring-2 ring-white ring-2 ring-white"
                                    : "bg-white/15 hover:bg-white/25"
                                }`}
                              >
                                {lv.id}
                                {lv.id.endsWith("-4") && " 🏰"}
                                {cleared.includes(lv.id) && (
                                  <span
                                    className="absolute -right-1.5 -top-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-green-500 text-xs font-black text-white"
                                    title="クリア済み"
                                  >
                                    ✓
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                        <p className="mt-1 text-xs text-white/75">
                          {filterNextWorldCleared(cleared).length > 0
                            ? `9ワールド クリア済み: ${filterNextWorldCleared(cleared).join("・")} (${filterNextWorldCleared(cleared).length}/4)`
                            : "9ワールドは激ムズ！キノコは各面1個だけだよ"}
                        </p>
                      </>
                    ) : (
                      <>
                        <p className="text-xs font-black text-white/70">🔒 9ワールド</p>
                        <p className="mt-0.5 text-xs text-white/75">
                          {NEXT_WORLD_LOCK_HINT}（あと{nextWorldRemainingCount(cleared)}面・
                          {countBaseCleared(cleared)}/{BASE_LEVEL_COUNT}）
                        </p>
                      </>
                    )}
                  </div>
                )}
                {/* 隠しステージ 0-1 (Team B)。解放済みのときだけボタンが出る。
                    未解放のときは答えを書かないヒントだけ出す。 */}
                {!coop && (
                  <div className="w-full max-w-md rounded-lg bg-white/10 px-3 py-2">
                    {secretUnlocked || cleared.includes(SECRET_STAGE_ID) ? (
                      <>
                        <p className="text-xs font-black text-yellow-300">✨ ひみつのステージ 0-1</p>
                        <div className="mt-1.5 flex flex-wrap items-center justify-center gap-1.5">
                          <button
                            key={SECRET_STAGE_ID}
                            type="button"
                            onClick={(e) => {
                              setStartStage(SECRET_STAGE_INDEX);
                              startStageRef.current = SECRET_STAGE_INDEX;
                              blurButton(e);
                            }}
                            className={`relative rounded-lg px-2.5 py-1 text-xs font-bold ${
                              startStage === SECRET_STAGE_INDEX
                                ? "bg-yellow-400 text-black ring-2 ring-white ring-2 ring-white"
                                : "bg-white/15 hover:bg-white/25"
                            }`}
                          >
                            0-1
                            {cleared.includes(SECRET_STAGE_ID) && (
                              <span
                                className="absolute -right-1.5 -top-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-green-500 text-xs font-black text-white"
                                title="クリア済み"
                              >
                                ✓
                              </span>
                            )}
                          </button>
                        </div>
                        <p className="mt-1 text-xs text-white/75">0-1「ひみつの もり」・夜の森の激ムズ面</p>
                      </>
                    ) : (
                      <p className="text-xs text-white/75">{SECRET_HINTS[0]}</p>
                    )}
                  </div>
                )}
                {secretMsg && (
                  <p className="w-full max-w-md rounded-lg bg-yellow-400/20 px-3 py-2 text-xs font-black text-yellow-300">
                    {secretMsg}
                  </p>
                )}
                {/* 協力プレイ中は相手とステージを表示する (エンジン班の配線まで表示だけ)。 */}
                {coop && (
                  <p className="rounded-full bg-green-500/25 px-3 py-1 text-xs font-black text-green-300">
                    👥 協力プレイ中 (P{coop.slot}・ステージ {coop.stageId}・相手: {coop.peerName})
                  </p>
                )}
                {/* オンライン協力プレイ (ロビーを開く。タイトル描画への追加のみ)。 */}
                {onOpenCoopLobby && (
                  <button
                    type="button"
                    onClick={(e) => {
                      onOpenCoopLobby();
                      blurButton(e);
                    }}
                    className="rounded-xl bg-sky-500 px-8 py-2.5 text-lg font-black shadow-lg hover:bg-sky-400"
                  >
                    👥 オンライン協力プレイ
                  </button>
                )}
                {/* BGM 試聴・あそびかた (たたんでおく。開かなくても遊べる) */}
                <details className="w-full max-w-md rounded-lg bg-white/10 px-3 py-1.5 text-left">
                  <summary className="cursor-pointer text-center text-xs font-bold text-white/80">
                    ♪ BGMをきく・あそびかた
                  </summary>
                  <div className="mt-2 flex flex-col items-center gap-2 text-center">
                {/* BGM 試聴 (196U サウンドショーケース。タイトル画面で各テーマを聴ける。ミュート中は無効) */}
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <span className="text-xs font-bold text-white/70">♪ BGMをきく</span>
                  {(
                    [
                      ["ground", "地上"],
                      ["underworld", "地下"],
                      ["castle", "城"],
                      ["water", "水中"],
                      ["star", "スター"],
                    ] as const
                  ).map(([t, label]) => (
                    <button
                      key={t}
                      type="button"
                      disabled={muted}
                      onClick={(e) => {
                        playTitleBgm(t);
                        blurButton(e);
                      }}
                      className={`rounded-full px-3 py-1 text-xs font-bold disabled:opacity-40 ${
                        titleBgm === t ? "bg-yellow-400 text-black ring-2 ring-white ring-2 ring-white" : "bg-white/15 text-white hover:bg-white/25"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                  {titleBgm && (
                    <button
                      type="button"
                      onClick={(e) => {
                        stopTitleBgm();
                        blurButton(e);
                      }}
                      className="rounded-full bg-white/15 px-3 py-1 text-xs font-bold text-white hover:bg-white/25"
                    >
                      ⏹ 止める
                    </button>
                  )}
                </div>
                <p className="text-xs text-white/75">♪ 音が出ないときは、上の「🔊 音オン」ボタンが「🔇 音オフ」になっていないか確認してね</p>
                <p className="text-xs leading-relaxed text-white/70">
                  ←→ / A D: 移動　Space / W / ↑: ジャンプ（長押しで高くジャンプ）
                  <br />
                  X / Shift: ダッシュ（Bボタン）　X: ファイアボール（ファイアマリオ時）　↓: 土管に入る
                  <br />
                  P: 一時停止　？ブロックは下から叩くとコイン！Fブロックでファイア、★ブロックでスター！
                  <br />
                  キノコを取ると大きくなって1回だけ耐えられるよ。ワープ土管に入ると別のワールドへ行けるよ。
                </p>
                <p className="text-xs text-white/70">※ファンメイドのオリジナル描画ゲームです</p>
                  </div>
                </details>
              </div>
            </div>
          )}

          {phase === "paused" && (
            <div className="absolute inset-0 overflow-y-auto overscroll-contain bg-black/55">
              <div className="m-auto flex min-h-full w-full flex-col items-center justify-center gap-3 p-4">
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
                {!(coop && coopRole === "guest") && (
                  <button
                    type="button"
                    onClick={(e) => {
                      restartStage();
                      blurButton(e);
                    }}
                    className="rounded-xl bg-white/15 px-6 py-2 font-black hover:bg-white/25"
                  >
                    🔁 ランを最初から
                  </button>
                )}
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
                <p className="text-xs text-white/75">Pキーでも再開できます</p>
              </div>
            </div>
          )}

          {phase === "clear" && clearInfo && (
            <div className="absolute inset-0 flex flex-col items-center gap-3 overflow-y-auto overscroll-contain p-3 text-center [justify-content:safe_center]">
              {/* B班: クリア時は紙吹雪 (1回だけ落下)。 */}
              <Confetti />
              <h2 className="text-3xl font-black text-yellow-300">
                {clearInfo.trueClear
                  ? "🌟 真の全クリ！ピーチ姫を救った！"
                  : clearInfo.last
                    ? "👑 ピーチ姫を救った！"
                    : "ステージクリア！"}
              </h2>
              {clearInfo.last && (
                <p className="text-sm text-white/85">
                  {coop
                    ? "協力ステージ全6面制覇！ありがとうマリオ！"
                    : clearInfo.trueClear
                      ? `9ワールド制覇！全${BASE_LEVEL_COUNT + NEXT_WORLD_LEVELS.length}ステージ完全制覇！ありがとうマリオ！★実績「真のマリオマスター」を獲得！`
                      : `8ワールド・全${MARIO_LEVELS.length}ステージ制覇！ありがとうマリオ！`}
                </p>
              )}
              <div className="text-sm leading-relaxed">
                <p>旗の高さボーナス: +{clearInfo.heightBonus}</p>
                <p>タイムボーナス: +{clearInfo.timeBonus}</p>
                <p className="mt-1 text-lg font-bold">
                  スコア: <CountUp value={clearInfo.total} />
                </p>
              </div>
              {coop && coopRole === "guest" ? (
                <p className="rounded-xl bg-white/10 px-6 py-2 font-black text-white/80">
                  ホストが次のステージへ進めます…
                </p>
              ) : (
                <button
                  type="button"
                  onClick={(e) => {
                    nextStage();
                    blurButton(e);
                  }}
                  className="rounded-xl bg-green-500 px-6 py-2 font-black hover:bg-green-400"
                >
                  {clearInfo.last && !coop ? "タイトルへ戻る" : "次のステージへ ▶"}
                </button>
              )}
            </div>
          )}

          {phase === "gameover" && (
            <div className="absolute inset-0 flex flex-col items-center gap-3 overflow-y-auto overscroll-contain p-3 text-center [justify-content:safe_center]">
              <h2 className="text-3xl font-black text-red-400">ゲームオーバー</h2>
              <p className="text-sm">
                スコア: <CountUp value={gameOverScore} />
              </p>
              <div className="flex gap-2">
                {coop && coopRole === "guest" ? (
                  <p className="text-sm font-bold text-white/80">ホストが進めます…</p>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={(e) => {
                        continueGame();
                        blurButton(e);
                      }}
                      className="rounded-xl bg-green-500 px-6 py-2 font-black hover:bg-green-400"
                    >
                      コンティニュー
                    </button>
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
                  </>
                )}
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
              <p className="text-xs text-white/75">
                {coop
                  ? "コンティニュー: このステージから再開 (スコア引き継ぎ)"
                  : `コンティニュー: ワールド ${parseInt(ALL_MARIO_LEVELS[gameOverStage].id.split("-")[0], 10) || 1}-1 から再開 (スコア引き継ぎ)`}
              </p>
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

        <p className="mt-2 text-center text-xs leading-relaxed text-white/75">
          ←→ / A D: 移動　Space / W / ↑: ジャンプ（長押しで高く）　X / Shift: ダッシュ（Bボタン）　X: 火の玉　↓: 土管
          <br />
          緑の旗のチェックポイントを越えると、やられてもそこから再開できるよ。城ではクッパを倒すか斧に触れよう。
        </p>
      </div>
    </div>
  );
}

// ---- テスト用エクスポート (親のプローブ統合用。画面側の挙動は変えない) ----
export { createWorld, update, updatePlayer, resolveStageSpec, stageSpecOf };
