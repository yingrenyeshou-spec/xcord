// フォートナイト建築ロジック（純粋ロジック。three には依存しない）。
// 座標系は fortniteTypes.ts と共通：X/Z が水平面、Y が上。1セル=4m、1段=4m。
//
// yaw の約束（エンジン班・描画班と共有）：
//   yaw=0 のとき前方は -Z 方向。three.js の rotation.y と同じ向き。
//   前方単位ベクトル = (-sin(yaw), 0, -cos(yaw))。
//   壁は yaw に対して垂直（= 前方方向に面する）になるよう置く。
//   ※ B-4（2026-11-27）：BuildPiece.facing は設置時の yaw に
//     buildRotation（Rキー・0..3＝90°ずつ）を加えたものになる。
//     向きは配置セル・level・facing で決まる（セルと level だけではない）。
//     階段の上り方向は facing 方向（前方ベクトル (-sin(facing), -cos(facing))）。
//     描画班・上面判定班はこの約束で階段の上面・描画を作ること。

import {
  BUILD_COST,
  type BuildMaterial,
  type BuildPiece,
  type BuildPieceType,
  type FighterState,
  type GameMode,
  type GameState,
  type Prop,
  type StairShape,
} from "./fortniteTypes";

/** 1セルの辺（m）。 */
export const CELL_SIZE = 4;

/**
 * 建築の高さ上限（段数。2102 #5・2026-11-26）。
 * 本家は上限約40レベル説（pcgearhead「Fortnite Build Limit」）。
 * 出典はその1件のみで、他の情報源は 12m・56.5m・約35m と食い違っており
 * 確証が取れていないため、上限値 40 は仮置きとする（報告書に明記）。
 * level は 0 始まりのため、置けるのは level 0..39 の 40段分。
 * クリエは島づくりのため上限を適用しない（本家のクリエは別制限）。
 */
export const MAX_BUILD_LEVEL = 40;

/** グリッドの半辺（セル数）。マップ半辺 1000m / 4m = 250。 */
export const GRID_HALF = 250;

/**
 * 試合中の建築ピース数の上限（2026-12-07 Team C・設計値）。
 * 本家 BR に公表されたピース上限はなく、ここは学校PCでの描画・判定の
 * 重さを抑えるための xcord 独自の上限。クリエは既存の 500／島
 * （CREATIVE_PIECE_LIMIT・fortniteCreative.ts）をそのまま使う。
 * BR 1200・デュエル 300。上限に達したら置けなくなる（古いピースを
 * 勝手に消すことはしない。本家も土台以外のピースを時間で消さないため）。
 * 上限値は placeBlockReason の "limit" で HUD に出す。
 */
export const BR_PIECE_LIMIT = 1200;
export const DUEL_PIECE_LIMIT = 300;

/** モードごとのピース上限。zeroBuild は建築なしのため 0。 */
export function pieceLimitForMode(mode: GameMode): number {
  if (mode === "creative") return 500;
  if (mode === "duel") return DUEL_PIECE_LIMIT;
  if (mode === "zeroBuild") return 0;
  return BR_PIECE_LIMIT;
}

/**
 * 置けない理由（2026-12-07 Team C。ゴーストの赤表示・HUD の短い表示用）。
 * "obstacle" はここに含めない：障害物がある場所は置けないのではなく
 * 黄色の未完成（pending）で置けるため（D-27）。
 */
export type PlaceBlockReason =
  | "not-build-mode"
  | "editing"
  | "dead"
  | "material"
  | "height"
  | "duplicate"
  | "rebuild-delay"
  | "support"
  | "limit";

/** 置けない理由の短い表示（HUD 用。説明文ではなく状態だけを出す）。 */
export const PLACE_BLOCK_REASON_LABELS: Record<PlaceBlockReason, string> = {
  "not-build-mode": "建築モードではない",
  editing: "エディット中",
  dead: "ダウン中",
  material: "素材が足りない",
  height: "これ以上高く建てられません",
  duplicate: "同じ場所にある",
  "rebuild-delay": "少し待ってから",
  support: "つながっていない",
  limit: "ピース上限に達した",
};

/** 1セル=4m。4m 単位に丸める。 */
export function gridSnap(v: number): number {
  const snapped = Math.round(v / CELL_SIZE) * CELL_SIZE;
  // -0 を 0 に正規化する。
  return snapped === 0 ? 0 : snapped;
}

/** 建築コスト（素材 10）。 */
export function pieceCost(): number {
  return BUILD_COST;
}

/**
 * 素材の循環順（0702 #7。木→レンガ→金属→木…）。
 * 自動切替（Auto Material Change）はこの順で在庫のある素材を探す。
 */
export const MATERIAL_ORDER: BuildMaterial[] = ["wood", "brick", "metal"];

/**
 * 現在の素材の次から循環順に探し、1ピース分（BUILD_COST）以上の在庫が
 * ある最初の素材を返す。どれにも在庫がなければ null。
 * 現在の素材自体に在庫がある場合は current を返す（切替不要の判定用）。
 */
export function nextMaterialWithStock(
  materials: Record<BuildMaterial, number>,
  current: BuildMaterial,
): BuildMaterial | null {
  if ((materials[current] ?? 0) >= BUILD_COST) return current;
  const start = MATERIAL_ORDER.indexOf(current);
  for (let i = 1; i <= MATERIAL_ORDER.length; i++) {
    const m = MATERIAL_ORDER[(start + i) % MATERIAL_ORDER.length];
    if ((materials[m] ?? 0) >= BUILD_COST) return m;
  }
  return null;
}

/**
 * 素材切れの自動切替（0702 #7）。選んでいる素材が 1ピース分に満たなければ、
 * 在庫のある次の素材（木→レンガ→金属の循環順）へ selectedMaterial を
 * 切り替える。切り替えたら true、在庫が足りている／どの素材にも在庫が
 * なければ false（切替なし）。在庫ゼロの素材へは切り替えない。
 */
export function autoSwitchMaterialIfNeeded(owner: FighterState): boolean {
  const next = nextMaterialWithStock(owner.materials, owner.selectedMaterial);
  if (next === null || next === owner.selectedMaterial) return false;
  owner.selectedMaterial = next;
  return true;
}

/**
 * つるはしの1ヒットで得る素材。
 * prop.harvestMaterial / harvestAmount をそのまま返す（なければ null）。
 * 基準量（terrain 班と共有）：木 9（小さい木）/16（大きい木）・岩 10・車 7
 * （1102 #6。1ヒットあたりの量。合計は木27/48・岩30・車28）。
 * terrain 班が prop に設定した値が正であり、ここでは上書きしない。
 */
export function harvestFrom(
  prop: Prop,
): { material: BuildMaterial; amount: number } | null {
  if (prop.harvestMaterial === undefined || prop.harvestAmount === undefined) {
    return null;
  }
  if (prop.harvestAmount <= 0) {
    return null;
  }
  return { material: prop.harvestMaterial, amount: prop.harvestAmount };
}

/** オーナーの足元の段数（地面からの段数。1段=4m）。 */
function feetLevel(state: GameState, owner: FighterState): number {
  const groundY = state.world.heightAt(owner.pos.x, owner.pos.z);
  return Math.max(0, Math.round((owner.pos.y - groundY) / CELL_SIZE));
}

/** オーナーのいるグリッドセル。 */
function ownerCell(owner: FighterState): { gx: number; gz: number } {
  return {
    gx: Math.round(owner.pos.x / CELL_SIZE),
    gz: Math.round(owner.pos.z / CELL_SIZE),
  };
}

/**
 * 配置可能距離（B-7・2026-11-27）。視線レイで狙った先のセルまで置ける。
 * 本家の正確な射程タイル数は未確認のため、20m（＝5セル）を設計値とする。
 * 1セル=4mのため、20m先はオーナーのセルからチェビシェフ距離ちょうど5セル。
 */
export const BUILD_RANGE_M = 20;

/** 視線レイの刻み（m）。地形（state.world.heightAt）との当たり判定用。 */
const BUILD_RAY_STEP_M = 0.5;

