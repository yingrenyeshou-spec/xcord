// フォートナイト・自然物ビルダー（Team D：木・岩・草・茂み・花）。
//
// createWorld の world.props（tree 210 / rock 64 / bush 80 / car 16）を
// 描く。木・岩・車は PROP_DEFAULT_HP（tree:150 / rock:150 / car:200）で
// 破壊可能なので、描画インスタンスとプロップを1対1で対応付け、
// 壊れたときに消せる形で返す（FortniteGame.tsx の propInstances と
// 同じ形：{ prop, hidden, parts: [{ mesh, index, yOff }] }）。
// 草・花は装飾のみ（world.props には無い。HP なし・収穫不可・
// 当たり判定なし）。既存の収穫・破壊の仕組みと矛盾しない。
// three は動的 import したものを引数で受け取る（トップレベル import 禁止）。
import type * as ThreeModule from "three";
import type { Prop, TreeKind, World } from "./fortniteTypes";
import { getBiome, hash2i } from "./fortniteWorld";

export type ThreeNS = typeof ThreeModule;

/** 破壊同期用の対応表（FortniteGame.tsx の ThreeCtx["propInstances"] と同形）。 */
export interface PropInstancePart {
  mesh: InstanceType<ThreeNS["InstancedMesh"]>;
  index: number;
  yOff: number;
}
export interface PropInstance {
  prop: Prop;
  hidden: boolean;
  parts: PropInstancePart[];
}

export interface SceneryCounts {
  trees: number;
  rocks: number;
  bushes: number;
  /** 装飾の草（HPなし・収穫不可）。 */
  grassTufts: number;
  /** 装飾の花（HPなし・収穫不可）。 */
  flowers: number;
  /** InstancedMesh の個数（ドローコール数の目安）。 */
  instancedMeshes: number;
  /** 木の種類別の本数（2330-map #9。treeKind 無しは 'oak' 扱い）。 */
  treesByKind: Record<TreeKind, number>;
  /** 道路沿いのフェンスの柱の数（2026-12-07・Barrier Bay 化）。 */
  fencePosts: number;
  /** Flaming Fields の干し草の数（2026-12-07）。 */
  hayBales: number;
  /** POIの看板の数（2026-12-07）。 */
  poiSigns: number;
}

export interface SceneryBuildResult {
  group: InstanceType<ThreeNS["Group"]>;
  propInstances: PropInstance[];
  counts: SceneryCounts;
}

export interface SceneryOptions {
  /** 草の株数（既定 1800）。0 で草なし。 */
  grassCount?: number;
  /** 花の数（既定 260）。0 で花なし。 */
  flowerCount?: number;
}

/**
 * 建物の内側かどうか（createWorld の placeProps と同じ判定：
 * 建物の外接円＋3m の余白）。草・花を建物の中に生やさないため。
 */
function insideBuilding(world: World, x: number, z: number, margin: number): boolean {
  for (const b of world.buildings) {
    if (Math.hypot(x - b.x, z - b.z) < Math.hypot(b.w, b.d) / 2 + margin) return true;
  }
  return false;
}

/**
 * 自然物を描く。木は幹＋下段の葉＋上段の葉の3層（現行は幹＋円錐1個
 * だけの2層で、のっぺりした三角に見える）。岩は面の出た多面体、
 * 茂みは潰した球、草は細い円錐の株、花は小さな球＋茎なしの
 * インスタンスカラー付き球で、軽量な InstancedMesh に集約する。
 * 配置はすべて world.props / world.seed から決定的に決まる
 * （Math.random 不使用）。
 */
