// フォートナイト（3Dバトルロイヤル）のゲームエンジン：全体進行のオーケストレーター。
// three には依存しない純粋ロジックのみ。型とシグネチャは fortniteTypes.ts の契約通り。
// 地形・戦闘・建築・ボットの詳細は各モジュールに委譲し、ここでは進行・
// 移動・発射（武器なしのときのつるはし近接攻撃を含む）・ストーム・勝敗だけを扱う。
//
// 注意点（他班との共有事項）：
// - terrain 班の busFrom/busTo は y=0 で返るため、バスの飛行高度はここで
//   BUS_ALTITUDE（300m）とし、busFrom/busTo は XZ の経路として使う。
// - terrain 班の createWorld は World 型に chestSpots / pois を返す。
//   宝箱スポットは候補位置で、実際の宝箱は createGame で出現率 50% を
//   適用して state.chests に作る（開封前は loot には出さない）。
// - LootItem には素材の種類フィールドが無いため、素材ルートは木材に加算する。
// - 建築ピースの上に立つ処理はマントル（P4・2026-11-25）で入った。
//   ジャンプ中に前方の上面（建物の屋根・ピース上面）へよじ登り、
//   その上面に立っている間は上面の高さを足場とする。上面への着地
//   （落下中に横切った場合）も同じ扱い。グライダー着地は従来通り
//   地形のみ。ピースは銃弾を遮るカバーとしても働く。
// - Input の toggleBuild / placeBuild / harvest / useHeal / reload は
//   1 フレームだけ true になるパルス入力として扱う（描画班・ボット班と共有）。

import { createWorld } from "./fortniteTerrain";
import {
  HEALS,
  WEAPONS,
  applyHit,
  createWeaponInstance,
  damageAtDistance,
  BLOOM_DECAY_PER_SEC,
  BLOOM_PER_SHOT,
  FIRST_SHOT_ACCURACY_DELAY,
  effectiveSpread,
  getWeapon,
  getHealDef,
  startHeal,
  updateHeal,
} from "./fortniteCombat";
import {
  EDIT_RANGE,
  canPlacePiece,
  damagePiece,
  findEditTarget,
  harvestFrom,
  placePiece,
  togglePieceEdit,
} from "./fortniteBuild";
import { createBots, updateBots } from "./fortniteBots";
import {
  DUEL_ARENA_HALF,
  DUEL_ARENA_MARGIN,
  DUEL_RESPAWN_DELAY,
  DUEL_RIVAL_NAME,
  applyDuelSiphon,
  createDuelArenaPieces,
  createDuelState,
  duelBotSkill,
  giveDuelLoadout,
  recordDuelKill,
  resetDuelRound,
} from "./fortniteDuel";
import {
  CREATIVE_FLY_SPEED,
  CREATIVE_GRAVITY_MULT,
  CREATIVE_ISLAND_HALF,
  CREATIVE_MATERIALS,
  CREATIVE_PIECE_LIMIT,
  createCreativeWorld,
  creativeDeleteTarget,
  getCreativeSettings,
} from "./fortniteCreative";
import {
  aliveAllies,
  aliveTeamCount,
  isTeammate,
  mulberry32,
  playerTeamAlive,
  teamPlacement,
  type BuildMaterial,
  type BuildPiece,
  type Building,
  type Chest,
  type CreateGameOptions,
  type FighterState,
  type GameMode,
  type GameState,
  type HealKind,
  type Input,
  type InteractKind,
  type LootItem,
  type MantleSurface,
  type Prop,
  type Rarity,
  type SavedStats,
  type SoundEvent,
  type SoundName,
  type StormPhase,
  type TeamSize,
  type Vec3,
  type WeaponDef,
  type WeaponInst,
  type WeaponKind,
} from "./fortniteTypes";

const STATS_KEY = "xcord:fortnite-stats";

/** バスの飛行高度（m）。terrain の busFrom/busTo は y=0 のためここで決める。 */
const BUS_ALTITUDE = 300;
/** バスがマップを横切る時間（秒）。 */
const BUS_DURATION = 25;
/** グライダー降下速度（m/s、ピッチ0の基準値）。 */
const GLIDE_FALL_SPEED = 12;
/** グライダー前進速度（m/s、ピッチ0の基準値）。 */
const GLIDE_FORWARD_SPEED = 8;
/** グライダーのダイブ：ピッチ1radあたりの降下速度の変化（下向き=ピッチ負で速くなる）。 */
const GLIDE_FALL_PER_PITCH = 5;
/** グライダーのダイブ：ピッチ1radあたりの前進速度の変化。 */
const GLIDE_FORWARD_PER_PITCH = 10 / 3;
/** グライダー降下速度の範囲（m/s）。ピッチ±1.2radでちょうど両端に届く。 */
const GLIDE_FALL_MIN = 6;
const GLIDE_FALL_MAX = 18;
/** グライダー前進速度の範囲（m/s）。 */
const GLIDE_FORWARD_MIN = 4;
const GLIDE_FORWARD_MAX = 12;
/** 歩行速度（m/s）。 */
const WALK_SPEED = 6;
/** ダッシュ速度（m/s）。本家比 550/410 ≒ 1.34 に合わせ 9 → 8.0（6 × 1.33）。 */
const SPRINT_SPEED = 8;
/** 照準中の移動速度倍率（×0.55）。 */
const AIM_MOVE_MULT = 0.55;
/** しゃがみ中の移動速度倍率（×0.5 → 3m/s）。 */
const CROUCH_MOVE_MULT = 0.5;
/** スタミナ上限。 */
const STAMINA_MAX = 100;
/** ダッシュ中のスタミナ消費（/秒）。100 → 約5秒で枯渇。 */
const STAMINA_DRAIN_PER_SEC = 20;
/** 非ダッシュ時のスタミナ回復（/秒）。0 → 約6.7秒で全快。 */
const STAMINA_REGEN_PER_SEC = 15;
/** スライド中の減速（m/s^2）。8m/s → 3m/s まで約2秒・約11m滑る。 */
const SLIDE_DECAY_PER_SEC = 2.5;
/** スライド終了速度（= しゃがみ速度）。ここまで落ちたらしゃがみへ移行。 */
const SLIDE_END_SPEED = WALK_SPEED * CROUCH_MOVE_MULT;
/** 落下ダメージ開始距離（m）。約15m（3〜4階）から。 */
const FALL_DAMAGE_START_DIST = 15;
/** 落下ダメージの最小値（15mちょうどで 10HP）。 */
const FALL_DAMAGE_MIN = 10;
/** 致命傷になる落下距離（m）。約30m（6階）で 100 ダメージ。 */
const FALL_LETHAL_DIST = 30;
/** オーバーシールド上限（ゼロビルド専用。BRでは使わない）。 */
export const OVERSHIELD_MAX = 50;
/** オーバーシールドの回復開始までの遅延（被弾から5秒。設計値）。 */
export const OVERSHIELD_REGEN_DELAY = 5;
/** オーバーシールドの回復速度（HP/秒。設計値・約7）。 */
export const OVERSHIELD_REGEN_PER_SEC = 7;
/** オーバーシールドの回復再開時刻。被弾で time+5、バス降下で time に
 * リセットされる。バス搭乗中は Infinity（回復しない）。 */
const overshieldRegenAt = new WeakMap<FighterState, number>();
/** しゃがみ／スライド時のヒットボックス中心高さ（立位は 1.0m）。 */
const CROUCH_HIT_CENTER_Y = 0.7;
/** しゃがみ／スライド時の当たり半径（立位は 0.7m）。 */
const CROUCH_HIT_RADIUS = 0.55;
/** ジャンプ初速（m/s）。重力 -25m/s^2 で約 1.6m 跳ぶ。 */
const JUMP_SPEED = 9;
/** 重力（m/s^2）。 */
const GRAVITY = -25;
/** マップの移動可能範囲（|x|,|z| <= 990）。 */
const MAP_BOUND = 990;
/** ルート拾得半径（m）。 */
const PICKUP_RADIUS = 2.5;
/**
 * 武器の自動拾得（1502項目7）。本家の「Auto Pick Up Weapons」は
 * オプトインで既定オフのため、既定は false。FortniteGame.tsx が
 * 設定画面（fortniteSettings.ts の autoPickupWeapons）の値で
 * setAutoPickupWeapons を呼ぶ。ボットは常に自動拾得する。
 * 弾薬・回復・素材の自動拾得は本家と同じ挙動のため常時オン。
 */
let autoPickupWeapons = false;
export function setAutoPickupWeapons(v: boolean): void {
  autoPickupWeapons = v;
}

/** レア度の順位（交換判定用。1502項目7）。 */
const RARITY_RANK: Record<Rarity, number> = {
  common: 0,
  uncommon: 1,
  rare: 2,
  epic: 3,
  legendary: 4,
};
/** インタラクト（P6・Eキー長押し）の到達距離（m）。 */
export const INTERACT_RANGE = 2.5;
/** 宝箱スポットの出現率（本家 v14.00 の値 50%。設計書項目2）。 */
export const CHEST_SPAWN_RATE = 0.5;
/** 標準宝箱がレア宝箱（青）に置き換わる率（設計値 10%。公式数値なし）。 */
export const CHEST_RARE_RATE = 0.1;
/** 宝箱の開封時間（秒。Eキー長押し。設計値）。 */
export const CHEST_OPEN_TIME = 1.0;
/** 宝箱の環境音（ハム音）が聞こえる距離（m）。 */
export const CHEST_HUM_RANGE = 15;
/** 宝箱1個あたりのバトルパスXP（設計値）。 */
export const CHEST_XP = 10;
/** 宝箱1個あたりのVコイン（Bars相当。設計値。ゲーム内獲得通貨）。 */
export const CHEST_VCOINS = 5;
/** 宝箱から出る素材の量（本家仕様：素材30）。 */
export const CHEST_MATERIAL_AMOUNT = 30;
/** マントル（P4・よじ登り）で登れる最大の高さ（m）。設計値。 */
export const MANTLE_MAX_HEIGHT = 1.2;
/** マントル判定で前を見る距離（m）。 */
const MANTLE_REACH = 1.5;
/** マントルを許す最大の落下速度（m/s）。急降下中は掴めない。 */
const MANTLE_MAX_FALL_SPEED = 8;
/** 足場の端の余裕（m）。この範囲内ならまだ足場の上にいるとみなす。 */
const STAND_EDGE_MARGIN = 0.3;
/** 足場に立っているファイターの上面（建物の屋根・建築ピースの上面）。 */
const standSurface = new WeakMap<FighterState, MantleSurface>();
/** インタラクトの範囲外判定の遊び（m）。移動キャンセルと二重にならないよう少し余裕を持たせる。 */
const INTERACT_RANGE_MARGIN = 0.5;
/** インタラクト完了時に呼ぶコールバック（GameState をシリアライズ可能に保つため WeakMap に置く）。 */
const interactCallbacks = new WeakMap<FighterState, () => void>();
/** つるはしの射程（m）。 */
const HARVEST_RANGE = 3;
/** つるはしのクールダウン（秒）。収穫と近接攻撃で同じ値を使う。 */
const HARVEST_COOLDOWN = 0.8;
/** つるはし近接攻撃のダメージ。 */
const PICKAXE_MELEE_DAMAGE = 20;
/** つるはし近接攻撃の射程（m）。 */
const PICKAXE_MELEE_RANGE = 3;
/** つるはし近接攻撃の正面判定（60°幅 → cos30°）。 */
const PICKAXE_MELEE_CONE_COS = Math.cos(Math.PI / 6);
/**
 * 武器切り替えの装備時間（秒。1102 #3・ダブルポンプ封じ）。
 * 本家はショットガン・リボルバー・ハンドキャノン・ロケットランチャーに
 * 装備時間を導入した。xcord の WEAPONS にはショットガンしか無いため
 * ショットガンだけ 0.5秒、他は 0（即発射）。リボルバー等は武器追加時に
 * ここへ足す。武器定義（fortniteCombat.ts の WEAPONS）は戦闘・建築班の
 * 担当のため触らず、エンジン側の表で持つ。
 */
const EQUIP_TIME_BY_KIND: Record<WeaponKind, number> = {
  shotgun: 0.5,
  ar: 0,
  smg: 0,
  sniper: 0,
  pistol: 0,
};
/** 回復中の移動速度倍率（1102 #5。歩行速度に掛ける。×0.6）。 */
const HEAL_MOVE_MULT = 0.6;
/** つるはしの振りモーションの長さ（秒。1102 #10。描画班と共有）。 */
export const PICKAXE_SWING_TIME = 0.4;
/** つるはし専用スロットの currentSlot 値（input.slot = 6。1102 #10）。 */
const PICKAXE_SLOT_INDEX = 5;
/** ランチパッドの数（1102 #13。POI の先頭からこの数だけ置く）。 */
const LAUNCHPAD_COUNT = 4;
/** ランチパッドの発動半径（m。中心からこの範囲で発動）。 */
export const LAUNCHPAD_RADIUS = 1.6;
/** ランチパッドの跳躍初速（m/s。重力 -25m/s^2 で約 9.7m 跳ぶ）。 */
export const LAUNCHPAD_VY = 22;
/** 射線の最大到達距離（m）。 */
const MAX_SHOT_DIST = 400;
/** プロップの既定HP（1502項目10。種類別）。 */
const PROP_DEFAULT_HP: Record<string, number> = { tree: 150, rock: 150, car: 200 };
/** つるはしの1ヒットでプロップに与えるダメージ（1502項目10）。 */
const PROP_HARVEST_DAMAGE = 50;
/** スナイパーの弾の重力（実重力 9.8m/s^2。gravityScale を掛ける）。 */
const BULLET_GRAVITY = 9.8;
/** スナイパーの弾の最大飛翔距離（m。超えたら消える）。 */
const PROJECTILE_MAX_DIST = 500;
/** 頭部ヒットボックスの中心高さ（立位。足元からの高さ m）。 */
const HEAD_CENTER_Y = 1.6;
/** 頭部ヒットボックスの半径（m）。 */
const HEAD_RADIUS = 0.32;
/** しゃがみ／スライド時の頭部ヒットボックスの中心高さ（m）。 */
const CROUCH_HEAD_CENTER_Y = 1.05;
/** しゃがみ／スライド時の頭部ヒットボックスの半径（m）。 */
const CROUCH_HEAD_RADIUS = 0.3;
/** ファイターの当たり半径（m）。拡散で広がる。 */
const FIGHTER_HIT_RADIUS = 0.7;
/** ターボ建築の設置間隔（秒。2102 #1）。本家と同じく長押しで連続設置するが、
 * 1ティック（約60Hz）ごとの設置は素材を一瞬で溶かすため、0.05秒（最大20個/秒）
 * で間隔を空ける。単発クリックの初回は即設置される（lastBuildAt 未設定時は即可）。
 * ターボ設定オフのときも同じ間隔が効く（連打の暴走防止）。 */
export const TURBO_BUILD_INTERVAL = 0.05;
/** 建築ピースの当たり半径（m、簡易球判定）。 */
const PIECE_HIT_RADIUS = 2.8;
/**
 * エディットで開けた穴の半径（m）。壁の中心からこの範囲内を通る弾は
 * 穴をすり抜ける（当たり判定なし）。壁は 4m 四方で、穴は中央の
 * 1タイル分（約2m四方・内接円の半径 1.0m）として扱う。穴の「描画」は
 * クリエ班の担当のため、ここでは当たり判定だけを穴に合わせる。
 */
export const EDIT_HOLE_RADIUS = 1.0;

// ---- 音イベント（2026-11-25 エモート・音班） ----
// エンジンは音を直接鳴らさない。行動が起きた箇所で emitSound() を呼び、
// UI（FortniteGame.tsx）が毎フレーム drainSoundEvents() で取り出して
// playSound() する（距離減衰・パンは UI 側で付ける）。
// キューは最大 64 件（UI が止まっても無限に溜まらないよう古いものから捨てる）。

export const SOUND_EVENT_QUEUE_MAX = 64;

/** 音イベントをキューへ追加する。pos があれば音源の位置、volume は追加倍率。 */
export function emitSound(
  state: GameState,
  name: SoundName,
  pos?: Vec3,
  volume?: number,
): void {
  if (!state.soundEvents) state.soundEvents = [];
  state.soundEvents.push({
    name,
    pos: pos ? { ...pos } : undefined,
    volume,
  });
  if (state.soundEvents.length > SOUND_EVENT_QUEUE_MAX) {
    state.soundEvents.splice(
      0,
      state.soundEvents.length - SOUND_EVENT_QUEUE_MAX,
    );
  }
}

/** 未再生の音イベントを全て取り出してキューを空にする（毎フレーム UI が呼ぶ）。 */
export function drainSoundEvents(state: GameState): SoundEvent[] {
  if (!state.soundEvents || state.soundEvents.length === 0) return [];
  const events = state.soundEvents;
  state.soundEvents = [];
  return events;
}

