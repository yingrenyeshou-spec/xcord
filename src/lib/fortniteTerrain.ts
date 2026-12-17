// フォートナイト（3Dバトルロイヤル）の地形生成。
// three に依存しない純粋ロジック＋データのみ。
// 座標系: X/Z が水平面、Y が上。マップは 2000x2000（中心 0,0、半辺 1000）。
// heightAt はハイトマップ（値ノイズ＋スムージング済みグリッド）の
// バイリニア補間で滑らかに返す。マップ端は低くして海／崖扱い。
import { mulberry32 } from "./fortniteTypes";
/**
 * ボス拠点・室内階段の配置（2026-12-07 Team B）。fortniteWorld.ts は
 * fortniteTypes しか import しないため循環 import は無い。宝箱スポット
 * の配置だけに使い、地形メッシュ・水・道路には触らない（A班の範囲）。
 */
import { BOSS_STRONGHOLDS, buildingInteriorLayout } from "./fortniteWorld";
import type {
  BiomeKind,
  BridgeDef,
  Building,
  BuildingKind,
  LandmarkDef,
  PoiDef,
  Prop,
  RiverDef,
  RoadDef,
  TreeKind,
  Vec3,
  World,
} from "./fortniteTypes";

const SIZE = 2000;
const HALF = 1000;

/** ハイトマップのグリッド解像度（129x129、間隔 15.625m）。 */
const GRID_N = 129;
const GRID_STEP = SIZE / (GRID_N - 1);

/** 値ノイズのオクターブ: [セルサイズ(m), 重み]。
 * 2026-12-07：60m の細かい起伏を足して、のっぺりした平地をなくす。 */
