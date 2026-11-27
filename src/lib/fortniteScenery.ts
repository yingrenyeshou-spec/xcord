// フォートナイト・自然物ビルダー（Team D：木・岩・草・茂み・花）。
//
// createWorld の world.props（tree 120 / rock 40 / bush 50 / car 12）を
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
}

export interface SceneryBuildResult {
  group: InstanceType<ThreeNS["Group"]>;
  propInstances: PropInstance[];
  counts: SceneryCounts;
}

export interface SceneryOptions {
  /** 草の株数（既定 1200）。0 で草なし。 */
  grassCount?: number;
  /** 花の数（既定 150）。0 で花なし。 */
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
  const grassCount = opts.grassCount ?? 1200;
  const flowerCount = opts.flowerCount ?? 150;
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
  // pine＝濃い緑の円錐（雪山の松）、cherry＝ピンクの球形の花（桜）、
  // palm＝ヤシ（細長い幹＋広がった葉）、oak＝現行の円錐2段。
  // 種類ごとに InstancedMesh を分ける（種類が増えても最大4種×3層）。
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
    cherry: { trunkColor: 0x4e342e, lowColor: 0xf48fb1, highColor: 0xf8bbd0, canopyShape: "sphere", trunkH: 5, trunkR: 0.8, lowY: 6.5, highY: 9.5 },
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
    // 草の色はバイオームで変える（2330-map #9。雪＝白っぽい、砂漠＝枯れ草色）。
    const grassPalettes = {
      snow: [new THREE.Color(0xdfe9e8), new THREE.Color(0xcfe0d8), new THREE.Color(0xe8efe9)],
      cherry: [new THREE.Color(0x7cbf7a), new THREE.Color(0x8fce9b), new THREE.Color(0x6abf7a)],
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
    let placed = 0;
    let attempt = 0;
    while (placed < flowerCount && attempt < flowerCount * 20) {
      attempt++;
      const hx = hash2i(attempt, 101, world.seed ^ 0xf10e);
      const hz = hash2i(attempt, 202, world.seed ^ 0xf10e);
      const x = (hx * 2 - 1) * 900;
      const z = (hz * 2 - 1) * 900;
      if (insideBuilding(world, x, z, 3)) continue;
      if (world.heightAt(x, z) < 1.6) continue;
      dummy.position.set(x, world.heightAt(x, z) + 0.35, z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.setScalar(0.8 + hash2i(attempt, 303, world.seed) * 0.6);
      dummy.updateMatrix();
      flowers.setMatrixAt(placed, dummy.matrix);
      flowers.setColorAt(placed, petalColors[placed % petalColors.length]);
      placed++;
    }
    flowers.count = placed;
    flowers.instanceMatrix.needsUpdate = true;
    if (flowers.instanceColor) flowers.instanceColor.needsUpdate = true;
    flowers.name = "flowers";
    group.add(flowers);
    flowersPlaced = placed;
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