/** 武器種別 → 発射音。 */
export function shotSoundForKind(kind: WeaponDef["kind"]): SoundName {
  switch (kind) {
    case "shotgun":
      return "shot-shotgun";
    case "smg":
      return "shot-smg";
    case "sniper":
      return "shot-sniper";
    case "pistol":
      return "shot-pistol";
    case "ar":
    default:
      return "shot-ar";
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** yaw=0 で -Z が前。build 班と共有する前方ベクトル。 */
function forwardOf(yaw: number): { x: number; z: number } {
  return { x: -Math.sin(yaw), z: -Math.cos(yaw) };
}

function rightOf(yaw: number): { x: number; z: number } {
  return { x: Math.cos(yaw), z: -Math.sin(yaw) };
}

function defaultInput(): Input {
  return {
    moveX: 0,
    moveZ: 0,
    yaw: 0,
    pitch: 0,
    firing: false,
    jump: false,
    sprint: false,
    aiming: false,
    crouchToggle: false,
    reload: false,
    slot: 0,
    toggleBuild: false,
    buildPiece: null,
    buildMaterial: null,
    placeBuild: false,
    harvest: false,
    useHeal: false,
  };
}

function allFighters(state: GameState): FighterState[] {
  return [state.player, ...state.bots];
}

/**
 * 姿勢・スタミナのデフォルト正規化。createBots（編集対象外）の
 * FighterState リテラルには aiming/crouching/sliding/stamina が無いため、
 * 初回 updateGame でここで補う（以後はエンジンが毎ティック維持する）。
 */
function ensureFighterState(f: FighterState): void {
  if (f.aiming === undefined) f.aiming = false;
  if (f.crouching === undefined) f.crouching = false;
  if (f.sliding === undefined) f.sliding = false;
  if (f.stamina === undefined) f.stamina = STAMINA_MAX;
  if (f.overshield === undefined) f.overshield = 0;
  if (f.equipUntil === undefined) f.equipUntil = 0;
  if (f.pickaxeSwingLeft === undefined) f.pickaxeSwingLeft = 0;
  if (f.damageDealt === undefined) f.damageDealt = 0;
  if (f.stormOutsideTime === undefined) f.stormOutsideTime = 0;
}

/**
 * 与ダメージの記録（ストームサージの判定用。1702 Team A #7）。
 * ファイター本人の damageDealt に加算し、プレイヤーなら
 * state.stats.damageDealt（クエスト・結果画面用）にも加算する。
 */
function noteDamageDealt(
  state: GameState,
  shooter: FighterState,
  dealt: number,
): void {
  if (dealt <= 0) return;
  shooter.damageDealt = (shooter.damageDealt ?? 0) + dealt;
  if (shooter === state.player) state.stats.damageDealt += dealt;
}

/** スライド中の残り速度（m/s）。スライド開始時に SPRINT_SPEED で入る。 */
const slideSpeed = new WeakMap<FighterState, number>();
/** ターボ建築の最終設置時刻（state.time。2102 #1）。設置成功時に更新する。 */
const lastBuildAt = new WeakMap<FighterState, number>();
/** しゃがみホールドの前ティックの押下状態（2102 #2）。エッジ検出用。 */
const crouchHeldPrev = new WeakMap<FighterState, boolean>();
/** 空中での到達最高高度（m）。落下ダメージの距離計算用。 */
const fallPeakY = new WeakMap<FighterState, number>();
/** 飛行中か（クリエ専用。Space二回押しで切替。エンジン内でのみ保持し、
// FighterState には持たせない。HUD は isFlying で読む）。 */
const flyingSet = new WeakMap<FighterState, boolean>();

/** クリエのフライ：飛行中か（プレイヤー・HUD 用）。 */
export function isFlying(f: FighterState): boolean {
  return flyingSet.get(f) === true;
}

/**
 * クリエのフライ切替（Space二回押し）。
 * クリエ以外・飛行設定 off では何もしない。オンにすると地上から
 * 離陸し（grounded=false・vy=0）、オフにするとその場の高さから落下する。
 * 戻り値は切替後の飛行状態。
 */
export function toggleFly(state: GameState, f: FighterState): boolean {
  if (state.mode !== "creative" || !f.alive || f.gliding) return isFlying(f);
  if (!getCreativeSettings().fly) return false;
  const next = !isFlying(f);
  flyingSet.set(f, next);
  if (next) {
    f.grounded = false;
    f.vy = 0;
    fallPeakY.delete(f);
    standSurface.delete(f);
  } else {
    // 切替時の高さを落下の起点にする（上空で切ったら落下ダメージの対象）。
    fallPeakY.set(f, f.pos.y);
    f.vy = 0;
  }
  return next;
}

/**
 * つるはしを持っているか（1502項目13の判定用）。
 * xcord につるはしの専用スロットは無いため、「現在のスロットが空
 * （武器を装備していない）」をつるはし所持とみなす。
 */
function isHoldingPickaxe(f: FighterState): boolean {
  // 1102班のつるはしスロット（currentSlot === 5）もつるはし所持とみなす。
  return f.currentSlot === 5 || f.slots[f.currentSlot] === null;
}

/**
 * ダッシュが有効か（毎ティックの派生値。ラッチは持たない）。
 * 発射・照準・しゃがみ・スライド中はダッシュにならないため、
 * 発射／照準しようとしたそのティックから通常速度に戻る。
 * 撃つのをやめれば Shift を押したままダッシュに復帰する。
 * ゼロビルド＋つるはし所持中はスタミナ無限（v40.40。1502項目13）で、
 * スタミナ 0 でもダッシュできる。
 */
function isSprinting(state: GameState, f: FighterState): boolean {
  const input = f.input;
  if (!input.sprint) return false;
  const infiniteStamina =
    state.mode === "zeroBuild" && isHoldingPickaxe(f);
  if (!infiniteStamina && (f.stamina ?? STAMINA_MAX) <= 0) return false;
  // 回復中はダッシュできない（1102 #5）。
  if (f.healingLeft > 0) return false;
  if (f.aiming || input.firing || f.crouching || f.sliding) return false;
  const mx = clamp(input.moveX, -1, 1);
  const mz = clamp(input.moveZ, -1, 1);
  if (Math.hypot(mx, mz) <= 0.05) return false;
  return true;
}

/**
 * phase の終了判定。updateGame 内では早期 return で phase が
 * "bus" | "playing" に絞り込まれるため、直接比較すると TS2367 になる。
 * 関数経由なら絞り込みが及ばず、実行時の変更（handleDeath による ended 化）
 * を正しく読める。
 */
function isEnded(state: GameState): boolean {
  return state.phase === "ended";
}

/** 文字列の簡易ハッシュ（ボットごとの降下タイミング決め用）。 */
function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967296;
}

/** ボットがバスから降りる busT（0.05..0.95）。id から決定的に決める。 */
function botDropT(bot: FighterState): number {
  // FNV ハッシュをそのまま使うと短い id（"bot-0" 等）で偏るため、
  // mulberry32 に通して一様に散らす。
  const rng = mulberry32(Math.floor(hashString(bot.id) * 4294967296));
  return 0.05 + rng() * 0.9;
}

const RARITIES: Rarity[] = ["common", "uncommon", "rare", "epic", "legendary"];

function randomRarity(rng: () => number): Rarity {
  const r = rng();
  if (r < 0.5) return "common";
  if (r < 0.75) return "uncommon";
  if (r < 0.9) return "rare";
  if (r < 0.97) return "epic";
  return "legendary";
}

/** レア度を 1 段上げる（宝箱用）。レジェンドはそのまま。 */
function bumpRarity(r: Rarity): Rarity {
  const i = RARITIES.indexOf(r);
  return RARITIES[Math.min(i + 1, RARITIES.length - 1)];
}

const AMMO_AMOUNTS: Record<string, number> = {
  light: 30,
  medium: 30,
  heavy: 12,
  shells: 12,
};

const HEAL_AMOUNTS: Record<HealKind, number> = {
  bandage: 3,
  medkit: 1,
  shield: 1,
  minis: 2,
};

/**
 * ルートのカテゴリ重み（BR: 武器60/弾薬20/回復15/素材5）。
 * ゼロビルドでは回復・移動系を1.5倍（15→22.5）にする（設計値）。
 * sniper は武器抽選の中でのスナイパー種の重み（BR 1、ゼロビルド 0.5）。
 * makeLootForSpot が使う。プローブからも読めるよう export する。
 */
export function getLootWeights(mode: GameMode): {
  weapon: number;
  ammo: number;
  heal: number;
  material: number;
  sniper: number;
} {
  const zb = mode === "zeroBuild";
  return {
    weapon: 60,
    ammo: 20,
    heal: zb ? 22.5 : 15,
    material: 5,
    sniper: zb ? 0.5 : 1,
  };
}

/** 武器抽選（重み付き）。スナイパー種だけ重みを変えられる（ZBでは0.5倍）。 */
function pickWeaponDef(
  pool: WeaponDef[],
  rng: () => number,
  sniperWeight: number,
): WeaponDef {
  let total = 0;
  for (const d of pool) total += d.kind === "sniper" ? sniperWeight : 1;
  let r = rng() * total;
  for (const d of pool) {
    r -= d.kind === "sniper" ? sniperWeight : 1;
    if (r <= 0) return d;
  }
  return pool[pool.length - 1];
}

/**
 * ゼロビルドの開始時装備：コモンピストル（スロット1）＋ミニシールド1個。
 * ポケットアイテムは作らない（設計書通り第1弾では対象外）。
 * ピストルは弾倉15発＋予備の light 弾30発付き。
 */
function giveZeroBuildStartingKit(f: FighterState): void {
  f.overshield = 0;
  f.slots[0] = createWeaponInstance("pistol-common");
  f.currentSlot = 0;
  f.ammo.light = (f.ammo.light ?? 0) + 30;
  f.heals.minis = Math.min(10, (f.heals.minis ?? 0) + 1);
}

function makeLootForSpot(
  state: GameState,
  pos: Vec3,
  rng: () => number,
  fromChest: boolean,
): LootItem {
  const rarity = fromChest
    ? bumpRarity(randomRarity(rng))
    : randomRarity(rng);
  // カテゴリ抽選（ゼロビルドでは回復の重みが1.5倍）。
  const w = getLootWeights(state.mode);
  const totalW = w.weapon + w.ammo + w.heal + w.material;
  const roll = rng() * totalW;
  const id = state.nextId++;
  if (roll < w.weapon) {
    // 武器（ゼロビルドではスナイパーの重みが半分）
    const ofRarity = WEAPONS.filter((x) => x.rarity === rarity);
    const pool = ofRarity.length > 0 ? ofRarity : WEAPONS;
    const def = pickWeaponDef(pool, rng, w.sniper);
    return {
      id,
      kind: "weapon",
      weaponDefId: def.id,
      amount: 1,
      rarity: def.rarity,
      pos: { ...pos },
      fromChest,
    };
  }
  if (roll < w.weapon + w.ammo) {
    // 弾薬
    const types = ["light", "medium", "heavy", "shells"] as const;
    const ammoType = types[Math.floor(rng() * types.length)];
    return {
      id,
      kind: "ammo",
      ammoType,
      amount: AMMO_AMOUNTS[ammoType],
      rarity,
      pos: { ...pos },
      fromChest,
    };
  }
  if (roll < w.weapon + w.ammo + w.heal) {
    // 回復
    const kinds: HealKind[] = ["bandage", "medkit", "shield", "minis"];
    const healKind = kinds[Math.floor(rng() * kinds.length)];
    return {
      id,
      kind: "heal",
      healKind,
      amount: HEAL_AMOUNTS[healKind],
      rarity,
      pos: { ...pos },
      fromChest,
    };
  }
  // 素材（LootItem に素材種別が無いため木材として扱う。拾得時も木材に加算）
  return {
    id,
    kind: "material",
    amount: 30,
    rarity,
    pos: { ...pos },
    fromChest,
  };
}

/**
 * 宝箱の武器のレア度抽選（宝箱班・設計書項目2）。
 * 標準宝箱：アンコモン〜レジェンド（コモンは出ない）。
 * レア宝箱（青）：エピックかレジェンドのみ。
 */
function randomChestWeaponRarity(rng: () => number, rare: boolean): Rarity {
  if (rare) return rng() < 0.5 ? "epic" : "legendary";
  const r = rng();
  if (r < 0.35) return "uncommon";
  if (r < 0.65) return "rare";
  if (r < 0.85) return "epic";
  return "legendary";
}

/**
 * 宝箱の中身を生成する（本家の5アイテム構成。設計書項目2）。
 * 1) 武器1つ（標準：アンコモン〜レジェンド／レア：エピック・レジェンドのみ）
 * 2) その武器の弾薬（light/medium 30、heavy/shells 12）
 * 3) 素材30（木材扱い。LootItem に素材種別が無いため）
 * 4) 追加アイテム1つ（回復。現行の回復抽選を流用）
 * 5) Vコイン +5 はルートではなく報酬計算で扱う（state.stats.chestsOpened
 *    を FortniteGame.tsx の endToResult が読む）。ここでは返さない。
 * 生成した4件の LootItem（fromChest: true）を返す。配置は宝箱の周囲
 * 0.4〜1.2m に散らす（重なって拾得UIが混雑しないようにする）。
 * 中身の抽選は Math.random（試合ごとの宝箱の中身に決定的な再現性は要らない）。
 */
export function makeChestContents(state: GameState, chest: Chest): LootItem[] {
  const rng = Math.random;
  const rarity = randomChestWeaponRarity(rng, chest.rare);
  let pool = WEAPONS.filter((w) => w.rarity === rarity);
  if (pool.length === 0) {
    // そのレア度の武器が無い場合（例：アンコモンのARが無い）は
    // 許されるレア度の武器から選び直す。
    const allowed: Rarity[] = chest.rare
      ? ["epic", "legendary"]
      : ["uncommon", "rare", "epic", "legendary"];
    pool = WEAPONS.filter((w) => allowed.includes(w.rarity));
  }
  const def = pool[Math.floor(rng() * pool.length)];
  const scatter = (): Vec3 => {
    const ang = rng() * Math.PI * 2;
    const rad = 0.4 + rng() * 0.8;
    return {
      x: chest.pos.x + Math.cos(ang) * rad,
      y: chest.pos.y,
      z: chest.pos.z + Math.sin(ang) * rad,
    };
  };
  const items: LootItem[] = [
    {
      id: state.nextId++,
      kind: "weapon",
      weaponDefId: def.id,
      amount: 1,
      rarity: def.rarity,
      pos: scatter(),
      fromChest: true,
    },
    {
      id: state.nextId++,
      kind: "ammo",
      ammoType: def.ammoType,
      amount: AMMO_AMOUNTS[def.ammoType],
      rarity,
      pos: scatter(),
      fromChest: true,
    },
    {
      id: state.nextId++,
      kind: "material",
      amount: CHEST_MATERIAL_AMOUNT,
      rarity,
      pos: scatter(),
      fromChest: true,
    },
  ];
  const healKinds: HealKind[] = ["bandage", "medkit", "shield", "minis"];
  const healKind = healKinds[Math.floor(rng() * healKinds.length)];
  items.push({
    id: state.nextId++,
    kind: "heal",
    healKind,
    amount: HEAL_AMOUNTS[healKind],
    rarity,
    pos: scatter(),
    fromChest: true,
  });
  return items;
}

/** 指定位置から最も近い未開封の宝箱（maxDist m 以内。無ければ null）。 */
export function nearestUnopenedChest(
  state: GameState,
  f: FighterState,
  maxDist: number,
): Chest | null {
  let best: Chest | null = null;
  let bestD = maxDist;
  for (const c of state.chests) {
    if (c.opened) continue;
    const d = Math.hypot(c.pos.x - f.pos.x, c.pos.z - f.pos.z);
    if (d <= bestD) {
      bestD = d;
      best = c;
    }
  }
  return best;
}

/**
 * 宝箱を開封する（中身を loot へ出し、opened にする）。
 * 既に開封済みなら何もしない（空配列を返す）。
 * プレイヤーが開けた場合だけ stats.chestsOpened を数える
 * （報酬計算用。XP +10・Vコイン +5/個）。
 */
export function openChest(
  state: GameState,
  chest: Chest,
  opener: FighterState,
): LootItem[] {
  if (chest.opened) return [];
  chest.opened = true;
  const items = makeChestContents(state, chest);
  for (const it of items) state.loot.push(it);
  if (opener === state.player) {
    state.stats.chestsOpened += 1;
  }
  return items;
}

function makePlayer(busFrom: Vec3): FighterState {
  return {
    id: "player",
    name: "あなた",
    isBot: false,
    skill: 0,
    pos: { x: busFrom.x, y: BUS_ALTITUDE, z: busFrom.z },
    yaw: 0,
    hp: 100,
    shield: 0,
    overshield: 0,
    alive: true,
    kills: 0,
    grounded: false,
    vy: 0,
    slots: [null, null, null, null, null],
    currentSlot: 0,
    materials: { wood: 0, brick: 0, metal: 0 },
    ammo: { light: 0, medium: 0, heavy: 0, shells: 0 },
    heals: {},
    buildMode: false,
    selectedPiece: "wall",
    selectedMaterial: "wood",
    healingLeft: 0,
    healingKind: null,
    input: defaultInput(),
    gliding: false,
    lastDamagedAt: 0,
    aiming: false,
    crouching: false,
    sliding: false,
    stamina: STAMINA_MAX,
  };
}

/**
 * ゲーム生成（P8・2026-11-25）。
 * opts.mode: "br"（既定）| "zeroBuild" | "creative" | "duel"。
 * opts.botCount: ボット数（既定 99。0..99 にクランプ）。
 * opts.storm: ストーム有無（既定 true。false = ストームなし）。
 * 既存の createGame(seed) 呼び出しは既定値で従来通り動く。
 * モードは GameState.mode に持たせる（ゼロビルド・クリエ・1v1 の
 * モード分岐は次フェーズでここを読む）。
 */
export function createGame(
  seed: number = Date.now(),
  opts: CreateGameOptions = {},
): GameState {
  const rng = mulberry32(seed);
  const mode: GameMode = opts.mode ?? "br";
  // チーム人数（Plan A・味方ボット。2026-11-25）。
  // br / zeroBuild のときだけ有効。duel / creative は強制ソロ（1）。
  // ソロ既定（teamSize 1）の呼び出しは従来通り。
  const teamSize: TeamSize =
    mode === "br" || mode === "zeroBuild" ? (opts.teamSize ?? 1) : 1;
  // クリエ：平らな空き島（400×400m・高低差なし・プロップなし）。
  // ボットなし・ストームなしが既定（opts で明示された値があればそちらを優先）。
  const world = mode === "creative" ? createCreativeWorld(seed) : createWorld(seed);
  // 1v1：ボットはライバル1人が既定、ストームなし（設計書項目5フェーズA）。
  // P8 の契約通り opts.botCount が明示されればそちらを尊重する（0..99 にクランプ）。
  const botCount =
    mode === "duel"
      ? Math.max(0, Math.min(99, Math.floor(opts.botCount ?? 1)))
      : Math.max(
          0,
          Math.min(99, Math.floor(opts.botCount ?? (mode === "creative" ? 0 : 99))),
        );
  const stormEnabled =
    mode === "duel" ? false : (opts.storm ?? (mode !== "creative"));
  const busPos: Vec3 = { x: world.busFrom.x, y: BUS_ALTITUDE, z: world.busFrom.z };

  const state: GameState = {
    seed,
    mode,
    teamSize,
    time: 0,
    phase: "lobby",
    world,
    player: makePlayer(world.busFrom),
    bots: [],
    pieces: [],
    loot: [],
    chests: [],
    launchPads: [],
    storm: {
      enabled: stormEnabled,
      center: { x: 0, y: 0, z: 0 },
      radius: INITIAL_STORM_RADIUS,
      targetCenter: { x: 0, y: 0, z: 0 },
      targetRadius: INITIAL_STORM_RADIUS,
      phaseIndex: 0,
      timer: 0,
      state: stormEnabled ? "waiting" : "done",
      surgeTimer: 0,
    },
    killFeed: [],
    soundEvents: [],
    winnerId: null,
    busPos,
    busT: 0,
    nextId: 1,
    stats: { kills: 0, placement: 0, survivalTime: 0, damageDealt: 0, distanceTraveled: 0, chestsOpened: 0 },
  };

  // フェーズ0の縮小先を試合開始時に決めておく（1702 Team A #9）。
  // startBus でも同じ呼び出しをする（バス出発＝試合開始）。
  if (stormEnabled) setStormTarget(state, 0);

  // ボット botCount 人。バスに乗った状態で開始する。
  const bots = createBots(botCount, rng);
  for (const b of bots) {
    b.pos = { x: world.busFrom.x, y: BUS_ALTITUDE, z: world.busFrom.z };
    b.grounded = false;
    b.gliding = false;
    b.vy = 0;
    if (!b.input) b.input = defaultInput();
  }
  state.bots = bots;

  // チーム編成（Plan A）。ボット総数は 99 のまま（味方ボットは 99 の内数）。
  // 先頭 allyCount 人を味方ボット（teamId=1）にし、プレイヤーも teamId=1
  // にする。味方ボットの skill は 0.6〜0.9 に引き上げ、弱すぎて足手まといに
  // ならないようにする。敵ボットは teamId=0 のまま（互いに味方ではないため
  // 敵同士の誤射は現行通り起きる）。ソロ（allyCount=0）は全員 teamId=0 のまま。
  const allyCount = teamSize - 1;
  if (allyCount > 0) {
    state.player.teamId = 1;
    for (let i = 0; i < allyCount && i < state.bots.length; i++) {
      const ally = state.bots[i];
      ally.teamId = 1;
      ally.skill = 0.6 + rng() * 0.3;
    }
  }

  // オーバーシールドの回復タイマー：バス搭乗中は回復しない（Infinity）。
  // バスから降りた時点（dropPlayer / stepBus）で state.time にリセットされ、
  // そこから0のチャージが始まる（ゼロビルド）。
  for (const f of [state.player, ...state.bots]) {
    overshieldRegenAt.set(f, Infinity);
  }

  // ゼロビルド：全員に開始時装備（コモンピストル＋ミニシールド1個）を渡す。
  if (mode === "zeroBuild") {
    for (const f of [state.player, ...state.bots]) {
      giveZeroBuildStartingKit(f);
    }
  }

  // クリエ：島の中心に1人で出現する（バスなし・武器なし・つるはしのみ）。
  // 素材は各9999で固定（収穫は不要）。ボット・ルート・宝箱は作らない。
  if (mode === "creative") {
    const p = state.player;
    p.pos = { x: 0, y: 0, z: 0 };
    p.grounded = true;
    p.vy = 0;
    p.materials = {
      wood: CREATIVE_MATERIALS,
      brick: CREATIVE_MATERIALS,
      metal: CREATIVE_MATERIALS,
    };
  }

  // 1v1：ボット1人（「ライバル」。スキルはロビーで選んだ Lv5／Lv7／Lv9）。
  // ストームなし・ルートなし。両者に平等な装備を渡し、中央に遮蔽物2個を置く。
  // スポーン位置・カウントダウンは startDuel（fortniteDuel.ts）が決める。
  if (mode === "duel") {
    state.duel = createDuelState(opts.duel);
    const rival = state.bots[0];
    if (rival) {
      rival.name = DUEL_RIVAL_NAME;
      rival.skill = duelBotSkill(state.duel.botLevel);
    }
    for (const f of [state.player, ...state.bots]) {
      giveDuelLoadout(f);
    }
    createDuelArenaPieces(state);
  }

  // ランチパッド（1102 #13・ジャンプパッド）：POI の先頭 4か所の近くに置く。
  // クリエ・1v1 のワールドには POI が無いためパッドも無し。
  // 車・バイク等の乗り物本体は未実装（報告書に理由と次の手順を記載）。
  if (mode !== "creative" && mode !== "duel") {
    for (const poi of world.pois.slice(0, LAUNCHPAD_COUNT)) {
      const x = poi.x + 8;
      const z = poi.z;
      state.launchPads.push({ x, y: world.heightAt(x, z), z });
    }
  }

  // 宝箱：スポットごとに 50% の確率で出現し、10% がレア宝箱（青）に置き換わる。
  // 中身は開封時に生成する（開封前は loot には出さない。旧仕様の
  // 「宝箱スポットに1アイテム置く」は廃止）。
  // クリエ・1v1 は宝箱なし（1v1 は装備を固定で配るため。chestSpots 自体が
  // 空のクリエと同様、明示的に飛ばす）。
  if (mode !== "creative" && mode !== "duel") {
    for (const p of world.chestSpots) {
    if (rng() >= CHEST_SPAWN_RATE) continue;
    state.chests.push({
      id: state.nextId++,
      pos: { ...p },
      rare: rng() < CHEST_RARE_RATE,
      opened: false,
    });
  }
  // 床ルート：地面スポット 120 点。抽選は現行のまま（makeLootForSpot）。
  // クリエはルートなし（lootSpots 自体が空だが、明示的に飛ばす）。
  for (const spot of world.lootSpots) {
    state.loot.push(makeLootForSpot(state, spot, rng, false));
  }
  } // mode !== "creative" && mode !== "duel"

  return state;
}

export function startBus(state: GameState): void {
  // クリエはバスなし（島の中心に直接出現する）。誤って呼ばれても何もしない。
  if (state.mode === "creative") return;
  // 1v1 もバスなし（アリーナ直行。startDuel を使う）。
  if (state.mode === "duel") return;
  state.phase = "bus";
  state.busT = 0;
  // ストームの時計はバス出発＝試合開始から進む（1702 Team A #9）。
  // フェーズ0の待機中に次の円が見えるよう、縮小先をここで決めておく。
  if (state.storm.enabled) setStormTarget(state, 0);
  state.busPos = {
    x: state.world.busFrom.x,
    y: BUS_ALTITUDE,
    z: state.world.busFrom.z,
  };
  for (const f of allFighters(state)) {
    if (!f.alive) continue;
    f.pos = { ...state.busPos };
    f.gliding = false;
    f.grounded = false;
    f.vy = 0;
  }
}

export function dropPlayer(state: GameState): void {
  if (state.phase !== "bus") return;
  const p = state.player;
  if (!p.alive || p.gliding) return;
  p.gliding = true;
  p.grounded = false;
  p.vy = 0;
  fallPeakY.delete(p);
  // グライダー展開音（プレイヤーのみ。ボットの自動降下は stepBus 側で
  // gliding を直接立てるため、ここでは鳴らない）。
  emitSound(state, "glider-deploy", { ...p.pos });
  // ゼロビルド：バスから降りた時点でオーバーシールドのチャージ開始（0から）。
  overshieldRegenAt.set(p, state.time);
  // phase は 'bus' のまま。着地したら updateGame が 'playing' にする。
}

/**
 * ストームの設計値（1702 Team A #3・#4・#5・#6・#7。2026-11-25）。
 * 本家（BR v41.20）は13フェーズ・合計22分38秒・初期半径1500m。
 * xcordのマップは本家より小さい（2000×2000m・半辺990m）ため、
 * 合計時間は約0.63倍の855秒（14分15秒）に圧縮し、移動距離も約半分にした。
 * ダメージ%とフェーズ数（13）は本家通り。
 */
export const INITIAL_STORM_RADIUS = 1500;
/** ストームシックネス：円外に累計この秒数以上いるとダメージ3倍。 */
export const STORM_SICKNESS_THRESHOLD_SEC = 60;
/** ストームシックネスの倍率（本家通り3倍）。 */
export const STORM_SICKNESS_MULT = 3;
/** ストームサージの判定間隔（秒。本家通り5秒ごと）。 */
export const STORM_SURGE_INTERVAL_SEC = 5;
/** ストームサージのダメージ（本家通り25。HPに直接入る）。 */
export const STORM_SURGE_DAMAGE = 25;
/**
 * ストームサージの「低ダメージ」判定：この試合の与ダメージがこの値未満の
 * ファイターがサージ対象。ボットは1回の撃ち合いで20〜60程度与えるため50とした。
 */
export const STORM_SURGE_DAMAGE_THRESHOLD = 50;
/** ファイターの最大HP（ストームダメージ%の換算用。1% = 1ダメージ/秒）。 */
const FIGHTER_MAX_HP = 100;

export function getStormPhases(): StormPhase[] {
  return [
    { waitTime: 60, shrinkTime: 75, damagePct: 0, radiusFactor: 0.7, moveDistance: 0 },
    { waitTime: 60, shrinkTime: 60, damagePct: 1, radiusFactor: 0.5, moveDistance: 0 },
    { waitTime: 50, shrinkTime: 50, damagePct: 1, radiusFactor: 0.36, moveDistance: 0 },
    { waitTime: 45, shrinkTime: 45, damagePct: 1, radiusFactor: 0.26, moveDistance: 0 },
    { waitTime: 40, shrinkTime: 40, damagePct: 1, radiusFactor: 0.19, moveDistance: 0 },
    { waitTime: 35, shrinkTime: 35, damagePct: 1, radiusFactor: 0.13, moveDistance: 0 },
    { waitTime: 30, shrinkTime: 30, damagePct: 2, radiusFactor: 0.09, moveDistance: 0 },
    { waitTime: 25, shrinkTime: 25, damagePct: 5, radiusFactor: 0.06, moveDistance: 75 },
    { waitTime: 20, shrinkTime: 20, damagePct: 8, radiusFactor: 0.04, moveDistance: 60 },
    { waitTime: 18, shrinkTime: 18, damagePct: 10, radiusFactor: 0.025, moveDistance: 60 },
    { waitTime: 15, shrinkTime: 15, damagePct: 10, radiusFactor: 0.015, moveDistance: 24 },
    { waitTime: 12, shrinkTime: 12, damagePct: 10, radiusFactor: 0.007, moveDistance: 33 },
    { waitTime: 10, shrinkTime: 10, damagePct: 10, radiusFactor: 0.0, moveDistance: 0 },
  ];
}

/**
 * ストームサージの発動に必要な残り人数（フェーズごと。1702 Team A #7）。
 * 本家はフェーズ2で90人以上・フェーズ5で64人以上・フェーズ9以降で30人以上。
 * xcordも100人ロビーのため本家の人数感に寄せつつ、ボット戦の進行
 * （残り人数が減りやすい）に合わせて少し下げた。
 * phaseIndex 0（フェーズ0）はサージなし。
 */
export function getStormSurgeAliveThreshold(phaseIndex: number): number {
  if (phaseIndex <= 0) return Infinity;
  if (phaseIndex <= 2) return 70;
  if (phaseIndex <= 4) return 50;
  if (phaseIndex <= 8) return 30;
  return 15;
}

/**
 * 現在のフェーズの残り時間（秒。HUDのカウントダウン表示用。1702 Team A #1）。
 * 待機中は waitTime - timer、縮小中は shrinkTime - timer、終了後は 0。
 */
export function stormTimeLeft(state: GameState): number {
  const s = state.storm;
  if (!s.enabled || s.state === "done") return 0;
  const phases = getStormPhases();
  const ph = phases[Math.min(s.phaseIndex, phases.length - 1)];
  if (s.state === "waiting") return Math.max(0, ph.waitTime - s.timer);
  return Math.max(0, ph.shrinkTime - s.timer);
}

/**
 * 指定フェーズの縮小先（targetCenter・targetRadius）を決める。
 * 待機中の表示（ミニマップの次の円・Team B のボット回転）のため、
 * 縮小開始時ではなく待機に入るタイミングで呼ぶ（1702 Team A #8・#9）。
 * 中心はフェーズの moveDistance 以内のランダムな点（0なら中心固定）。
 */
function setStormTarget(state: GameState, phaseIndex: number): void {
  const phases = getStormPhases();
  const ph = phases[phaseIndex];
  if (!ph) return;
  const s = state.storm;
  s.targetRadius = INITIAL_STORM_RADIUS * ph.radiusFactor;
  if (ph.moveDistance <= 0) {
    s.targetCenter = { ...s.center };
    return;
  }
  const ang = Math.random() * Math.PI * 2;
  const dist = Math.random() * ph.moveDistance;
  s.targetCenter = {
    x: clamp(s.center.x + Math.cos(ang) * dist, -MAP_BOUND, MAP_BOUND),
    y: 0,
    z: clamp(s.center.z + Math.sin(ang) * dist, -MAP_BOUND, MAP_BOUND),
  };
}

export function aliveCount(state: GameState): number {
  let n = state.player.alive ? 1 : 0;
  for (const b of state.bots) if (b.alive) n++;
  return n;
}

export function loadSavedStats(): SavedStats {
  const fallback: SavedStats = {
    wins: 0,
    matches: 0,
    kills: 0,
    bestPlacement: 0,
  };
  try {
    if (typeof localStorage === "undefined") return fallback;
    const raw = localStorage.getItem(STATS_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<SavedStats>;
    return {
      wins: Math.max(0, Math.floor(parsed.wins ?? 0)),
      matches: Math.max(0, Math.floor(parsed.matches ?? 0)),
      kills: Math.max(0, Math.floor(parsed.kills ?? 0)),
      bestPlacement: Math.max(0, Math.floor(parsed.bestPlacement ?? 0)),
    };
  } catch {
    return fallback;
  }
}

export function saveMatchResult(
  won: boolean,
  kills: number,
  placement: number,
): SavedStats {
  const stats = loadSavedStats();
  stats.matches += 1;
  if (won) stats.wins += 1;
  stats.kills += Math.max(0, Math.floor(kills));
  if (placement > 0) {
    stats.bestPlacement =
      stats.bestPlacement === 0
        ? placement
        : Math.min(stats.bestPlacement, placement);
  }
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(STATS_KEY, JSON.stringify(stats));
    }
  } catch {
    // SSR / ストレージ不可のときは無視する。
  }
  return stats;
}

