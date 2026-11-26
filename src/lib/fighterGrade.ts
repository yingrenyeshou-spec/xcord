// fighterGrade.ts — ファイター色味統一＋ステージ別ライティング（色味・CGラウンド 2026-11-25）。
// 測定：color-measure-2026-11-25.json / round-color-cg-measure-2026-11-25.md。
// 方針：フレーム画像そのものは書き換えない。描画時に ctx.filter で正規化する。
// 基準：キャラ平均輝度 111.66、彩度 0.37。補正は控えめにクランプし、キャラの個性
// （ジョーカーの黒、ピカチュウの黄色）を潰さない。
// ステージ別リフト：暗いステージほどキャラを少し明るく（本家もキャラの見え方は
// ステージによらず一定）。すま村は現在の時間帯の空輝度で計算する。

export type FighterGradeCharId =
  | "mario" | "donkeyKong" | "link" | "samus" | "yoshi" | "kirby" | "fox"
  | "pikachu" | "falcon" | "bowser" | "krool" | "marth" | "ganondorf"
  | "kazuya" | "sephiroth" | "chrom" | "littlemac" | "rob" | "joker" | "steve";

// キャラ別補正：brightness = clamp(111.66 / 平均輝度, 0.85, 1.20)、
// saturate = clamp(0.37 / 彩度, 0.7, 1.3)。色温度は極端な3キャラのみ hue-rotate。
export const FIGHTER_CHAR_GRADE: Record<FighterGradeCharId, { brightness: number; saturate: number; hueRotateDeg: number }> = {
  mario: { brightness: 0.85, saturate: 1.09, hueRotateDeg: 0 },
  donkeyKong: { brightness: 1.2, saturate: 0.7, hueRotateDeg: -8 },
  link: { brightness: 0.85, saturate: 1.12, hueRotateDeg: 0 },
  samus: { brightness: 1.08, saturate: 0.76, hueRotateDeg: 0 },
  yoshi: { brightness: 0.85, saturate: 0.8, hueRotateDeg: 0 },
  kirby: { brightness: 0.85, saturate: 0.95, hueRotateDeg: 0 },
  fox: { brightness: 1.02, saturate: 1.3, hueRotateDeg: 0 },
  pikachu: { brightness: 0.85, saturate: 0.93, hueRotateDeg: 0 },
  falcon: { brightness: 0.85, saturate: 1.03, hueRotateDeg: 0 },
  bowser: { brightness: 0.87, saturate: 0.86, hueRotateDeg: 0 },
  krool: { brightness: 1.14, saturate: 0.93, hueRotateDeg: 0 },
  marth: { brightness: 1.19, saturate: 1.03, hueRotateDeg: 0 },
  ganondorf: { brightness: 1.2, saturate: 0.97, hueRotateDeg: 0 },
  kazuya: { brightness: 0.85, saturate: 1.3, hueRotateDeg: 0 },
  sephiroth: { brightness: 1.04, saturate: 0.95, hueRotateDeg: 6 },
  chrom: { brightness: 0.85, saturate: 1.23, hueRotateDeg: 5 },
  littlemac: { brightness: 1.2, saturate: 0.84, hueRotateDeg: 0 },
  rob: { brightness: 0.96, saturate: 1.3, hueRotateDeg: 0 },
  joker: { brightness: 1.2, saturate: 0.97, hueRotateDeg: 0 },
  steve: { brightness: 0.9, saturate: 0.7, hueRotateDeg: 0 },
};

// ステージ空の平均輝度（コードのグラデーション・ストップから算出）。
export const FIGHTER_STAGE_SKY_LUM: Record<string, number> = {
  final: 17.3,
  stadium: 22.5,
  skyline: 33.4,
  forge: 38.5,
  harbor: 75.6,
  village: 148.8, // 夕方（既定）。時間帯別は FIGHTER_VILLAGE_SKY_LUM を参照。
  battlefield: 177.3,
  smallbattle: 177.3,
  steps: 177.7,
};

// すま村の時間帯別 空の平均輝度（本家の内部時計サイクル）。
export const FIGHTER_VILLAGE_SKY_LUM: Record<string, number> = {
  day: 193.8,
  dawn: 177.5,
  dusk: 148.8,
  night: 22.3,
};

// ステージ別キャラ・リフト：lift = clamp(1 + 0.25 * (1 - 空輝度/110), 1.0, 1.25)。
export function fighterStageLift(stageId: string, villageBand?: string | null): number {
  let sky = FIGHTER_STAGE_SKY_LUM[stageId];
  if (stageId === "village" && villageBand && FIGHTER_VILLAGE_SKY_LUM[villageBand] != null) {
    sky = FIGHTER_VILLAGE_SKY_LUM[villageBand];
  }
  if (sky == null) sky = 110;
  const lift = 1 + 0.25 * (1 - sky / 110);
  return Math.min(1.25, Math.max(1.0, lift));
}

// 空グラデーションの持ち上げ率：空平均輝度が 60 未満のステージのみ、最大 +15%。
export function fighterSkyLift(stageId: string, villageBand?: string | null): number {
  let sky = FIGHTER_STAGE_SKY_LUM[stageId];
  if (stageId === "village" && villageBand && FIGHTER_VILLAGE_SKY_LUM[villageBand] != null) {
    sky = FIGHTER_VILLAGE_SKY_LUM[villageBand];
  }
  if (sky == null || sky >= 60) return 1.0;
  return Math.min(1.15, 1 + (60 - sky) * 0.0035);
}

// 地面の影α：ステージの明るさに連動（明るい 0.38／中間 0.32／暗い 0.26）。
export function fighterGroundShadowAlpha(stageId: string, villageBand?: string | null): number {
  let sky = FIGHTER_STAGE_SKY_LUM[stageId];
  if (stageId === "village" && villageBand && FIGHTER_VILLAGE_SKY_LUM[villageBand] != null) {
    sky = FIGHTER_VILLAGE_SKY_LUM[villageBand];
  }
  if (sky == null) return 0.32;
  if (sky >= 110) return 0.38;
  if (sky >= 60) return 0.32;
  return 0.26;
}

// キャラ描画用の合成 filter 文字列。パレット（カラー選択の hue-rotate）は後置する。
export function fighterGradeFilter(
  charId: string,
  stageId: string,
  paletteFilter?: string,
  villageBand?: string | null,
): string {
  const g = FIGHTER_CHAR_GRADE[charId as FighterGradeCharId] ?? { brightness: 1, saturate: 1, hueRotateDeg: 0 };
  const lift = fighterStageLift(stageId, villageBand);
  const b = Math.round(g.brightness * lift * 1000) / 1000;
  const s = g.saturate;
  let f = `brightness(${b}) saturate(${s})`;
  if (g.hueRotateDeg !== 0) f += ` hue-rotate(${g.hueRotateDeg}deg)`;
  if (paletteFilter) f += ` ${paletteFilter}`;
  return f;
}
