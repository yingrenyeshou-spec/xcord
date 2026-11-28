// フォートナイト・ワールド描画ビルダー（Team D：地形・建物・宝箱）。
//
// FortniteGame.tsx / fortniteEngine.ts / fortniteTypes.ts は他班編集中の
// ため直接編集しない。このファイルは three に依存しない純粋な型＋
// ビルダー関数だけを置く。three 本体はトップレベル import しない
// （FortniteGame.tsx:5 の「three は動的 import のみ」ルールを守るため）。
// 呼び出し側が動的 import した three モジュールを第1引数で渡す。
//   const THREE = await import("three");
//   const terrain = buildTerrainMesh(THREE, world);
// 数値（耐久・ダメージ・ルート抽選）には一切触らない。見た目のみ。
import type * as ThreeModule from "three";
import type {
  BiomeKind,
  BridgeDef,
  Building,
  Chest,
  LandmarkDef,
  RoadDef,
  Vec3,
  World,
} from "./fortniteTypes";

/** 呼び出し側から渡される three モジュール。 */
export type ThreeNS = typeof ThreeModule;

/** 位置ハッシュ（決定的な見た目のばらつき用。Math.random は使わない）。 */
export function hash2i(ix: number, iz: number, seed: number): number {
  let h = Math.imul(ix | 0, 374761393) ^ Math.imul(iz | 0, 668265263) ^ Math.imul(seed | 0, 974634);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

// ---------------------------------------------------------------------------
// バイオーム（2330-map #9）
// ---------------------------------------------------------------------------

/**
 * バイオーム判定。Team A の fortniteTerrain.ts の getBiome と同じ数値・
 * 同じ順番（重なる場所は先のルールが勝つ）。並行作業のため import
 * ではなくローカル実装とする（fortniteTypes.ts の BiomeKind の注釈参照）。
 *   z < -500 → 'snow'、x > 500 → 'cherry'、z > 550 → 'desert'、それ以外 → 'grass'
 * 2026-11-27：境界は直線ではなく決定的なうねり付き（±70m・波長約260m。
 * fortniteTerrain.ts と数値・順番を完全に一致させること）。
 */
export type FortniteBiome = BiomeKind;
/** 0..1 にクランプするスムーズステップ（バイオーム境界のうねり用）。 */
function smoothstepLocal(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}
/** 1次元ハッシュ（fortniteTerrain.ts の hash1 と同じ）。 */
function hash1Local(n: number, seed: number): number {
  let h = Math.imul((n | 0) + Math.imul(seed | 0, 374761393), 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
/** 1次元スムーズノイズ（fortniteTerrain.ts の smoothNoise1 と同じ）。 */
function smoothNoise1Local(x: number, seed: number): number {
  const ix = Math.floor(x);
  const fx = x - ix;
  const a = hash1Local(ix, seed);
  const b = hash1Local(ix + 1, seed);
  return a + (b - a) * smoothstepLocal(fx);
}
export function getBiome(x: number, z: number): BiomeKind {
  if (z < -500 + (smoothNoise1Local(x / 260, 11) - 0.5) * 140) return "snow";
  if (x > 500 + (smoothNoise1Local(z / 260, 23) - 0.5) * 140) return "cherry";
  if (z > 550 + (smoothNoise1Local(x / 260, 37) - 0.5) * 140) return "desert";
  return "grass";
}

// ---------------------------------------------------------------------------
// 地形
// ---------------------------------------------------------------------------

/**
 * 地形の頂点カラー分類。現行 FortniteGame.tsx:1470-1486 の閾値は
 * 二重に到達不能（h > 55 は heightAt の上限 30 を超える／h > 28 は
 * 実測の最大高さ 17.7m を超える／slope > 3.5 は実測の最大 0.27 を
 * 大きく超える）ため、現行の地形は砂（h<1.5）と草の2色しか出ない。
 * ここでは実測の分布に合わせた閾値を使う。slope は 16m 間隔の
 * 高さ差の和 |h(x+16)-h| + |h(z+16)-h|（実測：最大 約1.0〜1.7、
 * p99 約0.9〜1.3、p90 約0.7〜0.9、中央値 約0.3〜0.4。seed で多少変わる）。
 * バイオームで色を切り替える（2330-map #9）：雪＝白、桜＝淡いピンクの
 * 地面、砂漠＝砂色、それ以外＝現行の緑。急斜面・高所はバイオームに
 * かかわらず岩・土にする。2026-11-27：山の頂上（約 50〜70m）は雪冠
 * （h > 52 かつ slope <= 0.75 のとき snow）。
 */
export type TerrainColorKind =
  | "sand"
  | "grass"
  | "grass2"
  | "dirt"
  | "rock"
  | "snow"
  | "cherry"
  | "desert";
export function terrainColorKind(h: number, slope: number, biome: BiomeKind = "grass"): TerrainColorKind {
  if (h < 2.2) return "sand";
  // 雪冠（2026-11-27。山の頂上は約 50〜70m。なだらかな高所は雪、急斜面は岩）。
  if (h > 52 && slope <= 0.75) return "snow";
  if (slope > 1.0 || h > 24) return "rock";
  if (slope > 0.75 || h > 16) return "dirt";
  if (biome === "snow") return "snow";
  if (biome === "cherry") return "cherry";
  if (biome === "desert") return "desert";
  // 草は2色を市松に混ぜて平坦な単色を避ける（位置は呼び出し側で決める）。
  return "grass";
}

export const TERRAIN_COLORS: Record<TerrainColorKind, [number, number, number]> = {
  sand: [0.85, 0.76, 0.48],
  grass: [0.36, 0.64, 0.27],
  grass2: [0.44, 0.71, 0.33],
  dirt: [0.54, 0.42, 0.27],
  rock: [0.55, 0.55, 0.55],
  snow: [0.92, 0.93, 0.96],
  cherry: [0.9, 0.76, 0.8],
  desert: [0.86, 0.75, 0.5],
};

export interface TerrainStats {
  minH: number;
  maxH: number;
  /** 起伏（maxH - minH）。Team D の目安は 8m 以上。 */
  relief: number;
  meanH: number;
  segments: number;
  vertexCount: number;
  triangleCount: number;
  /** 色分類の内訳（頂点数）。 */
  colorCounts: Record<TerrainColorKind, number>;
  /** バイオーム別の頂点数（2330-map #9）。 */
  biomeCounts: Record<BiomeKind, number>;
  /** 湖面の数（2330-map #5。海は常時1面）。 */
  lakeCount: number;
  /** 道路の区間数（2330-map #7）。 */
  roadSegments: number;
  /** 橋の数（2330-map #7）。 */
  bridgeCount: number;
  /** ランドマークの数（2330-map #4）。 */
  landmarkCount: number;
}

/** heightAt をグリッドでサンプリングした起伏統計（描画なし・純粋関数）。 */
export function sampleTerrainStats(world: World, step = 50): TerrainStats {
  let minH = Infinity;
  let maxH = -Infinity;
  let sum = 0;
  let n = 0;
  for (let x = -world.half; x <= world.half; x += step) {
    for (let z = -world.half; z <= world.half; z += step) {
      const h = world.heightAt(x, z);
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
      sum += h;
      n++;
    }
  }
  return {
    minH,
    maxH,
    relief: maxH - minH,
    meanH: sum / Math.max(1, n),
    segments: 0,
    vertexCount: n,
    triangleCount: 0,
    colorCounts: { sand: 0, grass: 0, grass2: 0, dirt: 0, rock: 0, snow: 0, cherry: 0, desert: 0 },
    biomeCounts: { snow: 0, cherry: 0, grass: 0, desert: 0 },
    lakeCount: (world.lakes ?? []).length,
    roadSegments: (world.roads ?? []).reduce((a, r) => a + Math.max(0, (r.path ?? []).length - 1), 0),
    bridgeCount: (world.bridges ?? []).length,
    landmarkCount: (world.landmarks ?? []).length,
  };
}

export interface TerrainBuildResult {
  /** 地形メッシュ（PlaneGeometry を heightAt で変形＋頂点カラー）。 */
  mesh: InstanceType<ThreeNS["Mesh"]>;
  stats: TerrainStats;
}

/** 海面の高さ（m。地形の端は高さ 1m まで落ちるため、その直上に置く）。 */
export const SEA_LEVEL_Y = 1.02;

export interface WaterBuildStats {
  /** 海面あり（常時1面）。 */
  ocean: boolean;
  lakeCount: number;
  /** 川の水面の数（2026-11-27・マップ地形改善）。 */
  riverCount: number;
}

export interface WaterBuildResult {
  group: InstanceType<ThreeNS["Group"]>;
  stats: WaterBuildStats;
}

/**
 * 水面を作る（2330-map #5・#6。泳ぎの仕組みは次ラウンド送りで、見た目のみ）。
 * 島の周囲に 4200×4200m の海面を y=1.02 に描き（島の端まで届く）、
 * Team A の world.lakes（地形は約0.5mまで下げ済み）の位置に湖面を描く。
 * world.lakes が無ければ海面だけを作る（防御的に ?? []）。
 * 海面・湖面とも1枚の大きな面で、ドローコールは湖の数＋1だけ。
 */
export function buildWater(
  THREE: ThreeNS,
  world: World,
): WaterBuildResult {
  const group = new THREE.Group();
  group.name = "water";
  const oceanGeo = new THREE.PlaneGeometry(4200, 4200);
  oceanGeo.rotateX(-Math.PI / 2);
  const ocean = new THREE.Mesh(
    oceanGeo,
    new THREE.MeshLambertMaterial({
      color: 0x2b7fc4,
      transparent: true,
      opacity: 0.9,
    }),
  );
  ocean.position.y = SEA_LEVEL_Y;
  ocean.receiveShadow = true;
  ocean.name = "ocean";
  group.add(ocean);

  const lakes = world.lakes ?? [];
  const lakeMat = new THREE.MeshLambertMaterial({
    color: 0x45a3dd,
    transparent: true,
    opacity: 0.9,
  });
  for (const lake of lakes) {
    const geo = new THREE.CircleGeometry(1, 24);
    geo.rotateX(-Math.PI / 2);
    const m = new THREE.Mesh(geo, lakeMat);
    m.position.set(lake.x, SEA_LEVEL_Y, lake.z);
    m.scale.set(Math.max(1, lake.rx), 1, Math.max(1, lake.rz));
    m.receiveShadow = true;
    m.name = "lake";
    group.add(m);
  }
  // 川（2026-11-27・マップ地形改善。world.rivers のポリライン沿いに
  // 水面を描く。地形は川沿いを約 0.3m まで掘り下げ済みのため、水面
  // y=1.03 は川底の上に来る。海面（1.02）より 1cm 上げて海岸での
  // z-fighting を避ける。50m ごとに分割してポリラインに沿わせる）。
  const rivers = world.rivers ?? [];
  const riverGeo = new THREE.BoxGeometry(1, 1, 1);
  let riverCount = 0;
  for (const river of rivers) {
    const path = river.path ?? [];
    const width = river.width ?? 10;
    for (let i = 0; i + 1 < path.length; i++) {
      const a = path[i];
      const b = path[i + 1];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const len = Math.hypot(dx, dz);
      if (len < 0.01) continue;
      const n = Math.max(1, Math.ceil(len / 50));
      for (let s = 0; s < n; s++) {
        const t0 = s / n;
        const t1 = (s + 1) / n;
        const x0 = a.x + dx * t0;
        const z0 = a.z + dz * t0;
        const x1 = a.x + dx * t1;
        const z1 = a.z + dz * t1;
        const segLen = Math.hypot(x1 - x0, z1 - z0);
        const m = new THREE.Mesh(riverGeo, lakeMat);
        m.position.set((x0 + x1) / 2, SEA_LEVEL_Y + 0.01, (z0 + z1) / 2);
        m.scale.set(width, 0.1, segLen + 0.6);
        m.rotation.y = Math.atan2(x1 - x0, z1 - z0);
        m.receiveShadow = true;
        m.name = "river";
        group.add(m);
        riverCount++;
      }
    }
  }
  return { group, stats: { ocean: true, lakeCount: lakes.length, riverCount } };
}

export interface RoadsBuildStats {
  /** 道路の区間数（ポリラインの辺の数）。 */
  roadSegments: number;
  /** 道路の総延長（m）。 */
  roadLengthM: number;
  bridgeCount: number;
}

export interface RoadsBuildResult {
  group: InstanceType<ThreeNS["Group"]>;
  stats: RoadsBuildStats;
}

/**
 * 道路・橋を作る（2330-map #7）。Team A の world.roads（ポリライン・
 * width 付き）と world.bridges を描く。道路は地面に沿った帯（区間ごと
 * に1枚の薄い箱）、橋は水面より高いデッキ＋側欄＋橋脚。無い場合は
 * 空のグループを返す（防御的に ?? []）。
 * 道路の帯は地面の起伏に沿わせるため、区間を 25m ごとに分割し、各小片
 * を両端の高さで傾けて置く（2026-11-27・マップ地形改善。旧版は区間
 * 全体を1枚の平板で両端の高い方に置いていたため、最大 15m 浮く区間が
 * あった。50m 分割では地形の曲率で最大 1.8m の浮きが残ったため 25m
 * にした。lookAt で小片の長軸を両端を結ぶ方向に向ける）。
 */
export function buildRoadsAndBridges(
  THREE: ThreeNS,
  world: World,
): RoadsBuildResult {
  const group = new THREE.Group();
  group.name = "roads";
  const boxGeo = new THREE.BoxGeometry(1, 1, 1);
  const roadMat = new THREE.MeshLambertMaterial({ color: 0x404040 });
  const roadEdgeMat = new THREE.MeshLambertMaterial({ color: 0x6b6b6b });
  const bridgeMat = new THREE.MeshLambertMaterial({ color: 0x8a6d4b });
  const bridgeRailMat = new THREE.MeshLambertMaterial({ color: 0x5d4037 });

  let roadSegments = 0;
  let roadLengthM = 0;
  const roads: RoadDef[] = world.roads ?? [];
  for (const road of roads) {
    const path = road.path ?? [];
    const width = road.width ?? 6;
    for (let i = 0; i + 1 < path.length; i++) {
      const a = path[i];
      const b = path[i + 1];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const len = Math.hypot(dx, dz);
      if (len < 0.01) continue;
      const n = Math.max(1, Math.ceil(len / 25));
      for (let s = 0; s < n; s++) {
        const t0 = s / n;
        const t1 = (s + 1) / n;
        const x0 = a.x + dx * t0;
        const z0 = a.z + dz * t0;
        const x1 = a.x + dx * t1;
        const z1 = a.z + dz * t1;
        const segLen = Math.hypot(x1 - x0, z1 - z0);
        const y0 = world.heightAt(x0, z0) + 0.08;
        const y1 = world.heightAt(x1, z1) + 0.08;
        const strip = new THREE.Mesh(boxGeo, roadMat);
        strip.position.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
        strip.scale.set(width, 0.12, segLen + 0.6);
        strip.lookAt(x1, y1, z1);
        strip.receiveShadow = true;
        strip.name = "road";
        group.add(strip);
        // 中央線（薄い帯。道路の向きが分かるように）。
        const center = new THREE.Mesh(boxGeo, roadEdgeMat);
        center.position.set((x0 + x1) / 2, (y0 + y1) / 2 + 0.08, (z0 + z1) / 2);
        center.scale.set(0.4, 0.05, segLen + 0.6);
        center.lookAt(x1, y1 + 0.08, z1);
        center.name = "roadCenter";
        group.add(center);
      }
      roadSegments++;
      roadLengthM += len;
    }
  }

  const bridges: BridgeDef[] = world.bridges ?? [];
  for (const bridge of bridges) {
    const baseY = world.heightAt(bridge.x, bridge.z);
    // デッキは水面（y=1.02）より高く、地面より少し上に置く。
    const deckY = Math.max(baseY, SEA_LEVEL_Y) + 3.0;
    const deck = new THREE.Mesh(boxGeo, bridgeMat);
    deck.position.set(bridge.x, deckY, bridge.z);
    deck.scale.set(bridge.width, 0.5, bridge.length);
    deck.rotation.y = bridge.rotY;
    deck.castShadow = true;
    deck.receiveShadow = true;
    deck.name = "bridgeDeck";
    group.add(deck);
    // 側欄（デッキの両側に低い壁）。
    const cos = Math.cos(bridge.rotY);
    const sin = Math.sin(bridge.rotY);
    for (const side of [-1, 1]) {
      const rail = new THREE.Mesh(boxGeo, bridgeRailMat);
      rail.position.set(
        bridge.x + cos * (side * (bridge.width / 2 - 0.3)),
        deckY + 0.7,
        bridge.z - sin * (side * (bridge.width / 2 - 0.3)),
      );
      rail.scale.set(0.3, 0.9, bridge.length);
      rail.rotation.y = bridge.rotY;
      rail.name = "bridgeRail";
      group.add(rail);
    }
    // 橋脚（デッキから地面まで2本）。
    for (const along of [-0.3, 0.3]) {
      const px = bridge.x + sin * along * bridge.length;
      const pz = bridge.z + cos * along * bridge.length;
      const groundY = world.heightAt(px, pz);
      const postH = Math.max(0.5, deckY - groundY);
      const post = new THREE.Mesh(boxGeo, bridgeRailMat);
      post.position.set(px, groundY + postH / 2, pz);
      post.scale.set(bridge.width * 0.6, postH, 1.2);
      post.rotation.y = bridge.rotY;
      post.name = "bridgePost";
      group.add(post);
    }
  }
  return {
    group,
    stats: { roadSegments, roadLengthM: Math.round(roadLengthM), bridgeCount: bridges.length },
  };
}

export interface LandmarkBuildStats {
  landmarkCount: number;
  byKind: Record<string, number>;
}

export interface LandmarkBuildResult {
  group: InstanceType<ThreeNS["Group"]>;
  stats: LandmarkBuildStats;
}

/** ランドマークの種類ごとの色（見た目のみ）。 */
export const LANDMARK_COLORS: Record<LandmarkDef["kind"], number> = {
  turtle: 0x3e7d32,
  village: 0xc8b89a,
  boat: 0x8a6d4b,
  skull: 0xe8e8e8,
  field: 0x9e9e9e,
  other: 0x7a7a7a,
};

/**
 * ランドマークを作る（2330-map #4）。Team A の world.landmarks
 * （{ name, x, z, kind }）を、種類ごとの簡単な形・色の専用メッシュで
 * 描く。無い場合は空のグループを返す（防御的に ?? []）。
 * 名前の表示は全体マップ側（fortniteMap.ts のランドマークマーカー）。
 */
export function buildLandmarks(
  THREE: ThreeNS,
  world: World,
): LandmarkBuildResult {
  const group = new THREE.Group();
  group.name = "landmarks";
  const boxGeo = new THREE.BoxGeometry(1, 1, 1);
  const sphereGeo = new THREE.SphereGeometry(1, 12, 8);
  const coneGeo = new THREE.ConeGeometry(1, 1, 8);
  const matCache = new Map<number, InstanceType<ThreeNS["MeshLambertMaterial"]>>();
  const matFor = (color: number) => {
    let m = matCache.get(color);
    if (!m) {
      m = new THREE.MeshLambertMaterial({ color });
      matCache.set(color, m);
    }
    return m;
  };
  const add = (
    geo:
      | InstanceType<ThreeNS["BoxGeometry"]>
      | InstanceType<ThreeNS["SphereGeometry"]>
      | InstanceType<ThreeNS["ConeGeometry"]>,
    color: number,
    x: number,
    y: number,
    z: number,
    sx: number,
    sy: number,
    sz: number,
    name: string,
  ): void => {
    const mesh = new THREE.Mesh(geo, matFor(color));
    mesh.position.set(x, y, z);
    mesh.scale.set(sx, sy, sz);
    mesh.castShadow = true;
    mesh.name = name;
    group.add(mesh);
  };

  const byKind: Record<string, number> = {};
  const landmarks: LandmarkDef[] = world.landmarks ?? [];
  for (const lm of landmarks) {
    const baseY = world.heightAt(lm.x, lm.z);
    const color = LANDMARK_COLORS[lm.kind] ?? 0x7a7a7a;
    byKind[lm.kind] = (byKind[lm.kind] ?? 0) + 1;
    if (lm.kind === "turtle") {
      // 巨大な亀：甲羅（潰した球）＋頭＋足4本。
      add(sphereGeo, color, lm.x, baseY + 2.2, lm.z, 7, 2.6, 9, "landmark-turtle-shell");
      add(sphereGeo, 0x5d8a4a, lm.x, baseY + 1.6, lm.z + 9.5, 1.4, 1.2, 1.6, "landmark-turtle-head");
      for (const [ox, oz] of [[-5, -5], [5, -5], [-5, 5], [5, 5]] as const) {
        add(boxGeo, 0x5d8a4a, lm.x + ox, baseY + 0.8, lm.z + oz, 1.6, 1.6, 1.6, "landmark-turtle-leg");
      }
    } else if (lm.kind === "village") {
      // 集落：小さな家3軒（箱＋円錐屋根）。
      for (let i = 0; i < 3; i++) {
        const ox = (i - 1) * 9;
        const oz = (i % 2 === 0 ? -4 : 4);
        add(boxGeo, color, lm.x + ox, baseY + 1.5, lm.z + oz, 5, 3, 4.5, "landmark-village-house");
        add(coneGeo, 0x7a4a3a, lm.x + ox, baseY + 4.4, lm.z + oz, 4.2, 2.2, 4.2, "landmark-village-roof");
      }
    } else if (lm.kind === "boat") {
      // 船：船体＋マスト＋帆。
      add(boxGeo, color, lm.x, baseY + 1.2, lm.z, 9, 1.8, 3.2, "landmark-boat-hull");
      add(boxGeo, 0x5d4037, lm.x, baseY + 5, lm.z, 0.35, 7, 0.35, "landmark-boat-mast");
      add(boxGeo, 0xffffff, lm.x + 1.8, baseY + 5.5, lm.z, 3.4, 4.5, 0.15, "landmark-boat-sail");
    } else if (lm.kind === "skull") {
      // ドクロ：頭蓋（球）＋顎＋目2つ。
      add(sphereGeo, color, lm.x, baseY + 3.2, lm.z, 3.4, 3.2, 3.4, "landmark-skull-head");
      add(boxGeo, 0xd8d8d8, lm.x, baseY + 0.8, lm.z + 1.5, 3.4, 1.6, 2.2, "landmark-skull-jaw");
      for (const side of [-1, 1]) {
        add(boxGeo, 0x1a1a1a, lm.x + side * 1.3, baseY + 3.6, lm.z + 2.9, 0.9, 1.1, 0.4, "landmark-skull-eye");
      }
    } else if (lm.kind === "field") {
      // 戦場：壊れた壁2枚＋旗竿＋旗。
      add(boxGeo, color, lm.x - 4, baseY + 1.2, lm.z, 1, 2.4, 7, "landmark-field-wall");
      add(boxGeo, color, lm.x + 4, baseY + 0.9, lm.z + 2, 1, 1.8, 5, "landmark-field-wall2");
      add(boxGeo, 0x5d4037, lm.x, baseY + 3.5, lm.z, 0.3, 7, 0.3, "landmark-field-pole");
      add(boxGeo, 0xc0392b, lm.x + 1.4, baseY + 6, lm.z, 2.8, 1.6, 0.15, "landmark-field-flag");
    } else {
      // other：石のモノリス＋琥珀の結晶。
      add(boxGeo, color, lm.x, baseY + 3, lm.z, 2.2, 6, 2.2, "landmark-monolith");
      add(boxGeo, 0xffb300, lm.x, baseY + 6.8, lm.z, 1.2, 1.4, 1.2, "landmark-crystal");
    }
  }
  return { group, stats: { landmarkCount: landmarks.length, byKind } };
}

/**
 * 地形メッシュを作る。現行は SEG=64（1マス 31.25m）で丘が潰れて
 * 平らに見える。既定 SEG=128（1マス 15.625m＝ハイトマップの
 * グリッド間隔と一致）で起伏をそのまま出す。頂点カラーは
 * terrainColorKind の到達可能な閾値で塗り分ける。
 * 2330-map：頂点色にバイオームを反映し、海面・湖面・道路・橋・
 * ランドマークを地形メッシュの子として一緒に付ける（FortniteGame.tsx
 * は buildTerrainMesh の戻りの .mesh だけを使うため、子を付けても
 * 呼び出し側の変更は要らない）。
 */
export function buildTerrainMesh(
  THREE: ThreeNS,
  world: World,
  segments = 128,
): TerrainBuildResult {
  const geo = new THREE.PlaneGeometry(world.size, world.size, segments, segments);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position as InstanceType<ThreeNS["BufferAttribute"]>;
  const colors = new Float32Array(pos.count * 3);
  const colorCounts: Record<TerrainColorKind, number> = {
    sand: 0,
    grass: 0,
    grass2: 0,
    dirt: 0,
    rock: 0,
    snow: 0,
    cherry: 0,
    desert: 0,
  };
  const biomeCounts: Record<BiomeKind, number> = { snow: 0, cherry: 0, grass: 0, desert: 0 };
  let minH = Infinity;
  let maxH = -Infinity;
  let sum = 0;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const h = world.heightAt(x, z);
    pos.setY(i, h);
    if (h < minH) minH = h;
    if (h > maxH) maxH = h;
    sum += h;
    const slope =
      Math.abs(world.heightAt(x + 16, z) - h) + Math.abs(world.heightAt(x, z + 16) - h);
    const biome = getBiome(x, z);
    biomeCounts[biome]++;
    let kind = terrainColorKind(h, slope, biome);
    if (kind === "grass") {
      // 市松のばらつき（決定的。頂点座標から決める）。
      kind = (Math.floor(x / 16) + Math.floor(z / 16)) % 2 === 0 ? "grass" : "grass2";
    }
    colorCounts[kind]++;
    const c = TERRAIN_COLORS[kind];
    colors[i * 3] = c[0];
    colors[i * 3 + 1] = c[1];
    colors[i * 3 + 2] = c[2];
  }
  geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(
    geo,
    new THREE.MeshLambertMaterial({ vertexColors: true }),
  );
  mesh.receiveShadow = true;
  mesh.name = "terrain";
  // 水面・道路・橋・ランドマークを子として付ける（2330-map #4・#5・#7）。
  const water = buildWater(THREE, world);
  const roads = buildRoadsAndBridges(THREE, world);
  const landmarks = buildLandmarks(THREE, world);
  mesh.add(water.group);
  mesh.add(roads.group);
  mesh.add(landmarks.group);
  return {
    mesh,
    stats: {
      minH,
      maxH,
      relief: maxH - minH,
      meanH: sum / Math.max(1, pos.count),
      segments,
      vertexCount: pos.count,
      triangleCount: segments * segments * 2,
      colorCounts,
      biomeCounts,
      lakeCount: water.stats.lakeCount,
      roadSegments: roads.stats.roadSegments,
      bridgeCount: roads.stats.bridgeCount,
      landmarkCount: landmarks.stats.landmarkCount,
    },
  };
}

// ---------------------------------------------------------------------------
// 建物
// ---------------------------------------------------------------------------

export interface BuildingBuildStats {
  buildingCount: number;
  /** 壁（階ごとの箱）のメッシュ数。 */
  wallMeshes: number;
  /** 屋根メッシュ数（切妻2枚 or 平屋根1枚）。 */
  roofMeshes: number;
  /** 窓ガラス（InstancedMesh 1個に集約）のインスタンス数。 */
  windowCount: number;
  /** ドア開口部（暗い窪み＋枠。開閉する扉パネル自体は既存の
   *  state.doors / doorMeshes が描くのでここでは作らない）。 */
  doorRecessCount: number;
  /** 看板メッシュ数。 */
  signMeshes: number;
  /** グループ直下の子オブジェクト数（個別メッシュ＋InstancedMesh）。 */
  groupChildren: number;
  /** 内装メッシュ数（床スラブ・階段・家具の合計。2330-map #18）。 */
  interiorMeshes: number;
  /** 家具の個数（テーブル・椅子・ベッド・棚・パレット。1階のみ）。 */
  furnitureCount: number;
  /** 階段の数（1階→2階の登り1便を1と数える）。 */
  stairCount: number;
  /** 床スラブの数（階ごとに1枚）。 */
  floorSlabCount: number;
}

export interface BuildingBuildResult {
  group: InstanceType<ThreeNS["Group"]>;
  stats: BuildingBuildStats;
}

/** 建物種別ごとの壁色（見た目のみ。数値ではない）。 */
export const BUILDING_WALL_COLORS: Record<string, number> = {
  house: 0xd8cfc0,
  shop: 0xc8b89a,
  tower: 0x9db3c8,
  warehouse: 0xb0a89a,
};

/** 階の高さ（m。現行 FortniteGame.tsx:1600 と同じ 3.2m を維持）。 */
export const BUILDING_FLOOR_H = 3.2;

/**
 * 建物メッシュ群を作る。現行は「階数分の素の箱＋平板屋根＋看板＋段差」
 * だけで窓・ドア開口部が無く、種別（house/shop/tower/warehouse）の
 * 見た目の違いも階数しかない。ここでは createWorld の buildings
 * （kind / floors / rooms / accent / doors / steps）をそのまま使い、
 * 壁・窓（InstancedMesh に集約）・ドア開口部・切妻屋根・看板を作る。
 * 耐久値・ダメージ・当たり判定には触らない（見た目のみ）。
 */
export function buildBuildings(
  THREE: ThreeNS,
  world: World,
): BuildingBuildResult {
  const group = new THREE.Group();
  group.name = "buildings";
  const boxGeo = new THREE.BoxGeometry(1, 1, 1);
  const wallMats = new Map<string, InstanceType<ThreeNS["MeshLambertMaterial"]>>();
  const wallMatFor = (kind: string | undefined, floor: number) => {
    const key = `${kind ?? "house"}:${floor % 2}`;
    let m = wallMats.get(key);
    if (!m) {
      const base = new THREE.Color(BUILDING_WALL_COLORS[kind ?? "house"] ?? 0xd8cfc0);
      // 階ごとに微妙に色を変えて階の境目が見えるようにする。
      if (floor % 2 === 1) base.multiplyScalar(0.92);
      m = new THREE.MeshLambertMaterial({ color: base.getHex() });
      wallMats.set(key, m);
    }
    return m;
  };
  const roofMatCache = new Map<string, InstanceType<ThreeNS["MeshLambertMaterial"]>>();
  const roofMatFor = (b: Building) => {
    const key = b.accent ?? "default";
    let m = roofMatCache.get(key);
    if (!m) {
      m = new THREE.MeshLambertMaterial({
        color: b.accent ? new THREE.Color(b.accent).getHex() : 0x7a4a3a,
      });
      roofMatCache.set(key, m);
    }
    return m;
  };
  const glassMat = new THREE.MeshLambertMaterial({ color: 0x1e3a5f });
  const recessMat = new THREE.MeshLambertMaterial({ color: 0x2b2018 });
  const trimMat = new THREE.MeshLambertMaterial({ color: 0x6b4a2f });

  // 窓ガラスとドア開口部は全棟まとめて InstancedMesh 2個に集約する
  // （棟数×窓数の個別メッシュを作らない。学校PCのドローコール対策）。
  type Placement = { x: number; y: number; z: number; sx: number; sy: number; sz: number; rotY: number };
  const windowPlacements: Placement[] = [];
  const recessPlacements: Placement[] = [];
  const trimPlacements: Placement[] = [];

  let wallMeshes = 0;
  let roofMeshes = 0;
  let signMeshes = 0;
  let interiorMeshes = 0;
  let furnitureCount = 0;
  let stairCount = 0;
  let floorSlabCount = 0;
  // 内装用の共有マテリアル（見た目のみ。家具のHP・素材ドロップは
  // エンジン側のため本ラウンドでは付けない）。
  const slabMat = new THREE.MeshLambertMaterial({ color: 0x8a6a42 });
  const stairMat = new THREE.MeshLambertMaterial({ color: 0x9c7a4a });
  const furnitureWoodMat = new THREE.MeshLambertMaterial({ color: 0x7a5a34 });
  const furnitureFabricMat = new THREE.MeshLambertMaterial({ color: 0x7a9cc6 });
  const furnitureClothMat = new THREE.MeshLambertMaterial({ color: 0xc67a7a });
  const addInterior = (
    mat: InstanceType<ThreeNS["MeshLambertMaterial"]>,
    x: number,
    y: number,
    z: number,
    sx: number,
    sy: number,
    sz: number,
    rotY: number,
    rotX: number,
    name: string,
  ): void => {
    const m = new THREE.Mesh(boxGeo, mat);
    m.position.set(x, y, z);
    m.scale.set(sx, sy, sz);
    m.rotation.y = rotY;
    if (rotX !== 0) m.rotation.x = rotX;
    m.receiveShadow = true;
    m.name = name;
    group.add(m);
    interiorMeshes++;
  };

  for (const b of world.buildings) {
    const baseY = world.heightAt(b.x, b.z);
    const cos = Math.cos(b.rotY);
    const sin = Math.sin(b.rotY);
    // ローカル座標 (lx, lz) → ワールド座標。
    const toWorld = (lx: number, lz: number): { x: number; z: number } => ({
      x: b.x + lx * cos - lz * sin,
      z: b.z + lx * sin + lz * cos,
    });
    // 壁：階ごとの箱（現行と同じ寸法・高さ）。
    for (let fi = 0; fi < b.floors; fi++) {
      const m = new THREE.Mesh(boxGeo, wallMatFor(b.kind, fi));
      m.position.set(b.x, baseY + BUILDING_FLOOR_H / 2 + fi * BUILDING_FLOOR_H, b.z);
      m.scale.set(b.w, BUILDING_FLOOR_H, b.d);
      m.rotation.y = b.rotY;
      m.castShadow = true;
      m.receiveShadow = true;
      group.add(m);
      wallMeshes++;
    }
    // ---- 内装（2330-map #18。外観の殻と当たり判定（AABB）は変えない） ----
    // 床スラブ：各階の床面（壁の箱の内側に薄い板を置く。見た目のみ）。
    for (let fi = 0; fi < b.floors; fi++) {
      const w = toWorld(0, 0);
      addInterior(
        slabMat,
        w.x, baseY + fi * BUILDING_FLOOR_H + 0.08, w.z,
        Math.max(1, b.w - 0.7), 0.15, Math.max(1, b.d - 0.7),
        b.rotY, 0, "interior-slab",
      );
      floorSlabCount++;
    }
    // 階段：1階→2階への登り1便を斜めの板で表現する（2階へ階段で
    // 上がれる見た目にする。3階以上への階段は次ラウンド送り）。
    if (b.floors >= 2) {
      const run = Math.max(2, b.d * 0.55);
      const flightLen = Math.hypot(run, BUILDING_FLOOR_H);
      const ang = Math.atan2(BUILDING_FLOOR_H, run);
      const sw = toWorld(-b.w / 2 + 1.3, 0);
      addInterior(
        stairMat,
        sw.x, baseY + BUILDING_FLOOR_H / 2 + 0.1, sw.z,
        1.6, 0.25, flightLen,
        b.rotY, ang, "interior-stairs",
      );
      stairCount++;
    }
    // 家具：1階のみ（house / shop）。rooms 数を上限3個として、
    // 決定的な順番（建物位置のハッシュ）で種類を割り振る。
    // 2階以上の家具は次ラウンド送り（規模のため）。
    if (b.kind === "house" || b.kind === "shop") {
      const rooms = Math.max(1, b.rooms ?? 2);
      const pieces = Math.min(rooms, 3);
      const kinds = ["table", "bed", "shelf", "pallet", "chair"] as const;
      const start = Math.floor(hash2i(Math.round(b.x), Math.round(b.z), 7) * kinds.length);
      for (let pi = 0; pi < pieces; pi++) {
        const kind = kinds[(start + pi) % kinds.length];
        const lx = -b.w / 2 + 1.8 + (pi % 2) * Math.max(1, b.w - 3.6);
        const lz = -b.d / 2 + 1.8 + Math.floor(pi / 2) * Math.max(1, b.d - 3.6);
        const w = toWorld(lx, lz);
        const fy = baseY + 0.15;
        if (kind === "table") {
          addInterior(furnitureWoodMat, w.x, fy + 0.75, w.z, 1.8, 0.12, 1.0, b.rotY, 0, "interior-table");
          addInterior(furnitureWoodMat, w.x, fy + 0.38, w.z, 0.18, 0.75, 0.18, b.rotY, 0, "interior-table-leg");
        } else if (kind === "bed") {
          addInterior(furnitureFabricMat, w.x, fy + 0.25, w.z, 2.0, 0.45, 1.0, b.rotY, 0, "interior-bed");
          addInterior(furnitureClothMat, w.x - 0.7, fy + 0.55, w.z, 0.5, 0.18, 0.9, b.rotY, 0, "interior-bed-pillow");
        } else if (kind === "shelf") {
          addInterior(furnitureWoodMat, w.x, fy + 0.9, w.z, 0.5, 1.8, 1.2, b.rotY, 0, "interior-shelf");
        } else if (kind === "chair") {
          addInterior(furnitureWoodMat, w.x, fy + 0.45, w.z, 0.5, 0.1, 0.5, b.rotY, 0, "interior-chair");
          addInterior(furnitureWoodMat, w.x, fy + 0.75, w.z - 0.22, 0.5, 0.6, 0.08, b.rotY, 0, "interior-chair-back");
        } else {
          // パレット（木材の平たい台）。
          addInterior(furnitureWoodMat, w.x, fy + 0.08, w.z, 1.2, 0.15, 1.2, b.rotY, 0, "interior-pallet");
        }
        furnitureCount++;
      }
    }
    const topY = baseY + b.floors * BUILDING_FLOOR_H;
    const roofMat = roofMatFor(b);
    if (b.kind === "warehouse") {
      // 倉庫は平屋根＋換気口の出っ張り。
      const roof = new THREE.Mesh(boxGeo, roofMat);
      roof.position.set(b.x, topY + 0.5, b.z);
      roof.scale.set(b.w + 1, 1.0, b.d + 1);
      roof.rotation.y = b.rotY;
      group.add(roof);
      roofMeshes++;
      const vent = new THREE.Mesh(boxGeo, trimMat);
      vent.position.set(b.x, topY + 1.2, b.z);
      vent.scale.set(2, 0.8, 2);
      vent.rotation.y = b.rotY;
      group.add(vent);
      roofMeshes++;
    } else if (b.kind === "tower") {
      // 塔は平屋根＋四隅のパラペット。
      const roof = new THREE.Mesh(boxGeo, roofMat);
      roof.position.set(b.x, topY + 0.4, b.z);
      roof.scale.set(b.w + 0.8, 0.8, b.d + 0.8);
      roof.rotation.y = b.rotY;
      group.add(roof);
      roofMeshes++;
    } else {
      // 家・店は切妻屋根：斜めの板2枚。棟木方向は建物の長辺に沿わせる。
      const longSide = Math.max(b.w, b.d);
      const shortSide = Math.min(b.w, b.d);
      const slopeLen = shortSide / 2 + 1.2;
      const roofH = 1.6;
      const ang = Math.atan2(roofH, shortSide / 2);
      for (const side of [-1, 1]) {
        const roof = new THREE.Mesh(boxGeo, roofMat);
        // 屋根板の中心は棟木から shortSide/4 だけ横にずらし、斜めに傾ける。
        const lx = (side * shortSide) / 4;
        const lz = 0;
        const w = toWorld(lx, lz);
        roof.position.set(w.x, topY + roofH / 2 + 0.35, w.z);
        roof.scale.set(b.w >= b.d ? longSide + 1 : slopeLen, 0.35, b.w >= b.d ? slopeLen : longSide + 1);
        roof.rotation.y = b.rotY;
        roof.rotation.z = b.w >= b.d ? side * ang : 0;
        roof.rotation.x = b.w >= b.d ? 0 : -side * ang;
        roof.castShadow = true;
        group.add(roof);
        roofMeshes++;
      }
    }
    // 窓：各階の正面・背面に並べる。店は1階を大きな店舗窓にする。
    const windowsPerFloor = Math.max(2, Math.floor(b.w / 3));
    for (let fi = 0; fi < b.floors; fi++) {
      const wy = baseY + 1.9 + fi * BUILDING_FLOOR_H;
      const isShopFront = b.kind === "shop" && fi === 0;
      for (let wi = 0; wi < windowsPerFloor; wi++) {
        const lx = -b.w / 2 + ((wi + 0.5) * b.w) / windowsPerFloor;
        for (const side of [1, -1]) {
          // 店の1階正面は1枚の大きな窓にする（背面は通常窓）。
          if (isShopFront && side === -1) continue;
          const w = toWorld(lx, (side * b.d) / 2);
          windowPlacements.push({
            x: w.x,
            y: wy,
            z: w.z,
            sx: isShopFront && side === 1 ? b.w / windowsPerFloor - 0.6 : 1.1,
            sy: isShopFront && side === 1 ? 1.8 : 1.2,
            sz: 0.12,
            rotY: b.rotY + (side === 1 ? 0 : Math.PI),
          });
        }
      }
    }
    // ドア開口部：Building.doors（正面ローカル +d/2）ごとに暗い窪み＋枠。
    // 開閉する扉パネルは既存の state.doors / doorMeshes が描くので作らない。
    for (const door of b.doors ?? []) {
      const width = door.width ?? 1.6;
      const w = toWorld(door.dx, b.d / 2);
      recessPlacements.push({
        x: w.x,
        y: baseY + 1.2,
        z: w.z,
        sx: width,
        sy: 2.4,
        sz: 0.1,
        rotY: b.rotY,
      });
      // 枠：左右の柱＋まぐさ（3個の細い箱）。
      const tx = Math.cos(b.rotY);
      const tz = Math.sin(b.rotY);
      for (const off of [-width / 2 - 0.15, width / 2 + 0.15]) {
        trimPlacements.push({
          x: w.x + tx * off,
          y: baseY + 1.2,
          z: w.z + tz * off,
          sx: 0.3,
          sy: 2.6,
          sz: 0.16,
          rotY: b.rotY,
        });
      }
      trimPlacements.push({
        x: w.x,
        y: baseY + 2.55,
        z: w.z,
        sx: width + 0.6,
        sy: 0.3,
        sz: 0.16,
        rotY: b.rotY,
      });
    }
    // 看板：POIアクセント色の板を正面に1枚（現行と同じ位置・寸法）。
    if (b.accent) {
      const fx = Math.sin(b.rotY);
      const fz = Math.cos(b.rotY);
      const sign = new THREE.Mesh(boxGeo, roofMat);
      sign.position.set(b.x + fx * (b.d / 2 + 0.15), baseY + 2.6, b.z + fz * (b.d / 2 + 0.15));
      sign.scale.set(Math.min(b.w * 0.5, 4), 0.9, 0.3);
      sign.rotation.y = b.rotY;
      group.add(sign);
      signMeshes++;
    }
    // 段差（ポーチ）：現行と同じく Building.steps をそのまま描く。
    for (const st of b.steps ?? []) {
      const w = toWorld(st.dx, st.dz);
      const step = new THREE.Mesh(
        boxGeo,
        new THREE.MeshLambertMaterial({ color: 0x9e9e9e }),
      );
      step.position.set(w.x, world.heightAt(w.x, w.z) + st.h / 2, w.z);
      step.scale.set(st.w, st.h, st.d);
      step.rotation.y = b.rotY;
      step.receiveShadow = true;
      group.add(step);
    }
  }

  const addInstanced = (
    placements: Placement[],
    mat: InstanceType<ThreeNS["MeshLambertMaterial"]>,
    name: string,
  ): void => {
    if (placements.length === 0) return;
    const mesh = new THREE.InstancedMesh(boxGeo, mat, placements.length);
    const dummy = new THREE.Object3D();
    placements.forEach((p, i) => {
      dummy.position.set(p.x, p.y, p.z);
      dummy.rotation.set(0, p.rotY, 0);
      dummy.scale.set(p.sx, p.sy, p.sz);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    });
    mesh.instanceMatrix.needsUpdate = true;
    mesh.name = name;
    group.add(mesh);
  };
  addInstanced(windowPlacements, glassMat, "windows");
  addInstanced(recessPlacements, recessMat, "doorRecesses");
  addInstanced(trimPlacements, trimMat, "doorTrims");

  return {
    group,
    stats: {
      buildingCount: world.buildings.length,
      wallMeshes,
      roofMeshes,
      windowCount: windowPlacements.length,
      doorRecessCount: recessPlacements.length,
      signMeshes,
      groupChildren: group.children.length,
      interiorMeshes,
      furnitureCount,
      stairCount,
      floorSlabCount,
    },
  };
}

// ---------------------------------------------------------------------------
// 宝箱
// ---------------------------------------------------------------------------

export interface ChestBuildStats {
  chestCount: number;
  /** 未開封の宝箱の数（ビーコン付き）。 */
  unopenedCount: number;
  rareCount: number;
  secretCount: number;
}

/** 宝箱1個分のグループ。userData に蓋・ビーコンへの参照を持つ。 */
export interface ChestGroupUserData {
  chestId: number;
  lidPivot: InstanceType<ThreeNS["Group"]>;
  beacon: InstanceType<ThreeNS["Mesh"]>;
  opened: boolean;
}

export const CHEST_COLORS = {
  normal: 0xffd54f,
  rare: 0x2196f3,
  secret: 0xffb300,
  trim: 0x8d6e00,
  lock: 0x5d4037,
} as const;

/**
 * 宝箱1個を作る。現行は 1.2×0.8×1.2 の単色の箱1個だけで、遠くから
 * 見分けがつかず「宝箱がない」と言われる一因。ここでは本体＋
 * ヒンジ付きの蓋＋金の縁取り＋錠前＋上空への光の柱（ビーコン）を
 * 作る。開封済みは蓋が開いてビーコンが消える。
 * 中身・抽選は既存の makeChestContents / openChest を使うこと
 * （このファイルではルートを生成しない）。
 */
export function buildChestMesh(
  THREE: ThreeNS,
  chest: Chest,
): InstanceType<ThreeNS["Group"]> {
  const group = new THREE.Group();
  group.name = `chest-${chest.id}`;
  const bodyColor = chest.secret
    ? CHEST_COLORS.secret
    : chest.rare
      ? CHEST_COLORS.rare
      : CHEST_COLORS.normal;
  const bodyMat = new THREE.MeshLambertMaterial({ color: bodyColor });
  const trimMat = new THREE.MeshLambertMaterial({
    color: CHEST_COLORS.trim,
    emissive: chest.secret ? 0x664400 : 0x221100,
  });
  const lockMat = new THREE.MeshLambertMaterial({ color: CHEST_COLORS.lock });

  const base = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.7, 0.9), bodyMat);
  base.position.y = 0.35;
  base.castShadow = true;
  group.add(base);
  // 金の縁取り（本体の上下に細い帯）。
  for (const y of [0.12, 0.62]) {
    const band = new THREE.Mesh(new THREE.BoxGeometry(1.26, 0.1, 0.96), trimMat);
    band.position.y = y;
    group.add(band);
  }
  // 蓋：背面をヒンジにしたピボットに付ける。開くと後ろへ約100°倒れる。
  const lidPivot = new THREE.Group();
  lidPivot.position.set(0, 0.7, -0.45);
  const lid = new THREE.Mesh(new THREE.BoxGeometry(1.24, 0.35, 0.94), bodyMat);
  lid.position.set(0, 0.175, 0.47);
  lid.castShadow = true;
  lidPivot.add(lid);
  const lidBand = new THREE.Mesh(new THREE.BoxGeometry(1.28, 0.08, 0.98), trimMat);
  lidBand.position.set(0, 0.02, 0.47);
  lidPivot.add(lidBand);
  group.add(lidPivot);
  // 錠前（正面中央）。
  const lock = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.3, 0.08), lockMat);
  lock.position.set(0, 0.62, 0.48);
  group.add(lock);
  // ビーコン：未開封の目印になる上空への光の柱（半径0.5・高さ40）。
  const beacon = new THREE.Mesh(
    new THREE.CylinderGeometry(0.5, 0.5, 40, 12, 1, true),
    new THREE.MeshBasicMaterial({
      color: chest.rare ? 0x2196f3 : 0xffd54f,
      transparent: true,
      opacity: 0.18,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
  );
  beacon.position.y = 20;
  group.add(beacon);

  group.position.set(chest.pos.x, chest.pos.y, chest.pos.z);
  const ud = group.userData as unknown as ChestGroupUserData;
  ud.chestId = chest.id;
  ud.lidPivot = lidPivot;
  ud.beacon = beacon;
  ud.opened = chest.opened;
  setChestOpened(group, chest.opened);
  return group;
}

/** 宝箱グループの開封状態を見た目に反映する（蓋の角度＋ビーコン）。 */
export function setChestOpened(
  chestGroup: InstanceType<ThreeNS["Group"]>,
  opened: boolean,
): void {
  const ud = chestGroup.userData as unknown as ChestGroupUserData;
  if (ud.lidPivot) ud.lidPivot.rotation.x = opened ? -1.75 : 0;
  if (ud.beacon) ud.beacon.visible = !opened;
  ud.opened = opened;
}

export interface ChestSetResult {
  group: InstanceType<ThreeNS["Group"]>;
  /** chest.id → グループ。描画ループで開封状態を同期するのに使う。 */
  byId: Map<number, InstanceType<ThreeNS["Group"]>>;
  stats: ChestBuildStats;
}

/** state.chests 全体を描く（createGame が作った宝箱と1対1）。 */
export function buildChestSet(
  THREE: ThreeNS,
  chests: Chest[],
): ChestSetResult {
  const group = new THREE.Group();
  group.name = "chests";
  const byId = new Map<number, InstanceType<ThreeNS["Group"]>>();
  let unopened = 0;
  let rare = 0;
  let secret = 0;
  for (const c of chests) {
    const g = buildChestMesh(THREE, c);
    group.add(g);
    byId.set(c.id, g);
    if (!c.opened) unopened++;
    if (c.rare) rare++;
    if (c.secret) secret++;
  }
  return {
    group,
    byId,
    stats: { chestCount: chests.length, unopenedCount: unopened, rareCount: rare, secretCount: secret },
  };
}

// ---------------------------------------------------------------------------
// まとめ
// ---------------------------------------------------------------------------

export interface WorldBuildStats {
  terrain: TerrainStats;
  buildings: BuildingBuildStats;
  chests: ChestBuildStats;
  /** ワールドグループ直下の子（地形・建物群・宝箱群）。 */
  groupChildren: number;
}

export interface WorldBuildResult {
  group: InstanceType<ThreeNS["Group"]>;
  terrain: TerrainBuildResult;
  buildings: BuildingBuildResult;
  chests: ChestSetResult;
  stats: WorldBuildStats;
}

/**
 * 地形＋建物＋宝箱をまとめて作る。自然物（木・岩・草・茂み）は
 * src/lib/fortniteScenery.ts の buildScenery を別に呼ぶこと
 * （プロップの破壊同期と結びついているため分離している）。
 */
export function buildWorld(
  THREE: ThreeNS,
  world: World,
  chests: Chest[],
  terrainSegments = 128,
): WorldBuildResult {
  const group = new THREE.Group();
  group.name = "fortniteWorld";
  const terrain = buildTerrainMesh(THREE, world, terrainSegments);
  const buildings = buildBuildings(THREE, world);
  const chestsBuilt = buildChestSet(THREE, chests);
  group.add(terrain.mesh);
  group.add(buildings.group);
  group.add(chestsBuilt.group);
  return {
    group,
    terrain,
    buildings,
    chests: chestsBuilt,
    stats: {
      terrain: terrain.stats,
      buildings: buildings.stats,
      chests: chestsBuilt.stats,
      groupChildren: group.children.length,
    },
  };
}

/** createWorld のデータ量の要点（報告書・プローブ用）。 */
export function describeWorldData(world: World): {
  poiCount: number;
  buildingCount: number;
  chestSpotCount: number;
  lootSpotCount: number;
  propCount: number;
  trees: number;
  rocks: number;
  bushes: number;
  cars: number;
  landmarks: number;
  roads: number;
  bridges: number;
  lakes: number;
} {
  const count = (kind: string) => world.props.filter((p) => p.kind === kind).length;
  return {
    poiCount: world.pois.length,
    buildingCount: world.buildings.length,
    chestSpotCount: world.chestSpots.length,
    lootSpotCount: world.lootSpots.length,
    propCount: world.props.length,
    trees: count("tree"),
    rocks: count("rock"),
    bushes: count("bush"),
    cars: count("car"),
    landmarks: (world.landmarks ?? []).length,
    roads: (world.roads ?? []).length,
    bridges: (world.bridges ?? []).length,
    lakes: (world.lakes ?? []).length,
  };
}

export type { Building, Chest, Vec3, World };
