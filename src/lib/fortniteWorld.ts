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
import { getWallX, WALL_HEIGHT } from "./fortniteTerrain";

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
 * 2026-12-07・Barrier Bay 化：
 *   z < -500 → 'snow'（北の雪山・Signal Summit）、
 *   x > 360 かつ z < 50 → 'cherry'（北東の青い森・Weeping Waters）、
 *   x > 350 かつ z > 480 → 'desert'（南東の秋の森・Pitcher's Pit 周辺）、
 *   それ以外 → 'grass'（農地・海岸・中央の町）。
 * fortniteTerrain.ts と数値・順番を完全に一致させること。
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
  if (x > 360 + (smoothNoise1Local(z / 260, 23) - 0.5) * 140 && z < 50) return "cherry";
  if (x > 350 + (smoothNoise1Local(z / 260, 29) - 0.5) * 120 && z > 480) return "desert";
  return "grass";
}

/**
 * 島の東端の巨大な壁（2026-12-07・Barrier Bay 化。v44.00）。
 * 壁の中心線は fortniteTerrain.ts の getWallX が唯一の出典
 * （上記の import で読む）。WALL_HEIGHT は壁の高さ（m）。
 * fortniteMap.ts の壁描画も同じ getWallX を使う。
 */
/** 壁の区間の間隔（m）。-950〜950 を 50m 刻みで 39 区間。 */
export const WALL_SEGMENT_STEP = 50;

// ---------------------------------------------------------------------------
// 地形
// ---------------------------------------------------------------------------

/**
 * 地形の頂点カラー分類。現行 FortniteGame.tsx:1470-1486 の閾値は
 * 二重に到達不能（h > 55 は heightAt の上限 30 を超える／h > 28 は
 * 実測の最大高さ 17.7m を超える／slope > 3.5 は実測の最大 0.27 を
 * 大きく超える）ため、現行の地形は砂（h<1.5）と草の2色しか出ない。
 * ここでは実測の分布に合わせた閾値を使う。slope は 16m 間隔の
 * 高さ差の和 |h(x+16)-h| + |h(z+16)-h|（fbmのみの実測：中央値 約0.65、
 * p90 約1.2、p99 約1.75。2026-12-07 計測。旧コメントの「中央値 0.3〜0.4」
 * は現行の計測と合わないため更新）。海岸の落とし込み（350mで約20〜
 * 50m→1m）の傾斜が slope 1.0〜1.6 程度になるため、岩のしきい値を
 * 1.6 にして海岸帯が岩だらけにならないようにする（2026-12-07）。
 * 山の裾野の急斜面（slope 5超）は岩のまま。
 * バイオームで色を切り替える（2026-12-07・Barrier Bay 化）：雪＝白、
 * 青い森＝青みがかった地面、秋の森＝橙がかった地面、それ以外＝現行の緑。
 * 急斜面・高所はバイオームにかかわらず岩・土にする。2026-11-27：山の頂上
 * （約 60〜75m）は雪冠（h > 52 かつ slope <= 0.75 のとき snow）。
 */
export type TerrainColorKind =
  | "sand"
  | "grass"
  | "grass2"
  | "dirt"
  | "rock"
  | "snow"
  | "cherry"
  | "desert"
  | "slurp";
export function terrainColorKind(h: number, slope: number, biome: BiomeKind = "grass"): TerrainColorKind {
  if (h < 2.2) return "sand";
  // 雪冠（2026-11-27。山の頂上は約 60〜75m。なだらかな高所は雪、急斜面は岩）。
  if (h > 52 && slope <= 0.75) return "snow";
  // 岩は崖か高山に限る（2026-12-07）。slope は 16m 間隔の x・z 方向の
  // 高さ差の和のため、slope 8 ≒ 26°・slope 4 ≒ 14° の斜面に相当する。
  // 山の裾野（ガウス型の縁）は slope 5〜18 になるため、旧しきい値
  // （slope>1.0／1.6）では陸地の 4〜8割が岩色になっていた（実測）。
  // 旧 h>24 も平均高さ（約28m）とぶつかって岩だらけにしていた。
  if (slope > 8 || h > 45) return "rock";
  // バイオーム色は土より優先する（2026-12-07・Barrier Bay 化。秋の森や
  // 青い森が丘の上（h>16）でもバイオームの色を保つ。急斜面・高所は
  // 上の岩ルールが先に拾うため、崖は岩のまま）。
  if (biome === "snow") return "snow";
  if (biome === "cherry") return "cherry";
  if (biome === "desert") return "desert";
  // 土は中程度の斜面（14°超）か高めの丘（h>32）に付ける（2026-12-07）。
  if (slope > 4 || h > 32) return "dirt";
  // 草は2色を市松に混ぜて平坦な単色を避ける（位置は呼び出し側で決める）。
  return "grass";
}

/** 点が湖の周りのスラープ地帯か（湖の楕円の 1.5倍の内側。2026-12-07）。
 * スラープに覆われた地形は明るい青で塗る（buildTerrainMesh 側で使う）。 */
export function isSlurpGround(
  x: number,
  z: number,
  lakes: ReadonlyArray<{ x: number; z: number; rx: number; rz: number }>,
): boolean {
  for (const lake of lakes) {
    const ex = (x - lake.x) / (lake.rx * 1.5);
    const ez = (z - lake.z) / (lake.rz * 1.5);
    if (ex * ex + ez * ez <= 1) return true;
  }
  return false;
}

