// スマブラ風 対戦アクションのゲームエンジン。
// 描画から独立した純粋なロジック (固定タイムステップ 120Hz) なので、
// - ローカル対戦 (2P / CPU)
// - オンライン対戦 (同じ stepMatch() をサーバー / クライアントで回す)
// のどちらでもそのまま使える。DOM / Canvas に一切依存しない。
//
// キャラクターは任天堂キャラクター (ユーザー承認済み 2026-11-13)。
// 描画アートはすべてオリジナルの Canvas ベクターアートで、公式素材は使わない。
// キャラクターデータは src/lib/fighterCharacters.ts。
//
// 設計方針:
// - 物理は 120Hz 固定ステップ。実時間は stepMatch() が吸収する。
// - 攻撃は「発生 (startup) → 判定 (active) → 硬直 (recovery)」の 3 段。
// - ダメージ % が高いほど吹っ飛びが大きくなる (本家と同じ考え方)。
// - ストック制。場外に出たら 1 ストック失って復帰する。
// - スマッシュ攻撃はため可能 (押し続けるとため、離すと発射。短く押すと弱攻撃)。
// - シールド・回避 (横回避/その場回避/空中回避)・つかみ・投げ・がけつかまり・
//   ヒットラグ・ベクトル変更 (DI)・飛び道具・反射など、本家の細部を再現する。
import {
  CHARACTERS, getCharacter,
  type CharacterId, type ProjectileKind, type SpecialBehavior,
} from "./fighterCharacters";

export type { CharacterId };

export type Vec2 = { x: number; y: number };

export type StagePlatform = {
  /** 左上の座標とサイズ */ x: number; y: number; w: number; h: number;
  /** true = 上から乗れる足場 (すり抜け)。false = 壁としても機能する */ oneWay: boolean;
};

export type StageDef = {
  id: string;
  name: string;
  /** ワールド座標の広さ (カメラの基準) */
  width: number;
  height: number;
  platforms: StagePlatform[];
  spawns: [Vec2, Vec2];
  blast: { left: number; right: number; top: number; bottom: number };
  /** 背景の雰囲気 (描画側で使う) */
  theme: "dusk" | "sky" | "ember";
};

export const STAGES: StageDef[] = [
  {
    id: "harbor",
    name: "夕暮れの波止場",
    width: 1280,
    height: 720,
    platforms: [
      { x: 150, y: 560, w: 980, h: 160, oneWay: false },
      { x: 300, y: 420, w: 220, h: 18, oneWay: true },
      { x: 760, y: 420, w: 220, h: 18, oneWay: true },
      { x: 545, y: 300, w: 190, h: 18, oneWay: true },
    ],
    spawns: [
      { x: 380, y: 480 },
      { x: 900, y: 480 },
    ],
    blast: { left: -260, right: 1540, top: -320, bottom: 980 },
    theme: "dusk",
  },
  {
    id: "skyline",
    name: "空中庭園",
    width: 1280,
    height: 720,
    platforms: [
      { x: 240, y: 570, w: 800, h: 150, oneWay: false },
      { x: 150, y: 400, w: 180, h: 18, oneWay: true },
      { x: 950, y: 400, w: 180, h: 18, oneWay: true },
      { x: 545, y: 330, w: 190, h: 18, oneWay: true },
    ],
    spawns: [
      { x: 430, y: 490 },
      { x: 850, y: 490 },
    ],
    blast: { left: -240, right: 1520, top: -340, bottom: 1000 },
    theme: "sky",
  },
  {
    id: "forge",
    name: "溶鉱炉",
    width: 1280,
    height: 720,
    platforms: [
      { x: 120, y: 550, w: 1040, h: 170, oneWay: false },
      { x: 250, y: 390, w: 190, h: 18, oneWay: true },
      { x: 840, y: 390, w: 190, h: 18, oneWay: true },
      { x: 520, y: 260, w: 240, h: 18, oneWay: true },
    ],
    spawns: [
      { x: 360, y: 470 },
      { x: 920, y: 470 },
    ],
    blast: { left: -250, right: 1530, top: -300, bottom: 1010 },
    theme: "ember",
  },
];

export function getStage(id: string): StageDef {
  return STAGES.find((s) => s.id === id) ?? STAGES[0];
}

export type FighterInput = {
  left: boolean;
  right: boolean;
  /** 押した瞬間だけ true (押しっぱなしは不可)。jumpBuffered で数フレーム保持する。 */
  jump: boolean;
  /** 押した瞬間だけ true */
  attack: boolean;
  /** 押した瞬間だけ true (下入力 = 踏みつけ / 急降下) */
  down: boolean;
  /** 押している間シールド */
  shield: boolean;
  /** 上方向 (上スマッシュ・上必殺・上投げ用)。省略可 */
  up?: boolean;
  /** 必殺ワザ (Bボタン)。省略可 */
  special?: boolean;
  /** つかみ (Zボタン)。省略可 */
  grab?: boolean;
  /** アピール (アピールボタン)。省略可 */
  taunt?: boolean;
};

export const EMPTY_INPUT: FighterInput = {
  left: false, right: false, jump: false, attack: false, down: false, shield: false,
  up: false, special: false, grab: false, taunt: false,
};

export type AttackKind =
  | "jab" | "dash" | "air" | "special"
  | "fsmash" | "usmash" | "dsmash" | "ftilt" | "utilt" | "dtilt"
  | "nair" | "fair" | "bair" | "uair" | "dair"
  | "neutralB" | "sideB" | "upB" | "downB";

export type AttackDef = {
  kind: AttackKind;
  /** 発生・判定・硬直 (秒) */
  startup: number; active: number; recovery: number;
  damage: number; baseKb: number; growthKb: number; lift: number;
  /** 判定の広さ (攻撃者の中心からの前方オフセット, 半径) */
  reach: number; radius: number;
  cooldown: number;
  /** 溜め中の移動速度の倍率 */
  moveScale: number;
};

export const ATTACKS: Record<AttackKind, AttackDef> = {
  jab: { kind: "jab", startup: 0.045, active: 0.075, recovery: 0.16, damage: 7, baseKb: 190, growthKb: 2.4, lift: 130, reach: 34, radius: 30, cooldown: 0.1, moveScale: 0 },
  dash: { kind: "dash", startup: 0.07, active: 0.1, recovery: 0.22, damage: 11, baseKb: 260, growthKb: 3.1, lift: 160, reach: 46, radius: 34, cooldown: 0.2, moveScale: 0.55 },
  air: { kind: "air", startup: 0.05, active: 0.11, recovery: 0.19, damage: 9, baseKb: 210, growthKb: 2.8, lift: 90, reach: 26, radius: 36, cooldown: 0.12, moveScale: 0.9 },
  special: { kind: "special", startup: 0.16, active: 0.09, recovery: 0.3, damage: 17, baseKb: 340, growthKb: 3.8, lift: 210, reach: 52, radius: 52, cooldown: 1.1, moveScale: 0.35 },
  fsmash: { kind: "fsmash", startup: 0.14, active: 0.08, recovery: 0.3, damage: 15, baseKb: 330, growthKb: 4.0, lift: 200, reach: 48, radius: 36, cooldown: 0.32, moveScale: 0 },
  usmash: { kind: "usmash", startup: 0.13, active: 0.08, recovery: 0.3, damage: 14, baseKb: 320, growthKb: 4.0, lift: 280, reach: 30, radius: 40, cooldown: 0.32, moveScale: 0 },
  dsmash: { kind: "dsmash", startup: 0.12, active: 0.08, recovery: 0.3, damage: 13, baseKb: 310, growthKb: 3.8, lift: 180, reach: 44, radius: 38, cooldown: 0.32, moveScale: 0 },
  ftilt: { kind: "ftilt", startup: 0.06, active: 0.07, recovery: 0.16, damage: 8, baseKb: 220, growthKb: 2.6, lift: 120, reach: 42, radius: 32, cooldown: 0.12, moveScale: 0.2 },
  utilt: { kind: "utilt", startup: 0.06, active: 0.07, recovery: 0.16, damage: 8, baseKb: 220, growthKb: 2.6, lift: 200, reach: 30, radius: 38, cooldown: 0.12, moveScale: 0.2 },
  dtilt: { kind: "dtilt", startup: 0.05, active: 0.07, recovery: 0.15, damage: 7, baseKb: 200, growthKb: 2.4, lift: 100, reach: 40, radius: 30, cooldown: 0.12, moveScale: 0.2 },
  nair: { kind: "nair", startup: 0.05, active: 0.1, recovery: 0.18, damage: 9, baseKb: 210, growthKb: 2.8, lift: 90, reach: 26, radius: 38, cooldown: 0.12, moveScale: 0.9 },
  fair: { kind: "fair", startup: 0.07, active: 0.09, recovery: 0.2, damage: 11, baseKb: 250, growthKb: 3.0, lift: 120, reach: 40, radius: 34, cooldown: 0.14, moveScale: 0.9 },
  bair: { kind: "bair", startup: 0.07, active: 0.09, recovery: 0.2, damage: 11, baseKb: 260, growthKb: 3.0, lift: 110, reach: 40, radius: 34, cooldown: 0.14, moveScale: 0.9 },
  uair: { kind: "uair", startup: 0.06, active: 0.09, recovery: 0.19, damage: 10, baseKb: 230, growthKb: 2.8, lift: 200, reach: 28, radius: 38, cooldown: 0.12, moveScale: 0.9 },
  dair: { kind: "dair", startup: 0.08, active: 0.1, recovery: 0.22, damage: 11, baseKb: 240, growthKb: 3.0, lift: 60, reach: 28, radius: 38, cooldown: 0.14, moveScale: 0.9 },
  neutralB: { kind: "neutralB", startup: 0.12, active: 0.08, recovery: 0.26, damage: 8, baseKb: 220, growthKb: 2.4, lift: 100, reach: 36, radius: 36, cooldown: 0.3, moveScale: 0.35 },
  sideB: { kind: "sideB", startup: 0.1, active: 0.1, recovery: 0.28, damage: 9, baseKb: 240, growthKb: 2.6, lift: 120, reach: 40, radius: 38, cooldown: 0.3, moveScale: 0.35 },
  upB: { kind: "upB", startup: 0.08, active: 0.3, recovery: 0.4, damage: 12, baseKb: 300, growthKb: 3.4, lift: 300, reach: 30, radius: 44, cooldown: 0.4, moveScale: 0.2 },
  downB: { kind: "downB", startup: 0.1, active: 0.12, recovery: 0.3, damage: 10, baseKb: 260, growthKb: 2.8, lift: 140, reach: 34, radius: 44, cooldown: 0.3, moveScale: 0.3 },
};

