// フォートナイト（3Dバトルロイヤル）の地形生成。
// three に依存しない純粋ロジック＋データのみ。
// 座標系: X/Z が水平面、Y が上。マップは 2000x2000（中心 0,0、半辺 1000）。
// heightAt はハイトマップ（値ノイズ＋スムージング済みグリッド）の
// バイリニア補間で滑らかに返す。マップ端は低くして海／崖扱い。
import { mulberry32 } from "./fortniteTypes";
import type {
  Building,
  BuildingKind,
  PoiDef,
  Prop,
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

/**
 * ハイトマップを生成する。
 * 1) fBm で起伏を作る（高さ 2〜20m）。
 * 2) 3x3 ボックスブラーを3回かけてスムージングする。
 * 3) マップ端（|x| or |z| が 650m 以遠）で高さを 1m へ緩やかに落とし、
 *    海／崖にする（落差が急にならないよう 350m かけて落とす）。
 * 4) 0〜30m にクランプする。
 */
function buildHeightGrid(seed: number): number[][] {
  const grid: number[][] = [];
  for (let j = 0; j < GRID_N; j++) {
    const row: number[] = new Array(GRID_N);
    const z = -HALF + j * GRID_STEP;
    for (let i = 0; i < GRID_N; i++) {
      const x = -HALF + i * GRID_STEP;
      row[i] = 2 + fbm(x, z, seed) * 18;
    }
    grid.push(row);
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
  // 端を低くする（海／崖）。
  for (let j = 0; j < GRID_N; j++) {
    const z = -HALF + j * GRID_STEP;
    for (let i = 0; i < GRID_N; i++) {
      const x = -HALF + i * GRID_STEP;
      const edge = Math.max(Math.abs(x), Math.abs(z)) / HALF;
      const t = smoothstep((edge - 0.65) / 0.35);
      grid[j][i] = clamp(grid[j][i] * (1 - t) + 1 * t, 0, 30);
    }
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
 * POI定義（2026-11-25・POI班。設計書項目1）。
 * 6か所に絞る（設計値。本家の18か所はマップ2000×2000・宝箱密度の都合で多すぎる）。
 * kinds はそのPOIで使う建物テンプレートの候補（配置時にここから選ぶ）。
 */
const POI_DEFS: {
  name: string;
  theme: string;
  accent: string;
  kinds: BuildingKind[];
}[] = [
  { name: "デーモン・ドウジョウ", theme: "道場・高台", accent: "#c0392b", kinds: ["tower", "house", "house"] },
  { name: "シー・ポートシティ", theme: "港町", accent: "#2f6fd0", kinds: ["warehouse", "house", "house", "shop"] },
  { name: "マジック・モッセス", theme: "森の集落", accent: "#2e7d32", kinds: ["house", "house", "shop"] },
  { name: "キャニオン・クロッシング", theme: "渓谷の商店街", accent: "#e67e22", kinds: ["shop", "shop", "house"] },
  { name: "ホープフル・ハイツ", theme: "丘の住宅", accent: "#f1c40f", kinds: ["house", "house", "house"] },
  { name: "シャイニング・スパン", theme: "大橋と詰所", accent: "#8e44ad", kinds: ["tower", "house", "shop"] },
];

/** POI同士の最小距離（m。設計書の配置ルール：300m以上離す）。 */
const POI_MIN_DIST = 300;
/** POI中心から建物を置く半径（m。設計書の配置ルール：60〜120m）。 */
const POI_BUILDING_RADIUS_MIN = 60;
const POI_BUILDING_RADIUS_MAX = 120;
/** POIあたりの建物数（設計書の配置ルール：3〜6棟）。 */
const POI_BUILDING_MIN = 3;
const POI_BUILDING_MAX = 6;
/** 建物同士の最小の隙間（m。旧配置と同じ 15m）。 */
const BUILDING_GAP = 15;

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

  // ---- POI（6か所。中心同士は300m以上離す） ----
  const pois: PoiDef[] = [];
  for (const def of POI_DEFS) {
    let x = 0;
    let z = 0;
    let placed = false;
    for (let attempt = 0; attempt < 200 && !placed; attempt++) {
      x = (rng() * 2 - 1) * 700;
      z = (rng() * 2 - 1) * 700;
      let ok = true;
      for (const p of pois) {
        if (Math.hypot(x - p.x, z - p.z) < POI_MIN_DIST) {
          ok = false;
          break;
        }
      }
      if (ok) placed = true;
    }
    // 200回で置けなければ最後の候補をそのまま使う（6か所・1400×1400ではまず起きない）。
    pois.push({ name: def.name, x, z, accent: def.accent, theme: def.theme });
  }

  // ---- 建物：POIごとに3〜6棟、POI中心から半径60〜120mに置く ----
  // フェーズA＝見た目＋ルート配置のみ（当たり判定なし。壁はすり抜けられる）。
  // 1棟あたりの箱数は少なくする（階数分の箱＋屋根＋看板＋段差1個。学校PCの描画負荷に注意）。
  const buildings: Building[] = [];
  for (let pi = 0; pi < POI_DEFS.length; pi++) {
    const def = POI_DEFS[pi];
    const poi = pois[pi];
    const count =
      POI_BUILDING_MIN +
      Math.floor(rng() * (POI_BUILDING_MAX - POI_BUILDING_MIN + 1)); // 3..6
    for (let attempt = 0; attempt < 200 && buildings.filter((b) => b.poi === poi.name).length < count; attempt++) {
      const kind = def.kinds[Math.floor(rng() * def.kinds.length)];
      const spec = buildingSpecForKind(kind, rng);
      const h =
        spec.floors === 1 ? 6 + rng() * 2 : spec.floors === 2 ? 8 + rng() * 2 : 10 + rng() * 2;
      const ang = rng() * Math.PI * 2;
      const rad =
        POI_BUILDING_RADIUS_MIN +
        rng() * (POI_BUILDING_RADIUS_MAX - POI_BUILDING_RADIUS_MIN);
      const x = clamp(poi.x + Math.cos(ang) * rad, -950, 950);
      const z = clamp(poi.z + Math.sin(ang) * rad, -950, 950);
      const r = Math.hypot(spec.w, spec.d) / 2;
      let ok = true;
      for (const b of buildings) {
        const dx = x - b.x;
        const dz = z - b.z;
        if (Math.hypot(dx, dz) < r + buildingRadius(b) + BUILDING_GAP) {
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
        rotY: rng() * Math.PI * 2,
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
      // プロップHP（1502項目10）：収穫対象（木・岩・車）だけHPを持つ。
      const propHp =
        kind === "tree" ? 150 : kind === "rock" ? 150 : kind === "car" ? 200 : undefined;
      const scale = scaleLo + rng() * (scaleHi - scaleLo);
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
        ...(harvestMaterial
          ? { harvestMaterial, harvestAmount: effHarvestAmount }
          : {}),
        ...(propHp !== undefined ? { hp: propHp, maxHp: propHp } : {}),
      });
      placed++;
    }
  };
  // 合計 222 個（上限 250 個以下）。木 120 / 岩 40 / 車 12 / 低木 50。
  // プロップHP（1502項目10）：木150・岩150・車200。収穫1ヒットで50減り、
  // 0になると壊れて消える（木=3ヒットで27（小）/48（大）・岩=3ヒットで30素材・
  // 車=4ヒットで28素材。1102 #6）。低木は収穫対象外のためHPなし。
  placeProps("tree", 120, 0.8, 1.4, "wood", 10, 4);
  placeProps("rock", 40, 0.7, 1.6, "brick", 10, 4);
  placeProps("car", 12, 0.9, 1.1, "metal", 15, 6);
  placeProps("bush", 50, 0.7, 1.3, undefined, undefined, 2);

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

  // ---- 宝箱スポット：POIごとに4〜8個＋野外15個＝約50か所 ----
  // （設計書項目2。旧15か所から増やす。スポットごとの出現率50%は
  // エンジン側の createGame で適用する。ここでは候補スポットの位置だけ決める。）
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
    const count = 4 + Math.floor(rng() * 5); // 4..8
    for (let i = 0; i < count; i++) {
      placeChestInBuilding(
        poiBuildings[Math.floor(rng() * poiBuildings.length)],
      );
    }
  }
  while (chestSpots.length < 15) {
    // POIが1つも建物を持てなかった場合の保険（まず起きない）。
    const x = (rng() * 2 - 1) * 900;
    const z = (rng() * 2 - 1) * 900;
    chestSpots.push({ x, y: heightAt(x, z) + 0.5, z });
  }
  // 野外15個。
  for (let i = 0; i < 15; i++) {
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