// ---- 内部処理 ----

/** 被弾の記録（ゼロビルド用）：オーバーシールドの回復タイマーを time+5 にする。 */
function noteDamageZB(state: GameState, f: FighterState): void {
  if (state.mode !== "zeroBuild") return;
  overshieldRegenAt.set(f, state.time + OVERSHIELD_REGEN_DELAY);
}

/**
 * ゼロビルド対応のダメージ適用：オーバーシールド→シールド→体力の順に受ける。
 * BRでは applyHit と同じ（オーバーシールドが0ならそのまま委譲する）。
 * 戻り値は実際に削った量（オーバーシールド吸収分を含む）。
 */
function applyHitZB(
  state: GameState,
  target: FighterState,
  rawDamage: number,
  isHeadshot: boolean,
  headshotMult: number,
): number {
  const os = target.overshield ?? 0;
  if (state.mode !== "zeroBuild" || os <= 0 || rawDamage <= 0) {
    return applyHit(target, rawDamage, isHeadshot, headshotMult);
  }
  const total = rawDamage * (isHeadshot ? headshotMult : 1);
  const absorbed = Math.min(os, total);
  target.overshield = os - absorbed;
  const dealt = applyHit(target, total - absorbed, false, 1);
  return absorbed + dealt;
}

/** オーバーシールドの自動回復（ゼロビルド専用）。被弾から5秒後に約7 HP/秒。 */
function stepOvershield(state: GameState, dt: number): void {
  if (state.mode !== "zeroBuild") return;
  for (const f of allFighters(state)) {
    if (!f.alive) continue;
    const os = f.overshield ?? 0;
    if (os >= OVERSHIELD_MAX) continue;
    const readyAt = overshieldRegenAt.get(f);
    // まだバス降下していない（Infinity）・未設定の間は回復しない。
    if (readyAt === undefined || state.time < readyAt) continue;
    f.overshield = Math.min(
      OVERSHIELD_MAX,
      os + OVERSHIELD_REGEN_PER_SEC * dt,
    );
  }
}

/**
 * 1v1 の撃破処理（handleDeath のデュエル分岐。2026-11-25・1v1班）。
 * BR の勝敗判定（即終了・残り1人で終了）は使わない。武器ドロップなし。
 * スコア・サイフォン（撃破回復）を処理し、先取で決着する。
 * 決着がつかなければ即リスポーン待ち（3秒）に入る。リスポーン時の
 * 建築リセット・再配置は updateGame のデュエル処理が行う。
 */
function handleDuelDeath(
  state: GameState,
  victim: FighterState,
  killer: FighterState | null,
  weaponName: string,
): void {
  const duel = state.duel;
  if (!duel) return;
  victim.slots = [null, null, null, null, null];
  state.killFeed.push({
    killer: killer ? killer.name : "—",
    victim: victim.name,
    weaponName,
    at: state.time,
  });
  if (state.killFeed.length > 20) {
    state.killFeed.splice(0, state.killFeed.length - 20);
  }
  if (killer) {
    killer.kills += 1;
    if (killer === state.player) state.stats.kills += 1;
    applyDuelSiphon(duel, killer);
  }
  const won = recordDuelKill(duel, killer, state.player);
  if (won) {
    duel.endTime = state.time;
    state.winnerId = killer ? killer.id : state.player.id;
    state.phase = "ended";
    const playerWon = state.winnerId === state.player.id;
    state.stats.placement = playerWon ? 1 : 2;
    state.stats.survivalTime = state.time;
    saveMatchResult(playerWon, state.stats.kills, state.stats.placement);
    return;
  }
  duel.phase = "respawn";
  duel.respawnLeft = DUEL_RESPAWN_DELAY;
}

/** 倒れたファイターの後処理：武器ドロップ・キルフィード・勝敗判定。 */
function handleDeath(
  state: GameState,
  victim: FighterState,
  killer: FighterState | null,
  weaponName: string,
  /** killer が null のときのキルフィード表示（省略時は "ストーム"）。 */
  killerLabel?: string,
): void {
  victim.hp = 0;
  victim.alive = false;
  victim.gliding = false;
  victim.grounded = true;
  victim.vy = 0;
  victim.healingLeft = 0;
  victim.healingKind = null;
  // キル確定音：倒したのがプレイヤーなら鳴らす（1v1 も含む）。
  if (killer === state.player) {
    emitSound(state, "kill", { ...victim.pos });
  }
  // 1v1：BR の勝敗判定は使わず、スコア・サイフォン・リスポーンを処理する。
  if (state.mode === "duel" && state.duel) {
    handleDuelDeath(state, victim, killer, weaponName);
    return;
  }
  // 持っていた武器を全てその場にドロップする。
  for (const inst of victim.slots) {
    if (!inst) continue;
    let rarity: Rarity = "common";
    try {
      rarity = getWeapon(inst.defId).rarity;
    } catch {
      rarity = "common";
    }
    state.loot.push({
      id: state.nextId++,
      kind: "weapon",
      weaponDefId: inst.defId,
      amount: 1,
      rarity,
      pos: { x: victim.pos.x, y: victim.pos.y + 0.5, z: victim.pos.z },
      fromChest: false,
    });
  }
  // 弾薬・素材・回復も全て落とす（#13・本家仕様。旧式は武器だけで残りは消滅）。
  // 位置は死亡地点の周囲 0.5〜1.5m に散らす（重なりを避ける）。
  // 素材は LootItem に種別が無いため pickUp 時に木材へ合算される
  // （宝箱の素材ルートと同じ既存仕様。量は保存される）。
  const scatterPos = (): Vec3 => {
    const ang = Math.random() * Math.PI * 2;
    const rad = 0.5 + Math.random() * 1.0;
    return {
      x: victim.pos.x + Math.cos(ang) * rad,
      y: victim.pos.y + 0.5,
      z: victim.pos.z + Math.sin(ang) * rad,
    };
  };
  for (const ammoType of ["light", "medium", "heavy", "shells"] as const) {
    const amount = victim.ammo[ammoType] ?? 0;
    if (amount <= 0) continue;
    state.loot.push({
      id: state.nextId++,
      kind: "ammo",
      ammoType,
      amount,
      rarity: "common",
      pos: scatterPos(),
      fromChest: false,
    });
  }
  for (const mat of ["wood", "brick", "metal"] as const) {
    const amount = victim.materials[mat] ?? 0;
    if (amount <= 0) continue;
    state.loot.push({
      id: state.nextId++,
      kind: "material",
      amount,
      rarity: "common",
      pos: scatterPos(),
      fromChest: false,
    });
  }
  for (const healKind of ["bandage", "medkit", "shield", "minis"] as const) {
    const amount = victim.heals[healKind] ?? 0;
    if (amount <= 0) continue;
    state.loot.push({
      id: state.nextId++,
      kind: "heal",
      healKind,
      amount,
      rarity: "common",
      pos: scatterPos(),
      fromChest: false,
    });
  }
  victim.slots = [null, null, null, null, null];
  if (state.phase === "ended") return;
  state.killFeed.push({
    killer: killer ? killer.name : (killerLabel ?? "ストーム"),
    victim: victim.name,
    weaponName,
    at: state.time,
  });
  if (state.killFeed.length > 20) {
    state.killFeed.splice(0, state.killFeed.length - 20);
  }
  if (killer) {
    killer.kills += 1;
    // キル報酬は自分のキルのみ：stats.kills はプレイヤーのキルのみ数える。
    // 味方ボットのキルは味方本人の kills に付くが、stats.kills（XP・Vコインの
    // 報酬計算の元）には加算しない（Plan A の決定事項）。
    if (killer === state.player) state.stats.kills += 1;
    if (state.mode === "zeroBuild") {
      // ゼロビルド：撃破でオーバーシールドが即50に全回復する（2026年更新）。
      killer.overshield = OVERSHIELD_MAX;
    }
  }
  // ---- Plan A（チームモード）の勝敗・順位 ----
  // プレイヤー死亡時は味方（aliveAllies）が生存中なら phase を "ended" に
  // しない。観戦に移る（UI班が担当）。チーム全滅の時点で敗北とする。
  // 味方ボット死亡時は、プレイヤー死亡済みかつ味方が0人になった場合に
  // チーム全滅で敗北とする。敵が全滅しプレイヤーのチームに生存者がいれば
  // チーム勝利。winnerId は state.player.id にする（結果画面の won 判定が
  // player.id との比較のため。プレイヤー本人が死んでいて味方が勝った場合も
  // 勝利扱いにするため、生き残った味方の id ではいけない）。
  // ソロ（teamSize=1）では aliveAllies は常に空・aliveTeamCount は生存者数と
  // 等しいため、下記は従来の挙動（死亡で即 ended・残り1人で勝利）と同一になる。
  if (victim === state.player) {
    if (aliveAllies(state).length > 0) {
      state.stats.placement = teamPlacement(state);
      return;
    }
    const placement = teamPlacement(state);
    state.stats.placement = placement;
    state.phase = "ended";
    saveMatchResult(false, state.stats.kills, placement);
    return;
  }
  if (!playerTeamAlive(state)) {
    const placement = teamPlacement(state);
    state.stats.placement = placement;
    state.phase = "ended";
    saveMatchResult(false, state.stats.kills, placement);
    return;
  }
  if (aliveTeamCount(state) === 1) {
    state.winnerId = state.player.id;
    state.phase = "ended";
    state.stats.placement = 1;
    saveMatchResult(true, state.stats.kills, 1);
  }
}