/** 進行中の攻撃 (1 フレーム単位で進む)。 */
export type ActiveAttack = {
  kind: AttackKind;
  t: number;
  hits: boolean;
  /** 飛び道具・衝撃波などを既に出したか */
  spawned?: boolean;
  /** 多段ヒットの最終ヒット時刻 */
  lastHitAt?: number;
  /** スマッシュ / ためパンチのチャージ量 (0..1) */
  charge?: number;
  /** 必殺ワザの振る舞い */
  behavior?: SpecialBehavior;
};

export type FighterState = {
  id: number;
  name: string;
  charId: CharacterId;
  x: number; y: number;
  vx: number; vy: number;
  w: number; h: number;
  facing: 1 | -1;
  damage: number;
  stocks: number;
  grounded: boolean;
  jumpsLeft: number;
  /** 攻撃の経過時間 (null = 攻撃していない) */
  attack: ActiveAttack | null;
  attackCooldown: number;
  hitstun: number;
  /** ヒットラグ (両者とも一瞬止まる) */
  hitlag: number;
  invuln: number;
  shield: number;
  /** シールドブレイク中の気絶タイマー */
  shieldBreak: number;
  /** このフレームでシールドを張っているか (入力から決まる) */
  shielding: boolean;
  /** 回避中 (横回避 / その場回避 / 空中回避) */
  dodge: { kind: "spot" | "roll" | "air"; dir: 1 | -1; t: number } | null;
  /** 空中回避は空中で 1 回まで */
  airDodgeUsed: boolean;
  /** がけつかまり中 */
  ledge: { side: 1 | -1; t: number } | null;
  /** がけつかまりの再取得クールダウン */
  ledgeCooldown: number;
  /** つかまれている (相手の id) */
  grabbedBy: number | null;
  grabTimer: number;
  /** つかんでいる (相手の id) */
  grabbing: number | null;
  grabCooldown: number;
  pummelCd: number;
  /** 上必殺ワザを使い果たしたか (着地で回復) */
  upBUsed: boolean;
  /** DK: ジャイアントパンチのチャージ量 (0..1) */
  punchCharge: number;
  punchCharging: boolean;
  /** カービィに吸い込まれている */
  swallowed: { by: number; t: number } | null;
  /** カービィが吸い込んでいる (相手の id) */
  swallowing: number | null;
  /** 埋まっている (DK ヘッドバット) */
  buried: number;
  /** アピール中のタイマー */
  tauntT: number;
  respawn: number;
  flashing: number;
  lastHitBy: number | null;
  /** 直近の入力ジャンプ保持 */
  jumpBuffer: number;
  /** このフレームで押されたか (入力のエッジ検出用) */
  prevAttack: boolean;
  prevJump: boolean;
  prevShield: boolean;
  prevSpecial: boolean;
  prevGrab: boolean;
  prevTaunt: boolean;
  /** スマッシュのため中 */
  smashCharge: { kind: AttackKind; t: number } | null;
  koCount: number;
  dealt: number;
  taken: number;
};

export type HitEvent = {
  attacker: number;
  victim: number;
  damage: number;
  x: number;
  y: number;
  kb: number;
  heavy: boolean;
};

export type KoEvent = { fighter: number; by: number | null; x: number; y: number };

export type ShieldBreakEvent = { fighter: number; x: number; y: number };

export type Projectile = {
  id: number;
  owner: number;
  kind: ProjectileKind;
  x: number; y: number;
  vx: number; vy: number;
  damage: number; baseKb: number; growthKb: number; lift: number;
  radius: number;
  life: number;
  gravity: number;
  /** ブーメランが戻り中 */
  returning?: boolean;
  /** 爆弾の信管 (秒) */
  fuse?: number;
  /** 自分にも当たる (ピカチュウのかみなり) */
  hitsOwner?: boolean;
  reflectable: boolean;
};

export type MatchState = {
  stageId: string;
  fighters: FighterState[];
  time: number;
  frame: number;
  over: boolean;
  winner: number | null;
  hitEvents: HitEvent[];
  koEvents: KoEvent[];
  shieldBreaks: ShieldBreakEvent[];
  projectiles: Projectile[];
  /** 画面の揺れ (0..1)。描画側が減衰させる */
  shake: number;
  /** 「3, 2, 1, GO!」のカウントダウン (秒)。0 になると試合開始 */
  countdown: number;
  /** "GO!" 表示の残り時間 */
  goTimer: number;
  /** 試合開始からの経過時間 (サドンデス判定用) */
  fightTime: number;
  /** 制限時間 (秒)。0 = なし */
  timeLimit: number;
  suddenDeath: boolean;
  /** ブラストゾーンの縮小率 (サドンデスで 0.72) */
  blastScale: number;
  /** スローモーションの残り時間 (決着 KO 時) */
  slowmoT: number;
  /** KO ズームの中心と残り時間 */
  koZoom: { x: number; y: number; t: number } | null;
  /** 決着 KO から "GAME!" までの遅延 (秒) */
  finishing: number;
  projId: number;
};

const STEP = 1 / 120;
const GRAVITY = 2600;
const MAX_FALL = 1250;
const WALK_SPEED = 330;
const RUN_ACCEL = 2600;
const AIR_ACCEL = 1500;
const GROUND_FRICTION = 3000;
const AIR_FRICTION = 380;
const FAST_FALL_VY = 1500;
const MAX_HORIZONTAL = 700;
const RESPAWN_INVULN = 1.6;
const SHIELD_DAMAGE_SCALE = 0.55;
const SHIELD_DRAIN = 1.1;
const SHIELD_REGEN = 0.6;

export const FIGHTER_W = 46;
export const FIGHTER_H = 66;

export function createFighter(id: number, name: string, spawn: Vec2, facing: 1 | -1, stocks = 3, charId: CharacterId = "mario"): FighterState {
  const char = getCharacter(charId);
  return {
    id, name,
    charId: char.id,
    x: spawn.x, y: spawn.y - char.h,
    vx: 0, vy: 0,
    w: char.w, h: char.h,
    facing,
    damage: 0,
    stocks,
    grounded: false,
    jumpsLeft: char.jumps,
    attack: null,
    attackCooldown: 0,
    hitstun: 0,
    hitlag: 0,
    invuln: 0,
    shield: 100,
    shieldBreak: 0,
    shielding: false,
    dodge: null,
    airDodgeUsed: false,
    ledge: null,
    ledgeCooldown: 0,
    grabbedBy: null,
    grabTimer: 0,
    grabbing: null,
    grabCooldown: 0,
    pummelCd: 0,
    upBUsed: false,
    punchCharge: 0,
    punchCharging: false,
    swallowed: null,
    swallowing: null,
    buried: 0,
    tauntT: 0,
    respawn: 0,
    flashing: 0,
    lastHitBy: null,
    jumpBuffer: 0,
    prevAttack: false,
    prevJump: false,
    prevShield: false,
    prevSpecial: false,
    prevGrab: false,
    prevTaunt: false,
    smashCharge: null,
    koCount: 0,
    dealt: 0,
    taken: 0,
  };
}

