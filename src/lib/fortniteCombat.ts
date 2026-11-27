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
  SoundName,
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
    pellets: 10,
    bulletSpeed: 500,
  },
  {
    id: "shotgun-uncommon",
    name: "ポンプショットガン",
    kind: "shotgun",
    rarity: "uncommon",
    damage: 9.5, // 合計 95（9.5 × 10ペレット）
    headshotMult: 1.5,
    fireRate: 0.7,
    magSize: 5,
    reloadTime: 4.84, // 全弾リロード時の合計（表示用）。実際は1発ずつ reloadPerShell
    reloadPerShell: 0.968, // 1発あたり0.968秒 ×5発 = 4.84秒（本家アンコモン）
    range: 7,
    spread: 0.088,
    falloff: { points: [[7, 1], [10, 0.78], [15, 0.49], [31, 0]] },
    structureDamage: 4.5, // 対建築 45（4.5 × 10ペレット。1102 #2：本家OG アンコモン45）
    auto: false,
    ammoType: "shells",
    pellets: 10,
    bulletSpeed: 510,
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
    reloadTime: 4.62, // 全弾リロード時の合計（表示用）。実際は1発ずつ reloadPerShell
    reloadPerShell: 0.924, // 1発あたり0.924秒 ×5発 = 4.62秒（本家レア）
    range: 7,
    spread: 0.085,
    falloff: { points: [[7, 1], [10, 0.78], [15, 0.49], [31, 0]] },
    structureDamage: 4.8, // 対建築 48（4.8 × 10ペレット。1102 #2：本家OG レア48）
    auto: false,
    ammoType: "shells",
    pellets: 10,
    bulletSpeed: 520,
  },
  {
    id: "shotgun-epic",
    name: "ポンプショットガン",
    kind: "shotgun",
    rarity: "epic",
    damage: 10.5, // 合計 105（10.5 × 10ペレット）
    headshotMult: 1.5,
    fireRate: 0.7,
    magSize: 5,
    reloadTime: 4.4, // 全弾リロード時の合計（表示用）。実際は1発ずつ reloadPerShell
    reloadPerShell: 0.88, // 1発あたり0.88秒 ×5発 = 4.4秒（本家エピック）
    range: 7,
    spread: 0.082,
    falloff: { points: [[7, 1], [10, 0.78], [15, 0.49], [31, 0]] },
    structureDamage: 5.0, // 対建築 50（5.0 × 10ペレット。1102 #2：本家OG エピック50）
    auto: false,
    ammoType: "shells",
    pellets: 10,
    bulletSpeed: 540,
  },
  {
    id: "shotgun-legendary",
    name: "ポンプショットガン",
    kind: "shotgun",
    rarity: "legendary",
    damage: 11, // 合計 110（11 × 10ペレット）
    headshotMult: 1.5,
    fireRate: 0.7,
    magSize: 5,
    reloadTime: 4.18, // 全弾リロード時の合計（表示用）。実際は1発ずつ reloadPerShell
    reloadPerShell: 0.836, // 1発あたり0.836秒 ×5発 = 4.18秒（本家レジェンド）
    range: 7,
    spread: 0.08,
    falloff: { points: [[7, 1], [10, 0.78], [15, 0.49], [31, 0]] },
    structureDamage: 5.3, // 対建築 53（5.3 × 10ペレット。1102 #2：本家OG レジェンド53）
    auto: false,
    ammoType: "shells",
    pellets: 10,
    bulletSpeed: 550,
  },
  // ---- SMG（light弾。1102 #1：本家は Light Bullets。
  // 数値は Chapter 1 タクティカルSMG（Fortnite Wiki「Tactical Submachine Gun」）：
  // ダメージ18/19/20/21・装弾数25・連射9.0・リロード2.21/2.1/2.0/1.89。
  // 旧値は通常SMG寄り（19/20/21/22・30/32・10/10.5）だったため全て修正。
  // headshotMult は据え置き（2.0）：Wiki Ch1表は1.75x、OG現行表は2xで
  // 時代により異なり、調査ファイルの付記も言及していないため別途判断とする。 ----
  {
    id: "smg-uncommon",
    name: "タクティカルSMG",
    kind: "smg",
    rarity: "uncommon",
    damage: 18,
    headshotMult: 2.0,
    fireRate: 9,
    magSize: 25,
    reloadTime: 2.21,
    range: 35,
    spread: 0.035,
    falloff: { points: [[20, 1], [40, 0.45]] },
    auto: true,
    ammoType: "light",
    pellets: 1,
    bulletSpeed: 800,
  },
  {
    id: "smg-rare",
    name: "タクティカルSMG",
    kind: "smg",
    rarity: "rare",
    damage: 19,
    headshotMult: 2.0,
    fireRate: 9,
    magSize: 25,
    reloadTime: 2.1,
    range: 35,
    spread: 0.032,
    falloff: { points: [[20, 1], [40, 0.45]] },
    auto: true,
    ammoType: "light",
    pellets: 1,
    bulletSpeed: 825,
  },
  {
    id: "smg-epic",
    name: "タクティカルSMG",
    kind: "smg",
    rarity: "epic",
    damage: 20,
    headshotMult: 2.0,
    fireRate: 9,
    magSize: 25,
    reloadTime: 2.0,
    range: 40,
    spread: 0.03,
    falloff: { points: [[20, 1], [40, 0.45]] },
    auto: true,
    ammoType: "light",
    pellets: 1,
    bulletSpeed: 850,
  },
  {
    id: "smg-legendary",
    name: "タクティカルSMG",
    kind: "smg",
    rarity: "legendary",
    damage: 21,
    headshotMult: 2.0,
    fireRate: 9,
    magSize: 25,
    reloadTime: 1.89,
    range: 40,
    spread: 0.028,
    falloff: { points: [[20, 1], [40, 0.45]] },
    auto: true,
    ammoType: "light",
    pellets: 1,
    bulletSpeed: 875,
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
    spread: 0.06, // 設計値：腰だめでは極めて不正確（本家仕様）。ADS中はエンジン側で拡散0にする
    auto: false,
    ammoType: "heavy",
    pellets: 1,
    bulletSpeed: 450, // プロジェクタイル化：弾速450m/s（Fortnite Wiki「Bolt-Action Sniper Rifle」）
    scoped: true, // 0702 #5/#6：スコープ付き（ADS でスコープズーム＋スコープ感度）
    gravityScale: 0.12, // 重力スケール0.12（同出典）。遠距離では弾が落ちる
  },
  {
    id: "sniper-epic",
    name: "ボルトアクションスナイパー",
    kind: "sniper",
    rarity: "epic",
    damage: 110,
    headshotMult: 2.5,
    fireRate: 0.33,
    magSize: 1,
    reloadTime: 2.9,
    range: 220,
    spread: 0.06, // 設計値：腰だめでは極めて不正確（本家仕様）。ADS中はエンジン側で拡散0にする
    auto: false,
    ammoType: "heavy",
    pellets: 1,
    bulletSpeed: 450,
    scoped: true, // 0702 #5/#6：スコープ付き（ADS でスコープズーム＋スコープ感度）
    gravityScale: 0.12,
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
    spread: 0.06, // 設計値：腰だめでは極めて不正確（本家仕様）。ADS中はエンジン側で拡散0にする
    auto: false,
    ammoType: "heavy",
    pellets: 1,
    bulletSpeed: 450,
    scoped: true, // 0702 #5/#6：スコープ付き（ADS でスコープズーム＋スコープ感度）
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
  {
    id: "pistol-uncommon",
    name: "ピストル",
    kind: "pistol",
    rarity: "uncommon",
    damage: 25,
    headshotMult: 2.0,
    fireRate: 6.75,
    magSize: 15,
    reloadTime: 1.25,
    range: 40,
    spread: 0.014,
    auto: false,
    ammoType: "light",
    pellets: 1,
    bulletSpeed: 720,
  },
  {
    id: "pistol-rare",
    name: "ピストル",
    kind: "pistol",
    rarity: "rare",
    damage: 26,
    headshotMult: 2.0,
    fireRate: 6.75,
    magSize: 15,
    reloadTime: 1.2,
    range: 40,
    spread: 0.013,
    auto: false,
    ammoType: "light",
    pellets: 1,
    bulletSpeed: 740,
  },
  {
    id: "pistol-epic",
    name: "ピストル",
    kind: "pistol",
    rarity: "epic",
    damage: 27,
    headshotMult: 2.0,
    fireRate: 6.75,
    magSize: 15,
    reloadTime: 1.15,
    range: 40,
    spread: 0.012,
    auto: false,
    ammoType: "light",
    pellets: 1,
    bulletSpeed: 760,
  },
  {
    id: "pistol-legendary",
    name: "ピストル",
    kind: "pistol",
    rarity: "legendary",
    damage: 28,
    headshotMult: 2.0,
    fireRate: 6.75,
    magSize: 16,
    reloadTime: 1.1,
    range: 40,
    spread: 0.011,
    auto: false,
    ammoType: "light",
    pellets: 1,
    bulletSpeed: 780,
  },
];