/** レイと AABB の当たり（スラブ法）。当たらなければ null。 */
function rayAabb(
  o: { x: number; y: number; z: number },
  d: { x: number; y: number; z: number },
  cx: number,
  cy: number,
  cz: number,
  half: number,
): { dist: number; axis: "x" | "y" | "z" } | null {
  let tmin = -Infinity;
  let tmax = Infinity;
  let entryAxis: "x" | "y" | "z" = "x";
  const axes: Array<["x" | "y" | "z", number, number, number]> = [
    ["x", o.x, d.x, cx],
    ["y", o.y, d.y, cy],
    ["z", o.z, d.z, cz],
  ];
  for (const [axis, oo, dd, cc] of axes) {
    const lo = cc - half;
    const hi = cc + half;
    if (Math.abs(dd) < 1e-9) {
      if (oo < lo || oo > hi) return null;
      continue;
    }
    let t1 = (lo - oo) / dd;
    let t2 = (hi - oo) / dd;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tmin) {
      tmin = t1;
      entryAxis = axis;
    }
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return null;
  }
  if (tmax < 0) return null;
  // 視点が箱の内側（自分の足元の床に立っている等）なら当たり無し扱い。
  if (tmin < 0) return null;
  if (tmin > BUILD_RANGE_M) return null;
  return { dist: tmin, axis: entryAxis };
}

/**
 * レイと全ピースの AABB の当たり判定。最も近い当たりを返す。
 * ピースは 4x4x4m の箱（中心 gx*4, baseY+level*4+2, gz*4・半辺 2.05m）
 * として扱う。axis はレイが入った面の軸（"y"＝上面／下面、"x"・"z"＝側面）。
 */
function rayHitPiece(
  state: GameState,
  origin: { x: number; y: number; z: number },
  dir: { x: number; y: number; z: number },
): { piece: BuildPiece; dist: number; axis: "x" | "y" | "z" } | null {
  let best: { piece: BuildPiece; dist: number; axis: "x" | "y" | "z" } | null = null;
  for (const piece of state.pieces) {
    const baseY = state.world.heightAt(piece.gx * 4, piece.gz * 4);
    const hit = rayAabb(
      origin,
      dir,
      piece.gx * 4,
      baseY + piece.level * 4 + 2,
      piece.gz * 4,
      2.05,
    );
    if (hit === null) continue;
    if (best !== null && hit.dist >= best.dist) continue;
    best = { piece, dist: hit.dist, axis: hit.axis };
  }
  return best;
}

/**
 * 配置先のセルを決める（描画班のゴースト表示用にも使う）。
 * B-7（2026-11-27）：視線で狙った先のセルを選ぶ方式。
 * 2026-11-27 修正（マップ地形・建築改善）：旧版は段数を常に「足元の段」
 * にしていたため、高所から下の地面を狙うとピースが空中（足元の段の
 * 高さ）に浮いた（ゴミと言われる主因）。新版は視線レイの当たりで決める：
 * - 既存ピースに当たった場合：側面（x/z 軸）ならそのピースの隣のセル・
 *   同じ段（本家のスナップ。壁の側面を狙えば隣に壁が立つ）、上面
 *   （y 軸・下向き）なら同じセル・1段上（積み上げ）。屋根は当たった
 *   ピースの直上（同じセル・1段上）に置く。
 * - 地形に当たった場合：当たったセルの地面の段（0）。屋根は 1。
 *   斜面でも狙った地点の地面にピースが立つ。
 * - どちらにも当たらなかった場合：最大距離の点・足元の段（従来通り。
 *   空中に壁を伸ばすときのフォールバック）。屋根は足元の段+1。
 * 目標セルはオーナーのセルからチェビシェフ距離で 5セル以内にクランプする。
 * 階段の上り方向は facing 方向（B-4 の約束を参照）。
 */
export function pieceTarget(
  state: GameState,
  owner: FighterState,
  type: BuildPieceType,
): { gx: number; gz: number; level: number } {
  const { gx, gz } = ownerCell(owner);
  const feet = feetLevel(state, owner);
  const pitch = owner.input?.pitch ?? 0;
  const cp = Math.cos(pitch);
  // aimDir と同じ向き（エンジン班と共有。pitch + = 上向き）。
  const dir = {
    x: -Math.sin(owner.yaw) * cp,
    y: Math.sin(pitch),
    z: -Math.cos(owner.yaw) * cp,
  };
  const eye = { x: owner.pos.x, y: owner.pos.y + 1.5, z: owner.pos.z };
  // 1) 既存ピースへの当たり（最も近いもの）。
  const pieceHit = rayHitPiece(state, eye, dir);
  // 2) 地形への当たり（最も近いもの。0.5m 刻みで最大 20m まで進む）。
  let terrainDist = Infinity;
  let tx = owner.pos.x + dir.x * BUILD_RANGE_M;
  let tz = owner.pos.z + dir.z * BUILD_RANGE_M;
  for (let d = BUILD_RAY_STEP_M; d <= BUILD_RANGE_M + 1e-9; d += BUILD_RAY_STEP_M) {
    const x = eye.x + dir.x * d;
    const y = eye.y + dir.y * d;
    const z = eye.z + dir.z * d;
    if (y <= state.world.heightAt(x, z)) {
      terrainDist = d;
      tx = x;
      tz = z;
      break;
    }
  }
  // 3) 近い方の当たりを使う。
  let level = feet;
  if (pieceHit !== null && pieceHit.dist <= terrainDist) {
    const p = pieceHit.piece;
    if (type === "roof") {
      // 屋根は当たったピースの直上。
      return {
        gx: gx + Math.max(-5, Math.min(5, p.gx - gx)),
        gz: gz + Math.max(-5, Math.min(5, p.gz - gz)),
        level: p.level + 1,
      };
    }
    if (pieceHit.axis === "y" && dir.y < 0) {
      // 上面から入った（上から降りて上面に当たった）→ 同じセル・1段上。
      return {
        gx: gx + Math.max(-5, Math.min(5, p.gx - gx)),
        gz: gz + Math.max(-5, Math.min(5, p.gz - gz)),
        level: p.level + 1,
      };
    }
    if (pieceHit.axis === "x") {
      // 側面（x 方向）→ レイの来た側の隣のセル・同じ段。
      return {
        gx: gx + Math.max(-5, Math.min(5, p.gx - Math.sign(dir.x) - gx)),
        gz: gz + Math.max(-5, Math.min(5, p.gz - gz)),
        level: p.level,
      };
    }
    if (pieceHit.axis === "z") {
      // 側面（z 方向）→ レイの来た側の隣のセル・同じ段。
      return {
        gx: gx + Math.max(-5, Math.min(5, p.gx - gx)),
        gz: gz + Math.max(-5, Math.min(5, p.gz - Math.sign(dir.z) - gz)),
        level: p.level,
      };
    }
    // 下面からの当たり（下から見上げた場合）は同じセル・同じ段扱い。
    return {
      gx: gx + Math.max(-5, Math.min(5, p.gx - gx)),
      gz: gz + Math.max(-5, Math.min(5, p.gz - gz)),
      level: p.level,
    };
  }
  if (terrainDist !== Infinity) {
    // 地形に当たった → 当たったセルの地面の段（0）。屋根は 1。
    let tgx = Math.round(tx / CELL_SIZE);
    let tgz = Math.round(tz / CELL_SIZE);
    tgx = gx + Math.max(-5, Math.min(5, tgx - gx));
    tgz = gz + Math.max(-5, Math.min(5, tgz - gz));
    return { gx: tgx, gz: tgz, level: type === "roof" ? 1 : 0 };
  }
  // どちらにも当たらなければ最大距離の点・足元の段（従来通り）。
  let tgx = Math.round(tx / CELL_SIZE);
  let tgz = Math.round(tz / CELL_SIZE);
  tgx = gx + Math.max(-5, Math.min(5, tgx - gx));
  tgz = gz + Math.max(-5, Math.min(5, tgz - gz));
  return { gx: tgx, gz: tgz, level: type === "roof" ? feet + 1 : feet };
}