export function createMatch(opts: {
  stageId: string;
  p1Name?: string;
  p2Name?: string;
  stocks?: number;
  p1Char?: CharacterId;
  p2Char?: CharacterId;
  timeLimit?: number;
}): MatchState {
  const stage = getStage(opts.stageId);
  const stocks = Math.max(1, Math.min(5, opts.stocks ?? 3));
  return {
    stageId: stage.id,
    fighters: [
      createFighter(1, opts.p1Name ?? "プレイヤー1", stage.spawns[0], 1, stocks, opts.p1Char ?? "mario"),
      createFighter(2, opts.p2Name ?? "プレイヤー2", stage.spawns[1], -1, stocks, opts.p2Char ?? "link"),
    ],
    time: 0,
    frame: 0,
    over: false,
    winner: null,
    hitEvents: [],
    koEvents: [],
    shieldBreaks: [],
    projectiles: [],
    shake: 0,
    countdown: 3.2,
    goTimer: 0,
    fightTime: 0,
    timeLimit: Math.max(0, Math.min(600, opts.timeLimit ?? 0)),
    suddenDeath: false,
    blastScale: 1,
    slowmoT: 0,
    koZoom: null,
    finishing: 0,
    projId: 1,
  };
}

function approach(value: number, target: number, delta: number): number {
  if (value < target) return Math.min(target, value + delta);
  if (value > target) return Math.max(target, value - delta);
  return target;
}

/** 矩形の重なり判定 (中心座標) */
function circleHitsBox(cx: number, cy: number, r: number, f: FighterState): boolean {
  const box = { left: f.x, right: f.x + f.w, top: f.y, bottom: f.y + f.h };
  const nx = Math.max(box.left, Math.min(cx, box.right));
  const ny = Math.max(box.top, Math.min(cy, box.bottom));
  const dx = cx - nx;
  const dy = cy - ny;
  return dx * dx + dy * dy <= r * r;
}

/** 攻撃の判定位置 (上スマッシュ/上攻撃は頭上、下スマッシュ/下攻撃は足元) */
export function hitboxCenter(f: FighterState, def: AttackDef): Vec2 {
  if (def.kind === "usmash" || def.kind === "utilt" || def.kind === "uair") {
    return { x: f.x + f.w / 2, y: f.y - 6 };
  }
  if (def.kind === "dsmash" || def.kind === "dtilt" || def.kind === "dair") {
    return { x: f.x + f.w / 2, y: f.y + f.h - 6 };
  }
  return { x: f.x + f.w / 2 + f.facing * def.reach, y: f.y + f.h * 0.42 };
}

/** キャラのワザ上書きを反映した攻撃定義。 */
export function getMoveDef(charId: CharacterId, kind: AttackKind): AttackDef {
  const base = ATTACKS[kind];
  const over = CHARACTERS[charId]?.moves?.[kind];
  return over ? { ...base, ...over } : base;
}

function specialDefOf(f: FighterState, kind: "neutralB" | "sideB" | "upB" | "downB") {
  const s = getCharacter(f.charId).specials;
  return kind === "neutralB" ? s.neutral : kind === "sideB" ? s.side : kind === "upB" ? s.up : s.down;
}

function behaviorOf(f: FighterState, kind: AttackKind): SpecialBehavior | null {
  if (kind === "neutralB" || kind === "sideB" || kind === "upB" || kind === "downB") {
    return specialDefOf(f, kind).behavior;
  }
  return null;
}

/** ファイターの攻撃定義 (必殺ワザはキャラの SpecialDef から組み立てる)。 */
export function attackDefOf(f: FighterState, kind: AttackKind): AttackDef {
  if (kind === "neutralB" || kind === "sideB" || kind === "upB" || kind === "downB") {
    const spec = specialDefOf(f, kind);
    const d: AttackDef = {
      kind, startup: spec.startup, active: spec.active, recovery: spec.recovery,
      damage: spec.damage, baseKb: spec.baseKb, growthKb: spec.growthKb, lift: spec.lift,
      reach: spec.reach, radius: spec.radius, cooldown: 0.35, moveScale: 0.3,
    };
    if (spec.behavior === "chargePunch") {
      const c = f.attack?.charge ?? 0;
      d.damage = 10 + 16 * c;
    }
    return d;
  }
  return getMoveDef(f.charId, kind);
}

function triggerShieldBreak(state: MatchState, victim: FighterState) {
  victim.shield = 0;
  victim.shieldBreak = 2.4;
  victim.attack = null;
  victim.smashCharge = null;
  victim.punchCharging = false;
  victim.vx = 0;
  state.shieldBreaks.push({ fighter: victim.id, x: victim.x + victim.w / 2, y: victim.y });
  state.shake = Math.min(1, state.shake + 0.5);
}

type HitOpts = {
  damage: number; baseKb: number; growthKb: number; lift: number;
  dir: 1 | -1; x: number; y: number; heavy: boolean;
  diX?: number; diUp?: boolean; diDown?: boolean;
  /** 地面に埋める (DK ヘッドバット) */
  bury?: boolean;
  /** 多段ヒット: 相手の攻撃を中断しない */
  noInterrupt?: boolean;
};

/** ダメージ・吹っ飛び・ヒットラグ・シールド判定をまとめて適用する。 */
function applyHit(state: MatchState, attacker: FighterState, victim: FighterState, o: HitOpts) {
  if (victim.respawn > 0 || victim.invuln > 0 || victim.stocks <= 0 || victim.ledge) return;
  const victimShielding = victim.shielding && victim.shield > 0;
  if (victimShielding) {
    const dmg = o.damage * SHIELD_DAMAGE_SCALE;
    victim.damage = Math.min(999, victim.damage + dmg);
    attacker.dealt += dmg;
    victim.taken += dmg;
    victim.shield = Math.max(0, victim.shield - dmg * 2.4);
    victim.vx = o.dir * 120;
    victim.vy = 0;
    victim.hitstun = 0.06;
    victim.flashing = 0.08;
    state.hitEvents.push({
      attacker: attacker.id, victim: victim.id, damage: Math.round(dmg), x: o.x, y: o.y, kb: 0, heavy: false,
    });
    if (victim.shield <= 0) triggerShieldBreak(state, victim);
    return;
  }
  if (o.bury && victim.grounded) {
    victim.damage = Math.min(999, victim.damage + o.damage);
    attacker.dealt += o.damage;
    victim.taken += o.damage;
    victim.buried = 1.4;
    victim.vx = 0;
    victim.vy = 0;
    victim.hitstun = 0.15;
    victim.flashing = 0.1;
    victim.smashCharge = null;
    victim.punchCharging = false;
    state.hitEvents.push({
      attacker: attacker.id, victim: victim.id, damage: Math.round(o.damage), x: o.x, y: o.y, kb: 0, heavy: true,
    });
    return;
  }
  const char = getCharacter(victim.charId);
  const weightScale = Math.sqrt(100 / Math.max(50, char.weight));
  const dmg = o.damage;
  victim.damage = Math.min(999, victim.damage + dmg);
  attacker.dealt += dmg;
  victim.taken += dmg;
  const kb = (o.baseKb + victim.damage * o.growthKb) * weightScale;
  const diX = o.diX ?? 0;
  victim.vx = o.dir * kb * 0.62 + diX * 150;
  victim.vy = -Math.max(60, kb * 0.4) - o.lift * 0.35 + (o.diUp ? 120 : 0) - (o.diDown ? 80 : 0);
  victim.grounded = false;
  victim.hitstun = Math.min(0.9, 0.1 + kb * 0.0016);
  if (!o.noInterrupt) {
    victim.attack = null;
    victim.smashCharge = null;
    victim.punchCharging = false;
  }
  victim.jumpsLeft = Math.max(victim.jumpsLeft, 1);
  victim.lastHitBy = attacker.id;
  victim.flashing = 0.1;
  const hitlag = Math.min(0.14, 0.02 + dmg * 0.004);
  victim.hitlag = Math.max(victim.hitlag, hitlag);
  attacker.hitlag = Math.max(attacker.hitlag, hitlag * 0.6);
  state.hitEvents.push({
    attacker: attacker.id, victim: victim.id, damage: Math.round(dmg), x: o.x, y: o.y,
    kb: Math.round(kb), heavy: o.heavy,
  });
  state.shake = Math.min(1, state.shake + Math.min(0.9, kb / 700));
}

function spawnProjectile(
  state: MatchState,
  owner: FighterState,
  kind: ProjectileKind,
  spec: { damage: number; baseKb: number; growthKb: number; lift: number; vx: number; vy?: number; radius: number; life?: number; gravity?: number; fuse?: number; hitsOwner?: boolean },
) {
  const cx = owner.x + owner.w / 2;
  const cy = owner.y + owner.h * 0.42;
  state.projectiles.push({
    id: state.projId++, owner: owner.id, kind,
    x: cx, y: cy, vx: spec.vx, vy: spec.vy ?? 0,
    damage: spec.damage, baseKb: spec.baseKb, growthKb: spec.growthKb, lift: spec.lift,
    radius: spec.radius, life: spec.life ?? 2.2, gravity: spec.gravity ?? 0,
    fuse: spec.fuse, hitsOwner: spec.hitsOwner, reflectable: true,
  });
}

