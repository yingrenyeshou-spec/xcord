// フォートナイト（3Dバトルロイヤル）の地形生成。
// three に依存しない純粋ロジック＋データのみ。
// 座標系: X/Z が水平面、Y が上。マップは 2000x2000（中心 0,0、半辺 1000）。
// heightAt はハイトマップ（値ノイズ＋スムージング済みグリッド）の
// バイリニア補間で滑らかに返す。マップ端は低くして海／崖扱い。
import { mulberry32 } from "./fortniteTypes";
import type { Building, Prop, Vec3, World } from "./fortniteTypes";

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

/** 建物の外接円半径（重なり判定用）。 */
function buildingRadius(b: Building): number {
  return Math.hypot(b.w, b.d) / 2;
}

export function createWorld(seed: number): World {
  const rng = mulberry32(seed ^ 0x9e3779b9);
  const grid = buildHeightGrid(seed);
  const heightAt = makeHeightAt(grid);

  // ---- 建物: 8〜10軒、箱型、重ならないように散らばせる ----
  const buildingCount = 8 + Math.floor(rng() * 3); // 8..10
  const buildings: Building[] = [];
  for (let attempt = 0; attempt < 400 && buildings.length < buildingCount; attempt++) {
    const w = 8 + rng() * 8; // 8〜16m
    const d = 8 + rng() * 8; // 8〜16m
    const floors = rng() < 0.5 ? 1 : 2;
    const h = floors === 1 ? 6 + rng() * 2 : 8 + rng() * 2; // 1階 6〜8m、2階 8〜10m
    const x = (rng() * 2 - 1) * 850;
    const z = (rng() * 2 - 1) * 850;
    const r = Math.hypot(w, d) / 2;
    let ok = true;
    for (const b of buildings) {
      const dx = x - b.x;
      const dz = z - b.z;
      if (Math.hypot(dx, dz) < r + buildingRadius(b) + 15) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    buildings.push({ x, z, w, d, h, rotY: rng() * Math.PI * 2, floors });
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
      props.push({
        kind,
        x,
        z,
        y: heightAt(x, z),
        scale: scaleLo + rng() * (scaleHi - scaleLo),
        rotY: rng() * Math.PI * 2,
        ...(harvestMaterial ? { harvestMaterial, harvestAmount } : {}),
      });
      placed++;
    }
  };
  // 合計 222 個（上限 250 個以下）。木 120 / 岩 40 / 車 12 / 低木 50。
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

  // ---- 宝箱スポット: 15点。各建物に1個ずつ＋残りを野外に ----
  const chestSpots: Vec3[] = [];
  for (const b of buildings) {
    if (chestSpots.length >= 15) break;
    // 建物内部（回転を考慮したローカル座標）
    const lx = (rng() * 2 - 1) * (b.w / 2 - 1.5);
    const lz = (rng() * 2 - 1) * (b.d / 2 - 1.5);
    const cos = Math.cos(b.rotY);
    const sin = Math.sin(b.rotY);
    const x = clamp(b.x + lx * cos - lz * sin, -950, 950);
    const z = clamp(b.z + lx * sin + lz * cos, -950, 950);
    chestSpots.push({ x, y: heightAt(x, z) + 0.5, z });
  }
  while (chestSpots.length < 15) {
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
