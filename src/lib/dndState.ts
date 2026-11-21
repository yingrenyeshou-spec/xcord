// 「取り込み中 (DND)」状態のモジュールレベル共有。
// RealtimeConnector が在席ステータスの変化を受け取るたびに更新し、
// 通知バナー側 (TopBannerCenter) がエラー系トーストの表示可否の
// 判断に使う。RealtimeConnector 内のローカル state だけでは
// 他コンポーネントから読めないため、ここで共有する。
let dnd = false;

export function setDnd(value: boolean): void {
  dnd = value;
}

export function isDnd(): boolean {
  return dnd;
}