function explodeBomb(state: MatchState, p: Projectile) {
  const owner = state.fighters.find((o) => o.id === p.owner);
  if (!owner) return;
  for (const f of state.fighters) {
    if (f.id === p.owner || f.respawn > 0 || f.invuln > 0 || f.stocks <= 0 || f.ledge) continue;
    const dx = f.x + f.w / 2 - p.x;
    const dy = f.y + f.h / 2 - p.y;
    if (dx * dx + dy * dy < 110 * 110) {
      applyHit(state, owner, f, {
        damage: p.damage, baseKb: p.baseKb, growthKb: p.growthKb, lift: p.lift,
        dir: dx >= 0 ? 1 : -1, x: p.x, y: p.y, heavy: true,
      });
    }
  }
  state.shake = Math.min(1, state.shake + 0.4);
}

function updateProjectiles(state: MatchState) {
  const stage = getStage(state.stageId);
  const b = stage.blast;
  for (const p of state.projectiles) {
    p.life -= STEP;
    if (p.fuse != null) p.fuse -= STEP;
    if (p.kind === "boomerang" && !p.returning && p.life < 1.6) p.returning = true;
    if (p.kind === "boomerang" && p.returning) {
      const owner = state.fighters.find((f) => f.id === p.owner);
      if (owner) {
        const dx = owner.x + owner.w / 2 - p.x;
        const dy = owner.y + owner.h / 2 - p.y;
        const d = Math.hypot(dx, dy) || 1;
        p.vx = (dx / d) * 640;
        p.vy = (dy / d) * 640;
        if (d < 44) p.life = 0;
      }
    }
    p.vy += p.gravity * STEP;
    p.x += p.vx * STEP;
    p.y += p.vy * STEP;
    if (p.kind === "bomb" && p.fuse != null && p.fuse <= 0) {
      explodeBomb(state, p);
      p.life = 0;
      continue;
    }
    if (p.life <= 0) continue;
    // ケープ / リフレクターで跳ね返す
    for (const f of state.fighters) {
      if (f.id === p.owner || f.respawn > 0 || !f.attack || !p.reflectable) continue;
      const beh = f.attack.behavior;
      if (beh !== "cape" && beh !== "reflector") continue;
      const def = attackDefOf(f, f.attack.kind);
      const inActive = f.attack.t >= def.startup && f.attack.t <= def.startup + def.active;
      if (!inActive) continue;
      const cx = f.x + f.w / 2;
      const cy = f.y + f.h * 0.42;
      const dx = p.x - cx;
      const dy = p.y - cy;
      if (dx * dx + dy * dy < 90 * 90) {
        p.owner = f.id;
        p.vx = -p.vx * 1.3;
        if (Math.abs(p.vx) < 200) p.vx = (p.x >= cx ? 1 : -1) * 400;
        p.vy = -p.vy * 0.5;
        p.damage *= 1.5;
        p.life = Math.min(p.life, 2.5);
        p.returning = false;
      }
    }
    // ファイターに当たる
    for (const f of state.fighters) {
      if (f.id === p.owner && !p.hitsOwner) continue;
      if (f.respawn > 0 || f.invuln > 0 || f.stocks <= 0 || f.ledge) continue;
      if (p.kind === "bomb") {
        explodeBomb(state, p);
        p.life = 0;
        break;
      }
      const cx = f.x + f.w / 2;
      const cy = f.y + f.h / 2;
      const dx = p.x - cx;
      const dy = p.y - cy;
      const rr = p.radius + Math.max(f.w, f.h) / 2;
      if (dx * dx + dy * dy < rr * rr) {
        const owner = state.fighters.find((o) => o.id === p.owner) ?? f;
        applyHit(state, owner, f, {
          damage: p.damage, baseKb: p.baseKb, growthKb: p.growthKb, lift: p.lift,
          dir: p.vx >= 0 ? 1 : -1, x: p.x, y: p.y, heavy: p.damage >= 12,
        });
        p.life = 0;
        break;
      }
    }
    if (p.life <= 0) continue;
    // 壁に当たる (サンダーボルトはすり抜ける)
    if (p.kind !== "thunderBolt") {
      for (const pl of stage.platforms) {
        if (pl.oneWay) continue;
        if (p.x > pl.x && p.x < pl.x + pl.w && p.y > pl.y && p.y < pl.y + pl.h) {
          if (p.kind === "bomb") explodeBomb(state, p);
          p.life = 0;
          break;
        }
      }
    }
    if (p.life <= 0) continue;
    if (p.x < b.left - 100 || p.x > b.right + 100 || p.y < b.top - 100 || p.y > b.bottom + 100) p.life = 0;
  }
  state.projectiles = state.projectiles.filter((p) => p.life > 0);
}

function mainPlatform(stage: StageDef): StagePlatform {
  let best = stage.platforms[0];
  for (const p of stage.platforms) {
    if (!p.oneWay && p.w > best.w) best = p;
  }
  return best;
}

/** がけからステージ上へ上がる (無敵付き)。 */
function climbFromLedge(f: FighterState, stage: StageDef) {
  const main = mainPlatform(stage);
  const side = f.ledge?.side ?? 1;
  const inward = side === -1 ? 1 : -1;
  const edgeX = side === -1 ? main.x : main.x + main.w;
  f.x = edgeX + inward * 12 - f.w / 2;
  f.y = main.y - f.h;
  f.grounded = true;
  f.ledge = null;
  f.ledgeCooldown = 0.6;
  f.invuln = Math.max(f.invuln, 0.4);
  f.vx = 0;
  f.vy = 0;
  f.jumpsLeft = getCharacter(f.charId).jumps;
  f.upBUsed = false;
  f.airDodgeUsed = false;
}

function releaseThrow(grabber: FighterState, victim: FighterState, vx: number, vy: number, dmg: number, stun: number) {
  victim.grabbedBy = null;
  grabber.grabbing = null;
  grabber.grabCooldown = 0.3;
  victim.damage = Math.min(999, victim.damage + dmg);
  grabber.dealt += dmg;
  victim.taken += dmg;
  victim.vx = vx;
  victim.vy = vy;
  victim.grounded = false;
  victim.hitstun = stun;
  victim.lastHitBy = grabber.id;
  victim.flashing = 0.1;
}

function syncEdges(f: FighterState, input: FighterInput) {
  f.prevAttack = !!input.attack;
  f.prevJump = !!input.jump;
  f.prevShield = !!input.shield;
  f.prevSpecial = !!input.special;
  f.prevGrab = !!input.grab;
  f.prevTaunt = !!input.taunt;
}

