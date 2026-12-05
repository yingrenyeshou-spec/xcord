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

// 2026-11-29 連続スイープ 1541 #40: 在席ステータスのタブ間同期キー。
// ステータス変更は同一タブ内の CustomEvent (presence:status-changed)
// だけでは他タブへ届かないため、変更したタブが localStorage にも書き、
// 他タブの RealtimeConnector が storage イベントで拾う。
// 注意: setDnd() の中では書かない。RealtimeConnector はマウント時に
// setDnd(initialStatus) を呼ぶため、そこで書くと SSR 由来の古い初期値で
// 他タブの新しいステータスを上書きしてしまう。書くのはユーザーが
// ステータスを変えたタブ (VoiceUserPanel.applyStatus) だけにする。
export const PRESENCE_STATUS_STORAGE_KEY = "xcord:presence-status";

export function publishPresenceStatus(status: string): void {
  try {
    window.localStorage.setItem(PRESENCE_STATUS_STORAGE_KEY, status);
  } catch {
    // プライベートモード等で書けなくても、同一タブの CustomEvent 経路は
    // 生きているため無視する (他タブへの同期だけが効かなくなる)。
  }
}

export function readPublishedPresenceStatus(): string | null {
  try {
    return window.localStorage.getItem(PRESENCE_STATUS_STORAGE_KEY);
  } catch {
    return null;
  }
}