/**
 * 設置時の向き（2026-12-07 Team C。placePiece とゴースト描画で共有）。
 * yaw に Rキーによる回転（buildRotation・0..3＝90°ずつ）を加えたもの。
 */
export function placementFacing(owner: FighterState): number {
  return owner.yaw + (owner.buildRotation ?? 0) * (Math.PI / 2);
}

// ---- 障害物判定・黄色の未完成状態（D-27・2026-12-07 Team C） ----
// 本家 Wiki「Building」：障害物があって建築できない場所に置いたピースは
// 黄色の未完成状態になり、プレイヤーはすり抜け可能。障害物が消えると完成する。
// 障害物は (1) 建物の壁（外周の壁面。部屋の中は障害物ではないため、建物
// 全体を箱として扱わず壁面だけを見る。ドアの開口部も除く）(2) 生きた
// プロップ（木・岩・車・家。hp<=0 で壊れたものは障害物ではない）。
// 地形は障害物にしない：レベル0のピースは地形に載せるのが前提で、斜面での
// 多少のめり込みはグリッド建築の仕様として許容する（terrainRiseInCell で
// 計測し、報告書に残す）。

/** プロップ種別ごとの障害物の半径・高さ（m。scale 倍。設計値）。 */
const PROP_OBSTACLE: Record<string, { r: number; h: number }> = {
  tree: { r: 1.0, h: 6 },
  rock: { r: 1.3, h: 2 },
  car: { r: 1.8, h: 1.5 },
  house: { r: 2.5, h: 4 },
};

/**
 * 指定セル・段のピース（4x4x4m の箱）が障害物と重なるか。
 * baseY はピースのあるセルの地形高（pieceTarget・描画と同じ基準）。
 */
export function pieceObstacleAt(
  state: GameState,
  gx: number,
  gz: number,
  level: number,
): boolean {
  const cx = gx * 4;
  const cz = gz * 4;
  const baseY = state.world.heightAt(cx, cz);
  const bottomY = baseY + level * 4;
  const topY = bottomY + 4;
  // (1) 建物の壁。建物ローカル座標で外周の4面の壁矩形と重なるかを見る。
  // ピースの AABB を建物ローカルへ回転させ、その外接矩形で判定する
  // （回転角がある建物では少し広めに判定する保守的な近似）。
  for (const b of state.world.buildings) {
    const bBaseY = state.world.heightAt(b.x, b.z);
    const bTopY = bBaseY + b.floors * 3.2;
    if (topY <= bBaseY || bottomY >= bTopY) continue;
    const cos = Math.cos(b.rotY);
    const sin = Math.sin(b.rotY);
    // ピース中心を建物ローカルへ。
    const dx = cx - b.x;
    const dz = cz - b.z;
    const lx = dx * cos + dz * sin;
    const lz = -dx * sin + dz * cos;
    // 回転した 4x4 矩形のローカル外接半辺（余裕 0.05m）。
    const hx = 2 * Math.abs(cos) + 2 * Math.abs(sin) + 0.05;
    const hz = 2 * Math.abs(sin) + 2 * Math.abs(cos) + 0.05;
    const WALL_T = 0.35;
    // 4面の壁矩形（ローカル座標。ドアは正面 +d/2 側の開口部として除く）。
    const walls: Array<{ minLx: number; maxLx: number; minLz: number; maxLz: number }> = [
      { minLx: -b.w / 2 - WALL_T, maxLx: -b.w / 2 + WALL_T, minLz: -b.d / 2, maxLz: b.d / 2 },
      { minLx: b.w / 2 - WALL_T, maxLx: b.w / 2 + WALL_T, minLz: -b.d / 2, maxLz: b.d / 2 },
      { minLx: -b.w / 2, maxLx: b.w / 2, minLz: -b.d / 2 - WALL_T, maxLz: -b.d / 2 + WALL_T },
      { minLx: -b.w / 2, maxLx: b.w / 2, minLz: b.d / 2 - WALL_T, maxLz: b.d / 2 + WALL_T },
    ];
    for (let wi = 0; wi < walls.length; wi++) {
      const w = walls[wi];
      if (lx + hx < w.minLx || lx - hx > w.maxLx) continue;
      if (lz + hz < w.minLz || lz - hz > w.maxLz) continue;
      // 正面の壁（wi=3）はドアの開口部を除く（ドア幅 1.6m・中心 dx）。
      if (wi === 3 && b.doors) {
        let inDoorGap = false;
        for (const door of b.doors) {
          const half = (door.width ?? 1.6) / 2;
          if (lx >= door.dx - half - hx && lx <= door.dx + half + hx) {
            inDoorGap = true;
            break;
          }
        }
        if (inDoorGap) continue;
      }
      return true;
    }
  }
  // (2) 生きたプロップ（円柱近似。壊れたものは障害物ではない）。
  for (const prop of state.world.props) {
    const def = PROP_OBSTACLE[prop.kind];
    if (!def) continue;
    if (prop.hp !== undefined && prop.hp <= 0) continue;
    const r = def.r * (prop.scale || 1);
    const propTopY = prop.y + def.h * (prop.scale || 1);
    if (topY <= prop.y || bottomY >= propTopY) continue;
    const qx = Math.max(cx - 2, Math.min(prop.x, cx + 2));
    const qz = Math.max(cz - 2, Math.min(prop.z, cz + 2));
    const d2 = (prop.x - qx) ** 2 + (prop.z - qz) ** 2;
    if (d2 < r * r) return true;
  }
  return false;
}

/**
 * セル内の地形の高低差（m。中心と四隅の heightAt の最大値−中心値）。
 * 斜面でのピースの地形へのめり込み量の目安。置ける・置けないの判定には
 * 使わない（計測・報告用）。
 */
export function terrainRiseInCell(state: GameState, gx: number, gz: number): number {
  const cx = gx * 4;
  const cz = gz * 4;
  const center = state.world.heightAt(cx, cz);
  let max = center;
  for (const [ox, oz] of [[-2, -2], [2, -2], [-2, 2], [2, 2]] as const) {
    const h = state.world.heightAt(cx + ox, cz + oz);
    if (h > max) max = h;
  }
  return max - center;
}

/**
 * 障害物のある場所に置いたピースが黄色（未完成・pending）になるか。
 * 置けない理由が別にある場合は false（canPlacePiece が false の場所は
 * 黄色にもならない）。ゴーストの黄色表示・HUD 用。
 */
export function placeWouldBePending(
  state: GameState,
  owner: FighterState,
  type: BuildPieceType,
): boolean {
  if (!canPlacePiece(state, owner, type)) return false;
  const target = pieceTarget(state, owner, type);
  return pieceObstacleAt(state, target.gx, target.gz, target.level);
}

function inBounds(gx: number, gz: number, level: number, mode?: GameMode): boolean {
  // 高さ上限（2102 #5）：クリエ以外は level 0..MAX_BUILD_LEVEL-1 のみ。
  if (mode !== "creative" && level >= MAX_BUILD_LEVEL) return false;
  return (
    level >= 0 &&
    gx >= -GRID_HALF &&
    gx <= GRID_HALF &&
    gz >= -GRID_HALF &&
    gz <= GRID_HALF
  );
}

/**
 * 配置先が建築の高さ上限に達しているか（2102 #5。HUD の表示用）。
 * 上限に達しているとき canPlacePiece は false になる（ゴーストが赤くなる
 * 既存フィードバックに加え、HUD に文言も出す）。クリエは対象外。
 */
export function isBuildHeightLimited(
  state: GameState,
  owner: FighterState,
  type: BuildPieceType,
): boolean {
  if (state.mode === "creative") return false;
  const target = pieceTarget(state, owner, type);
  return target.level >= MAX_BUILD_LEVEL;
}

/**
 * 破壊直後の再設置遅延（B-9・2026-11-27）。v10.20ホットフィックス
 * （2019-08）の仕様。壁の奪い合いで ping 差が出ないための措置。
 * 2019年の仕様が現行に残っているかは未確認。
 */
export const REBUILD_DELAY_SECONDS = 0.15;