/** 1 フレームぶん進める。外部からは stepMatch() を推奨。 */
function tickOnce(state: MatchState, inputs: [FighterInput, FighterInput]) {
  const stage = getStage(state.stageId);
  state.frame += 1;
  state.time += STEP;
  if (state.koZoom) {
    state.koZoom.t -= STEP;
    if (state.koZoom.t <= 0) state.koZoom = null;
  }
  if (state.finishing > 0) {
    state.finishing -= STEP;
    if (state.finishing <= 0) {
      state.over = true;
      state.finishing = 0;
    }
  }
  // カウントダウン中はファイターを動かさない
  if (state.countdown > 0) {
    state.countdown = Math.max(0, state.countdown - STEP);
    if (state.countdown === 0) state.goTimer = 0.8;
    return;
  }
  if (state.goTimer > 0) state.goTimer = Math.max(0, state.goTimer - STEP);
  state.fightTime += STEP;

  for (const f of state.fighters) {
    const input = inputs[f.id - 1] ?? EMPTY_INPUT;
    const char = getCharacter(f.charId);
    f.attackCooldown = Math.max(0, f.attackCooldown - STEP);
    f.hitstun = Math.max(0, f.hitstun - STEP);
    f.invuln = Math.max(0, f.invuln - STEP);
    f.flashing = Math.max(0, f.flashing - STEP);
    f.jumpBuffer = Math.max(0, f.jumpBuffer - STEP);
    f.grabCooldown = Math.max(0, f.grabCooldown - STEP);
    f.pummelCd = Math.max(0, f.pummelCd - STEP);
    f.ledgeCooldown = Math.max(0, f.ledgeCooldown - STEP);
    f.shieldBreak = Math.max(0, f.shieldBreak - STEP);
    f.buried = Math.max(0, f.buried - STEP);
    f.tauntT = Math.max(0, f.tauntT - STEP);

    if (f.stocks <= 0) continue;

    if (f.respawn > 0) {
      f.respawn = Math.max(0, f.respawn - STEP);
      syncEdges(f, input);
      continue;
    }
    if (f.hitlag > 0) {
      f.hitlag = Math.max(0, f.hitlag - STEP);
      syncEdges(f, input);
      continue;
    }

    // ---- つかまれている ----
    if (f.grabbedBy != null) {
      const grabber = state.fighters.find((o) => o.id === f.grabbedBy);
      if (!grabber || grabber.grabbing !== f.id) {
        f.grabbedBy = null;
      } else {
        f.grabTimer -= STEP;
        if ((input.attack && !f.prevAttack) || (input.jump && !f.prevJump) || (input.special && !f.prevSpecial)) {
          f.grabTimer -= 0.12;
        }
        f.x = grabber.x + grabber.w / 2 + grabber.facing * 34 - f.w / 2;
        f.y = grabber.y + 4;
        f.vx = 0;
        f.vy = 0;
        if (f.grabTimer <= 0) {
          f.grabbedBy = null;
          grabber.grabbing = null;
          f.vx = -grabber.facing * 260;
          f.vy = -160;
          f.hitstun = 0.25;
          f.invuln = 0.3;
        }
        syncEdges(f, input);
        continue;
      }
    }

    // ---- カービィに吸い込まれている ----
    if (f.swallowed != null) {
      const sw = f.swallowed;
      const kirby = state.fighters.find((o) => o.id === sw.by);
      if (!kirby || kirby.swallowing !== f.id) {
        f.swallowed = null;
      } else {
        sw.t -= STEP;
        f.x = kirby.x + kirby.w / 2 - f.w / 2;
        f.y = kirby.y + kirby.h * 0.2 - f.h / 2;
        f.vx = 0;
        f.vy = 0;
        if (sw.t <= 0) {
          f.swallowed = null;
          kirby.swallowing = null;
          f.vx = kirby.facing * 300;
          f.vy = -240;
          f.hitstun = 0.3;
        }
        syncEdges(f, input);
        continue;
      }
    }

    // ---- 埋まっている (連打で抜ける) ----
    if (f.buried > 0) {
      if ((input.attack && !f.prevAttack) || (input.jump && !f.prevJump)) {
        f.buried = Math.max(0, f.buried - 0.18);
      }
      f.vx = 0;
      syncEdges(f, input);
      continue;
    }

    const wasGrounded = f.grounded;

    // ---- がけつかまり ----
    if (f.ledge) {
      f.ledge.t += STEP;
      const inward = f.ledge.side === -1 ? 1 : -1;
      const wantJump = input.jump && !f.prevJump;
      const wantAttack = input.attack && !f.prevAttack;
      const towardStage = (inward === 1 && input.right) || (inward === -1 && input.left);
      const wantRoll = input.shield && !f.prevShield;
      if (wantJump) {
        f.ledge = null;
        f.ledgeCooldown = 0.6;
        f.vy = -780;
        f.vx = inward * 200;
        f.invuln = Math.max(f.invuln, 0.35);
        f.jumpsLeft = char.jumps;
      } else if (wantAttack) {
        climbFromLedge(f, stage);
        f.attack = { kind: "jab", t: 0, hits: false };
      } else if (towardStage) {
        climbFromLedge(f, stage);
      } else if (wantRoll) {
        climbFromLedge(f, stage);
        f.dodge = { kind: "roll", dir: inward, t: 0 };
        f.invuln = Math.max(f.invuln, 0.3);
        f.vx = inward * 640;
      } else if (f.ledge.t > 3) {
        climbFromLedge(f, stage);
      }
      syncEdges(f, input);
      continue;
    }

    const dizzy = f.shieldBreak > 0;
    const grabbing = f.grabbing != null;
    const canAct = f.hitstun <= 0 && !dizzy && f.tauntT <= 0 && !grabbing && !f.punchCharging;
    const attacking = !!f.attack;
    const def = f.attack ? attackDefOf(f, f.attack.kind) : null;
    const moveScale = f.punchCharging || f.smashCharge ? 0 : def && f.attack ? def.moveScale : 1;

    // ---- 回避 (シールドを押した瞬間の入力で決まる) ----
    if (canAct && input.shield && !f.prevShield && !attacking && !f.smashCharge && !f.dodge) {
      const dir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
      if (f.grounded) {
        if (dir !== 0) {
          f.dodge = { kind: "roll", dir: dir > 0 ? 1 : -1, t: 0 };
          f.invuln = Math.max(f.invuln, 0.3);
          f.vx = dir * 640;
        } else if (input.down) {
          f.dodge = { kind: "spot", dir: f.facing, t: 0 };
          f.invuln = Math.max(f.invuln, 0.24);
        }
      } else if (!f.airDodgeUsed) {
        f.dodge = { kind: "air", dir: dir !== 0 ? (dir > 0 ? 1 : -1) : f.facing, t: 0 };
        f.invuln = Math.max(f.invuln, 0.28);
        f.airDodgeUsed = true;
        f.vx += dir * 260;
      }
    }
    const busy = !!f.dodge;

    // ---- シールド ----
    if (canAct && !busy && input.shield && f.grounded && !attacking && !f.smashCharge) {
      f.shield = Math.max(0, f.shield - SHIELD_DRAIN * 60 * STEP);
      f.vx = approach(f.vx, 0, GROUND_FRICTION * STEP);
    } else {
      f.shield = Math.min(100, f.shield + SHIELD_REGEN * 60 * STEP);
    }
    const shielding = canAct && !busy && input.shield && f.shield > 0 && f.grounded && !attacking && !f.smashCharge;
    f.shielding = shielding;
    if (shielding && f.shield <= 0 && f.shieldBreak <= 0) triggerShieldBreak(state, f);

    // ---- 回避の進行 ----
    if (f.dodge) {
      f.dodge.t += STEP;
      const dur = f.dodge.kind === "roll" ? 0.32 : f.dodge.kind === "spot" ? 0.24 : 0.3;
      if (f.dodge.kind === "roll") {
        f.vx = f.dodge.dir * 640 * Math.max(0, 1 - f.dodge.t / dur);
      } else {
        f.vx = approach(f.vx, 0, GROUND_FRICTION * STEP);
      }
      if (f.dodge.t >= dur) f.dodge = null;
    }

    // ---- つかみ中 (パンメル / 投げ) ----
    if (grabbing) {
      const victim = state.fighters.find((o) => o.id === f.grabbing);
      if (!victim || victim.grabbedBy !== f.id) {
        f.grabbing = null;
      } else if (input.attack && !f.prevAttack) {
        const dir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
        if (input.down) {
          releaseThrow(f, victim, 0, -350, 8, 0.5);
        } else if (input.up) {
          releaseThrow(f, victim, f.facing * 80, -820, 8, 0.6);
        } else if (dir !== 0) {
          const fwd = dir === f.facing;
          releaseThrow(f, victim, (fwd ? f.facing : -f.facing) * (fwd ? 720 : 680), -260, 9, 0.55);
        } else if (f.pummelCd <= 0) {
          f.pummelCd = 0.3;
          victim.damage = Math.min(999, victim.damage + 1.6);
          f.dealt += 1.6;
          victim.taken += 1.6;
          victim.hitlag = Math.max(victim.hitlag, 0.05);
          f.hitlag = Math.max(f.hitlag, 0.03);
          state.hitEvents.push({
            attacker: f.id, victim: victim.id, damage: 2,
            x: victim.x + victim.w / 2, y: victim.y, kb: 0, heavy: false,
          });
        }
      }
    }

    // ---- 吸い込み中 (吐く / 飲み込む) ----
    if (f.swallowing != null) {
      const victim = state.fighters.find((o) => o.id === f.swallowing);
      if (!victim || victim.swallowed == null) {
        f.swallowing = null;
      } else if (input.attack && !f.prevAttack) {
        victim.swallowed = null;
        f.swallowing = null;
        victim.vx = f.facing * 760;
        victim.vy = -320;
        victim.grounded = false;
        victim.damage = Math.min(999, victim.damage + 10);
        f.dealt += 10;
        victim.taken += 10;
        victim.hitstun = 0.7;
        victim.lastHitBy = f.id;
        victim.flashing = 0.1;
        spawnProjectile(state, f, "star", {
          damage: 8, baseKb: 260, growthKb: 2.6, lift: 120,
          vx: f.facing * 700, radius: 26, life: 1.2, gravity: 0,
        });
      } else if (input.special && !f.prevSpecial) {
        victim.swallowed = null;
        f.swallowing = null;
        victim.damage = Math.min(999, victim.damage + 8);
        f.dealt += 8;
        victim.taken += 8;
        victim.vy = -620;
        victim.vx = f.facing * 120;
        victim.grounded = false;
        victim.hitstun = 0.5;
        victim.lastHitBy = f.id;
      }
    }

    // ---- 移動 ----
    if (canAct && !busy && !shielding) {
      const dir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
      if (dir !== 0 && moveScale > 0) {
        f.vx = approach(f.vx, dir * WALK_SPEED * char.walkSpeed * moveScale, (f.grounded ? RUN_ACCEL : AIR_ACCEL) * STEP);
        if (!attacking) f.facing = dir > 0 ? 1 : -1;
      } else if (f.grounded) {
        f.vx = approach(f.vx, 0, GROUND_FRICTION * STEP);
      } else {
        f.vx = approach(f.vx, 0, AIR_FRICTION * STEP);
      }
    } else if (f.grounded && !busy) {
      f.vx = approach(f.vx, 0, GROUND_FRICTION * STEP);
    }

    // ---- ジャンプ ----
    if (input.jump && !f.prevJump) f.jumpBuffer = 0.11;
    if (canAct && !busy && f.jumpBuffer > 0) {
      if (f.grounded) {
        f.vy = char.jumpVel;
        f.grounded = false;
        f.jumpsLeft = char.jumps;
        f.jumpBuffer = 0;
      } else if (f.jumpsLeft > 0) {
        f.vy = char.doubleJumpVel;
        f.jumpsLeft -= 1;
        f.jumpBuffer = 0;
        f.flashing = 0.12;
      }
    }
    if (input.down && !f.grounded && f.vy > -200) {
      f.vy = Math.min(FAST_FALL_VY, f.vy + GRAVITY * char.gravity * 1.6 * STEP);
    }

    // ---- アピール ----
    if (canAct && !busy && input.taunt && !f.prevTaunt && f.grounded && !attacking) {
      f.tauntT = 1.1;
    }

    // ---- DK ためパンチのチャージ ----
    if (f.punchCharging) {
      if (input.special) {
        f.punchCharge = Math.min(1, f.punchCharge + STEP / 1.2);
      } else {
        f.punchCharging = false;
        f.attack = { kind: "neutralB", t: 0, hits: false, behavior: "chargePunch", charge: f.punchCharge };
        f.punchCharge = 0;
      }
    }

    // ---- スマッシュのため ----
    if (f.smashCharge) {
      const sc = f.smashCharge;
      sc.t += STEP;
      f.vx = approach(f.vx, 0, GROUND_FRICTION * STEP);
      const released = !input.attack;
      const cancel = input.shield && !f.prevShield;
      if (cancel) {
        f.smashCharge = null;
      } else if (released) {
        if (sc.t < 0.12) {
          const tiltKind = sc.kind === "fsmash" ? "ftilt" : sc.kind === "usmash" ? "utilt" : "dtilt";
          f.attack = { kind: tiltKind, t: 0, hits: false };
        } else {
          f.attack = { kind: sc.kind, t: 0, hits: false, charge: Math.min(1, sc.t) };
        }
        f.smashCharge = null;
      } else if (sc.t >= 1.0) {
        f.attack = { kind: sc.kind, t: 0, hits: false, charge: 1 };
        f.smashCharge = null;
      }
    }

    // ---- つかみ開始 (つかみボタン or シールド中に攻撃) ----
    const grabEdge = (input.grab && !f.prevGrab) || (input.attack && !f.prevAttack && f.shielding);
    if (canAct && !busy && grabEdge && f.grounded && !attacking && !f.smashCharge && f.grabCooldown <= 0) {
      const victim = state.fighters.find(
        (o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0 && !o.ledge && o.grabbedBy == null && o.swallowed == null,
      );
      if (victim) {
        const dx = victim.x + victim.w / 2 - (f.x + f.w / 2);
        const dy = victim.y - f.y;
        const inFront = Math.sign(dx) === f.facing || Math.abs(dx) < 40;
        if (Math.abs(dx) < 96 && Math.abs(dy) < 60 && inFront) {
          f.grabbing = victim.id;
          victim.grabbedBy = f.id;
          victim.grabTimer = 1.4;
          victim.attack = null;
          victim.smashCharge = null;
          victim.vx = 0;
          victim.vy = 0;
        } else {
          f.grabCooldown = 0.28;
        }
      } else {
        f.grabCooldown = 0.28;
      }
    }

    // ---- 通常攻撃の開始 ----
    if (canAct && !busy && input.attack && !f.prevAttack && f.attackCooldown <= 0 && !attacking && !shielding && !f.smashCharge) {
      if (!f.grounded) {
        const dir = input.down
          ? "dair"
          : input.up
            ? "uair"
            : input.left || input.right
              ? (input.left && f.facing === 1) || (input.right && f.facing === -1)
                ? "bair"
                : "fair"
              : "nair";
        f.attack = { kind: dir, t: 0, hits: false };
      } else if (Math.abs(f.vx) > 240) {
        f.attack = { kind: "dash", t: 0, hits: false };
        f.vx = f.facing * 420;
      } else {
        const dir = input.down ? "down" : input.up ? "up" : input.left || input.right ? "side" : "neutral";
        if (dir === "neutral") {
          f.attack = { kind: "jab", t: 0, hits: false };
        } else {
          f.smashCharge = {
            kind: dir === "side" ? "fsmash" : dir === "up" ? "usmash" : "dsmash",
            t: 0,
          };
        }
      }
    }

    // ---- 必殺ワザの開始 ----
    if (canAct && !busy && input.special && !f.prevSpecial && !attacking && !shielding && !f.smashCharge) {
      if (!(f.upBUsed && !f.grounded)) {
        const dir = input.down ? "down" : input.up ? "up" : input.left || input.right ? "side" : "neutral";
        const kind: AttackKind = dir === "neutral" ? "neutralB" : dir === "side" ? "sideB" : dir === "up" ? "upB" : "downB";
        const spec = specialDefOf(f, kind);
        if (spec.behavior === "chargePunch") {
          if (f.punchCharge >= 1) {
            f.attack = { kind, t: 0, hits: false, behavior: "chargePunch", charge: 1 };
            f.punchCharge = 0;
          } else {
            f.punchCharging = true;
          }
        } else {
          f.attack = { kind, t: 0, hits: false, behavior: spec.behavior };
          if (kind === "upB") f.upBUsed = true;
        }
      }
    }

    // ---- 攻撃の進行 ----
    if (f.attack) {
      const atk = f.attack;
      const d = attackDefOf(f, atk.kind);
      const beh = atk.behavior ?? behaviorOf(f, atk.kind);
      const spec =
        atk.kind === "neutralB" || atk.kind === "sideB" || atk.kind === "upB" || atk.kind === "downB"
          ? specialDefOf(f, atk.kind)
          : null;
      atk.t += STEP;
      const inActive = atk.t >= d.startup && atk.t <= d.startup + d.active;
      const isRise = beh === "spinRise" || beh === "punchRise" || beh === "spinningKong" || beh === "finalCutter";
      const isMulti = isRise || beh === "tornado";
      const isProjectileOnly = !!spec?.projectile || beh === "thunder";
      const hasMelee = !isMulti && beh !== "inhale" && beh !== "handSlap" && beh !== "stone" && !isProjectileOnly;

      // 上昇系: 判定中は上昇し続ける
      if (isRise && inActive) f.vy = -640;
      // ファイアフォックス: ため中は静止、発射後は狙った方向へ
      if (beh === "firefox" && atk.t < d.startup) {
        f.vx = 0;
        f.vy = 0;
      }
      if (beh === "firefox" && inActive) {
        const dirX = (input.right ? 1 : 0) - (input.left ? 1 : 0);
        const dirY = input.down ? 1 : input.up ? -1 : 0;
        const len = Math.hypot(dirX, dirY) || 1;
        const dx = dirX / len;
        const dy = dirY / len;
        f.vx = (dx !== 0 ? dx : f.facing) * 950;
        f.vy = dy * 950;
      }
      // ストーン: 急降下して無敵
      if (beh === "stone" && inActive) {
        f.vy = Math.min(1500, f.vy + GRAVITY * 2 * STEP);
        f.invuln = Math.max(f.invuln, 0.05);
      }
      // 突進系: 判定中は前方へ
      if (beh === "dashHit" && inActive) {
        f.vx = f.facing * (f.charId === "pikachu" ? 880 : 780);
      }
      // そらをとぶ: 発生時に瞬間移動
      if (beh === "teleport" && !atk.spawned && atk.t >= d.startup) {
        atk.spawned = true;
        const dirX = (input.right ? 1 : 0) - (input.left ? 1 : 0);
        const dirY = input.down ? 1 : input.up ? -1 : 0;
        const dx = dirX !== 0 ? dirX : f.facing;
        const dy = dirY !== 0 ? dirY : -1;
        f.x += dx * 230;
        f.y += dy * 150;
        f.x = Math.max(-100, Math.min(stage.width + 100 - f.w, f.x));
        f.vx = 0;
        f.vy = 0;
      }
      // 飛び道具・かみなり・ハンドスラップの発生
      if (!atk.spawned && atk.t >= d.startup && spec) {
        if (spec.behavior === "thunder") {
          atk.spawned = true;
          state.projectiles.push({
            id: state.projId++, owner: f.id, kind: "thunderBolt",
            x: f.x + f.w / 2, y: f.y - 430, vx: 0, vy: 1500,
            damage: spec.damage, baseKb: spec.baseKb, growthKb: spec.growthKb, lift: spec.lift,
            radius: 40, life: 1.2, gravity: 0, hitsOwner: true, reflectable: false,
          });
        } else if (spec.projectile) {
          atk.spawned = true;
          spawnProjectile(state, f, spec.projectile, {
            damage: spec.damage, baseKb: spec.baseKb, growthKb: spec.growthKb, lift: spec.lift,
            vx: f.facing * (spec.projSpeed ?? 500),
            vy: spec.projectile === "bomb" ? -260 : 0,
            radius: spec.radius,
            life: spec.projectile === "boomerang" ? 2.2 : 2.5,
            gravity: spec.projGravity ?? 0,
            fuse: spec.projectile === "bomb" ? 1.8 : undefined,
          });
        } else if (spec.behavior === "handSlap") {
          atk.spawned = true;
          for (const o of state.fighters) {
            if (o === f || o.respawn > 0 || o.invuln > 0 || o.stocks <= 0 || o.ledge) continue;
            const dx = o.x + o.w / 2 - (f.x + f.w / 2);
            if (Math.abs(dx) < 150 && Math.abs(o.y - f.y) < 90) {
              applyHit(state, f, o, {
                damage: d.damage, baseKb: d.baseKb, growthKb: d.growthKb, lift: d.lift,
                dir: dx >= 0 ? 1 : -1, x: f.x + f.w / 2, y: f.y, heavy: false,
              });
            }
          }
        }
      }
      // すいこみ: 前方の相手を吸い込む
      if (beh === "inhale" && inActive && f.swallowing == null) {
        const victim = state.fighters.find(
          (o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0 && !o.ledge && o.grabbedBy == null && o.swallowed == null,
        );
        if (victim) {
          const dx = victim.x + victim.w / 2 - (f.x + f.w / 2);
          const dy = victim.y - f.y;
          if (Math.abs(dx) < 90 && Math.abs(dy) < 60 && Math.sign(dx) === f.facing) {
            victim.swallowed = { by: f.id, t: 1.6 };
            f.swallowing = victim.id;
            victim.attack = null;
            victim.smashCharge = null;
          }
        }
      }
      // ストーン着地: 衝撃波
      if (beh === "stone" && f.grounded && !atk.spawned) {
        atk.spawned = true;
        for (const o of state.fighters) {
          if (o === f || o.respawn > 0 || o.invuln > 0 || o.stocks <= 0 || o.ledge) continue;
          const dx = o.x + o.w / 2 - (f.x + f.w / 2);
          if (Math.abs(dx) < 130 && Math.abs(o.y - f.y) < 80) {
            applyHit(state, f, o, {
              damage: d.damage, baseKb: d.baseKb, growthKb: d.growthKb, lift: d.lift,
              dir: dx >= 0 ? 1 : -1, x: f.x + f.w / 2, y: f.y, heavy: true,
            });
          }
        }
        state.shake = Math.min(1, state.shake + 0.4);
      }
      // 多段ヒット (上昇系・トルネード): 0.09 秒ごとに小ダメージ
      if (isMulti && inActive) {
        const last = atk.lastHitAt ?? -1;
        if (atk.t - last >= 0.09) {
          const victim = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0);
          if (victim && victim.invuln <= 0 && !victim.ledge) {
            const center = hitboxCenter(f, d);
            if (circleHitsBox(center.x, center.y, d.radius, victim)) {
              atk.lastHitAt = atk.t;
              applyHit(state, f, victim, {
                damage: 3, baseKb: 120, growthKb: 1.2, lift: 60,
                dir: f.facing, x: center.x, y: center.y, heavy: false, noInterrupt: true,
              });
            }
          }
        }
      }
      // 多段ヒットの〆 (判定終了時に本ダメージ)
      if (isMulti && !atk.hits && atk.t >= d.startup + d.active && atk.t < d.startup + d.active + 0.12) {
        const victim = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0);
        if (victim && victim.invuln <= 0 && !victim.ledge) {
          const center = hitboxCenter(f, d);
          if (circleHitsBox(center.x, center.y, d.radius, victim)) {
            atk.hits = true;
            const vInput = inputs[victim.id - 1] ?? EMPTY_INPUT;
            applyHit(state, f, victim, {
              damage: d.damage, baseKb: d.baseKb, growthKb: d.growthKb, lift: d.lift,
              dir: f.facing, x: center.x, y: center.y, heavy: true,
              diX: (vInput.right ? 1 : 0) - (vInput.left ? 1 : 0),
              diUp: !!vInput.up, diDown: !!vInput.down,
            });
          }
        }
      }
      // 通常の近接ヒット判定
      if (hasMelee && !atk.hits && inActive) {
        const center = hitboxCenter(f, d);
        const victim = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0);
        if (victim && victim.invuln <= 0 && !victim.ledge && circleHitsBox(center.x, center.y, d.radius, victim)) {
          const chargeScale = 1 + 0.5 * (atk.charge ?? 0);
          const dmg = d.damage * chargeScale;
          const kbScale = 1 + 0.3 * (atk.charge ?? 0);
          const vInput = inputs[victim.id - 1] ?? EMPTY_INPUT;
          const isCape = beh === "cape";
          applyHit(state, f, victim, {
            damage: dmg, baseKb: d.baseKb * kbScale, growthKb: d.growthKb, lift: d.lift,
            dir: f.facing, x: center.x, y: center.y,
            heavy: d.baseKb * kbScale > 420 || atk.kind === "special",
            diX: (vInput.right ? 1 : 0) - (vInput.left ? 1 : 0),
            diUp: !!vInput.up, diDown: !!vInput.down,
            bury: beh === "headbutt",
          });
          if (isCape) victim.facing = (f.facing * -1) as 1 | -1;
          atk.hits = true;
        }
      }
      if (f.attack && f.attack.t >= d.startup + d.active + d.recovery) {
        const wasFinalCutter = f.attack.behavior === "finalCutter";
        f.attack = null;
        f.attackCooldown = d.cooldown;
        if (wasFinalCutter && f.grounded) {
          spawnProjectile(state, f, "wave", {
            damage: 6, baseKb: 200, growthKb: 2.0, lift: 80,
            vx: f.facing * 420, radius: 26, life: 1.4, gravity: 0,
          });
        }
      }
    }

    // ---- 物理 ----
    f.vy = Math.min(MAX_FALL, f.vy + GRAVITY * char.gravity * STEP);
    f.vx = Math.max(-MAX_HORIZONTAL, Math.min(MAX_HORIZONTAL, f.vx));
    const prevBottom = f.y + f.h;
    f.x += f.vx * STEP;
    f.y += f.vy * STEP;

    // 壁 (oneWay=false の足場は横からも当たる)
    for (const p of stage.platforms) {
      if (p.oneWay) continue;
      const overlapX = f.x + f.w > p.x && f.x < p.x + p.w;
      const overlapY = f.y + f.h > p.y && f.y < p.y + p.h;
      if (!overlapY) continue;
      // 上から乗る
      if (f.vy >= 0 && prevBottom <= p.y + 6 && overlapX) {
        f.y = p.y - f.h;
        f.vy = 0;
        f.grounded = true;
        f.jumpsLeft = char.jumps;
        f.upBUsed = false;
        f.airDodgeUsed = false;
        continue;
      }
      if (!overlapX) continue;
      // 横から入った場合は押し出す
      if (f.x + f.w / 2 < p.x + p.w / 2) {
        f.x = p.x - f.w;
        if (f.vx > 0) f.vx = 0;
      } else {
        f.x = p.x + p.w;
        if (f.vx < 0) f.vx = 0;
      }
    }

    // すり抜け足場 (下からは通れる)
    if (f.vy >= 0) {
      for (const p of stage.platforms) {
        if (!p.oneWay) continue;
        const overlapX = f.x + f.w > p.x + 4 && f.x < p.x + p.w - 4;
        if (!overlapX) continue;
        if (prevBottom <= p.y + 2 && f.y + f.h >= p.y) {
          f.y = p.y - f.h;
          f.vy = 0;
          f.grounded = true;
          f.jumpsLeft = char.jumps;
          f.upBUsed = false;
          f.airDodgeUsed = false;
        }
      }
    }
    if (f.grounded) {
      const supported = stage.platforms.some(
        (p) => f.x + f.w > p.x + 2 && f.x < p.x + p.w - 2 && Math.abs(f.y + f.h - p.y) < 3,
      );
      if (!supported) f.grounded = false;
    }
    // 地面を離れた直後はがけをつかめない (本家と同じルール)
    if (wasGrounded && !f.grounded) {
      f.ledgeCooldown = Math.max(f.ledgeCooldown, 0.3);
    }
    const justLanded = !wasGrounded && f.grounded;
    // 着地で攻撃をキャンセル (着地隙)
    if (justLanded && f.attack) {
      const wasUpB = f.attack.kind === "upB";
      f.attack = null;
      f.attackCooldown = Math.max(f.attackCooldown, wasUpB ? 0.15 : 0.12);
    }

    // ---- がけつかまり判定 ----
    if (!f.grounded && !f.ledge && f.ledgeCooldown <= 0 && f.respawn <= 0 && f.hitstun <= 0) {
      const main = mainPlatform(stage);
      const cx = f.x + f.w / 2;
      const topY = main.y;
      if (f.y > topY - 14 && f.y < topY + 80) {
        const dLeft = Math.abs(cx - main.x);
        const dRight = Math.abs(cx - (main.x + main.w));
        if (dLeft < 42 || dRight < 42) {
          const side = dLeft <= dRight ? -1 : 1;
          const edgeX = side === -1 ? main.x : main.x + main.w;
          f.x = edgeX - f.w / 2;
          f.y = topY - 2;
          f.vx = 0;
          f.vy = 0;
          f.grounded = false;
          f.ledge = { side: side as 1 | -1, t: 0 };
          f.invuln = Math.max(f.invuln, 0.6);
          f.jumpsLeft = char.jumps;
          f.upBUsed = false;
          f.attack = null;
          f.smashCharge = null;
          f.punchCharging = false;
        }
      }
    }

    // ---- 場外 (KO) ----
    const b = stage.blast;
    const bs = state.blastScale;
    const bcx = stage.width / 2;
    const bcy = stage.height / 2;
    const bl = bcx + (b.left - bcx) * bs;
    const br = bcx + (b.right - bcx) * bs;
    const bt = bcy + (b.top - bcy) * bs;
    const bb = bcy + (b.bottom - bcy) * bs;
    if (f.x + f.w < bl || f.x > br || f.y > bb || f.y + f.h < bt) {
      f.stocks = Math.max(0, f.stocks - 1);
      f.koCount += 1;
      state.koEvents.push({ fighter: f.id, by: f.lastHitBy, x: f.x, y: f.y });
      state.shake = 1;
      state.koZoom = { x: f.x + f.w / 2, y: f.y + f.h / 2, t: f.stocks === 0 ? 1.0 : 0.6 };
      if (f.stocks <= 0) {
        f.respawn = 0;
        if (state.finishing <= 0 && !state.over) {
          state.finishing = 1.0;
          state.slowmoT = 1.0;
          state.winner = f.id === 1 ? 2 : 1;
        }
      } else {
        const spawn = stage.spawns[f.id - 1];
        f.x = spawn.x;
        f.y = spawn.y - f.h;
        f.vx = 0;
        f.vy = 0;
        f.damage = 0;
        f.respawn = 0.9;
        f.invuln = RESPAWN_INVULN;
        f.grounded = false;
        f.jumpsLeft = char.jumps;
        f.upBUsed = false;
        f.airDodgeUsed = false;
        f.hitstun = 0;
        f.attack = null;
        f.smashCharge = null;
        f.punchCharging = false;
        f.punchCharge = 0;
        f.ledge = null;
        f.dodge = null;
        f.grabbedBy = null;
        f.grabbing = null;
        f.swallowed = null;
        f.swallowing = null;
        f.lastHitBy = null;
        for (const o of state.fighters) {
          if (o.grabbing === f.id) o.grabbing = null;
          if (o.swallowing === f.id) o.swallowing = null;
        }
      }
    }

    syncEdges(f, input);
  }

  updateProjectiles(state);

  // ---- サドンデス (制限時間切れ) ----
  if (!state.over && state.finishing <= 0 && state.timeLimit > 0 && !state.suddenDeath && state.fightTime >= state.timeLimit) {
    state.suddenDeath = true;
    state.blastScale = 0.72;
    for (const f of state.fighters) {
      if (f.stocks > 0) f.damage = 300;
    }
    state.shake = 1;
  }

  state.hitEvents.length = Math.min(state.hitEvents.length, 12);
}

