// スマブラ風ファイターのキャラクターデータ。
// ユーザー承認済み (2026-11-13): 任天堂キャラクターの名前・技名を使用する。
// 描画はすべてオリジナルの Canvas ベクターアート (公式スプライトは使わない)。
// このファイルは fighterEngine.ts の型だけを import する (実行時の循環参照なし)。
// 数値は SMASH_SPEC_2026-11-13.md (SmashWiki / Ultimate Frame Data 調べ) に準拠。
// 本家のゲーム内単位をこちらの px/秒スケールへ換算したもの。
// (ジャンプ高さ: 1単位 ≒ 5.83px。走行速度はマリオ 1.76 を 1.0 とした相対値)
import type { AttackDef, AttackKind } from "./fighterEngine";

export type CharacterId = "mario" | "link" | "pikachu" | "kirby" | "donkeyKong" | "fox";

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
  | "blaster" | "firefox" | "spinningKong";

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
};

/** 回避のフレームデータ [総フレーム, 無敵開始フレーム, 無敵終了フレーム] (本家準拠)。 */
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
  /** 壁ジャンプができるか (本家: マリオ・ピカチュウ・フォックスのみ可) */
  canWallJump: boolean;
  /** 回避のフレームデータ (本家準拠) */
  dodges: { spot: DodgeFrames; rollFwd: DodgeFrames; rollBack: DodgeFrames; air: DodgeFrames };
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
    dodges: { spot: [20, 3, 17], rollFwd: [29, 4, 15], rollBack: [34, 5, 16], air: [52, 3, 29] },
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
      fair: { damage: 14, reach: 40, startup: fr(16), active: fr(4), recovery: fr(39), landingLagF: 17, autocancel: [[1, 2], [43, Infinity]] },
      bair: { damage: 10.5, startup: fr(6), active: fr(4), recovery: fr(23), landingLagF: 6, autocancel: [[1, 5], [19, Infinity]] },
      uair: { damage: 7, lift: 220, startup: fr(4), active: fr(5), recovery: fr(21), landingLagF: 6, autocancel: [[17, Infinity]] },
      dair: { damage: 9, startup: fr(5), active: fr(12), recovery: fr(20), landingLagF: 15, autocancel: [[1, 4], [33, Infinity]] },
    },
    specials: {
      neutral: { name: "ファイアボール", desc: "炎の玉を飛ばす", behavior: "fireball", damage: 6, baseKb: 200, growthKb: 2.0, lift: 60, startup: fr(13), active: fr(4), recovery: fr(20), reach: 34, radius: 26, projectile: "fireball", projSpeed: 540, projGravity: 120 },
      side: { name: "スーパーケープ", desc: "飛び道具を跳ね返す", behavior: "cape", damage: 8, baseKb: 260, growthKb: 2.6, lift: 120, startup: fr(8), active: fr(10), recovery: fr(20), reach: 46, radius: 40 },
      up: { name: "スーパージャンプパンチ", desc: "上昇しながらコイン連打", behavior: "punchRise", damage: 12, baseKb: 300, growthKb: 3.4, lift: 320, startup: fr(4), active: fr(18), recovery: fr(24), landingLagF: 15, reach: 30, radius: 44 },
      down: { name: "マリオトルネード", desc: "回転して周囲を巻き込む", behavior: "tornado", damage: 11, baseKb: 280, growthKb: 3.0, lift: 140, startup: fr(5), active: fr(18), recovery: fr(22), reach: 34, radius: 58 },
    },
  },
  link: {
    id: "link", name: "リンク", nameEn: "Link", desc: "剣のリーチが長い重装戦士。弓・ブーメラン・爆弾の3つの飛び道具を持つ。",
    weight: 104, walkSpeed: 1.06, runSpeed: 1.31, dashSpeed: 1.69, traction: 1530, fastFallMult: 1.9, airSpeed: 0.765, fallSpeed: 1.067, jumpVel: -963, doubleJumpVel: -983, gravity: 1.1, jumps: 1,
    canWallJump: false,
    dodges: { spot: [21, 3, 17], rollFwd: [30, 4, 15], rollBack: [35, 5, 16], air: [50, 3, 27] },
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
      fair: { damage: 14, reach: 56, startup: fr(16), active: fr(5), recovery: fr(24), landingLagF: 12 },
      bair: { damage: 12, reach: 52, startup: fr(6), active: fr(4), recovery: fr(20), landingLagF: 6, autocancel: [[29, Infinity]] },
      uair: { damage: 13, lift: 220, startup: fr(15), active: fr(5), recovery: fr(12) },
      dair: { damage: 18, startup: fr(14), active: fr(4), recovery: fr(61), landingLagF: 19, autocancel: [[1, 9], [65, Infinity]], spike: true },
    },
    specials: {
      neutral: { name: "弓矢", desc: "速い矢を放つ", behavior: "arrow", damage: 8, baseKb: 220, growthKb: 2.4, lift: 80, startup: fr(12), active: fr(3), recovery: fr(20), reach: 34, radius: 24, projectile: "arrow", projSpeed: 950, projGravity: 60 },
      side: { name: "ブーメラン", desc: "投げると戻ってくる", behavior: "boomerang", damage: 9, baseKb: 240, growthKb: 2.6, lift: 100, startup: fr(14), active: fr(4), recovery: fr(26), reach: 34, radius: 30, projectile: "boomerang", projSpeed: 640, projGravity: 0 },
      up: { name: "回転斬り", desc: "上昇しながら斬りつける", behavior: "spinRise", damage: 14, baseKb: 320, growthKb: 3.6, lift: 300, startup: fr(5), active: fr(19), recovery: fr(25), landingLagF: 15, reach: 32, radius: 48 },
      down: { name: "爆弾", desc: "爆弾を投げる。触れると爆発", behavior: "bomb", damage: 12, baseKb: 300, growthKb: 3.2, lift: 200, startup: fr(12), active: fr(4), recovery: fr(24), reach: 34, radius: 30, projectile: "bomb", projSpeed: 420, projGravity: 900 },
    },
  },
  pikachu: {
    id: "pikachu", name: "ピカチュウ", nameEn: "Pikachu", desc: "素早く軽い電気ネズミ。でんきショックで牽制し、そらをとぶで自在に復帰。",
    weight: 79, walkSpeed: 1.11, runSpeed: 1.74, dashSpeed: 1.69, traction: 2310, airSpeed: 0.792, fallSpeed: 1.033, jumpVel: -1083, doubleJumpVel: -1083, gravity: 1.09, jumps: 1,
    canWallJump: true,
    dodges: { spot: [19, 3, 16], rollFwd: [28, 4, 14], rollBack: [33, 4, 15], air: [50, 2, 26] },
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
      nair: { damage: 9, startup: fr(3), active: fr(10), recovery: fr(25), landingLagF: 9, autocancel: [[37, Infinity]], electric: true },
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
    // 空中ジャンプは本家より少し弱め (×0.9)。本家通りの速度だと地上から 5 回跳ぶ
    // だけで上ブラストゾーンに届いて死ぬため (上昇量 613px > ブラストまでの 600px)。
    // 5 回ジャンプ + 上必殺ワザでの復帰は十分に残る。
    doubleJumpVels: [-619, -581, -538, -493, -443],
    gravity: 0.74, jumps: 5,
    canWallJump: false,
    dodges: { spot: [21, 3, 17], rollFwd: [30, 4, 15], rollBack: [35, 5, 16], air: [62, 3, 29] },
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
      fair: { damage: 11, startup: fr(8), active: fr(4), recovery: fr(14) },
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
      dair: { damage: 13, startup: fr(14), active: fr(5), recovery: fr(35), landingLagF: 14 },
    },
    specials: {
      neutral: { name: "ジャイアントパンチ", desc: "ためて放つ大パンチ", behavior: "chargePunch", damage: 26, baseKb: 420, growthKb: 4.4, lift: 200, startup: fr(10), active: fr(5), recovery: fr(26), reach: 52, radius: 44 },
      side: { name: "ヘッドバット", desc: "当てると相手を地面に埋める", behavior: "headbutt", damage: 10, baseKb: 200, growthKb: 2.2, lift: 100, startup: fr(8), active: fr(8), recovery: fr(22), reach: 48, radius: 40 },
      up: { name: "スピニングコング", desc: "回転しながら上昇する", behavior: "spinningKong", damage: 13, baseKb: 300, growthKb: 3.4, lift: 300, startup: fr(6), active: fr(20), recovery: fr(26), landingLagF: 15, reach: 34, radius: 50 },
      down: { name: "ハンドスラップ", desc: "両手で地面を叩く衝撃波", behavior: "handSlap", damage: 9, baseKb: 260, growthKb: 2.8, lift: 160, startup: fr(10), active: fr(6), recovery: fr(22), reach: 60, radius: 60 },
    },
  },
  fox: {
    id: "fox", name: "フォックス", nameEn: "Fox", desc: "最速クラスのスピードファイター。ブラスターで削り、ファイアフォックスで復帰。",
    weight: 77, walkSpeed: 1.3, runSpeed: 2.05, dashSpeed: 1.78, traction: 2410, airSpeed: 0.919, fallSpeed: 1.4, jumpVel: -1674, doubleJumpVel: -1722, gravity: 2.64, jumps: 1,
    canWallJump: true,
    dodges: { spot: [18, 3, 14], rollFwd: [26, 4, 12], rollBack: [32, 4, 14], air: [38, 2, 26] },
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
      fair: { damage: 11, startup: fr(8), active: fr(4), recovery: fr(14) },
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
};

export const CHARACTER_LIST: CharacterDef[] = [
  CHARACTERS.mario, CHARACTERS.link, CHARACTERS.pikachu,
  CHARACTERS.kirby, CHARACTERS.donkeyKong, CHARACTERS.fox,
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