/** 破壊記録の保持期間（秒）。これより古い記録は記録時に掃除する。 */
const DESTROYED_RECORD_TTL_SECONDS = 1;

/** 破壊されたピースの位置→破壊時刻（state.time）。GameState ごとに持つ。 */
const destroyedPieces = new WeakMap<GameState, Map<string, number>>();

function destroyedPieceKey(
  type: BuildPieceType,
  gx: number,
  gz: number,
  level: number,
): string {
  return `${type}:${gx}:${gz}:${level}`;
}

/** ピースの破壊を記録する（damagePiece の破壊時に呼ぶ）。 */
function recordDestroyedPiece(state: GameState, piece: BuildPiece): void {
  let map = destroyedPieces.get(state);
  if (!map) {
    map = new Map();
    destroyedPieces.set(state, map);
  }
  // 1秒より古い記録を掃除する（無制限に増やさない）。
  for (const [key, t] of map) {
    if (state.time - t > DESTROYED_RECORD_TTL_SECONDS) map.delete(key);
  }
  map.set(
    destroyedPieceKey(piece.type, piece.gx, piece.gz, piece.level),
    state.time,
  );
}

// ---- 接続条件・崩壊連鎖（D-2・2026-11-28 22巡） ----
// 本家は建築ピースが何かと繋がっていないと置けず、土台を壊すと上の
// ピースが連鎖で崩壊する。接続の判定は「同じセルで高さ差1段以内」か
// 「隣接セル（マンハッタン距離1）で高さ差1段以内」のどちらか。
// レベル0のピースは地面に直置きのため常に支持あり。支持はレベル0の
// ピースからの到達可能性（BFS）で判定する。
// 根拠：Fortnite Wiki「Building」— 建築は床・壁への接続が必須で、
// 支持を失ったピースは崩壊する（本家の崩壊連鎖）。
// 既存の挙動への影響：設置時 canPlacePiece に支持判定を追加する。
// クリエイティブ島の初期配置（applyIslandPieces）は canPlacePiece を
// 経由しないため影響なし。崩壊は破壊時（damagePiece）にだけ走る。

/** 2つのピースが接続しているか（同じセルで高さ差1段以内、または隣接セルで高さ差1段以内）。 */
function piecesConnect(a: BuildPiece, b: BuildPiece): boolean {
  const dgx = Math.abs(a.gx - b.gx);
  const dgz = Math.abs(a.gz - b.gz);
  const dl = Math.abs(a.level - b.level);
  if (dgx === 0 && dgz === 0) return dl <= 1;
  if (dgx + dgz === 1) return dl <= 1;
  return false;
}

/**
 * ピースが支持されているか。レベル0は地面に直置きのため常に支持あり。
 * それ以外は、接続グラフ上でレベル0のピースに到達できれば支持あり。
 * 2026-12-07 Team C：BFS をセルキー付き隣接マップで書き直した（旧版は
 * 毎回全ピースを走査する O(n^2) で、ゴースト表示の canPlacePiece が
 * 毎フレーム呼ぶためピース数が増えると重くなっていた。新版は O(n)）。
 */
export function isPieceSupported(state: GameState, piece: BuildPiece): boolean {
  if (piece.level <= 0) return true;
  const pieces = state.pieces;
  // セルキー (gx,gz,level) → ピース。隣接セルは最大 5x3=15 キーだけ見る。
  const byCell = new Map<string, BuildPiece[]>();
  for (const p of pieces) {
    const key = `${p.gx},${p.gz},${p.level}`;
    const arr = byCell.get(key);
    if (arr) arr.push(p);
    else byCell.set(key, [p]);
  }
  const neighborsOf = (cur: BuildPiece): BuildPiece[] => {
    const out: BuildPiece[] = [];
    for (let dgx = -1; dgx <= 1; dgx++) {
      for (let dgz = -1; dgz <= 1; dgz++) {
        if (Math.abs(dgx) + Math.abs(dgz) > 1 && !(dgx === 0 && dgz === 0)) continue;
        for (let dl = -1; dl <= 1; dl++) {
          if (dgx === 0 && dgz === 0 && dl === 0) continue;
          const arr = byCell.get(`${cur.gx + dgx},${cur.gz + dgz},${cur.level + dl}`);
          if (arr) out.push(...arr);
        }
      }
    }
    return out;
  };
  // BFS：レベル0のピースから到達できる集合を作る。
  const supported = new Set<number>();
  const queue: BuildPiece[] = [];
  for (const p of pieces) {
    if (p.level <= 0) {
      supported.add(p.id);
      queue.push(p);
    }
  }
  while (queue.length > 0) {
    const cur = queue.pop()!;
    for (const p of neighborsOf(cur)) {
      if (supported.has(p.id)) continue;
      if (piecesConnect(cur, p)) {
        supported.add(p.id);
        queue.push(p);
      }
    }
  }
  return supported.has(piece.id);
}

/**
 * 支持を失ったピースを全て崩壊させる（連鎖崩壊）。
 * 破壊されたピースを除いた状態で支持判定を繰り返し、支持なしの
 * ピースを1つずつ除去する（除去でさらに支持を失うものも連鎖する）。
 * 返すのは崩壊したピースの一覧（破壊された本体は含まない）。
 * 崩壊したピースも recordDestroyedPiece に記録する（再建遅延の対象）。
 */
export function collapseUnsupportedPieces(state: GameState): BuildPiece[] {
  const collapsed: BuildPiece[] = [];
  for (;;) {
    const unsupported = state.pieces.find((p) => !isPieceSupported(state, p));
    if (!unsupported) break;
    state.pieces = state.pieces.filter((p) => p.id !== unsupported.id);
    recordDestroyedPiece(state, unsupported);
    collapsed.push(unsupported);
  }
  return collapsed;
}

/**
 * 置けない理由を返す（2026-12-07 Team C）。置ける場合は null。
 * canPlacePiece と同じ判定を同じ順序で行う（両方の判定がずれないよう、
 * canPlacePiece はこの関数を呼ぶ）。障害物は理由にしない：障害物の
 * ある場所は黄色の未完成（pending）で置けるため（D-27）。
 */
export function placeBlockReason(
  state: GameState,
  owner: FighterState,
  type: BuildPieceType,
): PlaceBlockReason | null {
  // 建築モード中でないと置けない。
  if (!owner.buildMode) {
    return "not-build-mode";
  }
  // エディット中は置けない（本家仕様。エディット中は撃てないのと同じ扱い）。
  if (owner.editing) {
    return "editing";
  }
  // 生きていないと置けない。
  if (!owner.alive) {
    return "dead";
  }
  // 素材が足りないと置けない。
  const material = owner.selectedMaterial;
  if ((owner.materials[material] ?? 0) < BUILD_COST) {
    return "material";
  }
  // ピース数の上限（2026-12-07 Team C。BR 1200・デュエル 300・クリエ 500）。
  if (state.pieces.length >= pieceLimitForMode(state.mode)) {
    return "limit";
  }
  const target = pieceTarget(state, owner, type);
  if (!inBounds(target.gx, target.gz, target.level, state.mode)) {
    return "height";
  }
  // 同じセルに同種ピースがすでにあると置けない（異種との重なりは可）。
  const duplicate = state.pieces.some(
    (p) =>
      p.type === type &&
      p.gx === target.gx &&
      p.gz === target.gz &&
      p.level === target.level,
  );
  if (duplicate) {
    return "duplicate";
  }
  // 破壊直後の同じ場所への再設置は 0.15秒の遅延がある（B-9）。
  const destroyedAt = destroyedPieces
    .get(state)
    ?.get(destroyedPieceKey(type, target.gx, target.gz, target.level));
  if (
    destroyedAt !== undefined &&
    state.time - destroyedAt < REBUILD_DELAY_SECONDS
  ) {
    return "rebuild-delay";
  }
  // D-2・2026-11-28 22巡：接続条件。置く場所が何とも繋がっていない
  // （地面・既存ピースに支持されていない）場合は置けない。空中には
  // 置けない。判定は仮のピースを作って isPieceSupported に任せる。
  const candidate: BuildPiece = {
    id: -1,
    type,
    material,
    gx: target.gx,
    gz: target.gz,
    level: target.level,
    hp: 1,
    maxHp: 1,
    ownerId: owner.id,
  };
  if (!isPieceSupported({ ...state, pieces: [...state.pieces, candidate] }, candidate)) {
    return "support";
  }
  return null;
}