/** バス移動と自動降下。バスが飛んでいる間だけ進む。 */
function stepBus(state: GameState, dt: number): void {
  const riders = allFighters(state).filter(
    (f) =>
      f.alive &&
      !f.gliding &&
      !f.grounded &&
      f.pos.y >= BUS_ALTITUDE - 100,
  );
  if (state.busT >= 1 && riders.length === 0) return;
  if (state.phase !== "bus" && riders.length === 0) return;
  state.busT = Math.min(1, state.busT + dt / BUS_DURATION);
  const t = state.busT;
  state.busPos = {
    x: lerp(state.world.busFrom.x, state.world.busTo.x, t),
    y: BUS_ALTITUDE,
    z: lerp(state.world.busFrom.z, state.world.busTo.z, t),
  };
  for (const f of riders) {
    // ボットは busT に応じたランダムなタイミングで自動降下する。
    if (f.isBot && t >= botDropT(f)) {
      f.gliding = true;
      f.grounded = false;
      f.vy = 0;
      // ゼロビルド：バスから降りた時点でオーバーシールドのチャージ開始。
      overshieldRegenAt.set(f, state.time);
      // グライダー展開音（1902 #6：ボットも位置付きで排出。UI側で距離減衰）。
      emitSound(state, "glider-deploy", { ...f.pos });
      continue;
    }
    f.pos.x = state.busPos.x;
    f.pos.y = state.busPos.y;
    f.pos.z = state.busPos.z;
    f.vy = 0;
  }
  if (state.busT >= 1) {
    // バス終端：残っている者は全員グライダーで降りる。
    for (const f of allFighters(state)) {
      if (f.alive && !f.gliding && !f.grounded) {
        f.gliding = true;
        f.grounded = false;
        // ゼロビルド：バスから降りた時点でオーバーシールドのチャージ開始。
        overshieldRegenAt.set(f, state.time);
        // グライダー展開音（1902 #6：バス終端の強制降下も位置付きで排出）。
        emitSound(state, "glider-deploy", { ...f.pos });
      }
    }
  }
}

/**
 * グライダー降下：ピッチ連動で速度が変わる（ダイブ）。
 * input.pitch は FortniteGame.tsx のカメラピッチと同符号（+ = 上向き）。
 * 下を向く（ピッチ負）ほど降下・前進とも速く、上を向けば遅くなる。
 * 基準 降下12m/s・前進8m/s、ピッチ±1.2rad で降下 6〜18m/s・前進 4〜12m/s。
 * グライダー着地は落下ダメージ対象外のため fallPeakY を捨てる。
 */
function stepGliding(state: GameState, f: FighterState, dt: number): void {
  // 降下中もマウス視点（input.yaw）で旋回できるようにする。
  // stepMovement が走らない降下中はここで yaw を同期しないと、
  // バス搭乗中は stepMovement が早期 return するため f.yaw が作成時の 0 のまま
  // 固定方向（-Z）へしか飛べない。ボットは updateBots で input.yaw と
  // f.yaw に同じ値を書くため、ここでの同期はボットの挙動を変えない。
  f.yaw = f.input.yaw;
  const pitch = clamp(f.input.pitch ?? 0, -1.2, 1.2);
  const fallSpeed = clamp(
    GLIDE_FALL_SPEED - GLIDE_FALL_PER_PITCH * pitch,
    GLIDE_FALL_MIN,
    GLIDE_FALL_MAX,
  );
  const forwardSpeed = clamp(
    GLIDE_FORWARD_SPEED - GLIDE_FORWARD_PER_PITCH * pitch,
    GLIDE_FORWARD_MIN,
    GLIDE_FORWARD_MAX,
  );
  const fw = forwardOf(f.yaw);
  f.pos.x = clamp(f.pos.x + fw.x * forwardSpeed * dt, -MAP_BOUND, MAP_BOUND);
  f.pos.z = clamp(f.pos.z + fw.z * forwardSpeed * dt, -MAP_BOUND, MAP_BOUND);
  f.pos.y -= fallSpeed * dt;
  const groundY = state.world.heightAt(f.pos.x, f.pos.z);
  if (f.pos.y <= groundY) {
    f.pos.y = groundY;
    f.gliding = false;
    f.grounded = true;
    f.vy = 0;
    fallPeakY.delete(f);
    // グライダーからの着地音（1902 #4：柔らかい音・音量0.5）。
    emitSound(state, "land", { ...f.pos }, 0.5);
    if (f === state.player && state.phase === "bus") {
      state.phase = "playing";
    }
  }
}

/**
 * 落下ダメージ：着地時の落下距離で決まる。シールドではなく体力に直接入る。
 * 15m から開始・最小 10HP、30m で 100 ダメージ（致命傷）。間は線形。
 * 注：2026年のアップデート（40.40）でアンランクのバトルロワイヤルでは
 * 致命的落下ダメージが廃止され、どんな高さでも HP1 で生き残る仕様になった
 * との報告がある。今回は古典的な仕様（致命傷あり）で実装する。
 */
function applyFallDamage(state: GameState, f: FighterState, dist: number): void {
  // 浮動小数点の丸めで 15.0m ちょうどが 14.9999999… になることがあるため、
  // 境界判定には 1e-6m の許容を入れる（ゲーム上の影響は無視できる）。
  if (dist < FALL_DAMAGE_START_DIST - 1e-6) return;
  const d = Math.max(0, dist - FALL_DAMAGE_START_DIST);
  const dmg =
    FALL_DAMAGE_MIN +
    (d / (FALL_LETHAL_DIST - FALL_DAMAGE_START_DIST)) *
      (100 - FALL_DAMAGE_MIN);
  if (state.mode === "creative") {
    // クリエ：島設定で落下ダメージ off なら無傷。on でも死なない
    // （HP1 で止まる。自由建築中の落下で試合終了画面を出さないため）。
    if (!getCreativeSettings().fallDamage) return;
    f.hp = Math.max(1, f.hp - dmg);
    f.lastDamagedAt = state.time;
    return;
  }
  if (state.mode === "zeroBuild" && f.hp - dmg <= 0) {
    // ゼロビルド：致命傷になる落下でも HP1・シールド0・オーバーシールド0で
    // 生存する（2026年更新のルール）。致命傷でない落下はBRと同じく体力直撃。
    f.hp = 1;
    f.shield = 0;
    f.overshield = 0;
    f.lastDamagedAt = state.time;
    noteDamageZB(state, f);
    return;
  }
  f.hp -= dmg;
  f.lastDamagedAt = state.time;
  if (f.hp <= 0) {
    f.hp = 0;
    f.alive = false;
    handleDeath(state, f, null, "落下ダメージ", "落下");
  }
}

/**
 * 建物の上面（P4・マントル用）。高さは描画と同じ（1階 = 3.2m）。
 * 足場範囲は回転を考慮した AABB（角が少しはみ出す近似。衝突判定が
 * 無いエンジンではこの近似で十分。上面の判定と立ち続ける判定で
 * 同じ範囲を使うため、登った直後に落ちることはない）。
 */
function buildingSurface(state: GameState, b: Building): MantleSurface {
  const baseY = state.world.heightAt(b.x, b.z);
  const c = Math.abs(Math.cos(b.rotY));
  const s = Math.abs(Math.sin(b.rotY));
  const hx = (b.w * c + b.d * s) / 2;
  const hz = (b.w * s + b.d * c) / 2;
  return {
    topY: baseY + b.floors * 3.2,
    minX: b.x - hx,
    maxX: b.x + hx,
    minZ: b.z - hz,
    maxZ: b.z + hz,
  };
}

/**
 * 建築ピースの上面（P4・マントル用）。壁・階段は 1段分（4m）、
 * 床・屋根は描画の薄板上面（+2.15m）に合わせる。
 */
function pieceSurface(state: GameState, p: BuildPiece): MantleSurface {
  const baseY = state.world.heightAt(p.gx * 4, p.gz * 4);
  const topY =
    baseY + p.level * 4 + (p.type === "floor" || p.type === "roof" ? 2.15 : 4);
  return {
    topY,
    minX: p.gx * 4 - 2,
    maxX: p.gx * 4 + 2,
    minZ: p.gz * 4 - 2,
    maxZ: p.gz * 4 + 2,
  };
}

/**
 * 建物の上面の一覧（P4・マントル用。宝箱班・2026-11-25で段差を追加）。
 * 屋根（buildingSurface）に加え、建物の低い段差（ポーチ・1mの段など。
 * Building.steps）の上面も返す。段差は高さ 1.2m 以下なのでマントルで
 * 登れる（現行の世界では地形の段差が最大0.91mしかなく、1階屋根+3.2m
 * には登れないため、POIの建物にマントルの出番を作るのが目的）。
 */
function buildingSurfaces(state: GameState, b: Building): MantleSurface[] {
  const surfaces = [buildingSurface(state, b)];
  const steps = b.steps ?? [];
  if (steps.length === 0) return surfaces;
  const cos = Math.cos(b.rotY);
  const sin = Math.sin(b.rotY);
  for (const st of steps) {
    const wx = b.x + st.dx * cos - st.dz * sin;
    const wz = b.z + st.dx * sin + st.dz * cos;
    const c = Math.abs(cos);
    const s = Math.abs(sin);
    const hx = (st.w * c + st.d * s) / 2;
    const hz = (st.w * s + st.d * c) / 2;
    surfaces.push({
      topY: state.world.heightAt(wx, wz) + st.h,
      minX: wx - hx,
      maxX: wx + hx,
      minZ: wz - hz,
      maxZ: wz + hz,
    });
  }
  return surfaces;
}

/**
 * マントルの対象を探す（P4）。
 * 足元〜前方 1.5m の点に、上面が足元より高く最大 1.2m 以内の
 * 建物の屋根・建築ピースの上面があれば、最も手前のものを返す。
 * 無ければ null。判定だけ行い、登る処理は stepMovement が行う。
 * 足元（0m）も調べる：自分の真下の床ピースにジャンプで登る場合、
 * 上昇中に上面が 1.2m 以内に入るが、そのとき前方サンプルは既に
 * ピースの外を指しているため。地形の段差は歩行時に自動で登るため対象外。
 */
export function findMantleLedge(
  state: GameState,
  f: FighterState,
): MantleSurface | null {
  const feetY = f.pos.y;
  const fw = forwardOf(f.yaw);
  let best: MantleSurface | null = null;
  let bestDist = Infinity;
  const consider = (surf: MantleSurface, dist: number): void => {
    const rise = surf.topY - feetY;
    if (rise <= 0.01 || rise > MANTLE_MAX_HEIGHT) return;
    if (dist < bestDist) {
      best = surf;
      bestDist = dist;
    }
  };
  for (const d of [0, 0.5, 1.0, 1.5]) {
    if (d > MANTLE_REACH + 1e-9) continue;
    const x = f.pos.x + fw.x * d;
    const z = f.pos.z + fw.z * d;
    for (const b of state.world.buildings) {
      // 遠い建物は上面の計算（heightAt）を省くための粗い絞り込み。
      if (
        Math.abs(b.x - x) > (b.w + b.d) / 2 + 1 ||
        Math.abs(b.z - z) > (b.w + b.d) / 2 + 1
      ) {
        continue;
      }
      for (const surf of buildingSurfaces(state, b)) {
        if (x < surf.minX || x > surf.maxX || z < surf.minZ || z > surf.maxZ) {
          continue;
        }
        consider(surf, d);
      }
    }
    for (const p of state.pieces) {
      if (Math.abs(p.gx * 4 - x) > 3 || Math.abs(p.gz * 4 - z) > 3) continue;
      const surf = pieceSurface(state, p);
      if (x < surf.minX || x > surf.maxX || z < surf.minZ || z > surf.maxZ) {
        continue;
      }
      consider(surf, d);
    }
  }
  return best;
}

/**
 * 落下中に上面を横切ったか（P4・マントルの対になる着地処理）。
 * prevY（1ティック前の足元）から newY（今の足元）の間に上面があり、
 * かつ上面がその場所の地形より高い場合に、最も高い上面を返す。
 * 屋根の上に落ちたら屋根の上に立つ（グライダー着地は従来通り地形のみ）。
 */
function landingSurface(
  state: GameState,
  f: FighterState,
  prevY: number,
  newY: number,
  groundY: number,
): MantleSurface | null {
  let best: MantleSurface | null = null;
  const consider = (surf: MantleSurface): void => {
    if (surf.topY <= groundY) return; // 地形に埋もれた上面は無視する。
    if (surf.topY > prevY + 1e-6 || surf.topY < newY - 1e-6) return;
    if (!best || surf.topY > best.topY) best = surf;
  };
  for (const b of state.world.buildings) {
    if (
      Math.abs(b.x - f.pos.x) > (b.w + b.d) / 2 + 1 ||
      Math.abs(b.z - f.pos.z) > (b.w + b.d) / 2 + 1
    ) {
      continue;
    }
    for (const surf of buildingSurfaces(state, b)) {
      if (
        f.pos.x < surf.minX ||
        f.pos.x > surf.maxX ||
        f.pos.z < surf.minZ ||
        f.pos.z > surf.maxZ
      ) {
        continue;
      }
      consider(surf);
    }
  }
  for (const p of state.pieces) {
    if (Math.abs(p.gx * 4 - f.pos.x) > 3 || Math.abs(p.gz * 4 - f.pos.z) > 3) {
      continue;
    }
    const surf = pieceSurface(state, p);
    if (
      f.pos.x < surf.minX ||
      f.pos.x > surf.maxX ||
      f.pos.z < surf.minZ ||
      f.pos.z > surf.maxZ
    ) {
      continue;
    }
    consider(surf);
  }
  return best;
}

/**
 * 地上移動：input に基づく歩行・ダッシュ・ジャンプ・重力。地形に沿う。
 * 照準中は ×0.55、しゃがみ中は ×0.5。ダッシュは 8m/s（歩行 6m/s の 1.33倍）。
 * ダッシュ中はスタミナを毎秒20消費し、非ダッシュ時は毎秒15回復する。
 * しゃがみトグル：ダッシュ中ならスライドに入り、速度が落ちたらしゃがみへ。
 */
