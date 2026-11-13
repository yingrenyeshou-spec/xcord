// スマブラ風ファイターのキャラクターデータ。
// ユーザー承認済み (2026-11-13): 任天堂キャラクターの名前・技名を使用する。
// 描画はすべてオリジナルの Canvas ベクターアート (公式スプライトは使わない)。
// このファイルは fighterEngine.ts の型だけを import する (実行時の循環参照なし)。
import type { AttackDef, AttackKind } from "./fighterEngine";

export type CharacterId = "mario" | "link" | "pikachu" | "kirby" | "donkeyKong" | "fox";

export type ProjectileKind =
  | "fireball" | "arrow" | "boomerang" | "bomb" | "thunderJolt"
  | "thunderBolt" | "star" | "blaster" | "wave";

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
  reach: number;
  radius: number;
  /** 飛び道具を出す場合の種類 */
  projectile?: ProjectileKind;
  projSpeed?: number;
  projGravity?: number;
};

export type CharacterDef = {
  id: CharacterId;
  name: string;
  nameEn: string;
  desc: string;
  /** 重さ (大きいほど吹っ飛びにくい)。100 = マリオ基準 */
  weight: number;
  /** 歩行速度の倍率 (1.0 = 330px/s) */
  walkSpeed: number;
  jumpVel: number;
  doubleJumpVel: number;
  /** 重力の倍率 (1.0 = 2600) */
  gravity: number;
  /** 空中ジャンプの回数 (カービィは 5) */
  jumps: number;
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
    weight: 98, walkSpeed: 1.0, jumpVel: -880, doubleJumpVel: -790, gravity: 1.0, jumps: 1,
    w: 46, h: 66,
    colors: { main: "#e52521", dark: "#8f130f", light: "#ff7a6e", accent: "#2563eb", skin: "#ffcf9e" },
    moves: {
      jab: { damage: 5 },
      fsmash: { damage: 16, baseKb: 330, growthKb: 4.2, reach: 48, radius: 36, startup: 0.14, active: 0.08, recovery: 0.3 },
      usmash: { damage: 14, baseKb: 320, lift: 260 },
      dsmash: { damage: 13, baseKb: 300 },
      fair: { damage: 13, reach: 40 },
      bair: { damage: 12 },
    },
    specials: {
      neutral: { name: "ファイアボール", desc: "炎の玉を飛ばす", behavior: "fireball", damage: 6, baseKb: 200, growthKb: 2.0, lift: 60, startup: 0.12, active: 0.06, recovery: 0.25, reach: 34, radius: 26, projectile: "fireball", projSpeed: 540, projGravity: 120 },
      side: { name: "スーパーケープ", desc: "飛び道具を跳ね返す", behavior: "cape", damage: 8, baseKb: 260, growthKb: 2.6, lift: 120, startup: 0.08, active: 0.16, recovery: 0.24, reach: 46, radius: 40 },
      up: { name: "スーパージャンプパンチ", desc: "上昇しながらコイン連打", behavior: "punchRise", damage: 12, baseKb: 300, growthKb: 3.4, lift: 320, startup: 0.06, active: 0.3, recovery: 0.4, reach: 30, radius: 44 },
      down: { name: "マリオトルネード", desc: "回転して周囲を巻き込む", behavior: "tornado", damage: 11, baseKb: 280, growthKb: 3.0, lift: 140, startup: 0.08, active: 0.3, recovery: 0.3, reach: 34, radius: 58 },
    },
  },
  link: {
    id: "link", name: "リンク", nameEn: "Link", desc: "剣のリーチが長い重装戦士。弓・ブーメラン・爆弾の3つの飛び道具を持つ。",
    weight: 104, walkSpeed: 0.91, jumpVel: -860, doubleJumpVel: -770, gravity: 1.05, jumps: 1,
    w: 48, h: 70,
    colors: { main: "#2f9e44", dark: "#1b5e20", light: "#8ce99a", accent: "#b08968", skin: "#ffcf9e" },
    moves: {
      jab: { damage: 6, reach: 40 },
      fsmash: { damage: 19, baseKb: 340, growthKb: 4.0, reach: 62, radius: 34, startup: 0.18, active: 0.08, recovery: 0.34 },
      usmash: { damage: 17, baseKb: 330, lift: 260 },
      dsmash: { damage: 15, baseKb: 310 },
      fair: { damage: 14, reach: 56 },
      nair: { damage: 11 },
    },
    specials: {
      neutral: { name: "弓矢", desc: "速い矢を放つ", behavior: "arrow", damage: 8, baseKb: 220, growthKb: 2.4, lift: 80, startup: 0.14, active: 0.05, recovery: 0.28, reach: 34, radius: 24, projectile: "arrow", projSpeed: 950, projGravity: 60 },
      side: { name: "ブーメラン", desc: "投げると戻ってくる", behavior: "boomerang", damage: 9, baseKb: 240, growthKb: 2.6, lift: 100, startup: 0.12, active: 0.06, recovery: 0.3, reach: 34, radius: 30, projectile: "boomerang", projSpeed: 640, projGravity: 0 },
      up: { name: "回転斬り", desc: "上昇しながら斬りつける", behavior: "spinRise", damage: 14, baseKb: 320, growthKb: 3.6, lift: 300, startup: 0.08, active: 0.32, recovery: 0.42, reach: 32, radius: 48 },
      down: { name: "爆弾", desc: "爆弾を投げる。触れると爆発", behavior: "bomb", damage: 12, baseKb: 300, growthKb: 3.2, lift: 200, startup: 0.14, active: 0.06, recovery: 0.3, reach: 34, radius: 30, projectile: "bomb", projSpeed: 420, projGravity: 900 },
    },
  },
  pikachu: {
    id: "pikachu", name: "ピカチュウ", nameEn: "Pikachu", desc: "素早く軽い電気ネズミ。でんきショックで牽制し、そらをとぶで自在に復帰。",
    weight: 79, walkSpeed: 1.09, jumpVel: -920, doubleJumpVel: -830, gravity: 0.95, jumps: 1,
    w: 40, h: 52,
    colors: { main: "#ffd60a", dark: "#b89b00", light: "#fff3a3", accent: "#ff6b6b", skin: "#ffd60a" },
    moves: {
      jab: { damage: 4, startup: 0.035, active: 0.06, recovery: 0.12 },
      fsmash: { damage: 13, baseKb: 320, growthKb: 4.0, startup: 0.11, active: 0.08, recovery: 0.22 },
      usmash: { damage: 12, baseKb: 310, lift: 280 },
      dsmash: { damage: 11 },
      fair: { damage: 10 },
      nair: { damage: 9 },
    },
    specials: {
      neutral: { name: "でんきショック", desc: "地面を走る電気の玉", behavior: "thunderJolt", damage: 6, baseKb: 200, growthKb: 2.0, lift: 60, startup: 0.1, active: 0.06, recovery: 0.24, reach: 34, radius: 26, projectile: "thunderJolt", projSpeed: 500, projGravity: 500 },
      side: { name: "ボルテッカー", desc: "体当たりで突進する", behavior: "dashHit", damage: 14, baseKb: 330, growthKb: 3.6, lift: 140, startup: 0.1, active: 0.22, recovery: 0.34, reach: 40, radius: 40 },
      up: { name: "そらをとぶ", desc: "2回すばやく移動する", behavior: "teleport", damage: 7, baseKb: 240, growthKb: 2.4, lift: 120, startup: 0.06, active: 0.18, recovery: 0.3, reach: 30, radius: 46 },
      down: { name: "かみなり", desc: "空から雷を落とす", behavior: "thunder", damage: 12, baseKb: 300, growthKb: 3.4, lift: 260, startup: 0.16, active: 0.1, recovery: 0.34, reach: 30, radius: 50 },
    },
  },
  kirby: {
    id: "kirby", name: "カービィ", nameEn: "Kirby", desc: "5回ジャンプできる浮遊ファイター。吸い込んで星にして吐き出す。",
    weight: 74, walkSpeed: 0.91, jumpVel: -820, doubleJumpVel: -700, gravity: 0.8, jumps: 5,
    w: 44, h: 48,
    colors: { main: "#ff8fb3", dark: "#d6336c", light: "#ffc2d4", accent: "#4dabf7", skin: "#ff8fb3" },
    moves: {
      jab: { damage: 5 },
      fsmash: { damage: 18, baseKb: 360, growthKb: 4.2, reach: 52, radius: 38, startup: 0.16, active: 0.08, recovery: 0.32 },
      usmash: { damage: 15, baseKb: 330, lift: 280 },
      dsmash: { damage: 14, baseKb: 310 },
      fair: { damage: 11 },
      nair: { damage: 10 },
    },
    specials: {
      neutral: { name: "すいこみ", desc: "相手を吸い込んで星にして吐く", behavior: "inhale", damage: 0, baseKb: 0, growthKb: 0, lift: 0, startup: 0.1, active: 0.5, recovery: 0.3, reach: 56, radius: 40 },
      side: { name: "ハンマー", desc: "大きなハンマーを振り下ろす", behavior: "hammer", damage: 17, baseKb: 350, growthKb: 4.0, lift: 180, startup: 0.16, active: 0.08, recovery: 0.36, reach: 50, radius: 42 },
      up: { name: "ファイナルカッター", desc: "上昇斬りと衝撃波", behavior: "finalCutter", damage: 13, baseKb: 300, growthKb: 3.4, lift: 300, startup: 0.08, active: 0.3, recovery: 0.4, reach: 30, radius: 46 },
      down: { name: "ストーン", desc: "岩になって落下。着地で衝撃波", behavior: "stone", damage: 15, baseKb: 330, growthKb: 3.6, lift: 160, startup: 0.1, active: 0.5, recovery: 0.36, reach: 30, radius: 56 },
    },
  },
  donkeyKong: {
    id: "donkeyKong", name: "ドンキーコング", nameEn: "Donkey Kong", desc: "最重量級のパワーファイター。ためパンチは溜めるほど強烈。",
    weight: 127, walkSpeed: 0.91, jumpVel: -840, doubleJumpVel: -750, gravity: 1.1, jumps: 1,
    w: 56, h: 78,
    colors: { main: "#8d5524", dark: "#5c3a1a", light: "#c08a4e", accent: "#e52521", skin: "#e8c39e" },
    moves: {
      jab: { damage: 8 },
      dash: { damage: 13 },
      fsmash: { damage: 24, baseKb: 380, growthKb: 4.6, reach: 56, radius: 40, startup: 0.2, active: 0.08, recovery: 0.36 },
      usmash: { damage: 20, baseKb: 360, lift: 280 },
      dsmash: { damage: 18, baseKb: 340 },
      fair: { damage: 15, reach: 48 },
    },
    specials: {
      neutral: { name: "ジャイアントパンチ", desc: "ためて放つ大パンチ", behavior: "chargePunch", damage: 26, baseKb: 420, growthKb: 4.4, lift: 200, startup: 0.12, active: 0.08, recovery: 0.34, reach: 52, radius: 44 },
      side: { name: "ヘッドバット", desc: "当てると相手を地面に埋める", behavior: "headbutt", damage: 10, baseKb: 200, growthKb: 2.2, lift: 100, startup: 0.1, active: 0.14, recovery: 0.3, reach: 48, radius: 40 },
      up: { name: "スピニングコング", desc: "回転しながら上昇する", behavior: "spinningKong", damage: 13, baseKb: 300, growthKb: 3.4, lift: 300, startup: 0.08, active: 0.34, recovery: 0.42, reach: 34, radius: 50 },
      down: { name: "ハンドスラップ", desc: "両手で地面を叩く衝撃波", behavior: "handSlap", damage: 9, baseKb: 260, growthKb: 2.8, lift: 160, startup: 0.12, active: 0.1, recovery: 0.3, reach: 60, radius: 60 },
    },
  },
  fox: {
    id: "fox", name: "フォックス", nameEn: "Fox", desc: "最速クラスのスピードファイター。ブラスターで削り、ファイアフォックスで復帰。",
    weight: 77, walkSpeed: 1.18, jumpVel: -940, doubleJumpVel: -850, gravity: 1.25, jumps: 1,
    w: 44, h: 62,
    colors: { main: "#f08c21", dark: "#9c5510", light: "#ffc078", accent: "#ffffff", skin: "#f8f9fa" },
    moves: {
      jab: { damage: 4, startup: 0.03, active: 0.06, recovery: 0.12 },
      fsmash: { damage: 14, baseKb: 330, growthKb: 4.2, startup: 0.12, active: 0.08, recovery: 0.26 },
      usmash: { damage: 15, baseKb: 330, lift: 300 },
      dsmash: { damage: 12 },
      uair: { damage: 12 },
      fair: { damage: 11 },
      nair: { damage: 9 },
    },
    specials: {
      neutral: { name: "ブラスター", desc: "速いレーザーを連射", behavior: "blaster", damage: 3, baseKb: 120, growthKb: 1.2, lift: 40, startup: 0.08, active: 0.05, recovery: 0.2, reach: 34, radius: 22, projectile: "blaster", projSpeed: 1150, projGravity: 0 },
      side: { name: "フォックスイリュージョン", desc: "幻影のダッシュ攻撃", behavior: "dashHit", damage: 8, baseKb: 260, growthKb: 2.8, lift: 120, startup: 0.08, active: 0.2, recovery: 0.3, reach: 40, radius: 40 },
      up: { name: "ファイアフォックス", desc: "炎をまとって狙った方向へ", behavior: "firefox", damage: 12, baseKb: 320, growthKb: 3.6, lift: 300, startup: 0.36, active: 0.4, recovery: 0.4, reach: 30, radius: 46 },
      down: { name: "リフレクター", desc: "飛び道具を跳ね返すバリア", behavior: "reflector", damage: 6, baseKb: 220, growthKb: 2.4, lift: 100, startup: 0.06, active: 0.2, recovery: 0.22, reach: 40, radius: 52 },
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