/**
 * 実時間を固定ステップに分割して進める。
 * @param dtMs 前フレームからの経過ミリ秒 (タブ復帰時などの巨大な値は丸める)
 * @returns 実行したステップ数
 */
export function stepMatch(state: MatchState, dtMs: number, inputs: [FighterInput, FighterInput], maxSteps = 6): number {
  if (state.over) return 0;
  if (state.slowmoT > 0) state.slowmoT = Math.max(0, state.slowmoT - dtMs / 1000);
  const scale = state.slowmoT > 0 ? 0.35 : 1;
  const clamped = (Math.max(0, Math.min(120, dtMs)) / 1000) * scale;
  let remaining = clamped;
  let steps = 0;
  while (remaining >= STEP && steps < maxSteps) {
    tickOnce(state, inputs);
    remaining -= STEP;
    steps += 1;
    if (state.over) break;
  }
  return steps;
}

/** 描画側でイベントを消費する (多重表示を防ぐ)。 */
export function drainEvents(state: MatchState): { hits: HitEvent[]; kos: KoEvent[]; breaks: ShieldBreakEvent[] } {
  const hits = state.hitEvents.slice();
  const kos = state.koEvents.slice();
  const breaks = state.shieldBreaks.slice();
  state.hitEvents.length = 0;
  state.koEvents.length = 0;
  state.shieldBreaks.length = 0;
  return { hits, kos, breaks };
}