function stepMovement(state: GameState, f: FighterState, dt: number): void {
  // バスに乗っている間は重力を適用しない（位置は stepBus が追従させる）。
  if (!f.grounded && f.pos.y >= BUS_ALTITUDE - 100) return;
  const input = f.input;
  f.yaw = input.yaw;
  // 武器切替（1..6。6 = つるはし専用スロット。1102 #10）。
  // 切替時に装備時間を設定する（1102 #3・ダブルポンプ封じ）：
  // 切り替え先の武器の装備時間だけ発射できない。つるはしへの切替は即時。
  if (input.slot >= 1 && input.slot <= 6) {
    const next = input.slot - 1;
    if (next !== f.currentSlot) {
      f.currentSlot = next;
      const inst = f.slots[next];
      f.equipUntil =
        inst && next !== PICKAXE_SLOT_INDEX
          ? state.time + (EQUIP_TIME_BY_KIND[getWeapon(inst.defId).kind] ?? 0)
          : 0;
    }
  }
  if (input.buildPiece) f.selectedPiece = input.buildPiece;
  if (input.buildMaterial) f.selectedMaterial = input.buildMaterial;
  if (state.mode === "zeroBuild") {
    // ゼロビルド：建築は完全に無効（Qキーの建築モード切替を弾く）。
    // ボットが toggleBuild を送ってきてもここで無効化する。
    f.buildMode = false;
  } else if (input.toggleBuild) {
    f.buildMode = !f.buildMode;
  }

  // クリエのフライ：Space二回押しで切替（input.flyToggle は1フレームのパルス）。
  if (state.mode === "creative" && input.flyToggle) {
    toggleFly(state, f);
  }
  if (state.mode === "creative" && isFlying(f)) {
    // 飛行中：WASDで水平移動、Spaceで上昇、Cで下降。Shiftで速度2倍。
    // 重力なし・スタミナ消費なし。島の外（±200m）には出られない。
    let fmx = clamp(input.moveX, -1, 1);
    let fmz = clamp(input.moveZ, -1, 1);
    const flen = Math.hypot(fmx, fmz);
    if (flen > 1) {
      fmx /= flen;
      fmz /= flen;
    }
    const flySpeed = CREATIVE_FLY_SPEED * (input.sprint ? 2 : 1);
    const ffw = forwardOf(f.yaw);
    const frt = rightOf(f.yaw);
    f.pos.x = clamp(
      f.pos.x + (frt.x * fmx + ffw.x * fmz) * flySpeed * dt,
      -CREATIVE_ISLAND_HALF,
      CREATIVE_ISLAND_HALF,
    );
    f.pos.z = clamp(
      f.pos.z + (frt.z * fmx + ffw.z * fmz) * flySpeed * dt,
      -CREATIVE_ISLAND_HALF,
      CREATIVE_ISLAND_HALF,
    );
    const up = (input.jump ? 1 : 0) - (input.flyDown ? 1 : 0);
    f.pos.y = clamp(f.pos.y + up * flySpeed * dt, 0.5, BUS_ALTITUDE);
    f.vy = 0;
    return;
  }

  // 照準（ADS）：input.aiming をそのまま反映する。照準中はダッシュ不可
  // （isSprinting が false を返す）ため、照準開始でダッシュが解除される。
  f.aiming = !!input.aiming;

  // ダッシュ判定（しゃがみトグル前の姿勢で見る。トグルでスライドに入る場合も
  // そのティックの速度はスライド側が決める）。
  const sprinting = isSprinting(state, f);

  // しゃがみ（2102 #2）。ホールド方式（既定）は crouchHeld のレベル入力で
  // 押している間だけしゃがむ。トグル方式は従来通り crouchToggle のエッジ入力。
  // ボットは crouchHeld を送らないためトグル側で動く。両方来たら crouchHeld 優先。
  if (input.crouchHeld !== undefined) {
    const held = input.crouchHeld;
    const prevHeld = crouchHeldPrev.get(f) ?? false;
    if (held && !prevHeld) {
      // 押下エッジ：ダッシュ中ならスライド、静止中ならしゃがみ。
      // スライド中の再押下は何もしない（スライドを継続する）。
      if (sprinting) {
        f.sliding = true;
        f.crouching = false;
        slideSpeed.set(f, SPRINT_SPEED);
      } else if (!f.sliding) {
        f.crouching = true;
      }
    } else if (!held && prevHeld) {
      // 離しエッジ：しゃがみを解除する（スライドは速度が落ちるまで継続）。
      f.crouching = false;
    }
    crouchHeldPrev.set(f, held);
  } else if (input.crouchToggle) {
    if (sprinting) {
      // ダッシュ中にしゃがむ → スライド（勢いを維持しつつ姿勢を低くする）。
      f.sliding = true;
      f.crouching = false;
      slideSpeed.set(f, SPRINT_SPEED);
    } else if (f.sliding) {
      // スライド中に再度トグル → その場でしゃがみへ。
      f.sliding = false;
      f.crouching = true;
      slideSpeed.delete(f);
    } else {
      f.crouching = !f.crouching;
    }
  }

  // スライドの減速。速度がしゃがみ速度まで落ちたらしゃがみへ移行する。
  if (f.sliding) {
    const sp = Math.max(
      0,
      (slideSpeed.get(f) ?? SPRINT_SPEED) - SLIDE_DECAY_PER_SEC * dt,
    );
    slideSpeed.set(f, sp);
    if (sp <= SLIDE_END_SPEED) {
      f.sliding = false;
      // ホールド方式でキーを離していたら立ったままにする（離し済みなのに
      // しゃがみへ戻るのを防ぐ）。トグル方式・ボットは従来通りしゃがみへ。
      f.crouching = input.crouchHeld !== undefined ? !!input.crouchHeld : true;
      slideSpeed.delete(f);
    }
  }

  // スタミナ：ダッシュ中に消費、非ダッシュ時に回復。0 になると
  // isSprinting が false になるため自動で通常速度に戻る。
  // ゼロビルド＋つるはし所持中は無限ダッシュのため消費しない（1502項目13）。
  const infiniteStamina =
    state.mode === "zeroBuild" && isHoldingPickaxe(f);
  if (sprinting && !infiniteStamina) {
    f.stamina = Math.max(
      0,
      (f.stamina ?? STAMINA_MAX) - STAMINA_DRAIN_PER_SEC * dt,
    );
  } else {
    f.stamina = Math.min(
      STAMINA_MAX,
      (f.stamina ?? STAMINA_MAX) + STAMINA_REGEN_PER_SEC * dt,
    );
  }

  let mx = clamp(input.moveX, -1, 1);
  let mz = clamp(input.moveZ, -1, 1);
  const len = Math.hypot(mx, mz);
  if (len > 1) {
    mx /= len;
    mz /= len;
  }
  // 速度：スライド > ダッシュ > 歩行（照準×0.55・しゃがみ×0.5）。
  // 発射中は isSprinting が false なので、撃ったそのティックから歩行速度になる。
  // 回復中はさらに ×0.6（1102 #5。スライド中は勢いを殺さない）。
  let speed: number;
  if (f.sliding) {
    speed = slideSpeed.get(f) ?? SPRINT_SPEED;
  } else if (sprinting) {
    speed = SPRINT_SPEED;
  } else {
    speed = WALK_SPEED;
    if (f.aiming) speed *= AIM_MOVE_MULT;
    if (f.crouching) speed *= CROUCH_MOVE_MULT;
    if (f.healingLeft > 0) speed *= HEAL_MOVE_MULT;
  }
  const fw = forwardOf(f.yaw);
  const rt = rightOf(f.yaw);
  // クリエの島は 400×400m（±200m）。BR は従来通り ±990m。
  const bound = state.mode === "creative" ? CREATIVE_ISLAND_HALF : MAP_BOUND;
  f.pos.x = clamp(
    f.pos.x + (rt.x * mx + fw.x * mz) * speed * dt,
    -bound,
    bound,
  );
  f.pos.z = clamp(
    f.pos.z + (rt.z * mx + fw.z * mz) * speed * dt,
    -bound,
    bound,
  );
  const groundY = state.world.heightAt(f.pos.x, f.pos.z);
  if (f.grounded) {
    // 足場（マントルで登った屋根・ピース上面）の維持。端から出たら落下開始。
    const surf = standSurface.get(f);
    let supportY = groundY;
    if (surf) {
      const m = STAND_EDGE_MARGIN;
      if (
        f.pos.x >= surf.minX - m &&
        f.pos.x <= surf.maxX + m &&
        f.pos.z >= surf.minZ - m &&
        f.pos.z <= surf.maxZ + m
      ) {
        supportY = Math.max(groundY, surf.topY);
      } else {
        // 端から歩いて落ちた：次のティックから落下する。
        standSurface.delete(f);
        f.grounded = false;
        f.vy = 0;
        fallPeakY.set(f, f.pos.y);
      }
    }
    if (f.grounded) {
      f.pos.y = supportY;
      if (input.jump) {
        f.vy = JUMP_SPEED;
        f.grounded = false;
        // ジャンプの気配音（1902 #4：全ファイター・位置付き。UI側で距離減衰）。
        emitSound(state, "jump", { ...f.pos });
        // ジャンプでスライドは解除される（しゃがみ状態は維持）。
        f.sliding = false;
        slideSpeed.delete(f);
        // 足場から跳ぶ（上面に留まらない）。
        standSurface.delete(f);
      }
    }
  } else {
    // ゼロビルド：落下中に Space（ジャンプ入力）でグライダーを再展開する。
    // バス降下時のグライダー処理（stepGliding）を流用する。
    // 再展開中は降下12m/s・前進8m/s（現行値・ピッチ0の基準値）。
    if (state.mode === "zeroBuild" && input.jump && f.vy < 0) {
      f.gliding = true;
      f.vy = 0;
      fallPeakY.delete(f);
      // グライダー再展開音（1902 #6：ゼロビルドの再展開も位置付きで排出）。
      emitSound(state, "glider-deploy", { ...f.pos });
      return;
    }
    // 空中では到達最高高度を記録する（崖からのジャンプも正しく測れるよう、
    // 離陸高度ではなくピーク高度で落下距離を測る）。
    fallPeakY.set(f, Math.max(fallPeakY.get(f) ?? f.pos.y, f.pos.y));
    const prevY = f.pos.y;
    // クリエ：島設定の重力（通常／低 0.5倍／高 1.5倍）。BR は従来通り -25。
    const gravity =
      state.mode === "creative"
        ? GRAVITY * CREATIVE_GRAVITY_MULT[getCreativeSettings().gravity]
        : GRAVITY;
    f.vy += gravity * dt;
    f.pos.y += f.vy * dt;
    // マントル（P4）：前進＋ジャンプ中に、足元より最大1.2m高い上面が
    // 前方にあればよじ登る。急降下中は掴めない。
    const movingForward = (input.moveZ ?? 0) > 0.05;
    if (movingForward && f.vy > -MANTLE_MAX_FALL_SPEED) {
      const ledge = findMantleLedge(state, f);
      if (ledge) {
        f.pos.y = ledge.topY;
        f.grounded = true;
        f.vy = 0;
        fallPeakY.delete(f);
        standSurface.set(f, ledge);
        return;
      }
    }
    // 落下中に上面を横切ったらその上に着地する（屋根・ピース上面）。
    if (f.vy <= 0) {
      const surf = landingSurface(state, f, prevY, f.pos.y, groundY);
      if (surf) {
        const peak = fallPeakY.get(f);
        fallPeakY.delete(f);
        f.pos.y = surf.topY;
        f.grounded = true;
        f.vy = 0;
        standSurface.set(f, surf);
        // 着地音（1902 #4：落下1m以上のみ。落下が大きいほど大きい音量）。
        if (peak !== undefined && peak - surf.topY >= 1) {
          emitSound(
            state,
            "land",
            { ...f.pos },
            Math.min(1, 0.5 + (peak - surf.topY) / 20),
          );
        }
        if (peak !== undefined) {
          applyFallDamage(state, f, peak - surf.topY);
        }
        return;
      }
    }
    if (f.pos.y <= groundY) {
      const peak = fallPeakY.get(f);
      fallPeakY.delete(f);
      f.pos.y = groundY;
      f.grounded = true;
      f.vy = 0;
      // 着地音（1902 #4：落下1m以上のみ。落下が大きいほど大きい音量）。
      if (peak !== undefined && peak - groundY >= 1) {
        emitSound(
          state,
          "land",
          { ...f.pos },
          Math.min(1, 0.5 + (peak - groundY) / 20),
        );
      }
      if (peak !== undefined) {
        applyFallDamage(state, f, peak - groundY);
      }
    }
  }
}

function currentWeapon(f: FighterState): {
  inst: NonNullable<FighterState["slots"][number]>;
  def: WeaponDef;
} | null {
  const inst = f.slots[f.currentSlot];
  if (!inst) return null;
  return { inst, def: getWeapon(inst.defId) };
}

/** リロード完了処理：リロード期限が来ていたらマガジンへ補充する。 */
/**
 * リロード完了処理：リロード期限が来ていたらマガジンへ補充する。
 * 1発ずつリロードの武器（ポンプ。1502項目4）は1発だけ補充し、
 * まだ空きと予備弾があれば次の1発のタイマーを回す（合計約5.08秒）。
 * 途中で撃つとリロードは中断される（tryFire 側で解除する）。
 */
const reloadShellsLeft = new WeakMap<WeaponInst, number>();

function completeReloadIfDue(state: GameState, f: FighterState): void {
  const w = currentWeapon(f);
  if (!w) return;
  const { inst, def } = w;
  if (inst.reloadingUntil <= 0 || state.time < inst.reloadingUntil) return;
  if (def.reloadPerShell !== undefined) {
    // 1発ずつリロード：1発補充し、次があればタイマーを回す。
    // ボットは予備弾薬0でも「弾があるかのように」リロードし続ける
    // （#11・本家仕様。予備があればそこから消費し、無ければ無から補充する）。
    const reserve = f.ammo[def.ammoType] ?? 0;
    const canFeed = f.isBot || reserve > 0;
    if (inst.ammoInMag < def.magSize && canFeed) {
      inst.ammoInMag += 1;
      if (reserve > 0) f.ammo[def.ammoType] -= 1;
    }
    const left = (reloadShellsLeft.get(inst) ?? 0) - 1;
    if (
      left > 0 &&
      inst.ammoInMag < def.magSize &&
      canFeed
    ) {
      reloadShellsLeft.set(inst, left);
      inst.reloadingUntil = state.time + def.reloadPerShell;
    } else {
      reloadShellsLeft.delete(inst);
      inst.reloadingUntil = 0;
    }
    return;
  }
  const need = def.magSize - inst.ammoInMag;
  // ボットは予備弾薬0でもマガジンを満たす（#11・本家仕様）。
  // 予備があればそこから消費し、無ければ無から補充する（負数にしない）。
  const reserve = f.ammo[def.ammoType] ?? 0;
  const take = f.isBot ? need : Math.min(need, reserve);
  inst.ammoInMag += take;
  f.ammo[def.ammoType] -= Math.min(take, reserve);
  inst.reloadingUntil = 0;
}

function startReload(state: GameState, f: FighterState): void {
  const w = currentWeapon(f);
  if (!w) return;
  const { inst, def } = w;
  if (inst.reloadingUntil > 0) return;
  if (inst.ammoInMag >= def.magSize) return;
  // ボットは予備弾薬0でもリロードを始める（#11・本家仕様：
  // 「弾が尽きても弾薬がまだあるかのようにリロードし続ける」）。
  // プレイヤーは従来通り、予備0ではリロードしない。
  if (!f.isBot && (f.ammo[def.ammoType] ?? 0) <= 0) return;
  // リロード音（1902 #7：ボットも距離減衰付きで排出。UI側で距離減衰・パンを付ける）。
  emitSound(state, "reload", { ...f.pos });
  if (def.reloadPerShell !== undefined) {
    // 1発ずつリロード：残り発数分だけ1発ずつ回す。
    reloadShellsLeft.set(inst, def.magSize - inst.ammoInMag);
    inst.reloadingUntil = state.time + def.reloadPerShell;
    return;
  }
  inst.reloadingUntil = state.time + def.reloadTime;
}

/** 視線方向（yaw/pitch）から単位ベクトルを作る。 */
function aimDir(yaw: number, pitch: number): Vec3 {
  const cp = Math.cos(pitch);
  return {
    x: -Math.sin(yaw) * cp,
    y: Math.sin(pitch),
    z: -Math.cos(yaw) * cp,
  };
}

/** レイと球の交差判定。中心への射影距離 t の点と中心との距離が
 * radius + spread*t 以内なら t を返す（当たらなければ null）。
 * ヒットボックス判定の従来方式（射影近似）と同じ。 */
function raySphere(
  origin: Vec3,
  dir: Vec3,
  cx: number,
  cy: number,
  cz: number,
  radius: number,
  spread: number,
  maxT: number,
): number | null {
  const tx = cx - origin.x;
  const ty = cy - origin.y;
  const tz = cz - origin.z;
  const t = tx * dir.x + ty * dir.y + tz * dir.z;
  if (t < 0 || t > maxT) return null;
  const px = origin.x + dir.x * t - cx;
  const py = origin.y + dir.y * t - cy;
  const pz = origin.z + dir.z * t - cz;
  if (Math.hypot(px, py, pz) > radius + spread * t) return null;
  return t;
}

/**
 * レイとファイターの交差判定（1502項目1：頭部ヒットボックス追加）。
 * 体（中心 pos.y+1.0、半径 0.7＋拡散）と頭（中心 pos.y+1.6、半径 0.32＋拡散）
 * の2つの球で判定し、頭に当たった弾だけ headshot=true になる。
 * 頭と体が重なる領域では頭を優先する（頭を狙った弾が体判定に吸われない）。
 * しゃがみ／スライド中は両方とも低くなる（体中心 0.7m・半径 0.55m、
 * 頭中心 1.05m・半径 0.3m）。
 */
function rayHitFighter(
  origin: Vec3,
  dir: Vec3,
  target: FighterState,
  spread: number,
): { t: number; dist: number; headshot: boolean } | null {
  const low = target.crouching || target.sliding;
  const bodyCy = target.pos.y + (low ? CROUCH_HIT_CENTER_Y : 1.0);
  const headCy = target.pos.y + (low ? CROUCH_HEAD_CENTER_Y : HEAD_CENTER_Y);
  const bodyT = raySphere(
    origin, dir, target.pos.x, bodyCy, target.pos.z,
    low ? CROUCH_HIT_RADIUS : FIGHTER_HIT_RADIUS, spread, MAX_SHOT_DIST,
  );
  const headT = raySphere(
    origin, dir, target.pos.x, headCy, target.pos.z,
    low ? CROUCH_HEAD_RADIUS : HEAD_RADIUS, spread, MAX_SHOT_DIST,
  );
  if (headT !== null && (bodyT === null || headT <= bodyT)) {
    return {
      t: headT,
      dist: Math.hypot(target.pos.x - origin.x, headCy - origin.y, target.pos.z - origin.z),
      headshot: true,
    };
  }
  if (bodyT === null) return null;
  return {
    t: bodyT,
    dist: Math.hypot(target.pos.x - origin.x, bodyCy - origin.y, target.pos.z - origin.z),
    headshot: false,
  };
}

/** レイと建築ピース（中心 gx*4, baseY+level*4+2, gz*4、半径 2.8）の交差判定。
 * edited=true の壁は中央に穴が開いている：中心から EDIT_HOLE_RADIUS
 * 以内を通るレイは穴をすり抜ける（null を返す）。穴の外側は通常通り遮る。 */
function rayHitPiece(
  origin: Vec3,
  dir: Vec3,
  gx: number,
  gz: number,
  level: number,
  spread: number,
  /** ピースのあるセルの地形高（level は地面からの段数なので足す）。 */
  baseY: number,
  /** エディットで穴が開いているか（P1 の BuildPiece.edited）。 */
  edited?: boolean,
): { t: number } | null {
  const cx = gx * 4;
  // 地形高は 2〜20m あるため level*4+2 の絶対高さでは丘の上の壁が
  // 地中に埋もれ、弾が上を素通りしてしまう。地形高を足して地表に載せる。
  const cy = baseY + level * 4 + 2;
  const cz = gz * 4;
  const tx = cx - origin.x;
  const ty = cy - origin.y;
  const tz = cz - origin.z;
  const t = tx * dir.x + ty * dir.y + tz * dir.z;
  if (t < 0 || t > MAX_SHOT_DIST) return null;
  const px = origin.x + dir.x * t - cx;
  const py = origin.y + dir.y * t - cy;
  const pz = origin.z + dir.z * t - cz;
  const perp = Math.hypot(px, py, pz);
  if (edited && perp <= EDIT_HOLE_RADIUS) return null;
  if (perp > PIECE_HIT_RADIUS + spread * t) return null;
  return { t };
}

/**
 * 建築ピースが射手の味方の所有物か（Plan A）。
 * ownerId が射手本人・敵・不明のピースは false（従来通り弾を遮る・殴れる）。
 * 味方所有のピースはレイキャストで無視する（味方の建築を壊さない・弾を
 * 遮らない簡易仕様。味方の建築を盾に敵を撃てる点は仕様として報告書に明記）。
 */
