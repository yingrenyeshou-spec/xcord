"use client";

import { stillHeld } from "@/lib/marioKeys";
import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { reportGameResult, updateScoreRecord } from "@/lib/gameStats";
import { useFullscreen } from "@/lib/useFullscreen";
import FullscreenButton from "@/components/FullscreenButton";
import {
  TILE,
  LEVEL_ROWS,
  GROUND_ROW,
  MARIO3_LEVELS,
  ENEMY_SIZE3,
  buildLevel3,
  stageIndexById3,
  type BuiltLevel3,
  type EnemyKind3,
  type LevelSpec3,
  type LevelTheme3,
} from "@/lib/mario3Levels";
import { MARIO3_BGM_DATA, MARIO3_HURRY_FACTOR, type Mario3BgmTheme } from "@/lib/mario3Bgm";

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
const STAR_TIME = 6; // スターの無敵時間 (秒) (2026-11-25: 10→6。スターを短くして難易度上げ)
/** タイマーの進み方 (本家通り。1 タイマー秒 = 0.4 実秒。400 秒 = 160 実秒)。
 *  出典: MarioWiki「400 seconds on the timer is equal to 160 seconds in real time」、
 *  TASVideos (24F ごとにタイマーが 1 減る)。 */
const TIMER_RATE = 2.5;
const BOOMBOOM_HP = 3; // ブンブンを倒すのに必要な踏み・火の玉の数 (本家通り 3)
const SMALL_H = 28;
const BIG_H = 50;
const PLAYER_W = 22;
const START_LIVES = 5; // 開始残機 (本家は 3 だが、ユーザーの「3 機は難しすぎる」を受けて 5 に)
const COINS_PER_1UP = 150; // 2026-11-25: 100→150。1UP を遠くする (アイテムを減らす)
/** 敵の速度・攻撃性の倍率 (2026-11-24 システム班: ユーザーの「簡単すぎる」を受け、
 *  歩行型 60→72px/s・キラー 150→180px/s など約 +20%。即死は作らない範囲)。
 *  歩行型の基準速度は createWorld の baseVx、卵の着地速度・テレサの追尾などは
 *  各所でこの倍率を掛ける。 */
const ENEMY_SPEED_MULT = 1.35; // 2026-11-25: 1.2→1.35。敵の速度 +35% (難易度上げ)
/** Pメーター (SMB3 の核。2026-11-24 システム班)。
 *  タヌキマリオが最高速 (RUN_MAX の 97% 以上) で地上を走り続けると溜まり、
 *  P_METER_FILL_TIME 秒で満タン。満タンでジャンプすると飛行に入る。
 *  飛行中はジャンプ長押しで上昇し、Pメーターは P_METER_DRAIN_FLY /秒で減る。
 *  地上で最高速を出していない間は P_METER_DECAY /秒で減る。 */
const P_METER_FILL_TIME = 3.5; // 満タンまでの最高速走行時間 (秒)。300px/s × 3.5s = 1050px ≒ 33タイル (2026-11-25: 2.5→3.5。タヌキ飛行まで長くして難易度上げ)
const P_METER_DRAIN_FLY = 0.22; // 飛行中の減少 (/秒)。満タンから約 4.5 秒飛べる
const P_METER_DECAY = 0.35; // 地上で最高速でないときの減少 (/秒)
const FLY_RISE_ACCEL = 4500; // 飛行中の上昇加速 (px/s²)。落下重力 gFall (4050) を上回る必要がある。
// 900 では重力に負けて vy が 0 を割り、jumpHeld が切れて gFall になり急降下した
// (プローブで検出。2026-11-24)。4500 ならジャンプ長押し中は -160px/s で安定上昇する。
const FLY_RISE_MAX = 160; // 飛行中の上昇最高速 (px/s)
const FLY_FALL_MAX = 140; // 飛行中の下降最高速 (ジャンプを離したときのゆっくり落下)
/** アイテム庫 (SMB3。2026-11-24 システム班): パワーアップを 1 つだけストックし、
 *  Cキー (タッチボタン 📦) で任意のタイミングで使う。スター・1UP は即時効果のため庫に入らない。 */
type StockKind = "mushroom" | "fire" | "leaf";
/** ?・M ブロックのパワーアップ出現率 (2026-11-24 システム班: 「アイテム多すぎる」を受け、
 *  パワーアップ状態で M ブロックを叩いたとき、半分はコインになる。旧: 常にファイアフラワー)。 */
const POWERUP_COIN_CHANCE = 0.75; // 2026-11-25: 0.5→0.75。? ブロックを減らした分、コイン経由のパワーアップ出現率を上げる
/** 3 枚揃いの花火 (2026-11-24 システム班: 6+6 発 → 10+10 発に増量し、1 発 +1000 点)。 */
const FIREWORK_PER_WAVE = 10;
const FIREWORK_INTERVAL = 0.35;
const FIREWORK_PTS = 1000;
/** 踏みつけ・甲羅キルのコンボ得点 (本家通り。10 連鎖で 1UP)。 */
const COMBO_PTS = [100, 200, 400, 500, 800, 1000, 2000, 4000, 5000, 8000];
/** ゴールカード (SMB3)。ゴールボックスのルーレットで出るカード。
 *  カード自体の得点: キノコ 1000 / フラワー 2000 / スター 4000。
 *  3 枚揃うとボーナス残機: バラバラ 1UP / キノコ 2UP / フラワー 3UP / スター 5UP。
 *  出典: MarioWiki「Goal (Super Mario Bros. 3)」「Card」。 */
export type GoalCard = "mushroom" | "flower" | "star";
const GOAL_CARD_PTS: Record<GoalCard, number> = { mushroom: 1000, flower: 2000, star: 4000 };
const GOAL_CARD_BONUS: Record<GoalCard, number> = { mushroom: 2, flower: 3, star: 5 };
const GOAL_CARDS: GoalCard[] = ["mushroom", "flower", "star"];
/** ゴールボックスの大きさ (px)。本家は 1 マス強の黒い箱。 */
const GOAL_BOX_W = 40;
const GOAL_BOX_H = 56;
/** ルーレットの切り替え間隔 (秒)。本家は高速で切り替わる。 */
const GOAL_ROULETTE_INTERVAL = 0.09;

type Phase = "title" | "playing" | "paused" | "clear" | "gameover";

/** 動く足場 (リフト) の実行時エンティティ。196Z4。SMB1 と同じ仕組み。 */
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
  raccoon: boolean; // タヌキマリオ (スーパーこのは。しっぽ攻撃 + ゆっくり落下)
  tailSpinT: number; // しっぽ回転の残り時間 (秒)。0 より大きい間は攻撃判定あり
  tailSpinCd: number; // しっぽ回転のクールダウン (秒)
  pMeter: number; // Pメーター (0〜1。タヌキのみ溜まる。1 で飛行可)
  flying: boolean; // Pメーター満タンで飛行中 (ジャンプ長押しで上昇)
  pFullShown: boolean; // Pメーター満タンの表示を出したか (1 回だけ出す用)
  prevRun: boolean; // 前フレームにダッシュボタンが押されていたか (しっぽ回転のエッジ検出用)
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
  crouching: boolean; // しゃがみ中 (下キー。大きいマリオは当たり判定が 1 タイルまで低くなる)
  runningSpeed: boolean; // 本家の RunningSpeed (粘着性。1.75 px/f 以上でセット)
  climbing: boolean; // ツタ登り中 (重力なし。ジャンプキーで上、下キーで下)
  climbX: number; // 登っているツタの中心 x (px)
  standLift: LiftEnt | null; // 乗っているリフト (196Z4)。乗っている間はリフトと一緒に動く。
  safeX: number; // 最後に立っていた安全な地面の x (穴に落ちたときの復帰位置)
  safeY: number; // 最後に立っていた安全な地面の足の y (穴に落ちたときの復帰位置)
}

interface Enemy {
  kind: EnemyKind3;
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
  kind: "mushroom" | "fire" | "star" | "oneup" | "leaf"; // キノコ / ファイアフラワー / スター / 1UPキノコ / スーパーこのは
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
  falling: boolean; // 倒されて倒れ込む最中 (ブンブンは溶岩に落ちない)
  t: number;
  hammerT: number;
  fireT: number;
  jumpT: number;
  spinT: number; // ブンブンの甲羅回転の残り時間 (秒)。0 より大きい間は無敵でダメージを与えない
  spinCd: number; // 甲羅回転までのクールダウン (秒)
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

interface World {
  level: BuiltLevel3;
  grid: string[]; // 書き換え可能なコピー
  player: Player;
  enemies: Enemy[];
  firebars: FirebarEnt[]; // ファイアバー (城ステージ)
  lifts: LiftEnt[]; // 動く足場 (196Z4)
  mushrooms: Mushroom[];
  fireballs: Fireball[];
  bossShots: BossShot[];
  boss: Boss | null;
  bossClear: { t: number } | null; // クッパ撃破・斧クリアの演出中
  warping: { toWorld: number; t: number } | null; // ワープ土管に入った
  // (SMB3 にはコイン部屋がないため、SMB1 の coinRoom / bonusExit / bonusReturn は持たない)
  fireCooldown: number;
  swimT: number;
  podobooT: number; // 次のポドブー出現までの時間 (城ステージ)
  multiHits: Map<string, { left: number; t0: number }>; // 複数コインブロックの残り枚数・開始時刻 (hard2)
  cannonT: number[]; // キラー砲台ごとの次の発射までの時間 (hard2)
  fireQueued: boolean;
  runT: number; // B を離してからのダッシュ猶予 (本家は 9F)
  timeUp: boolean; // タイムアップで死んだ (TIME UP 表示用)
  fireworks: { x: number; y: number; t: number }[]; // 旗クリア時の花火
  fireworkT: number; // 次の花火までの時間
  fireworkLeft: number; // 残りの花火の数
  // (SMB3 では使わない: 城に入る演出はなく、ゴールボックスでクリアする)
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
  goalBoxPx: number; // ゴールボックスの x (px)。level.goalBoxPx のコピー (毎フレーム参照するため)。ボス面は -1
  respawnX: number; // チェックポイント (未通過ならスタート地点) の x (px)
  respawnY: number; // チェックポイント (未通過ならスタート地点) の y (px)
  checkpointHit: boolean; // チェックポイントを通過したか
  time: number;
  stageT: number;
  respawnSafeT: number; // チェックポイント復活直後の敵アクティブ化の猶予 (秒)。0 になるまで画面内の敵も動かない。
  clearing: boolean;
  clearT: number;
  clearPhase: number; // 0: カードが飛び出す, 1: タイムボーナスを数える, 2: 終了待ち
  cardFlyT: number; // カードの飛び出しアニメの時間 (秒)
  goalCard: GoalCard | null; // 今のステージで獲得したカード
  goalRoulette: GoalCard; // ルーレットの現在の表示
  goalSpinT: number; // ルーレットの切り替えタイマー
  goalActive: boolean; // ルーレットが回っているか (ゴールに近づくと回り始める)
  cards: GoalCard[]; // これまでに集めたカード (3 枚でボーナス残機。セーブにも保存)
  cardBonus: number; // 3 枚揃ったときのボーナス残機 (0 = まだ揃っていない)
  cardBonusCards: GoalCard[]; // ボーナス判定に使った 3 枚 (表示用)
  goalFlashT: number; // 3 枚揃いの画面フラッシュの残り時間 (C ラウンド)
  goalThreeSame: boolean; // 3 枚同じカードが揃ったか (花火の第2波用。C ラウンド)
  fireworkWave: number; // 3 枚揃いの花火の波 (0 = 第1波、1 = 第2波済み。C ラウンド)
  clearTimeStart: number; // クリア開始時の残り時間 (タイムボーナス計算用)
  clearTick: number; // タイムボーナスのカウントダウン用タイマー
  touchY: number;
  stompChain: number;
  input: { left: boolean; right: boolean; jump: boolean; run: boolean; down: boolean };
  jumpQueued: boolean;
  stockQueued: boolean; // アイテム庫の使用ボタン (Cキー / 📦ボタン) が押された
  stock: StockKind | null; // アイテム庫 (1 つだけストック。M-05 の一部)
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
  | "thud" // ドッスンの着地音 (低いドン)
  | "explode" // ボムへいの爆発音 (ノイズの破裂)
  | "tick" // ゴールルーレットの切り替え音 (196Z4。短いカチッという音)
  | "goalcard" // ゴールボックスのカード確定音 (C ラウンド。明るい4音アルペジオ)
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
    case "tink":
      tone(ctx, 1800, 0.05, "square", 0.06);
      tone(ctx, 1200, 0.05, "square", 0.05, undefined, 0.05);
      break;
    case "thud":
      // ドッスンの着地音 (低いドン。100Hz→60Hz の下降スイープ + ノイズ)
      tone(ctx, 100, 0.18, "triangle", 0.12, 60);
      noise(ctx, 0.12, 0.08, 400);
      break;
    case "explode":
      // ボムへいの爆発音 (大きなノイズの破裂 + 低いドン)
      noise(ctx, 0.4, 0.15, 900);
      tone(ctx, 120, 0.3, "triangle", 0.12, 50);
      break;
    case "tick":
      // 196Z4: ゴールルーレットの切り替え音。短いカチッという矩形波 (1200Hz・0.03秒)。
      tone(ctx, 1200, 0.03, "square", 0.04);
      break;
    case "goalcard":
      // C ラウンド: ゴールボックスのカード確定音。明るい4音アルペジオ (C5→E5→G5→C6)。
      tone(ctx, 523, 0.08, "square", 0.08);
      tone(ctx, 659, 0.08, "square", 0.08, undefined, 0.08);
      tone(ctx, 784, 0.08, "square", 0.08, undefined, 0.16);
      tone(ctx, 1047, 0.2, "square", 0.08, undefined, 0.24);
      break;
  }
}

// ---- BGM (WebAudio でチップチューン合成。音声ファイルは使わない) ----
// 全 8 テーマは Southbird 氏の SMB3 逆アセンブル (PRG/prg031.asm・
// prg028.asm・prg029.asm) からデコードした SMB3 専用データ
// (src/lib/mario3Bgm.ts。196Z4)。各テーマは NES の 4 チャンネル
// (square 2 = メロディ、square 1 = ハーモニー、triangle = ベース、
// noise = ドラム) のイベント列 [MIDI, フレーム数] を並べたもの (MIDI 0 = 休符。
// noise は [種別, フレーム数] で 0=無音・1=短・2=強・3=長)。1 フレーム = 1/60 秒。
// 以前は SMB1 の曲 (Xkeeper0/smb1 デコード) を流用していたが、2026-11-19 の
// 配線で SMB3 の 8 テーマに置き換えた。形式は SMB1 の BGM_DATA と同じ
// [MIDI, 長さ(F)] 平坦配列 + 平坦ループ index のため、プレイヤー
// (bgmTick / bgmFrameSec / bgmTriDurSec / startBgm / syncBgm) はそのまま使える。
// ハリー係数・ループ index は必ず SMB3 のものを使うこと。SMB1 の値
// (地上ハリー 2/3・地上 sq2 ループ 14) を流用してはいけない
// (SMB3 地上はハリー 5/6・sq2 ループ 32)。
type BgmTheme = Mario3BgmTheme;

/** BGM のイベント列とループ位置 (SMB3)。mario3Bgm.ts のエイリアス。 */
const BGM_DATA = MARIO3_BGM_DATA;
/** ハリーアップ (残り 100 秒未満) のテンポ倍率 (SMB3。テーマごとに違う)。 */
const HURRY_FACTOR = MARIO3_HURRY_FACTOR;

/** 本家 SMB3 でアスレチック曲が流れるタイプのステージ。
 * xcord のステージは本家の再構成 (ファンメイド) のため番号対応ではなく、
 * 空中の足場ジャンプが中心の 2 面を指定する (1-3 そらのさんぽみち /
 * 2-3 とげとげの空。出典: Mario Wiki「Athletic BGM」は precise jumping を
 * 要する面で流れる)。 */
const ATHLETIC_STAGE_IDS: ReadonlySet<string> = new Set(["1-3", "2-3"]);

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
    raccoon: false,
    tailSpinT: 0,
    tailSpinCd: 0,
    pMeter: 0,
    flying: false,
    pFullShown: false,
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
    prevRun: false,
    prevY: 0,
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
const SAVE_KEY = "xcord:mario3:save:v1";
const SAVE_VERSION = 1;

/** ミュート設定の保存キー (サウンド調査 2026-11-19: リロードしてもミュートが残る)。 */
const MUTED_KEY = "xcord:mario3:muted";