export function getWeapon(id: string): WeaponDef {
  const def = WEAPONS.find((w) => w.id === id);
  if (!def) throw new Error(`Unknown weapon: ${id}`);
  return def;
}

/**
 * カメラ FOV（0702 #5。FortniteGame.tsx の BASE_FOV・ADS_FOV と同じ値。
 * ここに集約し、スコープ武器の判定とセットで使う）。
 * - BASE_FOV 70：腰だめ（従来通り）。
 * - ADS_FOV 55：非スコープ武器の ADS（従来通り）。
 * - SCOPE_FOV 17.5：スコープ付き武器の ADS。Hunter・Reaper の 4x からの
 *   推定（腰だめ 70 / 4 = 17.5。ボルトアクション自体の倍率の直接記載は
 *   Wiki に見当たらないため確度は中）。腰だめ比 4倍・ADS 比 約3.14倍。
 *   旧値 20（3.5倍）から 2026-11-27 Team A（A-9）で変更。
 */
export const BASE_FOV = 70;
export const ADS_FOV = 55;
export const SCOPE_FOV = 17.5;

/** スコープ付き武器か（0702 #5/#6）。`scoped` フラグが主で、kind sniper が予備判定。 */
export function isScopedWeapon(def: WeaponDef | null | undefined): boolean {
  if (def == null) return false;
  return def.scoped === true || def.kind === "sniper";
}

