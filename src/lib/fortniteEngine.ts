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
/** 裏技 F2（Team C）：隠し宝箱の座標・中身。 */
import {
  SECRET_CHEST_MATERIAL_AMOUNT,
  SECRET_CHEST_X,
  SECRET_CHEST_Z,
} from "./fortniteSecrets";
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
  healUseSoundForKind,
  isScopedWeapon,
  startHeal,
  updateHeal,
} from "./fortniteCombat";
import {
  autoSwitchMaterialIfNeeded,
  canPlacePiece,
  clearEditTiles,
  damagePiece,
  editRangeForDirection,
  findEditTarget,
  harvestFrom,
  pieceEditTiles,
  placePiece,
  stepPieceHpRamp,
  tileIndexAtPiece,
  tileIndexAtRay,
  toggleEditTile,
  togglePieceEdit,
} from "./fortniteBuild";
import { createBots, updateBots } from "./fortniteBots";
/**
 * 移動系の設定（1702 #9 Force Jog・Custom Diagonal Movement）。
 * エンジンは設定値をモジュール状態で持つ（setAutoPickupWeapons と同じ
 * 方式）。FortniteGame.tsx は編集禁止のため、保存済み設定は初回に
 * loadFortniteSettings() から遅延読込し、設定画面での変更は
 * FortniteSettings.tsx が setFortniteMovementSettings() で即反映する。
 * fortniteSettings.ts はエンジンを import しないため循環 import は無い。
 */
import {
  applyDiagonalAngle,
  loadFortniteSettings,
} from "./fortniteSettings";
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
  BUILDING_WALL_BODY_RADIUS,
  BUILDING_WALL_THICKNESS,
  isTeammate,
  mulberry32,
  nearestDownedTeammate,
  nearestReadyRebootVan,
  playerTeamAlive,
  teamPlacement,
  type AmmoType,
  type BuildMaterial,
  type BuildPiece,
  type Building,
  type BuildingPart,
  type Chest,
  type Container,
  type ContainerKind,
  type Llama,
  type CreateGameOptions,
  type DoorState,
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
  type RebootCard,
  type RebootVan,
  type SavedStats,
  type SoundEvent,
  type SoundName,
  type StormPhase,
  type SupplyDrop,
  type Vehicle,
  type TeamSize,
  type Vec3,
  type VictoryCrownDrop,
  type WeaponDef,
  type World,
  type WeaponInst,
  type WeaponKind,
} from "./fortniteTypes";
/**
 * ビクトリークラウン（2102 #1）。fortniteCrown.ts はエンジンを import
 * しないため循環 import は無い。
 */
import {
  CROWN_EXPIRE_SECONDS,
  CROWN_PICKUP_RADIUS,
  loadCrownState,
  recordCrownMatchEnd,
} from "./fortniteCrown";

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
/** 歩行速度（m/s）。Fortnite Wiki「Movement」状態表：Running 5.48m/s。
 * A-2（2026-11-26 Team A）：旧 6 → 5.48 に合わせた。 */
const WALK_SPEED = 5.48;
/** ダッシュ速度（m/s）。0102採用値 7.39 を採用（A-2）。
 * Wiki 表の 6.47 との食い違いは未解決（どちらが瞬間最高速か不明）。
 * 比は 7.39/5.48 ≒ 1.35 で旧 8/6 ≒ 1.33 とほぼ同じ。 */
const SPRINT_SPEED = 7.39;
/**
 * 水平移動の加速・減速の時定数（秒。A-1・2026-11-26 Team A）。
 * 指数関数的な接近（1 - exp(-dt/τ)）で、τ=0.05 なら約 0.15 秒で
 * 最高速の約 95% に、τ=0.07 なら約 0.2 秒で停止の約 95% に届く。
 * 数値に出典はなく体感値。プローブで時定数を測れるよう定数は export する。
 */
export const MOVE_ACCEL_TAU = 0.05;
export const MOVE_DECEL_TAU = 0.07;
/** 空中制御の加速倍率（A-3。出典なし・設計値。地上の 0.6 倍の加速）。 */
export const AIR_CONTROL_MULT = 0.6;
/** 空中での最高速度倍率（A-3。出典なし・設計値。地上の 0.85 倍）。 */
export const AIR_MAX_SPEED_MULT = 0.85;
/** 後退の速度倍率（A-4。出典なし・設計値。前進の 0.85 倍）。 */
export const BACKWARD_MOVE_MULT = 0.85;
/** 横移動（ストレイフ）の速度倍率（A-4。出典なし・設計値。前進の 0.9 倍）。 */
export const STRAFE_MOVE_MULT = 0.9;
/**
 * 目標の水平速度ベクトルへ指数関数的に近づける純粋関数（A-1）。
 * cur/target はワールド x/z（m/s）。τ が時定数（秒）。
 * プローブから直接呼べる。stepMovement も同じ関数を使う。
 */
export function approachHorizontalVelocity(
  cur: { x: number; z: number },
  target: { x: number; z: number },
  dt: number,
  tau: number,
): { x: number; z: number } {
  if (!(dt > 0)) return { x: cur.x, z: cur.z };
  const t = Math.max(0.0001, tau);
  const k = 1 - Math.exp(-dt / t);
  return { x: cur.x + (target.x - cur.x) * k, z: cur.z + (target.z - cur.z) * k };
}

/**
 * ホイール／パッドの武器切替で次に止まるスロット（A-11・2026-11-26 Team A）。
 * 空スロットを飛ばす。つるはしスロット（5）は常に有効。武器が1つも
 * 無ければつるはし（5）のまま。FortniteGame.tsx も同じ関数を使う。
 * プローブからも直接呼べる。
 */
export function nextNonEmptyWeaponSlot(
  currentSlot: number,
  slots: (unknown | null)[],
  dir: 1 | -1,
): number {
  for (let step = 1; step <= 6; step++) {
    const next = (((currentSlot + dir * step) % 6) + 6) % 6;
    if (next === 5 || slots[next] != null) return next;
  }
  return 5;
}
/** 照準中の移動速度倍率（×0.55）。 */
const AIM_MOVE_MULT = 0.55;
/**
 * 発射中・リロード中の歩行速度倍率（0702 #4・2026-11-27 Team B。出典なし・仮定値）。
 * 本家は Running の Fire / Reload 欄ともに「✓ (Slow Down)」
 * （Fortnite Wiki「Movement」状態表）。減速量の数値出典は見つかって
 * いないため仮定値：0.75。既存の倍率体系との整合で決めた
 * （ADS 0.55 < 回復 0.6 < 発射・リロード 0.75 ≒ しゃがみ 0.76）。
 * 照準より弱く、しゃがみと同程度の減速で、撃ちながらの移動は
 * 5.48 → 4.11 m/s になる。発射とリロードで同じ値を使う。
 */
export const FIRE_RELOAD_MOVE_MULT = 0.75;
/**
 * しゃがみ中の移動速度倍率（×0.76 → 歩行 6m/s のとき 4.56m/s。
 * Fortnite Wiki「Movement」状態表：Running 5.48m/s に対し
 * Crouch Running 4.18m/s、比 4.18/5.48 = 0.763。1702 #3 で 0.5 → 0.76）。
 * エンジンの歩行は 6m/s（Wiki の 5.48 ではない）ため、絶対値は
 * 4.56m/s で Wiki の 4.18m/s とは一致しない。比だけ本家に合わせた。
 */
const CROUCH_MOVE_MULT = 0.76;
/**
 * ジョグ速度（m/s。1702 #9 Force Jog）。
 * Fortnite Wiki「Movement」状態表：Jogging (Slow) 2 m/s、
 * Crouch Jogging (Slow) 2 m/s。Force Jog オン時の移動速度の上限。
 */
const JOG_SPEED = 2;
/** ダウン（DBNO）中の這い移動の速度倍率（×0.4 → 2.4m/s。2026-11-26 A班）。 */
const DOWNED_CRAWL_MULT = 0.4;
/**
 * ダウン中の転がりの速度（m/s。A-3・2026-11-27 Team A）。
 * 這い（2.4m/s）の約2.7倍、ダッシュ（7.39m/s）よりやや遅い
 * バースト移動。転がり時間は fortniteBots.ts の
 * DOWNED_ROLL_DURATION_SEC（0.7秒）で決まる。
 */
const DOWNED_ROLL_SPEED = 6.5;
/** スタミナ上限。 */
const STAMINA_MAX = 100;
/** ダッシュ中のスタミナ消費（/秒）。100 → 約6.7秒で枯渇
 * （1702 #6。Wiki「Movement」Stamina 脚注の約6.67秒に合わせ 20→15）。 */
const STAMINA_DRAIN_PER_SEC = 15;
/** ジャンプ1回あたりのスタミナ消費（1702 #6。出典なし・仮置き：
 * ダッシュ約0.33秒分＝5。本家の数値出典がないため控えめな小さい値）。 */
const JUMP_STAMINA_COST = 5;
/** 非ダッシュ時のスタミナ回復（/秒）。0 → 約6.7秒で全快。 */
const STAMINA_REGEN_PER_SEC = 15;
/** スライド中の減速（m/s^2）。8m/s → 3m/s まで約2秒・約11m滑る。 */
const SLIDE_DECAY_PER_SEC = 2.5;
/**
 * スライドの斜面効果（0702 #3・2026-11-27 Team B。出典なし・仮定値）。
 * 本家は「下りで速く長く、上りで遅い」（Fortnite Wiki「Movement」Sliding 節）。
 * 減速倍率 = clamp(1 + SLIDE_SLOPE_GAIN × 勾配, MIN, MAX)。
 * 勾配はスライド方向の地形勾配（上りが正。heightAt を進行方向の
 * 前後 SLIDE_SLOPE_SAMPLE_DIST m でサンプリング）。
 * 典型的な地形勾配は |0.1〜0.3| 程度のため、GAIN 3.0 なら倍率は
 * 下り 0.25〜0.7・上り 1.3〜1.9 程度になる。平地（勾配 0）では倍率 1
 * で現行値と同一。加速は加えず減速の緩急だけとする。
 */
export const SLIDE_SLOPE_SAMPLE_DIST = 4;
export const SLIDE_SLOPE_GAIN = 3.0;
export const SLIDE_DECAY_FACTOR_MIN = 0.25;
export const SLIDE_DECAY_FACTOR_MAX = 2.5;
/**
 * スライド方向の地形勾配から減速倍率を求める（0702 #3）。
 * dirX / dirZ はスライドの進行方向（単位ベクトル・水平）。
 * 下り（勾配が負）で 1 未満、上りで 1 超を返す。
 */
function slideSlopeDecayFactor(
  state: GameState,
  f: FighterState,
  dirX: number,
  dirZ: number,
): number {
  const d = SLIDE_SLOPE_SAMPLE_DIST;
  const hAhead = state.world.heightAt(
    f.pos.x + dirX * d,
    f.pos.z + dirZ * d,
  );
  const hBehind = state.world.heightAt(
    f.pos.x - dirX * d,
    f.pos.z - dirZ * d,
  );
  const slope = (hAhead - hBehind) / (2 * d);
  return clamp(
    1 + SLIDE_SLOPE_GAIN * slope,
    SLIDE_DECAY_FACTOR_MIN,
    SLIDE_DECAY_FACTOR_MAX,
  );
}
/** スライド終了速度（= しゃがみ速度）。ここまで落ちたらしゃがみへ移行。 */
const SLIDE_END_SPEED = WALK_SPEED * CROUCH_MOVE_MULT;
/** スライドの体当たり（キック）の接触範囲（m。1702 #4。出典なし・仮置き）。 */
const SLIDE_KICK_RANGE = 1.2;
/** スライドのキックのノックバック初速（m/s。1702 #4。出典なし・仮置き）。 */
const SLIDE_KICK_SPEED = 6;
/** ノックバック速度の減衰の時定数（秒。1702 #4。出典なし・仮置き。
 * 初速6m/s・時定数0.25秒で押し出し距離は約1.5m）。 */
const KNOCKBACK_DECAY_TAU = 0.25;
/** 同じ標的へのスライド・キックの再発動までの間隔（秒。1702 #4。出典なし・仮置き）。 */
const SLIDE_KICK_COOLDOWN = 0.8;
/** スライドの体当たりで物（プロップ）に与えるダメージ（1702 #4。
 * 本家は「a small amount of damage」。出典なし・仮置き：収穫1ヒット50の1/5）。 */
const SLIDE_PROP_DAMAGE = 10;
/** 同じプロップへのスライド体当たりの再発動までの間隔（秒。1702 #4。出典なし・仮置き）。 */
const SLIDE_PROP_HIT_COOLDOWN = 0.5;
/** ダッシュのドア体当たりの届く範囲（m。1702 #5。出典なし・仮置き。
 * ドアの遮断スラブ（0.4m）の外側からでも体当たりできるよう 1.0m）。 */
const DASH_DOOR_BASH_RANGE = 1.0;
/** スライドのドア体当たりの届く範囲（m。1702 #4。出典なし・仮置き）。 */
const SLIDE_DOOR_BASH_RANGE = 1.2;
/** 連続ジャンプの連鎖とみなす着地〜次ジャンプの間隔（秒。1702 #7。出典なし・仮置き）。 */
const BUNNY_CHAIN_WINDOW = 0.5;
/** 連続ジャンプの連鎖が途切れたとみなす地上での無ジャンプ時間（秒。1702 #7。出典なし・仮置き）。 */
const BUNNY_RESET_AFTER = 0.8;
/** 連続ジャンプ1回ごとの前進速度の減衰（1702 #7。出典なし・仮置き。1回目は減衰なし）。 */
const BUNNY_DECAY_PER_JUMP = 0.12;
/** 連続ジャンプによる前進速度の下限倍率（1702 #7。出典なし・仮置き）。 */
const BUNNY_MIN_MULT = 0.4;
/** 落下ダメージ開始距離（m）。約15m（3〜4階）から。 */
const FALL_DAMAGE_START_DIST = 15;
/** 落下ダメージの最小値（15mちょうどで 10HP）。 */
const FALL_DAMAGE_MIN = 10;
/** 致命傷になる落下距離（m）。約24mで 100 ダメージ。C-2・2026-11-27 Team C：
 * 現行 Wiki は約30mと言うが、2018年実測（19.2mで49・23mで98）と
 * 食い違う。xcord のリブート仕様全体が v8.30（Chapter 1期）準拠のため
 * クラシック値（傾き約10/m・致命傷約24m）を採用する。現行 Wiki との
 * 食い違いは未解決として記録する。 */
const FALL_LETHAL_DIST = 24;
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

/**
 * Chapter 6 移動アクション（1702 #8・2026-11-26 Team C）。
 * 出典：Fortnite Wiki「Movement」（状態一覧に Wall Kick・Wall Scramble・
 * Ledge Jump・Roll Landing あり）＋ Update v33.00（4アクションの導入と
 * 発動条件の説明）＋ Dot Esports「How to roll in Fortnite」
 * （ロールでスタミナ約1/6回復・スクランブルの高さ約1m）。
 * 4つとも本家 v33.00（Chapter 6 Season 1）で追加された移動アクション。
 * 数値に出典がないものはすべて仮置き（各定数に明記。報告書にも明記）。
 * 実装は fortniteEngine.ts 側のみ（FortniteGame.tsx は編集禁止のため、
 * jump のレベル入力はエンジン側でエッジ検出して吸収する）。
 * ボットへの適用は不要（プレイヤーのみ）。
 */
/** ウォールキック：空中1連あたりの上限（本家は最大3回。Wiki「Movement」）。 */
export const WALL_KICK_MAX_COUNT = 3;
/** ウォールキック：壁と判定する最大距離（m。仮置き）。 */
const WALL_KICK_REACH = 0.8;
/** ウォールキック：壁への接近角の下限（40°。調査ファイルの記述による）。
 * 進行方向と壁面のなす角がこれ未満だと蹴れない。sin(40°) ≒ 0.643 で判定する。 */
const WALL_KICK_MIN_APPROACH = 0.643;
/** ウォールキック：壁から離れる初速（m/s。仮置き）。回数で減衰する。 */
const WALL_KICK_PUSH_SPEED = 6.5;
/** ウォールキック：押し出しの持続（秒。仮置き）。 */
const WALL_KICK_PUSH_DURATION = 0.45;
/** ウォールキック：2回目以降の初速倍率の減衰（1回目 1.0・2回目 0.85・
 * 3回目 0.70。「回数を重ねるほど弱くなる」。減衰幅は仮置き）。 */
const WALL_KICK_DECAY_PER_KICK = 0.15;
/** ウォールスクランブル：駆け上がり速度（m/s。仮置き）。 */
const WALL_SCRAMBLE_CLIMB_SPEED = 3.5;
/** ウォールスクランブル：駆け上がれる高さの上限（約1m。Dot Esports による）。 */
const WALL_SCRAMBLE_MAX_RISE = 1.0;
/** ウォールスクランブル：最長持続（秒。仮置き）。 */
const WALL_SCRAMBLE_MAX_TIME = 0.6;
/** ウォールスクランブル：壁と判定する最大距離（m。仮置き）。 */
const WALL_SCRAMBLE_REACH = 0.8;
/** ウォールスクランブル：正面の壁とみなす角度（向いている方向と壁面法線の
 * なす角が45°以内。cos(45°) ≒ 0.707。仮置き）。 */
const WALL_SCRAMBLE_MIN_FACE_ON = 0.707;
/** レッジジャンプ：通常ジャンプ初速への倍率（仮置き。1.35倍で約2.9m跳ぶ）。 */
export const LEDGE_JUMP_VY_MULT = 1.35;
/** レッジジャンプ：前方への押し出し初速（m/s。仮置き）。 */
const LEDGE_JUMP_PUSH_SPEED = 4;
/** レッジジャンプ：押し出しの持続（秒。仮置き）。 */
const LEDGE_JUMP_PUSH_DURATION = 0.5;
/** レッジジャンプ：段差と判定する前方距離（m。仮置き）。 */
const LEDGE_JUMP_LOOKAHEAD = 1.2;
/** レッジジャンプ：段差と判定する落差（m。仮置き）。 */
const LEDGE_JUMP_MIN_DROP = 0.8;
/** ロールランディング：発動に必要な落下距離（m。仮置き。「高い所から」の下限）。 */
const ROLL_LANDING_MIN_FALL = 3;
/** ロールランディング：着地直前のジャンプキー受付窓（秒。仮置き）。 */
const ROLL_LANDING_JUMP_WINDOW = 0.25;
/** ロールランディング：回復するスタミナ（上限の約1/6。Dot Esports による）。 */
export const ROLL_LANDING_STAMINA_RESTORE = STAMINA_MAX / 6;
/** ロールランディング：前転中のジャンプ抑止・状態表示の持続（秒。仮置き）。 */
const ROLL_LANDING_DURATION = 0.6;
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

/**
 * 素材切れの自動切替（0702 #7。本家の「Auto Material Change」）。
 * 既定オン（本家の推奨と同じ）。FortniteGame.tsx が設定画面
 * （fortniteSettings.ts の autoMaterialChange）の値で
 * setAutoMaterialChange を呼ぶ。オフのときは素材切れで建築が止まる
 * （修正前の挙動と同じ）。ボットにも同じ規則を適用する。
 */
let autoMaterialChange = true;
export function setAutoMaterialChange(v: boolean): void {
  autoMaterialChange = v;
}

/**
 * エディットの自動確定（0702 #4b。本家の「Auto Confirm Edits」。
 * v24.30 で「Confirm Edit on Release」に置き換わった後継設定）。
 * 既定オフ。オンにすると、エディット中にクロスヘアで狙ったタイルが
 * 変わった瞬間にそのタイルの開閉を適用してエディットを抜ける
 * （左クリック確定が不要になる）。FortniteGame.tsx が設定画面の値で
 * setAutoConfirmEdits を呼ぶ。
 */
let autoConfirmEdits = false;
export function setAutoConfirmEdits(v: boolean): void {
  autoConfirmEdits = v;
}

/**
 * 離したら確定（0702 #4b。本家の「Confirm Edit on Release」）。
 * 既定オフ。オンにすると、エディット中の左クリックは押したときではなく
 * 離したときに確定する（押している間はタイルの狙いだけが変わる）。
 * オフのときは押した瞬間に確定する（項目4 (a) の左クリック確定）。
 * どちらもオフなら Gキー2回押しの従来の確定が残る。
 * autoConfirmEdits と両方オンのときは autoConfirmEdits を優先する。
 * FortniteGame.tsx が設定画面の値で setConfirmEditOnRelease を呼ぶ。
 */
let confirmEditOnRelease = false;
export function setConfirmEditOnRelease(v: boolean): void {
  confirmEditOnRelease = v;
}

/**
 * ドアの自動開放（0702 #8。本家の「Open doors automatically」）。
 * 既定オン（本家の推奨設定と同じ）。オンにすると、閉じたドアに
 * 近づいただけでドアが自動で開く。オフのときは Eキーでの開閉だけになる。
 * ボットは詰まり防止のため設定に関わらず自動で開ける。
 * FortniteGame.tsx が設定画面の値で setOpenDoorsAutomatically を呼ぶ。
 */
let openDoorsAutomatically = true;
export function setOpenDoorsAutomatically(v: boolean): void {
  openDoorsAutomatically = v;
}

/**
 * 移動系の設定（1702 #9。本家の「Force Jog」「Custom Diagonal Movement」）。
 * 既定は保存済み設定が無ければ forceJog=false・diagonalAngleDeg=45。
 * - 初回は loadFortniteSettings() から遅延読込する（FortniteGame.tsx は
 *   編集禁止のため、起動時の反映をエンジン側で行う。localStorage が無い
 *   環境（Node プローブ等）では既定値が返る）。
 * - 設定画面での変更は FortniteSettings.tsx が
 *   setFortniteMovementSettings() で即反映する（保存だけではキャッシュが
 *   古いままになるため）。
 * - どちらもプレイヤー（state.player）だけに適用し、ボットには適用しない。
 *   ボットの移動は AI が決めるため、プレイヤーの設定で歪めない。
 */
interface FortniteMovementSettings {
  forceJog: boolean;
  diagonalAngleDeg: number;
  /** ダッシュでリロードをキャンセルするか（A-12。本家の「Sprint Cancels Reloading」。既定オフ）。 */
  sprintCancelsReloading: boolean;
}
let movementSettingsCache: FortniteMovementSettings | null = null;
function movementSettings(): FortniteMovementSettings {
  if (movementSettingsCache == null) {
    try {
      const s = loadFortniteSettings();
      movementSettingsCache = {
        forceJog: s.forceJog,
        diagonalAngleDeg: s.diagonalAngleDeg,
        sprintCancelsReloading: s.sprintCancelsReloading === true,
      };
    } catch {
      movementSettingsCache = { forceJog: false, diagonalAngleDeg: 45, sprintCancelsReloading: false };
    }
  }
  return movementSettingsCache;
}
export function setFortniteMovementSettings(
  forceJog: boolean,
  diagonalAngleDeg: number,
  sprintCancelsReloading = false,
): void {
  movementSettingsCache = { forceJog, diagonalAngleDeg, sprintCancelsReloading };
}
/** プローブ用：遅延読込キャッシュを捨て、次回に保存済み設定を読み直す。 */
export function resetFortniteMovementSettingsCache(): void {
  movementSettingsCache = null;
}

/**
 * ドアの寸法・判定距離（0702 #8）。
 * DOOR_HEIGHT = ドアの高さ 2.4m（建物の1階 3.2m より低い）。
 * DOOR_AUTO_OPEN_DIST = 自動開放が働く距離 2.0m。
 * DOOR_BLOCK_THICKNESS = 閉じたドアの当たり判定の厚み 0.4m。
 */
export const DOOR_HEIGHT = 2.4;
export const DOOR_WIDTH_DEFAULT = 1.6;
export const DOOR_AUTO_OPEN_DIST = 2.0;
const DOOR_BLOCK_THICKNESS = 0.4;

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
/**
 * ダウン（DBNO）・蘇生・リブートの定数（2026-11-26 A班・乖離#1）。
 * 本家仕様（Fortnite Wiki「Health」・instafortnite）：
 * 蘇生 10秒・蘇生後HP 30・気力 50秒（100HPを2/秒で削る）・
 * カード消滅 90秒・バンチャンネル BR15秒／ゼロビルド10秒（S-3）・
 * バンクールダウン 120秒・
 * 這い速度は通常の40%。ダウン直後は数秒の無敵あり。
 * （2026-11-26 0302調査で訂正：気力は60秒ではなく50秒。
 * 0102調査#1の「1分」は出典の誤りだった。）
 * カード消滅・バンクールダウンは 2026-11-27 Team C（C-4・C-5）で
 * 60秒からクラシック値（v8.30：90秒／120秒）に変更。現行は
 * 270秒／約60秒だが、xcord のリブート仕様全体が v8.30準拠のため
 * クラシックを採用する。
 */
export const REVIVE_TIME = 10;
export const REVIVE_HP = 30;
export const BLEEDOUT_SECONDS = 50;
export const REBOOT_CARD_EXPIRE_SECONDS = 90;
export const REBOOT_CHANNEL_TIME = 10;
 /**
  * 建築ありBRのリブート時間（S-3・2026-11-27 Team B）。
  * Wiki「Rebooting」：「15 seconds to reach 100%, or 10 seconds in
  * Zero Build」。REBOOT_CHANNEL_TIME（=10）はゼロビルド値として残し、
  * br はこちら（15秒）を使う。rebootChannelTime(state.mode) 経由で使うこと。
  */
export const REBOOT_CHANNEL_TIME_BR = 15;
/** ゼロビルドのリブート時間（S-3。Wiki「Rebooting」：10秒）。 */
export const REBOOT_CHANNEL_TIME_ZERO_BUILD = 10;
/**
 * モード別のリブート時間（秒。S-3）。br → 15秒、zeroBuild → 10秒、
 * creative / duel はバン自体が無いため 10秒を返す（未使用）。
 */
export function rebootChannelTime(mode: GameMode): number {
  return mode === "br" ? REBOOT_CHANNEL_TIME_BR : REBOOT_CHANNEL_TIME_ZERO_BUILD;
}
/**
 * ストーム死のキルクレジット有効時間窓（秒。S-1）。
 * 出典未確認のため 10秒を採用した仮定値（報告書に明記）。
 * 直近の攻撃からこの秒数以内にストーム／サージで死んだ場合だけ、
 * その攻撃者にキルクレジットを付ける。
 */
export const STORM_KILL_CREDIT_WINDOW_SEC = 10;
/**
 * リブート温存進捗の減衰：100% → 0% にかかる秒数（S-4）。
 * 出典未確認のため 20秒を採用した仮定値（報告書に明記）。
 * Wiki「Rebooting」は「slowly drain」としか書いていない。
 */
export const REBOOT_PROGRESS_DECAY_SECONDS = 20;
export const REBOOT_VAN_COOLDOWN = 120;
/**
 * リブートバンのホーンが聞こえる最大距離（m。0502 #10）。
 * 本家は大音量で遠くまで聞こえるため、通常の 120m ではなく 300m にする。
 */
export const REBOOT_HORN_MAX_DIST = 300;
/**
 * 補給物資の出現ビープ音が聞こえる最大距離（m。B-1・2026-11-27 Team B）。
 * リブートホーンと同じ 300m にする（物資の接近を遠くから知らせるため）。
 */
export const SUPPLY_DROP_BEEP_MAX_DIST = 300;
/** 補給物資の落下中の風切り音の排出間隔（秒。B-1。0.4秒ごとに位置付きで出す）。 */
export const SUPPLY_DROP_FALL_SOUND_INTERVAL = 0.4;
export const CRAWL_SPEED_MULT = 0.4;
/** ダウン直後の無敵（秒。Wiki「Health」：「Knocked players gain temporary invulnerability for a few seconds after being knocked」。正確な秒数は非公開のため 3秒を採用。2026-11-26 0302調査の追加指示）。 */
export const DOWNED_INVULN_SECONDS = 3;
/** リブートバンの台数（POI付近に配置。POIが少なければその数だけ）。 */
const REBOOT_VAN_COUNT = 3;
/** リブートバンの POI 中心からのオフセット（m。建物と重ならないようずらす）。 */
const REBOOT_VAN_OFFSET_X = 12;
/** リブートカードの自動拾得半径（m。武器拾得の PICKUP_RADIUS と同じ 2.5）。 */
const REBOOT_CARD_PICKUP_RADIUS = 2.5;
/** 宝箱スポットの出現率（本家 v28.00 の値 40%。マップ #22・2026-11-26 Team B）。
 * 注：xcord のモデルが Chapter 1〜4寄りなら50%が正しい。現行（v28.00以降）
 * に合わせるため 0.4 にする。 */
export const CHEST_SPAWN_RATE = 0.4;
/** 標準宝箱がレア宝箱（青）に置き換わる率（設計値 10%。公式数値なし）。 */
export const CHEST_RARE_RATE = 0.1;
/** 宝箱の開封時間（秒。Eキー長押し。マップ #23・本家は0.5秒未満）。 */
export const CHEST_OPEN_TIME = 0.5;
/** 宝箱のHP（マップ #21・本家500。v3.3で200→500に引き上げ）。 */
export const CHEST_HP = 500;
/** 弾薬箱のHP（マップ #14・本家250。v3.3で120→250に引き上げ）。 */
export const AMMO_BOX_HP = 250;
/** その他コンテナのHP（マップ #29・設計値。金庫500・レジ250・野菜150・釣りバレル150）。 */
export const CONTAINER_HP: Record<string, number> = {
  ammoBox: 250,
  safe: 500,
  cashRegister: 250,
  produceBox: 150,
  fishingBarrel: 150,
};
/** 木のHP（マップ #26・設計値。小さい木150・大きい木300。境界 scale 1.1）。 */
export const TREE_HP_SMALL = 150;
export const TREE_HP_LARGE = 300;
/** ブッシュのHP（マップ #25・設計値50。1ヒットで壊れる）。 */
export const BUSH_HP = 50;
/** スカイダイビングの最大降下速度（m/s。エモート #1・本家 Wiki「Movement」Skydiving節）。 */
export const SKYDIVE_MAX_FALL_SPEED = 12.75;
/** スカイダイビング中の前進速度（m/s。設計値。グライダー前進8より遅い）。 */
export const SKYDIVE_FORWARD_SPEED = 4;
/** グライダーの自動展開の高さ（m。エモート #1・本家は地面の約100m上）。 */
export const GLIDER_AUTO_DEPLOY_HEIGHT = 100;
/** ランチパッド／リフトからの自動展開の高さ（m。エモート #1・本家は35m）。 */
export const LAUNCHPAD_AUTO_DEPLOY_HEIGHT = 35;
/** ヒット／キル音をフィードバック音として鳴らすときの減衰距離（m。エモート #15）。
 * 撃った本人へのフィードバックのため距離減衰をほぼ無くす（100km＝実質無減衰）。 */
export const FEEDBACK_SOUND_MAX_DIST = 100000;
/** ラマの数（マップ #15・本家は1試合5体）。 */
export const LLAMA_COUNT = 5;
/** ラマのHP（マップ #15・本家アーカイブ版250）。 */
export const LLAMA_HP = 250;
/** ラマのスタンに必要な累計ダメージ（マップ #15・本家は約200ダメージで短時間スタン）。 */
export const LLAMA_STUN_DAMAGE = 200;
/** ラマのスタン時間（秒。設計値）。 */
export const LLAMA_STUN_SECONDS = 3;
/** ラマの逃走速度（m/s。設計値）。 */
export const LLAMA_FLEE_SPEED = 4.5;
/** 補給物資の風船付き落下速度（m/s。設計値）。 */
export const SUPPLY_DROP_FALL_SPEED = 8;
/** 補給物資の風船破壊後の落下速度（m/s。設計値）。 */
export const SUPPLY_DROP_FAST_FALL_SPEED = 25;
/** 補給物資の風船HP（マップ #16・設計値150）。 */
export const SUPPLY_DROP_BALLOON_HP = 150;
/** 補給物資の最初の出現時刻（秒。設計値）。以後90秒ごと。 */
export const SUPPLY_DROP_FIRST_AT = 45;
export const SUPPLY_DROP_INTERVAL = 90;
/** 車のHP（マップ #10・本家 Islander Prevalent 800。設計値）。 */
export const VEHICLE_HP = 800;
/** 車の最高速度（m/s。設計値。ダッシュ7.39より速い）。 */
export const VEHICLE_MAX_SPEED = 20;
/** 車の燃料消費（走行中・毎秒。設計値）。 */
export const VEHICLE_FUEL_DRAIN_PER_SEC = 2;
/** 車の破壊時の爆発音が聞こえる最大距離（m。B-2・2026-11-27 Team B。爆発は遠くまで届くため既定の 120m より広くする）。 */
export const VEHICLE_EXPLOSION_MAX_DIST = 200;
/** 車のホーンのクールダウン（秒。B-2。ホーン音は約0.7秒のため連打を 0.8秒で抑える）。 */
export const VEHICLE_HORN_COOLDOWN = 0.8;
/** 車のエンジン音の排出間隔（秒。B-2。低速時は 0.45秒・最高速時は 0.2秒に短くなる＝速度連動）。 */
export const VEHICLE_ENGINE_SOUND_INTERVAL_MAX = 0.45;
export const VEHICLE_ENGINE_SOUND_INTERVAL_MIN = 0.2;
/** スライド中のループ音の排出間隔（秒。B-3。0.3秒ごとに位置付きで出す）。 */
export const SLIDE_SOUND_INTERVAL = 0.3;
/** 建物の壁・屋根のHP（マップ #19・設計値500。壁・屋根とも）。 */
export const BUILDING_PART_HP = 500;
/** 宝箱の環境音（ハム音）が聞こえる距離（m）。 */
export const CHEST_HUM_RANGE = 15;
/** 宝箱1個あたりのバトルパスXP（0902 #8：本家スケール。旧値 10）。 */
export const CHEST_XP = 1000;
/** 宝箱1個あたりのVコイン（Bars相当。設計値。ゲーム内獲得通貨）。 */
export const CHEST_VCOINS = 5;
/** 宝箱から出る素材の量（本家仕様：素材30）。 */
export const CHEST_MATERIAL_AMOUNT = 30;
/** マントル（P4・よじ登り）で登れる最大の高さ（m）。設計値。 */
export const MANTLE_MAX_HEIGHT = 1.2;
/**
 * ハードル（0702 #2・Chapter 4式の自動ハードル）で越えられる段の
 * 最小の高さ（m）。腰〜胸の高さの障害物が対象（本家 Chapter 4 Season 1）。
 * これより低い段差は地形の段差として歩行時に自動で登るため対象外。
 */
export const HURDLE_MIN_HEIGHT = 0.3;
/**
 * ハードル発動時に段を探す前方距離（m）。0.5mより手前の上面は
 * 自分の足元のため対象外、1.0mより先はまだ遠いため対象外。
 * この範囲で見つかった段にだけ乗り上がる。
 */
export const HURDLE_MIN_DIST = 0.5;
export const HURDLE_MAX_DIST = 1.0;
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
/**
 * 蘇生インタラクトの対象（DBNO・2026-11-26 A班）。
 * startInteract のコールバックは蘇生対象をキャプチャするが、
 * チャンネル中に気力切れで完全ダウンした場合のキャンセル判定には
 * こちらの参照を使う（stepValidateDbnoInteract）。
 */
const interactReviveTarget = new WeakMap<FighterState, FighterState>();
/**
 * ダウン時のシールド保存（C-3・2026-11-27 Team C）。本家は蘇生時に
 * ダウン直前のシールドが戻る。enterDowned で保存し、reviveFighter で
 * 復元する。完全ダウン（handleDeath）では消す（リブートはシールド0）。
 */
