// 操作方法ヒント（FortniteControlsHint）の表示ロジック（純粋関数）。
// Team A 2026-11-26。タイマー等の副作用は持たない。FortniteGame.tsx
// への統合パッチと共通の仕様で、プローブはこのファイルだけを対象にする。
// 仕様：
// - ロビーでは常時表示する。
// - 試合（バス／プレイ中）では表示開始から CONTROLS_HINT_AUTO_HIDE_MS
//   （約6秒）で自動で消える。Hキー／「？」ボタンでの再表示は
//   表示開始時刻をリセットする（＝再表示からも約6秒で消える）。
// - ポーズ／勝敗画面では表示しない。
// - Hキー（KeyH）は既定のキー配置では回復（heal: "KeyH"、
//   src/lib/fortniteSettings.ts）に割り当て済みで、H を押すと
//   回復が発動する（FortniteGame.tsx の pressCode）。そのため H は、
//   ユーザーが回復を別キーへ移して H が空いた場合にのみ
//   ヒント再表示キーとして使える。既定配置では「？」ボタンが再表示手段。
// - Hキーは「再表示のみ」で「表示／非表示のトグル」ではない。
//   FortniteGame.tsx の onKeyDown は [] 依存の useEffect で一度だけ
//   登録されるため、その中で表示 state を読むと古い値になる。
//   そのため Hキー側は state を読まず、再表示（表示＋タイマー組直し）
//   だけを行う。消すのは自動タイマーに任せる。

/** 操作方法ヒントが自動で消えるまでの時間（ミリ秒）。約6秒。 */
export const CONTROLS_HINT_AUTO_HIDE_MS = 6000;

/** ヒント再表示キー（Hキー）。 */
export const CONTROLS_HINT_TOGGLE_CODE = "KeyH";

/**
 * 再ロック案内（「画面をクリックするとマウス視点になります」）を出す時間
 * （A-17 (3)。ロックが外れてからこの時間だけ小さく出す。従来は外れている間
 * ずっと中央上部に出続けていた）。
 */
export const CONTROLS_HINT_RELOCK_MS = 4000;

/**
 * 建築モードバーの表示方式（A-17 (4)。本家は建築ピースをHUDのスロット表示で
 * 示すのみで、全文の説明バーは出さない。FortniteGame.tsx はスロット表示
 * （武器スロット＋選択ピースの強調）にし、全文バーは出さないこと）。
 */
export const BUILD_MODE_BAR_MODE = "slots" as const;

export type ControlsHintScreen =
  | "lobby"
  | "bus"
  | "playing"
  | "paused"
  | "victory"
  | "defeat";

export interface ControlsHintState {
  screen: ControlsHintScreen;
  /** ヒントが表示され始めてからの経過ミリ秒（試合開始 or Hキー／「？」ボタンでの再表示起点）。 */
  elapsedMsSinceShown: number;
}

/**
 * 試合開始時にヒントを自動表示すべきかを返す（A-17 (2)）。
 * 1試合につき1回だけ：バス→プレイへの遷移でリセットしない。
 * shownThisMatch はその試合で既に自動表示したか（FortniteGame.tsx が
 * startGame／ロビー復帰で false に戻す ref で持つ）。
 * - screen が bus／playing で、まだその試合で自動表示していない → true。
 * - 既に表示済み（バスで表示した後にプレイへ遷移した等）→ false。
 * - ロビー／ポーズ／勝敗画面 → false（ロビーは常時表示のため別管理）。
 */
export function shouldAutoShowHint(
  screen: ControlsHintScreen,
  shownThisMatch: boolean,
): boolean {
  if (screen !== "bus" && screen !== "playing") return false;
  return !shownThisMatch;
}

/**
 * カーソルモード（M-39・2026-12-08 Team B。本家の「Cursor Mode」。
 * 既定キー Left Alt）。ポインターロックを一時的に解き、マウスカーソルを
 * 出して HUD 等をクリックできる状態にする。Esc によるポーズとは別系統。
 * カーソルモード中は視点が固定される（FortniteGame.tsx の onMouseMove は
 * ロック中しか視点を動かさないため、ロックが外れている間はマウス移動で
 * 視点が動かない）。再ロック時は視点が継続する（yawRef／pitchRef は
 * カーソルモード中も保持され、再ロック直後の暴走防止だけが働く）。
 * モバイル・パッド操作には影響しない（キーボード専用）。
 */

