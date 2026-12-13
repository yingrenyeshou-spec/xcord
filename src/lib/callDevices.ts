// 2026-12-10 連続スイープ 0541 通話 #15: 通話のマイク／カメラ／
// スピーカー選択。従来は getUserMedia({ audio: true }) が OS 既定
// デバイスしか使えず、通話中に切り替える UI がどこにも無かった
// （enumerateDevices を使うのは rhythmLatency.ts の遅延測定のみ）。
// 選択は localStorage に保存し、次回の通話開始・再取得時にも使う。
// 通話中の切替は各フックの switchAudioInput / switchVideoInput が
// replaceTrack で行い、スピーカーは常駐音声層が setSinkId で行う。

export type CallDeviceKind = "audioinput" | "audiooutput" | "videoinput";

const STORAGE_PREFIX = "xcord:call:device:";

/** 選択が変わったときに送るイベント（常駐音声層がスピーカーを付け直す）。 */
export const CALL_DEVICE_CHANGED_EVENT = "app:call-devices-changed";

export function getCallDeviceId(kind: CallDeviceKind): string | null {
  try {
    return localStorage.getItem(STORAGE_PREFIX + kind) || null;
  } catch {
    return null;
  }
}

export function setCallDeviceId(kind: CallDeviceKind, deviceId: string | null): void {
  try {
    if (deviceId) localStorage.setItem(STORAGE_PREFIX + kind, deviceId);
    else localStorage.removeItem(STORAGE_PREFIX + kind);
  } catch {}
  try {
    window.dispatchEvent(new CustomEvent(CALL_DEVICE_CHANGED_EVENT, { detail: { kind, deviceId } }));
  } catch {}
}

/** デバイス一覧。ラベルはマイク／カメラ許可がないと空になるため、
 * 呼び出し元で種別＋番号のフォールバック名を付けること。 */
export async function listCallDevices(): Promise<MediaDeviceInfo[]> {
  try {
    const md = navigator.mediaDevices;
    if (!md?.enumerateDevices) return [];
    return await md.enumerateDevices();
  } catch {
    return [];
  }
}

/** 保存済みマイクを付けた音声制約。未選択なら従来どおり既定デバイス。
 * noiseSuppression はボイスチャンネルのユーザー切替に合わせられる。 */
export function callAudioConstraints(opts?: { noiseSuppression?: boolean }): MediaTrackConstraints {
  const base: MediaTrackConstraints = {
    echoCancellation: true,
    noiseSuppression: opts?.noiseSuppression ?? true,
    autoGainControl: true,
  };
  const deviceId = getCallDeviceId("audioinput");
  if (deviceId) base.deviceId = { exact: deviceId };
  return base;
}

/** 保存済みマイクが抜去されたときの OverconstrainedError かどうか。 */
export function isOverconstrainedError(e: unknown): boolean {
  return (e as { name?: unknown } | null)?.name === "OverconstrainedError";
}

// 2026-12-11 連続スイープ 1341 通話 #1: 保存済みマイク（Bluetooth
// イヤホン等）が抜去されると callAudioConstraints() の
// deviceId: { exact } が OverconstrainedError になり、通話開始・
// マイク再取得・デバイス切替がすべて失敗する。fn を試し、
// OverconstrainedError なら保存IDを消して既定マイクで1回だけ
// 取り直す（fn は呼ぶたびに制約を作り直すこと。callAudioConstraints()
// をクロージャ内で呼ぶ）。取り直しも失敗したら保存IDを元に戻して
// そのエラーを投げる（失敗の原因がカメラ側の exact 等、マイク以外
// だった場合に選択を消さないため）。取り直しは1回だけ（無限リトライしない）。
export async function getUserMediaWithSavedMicFallback<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (!isOverconstrainedError(e)) throw e;
    const savedId = getCallDeviceId("audioinput");
    if (!savedId) throw e;
    setCallDeviceId("audioinput", null);
    try {
      return await fn();
    } catch (e2) {
      setCallDeviceId("audioinput", savedId);
      throw e2;
    }
  }
}

// 2026-12-11 連続スイープ 2141 通話 #3: 保存済みカメラ（Bluetooth／USB
// カメラ等）が抜去されると callVideoConstraints() の
// deviceId: { exact } が OverconstrainedError になり、カメラON・
// デバイス切替が無言で失敗する。マイク側の getUserMediaWithSavedMicFallback
// と同型：fn を試し、OverconstrainedError なら保存IDを消して既定カメラで
// 1回だけ取り直す（fn は呼ぶたびに制約を作り直すこと）。
// 取り直しも失敗したら保存IDを元に戻してそのエラーを投げる（失敗の原因が
// カメラ以外だった場合に選択を消さないため）。取り直しは1回だけ。
export async function getUserMediaWithSavedVideoFallback<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (!isOverconstrainedError(e)) throw e;
    const savedId = getCallDeviceId("videoinput");
    if (!savedId) throw e;
    setCallDeviceId("videoinput", null);
    try {
      return await fn();
    } catch (e2) {
      setCallDeviceId("videoinput", savedId);
      throw e2;
    }
  }
}

/** 保存済みカメラを付けた映像制約。video=false のときは false を返す
 * （getUserMedia({ video: false }) と同じ意味になる）。 */
export function callVideoConstraints(video: boolean): boolean | MediaTrackConstraints {
  if (!video) return false;
  const deviceId = getCallDeviceId("videoinput");
  return deviceId ? { deviceId: { exact: deviceId } } : true;
}

/** 音声出力先を <audio>/<video> 要素に付ける。setSinkId 非対応の
 * ブラウザでは false を返す（その場合は OS 既定のままになる）。 */
export async function applyCallSpeaker(
  el: HTMLMediaElement | null,
  deviceId?: string | null,
): Promise<boolean> {
  if (!el) return false;
  const id = deviceId ?? getCallDeviceId("audiooutput");
  const sink = (el as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }).setSinkId;
  if (typeof sink !== "function") return false;
  try {
    await sink.call(el, id || "");
    return true;
  } catch {
    // 2026-12-13 連続スイープ 2141 #39: 保存済みスピーカーが抜去されて
    // setSinkId が失敗したら保存IDを消す。残すと毎回失敗し続け、設定UIは
    // 既定表示のまま原因が分からなかった (明示指定が保存IDと一致するとき
    // だけ消す。setSinkId 非対応ブラウザではここに来ないため消さない)。
    if (id && getCallDeviceId("audiooutput") === id) {
      setCallDeviceId("audiooutput", null);
    }
    return false;
  }
}
