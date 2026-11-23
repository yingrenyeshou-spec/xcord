// フォートナイト（3Dバトルロイヤル）の戦闘ロジック：武器・ダメージ・回復。
// three には依存しない純粋ロジックのみ。型とシグネチャは fortniteTypes.ts の契約通り。
// 武器の数値は本家（チャプター1頃のアサルトライフル／ポンプショットガン／
// タクティカルSMG／ボルトアクションスナイパー／ピストル）に近いもの。
// damage はショットガンでは「1ペレットあたり」の値（契約の注記通り）。
// 例：ポンプ（コモン）は合計 90 = 11.25 × 8ペレット。

import type {
  AmmoType,
  FighterState,
  HealDef,
  HealKind,
  WeaponDef,
  WeaponInst,
} from "./fortniteTypes";

export const WEAPONS: WeaponDef[] = [
  // ---- アサルトライフル（medium弾） ----
  {
    id: "ar-common",
    name: "アサルトライフル",
    kind: "ar",
    rarity: "common",
    damage: 30,
    headshotMult: 2.0,
    fireRate: 5.5,
    magSize: 30,
    reloadTime: 2.2,
    range: 60,
    spread: 0.02,
    auto: true,
    ammoType: "medium",
    pellets: 1,
    bulletSpeed: 900,
  },
  {
    id: "ar-rare",
    name: "アサルトライフル",
    kind: "ar",
    rarity: "rare",
    damage: 32,
    headshotMult: 2.0,
    fireRate: 5.5,
    magSize: 30,
    reloadTime: 2.1,
    range: 65,
    spread: 0.018,
    auto: true,
    ammoType: "medium",
    pellets: 1,
    bulletSpeed: 950,
  },
  {
    id: "ar-legendary",
    name: "アサルトライフル",
    kind: "ar",
    rarity: "legendary",
    damage: 33,
    headshotMult: 2.0,
    fireRate: 5.5,
    magSize: 30,
    reloadTime: 2.0,
    range: 70,
    spread: 0.015,
    auto: true,
    ammoType: "medium",
    pellets: 1,
    bulletSpeed: 1000,
  },
  // ---- ショットガン（shells弾。damage は1ペレットあたり） ----
  {
    id: "shotgun-common",
    name: "ポンプショットガン",
    kind: "shotgun",
    rarity: "common",
    damage: 11.25, // 合計 90（11.25 × 8ペレット）
    headshotMult: 1.5,
    fireRate: 1 / 0.9,
    magSize: 5,
    reloadTime: 2.5,
    range: 15,
    spread: 0.09,
    auto: false,
    ammoType: "shells",
    pellets: 8,
    bulletSpeed: 500,
  },
  {
    id: "shotgun-rare",
    name: "ポンプショットガン",
    kind: "shotgun",
    rarity: "rare",
    damage: 12.5, // 合計 100（12.5 × 8ペレット）
    headshotMult: 1.5,
    fireRate: 1 / 0.9,
    magSize: 5,
    reloadTime: 2.3,
    range: 15,
    spread: 0.085,
    auto: false,
    ammoType: "shells",
    pellets: 8,
    bulletSpeed: 520,
  },
  // ---- SMG（medium弾） ----
  {
    id: "smg-uncommon",
    name: "タクティカルSMG",
    kind: "smg",
    rarity: "uncommon",
    damage: 19,
    headshotMult: 2.0,
    fireRate: 10,
    magSize: 30,
    reloadTime: 2.0,
    range: 35,
    spread: 0.035,
    auto: true,
    ammoType: "medium",
    pellets: 1,
    bulletSpeed: 800,
  },
  {
    id: "smg-epic",
    name: "タクティカルSMG",
    kind: "smg",
    rarity: "epic",
    damage: 21,
    headshotMult: 2.0,
    fireRate: 10.5,
    magSize: 32,
    reloadTime: 1.9,
    range: 40,
    spread: 0.03,
    auto: true,
    ammoType: "medium",
    pellets: 1,
    bulletSpeed: 850,
  },
  // ---- スナイパー（heavy弾。距離減衰なし） ----
  {
    id: "sniper-rare",
    name: "ボルトアクションスナイパー",
    kind: "sniper",
    rarity: "rare",
    damage: 105,
    headshotMult: 2.5,
    fireRate: 1 / 1.5,
    magSize: 1,
    reloadTime: 3.0,
    range: 200,
    spread: 0.001,
    auto: false,
    ammoType: "heavy",
    pellets: 1,
    bulletSpeed: 2000,
  },
  {
    id: "sniper-legendary",
    name: "ボルトアクションスナイパー",
    kind: "sniper",
    rarity: "legendary",
    damage: 116,
    headshotMult: 2.5,
    fireRate: 1 / 1.5,
    magSize: 1,
    reloadTime: 2.8,
    range: 250,
    spread: 0.001,
    auto: false,
    ammoType: "heavy",
    pellets: 1,
    bulletSpeed: 2200,
  },
  // ---- ピストル（light弾） ----
  {
    id: "pistol-common",
    name: "ピストル",
    kind: "pistol",
    rarity: "common",
    damage: 24,
    headshotMult: 2.0,
    fireRate: 6.75,
    magSize: 15,
    reloadTime: 1.3,
    range: 40,
    spread: 0.015,
    auto: false,
    ammoType: "light",
    pellets: 1,
    bulletSpeed: 700,
  },
];