/** カーソルモードの既定キー（e.code）。 */
export const CURSOR_MODE_DEFAULT_CODE = "AltLeft";

/**
 * code がカーソルモードのバインドに当たるかを返す。
 * binding には settings.keys.cursorMode を渡す。
 */
export function isCursorModeKey(
  code: string,
  binding: { primary: string; secondary: string | null },
): boolean {
  return code === binding.primary || (binding.secondary != null && code === binding.secondary);
}

/**
 * カーソルモードの切替（Left Alt 押下）を受け付けてよいかを返す。
 * - playing／bus のときだけ（ロビー・ポーズ・勝敗画面では不可）。
 * - エモートホイール／インベントリ／全体マップが開いている間は不可
 *   （それらの画面がロック解除を自分のために使っているため）。
 * - タッチモードでは Alt キー自体が存在しないため、Game 側のキーボード
 *   経路にしか来ないが、念のため touchMode でも false を返す。
 * ポーズ（Esc）との衝突：カーソルモード中の Esc はポーズに入る
 * （Game 側の onKeyDown が別途処理する）。この関数は Alt 押下だけを見る。
 */
export function canToggleCursorMode(opts: {
  screen: ControlsHintScreen;
  emoteWheelOpen: boolean;
  inventoryOpen: boolean;
  fullMapOpen: boolean;
  touchMode: boolean;
}): boolean {
  if (opts.screen !== "playing" && opts.screen !== "bus") return false;
  if (opts.emoteWheelOpen || opts.inventoryOpen || opts.fullMapOpen) return false;
  if (opts.touchMode) return false;
  return true;
}

/**
 * 再ロック案内を出すべきかを返す（A-17 (3)）。
 * playing 中にロックが外れてから CONTROLS_HINT_RELOCK_MS 以内だけ出す。
 * エモートホイール／インベントリを開いている間は意図的に外しているので出さない。
 * lockFailed（再取得失敗）のときも同じ時間だけ出す（従来は失敗時にずっと出ていた）。
 * M-39：カーソルモード中は意図的にロックを外しているので出さない
 * （カーソルモード中は専用の案内チップを出す。Game 側参照）。
 */
export function resolveRelockHintVisible(opts: {
  screen: ControlsHintScreen;
  pointerLocked: boolean;
  touchMode: boolean;
  emoteWheelOpen: boolean;
  inventoryOpen: boolean;
  /** ロックが外れてからの経過ミリ秒。 */
  msSinceUnlock: number;
  /** M-39：カーソルモード中か（意図的なロック解除のため案内を出さない）。 */
  cursorMode?: boolean;
}): boolean {
  if (opts.screen !== "playing") return false;
  if (opts.pointerLocked || opts.touchMode || opts.emoteWheelOpen || opts.inventoryOpen) return false;
  if (opts.cursorMode) return false;
  return opts.msSinceUnlock < CONTROLS_HINT_RELOCK_MS;
}

/** 操作方法ヒントを表示すべきかを返す。 */
export function resolveControlsHintVisible(state: ControlsHintState): boolean {
  if (state.screen === "lobby") return true;
  if (state.screen !== "bus" && state.screen !== "playing") return false;
  return state.elapsedMsSinceShown < CONTROLS_HINT_AUTO_HIDE_MS;
}

/**
 * code がヒント再表示キーとして使えるかを返す。
 * Hキー（KeyH）が何らかのアクションに割り当てられている間は
 * false（そのアクションを優先する）。boundCodes には
 * settings.keys の値一覧（Object.values(settings.keys)）を渡す。
 */
export function isControlsHintToggleKey(
  code: string,
  boundCodes: readonly string[],
): boolean {
  return (
    code === CONTROLS_HINT_TOGGLE_CODE &&
    !boundCodes.includes(CONTROLS_HINT_TOGGLE_CODE)
  );
}
