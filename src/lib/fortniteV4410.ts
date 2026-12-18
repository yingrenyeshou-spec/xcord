/**
 * v44.10（Winterfest 2026）仕様レジストリ（2026-12-18 第257巡 C-60〜D-67）。
 *
 * 本家 v44.10 で確定した「方向・数値」だけを記録する。Epic 未公表の
 * 数値は null のままにし、推測で埋めない（未確認）。各システム本体
 * （新武器 C-56／ボス戦 B-15／Infinite Royale C-57／Sprite D-58）が
 * 実装されるときは、ここの値を目標値として使うこと。
 * 出典は調査レポート fortnite-gaps/2026-12-18-0102.md 参照。
 */

// ---- C-60：武器バランス6種（2026-12-18 調整後数値が確定） ----
// 調整後数値は fortnite.gg のゲームファイル読み取り（二次情報。
// Epic 公式数値は未公表）。C-56（新武器本体）実装時はこの値を目標にする。
// 出典：fortnite-gaps/2026-12-18-1102.md。

export interface WeaponBalanceV4410 {
  name: string;
  /** 調整方向（確定分のみ）。 */
  changes: string[];
  /**
   * 調整後数値（レア度順 Common→Legendary、Infinite は別枠）。
   * 数値変更の記録が無い武器は null（未確認）。
   */
  values: {
    damageByRarity: readonly number[] | null;
    infiniteDamage: number | null;
    fireRatePerSec: number | null;
    structureDamageDelta: number | null;
    infiniteStructureDamage: number | null;
    note: string | null;
  } | null;
}

export const WEAPON_BALANCE_V4410: WeaponBalanceV4410[] = [
  {
    name: "Crown Holder AR",
    changes: ["命中判定を厳しく", "基礎ダメージ減", "長距離ダメージ減"],
    // Common 32・Infinite 44 は不変。中距離ダメージ 6〜8%減。
    values: { damageByRarity: [32, 33, 35, 37, 39], infiniteDamage: 44, fireRatePerSec: null, structureDamageDelta: null, infiniteStructureDamage: null, note: "中距離ダメージ6〜8%減" },
  },
  {
    name: "Wall Warden DMR",
    changes: ["命中判定を厳しく", "基礎ダメージ減", "長距離ダメージ減"],
    // Common の調整後値は記録なし（null 混在を避け Uncommon 以降のみ。
    // damageByRarity は [Uncommon, Rare, Epic, Legendary]）。Infinite 64 不変。
    values: { damageByRarity: [52, 55, 58, 61], infiniteDamage: 64, fireRatePerSec: null, structureDamageDelta: null, infiniteStructureDamage: null, note: "damageByRarityはUncommon以降（Common未確認）" },
  },
  {
    name: "Striker AR",
    changes: ["ダメージ増", "精度向上"],
    // 全レア度 +1。Infinite 23→25、Infinite 建築 22→23。
    values: { damageByRarity: [19, 20, 21, 22, 23], infiniteDamage: 25, fireRatePerSec: null, structureDamageDelta: null, infiniteStructureDamage: 23, note: null },
  },
  {
    name: "Stampede SMG",
    changes: ["環境ダメージ増", "通常版の連射速度増"],
    // 連射 13→14/s（全レア度、DPS 182〜210）、建築ダメージ +1。
    values: { damageByRarity: null, infiniteDamage: null, fireRatePerSec: 14, structureDamageDelta: 1, infiniteStructureDamage: null, note: "DPS182〜210" },
  },
  {
    name: "Knock Tally Shotgun",
    changes: ["基礎ダメージ減", "中距離ダメージ減"],
    // 1シェルあたりのダメージ。Infinite 39.6→37.8。
    values: { damageByRarity: [28.8, 29.7, 31.5, 34.2, 36], infiniteDamage: 37.8, fireRatePerSec: null, structureDamageDelta: null, infiniteStructureDamage: null, note: "1シェルあたり" },
  },
  {
    name: "Shatterpoint Shotgun",
    changes: ["精度向上"],
    // 精度向上のみで数値変更の記録なし（精度数値は未確認）。
    values: null,
  },
];

