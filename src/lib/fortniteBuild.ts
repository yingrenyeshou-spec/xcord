// フォートナイト建築ロジック（純粋ロジック。three には依存しない）。
// 座標系は fortniteTypes.ts と共通：X/Z が水平面、Y が上。1セル=4m、1段=4m。
//
// yaw の約束（エンジン班・描画班と共有）：
//   yaw=0 のとき前方は -Z 方向。three.js の rotation.y と同じ向き。
//   前方単位ベクトル = (-sin(yaw), 0, -cos(yaw))。
//   壁は yaw に対して垂直（= 前方方向に面する）になるよう置く。
//   ※ BuildPiece には向きフィールドが無いため、向きは配置セルと
//     level だけで決まる。描画班は壁を前方方向に面して描くこと。

import {
  BUILD_COST,
  MATERIAL_HP,
  type BuildMaterial,
  type BuildPiece,
  type BuildPieceType,
  type FighterState,
  type GameState,
  type Prop,
} from "./fortniteTypes";

/** 1セルの辺（m）。 */
export const CELL_SIZE = 4;

/** グリッドの半辺（セル数）。マップ半辺 1000m / 4m = 250。 */
export const GRID_HALF = 250;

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
 * つるはしの1ヒットで得る素材。
 * prop.harvestMaterial / harvestAmount をそのまま返す（なければ null）。
 * 基準量（terrain 班と共有）：木 10・岩 10・車 15。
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
 * 配置先のセルを決める（描画班のゴースト表示用にも使う）。
 * - wall: 前方1セル、足元の段。
 * - floor: 足元セル、足元の段。
 * - stair: 前方セル、足元の段（上り方向=前方）。
 * - roof: 頭上セル（足元セル）、足元の段+1。
 */
export function pieceTarget(
  state: GameState,
  owner: FighterState,
  type: BuildPieceType,
): { gx: number; gz: number; level: number } {
  const { gx, gz } = ownerCell(owner);
  const level = feetLevel(state, owner);
  switch (type) {
    case "wall":
    case "stair": {
      // 前方1セル。yaw から前方ベクトルを求め、支配的な軸に丸める。
      const fx = -Math.sin(owner.yaw);
      const fz = -Math.cos(owner.yaw);
      return { gx: gx + Math.round(fx), gz: gz + Math.round(fz), level };
    }
    case "floor":
      return { gx, gz, level };
    case "roof":
      return { gx, gz, level: level + 1 };
  }
}

function inBounds(gx: number, gz: number, level: number): boolean {
  return (
    level >= 0 &&
    gx >= -GRID_HALF &&
    gx <= GRID_HALF &&
    gz >= -GRID_HALF &&
    gz <= GRID_HALF
  );
}

export function canPlacePiece(
  state: GameState,
  owner: FighterState,
  type: BuildPieceType,
): boolean {
  // 建築モード中でないと置けない。
  if (!owner.buildMode) {
    return false;
  }
  // エディット中は置けない（本家仕様。エディット中は撃てないのと同じ扱い）。
  if (owner.editing) {
    return false;
  }
  // 生きていないと置けない。
  if (!owner.alive) {
    return false;
  }
  // 素材が足りないと置けない。
  const material = owner.selectedMaterial;
  if ((owner.materials[material] ?? 0) < BUILD_COST) {
    return false;
  }
  const target = pieceTarget(state, owner, type);
  if (!inBounds(target.gx, target.gz, target.level)) {
    return false;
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
    return false;
  }
  return true;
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
  const maxHp = MATERIAL_HP[material];
  owner.materials[material] -= BUILD_COST;
  const piece: BuildPiece = {
    id: state.nextId++,
    type,
    material,
    gx: target.gx,
    gz: target.gz,
    level: target.level,
    hp: maxHp,
    maxHp,
    ownerId: owner.id,
  };
  state.pieces.push(piece);
  return piece;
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
  const cx = piece.gx * 4;
  const cz = piece.gz * 4;
  const cy = baseY + piece.level * 4 + 2;
  if (Math.abs(x - cx) > 2.5 || Math.abs(z - cz) > 2.5) return false;
  if (piece.type === "floor" || piece.type === "roof") {
    return y >= cy - 0.5 && y <= cy + 0.5;
  }
  return y >= cy - 2.3 && y <= cy + 2.3;
}
export const EDIT_RANGE = 5;

/**
 * エディット対象：自分の壁ピースで最も近いもの（前方にあるもの）。
 * 他人のピースは編集できない（ソロでは自分のものだけ）。
 * 壁以外（床・階段・屋根）は第1弾の対象外。
 */
export function findEditTarget(
  state: GameState,
  owner: FighterState,
): BuildPiece | null {
  const fx = -Math.sin(owner.yaw);
  const fz = -Math.cos(owner.yaw);
  let best: BuildPiece | null = null;
  let bestD = Infinity;
  for (const p of state.pieces) {
    if (p.type !== "wall" || p.ownerId !== owner.id) continue;
    const dx = p.gx * 4 - owner.pos.x;
    const dz = p.gz * 4 - owner.pos.z;
    const d = Math.hypot(dx, dz);
    if (d > EDIT_RANGE || d >= bestD) continue;
    // 前方にあるものだけ（真横・真後ろは対象外。至近距離 1m 未満は例外）。
    if (d >= 1 && (dx * fx + dz * fz) / d < 0.3) continue;
    best = p;
    bestD = d;
  }
  return best;
}

/**
 * ピースの穴の開閉を反転し、新しい edited を返す。
 * true = 1タイル分の穴が開いている（窓・出入口として使える）。
 */
export function togglePieceEdit(piece: BuildPiece): boolean {
  piece.edited = !piece.edited;
  return piece.edited;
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
    state.pieces.splice(index, 1);
    return true;
  }
  return false;
}