// ---- CPU ----
// 難易度で反応速度と攻撃頻度を変える。1-9 の数値レベルにも対応。
export type CpuLevel = "easy" | "normal" | "hard";

const CPU_PROFILE: Record<CpuLevel, { react: number; aggro: number; jumpChance: number; shieldChance: number }> = {
  easy: { react: 0.28, aggro: 0.35, jumpChance: 0.2, shieldChance: 0.05 },
  normal: { react: 0.16, aggro: 0.6, jumpChance: 0.4, shieldChance: 0.18 },
  hard: { react: 0.08, aggro: 0.85, jumpChance: 0.6, shieldChance: 0.35 },
};

type CpuProfile = {
  react: number; aggro: number; jumpChance: number; shieldChance: number;
  dodgeChance: number; specialChance: number;
};

function cpuInputWithProfile(state: MatchState, self: FighterState, p: CpuProfile, t: number, levelNum = 5): FighterInput {
  const foe = state.fighters.find((f) => f.id !== self.id);
  if (!foe || state.over) return EMPTY_INPUT;
  const dx = foe.x + foe.w / 2 - (self.x + self.w / 2);
  const dy = foe.y - self.y;
  const dist = Math.abs(dx);
  const dir = dx > 0 ? 1 : -1;
  // 時間で揺らぐ擬似ランダム (Math.random を毎フレーム使うと暴れるため)
  const noise = Math.sin(t * 3.1 + self.id * 1.7);
  const reacting = noise > -1 + p.react * 2;
  const away = Math.abs(self.x + self.w / 2 - getStage(state.stageId).width / 2) > 520;

  const input: FighterInput = { ...EMPTY_INPUT };
  if (!reacting) return input;

  // 場外に出そうなら中央へ戻る (復帰は上必殺ワザで)
  if (away && !self.grounded) {
    input.left = self.x > getStage(state.stageId).width / 2;
    input.right = !input.left;
    if (self.jumpsLeft > 0) {
      input.jump = true;
    } else {
      input.special = true;
      input.up = true;
    }
    return input;
  }
  // 下に落ちていたら上必殺ワザで復帰
  if (!self.grounded && self.y > getStage(state.stageId).height * 0.6 && self.jumpsLeft === 0) {
    input.special = true;
    input.up = true;
    return input;
  }

  if (dist > 70) {
    input.left = dir < 0;
    input.right = dir > 0;
  }
  if (dy < -70 && self.grounded && Math.sin(t * 1.7 + self.id) > 1 - p.jumpChance) input.jump = true;
  if (!self.grounded && self.vy > 200 && self.jumpsLeft > 0 && dist > 90 && Math.random() < 0.03) input.jump = true;
  if (dist < 86 && self.attackCooldown <= 0 && self.hitstun <= 0) {
    // 攻撃の頻度を aggro で調整
    if (Math.random() < 0.5 * p.aggro + 0.02) input.attack = true;
  }
  // 遠距離では飛び道具 (必殺ワザ) を使う
  if (dist > 150 && dist < 420 && Math.random() < p.specialChance * 0.02) input.special = true;
  // 相手が攻撃中なら回避
  if (foe.attack && dist < 130 && Math.random() < p.dodgeChance * 0.1) {
    input.shield = true;
    input.left = dir < 0;
    input.right = dir > 0;
  }
  if (dist < 54 && Math.random() < p.shieldChance * 0.02) input.shield = true;
  // たまにつかむ
  if (dist < 60 && Math.random() < 0.01 * (levelNum / 9)) input.grab = true;
  // 余裕があるときはアピール (上級のみ)
  if (levelNum >= 7 && foe.damage > 130 && Math.random() < 0.002) input.taunt = true;
  return input;
}