export function canPlacePiece(
  state: GameState,
  owner: FighterState,
  type: BuildPieceType,
): boolean {
  return placeBlockReason(state, owner, type) === null;
}

/**
 * 建てた直後のHP（B-5・2026-11-27）。古典データの実測値。
 * 本家は「置いた直後は最大HPの約半分で、数秒かけてフルHPになる」。
 * 出典間で初期HPが食い違うため未確認：古典データは木90・レンガ99・
 * 鉄110だが、2026年実況ではレンガ・鉄とも300から始まるとされる。
 * ここでは古典データを採用する。MATERIAL_HP の最大値（木150・
 * レンガ300・鉄500）はそのまま。
 */
export const PIECE_HP_INITIAL: Record<BuildMaterial, number> = {
  wood: 90,
  brick: 99,
  metal: 110,
};

/**
 * ピース種別ごとの初期HP・最大HP（15巡 B-2。Wikiアーカイブ版「Building」表）。
 * 壁：木90/150・レンガ99/300・鉄110/500（従来通り。レンガ壁の表値は100
 * だが現行99との1HP差は別項目にしないため99のまま）。
 * 階段・床・屋根：木84/140・レンガ93/280・鉄101/460（2026-12-18に出典表へ是正）。
 * 壁と同じ値を使っていた従来の PIECE_HP_INITIAL / MATERIAL_HP は
 * 互換のため残すが、新規のHP決定は pieceHpFor を使うこと。
 */
export const PIECE_HP: Record<
  BuildPieceType,
  Record<BuildMaterial, { initial: number; max: number }>
> = {
  wall: {
    wood: { initial: 90, max: 150 },
    brick: { initial: 99, max: 300 },
    metal: { initial: 110, max: 500 },
  },
  stair: {
    wood: { initial: 84, max: 140 },
    brick: { initial: 93, max: 280 },
    metal: { initial: 101, max: 460 },
  },
  floor: {
    wood: { initial: 84, max: 140 },
    brick: { initial: 93, max: 280 },
    metal: { initial: 101, max: 460 },
  },
  roof: {
    wood: { initial: 84, max: 140 },
    brick: { initial: 93, max: 280 },
    metal: { initial: 101, max: 460 },
  },
};

/** ピース種別・素材ごとの初期HP・最大HPを返す（15巡 B-2）。 */
export function pieceHpFor(
  type: BuildPieceType,
  material: BuildMaterial,
): { initial: number; max: number } {
  return PIECE_HP[type][material];
}

/** HPランプの回復速度（B-5。約16HP/秒で最大HPまで回復する）。 */
export const PIECE_HP_RAMP_PER_SEC = 16;

/**
 * 建て込み時間のHPランプ（B-5・2026-11-27。2026-11-27 Team C で
 * 形成期間限定に修正）。エンジンが毎ティック呼ぶ。
 * 設置からの経過時間が形成時間（(maxHp - 初期HP) / 16秒。木 約3.75秒・
 * レンガ 約12.6秒・鉄 約24.4秒）以内のピースだけ、hp を
 * min(maxHp, hp + 16*dt) にする。形成期間を過ぎたピースは回復しない
 * （本家に修理はない。戦闘でダメージを受けたピースはそのまま）。
 * placedAt 未設定の旧ピースは期間内とみなす（従来通り回復する）。
 */
export function stepPieceHpRamp(state: GameState, dt: number): void {
  if (!(dt > 0)) return;
  for (const p of state.pieces) {
    // 黄色の未完成ピースは固まらない（障害物が消えて完成してからランプする）。
    if (p.pending) continue;
    if (p.hp >= p.maxHp) continue;
    // 15巡 B-2：形成期間はピース種別ごとの初期HPで求める
    // （階段・床・屋根は壁より短い。木の階段 3.5秒 vs 木の壁 3.75秒）。
    const initialHp = pieceHpFor(p.type, p.material).initial;
    const formSeconds = (p.maxHp - initialHp) / PIECE_HP_RAMP_PER_SEC;
    if (
      p.placedAt !== undefined &&
      state.time - p.placedAt > formSeconds
    ) {
      continue;
    }
    p.hp = Math.min(p.maxHp, p.hp + PIECE_HP_RAMP_PER_SEC * dt);
  }
}

export function placePiece(
  state: GameState,
  owner: FighterState,
  type: BuildPieceType,
): BuildPiece | null {
  if (!canPlacePiece(state, owner, type)) {
    return null;
  }
  const material = owner.selectedMaterial;
  const target = pieceTarget(state, owner, type);
  // 15巡 B-2：初期HP・最大HPはピース種別ごとに決める。
  const hpDef = pieceHpFor(type, material);
  const maxHp = hpDef.max;
  owner.materials[material] -= BUILD_COST;
  const piece: BuildPiece = {
    id: state.nextId++,
    type,
    material,
    gx: target.gx,
    gz: target.gz,
    level: target.level,
    // B-5：置いた瞬間は初期HP。stepPieceHpRamp で回復する。
    // 15巡 B-2：階段・床・屋根は壁より低い（木84/レンガ93/鉄101）。
    hp: hpDef.initial,
    maxHp,
    ownerId: owner.id,
    placedAt: state.time,
    // D-27：障害物のある場所は黄色の未完成（すり抜け可・完成待ち）。
    pending: pieceObstacleAt(state, target.gx, target.gz, target.level),
    // 分隊の建築の共有編集用（teamId=0 のソロでは 0 のまま）。
    teamId: owner.teamId ?? 0,
    // B-4：壁の向き。Rキーによる回転（buildRotation・0..3＝90°ずつ）を
    // yaw に加えたものが facing になる。階段の上り方向は facing 方向。
    facing: placementFacing(owner),
  };
  state.pieces.push(piece);
  return piece;
}

/**
 * 黄色の未完成ピースの完成チェック（D-27・2026-12-07 Team C）。
 * エンジンが毎ティック呼ぶ。障害物が消えたピースは pending を外して
 * 完成させる（HPランプは次ティックから進む）。完成したピースを返す。
 */
export function stepPendingPieces(state: GameState): BuildPiece[] {
  const completed: BuildPiece[] = [];
  for (const p of state.pieces) {
    if (!p.pending) continue;
    if (pieceObstacleAt(state, p.gx, p.gz, p.level)) continue;
    p.pending = false;
    completed.push(p);
  }
  return completed;
}

/**
 * カメラの壁すり抜け防止用：建築ピースの当たり判定（2102 #3）。
 * 描画・射線（rayHitPiece）と同じ位置にピースがあるものとして判定する。
 * 中心 (gx*4, baseY + level*4 + 2, gz*4)、壁・階段は 4×4×4 の箱、
 * 床・屋根は 4×0.3×4 の薄い板。壁・階段は上下に 0.3m の余裕を取り、
 * 床・屋根は薄いため上下 ±0.5m の帯で判定する（カメラレイのサンプリング
 * 間隔 0.5m で見逃さないため）。水平方向は 0.5m の余裕を取る
 * （建物判定と同じ）。baseY はピースのあるセルの地形高。
 * エディットで穴が開いた壁も箱のまま遮る（穴抜けは射線のみの扱い。
 * カメラが穴を通り抜けて外へ出るより、引き寄せられる方が安全なため）。
 */