// 2026-12-19 見た目作り直し：ACES トーンマッピング前提で彩度と明度を
// 上げ、本家の鮮やかな島の色に寄せた（旧色は灰色がかって沈んでいた）。
export const TERRAIN_COLORS: Record<TerrainColorKind, [number, number, number]> = {
  sand: [0.96, 0.85, 0.55],
  grass: [0.3, 0.68, 0.24],
  grass2: [0.42, 0.78, 0.3],
  dirt: [0.62, 0.47, 0.3],
  rock: [0.58, 0.6, 0.66],
  snow: [0.97, 0.98, 1.0],
  cherry: [0.45, 0.62, 0.85],
  desert: [0.85, 0.55, 0.28],
  slurp: [0.16, 0.68, 0.95],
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
  /** 巨大な壁の区間数（2026-12-07・Barrier Bay 化）。 */
  wallSegments: number;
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
    colorCounts: { sand: 0, grass: 0, grass2: 0, dirt: 0, rock: 0, snow: 0, cherry: 0, desert: 0, slurp: 0 },
    biomeCounts: { snow: 0, cherry: 0, grass: 0, desert: 0 },
    lakeCount: (world.lakes ?? []).length,
    roadSegments: (world.roads ?? []).reduce((a, r) => a + Math.max(0, (r.path ?? []).length - 1), 0),
    bridgeCount: (world.bridges ?? []).length,
    landmarkCount: (world.landmarks ?? []).length,
    wallSegments: 0,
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
      color: 0x1f8fd6,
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
    color: 0x35b6e8,
    transparent: true,
    opacity: 0.9,
  });
  // 浅瀬：湖より一回り大きい砂色の楕円を y=1.0 に置く。地形が 1.0m より
  // 高い場所では地形に隠れ、低い場所（湖岸の水中）だけが見えるため、
  // 湖の縁に浅瀬の帯ができる（2026-12-07・水辺の作り込み）。
  // 湖面（y=1.02）より 2cm 低いため z-fighting しない。
  const shallowMat = new THREE.MeshLambertMaterial({
    color: 0xc2a86b,
    transparent: true,
    opacity: 0.55,
  });
  for (const lake of lakes) {
    const shallowGeo = new THREE.CircleGeometry(1, 24);
    shallowGeo.rotateX(-Math.PI / 2);
    const shallow = new THREE.Mesh(shallowGeo, shallowMat);
    shallow.position.set(lake.x, SEA_LEVEL_Y - 0.02, lake.z);
    shallow.scale.set(Math.max(1, lake.rx * 1.3), 1, Math.max(1, lake.rz * 1.3));
    shallow.receiveShadow = true;
    shallow.name = "lakeShallow";
    group.add(shallow);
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
  face: 0x8d8d8d,
  silos: 0xc0392b,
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
      // 船：船体＋マスト＋帆。沖の島の上に置くため、まず砂の島の土台を
      // 敷く（2026-12-07・Barrier Bay 化。西海岸・南海岸の沖の島々）。
      add(sphereGeo, 0xc2a86b, lm.x, baseY + 0.4, lm.z, 16, 2.2, 12, "landmark-isle");
      add(boxGeo, color, lm.x, baseY + 2.4, lm.z, 9, 1.8, 3.2, "landmark-boat-hull");
      add(boxGeo, 0x5d4037, lm.x, baseY + 6.2, lm.z, 0.35, 7, 0.35, "landmark-boat-mast");
      add(boxGeo, 0xffffff, lm.x + 1.8, baseY + 6.7, lm.z, 3.4, 4.5, 0.15, "landmark-boat-sail");
    } else if (lm.kind === "face") {
      // 石の顔（2026-12-07・Weeping Waters）：丘に彫られた巨大な顔。
      // 平たい岩の板＋目の窪み2つ＋鼻筋。遠くから見える目印にする。
      add(boxGeo, color, lm.x, baseY + 4, lm.z, 9, 8, 2.5, "landmark-face-head");
      for (const side of [-1, 1]) {
        add(boxGeo, 0x1a1a1a, lm.x + side * 2.2, baseY + 5.2, lm.z + 1.4, 2.0, 1.0, 0.4, "landmark-face-eye");
      }
      add(boxGeo, 0x6e6e6e, lm.x, baseY + 3.2, lm.z + 1.4, 1.2, 2.4, 0.5, "landmark-face-nose");
      add(boxGeo, 0x1a1a1a, lm.x, baseY + 1.4, lm.z + 1.4, 3.4, 0.7, 0.4, "landmark-face-mouth");
    } else if (lm.kind === "silos") {
      // サイロ群（2026-12-07・Flaming Fields の Liquid Regret Pepper Farm）：
      // 赤い円筒サイロ2本＋先端の唐辛子（赤い円錐）。
      for (const side of [-1, 1]) {
        add(sphereGeo, color, lm.x + side * 4.5, baseY + 5, lm.z, 2.6, 5, 2.6, "landmark-silo");
        add(coneGeo, 0xe53935, lm.x + side * 4.5, baseY + 11.5, lm.z, 1.4, 2.6, 1.4, "landmark-silo-pepper");
      }
      add(boxGeo, 0x8d6e63, lm.x, baseY + 1.2, lm.z + 5, 7, 2.4, 1.5, "landmark-silo-barn");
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

export interface BarrierWallBuildStats {
  /** 壁の区間数（-950〜950 を 50m 刻みで 39 区間）。 */
  wallSegments: number;
  /** 壁の高さ（m。fortniteTerrain.ts の WALL_HEIGHT）。 */
  wallHeight: number;
}

export interface BarrierWallBuildResult {
  group: InstanceType<ThreeNS["Group"]>;
  stats: BarrierWallBuildStats;
}

/**
 * 島の東端の巨大な壁を作る（2026-12-07・Barrier Bay 化。v44.00）。
 * 壁は東の縁を北の雪から南東まで曲がりながら走る。中心線は
 * fortniteTerrain.ts の getWallX（単一の出典）。区間ごとに1個の
 * 石の箱を置き、1個の InstancedMesh に集約する（ドローコールは1回。
 * 学校PCの描画負荷に注意）。高さ 70m・厚さ 10m。頂部には低い
 * 歯（crenellation）を2個目の InstancedMesh で付ける。
 * 移動の当たり判定は付けない（見た目のみ。エンジン班への申し送り）。
 */
export function buildBarrierWall(
  THREE: ThreeNS,
  world: World,
): BarrierWallBuildResult {
  const group = new THREE.Group();
  group.name = "barrierWall";
  const boxGeo = new THREE.BoxGeometry(1, 1, 1);
  const wallMat = new THREE.MeshLambertMaterial({ color: 0xb8b2a4 });
  const trimMat = new THREE.MeshLambertMaterial({ color: 0x8f887a });
  const dummy = new THREE.Object3D();
  const segments: { x: number; z: number; y: number; rotY: number }[] = [];
  for (let z = -950; z <= 950; z += WALL_SEGMENT_STEP) {
    const x = getWallX(z);
    // 次の区間との向き（壁の曲がりに沿わせる）。
    const x2 = getWallX(Math.min(950, z + WALL_SEGMENT_STEP));
    const rotY = Math.atan2(x2 - x, WALL_SEGMENT_STEP);
    const baseY = world.heightAt(x, z);
    segments.push({ x, z, y: baseY + WALL_HEIGHT / 2, rotY });
  }
  const wall = new THREE.InstancedMesh(boxGeo, wallMat, segments.length);
  segments.forEach((s, i) => {
    dummy.position.set(s.x, s.y, s.z);
    dummy.rotation.set(0, s.rotY, 0);
    dummy.scale.set(10, WALL_HEIGHT, WALL_SEGMENT_STEP + 2);
    dummy.updateMatrix();
    wall.setMatrixAt(i, dummy.matrix);
  });
  wall.instanceMatrix.needsUpdate = true;
  wall.castShadow = true;
  wall.name = "barrierWallSegments";
  group.add(wall);
  // 頂部の歯：区間ごとに1個、壁の頂上に置く（2個目の InstancedMesh）。
  const teeth = new THREE.InstancedMesh(boxGeo, trimMat, segments.length);
  segments.forEach((s, i) => {
    dummy.position.set(s.x, s.y + WALL_HEIGHT / 2 + 1.5, s.z);
    dummy.rotation.set(0, s.rotY, 0);
    dummy.scale.set(11, 3, 12);
    dummy.updateMatrix();
    teeth.setMatrixAt(i, dummy.matrix);
  });
  teeth.instanceMatrix.needsUpdate = true;
  teeth.name = "barrierWallTeeth";
  group.add(teeth);
  return {
    group,
    stats: { wallSegments: segments.length, wallHeight: WALL_HEIGHT },
  };
}

/**
 * 地形メッシュを作る。現行は SEG=64（1マス 31.25m）で丘が潰れて
 * 平らに見える。既定 SEG=128（1マス 15.625m＝ハイトマップの
 * グリッド間隔と一致）で起伏をそのまま出す。頂点カラーは
 * terrainColorKind の到達可能な閾値で塗り分ける。
 * 2330-map：頂点色にバイオームを反映し、海面・湖面・道路・橋・
 * ランドマーク・壁を地形メッシュの子として一緒に付ける（FortniteGame.tsx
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
    slurp: 0,
  };
  const biomeCounts: Record<BiomeKind, number> = { snow: 0, cherry: 0, grass: 0, desert: 0 };
  const lakes = world.lakes ?? [];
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
    // スラープ地帯（2026-12-07）：湖の周りの草・青い森は明るい青で塗る
    // （砂浜・岩・土・雪冠はそのまま）。
    if (
      (kind === "grass" || kind === "grass2" || kind === "cherry") &&
      isSlurpGround(x, z, lakes)
    ) {
      kind = "slurp";
    }
    if (kind === "grass") {
      // 市松のばらつき（決定的。頂点座標から決める）。
      kind = (Math.floor(x / 16) + Math.floor(z / 16)) % 2 === 0 ? "grass" : "grass2";
    }
    colorCounts[kind]++;
    const c = TERRAIN_COLORS[kind];
    // 決定的な色むら（2026-12-19）：単色のベタ塗りを避け、草地に
    // 濃淡のパッチを作る。高さでも少し明るくする。
    const jitter = 0.92 + hash2i(Math.floor(x / 24), Math.floor(z / 24), 913) * 0.16;
    const heightTint = 1 + Math.min(0.12, Math.max(0, h) * 0.0016);
    const m = jitter * heightTint;
    colors[i * 3] = Math.min(1, c[0] * m);
    colors[i * 3 + 1] = Math.min(1, c[1] * m);
    colors[i * 3 + 2] = Math.min(1, c[2] * m);
  }
  geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(
    geo,
    new THREE.MeshLambertMaterial({ vertexColors: true }),
  );
  mesh.receiveShadow = true;
  mesh.name = "terrain";
  // 水面・道路・橋・ランドマーク・壁を子として付ける（2330-map #4・#5・#7、2026-12-07 壁）。
  const water = buildWater(THREE, world);
  const roads = buildRoadsAndBridges(THREE, world);
  const landmarks = buildLandmarks(THREE, world);
  const wall = buildBarrierWall(THREE, world);
  mesh.add(water.group);
  mesh.add(roads.group);
  mesh.add(landmarks.group);
  mesh.add(wall.group);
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
      wallSegments: wall.stats.wallSegments,
    },
  };
}

// ---------------------------------------------------------------------------
// 建物
// ---------------------------------------------------------------------------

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
  /** 1階の家具の個数。 */
  furnitureGround: number;
  /** 2階以上の家具の個数。 */
  furnitureUpper: number;
  /** 階段の数（1階→2階の登り1便を1と数える）。 */
  stairCount: number;
  /** 階段開口部（2階以上の床スラブの穴）の数。 */
  stairwellCount: number;
  /** 床スラブの数（階ごとに1枚。2階以上は開口部つきで分割するため複数枚）。 */
  floorSlabCount: number;
  /** 屋根の形ごとの棟数（gable / shed / flat）。 */
  roofStyles: Record<string, number>;
  /** 煙突の数。 */
  chimneyCount: number;
  /** 店のひさしの数。 */
  awningCount: number;
  /** 窓の鎧戸（シャッター）のインスタンス数。 */
  shutterCount: number;
  /** ボス拠点の建物の数（3拠点・各1棟）。 */
  bossBuildingCount: number;
  /** 灯台（Biters Bay の最大の建物）の数。 */
  lighthouseCount: number;
  /** 天文台（Signal Summit の塔）の数。 */
  observatoryCount: number;
  /** 農家（Flaming Fields の家）の数。 */
  farmhouseCount: number;
  /** 内装グループの数（＝建物数。近距離LOD用）。 */
  interiorGroupCount: number;
}

