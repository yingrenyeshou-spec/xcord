// フォートナイト ロビー系メニューのゲームパッド操作（2026-12-18 L-55）。
// 本家はロビー／ロッカー／ショップ／バトルパスを含む全メニューを
// パッドの左スティック／D-pad＋A決定／B戻る、LB/RBでタブ切替で操作でき、
// ハイライト（フォーカス）が追従する。xcord は試合中だけパッド対応で、
// 試合前後はマウス／タッチ必須だったため、共通ナビをここに置く。
// DOM に触る部分は useFortniteMenuNav（components 側）、方向判定・
// 空間移動・長押しリピートの判定は純粋関数としてここでテストする。

export type MenuNavDir = "up" | "down" | "left" | "right";

/** standard mapping のボタン番号。 */
export const MENU_PAD_BUTTONS = {
  confirm: 0, // A
  back: 1, // B
  tabPrev: 4, // LB
  tabNext: 5, // RB
  dpadUp: 12,
  dpadDown: 13,
  dpadLeft: 14,
  dpadRight: 15,
} as const;

/** 左スティックの倒し判定（試合中の寄せより深め。誤爆防止）。 */
export const MENU_STICK_THRESHOLD = 0.5;
/** 方向を押し続けたとき、2回目が効くまでの待ち（ms）。 */
export const MENU_REPEAT_DELAY_MS = 400;
/** 方向を押し続けたときの連続移動間隔（ms）。 */
export const MENU_REPEAT_INTERVAL_MS = 130;

export interface MenuPadSnapshot {
  buttons: readonly boolean[];
  axes: readonly number[];
}

/**
 * パッド状態から今の方向入力を決める。D-pad 優先、次に左スティック
 * （優勢な軸のみ。斜めで二方向同時には動かない）。
 */
export function menuNavDirFromPad(pad: MenuPadSnapshot): MenuNavDir | null {
  const b = (i: number) => pad.buttons[i] === true;
  if (b(MENU_PAD_BUTTONS.dpadUp)) return "up";
  if (b(MENU_PAD_BUTTONS.dpadDown)) return "down";
  if (b(MENU_PAD_BUTTONS.dpadLeft)) return "left";
  if (b(MENU_PAD_BUTTONS.dpadRight)) return "right";
  const ax = pad.axes[0] ?? 0;
  const ay = pad.axes[1] ?? 0;
  if (Math.abs(ax) < MENU_STICK_THRESHOLD && Math.abs(ay) < MENU_STICK_THRESHOLD) {
    return null;
  }
  if (Math.abs(ay) >= Math.abs(ax)) return ay < 0 ? "up" : "down";
  return ax < 0 ? "left" : "right";
}

export interface MenuNavRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * 空間移動：現在位置から指定方向にある候補のうち、進行方向の距離＋
 * 直交方向のずれ×2 が最小のものの index を返す。方向内に候補が
 * 無ければ -1（呼び出し側が DOM 順の次／前へフォールバックする）。
 */
export function pickMenuNavTarget(
  rects: readonly MenuNavRect[],
  current: number,
  dir: MenuNavDir,
): number {
  const cur = rects[current];
  if (!cur) return rects.length > 0 ? 0 : -1;
  const cx = cur.left + cur.width / 2;
  const cy = cur.top + cur.height / 2;
  let best = -1;
  let bestScore = Infinity;
  for (let i = 0; i < rects.length; i++) {
    if (i === current) continue;
    const r = rects[i];
    const dx = r.left + r.width / 2 - cx;
    const dy = r.top + r.height / 2 - cy;
    let primary: number;
    let secondary: number;
    if (dir === "right") { primary = dx; secondary = Math.abs(dy); }
    else if (dir === "left") { primary = -dx; secondary = Math.abs(dy); }
    else if (dir === "down") { primary = dy; secondary = Math.abs(dx); }
    else { primary = -dy; secondary = Math.abs(dx); }
    // 中心がほぼ同位置の候補は方向内とみなさない（重なり要素の誤選択防止）。
    if (primary <= 4) continue;
    const score = primary + secondary * 2;
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return best;
}

/**
 * 方向入力のリピート判定。押した瞬間は即移動、押し続けは
 * MENU_REPEAT_DELAY_MS 後に MENU_REPEAT_INTERVAL_MS 間隔で移動。
 * state は呼び出し側が保持して更新する。
 */
export interface MenuNavRepeatState {
  dir: MenuNavDir | null;
  /** 現在の方向を押し始めた時刻（ms）。 */
  sinceMs: number;
  /** 最後に移動した時刻（ms）。 */
  lastMoveMs: number;
}

export function shouldMenuNavMove(
  state: MenuNavRepeatState,
  dir: MenuNavDir | null,
  nowMs: number,
): boolean {
  if (dir === null) {
    state.dir = null;
    return false;
  }
  if (state.dir !== dir) {
    state.dir = dir;
    state.sinceMs = nowMs;
    state.lastMoveMs = nowMs;
    return true;
  }
  if (nowMs - state.sinceMs < MENU_REPEAT_DELAY_MS) return false;
  if (nowMs - state.lastMoveMs < MENU_REPEAT_INTERVAL_MS) return false;
  state.lastMoveMs = nowMs;
  return true;
}
