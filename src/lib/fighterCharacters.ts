// スマブラ風ファイターのキャラクターデータ。
// ユーザー承認済み (2026-11-13): 任天堂キャラクターの名前・技名を使用する。
// 描画はすべてオリジナルの Canvas ベクターアート (公式スプライトは使わない)。
// このファイルは fighterEngine.ts の型だけを import する (実行時の循環参照なし)。
// 数値は SMASH_SPEC_2026-11-13.md (SmashWiki / Ultimate Frame Data 調べ) に準拠。
// 本家のゲーム内単位をこちらの px/秒スケールへ換算したもの。
// (ジャンプ高さ: 1単位 ≒ 5.83px。走行速度はマリオ 1.76 を 1.0 とした相対値)
import type { AttackDef, AttackKind, MultiHit } from "./fighterEngine";

export type CharacterId = "mario" | "link" | "pikachu" | "kirby" | "donkeyKong" | "fox" | "krool" | "steve" | "kazuya" | "bowser" | "ganondorf";

export type ProjectileKind =
  | "fireball" | "arrow" | "boomerang" | "bomb" | "thunderJolt"
  | "thunderBolt" | "star" | "blaster" | "wave";

/** フレーム数 (60fps) を秒に変換する。エンジンは 120Hz で回るが、
// フレームデータは本家と同じ 60fps 換算で持つ (1f = 2 ティック)。
// エンジン側は秒数からフレーム数を再計算するため、ここは秒数が正本。 */
const fr = (frames: number) => frames / 60;

/** 必殺ワザの振る舞い。エンジン側で分岐して処理する。 */
export type SpecialBehavior =
  | "fireball" | "arrow" | "boomerang" | "bomb" | "thunderJolt"
  | "cape" | "reflector"
  | "spinRise" | "punchRise" | "teleport" | "dashHit"
  | "inhale" | "stone" | "hammer" | "chargePunch" | "headbutt"
  | "handSlap" | "thunder" | "tornado" | "finalCutter"
  | "blaster" | "firefox" | "spinningKong"
  | "spinAttack" | "fortress" | "elytra" | "devilWings" | "darkDive"
  | "cannonball" // キングクルールのブランダーバス (砲弾は engine の bomb 挙動で飛ぶ)
  // コマンドつかみ (本家 §14-4)。つかみ→運び→投げの 3 段で動く。
  | "flyingSlam" | "flameChoke" | "heavensDoor";

export type SpecialDef = {
  name: string;
  desc: string;
  behavior: SpecialBehavior;
  damage: number;
  baseKb: number;
  growthKb: number;
  lift: number;
  startup: number;
  active: number;
  recovery: number;
  /** 着地隙 (フレーム)。上必殺ワザのみ使う */
  landingLagF?: number;
  reach: number;
  radius: number;
  /** 飛び道具を出す場合の種類 */
  projectile?: ProjectileKind;
  projSpeed?: number;
  projGravity?: number;
  /** 多段ヒット (本家 §14-2): 必殺ワザの多段版 (DK 上B など)。 */
  hits?: MultiHit[];
};

/** 回避のフレームデータ [総フレーム, 無敵開始フレーム, 無敵終了フレーム] (本家準拠)。
    その場回避の総Fは UFD の2数表記 (例: マリオ「20/25」) のうち後者を総Fとして
    採用した。どちらが FAF でどちらが総Fかはテキストでは未確認のため、要再確認 (§14-7)。 */
export type DodgeFrames = [number, number, number];

export type CharacterDef = {
  id: CharacterId;
  name: string;
  nameEn: string;
  desc: string;
  /** 重さ (大きいほど吹っ飛びにくい)。100 = マリオ基準 (本家の数値に近い) */
  weight: number;
  /** 歩行速度の倍率 (WALK_SPEED 410px/s × 倍率)。本家 (仕様書 §7) の歩行速度に合わせる */
  walkSpeed: number;
  /** 走行速度の倍率 (WALK_SPEED × 倍率)。方向を押し続けると歩行から走行へ加速する */
  runSpeed: number;
  /** 初速ダッシュの速度の倍率 (WALK_SPEED × 倍率)。方向を押した瞬間のバースト速度 */
  dashSpeed: number;
  /** トラクション (px/s²)。方向を離したときの減速。キャラ別 (本家 §5 の値を px 換算) */
  traction: number;
  /** 空中移動速度の倍率 (マリオの空中速度 1.208 を 1.0 とした相対値) */
  airSpeed: number;
  /** 最大落下速度の倍率 (マリオの落下速度 1.5 を 1.0 とした相対値) */
  fallSpeed: number;
  /** 急降下の倍率 (既定 1.6。リンクは本家通り 1.9)。カービィの 1.968 は本家の
      絶対値 (単位/F) であって倍率ではないため、誤って指定しないこと */
  fastFallMult?: number;
  jumpVel: number;
  doubleJumpVel: number;
  /** 空中ジャンプごとの上昇速度 (カービィのみ。1回目から逓減する) */
  doubleJumpVels?: number[];
  /** 重力の倍率 (1.0 = 2600)。本家の重力比に合わせる */
  gravity: number;
  /** 空中ジャンプの回数 (カービィは 5) */
  jumps: number;
  /** ジャンプスクワット (フレーム)。既定 3F。カズヤだけ 7F (UFD) */
  jumpSquatF?: number;
  /** ヒットラグ倍率 h (本家 §1: 技ごとの倍率。既定 1.0)。
      カズヤは 0.2〜0.6 倍 (SmashWiki ヒットラグ)。技ごとの値は未公表のため
      範囲の中間値 0.4 倍を全ワザに使う */
  hitlagMult?: number;
  /** 壁ジャンプができるか (本家: マリオ・ピカチュウ・フォックスのみ可) */
  canWallJump: boolean;
  /** 回避のフレームデータ (本家準拠) */
  dodges: { spot: DodgeFrames; rollFwd: DodgeFrames; rollBack: DodgeFrames; air: DodgeFrames };
  /** 方向別空中回避の総フレーム (本家 UFD 準拠。単位 F)。方向によって総Fが大きく
      違う (マリオ: 下 71F / 上 116F、無方向 52F)。未指定のキャラ (DK: UFD の
      該当行が取得できず未検証) は無方向の値を使う。 */
  airDodgeDirTotals?: { down: number; diagDown: number; side: number; diagUp: number; up: number };
  /** 回避の陳腐化 (本家 §5): 2 秒以内に回避を繰り返したときの総フレーム。
      空中回避の本家数値は未調査のため基礎値 +5F。無敵窓は前後 2F ずつ短くなる
      (エンジン側で計算)。 */
  dodgeStale: { spot: number; rollFwd: number; rollBack: number; air: number };
  w: number;
  h: number;
  colors: { main: string; dark: string; light: string; accent: string; skin: string };
  /** 通常ワザの上書き (ダメージ・リーチ等)。指定しない項目は ATTACKS の既定値 */
  moves: Partial<Record<AttackKind, Partial<AttackDef>>>;
  specials: { neutral: SpecialDef; side: SpecialDef; up: SpecialDef; down: SpecialDef };
};

