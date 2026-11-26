// 卓球オンライン：トップビュー用の座標変換（純粋関数・import なし）。
// 2026-11-26・卓球オンライン UI チーム。
//
// 座標系は 3 つある：
// 1. サーバー座標 (cm)：tableTennisServer.js と同じ。x は台の長手方向
//    （-137〜+137、ホスト側エンドが -137、ゲスト側エンドが +137）、
//    y は台の幅方向（-76.25〜+76.25）。
// 2. 表示座標 (cm)：上から見た画面用。dx は画面の横（台の幅方向）、
//    dy は画面の縦（台の長手方向、+ が手前＝下側）。自分が常に下側に
//    来るよう、スロット 1（ゲスト）のときは 180° 反転させる。
//    - スロット 0：(dx, dy) = (y, -x)
//    - スロット 1：(dx, dy) = (-y, x)
//    どちらも自陣エンド（自分の側）は dy = +137（下側）になる。
// 3. キャンバス座標 (px)：表示座標にスケールを掛けて中央に置いたもの。
//    ラケットの可動域（表示座標で dx ±90・dy ±170）全体が入るよう、
//    台そのもの（152.5 x 274cm）より一回り大きくフィットさせる。
//
// 入力（TableTennisInput）はサーバー座標で px -170〜170・py -90〜90。
// このファイルは TableTennis.tsx とプローブの両方から使う。

/** 台の半長 (cm。サーバーと同値)。 */
export const TT_ONLINE_TABLE_HALF_LEN = 137;
/** 台の半幅 (cm。サーバーと同値)。 */
export const TT_ONLINE_TABLE_HALF_W = 76.25;
/** 入力 px の範囲 (cm。サーバーと同値)。 */
export const TT_ONLINE_INPUT_PX_MIN = -170;
export const TT_ONLINE_INPUT_PX_MAX = 170;
/** 入力 py の範囲 (cm。サーバーと同値)。 */
export const TT_ONLINE_INPUT_PY_MIN = -90;
export const TT_ONLINE_INPUT_PY_MAX = 90;
/** ラケットの半径 (cm。サーバーと同値)。 */
export const TT_ONLINE_PADDLE_RADIUS_CM = 13;
/** ボールの半径 (cm。サーバーと同値)。 */
export const TT_ONLINE_BALL_RADIUS_CM = 2;

/** オンライン用キャンバスの既定サイズ (px)。縦長＝台の長手方向が縦。 */
export const TT_ONLINE_VIEW_W = 420;
export const TT_ONLINE_VIEW_H = 560;

/** 表示座標で入る範囲の半分 (cm)。ラケット可動域に合わせる。 */
export const TT_ONLINE_DISPLAY_HALF_X = 90;
export const TT_ONLINE_DISPLAY_HALF_Y = 170;
/** キャンバス端の余白 (px)。 */
export const TT_ONLINE_VIEW_MARGIN = 24;

export type TableTennisSlot = 0 | 1;
export type ServerPoint = { x: number; y: number };
export type DisplayPoint = { dx: number; dy: number };
export type CanvasPoint = { cx: number; cy: number };

export function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/** サーバー座標 → 表示座標。スロット 1 は 180° 反転（自分が常に下側）。 */
export function serverToDisplay(x: number, y: number, slot: TableTennisSlot): DisplayPoint {
  if (slot === 1) return { dx: -y, dy: x };
  return { dx: y, dy: -x };
}

/** 表示座標 → サーバー座標（serverToDisplay の逆変換）。 */
export function displayToServer(dx: number, dy: number, slot: TableTennisSlot): ServerPoint {
  if (slot === 1) return { x: dy, y: -dx };
  return { x: -dy, y: dx };
}

/**
 * キャンバスに表示座標をフィットさせるレイアウト。
 * scale は「表示座標 1cm = 何 px」。台＋ラケット可動域の全体が
 * 余白付きで入る最大のスケール。
 */
export function tableTennisOnlineLayout(canvasW: number, canvasH: number): {
  scale: number;
  centerX: number;
  centerY: number;
  tableW: number;
  tableH: number;
} {
  const scale = Math.min(
    (canvasW - TT_ONLINE_VIEW_MARGIN * 2) / (TT_ONLINE_DISPLAY_HALF_X * 2),
    (canvasH - TT_ONLINE_VIEW_MARGIN * 2) / (TT_ONLINE_DISPLAY_HALF_Y * 2),
  );
  return {
    scale,
    centerX: canvasW / 2,
    centerY: canvasH / 2,
    // 台の表示サイズ：横 = 幅 152.5cm、縦 = 長さ 274cm。
    tableW: TT_ONLINE_TABLE_HALF_W * 2 * scale,
    tableH: TT_ONLINE_TABLE_HALF_LEN * 2 * scale,
  };
}

/** サーバー座標 → キャンバス座標（スロット反転込み）。 */
export function serverToCanvas(
  x: number,
  y: number,
  slot: TableTennisSlot,
  canvasW: number,
  canvasH: number,
): CanvasPoint {
  const { dx, dy } = serverToDisplay(x, y, slot);
  return displayToCanvas(dx, dy, canvasW, canvasH);
}

/** 表示座標 → キャンバス座標。 */
export function displayToCanvas(
  dx: number,
  dy: number,
  canvasW: number,
  canvasH: number,
): CanvasPoint {
  const { scale, centerX, centerY } = tableTennisOnlineLayout(canvasW, canvasH);
  return { cx: centerX + dx * scale, cy: centerY + dy * scale };
}

/** キャンバス座標 → 表示座標。 */
export function canvasToDisplay(
  cx: number,
  cy: number,
  canvasW: number,
  canvasH: number,
): DisplayPoint {
  const { scale, centerX, centerY } = tableTennisOnlineLayout(canvasW, canvasH);
  return { dx: (cx - centerX) / scale, dy: (cy - centerY) / scale };
}

/** キャンバス座標 → サーバー座標（スロット反転込み）。 */
export function canvasToServer(
  cx: number,
  cy: number,
  slot: TableTennisSlot,
  canvasW: number,
  canvasH: number,
): ServerPoint {
  const { dx, dy } = canvasToDisplay(cx, cy, canvasW, canvasH);
  return displayToServer(dx, dy, slot);
}

/** 入力をサーバーの受け付け範囲にクランプする。 */
export function clampTableTennisOnlineInput(px: number, py: number): { px: number; py: number } {
  return {
    px: clamp(px, TT_ONLINE_INPUT_PX_MIN, TT_ONLINE_INPUT_PX_MAX),
    py: clamp(py, TT_ONLINE_INPUT_PY_MIN, TT_ONLINE_INPUT_PY_MAX),
  };
}

/** 表示座標の目標位置 → サーバーへ送る入力（クランプ込み）。 */
export function displayTargetToInput(dx: number, dy: number, slot: TableTennisSlot): {
  px: number;
  py: number;
} {
  const s = displayToServer(dx, dy, slot);
  return clampTableTennisOnlineInput(s.x, s.y);
}

/** 自陣エンド（自分の側のエンドライン）が表示座標で下側（dy > 0）か。 */
export function isOwnEndAtBottom(slot: TableTennisSlot): boolean {
  const homeX = slot === 0 ? -TT_ONLINE_TABLE_HALF_LEN : TT_ONLINE_TABLE_HALF_LEN;
  return serverToDisplay(homeX, 0, slot).dy > 0;
}