function isAllyOwnedPiece(
  state: GameState,
  shooter: FighterState,
  piece: BuildPiece,
): boolean {
  if (piece.ownerId === shooter.id) return false;
  const owner = allFighters(state).find((f) => f.id === piece.ownerId);
  return owner !== undefined && isTeammate(shooter, owner);
}

/**
 * レイが地形・建物・プロップに遮られるか（#7・発射時の視線判定）。
 * 建築ピースは firePellet 側で別途判定するためここでは扱わない。
 * 地形は 2m 刻みで heightAt と比較する。建物は回転を考慮した AABB 近似、
 * プロップは円柱近似（木・岩・車のみ。低木は遮らない）。
 * 始点が建物・プロップの内側にある場合はその障害物を無視する
 * （建物の壁はすり抜け可能なため、屋内からの射撃を殺さない）。
 * 遮られる場合、始点から最も近い遮断点までの距離 t を返す。無ければ null。
 */
function rayWorldBlockT(
  state: GameState,
  origin: Vec3,
  dir: Vec3,
  maxT: number,
): number | null {
  let best: number | null = null;
  const consider = (t: number): void => {
    if (t > 0.05 && t < maxT && (best === null || t < best)) best = t;
  };
  // ---- 地形（2m 刻みのサンプリング） ----
  const steps = Math.max(1, Math.ceil(maxT / 2));
  for (let i = 1; i <= steps; i++) {
    const t = (maxT * i) / steps;
    const x = origin.x + dir.x * t;
    const z = origin.z + dir.z * t;
    const y = origin.y + dir.y * t;
    if (state.world.heightAt(x, z) > y + 0.1) {
      consider(t);
      break;
    }
  }
  const endX = origin.x + dir.x * maxT;
  const endZ = origin.z + dir.z * maxT;
  const minX = Math.min(origin.x, endX) - 3;
  const maxX = Math.max(origin.x, endX) + 3;
  const minZ = Math.min(origin.z, endZ) - 3;
  const maxZ = Math.max(origin.z, endZ) + 3;
  // ---- 建物（AABB 近似。スラブ法で入射 t を求める） ----
  for (const b of state.world.buildings) {
    if (b.x < minX || b.x > maxX || b.z < minZ || b.z > maxZ) continue;
    const baseY = state.world.heightAt(b.x, b.z);
    const topY = baseY + b.floors * 3.2;
    if (Math.max(origin.y, origin.y + dir.y * maxT) < baseY) continue;
    if (Math.min(origin.y, origin.y + dir.y * maxT) > topY) continue;
    const c = Math.abs(Math.cos(b.rotY));
    const s = Math.abs(Math.sin(b.rotY));
    const hx = (b.w * c + b.d * s) / 2;
    const hz = (b.w * s + b.d * c) / 2;
    let t0 = 0;
    let t1 = maxT;
    let ok = true;
    for (const [o, d, lo, hi] of [
      [origin.x, dir.x, b.x - hx, b.x + hx],
      [origin.z, dir.z, b.z - hz, b.z + hz],
    ] as const) {
      if (Math.abs(d) < 1e-9) {
        if (o < lo || o > hi) {
          ok = false;
          break;
        }
      } else {
        let ta = (lo - o) / d;
        let tb = (hi - o) / d;
        if (ta > tb) {
          const tmp = ta;
          ta = tb;
          tb = tmp;
        }
        if (ta > t0) t0 = ta;
        if (tb < t1) t1 = tb;
        if (t0 > t1) {
          ok = false;
          break;
        }
      }
    }
    if (!ok || t0 <= 0.05) continue;
    const yEnter = origin.y + dir.y * t0;
    const yExit = origin.y + dir.y * Math.min(t1, maxT);
    if (yEnter < topY && yExit > baseY - 1) consider(t0);
  }
  // ---- プロップ（円柱近似） ----
  for (const p of state.world.props) {
    if (p.kind === "bush") continue;
    if (p.x < minX || p.x > maxX || p.z < minZ || p.z > maxZ) continue;
    const radius = p.kind === "tree" ? 0.9 * p.scale : p.kind === "rock" ? 1.6 * p.scale : 2.0 * p.scale;
    const topY = p.y + (p.kind === "tree" ? 6 * p.scale : p.kind === "rock" ? 2 * p.scale : 1.6 * p.scale);
    const yEnd = origin.y + dir.y * maxT;
    if (Math.max(origin.y, yEnd) < p.y || Math.min(origin.y, yEnd) > topY) continue;
    const segLen2 = dir.x * dir.x + dir.z * dir.z;
    if (segLen2 < 1e-9) continue;
    let t = ((p.x - origin.x) * dir.x + (p.z - origin.z) * dir.z) / segLen2;
    t = Math.max(0, Math.min(maxT, t));
    if (t <= 0.05) continue;
    const cx = origin.x + dir.x * t;
    const cz = origin.z + dir.z * t;
    if (Math.hypot(p.x - cx, p.z - cz) >= radius) continue;
    const yAt = origin.y + dir.y * t;
    if (yAt < topY) consider(t);
  }
  return best;
}

/** 1 ペレット分の発射：最も近い敵かピースに当てる。spread は実効拡散
 *  （照準 ×0.6・しゃがみ ×0.85 を effectiveSpread で反映済みの値）。
 *  Plan A：味方（isTeammate）と味方所有の建築ピースは標的から外す。
 *  戻り値は与えたダメージと標的（ポンプの最低ペレット保証で使う）。 */
function firePellet(
  state: GameState,
  shooter: FighterState,
  def: WeaponDef,
  dir: Vec3,
  spread: number,
): { dealt: number; target: FighterState | null; dist: number } {
  const origin: Vec3 = {
    x: shooter.pos.x,
    y: shooter.pos.y + 1.5,
    z: shooter.pos.z,
  };
  let bestTarget: FighterState | null = null;
  let bestT = Infinity;
  let bestDist = 0;
  let bestHeadshot = false;
  for (const target of allFighters(state)) {
    if (target === shooter || !target.alive) continue;
    if (isTeammate(shooter, target)) continue;
    const hit = rayHitFighter(origin, dir, target, spread);
    if (hit && hit.t < bestT) {
      bestTarget = target;
      bestT = hit.t;
      bestDist = hit.dist;
      bestHeadshot = hit.headshot;
    }
  }
  // 建築ピースが敵より手前にあれば弾を遮る。
  // 味方所有のピースは無視する（壊さない・弾を遮らない）。
  let bestPieceId = -1;
  let bestPieceT = Infinity;
  for (const piece of state.pieces) {
    if (isAllyOwnedPiece(state, shooter, piece)) continue;
    const hit = rayHitPiece(
      origin,
      dir,
      piece.gx,
      piece.gz,
      piece.level,
      spread,
      state.world.heightAt(piece.gx * 4, piece.gz * 4),
      piece.edited,
    );
    if (hit && hit.t < bestPieceT) {
      bestPieceId = piece.id;
      bestPieceT = hit.t;
    }
  }
  // 地形・建物・プロップが敵・ピースより手前にあれば弾を遮る（#7）。
  // 標的（敵・ピース）がいない場合は計算しない（遮蔽物の有無に関わらず命中しないため）。
  if (bestTarget || bestPieceId !== -1) {
    const limit = bestPieceId !== -1 ? Math.min(bestT, bestPieceT) : bestT;
    const worldT = rayWorldBlockT(state, origin, dir, limit);
    if (worldT !== null) {
      return { dealt: 0, target: null, dist: worldT };
    }
  }
  if (bestPieceId !== -1 && bestPieceT < bestT) {
    // 対建築ダメージ：structureDamage 指定の武器（ポンプ 4.3/ペレット）は
    // そちらを使い、無ければ対人と同じ damageAtDistance。
    const structDmg = def.structureDamage ?? damageAtDistance(def, bestPieceT);
    damagePiece(state, bestPieceId, structDmg);
    return { dealt: 0, target: null, dist: bestPieceT };
  }
  if (!bestTarget) return { dealt: 0, target: null, dist: 0 };
  // ヘッドショットは頭部ヒットボックスへの命中で決まる（1502項目1）。
  // 旧仕様の Math.random() < 0.2 / 0.3 の確率抽選は廃止した。
  const isHeadshot = bestHeadshot;
  const dealt = applyHitZB(
    state,
    bestTarget,
    damageAtDistance(def, bestDist),
    isHeadshot,
    def.headshotMult,
  );
  bestTarget.lastDamagedAt = state.time;
  noteDamageZB(state, bestTarget);
  noteDamageDealt(state, shooter, dealt);
  // 命中音：撃ったのがプレイヤーならヒットマーカー音、撃たれたのが
  // プレイヤーなら被弾音を鳴らす（どちらも位置付き＝距離減衰あり）。
  // ペレットごとに鳴らすと散弾で重なるため、UI 側で同一フレームの
  // 同名イベントは1回にまとめる（FortniteGame.tsx の取り出し処理）。
  if (shooter === state.player) {
    emitSound(state, "hit", { ...bestTarget.pos });
  }
  if (bestTarget === state.player) {
    emitSound(state, "damage", { ...bestTarget.pos });
  }
  if (!bestTarget.alive) {
    handleDeath(state, bestTarget, shooter, def.name);
  }
  return { dealt, target: bestTarget, dist: bestDist };
}

/** 移動距離の加算用：前フレームのプレイヤー位置（D班・クエスト用）。 */
const prevPlayerPos = new WeakMap<GameState, Vec3>();

/** 連射ブルームの蓄積（0..1。ファイターごと。1502項目2）。 */
const bloomLevel = new WeakMap<FighterState, number>();

/** スナイパーの飛翔中の弾（1502項目6。プロジェクタイル化）。 */
interface Projectile {
  pos: Vec3;
  vel: Vec3;
  def: WeaponDef;
  shooter: FighterState;
  /** 飛んだ距離（m。PROJECTILE_MAX_DIST で消える）。 */
  dist: number;
}
const projectiles = new WeakMap<GameState, Projectile[]>();

/** つるはし近接攻撃のクールダウン（収穫とは別系統のタイマー）。 */
const pickaxeCooldown = new WeakMap<FighterState, number>();

/**
 * つるはし近接攻撃：つるはしスロット装備中、または武器を1つも持たない
 * ファイターが input.firing のとき、前方 3m・正面 60°以内で最も近い敵に
 * 20 ダメージを与える（applyHit 経由）。
 * クールダウン 0.8 秒（収穫と同じ値だがタイマーは別系統で互いに邪魔しない）。
 * 敵がいなければ代わりに正面 3m 以内の建築ピースに 20 ダメージを与える。
 * 振るたびに収穫も行う（1102 #10。収穫は振りで行う）。
 * Plan A：味方と味方所有のピースは標的から外す（味方を殴らない・味方の
 * 建築を壊さない）。 */
function tryPickaxeAttack(state: GameState, f: FighterState): void {
  if (!f.input.firing) return;
  const readyAt = pickaxeCooldown.get(f) ?? 0;
  if (state.time < readyAt) return;
  // 振る（当たっても外れてもクールダウンに入る）。振りモーション開始。
  pickaxeCooldown.set(f, state.time + HARVEST_COOLDOWN);
  f.pickaxeSwingLeft = PICKAXE_SWING_TIME;
  const fw = forwardOf(f.yaw);
  const inCone = (dx: number, dz: number, d: number): boolean =>
    d <= 0.0001 || (dx * fw.x + dz * fw.z) / d >= PICKAXE_MELEE_CONE_COS;
  let best: FighterState | null = null;
  let bestD = Infinity;
  for (const target of allFighters(state)) {
    if (target === f || !target.alive) continue;
    if (isTeammate(f, target)) continue;
    const dx = target.pos.x - f.pos.x;
    const dz = target.pos.z - f.pos.z;
    const d = Math.hypot(dx, dz);
    if (d > PICKAXE_MELEE_RANGE || d >= bestD || !inCone(dx, dz, d)) continue;
    best = target;
    bestD = d;
  }
  if (best) {
    const dealt = applyHitZB(state, best, PICKAXE_MELEE_DAMAGE, false, 1);
    best.lastDamagedAt = state.time;
    noteDamageZB(state, best);
    noteDamageDealt(state, f, dealt);
    if (f === state.player) emitSound(state, "hit", { ...best.pos });
    if (best === state.player) emitSound(state, "damage", { ...best.pos });
    if (!best.alive) handleDeath(state, best, f, "つるはし");
    return;
  }
  // 敵がいなければ正面の建築ピースを壊す（壁に隣接していれば届く）。
  // 味方所有のピースは殴らない。
  let bestPieceId = -1;
  let bestPieceD = Infinity;
  for (const piece of state.pieces) {
    if (isAllyOwnedPiece(state, f, piece)) continue;
    const dx = piece.gx * 4 - f.pos.x;
    const dz = piece.gz * 4 - f.pos.z;
    const d = Math.hypot(dx, dz);
    if (d > PICKAXE_MELEE_RANGE || d >= bestPieceD || !inCone(dx, dz, d)) continue;
    bestPieceId = piece.id;
    bestPieceD = d;
  }
  if (bestPieceId !== -1) {
    damagePiece(state, bestPieceId, PICKAXE_MELEE_DAMAGE);
  }
  // 振りで収穫も行う（1102 #10）。敵・ピースへの命中と両立する。
  // Fキー収穫とクールダウン（harvestCooldown）を共有するため、
  // 振った直後の F 収穫は 0.8 秒ブロックされる（同じ振り扱い）。
  const hUntil = harvestCooldown.get(f) ?? 0;
  if (state.time >= hUntil && harvestNearestProp(state, f)) {
    harvestCooldown.set(f, state.time + HARVEST_COOLDOWN);
  }
}

/**
 * スナイパーの飛翔中の弾を進める（1502項目6。プロジェクタイル化）。
 * 弾速 450m/s・重力スケール 0.12（実重力 9.8m/s^2 × 0.12）で落下する。
 * 1ティックの移動を 2m 以下の小刻みに分割し、各小刻みで
 * rayHitFighter / rayHitPiece と同じ判定で命中を見る（高速弾のすり抜け防止）。
 * 地面・建築・敵に当たるか、500m 飛んだら消える。減衰なし。
 */
function stepProjectiles(state: GameState, dt: number): void {
  const list = projectiles.get(state);
  if (!list || list.length === 0) return;
  const kept: Projectile[] = [];
  for (const pr of list) {
    if (!pr.shooter.alive) continue;
    const speed = Math.hypot(pr.vel.x, pr.vel.y, pr.vel.z);
    const totalStep = speed * dt;
    const sub = Math.max(1, Math.ceil(totalStep / 2));
    const subDt = dt / sub;
    let consumed = false;
    for (let i = 0; i < sub && !consumed; i++) {
      const prev: Vec3 = { ...pr.pos };
      pr.vel.y -= BULLET_GRAVITY * (pr.def.gravityScale ?? 0) * subDt;
      pr.pos.x += pr.vel.x * subDt;
      pr.pos.y += pr.vel.y * subDt;
      pr.pos.z += pr.vel.z * subDt;
      pr.dist += speed * subDt;
      const stepLen = Math.hypot(
        pr.pos.x - prev.x, pr.pos.y - prev.y, pr.pos.z - prev.z,
      );
      if (pr.dist > PROJECTILE_MAX_DIST) { consumed = true; break; }
      // 地面に当たったら消える。
      if (pr.pos.y <= state.world.heightAt(pr.pos.x, pr.pos.z)) {
        consumed = true;
        break;
      }
      const len = Math.max(stepLen, 1e-6);
      const dir: Vec3 = {
        x: (pr.pos.x - prev.x) / len,
        y: (pr.pos.y - prev.y) / len,
        z: (pr.pos.z - prev.z) / len,
      };
      // 最も近い敵（頭部判定つき）かピースを探す。
      let bestTarget: FighterState | null = null;
      let bestT = Infinity;
      let bestHeadshot = false;
      let bestDist = 0;
      for (const target of allFighters(state)) {
        if (target === pr.shooter || !target.alive) continue;
        if (isTeammate(pr.shooter, target)) continue;
        const hit = rayHitFighter(prev, dir, target, 0);
        if (hit && hit.t <= len && hit.t < bestT) {
          bestTarget = target;
          bestT = hit.t;
          bestHeadshot = hit.headshot;
          bestDist = hit.dist;
        }
      }
      let bestPieceId = -1;
      let bestPieceT = Infinity;
      for (const piece of state.pieces) {
        if (isAllyOwnedPiece(state, pr.shooter, piece)) continue;
        const hit = rayHitPiece(
          prev, dir, piece.gx, piece.gz, piece.level, 0,
          state.world.heightAt(piece.gx * 4, piece.gz * 4),
          piece.edited,
        );
        if (hit && hit.t <= len && hit.t < bestPieceT) {
          bestPieceId = piece.id;
          bestPieceT = hit.t;
        }
      }
      if (bestPieceId !== -1 && bestPieceT < bestT) {
        const structDmg = pr.def.structureDamage ?? pr.def.damage;
        damagePiece(state, bestPieceId, structDmg);
        consumed = true;
        break;
      }
      if (bestTarget) {
        const dealt = applyHitZB(
          state, bestTarget, pr.def.damage, bestHeadshot, pr.def.headshotMult,
        );
        bestTarget.lastDamagedAt = state.time;
        noteDamageZB(state, bestTarget);
        noteDamageDealt(state, pr.shooter, dealt);
        if (pr.shooter === state.player) {
          emitSound(state, "hit", { ...bestTarget.pos });
        }
        if (bestTarget === state.player) {
          emitSound(state, "damage", { ...bestTarget.pos });
        }
        if (!bestTarget.alive) {
          handleDeath(state, bestTarget, pr.shooter, pr.def.name);
        }
        consumed = true;
        break;
      }
    }
    if (!consumed) kept.push(pr);
  }
  projectiles.set(state, kept);
}

/** 武器発射：連射間隔・残弾・リロードを満たす場合に撃つ。
 * 1502項目2（ブルーム）・項目3（ファーストショット精度）・項目4
 * （ポンプの最低ペレット保証）・項目6（スナイパーのプロジェクタイル化）
 * をここで扱う。 */
