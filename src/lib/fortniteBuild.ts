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
    // 壁の向き（0702 #4）。3x3 タイルの左右軸・射線判定・描画に使う。
    facing: owner.yaw,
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