/** 照準中の目標 FOV。スコープ武器の ADS だけ SCOPE_FOV、それ以外は従来通り。 */
export function fovForWeapon(def: WeaponDef | null | undefined, aiming: boolean): number {
  if (!aiming) return BASE_FOV;
  return isScopedWeapon(def) ? SCOPE_FOV : ADS_FOV;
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
/** ファーストショット精度：AR・ピストルは最終発射からこの秒数経過後の初弾が拡散ゼロ。 */
export const FIRST_SHOT_ACCURACY_DELAY = 0.8;

/**
 * 姿勢・移動・連射による実効拡散（ラジアン）。
 * 照準中 ×0.6、しゃがみ／スライド中 ×0.85（両方なら掛け合わせ）。
 * 移動中 ×1.35、空中 ×1.5、連射ブルーム ×(1 + bloom×1.5)。
 * AR・ピストルのファーストショット精度：最終発射から0.8秒以上経過後の初弾は拡散ゼロ。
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
    /** ファーストショット精度の対象弾か（AR・ピストルのみ有効）。 */
    firstShotAccurate?: boolean;
  },
): number {
  if (opts.firstShotAccurate && (def.kind === "ar" || def.kind === "pistol")) return 0;
  let s = def.spread;
  if (opts.aiming) s *= 0.6;
  if (opts.crouching) s *= 0.85;
  if (opts.moving) s *= BLOOM_MOVE_MULT;
  if (opts.airborne) s *= BLOOM_AIR_MULT;
  const bloom = Math.max(0, Math.min(1, opts.bloom ?? 0));
  s *= 1 + bloom * BLOOM_MAX_EXTRA;
  return s;
}