function tryFire(state: GameState, f: FighterState): void {
  // エディット中は撃てない（P1・本家仕様）。
  if (f.editing) return;
  // 回復中は撃てない（1102 #5・Team C。回復中は武器をしまった状態）。
  if (f.healingLeft > 0) return;
  // 装備時間中は撃てない（1102 #3・Team C。切り替え直後の発射をブロック）。
  if (state.time < (f.equipUntil ?? 0)) return;
  const w = currentWeapon(f);
  if (!w) {
    // 武器を1つも持たないときだけつるはし近接攻撃に入る。
    tryPickaxeAttack(state, f);
    return;
  }
  const { inst, def } = w;
  // 1発ずつリロード中（ポンプ）は、弾倉に弾があれば撃って中断できる。
  // 弾倉が空ならリロード完了を待つ（従来通り）。
  if (inst.reloadingUntil > 0) {
    if (def.reloadPerShell !== undefined && inst.ammoInMag > 0) {
      inst.reloadingUntil = 0;
      reloadShellsLeft.delete(inst);
    } else {
      return;
    }
  }
  if (inst.ammoInMag <= 0) {
    startReload(state, f);
    return;
  }
  if (f.input.reload) {
    startReload(state, f);
    return;
  }
  if (!f.input.firing) return;
  if (state.time - inst.lastShotAt < 1 / def.fireRate) return;
  inst.ammoInMag -= 1;
  // ファーストショット精度（1502項目3）：ARは最終発射から0.8秒以上
  // 経過後の初弾が拡散ゼロ。lastShotAt の更新前に経過時間を測る。
  const sinceLastShot = state.time - inst.lastShotAt;
  const firstShot = sinceLastShot >= FIRST_SHOT_ACCURACY_DELAY;
  inst.lastShotAt = state.time;
  // 発射音（引き金を引いた回数だけ。ペレットごとではない）。
  emitSound(state, shotSoundForKind(def.kind), { ...f.pos });
  // ブルーム（1502項目2）：1発ごとに蓄積（最大1.0）。撃っていない
  // ティックは updateGame の発射ループで減衰させる。
  const bloom = Math.min(1, (bloomLevel.get(f) ?? 0) + BLOOM_PER_SHOT);
  bloomLevel.set(f, bloom);
  // 実効拡散：照準 ×0.6、しゃがみ ×0.85、移動中 ×1.35、空中 ×1.5、
  // 連射ブルーム ×(1+bloom×1.5)、AR初弾は拡散ゼロ。
  const moving =
    Math.hypot(f.input.moveX ?? 0, f.input.moveZ ?? 0) > 0.05;
  const spread = effectiveSpread(def, {
    aiming: f.aiming,
    crouching: f.crouching || f.sliding,
    moving,
    airborne: !f.grounded,
    bloom,
    firstShotAccurate: firstShot,
  });
  // スナイパーはプロジェクタイル化（1502項目6）：弾速450m/s・
  // 重力スケール0.12で飛ぶ弾をスポーンし、ヒットスキャンはしない。
  if (def.kind === "sniper") {
    const dir = aimDir(f.input.yaw, f.input.pitch);
    const list = projectiles.get(state) ?? [];
    list.push({
      pos: { x: f.pos.x, y: f.pos.y + 1.5, z: f.pos.z },
      vel: {
        x: dir.x * def.bulletSpeed,
        y: dir.y * def.bulletSpeed,
        z: dir.z * def.bulletSpeed,
      },
      def,
      shooter: f,
      dist: 0,
    });
    projectiles.set(state, list);
    if (inst.ammoInMag <= 0) startReload(state, f);
    return;
  }
  // ポンプの最低ペレット保証（1502項目4）：1〜2ペレットしか当たらなくても
  // 3ペレット分のダメージを保証する。当たった合計が3ペレット分に
  // 満たなければ、最初に当たった標的に不足分を追加で与える。
  let totalDealt = 0;
  let firstHitTarget: FighterState | null = null;
  let firstHitDist = 0;
  for (let p = 0; p < def.pellets; p++) {
    // ペレットごとに拡散の範囲で狙いをずらす。
    const yawJ =
      f.input.yaw + (Math.random() * 2 - 1) * spread * 2;
    const pitchJ =
      f.input.pitch + (Math.random() * 2 - 1) * spread * 2;
    const res = firePellet(state, f, def, aimDir(yawJ, pitchJ), spread);
    totalDealt += res.dealt;
    if (res.target && !firstHitTarget) {
      firstHitTarget = res.target;
      firstHitDist = res.dist;
    }
    if (state.phase === "ended") return;
  }
  if (
    def.kind === "shotgun" &&
    firstHitTarget &&
    firstHitTarget.alive
  ) {
    const perPellet = damageAtDistance(def, firstHitDist);
    const guaranteed = 3 * perPellet;
    if (totalDealt > 0 && totalDealt < guaranteed) {
      const extra = applyHitZB(
        state, firstHitTarget, guaranteed - totalDealt, false, 1,
      );
      firstHitTarget.lastDamagedAt = state.time;
      noteDamageZB(state, firstHitTarget);
      noteDamageDealt(state, f, extra);
      if (!firstHitTarget.alive) {
        handleDeath(state, firstHitTarget, f, def.name);
      }
    }
  }
  if (inst.ammoInMag <= 0) startReload(state, f);
}

/**
 * 前方 3m 以内の prop から素材を得る（振り・Fキーの共通処理。1102 #10）。
 * 成功したら true。ゼロビルドでは収穫は無効（素材が存在しないため）。
 */
function harvestNearestProp(state: GameState, f: FighterState): boolean {
  if (state.mode === "zeroBuild") return false;
  const fw = forwardOf(f.yaw);
  let best: Prop | null = null;
  let bestD = HARVEST_RANGE;
  for (const p of state.world.props) {
    // 壊れたプロップ（hp=0）は収穫できない。
    if (p.hp !== undefined && p.hp <= 0) continue;
    const dx = p.x - f.pos.x;
    const dz = p.z - f.pos.z;
    const d = Math.hypot(dx, dz);
    if (d > HARVEST_RANGE || d >= bestD) continue;
    if (dx * fw.x + dz * fw.z <= 0) continue;
    best = p;
    bestD = d;
  }
  if (!best) return false;
  const got = harvestFrom(best);
  if (!got) return false;
  f.materials[got.material] =
    (f.materials[got.material] ?? 0) + got.amount;
  // プロップのHP（1502項目10）：1ヒットで 50 減り、0 になると壊れて消える
  // （hp=0 のプロップは描画も消え、収穫対象から外れる）。これで1本の木から
  // 無限に掘り続けることはできなくなる（木150=3ヒットで30素材）。
  const curHp = best.hp ?? PROP_DEFAULT_HP[best.kind] ?? 0;
  best.hp = Math.max(0, curHp - PROP_HARVEST_DAMAGE);
  // 収穫音（1902 #7：ボットも距離減衰付きで排出。UI側で距離減衰・パンを付ける）。
  emitSound(state, "harvest", { ...f.pos });
  return true;
  return true;
}

/** つるはし収穫：Fキーで前方 3m 以内の prop から素材を得る（0.8 秒クールダウン）。 */
const harvestCooldown = new WeakMap<FighterState, number>();

function tryHarvest(state: GameState, f: FighterState): void {
  // ゼロビルド：つるはし収穫は無効（素材が存在しないため）。
  if (state.mode === "zeroBuild") return;
  if (!f.input.harvest) return;
  const until = harvestCooldown.get(f) ?? 0;
  if (state.time < until) return;
  if (!harvestNearestProp(state, f)) return;
  harvestCooldown.set(f, state.time + HARVEST_COOLDOWN);
  // F収穫でも振りモーションを見せる（1102 #10）。
  f.pickaxeSwingLeft = PICKAXE_SWING_TIME;
}

/** 回復アイテムの選択：体力優先、無ければシールド。 */
function pickHealKind(f: FighterState): HealKind | null {
  if (f.hp < 100) {
    if ((f.heals.medkit ?? 0) > 0) return "medkit";
    if ((f.heals.bandage ?? 0) > 0) return "bandage";
  }
  if (f.shield < 100) {
    if ((f.heals.shield ?? 0) > 0) return "shield";
    if ((f.heals.minis ?? 0) > 0) return "minis";
  }
  return null;
}

function stepHeal(state: GameState, f: FighterState, dt: number): void {
  if (f.input.useHeal && f.healingLeft <= 0) {
    const kind = pickHealKind(f);
    if (kind) startHeal(f, kind);
  }
  const healingKind = f.healingKind;
  updateHeal(f, dt);
  // 回復完了音（プレイヤーのみ。HP回復は heal、シールドは shield）。
  if (
    healingKind !== null &&
    f.healingKind === null &&
    f.healingLeft <= 0 &&
    f.alive &&
    f === state.player
  ) {
    const target = getHealDef(healingKind).target;
    emitSound(state, target === "hp" ? "heal" : "shield", { ...f.pos });
  }
}

/**
 * インタラクト開始（P6・Eキー長押しの汎用枠）。
 * 宝箱の開封は stepChestInteract がこの枠を使う（kind "chest"・duration 1.0秒）。
 * - 対象が 2.5m 以内にいるときだけ開始できる。遠い・既に実行中・
 *   死んでいる・グライダー中・duration <= 0 なら false を返す。
 * - 開始後は updateGame が毎ティック updateInteract を呼ぶ。
 *   E を押し続けると progress が 0→1 に進み、完了時に onComplete を
 *   一度だけ呼んで状態を消す。E を離す・移動する・攻撃する・
 *   ジャンプする・対象から離れるとキャンセルされる（完了しない）。
 */
export function startInteract(
  state: GameState,
  f: FighterState,
  kind: InteractKind,
  duration: number,
  targetPos: Vec3,
  onComplete: () => void,
  targetId: number | null = null,
): boolean {
  void state; // 将来：宝箱の開封済み管理などで使うための予約引数。
  if (!f.alive || f.gliding) return false;
  if (f.interact) return false;
  if (!(duration > 0)) return false;
  const dx = targetPos.x - f.pos.x;
  const dz = targetPos.z - f.pos.z;
  if (Math.hypot(dx, dz) > INTERACT_RANGE) return false;
  f.interact = {
    kind,
    duration,
    progress: 0,
    targetId,
    targetPos: { ...targetPos },
  };
  interactCallbacks.set(f, onComplete);
  return true;
}

/** インタラクトの取り消し（完了コールバックは呼ばない）。 */
export function cancelInteract(state: GameState, f: FighterState): void {
  void state;
  f.interact = null;
  interactCallbacks.delete(f);
}

/** インタラクトの進行・完了・キャンセル判定（updateGame から毎ティック呼ぶ）。 */
function updateInteract(state: GameState, f: FighterState, dt: number): void {
  const it = f.interact;
  if (!it) return;
  const input = f.input;
  const moved = Math.abs(input.moveX ?? 0) > 0.05 || Math.abs(input.moveZ ?? 0) > 0.05;
  const dx = it.targetPos.x - f.pos.x;
  const dz = it.targetPos.z - f.pos.z;
  const outOfRange =
    Math.hypot(dx, dz) > INTERACT_RANGE + INTERACT_RANGE_MARGIN;
  if (
    !f.alive ||
    f.gliding ||
    !input.interactHeld ||
    moved ||
    input.firing ||
    input.jump ||
    outOfRange
  ) {
    cancelInteract(state, f);
    return;
  }
  it.progress += dt / it.duration;
  // 浮動小数点の蓄積で 0.1秒×10回が 0.9999999… になることがあるため、
  // 完了判定には 1e-9 の許容を入れる（1.0秒の操作が10ティックで終わる）。
  if (it.progress >= 1 - 1e-9) {
    it.progress = 1;
    const cb = interactCallbacks.get(f);
    cancelInteract(state, f);
    if (cb) cb();
  }
}

/**
 * 宝箱の開封開始（宝箱班・設計書項目2。P6のインタラクト枠に接続）。
 * playing 中・地上のプレイヤーが未開封の宝箱の 2.5m 以内で Eキー
 * （input.interactHeld）を押している間だけ、kind "chest"・duration 1.0秒
 * で startInteract を呼ぶ。完了時に openChest が中身を出す。
 * 移動・攻撃・ジャンプ・E離し・範囲外でキャンセルされるのは
 * updateInteract 側（P6の仕様）。updateInteract の前に呼ぶこと
 * （開始したそのティックから進捗が進むようにする）。
 */
function stepChestInteract(state: GameState): void {
  if (state.phase !== "playing") return;
  const p = state.player;
  if (!p.alive || p.gliding || !p.grounded) return;
  if (p.interact) return;
  if (!p.input.interactHeld) return;
  const chest = nearestUnopenedChest(state, p, INTERACT_RANGE);
  if (!chest) return;
  startInteract(state, p, "chest", CHEST_OPEN_TIME, chest.pos, () => {
    openChest(state, chest, p);
  }, chest.id);
}

/**
 * ボットの宝箱即開封（宝箱班・設計書項目2。ボットは開封時間なし）。
 * 地上のボットが未開封の宝箱の 2.5m 以内に来たら、その場で開封する
 * （startInteract は呼ばない。ボットAIは fortniteBots.ts のため、
 *  宝箱へ寄り道する挙動自体は既存のルート拾得の延長で起きる）。
 * stepPickups の前に呼ぶ（開封したそのティックから中身を拾えるようにする）。
 */
function stepBotChests(state: GameState): void {
  if (state.phase !== "playing") return;
  for (const b of state.bots) {
    if (!b.alive || b.gliding || !b.grounded) continue;
    const chest = nearestUnopenedChest(state, b, INTERACT_RANGE + 0.5);
    if (chest) openChest(state, chest, b);
  }
}

/**
 * 建築エディット（P1・Gキー）。
 * G1回目：狙った自分の壁をエディット状態に入る（editing=true）。
 * G2回目：その壁の穴の開閉を適用してエディットを終える。
 * エディット中は撃てない（tryFire が弾く）・置けない（canPlacePiece が弾く）。
 * 対象の壁が壊れた・離れすぎた場合はエディットを解除する（穴は変わらない）。
 */
/**
 * ランチパッド（1102 #13・ジャンプパッド）。
 * 地面にいるファイターがパッドの中心 1.6m 以内にいたら初速 22m/s で
 * 跳ね上げる（約 9.7m。落下ダメージ開始 15m 未満のため着地で死なない）。
 * 前進ブーストは無い（移動は従来の WASD のまま）。ボットも同じく発動する。
 */
function stepLaunchPads(state: GameState): void {
  if (state.launchPads.length === 0) return;
  for (const f of allFighters(state)) {
    if (!f.alive || f.gliding || !f.grounded) continue;
    for (const pad of state.launchPads) {
      if (Math.hypot(f.pos.x - pad.x, f.pos.z - pad.z) > LAUNCHPAD_RADIUS) continue;
      if (Math.abs(f.pos.y - pad.y) > 2) continue;
      f.vy = LAUNCHPAD_VY;
      f.grounded = false;
      standSurface.delete(f);
      break;
    }
  }
}

function stepEdit(state: GameState, f: FighterState): void {
  // ゼロビルド：建築がないためエディットも無効。
  if (state.mode === "zeroBuild") return;
  if (f.editing) {
    const piece = state.pieces.find((p) => p.id === f.editingPieceId);
    if (!piece) {
      f.editing = false;
      f.editingPieceId = null;
      return;
    }
    const dx = piece.gx * 4 - f.pos.x;
    const dz = piece.gz * 4 - f.pos.z;
    if (Math.hypot(dx, dz) > EDIT_RANGE + 1) {
      f.editing = false;
      f.editingPieceId = null;
      return;
    }
    if (f.input.toggleEdit) {
      togglePieceEdit(piece);
      f.editing = false;
      f.editingPieceId = null;
    }
    return;
  }
  if (!f.input.toggleEdit) return;
  const target = findEditTarget(state, f);
  if (target) {
    f.editing = true;
    f.editingPieceId = target.id;
  }
}

/**
 * 建築エディットのリセット（1102 #14）。
 * エディット中に右クリックで呼ぶ。開けた穴があれば閉じて（edited=false）、
 * エディット状態を抜ける。エディット中でなければ false を返す。
 * 穴を開けていない状態でリセットしても、エディットは抜ける（本家の挙動）。
 */
export function resetEdit(state: GameState, f: FighterState): boolean {
  if (!f.editing) return false;
  const piece = state.pieces.find((p) => p.id === f.editingPieceId);
  if (piece) piece.edited = false;
  f.editing = false;
  f.editingPieceId = null;
  return true;
}

/**
 * クリエのピース削除（Deleteキー）。
 * 狙った自分のピース（前方 5m 以内・最も近いもの）を1個消す。
 * クリエ以外では何もしない。複数選択は作らない（設計書通り）。
 * 戻り値は削除したピース（無ければ null）。
 */
export function deleteAimedPiece(
  state: GameState,
  f: FighterState,
): BuildPiece | null {
  if (state.mode !== "creative" || !f.alive || f.gliding) return null;
  const target = creativeDeleteTarget(state, f);
  if (!target) return null;
  const index = state.pieces.findIndex((p) => p.id === target.id);
  if (index === -1) return null;
  const [removed] = state.pieces.splice(index, 1);
  // エディット中のピースを消したらエディットも解除する。
  if (f.editingPieceId === target.id) {
    f.editing = false;
    f.editingPieceId = null;
  }
  return removed;
}

/**
 * Eキーでの武器拾得（1502項目7）。プレイヤーが Eキーをタップした
 * フレームだけ、最も近い武器ルート（2.5m 以内）を拾う。宝箱の
 * インタラクト中は拾わない（E長押しとタップの競合を避ける）。
 * ボットは Eキーが無いため対象外（stepPickups の自動拾得で拾う）。
 */
function stepWeaponPickup(state: GameState): void {
  const p = state.player;
  if (!p.alive || p.gliding) return;
  if (!p.input.pickupWeapon) return;
  if (p.interact) return;
  const item = nearestWeaponLoot(state, p, PICKUP_RADIUS);
  if (!item) return;
  if (pickUp(state, p, item)) {
    emitSound(state, "pickup", { ...p.pos });
    state.loot = state.loot.filter((l) => l.id !== item.id);
  }
}

/** ルート拾得：半径 2.5m 以内を自動拾得する。
 * 武器は「自動拾得」設定がオンのときだけ自動で拾う（既定オフ・1502項目7）。
 * ボットは常に自動拾得する。弾薬・回復・素材の自動拾得は本家と同じ
 * 挙動のため設定に関係なく常時オン。 */
function stepPickups(state: GameState): void {
  if (state.loot.length === 0) return;
  const snapshot = [...state.loot];
  const taken = new Set<number>();
  for (const f of allFighters(state)) {
    if (!f.alive || f.gliding) continue;
    for (const item of snapshot) {
      if (taken.has(item.id)) continue;
      // プレイヤーの武器は自動拾得オフなら Eキー拾得に任せる。
      if (item.kind === "weapon" && f === state.player && !autoPickupWeapons) {
        continue;
      }
      const dx = item.pos.x - f.pos.x;
      const dz = item.pos.z - f.pos.z;
      if (dx * dx + dz * dz > PICKUP_RADIUS * PICKUP_RADIUS) continue;
      if (pickUp(state, f, item)) {
        taken.add(item.id);
        // 拾得音はプレイヤーの拾得だけ鳴らす（ボット99人分はノイズになる）。
        if (f === state.player) emitSound(state, "pickup", { ...f.pos });
      }
    }
  }
  if (taken.size > 0) {
    state.loot = state.loot.filter((l) => !taken.has(l.id));
  }
}

/**
 * 指定位置から最も近い武器ルート（maxDist m 以内。無ければ null）。
 * Eキー拾得（1502項目7）で使う。
 */
export function nearestWeaponLoot(
  state: GameState,
  f: FighterState,
  maxDist: number,
): LootItem | null {
  let best: LootItem | null = null;
  let bestD = maxDist;
  for (const item of state.loot) {
    if (item.kind !== "weapon") continue;
    const d = Math.hypot(item.pos.x - f.pos.x, item.pos.z - f.pos.z);
    if (d <= bestD) {
      bestD = d;
      best = item;
    }
  }
  return best;
}