export const CHARACTERS: Record<CharacterId, CharacterDef> = {
  mario: {
    id: "mario", name: "マリオ", nameEn: "Mario", desc: "バランス型のオールラウンダー。ファイアボールで牽制し、スーパージャンプパンチで復帰。",
    weight: 98, walkSpeed: 1.0, runSpeed: 1.5, dashSpeed: 1.65, traction: 2140, airSpeed: 1.0, fallSpeed: 1.0, jumpVel: -1050, doubleJumpVel: -1050, gravity: 1.0, jumps: 1,
    canWallJump: true,
    dodges: { spot: [25, 3, 17], rollFwd: [29, 4, 15], rollBack: [34, 5, 16], air: [52, 3, 29] },
    airDodgeDirTotals: { down: 71, diagDown: 77, side: 87, diagUp: 102, up: 116 },
    dodgeStale: { spot: 25, rollFwd: 35, rollBack: 41, air: 57 },
    w: 54, h: 78,
    colors: { main: "#e52521", dark: "#8f130f", light: "#ff7a6e", accent: "#2563eb", skin: "#ffcf9e" },
    moves: {
      jab: { damage: 5, startup: fr(3), active: fr(3), recovery: fr(9) },
      // 強攻撃 (チルト): 方向を押しながら攻撃をタップで即発動。横強は中距離の牽制、
      // 上強は速い対空、下強は低い牽制。
      ftilt: { damage: 8, startup: fr(6), active: fr(3), recovery: fr(13), baseKb: 220, growthKb: 2.6, lift: 120, reach: 42, radius: 32 },
      utilt: { damage: 7, startup: fr(5), active: fr(4), recovery: fr(13), baseKb: 220, growthKb: 2.6, lift: 220, reach: 30, radius: 38 },
      dtilt: { damage: 6, startup: fr(5), active: fr(3), recovery: fr(12), baseKb: 200, growthKb: 2.4, lift: 80, reach: 40, radius: 30 },
      fsmash: { damage: 16, baseKb: 350, growthKb: 4.3, reach: 48, radius: 36, startup: fr(15), active: fr(4), recovery: fr(32) },
      usmash: { damage: 14, baseKb: 340, lift: 260, startup: fr(12), active: fr(5), recovery: fr(28) },
      dsmash: { damage: 13, baseKb: 330, startup: fr(10), active: fr(4), recovery: fr(26) },
      // 空中攻撃 (本家フレームデータ準拠): 空Nはセックスキック (判定が長く残る)、
      // 空前は 16F 発生・14%、空後は 6F 発生・10.5%、空上は 4F 発生・7%、
      // 空下は多段ヒット (メテオではない)。オートキャンセル窓あり。
      nair: { damage: 8, startup: fr(3), active: fr(10), recovery: fr(32), landingLagF: 6, autocancel: [[1, 2], [39, Infinity]] },
      // 空前: クリーンヒット 16-20F がメテオ 280° (本家 UFD)。判定窓がそのまま
      // クリーンヒットと一致するため全判定に spike を載せる。
      fair: { damage: 14, reach: 40, startup: fr(16), active: fr(4), recovery: fr(39), landingLagF: 17, autocancel: [[1, 2], [43, Infinity]], spike: true },
      bair: { damage: 10.5, startup: fr(6), active: fr(4), recovery: fr(23), landingLagF: 6, autocancel: [[1, 5], [19, Infinity]] },
      uair: { damage: 7, lift: 220, startup: fr(4), active: fr(5), recovery: fr(21), landingLagF: 6, autocancel: [[17, Infinity]] },
      dair: { damage: 12.5, startup: fr(5), active: fr(18), recovery: fr(14), landingLagF: 15, autocancel: [[1, 4], [33, Infinity]], hits: [{ damage: 1.4, startupF: 5, activeF: 3 }, { damage: 1.4, startupF: 8, activeF: 3 }, { damage: 1.4, startupF: 11, activeF: 3 }, { damage: 1.4, startupF: 14, activeF: 3 }, { damage: 1.4, startupF: 17, activeF: 3 }, { damage: 5.5, startupF: 20, activeF: 3 }], landingHit: { damage: 2.0, radius: 60 } },
    },
    specials: {
      neutral: { name: "ファイアボール", desc: "炎の玉を飛ばす", behavior: "fireball", damage: 6, baseKb: 200, growthKb: 2.0, lift: 60, startup: fr(13), active: fr(4), recovery: fr(20), reach: 34, radius: 26, projectile: "fireball", projSpeed: 540, projGravity: 120 },
      side: { name: "スーパーケープ", desc: "飛び道具を跳ね返す", behavior: "cape", damage: 8, baseKb: 260, growthKb: 2.6, lift: 120, startup: fr(8), active: fr(10), recovery: fr(20), reach: 46, radius: 40 },
      up: { name: "スーパージャンプパンチ", desc: "上昇しながらコイン連打", behavior: "punchRise", damage: 12, baseKb: 300, growthKb: 3.4, lift: 320, startup: fr(3), active: fr(18), recovery: fr(24), landingLagF: 15, reach: 30, radius: 44 },
      down: { name: "マリオトルネード", desc: "回転して周囲を巻き込む", behavior: "tornado", damage: 11, baseKb: 280, growthKb: 3.0, lift: 140, startup: fr(5), active: fr(18), recovery: fr(22), reach: 34, radius: 58 },
    },
  },
  link: {
    id: "link", name: "リンク", nameEn: "Link", desc: "剣のリーチが長い重装戦士。弓・ブーメラン・爆弾の3つの飛び道具を持つ。",
    weight: 104, walkSpeed: 1.06, runSpeed: 1.31, dashSpeed: 1.69, traction: 1530, fastFallMult: 1.9, airSpeed: 0.765, fallSpeed: 1.067, jumpVel: -963, doubleJumpVel: -983, gravity: 1.1, jumps: 1,
    canWallJump: false,
    dodges: { spot: [26, 3, 17], rollFwd: [30, 4, 15], rollBack: [35, 5, 16], air: [50, 3, 27] },
    airDodgeDirTotals: { down: 69, diagDown: 74, side: 82, diagUp: 95, up: 108 },
    dodgeStale: { spot: 26, rollFwd: 36, rollBack: 42, air: 55 },
    w: 56, h: 84,
    colors: { main: "#2f9e44", dark: "#1b5e20", light: "#8ce99a", accent: "#b08968", skin: "#ffcf9e" },
    moves: {
      jab: { damage: 6, reach: 40, startup: fr(6), active: fr(3), recovery: fr(10) },
      // 強攻撃: 剣のリーチが長い分、発生は遅め・威力は高め。
      ftilt: { damage: 10, startup: fr(8), active: fr(3), recovery: fr(16), baseKb: 240, growthKb: 2.8, lift: 120, reach: 56, radius: 32 },
      utilt: { damage: 9, startup: fr(7), active: fr(4), recovery: fr(15), baseKb: 240, growthKb: 2.8, lift: 220, reach: 40, radius: 38 },
      dtilt: { damage: 8, startup: fr(6), active: fr(3), recovery: fr(14), baseKb: 220, growthKb: 2.6, lift: 80, reach: 48, radius: 30 },
      fsmash: { damage: 19, baseKb: 360, growthKb: 4.2, reach: 62, radius: 34, startup: fr(18), active: fr(4), recovery: fr(36) },
      usmash: { damage: 17, baseKb: 350, lift: 260, startup: fr(13), active: fr(5), recovery: fr(30) },
      dsmash: { damage: 15, baseKb: 340, startup: fr(11), active: fr(4), recovery: fr(28) },
      // 空中攻撃 (本家フレームデータ準拠): 空Nはセックスキック、下空中は剣を下へ
      // 突き刺すメテオ (18%)。ジャンプが低く落下が速い = 復帰は弱め (本家通り)。
      nair: { damage: 11, startup: fr(7), active: fr(10), recovery: fr(21), landingLagF: 6, autocancel: [[1, 3], [36, Infinity]] },
      fair: { damage: 18, reach: 56, startup: fr(16), active: fr(11), recovery: fr(24), landingLagF: 11, hits: [{ damage: 8.0, startupF: 16, activeF: 4 }, { damage: 10.0, startupF: 24, activeF: 3 }] },
      bair: { damage: 12, reach: 52, startup: fr(6), active: fr(4), recovery: fr(20), landingLagF: 6, autocancel: [[29, Infinity]] },
      uair: { damage: 13, lift: 220, startup: fr(15), active: fr(5), recovery: fr(12) },
      dair: { damage: 18, startup: fr(14), active: fr(4), recovery: fr(61), landingLagF: 19, autocancel: [[1, 9], [65, Infinity]], spike: true },
    },
    specials: {
      neutral: { name: "弓矢", desc: "速い矢を放つ", behavior: "arrow", damage: 8, baseKb: 220, growthKb: 2.4, lift: 80, startup: fr(12), active: fr(3), recovery: fr(20), reach: 34, radius: 24, projectile: "arrow", projSpeed: 950, projGravity: 60 },
      side: { name: "ブーメラン", desc: "投げると戻ってくる", behavior: "boomerang", damage: 9, baseKb: 240, growthKb: 2.6, lift: 100, startup: fr(14), active: fr(4), recovery: fr(26), reach: 34, radius: 30, projectile: "boomerang", projSpeed: 640, projGravity: 0 },
      up: { name: "回転斬り", desc: "地上はその場で回転、空中は上昇斬り", behavior: "spinAttack", damage: 14, baseKb: 320, growthKb: 3.6, lift: 300, startup: fr(5), active: fr(19), recovery: fr(25), landingLagF: 15, reach: 32, radius: 48 },
      down: { name: "爆弾", desc: "爆弾を投げる。触れると爆発", behavior: "bomb", damage: 12, baseKb: 300, growthKb: 3.2, lift: 200, startup: fr(12), active: fr(4), recovery: fr(24), reach: 34, radius: 30, projectile: "bomb", projSpeed: 420, projGravity: 900 },
    },
  },
  pikachu: {
    id: "pikachu", name: "ピカチュウ", nameEn: "Pikachu", desc: "素早く軽い電気ネズミ。でんきショックで牽制し、そらをとぶで自在に復帰。",
    weight: 79, walkSpeed: 1.11, runSpeed: 1.74, dashSpeed: 1.69, traction: 2310, airSpeed: 0.792, fallSpeed: 1.033, jumpVel: -1083, doubleJumpVel: -1083, gravity: 1.09, jumps: 1,
    canWallJump: true,
    dodges: { spot: [24, 3, 16], rollFwd: [28, 4, 14], rollBack: [33, 4, 15], air: [50, 2, 26] },
    airDodgeDirTotals: { down: 69, diagDown: 76, side: 85, diagUp: 97, up: 109 },
    dodgeStale: { spot: 24, rollFwd: 34, rollBack: 40, air: 55 },
    w: 48, h: 60,
    colors: { main: "#ffd60a", dark: "#b89b00", light: "#fff3a3", accent: "#ff6b6b", skin: "#ffd60a" },
    moves: {
      jab: { damage: 4, startup: fr(2), active: fr(3), recovery: fr(8) },
      // 強攻撃: 小柄で素早い。トラクションは仕様書に記載がないため本家 Wiki 準拠の推定値 (0.11)。
      ftilt: { damage: 7, startup: fr(5), active: fr(3), recovery: fr(12), baseKb: 210, growthKb: 2.5, lift: 120, reach: 40, radius: 30 },
      utilt: { damage: 6, startup: fr(4), active: fr(4), recovery: fr(12), baseKb: 210, growthKb: 2.5, lift: 220, reach: 30, radius: 36 },
      dtilt: { damage: 7, startup: fr(5), active: fr(3), recovery: fr(11), baseKb: 200, growthKb: 2.4, lift: 80, reach: 38, radius: 30 },
      fsmash: { damage: 13, baseKb: 340, growthKb: 4.2, startup: fr(11), active: fr(4), recovery: fr(24) },
      usmash: { damage: 12, baseKb: 330, lift: 280, startup: fr(10), active: fr(5), recovery: fr(24) },
      dsmash: { damage: 11, startup: fr(9), active: fr(4), recovery: fr(22) },
      // 空中攻撃 (本家フレームデータ準拠): 下空中は 13% メテオ。
      // ピカチュウの空中攻撃は電気属性 (ヒットラグ 1.5 倍)。
      nair: { damage: 8.9, startup: fr(3), active: fr(12), recovery: fr(23), landingLagF: 9, autocancel: [[37, Infinity]], electric: true, hits: [{ damage: 1.8, startupF: 3, activeF: 3 }, { damage: 1.8, startupF: 6, activeF: 3 }, { damage: 1.8, startupF: 9, activeF: 3 }, { damage: 3.5, startupF: 12, activeF: 3 }] },
      fair: { damage: 5, startup: fr(7), active: fr(4), recovery: fr(22), landingLagF: 9, autocancel: [[1, 2], [30, Infinity]], electric: true },
      bair: { damage: 13, startup: fr(9), active: fr(4), recovery: fr(21), landingLagF: 9, autocancel: [[1, 2], [28, Infinity]], electric: true },
      uair: { damage: 11, lift: 230, startup: fr(6), active: fr(5), recovery: fr(12), electric: true },
      dair: { damage: 13, startup: fr(14), active: fr(4), recovery: fr(29), landingLagF: 22, autocancel: [[38, Infinity]], spike: true, electric: true },
    },
    specials: {
      neutral: { name: "でんきショック", desc: "地面を走る電気の玉", behavior: "thunderJolt", damage: 6, baseKb: 200, growthKb: 2.0, lift: 60, startup: fr(8), active: fr(4), recovery: fr(18), reach: 34, radius: 26, projectile: "thunderJolt", projSpeed: 500, projGravity: 500 },
      side: { name: "ボルテッカー", desc: "体当たりで突進する", behavior: "dashHit", damage: 14, baseKb: 330, growthKb: 3.6, lift: 140, startup: fr(8), active: fr(13), recovery: fr(24), reach: 40, radius: 40 },
      up: { name: "そらをとぶ", desc: "2回すばやく移動する", behavior: "teleport", damage: 7, baseKb: 240, growthKb: 2.4, lift: 120, startup: fr(5), active: fr(11), recovery: fr(20), landingLagF: 15, reach: 30, radius: 46 },
      down: { name: "かみなり", desc: "空から雷を落とす", behavior: "thunder", damage: 12, baseKb: 300, growthKb: 3.4, lift: 260, startup: fr(16), active: fr(6), recovery: fr(26), reach: 30, radius: 50 },
    },
  },
  kirby: {
    id: "kirby", name: "カービィ", nameEn: "Kirby", desc: "5回ジャンプできる浮遊ファイター。吸い込んで星にして吐き出す。",
    weight: 79, walkSpeed: 0.83, runSpeed: 1.47, dashSpeed: 1.62, traction: 2430, airSpeed: 0.695, fallSpeed: 0.82, jumpVel: -755, doubleJumpVel: -688,
    // 空中ジャンプは本家通り (回を追うごとに低くなる)。以前は上ブラストが
    // 低かったため ×0.9 に弱めていたが、天井を上げたので本家の速度に戻す。
    doubleJumpVels: [-688, -646, -598, -548, -492],
    gravity: 0.74, jumps: 5,
    canWallJump: false,
    dodges: { spot: [21, 3, 17], rollFwd: [30, 4, 15], rollBack: [35, 5, 16], air: [62, 3, 29] },
    airDodgeDirTotals: { down: 82, diagDown: 91, side: 102, diagUp: 134, up: 141 },
    dodgeStale: { spot: 26, rollFwd: 35, rollBack: 41, air: 67 },
    w: 50, h: 56,
    colors: { main: "#ff8fb3", dark: "#d6336c", light: "#ffc2d4", accent: "#4dabf7", skin: "#ff8fb3" },
    moves: {
      jab: { damage: 5, startup: fr(4), active: fr(3), recovery: fr(9) },
      // 強攻撃: 発生は速いがリーチは短い。
      ftilt: { damage: 7, startup: fr(5), active: fr(3), recovery: fr(12), baseKb: 210, growthKb: 2.5, lift: 120, reach: 36, radius: 30 },
      utilt: { damage: 6, startup: fr(4), active: fr(4), recovery: fr(12), baseKb: 210, growthKb: 2.5, lift: 220, reach: 28, radius: 34 },
      dtilt: { damage: 5, startup: fr(4), active: fr(3), recovery: fr(11), baseKb: 190, growthKb: 2.3, lift: 80, reach: 34, radius: 28 },
      fsmash: { damage: 18, baseKb: 370, growthKb: 4.3, reach: 52, radius: 38, startup: fr(16), active: fr(4), recovery: fr(34) },
      usmash: { damage: 15, baseKb: 350, lift: 280, startup: fr(12), active: fr(5), recovery: fr(28) },
      dsmash: { damage: 14, baseKb: 340, startup: fr(10), active: fr(4), recovery: fr(26) },
      // 空中攻撃 (本家フレームデータ準拠): 空Nは 8F 発生・10%、空後は 6F 発生・13%、
      // 空下は多段ドリル (メテオではない)。5 回ジャンプは回を追うごとに低くなる (本家通り)。
      nair: { damage: 10, startup: fr(8), active: fr(10), recovery: fr(34), landingLagF: 6, autocancel: [[1, 3], [49, Infinity]] },
      fair: { damage: 14, startup: fr(10), active: fr(18), recovery: fr(19), landingLagF: 8, hits: [{ damage: 4.0, startupF: 10, activeF: 3 }, { damage: 4.0, startupF: 17, activeF: 3 }, { damage: 6.0, startupF: 25, activeF: 3 }] },
      bair: { damage: 13, startup: fr(6), active: fr(4), recovery: fr(30), landingLagF: 10, autocancel: [[1, 2], [32, Infinity]] },
      uair: { damage: 10, lift: 220, startup: fr(6), active: fr(5), recovery: fr(12) },
      dair: { damage: 7, startup: fr(18), active: fr(12), recovery: fr(24), landingLagF: 16, autocancel: [[1, 17], [48, Infinity]] },
    },
    specials: {
      neutral: { name: "すいこみ", desc: "相手を吸い込んで星にして吐く", behavior: "inhale", damage: 0, baseKb: 0, growthKb: 0, lift: 0, startup: fr(8), active: fr(30), recovery: fr(22), reach: 56, radius: 40 },
      side: { name: "ハンマー", desc: "大きなハンマーを振り下ろす", behavior: "hammer", damage: 17, baseKb: 350, growthKb: 4.0, lift: 180, startup: fr(18), active: fr(5), recovery: fr(30), reach: 50, radius: 42 },
      up: { name: "ファイナルカッター", desc: "上昇斬りと衝撃波", behavior: "finalCutter", damage: 13, baseKb: 300, growthKb: 3.4, lift: 300, startup: fr(6), active: fr(18), recovery: fr(24), landingLagF: 15, reach: 30, radius: 46 },
      down: { name: "ストーン", desc: "岩になって落下。着地で衝撃波", behavior: "stone", damage: 15, baseKb: 330, growthKb: 3.6, lift: 160, startup: fr(8), active: fr(30), recovery: fr(26), reach: 30, radius: 56 },
    },
  },
  donkeyKong: {
    id: "donkeyKong", name: "ドンキーコング", nameEn: "Donkey Kong", desc: "最重量級のパワーファイター。ためパンチは溜めるほど強烈。",
    weight: 127, walkSpeed: 1.16, runSpeed: 1.6, dashSpeed: 1.78, traction: 2580, airSpeed: 1.0, fallSpeed: 1.087, jumpVel: -1004, doubleJumpVel: -1027, gravity: 0.98, jumps: 1,
    canWallJump: false,
    dodges: { spot: [21, 3, 17], rollFwd: [30, 4, 15], rollBack: [35, 5, 16], air: [48, 4, 32] },
    dodgeStale: { spot: 26, rollFwd: 35, rollBack: 41, air: 53 },
    w: 66, h: 96,
    colors: { main: "#8d5524", dark: "#5c3a1a", light: "#c08a4e", accent: "#e52521", skin: "#e8c39e" },
    moves: {
      jab: { damage: 8, startup: fr(5), active: fr(3), recovery: fr(10) },
      // 強攻撃: 発生は遅いが威力は全キャラ最大級。
      ftilt: { damage: 12, startup: fr(9), active: fr(3), recovery: fr(16), baseKb: 260, growthKb: 3.0, lift: 120, reach: 52, radius: 36 },
      utilt: { damage: 11, startup: fr(8), active: fr(4), recovery: fr(15), baseKb: 260, growthKb: 3.0, lift: 220, reach: 36, radius: 40 },
      dtilt: { damage: 10, startup: fr(7), active: fr(3), recovery: fr(14), baseKb: 240, growthKb: 2.8, lift: 80, reach: 48, radius: 32 },
      dash: { damage: 13, startup: fr(9), active: fr(6), recovery: fr(20) },
      fsmash: { damage: 24, baseKb: 400, growthKb: 4.6, reach: 56, radius: 40, startup: fr(20), active: fr(4), recovery: fr(40) },
      usmash: { damage: 20, baseKb: 380, lift: 280, startup: fr(14), active: fr(5), recovery: fr(32) },
      dsmash: { damage: 18, baseKb: 360, startup: fr(12), active: fr(4), recovery: fr(30) },
      // 空中攻撃 (本家フレームデータ準拠): 空前は 18F 発生・16% メテオ、
      // 空後は 7F 発生・13%、空上は 6F 発生・15%、空下は 14F 発生・13%
      // (メテオではない)。威力は全キャラ最大級だが発生が遅い。
      nair: { damage: 12, startup: fr(10), active: fr(8), recovery: fr(20), landingLagF: 10, autocancel: [[1, 9], [27, Infinity]] },
      fair: { damage: 16, reach: 48, startup: fr(18), active: fr(4), recovery: fr(33), landingLagF: 17, autocancel: [[1, 7], [49, Infinity]], spike: true },
      bair: { damage: 13, reach: 48, startup: fr(7), active: fr(4), recovery: fr(20), landingLagF: 11 },
      uair: { damage: 15, lift: 230, startup: fr(6), active: fr(5), recovery: fr(26), landingLagF: 15 },
      // 空下: メテオ 270° (本家 UFD 14-54F)。判定窓 14-19F はその範囲内。
      dair: { damage: 13, startup: fr(14), active: fr(5), recovery: fr(35), landingLagF: 14, spike: true },
    },
    specials: {
      neutral: { name: "ジャイアントパンチ", desc: "ためて放つ大パンチ", behavior: "chargePunch", damage: 26, baseKb: 420, growthKb: 4.4, lift: 200, startup: fr(10), active: fr(5), recovery: fr(26), reach: 52, radius: 44 },
      side: { name: "ヘッドバット", desc: "当てると相手を地面に埋める", behavior: "headbutt", damage: 10, baseKb: 200, growthKb: 2.2, lift: 100, startup: fr(8), active: fr(8), recovery: fr(22), reach: 48, radius: 40 },
      up: { name: "スピニングコング", desc: "回転しながら上昇する", behavior: "spinningKong", damage: 15.5, baseKb: 300, growthKb: 3.4, lift: 300, startup: fr(6), active: fr(59), recovery: fr(39), landingLagF: 15, reach: 34, radius: 50, hits: [{ damage: 5.0, startupF: 19, activeF: 3 }, { damage: 1.3, startupF: 25, activeF: 3 }, { damage: 1.3, startupF: 32, activeF: 3 }, { damage: 1.3, startupF: 40, activeF: 3 }, { damage: 1.3, startupF: 49, activeF: 3 }, { damage: 1.3, startupF: 55, activeF: 3 }, { damage: 4.0, startupF: 62, activeF: 3 }] },
      down: { name: "ハンドスラップ", desc: "両手で地面を叩く衝撃波", behavior: "handSlap", damage: 9, baseKb: 260, growthKb: 2.8, lift: 160, startup: fr(10), active: fr(6), recovery: fr(22), reach: 60, radius: 60 },
    },
  },
  fox: {
    id: "fox", name: "フォックス", nameEn: "Fox", desc: "最速クラスのスピードファイター。ブラスターで削り、ファイアフォックスで復帰。",
    weight: 77, walkSpeed: 1.3, runSpeed: 2.05, dashSpeed: 1.78, traction: 2410, airSpeed: 0.919, fallSpeed: 1.4, jumpVel: -1674, doubleJumpVel: -1722, gravity: 2.64, jumps: 1,
    canWallJump: true,
    dodges: { spot: [18, 3, 14], rollFwd: [26, 4, 12], rollBack: [32, 4, 14], air: [38, 2, 26] },
    airDodgeDirTotals: { down: 54, diagDown: 59, side: 64, diagUp: 70, up: 75 },
    dodgeStale: { spot: 23, rollFwd: 32, rollBack: 39, air: 43 },
    w: 52, h: 74,
    colors: { main: "#f08c21", dark: "#9c5510", light: "#ffc078", accent: "#ffffff", skin: "#f8f9fa" },
    moves: {
      jab: { damage: 4, startup: fr(2), active: fr(3), recovery: fr(8) },
      // 強攻撃: 全体的に速い。走行速度は全キャラ最速 (本家通り)。
      ftilt: { damage: 7, startup: fr(5), active: fr(3), recovery: fr(12), baseKb: 210, growthKb: 2.5, lift: 120, reach: 40, radius: 30 },
      utilt: { damage: 6, startup: fr(4), active: fr(4), recovery: fr(12), baseKb: 210, growthKb: 2.5, lift: 220, reach: 30, radius: 36 },
      dtilt: { damage: 6, startup: fr(4), active: fr(3), recovery: fr(11), baseKb: 200, growthKb: 2.4, lift: 80, reach: 38, radius: 30 },
      fsmash: { damage: 14, baseKb: 350, growthKb: 4.3, startup: fr(13), active: fr(4), recovery: fr(28) },
      usmash: { damage: 15, baseKb: 350, lift: 300, startup: fr(11), active: fr(5), recovery: fr(26) },
      dsmash: { damage: 12, startup: fr(9), active: fr(4), recovery: fr(24) },
      // 空中攻撃 (本家フレームデータ準拠): 空Nは 4F 発生・9%、空後は 9F 発生・13%、
      // 空下は多段ドリル (メテオではない)。落下速度は全キャラ最速。
      nair: { damage: 9, startup: fr(4), active: fr(8), recovery: fr(26), landingLagF: 7, autocancel: [[1, 3], [32, Infinity]] },
      fair: { damage: 12.2, startup: fr(7), active: fr(22), recovery: fr(14), landingLagF: 18, hits: [{ damage: 1.8, startupF: 7, activeF: 3 }, { damage: 1.2, startupF: 11, activeF: 3 }, { damage: 1.7, startupF: 16, activeF: 3 }, { damage: 2.7, startupF: 21, activeF: 3 }, { damage: 4.8, startupF: 26, activeF: 3 }], landingHit: { damage: 2.0, radius: 60 } },
      bair: { damage: 13, startup: fr(9), active: fr(4), recovery: fr(35), landingLagF: 9, autocancel: [[1, 6], [18, Infinity]] },
      uair: { damage: 12, startup: fr(6), active: fr(5), recovery: fr(12) },
      dair: { damage: 12, startup: fr(5), active: fr(12), recovery: fr(32), landingLagF: 17, autocancel: [[1, 4], [28, Infinity]] },
    },
    specials: {
      neutral: { name: "ブラスター", desc: "速いレーザーを連射", behavior: "blaster", damage: 3, baseKb: 120, growthKb: 1.2, lift: 40, startup: fr(7), active: fr(3), recovery: fr(14), reach: 34, radius: 22, projectile: "blaster", projSpeed: 1150, projGravity: 0 },
      side: { name: "フォックスイリュージョン", desc: "幻影のダッシュ攻撃", behavior: "dashHit", damage: 8, baseKb: 260, growthKb: 2.8, lift: 120, startup: fr(7), active: fr(12), recovery: fr(22), reach: 40, radius: 40 },
      up: { name: "ファイアフォックス", desc: "炎をまとって狙った方向へ", behavior: "firefox", damage: 12, baseKb: 320, growthKb: 3.6, lift: 300, startup: fr(22), active: fr(24), recovery: fr(24), landingLagF: 15, reach: 30, radius: 46 },
      down: { name: "リフレクター", desc: "飛び道具を跳ね返すバリア", behavior: "reflector", damage: 6, baseKb: 220, growthKb: 2.4, lift: 100, startup: fr(5), active: fr(12), recovery: fr(16), reach: 40, radius: 52 },
    },
  },
  krool: {
    id: "krool", name: "キングクルール", nameEn: "King K. Rool", desc: "最重量級のワニの王。重い一撃と王冠・大砲の飛び道具、プロペラパックの復帰を持つ。",
    // 本家数値 (SmashWiki / UFD): 体重 133 (全キャラ最重)、走行 1.63、歩行 1.218、
    // 空中速度 1.122、落下速度 1.75、重力 0.115、フルジャンプ 34.35、2段ジャンプ 33.5。
    // engine 換算は既存キャラと同じ式 (walk = 本家/1.76、run = 本家×0.852、
    // airSpeed = 本家/1.208、fallSpeed = 本家/1.5、gravity = 本家/0.087、
    // jumpVel = √(2×2600×gravity×(単位×5.83)))。
    weight: 133, walkSpeed: 0.69, runSpeed: 1.39, dashSpeed: 1.56, traction: 2400, airSpeed: 0.93, fallSpeed: 1.17, jumpVel: -1160, doubleJumpVel: -1150, gravity: 1.3, jumps: 1,
    canWallJump: false,
    // 回避 (本家 UFD 準拠): その場 22F (無敵 3-16)、前転 31F (4-15)、後転 36F (5-16)、空中 54F (3-29)。
    dodges: { spot: [23, 3, 18], rollFwd: [31, 4, 15], rollBack: [36, 5, 16], air: [54, 3, 29] },
    airDodgeDirTotals: { down: 64, diagDown: 74, side: 78, diagUp: 88, up: 102 },
    dodgeStale: { spot: 27, rollFwd: 36, rollBack: 41, air: 59 },
    w: 68, h: 92,
    colors: { main: "#4da53f", dark: "#2c6b24", light: "#9ed98e", accent: "#ffd60a", skin: "#5cb84a" },
    moves: {
      jab: { damage: 8, startup: fr(6), active: fr(3), recovery: fr(10), reach: 44, radius: 34 },
      // 強攻撃 (本家フレームデータ準拠): 横強は王冠の薙ぎ払い 10F・11%、
      // 上強はアッパーカット 9F・12%、下強は低い薙ぎ払い 8F・9%。
      ftilt: { damage: 11, startup: fr(10), active: fr(3), recovery: fr(16), baseKb: 250, growthKb: 2.9, lift: 120, reach: 52, radius: 34 },
      utilt: { damage: 12, startup: fr(9), active: fr(4), recovery: fr(16), baseKb: 250, growthKb: 2.9, lift: 230, reach: 34, radius: 40 },
      dtilt: { damage: 9, startup: fr(8), active: fr(3), recovery: fr(14), baseKb: 230, growthKb: 2.7, lift: 90, reach: 48, radius: 32 },
      // ダッシュ攻撃: 腹での体当たり (本家 11F・12%)。
      dash: { damage: 12, startup: fr(11), active: fr(6), recovery: fr(20), baseKb: 260, growthKb: 3.0, lift: 150, reach: 52, radius: 38 },
      // スマッシュ: 前スマッシュは大パンチ 19F・20% (最重量級らしい撃墜力)、
      // 上スマッシュはアッパーカット 12F・18%、下スマッシュは腹ドン 15F・16% (両側判定)。
      fsmash: { damage: 20, baseKb: 380, growthKb: 4.5, reach: 58, radius: 40, startup: fr(19), active: fr(4), recovery: fr(38) },
      // 上スマ: 2段目がメテオ (小)。エンジンに多段の仕組みがないため全判定窓に
      // spike を載せる (近似)。
      usmash: { damage: 18, baseKb: 360, lift: 280, startup: fr(12), active: fr(5), recovery: fr(30), reach: 32, radius: 48, spike: true },
      dsmash: { damage: 16, baseKb: 350, startup: fr(15), active: fr(4), recovery: fr(30), reach: 52, radius: 40 },
      // 空中攻撃 (本家フレームデータ準拠): 空Nは腹スピン 8F・10%、空前は王冠の薙ぎ払い 11F・13%、
      // 空後は後ろ蹴り 8F・13%、空上はアッパーカット 7F・12%、空下は踏みつけ 14F・14% メテオ。
      // メテオは本家でも空下のみだが、空後もメテオにするのはユーザーの要望
      // (engine 内ではリンク・ピカチュウの空下、DK の空前に次ぐ 5 件目)。
      nair: { damage: 10, startup: fr(8), active: fr(10), recovery: fr(24), landingLagF: 10, autocancel: [[1, 4], [34, Infinity]] },
      fair: { damage: 13, startup: fr(11), active: fr(4), recovery: fr(26), landingLagF: 12, reach: 52, autocancel: [[1, 5], [32, Infinity]] },
      bair: { damage: 13, startup: fr(8), active: fr(4), recovery: fr(22), landingLagF: 10, reach: 50, spike: true, autocancel: [[1, 5], [28, Infinity]] },
      uair: { damage: 12, startup: fr(7), active: fr(5), recovery: fr(20), landingLagF: 9, lift: 230 },
      dair: { damage: 14, startup: fr(14), active: fr(4), recovery: fr(30), landingLagF: 18, spike: true, autocancel: [[1, 9], [40, Infinity]] },
    },
    specials: {
      // 通常必殺: ブランダーバス (砲弾)。engine には砲弾の種類がないため、
      // projectile は "bomb" を使う (黒い弾丸の見た目 + 弧を描いて飛び、接触で爆発)。
      // behavior "cannonball" は engine の汎用飛び道具経路を通る (追加の分岐なし)。
      neutral: { name: "ブランダーバス", desc: "大砲の弾を放つ", behavior: "cannonball", damage: 15, baseKb: 300, growthKb: 3.4, lift: 120, startup: fr(18), active: fr(4), recovery: fr(30), reach: 34, radius: 26, projectile: "bomb", projSpeed: 520, projGravity: 700 },
      // 横必殺: クラウナーラン (王冠ブーメラン)。engine の boomerang 挙動をそのまま使い、
      // 投げると戻ってくる (黄色く回転する描画も王冠の代用になる)。
      side: { name: "クラウナーラン", desc: "王冠を投げると戻ってくる", behavior: "boomerang", damage: 10, baseKb: 250, growthKb: 2.8, lift: 110, startup: fr(16), active: fr(4), recovery: fr(28), reach: 34, radius: 30, projectile: "boomerang", projSpeed: 660, projGravity: 0 },
      // 上必殺: プロペラパック。上昇系 (spinningKong と同じく判定中 vy=-800)。
      // active 28F で約 370px 上昇し、ジャンプ 2 回と合わせてマリオ以上の復帰距離になる。
      up: { name: "プロペラパック", desc: "プロペラで大きく上昇する", behavior: "spinningKong", damage: 13, baseKb: 300, growthKb: 3.4, lift: 300, startup: fr(6), active: fr(28), recovery: fr(26), landingLagF: 15, reach: 32, radius: 50 },
      // 下必殺: ガットチェック。engine にカウンターの仕組みはないため、既存の
      // "reflector" 挙動で代用する (腹で飛び道具を跳ね返し、接触で腹ドン)。
      // 近接攻撃へのカウンター反撃は再現できない (要 engine 対応)。
      down: { name: "ガットチェック", desc: "腹で飛び道具を跳ね返す", behavior: "reflector", damage: 8, baseKb: 260, growthKb: 2.8, lift: 140, startup: fr(8), active: fr(14), recovery: fr(24), reach: 40, radius: 52 },
    },
  },
  steve: {
    id: "steve", name: "スティーブ", nameEn: "Steve", desc: "マイクラの冒険者。ツルハシの重い一撃とトロッコ突進、エリトラの復帰を持つ。採掘・クラフト・素材システムは簡略化 (ツルハシの通常ワザ相当)。",
    // 本家数値 (SmashWiki / UFD): 体重 92、走行 1.53、歩行 0.97、空中速度 1.09、
    // 落下速度 1.55、重力 0.09、フルジャンプ 35.4。engine 換算は既存キャラと同じ式。
    weight: 92, walkSpeed: 0.55, runSpeed: 1.30, dashSpeed: 1.55, traction: 2200, airSpeed: 0.90, fallSpeed: 1.03, jumpVel: -1050, doubleJumpVel: -1000, gravity: 1.03, jumps: 1,
    canWallJump: false,
    dodges: { spot: [20, 3, 16], rollFwd: [29, 4, 15], rollBack: [34, 5, 16], air: [50, 3, 27] },
    airDodgeDirTotals: { down: 75, diagDown: 82, side: 92, diagUp: 108, up: 121 },
    dodgeStale: { spot: 25, rollFwd: 35, rollBack: 41, air: 55 },
    w: 54, h: 78,
    colors: { main: "#3fa7d6", dark: "#2b6a8a", light: "#8ed0f0", accent: "#8b5a2b", skin: "#f0c08a" },
    moves: {
      jab: { damage: 7, startup: fr(4), active: fr(3), recovery: fr(9), reach: 40, radius: 32 },
      // 強攻撃: ツルハシの振り。発生は普通だがリーチは長め。
      ftilt: { damage: 9, startup: fr(7), active: fr(3), recovery: fr(13), baseKb: 230, growthKb: 2.7, lift: 120, reach: 46, radius: 32 },
      utilt: { damage: 8, startup: fr(6), active: fr(4), recovery: fr(13), baseKb: 230, growthKb: 2.7, lift: 220, reach: 32, radius: 36 },
      dtilt: { damage: 7, startup: fr(5), active: fr(3), recovery: fr(12), baseKb: 210, growthKb: 2.5, lift: 80, reach: 42, radius: 30 },
      dash: { damage: 11, startup: fr(8), active: fr(6), recovery: fr(18), baseKb: 250, growthKb: 2.9, lift: 140, reach: 46, radius: 34 },
      fsmash: { damage: 17, baseKb: 360, growthKb: 4.3, reach: 54, radius: 36, startup: fr(16), active: fr(4), recovery: fr(32) },
      usmash: { damage: 15, baseKb: 350, lift: 270, startup: fr(12), active: fr(5), recovery: fr(28) },
      dsmash: { damage: 14, baseKb: 340, startup: fr(11), active: fr(4), recovery: fr(26) },
      // 空中攻撃: ツルハシの振り回し。空下は下向きの振り (メテオではない)。
      nair: { damage: 9, startup: fr(5), active: fr(8), recovery: fr(22), landingLagF: 8 },
      // 空前: 後半の判定 (本家 18-20F) がメテオ 270°。エンジンに
      // 判定窓の仕組みがないため全判定窓に spike を載せる (近似)。
      fair: { damage: 11, startup: fr(9), active: fr(4), recovery: fr(20), landingLagF: 10, reach: 48, spike: true },
      bair: { damage: 11, startup: fr(8), active: fr(4), recovery: fr(20), landingLagF: 10, reach: 48 },
      uair: { damage: 10, startup: fr(7), active: fr(5), recovery: fr(18), landingLagF: 9, lift: 220 },
      dair: { damage: 12, startup: fr(12), active: fr(4), recovery: fr(26), landingLagF: 14 },
    },
    specials: {
      // 通常必殺: 採掘 (ツルハシの大きな振り)。behavior "hammer" はエンジン側で
      // 特別な分岐がなく、通常の近接ヒットになる (カービィのハンマーと同じ)。
      neutral: { name: "採掘", desc: "ツルハシで大きく振り下ろす", behavior: "hammer", damage: 14, baseKb: 300, growthKb: 3.4, lift: 150, startup: fr(14), active: fr(4), recovery: fr(24), reach: 52, radius: 40 },
      // 横必殺: トロッコ (dashHit の突進。乗って走るのではなく突進攻撃に簡略化)。
      side: { name: "トロッコ", desc: "トロッコで高速突進する", behavior: "dashHit", damage: 12, baseKb: 280, growthKb: 3.2, lift: 140, startup: fr(10), active: fr(16), recovery: fr(24), reach: 40, radius: 42 },
      // 上必殺: エリトラ (滑空。最初に跳ね上がり、落下が遅く横への操縦が強い。ブロック/素材は使わない)。
      up: { name: "エリトラ", desc: "翼で滑空する", behavior: "elytra", damage: 0, baseKb: 300, growthKb: 3.4, lift: 300, startup: fr(6), active: fr(24), recovery: fr(26), landingLagF: 15, reach: 32, radius: 48 },
      // 下必殺: 金床 (重い叩きつけ。hammer の近接ヒット)。
      down: { name: "金床", desc: "重い金床で叩きつける", behavior: "hammer", damage: 18, baseKb: 360, growthKb: 4.0, lift: 180, startup: fr(18), active: fr(4), recovery: fr(30), reach: 50, radius: 44 },
    },
  },
  kazuya: {
    id: "kazuya", name: "カズヤ", nameEn: "Kazuya", desc: "鉄拳の格闘家。デビルブラスターのレーザーと地獄門の回転蹴り、ヘヴンズドアの上昇拳を持つ。レイジ (100% 以上の強化) はエンジン対応が必要なため未実装。",
    // 本家数値 (SmashWiki / UFD): 体重 113、走行 1.55、歩行 0.95、空中速度 1.0、
    // 落下速度 1.55、重力 0.11、フルジャンプ 33。engine 換算は既存キャラと同じ式。
    weight: 113, walkSpeed: 0.54, runSpeed: 1.32, dashSpeed: 1.60, traction: 2300, airSpeed: 0.83, fallSpeed: 1.03, jumpVel: -1120, doubleJumpVel: -1070, gravity: 1.26, jumps: 1,
    // ジャンプスクワット 7F (UFD。カズヤだけ全キャラ中最遅) / ヒットラグ 0.4 倍 (本家 §1)。
    jumpSquatF: 7, hitlagMult: 0.4,
    canWallJump: false,
    dodges: { spot: [20, 3, 17], rollFwd: [30, 4, 15], rollBack: [35, 5, 16], air: [50, 3, 27] },
    airDodgeDirTotals: { down: 64, diagDown: 72, side: 78, diagUp: 90, up: 100 },
    dodgeStale: { spot: 26, rollFwd: 36, rollBack: 42, air: 55 },
    w: 56, h: 86,
    colors: { main: "#5c2d91", dark: "#3a1c5c", light: "#9b7ed9", accent: "#e52521", skin: "#e8c39e" },
    moves: {
      jab: { damage: 6, startup: fr(4), active: fr(3), recovery: fr(9), reach: 40, radius: 32 },
      // 強攻撃: 鉄拳仕込みの打撃。発生は速め、威力は中堅。
      ftilt: { damage: 10, startup: fr(8), active: fr(3), recovery: fr(14), baseKb: 240, growthKb: 2.8, lift: 120, reach: 46, radius: 32 },
      utilt: { damage: 9, startup: fr(7), active: fr(4), recovery: fr(13), baseKb: 240, growthKb: 2.8, lift: 220, reach: 32, radius: 36 },
      dtilt: { damage: 8, startup: fr(6), active: fr(3), recovery: fr(12), baseKb: 220, growthKb: 2.6, lift: 80, reach: 42, radius: 30 },
      dash: { damage: 12, startup: fr(8), active: fr(6), recovery: fr(19), baseKb: 260, growthKb: 3.0, lift: 140, reach: 46, radius: 34 },
      fsmash: { damage: 20, baseKb: 370, growthKb: 4.4, reach: 54, radius: 36, startup: fr(17), active: fr(4), recovery: fr(34) },
      usmash: { damage: 18, baseKb: 360, lift: 270, startup: fr(13), active: fr(5), recovery: fr(30) },
      dsmash: { damage: 16, baseKb: 350, startup: fr(12), active: fr(4), recovery: fr(28) },
      // 空中攻撃: 蹴り中心。空下は下向きの蹴り (メテオではない)。
      // 空N: 前半のクリーンヒット (本家 6-10F) がメテオ 270°。エンジンに
      // クリーンヒット窓の仕組みがないため全判定窓に spike を載せる (近似)。
      nair: { damage: 10, startup: fr(6), active: fr(8), recovery: fr(22), landingLagF: 8, spike: true },
      fair: { damage: 13, startup: fr(10), active: fr(4), recovery: fr(22), landingLagF: 10, reach: 50 },
      bair: { damage: 12, startup: fr(8), active: fr(4), recovery: fr(20), landingLagF: 10, reach: 50 },
      uair: { damage: 12, startup: fr(7), active: fr(5), recovery: fr(18), landingLagF: 9, lift: 220 },
      dair: { damage: 13, startup: fr(13), active: fr(4), recovery: fr(26), landingLagF: 14 },
    },
    specials: {
      // 通常必殺: デビルブラスター (レーザー飛び道具。フォックスのブラスターと同じ経路)。
      neutral: { name: "デビルブラスター", desc: "デビルアイからレーザーを放つ", behavior: "blaster", damage: 9, baseKb: 260, growthKb: 2.6, lift: 100, startup: fr(12), active: fr(3), recovery: fr(20), reach: 34, radius: 24, projectile: "blaster", projSpeed: 1100, projGravity: 0 },
      // 横必殺: 地獄門 (コマンドつかみ)。ボタン版もコマンド版 (↘↓↘ + つかみ) も同じワザ。
      // 10% + 13% + 1% = 24%、発生 7F / 総 36F、後ろへ投げる。
      side: { name: "地獄門", desc: "掴んで膝蹴りと蹴り飛ばしで後ろへ投げる", behavior: "dashHit", damage: 24, baseKb: 330, growthKb: 3.6, lift: 260, startup: fr(7), active: fr(10), recovery: fr(19), reach: 42, radius: 44 },
      // 上必殺: デビルウィングス (天上天下。上昇しながら多段ヒットし、頂点で 18% の〆。発生 12F・総 66F は本家と同じ)。
      up: { name: "デビルウィングス", desc: "上昇アッパーと頂点の〆", behavior: "devilWings", damage: 18, baseKb: 420, growthKb: 3.5, lift: 300, startup: fr(12), active: fr(18), recovery: fr(36), landingLagF: 24, reach: 30, radius: 46 },
      // 下必殺: ヘヴンズドア (コマンドつかみ)。掴んで運び、頂点から叩きつける。投げ 17%。
      // 「風神ステップ」は本家ではクロウチダッシュ (→↓↘) の名前 (コマンド入力で出す)。
      down: { name: "ヘヴンズドア", desc: "掴んで運び、頂点から叩きつける", behavior: "heavensDoor", damage: 17, baseKb: 280, growthKb: 3.0, lift: 200, startup: fr(14), active: fr(10), recovery: fr(25), reach: 44, radius: 38 },
    },
  },
  bowser: {
    id: "bowser", name: "クッパ", nameEn: "Bowser", desc: "最重量級の大魔王。甲羅の回転上昇とクッパボムの衝撃波、ファイアブレスの炎を持つ。フライングスラムはつかみではなく突進攻撃に簡略化 (コマンドつかみはエンジンに仕組みがない)。",
    // 本家数値 (SmashWiki / UFD): 体重 135 (クルールと並び最重)、走行 1.77、歩行 0.781、
    // 空中速度 1.002、落下速度 1.62、重力 0.115、フルジャンプ 33.5。engine 換算は既存キャラと同じ式。
    weight: 135, walkSpeed: 0.44, runSpeed: 1.51, dashSpeed: 1.70, traction: 2600, airSpeed: 0.83, fallSpeed: 1.08, jumpVel: -1160, doubleJumpVel: -1100, gravity: 1.32, jumps: 1,
    canWallJump: false,
    // 回避 (本家 UFD 準拠の概算): 重い分だけ遅め。
    dodges: { spot: [23, 3, 18], rollFwd: [32, 4, 15], rollBack: [37, 5, 16], air: [54, 3, 29] },
    airDodgeDirTotals: { down: 63, diagDown: 67, side: 75, diagUp: 88, up: 95 },
    dodgeStale: { spot: 29, rollFwd: 38, rollBack: 43, air: 59 },
    w: 72, h: 100,
    colors: { main: "#d9822b", dark: "#8a5a1a", light: "#f5c04e", accent: "#2f9e44", skin: "#f2c14e" },
    moves: {
      jab: { damage: 9, startup: fr(6), active: fr(3), recovery: fr(10), reach: 44, radius: 34 },
      // 強攻撃: 爪の薙ぎ払い。発生は遅いが威力は最大級。
      ftilt: { damage: 13, startup: fr(10), active: fr(3), recovery: fr(16), baseKb: 260, growthKb: 3.0, lift: 120, reach: 52, radius: 36 },
      utilt: { damage: 12, startup: fr(9), active: fr(4), recovery: fr(15), baseKb: 260, growthKb: 3.0, lift: 230, reach: 36, radius: 40 },
      dtilt: { damage: 11, startup: fr(8), active: fr(3), recovery: fr(14), baseKb: 240, growthKb: 2.8, lift: 90, reach: 48, radius: 32 },
      dash: { damage: 14, startup: fr(10), active: fr(6), recovery: fr(20), baseKb: 280, growthKb: 3.1, lift: 150, reach: 52, radius: 38 },
      fsmash: { damage: 26, baseKb: 420, growthKb: 4.6, reach: 58, radius: 40, startup: fr(22), active: fr(4), recovery: fr(40) },
      usmash: { damage: 22, baseKb: 380, lift: 280, startup: fr(15), active: fr(5), recovery: fr(32) },
      dsmash: { damage: 20, baseKb: 360, startup: fr(14), active: fr(4), recovery: fr(30) },
      // 空中攻撃 (本家フレームデータ準拠の概算): 空Nは甲羅スピン 8F・12%、空前は 12F・15%、
      // 空下は尻もち 16F・16% (メテオではない)。威力は最大級だが発生が遅い。
      nair: { damage: 18, startup: fr(8), active: fr(11), recovery: fr(22), landingLagF: 12, autocancel: [[1, 4], [34, Infinity]], hits: [{ damage: 6.0, startupF: 8, activeF: 3 }, { damage: 6.0, startupF: 12, activeF: 3 }, { damage: 6.0, startupF: 16, activeF: 3 }] },
      fair: { damage: 15, startup: fr(12), active: fr(4), recovery: fr(26), landingLagF: 12, reach: 54 },
      bair: { damage: 14, startup: fr(9), active: fr(4), recovery: fr(22), landingLagF: 10, reach: 52 },
      uair: { damage: 14, startup: fr(8), active: fr(5), recovery: fr(20), landingLagF: 10, lift: 230 },
      // 空下: 前半のクリーンヒット (本家 14-18F) がメテオ 275°。エンジンに
      // クリーンヒット窓の仕組みがないため全判定窓に spike を載せる (近似)。
      dair: { damage: 16, startup: fr(16), active: fr(4), recovery: fr(30), landingLagF: 18, spike: true },
    },
    specials: {
      // 通常必殺: ファイアブレス。炎の流れはエンジンに仕組みがないため、近距離
      // 多段ヒットの炎バースト (tornado 挙動) に簡略化。
      // ファイアブレス: 総F 77F (最小。本家 UFD)。持続を 20F → 41F に延ばす
      // (発生 10F + 持続 41F + 後隙 26F = 77F)。角度は engine 側で入力から傾ける。
      neutral: { name: "ファイアブレス", desc: "近距離に炎を吐く", behavior: "tornado", damage: 4, baseKb: 200, growthKb: 2.0, lift: 80, startup: fr(10), active: fr(41), recovery: fr(26), reach: 60, radius: 56 },
      // 横必殺: フライングスラム (コマンドつかみ)。運び 0.35 秒で上昇し、
      // 着地で投げる。投げのダメージは落下距離で 18.0〜23.4%。
      side: { name: "フライングスラム", desc: "突進して掴み、上へ運んで叩きつける", behavior: "flyingSlam", damage: 18, baseKb: 340, growthKb: 3.8, lift: 220, startup: fr(6), active: fr(10), recovery: fr(36), reach: 44, radius: 44 },
      // 上必殺: ワーリングフォートレス (地上はその場で回転、空中は上昇。空中で B 連打するとさらに上昇)。
      up: { name: "ワーリングフォートレス", desc: "甲羅で回転 (地上はその場、空中は上昇)", behavior: "fortress", damage: 14, baseKb: 320, growthKb: 3.6, lift: 300, startup: fr(6), active: fr(22), recovery: fr(26), landingLagF: 15, reach: 34, radius: 52 },
      // 下必殺: クッパボム (stone 挙動: 空中では急降下、着地で衝撃波。地上では即衝撃波)。
      down: { name: "クッパボム", desc: "急降下して着地で衝撃波", behavior: "stone", damage: 20, baseKb: 380, growthKb: 4.2, lift: 200, startup: fr(10), active: fr(24), recovery: fr(28), reach: 30, radius: 56 },
    },
  },
  ganondorf: {
    id: "ganondorf", name: "ガノンドロフ", nameEn: "Ganondorf", desc: "重量級の魔王。魔王拳の一撃は全キャラ最大級。炎の獄衣とダークダイブ、ウィザードフットの踏みつけを持つ。炎の獄衣はコマンドつかみではなく突進攻撃に簡略化。",
    // 本家数値 (SmashWiki / UFD): 体重 118 (旧 135 は誤り。クッパ 135・クルール 133 より軽い)、走行 1.22、
    // 歩行 0.73、空中速度 0.87、落下速度 1.55、重力 0.099、フルジャンプ 31.5。
    // engine 換算は既存キャラと同じ式。
    weight: 118, walkSpeed: 0.41, runSpeed: 1.04, dashSpeed: 1.30, traction: 2500, airSpeed: 0.72, fallSpeed: 1.03, jumpVel: -1040, doubleJumpVel: -980, gravity: 1.14, jumps: 1,
    canWallJump: false,
    dodges: { spot: [23, 3, 18], rollFwd: [33, 4, 15], rollBack: [38, 5, 16], air: [55, 3, 29] },
    airDodgeDirTotals: { down: 66, diagDown: 73, side: 79, diagUp: 91, up: 103 },
    dodgeStale: { spot: 29, rollFwd: 39, rollBack: 44, air: 60 },
    w: 66, h: 98,
    colors: { main: "#3d3d5c", dark: "#232338", light: "#6b6b9e", accent: "#e52521", skin: "#d8b48f" },
    moves: {
      jab: { damage: 10, startup: fr(7), active: fr(3), recovery: fr(11), reach: 44, radius: 34 },
      // 強攻撃: 重い一撃。発生は全キャラ最遅級だが威力は最大級。
      ftilt: { damage: 14, startup: fr(11), active: fr(3), recovery: fr(17), baseKb: 270, growthKb: 3.1, lift: 120, reach: 52, radius: 36 },
      utilt: { damage: 13, startup: fr(12), active: fr(4), recovery: fr(16), baseKb: 270, growthKb: 3.1, lift: 230, reach: 36, radius: 40 },
      dtilt: { damage: 12, startup: fr(9), active: fr(3), recovery: fr(15), baseKb: 250, growthKb: 2.9, lift: 90, reach: 48, radius: 32 },
      dash: { damage: 15, startup: fr(11), active: fr(6), recovery: fr(21), baseKb: 280, growthKb: 3.1, lift: 150, reach: 52, radius: 38 },
      fsmash: { damage: 28, baseKb: 430, growthKb: 4.7, reach: 58, radius: 40, startup: fr(24), active: fr(4), recovery: fr(42) },
      usmash: { damage: 24, baseKb: 390, lift: 280, startup: fr(16), active: fr(5), recovery: fr(34) },
      dsmash: { damage: 22, baseKb: 370, startup: fr(15), active: fr(4), recovery: fr(32) },
      // 空中攻撃 (本家フレームデータ準拠の概算): 空前は 14F 発生・17%、空下は
      // 踏みつけ 16F・17% メテオ (本家通り)。威力は最大級だが発生が遅い。
      nair: { damage: 13, startup: fr(9), active: fr(8), recovery: fr(24), landingLagF: 11 },
      fair: { damage: 17, startup: fr(14), active: fr(4), recovery: fr(28), landingLagF: 13, reach: 54 },
      bair: { damage: 16, startup: fr(12), active: fr(4), recovery: fr(24), landingLagF: 11, reach: 52 },
      uair: { damage: 16, startup: fr(9), active: fr(5), recovery: fr(22), landingLagF: 11, lift: 230 },
      dair: { damage: 17, startup: fr(16), active: fr(4), recovery: fr(32), landingLagF: 18, spike: true },
    },
    specials: {
      // 通常必殺: 魔王拳。ためはせず、大きく振りかぶる一撃 (hammer はエンジン側で
      // 特別な分岐がなく、通常の近接ヒットになる)。反転もエンジン側の対応なし。
      neutral: { name: "魔王拳", desc: "大きく振りかぶる必殺パンチ", behavior: "hammer", damage: 30, baseKb: 440, growthKb: 4.8, lift: 220, startup: fr(28), active: fr(4), recovery: fr(40), reach: 56, radius: 44 },
      // 横必殺: 炎の獄衣 (コマンドつかみ)。地上版はもがき不可・投げ 12% (受け身可)、
      // 空中版はもがき可・投げ 15% (受け身不可)。
      side: { name: "炎の獄衣", desc: "突進して掴み、地面に叩きつける", behavior: "flameChoke", damage: 12, baseKb: 330, growthKb: 3.6, lift: 240, startup: fr(16), active: fr(10), recovery: fr(33), reach: 44, radius: 42 },
      // 上必殺: ダークダイブ (コマンドつかみ。近くの相手を掴んで運び、頂点で爆発させる)。
      up: { name: "ダークダイブ", desc: "相手を掴んで運び頂点で爆発", behavior: "darkDive", damage: 9, baseKb: 440, growthKb: 3.6, lift: 300, startup: fr(14), active: fr(22), recovery: fr(30), landingLagF: 30, reach: 32, radius: 48 },
      // 下必殺: ウィザードフット (stone 挙動: 空中では急降下の踏みつけ + 着地衝撃波、
      // 地上では即衝撃波。空中版の早いヒットはメテオ 290° (engine で体当たり判定を実装済み))。
      down: { name: "ウィザードフット", desc: "空中では急降下の踏みつけ、地上では衝撃波", behavior: "stone", damage: 16, baseKb: 340, growthKb: 3.6, lift: 160, startup: fr(10), active: fr(24), recovery: fr(26), reach: 30, radius: 56 },
    },
  },
};

export const CHARACTER_LIST: CharacterDef[] = [
  CHARACTERS.mario, CHARACTERS.link, CHARACTERS.pikachu,
  CHARACTERS.kirby, CHARACTERS.donkeyKong, CHARACTERS.fox,
  CHARACTERS.krool, CHARACTERS.steve, CHARACTERS.kazuya,
  CHARACTERS.bowser, CHARACTERS.ganondorf,
];

export function getCharacter(id: string | undefined): CharacterDef {
  return (id && CHARACTERS[id as CharacterId]) ?? CHARACTERS.mario;
}

/** 旧3段階 (easy/normal/hard) を 1-9 レベルへ対応付ける。 */
export function cpuLevelToNumber(level: "easy" | "normal" | "hard"): number {
  return level === "easy" ? 1 : level === "hard" ? 9 : 5;
}

export function cpuNumberLabel(level: number): string {
  if (level <= 2) return "よわい";
  if (level <= 4) return "ふつう";
  if (level <= 6) return "つよい";
  if (level <= 8) return "とてもつよい";
  return "最強";
}