export interface BuildingBuildResult {
  group: InstanceType<ThreeNS["Group"]>;
  /**
   * 建物ごとの内装グループ（床スラブ・階段・家具だけを入れる。
   * FortniteGame.tsx が近距離（150m以内）のものだけ表示する LOD 用。
   * 外観（壁・屋根・窓）は常に表示する）。
   */
  interiors: { group: InstanceType<ThreeNS["Group"]>; x: number; z: number }[];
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
 * ボス拠点（2026-12-07 Team B）。B-15 の3ボスがいる拠点で、対応は
 * A班の POI_DEFS 注釈（outputlag「Fortnite Barrier Bay Map: All 14
 * Locations & Bosses」2026-12-07 確認）と同じ。
 * Peely's Point＝Wall Warden Peely、Pitcher's Pit＝Wall Warden Brite
 * Bomber、Flaming Fields＝Joey Caliente。
 * 各拠点の主棟（最大の建物1棟）をボスらしい見た目にする。
 */
export const BOSS_STRONGHOLDS: Record<string, { boss: string }> = {
  "Peely's Point": { boss: "Wall Warden Peely" },
  "Pitcher's Pit": { boss: "Wall Warden Brite Bomber" },
  "Flaming Fields": { boss: "Joey Caliente" },
};

/** 建物の特別な役割（描画と宝箱配置で使う）。 */
export type BuildingSpecialRole = "boss" | "lighthouse" | "observatory" | null;

/**
 * 建物の特別な役割を決める（2026-12-07 Team B。決定的・建物データのみ）。
 * boss：ボス拠点で最大の建物1棟。lighthouse：Biters Bay（北西の入り江）
 * で最大の建物1棟。observatory：Signal Summit（雪山の観測所）の塔1棟。
 */
export function buildingSpecialRole(world: World, b: Building): BuildingSpecialRole {
  if (b.poi && BOSS_STRONGHOLDS[b.poi]) {
    const sibs = world.buildings.filter((o) => o.poi === b.poi);
    if (sibs.length > 0) {
      const biggest = sibs.reduce((a, o) => (o.w * o.d > a.w * a.d ? o : a), sibs[0]);
      if (biggest === b) return "boss";
    }
  }
  if (b.poi === "Biters Bay") {
    const sibs = world.buildings.filter((o) => o.poi === "Biters Bay");
    if (sibs.length > 0) {
      const biggest = sibs.reduce((a, o) => (o.w * o.d > a.w * a.d ? o : a), sibs[0]);
      if (biggest === b) return "lighthouse";
    }
  }
  if (b.poi === "Signal Summit" && b.kind === "tower") {
    const first = world.buildings.find((o) => o.poi === "Signal Summit" && o.kind === "tower");
    if (first === b) return "observatory";
  }
  return null;
}

/** 農家（Flaming Fields＝農地の家。赤い壁＋急勾配の屋根＋サイロ）。 */
export function isFarmhouseBuilding(b: Building): boolean {
  return b.poi === "Flaming Fields" && b.kind === "house";
}

/** 屋根の形（2026-12-07 Team B：同じ箱の繰り返しをなくす）。 */
export type BuildingRoofStyle = "gable" | "shed" | "flat";

/**
 * 屋根の形を決める（決定的・建物位置のハッシュ）。倉庫・塔は平屋根のまま。
 * 家・店は切妻 55%／片流れ 25%／平屋根 20%。農家・ボス棟は切妻に固定する。
 */
export function buildingRoofStyle(b: Building): BuildingRoofStyle {
  if (b.kind === "warehouse" || b.kind === "tower") return "flat";
  if (isFarmhouseBuilding(b)) return "gable";
  if (b.poi && BOSS_STRONGHOLDS[b.poi]) return "gable";
  const h = hash2i(Math.round(b.x), Math.round(b.z), 21);
  if (h < 0.55) return "gable";
  if (h < 0.8) return "shed";
  return "flat";
}

/** 建物ローカル座標の矩形（x = 横・z = 奥行き。回転前の座標）。 */
export interface LocalRect {
  minLx: number;
  maxLx: number;
  minLz: number;
  maxLz: number;
}

/** 室内階段の配置（2026-12-07 Team B：描画とエンジンで共有する唯一の定義）。 */
export interface BuildingStairLayout {
  /** 階段中心のローカル x（西壁寄り）。 */
  lx: number;
  /** 階段の水平走行（m。ローカル z 方向）。 */
  run: number;
  /** 階段幅（m）。 */
  width: number;
}

/** 建物の内装レイアウト（階段・階段開口部）。2階建て未満は両方 null。 */
export interface BuildingInteriorLayout {
  stair: BuildingStairLayout | null;
  /** 2階以上の床スラブの階段開口部（ローカル矩形。階段の真上）。 */
  stairwell: LocalRect | null;
}

/**
 * 建物の内装レイアウトを決める（2026-12-07 Team B）。描画
 * （buildBuildings）・エンジンの歩行判定（fortniteEngine.ts の
 * buildingSurfaces / buildingStairSurfaceUnderFeet）・宝箱配置
 * （fortniteTerrain.ts の2階宝箱スポット）がすべてこの関数を使う。
 * 階段は西壁寄り（ローカル x = -w/2+1.3）に置き、ローカル +z 側が
 * 低い端・-z 側が 2階への到着口になる（描画の斜めの板と同じ向き）。
 */
export function buildingInteriorLayout(b: Building): BuildingInteriorLayout {
  if (b.floors < 2) return { stair: null, stairwell: null };
  const run = Math.max(2, b.d * 0.55);
  const lx = -b.w / 2 + 1.3;
  const width = 1.6;
  return {
    stair: { lx, run, width },
    stairwell: {
      minLx: lx - width / 2,
      maxLx: lx + width / 2,
      minLz: -run / 2,
      maxLz: run / 2,
    },
  };
}

/**
 * ある階の床スラブの分割（2026-12-07 Team B）。1階は全面1枚。
 * 2階以上は階段開口部を避けて分割する（開口部の東・西・北・南の
 * 最大4枚。狭すぎるものは落とす）。描画とエンジンの足場で同じ分割を使う。
 */
export function buildingFloorSlabRects(b: Building, floorIndex: number): LocalRect[] {
  const hw = b.w / 2;
  const hd = b.d / 2;
  const inset = 0.35;
  const full: LocalRect = {
    minLx: -hw + inset,
    maxLx: hw - inset,
    minLz: -hd + inset,
    maxLz: hd - inset,
  };
  if (floorIndex === 0) return [full];
  const sw = buildingInteriorLayout(b).stairwell;
  if (!sw) return [full];
  const rects: LocalRect[] = [];
  if (sw.maxLx < full.maxLx) {
    rects.push({ minLx: sw.maxLx, maxLx: full.maxLx, minLz: full.minLz, maxLz: full.maxLz });
  }
  if (full.minLx < sw.minLx) {
    rects.push({ minLx: full.minLx, maxLx: sw.minLx, minLz: full.minLz, maxLz: full.maxLz });
  }
  if (full.minLz < sw.minLz) {
    rects.push({ minLx: sw.minLx, maxLx: sw.maxLx, minLz: full.minLz, maxLz: sw.minLz });
  }
  if (sw.maxLz < full.maxLz) {
    rects.push({ minLx: sw.minLx, maxLx: sw.maxLx, minLz: sw.maxLz, maxLz: full.maxLz });
  }
  return rects.filter((r) => r.maxLx - r.minLx > 0.2 && r.maxLz - r.minLz > 0.2);
}

/** 建物ローカル矩形をワールド座標の AABB に変換する（回転を考慮）。 */
export function localRectToWorldAABB(
  b: Building,
  r: LocalRect,
): { minX: number; maxX: number; minZ: number; maxZ: number } {
  const cos = Math.cos(b.rotY);
  const sin = Math.sin(b.rotY);
  const corners = [
    [r.minLx, r.minLz],
    [r.maxLx, r.minLz],
    [r.minLx, r.maxLz],
    [r.maxLx, r.maxLz],
  ].map(([lx, lz]) => ({ x: b.x + lx * cos - lz * sin, z: b.z + lx * sin + lz * cos }));
  const xs = corners.map((c) => c.x);
  const zs = corners.map((c) => c.z);
  return {
    minX: Math.min(...xs),
    maxX: Math.max(...xs),
    minZ: Math.min(...zs),
    maxZ: Math.max(...zs),
  };
}

/**
 * 建物メッシュ群を作る。現行は「階数分の素の箱＋平板屋根＋看板＋段差」
 * だけで窓・ドア開口部が無く、種別（house/shop/tower/warehouse）の
 * 見た目の違いも階数しかない。ここでは createWorld の buildings
 * （kind / floors / rooms / accent / doors / steps）をそのまま使い、
 * 壁・窓（InstancedMesh に集約）・ドア開口部・屋根・看板を作る。
 * 2026-12-07 Team B：屋根の形・煙突・鎧戸・ひさし・倉庫のドック／
 * サイロ・塔の銃眼／旗・灯台／風車／農家／ボス拠点の意匠を追加し、
 * 内装は 2階まで家具を置き、階段開口部つきの床スラブにする。
 * 耐久値・ダメージ・当たり判定には触らない（見た目のみ。ただし
 * 室内階段・2階の床の歩行判定はエンジン側で buildingInteriorLayout
 * と同じ寸法で付ける）。
 */
export function buildBuildings(
  THREE: ThreeNS,
  world: World,
): BuildingBuildResult {
  const group = new THREE.Group();
  group.name = "buildings";
  const interiors: BuildingBuildResult["interiors"] = [];
  const boxGeo = new THREE.BoxGeometry(1, 1, 1);
  const cylGeo = new THREE.CylinderGeometry(1, 1, 1, 10);
  const coneGeo = new THREE.ConeGeometry(1, 1, 8);
  const sphereGeo = new THREE.SphereGeometry(1, 12, 8);
  // 壁色：種別＋階パリティ＋役割（農家・灯台・ボス）＋3段階の色調で
  // キャッシュする（棟ごとの完全な個別色にするとマテリアルが増えすぎる）。
  const wallMats = new Map<string, InstanceType<ThreeNS["MeshLambertMaterial"]>>();
  const wallColorFor = (b: Building, role: BuildingSpecialRole, farmhouse: boolean): number => {
    if (farmhouse) return 0x9e4a3a;
    if (role === "lighthouse") return 0xf5f0e1;
    const base = BUILDING_WALL_COLORS[b.kind ?? "house"] ?? 0xd8cfc0;
    if (role === "boss") return new THREE.Color(base).multiplyScalar(0.88).getHex();
    return base;
  };
  const wallMatFor = (b: Building, floor: number, role: BuildingSpecialRole, farmhouse: boolean) => {
    const tint = Math.floor(hash2i(Math.round(b.x), Math.round(b.z), 31) * 3);
    const key = `${b.kind ?? "house"}:${floor % 2}:${role ?? ""}:${farmhouse ? "farm" : ""}:${tint}`;
    let m = wallMats.get(key);
    if (!m) {
      const base = new THREE.Color(wallColorFor(b, role, farmhouse));
      // 階ごとに微妙に色を変えて階の境目が見えるようにする。
      if (floor % 2 === 1) base.multiplyScalar(0.92);
      // 棟ごとの色調（0.94〜1.0）。同じ箱の繰り返しに見えないようにする。
      base.multiplyScalar(0.94 + tint * 0.03);
      m = new THREE.MeshLambertMaterial({ color: base.getHex() });
      wallMats.set(key, m);
    }
    return m;
  };
  const roofMatCache = new Map<string, InstanceType<ThreeNS["MeshLambertMaterial"]>>();
  const roofMatFor = (b: Building, role: BuildingSpecialRole) => {
    const key = `${b.accent ?? "default"}:${role ?? ""}`;
    let m = roofMatCache.get(key);
    if (!m) {
      // ボス棟の屋根はアクセント色を濃くする。
      const c = new THREE.Color(b.accent ? b.accent : "#7a4a3a");
      if (role === "boss") c.multiplyScalar(0.75);
      m = new THREE.MeshLambertMaterial({ color: c.getHex() });
      roofMatCache.set(key, m);
    }
    return m;
  };
  const glassMat = new THREE.MeshLambertMaterial({ color: 0x1e3a5f });
  const recessMat = new THREE.MeshLambertMaterial({ color: 0x2b2018 });
  const trimMat = new THREE.MeshLambertMaterial({ color: 0x6b4a2f });
  const goldMat = new THREE.MeshLambertMaterial({ color: 0xd4af37 });
  const brickMat = new THREE.MeshLambertMaterial({ color: 0x8a4a3a });
  const brazierMat = new THREE.MeshLambertMaterial({ color: 0xff7a1a, emissive: 0xaa4400 });
  const lampMat = new THREE.MeshLambertMaterial({ color: 0xffe082, emissive: 0xaa8800 });
  const redBandMat = new THREE.MeshLambertMaterial({ color: 0xc0392b });
  const siloMat = new THREE.MeshLambertMaterial({ color: 0xb8c4cc });
  const bladeMat = new THREE.MeshLambertMaterial({ color: 0xf5f0e1 });

  // 窓ガラスとドア開口部は全棟まとめて InstancedMesh 2個に集約する
  // （棟数×窓数の個別メッシュを作らない。学校PCのドローコール対策）。
  // 小さな繰り返し意匠（鎧戸・銃眼）も1個の InstancedMesh に集約する
  // （色はインスタンスカラーで変える）。
  type Placement = { x: number; y: number; z: number; sx: number; sy: number; sz: number; rotY: number };
  const windowPlacements: Placement[] = [];
  const recessPlacements: Placement[] = [];
  const trimPlacements: Placement[] = [];
  const detailPlacements: (Placement & { color: number })[] = [];

  let wallMeshes = 0;
  let roofMeshes = 0;
  let signMeshes = 0;
  let interiorMeshes = 0;
  let furnitureCount = 0;
  let furnitureGround = 0;
  let furnitureUpper = 0;
  let stairCount = 0;
  let stairwellCount = 0;
  let floorSlabCount = 0;
  let chimneyCount = 0;
  let awningCount = 0;
  const roofStyles: Record<string, number> = {};
  let bossBuildingCount = 0;
  let lighthouseCount = 0;
  let observatoryCount = 0;
  let farmhouseCount = 0;
  // 内装用の共有マテリアル（見た目のみ。家具のHP・素材ドロップは
  // エンジン側のため本ラウンドでは付けない）。
  const slabMat = new THREE.MeshLambertMaterial({ color: 0x8a6a42 });
  const stairMat = new THREE.MeshLambertMaterial({ color: 0x9c7a4a });
  const furnitureWoodMat = new THREE.MeshLambertMaterial({ color: 0x7a5a34 });
  const furnitureFabricMat = new THREE.MeshLambertMaterial({ color: 0x7a9cc6 });
  const furnitureClothMat = new THREE.MeshLambertMaterial({ color: 0xc67a7a });
  const rugMat = new THREE.MeshLambertMaterial({ color: 0x8a6d8a });
  const rugMat2 = new THREE.MeshLambertMaterial({ color: 0x6d8a6d });

  for (const b of world.buildings) {
    const role = buildingSpecialRole(world, b);
    const farmhouse = isFarmhouseBuilding(b);
    const roofStyle = buildingRoofStyle(b);
    roofStyles[roofStyle] = (roofStyles[roofStyle] ?? 0) + 1;
    if (role === "boss") bossBuildingCount++;
    if (role === "lighthouse") lighthouseCount++;
    if (role === "observatory") observatoryCount++;
    if (farmhouse) farmhouseCount++;
    const baseY = world.heightAt(b.x, b.z);
    const cos = Math.cos(b.rotY);
    const sin = Math.sin(b.rotY);
    // ローカル座標 (lx, lz) → ワールド座標。
    const toWorld = (lx: number, lz: number): { x: number; z: number } => ({
      x: b.x + lx * cos - lz * sin,
      z: b.z + lx * sin + lz * cos,
    });
    // 内装グループ（床・階段・家具だけ。近距離LODで表示切替する）。
    const interiorGroup = new THREE.Group();
    interiorGroup.name = `interior-${interiors.length}`;
    group.add(interiorGroup);
    interiors.push({ group: interiorGroup, x: b.x, z: b.z });
    // 壁：階ごとの箱（現行と同じ寸法・高さ）。
    for (let fi = 0; fi < b.floors; fi++) {
      const m = new THREE.Mesh(boxGeo, wallMatFor(b, fi, role, farmhouse));
      m.position.set(b.x, baseY + BUILDING_FLOOR_H / 2 + fi * BUILDING_FLOOR_H, b.z);
      m.scale.set(b.w, BUILDING_FLOOR_H, b.d);
      m.rotation.y = b.rotY;
      m.castShadow = true;
      m.receiveShadow = true;
      group.add(m);
      wallMeshes++;
    }
    // ---- 内装（2330-map #18＋2026-12-07 Team B。外観の殻と当たり判定
    // （AABB）は変えない。家具・床・階段は内装グループに入れる） ----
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
      interiorGroup.add(m);
      interiorMeshes++;
    };
    // 家具1点（種類ごとの形。敷物つき。floorY = その階の床面の高さ）。
    const furnitureKinds = ["table", "bed", "shelf", "pallet", "chair"] as const;
    const addFurniturePiece = (
      kind: (typeof furnitureKinds)[number] | "counter" | "crate" | "throne",
      lx: number,
      lz: number,
      floorY: number,
      floorIndex: number,
    ): void => {
      const w = toWorld(lx, lz);
      const fy = floorY + 0.15;
      if (kind === "table") {
        addInterior(furnitureWoodMat, w.x, fy + 0.75, w.z, 1.8, 0.12, 1.0, b.rotY, 0, "interior-table");
        addInterior(furnitureWoodMat, w.x, fy + 0.38, w.z, 0.18, 0.75, 0.18, b.rotY, 0, "interior-table-leg");
        addInterior(floorIndex % 2 === 0 ? rugMat : rugMat2, w.x, fy + 0.03, w.z, 2.6, 0.06, 1.8, b.rotY, 0, "interior-rug");
      } else if (kind === "bed") {
        addInterior(furnitureFabricMat, w.x, fy + 0.25, w.z, 2.0, 0.45, 1.0, b.rotY, 0, "interior-bed");
        addInterior(furnitureClothMat, w.x - 0.7, fy + 0.55, w.z, 0.5, 0.18, 0.9, b.rotY, 0, "interior-bed-pillow");
        addInterior(floorIndex % 2 === 0 ? rugMat : rugMat2, w.x, fy + 0.03, w.z, 2.6, 0.06, 1.8, b.rotY, 0, "interior-rug");
      } else if (kind === "shelf") {
        addInterior(furnitureWoodMat, w.x, fy + 0.9, w.z, 0.5, 1.8, 1.2, b.rotY, 0, "interior-shelf");
      } else if (kind === "chair") {
        addInterior(furnitureWoodMat, w.x, fy + 0.45, w.z, 0.5, 0.1, 0.5, b.rotY, 0, "interior-chair");
        addInterior(furnitureWoodMat, w.x, fy + 0.75, w.z - 0.22, 0.5, 0.6, 0.08, b.rotY, 0, "interior-chair-back");
      } else if (kind === "counter") {
        // 店のカウンター（長い台＋棚）。
        addInterior(furnitureWoodMat, w.x, fy + 0.55, w.z, 3.2, 1.1, 0.8, b.rotY, 0, "interior-counter");
        addInterior(furnitureWoodMat, w.x, fy + 1.4, w.z - 0.3, 3.2, 0.1, 0.5, b.rotY, 0, "interior-counter-shelf");
      } else if (kind === "crate") {
        // 倉庫の荷箱（2段積み）。
        addInterior(furnitureWoodMat, w.x, fy + 0.4, w.z, 1.1, 0.8, 1.1, b.rotY, 0, "interior-crate");
        addInterior(furnitureWoodMat, w.x, fy + 1.1, w.z, 0.9, 0.6, 0.9, b.rotY, 0, "interior-crate-top");
      } else if (kind === "throne") {
        // ボス棟の玉座（大きな椅子＋金の縁）。
        addInterior(furnitureFabricMat, w.x, fy + 0.5, w.z, 1.2, 0.4, 1.0, b.rotY, 0, "interior-throne");
        addInterior(furnitureFabricMat, w.x, fy + 1.2, w.z - 0.4, 1.2, 1.6, 0.15, b.rotY, 0, "interior-throne-back");
        addInterior(goldMat, w.x, fy + 0.75, w.z, 1.3, 0.08, 1.05, b.rotY, 0, "interior-throne-trim");
      } else {
        // パレット（木材の平たい台）。
        addInterior(furnitureWoodMat, w.x, fy + 0.08, w.z, 1.2, 0.15, 1.2, b.rotY, 0, "interior-pallet");
      }
      furnitureCount++;
      if (floorIndex === 0) furnitureGround++;
      else furnitureUpper++;
    };
    // 床スラブ：各階の床面（2階以上は階段開口部つきで分割する）。
    for (let fi = 0; fi < b.floors; fi++) {
      for (const r of buildingFloorSlabRects(b, fi)) {
        const cx = (r.minLx + r.maxLx) / 2;
        const cz = (r.minLz + r.maxLz) / 2;
        const w = toWorld(cx, cz);
        addInterior(
          slabMat,
          w.x, baseY + fi * BUILDING_FLOOR_H + 0.08, w.z,
          Math.max(0.3, r.maxLx - r.minLx), 0.15, Math.max(0.3, r.maxLz - r.minLz),
          b.rotY, 0, "interior-slab",
        );
        floorSlabCount++;
      }
      if (fi >= 1) stairwellCount++;
    }
    // 階段：1階→2階への登り1便を斜めの板＋手すりで表現する（3階以上への
    // 階段は次ラウンド送り）。寸法は buildingInteriorLayout と同一。
    const layout = buildingInteriorLayout(b);
    if (layout.stair) {
      const st = layout.stair;
      const run = st.run;
      const flightLen = Math.hypot(run, BUILDING_FLOOR_H);
      const ang = Math.atan2(BUILDING_FLOOR_H, run);
      const sw = toWorld(st.lx, 0);
      addInterior(
        stairMat,
        sw.x, baseY + BUILDING_FLOOR_H / 2 + 0.1, sw.z,
        st.width, 0.25, flightLen,
        b.rotY, ang, "interior-stairs",
      );
      // 手すり（階段の東側に斜めの細い板＋柱2本）。
      const rail = toWorld(st.lx + st.width / 2 + 0.1, 0);
      addInterior(
        stairMat,
        rail.x, baseY + BUILDING_FLOOR_H / 2 + 0.9, rail.z,
        0.12, 0.12, flightLen,
        b.rotY, ang, "interior-stair-rail",
      );
      stairCount++;
    }
    // 家具：1階は種類ごとに配置する（house / shop / tower / warehouse）。
    // 2階以上は階段開口部を避けた東側に2点置く（house / tower）。
    const start = Math.floor(hash2i(Math.round(b.x), Math.round(b.z), 7) * furnitureKinds.length);
    if (b.kind === "shop") {
      // 店：カウンター＋棚2点。
      addFurniturePiece("counter", 0, -b.d / 2 + 2.2, baseY, 0);
      addFurniturePiece("shelf", -b.w / 2 + 1.2, 0, baseY, 0);
      addFurniturePiece("shelf", b.w / 2 - 1.2, 0, baseY, 0);
    } else if (b.kind === "warehouse") {
      // 倉庫：荷箱・パレットを3点。
      addFurniturePiece("crate", -b.w / 4, -b.d / 4, baseY, 0);
      addFurniturePiece("crate", b.w / 4, b.d / 4, baseY, 0);
      addFurniturePiece("pallet", 0, 0, baseY, 0);
    } else {
      // 家・塔：rooms 数を上限3個として、決定的な順番で種類を割り振る。
      const rooms = Math.max(1, b.rooms ?? 2);
      const pieces = Math.min(rooms, 3);
      for (let pi = 0; pi < pieces; pi++) {
        const kind = furnitureKinds[(start + pi) % furnitureKinds.length];
        const lx = -b.w / 2 + 1.8 + (pi % 2) * Math.max(1, b.w - 3.6);
        const lz = -b.d / 2 + 1.8 + Math.floor(pi / 2) * Math.max(1, b.d - 3.6);
        addFurniturePiece(kind, lx, lz, baseY, 0);
      }
    }
    // 2階以上の家具（house / tower。階段開口部の東側に2点）。
    if (b.floors >= 2 && (b.kind === "house" || b.kind === "tower") && layout.stairwell) {
      const sw = layout.stairwell;
      for (let fi = 1; fi < b.floors; fi++) {
        const floorY = baseY + fi * BUILDING_FLOOR_H;
        const lx = Math.min(sw.maxLx + 1.8, b.w / 2 - 1.6);
        if (lx < sw.maxLx + 0.6) continue;
        const kindA = furnitureKinds[(start + fi) % furnitureKinds.length];
        const kindB = furnitureKinds[(start + fi + 2) % furnitureKinds.length];
        addFurniturePiece(kindA, lx, -b.d / 2 + 2.0, floorY, fi);
        addFurniturePiece(kindB, lx, b.d / 2 - 2.0, floorY, fi);
      }
    }
    // ボス棟の玉座（1階の奥）。
    if (role === "boss") {
      addFurniturePiece("throne", 0, -b.d / 2 + 2.0, baseY, 0);
    }
    const topY = baseY + b.floors * BUILDING_FLOOR_H;
    const roofMat = roofMatFor(b, role);
    if (roofStyle === "flat") {
      // 平屋根：倉庫は換気口、塔はパラペット（銃眼）を付ける。
      const roof = new THREE.Mesh(boxGeo, roofMat);
      roof.position.set(b.x, topY + 0.5, b.z);
      roof.scale.set(b.w + 1, 1.0, b.d + 1);
      roof.rotation.y = b.rotY;
      group.add(roof);
      roofMeshes++;
      if (b.kind === "warehouse") {
        const vent = new THREE.Mesh(boxGeo, trimMat);
        vent.position.set(b.x, topY + 1.2, b.z);
        vent.scale.set(2, 0.8, 2);
        vent.rotation.y = b.rotY;
        group.add(vent);
        roofMeshes++;
        // 荷下ろしドック（正面の低い台＋荷箱）。
        const dockW = toWorld(0, b.d / 2 + 2.0);
        const dock = new THREE.Mesh(boxGeo, trimMat);
        dock.position.set(dockW.x, baseY + 0.25, dockW.z);
        dock.scale.set(4, 0.5, 3);
        dock.rotation.y = b.rotY;
        group.add(dock);
        roofMeshes++;
      }
      if (b.kind === "tower") {
        // 銃眼（パラペット）：屋根の縁に小さな箱を並べる（InstancedMeshへ）。
        const edgeY = topY + 1.1;
        const step = 2.0;
        for (let ex = -b.w / 2 + 0.5; ex <= b.w / 2 - 0.5; ex += step) {
          for (const ez of [-b.d / 2 + 0.2, b.d / 2 - 0.2]) {
            const w = toWorld(ex, ez);
            detailPlacements.push({ x: w.x, y: edgeY, z: w.z, sx: 0.7, sy: 0.7, sz: 0.4, rotY: b.rotY, color: 0x8a8a8a });
          }
        }
        for (let ez = -b.d / 2 + 0.5; ez <= b.d / 2 - 0.5; ez += step) {
          for (const ex of [-b.w / 2 + 0.2, b.w / 2 - 0.2]) {
            const w = toWorld(ex, ez);
            detailPlacements.push({ x: w.x, y: edgeY, z: w.z, sx: 0.4, sy: 0.7, sz: 0.7, rotY: b.rotY, color: 0x8a8a8a });
          }
        }
        // 旗竿＋旗（塔の屋根の上）。
        const pole = new THREE.Mesh(cylGeo, trimMat);
        pole.position.set(b.x, topY + 2.2, b.z);
        pole.scale.set(0.12, 3.2, 0.12);
        group.add(pole);
        roofMeshes++;
        const flag = new THREE.Mesh(boxGeo, roofMat);
        flag.position.set(b.x + Math.sin(b.rotY) * 0.9, topY + 3.4, b.z + Math.cos(b.rotY) * 0.9);
        flag.scale.set(1.6, 0.9, 0.08);
        flag.rotation.y = b.rotY;
        group.add(flag);
        roofMeshes++;
      }
    } else if (roofStyle === "shed") {
      // 片流れ屋根：斜めの板1枚。
      const longSide = Math.max(b.w, b.d);
      const shortSide = Math.min(b.w, b.d);
      const roofH = 1.6;
      const ang = Math.atan2(roofH, shortSide);
      const roof = new THREE.Mesh(boxGeo, roofMat);
      roof.position.set(b.x, topY + roofH / 2 + 0.3, b.z);
      roof.scale.set(b.w >= b.d ? longSide + 1 : shortSide + 1, 0.35, b.w >= b.d ? shortSide + 1 : longSide + 1);
      roof.rotation.y = b.rotY;
      roof.rotation.z = b.w >= b.d ? ang : 0;
      roof.rotation.x = b.w >= b.d ? 0 : -ang;
      roof.castShadow = true;
      group.add(roof);
      roofMeshes++;
    } else {
      // 家・店は切妻屋根：斜めの板2枚。棟木方向は建物の長辺に沿わせる。
      // 農家は急勾配にする。
      const longSide = Math.max(b.w, b.d);
      const shortSide = Math.min(b.w, b.d);
      const slopeLen = shortSide / 2 + 1.2;
      const roofH = farmhouse ? 2.4 : 1.6;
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
    // 煙突（家のみ。半数の棟に付ける）。
    if (b.kind === "house" && hash2i(Math.round(b.x), Math.round(b.z), 41) < 0.5) {
      const ch = toWorld(b.w / 2 - 1.6, -b.d / 4);
      const chimney = new THREE.Mesh(boxGeo, brickMat);
      chimney.position.set(ch.x, topY + 1.0, ch.z);
      chimney.scale.set(0.9, 2.4, 0.9);
      chimney.rotation.y = b.rotY;
      group.add(chimney);
      const cap = new THREE.Mesh(boxGeo, trimMat);
      cap.position.set(ch.x, topY + 2.25, ch.z);
      cap.scale.set(1.1, 0.2, 1.1);
      cap.rotation.y = b.rotY;
      group.add(cap);
      chimneyCount++;
    }
    // 農家のサイロ（家の横の円筒＋円錐の蓋）。
    if (farmhouse) {
      const sw = toWorld(b.w / 2 + 2.6, -b.d / 4);
      const silo = new THREE.Mesh(cylGeo, siloMat);
      silo.position.set(sw.x, baseY + 2.5, sw.z);
      silo.scale.set(1.2, 5, 1.2);
      group.add(silo);
      const cap = new THREE.Mesh(coneGeo, roofMat);
      cap.position.set(sw.x, baseY + 5.6, sw.z);
      cap.scale.set(1.5, 1.4, 1.5);
      group.add(cap);
    }
    // 天文台（Signal Summit の塔）：屋根の上に白いドーム＋アンテナ。
    if (role === "observatory") {
      const dome = new THREE.Mesh(sphereGeo, bladeMat);
      dome.position.set(b.x, topY + 0.9, b.z);
      dome.scale.set(2.4, 1.8, 2.4);
      group.add(dome);
      const antenna = new THREE.Mesh(cylGeo, trimMat);
      antenna.position.set(b.x, topY + 3.2, b.z);
      antenna.scale.set(0.08, 2.0, 0.08);
      group.add(antenna);
    }
    // 灯台（塔の屋根）：赤い帯2本＋屋根の上の灯り＋円錐の蓋。
    if (role === "lighthouse") {
      for (let fi = 0; fi < b.floors; fi++) {
        const band = new THREE.Mesh(boxGeo, redBandMat);
        band.position.set(b.x, baseY + BUILDING_FLOOR_H * (fi + 1) - 0.4, b.z);
        band.scale.set(b.w + 0.3, 0.8, b.d + 0.3);
        band.rotation.y = b.rotY;
        group.add(band);
      }
      const lamp = new THREE.Mesh(boxGeo, lampMat);
      lamp.position.set(b.x, topY + 1.4, b.z);
      lamp.scale.set(1.6, 1.2, 1.6);
      lamp.rotation.y = b.rotY;
      group.add(lamp);
      const cap = new THREE.Mesh(coneGeo, redBandMat);
      cap.position.set(b.x, topY + 2.6, b.z);
      cap.scale.set(1.6, 1.4, 1.6);
      group.add(cap);
    }
    // ボス棟の意匠：金の屋根縁＋正面の幟＋ドア脇の火鉢2つ。
    if (role === "boss") {
      const trim = new THREE.Mesh(boxGeo, goldMat);
      trim.position.set(b.x, topY + 0.15, b.z);
      trim.scale.set(b.w + 0.5, 0.3, b.d + 0.5);
      trim.rotation.y = b.rotY;
      group.add(trim);
      const bannerW = toWorld(0, b.d / 2 + 0.12);
      const banner = new THREE.Mesh(boxGeo, goldMat);
      banner.position.set(bannerW.x, baseY + 2.4, bannerW.z);
      banner.scale.set(1.4, 3.0, 0.12);
      banner.rotation.y = b.rotY;
      group.add(banner);
      for (const off of [-2.2, 2.2]) {
        const bz = toWorld(off, b.d / 2 + 1.0);
        const brazier = new THREE.Mesh(boxGeo, brazierMat);
        brazier.position.set(bz.x, baseY + 0.5, bz.z);
        brazier.scale.set(0.5, 1.0, 0.5);
        brazier.rotation.y = b.rotY;
        group.add(brazier);
      }
    }
    // 窓：各階の正面・背面に並べる。店は1階を大きな店舗窓にする。
    // 塔は細い銃眼窓にする。
    const windowsPerFloor = Math.max(2, Math.floor(b.w / 3));
    const isTower = b.kind === "tower";
    for (let fi = 0; fi < b.floors; fi++) {
      const wy = baseY + 1.9 + fi * BUILDING_FLOOR_H;
      const isShopFront = b.kind === "shop" && fi === 0;
      for (let wi = 0; wi < windowsPerFloor; wi++) {
        const lx = -b.w / 2 + ((wi + 0.5) * b.w) / windowsPerFloor;
        for (const side of [1, -1]) {
          // 店の1階正面は1枚の大きな窓にする（背面は通常窓）。
          if (isShopFront && side === -1) continue;
          const w = toWorld(lx, (side * b.d) / 2);
          const winW = isTower ? 0.6 : isShopFront && side === 1 ? b.w / windowsPerFloor - 0.6 : 1.1;
          const winH = isTower ? 1.6 : isShopFront && side === 1 ? 1.8 : 1.2;
          windowPlacements.push({
            x: w.x,
            y: wy,
            z: w.z,
            sx: winW,
            sy: winH,
            sz: 0.12,
            rotY: b.rotY + (side === 1 ? 0 : Math.PI),
          });
          // 鎧戸（家のみ。1階正面の窓の両脇）。
          if (b.kind === "house" && fi === 0 && side === 1) {
            for (const soff of [-winW / 2 - 0.3, winW / 2 + 0.3]) {
              const sw2 = toWorld(lx + soff, b.d / 2 + 0.03);
              detailPlacements.push({
                x: sw2.x, y: wy, z: sw2.z,
                sx: 0.35, sy: 1.2, sz: 0.08, rotY: b.rotY,
                color: 0x2e5d32,
              });
            }
          }
        }
      }
    }
    // 店のひさし（1階正面の窓の上。アクセント色の斜めの板）。
    if (b.kind === "shop") {
      const aw = toWorld(0, b.d / 2 + 0.9);
      const awning = new THREE.Mesh(boxGeo, roofMat);
      awning.position.set(aw.x, baseY + 3.0, aw.z);
      awning.scale.set(Math.min(b.w * 0.7, 6), 0.15, 1.8);
      awning.rotation.y = b.rotY;
      awning.rotation.x = 0.25;
      group.add(awning);
      awningCount++;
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
  // 小さな繰り返し意匠（鎧戸・銃眼）は1個の InstancedMesh に集約する。
  if (detailPlacements.length > 0) {
    const mesh = new THREE.InstancedMesh(
      boxGeo,
      new THREE.MeshLambertMaterial({ color: 0xffffff }),
      detailPlacements.length,
    );
    const dummy = new THREE.Object3D();
    detailPlacements.forEach((p, i) => {
      dummy.position.set(p.x, p.y, p.z);
      dummy.rotation.set(0, p.rotY, 0);
      dummy.scale.set(p.sx, p.sy, p.sz);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      mesh.setColorAt(i, new THREE.Color(p.color));
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.name = "details";
    group.add(mesh);
  }

  return {
    group,
    interiors,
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
      furnitureGround,
      furnitureUpper,
      stairCount,
      stairwellCount,
      floorSlabCount,
      roofStyles,
      chimneyCount,
      awningCount,
      shutterCount: detailPlacements.filter((p) => p.color === 0x2e5d32).length,
      bossBuildingCount,
      lighthouseCount,
      observatoryCount,
      farmhouseCount,
      interiorGroupCount: interiors.length,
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