const savedShield = new WeakMap<FighterState, number>();
/** リブートインタラクトの対象バン（DBNO・2026-11-26 A班。同上）。 */
const interactRebootVan = new WeakMap<FighterState, RebootVan>();
/**
 * リブートの中断時に温存する進捗（0..1。S-4・2026-11-27 Team B）。
 * 保存先はファイター側（バン側ではない。チャンネルするのはファイターで、
 * 同じバンを別人が使うときは別進捗になるため）。cancelInteract が中断時に
 * 保存し、startInteract が再開時に復元する。非インタラクト中は
 * stepRebootProgressDecay が毎ティック減衰させる（20秒で 0%へ・仮定値）。
 * 対象はリブートのみ。蘇生・宝箱など他のインタラクトは温存しない。
 */
const rebootProgress = new WeakMap<FighterState, number>();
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
const PROP_DEFAULT_HP: Record<string, number> = { tree: 150, rock: 150, car: 200, bush: 50 };
/**
 * プロップのHP（マップ #25・#26・2026-11-26 Team B）。
 * prop.hp が設定されていればそれを使い、無ければ種類ごとの既定値。
 * 木だけ scale で分ける（小さい木150・大きい木300。境界 scale 1.1）。
 * 地形生成（fortniteTerrain.ts）でも同じ値を prop.hp に入れているため、
 * ここは旧ワールド互換のフォールバック。
 */
export function propHpFor(prop: Prop): number {
  if (prop.hp !== undefined) return prop.hp;
  if (prop.kind === "tree") {
    return prop.scale >= 1.1 ? TREE_HP_LARGE : TREE_HP_SMALL;
  }
  return PROP_DEFAULT_HP[prop.kind] ?? 0;
}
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

/**
 * 建築音の素材別音量（エモート #17・2026-11-26 Team B）。
 * 本家は木とレンガは大きなドン、鉄はほとんど無音に近い低い音。
 * 音色そのものは fortniteAudio.ts の "build" 1音のため（編集禁止）、
 * 音量で素材の違いを出す。木1.0・レンガ0.9・鉄0.15（設計値）。
 */
export function buildSoundVolumeForMaterial(material: BuildMaterial): number {
  if (material === "metal") return 0.15;
  if (material === "brick") return 0.9;
  return 1;
}

/**
 * リロード音の武器別音量（エモート #21・2026-11-26 Team B）。
 * 本家は武器ごとにリロード音が違う。音色そのものは fortniteAudio.ts の
 * "reload" 1音のため（編集禁止）、音量で武器種の違いを出す。
 * ショットガン1.0・AR0.9・SMG0.8・スナイパー1.0・ピストル0.7（設計値）。
 */
export function reloadVolumeForKind(kind: WeaponKind): number {
  switch (kind) {
    case "shotgun":
      return 1;
    case "ar":
      return 0.9;
    case "smg":
      return 0.8;
    case "sniper":
      return 1;
    case "pistol":
      return 0.7;
    default:
      return 1;
  }
}