export function pieceBlocksPoint(
  piece: BuildPiece,
  baseY: number,
  x: number,
  y: number,
  z: number,
): boolean {
  // 黄色の未完成ピースはすり抜け可能（カメラも遮らない）。
  if (piece.pending) return false;
  const cx = piece.gx * 4;
  const cz = piece.gz * 4;
  const cy = baseY + piece.level * 4 + 2;
  if (Math.abs(x - cx) > 2.5 || Math.abs(z - cz) > 2.5) return false;
  if (piece.type === "floor" || piece.type === "roof") {
    return y >= cy - 0.5 && y <= cy + 0.5;
  }
  return y >= cy - 2.3 && y <= cy + 2.3;
}
/**
 * 旧定数（B-8・2026-11-27）。エンジン側の stepEdit が EDIT_RANGE + 1 を
 * 解除距離として参照しているため残す。findEditTarget は方向別の
 * EDIT_RANGE_FORWARD / EDIT_RANGE_LATERAL を使う（Team C が stepEdit を
 * 方向別に直すときは editRangeForDirection を使うこと）。
 */
export const EDIT_RANGE = 5;

/**
 * エディットの到達距離（B-8・2026-11-27）。前方約2タイル・横約1.3タイル。
 * 出典は実況動画1本の実測（2026-06-22）のため確度は中。
 * 1セル=4mのため前方 10m・横 6.6m とする。
 */
export const EDIT_RANGE_FORWARD = 10;
export const EDIT_RANGE_LATERAL = 6.6;

/**
 * 視線からの角度（前方を 0・横を ±π/2）に対するエディットの許容距離を返す。
 * 前方・横の許容距離を長軸・短軸とする楕円の、その方向の半径。
 * エンジンの stepEdit からも使える（角度は atan2(|横距離|, 前方距離) で
 * 求める。findEditTarget の楕円判定と同じ楕円）。
 */
export function editRangeForDirection(angleRad: number): number {
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  return (
    1 /
    Math.sqrt(
      (c / EDIT_RANGE_FORWARD) ** 2 + (s / EDIT_RANGE_LATERAL) ** 2,
    )
  );
}

/**
 * エディット対象の共通選択：指定した種類の自分のピースで最も近いもの
 * （前方にあるもの）。他人のピースは編集できない（ソロでは自分のものだけ）。
 * B-8：到達距離は方向別の楕円判定（前方 10m・横 6.6m）。
 */
/**
 * エディットできるピースか（2026-12-07 Team C）。自分のピースのほか、
 * チームメイトのピースも編集できる（本家は分隊の建築を共有で編集できる。
 * ソロ・デュエル・クリエでは全員 teamId=0 のため自分のものだけ。敵の
 * ピースは編集できない）。
 */
export function canEditPiece(owner: FighterState, piece: BuildPiece): boolean {
  if (piece.ownerId === owner.id) return true;
  const team = owner.teamId ?? 0;
  if (team === 0) return false;
  return (piece.teamId ?? 0) === team;
}

function findEditTargetOfTypes(
  state: GameState,
  owner: FighterState,
  types: Set<BuildPieceType>,
): BuildPiece | null {
  const fx = -Math.sin(owner.yaw);
  const fz = -Math.cos(owner.yaw);
  let best: BuildPiece | null = null;
  let bestD = Infinity;
  for (const p of state.pieces) {
    if (!types.has(p.type) || !canEditPiece(owner, p)) continue;
    const dx = p.gx * 4 - owner.pos.x;
    const dz = p.gz * 4 - owner.pos.z;
    const d = Math.hypot(dx, dz);
    if (d > EDIT_RANGE_FORWARD || d >= bestD) continue;
    // 前方にあるものだけ（真横・真後ろは対象外。至近距離 1m 未満は例外）。
    if (d >= 1 && (dx * fx + dz * fz) / d < 0.3) continue;
    // 方向別の到達距離（楕円判定）：前方距離 fd・横距離 ld として
    // (fd/10)^2 + (ld/6.6)^2 <= 1 の内側だけが対象。
    const fd = dx * fx + dz * fz;
    const ld = dx * fz - dz * fx;
    if (
      (fd / EDIT_RANGE_FORWARD) ** 2 + (ld / EDIT_RANGE_LATERAL) ** 2 >
      1
    ) {
      continue;
    }
    best = p;
    bestD = d;
  }
  return best;
}

/**
 * エディット対象：自分の壁ピースで最も近いもの（前方にあるもの）。
 * 他人のピースは編集できない（ソロでは自分のものだけ）。
 * 壁以外（床・階段・屋根）は第1弾の対象外。
 * B-8：到達距離は方向別の楕円判定（前方 10m・横 6.6m）。
 */
export function findEditTarget(
  state: GameState,
  owner: FighterState,
): BuildPiece | null {
  return findEditTargetOfTypes(state, owner, new Set(["wall"]));
}

/**
 * エディット対象（2026-11-27・マップ地形・建築改善）：自分の壁・床・
 * 屋根ピースで最も近いもの（前方にあるもの）。本家は壁・床を 3x3 タイルで、
 * 屋根を 2x2 コーナーで編集できる（D-7・2026-11-28 22巡で訂正。旧コメント
 * の「屋根も 3x3 タイル」は Wiki と食い違う誤り）。
 * 階段はタイル編集の対象外で、代わりに形状の切り替え（cycleStairShape）
 * ・向きの反転（flipStairPiece）を使う。旧 findEditTarget（壁のみ）は
 * そのまま残し、エンジンがこちらに切り替えるまで挙動は変わらない。
 */
export function findEditTargetAny(
  state: GameState,
  owner: FighterState,
): BuildPiece | null {
  return findEditTargetOfTypes(state, owner, new Set(["wall", "floor", "roof"]));
}

/**
 * 階段の反転対象（2026-11-27・マップ地形・建築改善）：自分の階段ピースで
 * 最も近いもの（前方にあるもの）。本家の階段エディットはタイル編集では
 * なく形状の切り替え（cycleStairShape）と向きの反転（flipStairPiece）
 * である（D-8・2026-11-28 22巡で形状を追加）。
 */
export function findStairFlipTarget(
  state: GameState,
  owner: FighterState,
): BuildPiece | null {
  return findEditTargetOfTypes(state, owner, new Set(["stair"]));
}

/**
 * 階段の向きを反転する（2026-11-27・マップ地形・建築改善。本家の階段
 * エディット＝方向反転。facing に π を加え、(-π, π] に正規化する）。
 */
export function flipStairPiece(piece: Pick<BuildPiece, "facing">): void {
  const f = piece.facing ?? 0;
  let nf = f + Math.PI;
  while (nf > Math.PI) nf -= Math.PI * 2;
  while (nf <= -Math.PI) nf += Math.PI * 2;
  piece.facing = nf;
}

/**
 * 3x3 エディットタイル（0702 #4・2026-11-26）。
 * 壁は 4x4m。タイルは 1辺 4/3m の 3x3。番号は行優先：
 * 0=左上・1=上中央・2=右上・3=左中央・4=中央・5=右中央・
 * 6=左下・7=下中央・8=右下（設置者の側＝壁の裏側から見た並び。
 * 設置者は壁の法線方向を見ているため、左が -rightVec 側になる）。
 * 左右軸は壁の向き（facing）から決まる。正面側（facing 側）から
 * 見たときは左右が反転して見えるため、判定側で列を反転させる。
 */
export const EDIT_TILE_COLS = 3;
export const EDIT_TILE_ROWS = 3;
export const EDIT_TILE_SIZE = 4 / 3;

/** 壁中心からのオフセット (u=左右, v=上下) → タイル番号。壁の外なら null。 */
export function tileIndexFromOffset(u: number, v: number): number | null {
  if (Math.abs(u) > 2 || Math.abs(v) > 2) return null;
  const col = Math.max(0, Math.min(2, Math.floor((u + 2) / EDIT_TILE_SIZE)));
  const row = Math.max(0, Math.min(2, Math.floor((2 - v) / EDIT_TILE_SIZE)));
  return row * EDIT_TILE_COLS + col;
}

/** タイル番号 → 壁中心からのオフセット（タイル中心）。 */
export function tileCenterOffset(tile: number): { u: number; v: number } {
  const col = tile % EDIT_TILE_COLS;
  const row = Math.floor(tile / EDIT_TILE_COLS);
  return { u: (col - 1) * EDIT_TILE_SIZE, v: (1 - row) * EDIT_TILE_SIZE };
}