// ---- C-63：Heisted Breacher Shotgun（Reload）の v44.10 調整 ----
// Exotic ダメージ 106→110、建築ダメージ 255→600、ダメージ減衰レンジ
// 延長（fortnite.gg ファイル読み取り、Epic 公式ノートなし）。
// Reload 武器プール実装時はこの調整後値を目標にすること（旧値で入れない）。
export const HEISTED_BREACHER_SHOTGUN_V4410 = {
  name: "Heisted Breacher Shotgun",
  rarity: "exotic",
  damage: 110,
  previousDamage: 106,
  structureDamage: 600,
  previousStructureDamage: 255,
  falloffRangeExtended: true,
} as const;

// ---- K-102：Festive Firepower の一部数値（2026-12-18 判明分） ----
// Hailstorm／Chomping Treelights は fortnite.gg 由来の武器表で確定。
// Blizzard Grenade／Toy Car はレア度・投入モードのみ判明（K-102補遺）。
// 数値（持続・速度等）は未確認のため values は null。
export const FESTIVE_FIREPOWER_V4410 = {
  hailstorm: {
    name: "Hailstorm",
    rarity: "infinite",
    damage: 21,
    headshotDamage: 31.5,
    dps: 241.5,
    fireRatePerSec: 11.5,
    magazine: 40,
    reloadSec: 2.13,
    structureDamage: 23,
    // K-102補遺（2026-12-18）：レア度別の投入モード。
    modesByRarity: {
      common: ["BR"],
      uncommonToLegendary: ["BR", "Blitz"],
      infinite: ["BR", "Zero Build"],
    },
  },
  chompingTreelights: {
    name: "Chomping Treelights",
    rarity: "epic",
    damage: 70,
    fireRatePerSec: 1,
    structureDamage: 420,
    modes: ["BR", "Blitz"],
  },
  // K-102補遺：レア度・投入モードは判明。数値（持続・速度等）は
  // 未確認のため values は null のまま（推測で埋めない）。
  blizzardGrenade: {
    name: "Blizzard Grenade",
    rarity: "rare",
    modes: ["BR", "Blitz"],
    values: null,
  },
  toyCar: {
    name: "Toy Car",
    rarities: ["rare", "infinite"],
    modes: ["BR", "Zero Build"],
    values: null,
  },
  holidayPresents: {
    name: "Holiday Presents",
    rarity: "legendary",
    modes: ["BR"],
  },
  infiniteAnchor: {
    name: "Infinite Anchor",
    rarity: "legendary",
    modes: ["BR"],
  },
} as const;

// ---- C-64：v44.10 BRルートレア度再配分（2026-12-18 第267巡） ----
// 本家は通常チェストLegendaryを武器1種あたり<0.1%に抑制し、高レア度を
// レアチェスト・補給物資へ寄せた（fortnite.gg ゲームファイル読み取り、
// 二次情報。Epic公式数値なし）。武器1種あたりの%からレア度全体の合計%は
// 算出できない（プール構成依存）ため、合計は未確認。下の重みは方向に
// 合わせた xcord 設計値であり、本家の合計%ではない。
export const LOOT_RARITY_V4410 = {
  /** 武器1種あたりの出現率（確定範囲・%）。合計%は未確認。 */
  confirmedPerWeaponPct: {
    rareChestRare: [2.2, 3.7],
    rareChestEpic: [2.6, 5.5],
    rareChestLegendary: [0.95, 2.2],
    normalChestLegendaryMax: 0.1,
  },
  totalsConfirmed: false,
} as const;

/**
 * 宝箱武器のレア度重み（設計値・合計100）。
 * 通常宝箱：Legendary 0.8%（Legendary武器10種で1種あたり約0.08%、
 * 本家の<0.1%に合わせた）。旧 35/30/20/15 から大幅に抑制。
 * レア宝箱：Rare 30 / Epic 50 / Legendary 20（旧 Epic50/Legendary50。
 * 本家の1種あたり範囲の中点から正規化した方向に合わせた設計値）。
 */
export const CHEST_WEAPON_RARITY_WEIGHTS_V4410 = {
  normal: { uncommon: 56, rare: 31, epic: 12.2, legendary: 0.8 },
  rare: { rare: 30, epic: 50, legendary: 20 },
} as const;

/**
 * 床ルートのレア度重み（設計値・合計100）。
 * 旧 Common50/Uncommon25/Rare15/Epic7/Legendary3 から高レア度を抑制し、
 * Legendaryは1%（1種あたり約0.1%）にした。
 */
