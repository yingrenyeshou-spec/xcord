// フォートナイト（3Dバトルロイヤル）の地形生成。
// three に依存しない純粋ロジック＋データのみ。
// 座標系: X/Z が水平面、Y が上。マップは 2000x2000（中心 0,0、半辺 1000）。
// heightAt はハイトマップ（値ノイズ＋スムージング済みグリッド）の
// バイリニア補間で滑らかに返す。マップ端は低くして海／崖扱い。
import { mulberry32 } from "./fortniteTypes";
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

/** 値ノイズのオクターブ: [セルサイズ(m), 重み]。 */
const OCTAVES: [number, number][] = [
  [500, 0.65],
  [250, 0.25],
  [125, 0.1],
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
 * バイオーム判定（2330-map #9・Team B と同じ数値で実装する純粋関数）。
 * 境界は直線ではなく決定的なうねり付き（2026-11-27・マップ地形改善。
 * 本家のバイオーム境界は直線ではなく自然な曲線のため）。うねりは
 * ±70m・波長約260m。判定の順番は従来通り（重なる場所は先のルールが勝つ。
 * 例：北東は snow）。
 * fortniteWorld.ts の getBiome と数値・順番を完全に一致させること。
 */
export function getBiome(x: number, z: number): BiomeKind {
  if (z < -500 + (smoothNoise1(x / 260, 11) - 0.5) * 140) return "snow";
  if (x > 500 + (smoothNoise1(z / 260, 23) - 0.5) * 140) return "cherry";
  if (z > 550 + (smoothNoise1(x / 260, 37) - 0.5) * 140) return "desert";
  return "grass";
}

/** バイオームごとの木の種類（2330-map #9。雪＝松、桜＝桜の木、南＝ヤシ、それ以外＝樫）。 */
function treeKindForBiome(biome: BiomeKind): TreeKind {
  switch (biome) {
    case "snow":
      return "pine";
    case "cherry":
      return "cherry";
    case "desert":
      return "palm";
    default:
      return "oak";
  }
}

/**
 * POI定義（2330-map #1・#2・#3。現行シーズン「Treasure Hunters / Crossbones Isle」の12か所）。
 * 位置は固定座標（毎試合ランダムにしない）。2000×2000マップ内に分散し、
 * POI同士は250m以上離す（最短は約250m。プローブで全ペアを検証する）。
 * kinds はそのPOIで使う建物テンプレートの候補（配置時にここから選ぶ）。
 */
const POI_DEFS: {
  name: string;
  theme: string;
  accent: string;
  x: number;
  z: number;
  kinds: BuildingKind[];
}[] = [
  { name: "Rubber Resort", theme: "リゾート", accent: "#f39c12", x: -700, z: -650, kinds: ["house", "house", "shop"] },
  { name: "The Chest", theme: "宝の山", accent: "#d4af37", x: -250, z: -700, kinds: ["warehouse", "house", "shop"] },
  { name: "Loot Lagoon", theme: "ラグーン", accent: "#2f6fd0", x: 250, z: -650, kinds: ["house", "house", "shop"] },
  { name: "Fortune's Fort", theme: "砦", accent: "#c0392b", x: 650, z: -550, kinds: ["tower", "house", "house"] },
  { name: "Lantern Landing", theme: "提灯の集落", accent: "#ff7043", x: -650, z: -150, kinds: ["house", "shop", "shop"] },
  { name: "Arlong Park", theme: "公園", accent: "#2e7d32", x: -100, z: -250, kinds: ["house", "house", "shop"] },
  { name: "Cursed Cavern", theme: "呪いの洞窟", accent: "#8e44ad", x: 550, z: -100, kinds: ["tower", "house", "warehouse"] },
  { name: "The $.$. Rocky", theme: "岩場", accent: "#7f8c8d", x: -600, z: 350, kinds: ["house", "house", "tower"] },
  { name: "Windmill Village", theme: "風車の村", accent: "#f1c40f", x: 0, z: 150, kinds: ["house", "house", "shop"] },
  { name: "Loguetown", theme: "港町", accent: "#16a085", x: 600, z: 300, kinds: ["house", "shop", "warehouse"] },
  { name: "Plunder Port", theme: "略奪港", accent: "#2980b9", x: -250, z: 650, kinds: ["warehouse", "house", "shop"] },
  { name: "Busy Bay", theme: "にぎやかな湾", accent: "#e91e63", x: 400, z: 700, kinds: ["house", "house", "shop"] },
];

/** ランドマーク（2330-map #4。現行シーズンの無名ランドマーク5か所・固定位置）。 */
const LANDMARKS: LandmarkDef[] = [
  { name: "Baratie", x: 140, z: -420, kind: "boat" },
  { name: "Giant's Battlefield", x: 350, z: 450, kind: "field" },
  { name: "The Salty Skull", x: -880, z: 0, kind: "skull" },
  { name: "Henry", x: 750, z: 50, kind: "turtle" },
  { name: "Boogie Boat", x: -80, z: 880, kind: "boat" },
];

/**
 * 道路（2330-map #7。南北・東西の幹線道路3本のポリライン。描画は Team B）。
 * R1 南北（西側・湖Aを渡る）／R2 東西（中央・Windmill Village を通る）／
 * R3 南北〜東西（東側・湖Cを渡る）。
 */
const ROADS: RoadDef[] = [
  {
    width: 8,
    path: [
      { x: -250, z: -850 },
      { x: -100, z: -500 },
      { x: -100, z: 0 },
      { x: -150, z: 400 },
      { x: -250, z: 850 },
    ],
  },
  {
    width: 8,
    path: [
      { x: -850, z: -150 },
      { x: -400, z: -100 },
      { x: 0, z: 150 },
      { x: 400, z: 200 },
      { x: 850, z: 300 },
    ],
  },
  {
    width: 7,
    path: [
      { x: 300, z: -850 },
      { x: 400, z: -550 },
      { x: 550, z: -300 },
      { x: 820, z: -300 },
      { x: 900, z: -100 },
    ],
  },
];

/** 橋（2330-map #7。湖を渡る2か所。rotY=0 で長軸が Z 軸方向。描画は Team B）。 */
const BRIDGES: BridgeDef[] = [
  { x: -100, z: -500, rotY: 0, length: 170, width: 8 },
  { x: 820, z: -300, rotY: Math.PI / 2, length: 200, width: 8 },
];

/**
 * 湖（2330-map #5 関連・Team B との共有契約。3か所の固定位置）。
 * 地形高さは楕円の内側で約 0.5m まで下げる（buildHeightGrid）。
 * POI中心からは250m以上離す（POIの平坦化と干渉しないため）。
 */
const LAKES: Array<{ x: number; z: number; rx: number; rz: number }> = [
  { x: 0, z: -500, rx: 100, rz: 70 },
  { x: -350, z: 100, rx: 90, rz: 80 },
  { x: 820, z: -300, rx: 80, rz: 70 },
];

/**
 * 山（2026-11-27・マップ地形改善。本家 Ch.1 の山地を模した4つの山塊）。
 * 平頂ガウス型：半径の 55% までは頂上高さそのまま、外側 45% で
 * なだらかに裾へ落ちる（外縁の傾斜は最大で約 0.7＝崖に近い急斜面）。
 * 頂上は base 高さ＋h で約 50〜70m（本家の山は約 50〜100m）。
 * 位置は POI 中心から 200m 以上、湖・川・道路からも離してある。
 */
const MOUNTAINS: Array<{ x: number; z: number; r: number; h: number; name: string }> = [
  { x: -850, z: 550, r: 160, h: 42, name: "Mt. West" },
  { x: 850, z: -750, r: 150, h: 46, name: "Mt. East" },
  { x: 150, z: 520, r: 170, h: 40, name: "Mt. South" },
  { x: -450, z: -800, r: 120, h: 44, name: "Mt. North" },
];

/**
 * 川（2026-11-27・マップ地形改善。本家 Ch.1 の水系を模した3本）。
 * 湖から海へ流れる：R1 は湖A→北の海、R2 は湖B→西の海、R3 は湖C→東の海。
 * 地形は川沿いを約 0.3m まで掘り下げ、Team B が水面を描く（buildWater）。
 * 道路・POI・山とは交わらない（最短：R1 と The Chest 267m、R2 と Lantern Landing 250m）。
 */
const RIVERS: RiverDef[] = [
  {
    width: 12,
    path: [
      { x: 0, z: -500 },
      { x: 40, z: -650 },
      { x: -30, z: -800 },
      { x: 0, z: -1000 },
    ],
  },
  {
    width: 12,
    path: [
      { x: -350, z: 100 },
      { x: -550, z: 120 },
      { x: -750, z: 80 },
      { x: -1000, z: 100 },
    ],
  },
  {
    width: 10,
    path: [
      { x: 820, z: -300 },
      { x: 920, z: -320 },
      { x: 1000, z: -300 },
    ],
  },
];

/**
 * POIの地形特徴（2026-11-27・マップ地形改善。POIごとに地形の個性を付ける）。
 * bump＝平頂の丘（山と同じ形）、dish＝窪み（h は負。中心で h m 下がる）。
 * 砦は丘の上、ラグーンは窪地、洞窟は小高い丘にある。
 */
const POI_FEATURES: Array<{ x: number; z: number; r: number; h: number; kind: "bump" | "dish" }> = [
  { x: 650, z: -550, r: 130, h: 9, kind: "bump" }, // Fortune's Fort の台地
  { x: 250, z: -650, r: 150, h: -3, kind: "dish" }, // Loot Lagoon の窪地
  { x: 550, z: -100, r: 110, h: 7, kind: "bump" }, // Cursed Cavern の丘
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
 * 5) マップ端（|x| or |z| が 650m 以遠）で高さを 1m へ緩やかに落とし、
 *    海／崖にする（落差が急にならないよう 350m かけて落とす）。
 * 6) 川沿いを約 0.3m まで掘り下げる（2026-11-27。幅の外側 36m でなだらかに繋ぐ）。
 * 7) 山・POIの地形特徴を載せる（2026-11-27。4つの山塊＋砦の台地＋
 *    ラグーンの窪地＋洞窟の丘。端の落とし込みの後に載せるため潰されない）。
 * 8) POI周辺を比較的平坦に保つ（POI中心から半径 50m は中心の高さに揃え、
 *    90m までなだらかに繋ぐ。移動・ボット経路を壊さないため）。
 * 9) 0〜80m にクランプする（2026-11-27。旧 0〜40m。山の頂上は約 50〜70m）。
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
  // 端を低くする（海／崖）。
  for (let j = 0; j < GRID_N; j++) {
    const z = -HALF + j * GRID_STEP;
    for (let i = 0; i < GRID_N; i++) {
      const x = -HALF + i * GRID_STEP;
      const edge = Math.max(Math.abs(x), Math.abs(z)) / HALF;
      const t = smoothstep((edge - 0.65) / 0.35);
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
  // 山・POIの地形特徴（2026-11-27・マップ地形改善）。端の落とし込みの
  // 後に載せる（端で潰されないため）。POI平坦化の前に載せる
  // （砦の台地の中心高さが平坦化の基準になる）。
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
  // 90m までなだらかに繋ぐ。湖とは250m以上離れているため干渉しない。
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

/** POIあたりの建物数（設計書の配置ルール：3〜6棟）。 */
const POI_BUILDING_MIN = 3;
const POI_BUILDING_MAX = 6;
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

  // ---- POI（12か所。2330-map #1・#2。固定座標で毎試合同じ。ランダム配置はしない） ----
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
      Math.floor(rng() * (POI_BUILDING_MAX - POI_BUILDING_MIN + 1)); // 3..6
    // 街路：POI中心を通り、最寄りの幹線道路と平行な直線。dir=街路方向、perp=街路の法線。
    const dir = nearestRoadDir(poi.x, poi.z);
    const perp = { x: -dir.dz, z: dir.dx };
    let placedCount = 0;
    for (let attempt = 0; attempt < 200 && placedCount < count; attempt++) {
      const kind = def.kinds[Math.floor(rng() * def.kinds.length)];
      const spec = buildingSpecForKind(kind, rng);
      const h =
        spec.floors === 1 ? 6 + rng() * 2 : spec.floors === 2 ? 8 + rng() * 2 : 10 + rng() * 2;
      // 街路沿いの位置：街路方向に -44〜+44m、街路から 13〜18m 離れた両側のどちらか。
      const along = -44 + rng() * 88;
      const side = rng() < 0.5 ? 1 : -1;
      const off = 13 + rng() * 5;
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
        // 木の種類はバイオームで決める（2330-map #9。雪=pine／桜=cherry／南=palm／それ以外=oak）。
        ...(kind === "tree" ? { treeKind: treeKindForBiome(getBiome(x, z)) } : {}),
        ...(harvestMaterial
          ? { harvestMaterial, harvestAmount: effHarvestAmount }
          : {}),
        ...(propHp !== undefined ? { hp: propHp, maxHp: propHp } : {}),
      });
      placed++;
    }
  };
  // 合計 222 個（上限 250 個以下）。木 120 / 岩 40 / 車 12 / 低木 50。
  // プロップHP（1502項目10）：木150/300（大きさ別）・岩150・車200・ブッシュ50。収穫1ヒットで50減り、
  // 0になると壊れて消える（木=3ヒットで27（小）/48（大）・岩=3ヒットで30素材・
  // 車=4ヒットで28素材。1102 #6）。低木は収穫対象外のためHPなし。
  placeProps("tree", 120, 0.8, 1.4, "wood", 10, 4);
  placeProps("rock", 40, 0.7, 1.6, "brick", 10, 4);
  placeProps("car", 12, 0.9, 1.1, "metal", 15, 6);
  // ブッシュは木材3/ヒット（仮置き・出典なし）・HP50で収穫できる（マップ #25）。
  placeProps("bush", 50, 0.7, 1.3, "wood", 3, 2);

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

  // ---- 宝箱スポット：POIごとに6〜10個＋野外40個＋ランドマーク各2個＝約150か所 ----
  // （2330-map #17。旧：POIごとに4〜8個＋野外15個＝約39〜63か所。
  // スポットごとの出現率50%はエンジン側の createGame で適用する。
  // ここでは候補スポットの位置だけ決める。）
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
    const count = 6 + Math.floor(rng() * 5); // 6..10
    for (let i = 0; i < count; i++) {
      placeChestInBuilding(
        poiBuildings[Math.floor(rng() * poiBuildings.length)],
      );
    }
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
  const busAngle = rng() * Math.PI * 2;
  const bx = Math.cos(busAngle);
  const bz = Math.sin(busAngle);
  const busFrom: Vec3 = { x: -bx * 1050, y: 0, z: -bz * 1050 };
  const busTo: Vec3 = { x: bx * 1050, y: 0, z: bz * 1050 };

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