/** オートセーブの内容。checkpoint が null ならステージ最初から再開する。 */
type MarioSave = {
  v: number;
  stageIdx: number;
  score: number;
  coins: number;
  lives: number;
  big: boolean;
  fire: boolean;
  raccoon: boolean;
  stock?: StockKind | null; // アイテム庫 (旧セーブには無いので任意。無い場合は null 扱い)
  cards: GoalCard[];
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
    const raccoon = o.raccoon === true;
    const stockRaw = o.stock;
    const stock: StockKind | null =
      stockRaw === "mushroom" || stockRaw === "fire" || stockRaw === "leaf" ? stockRaw : null;
    const cardsRaw = Array.isArray(o.cards) ? o.cards : [];
    const cards: GoalCard[] = cardsRaw.filter(
      (c): c is GoalCard => c === "mushroom" || c === "flower" || c === "star",
    );
    const timeLeft = o.timeLeft;
    if (typeof stageIdx !== "number" || !Number.isInteger(stageIdx) || stageIdx < 0 || stageIdx >= MARIO3_LEVELS.length) return null;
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
      raccoon,
      stock,
      cards,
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
    raccoon: w.player.raccoon,
    stock: w.stock,
    cards: w.cards,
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

/** ステージ開始時の持ち越し (スコア・コイン・残機 + パワーアップ状態・残り時間・アイテム庫)。 */
interface Carry {
  score: number;
  coins: number;
  lives: number;
  big?: boolean;
  fire?: boolean;
  raccoon?: boolean;
  stock?: StockKind | null;
  cards?: GoalCard[];
  timeLeft?: number;
}

function createWorld(
  spec: LevelSpec3,
  stageIdx: number,
  carry: Carry,
  muted: boolean,
  respawn?: { x: number; y: number },
): World {
  const level = buildLevel3(spec);
  const swim = level.spec.theme === "water";
  const enemies: Enemy[] = level.enemies
    .map((e) => {
      const size = ENEMY_SIZE3[e.kind];
      // 本家通り、歩行型の敵は全て 0.5 px/f = 60 px/s (SMBDIS NormalXSpdData $f8)。
      // 2026-11-24 難易度アップ: ENEMY_SPEED_MULT (1.2 倍) で 72 px/s にしている。
      // パックン・ジュゲム・ハンマー・ゲッソーはその場に留まるので 0。
      // キラーは砲台から左へ 150 px/s で飛ぶ (hard2)。
      // ドッスン・テレサ・ドカンもその場に留まる (ドッスンは落下、テレサは追尾)。
      const baseVx =
        e.kind === "piranha" || e.kind === "lakitu" || e.kind === "hammer" || e.kind === "blooper" ||
        e.kind === "thwomp" || e.kind === "boo"
          ? 0
          : e.kind === "bullet"
            ? -150 * ENEMY_SPEED_MULT // キラー 150→180px/s
            : -60 * ENEMY_SPEED_MULT; // 歩行型 60→72px/s (約 +20%)
      // 水中の敵 (地上の敵) はゆっくり。プクプク・ゲッソー・空飛ぶプクプクは水中の生き物なのでそのまま。
      const vx =
        e.kind === "cheep" || e.kind === "blooper" || e.kind === "flycheep"
          ? baseVx
          : swim
            ? baseVx * 0.5
            : baseVx;
      // 巨大な敵 (ワールド4「巨大」。buildLevel3 が giant を引き継ぎ済み)。
      // w/h を 2 倍にし、足 (歩行型・パックン)・中心 (飛行型) がずれないよう位置も補正する。
      // ドッスン・ジュゲムは上端基準なので位置はそのまま。
      const gw = e.giant ? size.w * 2 : size.w;
      const gh = e.giant ? size.h * 2 : size.h;
      const gx = e.giant && e.kind !== "lakitu" ? e.x - size.w / 2 : e.x;
      const gy = !e.giant
        ? e.y
        : e.kind === "lakitu" || e.kind === "thwomp"
          ? e.y
          : e.kind === "flyer" || e.kind === "cheep" || e.kind === "blooper" || e.kind === "flycheep"
            ? e.y - size.h / 2
            : e.y - size.h;
      return {
        kind: e.kind,
        x: gx,
        y: gy,
        vx,
        vy: 0,
        w: gw,
        h: gh,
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
    // 160px だと亀 (72px/s) が無敵 2 秒の切れる 0.9 秒後に到達してしまい、まだリスキルされた。
    .filter((en) => !respawn || Math.abs(en.x - respawn.x) >= 320);
  const coins: CoinEnt[] = level.coins.map((c, i) => ({ x: c.x, y: c.y, taken: false, phase: i * 0.35 }));
  const player = makePlayer(respawn ? respawn.x : level.spawnX, respawn ? respawn.y : level.spawnY);
  if (respawn) player.invuln = 2; // 復活直後の無敵 (本家の復活時無敵に相当。点滅表示は描画側で対応済み)
  if (carry.big || carry.fire) {
    // パワーアップ状態を引き継ぐ (ワープ・コイン部屋でも大きく・ファイアのまま)
    player.big = true;
    player.h = BIG_H;
    player.y -= BIG_H - SMALL_H;
  }
  if (carry.fire) player.fire = true;
  if (carry.raccoon) {
    // タヌキ状態を引き継ぐ (大きく・タヌキのまま)
    player.big = true;
    player.h = BIG_H;
    player.y -= BIG_H - SMALL_H;
    player.raccoon = true;
  }
  return {
    level,
    grid: [...level.grid],
    player,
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
          // ブンブン (SMB3 のとりでボス)。部屋の左端で待機し、3 回踏むか火の玉 3 発で倒す。
          x: level.spec.boss.roomStart * TILE + TILE,
          y: (GROUND_ROW - 1) * TILE - 44,
          vx: 0,
          vy: 0,
          w: 42,
          h: 44,
          hp: BOOMBOOM_HP,
          alive: true,
          active: false,
          falling: false,
          t: 0,
          hammerT: 0,
          fireT: 0,
          jumpT: 2,
          spinT: 0,
          spinCd: 1.5,
          flash: 0,
        }
      : null,
    bossClear: null,
    warping: null,
    fireCooldown: 0,
    swimT: 0,
    podobooT: 2,
    multiHits: new Map(),
    cannonT: (spec.cannons ?? []).map(() => 1 + Math.random() * 1.5),
    fireQueued: false,
    stockQueued: false,
    stock: carry.stock ?? null, // アイテム庫はステージをまたいで引き継ぐ
    runT: 0,
    timeUp: false,
    fireworks: [],
    fireworkT: 0,
    fireworkLeft: 0,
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
    goalBoxPx: level.goalBoxPx,
    respawnX: respawn ? respawn.x : level.spawnX,
    respawnY: respawn ? respawn.y : level.spawnY,
    checkpointHit: !!respawn,
    time: 0,
    stageT: respawn ? 2 : 0, // チェックポイント復活では開始バナーを出さない
    respawnSafeT: respawn ? 2.5 : 0, // チェックポイント復活直後は 2.5 秒間、敵をアクティブ化しない (リスキル防止)
    clearing: false,
    clearT: 0,
    clearPhase: 0,
    cardFlyT: 0,
    goalCard: null,
    goalRoulette: "mushroom",
    goalSpinT: 0,
    goalActive: false,
    cards: carry.cards ? [...carry.cards] : [],
    cardBonus: 0,
    cardBonusCards: [],
    goalFlashT: 0,
    goalThreeSame: false,
    fireworkWave: 0,
    clearTimeStart: 0,
    clearTick: 0,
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
    ch === "F" || ch === "S" || ch === "C" || ch === "Q" || ch === "J" || ch === "K"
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

/** 溶岩の列か (城・闇テーマで、地面行に地面がない列)。城の穴と橋の下が溶岩。
 *  闇 (ワールド8) も本家通り溶岩の世界なので同じ扱い。 */
function isLavaColumn(w: World, tx: number): boolean {
  const theme = w.level.spec.theme;
  if (theme !== "castle" && theme !== "dark") return false;
  return tileAt(w, tx, GROUND_ROW) !== "#";
}

/** 溶岩に触れているか (足が溶岩の水面より下で、中心の列が溶岩)。
 *  地上の穴は死なない仕様 (ユーザーの決定) だが、城・闇の溶岩だけは死ぬ。 */
function inLava(w: World, x: number, y: number, w2: number, h2: number): boolean {
  if (y + h2 <= GROUND_ROW * TILE + 4) return false;
  const txc = Math.floor((x + w2 / 2) / TILE);
  return isLavaColumn(w, txc);
}

/** 敵が溶岩に触れたら蒸気を上げて消す (城・闇ステージのみ)。 */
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

function collectCoin(w: World, x: number, y: number) {
  w.coinCount += 1;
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

function spawnPowerUp(w: World, tx: number, ty: number, kind: "mushroom" | "fire" | "star" | "oneup" | "leaf") {
  w.mushrooms.push({
    kind,
    x: tx * TILE + 3,
    y: ty * TILE - 4, // ブロックの中からせり上がる
    // ファイアフラワー・このはは出現位置で静止する (本家通り)。キノコ・スター・1UP は歩く。
    vx: kind === "fire" || kind === "leaf" ? 0 : 90,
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

/** アイテム庫の使用 (Cキー / 📦ボタン。SMB3 のアイテム庫。2026-11-24 システム班)。
 *  キノコ: 小さいときだけ大きくなる (大きいときは使えない・消費しない)。
 *  ファイアフラワー: 小さくても大きく+ファイアになる。タヌキ→ファイアに変わる。
 *  このは: 小さくても大きく+タヌキになる。ファイア→タヌキに変わる。 */
function useStockItem(w: World): void {
  const p = w.player;
  const kind = w.stock;
  if (!kind || p.dead || w.clearing || w.bossClear) return;
  if (kind === "mushroom") {
    if (p.big) {
      w.texts.push({ x: p.x + p.w / 2, y: p.y - 20, text: "今は使えない！", life: 1.0, color: "#ffffff" });
      return; // 消費しない
    }
    p.big = true;
    if (p.crouching) {
      p.y -= CROUCH_H - SMALL_H;
      p.h = CROUCH_H;
    } else {
      p.y -= BIG_H - SMALL_H;
      p.h = BIG_H;
    }
    w.texts.push({ x: p.x + p.w / 2, y: p.y - 20, text: "キノコを使った！", life: 1.2, color: "#ff8fb0" });
  } else if (kind === "fire") {
    if (!p.big) {
      p.big = true;
      if (p.crouching) {
        p.y -= CROUCH_H - SMALL_H;
        p.h = CROUCH_H;
      } else {
        p.y -= BIG_H - SMALL_H;
        p.h = BIG_H;
      }
    }
    p.fire = true;
    p.raccoon = false;
    w.texts.push({ x: p.x + p.w / 2, y: p.y - 20, text: "ファイアマリオ！", life: 1.2, color: "#ff7b1c" });
  } else {
    // leaf
    if (!p.big) {
      p.big = true;
      if (p.crouching) {
        p.y -= CROUCH_H - SMALL_H;
        p.h = CROUCH_H;
      } else {
        p.y -= BIG_H - SMALL_H;
        p.h = BIG_H;
      }
    }
    p.raccoon = true;
    p.fire = false;
    w.texts.push({ x: p.x + p.w / 2, y: p.y - 20, text: "タヌキマリオ！", life: 1.2, color: "#f59e0b" });
  }
  w.stock = null;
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
    // 本家通り、キノコブロックの中身はマリオの状態で決まる。
    // 小さいときはキノコ、大きいときはファイアフラワー。
    // 2026-11-24: 「アイテム多すぎる」を受け、パワーアップ状態のときは
    // 半分 (POWERUP_COIN_CHANCE) はコインになる (ファイアフラワーの乱獲を抑える)。
    // 小さいときは変わらずキノコ (序盤の救済は残す)。
    setTile(w, tx, ty, "U");
    w.bumps.push({ tx, ty, t: 0 });
    if (p.big && Math.random() < POWERUP_COIN_CHANCE) {
      w.pops.push({ x: tx * TILE + TILE / 2, y: ty * TILE - 8, vy: -420, t: 0 });
      collectCoin(w, tx * TILE + TILE / 2, ty * TILE - 10);
    } else {
      spawnPowerUp(w, tx, ty, p.big ? "fire" : "mushroom");
    }
  } else if (ch === "F") {
    setTile(w, tx, ty, "U");
    w.bumps.push({ tx, ty, t: 0 });
    spawnPowerUp(w, tx, ty, "fire");
  } else if (ch === "S") {
    setTile(w, tx, ty, "U");
    w.bumps.push({ tx, ty, t: 0 });
    spawnPowerUp(w, tx, ty, "star");
  } else if (ch === "L") {
    // スーパーこのはブロック (SMB3)。取るとタヌキマリオになる。
    setTile(w, tx, ty, "U");
    w.bumps.push({ tx, ty, t: 0 });
    spawnPowerUp(w, tx, ty, "leaf");
  } else if (ch === "N") {
    // 音符ブロック (SMB3)。下から叩いても跳ねない (上に乗ると大きく跳ねる)。
    w.bumps.push({ tx, ty, t: 0 });
    playSfx(w.muted, "bump");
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

/** ポドブー (城・闇の溶岩から飛び出す火の玉。本家通り、踏めない・火の玉が効かない・スターのみ倒せる)。
 *  画面内の溶岩の列からランダムに 1 体、初速 -800 で打ち上げる (約 3.2 タイルの高さまで飛ぶ)。 */
function spawnPodoboo(w: World) {
  const theme = w.level.spec.theme;
  if (theme !== "castle" && theme !== "dark") return;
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

/** 敵を踏んだときの処理。 */
function stompEnemy(w: World, e: Enemy) {
  const p = w.player;
  const bounce = w.input.jump ? -480 : -300;
  // トゲゾー・ゲッソー・ポドブーは踏めない (本家通り、踏むとダメージ)
  if (e.kind === "spiny" || e.kind === "blooper" || e.kind === "podoboo") {
    hurtPlayer(w);
    // 小マリオで踏んで死んだ場合、死亡ジャンプ (-560) を上書きしない
    if (!p.dead) p.vy = -320;
    return;
  }
  // テレサ・ドッスンは踏めない (本家通り、踏むとダメージ)
  if (e.kind === "boo" || e.kind === "thwomp") {
    hurtPlayer(w);
    if (!p.dead) p.vy = -320;
    return;
  }
  // ボムへい: 踏むと点滅し、1.2 秒後に爆発する (本家通り)
  if (e.kind === "bobomb" && e.state === 0) {
    e.state = 1;
    e.t2 = 1.2;
    e.vx = 0;
    addScore(w, 100, e.x + e.w / 2, e.y, "+100");
    playSfx(w.muted, "stomp");
    p.vy = bounce;
    return;
  }
  // カロン: 踏むとバラバラになり、2 秒後に復活する (本家通り)
  if (e.kind === "drybones" && e.state === 0) {
    e.state = 1;
    e.t2 = 2;
    e.vx = 0;
    addScore(w, 100, e.x + e.w / 2, e.y, "+100");
    playSfx(w.muted, "stomp");
    p.vy = bounce;
    return;
  }
  // バラバラのカロンは踏めない (すり抜ける)
  if (e.kind === "drybones" && e.state === 1) {
    p.vy = bounce;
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
  // パタクリボーは踏むと羽が取れてクリボーになる (本家通り)
  if (e.kind === "paragoomba") {
    e.kind = "goomba";
    e.vx = e.vx >= 0 ? -60 : 60;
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
  const p = w.player;
  if (p.invuln > 0 || p.dead) return;
  if (p.star > 0) return; // スター無敵中はダメージなし
  // ダメージを受けたら飛行終了・Pメーター消滅 (本家通り、飛行はダメージで解ける)
  p.flying = false;
  p.pMeter = 0;
  p.pFullShown = false;
  if (p.fire) {
    // ファイアマリオ → 大きいマリオに格下げ (小さくならない)
    p.fire = false;
    p.invuln = 2;
    playSfx(w.muted, "shrink");
  } else if (p.raccoon) {
    // タヌキマリオ → 大きいマリオに格下げ (しっぽを失う)
    p.raccoon = false;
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
    die(w);
  }
}

/** 穴に落ちたときの救済 (地上の穴は死なない仕様。ユーザーの決定)。
 *  最後に立っていた安全な地面に戻し、パワーアップを1段階失う + 2秒無敵。
 *  ライフは減らない。城・闇の溶岩は対象外 (inLava が先に die を呼ぶため、
 *  ここには来ない)。 */
function pitRescue(w: World, p: Player): void {
  if (p.dead || w.clearing || w.bossClear) return;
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
    } else if (p.raccoon) {
      p.raccoon = false;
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
  // 穴に落ちたら飛行終了・Pメーター消滅 (救済後も飛び続けられない)
  p.flying = false;
  p.pMeter = 0;
  p.pFullShown = false;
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
  w.texts.push({
    x: sx,
    y: feetY - 72,
    text: "穴に落ちた！",
    life: 1.2,
    color: "#ffd54f",
  });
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

/** ゴールボックスに触れた。ルーレットを止めてカードを獲得し、クリア演出へ。
 *  本家 SMB3 通り、カードは触れた瞬間に表示されていたもの。
 *  3 枚揃うとボーナス残機 (バラバラ 1UP / キノコ 2UP / フラワー 3UP / スター 5UP)。
 *  3 枚同じなら花火が上がる (本家はカードの形の花火)。 */
function startClear(w: World) {
  if (w.clearing) return;
  w.clearing = true;
  w.clearT = 0;
  w.clearPhase = 0;
  w.cardFlyT = 0;
  const p = w.player;
  w.touchY = p.y;
  p.x = w.goalBoxPx - p.w - 2; // ゴールボックスの左側にくっつく
  p.vx = 0;
  p.vy = 0;
  // ルーレットを今の表示で止めて、そのカードを獲得
  const card = w.goalRoulette;
  w.goalCard = card;
  w.goalActive = false;
  w.cards = [...w.cards, card];
  w.cardBonus = 0;
  w.cardBonusCards = [];
  addScore(w, GOAL_CARD_PTS[card], w.goalBoxPx + GOAL_BOX_W / 2, GROUND_ROW * TILE - GOAL_BOX_H - 8, `+${GOAL_CARD_PTS[card]}`);
  w.clearTimeStart = w.timeLeft;
  w.clearTick = 0;
  if (w.cards.length >= 3) {
    // 3 枚揃った。ボーナス残機を加算し、カードをリセット
    const three = w.cards.slice(-3);
    const allSame = three.every((c) => c === three[0]);
    const bonus = allSame ? GOAL_CARD_BONUS[three[0]] : 1;
    w.cardBonus = bonus;
    w.cardBonusCards = three;
    w.lives = Math.min(99, w.lives + bonus);
    w.cards = w.cards.slice(0, -3);
    if (allSame) {
      // 3 枚同じなら花火 (本家通り、カードの形の花火が上がる)。
      // 2026-11-24: 祝い感アップで 6 発 → FIREWORK_PER_WAVE (10) 発に増量 (第2波も 10 発)。
      w.fireworkLeft = FIREWORK_PER_WAVE;
      w.fireworkT = 0.6;
      // C ラウンド: 3 枚揃いのフラッシュ + 花火の第2波
      w.goalFlashT = 0.6;
      w.goalThreeSame = true;
      w.fireworkWave = 0;
    }
  }
  // C ラウンド: ルーレット停止の強調。カード確定のファンファーレ + ゴールボックスからキラキラ
  playSfx(w.muted, "goalcard");
  for (let i = 0; i < 14; i++) {
    w.particles.push({
      x: w.goalBoxPx + GOAL_BOX_W / 2 + (Math.random() - 0.5) * 60,
      y: GROUND_ROW * TILE - GOAL_BOX_H + (Math.random() - 0.5) * 40,
      vx: (Math.random() - 0.5) * 160,
      vy: -Math.random() * 220 - 40,
      life: 0.7,
      maxLife: 0.7,
      size: 3,
      color: ["#ffd94a", "#ff8fb0", "#69f0ae", "#40c4ff"][i % 4],
      grav: 300,
    });
  }
  playSfx(w.muted, "clear");
}

function finishClear(w: World): { heightBonus: number; timeBonus: number } {
  // カードの得点 (startClear で加算済み) とタイムボーナス (演出中に換算済み。残り時間 × 50)。
  const heightBonus = w.goalCard ? GOAL_CARD_PTS[w.goalCard] : 0;
  const timeBonus = Math.max(0, Math.round((w.clearTimeStart - w.timeLeft) * 50));
  return { heightBonus, timeBonus };
}

/** ブンブンを倒す (3 回踏む or 火の玉 3 発 or スター接触)。倒れ込んでクリア演出へ。 */
function killBoomBoom(w: World) {
  const b = w.boss;
  if (!b || !b.alive || b.hp > 0) return;
  addScore(w, 5000, b.x + b.w / 2, b.y, "+5000");
  startBossClear(w);
}

/** ブンブン撃破: ブンブンを倒れ込ませてクリア演出へ (SMB3 のとりでクリア)。 */
function startBossClear(w: World) {
  if (w.bossClear) return;
  if (w.boss && w.boss.alive) w.boss.falling = true;
  w.bossClear = { t: 0 };
  w.player.invuln = 2;
  // 城クリアはコースクリアとは別のファンファーレ (本家の World Clear)
  playSfx(w.muted, "worldclear");
}

function finishBossClear(w: World): { heightBonus: number; timeBonus: number } {
  const timeBonus = Math.max(0, Math.ceil(w.timeLeft)) * 50;
  const heightBonus = 5000; // ブンブン撃破ボーナス
  w.score += heightBonus + timeBonus;
  return { heightBonus, timeBonus };
}

/** ブンブンの行動 (SMB3 のとりでボス)。
 *  部屋を左右に歩き、たまにジャンプし、ときどき無敵の甲羅回転で突っ込む。
 *  踏むと 1 ダメージ (回転中は踏めない)。3 回踏むか火の玉 3 発で倒せる。
 *  出典: MarioWiki「Boom Boom」。 */
function updateBoss(w: World, dt: number) {
  const b = w.boss;
  if (!b || !b.alive || w.bossClear) return;
  const spec = w.level.spec.boss;
  if (!spec) return;
  const p = w.player;
  b.t += dt;
  if (b.flash > 0) b.flash -= dt;
  if (!b.active) {
    // プレイヤーが部屋に入るまで待機
    if (p.x > (spec.roomStart - 4) * TILE) b.active = true;
    else return;
  }
  if (b.falling) {
    b.vy = Math.min(b.vy + GRAV_ITEM * dt, MAX_FALL);
    b.y += b.vy * dt;
    if (b.y > LEVEL_ROWS * TILE + 80) b.alive = false;
    return;
  }
  // 部屋を左右に歩く (難易度 2 は速い)。2026-11-24 難易度アップ: 65→78 / 85→102 (約 +20%)
  const speed = spec.difficulty >= 2 ? 102 : 78;
  if (b.vx === 0) b.vx = -speed;
  if (b.x < spec.roomStart * TILE + 4) b.vx = speed;
  if (b.x + b.w > spec.roomEnd * TILE - 4) b.vx = -speed;
  // たまにジャンプ
  b.jumpT -= dt;
  if (b.jumpT <= 0) {
    b.jumpT = 2.2 + Math.random() * 1.6;
    if (b.vy === 0) b.vy = -400;
  }
  // 甲羅回転 (無敵で突っ込む)。回転中は歩行速度の 2.2 倍で移動
  if (b.spinT > 0) {
    b.spinT -= dt;
    b.vx = (b.vx > 0 ? 1 : -1) * speed * 2.2;
    if (b.x < spec.roomStart * TILE + 4) b.vx = speed * 2.2;
    if (b.x + b.w > spec.roomEnd * TILE - 4) b.vx = -speed * 2.2;
  } else {
    b.spinCd -= dt;
    if (b.spinCd <= 0) {
      b.spinT = 0.7;
      b.spinCd = 2.5 + Math.random() * 1.5;
      playSfx(w.muted, "pop");
    }
  }
  b.vy = Math.min(b.vy + GRAV_ITEM * dt, MAX_FALL);
  moveX(w, b, dt);
  moveY(w, b, dt);
  // プレイヤーとの接触
  if (rectsOverlap(p.x, p.y, p.w, p.h, b.x, b.y, b.w, b.h)) {
    if (p.star > 0) {
      b.hp = 0;
      killBoomBoom(w);
    } else if (b.spinT > 0) {
      // 回転中は踏めない。触れたらダメージ
      hurtPlayer(w);
      if (!p.dead) p.vy = -320;
    } else if (p.vy > 0 && p.y + p.h - b.y < 22) {
      // 上から踏む (本家通り、ブンブンは踏んで倒す)
      b.hp -= 1;
      b.flash = 0.25;
      p.vy = -560;
      addScore(w, 1000, b.x + b.w / 2, b.y, "+1000");
      playSfx(w.muted, "stomp");
      if (b.hp <= 0) killBoomBoom(w);
    } else {
      hurtPlayer(w);
      if (!p.dead) p.vy = -320; // 少し跳ね返す
    }
  }
}

/** ファイアバーの更新。腕を回し、火の玉がプレイヤーに触れたらダメージ。
 *  腕に沿って 16px 間隔に火の玉を並べ、円 vs プレイヤー矩形で判定する。
 *  スター無敵中は hurtPlayer が弾く (敵接触と同じ扱い)。 */
function updateFirebars(w: World, dt: number) {
  const p = w.player;
  if (p.dead) return;
  for (const f of w.firebars) {
    f.angle += f.speed * f.dir * dt;
    for (let d = 16; d <= f.len; d += 16) {
      const bx = f.cx + Math.cos(f.angle) * d;
      const by = f.cy + Math.sin(f.angle) * d;
      const nx = Math.max(p.x, Math.min(bx, p.x + p.w));
      const ny = Math.max(p.y, Math.min(by, p.y + p.h));
      const dx = bx - nx;
      const dy = by - ny;
      if (dx * dx + dy * dy < 10 * 10) {
        hurtPlayer(w);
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
  if (w.respawnSafeT > 0) w.respawnSafeT -= dt;
  updateFx(w, dt);
  const p = w.player;

  // 死亡アニメ
  if (p.dead) {
    p.deadT += dt;
    p.vy = Math.min(p.vy + GRAV_ITEM * dt, MAX_FALL);
    p.y += p.vy * dt;
    if (p.deadT > 2.4) onDeath();
    return;
  }

  // クリア演出 (ゴールボックス)
  if (w.clearing) {
    w.clearT += dt;
    // 花火 (カード 3 枚揃いのボーナス時。本家通り、花火はカードの形になる)
    if (w.fireworkLeft > 0) {
      w.fireworkT -= dt;
      if (w.fireworkT <= 0) {
        w.fireworkT = FIREWORK_INTERVAL;
        w.fireworkLeft -= 1;
        const fx = w.goalBoxPx + (Math.random() - 0.5) * 260;
        const fy = 60 + Math.random() * 120;
        w.fireworks.push({ x: fx, y: fy, t: 0 });
        addScore(w, FIREWORK_PTS, fx, fy, `+${FIREWORK_PTS}`);
        playSfx(w.muted, "pop");
        // 花火の破裂に合わせてキラキラを散らす (祝い感アップ)
        for (let i = 0; i < 10; i++) {
          w.particles.push({
            x: fx,
            y: fy,
            vx: (Math.random() - 0.5) * 260,
            vy: (Math.random() - 0.5) * 260,
            life: 0.6,
            maxLife: 0.6,
            size: 3,
            color: ["#ffd94a", "#ff8fb0", "#69f0ae", "#40c4ff", "#ffffff"][i % 5],
            grav: 120,
          });
        }
      }
    } else if (w.goalThreeSame && w.fireworkWave === 0) {
      // C ラウンド: 3 枚揃いの花火は第2波 (第1波の 10 発が終わったらもう 10 発)
      w.fireworkWave = 1;
      w.fireworkLeft = FIREWORK_PER_WAVE;
      w.fireworkT = 0.3;
    }
    if (w.goalFlashT > 0) w.goalFlashT -= dt; // 3 枚揃いのフラッシュ
    for (const fw of w.fireworks) fw.t += dt;
    w.fireworks = w.fireworks.filter((fw) => fw.t < 0.9);
    if (w.clearPhase === 0) {
      // カードが箱から飛び出す (1 秒間、箱の上に大きく表示される)
      w.cardFlyT += dt;
      if (w.clearT > 1.0) {
        w.clearPhase = 1;
        w.clearT = 0;
      }
    } else if (w.clearPhase === 1) {
      // タイムボーナスを数える (本家通り、残り時間 × 50。1 秒あたり 25 秒分を換算)
      if (w.timeLeft > 0) {
        w.clearTick += dt;
        while (w.clearTick >= 0.04 && w.timeLeft > 0) {
          w.clearTick -= 0.04;
          w.timeLeft -= 1;
          w.score += 50;
          if (Math.floor(w.timeLeft) % 5 === 0) playSfx(w.muted, "coin");
        }
      }
      if (w.timeLeft <= 0) {
        w.clearPhase = 2;
        w.clearT = 0;
      }
    } else if (w.clearT > 0.9) {
      onClear(finishClear(w));
    }
    return;
  }

  // ブンブン撃破後の演出 (部屋の右端まで滑ってクリア)
  if (w.bossClear) {
    w.bossClear.t += dt;
    const spec = w.level.spec.boss;
    const targetX = spec ? spec.roomEnd * TILE - p.w - 8 : p.x + 200;
    p.vy = 0;
    p.x = Math.min(targetX, p.x + 400 * dt);
    p.runPhase += dt * 10;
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
    updateFx(w, dt);
    if (w.warping.t > 1.0) {
      const to = w.warping.toWorld;
      w.warping = null;
      onWarp(stageIndexById3(`${to}-1`));
    }
    return;
  }

  // 196Z4: リフトを進める (プレイヤー物理の前に動かし、運搬量 dx/dy を決める)。
  updateLifts(w, dt);

  // タイマー (本家通り、タイマー表示の 1 秒 = 0.4 実秒で進む)
  w.timeLeft -= dt * TIMER_RATE;
  // ポドブー: 城・闇ステージで溶岩から定期的に飛び出す
  const themeNow = w.level.spec.theme;
  if ((themeNow === "castle" || themeNow === "dark") && !p.dead && !w.clearing && !w.bossClear) {
    w.podobooT -= dt;
    if (w.podobooT <= 0) {
      w.podobooT = 1.7 + Math.random() * 1.2; // 難易度アップ (旧 2.0+1.5。約 15% 頻繁に)
      spawnPodoboo(w);
    }
  }
  // キラー砲台 (hard2): 砲台が画面内にある間、2.2〜3.0 秒ごとにキラーを左へ発射する。
  // 画面内のキラーは 6 体まで (弾幕になりすぎないよう)。
  if (!p.dead && !w.clearing && !w.bossClear) {
    const cannons = w.level.spec.cannons ?? [];
    for (let ci = 0; ci < cannons.length; ci++) {
      const c = cannons[ci];
      const cx = c.x * TILE;
      if (cx < w.cameraX - 64 || cx > w.cameraX + VIEW_W + 64) continue;
      w.cannonT[ci] -= dt;
      if (w.cannonT[ci] <= 0) {
        w.cannonT[ci] = 1.9 + Math.random() * 0.7; // 難易度アップ (旧 2.2+0.8)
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
    die(w, true);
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

  // 横移動 (本家の摩擦テーブル通り)。加速はゆっくりで、離すと滑り、
  // 逆方向に入力するとスキッド (2 倍のブレーキ + 土煙)。
  const inp = w.input;
  const swim = w.level.spec.theme === "water";
  // タヌキマリオ: ダッシュボタンを押すとしっぽを回して攻撃する (SMB3)。
  if (p.tailSpinT > 0) p.tailSpinT -= dt;
  if (p.tailSpinCd > 0) p.tailSpinCd -= dt;
  const runPressed = inp.run && !p.prevRun;
  p.prevRun = inp.run;
  if (p.raccoon && runPressed && p.tailSpinCd <= 0 && !p.crouching) {
    p.tailSpinT = 0.35;
    p.tailSpinCd = 0.6;
    playSfx(w.muted, "pop");
  }
  if (p.raccoon && p.tailSpinT > 0) {
    // しっぽの攻撃判定: 前方 48px の敵を倒す (ドッスン・ポドブーは倒せない)
    const tx0 = p.facing > 0 ? p.x + p.w - 4 : p.x - 44;
    for (const e of w.enemies) {
      if (!e.alive || e.kind === "thwomp" || e.kind === "podoboo") continue;
      if (rectsOverlap(tx0, p.y - 12, 48, p.h + 24, e.x, e.y, e.w, e.h)) {
        if (e.kind === "drybones") {
          e.state = 1;
          e.t2 = 2;
          e.vx = 0;
        } else if (e.kind === "bobomb") {
          e.state = 1;
          e.t2 = 0.05;
          e.vx = 0;
        } else {
          e.alive = false;
          w.squashes.push({ x: e.x, y: e.y + e.h - 8, w: e.w, t: 0 });
        }
        addScore(w, 100, e.x + e.w / 2, e.y, "+100");
        playSfx(w.muted, "stomp");
      }
    }
  }
  // ダッシュの猶予 (B を押しながら地上で進む方向を押すと 10F セットされ、
  // 条件が外れると 1F ずつ減る。本家通り)
  const dirHeld = inp.left !== inp.right; // 左右どちらかだけ押している
  const movingDir = p.vx > 0 ? 1 : p.vx < 0 ? -1 : 0;
  const inputDir = inp.right && !inp.left ? 1 : inp.left && !inp.right ? -1 : 0;
  if (inp.run && p.onGround && dirHeld) w.runT = RUN_GRACE;
  else if (w.runT > 0) w.runT -= dt;
  const dashing = inp.run || w.runT > 0;
  // RunningSpeed は粘着性: 1.75 px/f 以上でセットされ、進む方向を押しながら
  // 1.75 未満に落ちたときにだけ解除される (本家通り)。
  if (Math.abs(p.vx) >= JUMP_SPEED_STEPS[3]) p.runningSpeed = true;
  else if (inputDir !== 0 && inputDir === movingDir) p.runningSpeed = false;
  const fast = p.runningSpeed;
  const maxSpeed = swim ? WALK_MAX : dashing ? RUN_MAX : WALK_MAX; // 水中は歩き速度まで
  // Pメーター (SMB3。タヌキのみ)。最高速で地上を走ると溜まり、満タンで飛行できる。
  // 空中では減らない (走ってからジャンプして飛ぶため)。タヌキ以外は溜まらない。
  if (p.raccoon && !swim) {
    if (p.onGround && dashing && Math.abs(p.vx) >= RUN_MAX * 0.97) {
      p.pMeter = Math.min(1, p.pMeter + dt / P_METER_FILL_TIME);
      if (p.pMeter >= 1 && !p.pFullShown) {
        p.pFullShown = true;
        w.texts.push({
          x: p.x + p.w / 2,
          y: p.y - 24,
          text: "PメーターMAX！ジャンプで飛行！",
          life: 1.6,
          color: "#ffd94a",
        });
        playSfx(w.muted, "power");
      }
    } else if (p.onGround) {
      p.pMeter = Math.max(0, p.pMeter - P_METER_DECAY * dt);
      if (p.pMeter < 1) p.pFullShown = false;
    }
  } else if (p.pMeter > 0) {
    p.pMeter = Math.max(0, p.pMeter - P_METER_DECAY * dt);
    if (p.pMeter < 1) p.pFullShown = false;
  }
  // 氷の滑り (ワールド6「氷」。本家 SMB3 の氷面は摩擦が小さく滑る。
  // 出典: MarioWiki「Ice Land」— 凍った地面で足場が悪く滑りやすい)。
  // 加速を 55%、スキッド (反転ブレーキ) を 50%、無入力時の摩擦を 35% にして
  // 滑るが操作不能にならない程度にする。水中・空中には適用しない。
  const icy = w.level.spec.theme === "ice";
  const groundAccel = icy
    ? (swim ? ACCEL_WALK : dashing ? ACCEL_RUN : ACCEL_WALK) * 0.55
    : swim
      ? ACCEL_WALK
      : dashing
        ? ACCEL_RUN
        : ACCEL_WALK;
  // スキッド (反転ブレーキ): 摩擦値の 2 倍。反対方向を押すときの摩擦は
  // $98 (歩き) か RunningSpeed 時の $D0 なので、最大でも 2×$D0。
  const skidDecel = icy ? (swim ? SKID_WALK : fast ? SKID_FAST : SKID_WALK) * 0.5 : swim ? SKID_WALK : fast ? SKID_FAST : SKID_WALK;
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
    // 氷テーマでは摩擦が 35% しかないので、離してもなかなか止まらない。
    const s = Math.sign(p.vx);
    const decel = icy ? (swim ? ACCEL_WALK : fast ? ACCEL_FAST : ACCEL_WALK) * 0.35 : swim ? ACCEL_WALK : fast ? ACCEL_FAST : ACCEL_WALK;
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
    // Pメーター満タンのタヌキがジャンプしたら飛行開始 (SMB3)
    if (p.raccoon && p.pMeter >= 1) p.flying = true;
    playSfx(w.muted, p.big ? "jumpBig" : "jump");
  } else if (swim && p.jumpBuffer > 0 && w.swimT <= 0) {
    // 水中: 地面がなくてもジャンプボタンで一かき泳ぐ
    p.vy = SWIM_STROKE;
    p.jumpBuffer = 0;
    w.swimT = SWIM_STROKE_CD;
    playSfx(w.muted, "swim");
  }

  // アイテム庫の使用 (Cキー / 📦ボタン)
  if (w.stockQueued) {
    w.stockQueued = false;
    useStockItem(w);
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

  // 移動前の y を保存 (踏みつけ判定: 前フレームの足が敵の上端より上にあれば踏み)
  p.prevY = p.y;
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
  let grav: number;
  if (swim) {
    grav = p.vy < 0 ? SWIM_GRAV_RISE : SWIM_GRAV_FALL;
  } else if (p.vy < 0 && p.jumpHeld && inp.jump && p.prevJump) {
    grav = JUMP_ROWS[p.jumpRow].gRise;
  } else {
    if (p.vy < 0) p.jumpHeld = false;
    grav = JUMP_ROWS[p.jumpRow].gFall;
  }
  // ツタ登り中は重力なし (登り速度は climb ブロックが直接 vy に入れる)。
  if (p.climbing) grav = 0;
  p.vy = Math.min(p.vy + grav * dt, swim ? SWIM_MAX_FALL : MAX_FALL);
  // タヌキマリオ: 落下中にジャンプボタンを押しているとゆっくり落ちる (SMB3)。
  if (p.raccoon && !p.onGround && !swim && p.vy > 0 && inp.jump) {
    p.vy = Math.min(p.vy, 130);
  }
  // 飛行中 (Pメーター満タンのタヌキ): ジャンプ長押しで上昇、離すとゆっくり落下。
  // Pメーターが尽きると飛行終了。重力は上で既に適用済みのため、ここでは
  // 羽ばたきの加速・下降の上限だけを上書きする (上昇は -160px/s で安定)。
  if (p.flying && !swim && !p.climbing) {
    if (inp.jump) {
      p.vy = Math.max(p.vy - FLY_RISE_ACCEL * dt, -FLY_RISE_MAX);
    } else {
      p.vy = Math.min(p.vy + 300 * dt, FLY_FALL_MAX);
    }
    p.pMeter = Math.max(0, p.pMeter - P_METER_DRAIN_FLY * dt);
    if (p.pMeter <= 0) {
      p.flying = false;
      p.pFullShown = false;
    }
  }
  if (p.vy >= 0) p.jumpHeld = false;
  p.prevJump = inp.jump;
  if (res.landed) {
    p.onGround = true;
    p.standLift = res.lift; // 196Z4: リフト着地なら乗る。地面着地なら null。
    p.coyote = COYOTE;
    p.jumpHeld = false;
    // 着地で飛行終了 (本家通り、Pメーターは走り直すとまた溜まる)
    if (p.flying) p.flying = false;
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
    p.coyote = COYOTE;
    p.vy = 0;
  }
  if (res.bump) activateBlock(w, res.bump.tx, res.bump.ty);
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
    } else if (tileAt(w, springTx, springTy) === "N") {
      // 音符ブロック (SMB3): 上に着地すると大きく跳ねる。ジャンプボタンでさらに高く。
      p.vy = inp.jump ? -1040 : -960;
      p.onGround = false;
      p.coyote = 0;
      p.jumpHeld = false;
      playSfx(w.muted, "spring");
    }
  }
  if (p.onGround && Math.abs(p.vx) > 20) p.runPhase += dt * Math.abs(p.vx) * 0.06;
  // 最後に立っていた安全な地面を記録 (穴に落ちたときの復帰位置)。
  // 足元のタイルが実在の地面 (安全床 ty>=15 は除外) のときだけ記録する。
  // リフトの上は記録しない (リフトが動くと復帰位置が穴の上になるため)。
  if (p.onGround && !p.dead && !p.standLift) {
    const belowTy = Math.floor((p.y + p.h) / TILE);
    const txc = Math.floor((p.x + p.w / 2) / TILE);
    if (belowTy < LEVEL_ROWS && isSolid(tileAt(w, txc, belowTy))) {
      p.safeX = p.x;
      p.safeY = p.y + p.h;
    }
  }

  // 敵の更新
  const spawned: Enemy[] = [];
  for (const e of w.enemies) {
    if (!e.alive) continue;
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
      const targetX = p.x + Math.sin(e.t * 0.7) * 120;
      e.x += Math.max(-60, Math.min(60, targetX - e.x)) * dt * 2;
      e.y = e.baseY - e.h / 2 + Math.sin(e.t * 1.8) * 8;
      if (e.t2 <= 0) {
        // 本家通り、ジュゲムは約 2.1 秒ごとに卵を投げる (FrenzyEnemyTimer $80 = 128F)。
        // 難易度アップ (2026-11-24): 1.8 秒ごとに (約 15% 頻繁に)。
        e.t2 = 1.8 + Math.random() * 0.3;
        // トゲゾーの卵を落とす (画面に 3 個まで)
        const eggs = w.enemies.filter((o) => o.alive && o.kind === "spiny" && o.state === 1).length;
        if (eggs < 3 && e.x > w.cameraX - 40 && e.x < w.cameraX + VIEW_W + 40) {
          // 本家 SMB1 の意図された仕様: 卵はマリオのいる方向へ弧を描いて飛ぶ。
          // CreateSpiny は横速度を計算するが、jsr SmallBBox が A を壊すバグで
          // 出荷版は真下に落ちる。本ゲームでは意図された挙動を再現する
          // (落下時間でマリオの位置に届く横速度 + 少しのランダム)。
          const dx = p.x + p.w / 2 - (e.x + e.w / 2);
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
      const cycle = e.t % 4.0; // 難易度アップ (旧 4.5 秒周期。出ている 2.0 秒 / 隠れている 2.0 秒)
      const nearPipe = Math.abs(p.x + p.w / 2 - (e.x + e.w / 2)) < 56;
      const out = cycle < 2.0 && !nearPipe;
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
    if (e.kind === "bullet") {
      // キラー (hard2): 砲台から左へまっすぐ飛ぶ。重力なし・壁もすり抜ける。
      // 画面外 (左) に出たら消える。
      e.x += e.vx * dt;
      if (e.x < w.cameraX - 120) e.alive = false;
      continue;
    }
    if (e.kind === "boo") {
      // テレサ (SMB3): マリオに見られている間は動かない。見ていないときだけ近づく。
      // 本家通り、向いている方向を見ている間は固まる。火の玉で倒せる。
      const facingBoo =
        (p.facing === 1 && e.x + e.w / 2 >= p.x + p.w / 2) ||
        (p.facing === -1 && e.x + e.w / 2 <= p.x + p.w / 2);
      if (!facingBoo && !p.dead) {
        const dir = p.x + p.w / 2 < e.x + e.w / 2 ? -1 : 1;
        e.x += dir * 36 * ENEMY_SPEED_MULT * dt; // 難易度アップ: 36→43px/s
        const dy = p.y + p.h / 2 - (e.y + e.h / 2);
        e.y += Math.max(-30, Math.min(30, dy)) * dt;
      }
      e.y = e.baseY - e.h / 2 + Math.sin(e.t * 2) * 6;
      continue;
    }
    if (e.kind === "thwomp") {
      // ドッスン (SMB3): 天井にぶら下がり、マリオが真下に来ると落下する。
      // 着地で 0.5 秒震えたあと、ゆっくり元の位置まで戻る。踏めない・火の玉も効かない。
      const under =
        Math.abs(p.x + p.w / 2 - (e.x + e.w / 2)) < 48 &&
        p.y > e.y &&
        p.y < GROUND_ROW * TILE;
      if (e.state === 0) {
        // 待機 (ぶら下がり)
        e.y = e.baseY;
        e.vy = 0;
        if (under) e.state = 1; // 落下開始
      } else if (e.state === 1) {
        // 落下
        e.vy = Math.min(e.vy + GRAV_ITEM * 2 * dt, 900);
        e.y += e.vy * dt;
        const groundY = GROUND_ROW * TILE;
        if (e.y + e.h >= groundY) {
          e.y = groundY - e.h;
          e.vy = 0;
          e.state = 2;
          e.t2 = 0.5; // 着地の震え
          playSfx(w.muted, "thud");
        }
      } else if (e.state === 2) {
        // 着地の震え
        e.x += (Math.random() - 0.5) * 2;
        if (e.t2 <= 0) e.state = 3;
      } else {
        // 上昇して元の位置へ
        e.y -= 60 * dt;
        if (e.y <= e.baseY) {
          e.y = e.baseY;
          e.state = 0;
        }
      }
      continue;
    }
    if (e.kind === "bobomb" && e.state === 1) {
      // ボムへい (点滅中): 動かず、1.2 秒後に爆発する
      if (e.t2 <= 0) {
        e.alive = false;
        for (let i = 0; i < 14; i++) {
          w.particles.push({
            x: e.x + e.w / 2,
            y: e.y + e.h / 2,
            vx: (Math.random() - 0.5) * 320,
            vy: -Math.random() * 260 - 20,
            life: 0.5,
            maxLife: 0.5,
            size: 4,
            color: i % 2 === 0 ? "#ff7b1c" : "#ffd94a",
            grav: 400,
          });
        }
        playSfx(w.muted, "explode");
        // 爆発に巻き込まれたらダメージ (半径 56px)
        const dx = p.x + p.w / 2 - (e.x + e.w / 2);
        const dy = p.y + p.h / 2 - (e.y + e.h / 2);
        if (dx * dx + dy * dy < 56 * 56) hurtPlayer(w);
      }
      continue;
    }
    if (e.kind === "drybones" && e.state === 1) {
      // カロン (バラバラ): 2 秒後に復活する
      if (e.t2 <= 0) e.state = 0;
      continue;
    }
    if (e.kind === "paragoomba") {
      // パタクリボー (SMB3): クリボーが羽でホッピングしながら歩く。踏むと羽が取れてクリボーになる。
      e.vy = Math.min(e.vy + GRAV_ITEM * dt, MAX_FALL);
      e.onGround = false;
      const hitWall = moveX(w, e, dt);
      if (hitWall) e.vx = -e.vx;
      const r = moveY(w, e, dt);
      if (r.landed) {
        e.onGround = true;
        if (e.t2 <= 0) {
          e.t2 = 1.0 + Math.random() * 0.6;
          e.vy = -280;
          e.onGround = false;
        }
      }
      killInLava(w, e);
      if (e.y > LEVEL_ROWS * TILE + 80) e.alive = false;
      continue;
    }
    if (e.kind === "blooper") {
      // ゲッソー: プレイヤーに寄ってきて、0.5 秒ごとに勢いよく泳ぐ
      const dir = p.x + p.w / 2 < e.x + e.w / 2 ? -1 : 1;
      e.vx += dir * 24 * dt;
      e.vx = Math.max(-46 * ENEMY_SPEED_MULT, Math.min(46 * ENEMY_SPEED_MULT, e.vx)); // 難易度アップ: 46→55px/s
      const phase = e.t % 1.4;
      e.vy = phase < 0.35 ? -130 : 66; // 難易度アップ (旧 -110 / 55)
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
        e.t2 = 1.35 + Math.random() * 0.65; // 難易度アップ (旧 1.6+0.8。約 15% 頻繁に投げる)
        const dir = p.x + p.w / 2 < e.x + e.w / 2 ? -1 : 1;
        w.bossShots.push({
          x: e.x + e.w / 2,
          y: e.y + 4,
          vx: dir * (165 + Math.random() * 70), // 難易度アップ (旧 140+60)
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
        e.vx = p.x + p.w / 2 < e.x + e.w / 2 ? 60 * ENEMY_SPEED_MULT : -60 * ENEMY_SPEED_MULT;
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
        e.kind === "hammer" ||
        e.kind === "paragoomba" ||
        e.kind === "bobomb" ||
        e.kind === "drybones"),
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
      if (!e.alive || e === s || e.shell || e.kind === "podoboo" || e.kind === "thwomp") continue;
      if (rectsOverlap(s.x, s.y, s.w, s.h, e.x, e.y, e.w, e.h)) {
        if (e.kind === "drybones") {
          // カロンは甲羅でバラバラになり、2 秒後に復活する (本家通り)
          e.state = 1;
          e.t2 = 2;
          e.vx = 0;
        } else {
          e.alive = false;
        }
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

  // プレイヤーと敵の接触
  // 同フレームで複数敵に重なったとき、1体目を踏んだ反動 (vy<0) で2体目の
  // 踏み判定が失敗して即死するバグを防ぐため、踏んだフレームは連鎖して踏む。
  let stompedThisFrame = false;
  for (const e of w.enemies) {
    if (!e.alive) continue;
    if (!rectsOverlap(p.x, p.y, p.w, p.h, e.x, e.y, e.w, e.h)) continue;
    // スター無敵: 触れた敵はすべて倒す (パックンも)。ドッスン・カロンは倒せない (本家通り)
    if (p.star > 0) {
      if (e.kind === "thwomp" || e.kind === "drybones") {
        continue;
      }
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
    // 踏みつけ判定: 落下中で、次のいずれかなら踏み。
    // (1) 前フレームの足が敵の上端+14pxより上 (高速落下のすり抜け防止)。
    // (2) 今フレームに落下して、足が敵の縦範囲を横切った。従来は moveY で地面まで
    //     落ちてから判定していたため、着地と同時に敵に触れると足が地面と同じ高さに
    //     なり「横から当たった」と誤判定されて死んでいた (クリボー踏みで死ぬバグの主因)。
    //     落下していない (地上で横から当たった) 場合は p.y == p.prevY なので (2) は
    //     成立しない。甲羅 (背 20px) も (2) でカバーされる。
    // (3) 今の足が敵の上半分にある。
    const sweptStomp = p.y > p.prevY && p.prevY + p.h <= e.y + e.h;
    const stomp =
      p.vy > 0 &&
      (p.prevY + p.h <= e.y + 14 || sweptStomp || p.y + p.h - e.y < e.h * 0.5);
    // 連鎖踏み: トゲゾー・ゲッソーは踏めないので対象外 (パックンは上の分岐で処理済み)
    const chainStomp =
      stompedThisFrame && e.kind !== "spiny" && e.kind !== "blooper";
    if (stomp || chainStomp) {
      stompEnemy(w, e);
      stompedThisFrame = true;
    } else if (e.shell && !e.shellMoving) {
      e.shellMoving = true;
      e.vx = (p.x + p.w / 2 < e.x + e.w / 2 ? 1 : -1) * 600;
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
    if (rectsOverlap(p.x, p.y, p.w, p.h, m.x, m.y, m.w, m.h)) {
      m.active = false;
      if (m.kind === "oneup") {
        // 1UP キノコ: 残機 +1 (本家通り)
        w.lives += 1;
        w.texts.push({ x: p.x + p.w / 2, y: p.y - 20, text: "1UP!", life: 1.4, color: "#7CFC00" });
        playSfx(w.muted, "oneup");
        continue;
      }
      addScore(w, 1000, m.x, m.y, "+1000");
      if (m.kind === "star") {
        // 本家にスター取得の効果音はない。スター BGM が即始まるのが合図
        // (syncBgm が star フラグでテーマを切り替える)。196U で除去。
        p.star = STAR_TIME;
        w.texts.push({
          x: p.x + p.w / 2,
          y: p.y - 20,
          text: "スター！無敵！",
          life: 1.2,
          color: "#ffd94a",
        });
      } else if (m.kind === "fire") {
        // ファイアフラワー: ファイアマリオのときはアイテム庫へ (空きがあれば)。
        // 庫がいっぱいならそのまま消える (得点 +1000 は上の addScore 済み)。
        if (p.fire && !w.stock) {
          w.stock = "fire";
          playSfx(w.muted, "power");
          w.texts.push({
            x: p.x + p.w / 2,
            y: p.y - 20,
            text: "ファイアフラワーをアイテム庫にしまった！(Cキー)",
            life: 1.2,
            color: "#ff7b1c",
          });
        } else if (p.fire) {
          w.texts.push({ x: p.x + p.w / 2, y: p.y - 20, text: "アイテム庫がいっぱい！", life: 1.2, color: "#ffffff" });
        } else {
          playSfx(w.muted, "power");
          if (!p.big) {
            p.big = true;
            // しゃがみ中はしゃがみ高さ (32) のまま大きくなる
            if (p.crouching) {
              p.y -= CROUCH_H - SMALL_H;
              p.h = CROUCH_H;
            } else {
              p.y -= BIG_H - SMALL_H;
              p.h = BIG_H;
            }
          }
          p.fire = true;
          p.raccoon = false;
          w.texts.push({
            x: p.x + p.w / 2,
            y: p.y - 20,
            text: "ファイアマリオ！",
            life: 1.2,
            color: "#ff7b1c",
          });
        }
      } else if (m.kind === "leaf") {
        // スーパーこのは (SMB3): タヌキマリオになる。しっぽ攻撃 + ゆっくり落下。
        // タヌキのときはアイテム庫へ (空きがあれば)。
        if (p.raccoon && !w.stock) {
          w.stock = "leaf";
          playSfx(w.muted, "power");
          w.texts.push({
            x: p.x + p.w / 2,
            y: p.y - 20,
            text: "スーパーこのはをアイテム庫にしまった！(Cキー)",
            life: 1.2,
            color: "#f59e0b",
          });
        } else if (p.raccoon) {
          w.texts.push({ x: p.x + p.w / 2, y: p.y - 20, text: "アイテム庫がいっぱい！", life: 1.2, color: "#ffffff" });
        } else {
          playSfx(w.muted, "power");
          if (!p.big) {
            p.big = true;
            if (p.crouching) {
              p.y -= CROUCH_H - SMALL_H;
              p.h = CROUCH_H;
            } else {
              p.y -= BIG_H - SMALL_H;
              p.h = BIG_H;
            }
          }
          p.raccoon = true;
          p.fire = false;
          w.texts.push({
            x: p.x + p.w / 2,
            y: p.y - 20,
            text: "タヌキマリオ！",
            life: 1.2,
            color: "#f59e0b",
          });
        }
      } else {
        // キノコ: 小さいときは大きくなる。大きいときはアイテム庫へ (空きがあれば)。
        if (!p.big) {
          playSfx(w.muted, "power");
          p.big = true;
          // しゃがみ中はしゃがみ高さ (32) のまま大きくなる
          if (p.crouching) {
            p.y -= CROUCH_H - SMALL_H;
            p.h = CROUCH_H;
          } else {
            p.y -= BIG_H - SMALL_H;
            p.h = BIG_H;
          }
        } else if (!w.stock) {
          w.stock = "mushroom";
          playSfx(w.muted, "power");
          w.texts.push({
            x: p.x + p.w / 2,
            y: p.y - 20,
            text: "キノコをアイテム庫にしまった！(Cキー)",
            life: 1.2,
            color: "#ff8fb0",
          });
        } else {
          w.texts.push({ x: p.x + p.w / 2, y: p.y - 20, text: "アイテム庫がいっぱい！", life: 1.2, color: "#ffffff" });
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
        if (e.shell || e.kind === "buzzy" || e.kind === "podoboo" || e.kind === "thwomp" || e.kind === "drybones") {
          // 本家通り、火の玉は甲羅とメットとポドブーとドッスンとカロンには効かない (弾かれて消える)
          playSfx(w.muted, "tink");
        } else if (e.kind === "bobomb") {
          // ボムへいに火の玉が当たると爆発する (本家通り)
          e.state = 1;
          e.t2 = 0.05;
          e.vx = 0;
          playSfx(w.muted, "stomp");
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
        if (b.hp <= 0) killBoomBoom(w);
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

  // ゴールボックス (SMB3)。
  // ゴールに近づくとルーレットが回り始める (本家通り、箱の中のカードが高速で切り替わる)。
  // マリオが箱に触れると、表示されていたカードでクリア。
  if (!w.clearing && !w.level.spec.boss && w.goalBoxPx > 0) {
    if (!w.goalActive && p.x > w.goalBoxPx - 12 * TILE) w.goalActive = true;
    if (w.goalActive) {
      w.goalSpinT += dt;
      if (w.goalSpinT >= GOAL_ROULETTE_INTERVAL) {
        w.goalSpinT = 0;
        const idx = GOAL_CARDS.indexOf(w.goalRoulette);
        w.goalRoulette = GOAL_CARDS[(idx + 1) % GOAL_CARDS.length];
        // 196Z4: ルーレットが切り替わるたびにカチッと鳴る (本家通り)。
        playSfx(w.muted, "tick");
      }
    }
    const boxTop = GROUND_ROW * TILE - GOAL_BOX_H;
    if (rectsOverlap(p.x, p.y, p.w, p.h, w.goalBoxPx, boxTop, GOAL_BOX_W, GOAL_BOX_H)) {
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
    // 中間ポイントはパワーアップのファンファーレではない (まぎらわしいので専用のチャイム)
    playSfx(w.muted, "checkpoint");
  }

  // 溶岩に触れた (城・闇ステージのみ。地上の穴は死なない仕様のまま)。
  // 橋から落ちても、城の穴に落ちても、足が溶岩の水面 (y=420) を越えたら即死。
  // クリア演出中・ボス撃破演出中は updatePlayer 相当が呼ばれないため、ここには来ない。
  if (inLava(w, p.x, p.y, p.w, p.h)) die(w);

  // 穴に落ちた (安全床に着いたら救済。城・闇の溶岩は inLava が先に即死させている)
  if (p.y + p.h >= LEVEL_ROWS * TILE) pitRescue(w, p);

  // カメラ (本家通り、後ろには戻らない)
  const target = Math.max(
    w.cameraX,
    Math.min(p.x + p.w / 2 - VIEW_W * 0.42, w.level.width * TILE - VIEW_W),
  );
  // カメラは本家通りマリオにぴったり付いてくる (遅れて追いかけない)。
  // 後ろには戻らない。
  w.cameraX = target;
}

// ---- 描画 (すべてオリジナルのキャンバス描画) ----

/** ステージのテーマごとの配色。SMB3 専用 (SMB1 とは全て違う配色)。
 *  本家 SMB3 の 8 ワールドに対応: 草原は明るい青空・オレンジがかった地面・
 *  チェック柄の丘 (hillCheck / groundCheck)、砂漠は砂色、氷は白・水色、
 *  空は雲色、土管は緑、闇は黒・赤。出典: MarioWiki「Super Mario Bros. 3」
 *  (各ワールドの説明)・「Grass Land」「Desert Land」「Ice Land」ほか。 */
const THEMES: Record<
  LevelTheme3,
  {
    sky: [string, string, string];
    hill: string;
    hillCheck: string;
    bush: string;
    ground: string;
    groundTop: string;
    groundTopLine: string;
    groundCheck: string;
    groundDot: string;
    brick: string;
    brickLine: string;
  }
> = {
  day: {
    sky: ["#3f8cff", "#7ec8f7", "#d6f2ff"],
    hill: "#37b24d",
    hillCheck: "#1e7a2e",
    bush: "#2f9e3f",
    ground: "#d88a2a",
    groundTop: "#37b24d",
    groundTopLine: "#1e7a2e",
    groundCheck: "#b7f0b1",
    groundDot: "#a05c14",
    brick: "#c05a1e",
    brickLine: "#7a3c14",
  },
  underground: {
    sky: ["#0a0f1e", "#16233d", "#243a5e"],
    hill: "#22406a",
    hillCheck: "#16294a",
    bush: "#1a3455",
    ground: "#5a4632",
    groundTop: "#7d6244",
    groundTopLine: "#3d2d1d",
    groundCheck: "#5a4632",
    groundDot: "#33241a",
    brick: "#7d5a3a",
    brickLine: "#4a3220",
  },
  night: {
    sky: ["#05081f", "#131a3e", "#232c5c"],
    hill: "#274a34",
    hillCheck: "#1a3524",
    bush: "#1e3d2a",
    ground: "#8a5a2e",
    groundTop: "#2f7a3e",
    groundTopLine: "#1e5a2a",
    groundCheck: "#2f7a3e",
    groundDot: "#5a3a1a",
    brick: "#9a4a22",
    brickLine: "#5a2a12",
  },
  castle: {
    sky: ["#120607", "#2b1214", "#3d1a1c"],
    hill: "#4a2a2a",
    hillCheck: "#33201f",
    bush: "#3a2020",
    ground: "#5e5e6c",
    groundTop: "#7a7a88",
    groundTopLine: "#44444e",
    groundCheck: "#5e5e6c",
    groundDot: "#3a3a44",
    brick: "#7d4034",
    brickLine: "#4a241c",
  },
  water: {
    sky: ["#065a9e", "#1a8fd9", "#4fc3f0"],
    hill: "#147a6a",
    hillCheck: "#0e5a4e",
    bush: "#0f6a52",
    ground: "#d9b45e",
    groundTop: "#f2d67e",
    groundTopLine: "#b08a34",
    groundCheck: "#d9b45e",
    groundDot: "#96702a",
    brick: "#b0813a",
    brickLine: "#6e4f1e",
  },
  desert: {
    sky: ["#ff9e3d", "#ffc978", "#fff0b8"],
    hill: "#e8a34c",
    hillCheck: "#c67f2e",
    bush: "#d18a35",
    ground: "#e0aa5e",
    groundTop: "#f2cd7e",
    groundTopLine: "#b57f2e",
    groundCheck: "#c98f3a",
    groundDot: "#a97a34",
    brick: "#c98a4a",
    brickLine: "#7a4d1e",
  },
  giant: {
    sky: ["#1e9e4a", "#54c878", "#b8f0c8"],
    hill: "#2fae4a",
    hillCheck: "#1e7a2e",
    bush: "#27a03e",
    ground: "#c07a2e",
    groundTop: "#2fae4a",
    groundTopLine: "#1e7a2e",
    groundCheck: "#9be89b",
    groundDot: "#8a5220",
    brick: "#a85a1e",
    brickLine: "#6e3a10",
  },
  sky: {
    sky: ["#5aa8f5", "#9fd4ff", "#eaf7ff"],
    hill: "#ffffff",
    hillCheck: "#c8e4fa",
    bush: "#e8f4ff",
    ground: "#d8e8fa",
    groundTop: "#ffffff",
    groundTopLine: "#a8c8e8",
    groundCheck: "#c8e4fa",
    groundDot: "#8aa8c8",
    brick: "#9db8d8",
    brickLine: "#5a7a9e",
  },
  ice: {
    sky: ["#6ea8e0", "#a8d0f0", "#e8f4ff"],
    hill: "#b8d8f0",
    hillCheck: "#8ab8e0",
    bush: "#9ec8e8",
    ground: "#7fb8e8",
    groundTop: "#eaf6ff",
    groundTopLine: "#7fb8e8",
    groundCheck: "#b8dcf5",
    groundDot: "#5a8ab8",
    brick: "#6aa8d8",
    brickLine: "#3a6a9e",
  },
  pipe: {
    sky: ["#0f5a34", "#1a8a4e", "#4fc878"],
    hill: "#1e8a44",
    hillCheck: "#146a32",
    bush: "#178a3e",
    ground: "#3a7a44",
    groundTop: "#2fae5f",
    groundTopLine: "#1e7a3e",
    groundCheck: "#2fae5f",
    groundDot: "#1e4a2a",
    brick: "#2e8b57",
    brickLine: "#144a2a",
  },
  dark: {
    sky: ["#05050a", "#160d1a", "#2e1420"],
    hill: "#2a2028",
    hillCheck: "#1a1216",
    bush: "#241a22",
    ground: "#4a3a44",
    groundTop: "#5e4a55",
    groundTopLine: "#332630",
    groundCheck: "#4a3a44",
    groundDot: "#241a22",
    brick: "#5a2a28",
    brickLine: "#2e1412",
  },
};

/** HUD のテーマ表示名 (全 11 テーマ。本家 SMB3 のワールド名に対応)。 */
const THEME_LABELS: Record<LevelTheme3, string> = {
  day: "草原",
  underground: "ちか",
  night: "よる",
  castle: "しろ",
  water: "みず",
  desert: "さばく",
  giant: "きょだい",
  sky: "そら",
  ice: "こおり",
  pipe: "ドカン",
  dark: "やみ",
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

/** 砂漠: ピラミッド・サボテン・砂丘・太陽 (本家 SMB3 ワールド2 砂漠)。
 *  出典: MarioWiki「Desert Land」— 砂・ヤシの木・ピラミッド、怒れる太陽。 */
function drawDesertBg(ctx: CanvasRenderingContext2D, w: World, nowSec: number) {
  const cam = w.cameraX;
  const groundY = GROUND_ROW * TILE;
  // 太陽 (ギラギラ。光線がゆっくり回る)
  const sx0 = VIEW_W - 88;
  const sy0 = 62;
  ctx.fillStyle = "#ffdd33";
  ctx.beginPath();
  ctx.arc(sx0, sy0, 30, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "rgba(255,221,51,0.7)";
  ctx.lineWidth = 4;
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + nowSec * 0.15;
    ctx.beginPath();
    ctx.moveTo(sx0 + Math.cos(a) * 36, sy0 + Math.sin(a) * 36);
    ctx.lineTo(sx0 + Math.cos(a) * 48, sy0 + Math.sin(a) * 48);
    ctx.stroke();
  }
  ctx.fillStyle = "#e8a33d";
  ctx.beginPath();
  ctx.arc(sx0 - 9, sy0 - 4, 3, 0, Math.PI * 2);
  ctx.arc(sx0 + 9, sy0 - 4, 3, 0, Math.PI * 2);
  ctx.fill();
  // ピラミッド (遠景。視差 0.4)
  for (let i = 0; i < 4; i++) {
    const wx = i * 620 + 240;
    const px = wx - cam * 0.4;
    if (px < -260 || px > VIEW_W + 260) continue;
    const pw = 220 + (i % 2) * 70;
    const ph = 120 + (i % 2) * 40;
    ctx.fillStyle = "#d18a35";
    ctx.beginPath();
    ctx.moveTo(px - pw / 2, groundY);
    ctx.lineTo(px, groundY - ph);
    ctx.lineTo(px + pw / 2, groundY);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "#c67f2e";
    ctx.beginPath();
    ctx.moveTo(px, groundY - ph);
    ctx.lineTo(px + pw / 2, groundY);
    ctx.lineTo(px + pw / 6, groundY);
    ctx.closePath();
    ctx.fill();
  }
  // サボテン (中景。視差 0.7)
  ctx.fillStyle = "#2f8a3e";
  for (let i = 0; i < 8; i++) {
    const wx = i * 300 + 130;
    const px = wx - cam * 0.7;
    if (px < -30 || px > VIEW_W + 30) continue;
    const h = 52 + (i % 3) * 14;
    ctx.fillRect(px - 5, groundY - h, 10, h);
    ctx.fillRect(px - 18, groundY - h + 22, 13, 8);
    ctx.fillRect(px - 18, groundY - h + 22, 8, 22);
    ctx.fillRect(px + 5, groundY - h + 30, 13, 8);
    ctx.fillRect(px + 10, groundY - h + 30, 8, 18);
  }
  // 砂丘 (地面に沿う)
  ctx.fillStyle = "#d8a054";
  for (let dx = 0; dx < w.level.width; dx += 30) {
    const px = dx * TILE - cam * 0.5;
    if (px < -240 || px > VIEW_W + 240) continue;
    ctx.beginPath();
    ctx.ellipse(px, groundY + 2, 130, 34 + (dx % 3) * 10, 0, Math.PI, 0);
    ctx.fill();
  }
}

/** 巨大: 大きな丘・大きな茂み・巨大キノコ (本家 SMB3 ワールド4 巨大)。
 *  出典: MarioWiki「Giant Land」— すべてが巨大化した島、巨大な敵・土管・?ブロック。 */
function drawGiantBg(ctx: CanvasRenderingContext2D, w: World, th: (typeof THEMES)["day"]) {
  const cam = w.cameraX;
  const groundY = GROUND_ROW * TILE;
  // 巨大キノコ (遠景。視差 0.6)
  for (let i = 0; i < 4; i++) {
    const wx = i * 640 + 200;
    const px = wx - cam * 0.6;
    if (px < -120 || px > VIEW_W + 120) continue;
    const s = 1.4 + (i % 2) * 0.5;
    ctx.fillStyle = "#f8f0e0";
    ctx.fillRect(px - 7 * s, groundY - 56 * s, 14 * s, 56 * s);
    ctx.fillStyle = "#e23b2e";
    ctx.beginPath();
    ctx.ellipse(px, groundY - 56 * s, 52 * s, 30 * s, 0, Math.PI, 0);
    ctx.fill();
    ctx.fillStyle = "#fff";
    ctx.beginPath();
    ctx.arc(px - 24 * s, groundY - 72 * s, 9 * s, 0, Math.PI * 2);
    ctx.arc(px + 14 * s, groundY - 80 * s, 11 * s, 0, Math.PI * 2);
    ctx.arc(px + 32 * s, groundY - 68 * s, 7 * s, 0, Math.PI * 2);
    ctx.fill();
  }
  drawHills(ctx, w, th, 2);
}

/** 空: 雲海・浮遊雲・浮島 (本家 SMB3 ワールド5 空)。
 *  出典: MarioWiki「Sky Land」— 地上パートと空パート、雲の上の足場。 */
function drawSkyBg(ctx: CanvasRenderingContext2D, w: World, nowSec: number) {
  const cam = w.cameraX;
  const groundY = GROUND_ROW * TILE;
  // 雲海 (画面下部。ゆっくり流れる)
  ctx.fillStyle = "rgba(255,255,255,0.85)";
  for (let i = 0; i < 10; i++) {
    const baseX = i * 200 + 60;
    const wx = ((baseX + nowSec * 10) % (w.level.width * TILE + 400)) - 200;
    const sx = wx - cam * 0.5;
    const sy = groundY + 30 + (i % 3) * 26;
    if (sx < -160 || sx > VIEW_W + 160) continue;
    ctx.beginPath();
    ctx.ellipse(sx, sy, 90, 22, 0, 0, Math.PI * 2);
    ctx.ellipse(sx + 60, sy + 6, 60, 16, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  // 浮遊雲 (中空)
  ctx.fillStyle = "rgba(255,255,255,0.95)";
  for (let i = 0; i < 5; i++) {
    const wx = i * 420 + 150;
    const sx = ((wx + nowSec * 16) % (w.level.width * TILE + 300)) - 150 - cam * 0.35;
    const sy = 70 + (i % 3) * 46;
    if (sx < -120 || sx > VIEW_W + 120) continue;
    ctx.beginPath();
    ctx.ellipse(sx, sy, 44, 18, 0, 0, Math.PI * 2);
    ctx.ellipse(sx + 32, sy + 5, 28, 13, 0, 0, Math.PI * 2);
    ctx.ellipse(sx - 32, sy + 6, 26, 12, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  // 小さな浮島 (草付き)
  for (let i = 0; i < 3; i++) {
    const wx = i * 700 + 420;
    const sx = wx - cam * 0.6;
    if (sx < -140 || sx > VIEW_W + 140) continue;
    const sy = 150 + (i % 2) * 60;
    ctx.fillStyle = "#c8a06a";
    ctx.beginPath();
    ctx.moveTo(sx - 70, sy);
    ctx.lineTo(sx + 70, sy);
    ctx.lineTo(sx + 30, sy + 34);
    ctx.lineTo(sx - 30, sy + 34);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "#37b24d";
    ctx.fillRect(sx - 70, sy - 8, 140, 10);
  }
}

/** 氷: 雪・つらら・降る雪 (本家 SMB3 ワールド6 氷)。
 *  出典: MarioWiki「Ice Land」— 雪と氷に覆われた大地、凍った地面で滑る。 */
function drawIceBg(ctx: CanvasRenderingContext2D, w: World, nowSec: number) {
  const cam = w.cameraX;
  // つらら (天井から。視差 0.6)
  ctx.fillStyle = "#cfe8fa";
  for (let i = 0; i < 40; i++) {
    const wx = i * 110 + 40;
    const sx = wx - cam * 0.6;
    if (sx < -30 || sx > VIEW_W + 30) continue;
    const len = 20 + hash2(i, 5) * 30;
    ctx.beginPath();
    ctx.moveTo(sx - 10, 0);
    ctx.lineTo(sx + 10, 0);
    ctx.lineTo(sx, len);
    ctx.closePath();
    ctx.fill();
  }
  // 降る雪
  ctx.fillStyle = "rgba(255,255,255,0.9)";
  for (let i = 0; i < 60; i++) {
    const drift = Math.sin(nowSec * 0.8 + i) * 14;
    const sx = ((hash2(i, 7) * (VIEW_W + 80) + nowSec * 12) % (VIEW_W + 80)) - 40 + drift;
    const sy = (hash2(i, 13) * VIEW_H + nowSec * 42) % VIEW_H;
    const s = hash2(i, 23) > 0.7 ? 3 : 2;
    ctx.fillRect(sx, sy, s, s);
  }
  // 雪の丘 (地面に沿う白い丘)
  const groundY = GROUND_ROW * TILE;
  ctx.fillStyle = "#eaf6ff";
  for (let hx = 0; hx < w.level.width; hx += 30) {
    const sx = hx * TILE - cam * 0.5;
    if (sx < -220 || sx > VIEW_W + 220) continue;
    const hh = 40 + (hx % 3) * 16;
    ctx.beginPath();
    ctx.ellipse(sx, groundY + 2, 120, hh, 0, Math.PI, 0);
    ctx.fill();
  }
}

/** 土管: 背景の大きな緑土管 (本家 SMB3 ワールド7 土管)。
 *  出典: MarioWiki「Pipe Land」— 土管のネットワークと小さな島々、迷路のような土管。 */
function drawPipeBg(ctx: CanvasRenderingContext2D, w: World) {
  const cam = w.cameraX;
  const groundY = GROUND_ROW * TILE;
  // 背景の大きな土管 (視差 0.5。太さ・高さバラバラ)
  for (let i = 0; i < 7; i++) {
    const wx = i * 380 + 160;
    const sx = wx - cam * 0.5;
    if (sx < -140 || sx > VIEW_W + 140) continue;
    const pw = 84 + (i % 3) * 24;
    const ph = 150 + (i % 3) * 60;
    const topY = groundY - ph;
    ctx.fillStyle = "#145a2e";
    ctx.fillRect(sx, topY + 22, pw, ph);
    ctx.fillStyle = "#1e7a3e";
    ctx.fillRect(sx - 10, topY, pw + 20, 26);
    ctx.fillStyle = "#2fae5f";
    ctx.fillRect(sx - 10, topY, pw + 20, 8);
    ctx.fillStyle = "rgba(255,255,255,0.18)";
    ctx.fillRect(sx + 8, topY + 22, 10, ph - 22);
  }
  // 背景の小さな土管の森 (視差 0.8)
  for (let i = 0; i < 10; i++) {
    const wx = i * 240 + 320;
    const sx = wx - cam * 0.8;
    if (sx < -80 || sx > VIEW_W + 80) continue;
    const ph = 70 + (i % 2) * 40;
    ctx.fillStyle = "#0f4a26";
    ctx.fillRect(sx, groundY - ph, 48, ph);
    ctx.fillRect(sx - 6, groundY - ph - 12, 60, 14);
  }
}

/** 闇: 黒い空・溶岩の光・枯れ木・火の粉 (本家 SMB3 ワールド8 闇)。
 *  出典: MarioWiki「Dark Land」— クッパの本拠地、溶岩・戦車・飛行船、暗く燃える世界。 */
function drawDarkBg(ctx: CanvasRenderingContext2D, w: World, nowSec: number) {
  const cam = w.cameraX;
  const groundY = GROUND_ROW * TILE;
  // 溶岩の光 (地面の下から赤く照らす)
  const glow = ctx.createLinearGradient(0, groundY - 60, 0, VIEW_H);
  glow.addColorStop(0, "rgba(255,77,0,0)");
  glow.addColorStop(1, "rgba(255,77,0,0.28)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, groundY - 60, VIEW_W, VIEW_H - groundY + 60);
  // 枯れ木のシルエット (視差 0.6)
  ctx.strokeStyle = "#0d080c";
  ctx.lineWidth = 7;
  for (let i = 0; i < 6; i++) {
    const wx = i * 420 + 180;
    const sx = wx - cam * 0.6;
    if (sx < -60 || sx > VIEW_W + 60) continue;
    const h = 110 + (i % 3) * 30;
    ctx.beginPath();
    ctx.moveTo(sx, groundY);
    ctx.lineTo(sx + 4, groundY - h);
    ctx.moveTo(sx + 4, groundY - h * 0.6);
    ctx.lineTo(sx - 26, groundY - h * 0.85);
    ctx.moveTo(sx + 4, groundY - h * 0.7);
    ctx.lineTo(sx + 30, groundY - h * 0.95);
    ctx.moveTo(sx + 4, groundY - h);
    ctx.lineTo(sx - 8, groundY - h - 22);
    ctx.stroke();
  }
  // 岩山のシルエット (視差 0.4)
  ctx.fillStyle = "#120a10";
  for (let hx = 0; hx < w.level.width; hx += 34) {
    const sx = hx * TILE - cam * 0.4;
    if (sx < -200 || sx > VIEW_W + 200) continue;
    const hh = 60 + (hx % 3) * 30;
    ctx.beginPath();
    ctx.moveTo(sx - 110, groundY);
    ctx.lineTo(sx, groundY - hh);
    ctx.lineTo(sx + 110, groundY);
    ctx.closePath();
    ctx.fill();
  }
  // 舞い上がる火の粉
  for (let i = 0; i < 26; i++) {
    const sx = ((hash2(i, 7) * (VIEW_W + 60) - nowSec * 8) % (VIEW_W + 60) + VIEW_W + 60) % (VIEW_W + 60) - 30;
    const sy = groundY - ((hash2(i, 13) * 320 + nowSec * 46) % 340);
    ctx.fillStyle = i % 3 === 0 ? "#ffb300" : "#ff4d00";
    ctx.globalAlpha = 0.5 + hash2(i, 23) * 0.5;
    ctx.fillRect(sx, sy, 2.5, 2.5);
  }
  ctx.globalAlpha = 1;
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
  } else if (theme === "desert") {
    drawDesertBg(ctx, w, nowSec);
  } else if (theme === "giant") {
    drawGiantBg(ctx, w, th);
  } else if (theme === "sky") {
    drawSkyBg(ctx, w, nowSec);
    drawHills(ctx, w, th);
  } else if (theme === "ice") {
    drawIceBg(ctx, w, nowSec);
  } else if (theme === "pipe") {
    drawPipeBg(ctx, w);
  } else if (theme === "dark") {
    drawDarkBg(ctx, w, nowSec);
  } else {
    drawCastleBg(ctx, w, nowSec);
  }
}

/** SMB3 風の丘: 本家の丘はチェック柄 (草原・砂漠・巨大)。茂みも描く。
 *  出典: 本家 SMB3 1-1 の丘は緑と濃い緑の市松模様。scale で巨大テーマの大きな丘に対応。 */
function drawHills(ctx: CanvasRenderingContext2D, w: World, th: (typeof THEMES)["day"], scale = 1) {
  const groundY = GROUND_ROW * TILE;
  const step = Math.round(26 * scale);
  for (let hx = 0; hx < w.level.width; hx += step) {
    const sx = hx * TILE - w.cameraX * 0.5;
    const hw = 110 * scale;
    const hh = (64 + (hx % 3) * 22) * scale;
    if (sx < -hw - 20 || sx > VIEW_W + hw + 20) continue;
    ctx.fillStyle = th.hill;
    ctx.beginPath();
    ctx.ellipse(sx, groundY + 2, hw, hh, 0, Math.PI, 0);
    ctx.fill();
    // チェック柄 (丘の内側を市松に塗る)
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(sx, groundY + 2, hw, hh, 0, Math.PI, 0);
    ctx.clip();
    ctx.fillStyle = th.hillCheck;
    const cell = 16 * scale;
    const x0 = Math.floor((sx - hw) / cell) * cell;
    const y0 = groundY + 2 - hh;
    for (let cx = x0; cx < sx + hw; cx += cell) {
      for (let cy = y0; cy < groundY + 2; cy += cell) {
        const col = Math.round((cx - x0) / cell);
        const row = Math.round((cy - y0) / cell);
        if ((col + row) % 2 === 0) ctx.fillRect(cx, cy, cell, cell);
      }
    }
    ctx.restore();
  }
  // 茂み (地面に沿う)
  ctx.fillStyle = th.bush;
  for (let bx = 8; bx < w.level.width; bx += Math.round(22 * scale)) {
    const sx = bx * TILE - w.cameraX;
    if (sx < -140 * scale || sx > VIEW_W + 140 * scale) continue;
    ctx.beginPath();
    ctx.ellipse(sx, groundY, 44 * scale, 18 * scale, 0, Math.PI, 0);
    ctx.ellipse(sx + 30 * scale, groundY, 30 * scale, 13 * scale, 0, Math.PI, 0);
    ctx.ellipse(sx - 30 * scale, groundY, 28 * scale, 12 * scale, 0, Math.PI, 0);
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
      // 地面。SMB3 風: 地面の上面はテーマごとのチェック柄
      // (草原は緑×淡緑、砂漠は砂色、氷は白×水色、空は雲色)。
      ctx.fillStyle = th.ground;
      ctx.fillRect(px, py, TILE, TILE);
      if (ty === GROUND_ROW) {
        ctx.fillStyle = th.groundTop;
        ctx.fillRect(px, py, TILE, 10);
        // チェック柄 (8px 四方の市松。タイル x でずらして連続させる)
        ctx.fillStyle = th.groundCheck;
        for (let i = 0; i < 4; i++) {
          if ((tx + i) % 2 === 0) ctx.fillRect(px + i * 8, py, 8, 5);
          else ctx.fillRect(px + i * 8, py + 5, 8, 5);
        }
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
      // レンガ (目地の色もテーマごと)
      ctx.fillStyle = th.brick;
      ctx.fillRect(px, py, TILE, TILE);
      ctx.strokeStyle = th.brickLine;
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
      // はてなブロック (キノコ入りも見た目は同じ)。2026-11-25: SMB3風オレンジに (SMB1の黄色 #f8b800 から変更)。「?」は白字に。
      const pulse = Math.sin(nowSec * 3 + tx * 0.7) > 0.3;
      ctx.fillStyle = pulse ? "#ffb020" : "#ff9f1c";
      ctx.fillRect(px, py, TILE, TILE);
      ctx.strokeStyle = "#7a3d00";
      ctx.lineWidth = 2;
      ctx.strokeRect(px + 1, py + 1, TILE - 2, TILE - 2);
      ctx.fillStyle = "#7a3d00";
      ctx.beginPath();
      ctx.arc(px + 5, py + 5, 1.8, 0, Math.PI * 2);
      ctx.arc(px + TILE - 5, py + 5, 1.8, 0, Math.PI * 2);
      ctx.arc(px + 5, py + TILE - 5, 1.8, 0, Math.PI * 2);
      ctx.arc(px + TILE - 5, py + TILE - 5, 1.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#fff";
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
    case "N": {
      // 音符ブロック (SMB3。ピンクのブロックに音符)。上に乗ると大きく跳ねる。
      const bounce = Math.sin(nowSec * 4 + tx * 0.5) * 1.5;
      ctx.fillStyle = "#ff7eb9";
      ctx.fillRect(px, py + bounce * 0.3, TILE, TILE);
      ctx.strokeStyle = "#c2185b";
      ctx.lineWidth = 2;
      ctx.strokeRect(px + 1, py + 1 + bounce * 0.3, TILE - 2, TILE - 2);
      ctx.fillStyle = "#fff";
      ctx.font = "bold 20px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("♪", px + TILE / 2, py + TILE / 2 + 1);
      break;
    }
    case "L": {
      // スーパーこのは入りのはてなブロック (SMB3。オレンジの ?)
      const pulse = Math.sin(nowSec * 3 + tx * 0.7) > 0.3;
      ctx.fillStyle = pulse ? "#ffa726" : "#fb8c00";
      ctx.fillRect(px, py, TILE, TILE);
      ctx.strokeStyle = "#8a4d00";
      ctx.lineWidth = 2;
      ctx.strokeRect(px + 1, py + 1, TILE - 2, TILE - 2);
      ctx.fillStyle = "#7a4d00";
      ctx.font = "bold 20px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("?", px + TILE / 2, py + TILE / 2 + 1);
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

/** ゴールカードのアイコンを描く (キノコ / フラワー / スター)。ゴールボックスの面・クリア演出・HUD で共用。 */
function drawGoalCard(ctx: CanvasRenderingContext2D, card: GoalCard, cx: number, cy: number, size: number) {
  const s = size / 24;
  if (card === "mushroom") {
    // 赤キノコ
    ctx.fillStyle = "#e23b2e";
    ctx.beginPath();
    ctx.arc(cx, cy - 2 * s, 10 * s, Math.PI, 0);
    ctx.fill();
    ctx.fillRect(cx - 10 * s, cy - 2 * s, 20 * s, 4 * s);
    ctx.fillStyle = "#fff";
    ctx.beginPath();
    ctx.arc(cx - 5 * s, cy - 6 * s, 3 * s, 0, Math.PI * 2);
    ctx.arc(cx + 5 * s, cy - 6 * s, 3 * s, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#ffe8c9";
    ctx.fillRect(cx - 6 * s, cy + 2 * s, 12 * s, 8 * s);
    ctx.fillStyle = "#1a1a1a";
    ctx.beginPath();
    ctx.arc(cx - 2.5 * s, cy + 5 * s, 1.2 * s, 0, Math.PI * 2);
    ctx.arc(cx + 2.5 * s, cy + 5 * s, 1.2 * s, 0, Math.PI * 2);
    ctx.fill();
  } else if (card === "flower") {
    // ファイアフラワー (白い花びら + オレンジの顔)
    ctx.fillStyle = "#fff";
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      ctx.beginPath();
      ctx.arc(cx + Math.cos(a) * 8 * s, cy + Math.sin(a) * 8 * s, 4.5 * s, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = "#ff8c1a";
    ctx.beginPath();
    ctx.arc(cx, cy, 6 * s, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#1a1a1a";
    ctx.beginPath();
    ctx.arc(cx - 2 * s, cy - 1 * s, 1.2 * s, 0, Math.PI * 2);
    ctx.arc(cx + 2 * s, cy - 1 * s, 1.2 * s, 0, Math.PI * 2);
    ctx.fill();
  } else {
    // スター (黄色い星)
    ctx.fillStyle = "#ffd94a";
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2 - Math.PI / 2;
      const r = i % 2 === 0 ? 11 * s : 5 * s;
      const px = cx + Math.cos(a) * r;
      const py = cy + Math.sin(a) * r;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "#1a1a1a";
    ctx.beginPath();
    ctx.arc(cx - 3 * s, cy - 1 * s, 1.2 * s, 0, Math.PI * 2);
    ctx.arc(cx + 3 * s, cy - 1 * s, 1.2 * s, 0, Math.PI * 2);
    ctx.fill();
  }
}

/** ゴールボックスの描画 (SMB3)。
 *  本家通り、黒い四角い箱。中のカードが高速で切り替わる (ルーレット)。
 *  ゴールに近づくと回り始め、マリオが触れると止まってカードが出る。 */
function drawGoalBoxAndCastle(ctx: CanvasRenderingContext2D, w: World) {
  // とりで面はゴールボックスではなくブンブン戦なので描かない
  if (w.level.spec.boss) return;
  const cam = w.cameraX;
  const bx = w.goalBoxPx - cam;
  const groundY = GROUND_ROW * TILE;
  const by = groundY - GOAL_BOX_H;
  if (bx < -80 || bx > VIEW_W + 80) return;
  // 箱 (黒い本体 + 白い縁)
  ctx.fillStyle = "#111";
  ctx.fillRect(bx, by, GOAL_BOX_W, GOAL_BOX_H);
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = 3;
  ctx.strokeRect(bx + 1.5, by + 1.5, GOAL_BOX_W - 3, GOAL_BOX_H - 3);
  ctx.lineWidth = 1;
  // 中のカード (ルーレット表示。回っている間は高速で切り替わる)
  drawGoalCard(ctx, w.goalRoulette, bx + GOAL_BOX_W / 2, by + GOAL_BOX_H / 2, 26);
  // クリア中はカードが箱から飛び出す (大きく表示)
  if (w.clearing && w.goalCard) {
    const fly = Math.min(1, w.cardFlyT);
    const cy = by - 10 - fly * 46;
    const size = 26 + fly * 22;
    ctx.save();
    ctx.globalAlpha = 0.5 + fly * 0.5;
    drawGoalCard(ctx, w.goalCard, bx + GOAL_BOX_W / 2, cy, size);
    ctx.restore();
  }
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

/** スーパーこのはの描画 (SMB3。オレンジの葉っぱ。取るとタヌキマリオになる)。 */
function drawLeaf(ctx: CanvasRenderingContext2D, x: number, y: number, nowSec: number) {
  const wob = Math.sin(nowSec * 5) * 2;
  ctx.fillStyle = "#f59e0b";
  ctx.beginPath();
  ctx.ellipse(x + 13, y + 13, 11, 9, -0.4 + wob * 0.01, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#d97706";
  ctx.beginPath();
  ctx.moveTo(x + 13, y + 4);
  ctx.lineTo(x + 20, y + 13);
  ctx.lineTo(x + 13, y + 22);
  ctx.lineTo(x + 6, y + 13);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#92400e";
  ctx.fillRect(x + 12, y + 13, 2, 8);
  // 葉脈
  ctx.strokeStyle = "#92400e";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x + 13, y + 6);
  ctx.lineTo(x + 13, y + 20);
  ctx.stroke();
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

/** ブンブンの描画 (SMB3 のとりでボス。白い体に赤い甲羅、甲羅回転中はくるくる回る)。 */
/** テレサの描画 (SMB3。白い幽霊。見られている間は顔を隠して固まる)。 */
function drawBoo(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, t: number) {
  const wob = Math.sin(t * 3) * 2;
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.arc(x + w / 2, y + h / 2 - 2 + wob * 0.3, w / 2 - 1, Math.PI, 0);
  ctx.fill();
  ctx.fillRect(x + 1, y + h / 2 - 2 + wob * 0.3, w - 2, h / 2 - 2);
  // すそのギザギザ
  for (let i = 0; i < 3; i++) {
    ctx.beginPath();
    ctx.moveTo(x + 1 + i * 9, y + h - 4);
    ctx.lineTo(x + 5 + i * 9, y + h - 10);
    ctx.lineTo(x + 9 + i * 9, y + h - 4);
    ctx.closePath();
    ctx.fill();
  }
  // 目と口 (大きな目 + 牙)
  ctx.fillStyle = "#1a1a1a";
  ctx.beginPath();
  ctx.arc(x + w / 2 - 6, y + h / 2 - 4, 2.5, 0, Math.PI * 2);
  ctx.arc(x + w / 2 + 6, y + h / 2 - 4, 2.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(x + w / 2, y + h / 2 + 4, 5, 3, 0, 0, Math.PI * 2);
  ctx.fill();
  // 腕
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.arc(x + 2, y + h / 2 + 2, 4, 0, Math.PI * 2);
  ctx.arc(x + w - 2, y + h / 2 + 2, 4, 0, Math.PI * 2);
  ctx.fill();
}

/** ドッスンの描画 (SMB3。灰色の大きな岩。怒り顔)。 */
function drawThwomp(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, e: Enemy) {
  const shake = e.state === 2 ? (Math.random() - 0.5) * 2 : 0;
  ctx.fillStyle = "#8a8f98";
  ctx.fillRect(x + shake, y, w, h);
  ctx.fillStyle = "#6b7280";
  ctx.fillRect(x + shake, y, w, 5);
  ctx.fillRect(x + shake, y + h - 5, w, 5);
  // 枠
  ctx.strokeStyle = "#4b5563";
  ctx.lineWidth = 2;
  ctx.strokeRect(x + shake + 1, y + 1, w - 2, h - 2);
  // 怒り目
  ctx.fillStyle = "#fff";
  ctx.fillRect(x + 6 + shake, y + 10, 7, 7);
  ctx.fillRect(x + w - 13 + shake, y + 10, 7, 7);
  ctx.fillStyle = "#1a1a1a";
  ctx.fillRect(x + 8 + shake, y + 12, 3, 3);
  ctx.fillRect(x + w - 11 + shake, y + 12, 3, 3);
  // 眉 (怒り)
  ctx.fillStyle = "#1a1a1a";
  ctx.fillRect(x + 5 + shake, y + 7, 9, 2);
  ctx.fillRect(x + w - 14 + shake, y + 7, 9, 2);
  // 口 (歯)
  ctx.fillStyle = "#1a1a1a";
  ctx.fillRect(x + 6 + shake, y + h - 12, w - 12, 4);
  ctx.fillStyle = "#fff";
  ctx.fillRect(x + 9 + shake, y + h - 12, 4, 4);
  ctx.fillRect(x + w - 13 + shake, y + h - 12, 4, 4);
  // トゲ (上部)
  ctx.fillStyle = "#4b5563";
  for (let i = 0; i < 3; i++) {
    ctx.beginPath();
    ctx.moveTo(x + 6 + i * 10 + shake, y);
    ctx.lineTo(x + 11 + i * 10 + shake, y - 6);
    ctx.lineTo(x + 16 + i * 10 + shake, y);
    ctx.closePath();
    ctx.fill();
  }
}

/** ボムへいの描画 (SMB3。黒い爆弾。点滅中は赤く点滅する)。 */
function drawBobomb(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, e: Enemy) {
  const flashing = e.state === 1 && Math.floor(e.t * 10) % 2 === 0;
  ctx.fillStyle = flashing ? "#e23b2e" : "#1a1a1a";
  ctx.beginPath();
  ctx.arc(x + w / 2, y + h / 2 + 2, w / 2 - 1, 0, Math.PI * 2);
  ctx.fill();
  // ハイライト
  ctx.fillStyle = "rgba(255,255,255,0.35)";
  ctx.beginPath();
  ctx.arc(x + w / 2 - 5, y + h / 2 - 3, 4, 0, Math.PI * 2);
  ctx.fill();
  // 導火線
  ctx.strokeStyle = "#8a5a2b";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(x + w / 2, y + 2);
  ctx.quadraticCurveTo(x + w / 2 + 6, y - 6, x + w / 2 + 10, y - 2);
  ctx.stroke();
  // 火花
  ctx.fillStyle = "#ffd94a";
  ctx.beginPath();
  ctx.arc(x + w / 2 + 10, y - 2, 3, 0, Math.PI * 2);
  ctx.fill();
  // 足
  ctx.fillStyle = "#f59e0b";
  ctx.fillRect(x + 4, y + h - 5, 7, 5);
  ctx.fillRect(x + w - 11, y + h - 5, 7, 5);
  // 目 (怒り目)
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.arc(x + w / 2 - 4, y + h / 2, 3, 0, Math.PI * 2);
  ctx.arc(x + w / 2 + 4, y + h / 2, 3, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#1a1a1a";
  ctx.beginPath();
  ctx.arc(x + w / 2 - 4, y + h / 2, 1.5, 0, Math.PI * 2);
  ctx.arc(x + w / 2 + 4, y + h / 2, 1.5, 0, Math.PI * 2);
  ctx.fill();
  // 鍵 (背中のゼンマイ)
  ctx.strokeStyle = "#c0c8d0";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(x + w / 2, y + h / 2 + 8, 4, 0, Math.PI * 2);
  ctx.stroke();
}

/** カロンの描画 (SMB3。白いガイコツ亀。バラバラの間は骨だけが散らばる)。 */
function drawDrybones(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, e: Enemy) {
  if (e.state === 1) {
    // バラバラ (骨が散らばっている)
    ctx.fillStyle = "#fff";
    ctx.fillRect(x + 2, y + h - 8, 8, 4);
    ctx.fillRect(x + w - 12, y + h - 6, 7, 4);
    ctx.beginPath();
    ctx.arc(x + w / 2, y + h - 6, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillRect(x + 4, y + h - 16, 3, 8);
    ctx.fillRect(x + w - 8, y + h - 14, 3, 7);
    return;
  }
  // 甲羅 (白い骨の甲羅)
  ctx.fillStyle = "#e5e7eb";
  ctx.beginPath();
  ctx.ellipse(x + w / 2, y + h - 10, w / 2 - 1, 10, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#9ca3af";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.ellipse(x + w / 2, y + h - 10, w / 2 - 1, 10, 0, 0, Math.PI * 2);
  ctx.stroke();
  // 頭 (ドクロ)
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.arc(x + w / 2, y + 10, 9, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#1a1a1a";
  ctx.beginPath();
  ctx.arc(x + w / 2 - 3, y + 9, 2, 0, Math.PI * 2);
  ctx.arc(x + w / 2 + 3, y + 9, 2, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillRect(x + w / 2 - 5, y + 14, 10, 3);
  // 足 (骨)
  ctx.fillStyle = "#fff";
  ctx.fillRect(x + 4, y + h - 6, 5, 6);
  ctx.fillRect(x + w - 9, y + h - 6, 5, 6);
}

/** パタクリボーの描画 (SMB3。クリボーに白い羽)。 */
function drawParagoomba(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, t: number) {
  drawGoomba(ctx, x, y, w, h, t);
  // 羽 (はばたく)
  const flap = Math.sin(t * 12) * 6;
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.ellipse(x + w / 2 - 8, y + 4 + flap, 8, 4, -0.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(x + w / 2 + 8, y + 4 - flap, 8, 4, 0.5, 0, Math.PI * 2);
  ctx.fill();
}

function drawBoomBoom(ctx: CanvasRenderingContext2D, b: Boss, camX: number, nowSec: number) {
  const x = b.x - camX;
  const y = b.y;
  const w = b.w;
  const h = b.h;
  if (b.flash > 0 && Math.floor(nowSec * 20) % 2 === 0) return; // 火の玉が当たった点滅
  const dir = b.vx >= 0 ? 1 : -1;
  const spinning = b.spinT > 0;
  // 足 (オレンジ)
  ctx.fillStyle = "#e8a33d";
  ctx.fillRect(x + 5, y + h - 10, 12, 10);
  ctx.fillRect(x + w - 17, y + h - 10, 12, 10);
  // 体 (白い大きな体)
  ctx.fillStyle = "#f8f8f8";
  ctx.beginPath();
  ctx.ellipse(x + w / 2, y + h - 16, w / 2 - 2, h / 2 - 4, 0, 0, Math.PI * 2);
  ctx.fill();
  // 甲羅 (赤いトゲ付き。回転中はくるくる回る)
  ctx.save();
  ctx.translate(x + w / 2, y + h - 18);
  if (spinning) ctx.rotate(nowSec * 14);
  ctx.fillStyle = "#c0392b";
  ctx.beginPath();
  ctx.ellipse(0, 0, w / 2 + 2, 14, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#fff";
  for (let i = -1; i <= 1; i++) {
    ctx.beginPath();
    ctx.moveTo(i * 13 - 4, -8);
    ctx.lineTo(i * 13, -18);
    ctx.lineTo(i * 13 + 4, -8);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
  // 頭 (白い大きな頭)
  const hx = dir > 0 ? x + w - 10 : x + 10;
  ctx.fillStyle = "#f8f8f8";
  ctx.beginPath();
  ctx.arc(hx, y + 12, 12, 0, Math.PI * 2);
  ctx.fill();
  // 目 (怒り目。回転中は >_<)
  ctx.fillStyle = "#1a1a1a";
  if (spinning) {
    ctx.fillRect(hx - 6, y + 8, 4, 3);
    ctx.fillRect(hx + 2, y + 8, 4, 3);
  } else {
    ctx.beginPath();
    ctx.arc(hx + dir * 3 - 2, y + 10, 2, 0, Math.PI * 2);
    ctx.arc(hx + dir * 3 + 3, y + 10, 2, 0, Math.PI * 2);
    ctx.fill();
  }
  // 口 (キバ)
  ctx.fillStyle = "#7a0d0d";
  ctx.fillRect(hx - 8, y + 18, 16, 5);
  ctx.fillStyle = "#fff";
  ctx.fillRect(hx - 6, y + 18, 3, 4);
  ctx.fillRect(hx + 3, y + 18, 3, 4);
  // 腕 (白い大きな腕)
  ctx.fillStyle = "#f8f8f8";
  ctx.fillRect(x + (dir > 0 ? w - 8 : 2), y + 24, 8, 16);
  // HP 表示 (残り体力分の赤いドット)
  ctx.fillStyle = "#e23b2e";
  for (let i = 0; i < b.hp; i++) {
    ctx.beginPath();
    ctx.arc(x + w / 2 - 10 + i * 10, y - 8, 4, 0, Math.PI * 2);
    ctx.fill();
  }
}

/** 溶岩の描画 (城・闇ステージのみ)。地面の穴はすべて溶岩で、橋の下も溶岩。
 *  溶岩の水面は y = GROUND_ROW*TILE + 4 = 420 (プレイヤーの足がここを越えると即死)。
 *  描画はタイルより前 (背景の後) なので、地面が溶岩を隠す。穴の部分だけ見える。 */
function drawLava(ctx: CanvasRenderingContext2D, w: World, nowSec: number) {
  const theme = w.level.spec.theme;
  if (theme !== "castle" && theme !== "dark") return;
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
  // タヌキマリオのしっぽ (体の後ろ。しっぽ回転中は横に振る)
  if (p.raccoon) {
    const wag = p.tailSpinT > 0 ? Math.sin(nowSec * 30) * 8 * s : Math.sin(nowSec * 4) * 2 * s;
    ctx.fillStyle = "#e8a33d";
    ctx.beginPath();
    ctx.ellipse(-13 * s, h * 0.72 + wag * 0.3, 9 * s, 4.5 * s, -0.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#fff";
    ctx.beginPath();
    ctx.ellipse(-19 * s, h * 0.72 + wag * 0.5, 4 * s, 3 * s, -0.5, 0, Math.PI * 2);
    ctx.fill();
  }
  const legSwing = p.onGround && Math.abs(p.vx) > 20 ? Math.sin(p.runPhase) * 3 * s : 0;
  const air = !p.onGround;
  if (p.crouching) {
    // しゃがみポーズ: 膝を曲げ、体を前にかがめた姿勢 (本家 SMB1 のしゃがみ)
    // 靴 (前後に開いた足)
    ctx.fillStyle = "#6b3f17";
    ctx.fillRect(-11 * s, h - 4 * s, 8 * s, 4 * s);
    ctx.fillRect(3 * s, h - 4 * s, 8 * s, 4 * s);
    // 脚 (曲げた膝)
    ctx.fillStyle = overalls;
    ctx.fillRect(-9 * s, h - 11 * s, 6 * s, 8 * s);
    ctx.fillRect(3 * s, h - 11 * s, 6 * s, 8 * s);
    // 体 (かがんだ胴体)
    ctx.fillStyle = "#e52521";
    ctx.fillRect(-7 * s, h * 0.38, 17 * s, h * 0.22);
    ctx.fillStyle = overalls;
    ctx.fillRect(-6 * s, h * 0.55, 16 * s, h * 0.22);
    // 腕 (前に出した腕)
    ctx.fillStyle = "#e52521";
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
    ctx.fillStyle = "#e52521";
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
  // タヌキマリオの耳 (帽子の上に三角の耳)
  if (p.raccoon) {
    ctx.fillStyle = "#e8a33d";
    ctx.beginPath();
    ctx.moveTo(-7 * s, h * 0.06);
    ctx.lineTo(-4 * s, -h * 0.08);
    ctx.lineTo(-1 * s, h * 0.06);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(2 * s, h * 0.06);
    ctx.lineTo(5 * s, -h * 0.08);
    ctx.lineTo(8 * s, h * 0.06);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

function draw(ctx: CanvasRenderingContext2D, w: World, nowSec: number, phase: Phase) {
  const cam = w.cameraX;
  drawBackground(ctx, w, nowSec);
  drawLava(ctx, w, nowSec);
  drawGoalBoxAndCastle(ctx, w);
  drawCheckpoint(ctx, w);
  drawTiles(ctx, w, nowSec);
  // 動く足場 (リフト。196Z4)
  for (const l of w.lifts) drawLift(ctx, l.x - cam, l.y, l.w);
  // コイン
  for (const c of w.coins) {
    if (c.taken) continue;
    drawCoin(ctx, c.x - cam, c.y, nowSec, c.phase);
  }
  // パワーアップ (キノコ / ファイアフラワー / スター / このは)
  for (const m of w.mushrooms) {
    if (!m.active) continue;
    if (m.kind === "fire") drawFireFlower(ctx, m.x - cam, m.y, nowSec);
    else if (m.kind === "star") drawStar(ctx, m.x - cam, m.y, nowSec);
    else if (m.kind === "leaf") drawLeaf(ctx, m.x - cam, m.y, nowSec);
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
  // ボスの攻撃 (ブンブンは撃たないので通常は空。ハンマーブロスのハンマーもここを通る)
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
  // ブンブン
  if (w.boss && w.boss.alive) {
    const b = w.boss;
    const bx = b.x - cam;
    if (bx > -80 && bx < VIEW_W + 80) drawBoomBoom(ctx, b, cam, nowSec);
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
    else if (e.kind === "bullet") drawBullet(ctx, ex, e.y, e.w, e.h, e.t);
    else if (e.kind === "blooper") drawBlooper(ctx, ex, e.y, e.w, e.h, e.t);
    else if (e.kind === "podoboo") drawPodoboo(ctx, ex, e.y, e.w, e.h, e.t);
    else if (e.kind === "boo") drawBoo(ctx, ex, e.y, e.w, e.h, e.t);
    else if (e.kind === "thwomp") drawThwomp(ctx, ex, e.y, e.w, e.h, e);
    else if (e.kind === "bobomb") drawBobomb(ctx, ex, e.y, e.w, e.h, e);
    else if (e.kind === "drybones") drawDrybones(ctx, ex, e.y, e.w, e.h, e);
    else if (e.kind === "paragoomba") drawParagoomba(ctx, ex, e.y, e.w, e.h, e.t);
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
  // 3 枚揃いのフラッシュ (C ラウンド。画面全体が金色に光る)
  if (w.goalFlashT > 0) {
    ctx.globalAlpha = Math.max(0, (w.goalFlashT / 0.6) * 0.45);
    ctx.fillStyle = "#ffd94a";
    ctx.fillRect(0, 0, VIEW_W, VIEW_H);
    ctx.globalAlpha = 1;
  }
  // COURSE CLEAR! (ゴールボックスでクリアしたとき。獲得したカードも表示)
  if (w.clearing && w.goalCard) {
    ctx.fillStyle = "rgba(0,0,0,0.55)";
    ctx.fillRect(0, VIEW_H / 2 - 62, VIEW_W, w.cardBonus > 0 ? 152 : 124);
    ctx.fillStyle = "#ffe27a";
    ctx.font = "bold 30px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineWidth = 5;
    ctx.strokeStyle = "rgba(0,0,0,0.7)";
    ctx.strokeText("COURSE CLEAR!", VIEW_W / 2, VIEW_H / 2 - 34);
    ctx.fillText("COURSE CLEAR!", VIEW_W / 2, VIEW_H / 2 - 34);
    // 獲得したカード (大きく) + これまで集めたカード (小さく)
    drawGoalCard(ctx, w.goalCard, VIEW_W / 2, VIEW_H / 2 + 8, 40);
    ctx.fillStyle = "#fff";
    ctx.font = "bold 14px sans-serif";
    const cardName = w.goalCard === "mushroom" ? "キノコ" : w.goalCard === "flower" ? "フラワー" : "スター";
    ctx.fillText(`${cardName}カード ゲット! +${GOAL_CARD_PTS[w.goalCard]}`, VIEW_W / 2, VIEW_H / 2 + 40);
    if (w.cardBonus > 0) {
      ctx.fillStyle = "#7CFC00";
      ctx.font = "bold 16px sans-serif";
      ctx.fillText(`3まいそろった! +${w.cardBonus}UP`, VIEW_W / 2, VIEW_H / 2 + 58);
      // C ラウンド: 揃った 3 枚のカードを並べて表示
      w.cardBonusCards.forEach((c, i) => {
        drawGoalCard(ctx, c, VIEW_W / 2 + (i - 1) * 44, VIEW_H / 2 + 80, 18);
      });
    }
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

export default function MarioBros3() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  // #21 (2026-12-11 日次スイープ): フルスクリーン (マリオと同じ共有フック)。
  // Fキー切り替えはフック内蔵。KeyF はマリオ3の操作キーと衝突しない。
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
    time: MARIO3_LEVELS[0].timeLimit,
    stage: MARIO3_LEVELS[0].id,
    theme: THEME_LABELS[MARIO3_LEVELS[0].theme ?? "day"],
    cards: [] as GoalCard[],
    combo: 0, // 196Z4: 現在のコンボ数 (踏み・甲羅の連続キル)。2以上で HUD に表示。
    pMeter: 0, // Pメーター (0〜1。0.05 刻みに丸めて HUD 更新の頻度を抑える)
    flying: false, // 飛行中か
    stock: null as StockKind | null, // アイテム庫の中身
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
    card: GoalCard | null;
    cardBonus: number;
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
  /** オートセーブ (タイトル画面の「つづきから」用。タイトルを開くたびに読み直す)。 */
  const [save, setSave] = useState<MarioSave | null>(() => loadMarioSave());
  /** 最後にチェックポイントセーブした場所 (重複保存の防止用)。 */
  const savedCpRef = useRef({ stageIdx: -1, x: -1 });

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
      // 新規ゲーム開始: 古いセーブを消し、最初からの状態を保存する。
      clearMarioSave();
      savedCpRef.current = { stageIdx: -1, x: -1 };
      const w = createWorld(
        MARIO3_LEVELS[stageIdx],
        stageIdx,
        { score: 0, coins: 0, lives: START_LIVES },
        mutedRef.current,
      );
      worldRef.current = w;
      writeMarioSave({
        stageIdx,
        score: 0,
        coins: 0,
        lives: START_LIVES,
        big: false,
        fire: false,
        raccoon: false,
        stock: null,
        cards: [],
        checkpoint: null,
        timeLeft: MARIO3_LEVELS[stageIdx].timeLimit,
      });
      setSave(loadMarioSave());
      setClearInfo(null);
      setGameOverScore(0);
      changePhase("playing");
      playSfx(mutedRef.current, "power");
    },
    [changePhase],
  );

  /** オートセーブから再開する (保存されたステージ＋チェックポイントから)。 */
  const resumeGame = useCallback(
    (s: MarioSave) => {
      titleBgmActive = false;
      setTitleBgm(null);
      const w = createWorld(
        MARIO3_LEVELS[s.stageIdx],
        s.stageIdx,
        { score: s.score, coins: s.coins, lives: s.lives, big: s.big, fire: s.fire, raccoon: s.raccoon, stock: s.stock ?? null, cards: s.cards, timeLeft: s.timeLeft },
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
    const stageIdx = w ? w.stageIdx : gameOverStage;
    const worldNum = parseInt(MARIO3_LEVELS[stageIdx].id.split("-")[0], 10) || 1;
    const firstIdx = stageIndexById3(`${worldNum}-1`);
    const score = w ? w.score : gameOverScore;
    const coins = w ? w.coinCount : 0;
    worldRef.current = createWorld(
      MARIO3_LEVELS[firstIdx],
      firstIdx,
      { score, coins, lives: START_LIVES },
      mutedRef.current,
    );
    // コンティニュー後の進行もオートセーブする (途中でやめても続きから再開できる)。
    savedCpRef.current = { stageIdx: -1, x: -1 };
    writeMarioSave({
      stageIdx: firstIdx,
      score,
      coins,
      lives: START_LIVES,
      big: false,
      fire: false,
      raccoon: false,
      stock: null,
      cards: [],
      checkpoint: null,
      timeLeft: MARIO3_LEVELS[firstIdx].timeLimit,
    });
    setSave(loadMarioSave());
    setClearInfo(null);
    setGameOverScore(0);
    changePhase("playing");
    playSfx(mutedRef.current, "power");
  }, [changePhase, gameOverScore, gameOverStage]);

  const nextStage = useCallback(() => {
    const w = worldRef.current;
    if (!w) return;
    const next = w.stageIdx + 1;
    if (next >= MARIO3_LEVELS.length) {
      worldRef.current = createWorld(
        MARIO3_LEVELS[0],
        0,
        { score: 0, coins: 0, lives: START_LIVES },
        mutedRef.current,
      );
      setClearInfo(null);
      changePhase("title");
      return;
    }
    worldRef.current = createWorld(
      MARIO3_LEVELS[next],
      next,
      { score: w.score, coins: w.coinCount, lives: w.lives, big: w.player.big, fire: w.player.fire, raccoon: w.player.raccoon, stock: w.stock, cards: w.cards },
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
    titleBgmActive = false;
    setTitleBgm(null);
    worldRef.current = createWorld(
      MARIO3_LEVELS[0],
      0,
      { score: 0, coins: 0, lives: START_LIVES },
      mutedRef.current,
    );
    setClearInfo(null);
    changePhase("title");
  }, [changePhase]);

  const setTouch = useCallback((key: "left" | "right" | "jump" | "run" | "down" | "fire" | "stock", v: boolean) => {
    const w = worldRef.current;
    if (!w) return;
    if (key === "fire") {
      if (v) w.fireQueued = true;
      return;
    }
    if (key === "stock") {
      if (v) w.stockQueued = true;
      return;
    }
    if (key === "down") {
      w.input.down = v;
      return;
    }
    if (key === "jump") {
      if (v && !w.input.jump) w.jumpQueued = true;
      w.input.jump = v;
      // 本家通り、ジャンプの高さは重力の切り替えで決まる (速度を切らない)
    } else {
      w.input[key] = v;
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
        const w = parseInt(MARIO3_LEVELS[s.stageIdx].id.split("-")[0], 10) || 1;
        setSelWorld(w);
        const firstIdx = MARIO3_LEVELS.findIndex((lv) => lv.id.startsWith(`${w}-`));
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
        MARIO3_LEVELS[0],
        0,
        { score: 0, coins: 0, lives: START_LIVES },
        mutedRef.current,
      );
    }

    let raf = 0;
    let last = performance.now();
    let acc = 0;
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
              // ステージクリア
              const total = cur.score;
              const lastStage = cur.stageIdx >= MARIO3_LEVELS.length - 1;
              markCleared(MARIO3_LEVELS[cur.stageIdx].id);
              if (lastStage) {
                // 全クリ: セーブを消す。
                clearMarioSave();
                setSave(null);
              } else {
                // 次ステージの開始状態を保存する (スコア・残機・パワーアップ・アイテム庫を引き継ぎ)。
                const next = cur.stageIdx + 1;
                writeMarioSave({
                  stageIdx: next,
                  score: cur.score,
                  coins: cur.coinCount,
                  lives: cur.lives,
                  big: cur.player.big,
                  fire: cur.player.fire,
                  raccoon: cur.player.raccoon,
                  stock: cur.stock,
                  cards: cur.cards,
                  checkpoint: null,
                  timeLeft: MARIO3_LEVELS[next].timeLimit,
                });
                setSave(loadMarioSave());
              }
              setClearInfo({ ...info, total, last: lastStage, card: cur.goalCard, cardBonus: cur.cardBonus });
              // #13 (2026-12-11 日次スイープ): スコア記録は毎クリア時に同期するが、
              // 「win」は最終面クリア時のみ 1 ラン 1 回だけ報告する。以前は全ステージで
              // win (+30 XP) が付き、コンティニュー後のゲームオーバーで lose も付いて
              // 1 ランで 8 勝 + 1 敗になりえた。
              updateScoreRecord("mario3:score", total);
              if (lastStage && total > 0 && !reportedRef.current) {
                reportedRef.current = true;
                reportGameResult("mario3", "win", {
                  record: { key: "mario3:score", value: total, lowerIsBetter: false },
                });
              }
              changePhase("clear");
            },
            () => {
              // 死亡アニメ終了
              cur.lives -= 1;
              if (cur.lives <= 0) {
                if (cur.score > 0 && !reportedRef.current) {
                  reportedRef.current = true;
                  reportGameResult("mario3", "lose", {
                    record: { key: "mario3:score", value: cur.score, lowerIsBetter: false },
                  });
                }
                setGameOverScore(cur.score);
                setGameOverStage(cur.stageIdx);
                // ゲームオーバー: セーブを消す。
                clearMarioSave();
                setSave(null);
                // 本家通り、死亡ジングルのあとにゲームオーバーのジングルが鳴る
                playSfx(cur.muted, "gameover");
                changePhase("gameover");
              } else {
                // 死亡時セーブ: 復活前の最新状態 (減った残機・スコア・チェックポイント) を残す。
                // 残り時間はその面の初期時間に戻す (196T N3。本家では死んだら時間がリセットされる)。
                saveMarioProgress(cur, { timeLeft: MARIO3_LEVELS[cur.stageIdx].timeLimit });
                // チェックポイントを通過していればそこから復活する
                worldRef.current = createWorld(
                  MARIO3_LEVELS[cur.stageIdx],
                  cur.stageIdx,
                  { score: cur.score, coins: cur.coinCount, lives: cur.lives, big: cur.player.big, fire: cur.player.fire },
                  cur.muted,
                  cur.checkpointHit ? { x: cur.respawnX, y: cur.respawnY } : undefined,
                );
              }
            },
            (toIdx) => {
              // ワープ土管: 指定ワールドの 1 面へ (スコア・コイン・残機・パワーアップ・カードは引き継ぐ)
              const nw = createWorld(
                MARIO3_LEVELS[toIdx],
                toIdx,
                { score: cur.score, coins: cur.coinCount, lives: cur.lives, big: cur.player.big, fire: cur.player.fire, raccoon: cur.player.raccoon, cards: cur.cards },
                cur.muted,
              );
              worldRef.current = nw;
              // ワープ先の進行も保存する (ワープ直後にやめても続きから再開できる)。
              saveMarioProgress(nw);
            },
          );
        }
        if (steps === 5) acc = 0; // 遅れが溜まったら捨てる (スパイラル防止)
        w = worldRef.current ?? w;
        // チェックポイント通過時のオートセーブ (一度だけ)。
        if (
          w.checkpointHit &&
          (savedCpRef.current.stageIdx !== w.stageIdx || savedCpRef.current.x !== w.respawnX)
        ) {
          savedCpRef.current = { stageIdx: w.stageIdx, x: w.respawnX };
          saveMarioProgress(w);
        }
      } else {
        acc = 0; // 止まっている間は溜めない
      }
      if (w) {
        if (phaseRef.current === "title") {
          // マップBGM (M-19。2026-11-24 システム班): タイトル画面はコース選択画面なので
          // マップ曲を流す。syncBgm は !playing で毎フレーム止めてしまうためここでは呼ばない。
          // 試聴中 (titleBgmActive) はそちらを優先し、ミュート中は止める。
          // AudioContext が running でない (初回表示・操作前) は鳴らさない
          // (ブラウザの自動再生制限。1 回操作したあとタイトルに戻れば鳴る)。
          if (!titleBgmActive && !mutedRef.current && audioCtx && audioCtx.state === "running") {
            startBgm("map", false);
          } else if (mutedRef.current) {
            suspendBgm();
          }
        } else {
          // BGM (テーマ・スター・ハリーアップを毎フレーム同期)
          const theme: BgmTheme =
            w.boss && w.boss.active && w.boss.alive
              ? "boss" // とりで: ボス部屋に入ったらボス曲 (本家 Set 2B $50 Boss)
              : ATHLETIC_STAGE_IDS.has(w.level.spec.id)
                ? "athletic" // 空中の足場ステージ (1-3 / 2-3)
                : w.level.spec.theme === "underground"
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
            phaseRef.current === "playing" && !w.player.dead && !w.clearing && !w.bossClear,
            w.player.star > 0,
            w.timeLeft,
            // 196Z4: ポーズ中は BGM の位置を保持する (再開後に続きから鳴る)。
            phaseRef.current === "paused",
          );
        }
      }
      if (w) draw(ctx, w, now / 1000, phaseRef.current);
      if (w) {
        const next = {
          score: w.score,
          coins: w.coinCount,
          lives: w.lives,
          time: Math.max(0, Math.ceil(w.timeLeft)),
          stage: MARIO3_LEVELS[w.stageIdx].id,
          theme: THEME_LABELS[w.level.spec.theme ?? "day"],
          cards: [...w.cards],
          combo: Math.max(w.stompChain, w.shellChain),
          pMeter: Math.round(w.player.pMeter * 20) / 20,
          flying: w.player.flying,
          stock: w.stock,
        };
        const prev = hudRef.current;
        if (
          prev.score !== next.score ||
          prev.coins !== next.coins ||
          prev.lives !== next.lives ||
          prev.time !== next.time ||
          prev.stage !== next.stage ||
          prev.theme !== next.theme ||
          prev.cards.join(",") !== next.cards.join(",") ||
          prev.combo !== next.combo ||
          prev.pMeter !== next.pMeter ||
          prev.flying !== next.flying ||
          prev.stock !== next.stock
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
      "KeyC", // アイテム庫の使用 (Cボタン。2026-11-24 システム班)
    ]);
    const held = new Set<string>();
    const onKeyDown = (e: KeyboardEvent) => {
      held.add(e.code);
      if (GAME_CODES.has(e.code)) e.preventDefault();
      if (e.code === "KeyP") {
        if (!e.repeat) togglePause();
        return;
      }
      if (e.code === "Enter") {
        if (e.repeat) return;
        if (phaseRef.current === "title") startGame(startStageRef.current);
        else if (phaseRef.current === "clear") nextStage();
        else if (phaseRef.current === "gameover") continueGame();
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
          // X は B ボタン: ダッシュ + ファイアボール (本家通り)。これまでダッシュは
          // Shift のみで X は火の玉だけだったため、ダッシュジャンプができなかった。
          w.input.run = true;
          if (!e.repeat) w.fireQueued = true;
          break;
        case "KeyC":
          // C はアイテム庫の使用ボタン (SMB3 のアイテム庫。2026-11-24 システム班)。
          // X / Shift (ダッシュ・火の玉) や Space (ジャンプ) とは被らない。
          if (!e.repeat) w.stockQueued = true;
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
      held.delete(e.code);
      if (stillHeld(held, e.code)) return;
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
          // 本家通り、ジャンプの高さは重力の切り替えで決まる (速度を切らない)
          break;
        case "ArrowDown":
        case "KeyS":
          w.input.down = false;
          break;
        case "KeyX":
          w.input.run = false;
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
    // フォーカスを失ったとき (Alt+Tab など) は keyup が届かないため、
    // 押しっぱなしのキーが残らないよう入力を全てクリアする
    const onBlur = () => {
      held.clear();
      const w = worldRef.current;
      if (!w) return;
      w.input.left = false;
      w.input.right = false;
      w.input.jump = false;
      w.input.run = false;
      w.input.down = false;
      w.jumpQueued = false;
      w.stockQueued = false;
    };
    window.addEventListener("blur", onBlur);
    // N13c: タブ切り替えでは window blur が発火しないことがある (モバイルなど)。
    // 隠れたときは入力をクリアし、AudioContext を止める。戻ったときは再開し、
    // BGM の予約時刻を前に戻して溜まった音符の一気鳴りを防ぐ。196U。
    const onVisibilityChange = () => {
      if (document.hidden) {
        held.clear();
        const w = worldRef.current;
        if (w) {
          w.input.left = false;
          w.input.right = false;
          w.input.jump = false;
          w.input.run = false;
          w.input.down = false;
          w.jumpQueued = false;
          w.stockQueued = false;
        }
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
  }, [changePhase, startGame, nextStage, togglePause, markCleared, continueGame]);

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
            {hud.cards.length > 0 && (
              <span className="inline-flex items-center gap-0.5 whitespace-nowrap" title="集めたカード">
                {hud.cards.map((c, i) => (
                  <span key={i}>{c === "mushroom" ? "🍄" : c === "flower" ? "🌸" : "⭐"}</span>
                ))}
              </span>
            )}
            {/* アイテム庫 (Cキー / 📦ボタンで使う)。中身があるときだけ表示。 */}
            {hud.stock && (
              <span
                className="inline-flex items-center gap-1 whitespace-nowrap rounded-md bg-sky-400/90 px-1.5 py-0.5 text-xs font-bold text-slate-900"
                title="アイテム庫 (Cキーで使う)"
              >
                📦{hud.stock === "mushroom" ? "🍄" : hud.stock === "fire" ? "🌸" : "🍂"}
                <span className="text-xs">Cキー</span>
              </span>
            )}
          </div>
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1 whitespace-nowrap">
              タイム
              <span className="inline-block min-w-[3ch] tabular-nums">{hud.time}</span>
            </span>
            <span className="whitespace-nowrap">ステージ {hud.stage}</span>
            <span className="whitespace-nowrap rounded-md bg-white/10 px-1.5 py-0.5 text-xs font-bold">
              {hud.theme}
            </span>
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
            {/* #21 (2026-12-11 日次スイープ): フルスクリーン (マリオと同じ。HUD 右端)。 */}
            <FullscreenButton isFullscreen={isFullscreen} isSupported={isSupported} onToggle={toggleFullscreen} />
          </div>
        </div>

        {/* Pメーター (タヌキマリオで最高速ダッシュすると溜まる。満タンでジャンプすると飛行)。 */}
        {(hud.pMeter > 0 || hud.flying) && (
          <div className="mb-2 flex items-center gap-1.5 text-xs font-bold">
            <span className="whitespace-nowrap text-amber-300">P</span>
            <div className="h-2.5 w-32 overflow-hidden rounded-full bg-white/15">
              <div
                className={`h-full rounded-full ${hud.pMeter >= 1 ? "bg-yellow-300" : "bg-amber-500"}`}
                style={{ width: `${Math.round(hud.pMeter * 100)}%` }}
              />
            </div>
            {hud.pMeter >= 1 && !hud.flying && <span className="whitespace-nowrap text-yellow-300">MAX！ジャンプで飛行</span>}
            {hud.flying && <span className="whitespace-nowrap text-sky-300">飛行中！(ジャンプ長押しで上昇)</span>}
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
                <h2 className="text-3xl font-black tracking-wide text-yellow-300 drop-shadow">
                  スーパーマリオブラザーズ3風
                </h2>
                <p className="text-sm text-white/85">
                  6ワールド・全{MARIO3_LEVELS.length}ステージを駆け抜けよう！敵を踏んで、コインを集めて、ゴールボックスを目指せ。とりでではブンブンを倒そう！
                </p>
                {/* スタートボタン (スクロールなしで見えるよう、タイトルの直下に置く) */}
                <div className="flex flex-wrap items-center justify-center gap-2">
                  {save && (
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
                </div>
                {save && (
                  <p className="text-xs text-white/70">
                    {MARIO3_LEVELS[save.stageIdx].id}
                    {save.checkpoint ? "（チェックポイント）" : "（ステージ最初）"}・スコア {save.score}・残機 {save.lives}
                    {save.fire ? "・ファイア" : save.raccoon ? "・タヌキ" : save.big ? "・大きい" : ""}
                  </p>
                )}
                <div className="flex flex-wrap items-center justify-center gap-1.5">
                  {MARIO3_LEVELS.map((lv, i) =>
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
                        {lv.id.endsWith("-F") && " 🏰"}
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
                  {cleared.length > 0
                    ? `クリア済み: ${cleared.join("・")} (${cleared.length}/${MARIO3_LEVELS.length})`
                    : "まだクリアしたステージはありません"}
                </p>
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
                      ["boss", "ボス"],
                      ["athletic", "アスレチック"],
                      ["map", "マップ"],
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
                  X / Shift: ダッシュ（Bボタン）　X: ファイアボール（ファイアマリオ時）　C: アイテム庫を使う　↓: 土管に入る
                  <br />
                  P: 一時停止　？ブロックは下から叩くとコイン！Fブロックでファイア、★ブロックでスター！
                  <br />
                  キノコを取ると大きくなって1回だけ耐えられるよ。タヌキで最高速ダッシュするとPメーターがたまって飛行できるよ。ワープ土管に入ると別のワールドへ行けるよ。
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
                <p className="text-xs text-white/75">Pキーでも再開できます</p>
              </div>
            </div>
          )}

          {phase === "clear" && clearInfo && (
            <div className="absolute inset-0 flex flex-col items-center gap-3 overflow-y-auto overscroll-contain p-3 text-center [justify-content:safe_center]">
              <h2 className="text-3xl font-black text-yellow-300">
                {clearInfo.last ? "👑 全ステージ制覇！" : "ステージクリア！"}
              </h2>
              {clearInfo.last && (
                <p className="text-sm text-white/85">
                  2ワールド・全{MARIO3_LEVELS.length}ステージ制覇！ありがとうマリオ！
                </p>
              )}
              <div className="text-sm leading-relaxed">
                <p>
                  カードボーナス: +{clearInfo.heightBonus}
                  {clearInfo.card && (
                    <span className="ml-2">
                      {clearInfo.card === "mushroom" ? "🍄 キノコ" : clearInfo.card === "flower" ? "🌸 フラワー" : "⭐ スター"}
                    </span>
                  )}
                </p>
                <p>タイムボーナス: +{clearInfo.timeBonus}</p>
                {clearInfo.cardBonus > 0 && (
                  <p className="font-bold text-green-400">
                    3まいそろった！ +{clearInfo.cardBonus}UP
                  </p>
                )}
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
            <div className="absolute inset-0 flex flex-col items-center gap-3 overflow-y-auto overscroll-contain p-3 text-center [justify-content:safe_center]">
              <h2 className="text-3xl font-black text-red-400">ゲームオーバー</h2>
              <p className="text-sm">スコア: {gameOverScore}</p>
              <div className="flex gap-2">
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
                コンティニュー: ワールド {parseInt(MARIO3_LEVELS[gameOverStage].id.split("-")[0], 10) || 1}-1 から再開 (スコア引き継ぎ)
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
            <TouchBtn label="📦" onChange={(v) => setTouch("stock", v)} className="h-14 w-14 text-sm" />
            <TouchBtn label="🔥" onChange={(v) => setTouch("fire", v)} className="h-14 w-14 text-sm" />
            <TouchBtn label="ジャンプ" onChange={(v) => setTouch("jump", v)} className="h-20 w-20 text-base" />
          </div>
        </div>

        <p className="mt-2 text-center text-xs leading-relaxed text-white/75">
          ←→ / A D: 移動　Space / W / ↑: ジャンプ（長押しで高く）　X / Shift: ダッシュ（Bボタン）　X: 火の玉　C: アイテム庫を使う　↓: 土管
          <br />
          ゴールボックスに触れるとカード（🍄🌸⭐）がもらえるよ。3枚そろえると残機ボーナス！タヌキマリオはダッシュボタンでしっぽ攻撃、落下中にジャンプでゆっくり落ちるよ。タヌキで最高速ダッシュするとPメーターがたまり、満タンでジャンプすると飛行できるよ。パワーアップを取るとアイテム庫（Cキー）にしまえるよ。とりでではブンブンを3回踏もう。
        </p>
      </div>
    </div>
  );
}