const OCTAVES: [number, number][] = [
  [500, 0.58],
  [250, 0.24],
  [125, 0.1],
  [60, 0.08],
];

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(t: number): number {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

/** 格子点 (ix, iz) の決定的な擬似乱数 0..1。 */
function hash2(ix: number, iz: number, seed: number): number {
  let h = Math.imul(ix | 0, 374761393) ^ Math.imul(iz | 0, 668265263) ^ Math.imul(seed | 0, 974634);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** 1オクターブ分の値ノイズ（スムーズステップ付きバイリニア補間）。 */
function valueNoise(x: number, z: number, cell: number, seed: number): number {
  const gx = x / cell;
  const gz = z / cell;
  const ix = Math.floor(gx);
  const iz = Math.floor(gz);
  const fx = smoothstep(gx - ix);
  const fz = smoothstep(gz - iz);
  const a = hash2(ix, iz, seed);
  const b = hash2(ix + 1, iz, seed);
  const c = hash2(ix, iz + 1, seed);
  const d = hash2(ix + 1, iz + 1, seed);
  const ab = a + (b - a) * fx;
  const cd = c + (d - c) * fx;
  return ab + (cd - ab) * fz;
}

/** fBm（複数オクターブの値ノイズの合成）。返り値 0..1。 */
function fbm(x: number, z: number, seed: number): number {
  let sum = 0;
  let weightSum = 0;
  for (let o = 0; o < OCTAVES.length; o++) {
    const [cell, w] = OCTAVES[o];
    sum += valueNoise(x, z, cell, seed + o * 101) * w;
    weightSum += w;
  }
  return sum / weightSum;
}

/** 1次元ハッシュ（バイオーム境界のうねり用。決定的・シード付き）。 */
function hash1(n: number, seed: number): number {
  let h = Math.imul((n | 0) + Math.imul(seed | 0, 374761393), 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** 1次元スムーズノイズ（0..1。hash1 の線形補間に smoothstep をかける）。 */
function smoothNoise1(x: number, seed: number): number {
  const ix = Math.floor(x);
  const fx = x - ix;
  const a = hash1(ix, seed);
  const b = hash1(ix + 1, seed);
  return a + (b - a) * smoothstep(fx);
}

/**
 * バイオーム判定（2026-12-07・Barrier Bay 化。Fortnite Infinite: Season 1）。
 * 境界は直線ではなく決定的なうねり付き（2026-11-27・マップ地形改善。
 * 本家のバイオーム境界は直線ではなく自然な曲線のため）。うねりは
 * ±70m・波長約260m。判定の順番は従来通り（重なる場所は先のルールが勝つ）。
 * fortniteWorld.ts の getBiome と数値・順番を完全に一致させること。
 * BiomeKind の4種は型の都合で旧名のまま（fortniteAudio.ts も使うため
 * 増やさない）。Barrier Bay での意味は次の通り：
 *   snow＝北の雪山（Signal Summit）、cherry＝北東の青い森
 *   （Weeping Waters。青い木）、desert＝南東の秋の森（Pitcher's Pit 周辺）、
 *   grass＝それ以外（農地・海岸・中央の町）。
 * しきい値は POI が確実に自分のバイオームに入るよう、うねり（±70m・
 * ±60m）より十分内側に取ってある（Weeping Waters x=500 に対し
 * cherry のしきい値の最大は 430、Pitcher's Pit x=430 に対し desert
 * のしきい値の最大は 410）。
 */
export function getBiome(x: number, z: number): BiomeKind {
  if (z < -500 + (smoothNoise1(x / 260, 11) - 0.5) * 140) return "snow";
  if (x > 360 + (smoothNoise1(z / 260, 23) - 0.5) * 140 && z < 50) return "cherry";
  if (x > 350 + (smoothNoise1(z / 260, 29) - 0.5) * 120 && z > 480) return "desert";
  return "grass";
}

/** 島の東端に立つ巨大な壁（2026-12-07・Barrier Bay 化。v44.00）。
 * 壁は東の縁を北の雪から南東の雪まで曲がりながら走る。本家 Epic の
 * 説明は「At its edge stands a giant wall, and what lies beyond it is
 * a mystery. For now…」。壁の向こうへは行けない（見た目のみ。本ラウンド
 * では移動の当たり判定は付けない。エンジン班への申し送り）。
 * wallX(z) は壁の中心線の x 座標（うねり ±30m・波長約300m）。
 * WALL_HEIGHT は壁の高さ（m）。fortniteWorld.ts の buildBarrierWall と
 * fortniteMap.ts の壁描画がこの関数を使う（単一の出典）。
 */
export const WALL_HEIGHT = 70;
export function getWallX(z: number): number {
  return 930 + (smoothNoise1(z / 300, 77) - 0.5) * 60;
}

/** バイオームごとの木の種類（Barrier Bay 化。雪＝松、青い森＝青い木
 * （cherry 型のまま色だけ青くする。fortniteScenery.ts 参照）、
 * 秋の森＝樫（秋色はインスタンスカラーで付ける）、それ以外＝樫。
 * 西海岸（x < -700）の木はヤシにする（placeProps 側で上書き）。 */
function treeKindForBiome(biome: BiomeKind): TreeKind {
  switch (biome) {
    case "snow":
      return "pine";
    case "cherry":
      return "cherry";
    case "desert":
      return "oak";
    default:
      return "oak";
  }
}

/**
 * POI定義（2026-12-07・Barrier Bay 化。Fortnite Infinite: Season 1
 * v44.00 の14か所。位置は Epic のローンチマップ読み（outputlag
 * 「Fortnite Barrier Bay Map: All 14 Locations & Bosses」2026-12-07
 * 確認）に基づく。北が -Z・東が +X。POI同士は200m以上離す
 * （最短は Wallside Watch〜Burdies の約253m。プローブで全ペア検証）。
 * kinds はそのPOIで使う建物テンプレートの候補（配置時にここから選ぶ）。
 * 3ボス拠点：Peely's Point（Wall Warden Peely）、Pitcher's Pit
 * （Wall Warden Brite Bomber）、Flaming Fields（Joey Caliente）。
 */
const POI_DEFS: {
  name: string;
  theme: string;
  accent: string;
  x: number;
  z: number;
  kinds: BuildingKind[];
}[] = [
  { name: "Signal Summit", theme: "雪山の観測所", accent: "#b0bec5", x: -250, z: -830, kinds: ["tower", "house", "house"] },
  { name: "Ripe Retreat", theme: "緑の丘", accent: "#7cb342", x: -550, z: -420, kinds: ["house", "house", "shop"] },
  { name: "Biters Bay", theme: "北西の入り江", accent: "#26a69a", x: -800, z: -400, kinds: ["house", "house", "shop"] },
  { name: "Weeping Waters", theme: "青い森の遺跡", accent: "#5b8fd6", x: 500, z: -350, kinds: ["tower", "house", "house"] },
  { name: "Slurp Station", theme: "スラープの湖畔", accent: "#29b6f6", x: 880, z: -280, kinds: ["warehouse", "house", "shop"] },
  { name: "Peely's Point", theme: "バナナの村", accent: "#fdd835", x: 150, z: -180, kinds: ["house", "house", "shop"] },
  { name: "Ruins Reef", theme: "西海岸の岩礁", accent: "#4db6ac", x: -780, z: -120, kinds: ["house", "house", "shop"] },
  { name: "Rifted Relics", theme: "川辺の遺跡", accent: "#8d6e63", x: 520, z: 60, kinds: ["tower", "house", "warehouse"] },
  { name: "Wallside Watch", theme: "壁際の町", accent: "#90a4ae", x: 800, z: 180, kinds: ["house", "shop", "shop"] },
  { name: "Flaming Fields", theme: "農地", accent: "#e53935", x: -620, z: 330, kinds: ["house", "house", "warehouse"] },
  { name: "Hungry Heights", theme: "中央の大都市", accent: "#ff7043", x: 0, z: 120, kinds: ["house", "house", "shop"] },
  { name: "Burdies", theme: "壁際の湖畔", accent: "#42a5f5", x: 720, z: 420, kinds: ["house", "house", "shop"] },
  { name: "Pitcher's Pit", theme: "秋の森の球場", accent: "#fb8c00", x: 430, z: 620, kinds: ["house", "house", "tower"] },
  { name: "Bluebell Bluffs", theme: "南の花畑", accent: "#7e57c2", x: -150, z: 820, kinds: ["house", "house", "shop"] },
];

/** ランドマーク（2026-12-07・Barrier Bay 化。現行シーズンの無名ランドマーク6か所・固定位置）。
 * Infinite Ruins＝Hungry Heights と Rifted Relics の間のクレーター
 * （Mjolnir が置かれている場所。v44.00）。Stone Face＝Weeping Waters
 * の丘に彫られた巨大な石の顔。西海岸の島々は fortniteWorld.ts の
 * buildWater が海上に描く（地形グリッドの外のため）。 */
const LANDMARKS: LandmarkDef[] = [
  { name: "Infinite Ruins", x: 300, z: 100, kind: "field" },
  { name: "Stone Face", x: 520, z: -430, kind: "face" },
  { name: "Biters Isles", x: -920, z: -480, kind: "boat" },
  { name: "Reef Isle", x: -900, z: -140, kind: "boat" },
  { name: "South Isle", x: -320, z: 930, kind: "boat" },
  { name: "Pepper Silos", x: -560, z: 280, kind: "silos" },
];

/**
 * 道路（2026-12-07・Barrier Bay 化。POI同士を結ぶ道路網5本。
 * 描画は fortniteWorld.ts の buildRoadsAndBridges）。
 * R1 西海岸（Biters Bay→Ruins Reef→Flaming Fields→Bluebell Bluffs）／
 * R2 中央東西（Peely's Point→Hungry Heights→Rifted Relics→Wallside Watch）／
 * R3 北（Ripe Retreat→Weeping Waters→Slurp Station）／
 * R4 南（Flaming Fields→Hungry Heights→Pitcher's Pit→Burdies）／
 * R5 壁沿い（Slurp Station→Wallside Watch）。
 */
const ROADS: RoadDef[] = [
  {
    width: 8,
    path: [
      { x: -800, z: -400 },
      { x: -790, z: -120 },
      { x: -700, z: 150 },
      { x: -620, z: 330 },
      { x: -450, z: 600 },
      { x: -150, z: 820 },
    ],
  },
  {
    width: 8,
    path: [
      { x: 150, z: -180 },
      { x: 60, z: -20 },
      { x: 0, z: 120 },
      { x: 250, z: 100 },
      { x: 520, z: 60 },
      { x: 700, z: 120 },
      { x: 800, z: 180 },
    ],
  },
  {
    width: 7,
    path: [
      { x: -550, z: -420 },
      { x: -100, z: -450 },
      { x: 500, z: -350 },
      { x: 700, z: -320 },
      { x: 880, z: -280 },
    ],
  },
  {
    width: 8,
    path: [
      { x: -620, z: 330 },
      { x: -300, z: 250 },
      { x: 0, z: 120 },
      { x: 200, z: 350 },
      { x: 430, z: 620 },
      { x: 600, z: 550 },
      { x: 720, z: 420 },
    ],
  },
  {
    width: 7,
    path: [
      { x: 880, z: -280 },
      { x: 900, z: -50 },
      { x: 880, z: 100 },
      { x: 800, z: 180 },
    ],
  },
];

/** 橋（2026-12-07・Barrier Bay 化。川を渡る2か所。rotY=0 で長軸が Z 軸方向。描画は Team B）。
 * B1 は R4 が South Stream を渡る場所（道路の向きに合わせて rotY=0.7）、
 * B2 は R3 が Weeping Waters の青い流れを渡る場所。 */
const BRIDGES: BridgeDef[] = [
  { x: 335, z: 515, rotY: 0.7, length: 60, width: 8 },
  { x: 630, z: -331, rotY: Math.PI / 2, length: 60, width: 8 },
];

/**
 * 湖（2026-12-07・Barrier Bay 化。Team B との共有契約。2か所）。
 * Slurp Lake＝北東の広大な湖（スラープに覆われた青い湖。v44.00 の
 * 「a vast lake」。400×260m）。Burdies Lake＝壁際の湖畔の湖。
 * 地形高さは楕円の内側で約 0.5m まで下げる（buildHeightGrid）。
 * POI中心からは200m以上離す（Burdies は湖畔の POI のため 201m と
 * 近いが、POIの平坦化の高さが湖岸並みに低いため干渉は小さい。
 * プローブで湖心の水没を確認する）。
 */
const LAKES: Array<{ x: number; z: number; rx: number; rz: number }> = [
  { x: 650, z: -150, rx: 200, rz: 130 },
  { x: 540, z: 330, rx: 85, rz: 65 },
];

/**
 * 山（2026-12-07・Barrier Bay 化。本家の山地を模した5つの山塊）。
 * 平頂ガウス型：半径の 55% までは頂上高さそのまま、外側 45% で
 * なだらかに裾へ落ちる（外縁の傾斜は最大で約 0.7＝崖に近い急斜面）。
 * Signal Summit の頂上は base 高さ＋h で約 60〜75m（本家の山は約 50〜100m）。
 * Signal Summit・Weeping Waters・Ripe Retreat の山は POI 自体の上にあり、
 * POI平坦化で頂上が台地になる（意図的。山頂の POI）。
 */
const MOUNTAINS: Array<{ x: number; z: number; r: number; h: number; name: string }> = [
  { x: -250, z: -830, r: 180, h: 55, name: "Signal Peak" },
  { x: 500, z: -350, r: 150, h: 28, name: "Weeping Hill" },
  { x: -550, z: -420, r: 130, h: 22, name: "Ripe Hills" },
  { x: 430, z: 620, r: 140, h: 18, name: "Autumn Hills" },
  { x: 150, z: 520, r: 120, h: 15, name: "South Hills" },
];

/**
 * なだらかな丘（2026-12-07・地形の作り込み。のっぺりした平地をなくす
 * ための小規模な起伏。山と同じ平頂ガウス型で h は 6〜9m。POI中心・
 * 湖・川・道路から 120m 以上離してある。プローブで重なりを検証する）。
 */
const HILLS: Array<{ x: number; z: number; r: number; h: number }> = [
  { x: -350, z: -350, r: 100, h: 8 },
  { x: 300, z: -150, r: 90, h: 7 },
  { x: -200, z: 450, r: 110, h: 9 },
  { x: 250, z: 450, r: 100, h: 8 },
  { x: -450, z: 700, r: 90, h: 7 },
  { x: 700, z: 180, r: 80, h: 6 },
  { x: -150, z: -550, r: 90, h: 7 },
  { x: 250, z: 780, r: 100, h: 8 },
  { x: 900, z: 60, r: 90, h: 7 },
  { x: -850, z: 150, r: 80, h: 6 },
];

/**
 * 川（2026-12-07・Barrier Bay 化。本家の水系を模した3本）。
 * 本流は Slurp Lake の西端から西へ蛇行し、Peely's Point の北を通って
 * 西海岸へ注ぐ（「a winding river through the middle」）。
 * Weeping Stream は Weeping Waters の青い流れで Slurp Lake へ注ぐ。
 * South Stream は Burdies Lake の東から南へ流れ、南海岸へ注ぐ。
 * 地形は川沿いを約 0.3m まで掘り下げ、Team B が水面を描く（buildWater）。
 * POI中心からは120m以上離す（POI平坦化の半径90mと干渉しないため）。
 */
const RIVERS: RiverDef[] = [
  {
    width: 16,
    path: [
      { x: 450, z: -150 },
      { x: 300, z: -240 },
      { x: 80, z: -300 },
      { x: -150, z: -260 },
      { x: -400, z: -200 },
      { x: -650, z: -210 },
      { x: -850, z: -230 },
      { x: -1000, z: -240 },
    ],
  },
  {
    width: 14,
    path: [
      { x: 620, z: -400 },
      { x: 640, z: -280 },
      { x: 650, z: -200 },
    ],
  },
  {
    width: 14,
    path: [
      { x: 450, z: 420 },
      { x: 280, z: 560 },
      { x: 80, z: 760 },
      { x: -100, z: 1000 },
    ],
  },
];

/**
 * POIの地形特徴（2026-12-07・Barrier Bay 化。POIごとに地形の個性を付ける）。
 * bump＝平頂の丘（山と同じ形）、dish＝窪み（h は負。中心で h m 下がる）。
 * Hungry Heights は台地の上の大都市、Pitcher's Pit は沈んだ球場
 * （「sunken ballpark」）、Peely's Point は滝のそばの窪地、Flaming Fields は
 * 平らな農地の段丘、Wallside Watch は壁際の段丘、Slurp Station と
 * Burdies は湖畔の低地、Weeping Waters は遺跡の丘。
 */
const POI_FEATURES: Array<{ x: number; z: number; r: number; h: number; kind: "bump" | "dish" }> = [
  { x: 0, z: 120, r: 140, h: 8, kind: "bump" }, // Hungry Heights の台地
  { x: 430, z: 620, r: 130, h: -4, kind: "dish" }, // Pitcher's Pit の沈んだ球場
  { x: 150, z: -180, r: 120, h: -2.5, kind: "dish" }, // Peely's Point の窪地
  { x: -620, z: 330, r: 150, h: 3, kind: "bump" }, // Flaming Fields の段丘
  { x: 800, z: 180, r: 110, h: 4, kind: "bump" }, // Wallside Watch の段丘
  { x: 880, z: -280, r: 100, h: -2, kind: "dish" }, // Slurp Station の湖畔低地
  { x: 720, z: 420, r: 90, h: -1.5, kind: "dish" }, // Burdies の湖畔低地
  { x: 500, z: -350, r: 130, h: 10, kind: "bump" }, // Weeping Waters の遺跡の丘
];

/** 点 (x, z) からポリラインまでの最短距離（m）。 */
function distToPolyline(x: number, z: number, path: Array<{ x: number; z: number }>): number {
  let best = Infinity;
  for (let s = 0; s + 1 < path.length; s++) {
    const a = path[s];
    const b = path[s + 1];
    const abx = b.x - a.x;
    const abz = b.z - a.z;
    const len2 = abx * abx + abz * abz;
    const t = len2 === 0 ? 0 : clamp(((x - a.x) * abx + (z - a.z) * abz) / len2, 0, 1);
    const px = a.x + abx * t;
    const pz = a.z + abz * t;
    best = Math.min(best, Math.hypot(x - px, z - pz));
  }
  return best;
}

/**
 * ハイトマップを生成する。
 * 1) fBm で起伏を作る（高さ 2〜28m）。
 * 2) 3x3 ボックスブラーを3回かけてスムージングし、コントラストを 2倍に広げる。
 * 3) 北側の高地（z=-350 以北で最大 +7m。450m かけてなだらかに上げるため
 *    急な垂直の崖にはならない）。合計レンジは 2〜35m（2330-map #8。旧 2〜20m）。
 * 4) 湖の内側を約 0.5m まで下げる（縁は e=0.6〜1.3 の広い帯でなだらかに繋ぎ、
 *    湖岸の傾斜が急な崖にならないようにする）。
 * 5) マップ端で高さを 1m へ緩やかに落とし、海／崖にする（2026-12-07・
 *    Barrier Bay 化で非対称に。西・北・南は海へ落ちるが、東は壁の
 *    位置（x≈930）より外側（x>960）でだけ落とし、壁の足元を陸地に残す。
 *    西海岸はうねり付きで入り江状の海岸線になる）。
 * 6) 川沿いを約 0.3m まで掘り下げる（2026-11-27。幅の外側 36m でなだらかに繋ぐ）。
 * 7) 山・丘・POIの地形特徴を載せる（2026-11-27。5つの山塊＋10の丘＋
 *    8つのPOI特徴。端の落とし込みの後に載せるため潰されない）。
 * 8) POI周辺を比較的平坦に保つ（POI中心から半径 50m は中心の高さに揃え、
 *    90m までなだらかに繋ぐ。移動・ボット経路を壊さないため）。
 * 9) 0〜80m にクランプする（2026-11-27。旧 0〜40m。山の頂上は約 60〜75m）。
 */
function buildHeightGrid(seed: number): number[][] {
  const grid: number[][] = [];
  for (let j = 0; j < GRID_N; j++) {
    const row: number[] = new Array(GRID_N);
    const z = -HALF + j * GRID_STEP;
    for (let i = 0; i < GRID_N; i++) {
      const x = -HALF + i * GRID_STEP;
      let h = 2 + fbm(x, z, seed) * 26;
      row[i] = h;
    }
    grid.push(row);
  }
  // 起伏のコントラストを上げる（2330-map #8）：ブラーで平均化された高さを
  // 2m を基点に 2倍に広げ、山らしい高低差を作る（谷は 2m のまま上がらない）。
  // この後に北の高地 +7m が乗るため、全体のレンジは 2〜35m 程度になる。
  // 傾斜も 2倍になるが、fbm＋ブラー済みの勾配は小さいため崖にはならない
  // （湖の縁だけ別途なだらかにする。下記参照）。
  for (let j = 0; j < GRID_N; j++) {
    for (let i = 0; i < GRID_N; i++) {
      grid[j][i] = 2 + (grid[j][i] - 2) * 2;
    }
  }
  // 北側の高地（2330-map #8）：z=-350 で 0、z=-800 で最大 +7m。
  for (let j = 0; j < GRID_N; j++) {
    const z = -HALF + j * GRID_STEP;
    const north = smoothstep((-350 - z) / 450);
    if (north > 0) {
      for (let i = 0; i < GRID_N; i++) grid[j][i] += north * 7;
    }
  }
  // スムージング: 3x3 ボックスブラーを3パス。
  for (let pass = 0; pass < 3; pass++) {
    const src = grid.map((r) => r.slice());
    for (let j = 0; j < GRID_N; j++) {
      for (let i = 0; i < GRID_N; i++) {
        let sum = 0;
        let n = 0;
        for (let dj = -1; dj <= 1; dj++) {
          const jj = clamp(j + dj, 0, GRID_N - 1);
          for (let di = -1; di <= 1; di++) {
            const ii = clamp(i + di, 0, GRID_N - 1);
            sum += src[jj][ii];
            n++;
          }
        }
        grid[j][i] = sum / n;
      }
    }
  }
  // 湖の周りの盆地（2330-map #8）：湖の縁だけを急に下げると、北の高地では
  // 落差 25m が湖岸に集中して傾斜 70% の崖になる。先に湖の周り e<2.5 の
  // 広い範囲を 8m 以下の低地になだらかに引き下げ（盆地）、その中で湖を
  // 0.5m まで下げる。盆地の縁・湖岸とも傾斜は 40% 未満に収まる。
  for (let j = 0; j < GRID_N; j++) {
    const z = -HALF + j * GRID_STEP;
    for (let i = 0; i < GRID_N; i++) {
      const x = -HALF + i * GRID_STEP;
      for (const lake of LAKES) {
        const ex = (x - lake.x) / lake.rx;
        const ez = (z - lake.z) / lake.rz;
        const e = Math.sqrt(ex * ex + ez * ez);
        if (e < 2.5) {
          const w = e < 1 ? 1 : 1 - smoothstep((e - 1) / 1.5);
          const target = Math.min(grid[j][i], 8);
          grid[j][i] = grid[j][i] * (1 - w) + target * w;
        }
      }
    }
  }
  // 湖：楕円の内側を約 0.5m まで下げる。e<0.6 は水面の高さで一定にし、
  // e=0.6〜1.6 の広い帯（半径の 100% ≒ 70〜100m）でなだらかに繋ぐため、
  // 湖岸が急な崖にならない（2330-map #8。狭い帯だと傾斜が 50% を超えた）。
  for (let j = 0; j < GRID_N; j++) {
    const z = -HALF + j * GRID_STEP;
    for (let i = 0; i < GRID_N; i++) {
      const x = -HALF + i * GRID_STEP;
      for (const lake of LAKES) {
        const ex = (x - lake.x) / lake.rx;
        const ez = (z - lake.z) / lake.rz;
        const e = Math.sqrt(ex * ex + ez * ez);
        if (e < 1.6) {
          const w = e < 0.6 ? 1 : 1 - smoothstep((e - 0.6) / 1.0);
          grid[j][i] = grid[j][i] * (1 - w) + 0.5 * w;
        }
      }
    }
  }
  // 端を低くする（海／崖。2026-12-07・Barrier Bay 化）。
  // 西・北・南は海へ落ちる（西海岸はうねり付きで入り江状の海岸線に
  // する）。東は壁の向こうまで陸地が続くため、壁の位置（x≈930）より
  // 外側（x>960）でだけ急に落とす。壁の足元が海に沈まないようにする。
  for (let j = 0; j < GRID_N; j++) {
    const z = -HALF + j * GRID_STEP;
    for (let i = 0; i < GRID_N; i++) {
      const x = -HALF + i * GRID_STEP;
      // 西海岸のうねり（±80m・波長約200m。決定的）。
      const westEdge = 650 + (smoothNoise1(z / 200, 51) - 0.5) * 160;
      const tWest = smoothstep((-x - westEdge) / 350);
      const tNorth = smoothstep((-z - 650) / 350);
      const tSouth = smoothstep((z - 650) / 350);
      const tEast = smoothstep((x - 960) / 40);
      const t = Math.max(tWest, tNorth, tSouth, tEast);
      grid[j][i] = clamp(grid[j][i] * (1 - t) + 1 * t, 0, 80);
    }
  }
  // 川：ポリライン沿いの地形を約 0.3m まで掘り下げる（2026-11-27・
  // マップ地形改善。本家 Ch.1 の川・Loot Lake の水系を模した3本）。
  // 幅の内側は完全に掘り、外側 36m でなだらかに繋ぐ。
  for (let j = 0; j < GRID_N; j++) {
    const z = -HALF + j * GRID_STEP;
    for (let i = 0; i < GRID_N; i++) {
      const x = -HALF + i * GRID_STEP;
      for (const river of RIVERS) {
        const d = distToPolyline(x, z, river.path);
        const half = river.width / 2;
        if (d < half + 36) {
          const w = d < half ? 1 : 1 - smoothstep((d - half) / 36);
          grid[j][i] = grid[j][i] * (1 - w) + 0.3 * w;
        }
      }
    }
  }
  // 山・丘・POIの地形特徴（2026-11-27・マップ地形改善、2026-12-07・
  // Barrier Bay 化で丘10か所を追加）。端の落とし込みの
  // 後に載せる（端で潰されないため）。POI平坦化の前に載せる
  // （台地の中心高さが平坦化の基準になる）。
  for (let j = 0; j < GRID_N; j++) {
    const z = -HALF + j * GRID_STEP;
    for (let i = 0; i < GRID_N; i++) {
      const x = -HALF + i * GRID_STEP;
      for (const m of MOUNTAINS) {
        const d = Math.hypot(x - m.x, z - m.z);
        if (d < m.r) {
          const t = smoothstep((d - m.r * 0.55) / (m.r * 0.45));
          grid[j][i] += m.h * (1 - t);
        }
      }
      for (const hl of HILLS) {
        const d = Math.hypot(x - hl.x, z - hl.z);
        if (d < hl.r) {
          const t = smoothstep((d - hl.r * 0.55) / (hl.r * 0.45));
          grid[j][i] += hl.h * (1 - t);
        }
      }
      for (const f of POI_FEATURES) {
        const d = Math.hypot(x - f.x, z - f.z);
        if (d < f.r) {
          if (f.kind === "dish") {
            const t = smoothstep(d / f.r);
            grid[j][i] += f.h * (1 - t); // f.h は負（中心で -3m の窪み）
          } else {
            const t = smoothstep((d - f.r * 0.55) / (f.r * 0.45));
            grid[j][i] += f.h * (1 - t);
          }
        }
      }
    }
  }
  // POI周辺の平坦化（2330-map #8）：POI中心の高さに半径 50m まで揃え、
  // 90m までなだらかに繋ぐ。湖とは200m以上離れているため干渉は小さい
  // （Burdies・Slurp Station は湖畔の POI で、中心の高さ自体が湖岸並み）。
  for (const poi of POI_DEFS) {
    const ci = clamp(Math.round((poi.x + HALF) / GRID_STEP), 0, GRID_N - 1);
    const cj = clamp(Math.round((poi.z + HALF) / GRID_STEP), 0, GRID_N - 1);
    const hc = grid[cj][ci];
    const rCells = Math.ceil(90 / GRID_STEP);
    for (let j = Math.max(0, cj - rCells); j <= Math.min(GRID_N - 1, cj + rCells); j++) {
      const z = -HALF + j * GRID_STEP;
      for (let i = Math.max(0, ci - rCells); i <= Math.min(GRID_N - 1, ci + rCells); i++) {
        const x = -HALF + i * GRID_STEP;
        const d = Math.hypot(x - poi.x, z - poi.z);
        if (d < 90) {
          const w = smoothstep((90 - d) / 40);
          grid[j][i] = grid[j][i] * (1 - w) + hc * w;
        }
      }
    }
  }
  // 最終クランプ（山の頂上が 80m を超えないよう保証。2026-11-27）。
  for (let j = 0; j < GRID_N; j++) {
    for (let i = 0; i < GRID_N; i++) grid[j][i] = clamp(grid[j][i], 0, 80);
  }
  return grid;
}

/** ハイトマップのバイリニア補間。範囲外は端でクランプ。 */
function makeHeightAt(grid: number[][]): (x: number, z: number) => number {
  return (x: number, z: number) => {
    const cx = clamp(x, -HALF, HALF);
    const cz = clamp(z, -HALF, HALF);
    const fx = (cx + HALF) / GRID_STEP;
    const fz = (cz + HALF) / GRID_STEP;
    const ix = Math.min(Math.floor(fx), GRID_N - 2);
    const iz = Math.min(Math.floor(fz), GRID_N - 2);
    const tx = fx - ix;
    const tz = fz - iz;
    const a = grid[iz][ix];
    const b = grid[iz][ix + 1];
    const c = grid[iz + 1][ix];
    const d = grid[iz + 1][ix + 1];
    const ab = a + (b - a) * tx;
    const cd = c + (d - c) * tx;
    return ab + (cd - ab) * tz;
  };
}

/**
 * POIあたりの建物数。旧設計は 3〜6 棟で「街」に見えなかったため、
 * 通り沿いに2列＋奥の列で並ぶ 12〜18 棟の町にした。
 * 中央の大都市（Hungry Heights）は更に +10 棟。
 */
const POI_BUILDING_MIN = 12;
const POI_BUILDING_MAX = 18;
const POI_CITY_BONUS: Record<string, number> = { "Hungry Heights": 10, "Wallside Watch": 4, "Burdies": 3, "Peely's Point": 3 };
/** 街路沿いの建物同士の最小の隙間（m。街並みにするため旧配置の 15m から 5m に）。 */
const BUILDING_GAP_STREET = 5;

/** 建物テンプレートごとの寸法・階数・部屋数（設計書項目1）。 */
function buildingSpecForKind(
  kind: BuildingKind,
  rng: () => number,
): { w: number; d: number; floors: number; rooms: number } {
  switch (kind) {
    case "house": // 1〜2階・部屋2〜4・ドア2枚（0702 #8）
      return {
        w: 8 + rng() * 6,
        d: 8 + rng() * 6,
        floors: rng() < 0.5 ? 1 : 2,
        rooms: 2 + Math.floor(rng() * 3),
      };
    case "shop": // 1階・開放的な店内・カウンター
      return {
        w: 10 + rng() * 6,
        d: 8 + rng() * 4,
        floors: 1,
        rooms: 1 + Math.floor(rng() * 2),
      };
    case "tower": // 3階・屋上アクセス可
      return {
        w: 8 + rng() * 2,
        d: 8 + rng() * 2,
        floors: 3,
        rooms: 3 + Math.floor(rng() * 3),
      };
    case "warehouse": // 大空間1室・荷物
      return {
        w: 14 + rng() * 4,
        d: 10 + rng() * 4,
        floors: 1,
        rooms: 1,
      };
  }
}

/** 建物の外接円半径（重なり判定用）。 */
function buildingRadius(b: Building): number {
  return Math.hypot(b.w, b.d) / 2;
}

export function createWorld(seed: number): World {
  const rng = mulberry32(seed ^ 0x9e3779b9);
  const grid = buildHeightGrid(seed);
  const heightAt = makeHeightAt(grid);

  // ---- POI（14か所。Barrier Bay。固定座標で毎試合同じ。ランダム配置はしない） ----
  const pois: PoiDef[] = POI_DEFS.map((def) => ({
    name: def.name,
    x: def.x,
    z: def.z,
    accent: def.accent,
    theme: def.theme,
  }));

  // ---- 建物：POIごとに3〜6棟、POIを通る街路（最寄りの幹線道路と平行）に沿って並べる ----
  // 2330-map #28。旧配置の「POI中心から半径60〜120mのランダム散布・向き完全ランダム」をやめ、
  // 街路の両側に並べ、正面（ローカル +d/2・ドア側）が街路を向くよう rotY を街路に揃える。
  // フェーズA＝見た目＋ルート配置。壁の移動当たり判定はエンジン側の
  // resolveBuildingWallCollision が持つ（2302 #1）。
  // 1棟あたりの箱数は少なくする（階数分の箱＋屋根＋看板＋段差1個。学校PCの描画負荷に注意）。
  /** 指定位置に最も近い道路セグメントの方向（単位ベクトル）を返す。 */
  const nearestRoadDir = (x: number, z: number): { dx: number; dz: number } => {
    let best = { dx: 1, dz: 0 };
    let bestD = Infinity;
    for (const road of ROADS) {
      for (let s = 0; s < road.path.length - 1; s++) {
        const a = road.path[s];
        const b = road.path[s + 1];
        const abx = b.x - a.x;
        const abz = b.z - a.z;
        const len2 = abx * abx + abz * abz;
        const t =
          len2 === 0 ? 0 : clamp(((x - a.x) * abx + (z - a.z) * abz) / len2, 0, 1);
        const px = a.x + abx * t;
        const pz = a.z + abz * t;
        const d = Math.hypot(x - px, z - pz);
        if (d < bestD) {
          bestD = d;
          const len = Math.hypot(abx, abz) || 1;
          best = { dx: abx / len, dz: abz / len };
        }
      }
    }
    return best;
  };
  const buildings: Building[] = [];
  for (let pi = 0; pi < POI_DEFS.length; pi++) {
    const def = POI_DEFS[pi];
    const poi = pois[pi];
    const count =
      POI_BUILDING_MIN +
      Math.floor(rng() * (POI_BUILDING_MAX - POI_BUILDING_MIN + 1)) +
      (POI_CITY_BONUS[def.name] ?? 0);
    // 町の建物の種類：POI固有の候補に、家・店を足して町並みに変化を出す
    // （大都市は塔も増やす）。
    const townKinds: BuildingKind[] = [
      ...def.kinds,
      "house",
      "house",
      "shop",
      ...(def.name === "Hungry Heights" ? (["tower", "tower", "shop"] as BuildingKind[]) : []),
    ];
    // 街路：POI中心を通り、最寄りの幹線道路と平行な直線。dir=街路方向、perp=街路の法線。
    const dir = nearestRoadDir(poi.x, poi.z);
    const perp = { x: -dir.dz, z: dir.dx };
    let placedCount = 0;
    for (let attempt = 0; attempt < 900 && placedCount < count; attempt++) {
      const kind = townKinds[Math.floor(rng() * townKinds.length)];
      const spec = buildingSpecForKind(kind, rng);
      const h =
        spec.floors === 1 ? 6 + rng() * 2 : spec.floors === 2 ? 8 + rng() * 2 : 10 + rng() * 2;
      // 街路沿いの位置：街路方向に -44〜+44m、街路から 13〜18m 離れた両側のどちらか。
      // 町：街路の両側の手前の列（13〜18m）と、その奥の列（36〜42m）に並べる。
      // 街路方向は -95〜+95m（旧 ±44m）。奥の列は裏通りができる。
      const along = -95 + rng() * 190;
      const side = rng() < 0.5 ? 1 : -1;
      const off = rng() < 0.6 ? 13 + rng() * 5 : 36 + rng() * 6;
      const x = clamp(poi.x + dir.dx * along + perp.x * side * off, -950, 950);
      const z = clamp(poi.z + dir.dz * along + perp.z * side * off, -950, 950);
      // 向き：正面（ローカル +d/2）のワールド向きは (-sin rotY, cos rotY)。
      // 正面が街路（-perp*side 方向）を向く rotY にする。
      const fx = -perp.x * side;
      const fz = -perp.z * side;
      const rotY = Math.atan2(-fx, fz);
      const r = Math.hypot(spec.w, spec.d) / 2;
      let ok = true;
      for (const b of buildings) {
        const dx = x - b.x;
        const dz = z - b.z;
        // 街路沿いに建物が並ぶため隙間は旧 15m ではなく 5m（並んだ街並みにする）。
        if (Math.hypot(dx, dz) < r + buildingRadius(b) + BUILDING_GAP_STREET) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      // 低い段差（ポーチ）：建物の正面に1mの段を1個置く。マントル（最大1.2m）で
      // 登れるため、POIの建物にマントルの出番を作る（前提班からの申し送り）。
      // 段の高さは 1.0m（7割）か 0.6m（3割）。
      const stepH = rng() < 0.7 ? 1.0 : 0.6;
      // ドア（0702 #8）：正面の壁（ローカル +d/2 側）に付ける。
      // house は正面に2枚（調査の「ドア開口部2」）、shop / tower /
      // warehouse は1枚。幅は既定 1.6m（DoorState 側で補う）。
      const doors =
        kind === "house"
          ? [{ dx: -spec.w / 4 }, { dx: spec.w / 4 }]
          : [{ dx: 0 }];
      buildings.push({
        x,
        z,
        w: spec.w,
        d: spec.d,
        h,
        rotY,
        floors: spec.floors,
        poi: poi.name,
        kind,
        rooms: spec.rooms,
        accent: poi.accent,
        doors,
        steps: [
          {
            dx: 0,
            dz: spec.d / 2 + 1.5,
            w: Math.min(4, spec.w * 0.5),
            d: 3,
            h: stepH,
          },
        ],
      });
      placedCount++;
    }
  }

  // ---- プロップ ----
  const props: Prop[] = [];
  const insideBuilding = (x: number, z: number, margin: number): boolean => {
    for (const b of buildings) {
      if (Math.hypot(x - b.x, z - b.z) < buildingRadius(b) + margin) return true;
    }
    return false;
  };
  const tooCloseToProp = (x: number, z: number, minDist: number): boolean => {
    for (const p of props) {
      if (Math.hypot(x - p.x, z - p.z) < minDist) return true;
    }
    return false;
  };
  const placeProps = (
    kind: Prop["kind"],
    count: number,
    scaleLo: number,
    scaleHi: number,
    harvestMaterial: Prop["harvestMaterial"],
    harvestAmount: number | undefined,
    minDist: number,
  ): void => {
    for (let placed = 0, attempt = 0; placed < count && attempt < count * 40; attempt++) {
      const x = (rng() * 2 - 1) * 940;
      const z = (rng() * 2 - 1) * 940;
      if (insideBuilding(x, z, 3)) continue;
      if (tooCloseToProp(x, z, minDist)) continue;
      const scale = scaleLo + rng() * (scaleHi - scaleLo);
      // プロップHP（1502項目10）：収穫対象（木・岩・車）だけHPを持つ。
      // 木は大きさで分ける（マップ #26・2026-11-26 Team B。小さい木150・
      // 大きい木300の設計値。境界 scale 1.1 は収穫量の境界と同じ）。
      // ブッシュはHP50（マップ #25。1ヒットで壊れる）。
      const propHp =
        kind === "tree"
          ? scale < 1.1
            ? 150
            : 300
          : kind === "rock"
            ? 150
            : kind === "car"
              ? 200
              : kind === "bush"
                ? 50
                : undefined;
      // 収穫量（1102 #6）：1ヒット50ダメージで木150=3ヒット・岩150=3ヒット・
      // 車200=4ヒット。木は大きさで分ける（小さい木 9/ヒット=27≒28／
      // 大きい木 16/ヒット=48。SypherPK実測：小さい木28・大きい木48）。
      // 車は 7/ヒット=28≒29（同実測：車29。旧15/ヒット=60は約2倍）。
      // 境界 scale 1.1 は木の生成範囲 0.8〜1.4 の中央値。岩は出典なしのため
      // 10/ヒット=30のまま変更しない。
      const effHarvestAmount =
        kind === "tree"
          ? scale < 1.1
            ? 9
            : 16
          : kind === "car"
            ? 7
            : harvestAmount;
      props.push({
        kind,
        x,
        z,
        y: heightAt(x, z),
        scale,
        rotY: rng() * Math.PI * 2,
        // 木の種類はバイオームで決める（2330-map #9。雪=pine／青い森=cherry／
        // 秋の森・それ以外=oak）。ただし西海岸（x < -700）の木はヤシにする
        // （Biters Bay・Ruins Reef の浜辺のヤシ。2026-12-07・Barrier Bay 化）。
        ...(kind === "tree"
          ? { treeKind: x < -700 ? "palm" : treeKindForBiome(getBiome(x, z)) }
          : {}),
        ...(harvestMaterial
          ? { harvestMaterial, harvestAmount: effHarvestAmount }
          : {}),
        ...(propHp !== undefined ? { hp: propHp, maxHp: propHp } : {}),
      });
      placed++;
    }
  };
  // 合計 370 個（上限 500 個以下）。木 210 / 岩 64 / 車 16 / 低木 80。
  // 2026-12-07・Barrier Bay 化で増量（旧：木120・岩40・車12・低木50＝222個）。
  // 木・岩・車は InstancedMesh に集約されるため、ドローコールは増えない
  // （学校PCの描画負荷に注意。プロップ1個あたりのメッシュ数は変わらない）。
  // プロップHP（1502項目10）：木150/300（大きさ別）・岩150・車200・ブッシュ50。収穫1ヒットで50減り、
  // 0になると壊れて消える（木=3ヒットで27（小）/48（大）・岩=3ヒットで30素材・
  // 車=4ヒットで28素材。1102 #6）。低木は収穫対象外のためHPなし。
  placeProps("tree", 210, 0.8, 1.4, "wood", 10, 4);
  placeProps("rock", 40, 0.7, 1.6, "brick", 10, 4);
  // 岩の山際クラスター（2026-12-07。山の裾野に岩を集めて山らしさを出す。
  // 山の中心から半径の 90% 以内に決定的に置く。建物・POIとは重ならない
  // 位置を選んである。HP・収穫量は通常の岩と同じ）。
  for (const m of MOUNTAINS) {
    for (let k = 0; k < 5; k++) {
      const ang = (k / 5) * Math.PI * 2 + m.r * 0.01;
      const rad = m.r * (0.55 + rng() * 0.35);
      const x = m.x + Math.cos(ang) * rad;
      const z = m.z + Math.sin(ang) * rad;
      if (insideBuilding(x, z, 3)) continue;
      const scale = 0.7 + rng() * 0.9;
      props.push({
        kind: "rock",
        x,
        z,
        y: heightAt(x, z),
        scale,
        rotY: rng() * Math.PI * 2,
        harvestMaterial: "brick",
        harvestAmount: 10,
        hp: 150,
        maxHp: 150,
      });
    }
  }
  // 車は POI の近く（道路沿い）に多めに置くため、placeProps のランダム
  // 配置のあと、道路沿いに 4台追加する（合計16台。旧12台）。
  placeProps("car", 12, 0.9, 1.1, "metal", 15, 6);
  for (let k = 0; k < 4; k++) {
    const road = ROADS[k % ROADS.length];
    const seg = road.path[Math.floor(rng() * (road.path.length - 1))];
    const nxt = road.path[road.path.indexOf(seg) + 1];
    const t = rng();
    const x = seg.x + (nxt.x - seg.x) * t + (rng() * 2 - 1) * 4;
    const z = seg.z + (nxt.z - seg.z) * t + (rng() * 2 - 1) * 4;
    if (insideBuilding(x, z, 3)) continue;
    props.push({
      kind: "car",
      x: clamp(x, -950, 950),
      z: clamp(z, -950, 950),
      y: heightAt(x, z),
      scale: 0.9 + rng() * 0.2,
      rotY: Math.atan2(nxt.x - seg.x, nxt.z - seg.z) + (rng() - 0.5) * 0.4,
      harvestMaterial: "metal",
      harvestAmount: 7,
      hp: 200,
      maxHp: 200,
    });
  }
  // ブッシュは木材3/ヒット（仮置き・出典なし）・HP50で収穫できる（マップ #25）。
  placeProps("bush", 80, 0.7, 1.3, "wood", 3, 2);

  // ---- ルート出現位置: 120点。建物の周り・内部寄りに多め、野外にも散らす ----
  // （プローブ実測：70点だと武器51個で100人中17%しか武装できず、着地地点によっては最寄り武器まで437mあったため増量。建物寄り84点で各建物に約9個）
  const lootSpots: Vec3[] = [];
  const lootCount = 120;
  for (let i = 0; i < lootCount; i++) {
    let x: number;
    let z: number;
    if (i < 84 && buildings.length > 0) {
      // 建物寄り（内部〜周囲 10m）
      const b = buildings[Math.floor(rng() * buildings.length)];
      const ang = rng() * Math.PI * 2;
      const rad = rng() * (Math.max(b.w, b.d) / 2 + 10);
      x = b.x + Math.cos(ang) * rad;
      z = b.z + Math.sin(ang) * rad;
    } else {
      x = (rng() * 2 - 1) * 900;
      z = (rng() * 2 - 1) * 900;
    }
    x = clamp(x, -950, 950);
    z = clamp(z, -950, 950);
    lootSpots.push({ x, y: heightAt(x, z) + 0.5, z });
  }

  // ---- 宝箱スポット：POIごとに6〜10個（ボス拠点は8〜12個＋主棟に2個追加）
  // ＋2階建て以上の建物の2階（6割の棟に1個）＋野外40個＋ランドマーク各2個
  // ＝約170か所 ----
  // （2330-map #17。旧：POIごとに4〜8個＋野外15個＝約39〜63か所。
  // POIが12→14か所に増えたためスポット数も増える。
  // スポットごとの出現率50%はエンジン側の createGame で適用する。
  // ここでは候補スポットの位置だけ決める。2026-12-07 Team B：ボス拠点・
  // 2階スポットを追加。2階スポットの y は 2階の床面（地面＋3.2m）の上。）
  const chestSpots: Vec3[] = [];
  const placeChestInBuilding = (b: Building): void => {
    // 建物内部（回転を考慮したローカル座標）
    const lx = (rng() * 2 - 1) * (b.w / 2 - 1.5);
    const lz = (rng() * 2 - 1) * (b.d / 2 - 1.5);
    const cos = Math.cos(b.rotY);
    const sin = Math.sin(b.rotY);
    const x = clamp(b.x + lx * cos - lz * sin, -950, 950);
    const z = clamp(b.z + lx * sin + lz * cos, -950, 950);
    chestSpots.push({ x, y: heightAt(x, z) + 0.5, z });
  };
  for (const poi of pois) {
    const poiBuildings = buildings.filter((b) => b.poi === poi.name);
    if (poiBuildings.length === 0) continue;
    // ボス拠点は宝箱を多めにする（2026-12-07 Team B：8〜12個。
    // 通常POIは 6〜10個のまま）。
    const isBossPoi = BOSS_STRONGHOLDS[poi.name] !== undefined;
    const count = (isBossPoi ? 8 : 6) + Math.floor(rng() * 5); // 6..10 / 8..12
    for (let i = 0; i < count; i++) {
      placeChestInBuilding(
        poiBuildings[Math.floor(rng() * poiBuildings.length)],
      );
    }
    // ボス拠点の主棟（最大の建物）には宝箱を2個追加する（ボス部屋の報酬）。
    if (isBossPoi) {
      const biggest = poiBuildings.reduce((a, o) => (o.w * o.d > a.w * a.d ? o : a), poiBuildings[0]);
      placeChestInBuilding(biggest);
      placeChestInBuilding(biggest);
    }
  }
  // 2階建て以上の建物の2階に宝箱スポットを置く（2026-12-07 Team B：
  // 階段で上がれる2階に報酬を置く。6割の棟に1個。位置は階段の到着口の
  // 東側で、2階の床スラブの上（y = 地面 + 3.2 + 0.5）。到着口から
  // 約2.5mで、INTERACT_RANGE（2.5m＋余裕0.5m）に入る）。
  for (const b of buildings) {
    if (b.floors < 2) continue;
    if (rng() >= 0.6) continue;
    const layout = buildingInteriorLayout(b);
    if (!layout.stair) continue;
    const cos = Math.cos(b.rotY);
    const sin = Math.sin(b.rotY);
    const lx = layout.stair.lx + 2.2;
    const lz = -layout.stair.run / 2 - 1.2;
    const x = clamp(b.x + lx * cos - lz * sin, -950, 950);
    const z = clamp(b.z + lx * sin + lz * cos, -950, 950);
    chestSpots.push({ x, y: heightAt(b.x, b.z) + 3.2 + 0.5, z });
  }
  // ランドマーク各2個（ランドマーク周辺 ±10m）。
  for (const lm of LANDMARKS) {
    for (let i = 0; i < 2; i++) {
      const x = clamp(lm.x + (rng() * 2 - 1) * 10, -950, 950);
      const z = clamp(lm.z + (rng() * 2 - 1) * 10, -950, 950);
      chestSpots.push({ x, y: heightAt(x, z) + 0.5, z });
    }
  }
  // 野外40個。
  for (let i = 0; i < 40; i++) {
    const x = (rng() * 2 - 1) * 900;
    const z = (rng() * 2 - 1) * 900;
    chestSpots.push({ x, y: heightAt(x, z) + 0.5, z });
  }

  // ---- バス経路: マップの一端から対端への直線。ランダムな角度 ----
  // 2026-12-08 チケット cmxdxq5ea000vwus7sxt8xha3：端点は移動可能範囲
  // （fortniteEngine.ts の MAP_BOUND = 990）に合わせる。旧 1050 では
  // バスがマップ外を飛び、開始直後に降りたプレイヤーの座標が ±990 で
  // クランプされて狙った着地点からずれていた。990 でも対端まで
  // 1980m を横切るため、バスの横断自体は変わらない。
  const busAngle = rng() * Math.PI * 2;
  const bx = Math.cos(busAngle);
  const bz = Math.sin(busAngle);
  const busFrom: Vec3 = { x: -bx * 990, y: 0, z: -bz * 990 };
  const busTo: Vec3 = { x: bx * 990, y: 0, z: bz * 990 };

  return {
    seed,
    size: SIZE,
    half: HALF,
    heightAt,
    props,
    buildings,
    pois,
    // Team B との共有データ（2330-map #4・#7）。呼び出し側が書き換えても
    // 次の createWorld に影響しないようコピーを返す。
    landmarks: LANDMARKS.map((l) => ({ ...l })),
    roads: ROADS.map((r) => ({ ...r, path: r.path.map((p) => ({ ...p })) })),
    bridges: BRIDGES.map((b) => ({ ...b })),
    lakes: LAKES.map((l) => ({ ...l })),
    rivers: RIVERS.map((r) => ({ ...r, path: r.path.map((p) => ({ ...p })) })),
    lootSpots,
    chestSpots,
    busFrom,
    busTo,
  };
}

/**
 * 中心を原点とする半径 maxR の円内に一様ランダムな点を返す。
 * y はその地点の地面の高さ。
 */
export function randomPointInCircle(world: World, rng: () => number, maxR: number): Vec3 {
  const r = Math.min(Math.max(maxR, 0), world.half);
  const dist = r * Math.sqrt(rng());
  const ang = rng() * Math.PI * 2;
  const x = Math.cos(ang) * dist;
  const z = Math.sin(ang) * dist;
  return { x, y: world.heightAt(x, z), z };
}