export const FLOOR_RARITY_WEIGHTS_V4410 = {
  common: 52,
  uncommon: 27,
  rare: 14,
  epic: 6,
  legendary: 1,
} as const;

// ---- C-61：ボス4体体制（Post Malone 追加。位置・体力・ドロップ未公表） ----

export interface BossV4410 {
  name: string;
  /** 拠点 POI 名。未公表は null（推測で配置しない）。 */
  poi: string | null;
  hp: number | null;
  drop: string | null;
}

export const BOSSES_V4410: BossV4410[] = [
  { name: "Wall Warden Peely", poi: "Peely's Point", hp: null, drop: null },
  { name: "Wall Warden Brite Bomber", poi: "Pitcher's Pit", hp: null, drop: null },
  { name: "Joey Caliente", poi: "Flaming Fields", hp: null, drop: null },
  // v44.10 で Barrier Bay のボスとして追加。正確な出現位置・体力・
  // ドロップ内容は未公表（未確認）のため poi は null のまま。
  { name: "Post Malone", poi: null, hp: null, drop: null },
];

// ---- C-62：Infinite Royale 再調整（数値確定分） ----

export const INFINITE_ROYALE_V4410 = {
  /** Invasion 発生時に試合中の全プレイヤーが全回復する。 */
  invasionFullHeal: true,
  /** シールドブーストが出る Run Level（毎レベル→この5段階のみ）。 */
  shieldBoostLevels: [1, 3, 5, 7, 9] as const,
  /** 追加シールド上限（+50 → +25）。 */
  shieldCapBonus: 25,
  /** Infinite Anchor Gizmo がチェストからも出る。 */
  anchorGizmoFromChest: true,
  /** Infinite Showdown で同じ試合に降下する Infinite の最大人数。 */
  showdownMaxInfinite: 30,
} as const;

/** その Run Level でシールドブーストが出るか（C-62）。 */
export function shieldBoostAtRunLevel(level: number): boolean {
  return (INFINITE_ROYALE_V4410.shieldBoostLevels as readonly number[]).includes(level);
}

// ---- D-66：新 Sprite 4種（効果の方向のみ確定、数値・レアリティ未確認） ----

export interface SpriteV4410 {
  name: string;
  /** 効果（確定分のみ、定性記述）。 */
  effect: string;
  /** レアリティは二次報道値で Epic 公式未確認のため null。 */
  rarity: null;
  /** 効果数値（秒数・短縮率等）は未公表のため null。 */
  values: null;
  /** Infinite バリアント同時追加。 */
  hasInfiniteVariant: true;
}

export const SPRITES_V4410: SpriteV4410[] = [
  { name: "Pepp", effect: "スプリントで数秒 Spicy 速度ブースト（レベルでクールダウン短縮）", rarity: null, values: null, hasInfiniteVariant: true },
  { name: "Chiri", effect: "自分と味方の蘇生高速化", rarity: null, values: null, hasInfiniteVariant: true },
  { name: "Snowbud", effect: "足に氷でスライド高速化", rarity: null, values: null, hasInfiniteVariant: true },
  { name: "Glitch", effect: "レベルアップ毎に所持アイテム1つをランダム強化", rarity: null, values: null, hasInfiniteVariant: true },
];

/** Frozen バリアント開始日（2026-12-24 JST）。 */
export const FROZEN_SPRITE_START_JST = "2026-12-24";

/** Frozen バリアントが有効な日付か（JST 2026-12-24 以降）。 */
export function isFrozenSpriteAvailable(now: Date): boolean {
  const jst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  const ymd = jst.toISOString().slice(0, 10);
  return ymd >= FROZEN_SPRITE_START_JST;
}

// ---- D-67：Throwable Presents（試合内ルート復帰） ----

/**
 * 投げられる Holiday Presents。中身・出現率の詳細は未確認のため、
 * xcord では着弾時に通常ルート抽選（makeLootForSpot）を3点出す
 * 設計値で実装する（fortniteEngine の applySplashHeal）。
 */
export const THROWABLE_PRESENT = {
  healKind: "present" as const,
  /** 着弾時に出すルート点数（設計値・未確認）。 */
  lootCount: 3,
  /** 中身・出現率は公式未確認。 */
  contentsConfirmed: false,
} as const;