/**
 * レイと壁面の交点からタイル番号を求める。壁面に当たらなければ null。
 * viewerPos（視点・射手の位置）が壁の正面側にあるときは、見た目の左右に
 * 合わせて列を反転させる（設置者の側から見た番号になる）。
 */
export function tileIndexAtRay(
  gx: number,
  gz: number,
  level: number,
  facing: number | undefined,
  baseY: number,
  origin: { x: number; y: number; z: number },
  dir: { x: number; y: number; z: number },
): number | null {
  const f = facing ?? 0;
  const cx = gx * 4;
  const cy = baseY + level * 4 + 2;
  const cz = gz * 4;
  // 壁の法線（facing 方向）と左右軸。
  const nx = -Math.sin(f);
  const nz = -Math.cos(f);
  const rx = Math.cos(f);
  const rz = -Math.sin(f);
  const denom = dir.x * nx + dir.z * nz;
  if (Math.abs(denom) < 1e-6) return null;
  const t = ((cx - origin.x) * nx + (cz - origin.z) * nz) / denom;
  if (t < 0) return null;
  const hx = origin.x + dir.x * t - cx;
  const hy = origin.y + dir.y * t - cy;
  const hz = origin.z + dir.z * t - cz;
  let u = hx * rx + hz * rz;
  const v = hy;
  // 正面側（facing 側）から見ているときは左右反転（見た目の列に合わせる）。
  // 設置者の側（裏側）から見るときは反転しない。
  const viewerSide = (origin.x - cx) * nx + (origin.z - cz) * nz;
  if (viewerSide > 0) u = -u;
  return tileIndexFromOffset(u, v);
}

/** tileIndexAtRay の BuildPiece 版。 */
export function tileIndexAtPiece(
  piece: Pick<BuildPiece, "gx" | "gz" | "level" | "facing">,
  baseY: number,
  origin: { x: number; y: number; z: number },
  dir: { x: number; y: number; z: number },
): number | null {
  return tileIndexAtRay(piece.gx, piece.gz, piece.level, piece.facing, baseY, origin, dir);
}

/**
 * レイと床・屋根ピースの上面（水平面）の交点からタイル番号を求める
 * （2026-11-27・マップ地形・建築改善。本家は床を 3x3 タイルで編集できる。
 * 屋根は 2x2 コーナー制のため、この関数は床専用として使うこと。
 * 屋根には roofCornerAtRay を使う。D-7・2026-11-28 22巡で訂正。旧コメント
 * の「屋根も 3x3 タイル」は Wiki と食い違う誤り）。
 * 上面に当たらなければ null。タイルの並びは壁と同じ
 * tileIndexFromOffset（u＝左右＝facing の右方向、v＝奥行き＝facing 方向）。
 * 壁と違い上下の反転はない（上から見下ろすため向きは facing で固定）。
 * 狙う面は見た目の上面に合わせる（2026-11-27・エディット配線で修正。
 * 旧版は 4m 立方体の上面（+4m）だったが、床の上に立って見下ろすと
 * 面が目の上（目 +3.65m）に来て null になり、屋根もほぼ当たらなかった。
 * 床は描画の薄板上面（+2.15m、pieceSurface と同じ）、屋根は底面
 * （+0m。ピラミッドの裏側＝平らな天井面。下から見るときに正確で、
 * 上から見るときも急な視線では真の斜面ヒットと一致する。ピラミッド
 * 面そのものとの交差は未実装のため、境界付近で ±1 タイルずれる場合がある）。
 */
export function tileIndexAtFloorPiece(
  piece: Pick<BuildPiece, "gx" | "gz" | "level" | "facing" | "type">,
  baseY: number,
  origin: { x: number; y: number; z: number },
  dir: { x: number; y: number; z: number },
): number | null {
  const cx = piece.gx * 4;
  const cz = piece.gz * 4;
  const topY =
    baseY +
    piece.level * 4 +
    (piece.type === "floor" ? 2.15 : piece.type === "roof" ? 0 : 4);
  if (Math.abs(dir.y) < 1e-6) return null;
  const t = (topY - origin.y) / dir.y;
  if (t < 0) return null;
  const hx = origin.x + dir.x * t - cx;
  const hz = origin.z + dir.z * t - cz;
  if (Math.abs(hx) > 2 || Math.abs(hz) > 2) return null;
  const f = piece.facing ?? 0;
  const rx = Math.cos(f);
  const rz = -Math.sin(f);
  const fx = -Math.sin(f);
  const fz = -Math.cos(f);
  const u = hx * rx + hz * rz;
  const v = hx * fx + hz * fz;
  return tileIndexFromOffset(u, v);
}

/**
 * ピースで開いているタイルの一覧（ソート済みのコピー）。
 * editTiles 未設定のときは旧 boolean（edited=true なら中央 [4]）を読む。
 * 旧データ・旧コードとの互換のためのフォールバック。
 */
export function pieceEditTiles(piece: BuildPiece): number[] {
  if (piece.editTiles !== undefined) return [...piece.editTiles].sort((a, b) => a - b);
  return piece.edited === true ? [4] : [];
}

/** 指定タイルが開いているか。 */
export function isTileOpen(piece: BuildPiece, tile: number): boolean {
  return pieceEditTiles(piece).includes(tile);
}

/** 開いているタイルを piece に書き戻す（edited との同期も行う）。 */
function writeEditTiles(piece: BuildPiece, tiles: number[]): void {
  const sorted = [...new Set(tiles)].filter((t) => Number.isInteger(t) && t >= 0 && t <= 8).sort((a, b) => a - b);
  piece.editTiles = sorted;
  // 旧 boolean は「穴が1つでも開いているか」と同期させておく
  // （旧描画・旧判定が edited を読んでも壊れないようにする）。
  piece.edited = sorted.length > 0;
}

/** 指定タイルの開閉を反転し、新しい開閉状態を返す。範囲外なら false。 */
export function toggleEditTile(piece: BuildPiece, tile: number): boolean {
  if (!Number.isInteger(tile) || tile < 0 || tile > 8) return false;
  const tiles = pieceEditTiles(piece);
  const i = tiles.indexOf(tile);
  if (i >= 0) tiles.splice(i, 1);
  else tiles.push(tile);
  writeEditTiles(piece, tiles);
  return i < 0;
}

/** 指定タイルを開く／閉じる（開いた状態を返す）。範囲外なら false。 */
export function setEditTile(piece: BuildPiece, tile: number, open: boolean): boolean {
  if (!Number.isInteger(tile) || tile < 0 || tile > 8) return false;
  const tiles = pieceEditTiles(piece);
  const i = tiles.indexOf(tile);
  if (open && i < 0) tiles.push(tile);
  if (!open && i >= 0) tiles.splice(i, 1);
  writeEditTiles(piece, tiles);
  return open;
}

/** すべてのタイルを閉じる（エディットリセット用）。 */
export function clearEditTiles(piece: BuildPiece): void {
  piece.editTiles = [];
  piece.edited = false;
}

// ---- 屋根の 2x2 コーナー編集（D-7・2026-11-28 22巡） ----
// 本家の屋根エディットは 3x3 タイルではなく、屋根の4隅（コーナー）を
// 1つずつ上げる・下げる 2x2 コーナー制（Fortnite Wiki「Building」—
// 屋根の編集は4つのコーナーを持ち上げる方式）。
// コーナー番号：0=奥左・1=奥右・2=手前左・3=手前右。奥／手前・左／右は
// ピースの facing を基準にする（u＝facing の右方向、v＝facing 方向。
// v>=0 が手前）。描画側（FortniteGame.tsx）は roofCorners を読んで
// 上がったコーナーを描く（申し送り）。

/** 屋根のコーナー数（2x2）。 */
export const ROOF_CORNER_COUNT = 4;

/**
 * 水平オフセット (u, v) からコーナー番号を求める。
 * u = facing の右方向（>=0 が右）、v = facing 方向（>=0 が手前）。
 */
export function roofCornerIndexFromOffset(u: number, v: number): number {
  const col = u >= 0 ? 1 : 0;
  const row = v >= 0 ? 1 : 0;
  return row * 2 + col;
}