export function buildScenery(
  THREE: ThreeNS,
  world: World,
  opts: SceneryOptions = {},
): SceneryBuildResult {
  const grassCount = opts.grassCount ?? 1800;
  const flowerCount = opts.flowerCount ?? 260;
  const group = new THREE.Group();
  group.name = "scenery";
  const propInstances: PropInstance[] = [];

  const byKind = new Map<string, Prop[]>();
  for (const p of world.props) {
    const arr = byKind.get(p.kind) ?? [];
    arr.push(p);
    byKind.set(p.kind, arr);
  }
  const dummy = new THREE.Object3D();

  const addInstanced = (
    list: Prop[],
    geo: InstanceType<ThreeNS["BufferGeometry"]>,
    mat: InstanceType<ThreeNS["Material"]>,
    yOff: number,
    name: string,
  ): InstanceType<ThreeNS["InstancedMesh"]> | null => {
    if (list.length === 0) return null;
    const mesh = new THREE.InstancedMesh(
      geo as unknown as InstanceType<ThreeNS["BoxGeometry"]>,
      mat,
      list.length,
    );
    list.forEach((p, i) => {
      dummy.position.set(p.x, p.y + yOff * p.scale, p.z);
      dummy.rotation.set(0, p.rotY, 0);
      dummy.scale.setScalar(p.scale);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    });
    mesh.instanceMatrix.needsUpdate = true;
    mesh.name = name;
    group.add(mesh);
    return mesh;
  };

  const trees = byKind.get("tree") ?? [];
  const rocks = byKind.get("rock") ?? [];
  const bushes = byKind.get("bush") ?? [];
  // 車は FortniteGame.tsx の既存描画に任せる（ここでは作らない。二重描画防止）。

  // 木：種類（treeKind。無しは 'oak' 扱い）で色・形を変える（2330-map #9）。
  // pine＝濃い緑の円錐（雪山の松）、cherry＝青い球形の樹冠（2026-12-07・
  // Barrier Bay 化。Weeping Waters の青い木。型名は cherry のまま色だけ青）、
  // palm＝ヤシ（細長い幹＋広がった葉）、oak＝現行の円錐2段。
  // 秋の森（desert バイオーム）の樫はインスタンスカラーで秋色にする
  // （下記の oakCanopyColors）。種類ごとに InstancedMesh を分ける
  // （種類が増えても最大4種×3層）。
  const treeKindOf = (p: Prop): TreeKind => p.treeKind ?? "oak";
  const treesByKind: Record<TreeKind, Prop[]> = { pine: [], cherry: [], palm: [], oak: [] };
  for (const t of trees) treesByKind[treeKindOf(t)].push(t);
  const TREE_STYLE: Record<
    TreeKind,
    {
      trunkColor: number;
      lowColor: number;
      highColor: number;
      canopyShape: "cone" | "sphere";
      trunkH: number;
      trunkR: number;
      lowY: number;
      highY: number;
    }
  > = {
    pine: { trunkColor: 0x5d4037, lowColor: 0x1b5e20, highColor: 0x2e7d32, canopyShape: "cone", trunkH: 5, trunkR: 0.8, lowY: 6.5, highY: 10.5 },
    cherry: { trunkColor: 0x2e3a4e, lowColor: 0x3f6fb5, highColor: 0x6fa8dc, canopyShape: "sphere", trunkH: 5, trunkR: 0.8, lowY: 6.5, highY: 9.5 },
    palm: { trunkColor: 0x8d6e63, lowColor: 0x2e7d32, highColor: 0x66bb6a, canopyShape: "cone", trunkH: 7, trunkR: 0.6, lowY: 8.5, highY: 11.5 },
    oak: { trunkColor: 0x6b4a2b, lowColor: 0x2f7d32, highColor: 0x43a047, canopyShape: "cone", trunkH: 5, trunkR: 0.8, lowY: 6.5, highY: 10.5 },
  };
  // 種類ごとの3層メッシュ（破壊同期の対応表も種類ごとに作る）。
  const treeMeshesByKind = new Map<
    TreeKind,
    { trunk: InstanceType<ThreeNS["InstancedMesh"]> | null; low: InstanceType<ThreeNS["InstancedMesh"]> | null; high: InstanceType<ThreeNS["InstancedMesh"]> | null; style: (typeof TREE_STYLE)[TreeKind] }
  >();
  for (const kind of ["pine", "cherry", "palm", "oak"] as const) {
    const list = treesByKind[kind];
    if (list.length === 0) continue;
    const style = TREE_STYLE[kind];
    const canopyGeo =
      style.canopyShape === "sphere"
        ? new THREE.SphereGeometry(3.2, 8, 6)
        : new THREE.ConeGeometry(3.4, 7, 7);
    const canopyHighGeo =
      style.canopyShape === "sphere"
        ? new THREE.SphereGeometry(2.2, 8, 6)
        : new THREE.ConeGeometry(2.2, 5, 7);
    const trunk = addInstanced(
      list,
      new THREE.CylinderGeometry(style.trunkR * 0.6, style.trunkR, style.trunkH, 6),
      new THREE.MeshLambertMaterial({ color: style.trunkColor }),
      style.trunkH / 2,
      `treeTrunks-${kind}`,
    );
    const canopyLow = addInstanced(
      list,
      canopyGeo,
      new THREE.MeshLambertMaterial({ color: style.lowColor }),
      style.lowY,
      `treeCanopyLow-${kind}`,
    );
    const canopyHigh = addInstanced(
      list,
      canopyHighGeo,
      new THREE.MeshLambertMaterial({ color: style.highColor }),
      style.highY,
      `treeCanopyHigh-${kind}`,
    );
    treeMeshesByKind.set(kind, { trunk, low: canopyLow, high: canopyHigh, style });
  }
  // 樫の樹冠の色のばらつき（2026-12-07・Barrier Bay 化）：秋の森
  // （desert バイオーム）の樫は橙・赤の秋色、それ以外の樫は緑の濃淡を
  // インスタンスカラーで付ける。同じものの繰り返しに見えないようにする。
  {
    const oakEntry = treeMeshesByKind.get("oak");
    if (oakEntry) {
      const autumn = [
        new THREE.Color(0xd2691e),
        new THREE.Color(0xe08a2e),
        new THREE.Color(0xc0392b),
      ];
      const greens = [
        new THREE.Color(0x2f7d32),
        new THREE.Color(0x43a047),
        new THREE.Color(0x388e3c),
      ];
      treesByKind.oak.forEach((t, i) => {
        const palette = getBiome(t.x, t.z) === "desert" ? autumn : greens;
        const c = palette[i % palette.length];
        if (oakEntry.low) oakEntry.low.setColorAt(i, c);
        if (oakEntry.high) oakEntry.high.setColorAt(i, c);
      });
      if (oakEntry.low?.instanceColor) oakEntry.low.instanceColor.needsUpdate = true;
      if (oakEntry.high?.instanceColor) oakEntry.high.instanceColor.needsUpdate = true;
    }
  }
  // 岩：平らな面の出た多面体（flatShading）。
  const rockMesh = addInstanced(
    rocks,
    new THREE.DodecahedronGeometry(2.2, 0),
    new THREE.MeshLambertMaterial({ color: 0x8d8d8d, flatShading: true }),
    0,
    "rocks",
  );
  // 茂み：潰した球（y を 0.7 倍に潰す。scale.y だけ別にするため
  // addInstanced の等倍スケールでは潰せないので、行列を組み直す）。
  let bushMesh: InstanceType<ThreeNS["InstancedMesh"]> | null = null;
  if (bushes.length > 0) {
    bushMesh = new THREE.InstancedMesh(
      new THREE.SphereGeometry(1.6, 8, 6) as unknown as InstanceType<ThreeNS["BoxGeometry"]>,
      new THREE.MeshLambertMaterial({ color: 0x3e8e41 }),
      bushes.length,
    );
    bushes.forEach((p, i) => {
      dummy.position.set(p.x, p.y + 0.6 * p.scale, p.z);
      dummy.rotation.set(0, p.rotY, 0);
      dummy.scale.set(p.scale, p.scale * 0.7, p.scale);
      dummy.updateMatrix();
      bushMesh!.setMatrixAt(i, dummy.matrix);
    });
    bushMesh.instanceMatrix.needsUpdate = true;
    bushMesh.name = "bushes";
    group.add(bushMesh);
  }

  // 破壊同期の対応表（木＝幹＋葉2層、岩＝1層、茂み＝1層）。
  // 木は種類ごとに InstancedMesh が分かれているため、種類ごとに記録する。
  const record = (
    list: Prop[],
    meshes: { mesh: InstanceType<ThreeNS["InstancedMesh"]> | null; yOff: number }[],
  ) => {
    list.forEach((p, i) => {
      const parts = meshes
        .map((m) => (m.mesh ? { mesh: m.mesh, index: i, yOff: m.yOff } : null))
        .filter((x): x is PropInstancePart => x !== null);
      if (parts.length > 0) propInstances.push({ prop: p, hidden: false, parts });
    });
  };
  for (const kind of ["pine", "cherry", "palm", "oak"] as const) {
    const entry = treeMeshesByKind.get(kind);
    if (!entry) continue;
    record(treesByKind[kind], [
      { mesh: entry.trunk, yOff: entry.style.trunkH / 2 },
      { mesh: entry.low, yOff: entry.style.lowY },
      { mesh: entry.high, yOff: entry.style.highY },
    ]);
  }
  record(rocks, [{ mesh: rockMesh, yOff: 0 }]);
  record(bushes, [{ mesh: bushMesh, yOff: 0 }]);

  // ---- 装飾の草（HPなし・収穫不可・当たり判定なし） ----
  // 決定的な配置：seed から mulberry32 的なハッシュで位置を決める。
  // 建物内・POI中心の建物密集域を避け、マップ端（海側）は生やさない。
  let grassPlaced = 0;
  if (grassCount > 0) {
    const geo = new THREE.ConeGeometry(0.55, 1.0, 4);
    const mat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    const grass = new THREE.InstancedMesh(
      geo as unknown as InstanceType<ThreeNS["BoxGeometry"]>,
      mat,
      grassCount,
    );
    // 草の色はバイオームで変える（2026-12-07・Barrier Bay 化。雪＝白っぽい、
    // 青い森＝青緑、秋の森＝枯れ草色、それ以外＝緑）。
    const grassPalettes = {
      snow: [new THREE.Color(0xdfe9e8), new THREE.Color(0xcfe0d8), new THREE.Color(0xe8efe9)],
      cherry: [new THREE.Color(0x5b8f8a), new THREE.Color(0x6fa8a0), new THREE.Color(0x4a7d8f)],
      desert: [new THREE.Color(0xd6c28a), new THREE.Color(0xcbb27a), new THREE.Color(0xddce9a)],
      grass: [new THREE.Color(0x4caf50), new THREE.Color(0x66bb6a), new THREE.Color(0x388e3c)],
    } as const;
    let placed = 0;
    let attempt = 0;
    while (placed < grassCount && attempt < grassCount * 20) {
      attempt++;
      const hx = hash2i(attempt, 11, world.seed);
      const hz = hash2i(attempt, 77, world.seed ^ 0x51f15e);
      const x = (hx * 2 - 1) * 940;
      const z = (hz * 2 - 1) * 940;
      if (insideBuilding(world, x, z, 3)) continue;
      if (world.heightAt(x, z) < 1.6) continue; // 砂浜・海側には生やさない
      const s = 0.7 + hash2i(attempt, 33, world.seed) * 0.9;
      dummy.position.set(x, world.heightAt(x, z) + 0.45 * s, z);
      dummy.rotation.set(0, hash2i(attempt, 55, world.seed) * Math.PI * 2, 0);
      dummy.scale.set(s, s, s);
      dummy.updateMatrix();
      grass.setMatrixAt(placed, dummy.matrix);
      const palette = grassPalettes[getBiome(x, z)];
      grass.setColorAt(placed, palette[placed % palette.length]);
      placed++;
    }
    grass.count = placed;
    grass.instanceMatrix.needsUpdate = true;
    if (grass.instanceColor) grass.instanceColor.needsUpdate = true;
    grass.name = "grassTufts";
    group.add(grass);
    grassPlaced = placed;
  }

  // ---- 装飾の花（HPなし・収穫不可・当たり判定なし） ----
  let flowersPlaced = 0;
  if (flowerCount > 0) {
    const geo = new THREE.IcosahedronGeometry(0.28, 0);
    const mat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    const flowers = new THREE.InstancedMesh(
      geo as unknown as InstanceType<ThreeNS["BoxGeometry"]>,
      mat,
      flowerCount,
    );
    const petalColors = [
      new THREE.Color(0xff8fb3),
      new THREE.Color(0xfff176),
      new THREE.Color(0xffffff),
      new THREE.Color(0xce93d8),
    ];
    // Bluebell Bluffs の花畑（2026-12-07）：最初の 40 本は南の花畑
    // （-150, 820）周辺に青・白の花を集めて植える。
    const bluebellColors = [
      new THREE.Color(0x7e57c2),
      new THREE.Color(0x5c6bc0),
      new THREE.Color(0xffffff),
      new THREE.Color(0x9575cd),
    ];
    let placed = 0;
    let attempt = 0;
    while (placed < flowerCount && attempt < flowerCount * 20) {
      attempt++;
      let x: number;
      let z: number;
      let color: InstanceType<ThreeNS["Color"]>;
      if (placed < 40) {
        // 花畑クラスター：中心 (-150, 820) から半径 120m 以内。
        const ang = hash2i(attempt, 404, world.seed) * Math.PI * 2;
        const rad = Math.sqrt(hash2i(attempt, 505, world.seed)) * 120;
        x = -150 + Math.cos(ang) * rad;
        z = 820 + Math.sin(ang) * rad;
        color = bluebellColors[placed % bluebellColors.length];
      } else {
        const hx = hash2i(attempt, 101, world.seed ^ 0xf10e);
        const hz = hash2i(attempt, 202, world.seed ^ 0xf10e);
        x = (hx * 2 - 1) * 900;
        z = (hz * 2 - 1) * 900;
        color = petalColors[placed % petalColors.length];
      }
      if (insideBuilding(world, x, z, 3)) continue;
      if (world.heightAt(x, z) < 1.6) continue;
      dummy.position.set(x, world.heightAt(x, z) + 0.35, z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.setScalar(0.8 + hash2i(attempt, 303, world.seed) * 0.6);
      dummy.updateMatrix();
      flowers.setMatrixAt(placed, dummy.matrix);
      flowers.setColorAt(placed, color);
      placed++;
    }
    flowers.count = placed;
    flowers.instanceMatrix.needsUpdate = true;
    if (flowers.instanceColor) flowers.instanceColor.needsUpdate = true;
    flowers.name = "flowers";
    group.add(flowers);
    flowersPlaced = placed;
  }

  // ---- 道端の小道具（2026-12-07・Barrier Bay 化。装飾のみ・HPなし） ----
  // すべて InstancedMesh に集約する（ドローコールは種類ごとに1回）。
  // フェンス：西海岸道路（R1）と南道路（R4）沿いに 25m ごとに柱を立てる。
  // 干し草：Flaming Fields の農地に 10 個。看板：各POIに1枚（アクセント色）。
  type Placement = { x: number; y: number; z: number; rotY: number; sx: number; sy: number; sz: number };
  const makeInstanced = (
    geo: InstanceType<ThreeNS["BufferGeometry"]>,
    mat: InstanceType<ThreeNS["Material"]>,
    list: Placement[],
    name: string,
  ): InstanceType<ThreeNS["InstancedMesh"]> | null => {
    if (list.length === 0) return null;
    const mesh = new THREE.InstancedMesh(
      geo as unknown as InstanceType<ThreeNS["BoxGeometry"]>,
      mat,
      list.length,
    );
    list.forEach((p, i) => {
      dummy.position.set(p.x, p.y, p.z);
      dummy.rotation.set(0, p.rotY, 0);
      dummy.scale.set(p.sx, p.sy, p.sz);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    });
    mesh.instanceMatrix.needsUpdate = true;
    mesh.name = name;
    group.add(mesh);
    return mesh;
  };
  const fencePlacements: Placement[] = [];
  const roads = world.roads ?? [];
  for (const roadIdx of [0, 3]) {
    const road = roads[roadIdx];
    if (!road) continue;
    const path = road.path ?? [];
    for (let s = 0; s + 1 < path.length; s++) {
      const a = path[s];
      const b = path[s + 1];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const len = Math.hypot(dx, dz);
      if (len < 1) continue;
      const nx = -dz / len;
      const nz = dx / len;
      const n = Math.floor(len / 25);
      for (let k = 0; k <= n; k++) {
        const t = k / Math.max(1, n);
        const x = a.x + dx * t + nx * 6;
        const z = a.z + dz * t + nz * 6;
        if (insideBuilding(world, x, z, 2)) continue;
        if (world.heightAt(x, z) < 1.6) continue;
        fencePlacements.push({
          x,
          y: world.heightAt(x, z) + 0.55,
          z,
          rotY: 0,
          sx: 0.18,
          sy: 1.1,
          sz: 0.18,
        });
      }
    }
  }
  makeInstanced(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshLambertMaterial({ color: 0x8d6e63 }),
    fencePlacements,
    "fencePosts",
  );
  // 干し草：Flaming Fields（-620, 330）周辺の農地に 10 個。
  const hayPlacements: Placement[] = [];
  for (let k = 0; k < 10; k++) {
    const ang = hash2i(k, 606, world.seed) * Math.PI * 2;
    const rad = 30 + hash2i(k, 707, world.seed) * 90;
    const x = -620 + Math.cos(ang) * rad;
    const z = 330 + Math.sin(ang) * rad;
    if (insideBuilding(world, x, z, 2)) continue;
    if (world.heightAt(x, z) < 1.6) continue;
    hayPlacements.push({
      x,
      y: world.heightAt(x, z) + 0.7,
      z,
      rotY: hash2i(k, 808, world.seed) * Math.PI,
      sx: 1.6,
      sy: 1.4,
      sz: 1.6,
    });
  }
  makeInstanced(
    new THREE.CylinderGeometry(1, 1, 1, 8),
    new THREE.MeshLambertMaterial({ color: 0xd7b95c }),
    hayPlacements,
    "hayBales",
  );
  // POIの看板：各POIの中心からマップ中心向きに 40m の場所に立てる
  // （建物と重なる場合は東西南北にずらして避ける）。板の色は POI の
  // アクセント色（インスタンスカラー）。
  const signPostPlacements: Placement[] = [];
  const signBoardPlacements: Placement[] = [];
  const signColors: InstanceType<ThreeNS["Color"]>[] = [];
  for (const poi of world.pois) {
    const len = Math.hypot(poi.x, poi.z) || 1;
    const dirs = [
      { dx: (-poi.x / len) * 40, dz: (-poi.z / len) * 40 },
      { dx: 40, dz: 0 },
      { dx: -40, dz: 0 },
      { dx: 0, dz: 40 },
      { dx: 0, dz: -40 },
    ];
    let spot: { x: number; z: number } | null = null;
    for (const d of dirs) {
      const x = poi.x + d.dx;
      const z = poi.z + d.dz;
      if (!insideBuilding(world, x, z, 2) && world.heightAt(x, z) >= 1.6) {
        spot = { x, z };
        break;
      }
    }
    if (!spot) continue;
    const y = world.heightAt(spot.x, spot.z);
    signPostPlacements.push({ x: spot.x, y: y + 1.0, z: spot.z, rotY: 0, sx: 0.25, sy: 2.0, sz: 0.25 });
    signBoardPlacements.push({ x: spot.x, y: y + 2.2, z: spot.z, rotY: Math.atan2(-poi.x, -poi.z), sx: 2.6, sy: 1.2, sz: 0.15 });
    signColors.push(new THREE.Color(poi.accent));
  }
  makeInstanced(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshLambertMaterial({ color: 0x5d4037 }),
    signPostPlacements,
    "signPosts",
  );
  const signBoards = makeInstanced(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshLambertMaterial({ color: 0xffffff }),
    signBoardPlacements,
    "signBoards",
  );
  if (signBoards) {
    signColors.forEach((c, i) => signBoards.setColorAt(i, c));
    if (signBoards.instanceColor) signBoards.instanceColor.needsUpdate = true;
  }

  const instancedMeshes = group.children.filter(
    (c) => (c as InstanceType<ThreeNS["InstancedMesh"]>).isInstancedMesh,
  ).length;

  return {
    group,
    propInstances,
    counts: {
      trees: trees.length,
      rocks: rocks.length,
      bushes: bushes.length,
      grassTufts: grassPlaced,
      flowers: flowersPlaced,
      instancedMeshes,
      treesByKind: {
        pine: treesByKind.pine.length,
        cherry: treesByKind.cherry.length,
        palm: treesByKind.palm.length,
        oak: treesByKind.oak.length,
      },
      fencePosts: fencePlacements.length,
      hayBales: hayPlacements.length,
      poiSigns: signBoardPlacements.length,
    },
  };
}

/**
 * 壊れたプロップのインスタンスをゼロ行列にして消す
 * （FortniteGame.tsx の描画ループの propInstances 処理と同じ方法）。
 * three の Matrix4 は呼び出し側の THREE から作る。
 */
export function hidePropInstance(
  THREE: ThreeNS,
  entry: PropInstance,
): void {
  if (entry.hidden) return;
  entry.hidden = true;
  const zero = new THREE.Matrix4().makeScale(0, 0, 0);
  for (const part of entry.parts) {
    part.mesh.setMatrixAt(part.index, zero);
    part.mesh.instanceMatrix.needsUpdate = true;
  }
}
