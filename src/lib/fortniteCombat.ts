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
    headshotMult: 1.5,
    fireRate: 5.5,
    magSize: 30,
    reloadTime: 2.75,
    range: 50,
    spread: 0.02,
    falloff: { points: [[50, 1], [75, 0.8], [95, 0.66]] },
    auto: true,
    ammoType: "medium",
    pellets: 1,
    bulletSpeed: 900,
  },
  {
    id: "ar-uncommon",
    name: "アサルトライフル",
    kind: "ar",
    rarity: "uncommon",
    damage: 31,
    headshotMult: 1.5,
    fireRate: 5.5,
    magSize: 30,
    reloadTime: 2.63,
    range: 50,
    spread: 0.019,
    falloff: { points: [[50, 1], [75, 0.8], [95, 0.66]] },
    auto: true,
    ammoType: "medium",
    pellets: 1,
    bulletSpeed: 920,
  },
  {
    id: "ar-rare",
    name: "アサルトライフル",
    kind: "ar",
    rarity: "rare",
    damage: 33,
    headshotMult: 1.5,
    fireRate: 5.5,
    magSize: 30,
    reloadTime: 2.5,
    range: 50,
    spread: 0.018,
    falloff: { points: [[50, 1], [75, 0.8], [95, 0.66]] },
    auto: true,
    ammoType: "medium",
    pellets: 1,
    bulletSpeed: 950,
  },
  {
    id: "ar-epic",
    name: "アサルトライフル",
    kind: "ar",
    rarity: "epic",
    damage: 35,
    headshotMult: 1.5,
    fireRate: 5.5,
    magSize: 30,
    reloadTime: 2.38,
    range: 50,
    spread: 0.016,
    falloff: { points: [[50, 1], [75, 0.8], [95, 0.66]] },
    auto: true,
    ammoType: "medium",
    pellets: 1,
    bulletSpeed: 980,
  },
  {
    id: "ar-legendary",
    name: "アサルトライフル",
    kind: "ar",
    rarity: "legendary",
    damage: 36,
    headshotMult: 1.5,
    fireRate: 5.5,
    magSize: 30,
    reloadTime: 2.25,
    range: 50,
    spread: 0.015,
    falloff: { points: [[50, 1], [75, 0.8], [95, 0.66]] },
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
    damage: 9, // 合計 90（9 × 10ペレット）。最低3ペレット分（27）はエンジン側で保証
    headshotMult: 1.5,
    fireRate: 0.7,
    magSize: 5,
    reloadTime: 5.08, // 全弾リロード時の合計（表示用）。実際は1発ずつ reloadPerShell
    reloadPerShell: 1.016, // 1発あたり約1.016秒 ×5発 = 約5.08秒（本家コモン）
    range: 7,
    spread: 0.09,
    falloff: { points: [[7, 1], [10, 0.78], [15, 0.49], [31, 0]] },
    structureDamage: 4.3, // 対建築 43（4.3 × 10ペレット）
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
    damage: 10, // 合計 100（10 × 10ペレット）
    headshotMult: 1.5,
    fireRate: 0.7,
    magSize: 5,
    reloadTime: 4.8, // 全弾リロード時の合計（表示用）。実際は1発ずつ reloadPerShell
    reloadPerShell: 0.96, // 1発あたり0.96秒 ×5発 = 4.8秒
    range: 7,
    spread: 0.085,
    falloff: { points: [[7, 1], [10, 0.78], [15, 0.49], [31, 0]] },
    structureDamage: 4.3,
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
    fireRate: 0.33,
    magSize: 1,
    reloadTime: 3.0,
    range: 200,
    spread: 0.001,
    auto: false,
    ammoType: "heavy",
    pellets: 1,
    bulletSpeed: 450, // プロジェクタイル化：弾速450m/s（Fortnite Wiki「Bolt-Action Sniper Rifle」）
    gravityScale: 0.12, // 重力スケール0.12（同出典）。遠距離では弾が落ちる
  },
  {
    id: "sniper-legendary",
    name: "ボルトアクションスナイパー",
    kind: "sniper",
    rarity: "legendary",
    damage: 116,
    headshotMult: 2.5,
    fireRate: 0.33,
    magSize: 1,
    reloadTime: 2.8,
    range: 250,
    spread: 0.001,
    auto: false,
    ammoType: "heavy",
    pellets: 1,
    bulletSpeed: 450,
    gravityScale: 0.12,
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

/** ブルーム：移動中の拡散倍率（本家「移動すると拡散が広がる」。設計値）。 */
export const BLOOM_MOVE_MULT = 1.35;
/** ブルーム：空中（ジャンプ・落下中）の拡散倍率（設計値）。 */
export const BLOOM_AIR_MULT = 1.5;
/** ブルーム：連射による拡散の最大増加分（bloom 1.0 で ×(1+1.5)=×2.5）。 */
export const BLOOM_MAX_EXTRA = 1.5;
/** ブルーム：1発ごとの蓄積（約7発で最大）。 */
export const BLOOM_PER_SHOT = 0.15;
/** ブルーム：撃たないときの減衰（/秒。約1.25秒で全快）。 */
export const BLOOM_DECAY_PER_SEC = 0.8;
/** ファーストショット精度：ARは最終発射からこの秒数経過後の初弾が拡散ゼロ。 */
export const FIRST_SHOT_ACCURACY_DELAY = 0.8;

/**
 * 姿勢・移動・連射による実効拡散（ラジアン）。
 * 照準中 ×0.6、しゃがみ／スライド中 ×0.85（両方なら掛け合わせ）。
 * 移動中 ×1.35、空中 ×1.5、連射ブルーム ×(1 + bloom×1.5)。
 * ARのファーストショット精度：最終発射から0.8秒以上経過後の初弾は拡散ゼロ。
 * エンジンの発射経路（tryFire → firePellet）が使う。
 */
export function effectiveSpread(
  def: WeaponDef,
  opts: {
    aiming?: boolean;
    crouching?: boolean;
    moving?: boolean;
    airborne?: boolean;
    /** 連射ブルーム 0..1（エンジンが発射ごとに蓄積・非発射時に減衰）。 */
    bloom?: number;
    /** ファーストショット精度の対象弾か（ARのみ有効）。 */
    firstShotAccurate?: boolean;
  },
): number {
  if (opts.firstShotAccurate && def.kind === "ar") return 0;
  let s = def.spread;
  if (opts.aiming) s *= 0.6;
  if (opts.crouching) s *= 0.85;
  if (opts.moving) s *= BLOOM_MOVE_MULT;
  if (opts.airborne) s *= BLOOM_AIR_MULT;
  const bloom = Math.max(0, Math.min(1, opts.bloom ?? 0));
  s *= 1 + bloom * BLOOM_MAX_EXTRA;
  return s;
}

export function damageAtDistance(def: WeaponDef, dist: number): number {
  const d = Math.max(0, dist);
  // スナイパーは減衰なし。
  if (def.kind === "sniper") return def.damage;
  // 減衰テーブル指定の武器（AR・ポンプ）は折れ線で補間する。
  // 最終点を超えたら最終倍率で固定（ポンプは31mで0）。
  if (def.falloff) {
    const pts = def.falloff.points;
    if (d <= pts[0][0]) return def.damage;
    for (let i = 1; i < pts.length; i++) {
      if (d <= pts[i][0]) {
        const [d0, m0] = pts[i - 1];
        const [d1, m1] = pts[i];
        const t = (d - d0) / (d1 - d0);
        return def.damage * (m0 + (m1 - m0) * t);
      }
    }
    return def.damage * pts[pts.length - 1][1];
  }
  if (d <= def.range) return def.damage;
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
    useTime: 3.5, // 1102項目6：4→3.5秒（出典により3.5秒／4秒が混在するが親指示で3.5秒に）
    target: "hp",
    maxStack: 15,
  },
  {
    id: "medkit",
    name: "メディキット",
    amount: 100, // 体力全快（上限 100 でクランプされる）
    useTime: 9, // 1102項目6：10→9秒（現行「1秒遅延＋9秒」との記述に合わせる）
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

export function getHealDef(kind: HealKind): HealDef {
  const def = HEALS.find((h) => h.id === kind);
  if (!def) throw new Error(`Unknown heal: ${kind}`);
  return def;
}

export function startHeal(f: FighterState, kind: HealKind): boolean {
  if (!f.alive) return false;
  // 回復は接地必須（1102 #4・本家仕様：ジャンプ中・落下中・
  // グライダー降下中は開始不可。grounded=false がその全てを表す）。
  if (!f.grounded) return false;
  // 使用中は別の回復を始められない。
  if (f.healingLeft > 0 || f.healingKind !== null) return false;
  const def = getHealDef(kind);
  const count = f.heals[kind] ?? 0;
  if (count <= 0) return false;
  // 体力／シールドの上限チェック。
  if (def.target === "hp" && f.hp >= MAX_HP) return false;
  if (def.target === "shield" && f.shield >= MAX_SHIELD) return false;
  // ミニシールドは本家仕様でシールド 50 未満でのみ使用可。
  if (kind === "minis" && f.shield >= 50) return false;
  // 包帯は本家仕様で体力 75 までしか回復できない（75以上では使えない）。
  if (kind === "bandage" && f.hp >= 75) return false;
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
    // 包帯は体力 75 が上限（75を超えて回復しない）。
    const cap = f.healingKind === "bandage" ? 75 : MAX_HP;
    f.hp = Math.min(cap, f.hp + def.amount);
  } else {
    f.shield = Math.min(MAX_SHIELD, f.shield + def.amount);
  }
  f.healingLeft = 0;
  f.healingKind = null;
}