/**
 * レイと屋根ピースの底面（水平面。tileIndexAtFloorPiece と同じ +0m）の
 * 交点からコーナー番号を求める。屋根の外・水平レイなら null。
 * 底面を使うため、屋根の上から見下ろすときも下から見上げるときも
 * 同じコーナーが返る。
 */
export function roofCornerAtRay(
  piece: Pick<BuildPiece, "gx" | "gz" | "level" | "facing">,
  baseY: number,
  origin: { x: number; y: number; z: number },
  dir: { x: number; y: number; z: number },
): number | null {
  const cx = piece.gx * 4;
  const cz = piece.gz * 4;
  const planeY = baseY + piece.level * 4;
  if (Math.abs(dir.y) < 1e-6) return null;
  const t = (planeY - origin.y) / dir.y;
  if (t < 0) return null;
  const hx = origin.x + dir.x * t - cx;
  const hz = origin.z + dir.z * t - cz;
  if (Math.abs(hx) > 2 || Math.abs(hz) > 2) return null;
  const f = piece.facing ?? 0;
  const rx = Math.cos(f);
  const rz = -Math.sin(f);
  const fx = -Math.sin(f);
  const fz = -Math.cos(f);
  const u = hx * rx + hz * rz;
  const v = hx * fx + hz * fz;
  return roofCornerIndexFromOffset(u, v);
}

/** 屋根で上がっているコーナーの一覧（ソート済みのコピー）。 */
export function roofCorners(piece: BuildPiece): number[] {
  return [...(piece.roofCorners ?? [])].sort((a, b) => a - b);
}

/** 指定コーナーが上がっているか。 */
export function isRoofCornerRaised(piece: BuildPiece, corner: number): boolean {
  return roofCorners(piece).includes(corner);
}

/** 上がっているコーナーを piece に書き戻す。 */
function writeRoofCorners(piece: BuildPiece, corners: number[]): void {
  const sorted = [...new Set(corners)]
    .filter((c) => Number.isInteger(c) && c >= 0 && c < ROOF_CORNER_COUNT)
    .sort((a, b) => a - b);
  piece.roofCorners = sorted;
  // 屋根は 3x3 タイルを使わないため、古いタイルが残っていたら消す
  // （pieceEditTiles の edited フォールバックで [4] が出るのを防ぐ）。
  piece.editTiles = [];
  // edited は「何か編集されているか」と同期させておく
  // （旧描画・旧判定が edited を読んでも壊れないようにする）。
  piece.edited = sorted.length > 0;
}

/** 指定コーナーの上げ／下げを反転し、新しい状態（上がっているか）を返す。範囲外なら false。 */
export function toggleRoofCorner(piece: BuildPiece, corner: number): boolean {
  if (!Number.isInteger(corner) || corner < 0 || corner >= ROOF_CORNER_COUNT) return false;
  const corners = roofCorners(piece);
  const i = corners.indexOf(corner);
  if (i >= 0) corners.splice(i, 1);
  else corners.push(corner);
  writeRoofCorners(piece, corners);
  return i < 0;
}

/** 指定コーナーを上げる／下げる（上げた状態を返す）。範囲外なら false。 */
export function setRoofCorner(piece: BuildPiece, corner: number, raised: boolean): boolean {
  if (!Number.isInteger(corner) || corner < 0 || corner >= ROOF_CORNER_COUNT) return false;
  const corners = roofCorners(piece);
  const i = corners.indexOf(corner);
  if (raised && i < 0) corners.push(corner);
  if (!raised && i >= 0) corners.splice(i, 1);
  writeRoofCorners(piece, corners);
  return raised;
}

/** すべてのコーナーを下げる（エディットリセット用）。 */
export function clearRoofCorners(piece: BuildPiece): void {
  piece.roofCorners = [];
  piece.editTiles = [];
  piece.edited = false;
}

// ---- 階段の形状バリエーション（D-8・2026-11-28 22巡） ----
// 本家の階段エディットは反転だけでなく、形状の切り替えもある
// （Fortnite Wiki「Building」— 階段は Half Stair（細い階段）や
// Angled Stair（斜め階段）に形状変更できる）。形状は full → half →
// angled → full の順に循環する。描画側（FortniteGame.tsx）は
// stairShape を読んで形状を描く（申し送り）。

/** 階段の形状の一覧（循環順）。 */
export const STAIR_SHAPES: StairShape[] = ["full", "half", "angled"];

/** 階段の形状を次へ循環させ、新しい形状を返す。階段以外でも full から始める。 */
export function cycleStairShape(piece: BuildPiece): StairShape {
  const cur: StairShape = piece.stairShape ?? "full";
  const i = STAIR_SHAPES.indexOf(cur);
  const next = STAIR_SHAPES[(i + 1) % STAIR_SHAPES.length];
  piece.stairShape = next;
  return next;
}

/** 階段の形状を指定する。形状を返し、不正値なら false で不変。 */
export function setStairShape(piece: BuildPiece, shape: StairShape): boolean {
  if (!STAIR_SHAPES.includes(shape)) return false;
  piece.stairShape = shape;
  return true;
}

/**
 * ピースの穴の開閉を反転し、新しい edited を返す。
 * true = 1タイル分の穴が開いている（窓・出入口として使える）。
 * 0702 #4：旧 boolean の反転は中央タイル（4）の開閉として扱う
 * （タイル編集済みの壁でも中央タイルだけが変わり、他のタイルは残る）。
 */
export function togglePieceEdit(piece: BuildPiece): boolean {
  toggleEditTile(piece, 4);
  return piece.edited === true;
}

// ---- 窓・ドアの開口プリセット（2026-12-07 Team C） ----
// 本家のエディットでよく使う開口を名前付きで持つ。タイル番号は行優先
// （0=左上・1=上中央・2=右上・3=左中央・4=中央・5=右中央・
// 6=左下・7=下中央・8=右下）。窓は上中央1枚、ドアは中央＋下中央2枚
// （Simple Edit のプリセット [1]／[4,7] と同じ並び）。
// 床も同じ 3x3 タイルで開口できる。屋根は 2x2 コーナー制のため対象外。

/** 窓の開口（上中央1枚）。 */
export const EDIT_PRESET_WINDOW: number[] = [1];
/** ドアの開口（中央＋下中央2枚）。 */
export const EDIT_PRESET_DOOR: number[] = [4, 7];
/** 開口プリセットの一覧（名前付き）。 */
export const EDIT_PRESETS: Record<"window" | "door", number[]> = {
  window: EDIT_PRESET_WINDOW,
  door: EDIT_PRESET_DOOR,
};

/**
 * 指定した開口プリセットをピースに適用する（既存の開口は置き換える）。
 * 屋根・階段には使えない（屋根はコーナー制、階段は形状切替のため false）。
 * 適用したら true。
 */
export function applyEditPreset(
  piece: BuildPiece,
  preset: "window" | "door",
): boolean {
  if (piece.type === "roof" || piece.type === "stair") return false;
  const tiles = EDIT_PRESETS[preset];
  clearEditTiles(piece);
  for (const t of tiles) setEditTile(piece, t, true);
  return true;
}

/**
 * ピースにダメージを与える。hp が 0 以下になったら pieces から除去し
 * true（破壊された）を返す。存在しない pieceId なら false。
 * 破壊時にそのピースの上にいるファイターの落下はエンジン班の責務。
 */
export function damagePiece(
  state: GameState,
  pieceId: number,
  dmg: number,
): boolean {
  const index = state.pieces.findIndex((p) => p.id === pieceId);
  if (index === -1) {
    return false;
  }
  const piece = state.pieces[index];
  piece.hp -= dmg;
  if (piece.hp <= 0) {
    // B-9：破壊を記録する（同じ場所への再設置に 0.15秒の遅延）。
    recordDestroyedPiece(state, piece);
    state.pieces.splice(index, 1);
    // D-2・2026-11-28 22巡：支持を失ったピースを連鎖で崩壊させる。
    collapseUnsupportedPieces(state);
    return true;
  }
  return false;
}
