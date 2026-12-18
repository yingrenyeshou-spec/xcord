// ファイター画面 (FighterOnline) がマウントされているかどうかの旗。
//
// RealtimeConnector (全画面共通レイアウト) が fighter:start 通知の抑止判定に
// 使うため、この旗だけを fighterNet.ts から切り離した。fighterNet を直接
// import すると、オンライン対戦の通信層全体 (約215KB + 依存) が全ページの
// 初期JSに含まれてしまう。ここは依存なしの最小モジュールに保つこと。
let fighterScreenActive = false;

/** ファイター画面の表示状態を登録する (FighterOnline のマウント時に呼ぶ)。 */
export function setFighterScreenActive(active: boolean) {
  fighterScreenActive = active;
}

/** ファイター画面が表示中かどうか (グローバル通知の抑止判定用)。 */
export function isFighterScreenActive(): boolean {
  return fighterScreenActive;
}