export function cpuInput(state: MatchState, self: FighterState, level: CpuLevel, t: number): FighterInput {
  const base = CPU_PROFILE[level];
  const levelNum = level === "easy" ? 1 : level === "hard" ? 9 : 5;
  return cpuInputWithProfile(
    state, self,
    { ...base, dodgeChance: 0.08, specialChance: 0.1 },
    t, levelNum,
  );
}

/** CPU レベル 1-9 (1 = よわい、5 = ふつう、9 = 最強)。 */
export function cpuInputByLevel(state: MatchState, self: FighterState, level: number, t: number): FighterInput {
  const lv = Math.max(1, Math.min(9, Math.round(level)));
  const k = (lv - 1) / 8;
  const p: CpuProfile = {
    react: 0.3 + (0.05 - 0.3) * k,
    aggro: 0.3 + (0.95 - 0.3) * k,
    jumpChance: 0.15 + (0.7 - 0.15) * k,
    shieldChance: 0.05 + (0.45 - 0.05) * k,
    dodgeChance: 0.02 + (0.28 - 0.02) * k,
    specialChance: 0.05 + (0.45 - 0.05) * k,
  };
  return cpuInputWithProfile(state, self, p, t, lv);
}

/** 表示用: ダメージ % に応じた色。 */
export function damageColor(damage: number): string {
  if (damage < 40) return "#e8f0ff";
  if (damage < 80) return "#ffd166";
  if (damage < 120) return "#ff9f43";
  if (damage < 180) return "#ff6b6b";
  return "#ff2e63";
}