export function getWeapon(id: string): WeaponDef {
  const def = WEAPONS.find((w) => w.id === id);
  if (!def) throw new Error(`Unknown weapon: ${id}`);
  return def;
}

export function createWeaponInstance(defId: string): WeaponInst {
  const def = getWeapon(defId);
  return {
    defId: def.id,
    ammoInMag: def.magSize,
    // 初弾がすぐ撃てるよう、十分に過去の時刻にしておく。
    lastShotAt: -1e9,
    reloadingUntil: 0,
  };
}

/** 減衰が 50% まで落ちる距離 = range の何倍か。 */
export const DAMAGE_FALLOFF_END_MULT = 2;
/** 減衰の下限（最大で 50% まで落ちる）。 */
export const DAMAGE_FALLOFF_MIN = 0.5;

export function damageAtDistance(def: WeaponDef, dist: number): number {
  const d = Math.max(0, dist);
  // スナイパーは減衰なし。
  if (def.kind === "sniper" || d <= def.range) return def.damage;
  const falloffEnd = def.range * DAMAGE_FALLOFF_END_MULT;
  if (d >= falloffEnd) return def.damage * DAMAGE_FALLOFF_MIN;
  const t = (d - def.range) / (falloffEnd - def.range); // 0..1
  const mult = 1 - (1 - DAMAGE_FALLOFF_MIN) * t; // 1 → 0.5 へ線形減衰
  return def.damage * mult;
}

export const MAX_HP = 100;
export const MAX_SHIELD = 100;

export function applyHit(
  target: FighterState,
  rawDamage: number,
  isHeadshot: boolean,
  headshotMult: number,
): number {
  if (!target.alive || rawDamage <= 0) return 0;
  const dmg = rawDamage * (isHeadshot ? headshotMult : 1);
  const shieldTaken = Math.min(target.shield, dmg);
  target.shield -= shieldTaken;
  const hpDamage = dmg - shieldTaken;
  const hpTaken = Math.min(target.hp, hpDamage);
  target.hp -= hpTaken;
  if (target.hp <= 0) {
    target.hp = 0;
    target.alive = false;
  }
  return shieldTaken + hpTaken;
}

export const HEALS: HealDef[] = [
  {
    id: "bandage",
    name: "包帯",
    amount: 15,
    useTime: 4,
    target: "hp",
    maxStack: 15,
  },
  {
    id: "medkit",
    name: "メディキット",
    amount: 100, // 体力全快（上限 100 でクランプされる）
    useTime: 10,
    target: "hp",
    maxStack: 3,
  },
  {
    id: "shield",
    name: "シールドポーション",
    amount: 50,
    useTime: 5,
    target: "shield",
    maxStack: 2,
  },
  {
    id: "minis",
    name: "ミニシールド",
    amount: 25,
    useTime: 2,
    target: "shield",
    maxStack: 10,
  },
];

function getHealDef(kind: HealKind): HealDef {
  const def = HEALS.find((h) => h.id === kind);
  if (!def) throw new Error(`Unknown heal: ${kind}`);
  return def;
}

export function startHeal(f: FighterState, kind: HealKind): boolean {
  if (!f.alive) return false;
  // 使用中は別の回復を始められない。
  if (f.healingLeft > 0 || f.healingKind !== null) return false;
  const def = getHealDef(kind);
  const count = f.heals[kind] ?? 0;
  if (count <= 0) return false;
  // 体力／シールドの上限チェック。
  if (def.target === "hp" && f.hp >= MAX_HP) return false;
  if (def.target === "shield" && f.shield >= MAX_SHIELD) return false;
  // ミニシールドは本家仕様でシールド 50 未満でのみ使用可
  // （体力 75 未満の制限はフェーズ2へ回す）。
  if (kind === "minis" && f.shield >= 50) return false;
  f.heals[kind] = count - 1;
  f.healingKind = kind;
  f.healingLeft = def.useTime;
  return true;
}

export function updateHeal(f: FighterState, dt: number): void {
  if (f.healingLeft <= 0 || f.healingKind === null) return;
  // 途中で倒れたら回復はキャンセル（消費した分は戻さない）。
  if (!f.alive) {
    f.healingLeft = 0;
    f.healingKind = null;
    return;
  }
  f.healingLeft -= dt;
  if (f.healingLeft > 0) return;
  const def = getHealDef(f.healingKind);
  if (def.target === "hp") {
    f.hp = Math.min(MAX_HP, f.hp + def.amount);
  } else {
    f.shield = Math.min(MAX_SHIELD, f.shield + def.amount);
  }
  f.healingLeft = 0;
  f.healingKind = null;
}