/** 音イベントをキューへ追加する。pos があれば音源の位置、volume は追加倍率。 */
export function emitSound(
  state: GameState,
  name: SoundName,
  pos?: Vec3,
  volume?: number,
  maxDist?: number,
): void {
  if (!state.soundEvents) state.soundEvents = [];
  state.soundEvents.push({
    name,
    pos: pos ? { ...pos } : undefined,
    volume,
    maxDist,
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

/**
 * 武器種別 → 発射音の到達距離（m）。既定 120m（spatialParams の既定値）。
 * スナイパーだけ 250m（1502 #4・公式V.1.10「Increased the audio range
 * for the sniper gunshot from 180m to 250m」）。
 */
export const SNIPER_SHOT_MAX_DIST_M = 250;
export const DEFAULT_SHOT_MAX_DIST_M = 120;

export function shotMaxDistForKind(kind: WeaponDef["kind"]): number {
  return kind === "sniper" ? SNIPER_SHOT_MAX_DIST_M : DEFAULT_SHOT_MAX_DIST_M;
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
  if (f.stormTotalDamage === undefined) f.stormTotalDamage = 0;
  if (f.downed === undefined) f.downed = false;
  if (f.bleedoutLeft === undefined) f.bleedoutLeft = 0;
  if (f.downedInvulnUntil === undefined) f.downedInvulnUntil = 0;
  if (!f.rebootCards) f.rebootCards = [];
  if (f.hasCrown === undefined) f.hasCrown = false;
  if (f.lastDamagedByPlayerAt === undefined) f.lastDamagedByPlayerAt = 0;
  if (f.bars === undefined) f.bars = 0;
  if (f.recoilPitch === undefined) f.recoilPitch = 0;
  if (f.recoilYaw === undefined) f.recoilYaw = 0;
  if (f.fsaActive === undefined) f.fsaActive = false;
  if (f.skydiving === undefined) f.skydiving = false;
  if (f.lastDamageFrom === undefined) f.lastDamageFrom = null;
  if (f.lastAttackerId === undefined) f.lastAttackerId = null;
  if (f.lastAttackerAt === undefined) f.lastAttackerAt = 0;
  if (f.vehicleId === undefined) f.vehicleId = null;
  if (f.buildRotation === undefined) f.buildRotation = 0;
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
/**
 * スライド音の最終排出時刻（ゲーム内秒。B-3・2026-11-27 Team B）。
 * スライド開始音の遷移検出にも使う（前ティックにスライド中だったか）。
 */
const slideSoundAt = new WeakMap<FighterState, number>();
const slideSoundWasSliding = new WeakMap<FighterState, boolean>();
/** 補給物資ごとの落下音の最終排出時刻（ゲーム内秒。B-1）。 */
const supplyDropFallSoundAt = new WeakMap<SupplyDrop, number>();
/** 車ごとのエンジン音の最終排出時刻（ゲーム内秒。B-2）。 */
const vehicleEngineSoundAt = new WeakMap<Vehicle, number>();
/** 車ごとのホーンの最終排出時刻（ゲーム内秒。B-2。連打防止のクールダウン用）。 */
const vehicleHornAt = new WeakMap<Vehicle, number>();
/**
 * 水平速度ベクトル（m/s。x/z。A-1・2026-11-26 Team A）。
 * stepMovement が毎ティック、目標速度へ指数関数的に近づける。
 * ノックバック・Chapter 6 の押し出しとは別（あちらは位置への直接加算）。
 */
const horizontalVel = new WeakMap<FighterState, { x: number; z: number }>();
/** 前ティックにダッシュしていたか（A-12。ダッシュ開始エッジの検出用）。 */
const wasSprinting = new WeakMap<FighterState, boolean>();
/**
 * プレイヤーからのダメージを記録する（B-C6・2026-11-26 Team A）。
 * 攻撃者がプレイヤーのときだけ対象の lastDamagedByPlayerAt を更新する。
 * ストーム・サージ・落下・ボット同士のダメージ経路からは呼ばない。
 */
function markDamagedByPlayer(
  state: GameState,
  attacker: FighterState,
  target: FighterState,
): void {
  if (attacker === state.player) target.lastDamagedByPlayerAt = state.time;
}

/**
 * 被弾方向の記録（B-C10・2026-11-26 Team B）。
 * 攻撃者のワールド方位（atan2(dx, dz)）と被弾時刻、被弾時にシールドが
 * 残っていたかを対象に残す。HUD がこれを読んで被弾方向のアークを出す。
 * 呼ぶのは武器・つるはし・プロジェクタイルの3経路（markDamagedByPlayer
 * と同じ場所）。ストーム・サージ・落下では呼ばない。
 */
export function noteDamageFrom(
  state: GameState,
  attacker: FighterState,
  target: FighterState,
): void {
  target.lastDamageFrom = {
    angle: Math.atan2(
      attacker.pos.x - target.pos.x,
      attacker.pos.z - target.pos.z,
    ),
    at: state.time,
    shield: target.shield > 0,
  };
  // S-1：直近の攻撃者を記録する（ストーム死のキルクレジット用）。
  // 呼ぶのは武器・つるはし・プロジェクタイルの3経路（従来の
  // noteDamageFrom と同じ場所。落下・ストーム・サージからは呼ばないため、
  // 攻撃者なしの死はここでは記録されない）。スライドのキックは
  // HPダメージがないため記録しない。
  target.lastAttackerId = attacker.id;
  target.lastAttackerAt = state.time;
}
/**
 * ストーム／サージ死のキルクレジット対象（S-1・2026-11-27 Team B）。
 * 直近の攻撃者が STORM_KILL_CREDIT_WINDOW_SEC（10秒・仮定値）以内に
 * ダメージを与えていればその攻撃者を返す。いなければ null。
 * 攻撃者がその後死亡していてもクレジットは付ける（押し込んだ事実は
 * 変わらないため。本家の扱いは出典未確認）。
 */
function stormKillerFor(
  state: GameState,
  victim: FighterState,
): FighterState | null {
  const id = victim.lastAttackerId;
  if (!id) return null;
  if (
    state.time - (victim.lastAttackerAt ?? 0) >
    STORM_KILL_CREDIT_WINDOW_SEC
  ) {
    return null;
  }
  const killer = allFighters(state).find((f) => f.id === id) ?? null;
  if (!killer || killer === victim) return null;
  return killer;
}
/** スライドのキックによるノックバック速度（m/s。x/z。1702 #4）。 */
const knockbackVel = new WeakMap<FighterState, { x: number; z: number }>();
/** スライドのキックを最後に当てた時刻（スライダー→標的→時刻。1702 #4）。 */
const slideKickAt = new WeakMap<FighterState, Map<FighterState, number>>();
/** スライドの体当たりで物を最後に傷つけた時刻（プロップ→時刻。1702 #4）。 */
const slidePropHitAt = new WeakMap<Prop, number>();
/** 連続ジャンプの回数（1702 #7）。 */
const bunnyJumpCount = new WeakMap<FighterState, number>();
/** 最後に着地した時刻（ゲーム内秒。1702 #7）。 */
const bunnyLastLandAt = new WeakMap<FighterState, number>();
/** 地上でジャンプせずにいる開始時刻（ゲーム内秒。1702 #7）。 */
const bunnyIdleSince = new WeakMap<FighterState, number>();
/** 連続ジャンプによる前進速度の倍率（1702 #7。1 = 減衰なし）。 */
const bunnyJumpMult = new WeakMap<FighterState, number>();
/** ターボ建築の最終設置時刻（state.time。2102 #1）。設置成功時に更新する。 */
const lastBuildAt = new WeakMap<FighterState, number>();
/** しゃがみホールドの前ティックの押下状態（2102 #2）。エッジ検出用。 */
const crouchHeldPrev = new WeakMap<FighterState, boolean>();
/**
 * 発射トリガーの前ティックの押下状態（0702 #1・セミオート武器用）。
 * auto:false の武器は立ち上がりエッジでのみ発射する（オンラインサーバー
 * fortniteOnlineServer.js と同仕様）。ボットは fortniteBots.ts 側で
 * トリガーを引き直すため、ここでは全ファイター共通のエッジ判定でよい。
 */
const firingPrev = new WeakMap<FighterState, boolean>();
/** 空中での到達最高高度（m）。落下ダメージの距離計算用。 */
const fallPeakY = new WeakMap<FighterState, number>();
/** ジャンプの前ティックの押下状態（Chapter 6 用のエッジ検出。
 * FortniteGame.tsx は jump をレベル入力で送るため、エンジン側で
 * 立ち上がりを検出する。FortniteGame.tsx の変更は不要）。 */
const jumpPrev = new WeakMap<FighterState, boolean>();
/** ジャンプ押下エッジの最終時刻（state.time。ロールランディングの受付窓用）。 */
const jumpPressedAt = new WeakMap<FighterState, number>();
/** 空中でのウォールキック回数（着地で 0 に戻る。最大 WALL_KICK_MAX_COUNT）。 */
const wallKickCount = new WeakMap<FighterState, number>();
/** ウォールスクランブル中の状態（開始高度・終了時刻・壁法線）。 */
const wallScramble = new WeakMap<FighterState, {
  startY: number;
  until: number;
  nx: number;
  nz: number;
}>();
/** ロールランディングの前転終了時刻（state.time）。この間はジャンプを抑止する。 */
const rollUntil = new WeakMap<FighterState, number>();
/** 水平方向の押し出し（ウォールキック・レッジジャンプ用。速度ベクトル＋終了時刻）。 */
const ch6Impulse = new WeakMap<FighterState, {
  x: number;
  z: number;
  until: number;
}>();
/** 直近の Chapter 6 アクション（プローブ・デバッグ用）。 */
const ch6LastAction = new WeakMap<FighterState, {
  action: string;
  at: number;
}>();

/**
 * Chapter 6 移動アクションの現在の状態（プローブ・デバッグ用）。
 * rolling は前転の残り時間がある間 true。lastAction は直近に発動した
 * アクション（"wallKick" | "wallScramble" | "ledgeJump" | "roll"）。
 */
export function getCh6MoveState(
  state: GameState,
  f: FighterState,
): {
  wallKickCount: number;
  scrambling: boolean;
  rolling: boolean;
  lastAction: string | null;
  lastActionAt: number;
} {
  const last = ch6LastAction.get(f);
  return {
    wallKickCount: wallKickCount.get(f) ?? 0,
    scrambling: wallScramble.has(f),
    rolling: (rollUntil.get(f) ?? -1) > state.time,
    lastAction: last ? last.action : null,
    lastActionAt: last ? last.at : -1,
  };
}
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

/**
 * 床ルート専用の弾薬量（2102 #4）。
 * 本家：床からの取得はライト18・ミディアム10・ヘビー6・シェル4
 * （en.namu.wiki「Fortnite/Battle Royale/Item (Chapter 2)」、出典1件のみ）。
 * 宝箱の中の武器用弾薬は AMMO_AMOUNTS（30/30/12/12）のまま。
 */
const FLOOR_AMMO_AMOUNTS: Record<string, number> = {
  light: 18,
  medium: 10,
  heavy: 6,
  shells: 4,
};

const HEAL_AMOUNTS: Record<HealKind, number> = {
  bandage: 5,
  medkit: 1,
  shield: 1,
  minis: 3,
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
    // 弾薬（床ルート専用表。2102 #4：宝箱の武器用弾薬とは別）
    const types = ["light", "medium", "heavy", "shells"] as const;
    const ammoType = types[Math.floor(rng() * types.length)];
    return {
      id,
      kind: "ammo",
      ammoType,
      amount: FLOOR_AMMO_AMOUNTS[ammoType],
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
  // 素材（野外ルートは木材30。種別を明示する。2026-11-26 Team C #5）
  return {
    id,
    kind: "material",
    material: "wood",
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
 * 3) 素材30（木材。material: "wood" を明示。2026-11-26 Team C #5）
 * 4) 追加アイテム（回復。レア宝箱は2個。マップ #20。出典はアーカイブ版
 *    Wikiのみで現行シーズンでも2個かの確証はないため、設計値として扱う）
 * 5) Bars（マップ #24。標準50〜149・隠し宝箱200。設計値。Vコイン +5 は
 *    別途、報酬計算で扱う（state.stats.chestsOpened を endToResult が読む））。
 * 生成した LootItem（fromChest: true）を返す。配置は宝箱の周囲
 * 0.4〜1.2m に散らす（重なって拾得UIが混雑しないようにする）。
 * 中身の抽選は Math.random（試合ごとの宝箱の中身に決定的な再現性は要らない）。
 */
export function makeChestContents(state: GameState, chest: Chest): LootItem[] {
  const rng = Math.random;
  // 裏技 F2：隠し宝箱はレジェンド武器確定（レア宝箱でも出る範囲の報酬）。
  const rarity = chest.secret ? "legendary" : randomChestWeaponRarity(rng, chest.rare);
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
      material: "wood",
      // 裏技 F2：隠し宝箱の素材は通常の2倍（60）。
      amount: chest.secret ? SECRET_CHEST_MATERIAL_AMOUNT : CHEST_MATERIAL_AMOUNT,
      rarity,
      pos: scatter(),
      fromChest: true,
    },
  ];
  const healKinds: HealKind[] = ["bandage", "medkit", "shield", "minis"];
  // レア宝箱は追加アイテム（回復）を2個出す（マップ #20）。
  const healCount = chest.rare ? 2 : 1;
  for (let i = 0; i < healCount; i++) {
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
  }
  // 5枠目：Bars（マップ #24）。拾得時に pickUp が bars へ加算する。
  items.push({
    id: state.nextId++,
    kind: "bars",
    amount: chest.secret ? 200 : 50 + Math.floor(rng() * 100),
    rarity,
    pos: scatter(),
    fromChest: true,
  });
  return items;
}

/**
 * コンテナの中身を生成する（マップ #14・#29・2026-11-26 Team B）。
 * 弾薬箱：弾薬2スタック（レア変種は8スタック）。金庫・レジ：Bars。
 * 野菜ボックス：回復アイテム。釣りバレル：回復＋弾薬（釣り竿の仕組み
 * までは対象外のため、中身の抽選まで）。
 */
export function makeContainerContents(
  state: GameState,
  container: Container,
): LootItem[] {
  const rng = Math.random;
  const scatter = (): Vec3 => {
    const ang = rng() * Math.PI * 2;
    const rad = 0.4 + rng() * 0.8;
    return {
      x: container.pos.x + Math.cos(ang) * rad,
      y: container.pos.y,
      z: container.pos.z + Math.sin(ang) * rad,
    };
  };
  const items: LootItem[] = [];
  const ammoTypes = ["light", "medium", "heavy", "shells"] as const;
  switch (container.kind) {
    case "ammoBox": {
      // 本家：弾薬2スタック。レア変種（20%）は8スタック。
      const stacks = container.rare ? 8 : 2;
      for (let i = 0; i < stacks; i++) {
        const ammoType = ammoTypes[Math.floor(rng() * ammoTypes.length)];
        items.push({
          id: state.nextId++,
          kind: "ammo",
          ammoType,
          amount: AMMO_AMOUNTS[ammoType],
          rarity: "common",
          pos: scatter(),
          fromChest: true,
        });
      }
      break;
    }
    case "safe":
      items.push({
        id: state.nextId++,
        kind: "bars",
        amount: 150 + Math.floor(rng() * 150),
        rarity: "rare",
        pos: scatter(),
        fromChest: true,
      });
      break;
    case "cashRegister":
      items.push({
        id: state.nextId++,
        kind: "bars",
        amount: 50 + Math.floor(rng() * 100),
        rarity: "uncommon",
        pos: scatter(),
        fromChest: true,
      });
      break;
    case "produceBox": {
      const healKinds: HealKind[] = ["bandage", "medkit", "shield", "minis"];
      for (let i = 0; i < 2; i++) {
        const healKind = healKinds[Math.floor(rng() * healKinds.length)];
        items.push({
          id: state.nextId++,
          kind: "heal",
          healKind,
          amount: HEAL_AMOUNTS[healKind],
          rarity: "common",
          pos: scatter(),
          fromChest: true,
        });
      }
      break;
    }
    case "fishingBarrel": {
      const healKinds: HealKind[] = ["bandage", "minis", "shield"];
      const healKind = healKinds[Math.floor(rng() * healKinds.length)];
      items.push({
        id: state.nextId++,
        kind: "heal",
        healKind,
        amount: HEAL_AMOUNTS[healKind],
        rarity: "common",
        pos: scatter(),
        fromChest: true,
      });
      const ammoType = ammoTypes[Math.floor(rng() * ammoTypes.length)];
      items.push({
        id: state.nextId++,
        kind: "ammo",
        ammoType,
        amount: FLOOR_AMMO_AMOUNTS[ammoType],
        rarity: "common",
        pos: scatter(),
        fromChest: true,
      });
      break;
    }
  }
  return items;
}

/**
 * 補給物資の中身を生成する（マップ #16・2026-11-26 Team B）。
 * エピック／レジェンド武器1つ＋対応する弾薬2スタック＋素材（木・石・
 * 金属 各30）＋消耗品2種。ランチパッド付きは本家アーカイブ版の表に
 * あるが、xcord のランチパッドは固定配置のため付けない。
 */
export function makeSupplyDropContents(
  state: GameState,
  drop: SupplyDrop,
): LootItem[] {
  const rng = Math.random;
  const rarity = rng() < 0.5 ? "epic" : "legendary";
  let pool = WEAPONS.filter((w) => w.rarity === rarity);
  if (pool.length === 0) pool = WEAPONS.filter((w) => w.rarity === "epic");
  const def = pool[Math.floor(rng() * pool.length)];
  const scatter = (): Vec3 => {
    const ang = rng() * Math.PI * 2;
    const rad = 0.4 + rng() * 0.8;
    return {
      x: drop.pos.x + Math.cos(ang) * rad,
      y: drop.pos.y,
      z: drop.pos.z + Math.sin(ang) * rad,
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
  ];
  for (let i = 0; i < 2; i++) {
    items.push({
      id: state.nextId++,
      kind: "ammo",
      ammoType: def.ammoType,
      amount: AMMO_AMOUNTS[def.ammoType],
      rarity,
      pos: scatter(),
      fromChest: true,
    });
  }
  for (const material of ["wood", "brick", "metal"] as const) {
    items.push({
      id: state.nextId++,
      kind: "material",
      material,
      amount: 30,
      rarity,
      pos: scatter(),
      fromChest: true,
    });
  }
  const healKinds: HealKind[] = ["bandage", "medkit", "shield", "minis"];
  for (let i = 0; i < 2; i++) {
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
  }
  return items;
}

/** コンテナを開封する（中身を loot へ出す。宝箱の openChest と同じ流儀）。 */
export function openContainer(
  state: GameState,
  container: Container,
  opener: FighterState,
): LootItem[] {
  if (container.opened || container.destroyed) return [];
  container.opened = true;
  const items = makeContainerContents(state, container);
  for (const it of items) state.loot.push(it);
  return items;
}

/** 補給物資を開封する（着地済みのものだけ）。 */
export function openSupplyDrop(
  state: GameState,
  drop: SupplyDrop,
  opener: FighterState,
): LootItem[] {
  if (drop.opened || !drop.landed) return [];
  drop.opened = true;
  // 開封音（B-1・2026-11-27 Team B）：宝箱の "chest" とは別に、物資クレート
  // 専用の音を位置付きで鳴らす。ボットが開けたときも同じ経路を通る。
  emitSound(state, "supply-drop-open", { ...drop.pos });
  const items = makeSupplyDropContents(state, drop);
  for (const it of items) state.loot.push(it);
  return items;
}

/**
 * ラマのドロップを出す（マップ #15・本家アーカイブ版）。
 * ライト54・ミディアム46・ヘビー18・シェル12、木・石・金属 各350、
 * 包帯5・メディキット1・ミニ3・シールドポーション1、Bars 1000。
 * ゼロビルドでは素材は出ない（本家通り）。
 */
export function makeLlamaDrops(state: GameState, llama: Llama): LootItem[] {
  const scatter = (): Vec3 => {
    const ang = Math.random() * Math.PI * 2;
    const rad = 0.4 + Math.random() * 1.2;
    return {
      x: llama.pos.x + Math.cos(ang) * rad,
      y: llama.pos.y,
      z: llama.pos.z + Math.sin(ang) * rad,
    };
  };
  const items: LootItem[] = [];
  const ammoStacks: Array<[AmmoType, number]> = [
    ["light", 54],
    ["medium", 46],
    ["heavy", 18],
    ["shells", 12],
  ];
  for (const [ammoType, amount] of ammoStacks) {
    items.push({
      id: state.nextId++,
      kind: "ammo",
      ammoType,
      amount,
      rarity: "common",
      pos: scatter(),
      fromChest: true,
    });
  }
  if (state.mode !== "zeroBuild") {
    for (const material of ["wood", "brick", "metal"] as const) {
      items.push({
        id: state.nextId++,
        kind: "material",
        material,
        amount: 350,
        rarity: "rare",
        pos: scatter(),
        fromChest: true,
      });
    }
  }
  const heals: Array<[HealKind, number]> = [
    ["bandage", 5],
    ["medkit", 1],
    ["minis", 3],
    ["shield", 1],
  ];
  for (const [healKind, amount] of heals) {
    items.push({
      id: state.nextId++,
      kind: "heal",
      healKind,
      amount,
      rarity: "common",
      pos: scatter(),
      fromChest: true,
    });
  }
  items.push({
    id: state.nextId++,
    kind: "bars",
    amount: 1000,
    rarity: "legendary",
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
  if (chest.opened || chest.destroyed) return [];
  chest.opened = true;
  const items = makeChestContents(state, chest);
  for (const it of items) state.loot.push(it);
  // 宝箱の Bars は開封した本人がその場で得る（マップ #24。loot の bars
  // も pickUp で加算されるため、ここでは開封者に直接加算しない。
  // 2重加算を避けるため Bars の加算は pickUp 側に一本化する）。
  void opener;
  if (opener === state.player) {
    state.stats.chestsOpened += 1;
    // 裏技 F2：隠し宝箱の開封を数える（結果画面で Vコイン+100）。
    if (chest.secret) state.stats.secretChestsOpened += 1;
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
    skydiving: false,
    lastDamagedAt: 0,
    lastDamagedByPlayerAt: 0,
    bars: 0,
    lastDamageFrom: null,
    vehicleId: null,
    buildRotation: 0,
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
  // チーム人数（ボット専用スクワッド・2026-11-27 Team A）。
  // teamSize は DBNO・リブート・順位のチームモード判定に使う。
  // プレイヤーに味方ボットは作らない（本家はボットを人間の味方に
  // しない）。ボット同士のスクワッド編成は下の「チーム編成」ブロックで行う。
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
    containers: [],
    llamas: [],
    supplyDrops: [],
    vehicles: [],
    buildingParts: [],
    crownDrops: [],
    rebootCards: [],
    rebootVans: [],
    launchPads: [],
    // ドア（0702 #8・Team C。createGame の直後で createDoorsForWorld が
    // 建物の doors から埋める。ここは必須フィールドの空の初期値）。
    doors: [],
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
    stats: { kills: 0, placement: 0, survivalTime: 0, damageDealt: 0, distanceTraveled: 0, chestsOpened: 0, secretChestsOpened: 0, crownKills: 0, hadCrown: false },
  };

  // ドア（0702 #8）：建物の doors から作る。id は nextId から振る。
  state.doors = createDoorsForWorld(world, state.nextId);
  state.nextId += state.doors.length;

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

  // チーム編成（ボット専用スクワッド・2026-11-27 Team A）。
  // 本家は標準チームモードでもボットは人間のプレイヤーと決してチームを
  // 組まない（Fortnite Wiki「Bots」）。そのためプレイヤーは teamId=0 の
  // まま。ボット同士は br / zeroBuild のチームモード（teamSize>1）の
  // ときだけ、作成順に teamSize 人ずつのスクワッドに分け、互いに別の
  // teamId を 1 から順に振る（rng は使わず seed に対して決定的）。
  // 端数のボットは最後の部分スクワッドに入る（例：99人・teamSize=2
  // なら 49組＋1人の計50チーム、teamSize=4 なら 24組＋3人の計25チーム）。
  // ソロ（teamSize=1）・duel・creative では全員 teamId=0 のまま。
  // ボット総数 99 は維持する。これによりボット同士で DBNO・蘇生・
  // リブートカードが動く（dbnoEligible はスクワッドメイト生存で true）。
  // A-4（2026-11-27 Team A）で全員 teamId=0 にした副作用（DBNO・蘇生・
  // リブート到達不能）の解消が目的。プレイヤーに味方ボットは作らない
  // ため aliveAllies は引き続き常に空。
  if (
    (mode === "br" || mode === "zeroBuild") &&
    teamSize > 1 &&
    state.bots.length > 0
  ) {
    for (let i = 0; i < state.bots.length; i++) {
      state.bots[i].teamId = Math.floor(i / teamSize) + 1;
    }
  }

  // ビクトリークラウンの持ち越し（2102 #1・BR / ゼロビルドのみ）。
  // 前試合で勝利したプレイヤーはクラウンを持った状態で開始する。
  // ボットは他のプレイヤーの代わりとして約5%（最大5人）がクラウン持ちで
  // 開始する（倒して拾う駆け引きのため）。
  // 1v1・クリエではクラウンは無い（前試合の持ち越し対象外）。
  if (mode === "br" || mode === "zeroBuild") {
    const carried = loadCrownState().hasCrown;
    state.player.hasCrown = carried;
    state.stats.hadCrown = carried;
    let crownedBots = 0;
    for (const b of state.bots) {
      if (crownedBots >= 5) break;
      if (rng() < 0.05) {
        b.hasCrown = true;
        crownedBots += 1;
      }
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

  // リブートバン（DBNO・2026-11-26 A班）：POI の先頭 3か所の近くに置く。
  // 本家は POI 付近の固定位置。br / zeroBuild のみ。クリエ・1v1 は無し。
  // 運転はできない（固定の復活装置。運転できるバンは未実装・報告書に明記）。
  if (mode === "br" || mode === "zeroBuild") {
    for (const poi of world.pois.slice(0, REBOOT_VAN_COUNT)) {
      const x = poi.x + REBOOT_VAN_OFFSET_X;
      const z = poi.z;
      state.rebootVans.push({
        id: state.nextId++,
        pos: { x, y: world.heightAt(x, z), z },
        cooldownUntil: 0,
      });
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
      hp: CHEST_HP,
      maxHp: CHEST_HP,
    });
  }
  // 裏技 F2 (Team C)：マップ北西の端に金の隠し宝箱を1個だけ置く（1試合1個）。
  // POI は ±700 の範囲にしか置かれないため (-880, -880) は誰も行かない場所。
  // 中身は makeChestContents でレジェンド確定＋素材60。対戦バランスを壊さない範囲。
  state.chests.push({
    id: state.nextId++,
    pos: { x: SECRET_CHEST_X, y: world.heightAt(SECRET_CHEST_X, SECRET_CHEST_Z) + 0.5, z: SECRET_CHEST_Z },
    rare: true,
    opened: false,
    secret: true,
    hp: CHEST_HP,
    maxHp: CHEST_HP,
  });
  // 床ルート：地面スポット 120 点。抽選は現行のまま（makeLootForSpot）。
  // クリエはルートなし（lootSpots 自体が空だが、明示的に飛ばす）。
  for (const spot of world.lootSpots) {
    state.loot.push(makeLootForSpot(state, spot, rng, false));
  }
  } // mode !== "creative" && mode !== "duel"

  // その他コンテナ・ラマ・乗り物・建物パーツ（2026-11-26 Team B）。
  // br / zeroBuild のみ。クリエ・1v1 は対象外。
  if (mode === "br" || mode === "zeroBuild") {
    const nearBuilding = (): { x: number; z: number } => {
      const b = world.buildings[Math.floor(rng() * world.buildings.length)];
      const ang = rng() * Math.PI * 2;
      const rad = rng() * (Math.max(b.w, b.d) / 2 + 4);
      return {
        x: clamp(b.x + Math.cos(ang) * rad, -950, 950),
        z: clamp(b.z + Math.sin(ang) * rad, -950, 950),
      };
    };
    const addContainer = (kind: ContainerKind, x: number, z: number): void => {
      const hp = CONTAINER_HP[kind] ?? 250;
      state.containers.push({
        id: state.nextId++,
        kind,
        pos: { x, y: world.heightAt(x, z) + 0.5, z },
        rare: kind === "ammoBox" ? rng() < 0.2 : undefined,
        opened: false,
        hp,
        maxHp: hp,
      });
    };
    // 弾薬箱（マップ #14）：POIごとに2個＋野外10個。宝箱スポットとは別。
    for (const poi of world.pois) {
      for (let i = 0; i < 2; i++) {
        const p = nearBuilding();
        addContainer("ammoBox", p.x, p.z);
      }
    }
    for (let i = 0; i < 10; i++) {
      addContainer(
        "ammoBox",
        (rng() * 2 - 1) * 900,
        (rng() * 2 - 1) * 900,
      );
    }
    // 金庫・レジ（マップ #29）：shop・warehouse の建物に置く。
    for (const b of world.buildings) {
      if (b.kind === "warehouse") addContainer("safe", b.x + 2, b.z);
      if (b.kind === "shop") addContainer("cashRegister", b.x - 2, b.z);
    }
    // 野菜ボックス（マップ #29）：POIごとに1個。
    for (const poi of world.pois) {
      addContainer(
        "produceBox",
        clamp(poi.x + (rng() * 2 - 1) * 20, -950, 950),
        clamp(poi.z + (rng() * 2 - 1) * 20, -950, 950),
      );
    }
    // 釣りバレル（マップ #29）：湖のほとりに各2個。湖が無ければPOI付近。
    const lakes = world.lakes ?? [];
    if (lakes.length > 0) {
      for (const lake of lakes) {
        for (let i = 0; i < 2; i++) {
          addContainer(
            "fishingBarrel",
            clamp(lake.x + lake.rx + (rng() * 2 - 1) * 4, -950, 950),
            clamp(lake.z + (rng() * 2 - 1) * 4, -950, 950),
          );
        }
      }
    } else {
      for (const poi of world.pois.slice(0, 4)) {
        addContainer("fishingBarrel", poi.x + 6, poi.z + 6);
      }
    }
    // ラマ（マップ #15）：野外に5体。
    for (let i = 0; i < LLAMA_COUNT; i++) {
      const x = (rng() * 2 - 1) * 900;
      const z = (rng() * 2 - 1) * 900;
      state.llamas.push({
        id: state.nextId++,
        pos: { x, y: world.heightAt(x, z), z },
        hp: LLAMA_HP,
        maxHp: LLAMA_HP,
        stunnedUntil: 0,
        damageSinceStun: 0,
        nextFleeDropAt: 0,
      });
    }
    // 乗り物（マップ #10）：車プロップ12台を運転できる車にする。
    world.props.forEach((prop, propIndex) => {
      if (prop.kind !== "car") return;
      state.vehicles.push({
        id: state.nextId++,
        pos: { x: prop.x, y: prop.y, z: prop.z },
        yaw: prop.rotY,
        fuel: 100,
        hp: VEHICLE_HP,
        maxHp: VEHICLE_HP,
        driverId: null,
        speed: 0,
        propIndex,
      });
    });
    // 建物パーツ（マップ #19）：全建物に壁4面＋屋根1枚。HP500。
    world.buildings.forEach((b, buildingIndex) => {
      for (const side of ["east", "west", "north", "south"] as const) {
        state.buildingParts.push({
          id: state.nextId++,
          buildingIndex,
          kind: "wall",
          side,
          hp: BUILDING_PART_HP,
          maxHp: BUILDING_PART_HP,
          destroyed: false,
        });
      }
      state.buildingParts.push({
        id: state.nextId++,
        buildingIndex,
        kind: "roof",
        hp: BUILDING_PART_HP,
        maxHp: BUILDING_PART_HP,
        destroyed: false,
      });
    });
  }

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
  if (!p.alive || p.gliding || p.skydiving) return;
  // エモート #1：バスから降りたらまず自由落下（スカイダイビング）。
  // グライダーは手動展開（ジャンプ）か地面の約100m上で自動展開する。
  // グライダー展開音は deployGlider（展開時）に鳴らすため、ここでは鳴らさない。
  p.skydiving = true;
  p.skydivingSource = "bus";
  p.gliding = false;
  p.grounded = false;
  p.vy = 0;
  fallPeakY.delete(p);
  // ゼロビルド：バスから降りた時点でオーバーシールドのチャージ開始（0から）。
  overshieldRegenAt.set(p, state.time);
  // phase は 'bus' のまま。着地したら updateGame が 'playing' にする。
}

/**
 * ストームの設計値（1702 Team A #3・#4・#5・#6・#7。2026-11-25。
 * フェーズ表は 0302 #1 で本家（BR v41.20）に合わせ直した）。
 * 本家（BR v41.20）は13フェーズ・合計22分38秒（1358秒）・初期半径1500m。
 * xcordのマップは本家より小さい（2000×2000m・半辺990m）ため、
 * 移動距離だけ本家×0.66に縮小した（99/79/79/32/44m）。
 * 待機・縮小時間・半径・ダメージ%は本家通り（フェーズ0は縮小なし）。
 */
export const INITIAL_STORM_RADIUS = 1500;
/**
 * ストームシックネス（0302 #4。本家「The Storm」Storm Sickness節）。
 * 累計ストームダメージ基準。円内に戻っても解除されない（累計のため）。
 * 500で警告、600で発動（ダメージ3倍）、800で即全滅。
 * 旧・時間ベースの仕組み（stormOutsideTime・60秒）は置き換え済み。
 */
export const STORM_SICKNESS_WARN_DAMAGE = 500;
/** ストームシックネス：累計ストームダメージがこの値で発動（3倍）。 */
export const STORM_SICKNESS_THRESHOLD_DAMAGE = 600;
/** ストームシックネス：累計ストームダメージがこの値で即全滅。 */
export const STORM_SICKNESS_ELIM_DAMAGE = 800;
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
  // 本家（Fortnite Wiki「The Storm」v41.20表・BR）通り。13フェーズ。
  // 待機合計488秒＋縮小合計870秒＝1358秒（22分38秒）。
  // 半径はフェーズ0の縮小なし（1500mのまま）から 950→725→500→400→
  // 225→120→60→40→20→13.5→10→0m（radiusFactor は 1500 に対する倍率。
  // 6桁で持つ。4桁だと 950→949.95m・20→19.95m と最大0.05mずれる）。
  // 移動距離だけ本家×0.66に縮小（150→99、120→79、48→32、66→44m）。
  return [
    { waitTime: 60, shrinkTime: 0, damagePct: 0, radiusFactor: 1, moveDistance: 0 },
    { waitTime: 110, shrinkTime: 85, damagePct: 1, radiusFactor: 0.633333, moveDistance: 0 },
    { waitTime: 60, shrinkTime: 90, damagePct: 1, radiusFactor: 0.483333, moveDistance: 0 },
    { waitTime: 70, shrinkTime: 110, damagePct: 1, radiusFactor: 0.333333, moveDistance: 0 },
    { waitTime: 50, shrinkTime: 80, damagePct: 1, radiusFactor: 0.266667, moveDistance: 0 },
    { waitTime: 30, shrinkTime: 65, damagePct: 1, radiusFactor: 0.15, moveDistance: 0 },
    { waitTime: 35, shrinkTime: 70, damagePct: 2, radiusFactor: 0.08, moveDistance: 0 },
    { waitTime: 35, shrinkTime: 70, damagePct: 5, radiusFactor: 0.04, moveDistance: 99 },
    { waitTime: 25, shrinkTime: 60, damagePct: 8, radiusFactor: 0.026667, moveDistance: 79 },
    { waitTime: 10, shrinkTime: 60, damagePct: 10, radiusFactor: 0.013333, moveDistance: 79 },
    { waitTime: 1, shrinkTime: 50, damagePct: 10, radiusFactor: 0.009, moveDistance: 32 },
    { waitTime: 1, shrinkTime: 50, damagePct: 10, radiusFactor: 0.006667, moveDistance: 44 },
    { waitTime: 1, shrinkTime: 80, damagePct: 10, radiusFactor: 0, moveDistance: 0 },
  ];
}

/**
 * ストームサージの発動に必要な残り人数（フェーズごと。1702 Team A #7、
 * 1302 Team A #2 で Wiki 値に合わせた）。
 * 本家（Fortnite Wiki「The Storm」Storm Surge節の人数上限）：フェーズ2：90人、
 * 3：90人、4：78人、5：64人、6：54人、7：44人、8：40人、9〜12：30人。
 * フェーズ1の値は Wiki 表にない（表はフェーズ2から）。フェーズ1は試合開始
 * 直後で残り人数が最も多い区間のため、フェーズ2と同じ 90 を採用する。
 * 旧値はフェーズ1〜2：70人、3〜4：50人、5〜8：30人、9〜：15人と本家の
 * 半分以下だった（フェーズ5で64→30）。xcordも100人ロビーのため
 * 本家と同じ100人スタートで引き下げる根拠はなく、Wiki 通りとする。
 * phaseIndex 0（フェーズ0）はサージなし。
 */
export function getStormSurgeAliveThreshold(phaseIndex: number): number {
  if (phaseIndex <= 0) return Infinity;
  if (phaseIndex <= 3) return 90;
  if (phaseIndex === 4) return 78;
  if (phaseIndex === 5) return 64;
  if (phaseIndex === 6) return 54;
  if (phaseIndex === 7) return 44;
  if (phaseIndex === 8) return 40;
  return 30;
}

/**
 * ファイターの所属チームの与ダメージ合計（1302 Team A #3）。
 * 本家はチームモードでチーム合計の damageDealt でサージ判定する
 * （Wiki「The Storm」Storm Surge節「if a player or team is below the
 * Storm Surge damage threshold」）。isTeammate で味方を集計する。
 * ソロ（teamId 0）は isTeammate が常に false のため本人分だけになり、
 * 従来通りの個人判定と同一になる。死亡した味方・ダウン中の味方の分も
 * 合算する（稼いだダメージはチームの実績として残る）。
 */
export function getTeamDamageDealt(
  state: GameState,
  f: FighterState,
): number {
  const teamId = f.teamId ?? 0;
  if (teamId === 0) return f.damageDealt ?? 0;
  let total = 0;
  for (const other of allFighters(state)) {
    if (other === f || isTeammate(f, other)) {
      total += other.damageDealt ?? 0;
    }
  }
  return total;
}

/** チーム共有のリブートカード1枚（所持者＋持ち主）。 */
export interface TeamRebootCard {
  holder: FighterState;
  ownerId: string;
  ownerName: string;
}

/**
 * チーム共有のリブートカード（1302 Team B #4）。
 * 本家は拾ったカードがチーム共有で、拾った人でなくてもチームの誰でも
 * バンを使える（inverse「Season 10 Team Spirit Reboot Van Locations」
 * — "any living teammate can activate it at any Reboot Van"／Engadget
 * — "Any team member can deposit a reboot card in a van, regardless of
 * who picked it up"）。そのため f がバンで使えるカードは、f 本人の
 * 所持分だけでなく、生存中の味方（isTeammate）が持つ分も含む。
 * 持ち主が既に復活済みのカードは使えないため除く。ソロ（teamId 0）は
 * isTeammate が常に false のため本人分だけになり、従来通り。
 * ボットがカードを拾っても（stepRebootCards は味方なら誰でも拾う）、
 * この共有プールに入るため詰まない。ボット自身がバンへ行く処理は
 * updateBots には無く、ボットはバンを使わない（Wiki「Bots」の
 * will not リスト "Use Reboot Vans"）。
 */
export function teamRebootCards(
  state: GameState,
  f: FighterState,
): TeamRebootCard[] {
  const out: TeamRebootCard[] = [];
  for (const mate of allFighters(state)) {
    if (!mate.alive) continue;
    if (mate !== f && !isTeammate(f, mate)) continue;
    for (const c of mate.rebootCards ?? []) {
      const owner = allFighters(state).find((o) => o.id === c.ownerId);
      // 持ち主が既に生きている（別経路で復活済み）カードは使えない。
      if (!owner || owner.alive) continue;
      out.push({ holder: mate, ownerId: c.ownerId, ownerName: c.ownerName });
    }
  }
  return out;
}

/**
 * ストームサージが今まさに発動中（ダメージが入る状態）か（1302 Team A #1）。
 * 本家（Fortnite Wiki「The Storm」Storm Surge節）は「縮小中は警告のみ、
 * 縮小が終わって待機に入ってから5秒ごとに25ダメージ」のため、ダメージが
 * 入る待機中（フェーズ1以降・残り人数が閾値以上）のときだけ true。
 * 縮小中・フェーズ0・残り人数が閾値未満のときは false。ストームなし
 * モードでも false。旧実装は「縮小中のみ true」で、表示とダメージの
 * タイミングが逆転していた（0302報告書の既知のずれ）。
 */
export function isStormSurgeActive(state: GameState): boolean {
  const s = state.storm;
  if (!s.enabled) return false;
  if (s.phaseIndex <= 0) return false;
  if (s.state !== "waiting") return false;
  return aliveCount(state) >= getStormSurgeAliveThreshold(s.phaseIndex);
}

/**
 * ストームサージの警告を表示すべきか（1302 Team A #1。HUD表示用）。
 * 本家は縮小中に閾値未満のプレイヤーへ警告し、待機中はダメージが入る
 * ため警告・進捗バーも出す。つまり警告の表示区間は「縮小中＋待機中」
 * （フェーズ1以降・残り人数が閾値以上）。isStormSurgeActive（ダメージ
 * 発動中＝待機中のみ）とは別に、HUDはこちらの値を surgeActive として使う。
 */
export function isStormSurgeWarning(state: GameState): boolean {
  const s = state.storm;
  if (!s.enabled) return false;
  if (s.phaseIndex <= 0) return false;
  if (s.state !== "waiting" && s.state !== "shrinking") return false;
  return aliveCount(state) >= getStormSurgeAliveThreshold(s.phaseIndex);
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
  /**
   * ビクトリークラウンの持ち越し記録（2102 #1。省略時はクラウンを触らない）。
   * 呼び出し時点で state.player.hasCrown を読んだ値を渡すこと。
   * 死亡時は handleDeath のクラウンドロップで既に false になっているため、
   * 敗北＝クラウン喪失として記録される。1v1・クリエでは渡さないこと。
   */
  crown?: { hadCrown: boolean; mode: GameMode },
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
  // ビクトリークラウンの持ち越し（2102 #1。BR / ゼロビルドのみ。
  // recordCrownMatchEnd 側でもモードを絞っている）。
  if (crown) recordCrownMatchEnd(won, crown.hadCrown, crown.mode);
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
  // ダウン直後の無敵（2026-11-26 0302調査の追加指示）：ダウンして数秒は
  // いかなる武器ダメージも受けない（とどめを即刺しできない）。0を返す。
  // 注：ストーム／サージのダメージも applyStormDamage・stepStormSurge 側で
  // 同じ無敵を見る（0302 #5 で対応済み）。
  if (target.downed === true && (target.downedInvulnUntil ?? 0) > state.time) {
    return 0;
  }
  // シールドブレイク音（0502 #5）：applyHit は state を持たないため、
  // ここ（applyHitZB）でシールドの遷移を見て鳴らす。applyHit の全呼び出し
  // はこの関数経由のため、BR・ゼロビルドの両方をカバーする。
  // fortniteCombat.ts から emitSound を import すると循環 import になる
  // ため、Combat 側ではなくここに置く。
  const shieldBefore = target.shield;
  const os = target.overshield ?? 0;
  let dealt: number;
  if (state.mode !== "zeroBuild" || os <= 0 || rawDamage <= 0) {
    dealt = applyHit(target, rawDamage, isHeadshot, headshotMult);
  } else {
    const total = rawDamage * (isHeadshot ? headshotMult : 1);
    const absorbed = Math.min(os, total);
    target.overshield = os - absorbed;
    dealt = absorbed + applyHit(target, total - absorbed, false, 1);
  }
  // シールドが残っている削りでは鳴らさない。0になった瞬間だけ鳴らす。
  if (shieldBefore > 0 && target.shield === 0) {
    emitSound(state, "shield-break", { ...target.pos });
  }
  return dealt;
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

/**
 * ダウン（DBNO）に入れるか（2026-11-26 A班・乖離#1）。
 * 条件：br / zeroBuild のチームモード（teamSize>1）で、ダウンして
 * いない生存中の味方が1人以上いること。ソロ・duel・creative は
 * teamSize=1 のため対象外。味方が全員ダウン中・死亡済みのときは
 * ダウンに入らず即・完全ダウンになる（本家は全員ダウンで即チーム
 * 全滅のため、この簡略化で同じ結果になる）。
 */
export function dbnoEligible(state: GameState, victim: FighterState): boolean {
  if (state.mode !== "br" && state.mode !== "zeroBuild") return false;
  if (state.teamSize <= 1) return false;
  if ((victim.teamId ?? 0) === 0) return false;
  for (const other of [state.player, ...state.bots]) {
    if (other === victim) continue;
    if (!isTeammate(victim, other)) continue;
    if (other.alive && other.downed !== true) return true;
  }
  return false;
}

/**
 * ダウン（DBNO）に入る（2026-11-26 A班）。
 * alive=true のまま HP=0・シールド0・ダウン状態にし、気力を 50秒に
 * セットする。ダウン直後の無敵 3秒も付ける（0302調査の追加指示）。
 * キルフィードには載せない・武器は落とさない・キル数も
 * 付けない（完全ダウン時に初めて付く）。回復・インタラクトは中断する。
 * シールドは蘇生時の復元用に保存する（C-3・2026-11-27 Team C）。
 */
function enterDowned(state: GameState, victim: FighterState): void {
  cancelInteract(state, victim);
  savedShield.set(victim, victim.shield);
  victim.hp = 0;
  victim.shield = 0;
  victim.overshield = 0;
  victim.alive = true;
  victim.downed = true;
  victim.bleedoutLeft = BLEEDOUT_SECONDS;
  victim.downedInvulnUntil = state.time + DOWNED_INVULN_SECONDS;
  // ダウン専用音（エモート #23・2026-11-26 Team B。Team C が fortniteAudio.ts
  // に追加した "downed" をここで排出する。キル音とは聞き分けられる）。
  emitSound(state, "downed", { ...victim.pos });
  victim.gliding = false;
  victim.grounded = true;
  victim.vy = 0;
  victim.healingLeft = 0;
  victim.healingKind = null;
  victim.sliding = false;
  victim.crouching = false;
}

/**
 * ダウン中の蘇生（2026-11-26 A班。C-3・2026-11-27 Team C で
 * シールド復元を追加）。
 * ダウン解除・HP30で復帰する。シールドはダウン直前の値を復元する
 * （本家：蘇生時にダウン前のシールドが戻る。Wiki「Health」）。
 * ダウンしていない者に呼んでも何もしない。
 */
export function reviveFighter(state: GameState, target: FighterState): void {
  if (target.downed !== true) return;
  // S-4：蘇生したら温存していたリブート進捗は消す（死ぬ前の進捗を
  // 復帰後に引き継がない）。
  rebootProgress.delete(target);
  target.downed = false;
  target.bleedoutLeft = 0;
  target.downedInvulnUntil = 0;
  target.hp = REVIVE_HP;
  target.shield = savedShield.get(target) ?? 0;
  savedShield.delete(target);
  target.alive = true;
  target.grounded = true;
  emitSound(state, "heal", { ...target.pos });
}

/**
 * リブートバンでの復活（2026-11-26 A班）。
 * 完全ダウン／死亡した持ち主をバン位置に復活させる。HP100・
 * シールド0・コモンピストル装備（本家は復活時にコモンピストルを持って
 * 帰還する）。生きている者に呼んでも何もしない。
 */
export function rebootFighter(
  state: GameState,
  owner: FighterState,
  vanPos: Vec3,
): void {
  if (owner.alive) return;
  // S-4：リブート復活したら温存していたリブート進捗は消す。
  rebootProgress.delete(owner);
  owner.downed = false;
  owner.bleedoutLeft = 0;
  owner.downedInvulnUntil = 0;
  owner.alive = true;
  owner.hp = 100;
  owner.shield = 0;
  owner.overshield = 0;
  owner.gliding = false;
  owner.grounded = true;
  owner.vy = 0;
  owner.healingLeft = 0;
  owner.healingKind = null;
  owner.pos = { x: vanPos.x + 2, y: vanPos.y, z: vanPos.z + 2 };
  // 復活時の装備はコモンピストル1丁だけ（スロットは完全ダウン時に
  // 空になっているため、空きスロットに入れて装備する）。
  try {
    const inst = createWeaponInstance("pistol-common");
    const empty = owner.slots.findIndex((s) => s === null);
    if (empty !== -1) {
      owner.slots[empty] = inst;
      owner.currentSlot = empty;
      // 再装備の音（0502 #6）：復活時にピストルを装備し直す手応え。
      emitSound(state, "weapon-equip", { ...owner.pos });
    }
  } catch {
    // 武器定義が無ければ素手のまま（復活自体は成立させる）。
  }
  // C-9・2026-11-27 Team C：復活時に木材＋100（現行本家は
  // 「respawn pistol and 100 Wood」）。導入時期は未確認のため注意：
  // v8.30パッチノートに木材の記載はなく、クラシック準拠なら差分で
  // ない可能性がある。現行ガイドの値を採用する。
  owner.materials.wood = (owner.materials.wood ?? 0) + 100;
  emitSound(state, "heal", { ...owner.pos });
  // リブート完了音（B-4・2026-11-27 Team B）：バンからの復活（リフトオフ）を
  // 音で知らせる。rebootFighter はリブート完了のコールバックからだけ
  // 呼ばれるため、ここで鳴らすのが完了時の音になる。チャンネル開始時の
  // "reboot-horn"（stepRebootInteract）とは別物。蘇生の "revive" は
  // チャンネル開始音だが、こちらは完了音。遠くまで聞こえるよう
  // リブートホーンと同じ 300m の減衰にする。
  emitSound(state, "reboot-complete", { ...owner.pos }, 1, REBOOT_HORN_MAX_DIST);
}

/**
 * 気力切れ・とどめによる完全ダウン（2026-11-26 A班）。
 * ダウン状態を解いてから handleDeath を forceFull で呼ぶ。
 * forceFull が無いと handleDeath が再度ダウンに入ってしまうため必須。
 */
function completeDown(
  state: GameState,
  victim: FighterState,
  killer: FighterState | null,
  weaponName: string,
): void {
  victim.downed = false;
  victim.bleedoutLeft = 0;
  victim.downedInvulnUntil = 0;
  handleDeath(state, victim, killer, weaponName, undefined, true);
}

/** 倒れたファイターの後処理：武器ドロップ・キルフィード・勝敗判定。 */
function handleDeath(
  state: GameState,
  victim: FighterState,
  killer: FighterState | null,
  weaponName: string,
  /** killer が null のときのキルフィード表示（省略時は "ストーム"）。 */
  killerLabel?: string,
  /**
   * true = ダウン（DBNO）に入らず即・完全ダウンにする（2026-11-26 A班）。
   * 気力切れ（completeDown）から呼ぶときに使う。ダウン中の者が
   * とどめを刺された場合も downed=true のため DBNO 分岐に入らない。
   */
  forceFull?: boolean,
): void {
  // ダウン（DBNO）分岐：条件を満たせば即死せずダウンに入る。
  // 呼び出し元（ストーム・落下）が alive=false を先に立てていても
  // enterDowned が alive=true に戻す。キルフィード・ドロップ・
  // 勝敗判定は完全ダウン時まで行わない（この分岐では return する）。
  if (!forceFull && victim.downed !== true && dbnoEligible(state, victim)) {
    enterDowned(state, victim);
    return;
  }
  // 完全ダウン：保存したダウン時シールドを消す（C-3）。
  // リブート復活はシールド0のまま（rebootFighter が 0 にする）。
  savedShield.delete(victim);
  // S-4：完全ダウンしたら温存していたリブート進捗は消す。
  rebootProgress.delete(victim);
  victim.hp = 0;
  victim.alive = false;
  victim.downed = false;
  victim.bleedoutLeft = 0;
  victim.downedInvulnUntil = 0;
  victim.gliding = false;
  victim.grounded = true;
  victim.vy = 0;
  victim.healingLeft = 0;
  victim.healingKind = null;
  // キル確定音：倒したのがプレイヤーなら鳴らす（1v1 も含む）。
  // エモート #15：撃った本人へのフィードバック音のため、倒した敵の位置
  // ではなく撃った本人（プレイヤー）の位置で、距離減衰なしに鳴らす。
  if (killer === state.player) {
    emitSound(state, "kill", { ...killer.pos }, 1, FEEDBACK_SOUND_MAX_DIST);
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
      material: mat,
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
  // ビクトリークラウンを落とす（2102 #1・本家仕様）。
  // インベントリの枠は取らないためスロット操作は不要。落としたクラウンは
  // 誰でも拾え、60秒で消滅する（stepVictoryCrowns）。1v1 ではそもそも
  // クラウンを持たないためここには来ない。
  if (victim.hasCrown === true) {
    victim.hasCrown = false;
    const crown: VictoryCrownDrop = {
      id: state.nextId++,
      pos: { x: victim.pos.x, y: victim.pos.y + 0.5, z: victim.pos.z },
      ownerId: victim.id,
      ownerName: victim.name,
      expiresAt: state.time + CROWN_EXPIRE_SECONDS,
    };
    state.crownDrops.push(crown);
  }
  // リブートカードを落とす（DBNO・2026-11-26 A班）。
  // チームモードでチームに属する者が完全ダウンしたときだけ。
  // ソロ（teamId=0）・敵ボットはカードを落とさない。
  // 所持していたカード（他人の分）は失われる（本家は所持者の死亡で
  // カードも落ちるが、xcord では追跡を簡略化して消滅させる。報告書に明記）。
  victim.rebootCards = [];
  if (state.teamSize > 1 && (victim.teamId ?? 0) !== 0) {
    const card: RebootCard = {
      id: state.nextId++,
      pos: { x: victim.pos.x, y: victim.pos.y + 0.5, z: victim.pos.z },
      ownerId: victim.id,
      ownerName: victim.name,
      expiresAt: state.time + REBOOT_CARD_EXPIRE_SECONDS,
    };
    state.rebootCards.push(card);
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
    // クラウン所持中のキルはボーナス XP の対象（2102 #1）。
    // stats.crownKills は stats.kills の内数。
    if (killer === state.player && killer.hasCrown === true) {
      state.stats.crownKills = (state.stats.crownKills ?? 0) + 1;
    }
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
  // A-4・2026-11-27 Team A：味方ボットを作らないため、チームモードでも
  // aliveAllies は常に空になり、この分岐はソロと同一の挙動になる。
  if (victim === state.player) {
    if (aliveAllies(state).length > 0) {
      state.stats.placement = teamPlacement(state);
      return;
    }
    const placement = teamPlacement(state);
    state.stats.placement = placement;
    state.phase = "ended";
    saveMatchResult(false, state.stats.kills, placement, {
      hadCrown: state.player.hasCrown === true,
      mode: state.mode,
    });
    return;
  }
  if (!playerTeamAlive(state)) {
    const placement = teamPlacement(state);
    state.stats.placement = placement;
    state.phase = "ended";
    saveMatchResult(false, state.stats.kills, placement, {
      hadCrown: state.player.hasCrown === true,
      mode: state.mode,
    });
    return;
  }
  if (aliveTeamCount(state) === 1) {
    state.winnerId = state.player.id;
    state.phase = "ended";
    state.stats.placement = 1;
    saveMatchResult(true, state.stats.kills, 1, {
      hadCrown: state.player.hasCrown === true,
      mode: state.mode,
    });
  }
}

/** バス移動と自動降下。バスが飛んでいる間だけ進む。 */
function stepBus(state: GameState, dt: number): void {
  const riders = allFighters(state).filter(
    (f) =>
      f.alive &&
      !f.gliding &&
      !f.skydiving &&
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
    // エモート #1：ボットもまず自由落下（スカイダイビング）に入る。
    // グライダーは stepSkydiving の自動展開（地面の約100m上）で開く。
    if (f.isBot && t >= botDropT(f)) {
      f.skydiving = true;
      f.skydivingSource = "bus";
      f.gliding = false;
      f.grounded = false;
      f.vy = 0;
      // ゼロビルド：バスから降りた時点でオーバーシールドのチャージ開始。
      overshieldRegenAt.set(f, state.time);
      continue;
    }
    f.pos.x = state.busPos.x;
    f.pos.y = state.busPos.y;
    f.pos.z = state.busPos.z;
    f.vy = 0;
  }
  if (state.busT >= 1) {
    // バス終端：残っている者は全員自由落下で降りる（エモート #1）。
    for (const f of allFighters(state)) {
      if (f.alive && !f.gliding && !f.skydiving && !f.grounded) {
        f.skydiving = true;
        f.skydivingSource = "bus";
        f.gliding = false;
        f.grounded = false;
        // ゼロビルド：バスから降りた時点でオーバーシールドのチャージ開始。
        overshieldRegenAt.set(f, state.time);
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
  // グライダー中の壁すり抜け防止（2026-11-27 Team B）：
  // 地上移動と同じ resolveBuildingWallCollision（建物の壁）・
  // resolvePieceCollision（建築ピースの壁／階段）で押し出す。
  // グライダーは最大 12m/s で 1ティックに最大 1.2m 進むため、薄い建物の
  // 壁を 1ティックで通り抜けることがある。0.4m 刻みに分割して毎回
  // 押し出すことでトンネリングを防ぐ（1ティック最大 3 分割）。
  // 床・屋根は水平方向は遮らないため対象外（地上移動と同じ扱い）。
  const glideDist = forwardSpeed * dt;
  const glideSubSteps = Math.max(1, Math.ceil(glideDist / 0.4));
  for (let i = 0; i < glideSubSteps; i++) {
    const prevX = f.pos.x;
    const prevZ = f.pos.z;
    f.pos.x = clamp(
      f.pos.x + (fw.x * glideDist) / glideSubSteps,
      -MAP_BOUND,
      MAP_BOUND,
    );
    f.pos.z = clamp(
      f.pos.z + (fw.z * glideDist) / glideSubSteps,
      -MAP_BOUND,
      MAP_BOUND,
    );
    resolveBuildingWallCollision(state, f, prevX, prevZ);
    resolvePieceCollision(state, f, prevX, prevZ);
  }
  // C-2・2026-11-27 Team C：床・屋根への垂直すり抜け防止。下降中に
  // 横切った上面（床・屋根・階段・建物の屋根）に着地する。通常落下と
  // 同じ landingSurface（prevY→newY の区間判定）を使うため、1ティックの
  // 降下量が大きくても上面を飛び越えない。上面より下を飛んでいる場合
  // （床の下をくぐる）は topY > prevY のため着地しない（誤スナップなし）。
  const prevY = f.pos.y;
  f.pos.y -= fallSpeed * dt;
  const groundY = state.world.heightAt(f.pos.x, f.pos.z);
  const surf = landingSurface(state, f, prevY, f.pos.y, groundY);
  if (surf) {
    const landY = mantleTopYAt(surf, f.pos.x, f.pos.z);
    f.pos.y = landY;
    f.gliding = false;
    f.grounded = true;
    f.vy = 0;
    fallPeakY.delete(f);
    // 着地した上面に立ち続ける（歩行時の足場維持と同じ）。
    standSurface.set(f, surf);
    // グライダー着地で連続ジャンプの連鎖を解消する（1702 #7）。
    bunnyJumpCount.set(f, 0);
    bunnyJumpMult.set(f, 1);
    bunnyLastLandAt.set(f, state.time);
    // グライダーからの着地音（1902 #4：柔らかい音・音量0.5）。
    emitSound(state, "land", { ...f.pos }, 0.5);
    if (f === state.player && state.phase === "bus") {
      state.phase = "playing";
    }
    return;
  }
  if (f.pos.y <= groundY) {
    f.pos.y = groundY;
    f.gliding = false;
    f.grounded = true;
    f.vy = 0;
    fallPeakY.delete(f);
    // グライダー着地で連続ジャンプの連鎖を解消する（1702 #7）。
    bunnyJumpCount.set(f, 0);
    bunnyJumpMult.set(f, 1);
    bunnyLastLandAt.set(f, state.time);
    // グライダーからの着地音（1902 #4：柔らかい音・音量0.5）。
    emitSound(state, "land", { ...f.pos }, 0.5);
    if (f === state.player && state.phase === "bus") {
      state.phase = "playing";
    }
  }
}

/**
 * グライダーを展開する（エモート #1・#2・2026-11-26 Team B）。
 * 自由落下（スカイダイビング）からグライダー降下へ移る。展開音を鳴らす。
 */
function deployGlider(state: GameState, f: FighterState): void {
  f.skydiving = false;
  f.skydivingSource = undefined;
  f.gliding = true;
  f.vy = 0;
  fallPeakY.delete(f);
  emitSound(state, "glider-deploy", { ...f.pos });
}

/**
 * 自由落下（スカイダイビング。エモート #1・2026-11-26 Team B）。
 * バス・ランチパッドから降りた直後の状態。グライダーは展開していない。
 * 降下速度は最大 12.75m/s（本家 Wiki「Movement」Skydiving節）、
 * 前進は 4m/s（設計値）。グライダーはジャンプで手動展開するか、
 * 地面の約100m上（ランチパッド／リフトからは35m）で自動展開する。
 * ボットは手動展開しないため自動展開の高さで開く。
 * グライダー無しで着地した場合は落下ダメージを受ける（fallPeakY で測る）。
 */
function stepSkydiving(state: GameState, f: FighterState, dt: number): void {
  f.yaw = f.input.yaw;
  const groundY = state.world.heightAt(f.pos.x, f.pos.z);
  // 手動展開：ジャンプでグライダーを開く（BR・ゼロビルド共通。
  // エモート #2：ランチパッドからの再展開もここで開く）。
  if (f.input.jump) {
    deployGlider(state, f);
    return;
  }
  // 自動展開：地面の約100m上（ランチパッドからは35m）。
  const autoH =
    f.skydivingSource === "launchpad"
      ? LAUNCHPAD_AUTO_DEPLOY_HEIGHT
      : GLIDER_AUTO_DEPLOY_HEIGHT;
  if (f.pos.y - groundY <= autoH) {
    deployGlider(state, f);
    return;
  }
  // 自由落下：重力で加速し、最大 12.75m/s で落下する。前進は 4m/s。
  fallPeakY.set(f, Math.max(fallPeakY.get(f) ?? f.pos.y, f.pos.y));
  f.vy = Math.max(f.vy - 25 * dt, -SKYDIVE_MAX_FALL_SPEED);
  const fw = forwardOf(f.yaw);
  f.pos.x = clamp(
    f.pos.x + fw.x * SKYDIVE_FORWARD_SPEED * dt,
    -MAP_BOUND,
    MAP_BOUND,
  );
  f.pos.z = clamp(
    f.pos.z + fw.z * SKYDIVE_FORWARD_SPEED * dt,
    -MAP_BOUND,
    MAP_BOUND,
  );
  const prevY = f.pos.y;
  f.pos.y += f.vy * dt;
  // 床・屋根への垂直すり抜け防止（グライダー C-2 と同じ landingSurface）。
  // 下降中に横切った上面（床・屋根・階段・建物の屋根）に着地する。
  // 上面より下を飛んでいる場合（床の下をくぐる）は topY > prevY のため
  // 着地しない（誤スナップなし）。地形着地と同じく落下ダメージを受ける。
  const surf = landingSurface(state, f, prevY, f.pos.y, groundY);
  if (surf) {
    const landY = mantleTopYAt(surf, f.pos.x, f.pos.z);
    const peak = fallPeakY.get(f);
    fallPeakY.delete(f);
    f.pos.y = landY;
    f.skydiving = false;
    f.skydivingSource = undefined;
    f.grounded = true;
    f.vy = 0;
    // 着地した上面に立ち続ける（歩行時の足場維持と同じ）。
    standSurface.set(f, surf);
    bunnyJumpCount.set(f, 0);
    bunnyJumpMult.set(f, 1);
    bunnyLastLandAt.set(f, state.time);
    emitSound(state, "land", { ...f.pos }, 0.5);
    if (peak !== undefined) {
      applyFallDamage(state, f, peak - landY);
    }
    if (f === state.player && state.phase === "bus") {
      state.phase = "playing";
    }
    return;
  }
  if (f.pos.y <= groundY) {
    const peak = fallPeakY.get(f);
    fallPeakY.delete(f);
    f.pos.y = groundY;
    f.skydiving = false;
    f.skydivingSource = undefined;
    f.grounded = true;
    f.vy = 0;
    bunnyJumpCount.set(f, 0);
    bunnyJumpMult.set(f, 1);
    bunnyLastLandAt.set(f, state.time);
    emitSound(state, "land", { ...f.pos }, 0.5);
    if (peak !== undefined) {
      applyFallDamage(state, f, peak - groundY);
    }
    if (f === state.player && state.phase === "bus") {
      state.phase = "playing";
    }
  }
}

/**
 * 落下ダメージ：着地時の落下距離で決まる。シールドではなく体力に直接入る。
 * 15m から開始・最小 10HP、24m で 100 ダメージ（致命傷）。間は線形。
 * 24m はクラシック値（C-2・2026-11-27 Team C。2018年実測 19.2m→49・
 * 23m→98 から逆算した傾き約10/m。現行 Wiki の約30mとは食い違うが
 * xcord のリブート仕様全体が v8.30準拠のためクラシックを採用）。
 * 注：2026年のアップデート（40.40）でアンランクのバトルロワイヤルでは
 * 致命的落下ダメージが廃止され、どんな高さでも HP1 で生き残る仕様になった
 * との報告がある。今回は古典的な仕様（致命傷あり）で実装する。
 */
function applyFallDamage(state: GameState, f: FighterState, dist: number): void {
  // 浮動小数点の丸めで 15.0m ちょうどが 14.9999999… になることがあるため、
  // 境界判定には 1e-6m の許容を入れる（ゲーム上の影響は無視できる）。
  if (dist < FALL_DAMAGE_START_DIST - 1e-6) return;
  // ダウン直後の無敵：落下ダメージも受けない（0302調査の追加指示）。
  if (f.downed === true && (f.downedInvulnUntil ?? 0) > state.time) return;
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
  // マップ #19：屋根が壊れていたら屋根上面には立てない（地面の高さにする）。
  const bi = state.world.buildings.indexOf(b);
  const roofDestroyed = state.buildingParts.some(
    (p) => p.buildingIndex === bi && p.kind === "roof" && p.destroyed,
  );
  const topY = roofDestroyed ? baseY : baseY + b.floors * 3.2;
  return {
    topY,
    minX: b.x - hx,
    maxX: b.x + hx,
    minZ: b.z - hz,
    maxZ: b.z + hz,
  };
}

/**
 * 上面の高さを位置ごとに返す（B-2・B-3・2026-11-27 Team C）。
 * 平らな面（建物の屋根・床ピース）は topY のまま。階段は斜面式、
 * 屋根はピラミッド式で高さを返す。中心は足場範囲の中心から求める。
 * 階段：topY = lowY + 2 + u（u = (P-C)・上り方向、-2..+2。低い端で
 * level*4、高い端で level*4+4）。屋根：topY = apexY - 1.5 *
 * (max(|dx|,|dz|)/2)（中心で +1.5、端で +0）。
 */
export function mantleTopYAt(surf: MantleSurface, x: number, z: number): number {
  if (surf.slope) {
    const cx = (surf.minX + surf.maxX) / 2;
    const cz = (surf.minZ + surf.maxZ) / 2;
    const u = (x - cx) * surf.slope.dirX + (z - cz) * surf.slope.dirZ;
    return surf.slope.lowY + 2 + u;
  }
  if (surf.pyramid) {
    const cx = (surf.minX + surf.maxX) / 2;
    const cz = (surf.minZ + surf.maxZ) / 2;
    const m = Math.max(Math.abs(x - cx), Math.abs(z - cz));
    return surf.pyramid.apexY - 1.5 * (m / 2);
  }
  return surf.topY;
}

/**
 * 建築ピースの上面（P4・マントル用）。壁は 1段分（4m）、床は描画の
 * 薄板上面（+2.15m）に合わせる。階段は斜面（B-2）、屋根はピラミッド
 * （B-3）で、上面の高さは mantleTopYAt で位置ごとに求める（topY は
 * 最大値として残す）。pieceId は破壊時の足場無効化（B-6）用。
 */
function pieceSurface(state: GameState, p: BuildPiece): MantleSurface {
  const baseY = state.world.heightAt(p.gx * 4, p.gz * 4);
  const cx = p.gx * 4;
  const cz = p.gz * 4;
  const surf: MantleSurface = {
    topY:
      baseY +
      p.level * 4 +
      (p.type === "floor"
        ? 2.15
        : p.type === "roof"
          ? 1.5
          : 4),
    minX: cx - 2,
    maxX: cx + 2,
    minZ: cz - 2,
    maxZ: cz + 2,
    pieceId: p.id,
  };
  if (p.type === "stair") {
    // 階段の上り方向は facing 方向（前方ベクトル (-sin, -cos)。
    // Team B の B-4 と共有する約束。facing 未設定時は 0（-Z 方向へ上る）。
    const facing = p.facing ?? 0;
    surf.slope = {
      dirX: -Math.sin(facing),
      dirZ: -Math.cos(facing),
      lowY: baseY + p.level * 4,
    };
  } else if (p.type === "roof") {
    surf.pyramid = { apexY: baseY + p.level * 4 + 1.5 };
  }
  return surf;
}

/**
 * ファイターの足元にある階段ピースの上面（B-2・2026-11-27 Team C）。
 * 地上を歩いていて階段の低い端に差しかかったときの乗り上がり用。
 * 足元に階段が無ければ null。床・屋根は対象外。
 */
function stairSurfaceUnderFeet(
  state: GameState,
  f: FighterState,
): MantleSurface | null {
  for (const p of state.pieces) {
    if (p.type !== "stair") continue;
    if (Math.abs(p.gx * 4 - f.pos.x) > 2 || Math.abs(p.gz * 4 - f.pos.z) > 2) {
      continue;
    }
    return pieceSurface(state, p);
  }
  return null;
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
  opts?: { minRise?: number; minDist?: number; maxDist?: number },
): MantleSurface | null {
  const feetY = f.pos.y;
  const fw = forwardOf(f.yaw);
  const minRise = opts?.minRise ?? 0.01;
  const minDist = opts?.minDist ?? 0;
  const maxDist = opts?.maxDist ?? MANTLE_REACH;
  let best: MantleSurface | null = null;
  let bestDist = Infinity;
  const consider = (surf: MantleSurface, dist: number, x: number, z: number): void => {
    // B-2・B-3：階段・屋根はその位置での上面の高さで判定する
    // （平らな面は topY と同じ）。サンプル点での高さで登れるか決まる。
    const topY = mantleTopYAt(surf, x, z);
    const rise = topY - feetY;
    if (rise <= minRise || rise > MANTLE_MAX_HEIGHT) return;
    if (dist < minDist - 1e-9 || dist > maxDist + 1e-9) return;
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
        consider(surf, d, x, z);
      }
    }
    for (const p of state.pieces) {
      if (Math.abs(p.gx * 4 - x) > 3 || Math.abs(p.gz * 4 - z) > 3) continue;
      const surf = pieceSurface(state, p);
      if (x < surf.minX || x > surf.maxX || z < surf.minZ || z > surf.maxZ) {
        continue;
      }
      consider(surf, d, x, z);
    }
  }
  return best;
}

/**
 * 落下中に上面を横切ったか（P4・マントルの対になる着地処理）。
 * prevY（1ティック前の足元）から newY（今の足元）の間に上面があり、
 * かつ上面がその場所の地形より高い場合に、最も高い上面を返す。
 * 屋根の上に落ちたら屋根の上に立つ。グライダー着地もここを使う
 * （C-2・2026-11-27 Team C：stepGliding から呼ぶようになった）。
 * スカイダイビング着地もここを使う（小件フォローアップ・2026-11-27 Team A：
 * stepSkydiving から呼ぶようになった）。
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
    // B-2・B-3：階段・屋根はファイターの位置での上面の高さで判定する。
    const topY = mantleTopYAt(surf, f.pos.x, f.pos.z);
    if (topY <= groundY) return; // 地形に埋もれた上面は無視する。
    if (topY > prevY + 1e-6 || topY < newY - 1e-6) return;
    if (!best || topY > mantleTopYAt(best, f.pos.x, f.pos.z)) best = surf;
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
 * 壁の当たり判定（Chapter 6 用）。建物の側面と建築した壁ピースを壁とみなす。
 * dir 方向へ maxDist まで進み、最初に当たった壁の面を返す。法線は壁から
 * プレイヤー側へ向く単位ベクトル（AABB の面から決める近似）。
 * 壁の上面が足元 + 0.5m より低いもの（低い段差・ポーチ等）は壁とみなさない。
 * 注：エンジンには壁の衝突判定が元々ないため、面の向きは AABB 近似。
 * 回転した建物では法線が最大で回転分ずれる（報告書に明記）。
 */
function findWallInDir(
  state: GameState,
  f: FighterState,
  dirX: number,
  dirZ: number,
  maxDist: number,
): { nx: number; nz: number; dist: number; topY: number } | null {
  const len = Math.hypot(dirX, dirZ);
  if (len < 1e-9) return null;
  const dx = dirX / len;
  const dz = dirZ / len;
  const feetY = f.pos.y;
  const faceNormal = (
    px: number,
    pz: number,
    minX: number,
    maxX: number,
    minZ: number,
    maxZ: number,
  ): { nx: number; nz: number } => {
    const cx = (minX + maxX) / 2;
    const cz = (minZ + maxZ) / 2;
    const hx = Math.max(0.01, (maxX - minX) / 2);
    const hz = Math.max(0.01, (maxZ - minZ) / 2);
    const rx = (px - cx) / hx;
    const rz = (pz - cz) / hz;
    return Math.abs(rx) >= Math.abs(rz)
      ? { nx: rx >= 0 ? 1 : -1, nz: 0 }
      : { nx: 0, nz: rz >= 0 ? 1 : -1 };
  };
  for (let t = 0.15; t <= maxDist + 1e-9; t += 0.15) {
    const px = f.pos.x + dx * t;
    const pz = f.pos.z + dz * t;
    for (const b of state.world.buildings) {
      const surf = buildingSurface(state, b);
      if (surf.topY <= feetY + 0.5) continue;
      if (
        px < surf.minX - 0.02 ||
        px > surf.maxX + 0.02 ||
        pz < surf.minZ - 0.02 ||
        pz > surf.maxZ + 0.02
      ) {
        continue;
      }
      const n = faceNormal(px, pz, surf.minX, surf.maxX, surf.minZ, surf.maxZ);
      return { nx: n.nx, nz: n.nz, dist: t, topY: surf.topY };
    }
    for (const p of state.pieces) {
      if (p.type !== "wall") continue;
      if (Math.abs(p.gx * 4 - px) > 3 || Math.abs(p.gz * 4 - pz) > 3) continue;
      const surf = pieceSurface(state, p);
      if (surf.topY <= feetY + 0.5) continue;
      if (
        px < surf.minX - 0.02 ||
        px > surf.maxX + 0.02 ||
        pz < surf.minZ - 0.02 ||
        pz > surf.maxZ + 0.02
      ) {
        continue;
      }
      const n = faceNormal(px, pz, surf.minX, surf.maxX, surf.minZ, surf.maxZ);
      return { nx: n.nx, nz: n.nz, dist: t, topY: surf.topY };
    }
  }
  return null;
}

/**
 * レッジジャンプの段差判定（Chapter 6 用）。前方 LEDGE_JUMP_LOOKAHEAD m
 * 先に段差があれば true。足場（屋根・ピース上面）の上に立っているときは
 * その端、地面の上では地形の落差で判定する。
 */
function findLedgeAhead(state: GameState, f: FighterState): boolean {
  const fw = forwardOf(f.yaw);
  const ax = f.pos.x + fw.x * LEDGE_JUMP_LOOKAHEAD;
  const az = f.pos.z + fw.z * LEDGE_JUMP_LOOKAHEAD;
  const surf = standSurface.get(f);
  if (surf) {
    const m = STAND_EDGE_MARGIN;
    return (
      ax < surf.minX - m ||
      ax > surf.maxX + m ||
      az < surf.minZ - m ||
      az > surf.maxZ + m
    );
  }
  const aheadY = state.world.heightAt(ax, az);
  return f.pos.y - aheadY >= LEDGE_JUMP_MIN_DROP;
}

/** 水平方向の押し出しを設定する（ウォールキック・レッジジャンプ用）。 */
function addCh6Impulse(
  state: GameState,
  f: FighterState,
  x: number,
  z: number,
  durationSec: number,
): void {
  ch6Impulse.set(f, { x, z, until: state.time + durationSec });
}

/** 水平方向の押し出しを適用する（期限切れなら消す）。 */
function applyCh6Impulse(
  state: GameState,
  f: FighterState,
  dt: number,
  bound: number,
): void {
  const imp = ch6Impulse.get(f);
  if (!imp) return;
  if (state.time >= imp.until) {
    ch6Impulse.delete(f);
    return;
  }
  f.pos.x = clamp(f.pos.x + imp.x * dt, -bound, bound);
  f.pos.z = clamp(f.pos.z + imp.z * dt, -bound, bound);
}

/**
 * ウォールキック（Chapter 6 用）。空中でジャンプを押したとき、進行方向の
 * 壁に40°以上で近づいていれば壁を蹴って跳ぶ。最大 WALL_KICK_MAX_COUNT 回
 * までで、回数を重ねるほど初速・押し出しが弱くなる。
 * 呼出側で jumpPressed・空中・プレイヤーであることを確認済み。
 */
function tryWallKick(state: GameState, f: FighterState): boolean {
  const count = wallKickCount.get(f) ?? 0;
  if (count >= WALL_KICK_MAX_COUNT) return false;
  // 進行方向（入力がなければ向いている方向）。
  const fw = forwardOf(f.yaw);
  const rt = rightOf(f.yaw);
  const mx = clamp(f.input.moveX, -1, 1);
  const mz = clamp(f.input.moveZ, -1, 1);
  let ax = rt.x * mx + fw.x * mz;
  let az = rt.z * mx + fw.z * mz;
  const alen = Math.hypot(ax, az);
  if (alen < 0.1) {
    ax = fw.x;
    az = fw.z;
  } else {
    ax /= alen;
    az /= alen;
  }
  const wall = findWallInDir(state, f, ax, az, WALL_KICK_REACH);
  if (!wall) return false;
  // 壁への接近角：進行方向と壁面のなす角が40°以上
  // （= 法線方向への成分が sin(40°) 以上）。壁に沿って走っているだけ
  // （平行に近い）場合は蹴れない。
  const intoWall = -(ax * wall.nx + az * wall.nz);
  if (intoWall < WALL_KICK_MIN_APPROACH) return false;
  const next = count + 1;
  const mult = 1 - WALL_KICK_DECAY_PER_KICK * (next - 1);
  wallKickCount.set(f, next);
  wallScramble.delete(f);
  f.vy = JUMP_SPEED * mult;
  addCh6Impulse(
    state,
    f,
    wall.nx * WALL_KICK_PUSH_SPEED * mult,
    wall.nz * WALL_KICK_PUSH_SPEED * mult,
    WALL_KICK_PUSH_DURATION,
  );
  // 蹴った高さを新たな落下起点にする（古いピークで落下ダメージを測らない）。
  fallPeakY.set(f, f.pos.y);
  ch6LastAction.set(f, { action: "wallKick", at: state.time });
  emitSound(state, "jump", { ...f.pos });
  return true;
}

/**
 * ウォールスクランブル開始（Chapter 6 用）。空中でジャンプを押したとき、
 * 正面の壁に前進しながら近づいていれば壁を短時間駆け上がる。
 * 呼出側で jumpPressed・空中・プレイヤーであることを確認済み。
 */
function tryWallScramble(state: GameState, f: FighterState): boolean {
  if ((f.input.moveZ ?? 0) <= 0.05) return false;
  const fw = forwardOf(f.yaw);
  const wall = findWallInDir(state, f, fw.x, fw.z, WALL_SCRAMBLE_REACH);
  if (!wall) return false;
  // 正面の壁：向いている方向と壁面法線の向きが45°以内（= ほぼ正面）。
  const faceOn = -(fw.x * wall.nx + fw.z * wall.nz);
  if (faceOn < WALL_SCRAMBLE_MIN_FACE_ON) return false;
  wallScramble.set(f, {
    startY: f.pos.y,
    until: state.time + WALL_SCRAMBLE_MAX_TIME,
    nx: wall.nx,
    nz: wall.nz,
  });
  f.vy = WALL_SCRAMBLE_CLIMB_SPEED;
  ch6LastAction.set(f, { action: "wallScramble", at: state.time });
  emitSound(state, "jump", { ...f.pos });
  return true;
}

/**
 * ロールランディング（Chapter 6 用）。高い所からの落下で、着地直前に
 * ジャンプキーを押した（受付窓内）か押しっぱなしにしていれば前転し、
 * スタミナを上限の約1/6回復する。落下ダメージはそのまま受ける（本家通り）。
 * 描画は既存のスライド姿勢を流用する（新規アセットなし）。
 */
function tryRollLanding(
  state: GameState,
  f: FighterState,
  fallDist: number,
): boolean {
  if (f.downed || f.gliding) return false;
  if (fallDist < ROLL_LANDING_MIN_FALL) return false;
  const pressedAt = jumpPressedAt.get(f);
  const pressedRecently =
    pressedAt !== undefined &&
    state.time - pressedAt <= ROLL_LANDING_JUMP_WINDOW;
  const held = !!f.input.jump;
  if (!pressedRecently && !held) return false;
  f.stamina = Math.min(
    STAMINA_MAX,
    (f.stamina ?? STAMINA_MAX) + ROLL_LANDING_STAMINA_RESTORE,
  );
  rollUntil.set(f, state.time + ROLL_LANDING_DURATION);
  ch6LastAction.set(f, { action: "roll", at: state.time });
  f.sliding = true;
  f.crouching = false;
  slideSpeed.set(f, Math.max(slideSpeed.get(f) ?? 0, SPRINT_SPEED));
  return true;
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
  // Chapter 6 用のジャンプエッジ検出（jump はレベル入力のため、エンジン側で
  // 立ち上がりを取る。FortniteGame.tsx の変更は不要）。
  const prevJump = jumpPrev.get(f) ?? false;
  const jumpPressed = !!input.jump && !prevJump;
  jumpPrev.set(f, !!input.jump);
  if (jumpPressed) jumpPressedAt.set(f, state.time);
  // Chapter 6 はプレイヤーのみ（ボットへの適用は不要）。
  const isCh6Player = f === state.player && !f.isBot && !f.downed;
  // このティック開始時の水平位置（スクランブル中の水平固定用）。
  const entryX = f.pos.x;
  const entryZ = f.pos.z;
  // 武器切替（1..6。6 = つるはし専用スロット。1102 #10）。
  // 切替時に装備時間を設定する（1102 #3・ダブルポンプ封じ）：
  // 切り替え先の武器の装備時間だけ発射できない。つるはしへの切替は即時。
  if (input.slot >= 1 && input.slot <= 6) {
    const next = input.slot - 1;
    if (next !== f.currentSlot) {
      f.currentSlot = next;
      // 装備・持ち替え音（0502 #6）：キー／ホイール／ボットの切替すべてを
      // この1か所で拾う。位置付きで排出し、UI 側で距離減衰・パンする。
      emitSound(state, "weapon-equip", { ...f.pos });
      const inst = f.slots[next];
      f.equipUntil =
        inst && next !== PICKAXE_SLOT_INDEX
          ? state.time + (EQUIP_TIME_BY_KIND[getWeapon(inst.defId).kind] ?? 0)
          : 0;
    }
  }
  if (input.buildPiece) f.selectedPiece = input.buildPiece;
  // A-13：建築モードで R（rotateBuild パルス）を押すとピースを 90°ずつ回転する。
  // 戦闘中は pressCode 側がリロードにするため、ここには建築モード中の
  // パルスだけが届く。配置時の facing への反映は fortniteBuild.ts 側の
  // 対応が必要なため次回以降。ここでは回転状態の記録まで。
  if (input.rotateBuild && f.buildMode) {
    f.buildRotation = ((((f.buildRotation ?? 0) + 1) % 4) + 4) % 4;
  }
  if (input.buildMaterial) f.selectedMaterial = input.buildMaterial;
  if (state.mode === "zeroBuild") {
    // ゼロビルド：建築は完全に無効（Qキーの建築モード切替を弾く）。
    // ボットが toggleBuild を送ってきてもここで無効化する。
    f.buildMode = false;
  } else if (input.toggleBuild) {
    const wasBuildMode = f.buildMode;
    f.buildMode = !f.buildMode;
    // A-8：建築モードから武器に戻るとき、現在の武器がショットガンなら
    // 装備時間（EQUIP_TIME_BY_KIND のショットガン値 0.5秒）がかかる
    // （本家 v3.5 の装備時間。建築モードに入るときは何もしない）。
    if (wasBuildMode && !f.buildMode) {
      const cur = currentWeapon(f);
      if (cur && cur.def.kind === "shotgun") {
        f.equipUntil = state.time + EQUIP_TIME_BY_KIND.shotgun;
      }
    }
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

  // 照準（ADS）：input.aiming を反映する。ただし A-6：スコープ武器の
  // リロード中（reloadingUntil > state.time）は ADS できない（本家仕様）。
  // リロード開始時に ADS が解除されるのもこの判定でカバーする。
  // 0702 #1（2026-11-27 Team A）：空中では ADS できない（本家 Wiki
  // 「Movement」状態表：Jumping / Falling の Aim 欄は ✖）。接地中だけ
  // ADS になる。f.grounded は前ティックの値のため、ジャンプした
  // ティック自体は !jumpPressed で塞ぐ。着地したティックから ADS が
  // 復帰する（押し直し不要。本家の押し直し要否は未確認）。
  // 照準中はダッシュ不可（isSprinting が false を返す）ため、照準開始で
  // ダッシュが解除される。
  const aimWeapon = currentWeapon(f);
  const reloadingScoped =
    aimWeapon !== null &&
    isScopedWeapon(aimWeapon.def) &&
    aimWeapon.inst.reloadingUntil > state.time;
  f.aiming = !!input.aiming && f.grounded && !jumpPressed && !reloadingScoped;

  // ダッシュ判定（しゃがみトグル前の姿勢で見る。トグルでスライドに入る場合も
  // そのティックの速度はスライド側が決める）。ダウン中はダッシュ不可。
  // 移動系の設定（1702 #9 Force Jog）：オンのときプレイヤーはダッシュせず、
  // 歩行がジョグ（2m/s）になる（下の速度選択で上限を掛ける）。
  // ボットには適用しない。
  const moveOpts = movementSettings();
  const forceJogActive = f === state.player && moveOpts.forceJog;
  const sprinting = isSprinting(state, f) && !f.downed && !forceJogActive;
  // A-12：ダッシュでリロードをキャンセル（設定 sprintCancelsReloading
  // オン・既定オフのときだけ）。ダッシュ開始エッジ（前ティック非ダッシュ→
  // 今ティックダッシュ）で現在スロットのリロードをクリアする。
  const wasSprint = wasSprinting.get(f) ?? false;
  wasSprinting.set(f, sprinting);
  if (sprinting && !wasSprint && moveOpts.sprintCancelsReloading) {
    const inst = f.slots[f.currentSlot];
    if (inst) inst.reloadingUntil = 0;
  }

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
    // 斜面効果（0702 #3）：スライド方向の地形勾配で減速を変える。
    // 進行方向は入力方向（無入力なら正面）。下り（勾配が負）で減速が
    // 緩み、上りで強まる。平地では倍率 1 で現行値と同一。
    const smx = clamp(input.moveX, -1, 1);
    const smz = clamp(input.moveZ, -1, 1);
    let dirX: number;
    let dirZ: number;
    if (Math.hypot(smx, smz) > 0.05) {
      const fw0 = forwardOf(f.yaw);
      const rt0 = rightOf(f.yaw);
      dirX = rt0.x * smx + fw0.x * smz;
      dirZ = rt0.z * smx + fw0.z * smz;
      const dl = Math.hypot(dirX, dirZ);
      dirX /= dl;
      dirZ /= dl;
    } else {
      const fw0 = forwardOf(f.yaw);
      dirX = fw0.x;
      dirZ = fw0.z;
    }
    const decayFactor = slideSlopeDecayFactor(state, f, dirX, dirZ);
    const sp = Math.max(
      0,
      (slideSpeed.get(f) ?? SPRINT_SPEED) -
        SLIDE_DECAY_PER_SEC * decayFactor * dt,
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

  // スライドの音（B-3・2026-11-27 Team B）：開始したティックに
  // "slide-start" を1回、継続中は 0.3秒ごとに "slide" を位置付きで排出する。
  // 遷移は WeakMap で覚える（ロール着地のスライドは stepMovement の外で
  // sliding が立つため、開始音は最大1ティック遅れて鳴る。報告書に明記）。
  // 落下音・エンジン音と同じ storm-tick 式の定期排出＋短い1回音の方式。
  const wasSliding = slideSoundWasSliding.get(f) ?? false;
  if (f.sliding && !wasSliding) {
    emitSound(state, "slide-start", { ...f.pos });
  }
  slideSoundWasSliding.set(f, f.sliding);
  if (f.sliding) {
    const lastSlide = slideSoundAt.get(f) ?? -Infinity;
    if (state.time - lastSlide >= SLIDE_SOUND_INTERVAL) {
      slideSoundAt.set(f, state.time);
      emitSound(state, "slide", { ...f.pos }, 0.5);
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
  // 1702 #9 Custom Diagonal Movement：プレイヤーだけ斜め入力の向きを変える
  // （既定 45°は無変換。ボットの入力は AI のものなので変えない）。
  if (f === state.player) {
    const d = applyDiagonalAngle(mx, mz, moveOpts.diagonalAngleDeg);
    mx = d.x;
    mz = d.z;
  }
  const len = Math.hypot(mx, mz);
  if (len > 1) {
    mx /= len;
    mz /= len;
  }
  // 速度：スライド > ダッシュ > 歩行（照準×0.55・しゃがみ×0.76）。
  // 発射中は isSprinting が false なので、撃ったそのティックから歩行速度になる。
  // 回復中はさらに ×0.6（1102 #5。スライド中は回復できないため、スライド速度には掛からない）。
  // 発射中・リロード中はさらに ×0.75（0702 #4。歩行中のみ）。
  let speed: number;
  if (f.downed) {
    // ダウン中は這い移動のみ（通常歩行の40%・2.4m/s。DBNO・2026-11-26 A班）。
    // ただし転がり中（A-3・2026-11-27 Team A：fortniteBots.ts が
    // downedRollUntil を立てる）はバースト速度で移動する。
    speed =
      (f.downedRollUntil ?? 0) > state.time
        ? DOWNED_ROLL_SPEED
        : WALK_SPEED * DOWNED_CRAWL_MULT;
  } else if (f.sliding) {
    speed = slideSpeed.get(f) ?? SPRINT_SPEED;
  } else if (sprinting) {
    speed = SPRINT_SPEED;
  } else {
    speed = WALK_SPEED;
    if (f.aiming) speed *= AIM_MOVE_MULT;
    if (f.crouching) speed *= CROUCH_MOVE_MULT;
    if (f.healingLeft > 0) speed *= HEAL_MOVE_MULT;
    // 発射中・リロード中の減速（0702 #4）：歩行中に銃を撃つ・リロード
    // すると ×0.75。つるはし振り（武器なし）は対象外。ダッシュ中は
    // この分岐に入らない（発射でダッシュ解除、リロード中のダッシュは継続）。
    const curW = currentWeapon(f);
    const firingWeapon = input.firing && curW !== null;
    const reloadingWeapon =
      curW !== null && curW.inst.reloadingUntil > state.time;
    if (firingWeapon || reloadingWeapon) speed *= FIRE_RELOAD_MOVE_MULT;
    // 1702 #9 Force Jog：移動速度をジョグ（2m/s）で頭打ちにする。
    // しゃがみジョグも Wiki では 2m/s のため、しゃがみ倍率を掛けた後で
    // min を取る形にし、しゃがみ・照準・回復のどの組合せでも 2m/s を超えない。
    if (forceJogActive) speed = Math.min(speed, JOG_SPEED);
  }
  // 連続ジャンプの減衰（1702 #7。出典なし・仮置き）：連鎖中は前進速度を
  // 落とす（空中も含む。スライド中・ダウン中は対象外）。
  if (!f.sliding && !f.downed) {
    speed *= bunnyJumpMult.get(f) ?? 1;
  }
  const fw = forwardOf(f.yaw);
  const rt = rightOf(f.yaw);
  // クリエの島は 400×400m（±200m）。BR は従来通り ±990m。
  const bound = state.mode === "creative" ? CREATIVE_ISLAND_HALF : MAP_BOUND;
  // 閉じたドアは移動を遮る（0702 #8）。ドアの面を横切る移動だったら
  // 移動前の位置に戻す。建物の壁自体も固体（2302 #1）で、壁との衝突は
  // 下の resolveBuildingWallCollision が押し出しで解消する
  // （ドアだけが固体だったのは過去の仕様）。
  const prevX = f.pos.x;
  const prevZ = f.pos.z;
  // A-1〜A-4：水平速度ベクトルで加速・減速する（旧式は毎ティック位置へ
  // 直接加算で、押した瞬間に最高速・離した瞬間に完全停止だった）。
  // 方向別の倍率：後退 ×0.85（A-4）・横移動 ×0.9（A-4）。空中は最高速
  // ×0.85・加速 ×0.6（A-3）。スライドは独自の減速（SLIDE_DECAY_PER_SEC）
  // があるため平滑化せず速度をそのまま使う。
  const dirMx = mx * STRAFE_MOVE_MULT;
  const dirMz = mz * (mz < 0 ? BACKWARD_MOVE_MULT : 1);
  const dirLen = Math.hypot(dirMx, dirMz);
  const nMx = dirLen > 1 ? dirMx / dirLen : dirMx;
  const nMz = dirLen > 1 ? dirMz / dirLen : dirMz;
  const airSpeed = f.grounded ? speed : speed * AIR_MAX_SPEED_MULT;
  const targetVel = {
    x: (rt.x * nMx + fw.x * nMz) * airSpeed,
    z: (rt.z * nMx + fw.z * nMz) * airSpeed,
  };
  let vel = horizontalVel.get(f) ?? { x: 0, z: 0 };
  if (f.sliding) {
    vel = { x: targetVel.x, z: targetVel.z };
  } else {
    const curLen = Math.hypot(vel.x, vel.z);
    const tgtLen = Math.hypot(targetVel.x, targetVel.z);
    let tau = tgtLen > curLen ? MOVE_ACCEL_TAU : MOVE_DECEL_TAU;
    if (!f.grounded) tau /= AIR_CONTROL_MULT;
    vel = approachHorizontalVelocity(vel, targetVel, dt, tau);
  }
  horizontalVel.set(f, vel);
  f.pos.x = clamp(f.pos.x + vel.x * dt, -bound, bound);
  f.pos.z = clamp(f.pos.z + vel.z * dt, -bound, bound);
  if (doorBlocksMove(state, f, prevX, prevZ)) {
    f.pos.x = prevX;
    f.pos.z = prevZ;
  }
  // ノックバック（1702 #4・スライドのキック）：押し出された向きへ
  // 移動し、指数関数的に減速する（0.3m/s 未満で終了）。
  const kb = knockbackVel.get(f);
  if (kb) {
    f.pos.x = clamp(f.pos.x + kb.x * dt, -bound, bound);
    f.pos.z = clamp(f.pos.z + kb.z * dt, -bound, bound);
    const decay = Math.exp(-dt / KNOCKBACK_DECAY_TAU);
    kb.x *= decay;
    kb.z *= decay;
    if (Math.hypot(kb.x, kb.z) < 0.3) knockbackVel.delete(f);
  }
  // Chapter 6 の水平押し出し（ウォールキック・レッジジャンプ）。
  applyCh6Impulse(state, f, dt, bound);
  // 建物の壁の当たり判定（2302 #1）：壁にめり込んでいたら壁の法線方向へ
  // 押し出す（壁に沿った滑りは残す）。ドア開口部（開いたドア）は通れる。
  // ノックバック・Chapter 6 押し出しの後にも呼ぶ（それらで壁に入らないため）。
  resolveBuildingWallCollision(state, f, prevX, prevZ);
  // 建築ピースの水平衝突（B-1・2026-11-27 Team C）：建てた壁・階段を
  // すり抜けられないようにする。床・屋根は薄いため対象外。
  resolvePieceCollision(state, f, prevX, prevZ);
  const groundY = state.world.heightAt(f.pos.x, f.pos.z);
  if (f.grounded) {
    // 足場（マントルで登った屋根・ピース上面）の維持。端から出たら落下開始。
    const surf = standSurface.get(f);
    let supportY = groundY;
    if (surf) {
      // B-6・2026-11-27 Team C：足場のピースが破壊されていたら落下する
      // （端から歩いて落ちたのと同じ扱い）。建物の上面（pieceId なし）
      // は破壊で消えないため対象外。
      if (
        surf.pieceId !== undefined &&
        !state.pieces.some((p) => p.id === surf.pieceId)
      ) {
        standSurface.delete(f);
        f.grounded = false;
        f.vy = 0;
        fallPeakY.set(f, f.pos.y);
      } else {
        const m = STAND_EDGE_MARGIN;
        if (
          f.pos.x >= surf.minX - m &&
          f.pos.x <= surf.maxX + m &&
          f.pos.z >= surf.minZ - m &&
          f.pos.z <= surf.maxZ + m
        ) {
          // B-2・B-3：階段・屋根はその位置での上面の高さで支える。
          supportY = Math.max(
            groundY,
            mantleTopYAt(surf, f.pos.x, f.pos.z),
          );
        } else {
          // 端から歩いて落ちた：次のティックから落下する。
          standSurface.delete(f);
          f.grounded = false;
          f.vy = 0;
          fallPeakY.set(f, f.pos.y);
        }
      }
    }
    // B-2・2026-11-27 Team C：階段の斜面への乗り上がり。地上を歩いて
    // いて足元の階段上面が足元より少しだけ高い（1.2m以内）場合は、
    // その上面に乗り上がる。これがないと斜面の低い端から歩いて登れず、
    // 階段が「通り抜けられる箱」のままになる。床・屋根は対象外
    // （床 +2.15m は 1.2m を超えるため歩いては登れない＝従来通り）。
    if (f.grounded && !standSurface.get(f)) {
      const stairSurf = stairSurfaceUnderFeet(state, f);
      if (stairSurf) {
        const stairTopY = mantleTopYAt(stairSurf, f.pos.x, f.pos.z);
        if (
          stairTopY > f.pos.y + 0.01 &&
          stairTopY <= f.pos.y + MANTLE_MAX_HEIGHT
        ) {
          standSurface.set(f, stairSurf);
          supportY = stairTopY;
        }
      }
    }
    if (f.grounded) {
      f.pos.y = supportY;
      // ダウン中はジャンプ不可（DBNO・2026-11-26 A班）。
      // ロールランディングの前転中もジャンプ不可（前転を優先する）。
      // しゃがみ中もジャンプ不可（1702 #2。Fortnite Wiki「Movement」状態表：
      // Crouching・Crouch Jogging・Crouch Running の Jump 欄はすべて ✖）。
      // スライド中は f.crouching が false のためジャンプできる
      // （同表 Sliding の Jump は ✓）。
      const rolling = (rollUntil.get(f) ?? -1) > state.time;
      if (input.jump && !f.downed && !rolling && !f.crouching) {
        // レッジジャンプ（Chapter 6）：ダッシュ中に段差際でジャンプを押すと
        // 通常より遠く・高く跳ぶ。立ち上がりエッジでのみ発動する。
        const ledge =
          isCh6Player && jumpPressed && sprinting && (input.moveZ ?? 0) > 0.05
            ? findLedgeAhead(state, f)
            : false;
        if (ledge) {
          f.vy = JUMP_SPEED * LEDGE_JUMP_VY_MULT;
          addCh6Impulse(
            state,
            f,
            fw.x * LEDGE_JUMP_PUSH_SPEED,
            fw.z * LEDGE_JUMP_PUSH_SPEED,
            LEDGE_JUMP_PUSH_DURATION,
          );
          ch6LastAction.set(f, { action: "ledgeJump", at: state.time });
        } else {
          f.vy = JUMP_SPEED;
        }
        f.grounded = false;
        // ジャンプの気配音（1902 #4：全ファイター・位置付き。UI側で距離減衰）。
        emitSound(state, "jump", { ...f.pos });
        // ジャンプでスライドは解除される（しゃがみ状態は維持）。
        f.sliding = false;
        slideSpeed.delete(f);
        // 足場から跳ぶ（上面に留まらない）。
        standSurface.delete(f);
        // ジャンプのスタミナ消費（1702 #6。出典なし・仮置き：1回 5）。
        // ゼロビルド＋つるはし所持中は無限スタミナのため消費しない。
        if (!infiniteStamina) {
          f.stamina = Math.max(
            0,
            (f.stamina ?? STAMINA_MAX) - JUMP_STAMINA_COST,
          );
        }
        // 連続ジャンプの連鎖（1702 #7。出典なし・仮置き）：着地から
        // 0.5秒以内のジャンプは連鎖を1増やし、前進速度の倍率を落とす。
        const lastLand = bunnyLastLandAt.get(f) ?? -Infinity;
        const chain =
          state.time - lastLand < BUNNY_CHAIN_WINDOW
            ? (bunnyJumpCount.get(f) ?? 0) + 1
            : 1;
        bunnyJumpCount.set(f, chain);
        bunnyJumpMult.set(
          f,
          Math.max(BUNNY_MIN_MULT, 1 - BUNNY_DECAY_PER_JUMP * (chain - 1)),
        );
      }
      // 連続ジャンプの連鎖リセット（1702 #7）：地上でジャンプせずに
      // 0.8秒いたら連鎖を解消し、前進速度を元に戻す。
      if (input.jump && !f.downed) {
        bunnyIdleSince.delete(f);
      } else {
        const idleSince = bunnyIdleSince.get(f);
        if (idleSince === undefined) {
          bunnyIdleSince.set(f, state.time);
        } else if (state.time - idleSince > BUNNY_RESET_AFTER) {
          bunnyJumpCount.set(f, 0);
          bunnyJumpMult.set(f, 1);
        }
      }
      // ハードル（0702 #2・Chapter 4式の自動ハードル）：
      // 地上でダッシュ中に前方の低い上面（0.3〜1.2m）があれば、
      // ジャンプなしで自動的に乗り上がる。マントルの判定を流用する。
      // Chapter 5 式（プロンプト＋ジャンプボタン発動）ではなく
      // Chapter 4 式（ダッシュするだけで自動発動）を選んだ。
      // 勢いは維持される（sprinting の判定は input.sprint を見続けるため
      // 次ティックもダッシュのまま。速度の変更はしない）。
      // ジャンプしたティック（grounded=false）は空中側のマントルに任せる。
      if (f.grounded && sprinting && (input.moveZ ?? 0) > 0.05 && !f.downed) {
        const hurdle = findMantleLedge(state, f, {
          minRise: HURDLE_MIN_HEIGHT,
          minDist: HURDLE_MIN_DIST,
          maxDist: HURDLE_MAX_DIST,
        });
        if (hurdle) {
          f.pos.y = mantleTopYAt(hurdle, f.pos.x, f.pos.z);
          standSurface.set(f, hurdle);
        }
      }
    }
  } else {
    // Chapter 6 移動アクション（プレイヤーのみ。空中でのジャンプ押下で発動）。
    let ch6SkipGravity = false;
    let ch6Acted = false;
    if (isCh6Player) {
      const scr = wallScramble.get(f);
      if (scr) {
        if (jumpPressed) {
          // スクランブル中のジャンプ → ウォールキック（本家通り）。
          ch6Acted = tryWallKick(state, f);
          if (!ch6Acted) wallScramble.delete(f);
        } else if (
          state.time >= scr.until ||
          f.pos.y - scr.startY >= WALL_SCRAMBLE_MAX_RISE
        ) {
          // 駆け上がりの上限（約1m・最長0.6秒）に達したら抜ける。
          // 水平位置は壁際のままにする（壁を通り抜けない）。
          wallScramble.delete(f);
          f.vy = 0;
          f.pos.x = entryX;
          f.pos.z = entryZ;
        } else {
          const fwS = forwardOf(f.yaw);
          const wallStill = findWallInDir(
            state,
            f,
            fwS.x,
            fwS.z,
            WALL_SCRAMBLE_REACH + 0.3,
          );
          if (!wallStill) {
            wallScramble.delete(f);
          } else {
            // 駆け上がり中：上昇を維持し、水平移動を止める（壁に張り付く）。
            f.vy = WALL_SCRAMBLE_CLIMB_SPEED;
            f.pos.x = entryX;
            f.pos.z = entryZ;
            ch6SkipGravity = true;
          }
        }
      } else if (jumpPressed && !f.gliding) {
        // 正面の壁ならスクランブル、側面の壁ならウォールキック。
        if (tryWallScramble(state, f)) {
          ch6Acted = true;
          ch6SkipGravity = true;
          f.pos.x = entryX;
          f.pos.z = entryZ;
        } else {
          ch6Acted = tryWallKick(state, f);
        }
      }
    }
    // ゼロビルド：落下中に Space（ジャンプ入力）でグライダーを再展開する。
    // バス降下時のグライダー処理（stepGliding）を流用する。
    // 再展開中は降下12m/s・前進8m/s（現行値・ピッチ0の基準値）。
    if (state.mode === "zeroBuild" && input.jump && f.vy < 0 && !ch6Acted) {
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
    // スクランブル中は重力をかけない（駆け上がり速度を維持する）。
    if (!ch6SkipGravity) f.vy += gravity * dt;
    f.pos.y += f.vy * dt;
    // エモート #2：ランチパッドで打ち上がり、頂点を過ぎて落下し始めたら
    // 自由落下（スカイダイビング）に入る。ここからは stepSkydiving が
    // 落下を扱い、ジャンプでグライダーを再展開できる（BRでも）。
    if (
      launchpadSkydivingArmed.get(f) === true &&
      f.vy < 0 &&
      !f.grounded &&
      !f.gliding
    ) {
      launchpadSkydivingArmed.delete(f);
      f.skydiving = true;
      f.skydivingSource = "launchpad";
    }
    // マントル（P4）：前進＋ジャンプ中に、足元より最大1.2m高い上面が
    // 前方にあればよじ登る。急降下中は掴めない。
    const movingForward = (input.moveZ ?? 0) > 0.05;
    if (movingForward && f.vy > -MANTLE_MAX_FALL_SPEED) {
      const ledge = findMantleLedge(state, f);
      if (ledge) {
        f.pos.y = mantleTopYAt(ledge, f.pos.x, f.pos.z);
        f.grounded = true;
        bunnyLastLandAt.set(f, state.time);
        f.vy = 0;
        fallPeakY.delete(f);
        standSurface.set(f, ledge);
        // 着地でウォールキック回数をリセットする。
        wallKickCount.set(f, 0);
        return;
      }
    }
    // 落下中に上面を横切ったらその上に着地する（屋根・ピース上面）。
    if (f.vy <= 0) {
      const surf = landingSurface(state, f, prevY, f.pos.y, groundY);
      if (surf) {
        const peak = fallPeakY.get(f);
        fallPeakY.delete(f);
        // B-2・B-3：階段・屋根はその位置での上面の高さに着地する。
        const landY = mantleTopYAt(surf, f.pos.x, f.pos.z);
        f.pos.y = landY;
        f.grounded = true;
        bunnyLastLandAt.set(f, state.time);
        f.vy = 0;
        standSurface.set(f, surf);
        // 着地でウォールキック回数をリセットする。
        wallKickCount.set(f, 0);
        // ロールランディング（Chapter 6）：着地直前のジャンプで前転する。
        if (peak !== undefined && isCh6Player) {
          tryRollLanding(state, f, peak - landY);
        }
        // 着地音（1902 #4：落下1m以上のみ。落下が大きいほど大きい音量）。
        if (peak !== undefined && peak - landY >= 1) {
          emitSound(
            state,
            "land",
            { ...f.pos },
            Math.min(1, 0.5 + (peak - landY) / 20),
          );
        }
        if (peak !== undefined) {
          applyFallDamage(state, f, peak - landY);
        }
        return;
      }
    }
    if (f.pos.y <= groundY) {
      const peak = fallPeakY.get(f);
      fallPeakY.delete(f);
      f.pos.y = groundY;
      f.grounded = true;
      bunnyLastLandAt.set(f, state.time);
      f.vy = 0;
      // 着地でウォールキック回数をリセットする。
      wallKickCount.set(f, 0);
      // ロールランディング（Chapter 6）：着地直前のジャンプで前転する。
      if (peak !== undefined && isCh6Player) {
        tryRollLanding(state, f, peak - groundY);
      }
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

/**
 * スコープ中のリロード凍結（2102 #6。v1.10「Sniper Rifles no longer
 * reload while in scoped view」）。スコープ中に completeReloadIfDue が
 * 呼ばれた時刻を覚え、次に呼ばれたときに期限を経過分だけ先送りする。
 * タイマーを止めるのではなく期限を遅らせるため、スコープを外せば残り
 * 時間でリロードが完了する。スコープ付き武器（scoped フラグまたは
 * kind sniper）だけが対象。ポンプ等の1発ずつリロードも同じ扱い。
 */
const scopedReloadFreezeAt = new WeakMap<WeaponInst, number>();

function completeReloadIfDue(state: GameState, f: FighterState): void {
  const w = currentWeapon(f);
  if (!w) return;
  const { inst, def } = w;
  if (inst.reloadingUntil <= 0) return;
  // スコープ中はリロードが進まない（2102 #6）。期限を先送りして残り時間を凍結する。
  if (isScopedWeapon(def) && f.aiming === true) {
    const last = scopedReloadFreezeAt.get(inst);
    // 前回からの間隔が 0.5秒を超えていたら陳腐化（武器切替・中断を挟んだ）と
    // みなし、先送りしない（古い時刻で期限を大きく飛ばさないため）。
    if (last !== undefined && state.time - last <= 0.5) {
      inst.reloadingUntil += Math.max(0, state.time - last);
    }
    scopedReloadFreezeAt.set(inst, state.time);
    return;
  }
  scopedReloadFreezeAt.delete(inst);
  if (state.time < inst.reloadingUntil) return;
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
  // エモート #21：武器種ごとに音量を変える（音色は "reload" 1音のため）。
  emitSound(state, "reload", { ...f.pos }, reloadVolumeForKind(def.kind));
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
  /** 壁の向き（0702 #4。タイル判定に使う。未設定 = 0）。 */
  facing?: number,
  /** 開いているタイル一覧（0702 #4。未設定なら旧 boolean だけを見る）。 */
  openTiles?: number[],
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
  // エディットの穴（0702 #4）：タイル指定があるときは、レイが壁面に当たる
  // タイルが開いていればすり抜ける（null）。旧 boolean のみの壁は従来通り
  // 中央の円（EDIT_HOLE_RADIUS）で判定する（互換維持）。
  if (openTiles !== undefined) {
    const tile = tileIndexAtRay(gx, gz, level, facing, baseY, origin, dir);
    if (tile !== null && openTiles.includes(tile)) return null;
  } else if (edited && perp <= EDIT_HOLE_RADIUS) {
    return null;
  }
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
  for (let bi = 0; bi < state.world.buildings.length; bi++) {
    const b = state.world.buildings[bi];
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
    if (yEnter < topY && yExit > baseY - 1) {
      // ドア開口部（0702 #8）：入射点が開いたドアの開口部の中なら、
      // その建物は遮らない（開いたドア越しに撃てる）。閉じたドア・
      // 壁の部分は従来通り遮る。始点が建物内側のときは従来通り無視する。
      if (rayEntersThroughOpenDoor(state, bi, origin, dir, maxT)) continue;
      consider(t0);
    }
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

/**
 * 建築ピース破壊音（0502 #7）。
 * damagePiece は fortniteBuild.ts の純粋ロジックのため、音は呼び出し元
 * （このファイルの3か所）で破壊時（戻り値 true）に鳴らす。Build 側から
 * emitSound を import すると循環 import になるため、ここに置く。
 * 位置はピース中心（描画と同じ heightAt + level*4 + 2）。
 * 本家通り、攻撃者が敵（プレイヤー以外）のときは大きめ（音量 1.0）。
 * プレイヤー自身が壊したときは 0.75。
 */
function emitBuildBreakSound(
  state: GameState,
  piece: BuildPiece | undefined,
  attacker: FighterState,
): void {
  if (!piece) return;
  emitSound(
    state,
    "build-break",
    {
      x: piece.gx * 4,
      y:
        state.world.heightAt(piece.gx * 4, piece.gz * 4) +
        piece.level * 4 +
        2,
      z: piece.gz * 4,
    },
    // エモート #17：破壊音も素材で分ける（鉄は静かに）。
    (attacker === state.player ? 0.75 : 1) *
      buildSoundVolumeForMaterial(piece.material),
  );
}

// ---- 弾のかすめ音（whiz-by・1502 #5） ----
// 他人の弾がプレイヤーの近くを通過したときに鳴る短いヒュッ音。
// 公式V.2.2.0「Fixed an issue which caused players to hear bullet
// "whiz-by" sounds from their own shots」＝自分の弾では鳴らない。
/** 弾道がプレイヤーのこの距離（m）以内を通過したらかすめ音を鳴らす。 */
export const WHIZ_BY_THRESHOLD_M = 3;
/** かすめ音の判定に使うプレイヤーの胴体中心の高さ（足元からの m）。 */
export const WHIZ_BY_PLAYER_CENTER_Y = 1.0;

/**
 * 点と線分の最接近距離（純粋関数・テスト可能）。
 * 戻り値は最接近距離と、その最接近点。線分が点（長さ0）の場合は端点を使う。
 */
export function closestDistancePointToSegment(
  p: Vec3,
  a: Vec3,
  b: Vec3,
): { dist: number; point: Vec3 } {
  const ab = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z };
  const lenSq = ab.x * ab.x + ab.y * ab.y + ab.z * ab.z;
  let t = 0;
  if (lenSq > 0) {
    t =
      ((p.x - a.x) * ab.x + (p.y - a.y) * ab.y + (p.z - a.z) * ab.z) /
      lenSq;
    t = Math.max(0, Math.min(1, t));
  }
  const point: Vec3 = {
    x: a.x + ab.x * t,
    y: a.y + ab.y * t,
    z: a.z + ab.z * t,
  };
  const dist = Math.hypot(p.x - point.x, p.y - point.y, p.z - point.z);
  return { dist, point };
}

/**
 * かすめ音を鳴らした最終時刻（発射者ごと）。散弾のペレットは同じ
 * ティック（同じ state.time）に全て撃たれるため、同一ティックでは
 * 2回目以降を弾くことで「1発＝1回の発射で最大1回」にする。
 */
const whizLastEmittedAt = new WeakMap<FighterState, number>();

/**
 * かすめ音の判定・排出（firePellet から呼ぶ。プローブ用に export）。
 * endT は弾道の終端（最初に当たるものまでの距離。何もなければ最大射程）。
 * 自分の弾・プレイヤーに命中した弾・プレイヤー死亡時は鳴らさない。
 * 命中した弾は被弾音・ダメージ表示があるため除外する。
 */
export function maybeEmitWhizBy(
  state: GameState,
  shooter: FighterState,
  origin: Vec3,
  dir: Vec3,
  endT: number,
  hitPlayer: boolean,
): void {
  if (shooter === state.player) return;
  if (!state.player.alive) return;
  if (hitPlayer) return;
  const last = whizLastEmittedAt.get(shooter);
  if (last !== undefined && last >= state.time) return;
  const end: Vec3 = {
    x: origin.x + dir.x * endT,
    y: origin.y + dir.y * endT,
    z: origin.z + dir.z * endT,
  };
  const playerCenter: Vec3 = {
    x: state.player.pos.x,
    y: state.player.pos.y + WHIZ_BY_PLAYER_CENTER_Y,
    z: state.player.pos.z,
  };
  const { dist, point } = closestDistancePointToSegment(
    playerCenter,
    origin,
    end,
  );
  if (dist > WHIZ_BY_THRESHOLD_M) return;
  whizLastEmittedAt.set(shooter, state.time);
  // 最接近点で鳴らす（位置付き＝距離減衰あり。3m以内なのでほぼ原音）。
  emitSound(state, "whiz", point);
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
  /** この1発で既にダウンした標的（残りペレットを当てない。DBNO・2026-11-26 A班）。 */
  skipDowned?: ReadonlySet<FighterState>,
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
    // DBNO：この1発で既にダウンした標的は残りペレットの対象外
    // （ポンプ1発で即・完全ダウンになるのを防ぐ。とどめは別の一撃が必要）。
    if (skipDowned?.has(target)) continue;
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
      piece.facing,
      pieceEditTiles(piece),
    );
    if (hit && hit.t < bestPieceT) {
      bestPieceId = piece.id;
      bestPieceT = hit.t;
    }
  }
  // 地形・建物・プロップが敵・ピースより手前にあれば弾を遮る（#7）。
  // 標的（敵・ピース）がいない場合は計算しない（遮蔽物の有無に関わらず命中しないため）。
  let worldT: number | null = null;
  if (bestTarget || bestPieceId !== -1) {
    const limit = bestPieceId !== -1 ? Math.min(bestT, bestPieceT) : bestT;
    worldT = rayWorldBlockT(state, origin, dir, limit);
  }
  // 弾道の終端：最初に当たるものまでの距離。何もなければ最大射程
  // （MAX_SHOT_DIST・rayHitFighter と同じ上限）。
  const endT =
    worldT ??
    (bestPieceId !== -1 && bestPieceT < bestT
      ? bestPieceT
      : bestTarget
        ? bestT
        : MAX_SHOT_DIST);
  // かすめ音（1502 #5）：壁・ピースで遮られる前までの弾道で判定する。
  maybeEmitWhizBy(
    state,
    shooter,
    origin,
    dir,
    endT,
    bestTarget === state.player,
  );
  if (worldT !== null) {
    return { dealt: 0, target: null, dist: worldT };
  }
  if (bestPieceId !== -1 && bestPieceT < bestT) {
    // 対建築ダメージ：structureDamage 指定の武器（ポンプ 4.3/ペレット）は
    // そちらを使い、無ければ対人と同じ damageAtDistance。
    const structDmg = def.structureDamage ?? damageAtDistance(def, bestPieceT);
    const piece = state.pieces.find((p) => p.id === bestPieceId);
    if (damagePiece(state, bestPieceId, structDmg)) {
      emitBuildBreakSound(state, piece, shooter);
    }
    return { dealt: 0, target: null, dist: bestPieceT };
  }
  if (!bestTarget && bestPieceId === -1) {
    // 宝箱・コンテナ・ラマ・乗り物・建物の壁／屋根・補給物資の風船
    // （マップ #14・#15・#16・#19・#21）。敵・ピースに当たらなかった
    // 弾だけがワールド目標に当たる（遮蔽物が手前にあれば当たらない）。
    const wt = damageWorldTargetByShot(
      state,
      shooter,
      origin,
      dir,
      endT,
      damageAtDistance(def, endT),
    );
    if (wt) return { dealt: 0, target: null, dist: wt.dist };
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
  markDamagedByPlayer(state, shooter, bestTarget);
  noteDamageFrom(state, shooter, bestTarget);
  noteDamageZB(state, bestTarget);
  noteDamageDealt(state, shooter, dealt);
  // 命中音：撃ったのがプレイヤーならヒットマーカー音、撃たれたのが
  // プレイヤーなら被弾音を鳴らす。エモート #15：ヒット音は撃った本人への
  // フィードバック音のため、敵の位置ではなく撃った本人（プレイヤー）の
  // 位置で、距離減衰なしに鳴らす（遠距離狙撃でも聞こえる）。
  // ペレットごとに鳴らすと散弾で重なるため、UI 側で同一フレームの
  // 同名イベントは1回にまとめる（FortniteGame.tsx の取り出し処理）。
  // ヘッドショット専用音（0502 #4）：頭に当たったときだけ headshot 音。
  if (shooter === state.player) {
    emitSound(
      state,
      isHeadshot ? "headshot" : "hit",
      { ...shooter.pos },
      1,
      FEEDBACK_SOUND_MAX_DIST,
    );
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

/**
 * 飛翔中のスナイパー弾の一覧（後続の描画班用。A-4 のトレーサー／弾の
 * 可視化で読む）。pos・vel・def・shooter を含む現行の Projectile 型の
 * まま返す（コピーした配列。要素自体はエンジン内部のものと同一）。
 * 使い方：getProjectiles(state) の各要素 pr について、pr.pos から
 * pr.pos + pr.vel の方向へ線（トレーサー）を引く。
 * 弾が着弾・消滅すると次ティックの一覧から消える。
 */
export function getProjectiles(state: GameState): Projectile[] {
  return [...(projectiles.get(state) ?? [])];
}

/**
 * リコイル（反動）の武器種ごとの垂直キック（ラジアン。A-3）。
 * すべて設計値（出典なし）。GamePur の OG 実測ではボルトアクションの
 * 垂直リコイル 5.5（本家内部値でラジアン換算不可）のため、体感合わせの
 * 値として採用する。水平キックは垂直の ±20% をランダムに。
 */
const RECOIL_KICK_BY_KIND: Record<WeaponKind, number> = {
  sniper: 0.05,
  shotgun: 0.03,
  ar: 0.012,
  smg: 0.008,
  pistol: 0.015,
};
/** リコイルの垂直蓄積の上限（ラジアン。A-3。設計値）。 */
const RECOIL_MAX_PITCH = 0.15;
/** リコイル減衰の時定数（秒。A-3。設計値。指数減衰）。 */
const RECOIL_DECAY_TAU = 0.12;
/** 「移動中」判定の速度しきい値（m/s。A-10。設計値）。実際の水平速度が
 * これを超えると moving 扱い（ノックバックでの移動も含む）。 */
const ACTUAL_MOVE_SPEED_THRESHOLD = 0.5;

/** 前ティック終了時の水平位置（A-10。ファイターごと）。 */
const prevHorizontalPos = new WeakMap<
  FighterState,
  { x: number; z: number }
>();
/** 今ティックの実際の水平速度（m/s。A-10）。updateActualMoveSpeed が毎ティック更新する。 */
const actualMoveSpeed = new WeakMap<FighterState, number>();

/**
 * 実際の水平移動量から速度（m/s）を求めて保持する（A-10）。
 * updateGame の発射ループの直前に毎ティック1回だけ呼ぶ（tryFire・
 * updateSpreadNow が読む）。入力ではなく位置の変化を見るため、
 * 壁に向かって歩き続けても（位置が変わらなければ）速度 0 になる。
 * 逆にノックバック等で入力なしに動いていれば速度が出る。
 */
function updateActualMoveSpeed(f: FighterState, dt: number): void {
  const prev = prevHorizontalPos.get(f);
  if (prev) {
    const dx = f.pos.x - prev.x;
    const dz = f.pos.z - prev.z;
    actualMoveSpeed.set(f, dt > 0 ? Math.hypot(dx, dz) / dt : 0);
  } else {
    actualMoveSpeed.set(f, 0);
  }
  prevHorizontalPos.set(f, { x: f.pos.x, z: f.pos.z });
}

/** 実際に移動中か（A-10）。実際の水平速度 > 0.5 m/s。 */
function isActuallyMoving(f: FighterState): boolean {
  return (actualMoveSpeed.get(f) ?? 0) > ACTUAL_MOVE_SPEED_THRESHOLD;
}

/**
 * ファーストショット精度の発動条件（A-1）。
 * 最終発射から0.8秒以上 かつ ADS中 かつ 実際に静止中 かつ 接地中。
 * 武器種の絞り込み（AR・ピストルのみ）は effectiveSpread 側で行うため、
 * ここでは条件だけを返す。updateSpreadNow と tryFire で同じ条件を使う。
 */
function isFirstShotReady(
  state: GameState,
  f: FighterState,
  inst: WeaponInst,
): boolean {
  return (
    state.time - inst.lastShotAt >= FIRST_SHOT_ACCURACY_DELAY &&
    f.aiming === true &&
    !isActuallyMoving(f) &&
    f.grounded
  );
}

/** つるはし近接攻撃のクールダウン（収穫とは別系統のタイマー）。 */
const pickaxeCooldown = new WeakMap<FighterState, number>();

/**
 * ストームダメージのティック蓄積（2302 #3）。
 * 本家は1秒ごとのティックダメージ。旧式は dmg = baseDps * dt の
 * 毎ティック連続ドレインだったため、HPが滑らかに減り続け、1秒に
 * 1回のティック音ともずれていた。dt を蓄積し、1秒分たまったとき
 * だけその秒数分をまとめて与える（合計DPSは不変。端数は次回へ
 * 繰り越し）。GameState ごとに持つ（state が作り直されればリセット
 * される）。フェーズ境界をまたいだ蓄積は、ティック成立時の
 * damagePct でまとめて計算される（最大1ティック分の誤差）。
 * ティック音もダメージの入るティックで鳴らす（旧式の1秒ゲートは
 * 浮動小数点の蓄積誤差でティックを1回飛ばすことがあったため廃止。
 * ダメージ自体が1秒に1回しか入らないのでゲートは不要）。
 */
const stormTickAcc = new WeakMap<GameState, number>();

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
    markDamagedByPlayer(state, f, best);
    noteDamageFrom(state, f, best);
    noteDamageZB(state, best);
    noteDamageDealt(state, f, dealt);
    // エモート #15：つるはしの命中音も本人へのフィードバック音にする。
    if (f === state.player) {
      emitSound(state, "hit", { ...f.pos }, 1, FEEDBACK_SOUND_MAX_DIST);
    }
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
    const piece = state.pieces.find((p) => p.id === bestPieceId);
    if (damagePiece(state, bestPieceId, PICKAXE_MELEE_DAMAGE)) {
      emitBuildBreakSound(state, piece, f);
    }
  }
  // 敵・ピースがいなければ宝箱・コンテナ・ラマ・乗り物・建物の壁を殴る
  // （マップ #21・#14・#15・#19・#10）。壊れると素材・中身が出る。
  if (!best && bestPieceId === -1) {
    damageNearestWorldTargetPickaxe(state, f);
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
          piece.facing,
          pieceEditTiles(piece),
        );
        if (hit && hit.t <= len && hit.t < bestPieceT) {
          bestPieceId = piece.id;
          bestPieceT = hit.t;
        }
      }
      // スナイパー弾のかすめ音（1502 #5 統合補完）：プロジェクタイルも
      // ヒットスキャン弾と同じく、プレイヤーの近くを通過したら whiz を鳴らす。
      // 終端は最初に当たるものまで（標的・ピース・なければサブステップ末端）。
      // 直撃する弾では鳴らさない：このサブステップではまだ当たらなくても、
      // 数m先でプレイヤーに当たる弾は、他ファイター・ピースに遮られなければ
      // whiz を出さない（かすめと直撃の判定をヒットスキャン側と一致させる）。
      let playerHitAhead = false;
      if (state.player.alive && bestTarget !== state.player) {
        const ahead = rayHitFighter(prev, dir, state.player, 0);
        if (ahead && ahead.t <= stepLen + WHIZ_BY_THRESHOLD_M) {
          let blocked = false;
          for (const other of allFighters(state)) {
            if (other === pr.shooter || other === state.player || !other.alive) continue;
            if (isTeammate(pr.shooter, other)) continue;
            const oh = rayHitFighter(prev, dir, other, 0);
            if (oh && oh.t < ahead.t) { blocked = true; break; }
          }
          if (!blocked) {
            for (const piece of state.pieces) {
              if (isAllyOwnedPiece(state, pr.shooter, piece)) continue;
              const ph = rayHitPiece(
                prev, dir, piece.gx, piece.gz, piece.level, 0,
                state.world.heightAt(piece.gx * 4, piece.gz * 4),
                piece.edited, piece.facing, pieceEditTiles(piece),
              );
              if (ph && ph.t < ahead.t) { blocked = true; break; }
            }
          }
          playerHitAhead = !blocked;
        }
      }
      maybeEmitWhizBy(
        state,
        pr.shooter,
        prev,
        dir,
        Math.min(stepLen, bestT, bestPieceT),
        bestTarget === state.player || playerHitAhead,
      );
      if (bestPieceId !== -1 && bestPieceT < bestT) {
        const structDmg = pr.def.structureDamage ?? pr.def.damage;
        const piece = state.pieces.find((p) => p.id === bestPieceId);
        if (damagePiece(state, bestPieceId, structDmg)) {
          emitBuildBreakSound(state, piece, pr.shooter);
        }
        consumed = true;
        break;
      }
      if (bestTarget) {
        const dealt = applyHitZB(
          state, bestTarget, pr.def.damage, bestHeadshot, pr.def.headshotMult,
        );
        bestTarget.lastDamagedAt = state.time;
        markDamagedByPlayer(state, pr.shooter, bestTarget);
        noteDamageFrom(state, pr.shooter, bestTarget);
        noteDamageZB(state, bestTarget);
        noteDamageDealt(state, pr.shooter, dealt);
        // ヘッドショット専用音（0502 #4）：頭に当たったときだけ headshot 音。
        // エモート #15：撃った本人へのフィードバック音（距離減衰なし）。
        if (pr.shooter === state.player) {
          emitSound(
            state,
            bestHeadshot ? "headshot" : "hit",
            { ...pr.shooter.pos },
            1,
            FEEDBACK_SOUND_MAX_DIST,
          );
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
      if (!consumed) {
        // スナイパー弾もワールド目標に当たる（マップ #21 等）。
        const wt = damageWorldTargetByShot(
          state,
          pr.shooter,
          prev,
          dir,
          stepLen,
          pr.def.damage,
        );
        if (wt) consumed = true;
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
/**
 * 現在の実効拡散を f.spreadNow に書き込む（2026-11-26 Team C #6）。
 * tryFire と同じ effectiveSpread の計算（照準 ×0.6・しゃがみ ×0.85・
 * 移動 ×1.35・空中 ×1.5・ブルーム ×(1+bloom×1.5)・AR初弾ゼロ）で、
 * bloomLevel はこの関数内（同じモジュール）で読む。武器なしは 0。
 * updateGame の発射ループから毎フレーム呼ぶ（HUD のクロスヘア用）。
 */
function updateSpreadNow(state: GameState, f: FighterState): void {
  const w = currentWeapon(f);
  if (!w) {
    f.spreadNow = 0;
    f.fsaActive = false;
    return;
  }
  const { inst, def } = w;
  // A-1：FSA は「0.8秒以上撃っていない かつ ADS中 かつ 実際に静止中
  // かつ 接地中」のときだけ発動する（tryFire と同じ条件）。
  const firstShot = isFirstShotReady(state, f, inst);
  // A-10：移動中は実際の移動量で判定する（入力ベースの旧判定は廃止）。
  const moving = isActuallyMoving(f);
  let s = effectiveSpread(def, {
    aiming: f.aiming,
    crouching: f.crouching || f.sliding,
    moving,
    airborne: !f.grounded,
    bloom: bloomLevel.get(f) ?? 0,
    firstShotAccurate: firstShot,
  });
  // A-2：スナイパーは ADS 中だけ拡散 0（本家「スコープ使用時は弾は常に
  // クロスヘアの中心から出る」）。腰だめは def.spread 0.06（設計値）から
  // 求めた拡散をそのまま使う。
  if (def.kind === "sniper" && f.aiming) s = 0;
  f.spreadNow = s;
  // A-1：FSA が実際に発動しているティックだけ true（HUD のクロスヘア用）。
  f.fsaActive = firstShot && (def.kind === "ar" || def.kind === "pistol");
}

function tryFire(state: GameState, f: FighterState): void {
  // ダウン中は撃てない（DBNO・2026-11-26 A班。つるはし近接攻撃も含む）。
  // （2026-11-27 Team B：C-1 と同じく、ブロックされたティックはトリガーの
  // 前状態を忘れる。忘れないとダウン復帰後も引き続けが「押し続け」と判定され、
  // セミオートは離して引き直すまで撃てない。）
  if (f.downed) {
    firingPrev.set(f, false);
    return;
  }
  // エディット中は撃てない（P1・本家仕様）。
  // （2026-11-27 Team B：ダウンと同じ理由。エディット解除直後に引き続けで1発撃てる。）
  if (f.editing) {
    firingPrev.set(f, false);
    return;
  }
  // 回復中は撃てない（1102 #5・Team C。回復中は武器をしまった状態）。
  // （2026-11-27 Team B：ダウンと同じ理由。回復完了直後に引き続けで1発撃てる。）
  if (f.healingLeft > 0) {
    firingPrev.set(f, false);
    return;
  }
  // 装備時間中は撃てない（1102 #3・Team C。切り替え直後の発射をブロック）。
  // C-1・2026-11-27 Team C：ブロックされたティックはトリガーの前状態を
  // 忘れる。firingPrev が true のまま残ると、装備完了時に引き続けの
  // トリガーが「押し続け」と判定され、セミオートは離して引き直すまで
  // 撃てない。コメントの意図（引き続けで装備完了時に1発撃てる）通り、
  // ブロック中は毎ティック false に戻す。
  if (state.time < (f.equipUntil ?? 0)) {
    firingPrev.set(f, false);
    return;
  }
  const w = currentWeapon(f);
  if (!w) {
    // 武器を1つも持たないときだけつるはし近接攻撃に入る。
    // （2026-11-27 Team B：C-1 と同じく、武器なしのティックもトリガーの
    // 前状態を忘れる。拾得は equipUntil を立てないため、忘れないと
    // 拾った直後も引き続けが「押し続け」と判定され、セミオートは
    // 離して引き直すまで撃てない。つるはし自体は独自クールダウンのため影響なし。）
    firingPrev.set(f, false);
    tryPickaxeAttack(state, f);
    return;
  }
  const { inst, def } = w;
  // 1発ずつリロード中（ポンプ）は、弾倉に弾があれば「撃つ」ことで中断できる。
  // 弾倉が空ならリロード完了を待つ（従来通り）。
  // （0702 #6 検証・2026-11-27 Team C：中断は発射入力があるときだけ。
  //  以前は発射していなくても翌ティックに中断していたため、残弾ありの
  //  ポンプのリロードが一切進まなかった。）
  if (inst.reloadingUntil > 0) {
    if (def.reloadPerShell !== undefined && inst.ammoInMag > 0 && f.input.firing) {
      inst.reloadingUntil = 0;
      reloadShellsLeft.delete(inst);
    } else {
      // C-1・2026-11-27 Team C：リロード中はトリガーの前状態を忘れる
      // （装備時間と同じ理由。引き続けでリロード完了時に1発撃てる）。
      firingPrev.set(f, false);
      return;
    }
  }
  if (inst.ammoInMag <= 0) {
    startReload(state, f);
    // C-1・2026-11-27 Team C：弾切れティックもトリガーの前状態を忘れる。
    // この return は !firing 分岐より前にあるため、ここで忘れないと
    // リロード中に離しても firingPrev が true のまま残る。
    firingPrev.set(f, false);
    return;
  }
  if (f.input.reload) {
    startReload(state, f);
    // C-1・2026-11-27 Team C：Rキーでのリロード開始ティックも同様。
    firingPrev.set(f, false);
    return;
  }
  if (!f.input.firing) {
    // 発射していないティックも前状態を更新する（離しを覚えておく）。
    firingPrev.set(f, false);
    return;
  }
  // セミオート武器（0702 #1）：auto:false はトリガーの立ち上がり
  // （押した瞬間の1ティック）でのみ発射する。長押しでは1発だけ。
  // auto:true（AR・SMG）は従来通り押し続けている間ずっと撃てる。
  // エッジの消費はここ（発射可否の判定点）で行う。装備時間・リロード・
  // 弾切れで早期 return したティックはエッジを消費しないため、
  // 引き金を引き続ければ装備完了・リロード完了時に1発撃てる。
  // （C-1・2026-11-27 Team C：早期 return 側で firingPrev を false に
  // 戻すことで実現している。戻さないと前回発射の true が残り、
  // 完了後も「押し続け」と判定されて撃てなくなる。）
  const prevFire = firingPrev.get(f) ?? false;
  firingPrev.set(f, true);
  if (!def.auto && prevFire) return;
  if (state.time - inst.lastShotAt < 1 / def.fireRate) return;
  inst.ammoInMag -= 1;
  // ファーストショット精度（1502項目3・A-1）：AR・ピストルは最終発射から
  // 0.8秒以上経過 かつ ADS中 かつ 実際に静止中 かつ 接地中の初弾が拡散ゼロ。
  // lastShotAt の更新前に条件を測る。
  const firstShot = isFirstShotReady(state, f, inst);
  inst.lastShotAt = state.time;
  // A-1：FSA が実際に発動しているティックだけ true（HUD のクロスヘア用）。
  f.fsaActive = firstShot && (def.kind === "ar" || def.kind === "pistol");
  // A-3：リコイル込みの照準（この発射より前に蓄積した分だけ反映する。
  // 今の発射のキックはこの後に加算し、次弾から効く）。
  const aimYaw = f.input.yaw + (f.recoilYaw ?? 0);
  const aimPitch = f.input.pitch + (f.recoilPitch ?? 0);
  // リコイル（A-3）：発射時に武器種ごとの垂直キックを加算する（設計値）。
  // 水平は垂直の ±20% をランダムに。recoilPitch の合計は 0.15 rad でクランプ。
  const kick = RECOIL_KICK_BY_KIND[def.kind] ?? 0.012;
  f.recoilPitch = Math.min(RECOIL_MAX_PITCH, (f.recoilPitch ?? 0) + kick);
  f.recoilYaw = (f.recoilYaw ?? 0) + kick * (Math.random() * 2 - 1) * 0.2;
  // 発射音（引き金を引いた回数だけ。ペレットごとではない）。
  // スナイパーだけ到達距離 250m（1502 #4）。他は既定 120m。
  emitSound(
    state,
    shotSoundForKind(def.kind),
    { ...f.pos },
    undefined,
    shotMaxDistForKind(def.kind),
  );
  // ブルーム（1502項目2）：1発ごとに蓄積（最大1.0）。撃っていない
  // ティックは updateGame の発射ループで減衰させる。
  const bloom = Math.min(1, (bloomLevel.get(f) ?? 0) + BLOOM_PER_SHOT);
  bloomLevel.set(f, bloom);
  // 実効拡散：照準 ×0.6、しゃがみ ×0.85、移動中 ×1.35、空中 ×1.5、
  // 連射ブルーム ×(1+bloom×1.5)、AR・ピストル初弾は拡散ゼロ。
  // A-10：移動中は実際の移動量で判定する（入力ベースの旧判定は廃止）。
  const moving = isActuallyMoving(f);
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
    // A-2：ADS中は拡散 0（弾は常にクロスヘアの中心から出る）。
    // 腰だめは effectiveSpread で求めた拡散で aimDir をジッターさせる
    // （ペレットと同じ (Math.random()*2-1) * spread * 2 の方式）。
    // A-3：照準にはリコイル込みの aimYaw / aimPitch を使う。
    const sniperSpread = f.aiming ? 0 : spread;
    const dir = aimDir(
      aimYaw + (Math.random() * 2 - 1) * sniperSpread * 2,
      aimPitch + (Math.random() * 2 - 1) * sniperSpread * 2,
    );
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
  // DBNO（2026-11-26 A班）：この1発でダウンした標的には残りペレットを
  // 当てない（ポンプ1発で即・完全ダウンになるのを防ぐ。本家は1発で
  // ダウン止まりで、とどめは別の一撃が必要）。発射前にダウンしていた
  // 標的（とどめを刺す場合）は対象外にしない。
  let totalDealt = 0;
  let firstHitTarget: FighterState | null = null;
  let firstHitDist = 0;
  const downedBefore = new Set(
    allFighters(state).filter((t) => t.downed === true),
  );
  const newlyDowned = new Set<FighterState>();
  for (let p = 0; p < def.pellets; p++) {
    // ペレットごとに拡散の範囲で狙いをずらす（A-3：リコイル込みの照準から）。
    const yawJ =
      aimYaw + (Math.random() * 2 - 1) * spread * 2;
    const pitchJ =
      aimPitch + (Math.random() * 2 - 1) * spread * 2;
    const res = firePellet(state, f, def, aimDir(yawJ, pitchJ), spread, newlyDowned);
    totalDealt += res.dealt;
    if (res.target && !firstHitTarget) {
      firstHitTarget = res.target;
      firstHitDist = res.dist;
    }
    if (
      res.target &&
      !downedBefore.has(res.target) &&
      res.target.downed === true
    ) {
      newlyDowned.add(res.target);
    }
    if (state.phase === "ended") return;
  }
  if (
    def.kind === "shotgun" &&
    firstHitTarget &&
    firstHitTarget.alive &&
    !firstHitTarget.downed
  ) {
    const perPellet = damageAtDistance(def, firstHitDist);
    const guaranteed = 3 * perPellet;
    if (totalDealt > 0 && totalDealt < guaranteed) {
      const extra = applyHitZB(
        state, firstHitTarget, guaranteed - totalDealt, false, 1,
      );
      firstHitTarget.lastDamagedAt = state.time;
      markDamagedByPlayer(state, f, firstHitTarget);
      noteDamageFrom(state, f, firstHitTarget);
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
  // 無限に掘り続けることはできなくなる（木150=3ヒットで27（小）/48（大）・
  // 岩150=3ヒットで30・車200=4ヒットで28。1102 #6）。
  const curHp = propHpFor(best);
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

/** 回復の使用音を最後に鳴らした時刻（0502 #9：チャンネル中 2秒ごとに繰り返す用）。 */
const healUseSoundAt = new WeakMap<FighterState, number>();
/** 回復の使用音の繰り返し間隔（秒。medkit 10秒のチャンネル中も無音にしない）。 */
const HEAL_USE_SOUND_INTERVAL = 2;

function stepHeal(state: GameState, f: FighterState, dt: number): void {
  if (f.input.useHeal && f.healingLeft <= 0) {
    const kind = pickHealKind(f);
    // 回復の使用音（0502 #9）：startHeal は state を受け取らないため
    // （fortniteCombat.ts は型のみ import・循環 import を避ける）、
    // 唯一の呼出元であるここで開始時に排出する。位置付き・全ファイター。
    if (kind && startHeal(f, kind)) {
      // 1502 #6：種類別の使用音（包帯・メドキット＝巻く音、シールド・
      // ミニ＝飲む音）。startHeal は state を受け取らないため、ここで排出。
      emitSound(state, healUseSoundForKind(kind), { ...f.pos });
      healUseSoundAt.set(f, state.time);
    }
  }
  const healingKind = f.healingKind;
  updateHeal(f, dt);
  // チャンネル中の繰り返し音（0502 #9）：開始音だけだと長い回復
  // （medkit 10秒）の途中で無音になるため、2秒ごとに種類別の音を鳴らす
  // （1502 #6：healingKind から音を選ぶ。開始音と同じ音）。
  if (f.healingKind !== null && f.healingLeft > 0 && f.alive) {
    const last = healUseSoundAt.get(f) ?? -HEAL_USE_SOUND_INTERVAL;
    if (state.time - last >= HEAL_USE_SOUND_INTERVAL) {
      emitSound(state, healUseSoundForKind(f.healingKind), { ...f.pos });
      healUseSoundAt.set(f, state.time);
    }
  }
  // 回復完了音（0502 #9：プレイヤー限定を外し、全ファイターで位置付き排出。
  // 1702 #7 と同じ距離減衰で、ボットの回復も隣で聞こえる）。
  // 1502 #6：完了音は現状維持。getHealDef().target で hp／シールドを
  // 既に分けており（"heal"／"shield"）、種類別の情報は開始音・繰り返し音で
  // 十分に伝わるため、完了音の音色を増やさない（音の種類の爆発を避ける）。
  if (
    healingKind !== null &&
    f.healingKind === null &&
    f.healingLeft <= 0 &&
    f.alive
  ) {
    const target = getHealDef(healingKind).target;
    emitSound(state, target === "hp" ? "heal" : "shield", { ...f.pos });
  }
}

/**
 * インタラクト開始（P6・Eキー長押しの汎用枠）。
 * 宝箱の開封は stepChestInteract がこの枠を使う（kind "chest"・duration 1.0秒）。
 * - 対象が 2.5m 以内にいるときだけ開始できる。遠い・既に実行中・
 *   死んでいる・グライダー中・空中（0702 #5：本家 Wiki「Movement」状態表で
 *   Jumping / Falling の Interact 欄は ✖）・duration <= 0 なら false を返す。
 *   距離は3次元で測る（0702 #5：水平のみだと宝箱の真上5mを落下しながら
 *   開封できてしまうため）。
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
  if (!f.alive || f.gliding || f.skydiving || !f.grounded) return false;
  // ダウン中はインタラクトできない（蘇生される側。DBNO・2026-11-26 A班）。
  if (f.downed) return false;
  if (f.interact) return false;
  if (!(duration > 0)) return false;
  const dx = targetPos.x - f.pos.x;
  const dy = targetPos.y - f.pos.y;
  const dz = targetPos.z - f.pos.z;
  if (Math.hypot(dx, dy, dz) > INTERACT_RANGE) return false;
  f.interact = {
    kind,
    duration,
    progress: 0,
    targetId,
    targetPos: { ...targetPos },
  };
  // S-4：リブートの再開時は温存した進捗から続ける（中断→減衰後の残り）。
  // 進捗は割合（0..1）のため duration（br 15秒／ゼロビルド 10秒）には
  // 依存しない。蘇生・宝箱など他の kind は温存しないため 0 のまま。
  if (kind === "reboot") {
    const kept = rebootProgress.get(f) ?? 0;
    if (kept > 0) f.interact.progress = Math.min(kept, 1 - 1e-9);
  }
  interactCallbacks.set(f, onComplete);
  return true;
}

/** インタラクトの取り消し（完了コールバックは呼ばない）。 */
export function cancelInteract(state: GameState, f: FighterState): void {
  void state;
  // S-4：リブートの中断時は進捗を温存する（再開時に startInteract が
  // 復元する）。完了時（progress=1）は保存しないため、完了した
  // リブートの次回は 0 から始まる。リブート以外は温存しない。
  const it = f.interact;
  if (it && it.kind === "reboot" && it.progress < 1 - 1e-9) {
    rebootProgress.set(f, it.progress);
  }
  f.interact = null;
  interactCallbacks.delete(f);
  interactReviveTarget.delete(f);
  interactRebootVan.delete(f);
}

/** インタラクトの進行・完了・キャンセル判定（updateGame から毎ティック呼ぶ）。 */
function updateInteract(state: GameState, f: FighterState, dt: number): void {
  const it = f.interact;
  if (!it) return;
  const input = f.input;
  const moved = Math.abs(input.moveX ?? 0) > 0.05 || Math.abs(input.moveZ ?? 0) > 0.05;
  const dx = it.targetPos.x - f.pos.x;
  const dy = it.targetPos.y - f.pos.y;
  const dz = it.targetPos.z - f.pos.z;
  const outOfRange =
    Math.hypot(dx, dy, dz) > INTERACT_RANGE + INTERACT_RANGE_MARGIN;
  if (
    !f.alive ||
    f.gliding ||
    !f.grounded ||
    !input.interactHeld ||
    moved ||
    input.firing ||
    input.jump ||
    outOfRange
  ) {
    cancelInteract(state, f);
    return;
  }
  // C-10・2026-11-27 Team C：複数人での蘇生は速くなる。同じ対象を
  // 蘇生している人数 n で進行倍率 1 + 0.5*(n-1) を掛ける（2人で 1.5倍・
  // 3人で 2倍・4人で 2.5倍。設計値。ガイドの「人数で加速する」を再現）。
  // 蘇生以外（宝箱・リブート等）は従来通り 1倍。
  let progressMult = 1;
  if (it.kind === "revive") {
    const target = interactReviveTarget.get(f);
    if (target) {
      let n = 0;
      for (const other of allFighters(state)) {
        if (
          other.interact?.kind === "revive" &&
          interactReviveTarget.get(other) === target
        ) {
          n++;
        }
      }
      if (n > 1) progressMult = 1 + 0.5 * (n - 1);
    }
  }
  it.progress += (dt / it.duration) * progressMult;
  // 浮動小数点の蓄積で 0.1秒×10回が 0.9999999… になることがあるため、
  // 完了判定には 1e-9 の許容を入れる（1.0秒の操作が10ティックで終わる）。
  if (it.progress >= 1 - 1e-9) {
    it.progress = 1;
    // S-4：完了したリブートの温存進捗は消す（startInteract 時に復元した
    // 古い値を残すと、次回のリブートが途中から始まってしまうため）。
    // cancelInteract より先に消す（cancelInteract は progress=1 のため
    // 保存しないが、古い値の削除はここで行う）。
    if (it.kind === "reboot") rebootProgress.delete(f);
    const cb = interactCallbacks.get(f);
    cancelInteract(state, f);
    if (cb) cb();
  }
}

/**
 * ダウン中の気力を減らす（DBNO・2026-11-26 A班）。
 * 気力が 0 になったら完全ダウン（completeDown → handleDeath forceFull）。
 * 蘇生・リブートで復帰した者は downed=false のため対象外。
 * ストーム・落下などで既に完全ダウンした者も対象外（downed=false）。
 */
function stepDowned(state: GameState, dt: number): void {
  for (const f of allFighters(state)) {
    if (!f.alive || f.downed !== true) continue;
    f.bleedoutLeft = Math.max(0, (f.bleedoutLeft ?? 0) - dt);
    if ((f.bleedoutLeft ?? 0) <= 0) {
      completeDown(state, f, null, "気力切れ");
      if (state.phase === "ended") return;
    }
  }
}

/**
 * 蘇生インタラクトの開始（DBNO・2026-11-26 A班。C-10・2026-11-27 Team C
 * で複数人加速を追加）。
 * playing 中・地上の生存者がダウン中の味方 2.5m 以内で Eキー
 * （input.interactHeld）を押している間だけ、kind "revive"・duration 10秒
 * で startInteract を呼ぶ。完了時に reviveFighter が HP30 で復帰させる。
 * 複数人で同じ対象を蘇生すると進行が速くなる（2人で 1.5倍・3人で 2倍・
 * 4人で 2.5倍。updateInteract が人数で倍率を掛ける）。
 * プレイヤー・味方ボット共通（ボットは updateBots が interactHeld を立てる）。
 * 宝箱より優先する（stepChestInteract より先に呼ぶ）。
 */
function stepReviveInteract(state: GameState): void {
  if (state.phase !== "playing") return;
  for (const f of allFighters(state)) {
    if (!f.alive || f.downed || f.gliding || !f.grounded) continue;
    if (f.interact) continue;
    if (!f.input.interactHeld) continue;
    const target = nearestDownedTeammate(state, f, INTERACT_RANGE);
    if (!target) continue;
    const ok = startInteract(state, f, "revive", REVIVE_TIME, target.pos, () => {
      if (target.downed === true && target.alive) {
        reviveFighter(state, target);
      }
    });
    if (ok) {
      interactReviveTarget.set(f, target);
      // 蘇生の開始音（0502 #10）：チャンネル開始時に位置付きで鳴らす。
      emitSound(state, "revive", { ...target.pos });
    }
  }
}

/**
 * リブート温存進捗の減衰（S-4・2026-11-27 Team B）。
 * リブート中でないファイターの温存進捗を毎ティック
 * REBOOT_PROGRESS_DECAY_SECONDS（20秒・仮定値）で 0 へ減らす。
 * 0 になったら消す（次回は 0 から）。updateGame から毎ティック呼ぶ
 * （updateInteract ループの直後）。
 */
function stepRebootProgressDecay(state: GameState, dt: number): void {
  if (state.phase !== "playing") return;
  for (const f of allFighters(state)) {
    if (f.interact?.kind === "reboot") continue;
    const kept = rebootProgress.get(f);
    if (kept === undefined || kept <= 0) continue;
    const next = kept - dt / REBOOT_PROGRESS_DECAY_SECONDS;
    if (next <= 0) rebootProgress.delete(f);
    else rebootProgress.set(f, next);
  }
}

/**
 * リブートバンのチャンネル開始（DBNO・2026-11-26 A班。1302 Team B #4 で
 * チーム共有化）。カードはチーム共有（teamRebootCards）のため、カード
 * 所持者本人でなくても、チームの誰かが持つカードでバンを使える。
 * 使える状態のバン 2.5m 以内で Eキー（interactHeld）を押している間だけ、
 * kind "reboot"・duration はモード別（br 15秒・zeroBuild 10秒。S-3）で
 * startInteract を呼ぶ。完了時に使える
 * カード1枚（チャンネル者本人の分を優先）を所持者から消費し、持ち主を
 * バン位置に復活させる。バンは使用後 120秒クールダウンする（C-5・
 * クラシック値 v8.30）。
 * 持ち主が既に復活済み（別カードで復活等）の場合はカードを消費しない。
 */
function stepRebootInteract(state: GameState): void {
  if (state.phase !== "playing") return;
  for (const f of allFighters(state)) {
    if (!f.alive || f.downed || f.gliding || !f.grounded) continue;
    if (f.interact) continue;
    if (!f.input.interactHeld) continue;
    if (teamRebootCards(state, f).length === 0) continue;
    const van = nearestReadyRebootVan(state, f, INTERACT_RANGE);
    if (!van) continue;
    const ok = startInteract(
      state,
      f,
      "reboot",
      rebootChannelTime(state.mode),
      van.pos,
      () => {
      // 完了時点であらためて使えるカードを探す（チャンネル中に持ち主が
      // 復活済み・所持者が死亡してカードを失った場合に備える）。
      const usable = teamRebootCards(state, f);
      if (usable.length === 0) return;
      // チャンネル者本人のカードを優先（従来の挙動を維持）。
      const pick = usable.find((u) => u.holder === f) ?? usable[0];
      const holderCards = pick.holder.rebootCards ?? [];
      const idx = holderCards.findIndex((c) => c.ownerId === pick.ownerId);
      if (idx < 0) return;
      const owner = allFighters(state).find((o) => o.id === pick.ownerId);
      // 持ち主が既に生きている（別経路で復活済み）なら消費しない。
      if (!owner || owner.alive) return;
      holderCards.splice(idx, 1);
      rebootFighter(state, owner, van.pos);
      van.cooldownUntil = state.time + REBOOT_VAN_COOLDOWN;
    });
    if (ok) {
      interactRebootVan.set(f, van);
      // リブートバンのホーン（0502 #10）：チャンネル開始時に位置付きで鳴らす。
      // 本家通り遠くまで聞こえるよう減衰を緩める（maxDist 300m）。
      emitSound(state, "reboot-horn", { ...van.pos }, 1, REBOOT_HORN_MAX_DIST);
    }
  }
}

/**
 * 蘇生・リブートのチャンネル継続条件の検証（DBNO・2026-11-26 A班）。
 * updateInteract の前に呼ぶ。対象が気力切れで完全ダウンした・
 * バンが使用済みになった・カードを失った場合はチャンネルを中断する
 * （updateInteract の汎用判定だけでは対象の生死が分からないため）。
 */
function stepValidateDbnoInteract(state: GameState): void {
  for (const f of allFighters(state)) {
    const it = f.interact;
    if (!it) continue;
    if (it.kind === "revive") {
      const target = interactReviveTarget.get(f);
      if (!target || target.downed !== true || !target.alive) {
        cancelInteract(state, f);
      }
    } else if (it.kind === "reboot") {
      const van = interactRebootVan.get(f);
      if (
        !van ||
        van.cooldownUntil > state.time ||
        teamRebootCards(state, f).length === 0
      ) {
        cancelInteract(state, f);
      }
    }
  }
}

/**
 * リブートカードの消滅・自動拾得（DBNO・2026-11-26 A班）。
 * expiresAt を過ぎたカードは消える。カードの持ち主の味方が 2.5m 以内を
 * 通ると自動で拾う（武器拾得の近接判定と同じ半径）。敵は拾えない。
 * 拾ったカードは FighterState.rebootCards に入る（HUD に表示する）。
 * 1302 Team B #4：味方ボットが拾っても詰まない。カードはチーム共有
 * （teamRebootCards）のため、ボット所持のカードでもチームの誰でもバンで
 * 使える。ボットがカードを拾わない方式ではなく共有方式を採った（本家通り
 * カードはチーム共有で、ボットはバンを使わない＝updateBots にバンへ行く
 * 処理は無い）。所持者が死亡すると所持カードは失われる（既存の簡略化）。
 */
function stepRebootCards(state: GameState): void {
  if (state.rebootCards.length === 0) return;
  state.rebootCards = state.rebootCards.filter(
    (c) => c.expiresAt > state.time,
  );
  if (state.rebootCards.length === 0) return;
  const taken = new Set<number>();
  for (const f of allFighters(state)) {
    if (!f.alive || f.downed || f.gliding) continue;
    for (const card of state.rebootCards) {
      if (taken.has(card.id)) continue;
      const owner = allFighters(state).find((o) => o.id === card.ownerId);
      // 持ち主が見つからない・味方でない（敵）なら拾えない。
      if (!owner || !isTeammate(f, owner)) continue;
      const dx = card.pos.x - f.pos.x;
      const dz = card.pos.z - f.pos.z;
      if (dx * dx + dz * dz > REBOOT_CARD_PICKUP_RADIUS * REBOOT_CARD_PICKUP_RADIUS) continue;
      if (!f.rebootCards) f.rebootCards = [];
      f.rebootCards.push({ ownerId: card.ownerId, ownerName: card.ownerName });
      taken.add(card.id);
      if (f === state.player) emitSound(state, "pickup", { ...f.pos });
    }
  }
  if (taken.size > 0) {
    state.rebootCards = state.rebootCards.filter((c) => !taken.has(c.id));
  }
}

/**
 * ビクトリークラウンの消滅・自動拾得（2102 #1・2026-11-26）。
 * expiresAt を過ぎたクラウンは消える。クラウンを持っていない者が
 * 2.5m 以内を通ると自動で拾う（リブートカードと同じ半径・同じ方式）。
 * 敵・味方の区別なく誰でも拾える（本家は倒した保持者から誰でも拾える）。
 * 拾った者は新たな保持者になる。クラウンはインベントリの枠を取らない。
 * プレイヤーが拾ったときは hadCrown を立て、ボーナス XP の対象にする。
 */
function stepVictoryCrowns(state: GameState): void {
  if (state.crownDrops.length === 0) return;
  state.crownDrops = state.crownDrops.filter(
    (c) => c.expiresAt > state.time,
  );
  if (state.crownDrops.length === 0) return;
  const taken = new Set<number>();
  for (const f of allFighters(state)) {
    if (!f.alive || f.downed || f.gliding) continue;
    if (f.hasCrown === true) continue;
    for (const crown of state.crownDrops) {
      if (taken.has(crown.id)) continue;
      const dx = crown.pos.x - f.pos.x;
      const dz = crown.pos.z - f.pos.z;
      if (dx * dx + dz * dz > CROWN_PICKUP_RADIUS * CROWN_PICKUP_RADIUS) continue;
      f.hasCrown = true;
      taken.add(crown.id);
      if (f === state.player) {
        state.stats.hadCrown = true;
        emitSound(state, "pickup", { ...f.pos });
      }
    }
  }
  if (taken.size > 0) {
    state.crownDrops = state.crownDrops.filter((c) => !taken.has(c.id));
  }
}

// ============ ワールド目標の破壊（マップ #14・#15・#16・#19・#21・2026-11-26 Team B） ============
// 宝箱・コンテナ・ラマ・補給物資（風船）・乗り物・建物の壁／屋根は、
// つるはし（tryPickaxeAttack）と銃（firePellet／stepProjectiles）で
// 壊せる。破壊時の素材・中身はここで出す（描画は FortniteGame.tsx が
// state の destroyed／gone／opened を読む。次ラウンドで描画を追加する）。

/** 指定位置から最も近い未開封のコンテナ（maxDist m 以内。無ければ null）。 */
export function nearestUnopenedContainer(
  state: GameState,
  f: FighterState,
  maxDist: number,
): Container | null {
  let best: Container | null = null;
  let bestD = maxDist;
  for (const c of state.containers) {
    if (c.opened || c.destroyed) continue;
    const d = Math.hypot(c.pos.x - f.pos.x, c.pos.z - f.pos.z);
    if (d <= bestD) {
      bestD = d;
      best = c;
    }
  }
  return best;
}

/** 宝箱にダメージを与え、壊れたら素材を落とす（マップ #21）。戻り値は壊れたか。 */
export function damageChest(
  state: GameState,
  attacker: FighterState,
  chest: Chest,
  dmg: number,
): boolean {
  if (chest.opened || chest.destroyed) return false;
  chest.hp = (chest.hp ?? CHEST_HP) - dmg;
  if (chest.hp > 0) return false;
  chest.hp = 0;
  chest.destroyed = true;
  chest.opened = true;
  // 破壊時の素材：木材30（レア宝箱は金属30。本家アーカイブ版通り）。
  state.loot.push({
    id: state.nextId++,
    kind: "material",
    material: chest.rare ? "metal" : "wood",
    amount: 30,
    rarity: "common",
    pos: { x: chest.pos.x, y: chest.pos.y + 0.5, z: chest.pos.z },
    fromChest: true,
  });
  emitSound(state, "build-break", { ...chest.pos });
  return true;
}

/** コンテナにダメージを与え、壊れたら中身を出す。戻り値は壊れたか。 */
export function damageContainer(
  state: GameState,
  attacker: FighterState,
  container: Container,
  dmg: number,
): boolean {
  if (container.opened || container.destroyed) return false;
  container.hp -= dmg;
  if (container.hp > 0) return false;
  container.hp = 0;
  container.destroyed = true;
  container.opened = true;
  const items = makeContainerContents(state, container);
  for (const it of items) state.loot.push(it);
  emitSound(state, "build-break", { ...container.pos });
  return true;
}

/** ラマにダメージを与え、スタン・ドロップを処理する（マップ #15）。戻り値は倒したか。 */
export function damageLlama(
  state: GameState,
  attacker: FighterState,
  llama: Llama,
  dmg: number,
): boolean {
  if (llama.gone) return false;
  llama.hp -= dmg;
  llama.damageSinceStun += dmg;
  // 約200ダメージで短時間スタンする（本家通り。逃走が止まる）。
  if (llama.damageSinceStun >= LLAMA_STUN_DAMAGE) {
    llama.damageSinceStun = 0;
    llama.stunnedUntil = state.time + LLAMA_STUN_SECONDS;
  }
  if (llama.hp > 0) return false;
  llama.hp = 0;
  llama.gone = true;
  const items = makeLlamaDrops(state, llama);
  for (const it of items) state.loot.push(it);
  emitSound(state, "pickup", { ...llama.pos });
  return true;
}

/** 補給物資の風船にダメージを与え、壊れたら急降下させる（マップ #16）。戻り値は風船が壊れたか。 */
export function damageSupplyDropBalloon(
  state: GameState,
  drop: SupplyDrop,
  dmg: number,
): boolean {
  if (drop.landed || drop.balloonHp <= 0) return false;
  drop.balloonHp -= dmg;
  if (drop.balloonHp > 0) return false;
  drop.balloonHp = 0;
  drop.vy = SUPPLY_DROP_FAST_FALL_SPEED;
  // 風船破裂音（B-1・2026-11-27 Team B）：風船が割れて急降下に移る瞬間に鳴らす。
  emitSound(state, "supply-balloon-pop", { ...drop.pos });
  return true;
}

/** 乗り物にダメージを与える（マップ #10）。戻り値は壊れたか。 */
export function damageVehicle(
  state: GameState,
  attacker: FighterState,
  vehicle: Vehicle,
  dmg: number,
): boolean {
  vehicle.hp -= dmg;
  if (vehicle.hp > 0) return false;
  vehicle.hp = 0;
  // 壊れたら運転者を降ろす（車はその場に残る。描画はプロップのまま）。
  if (vehicle.driverId) {
    const driver = allFighters(state).find((f) => f.id === vehicle.driverId);
    if (driver) driver.vehicleId = null;
    vehicle.driverId = null;
  }
  vehicle.speed = 0;
  // 破壊時の爆発音（B-2・2026-11-27 Team B）：従来の "build-break"
  // （建築破壊音）の流用をやめ、車専用の爆発音にする。爆発は遠くまで
  // 届くため減衰を 200m に緩める。
  emitSound(state, "vehicle-explosion", { ...vehicle.pos }, 1, VEHICLE_EXPLOSION_MAX_DIST);
  return true;
}

/** 建物の壁・屋根にダメージを与える（マップ #19）。戻り値は壊れたか。 */
export function damageBuildingPart(
  state: GameState,
  attacker: FighterState,
  part: BuildingPart,
  dmg: number,
): boolean {
  if (part.destroyed) return false;
  part.hp -= dmg;
  if (part.hp > 0) return false;
  part.hp = 0;
  part.destroyed = true;
  // 壊した壁・屋根からは木材30を得る（設計値。建物の素材種別は持たないため木材に統一）。
  const b = state.world.buildings[part.buildingIndex];
  if (b) {
    state.loot.push({
      id: state.nextId++,
      kind: "material",
      material: "wood",
      amount: 30,
      rarity: "common",
      pos: {
        x: b.x,
        y: state.world.heightAt(b.x, b.z) + 0.5,
        z: b.z,
      },
      fromChest: false,
    });
  }
  emitSound(state, "build-break", {
    x: b ? b.x : 0,
    y: b ? state.world.heightAt(b.x, b.z) + 2 : 0,
    z: b ? b.z : 0,
  });
  return true;
}

/** 建物の壁の両端（ワールド座標・高さは壁の中央 1.6m）。銃・つるはしの当たり判定用。 */
function buildingWallSegment(
  state: GameState,
  b: Building,
  side: NonNullable<BuildingPart["side"]>,
): { a: Vec3; b: Vec3 } {
  const y = state.world.heightAt(b.x, b.z) + 1.6;
  const cos = Math.cos(b.rotY);
  const sin = Math.sin(b.rotY);
  const toWorld = (lx: number, lz: number): Vec3 => ({
    x: b.x + lx * cos - lz * sin,
    y,
    z: b.z + lx * sin + lz * cos,
  });
  const hw = b.w / 2;
  const hd = b.d / 2;
  switch (side) {
    case "east":
      return { a: toWorld(hw, -hd), b: toWorld(hw, hd) };
    case "west":
      return { a: toWorld(-hw, -hd), b: toWorld(-hw, hd) };
    case "north":
      return { a: toWorld(-hw, -hd), b: toWorld(hw, -hd) };
    case "south":
      return { a: toWorld(-hw, hd), b: toWorld(hw, hd) };
  }
}

/**
 * 射線に最も近いワールド目標にダメージを与える（銃用）。
 * origin→origin+dir*maxT の線分から 1.5m 以内の目標（宝箱・コンテナ・
 * ラマ・乗り物・建物の壁／屋根・補給物資の風船）を探し、最も近いものに
 * dmg を与える。地形・建物に遮られていたら当たらない。
 * 戻り値は { dist }（当たらなければ null）。
 */
export function damageWorldTargetByShot(
  state: GameState,
  shooter: FighterState,
  origin: Vec3,
  dir: Vec3,
  maxT: number,
  dmg: number,
): { dist: number } | null {
  const end: Vec3 = {
    x: origin.x + dir.x * maxT,
    y: origin.y + dir.y * maxT,
    z: origin.z + dir.z * maxT,
  };
  type Hit = { t: number; apply: () => void };
  let best: Hit | null = null;
  const considerPoint = (
    p: Vec3,
    radius: number,
    apply: () => void,
  ): void => {
    const { dist, point } = closestDistancePointToSegment(p, origin, end);
    if (dist > radius) return;
    const t = Math.hypot(
      point.x - origin.x,
      point.y - origin.y,
      point.z - origin.z,
    );
    if (t >= maxT) return;
    if (!best || t < best.t) best = { t, apply };
  };
  const considerSegment = (
    a: Vec3,
    b: Vec3,
    radius: number,
    apply: () => void,
  ): void => {
    // 線分同士の最接近は、両端点から相手線分への距離の最小で近似する。
    const d1 = closestDistancePointToSegment(a, origin, end).dist;
    const d2 = closestDistancePointToSegment(b, origin, end).dist;
    if (Math.min(d1, d2) > radius) return;
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 };
    const t = Math.hypot(
      mid.x - origin.x,
      mid.y - origin.y,
      mid.z - origin.z,
    );
    if (t >= maxT) return;
    if (!best || t < best.t) best = { t, apply };
  };
  for (const chest of state.chests) {
    if (chest.opened || chest.destroyed) continue;
    considerPoint(
      { x: chest.pos.x, y: chest.pos.y + 1, z: chest.pos.z },
      1.5,
      () => damageChest(state, shooter, chest, dmg),
    );
  }
  for (const c of state.containers) {
    if (c.opened || c.destroyed) continue;
    considerPoint(
      { x: c.pos.x, y: c.pos.y + 1, z: c.pos.z },
      1.5,
      () => damageContainer(state, shooter, c, dmg),
    );
  }
  for (const llama of state.llamas) {
    if (llama.gone) continue;
    considerPoint(
      { x: llama.pos.x, y: llama.pos.y + 1, z: llama.pos.z },
      1.5,
      () => damageLlama(state, shooter, llama, dmg),
    );
  }
  for (const v of state.vehicles) {
    if (v.hp <= 0) continue;
    considerPoint(
      { x: v.pos.x, y: v.pos.y + 1, z: v.pos.z },
      2.5,
      () => damageVehicle(state, shooter, v, dmg),
    );
  }
  for (const drop of state.supplyDrops) {
    if (drop.landed || drop.balloonHp <= 0) continue;
    considerPoint(
      { x: drop.pos.x, y: drop.pos.y + 2, z: drop.pos.z },
      2,
      () => damageSupplyDropBalloon(state, drop, dmg),
    );
  }
  for (const part of state.buildingParts) {
    if (part.destroyed) continue;
    const b = state.world.buildings[part.buildingIndex];
    if (!b) continue;
    if (part.kind === "wall" && part.side) {
      const seg = buildingWallSegment(state, b, part.side);
      considerSegment(seg.a, seg.b, 1.5, () =>
        damageBuildingPart(state, shooter, part, dmg),
      );
    } else if (part.kind === "roof") {
      const baseY = state.world.heightAt(b.x, b.z);
      considerPoint(
        { x: b.x, y: baseY + b.floors * 3.2, z: b.z },
        2,
        () => damageBuildingPart(state, shooter, part, dmg),
      );
    }
  }
  if (!best) return null;
  // 地形・建物に遮られていたら当たらない（射線の手前に遮蔽物がある場合）。
  const blockT = rayWorldBlockT(state, origin, dir, best.t);
  if (blockT !== null && blockT < best.t) return null;
  best.apply();
  return { dist: best.t };
}

/**
 * つるはしで最も近いワールド目標を殴る（マップ #21・#14・#15・#19）。
 * 前方 3m・正面 60°以内。敵・建築ピースがいないときに呼ぶ。
 * 戻り値は殴ったか。
 */
export function damageNearestWorldTargetPickaxe(
  state: GameState,
  f: FighterState,
): boolean {
  const fw = forwardOf(f.yaw);
  const inCone = (dx: number, dz: number, d: number): boolean =>
    d <= 0.0001 || (dx * fw.x + dz * fw.z) / d >= PICKAXE_MELEE_CONE_COS;
  const center: Vec3 = { x: f.pos.x, y: f.pos.y + 1, z: f.pos.z };
  type Hit = { d: number; apply: () => void };
  let best: Hit | null = null;
  const considerPoint = (p: Vec3, apply: () => void): void => {
    const dx = p.x - f.pos.x;
    const dz = p.z - f.pos.z;
    const d = Math.hypot(dx, dz);
    if (d > PICKAXE_MELEE_RANGE || !inCone(dx, dz, d)) return;
    if (!best || d < best.d) best = { d, apply };
  };
  for (const chest of state.chests) {
    if (chest.opened || chest.destroyed) continue;
    considerPoint(chest.pos, () =>
      damageChest(state, f, chest, PROP_HARVEST_DAMAGE),
    );
  }
  for (const c of state.containers) {
    if (c.opened || c.destroyed) continue;
    considerPoint(c.pos, () =>
      damageContainer(state, f, c, PROP_HARVEST_DAMAGE),
    );
  }
  for (const llama of state.llamas) {
    if (llama.gone) continue;
    considerPoint(llama.pos, () =>
      damageLlama(state, f, llama, PROP_HARVEST_DAMAGE),
    );
  }
  for (const v of state.vehicles) {
    if (v.hp <= 0) continue;
    considerPoint(v.pos, () =>
      damageVehicle(state, f, v, PROP_HARVEST_DAMAGE),
    );
  }
  for (const part of state.buildingParts) {
    if (part.destroyed || part.kind !== "wall" || !part.side) continue;
    const b = state.world.buildings[part.buildingIndex];
    if (!b) continue;
    const seg = buildingWallSegment(state, b, part.side);
    const { dist, point } = closestDistancePointToSegment(
      center,
      seg.a,
      seg.b,
    );
    if (dist > PICKAXE_MELEE_RANGE) continue;
    const dx = point.x - f.pos.x;
    const dz = point.z - f.pos.z;
    const d = Math.hypot(dx, dz);
    if (!inCone(dx, dz, d)) continue;
    if (!best || d < best.d) {
      best = {
        d,
        apply: () => damageBuildingPart(state, f, part, PROP_HARVEST_DAMAGE),
      };
    }
  }
  if (!best) return false;
  best.apply();
  return true;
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
  if (!p.alive || p.gliding || p.skydiving || !p.grounded) return;
  if (p.interact) return;
  if (!p.input.interactHeld) return;
  // 運転中は降りるのが先（ジャンプで降りる。stepVehicles が扱う）。
  if (p.vehicleId != null) return;
  // 最も近い開封対象（宝箱・コンテナ・着地済み補給物資・乗り物）を開ける。
  // 乗り物は「乗る」インタラクト（0.5秒）。開封時間は宝箱と同じ 0.5秒。
  type Target =
    | { kind: "chest"; pos: Vec3; id: number; d: number }
    | { kind: "container"; pos: Vec3; id: number; d: number }
    | { kind: "supply"; pos: Vec3; id: number; d: number }
    | { kind: "vehicle"; pos: Vec3; id: number; d: number };
  let target: Target | null = null;
  const consider = (t: Target | null): void => {
    if (!t) return;
    if (!target || t.d < target.d) target = t;
  };
  const chest = nearestUnopenedChest(state, p, INTERACT_RANGE);
  if (chest) {
    consider({
      kind: "chest",
      pos: chest.pos,
      id: chest.id,
      d: Math.hypot(chest.pos.x - p.pos.x, chest.pos.z - p.pos.z),
    });
  }
  const container = nearestUnopenedContainer(state, p, INTERACT_RANGE);
  if (container) {
    consider({
      kind: "container",
      pos: container.pos,
      id: container.id,
      d: Math.hypot(container.pos.x - p.pos.x, container.pos.z - p.pos.z),
    });
  }
  for (const drop of state.supplyDrops) {
    if (!drop.landed || drop.opened) continue;
    const d = Math.hypot(drop.pos.x - p.pos.x, drop.pos.z - p.pos.z);
    if (d <= INTERACT_RANGE) {
      consider({ kind: "supply", pos: drop.pos, id: drop.id, d });
    }
  }
  for (const v of state.vehicles) {
    if (v.hp <= 0 || v.driverId !== null) continue;
    const d = Math.hypot(v.pos.x - p.pos.x, v.pos.z - p.pos.z);
    if (d <= INTERACT_RANGE) {
      consider({ kind: "vehicle", pos: v.pos, id: v.id, d });
    }
  }
  if (!target) return;
  if (target.kind === "chest") {
    const c = state.chests.find((x) => x.id === target.id);
    if (!c) return;
    startInteract(state, p, "chest", CHEST_OPEN_TIME, c.pos, () => {
      openChest(state, c, p);
    }, c.id);
  } else if (target.kind === "container") {
    const c = state.containers.find((x) => x.id === target.id);
    if (!c) return;
    startInteract(state, p, "container", CHEST_OPEN_TIME, c.pos, () => {
      openContainer(state, c, p);
    }, c.id);
  } else if (target.kind === "supply") {
    const d = state.supplyDrops.find((x) => x.id === target.id);
    if (!d) return;
    startInteract(state, p, "container", CHEST_OPEN_TIME, d.pos, () => {
      openSupplyDrop(state, d, p);
    }, d.id);
  } else {
    const v = state.vehicles.find((x) => x.id === target.id);
    if (!v) return;
    startInteract(state, p, "vehicle", 0.5, v.pos, () => {
      v.driverId = p.id;
      p.vehicleId = v.id;
      p.pos = { ...v.pos };
    }, v.id);
  }
}

/**
 * ボットの宝箱即開封（宝箱班・設計書項目2。ボットは開封時間なし）。
 * 地上のボットが未開封の宝箱の 2.5m 以内に来たら、その場で開封する
 * （startInteract は呼ばない。ボットAIは fortniteBots.ts のため、
 *  宝箱へ寄り道する挙動自体は既存のルート拾得の延長で起きる）。
 * stepPickups の前に呼ぶ（開封したそのティックから中身を拾えるようにする）。
 * A-1・2026-11-27 Team A：旧式は `b.grounded` をスキップ条件にしており、
 * 地上のボットが宝箱を開けない条件反転バグだった（`!b.grounded` が正しい）。
 * ダウン中・滑空中・空中のボットは開けない。
 */
function stepBotChests(state: GameState): void {
  if (state.phase !== "playing") return;
  for (const b of state.bots) {
    if (!b.alive || b.gliding || !b.grounded || b.downed) continue;
    const chest = nearestUnopenedChest(state, b, INTERACT_RANGE + 0.5);
    if (chest) openChest(state, chest, b);
    const container = nearestUnopenedContainer(state, b, INTERACT_RANGE + 0.5);
    if (container) openContainer(state, container, b);
    for (const drop of state.supplyDrops) {
      if (!drop.landed || drop.opened) continue;
      if (Math.hypot(drop.pos.x - b.pos.x, drop.pos.z - b.pos.z) <= INTERACT_RANGE + 0.5) {
        openSupplyDrop(state, drop, b);
      }
    }
  }
}

/**
 * ラマの逃走AI（マップ #15・簡易版・2026-11-26 Team B）。
 * 近く（20m以内）にファイターがいると反対方向へ 4.5m/s で逃げる。
 * スタン中は逃げない。逃走中は 6秒ごとに弾薬＋ミニを落とす。
 * 完全版の逃走AI（地形回避・ジャンプ）は次ラウンド送り。
 */
function stepLlamas(state: GameState, dt: number): void {
  if (state.phase !== "playing") return;
  for (const llama of state.llamas) {
    if (llama.gone) continue;
    if (state.time < llama.stunnedUntil) continue;
    let nearest: FighterState | null = null;
    let bestD = 20;
    for (const f of allFighters(state)) {
      if (!f.alive) continue;
      const d = Math.hypot(f.pos.x - llama.pos.x, f.pos.z - llama.pos.z);
      if (d < bestD) {
        bestD = d;
        nearest = f;
      }
    }
    if (!nearest) continue;
    const dx = llama.pos.x - nearest.pos.x;
    const dz = llama.pos.z - nearest.pos.z;
    const len = Math.hypot(dx, dz) || 1;
    llama.pos.x = clamp(
      llama.pos.x + (dx / len) * LLAMA_FLEE_SPEED * dt,
      -MAP_BOUND,
      MAP_BOUND,
    );
    llama.pos.z = clamp(
      llama.pos.z + (dz / len) * LLAMA_FLEE_SPEED * dt,
      -MAP_BOUND,
      MAP_BOUND,
    );
    llama.pos.y = state.world.heightAt(llama.pos.x, llama.pos.z);
    if (state.time >= llama.nextFleeDropAt) {
      llama.nextFleeDropAt = state.time + 6;
      state.loot.push({
        id: state.nextId++,
        kind: "ammo",
        ammoType: "light",
        amount: 18,
        rarity: "common",
        pos: { ...llama.pos },
        fromChest: true,
      });
      state.loot.push({
        id: state.nextId++,
        kind: "heal",
        healKind: "minis",
        amount: 1,
        rarity: "common",
        pos: { ...llama.pos },
        fromChest: true,
      });
    }
  }
}

/** 補給物資の出現・落下（マップ #16・2026-11-26 Team B）。 */
const nextSupplyDropAt = new WeakMap<GameState, number>();
function stepSupplyDrops(state: GameState, dt: number): void {
  if (state.phase !== "playing") return;
  if (state.mode === "creative" || state.mode === "duel") return;
  const next = nextSupplyDropAt.get(state) ?? SUPPLY_DROP_FIRST_AT;
  if (state.time >= next) {
    nextSupplyDropAt.set(state, state.time + SUPPLY_DROP_INTERVAL);
    const x = (Math.random() * 2 - 1) * 600;
    const z = (Math.random() * 2 - 1) * 600;
    const drop: SupplyDrop = {
      id: state.nextId++,
      pos: { x, y: 300, z },
      vy: SUPPLY_DROP_FALL_SPEED,
      landed: false,
      balloonHp: SUPPLY_DROP_BALLOON_HP,
      opened: false,
    };
    state.supplyDrops.push(drop);
    // 出現ビープ音（B-1・2026-11-27 Team B）：物資が来ることを音で知らせる。
    // 本家もビープ音で接近を知らせる（twinfinite「How to Get Supply Drops」）。
    // 出現位置（上空300m）から鳴らし、遠くまで聞こえるよう 300m の減衰にする。
    emitSound(state, "supply-drop-beep", { ...drop.pos }, 1, SUPPLY_DROP_BEEP_MAX_DIST);
  }
  for (const drop of state.supplyDrops) {
    if (drop.landed || drop.opened) continue;
    drop.pos.y -= drop.vy * dt;
    // 落下中の風切り音（B-1）：0.4秒ごとに位置付きで排出する。
    // UI 側の真のループ（startGliderWind 方式）ではなく、storm-tick と同じ
    // 定期排出＋短い1回音（fortniteAudio.ts の "supply-drop-fall" は 0.45秒）の
    // 方式にする（FortniteGame.tsx のループ駆動部は Team A も触るため、
    // このラウンドではエンジン側の排出だけに留める。次ラウンド送り候補は報告書参照）。
    // 風船破壊後の急降下（25m/s）は通常（8m/s）より大きく聞こえる。
    const lastFall = supplyDropFallSoundAt.get(drop) ?? -Infinity;
    if (state.time - lastFall >= SUPPLY_DROP_FALL_SOUND_INTERVAL) {
      supplyDropFallSoundAt.set(drop, state.time);
      emitSound(
        state,
        "supply-drop-fall",
        { ...drop.pos },
        0.5 + (0.5 * drop.vy) / SUPPLY_DROP_FAST_FALL_SPEED,
      );
    }
    const gy = state.world.heightAt(drop.pos.x, drop.pos.z);
    if (drop.pos.y <= gy + 1) {
      drop.pos.y = gy + 1;
      drop.landed = true;
      // 着地音（B-1）。
      emitSound(state, "supply-drop-land", { ...drop.pos });
    }
  }
}

/**
 * 乗り物（車）の運転（マップ #10・簡易版・2026-11-26 Team B）。
 * 運転者は W/S（moveZ）で前進・後退し、視点の向きに車が向く。
 * 燃料は走行中に減り、0になると走れない。ジャンプで降りる。
 * ボート・チョッパーは水・空の仕組みが必要なため対象外。
 * 運転者の見た目（車に座る姿勢）は描画側の対応が次ラウンド。
 */
function stepVehicles(state: GameState, dt: number): void {
  for (const v of state.vehicles) {
    if (v.hp <= 0) continue;
    const driver = v.driverId
      ? allFighters(state).find((f) => f.id === v.driverId)
      : null;
    if (!driver || !driver.alive) {
      if (driver) driver.vehicleId = null;
      v.driverId = null;
      v.speed = 0;
      continue;
    }
    // ジャンプで降りる。
    if (driver.input.jump) {
      v.driverId = null;
      v.speed = 0;
      driver.vehicleId = null;
      driver.pos = { x: v.pos.x + 3, y: v.pos.y, z: v.pos.z };
      driver.grounded = true;
      driver.vy = 0;
      continue;
    }
    v.yaw = driver.input.yaw;
    driver.yaw = driver.input.yaw;
    const fwd = driver.input.moveZ ?? 0;
    const strafing = driver.input.moveX ?? 0;
    const moving = fwd !== 0 || strafing !== 0;
    const targetSpeed = v.fuel > 0 && moving ? VEHICLE_MAX_SPEED : 0;
    v.speed += (targetSpeed - v.speed) * Math.min(1, dt * 2);
    if (moving && v.speed > 0.5) {
      v.fuel = Math.max(0, v.fuel - VEHICLE_FUEL_DRAIN_PER_SEC * dt);
    }
    const fw = forwardOf(v.yaw);
    v.pos.x = clamp(
      v.pos.x + fw.x * v.speed * fwd * dt,
      -MAP_BOUND,
      MAP_BOUND,
    );
    v.pos.z = clamp(
      v.pos.z + fw.z * v.speed * fwd * dt,
      -MAP_BOUND,
      MAP_BOUND,
    );
    v.pos.y = state.world.heightAt(v.pos.x, v.pos.z);
    driver.pos = { ...v.pos };
    driver.grounded = true;
    driver.vy = 0;
    // 車プロップの位置を連動させる（描画は world.props の車を読むため）。
    const prop = state.world.props[v.propIndex];
    if (prop) {
      prop.x = v.pos.x;
      prop.z = v.pos.z;
      prop.y = v.pos.y;
      prop.rotY = v.yaw;
    }
    // ホーン（B-2・2026-11-27 Team B）：Kキー（input.horn パルス）で鳴らす。
    // 0.8秒のクールダウンで連打を抑える。運転していない車・無人の車では鳴らない。
    if (driver.input.horn) {
      const lastHorn = vehicleHornAt.get(v) ?? -Infinity;
      if (state.time - lastHorn >= VEHICLE_HORN_COOLDOWN) {
        vehicleHornAt.set(v, state.time);
        emitSound(state, "vehicle-horn", { ...v.pos });
      }
    }
    // エンジン音ループ（B-2）：速度連動。走行中（speed > 0.5）だけ排出する。
    // 排出間隔は低速 0.45秒→最高速 0.2秒、音量は 0.25→1.0 と速度で変える。
    // 落下音と同じく storm-tick 式の定期排出＋短い1回音（"vehicle-engine" は
    // 0.35秒）の方式にする（真のループ化は報告書の次ラウンド送りを参照）。
    // ラジオは楽曲の扱いがあるため対象外（B-2 の対象外として報告書に明記）。
    if (v.speed > 0.5) {
      const ratio = Math.min(1, v.speed / VEHICLE_MAX_SPEED);
      const interval =
        VEHICLE_ENGINE_SOUND_INTERVAL_MAX -
        (VEHICLE_ENGINE_SOUND_INTERVAL_MAX -
          VEHICLE_ENGINE_SOUND_INTERVAL_MIN) *
          ratio;
      const lastEngine = vehicleEngineSoundAt.get(v) ?? -Infinity;
      if (state.time - lastEngine >= interval) {
        vehicleEngineSoundAt.set(v, state.time);
        emitSound(state, "vehicle-engine", { ...v.pos }, 0.25 + 0.75 * ratio);
      }
    }
  }
}

/**
 * ドア（0702 #8・2026-11-26）。
 * 建物の正面の壁に付くドアの実体。createGame が world.buildings の
 * doors から state.doors を作る。閉じたドアは移動（doorBlocksMove）と
 * 視線・弾（rayEntersThroughOpenDoor）を遮る。開閉は Eキー（タップ）か
 * 自動開放（Open doors automatically。既定オン）。
 * 座標の約束：建物のローカル (dx, +d/2) を、段差・宝箱と同じ変換
 * （x = b.x + dx*cos - dz*sin、z = b.z + dx*sin + dz*cos）で
 * ワールド座標にする。正面の外向き法線は (-sin rotY, cos rotY)。
 */

/** world.buildings の doors から試合中の DoorState を作る。 */
export function createDoorsForWorld(world: World, firstId: number): DoorState[] {
  const doors: DoorState[] = [];
  let id = firstId;
  world.buildings.forEach((b, bi) => {
    for (const spec of b.doors ?? []) {
      const cos = Math.cos(b.rotY);
      const sin = Math.sin(b.rotY);
      const lx = spec.dx;
      const lz = b.d / 2;
      const x = b.x + lx * cos - lz * sin;
      const z = b.z + lx * sin + lz * cos;
      doors.push({
        id: id++,
        buildingIndex: bi,
        x,
        z,
        y: world.heightAt(x, z),
        rotY: b.rotY,
        width: spec.width ?? DOOR_WIDTH_DEFAULT,
        height: DOOR_HEIGHT,
        open: false,
      });
    }
  });
  return doors;
}

/** ドア中心の建物ローカル横座標（ドア開口部の判定用）。 */
function doorLocalDx(state: GameState, door: DoorState): number {
  const b = state.world.buildings[door.buildingIndex];
  if (!b) return 0;
  const cos = Math.cos(b.rotY);
  const sin = Math.sin(b.rotY);
  return (door.x - b.x) * cos + (door.z - b.z) * sin;
}

/**
 * レイが建物の正面の壁面を、開いたドアの開口部の中で横切るかどうか。
 * rayWorldBlockT が建物の AABB に入るレイについて呼ぶ。
 * AABB は回転した建物より一回り大きいため、AABB の入射点は壁面上の点
 * ではない。そのため正面の壁面（ローカル lz = +d/2 の平面）との交点を
 * 直接求め、ドアの幅・高さの範囲内かを判定する。正面側から来たレイで、
 * 交点が壁の幅の範囲内・ドアの高さの範囲内・開いたドアの幅の範囲内なら
 * true（その建物は遮らない）。閉じたドア・壁の部分は従来通り遮る。
 * なお建物の裏の壁（出口側）はこの関数では見ない（現行の AABB 判定が
 * 入射点だけを見る近似のため。屋内の標的への射線が対象）。
 */
function rayEntersThroughOpenDoor(
  state: GameState,
  buildingIndex: number,
  origin: Vec3,
  dir: Vec3,
  maxT: number,
): boolean {
  const b = state.world.buildings[buildingIndex];
  if (!b) return false;
  // 正面側から来たレイだけがドア開口部を通れる（背面・側面からは壁）。
  const frontNx = -Math.sin(b.rotY);
  const frontNz = Math.cos(b.rotY);
  const denom = dir.x * frontNx + dir.z * frontNz;
  if (denom >= 0) return false;
  // 正面の壁面上の1点（建物中心から法線方向に d/2）。
  const px = b.x + frontNx * (b.d / 2);
  const pz = b.z + frontNz * (b.d / 2);
  const tPlane = ((px - origin.x) * frontNx + (pz - origin.z) * frontNz) / denom;
  if (tPlane <= 0.05 || tPlane > maxT) return false;
  const ex = origin.x + dir.x * tPlane;
  const ey = origin.y + dir.y * tPlane;
  const ez = origin.z + dir.z * tPlane;
  const cos = Math.cos(b.rotY);
  const sin = Math.sin(b.rotY);
  // 交点の建物ローカル横座標。壁の幅の範囲内でなければ壁面ではない。
  const lx = (ex - b.x) * cos + (ez - b.z) * sin;
  if (Math.abs(lx) > b.w / 2) return false;
  for (const d of state.doors) {
    if (d.buildingIndex !== buildingIndex || !d.open) continue;
    if (Math.abs(lx - doorLocalDx(state, d)) > d.width / 2 + 0.15) continue;
    if (ey < d.y - 0.1 || ey > d.y + d.height) continue;
    return true;
  }
  return false;
}

/**
 * 閉じたドアが移動を遮るか。prev（移動前）→ f.pos（移動後）で判定する。
 * ドアの面から 0.4m 以内は立ち入り禁止のスラブとして扱う（1ティックの
 * 最大移動 0.8m＜スラブ幅 0.8m のため、すり抜けは起きない）。
 * - スラブ内に近づく移動（|sideNew| < |sidePrev|）は遮る。
 * - 面を横切って反対側へ出る移動も遮る。
 * ただし既に面の上にいる（|sidePrev| < 0.05。ドアが目の前で閉まった）
 * 場合はどちら側へも出られる。スラブ内から離れる・平行に動く移動も
 * 遮らない（閉じ込め防止）。横・高さはドアの幅・高さの範囲で見る。
 */
function doorBlocksMove(
  state: GameState,
  f: FighterState,
  prevX: number,
  prevZ: number,
): boolean {
  if (state.doors.length === 0) return false;
  const DOOR_SLAP = 0.4;
  for (const d of state.doors) {
    if (d.open) continue;
    const nx = -Math.sin(d.rotY);
    const nz = Math.cos(d.rotY);
    const tx = Math.cos(d.rotY);
    const tz = Math.sin(d.rotY);
    const sidePrev = (prevX - d.x) * nx + (prevZ - d.z) * nz;
    const sideNew = (f.pos.x - d.x) * nx + (f.pos.z - d.z) * nz;
    // 横：移動後の位置がドアの幅の範囲内か（体の半径 0.35m の余裕付き）。
    const lateralNew = (f.pos.x - d.x) * tx + (f.pos.z - d.z) * tz;
    if (Math.abs(lateralNew) > d.width / 2 + 0.35) continue;
    // 高さ：足元がドア上端より上・頭がドア下端より下ならすり抜ける
    // （2階・グライダー・ジャンプの頂点でドアの上を通る場合）。
    if (f.pos.y > d.y + d.height || f.pos.y + 1.8 < d.y) continue;
    // スラブ内に近づく移動を遮る。
    if (Math.abs(sideNew) < DOOR_SLAP && Math.abs(sideNew) < Math.abs(sidePrev) - 1e-9) {
      return true;
    }
    // 面を横切って反対側へ出る移動を遮る（面の上にいる場合は除く）。
    if (
      Math.abs(sidePrev) >= 0.05 &&
      Math.abs(sideNew) >= 0.05 &&
      Math.sign(sideNew) !== Math.sign(sidePrev)
    ) {
      return true;
    }
  }
  return false;
}

/** 建物の壁1面分の矩形（建物ローカル座標。lx = 横、lz = 奥行）。 */
interface BuildingWallRect {
  minLx: number;
  maxLx: number;
  minLz: number;
  maxLz: number;
  /** 壁の向き（マップ #19・壊れた壁の除外用）。 */
  side: "east" | "west" | "north" | "south";
}

/**
 * 建物の壁の矩形一覧（2302 #1・建物ローカル座標）。
 * 建物は周囲4面が厚さ BUILDING_WALL_THICKNESS の壁で、内側は空洞
 * （ドアから入れる）。正面の壁（ローカル +d/2 側）は、開いたドアの
 * 開口部だけ壁を抜く（開口部はドア幅＋両側 0.1m。閉じたドアは壁のまま）。
 * 足元がドア上端（d.y + d.height）より上なら、開口部は使えない
 * （ドアの上は壁のため）。2階・屋根との整合：壁は1階の床面（baseY）
 * から屋根上面（topY）まで伸びる。建物内に2階へ上がる階段は無いため
 * 2階の床は存在せず、屋根に上がるのはマントル・建築経由で従来通り。
 * 階段（ポーチ・Building.steps）は建物の外側の低い段差で壁の外に
 * あるため、この判定の対象外（マントルで登れるのは従来通り）。
 */
function buildingWallRects(
  state: GameState,
  buildingIndex: number,
  feetY: number,
): BuildingWallRect[] {
  const b = state.world.buildings[buildingIndex];
  if (!b) return [];
  const T = BUILDING_WALL_THICKNESS;
  const hw = b.w / 2;
  const hd = b.d / 2;
  const rects: BuildingWallRect[] = [
    { minLx: hw - T, maxLx: hw, minLz: -hd, maxLz: hd, side: "east" },
    { minLx: -hw, maxLx: -hw + T, minLz: -hd, maxLz: hd, side: "west" },
    { minLx: -hw, maxLx: hw, minLz: -hd, maxLz: -hd + T, side: "north" },
  ];
  const gaps: [number, number][] = [];
  for (const d of state.doors) {
    if (d.buildingIndex !== buildingIndex || !d.open) continue;
    if (feetY >= d.y + d.height) continue;
    const dx = doorLocalDx(state, d);
    gaps.push([dx - d.width / 2 - 0.1, dx + d.width / 2 + 0.1]);
  }
  gaps.sort((a, c) => a[0] - c[0]);
  let cur = -hw;
  for (const [gs, ge] of gaps) {
    if (gs > cur + 1e-9) {
      rects.push({
        minLx: cur,
        maxLx: Math.min(gs, hw),
        minLz: hd - T,
        maxLz: hd,
        side: "south",
      });
    }
    cur = Math.max(cur, ge);
  }
  if (cur < hw - 1e-9) {
    rects.push({ minLx: cur, maxLx: hw, minLz: hd - T, maxLz: hd, side: "south" });
  }
  // マップ #19：壊れた壁は当たり判定から外す（2302 #1 と整合）。
  const destroyedSides = new Set(
    state.buildingParts
      .filter(
        (p) =>
          p.buildingIndex === buildingIndex &&
          p.kind === "wall" &&
          p.destroyed &&
          p.side,
      )
      .map((p) => p.side),
  );
  return rects.filter((r) => !destroyedSides.has(r.side));
}

/**
 * 建物の壁との衝突を解消する（2302 #1）。f.pos を壁の外（または内側）に
 * 押し出す。押し出しは壁の法線方向のみで、壁に沿った滑りは残す
 * （斜めに歩けば壁沿いに滑る。doorBlocksMove の「移動前に戻す」とは違い
 * 滑りを殺さない）。ドア開口部（開いたドア）は通れる。
 * 屋根の上（足元が屋根上面以上）・建物の下では壁は遮らない。
 * 戻り値：押し出しが発生したか。
 * 計算量：建物は約27棟で、遠い建物は AABB の粗い絞り込みで弾くため
 * 毎ティックの追加コストは小さい（99人分でも数千回の数値比較程度）。
 */
function resolveBuildingWallCollision(
  state: GameState,
  f: FighterState,
  prevX: number,
  prevZ: number,
): boolean {
  const R = BUILDING_WALL_BODY_RADIUS;
  const feetY = f.pos.y;
  let pushed = false;
  // 2パス：角で2面に当たる場合を収束させる（建物同士は重ならないため
  // 2パスで十分）。
  for (let pass = 0; pass < 2; pass++) {
    let anyPushThisPass = false;
    for (let bi = 0; bi < state.world.buildings.length; bi++) {
      const b = state.world.buildings[bi];
      const cos = Math.cos(b.rotY);
      const sin = Math.sin(b.rotY);
      // AABB 半径（回転考慮）＋余裕で粗く絞る。遠い建物は heightAt も呼ばない。
      const hx = (b.w * Math.abs(cos) + b.d * Math.abs(sin)) / 2;
      const hz = (b.w * Math.abs(sin) + b.d * Math.abs(cos)) / 2;
      if (
        Math.abs(f.pos.x - b.x) > hx + R + 0.05 ||
        Math.abs(f.pos.z - b.z) > hz + R + 0.05
      ) {
        continue;
      }
      const baseY = state.world.heightAt(b.x, b.z);
      const topY = baseY + b.floors * 3.2;
      if (feetY >= topY - 0.05) continue;
      if (feetY + 1.8 <= baseY) continue;
      // 建物ローカル座標へ（回転の逆変換。距離は保存される）。
      const plx = (prevX - b.x) * cos + (prevZ - b.z) * sin;
      const plz = -(prevX - b.x) * sin + (prevZ - b.z) * cos;
      for (const r of buildingWallRects(state, bi, feetY)) {
        // 押し出しで位置が変わるため、毎回いまの位置から計算し直す。
        const lx = (f.pos.x - b.x) * cos + (f.pos.z - b.z) * sin;
        const lz = -(f.pos.x - b.x) * sin + (f.pos.z - b.z) * cos;
        const cx = Math.max(r.minLx, Math.min(lx, r.maxLx));
        const cz = Math.max(r.minLz, Math.min(lz, r.maxLz));
        let ddx = lx - cx;
        let ddz = lz - cz;
        const d2 = ddx * ddx + ddz * ddz;
        if (d2 >= R * R) continue;
        if (d2 > 1e-12) {
          const d = Math.sqrt(d2);
          const push = R - d;
          ddx /= d;
          ddz /= d;
          // ローカル→ワールドへ戻す（逆回転）。
          f.pos.x += (ddx * cos - ddz * sin) * push;
          f.pos.z += (ddx * sin + ddz * cos) * push;
          pushed = true;
          anyPushThisPass = true;
        } else {
          // 中心が壁の矩形の中（ドアが目の前で閉まった等）：最も浅い
          // 方向へ押し出す。移動前の位置が矩形の外ならそちら側を優先
          // （閉じ込め・すり抜け防止）。
          const cands = [
            { dlx: -(lx - r.minLx) - R, dlz: 0 },
            { dlx: r.maxLx - lx + R, dlz: 0 },
            { dlx: 0, dlz: -(lz - r.minLz) - R },
            { dlx: 0, dlz: r.maxLz - lz + R },
          ];
          let best: { dlx: number; dlz: number } | null = null;
          let bestMag = Infinity;
          let bestPref: { dlx: number; dlz: number } | null = null;
          let bestPrefMag = Infinity;
          for (const c of cands) {
            const mag = Math.abs(c.dlx) + Math.abs(c.dlz);
            const pref =
              (c.dlx < 0 && plx < r.minLx) ||
              (c.dlx > 0 && plx > r.maxLx) ||
              (c.dlz < 0 && plz < r.minLz) ||
              (c.dlz > 0 && plz > r.maxLz);
            if (pref && mag < bestPrefMag) {
              bestPref = c;
              bestPrefMag = mag;
            }
            if (mag < bestMag) {
              best = c;
              bestMag = mag;
            }
          }
          const use = bestPref ?? best;
          if (!use) continue;
          f.pos.x += (use.dlx * cos - use.dlz * sin);
          f.pos.z += (use.dlx * sin + use.dlz * cos);
          pushed = true;
          anyPushThisPass = true;
        }
      }
    }
    if (!anyPushThisPass) break;
  }
  return pushed;
}

/**
 * 建築ピースの水平衝突（B-1・2026-11-27 Team C）。
 * resolveBuildingWallCollision（建物の壁版）をモデルにしたピース版。
 * 対象は壁・階段ピース（床・屋根は薄いため水平方向は遮らない）。
 * 4×4×4 の AABB と体の半径 0.4m で押し出す。足元が上面以上
 * （階段はその位置での斜面の高さ）のときと、足元＋1.8m が底面以下の
 * ときは対象外（建物版と同じ）。階段は斜面に登れる高さ（上面が足元
 * から 1.2m 以内）の範囲では衝突を弾かない（歩いて登るため。斜面の
 * 乗り上がりは stepMovement の足場維持が行う）。
 * エディットで開けた穴のすり抜けは対象外（穴の形状は射線のみの扱い。
 * 本家は穴を通れるが、移動の穴判定は今回の対象外とする）。
 * ボットも同じエンジンを使うため、ボットも壁で止まる。
 */
function resolvePieceCollision(
  state: GameState,
  f: FighterState,
  prevX: number,
  prevZ: number,
): boolean {
  const R = BUILDING_WALL_BODY_RADIUS;
  const feetY = f.pos.y;
  let pushed = false;
  for (let pass = 0; pass < 2; pass++) {
    let anyPushThisPass = false;
    for (const p of state.pieces) {
      if (p.type !== "wall" && p.type !== "stair") continue;
      const cx = p.gx * 4;
      const cz = p.gz * 4;
      if (
        Math.abs(f.pos.x - cx) > 2 + R + 0.05 ||
        Math.abs(f.pos.z - cz) > 2 + R + 0.05
      ) {
        continue;
      }
      const surf = pieceSurface(state, p);
      const baseY = state.world.heightAt(cx, cz);
      const bottomY = baseY + p.level * 4;
      // その位置での上面の高さ（階段は斜面、壁は平らな topY）。
      const localTopY = mantleTopYAt(surf, f.pos.x, f.pos.z);
      if (feetY >= localTopY - 0.05) continue;
      if (feetY + 1.8 <= bottomY) continue;
      // 階段：斜面に登れる高さなら衝突を弾かない（歩いて登る）。
      if (p.type === "stair" && localTopY <= feetY + MANTLE_MAX_HEIGHT) {
        continue;
      }
      const minX = surf.minX;
      const maxX = surf.maxX;
      const minZ = surf.minZ;
      const maxZ = surf.maxZ;
      const qx = Math.max(minX, Math.min(f.pos.x, maxX));
      const qz = Math.max(minZ, Math.min(f.pos.z, maxZ));
      let ddx = f.pos.x - qx;
      let ddz = f.pos.z - qz;
      const d2 = ddx * ddx + ddz * ddz;
      if (d2 >= R * R) continue;
      if (d2 > 1e-12) {
        const d = Math.sqrt(d2);
        const push = R - d;
        ddx /= d;
        ddz /= d;
        f.pos.x += ddx * push;
        f.pos.z += ddz * push;
        pushed = true;
        anyPushThisPass = true;
      } else {
        // 中心がピースの矩形の中：最も浅い方向へ押し出す。移動前の
        // 位置が矩形の外ならそちら側を優先（閉じ込め・すり抜け防止）。
        const cands = [
          { dlx: -(f.pos.x - minX) - R, dlz: 0 },
          { dlx: maxX - f.pos.x + R, dlz: 0 },
          { dlx: 0, dlz: -(f.pos.z - minZ) - R },
          { dlx: 0, dlz: maxZ - f.pos.z + R },
        ];
        let best: { dlx: number; dlz: number } | null = null;
        let bestMag = Infinity;
        let bestPref: { dlx: number; dlz: number } | null = null;
        let bestPrefMag = Infinity;
        for (const c of cands) {
          const mag = Math.abs(c.dlx) + Math.abs(c.dlz);
          const pref =
            (c.dlx < 0 && prevX < minX) ||
            (c.dlx > 0 && prevX > maxX) ||
            (c.dlz < 0 && prevZ < minZ) ||
            (c.dlz > 0 && prevZ > maxZ);
          if (pref && mag < bestPrefMag) {
            bestPref = c;
            bestPrefMag = mag;
          }
          if (mag < bestMag) {
            best = c;
            bestMag = mag;
          }
        }
        const use = bestPref ?? best;
        if (!use) continue;
        f.pos.x += use.dlx;
        f.pos.z += use.dlz;
        pushed = true;
        anyPushThisPass = true;
      }
    }
    if (!anyPushThisPass) break;
  }
  return pushed;
}

/**
 * 最も近いドア（maxDist m 以内）。requireFacing のときは、ファイターが
 * そちらを向いているものだけ（正面 0.3 以上）。Eキー開閉・HUD表示用。
 * 2階から1階のドアは開けられない（高さの範囲も見る）。
 */
export function nearestDoor(
  state: GameState,
  f: FighterState,
  maxDist: number,
  requireFacing = false,
): DoorState | null {
  let best: DoorState | null = null;
  let bestD = Infinity;
  const fx = -Math.sin(f.yaw);
  const fz = -Math.cos(f.yaw);
  for (const d of state.doors) {
    const dx = d.x - f.pos.x;
    const dz = d.z - f.pos.z;
    const dist = Math.hypot(dx, dz);
    if (dist > maxDist || dist >= bestD) continue;
    if (requireFacing && dist >= 1 && (dx * fx + dz * fz) / dist < 0.3) continue;
    if (f.pos.y < d.y - 0.5 || f.pos.y > d.y + DOOR_HEIGHT + 0.5) continue;
    best = d;
    bestD = dist;
  }
  return best;
}

/** HUD のドアプロンプト用：近くのドアと開く／閉じるのどちらか。無ければ null。 */
export function doorPromptFor(
  state: GameState,
  f: FighterState,
): { door: DoorState; action: "open" | "close" } | null {
  const d = nearestDoor(state, f, INTERACT_RANGE, true);
  if (!d) return null;
  return { door: d, action: d.open ? "close" : "open" };
}

/** ドアの開閉を反転し、新しい開閉状態を返す。開閉音（door）を出す。 */
export function toggleDoor(state: GameState, door: DoorState): boolean {
  door.open = !door.open;
  emitSound(state, "door", { x: door.x, y: door.y + 1.2, z: door.z });
  return door.open;
}

/**
 * ドアの毎ティック処理（0702 #8）。updateGame から stepChestInteract の
 * 前に呼ぶ。
 * - Eキータップ（pickupWeapon パルス）：正面のドアを1枚開閉する。
 *   武器拾得との二重発動を防ぐため、開閉したらパルスを消す。
 * - 自動開放：設定オンなら近づいただけで開く。ボットは設定に関わらず
 *   自動で開ける（ドアの前で詰まらないようにする）。
 * 開けたドアは閉め直すまで開いたまま（本家と同じ）。
 */
function stepDoors(state: GameState): void {
  if (state.phase !== "playing" || state.doors.length === 0) return;
  for (const f of allFighters(state)) {
    if (!f.alive || f.downed || f.gliding || !f.grounded) continue;
    if (!f.input.pickupWeapon) continue;
    const door = nearestDoor(state, f, INTERACT_RANGE, true);
    if (!door) continue;
    toggleDoor(state, door);
    f.input.pickupWeapon = false;
  }
  for (const f of allFighters(state)) {
    if (!f.alive || f.downed || f.gliding || !f.grounded) continue;
    if (!openDoorsAutomatically && !f.isBot) continue;
    for (const d of state.doors) {
      if (d.open) continue;
      if (Math.hypot(d.x - f.pos.x, d.z - f.pos.z) > DOOR_AUTO_OPEN_DIST) continue;
      if (f.pos.y < d.y - 0.5 || f.pos.y > d.y + DOOR_HEIGHT + 0.5) continue;
      toggleDoor(state, d);
    }
  }
}

/**
 * ドアの体当たりの届く範囲にある閉じたドア（1702 #4・#5）。
 * ドアの面からの距離（side）・横位置（lateral）・高さで見る
 * （doorBlocksMove と同じ幾何。壁の当たり判定は
 * resolveBuildingWallCollision が別に持つため、ここではドアの面だけを見る）。
 */
function doorInBashRange(
  state: GameState,
  f: FighterState,
  range: number,
): DoorState | null {
  for (const d of state.doors) {
    if (d.open) continue;
    const nx = -Math.sin(d.rotY);
    const nz = Math.cos(d.rotY);
    const tx = Math.cos(d.rotY);
    const tz = Math.sin(d.rotY);
    const side = (f.pos.x - d.x) * nx + (f.pos.z - d.z) * nz;
    if (Math.abs(side) >= range) continue;
    const lateral = (f.pos.x - d.x) * tx + (f.pos.z - d.z) * tz;
    if (Math.abs(lateral) > d.width / 2 + 0.35) continue;
    if (f.pos.y > d.y + d.height || f.pos.y + 1.8 < d.y) continue;
    return d;
  }
  return null;
}

/** ドアを開く（既に開いていれば何もしない）。開閉音（door）を出す。 */
function openDoor(state: GameState, door: DoorState): boolean {
  if (door.open) return false;
  door.open = true;
  emitSound(state, "door", { x: door.x, y: door.y + 1.2, z: door.z });
  return true;
}

/**
 * スライドの体当たり（キック）とドアの体当たり（1702 #4・#5）。
 * 移動の直後に呼ぶ（updateGame の移動ループの後）。
 * - #4 スライド中：敵へのキック（ノックバックのみ・HPダメージなし。
 *   本家の引用に敵へのダメージの記述がないため）、物（プロップ）への
 *   小ダメージ、閉じたドアの開放。
 * - #5 ダッシュ中（自動開放オフ時のみ）：閉じたドアへ体当たりで開く。
 *   自動開放オン時は stepDoors が既に開けるため何もしない。
 * 味方（isTeammate）・ダウン中・グライダー中はキックの対象外。
 */
function stepSlideKickAndDoorBash(state: GameState): void {
  if (state.phase !== "playing") return;
  for (const f of allFighters(state)) {
    if (!f.alive || f.downed || f.gliding || !f.grounded) continue;
    // #5 ダッシュのドア体当たり（自動開放オフ時のみ）。
    if (!openDoorsAutomatically && isSprinting(state, f)) {
      const door = doorInBashRange(state, f, DASH_DOOR_BASH_RANGE);
      if (door) openDoor(state, door);
    }
    if (!f.sliding) continue;
    // #4 スライドでドアを体当たりで開ける。
    const door = doorInBashRange(state, f, SLIDE_DOOR_BASH_RANGE);
    if (door) openDoor(state, door);
    // #4 スライドで物（プロップ）に小ダメージ（木・岩・車のみ。
    // bush・house は収穫対象外のため体当たりの対象外）。
    let bestProp: Prop | null = null;
    let bestPropD = SLIDE_KICK_RANGE;
    for (const p of state.world.props) {
      if (p.hp !== undefined && p.hp <= 0) continue;
      if (PROP_DEFAULT_HP[p.kind] === undefined) continue;
      const d = Math.hypot(p.x - f.pos.x, p.z - f.pos.z);
      if (d > SLIDE_KICK_RANGE || d >= bestPropD) continue;
      if (Math.abs(p.y - f.pos.y) > 2) continue;
      bestProp = p;
      bestPropD = d;
    }
    if (bestProp) {
      const lastHit = slidePropHitAt.get(bestProp) ?? -Infinity;
      if (state.time - lastHit >= SLIDE_PROP_HIT_COOLDOWN) {
        slidePropHitAt.set(bestProp, state.time);
        const curHp = propHpFor(bestProp);
        bestProp.hp = Math.max(0, curHp - SLIDE_PROP_DAMAGE);
        if (f === state.player) {
          emitSound(state, "hit", {
            x: bestProp.x,
            y: bestProp.y + 1,
            z: bestProp.z,
          });
        }
      }
    }
    // #4 スライドで敵をキック：ノックバックのみ（HPダメージなし）。
    for (const target of allFighters(state)) {
      if (target === f || !target.alive || target.downed || target.gliding) {
        continue;
      }
      if (isTeammate(f, target)) continue;
      const dx = target.pos.x - f.pos.x;
      const dz = target.pos.z - f.pos.z;
      const dist = Math.hypot(dx, dz);
      if (dist > SLIDE_KICK_RANGE) continue;
      if (Math.abs(target.pos.y - f.pos.y) > 2) continue;
      let byTarget = slideKickAt.get(f);
      if (!byTarget) {
        byTarget = new Map();
        slideKickAt.set(f, byTarget);
      }
      const lastAt = byTarget.get(target) ?? -Infinity;
      if (state.time - lastAt < SLIDE_KICK_COOLDOWN) continue;
      byTarget.set(target, state.time);
      // 重なっているときはスライダーの向きへ押す。
      let nx = dx;
      let nz = dz;
      if (dist < 1e-6) {
        const fw = forwardOf(f.yaw);
        nx = fw.x;
        nz = fw.z;
      } else {
        nx /= dist;
        nz /= dist;
      }
      knockbackVel.set(target, {
        x: nx * SLIDE_KICK_SPEED,
        z: nz * SLIDE_KICK_SPEED,
      });
      // キック音：当事者のどちらかがプレイヤーのときだけ鳴らす
      // （ボット同士のキックでヒットマーカー音が鳴らないようにする）。
      if (f === state.player || target === state.player) {
        emitSound(state, "hit", { ...target.pos });
      }
    }
  }
}

/**
 * エディット中にクロスヘアで狙っているタイル（0702 #4）。
 * 目（pos.y + 1.5）から視線（aimDir）で壁面と交わるタイルを返す。
 * 壁の外・壁面と平行なら null。
 */
function aimedEditTile(
  state: GameState,
  f: FighterState,
  piece: BuildPiece,
): number | null {
  const origin = { x: f.pos.x, y: f.pos.y + 1.5, z: f.pos.z };
  const dir = aimDir(f.input.yaw, f.input.pitch ?? 0);
  const baseY = state.world.heightAt(piece.gx * 4, piece.gz * 4);
  return tileIndexAtPiece(piece, baseY, origin, dir);
}

/** Auto Confirm Edits 用：エディットに入ったときに狙っていたタイル。 */
const editSeenTile = new WeakMap<FighterState, number | null>();

/**
 * エディットを確定して抜ける（0702 #4）。狙っているタイルがあれば
 * そのタイルの開閉を反転し、無ければ（壁の外を向いている等）旧来の
 * 中央の穴の開閉を反転する。ただしタイル編集済みの壁で狙いが無いときは
 * 何も変えずに抜けるだけ（既存のタイル編集を壊さない）。
 */
function applyEditConfirm(state: GameState, f: FighterState, piece: BuildPiece): void {
  const tile = f.editingTile ?? aimedEditTile(state, f, piece);
  if (tile !== null) {
    toggleEditTile(piece, tile);
  } else if (pieceEditTiles(piece).length === 0) {
    togglePieceEdit(piece);
  }
  f.editing = false;
  f.editingPieceId = null;
  f.editingTile = null;
  editSeenTile.delete(f);
}

/**
 * 建築エディット（P1・Gキー。0702 #4 で拡張）。
 * G1回目：狙った自分の壁をエディット状態に入る（editing=true）。
 * 確定：G2回目（toggleEdit）または左クリック（confirmEdit）で、
 * 狙っているタイルの開閉を適用してエディットを終える。
 * Auto Confirm Edits 設定オンのときは、狙ったタイルが決まった瞬間に
 * 確定する（クリック不要）。Confirm Edit on Release 設定のときは
 * コンポーネントが離したフレームで confirmEdit を送るため、エンジン側の
 * 扱いは押した瞬間の確定と同じ。
 * エディット中は撃てない（tryFire が弾く）・置けない（canPlacePiece が弾く）。
 * 対象の壁が壊れた・離れすぎた場合はエディットを解除する（穴は変わらない）。
 */
/**
 * ランチパッド（1102 #13・ジャンプパッド）。
 * 地面にいるファイターがパッドの中心 1.6m 以内にいたら初速 22m/s で
 * 跳ね上げる（約 9.7m。落下ダメージ開始 15m 未満のため着地で死なない）。
 * 前進ブーストは無い（移動は従来の WASD のまま）。ボットも同じく発動する。
 */
/** ランチパッドで打ち上がった者が、頂点で自由落下に入るための武装（エモート #2）。 */
const launchpadSkydivingArmed = new WeakMap<FighterState, boolean>();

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
      // エモート #2：打ち上げ後、頂点で自由落下に入り、グライダーを
      // 再展開できるよう武装する（BRでも。ゼロビルド限定の制限を外す）。
      launchpadSkydivingArmed.set(f, true);
      // ランチパッドの発射音（0502 #11）：踏んだ瞬間に位置付きで鳴らす。
      emitSound(state, "launchpad", { ...f.pos });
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
      f.editingTile = null;
      editSeenTile.delete(f);
      return;
    }
    const dx = piece.gx * 4 - f.pos.x;
    const dz = piece.gz * 4 - f.pos.z;
    // B-8・2026-11-27 Team C：エディット解除の距離を方向別にする
    // （前方 10m・横 6.6m の楕円。旧式は全方向 6m）。角度は視線方向
    // からの角度（atan2(|横距離|, 前方距離））で求め、その方向の
    // 許容距離（editRangeForDirection）を超えたら解除する。
    // EDIT_RANGE は旧定数（5m）。解除判定にはもう使わない。
    const fw = forwardOf(f.yaw);
    const rt = rightOf(f.yaw);
    const fd = dx * fw.x + dz * fw.z;
    const ld = dx * rt.x + dz * rt.z;
    const dist = Math.hypot(dx, dz);
    const allowed = editRangeForDirection(Math.atan2(Math.abs(ld), fd));
    if (dist > allowed) {
      f.editing = false;
      f.editingPieceId = null;
      f.editingTile = null;
      editSeenTile.delete(f);
      return;
    }
    // 狙っているタイルを毎ティック更新する（HUD・確定処理が読む）。
    f.editingTile = aimedEditTile(state, f, piece);
    // Auto Confirm Edits：狙ったタイルが決まった瞬間に確定する。
    if (autoConfirmEdits && f.editingTile !== null && editSeenTile.get(f) !== f.editingTile) {
      applyEditConfirm(state, f, piece);
      return;
    }
    if (f.editingTile !== null) editSeenTile.set(f, f.editingTile);
    // 確定：Gキー2回目（toggleEdit）または左クリック（confirmEdit）。
    if (f.input.toggleEdit || f.input.confirmEdit) {
      applyEditConfirm(state, f, piece);
    }
    return;
  }
  if (!f.input.toggleEdit) return;
  const target = findEditTarget(state, f);
  if (target) {
    f.editing = true;
    f.editingPieceId = target.id;
    // 入った瞬間の狙いを記録する（Auto Confirm の初回判定用）。
    f.editingTile = aimedEditTile(state, f, target);
    editSeenTile.delete(f);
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
  // 0702 #4：タイル編集も含めて閉じる（edited だけでは足りない）。
  if (piece) clearEditTiles(piece);
  f.editing = false;
  f.editingPieceId = null;
  f.editingTile = null;
  editSeenTile.delete(f);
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
  // ダウン中は拾えない（DBNO・2026-11-26 A班）。
  if (p.downed) return;
  if (!p.input.pickupWeapon) return;
  if (p.interact) return;
  const item = nearestWeaponLoot(state, p, PICKUP_RADIUS);
  if (!item) return;
  // 手動拾得（1102 #4）：満杯時は装備中の武器と無条件に交換する。
  if (pickUp(state, p, item, true)) {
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
    // ダウン中は拾えない（DBNO・2026-11-26 A班）。
    if (f.downed) continue;
    for (const item of snapshot) {
      if (taken.has(item.id)) continue;
      // プレイヤーの武器は自動拾得オフなら Eキー拾得に任せる。
      if (item.kind === "weapon" && f === state.player && !autoPickupWeapons) {
        continue;
      }
      const dx = item.pos.x - f.pos.x;
      const dz = item.pos.z - f.pos.z;
      if (dx * dx + dz * dz > PICKUP_RADIUS * PICKUP_RADIUS) continue;
      // 自動拾得（1102 #4）：手動ルールは使わない。pickUp の manual=false
      // により満杯時の交換は同種・高レアのみのまま。
      if (pickUp(state, f, item, false)) {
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
    // 落としたときの残弾を保存する（1102 #3）。拾い直すとこの残弾で復元される。
    ammoInMag: inst.ammoInMag,
  });
  f.slots[f.currentSlot] = null;
  return true;
}

/**
 * 弾薬を地面に落とす（2026-11-26 Team C #5）。
 * 所持数から減らし、プレイヤー位置の近くに LootItem kind "ammo" として置く
 * （dropCurrentWeapon と同じ位置）。amount は所持数でクランプする。
 * 戻り値は実際に落とした数（0 = 持っていない・amount<=0）。
 */
export function dropAmmo(
  state: GameState,
  f: FighterState,
  ammoType: AmmoType,
  amount: number,
): number {
  const have = f.ammo[ammoType] ?? 0;
  const n = Math.max(0, Math.min(Math.floor(amount), have));
  if (n <= 0) return 0;
  f.ammo[ammoType] = have - n;
  state.loot.push({
    id: state.nextId++,
    kind: "ammo",
    ammoType,
    amount: n,
    rarity: "common",
    pos: { x: f.pos.x, y: f.pos.y + 0.5, z: f.pos.z },
    fromChest: false,
  });
  return n;
}

/**
 * 素材を地面に落とす（2026-11-26 Team C #5）。
 * 所持数から減らし、プレイヤー位置の近くに LootItem kind "material"
 * （material フィールド付き）として置く。拾得時はその素材に加算される。
 * 戻り値は実際に落とした数（0 = 持っていない・amount<=0）。
 */
export function dropMaterial(
  state: GameState,
  f: FighterState,
  material: BuildMaterial,
  amount: number,
): number {
  const have = f.materials[material] ?? 0;
  const n = Math.max(0, Math.min(Math.floor(amount), have));
  if (n <= 0) return 0;
  f.materials[material] = have - n;
  state.loot.push({
    id: state.nextId++,
    kind: "material",
    material,
    amount: n,
    rarity: "common",
    pos: { x: f.pos.x, y: f.pos.y + 0.5, z: f.pos.z },
    fromChest: false,
  });
  return n;
}

/**
 * 回復アイテムを地面に落とす（C-7・2026-11-27 Team C。Team D の UI が
 * このシグネチャで呼ぶため変えないこと）。
 * dropAmmo／dropMaterial と同じ型：所持数でクランプして減らし、
 * プレイヤー位置の近くに LootItem kind "heal"（healKind 付き）として
 * 置く。戻り値は実際に落とした数（0 = 持っていない・amount<=0）。
 */
export function dropHeal(
  state: GameState,
  f: FighterState,
  kind: HealKind,
  amount: number,
): number {
  const have = f.heals[kind] ?? 0;
  const n = Math.max(0, Math.min(Math.floor(amount), have));
  if (n <= 0) return 0;
  f.heals[kind] = have - n;
  state.loot.push({
    id: state.nextId++,
    kind: "heal",
    healKind: kind,
    amount: n,
    rarity: "common",
    pos: { x: f.pos.x, y: f.pos.y + 0.5, z: f.pos.z },
    fromChest: false,
  });
  return n;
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

/**
 * ルート拾得の本体。manual=true は Eキー手動拾得、false は自動拾得。
 * （1102 #4：両者の満杯時交換ルールはここで分離する。）
 */
function pickUp(
  state: GameState,
  f: FighterState,
  item: LootItem,
  manual = false,
): boolean {
  switch (item.kind) {
    case "weapon": {
      if (!item.weaponDefId) return false;
      const hadWeapon = f.slots.some((s) => s !== null);
      const inst = createWeaponInstance(item.weaponDefId);
      // 残弾の復元（1102 #3）：ammoInMag が付いているルート（プレイヤーが
      // 落とした武器）だけその残弾で拾う。未設定のルート（宝箱・床ルート・
      // 古いセーブ由来）は createWeaponInstance の満タンのままにする。
      // 範囲外の値は 0..magSize にクランプする。
      if (typeof item.ammoInMag === "number" && Number.isFinite(item.ammoInMag)) {
        const def = getWeapon(item.weaponDefId);
        inst.ammoInMag = Math.max(
          0,
          Math.min(def.magSize, Math.floor(item.ammoInMag)),
        );
      }
      const empty = f.slots.findIndex((s) => s === null);
      if (empty !== -1) {
        f.slots[empty] = inst;
        // 最初の武器は自動装備する（1102 #5・v6.20）。武器所持数が 0 の
        // ときだけ currentSlot を移す。2本目以降は装備を変えない。
        // スポーン直後（currentSlot: 0・空スロット）も同じ分岐で
        // currentSlot 0 のまま変わらない。つるはし持ち（currentSlot: 5）
        // で最初の武器を拾うと、そのスロットへ移る。
        if (!hadWeapon) f.currentSlot = empty;
        return true;
      }
      // 満杯時の交換。自動拾得は本家の自動アップグレードと同じく
      // 「同じ武器種のより高いレア度」のときだけ（1502項目7）。
      // 手動拾得（Eキー）は種類・レア度の制限なしで装備中の武器と
      // 無条件に交換する（1102 #4・Hold to Swap）。
      const cur = f.slots[f.currentSlot];
      if (!manual) {
        if (!cur) return false;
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
      // 交換で落とす古い武器は残弾付きで地面に残す（1102 #3 と連動）。
      // つるはし持ち（currentSlot: 5・cur なし）で満杯のときは
      // スロット0の武器と交換する（つるはし自体は落とせないため）。
      // 満杯ならスロット0は必ず埋まっている。
      const swapIndex = cur ? f.currentSlot : 0;
      const old = f.slots[swapIndex];
      if (!old) return false;
      let rarity: Rarity = "common";
      try {
        rarity = getWeapon(old.defId).rarity;
      } catch {
        rarity = "common";
      }
      state.loot.push({
        id: state.nextId++,
        kind: "weapon",
        weaponDefId: old.defId,
        amount: 1,
        rarity,
        pos: { x: f.pos.x, y: f.pos.y + 0.5, z: f.pos.z },
        fromChest: false,
        ammoInMag: old.ammoInMag,
      });
      f.slots[swapIndex] = inst;
      f.currentSlot = swapIndex;
      // （2026-11-27 拾得交換班：満杯交換で装備中の武器が変わったので、
      // トリガーの前状態を忘れる。C-1・Team B と同じパターン。拾得は
      // equipUntil を立てないため、忘れないと旧武器で発射したときの
      // firingPrev=true が残り、新しいセミオート武器は引き続けのまま
      // 離して引き直すまで撃てない（無期限の遅れ）。空きスロットへの
      // 拾得では装備武器が変わらないため、ここ（交換分岐）だけが対象。）
      firingPrev.set(f, false);
      return true;
    }
    case "ammo": {
      if (!item.ammoType) return false;
      // A-2・2026-11-27 Team A：本家ボットは弾薬を拾わない
      // （Fortnite Wiki「AIs」— "Searching Ammo Crates and not picking
      // up the ammo"）。false を返すと stepPickups が地面に残すため、
      // プレイヤーが後から拾える。ボットのリロードは無限予備弾薬
      // （#11）のため、拾得を止めてもボットの戦闘は壊れない。
      if (f.isBot) return false;
      f.ammo[item.ammoType] = (f.ammo[item.ammoType] ?? 0) + item.amount;
      return true;
    }
    case "heal": {
      if (!item.healKind) return false;
      const def = HEALS.find((h) => h.id === item.healKind);
      if (!def) return false;
      const cur = f.heals[item.healKind] ?? 0;
      // C-6・2026-11-27 Team C：満杯なら拾わず地面に残す（false を返す）。
      // 部分的に入るときは入る分だけ加算し、残量を item.amount に
      // 書き戻して false を返す（残りは地面に残る）。全部入るときだけ
      // true（地面から消える）。旧式はクランプして常に true を返し、
      // 満杯でも地面のアイテムが消滅していた。
      const room = def.maxStack - cur;
      if (room <= 0) return false;
      const take = Math.min(room, item.amount);
      f.heals[item.healKind] = cur + take;
      item.amount -= take;
      return item.amount <= 0;
    }
    case "material": {
      // 素材種別つきルートはその素材に加算する（2026-11-26 Team C #5）。
      // material 未設定の旧ルート（宝箱など）は従来通り木材に加算する。
      const mat = item.material ?? "wood";
      f.materials[mat] = (f.materials[mat] ?? 0) + item.amount;
      return true;
    }
    case "bars": {
      // Bars 通貨（マップ #24）。試合中の通貨として加算する。
      // 自販機・NPC の本格実装までは使う場所がない（貯めるだけ）。
      f.bars = (f.bars ?? 0) + item.amount;
      if (f === state.player) state.stats.barsEarned = (state.stats.barsEarned ?? 0) + item.amount;
      return true;
    }
  }
}

/**
 * ストームサージ（1702 Team A #7。本家は残り人数が多い間、与ダメージが
 * 基準未満のプレイヤーに5秒ごとに25ダメージ）。
 * 1302 Team A #1：本家は「縮小中は警告のみ、縮小が終わって待機に入って
 * から発動」のため、待機フェーズ（s.state === "waiting"、フェーズ1以降）
 * のときにだけ発動する。縮小中・終了後（done）はダメージなし（タイマーを
 * リセットし、待機に入り直したときに5秒を数え直す）。旧実装は待機・縮小・
 * done の区別なく毎ティック呼ばれていた。
 * 1302 Team A #3：判定はチーム単位の与ダメージ合算（getTeamDamageDealt）。
 * ソロは teamId 0 のため本人分だけ＝従来通りの個人判定。
 * xcordは全員BOTのソロ戦のため条件を適応：フェーズごとの残り人数の閾値は
 * getStormSurgeAliveThreshold、対象は与ダメージ50未満の全ファイター
 * （プレイヤー・ボットとも）。ダメージはHPに直接入る（シールド貫通）。
 * 0302 #3：サージで倒された者は即全滅（forceFull=true。本家はチーム
 * モードでもサージ死はダウンではなく即全滅）。
 * 0302 #5：ダウン中の者はHPではなく気力バーへのダメージ（25ダメージ＝
 * 気力12.5秒分）。サージのダメージも累計ストームダメージに数える。
 */
function stepStormSurge(state: GameState, dt: number): void {
  const s = state.storm;
  // 待機フェーズ以外（縮小中・done・フェーズ0）では発動しない。
  if (s.phaseIndex <= 0 || s.state !== "waiting") {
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
  // チーム単位の与ダメージ合算をチームごとに1回だけ計算する
  // （teamId 0＝ソロは各ファイター本人分だけ）。
  const teamDamage = new Map<number, number>();
  for (const f of allFighters(state)) {
    const teamId = f.teamId ?? 0;
    if (teamId === 0) continue;
    teamDamage.set(teamId, (teamDamage.get(teamId) ?? 0) + (f.damageDealt ?? 0));
  }
  for (const f of allFighters(state)) {
    if (!f.alive) continue;
    // ダウン直後の無敵（0302 #5）：数秒間はサージのダメージも受けない。
    // 累計ストームダメージにも数えない（無敵中は被弾そのものが無い扱い）。
    if (f.downed === true && (f.downedInvulnUntil ?? 0) > state.time) continue;
    const teamId = f.teamId ?? 0;
    const dealt =
      teamId === 0 ? (f.damageDealt ?? 0) : (teamDamage.get(teamId) ?? 0);
    if (dealt >= STORM_SURGE_DAMAGE_THRESHOLD) continue;
    f.stormTotalDamage = (f.stormTotalDamage ?? 0) + STORM_SURGE_DAMAGE;
    f.lastDamagedAt = state.time;
    noteDamageZB(state, f);
    if (f.downed === true) {
      // ダウン中は気力バーへのダメージ（0302 #5）。即全滅にはしない。
      f.bleedoutLeft = Math.max(
        0,
        (f.bleedoutLeft ?? 0) - STORM_SURGE_DAMAGE / 2,
      );
      if (
        (f.bleedoutLeft ?? 0) <= 0 ||
        (f.stormTotalDamage ?? 0) >= STORM_SICKNESS_ELIM_DAMAGE
      ) {
        // S-1：サージ死も直近の攻撃者にキルクレジットを付ける。
        completeDown(state, f, stormKillerFor(state, f), "ストームサージ");
        if (state.phase === "ended") return;
      }
      continue;
    }
    f.hp -= STORM_SURGE_DAMAGE;
    if (
      f.hp <= 0 ||
      (f.stormTotalDamage ?? 0) >= STORM_SICKNESS_ELIM_DAMAGE
    ) {
      f.hp = 0;
      f.alive = false;
      // サージ死は即全滅（0302 #3）。800のシックネス即死も同じく即全滅。
      // S-1：直近の攻撃者にキルクレジットを付ける。
      handleDeath(
        state,
        f,
        stormKillerFor(state, f),
        "ストームサージ",
        undefined,
        true,
      );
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
    // 終了後（done）はサージを呼ばない（1302 Team A #1）。最終円が
    // 閉じた後のサージの追い打ちは本家にない。ストームダメージ自体は
    // 最終フェーズの damagePct（10%/秒）で継続する。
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
 * ストームダメージ（1702 Team A #2・#5・#6。0302 #4・#5 で置き換え）。
 * 本家通り最大HPに対する割合ダメージで、シールド・オーバーシールドは
 * 貫通してHPに直接入る（ゼロビルドのオーバーシールドも同じ）。
 * HP1落下生存とは別仕組みのため、そちら（落下ダメージ側）は残してある。
 * フェーズ0は damagePct=0 のためダメージなし。
 * ストームシックネス（0302 #4）：累計ストームダメージが500で警告、
 * 600で3倍、800で即全滅。円内に戻っても解除されない（累計のため）。
 * ダウン中の者（0302 #5）：HPではなく気力バーへのダメージ
 * （bleedoutLeft -= dmg / 2。100ダメージ相当で気力50秒分）。即全滅
 * にはしない。ただし気力切れ・累計800到達では完全ダウンする。
 * ダウン直後の数秒の無敵（downedInvulnUntil）の間は、ストーム
 * ダメージも受けず累計ストームダメージにも数えない（武器・落下と同様）。
 * なおストーム本体でHP0になる分にはダウンに入るのが本家通り
 * （forceFull は付けない。サージ死・800即死との違いに注意）。
 */
function applyStormDamage(state: GameState, damagePct: number, dt: number): void {
  if (dt <= 0) return;
  if (damagePct <= 0) return;
  // 2302 #3：1秒ごとのティックにまとめる。蓄積が1秒未満の間は
  // ダメージを与えず、1秒分たまったときだけその秒数分をまとめて
  // 与える（合計DPSは不変。端数は次回へ繰り越す）。
  const acc = (stormTickAcc.get(state) ?? 0) + dt;
  if (acc < 1) {
    stormTickAcc.set(state, acc);
    return;
  }
  const tickSeconds = Math.floor(acc);
  stormTickAcc.set(state, acc - tickSeconds);
  const tickDt = tickSeconds;
  const baseDps = (damagePct * FIGHTER_MAX_HP) / 100;
  for (const f of allFighters(state)) {
    if (!f.alive) continue;
    const dx = f.pos.x - state.storm.center.x;
    const dz = f.pos.z - state.storm.center.z;
    if (Math.hypot(dx, dz) <= state.storm.radius) continue;
    // ダウン直後の無敵（0302 #5）：数秒間はストームダメージも受けない。
    // 累計ストームダメージにも数えない（無敵中は被弾そのものが無い扱い）。
    if (f.downed === true && (f.downedInvulnUntil ?? 0) > state.time) continue;
    // ストームシックネス：累計ストームダメージ600以上で3倍。
    const sick =
      (f.stormTotalDamage ?? 0) >= STORM_SICKNESS_THRESHOLD_DAMAGE;
    const dmg = baseDps * (sick ? STORM_SICKNESS_MULT : 1) * tickDt;
    f.stormTotalDamage = (f.stormTotalDamage ?? 0) + dmg;
    f.lastDamagedAt = state.time;
    noteDamageZB(state, f);
    // ストームダメージティック音（0502 #8・2302 #3）：プレイヤー本人の
    // 被弾のときだけ鳴らす。ダメージ自体が1秒ごとのティックになった
    // ため、音はダメージの入るティックと一致する（旧式の1秒ゲートは
    // 浮動小数点の蓄積誤差でティックを1回飛ばすことがあったため廃止）。
    // ボット分は鳴らさない（hit／damage と同じプレイヤー中心の設計で、
    // 99人分のティック音がキューに溜まるのを防ぐ）。位置付き＝距離減衰あり。
    if (f === state.player) {
      emitSound(state, "storm-tick", { ...f.pos });
    }
    const elim =
      (f.stormTotalDamage ?? 0) >= STORM_SICKNESS_ELIM_DAMAGE;
    if (f.downed === true) {
      // ダウン中は気力バーへのダメージ（0302 #5）。
      f.bleedoutLeft = Math.max(0, (f.bleedoutLeft ?? 0) - dmg / 2);
      if ((f.bleedoutLeft ?? 0) <= 0 || elim) {
        // S-1：ダウン中のストーム死も直近の攻撃者にキルクレジットを付ける。
        completeDown(state, f, stormKillerFor(state, f), "ストーム");
        if (state.phase === "ended") return;
      }
      continue;
    }
    f.hp -= dmg;
    if (f.hp <= 0 || elim) {
      f.hp = 0;
      f.alive = false;
      // elim（累計800）のときだけ即全滅。HP0だけならダウンに入る
      // （本家通り。forceFull は付けない）。
      // S-1：直近の攻撃者にキルクレジットを付ける。
      handleDeath(
        state,
        f,
        stormKillerFor(state, f),
        "ストーム",
        undefined,
        elim || undefined,
      );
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

  // 自由落下（スカイダイビング。エモート #1）。
  for (const f of allFighters(state)) {
    if (f.alive && f.skydiving) stepSkydiving(state, f, step);
  }

  // グライダー降下。
  for (const f of allFighters(state)) {
    if (f.alive && f.gliding) stepGliding(state, f, step);
  }

  // 移動（歩行・ダッシュ・ジャンプ・重力。自由落下中・運転中は扱わない）。
  for (const f of allFighters(state)) {
    if (f.alive && !f.gliding && !f.skydiving && f.vehicleId == null) {
      stepMovement(state, f, step);
    }
  }

  // 建築ピースの建て込み時間（B-5・2026-11-27 Team C）：置いた直後の
  // ピースが 16HP/秒で固まる。形成期間内のピースだけが対象
  // （stepPieceHpRamp が期間で絞る）。毎ティック1回だけ呼ぶ。
  stepPieceHpRamp(state, step);

  // スライドの体当たり（キック）・ダッシュのドア体当たり（1702 #4・#5）。
  stepSlideKickAndDoorBash(state);

  // ランチパッド（1102 #13。乗ると高く跳ぶ）。
  stepLaunchPads(state);

  // ラマの逃走・補給物資の落下・乗り物の運転（2026-11-26 Team B）。
  stepLlamas(state, step);
  stepSupplyDrops(state, step);
  stepVehicles(state, step);

  // 1v1：アリーナの外に出られないよう、外周（±20m）で位置を止める。
  // 外周の壁の描画は未実装（当たり判定＝クランプのみ。報告書に明記）。
  if (state.mode === "duel") {
    const bound = DUEL_ARENA_HALF - DUEL_ARENA_MARGIN;
    for (const f of allFighters(state)) {
      f.pos.x = clamp(f.pos.x, -bound, bound);
      f.pos.z = clamp(f.pos.z, -bound, bound);
    }
  }

  // ダウン（DBNO）・蘇生・リブート（2026-11-26 A班）。
  // 蘇生・リブートのチャンネル開始は宝箱より優先する。
  stepReviveInteract(state);
  stepRebootInteract(state);
  // 進行中の蘇生・リブートのチャンネル継続条件を検証する（updateInteract より前）。
  stepValidateDbnoInteract(state);

  // ドア（0702 #8）：Eキー開閉・自動開放。宝箱より先に呼ぶ
  // （Eタップでドアを開けたティックに武器拾得が走らないようにする）。
  stepDoors(state);

  // 宝箱の開封（Eキー長押し・P6枠。開封時間 1.0秒）。
  stepChestInteract(state);

  // インタラクト（Eキー長押し。移動・攻撃でキャンセルされる）。
  for (const f of allFighters(state)) {
    if (f.alive && !f.gliding && !f.skydiving) updateInteract(state, f, step);
  }

  // S-4：リブートの中断中に温存した進捗を徐々に減衰させる。
  stepRebootProgressDecay(state, step);

  // 建築エディット（Gキー。エディット中は撃てない・置けない）。
  for (const f of allFighters(state)) {
    if (f.alive && !f.gliding && !f.skydiving) stepEdit(state, f);
  }

  // クリエのピース削除（Deleteキー。狙ったピースを1個消す）。
  for (const f of allFighters(state)) {
    if (f.alive && !f.gliding && f.input.deletePiece) {
      deleteAimedPiece(state, f);
    }
  }

  // スナイパーの飛翔中の弾を進める（1502項目6）。
  stepProjectiles(state, step);

  // A-10：実際の移動量を記録する（tryFire・updateSpreadNow が読む）。
  // 発射ループの直前（移動の後）に毎ティック1回だけ更新する。
  for (const f of allFighters(state)) {
    updateActualMoveSpeed(f, step);
  }

  // リロード完了・武器発射・武器ドロップ。
  for (const f of allFighters(state)) {
    if (!f.alive || f.gliding || f.skydiving) continue;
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
    // リコイル減衰（A-3）：時定数 0.12秒の指数減衰（発射ループで毎ティック）。
    const recoilDecay = Math.exp(-step / RECOIL_DECAY_TAU);
    f.recoilPitch = (f.recoilPitch ?? 0) * recoilDecay;
    f.recoilYaw = (f.recoilYaw ?? 0) * recoilDecay;
    // ドロップキー（1502項目8）：現在の武器を地面に落とす。
    if (f.input.dropWeapon) dropCurrentWeapon(state, f);
    tryFire(state, f);
    // クロスヘア用：現在の実効拡散を毎フレーム保持する（2026-11-26 Team C #6）。
    updateSpreadNow(state, f);
    if (isEnded(state)) break;
  }
  if (isEnded(state)) {
    state.stats.survivalTime = state.time;
    return;
  }

  // 建築。ターボ建築（2102 #1）：placeBuild が立ち続けていれば
  // TURBO_BUILD_INTERVAL（0.05秒）ごとに連続設置する。初回は即設置。
  for (const f of allFighters(state)) {
    if (!f.alive || f.gliding || f.downed || !f.input.placeBuild) continue;
    // ゼロビルド：建築無効（ボットの設置入力もここで弾く）。
    if (state.mode === "zeroBuild") continue;
    // クリエ：ピース数上限 500／島（上限到達時は置けない。UI が表示する）。
    if (state.mode === "creative" && state.pieces.length >= CREATIVE_PIECE_LIMIT) continue;
    const lastAt = lastBuildAt.get(f);
    if (lastAt !== undefined && state.time - lastAt < TURBO_BUILD_INTERVAL) continue;
    const type = f.input.buildPiece ?? f.selectedPiece;
    // 素材切れの自動切替（0702 #7）：設定オンなら、設置判定の前に
    // 在庫のある次の素材へ切り替える。切り替えた素材で同ティックに
    // 設置を試みるため、ターボ建築（placeBuild 長押し）も途切れない。
    if (autoMaterialChange) autoSwitchMaterialIfNeeded(f);
    if (canPlacePiece(state, f, type)) {
      const piece = placePiece(state, f, type);
      if (piece) {
        lastBuildAt.set(f, state.time);
        // 建築音（置いたピースの位置で鳴らす＝距離減衰あり）。
        // エモート #17：素材ごとに音量を変える（木・レンガは大きく、鉄は静かに）。
        emitSound(
          state,
          "build",
          {
            x: piece.gx * 4,
            y: f.pos.y + 2,
            z: piece.gz * 4,
          },
          buildSoundVolumeForMaterial(f.selectedMaterial),
        );
      }
    }
  }

  // つるはし収穫（ダウン中は不可。DBNO・2026-11-26 A班）。
  for (const f of allFighters(state)) {
    if (f.alive && !f.gliding && !f.skydiving && !f.downed) tryHarvest(state, f);
  }

  // 回復。
  for (const f of allFighters(state)) {
    if (f.alive && !f.gliding && !f.skydiving) stepHeal(state, f, step);
  }

  // ダウン中の気力を減らす（DBNO・2026-11-26 A班。0 で完全ダウン）。
  stepDowned(state, step);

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

  // リブートカードの消滅・自動拾得（DBNO・2026-11-26 A班）。
  stepRebootCards(state);

  // ビクトリークラウンの消滅・自動拾得（2102 #1・2026-11-26）。
  stepVictoryCrowns(state);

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
        saveMatchResult(true, state.stats.kills, 1, {
          hadCrown: state.player.hasCrown === true,
          mode: state.mode,
        });
      }
    } else if (aliveCount(state) === 1) {
      const winner = allFighters(state).find((f) => f.alive);
      if (winner) {
        state.winnerId = winner.id;
        state.phase = "ended";
        const won = winner === state.player;
        state.stats.placement = won ? 1 : aliveCount(state) + 1;
        saveMatchResult(won, state.stats.kills, state.stats.placement, {
          hadCrown: state.player.hasCrown === true,
          mode: state.mode,
        });
      }
    }
  }
}
