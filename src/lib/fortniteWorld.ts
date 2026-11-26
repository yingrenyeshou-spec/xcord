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
import type { Building, Chest, Vec3, World } from "./fortniteTypes";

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
 */
export type TerrainColorKind = "sand" | "grass" | "grass2" | "dirt" | "rock";
export function terrainColorKind(h: number, slope: number): TerrainColorKind {
  if (h < 2.2) return "sand";
  if (slope > 1.0 || h > 24) return "rock";
  if (slope > 0.75 || h > 16) return "dirt";
  // 草は2色を市松に混ぜて平坦な単色を避ける（位置は呼び出し側で決める）。
  return "grass";
}

export const TERRAIN_COLORS: Record<TerrainColorKind, [number, number, number]> = {
  sand: [0.85, 0.76, 0.48],
  grass: [0.36, 0.64, 0.27],
  grass2: [0.44, 0.71, 0.33],
  dirt: [0.54, 0.42, 0.27],
  rock: [0.55, 0.55, 0.55],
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
    colorCounts: { sand: 0, grass: 0, grass2: 0, dirt: 0, rock: 0 },
  };
}

export interface TerrainBuildResult {
  /** 地形メッシュ（PlaneGeometry を heightAt で変形＋頂点カラー）。 */
  mesh: InstanceType<ThreeNS["Mesh"]>;
  stats: TerrainStats;
}

/**
 * 地形メッシュを作る。現行は SEG=64（1マス 31.25m）で丘が潰れて
 * 平らに見える。既定 SEG=128（1マス 15.625m＝ハイトマップの
 * グリッド間隔と一致）で起伏をそのまま出す。頂点カラーは
 * terrainColorKind の到達可能な閾値で塗り分ける。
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
  };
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
    let kind = terrainColorKind(h, slope);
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
  };
}

export type { Building, Chest, Vec3, World };