/**
 * 現在の武器を地面に落とす（1502項目8。ドロップキー・インベントリ用）。
 * 現在のスロットが空なら何もしない。落とした武器はその場のルートになる。
 */
export function dropCurrentWeapon(state: GameState, f: FighterState): boolean {
  const inst = f.slots[f.currentSlot];
  if (!inst) return false;
  let rarity: Rarity = "common";
  try {
    rarity = getWeapon(inst.defId).rarity;
  } catch {
    rarity = "common";
  }
  state.loot.push({
    id: state.nextId++,
    kind: "weapon",
    weaponDefId: inst.defId,
    amount: 1,
    rarity,
    pos: { x: f.pos.x, y: f.pos.y + 0.5, z: f.pos.z },
    fromChest: false,
  });
  f.slots[f.currentSlot] = null;
  return true;
}

/**
 * 武器スロットの並べ替え（1502項目8。インベントリ用）。
 * from と to のスロットの中身を交換する。範囲外なら false。
 */
export function moveWeaponSlot(
  f: FighterState,
  from: number,
  to: number,
): boolean {
  if (from < 0 || from >= f.slots.length) return false;
  if (to < 0 || to >= f.slots.length) return false;
  if (from === to) return true;
  const tmp = f.slots[from];
  f.slots[from] = f.slots[to];
  f.slots[to] = tmp;
  return true;
}

function pickUp(state: GameState, f: FighterState, item: LootItem): boolean {
  switch (item.kind) {
    case "weapon": {
      if (!item.weaponDefId) return false;
      const inst = createWeaponInstance(item.weaponDefId);
      const empty = f.slots.findIndex((s) => s === null);
      if (empty !== -1) {
        f.slots[empty] = inst;
        return true;
      }
      // 満杯なら現在の武器と交換する。ただし本家の自動アップグレードと
      // 同じく「同じ武器種のより高いレア度」のときだけ（1502項目7）。
      // 灰色ピストルを踏んで装備中の武器と無条件に交換する事故を防ぐ。
      // それ以外は拾えない（ドロップキーで空きを作ってから拾う）。
      const cur = f.slots[f.currentSlot];
      if (cur) {
        let canSwap = false;
        try {
          const curDef = getWeapon(cur.defId);
          const newDef = getWeapon(item.weaponDefId);
          canSwap =
            curDef.kind === newDef.kind &&
            RARITY_RANK[newDef.rarity] > RARITY_RANK[curDef.rarity];
        } catch {
          canSwap = false;
        }
        if (!canSwap) return false;
      }
      if (cur) {
        let rarity: Rarity = "common";
        try {
          rarity = getWeapon(cur.defId).rarity;
        } catch {
          rarity = "common";
        }
        state.loot.push({
          id: state.nextId++,
          kind: "weapon",
          weaponDefId: cur.defId,
          amount: 1,
          rarity,
          pos: { x: f.pos.x, y: f.pos.y + 0.5, z: f.pos.z },
          fromChest: false,
        });
      }
      f.slots[f.currentSlot] = inst;
      return true;
    }
    case "ammo": {
      if (!item.ammoType) return false;
      f.ammo[item.ammoType] = (f.ammo[item.ammoType] ?? 0) + item.amount;
      return true;
    }
    case "heal": {
      if (!item.healKind) return false;
      const def = HEALS.find((h) => h.id === item.healKind);
      if (!def) return false;
      const cur = f.heals[item.healKind] ?? 0;
      f.heals[item.healKind] = Math.min(def.maxStack, cur + item.amount);
      return true;
    }
    case "material": {
      // LootItem に素材種別が無いため木材に加算する（作成時も木材扱い）。
      f.materials.wood = (f.materials.wood ?? 0) + item.amount;
      return true;
    }
  }
}

/**
 * ストームサージ（1702 Team A #7。本家は残り人数が多い間、与ダメージが
 * 基準未満のプレイヤーに5秒ごとに25ダメージ）。
 * xcordは全員BOTのソロ戦のため条件を適応：フェーズごとの残り人数の閾値は
 * getStormSurgeAliveThreshold、対象は与ダメージ50未満の全ファイター
 * （プレイヤー・ボットとも）。ダメージはHPに直接入る（シールド貫通）。
 */
function stepStormSurge(state: GameState, dt: number): void {
  const s = state.storm;
  if (s.phaseIndex <= 0) {
    s.surgeTimer = 0;
    return;
  }
  if (aliveCount(state) < getStormSurgeAliveThreshold(s.phaseIndex)) {
    s.surgeTimer = 0;
    return;
  }
  s.surgeTimer += dt;
  if (s.surgeTimer < STORM_SURGE_INTERVAL_SEC) return;
  s.surgeTimer -= STORM_SURGE_INTERVAL_SEC;
  for (const f of allFighters(state)) {
    if (!f.alive) continue;
    if ((f.damageDealt ?? 0) >= STORM_SURGE_DAMAGE_THRESHOLD) continue;
    f.hp -= STORM_SURGE_DAMAGE;
    f.lastDamagedAt = state.time;
    noteDamageZB(state, f);
    if (f.hp <= 0) {
      f.hp = 0;
      f.alive = false;
      handleDeath(state, f, null, "ストームサージ");
      if (state.phase === "ended") return;
    }
  }
}

/** ストーム：待機→縮小→次フェーズ。円外に毎秒ダメージ。 */
function stepStorm(state: GameState, dt: number): void {
  // ストームなしモード（P8・opts.storm=false）では進行もダメージも無い。
  if (!state.storm.enabled) return;
  const phases = getStormPhases();
  const s = state.storm;
  if (s.state === "done" || s.phaseIndex >= phases.length) {
    s.state = "done";
    applyStormDamage(state, phases[phases.length - 1].damagePct, dt);
    stepStormSurge(state, dt);
    return;
  }
  const ph = phases[s.phaseIndex];
  s.timer += dt;
  if (s.state === "waiting") {
    if (s.timer >= ph.waitTime) {
      s.state = "shrinking";
      s.timer = 0;
      // 縮小先は待機に入る時点で決まっている（setStormTarget）。
      // 縮小開始の警告音（プレイヤー位置で鳴らす＝常に聞こえる）。
      emitSound(state, "storm-warning", { ...state.player.pos });
    }
  } else if (s.state === "shrinking") {
    const remaining = Math.max(ph.shrinkTime - s.timer, 0.0001);
    const k = Math.min(dt / remaining, 1);
    s.center.x += (s.targetCenter.x - s.center.x) * k;
    s.center.z += (s.targetCenter.z - s.center.z) * k;
    s.radius += (s.targetRadius - s.radius) * k;
    if (s.timer >= ph.shrinkTime) {
      s.center = { ...s.targetCenter };
      s.radius = s.targetRadius;
      s.timer = 0;
      s.phaseIndex += 1;
      s.state = s.phaseIndex >= phases.length ? "done" : "waiting";
      // 次の待機に入る時点で次の縮小先を決める（ミニマップ・ボット用）。
      if (s.state === "waiting") setStormTarget(state, s.phaseIndex);
    }
  }
  applyStormDamage(state, ph.damagePct, dt);
  stepStormSurge(state, dt);
}

/**
 * ストームダメージ（1702 Team A #2・#5・#6）。
 * 本家通り最大HPに対する割合ダメージで、シールド・オーバーシールドは
 * 貫通してHPに直接入る（ゼロビルドのオーバーシールドも同じ）。
 * HP1落下生存とは別仕組みのため、そちら（落下ダメージ側）は残してある。
 * フェーズ0は damagePct=0 のためダメージなし。
 * ストームシックネス：円外に累計60秒以上いるとダメージ3倍。
 */
function applyStormDamage(state: GameState, damagePct: number, dt: number): void {
  if (dt <= 0) return;
  // 円外滞在時間の計測（ダメージ0のフェーズでも蓄積する）。
  for (const f of allFighters(state)) {
    if (!f.alive) continue;
    const dx = f.pos.x - state.storm.center.x;
    const dz = f.pos.z - state.storm.center.z;
    if (Math.hypot(dx, dz) > state.storm.radius) {
      f.stormOutsideTime = (f.stormOutsideTime ?? 0) + dt;
    }
  }
  if (damagePct <= 0) return;
  const baseDps = (damagePct * FIGHTER_MAX_HP) / 100;
  for (const f of allFighters(state)) {
    if (!f.alive) continue;
    const dx = f.pos.x - state.storm.center.x;
    const dz = f.pos.z - state.storm.center.z;
    if (Math.hypot(dx, dz) <= state.storm.radius) continue;
    // ストームシックネス：円外に累計60秒以上で3倍。
    const sick =
      (f.stormOutsideTime ?? 0) >= STORM_SICKNESS_THRESHOLD_SEC;
    const dmg = baseDps * (sick ? STORM_SICKNESS_MULT : 1) * dt;
    f.hp -= dmg;
    f.lastDamagedAt = state.time;
    noteDamageZB(state, f);
    if (f.hp <= 0) {
      f.hp = 0;
      f.alive = false;
      handleDeath(state, f, null, "ストーム");
      if (state.phase === "ended") return;
    }
  }
}

export function updateGame(state: GameState, dt: number): void {
  if (state.phase === "lobby" || state.phase === "ended") return;
  const step = clamp(dt, 0, 0.1);
  if (step <= 0) return;
  state.time += step;

  // 1v1：バリア＋カウントダウン中とリスポーン待ち中は全員動けない。
  // カウントダウンが明けたら fighting、リスポーン時間が来たら
  // ラウンドをリセットして次のカウントダウンに入る。
  if (state.mode === "duel" && state.duel) {
    const duel = state.duel;
    if (duel.phase === "countdown") {
      duel.countdownLeft -= step;
      if (duel.countdownLeft <= 0) {
        duel.countdownLeft = 0;
        duel.phase = "fighting";
      }
      state.stats.survivalTime = state.time;
      return;
    }
    if (duel.phase === "respawn") {
      duel.respawnLeft -= step;
      if (duel.respawnLeft <= 0) resetDuelRound(state);
      state.stats.survivalTime = state.time;
      return;
    }
  }

  // 姿勢・スタミナ・オーバーシールドのデフォルト正規化
  // （createBots のリテラルに無いフィールドをここで補う）。
  for (const f of allFighters(state)) ensureFighterState(f);

  // バス移動と自動降下（ボットは busT に応じてランダム降下）。
  stepBus(state, step);

  // グライダー降下。
  for (const f of allFighters(state)) {
    if (f.alive && f.gliding) stepGliding(state, f, step);
  }

  // 移動（歩行・ダッシュ・ジャンプ・重力）。
  for (const f of allFighters(state)) {
    if (f.alive && !f.gliding) stepMovement(state, f, step);
  }

  // ランチパッド（1102 #13。乗ると高く跳ぶ）。
  stepLaunchPads(state);

  // 1v1：アリーナの外に出られないよう、外周（±20m）で位置を止める。
  // 外周の壁の描画は未実装（当たり判定＝クランプのみ。報告書に明記）。
  if (state.mode === "duel") {
    const bound = DUEL_ARENA_HALF - DUEL_ARENA_MARGIN;
    for (const f of allFighters(state)) {
      f.pos.x = clamp(f.pos.x, -bound, bound);
      f.pos.z = clamp(f.pos.z, -bound, bound);
    }
  }

  // 宝箱の開封（Eキー長押し・P6枠。開封時間 1.0秒）。
  stepChestInteract(state);

  // インタラクト（Eキー長押し。移動・攻撃でキャンセルされる）。
  for (const f of allFighters(state)) {
    if (f.alive && !f.gliding) updateInteract(state, f, step);
  }

  // 建築エディット（Gキー。エディット中は撃てない・置けない）。
  for (const f of allFighters(state)) {
    if (f.alive && !f.gliding) stepEdit(state, f);
  }

  // クリエのピース削除（Deleteキー。狙ったピースを1個消す）。
  for (const f of allFighters(state)) {
    if (f.alive && !f.gliding && f.input.deletePiece) {
      deleteAimedPiece(state, f);
    }
  }

  // スナイパーの飛翔中の弾を進める（1502項目6）。
  stepProjectiles(state, step);

  // リロード完了・武器発射・武器ドロップ。
  for (const f of allFighters(state)) {
    if (!f.alive || f.gliding) continue;
    // つるはしの振りモーションの残り時間を減らす（1102 #10）。
    if ((f.pickaxeSwingLeft ?? 0) > 0) {
      f.pickaxeSwingLeft = Math.max(0, (f.pickaxeSwingLeft ?? 0) - step);
    }
    completeReloadIfDue(state, f);
    // ブルーム減衰（1502項目2）：撃っていないティックは減衰する。
    if (!f.input.firing) {
      bloomLevel.set(
        f,
        Math.max(0, (bloomLevel.get(f) ?? 0) - BLOOM_DECAY_PER_SEC * step),
      );
    }
    // ドロップキー（1502項目8）：現在の武器を地面に落とす。
    if (f.input.dropWeapon) dropCurrentWeapon(state, f);
    tryFire(state, f);
    if (isEnded(state)) break;
  }
  if (isEnded(state)) {
    state.stats.survivalTime = state.time;
    return;
  }

  // 建築。ターボ建築（2102 #1）：placeBuild が立ち続けていれば
  // TURBO_BUILD_INTERVAL（0.05秒）ごとに連続設置する。初回は即設置。
  for (const f of allFighters(state)) {
    if (!f.alive || f.gliding || !f.input.placeBuild) continue;
    // ゼロビルド：建築無効（ボットの設置入力もここで弾く）。
    if (state.mode === "zeroBuild") continue;
    // クリエ：ピース数上限 500／島（上限到達時は置けない。UI が表示する）。
    if (state.mode === "creative" && state.pieces.length >= CREATIVE_PIECE_LIMIT) continue;
    const lastAt = lastBuildAt.get(f);
    if (lastAt !== undefined && state.time - lastAt < TURBO_BUILD_INTERVAL) continue;
    const type = f.input.buildPiece ?? f.selectedPiece;
    if (canPlacePiece(state, f, type)) {
      const piece = placePiece(state, f, type);
      if (piece) {
        lastBuildAt.set(f, state.time);
        // 建築音（置いたピースの位置で鳴らす＝距離減衰あり）。
        emitSound(state, "build", {
          x: piece.gx * 4,
          y: f.pos.y + 2,
          z: piece.gz * 4,
        });
      }
    }
  }

  // つるはし収穫。
  for (const f of allFighters(state)) {
    if (f.alive && !f.gliding) tryHarvest(state, f);
  }

  // 回復。
  for (const f of allFighters(state)) {
    if (f.alive && !f.gliding) stepHeal(state, f, step);
  }

  // オーバーシールドの自動回復（ゼロビルド専用）。
  stepOvershield(state, step);

  // クリエ：素材を各9999に固定し直す（設置で 10 ずつ減る分を補う。
  // 上限 500 ピースでも 5000 しか減らないため、実質無限のまま）。
  if (state.mode === "creative") {
    const m = state.player.materials;
    m.wood = CREATIVE_MATERIALS;
    m.brick = CREATIVE_MATERIALS;
    m.metal = CREATIVE_MATERIALS;
  }

  // ボットの宝箱即開封（開封時間なし。設計値）。
  stepBotChests(state);

  // Eキーでの武器拾得（1502項目7。自動拾得オフのときの拾う手段）。
  stepWeaponPickup(state);

  // ルート拾得。
  stepPickups(state);

  // ストーム（バス出発＝試合開始から進む。1702 Team A #9）。
  // プレイヤーの着地を待たない。本家は試合開始からの固定スケジュール。
  if (state.phase === "bus" || state.phase === "playing") stepStorm(state, step);
  if (isEnded(state)) {
    state.stats.survivalTime = state.time;
    return;
  }

  // ボット更新（AI が次のフレーム用の input を書き込む）。
  updateBots(state, step);

  // 1v1：ライバル（ボット）は建築・エディットを使う。エディットは
  // fortniteBots.ts の AI には無いため、エンジン側でデュエル限定の
  // 判断を足す：スキル Lv7 以上で、自分の壁が前方 5m 以内にあれば
  // たまに Gキー相当のパルスを送る（入る→次ティックで穴を開ける）。
  // stepEdit は updateBots より先に走るため、ここで立てたパルスは
  // 次ティックの stepEdit が読む。編集中なら次ティックで穴を開ける。
  if (state.mode === "duel") {
    for (const bot of state.bots) {
      if (!bot.alive || bot.gliding) continue;
      if (bot.editing) {
        bot.input.toggleEdit = true;
        continue;
      }
      if (bot.skill < 0.7) continue;
      if (Math.random() >= step * 0.5) continue;
      if (findEditTarget(state, bot)) bot.input.toggleEdit = true;
    }
  }

  // 移動距離の加算（D班・クエスト用）：プレイヤー生存中かつ playing 中のみ。
  // バス移動・グライダー降下は phase が bus のため数えない。
  if (state.player.alive && state.phase === "playing") {
    const prev = prevPlayerPos.get(state);
    const cur = state.player.pos;
    if (prev) {
      const dx = cur.x - prev.x;
      const dy = cur.y - prev.y;
      const dz = cur.z - prev.z;
      state.stats.distanceTraveled += Math.hypot(dx, dy, dz);
    }
    prevPlayerPos.set(state, { x: cur.x, y: cur.y, z: cur.z });
  }

  state.stats.survivalTime = state.time;
  // ライブ順位：チームモードではチーム単位の順位（teamPlacement）を使う。
  // ソロは従来通り生存者数。プレイヤー死亡後の観戦中も味方が生存中なら
  // 順位を更新し続ける（playerTeamAlive はソロでは player.alive と同一）。
  if (playerTeamAlive(state)) {
    state.stats.placement =
      state.teamSize > 1 ? teamPlacement(state) : aliveCount(state);
  }

  // 勝利判定：残り 1 人になったら終了。
  // クリエは1人きりの自由建築のため勝敗なし（1人のまま終わらないようにする）。
  // 1v1 は先取で決着するため BR の残り1人判定は使わない（撃破直後の
  // リスポーン待ちに phase が ended になるのを防ぐ）。
  // チームモードでは「敵の生存者が0人かつプレイヤーチームに生存者あり」
  // （＝生存チームがプレイヤーのチームだけ）でチーム勝利。
  // winnerId は player.id（結果画面の won 判定が player.id との比較のため）。
  // ソロの分岐は従来と完全に同一。
  if (state.mode !== "creative" && state.mode !== "duel" && state.phase === "playing") {
    if (state.teamSize > 1) {
      if (playerTeamAlive(state) && aliveTeamCount(state) === 1) {
        state.winnerId = state.player.id;
        state.phase = "ended";
        state.stats.placement = 1;
        saveMatchResult(true, state.stats.kills, 1);
      }
    } else if (aliveCount(state) === 1) {
      const winner = allFighters(state).find((f) => f.alive);
      if (winner) {
        state.winnerId = winner.id;
        state.phase = "ended";
        const won = winner === state.player;
        state.stats.placement = won ? 1 : aliveCount(state) + 1;
        saveMatchResult(won, state.stats.kills, state.stats.placement);
      }
    }
  }
}