/**
 * 実効拡散（ラジアン）→ クロスヘアの線の間隔（px。2026-11-26 Team C #6）。
 * gap = clamp(3 + spread * 600, 3, 48)。線の長さは 6px 固定（UI 側）。
 * 例：AR 静止 0.02 → 15px、しゃがみ 0.017 → 13.2px、移動 0.027 → 19.2px、
 * 連射ブルーム最大 0.05 → 33px、ポンプ 0.09 → 48px（上限）。
 */
export function crosshairGapPx(spread: number): number {
  const s = Number.isFinite(spread) ? Math.max(0, spread) : 0;
  return Math.max(3, Math.min(48, 3 + s * 600));
}

/**
 * yaw → コンパスの方角（度。2026-11-26 Team C #7）。
 * 北（-Z）が 0°、東（+X）が 90°、南（+Z）が 180°、西（-X）が 270°。
 * エンジンと同じ定義（forward = (-sin yaw, -cos yaw)）。
 */
export function compassHeadingDeg(yaw: number): number {
  const deg = (-yaw * 180) / Math.PI;
  return ((deg % 360) + 360) % 360;
}

/** 方角度 → 8方位ラベル（N / NE / E / SE / S / SW / W / NW）。 */
export function compassLabel(headingDeg: number): string {
  const labels = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  const idx =
    Math.round((((headingDeg % 360) + 360) % 360) / 45) % 8;
  return labels[idx];
}

/**
 * 銃声ブリップの大きさ（px。2026-11-26 Team C #7）。
 * 10m で 12px、100m で 4px、その間は線形、範囲外はクランプ。
 */
export function shotBlipSizePx(dist: number): number {
  const d = Number.isFinite(dist) ? Math.max(0, dist) : 0;
  if (d <= 10) return 12;
  if (d >= 100) return 4;
  return 12 - ((d - 10) * 8) / 90;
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
    useTime: 10, // 1102項目6の訂正（2026-11-27 Team C・C-1）：Wiki「Med Kit」の
    // Time of Use は「1秒遅延＋9秒（回復）」＝合計10秒。旧コメントの
    // 「10→9秒」は「1秒遅延＋9秒」を9秒と読んだ誤り。合計10秒に戻す。
    target: "hp",
    maxStack: 3,
  },
  {
    id: "shield",
    name: "シールドポーション",
    amount: 50,
    useTime: 5,
    target: "shield",
    maxStack: 3,
  },
  {
    id: "minis",
    name: "ミニシールド",
    amount: 25,
    useTime: 2,
    target: "shield",
    maxStack: 6,
  },
];

export function getHealDef(kind: HealKind): HealDef {
  const def = HEALS.find((h) => h.id === kind);
  if (!def) throw new Error(`Unknown heal: ${kind}`);
  return def;
}

/**
 * 回復アイテムの使用音（1502 #6・本家 V.1.10「New sounds for Medkit,
 * Shield Potion, and Slurp Juice consumables」）。
 * 包帯・メドキットは巻く音、シールドポーション・ミニシールドは飲む音。
 * 純粋関数（stepHeal の開始音・繰り返し音の両方で使う）。
 */
export function healUseSoundForKind(kind: HealKind): SoundName {
  switch (kind) {
    case "bandage":
    case "medkit":
      return "heal-bandage";
    case "shield":
    case "minis":
      return "heal-drink";
  }
}

export function startHeal(f: FighterState, kind: HealKind): boolean {
  if (!f.alive) return false;
  // ダウン中は回復できない（DBNO・2026-11-26 A班。蘇生される側）。
  if (f.downed) return false;
  // 回復は接地必須（1102 #4・本家仕様：ジャンプ中・落下中・
  // グライダー降下中は開始不可。grounded=false がその全てを表す）。
  if (!f.grounded) return false;
  // スライド中は回復できない（0702 #2・本家仕様：Fortnite Wiki「Movement」
  // Sliding 節。タイマーは即中断される。Rift-To-Go は xcord に無いため例外なし）。
  if (f.sliding) return false;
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
  // スライドが始まったら回復は中断する（0702 #2・本家仕様：同上。
  // ロール着地でもスライドが立つため、updateHeal 側でも毎ティック見る。
  // 消費した分は戻さない）。
  if (f.sliding) {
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
