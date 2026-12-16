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
    // 2026-12-15 ユーザー報告「外部マイクで録音できない」: 抜去済み
    // デバイスはブラウザにより OverconstrainedError でなく
    // NotFoundError になる。保存IDがあるときだけ既定で取り直す
    // (失敗したら下で保存IDを戻すので、カメラ側の NotFound でも
    // マイク選択は消えない)。
    const name = (e as { name?: unknown } | null)?.name;
    if (!isOverconstrainedError(e) && name !== "NotFoundError") throw e;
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
    // 2026-12-15 グループ通話調査: マイク側 (2026-12-15 外部マイク対応) と
    // 同じく、抜去済みカメラはブラウザにより NotFoundError になる。
    // OverconstrainedError だけ見ていたため、保存カメラを抜くとカメラONが
    // 毎回失敗し続けた (取り直し失敗時は下で保存IDを戻す)。
    const name = (e as { name?: unknown } | null)?.name;
    if (!isOverconstrainedError(e) && name !== "NotFoundError") throw e;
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

/** 録音用 (ボイスメッセージ・今ログ・字幕確認等) のマイク取得。
 * 2026-12-15 ユーザー報告「外部マイクで録音できない」: 録音系は
 * getUserMedia({ audio: true }) で OS 既定マイク固定だったため、
 * 通話で選んだ外部マイクが録音に使われなかった。保存済み選択を
 * 共通で使い、抜去時は既定へフォールバックする。 */
export async function getMicStream(): Promise<MediaStream> {
  return getUserMediaWithSavedMicFallback(() =>
    navigator.mediaDevices.getUserMedia({ audio: callAudioConstraints() }),
  );
}

/** 一覧表示用に Chrome の "default" / "communications" 別名行を除く。
 * 実デバイス行があるときだけ除く (別名しか無い環境では残す)。
 * 2026-12-15 グループ通話調査: (1) 許可前は deviceId が空のプレース
 * ホルダ行が返り、選択肢の value が全部 "" (=既定) になって選んだ
 * つもりでも反映されなかったため空ID行は除く (一覧が空になれば
 * 呼び出し元が許可案内を出す)。(2) 別名除去は種別ごとに行う。
 * 従来は全体で実デバイスが1件でもあると、別名しか無い種別
 * (スピーカー等) の行まで消えた。 */
export function dedupeCallDevices(devices: MediaDeviceInfo[]): MediaDeviceInfo[] {
  const usable = devices.filter((d) => d.deviceId);
  const kindsWithReal = new Set(
    usable
      .filter((d) => d.deviceId !== "default" && d.deviceId !== "communications")
      .map((d) => d.kind),
  );
  return usable.filter(
    (d) =>
      !kindsWithReal.has(d.kind) ||
      (d.deviceId !== "default" && d.deviceId !== "communications"),
  );
}

/** 保存済みカメラを付けた映像制約。video=false のときは false を返す
 * （getUserMedia({ video: false }) と同じ意味になる）。
 * 2026-12-15 連続スイープ 0541 #22: 720p30 を上限にする。従来は
 * 制約なしで 4K カメラがそのままメッシュ全ピアへ送られていた。 */
export function callVideoConstraints(video: boolean): boolean | MediaTrackConstraints {
  if (!video) return false;
  const constraints: MediaTrackConstraints = {
    width: { ideal: 1280, max: 1280 },
    height: { ideal: 720, max: 720 },
    frameRate: { ideal: 30, max: 30 },
  };
  const deviceId = getCallDeviceId("videoinput");
  if (deviceId) constraints.deviceId = { exact: deviceId };
  return constraints;
}

/**
 * 映像 sender のビットレート上限 (2026-12-15 連続スイープ 0541 #22)。
 * 従来はピアごとに固定上限 (カメラ600kbps／画面1.5Mbps) で、25人
 * メッシュでは上りがその24倍に膨らんだ。上り総量に予算を持ち、
 * ピア数で割る: カメラ総量2.4Mbps／画面総量6Mbps、1ピアあたりの
 * 上限は従来値、下限はカメラ80kbps／画面200kbps (割っても画が
 * 完全に潰れない最低限)。1対1 (peerCount=1) は従来どおり。
 */
export function videoSenderMaxBitrate(isScreen: boolean, peerCount: number): number {
  const peers = Math.max(1, Math.floor(peerCount) || 1);
  const perPeerCap = isScreen ? 1_500_000 : 600_000;
  const totalBudget = isScreen ? 6_000_000 : 2_400_000;
  const floor = isScreen ? 200_000 : 80_000;
  return Math.max(floor, Math.min(perPeerCap, Math.floor(totalBudget / peers)));
}

export function applyVideoSenderBitrate(
  sender: RTCRtpSender,
  isScreen: boolean,
  peerCount = 1,
): void {
  try {
    const params = sender.getParameters();
    if (!params.encodings || params.encodings.length === 0) return;
    const maxBitrate = videoSenderMaxBitrate(isScreen, peerCount);
    params.encodings.forEach((enc) => { enc.maxBitrate = maxBitrate; });
    void sender.setParameters(params).catch(() => {});
  } catch {}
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

// ---- 外カメ/内カメ切替 (2026-12-16) ----
// スマホは「カメラ 1/2」だけでは前後どちらか分からず、通話中に選び直すのが
// 面倒だった。ラベルから前面/背面を推定し、ワンタップで反対側へ切り替える。

export type CameraFacing = "front" | "back" | "unknown";

/** ラベルから前面(内カメ)/背面(外カメ)を推定する。ラベルが空なら unknown。 */
export function cameraFacingFromLabel(label: string | undefined | null): CameraFacing {
  const l = (label || "").toLowerCase();
  if (!l) return "unknown";
  if (/\b(back|rear|environment|world)\b|背面|外側|アウト|リア/.test(l)) return "back";
  if (/\b(front|user|facetime|selfie)\b|前面|内側|インカメ|フロント/.test(l)) return "front";
  return "unknown";
}

export function cameraFacingText(facing: CameraFacing): string {
  return facing === "back" ? "外カメ" : facing === "front" ? "内カメ" : "";
}

/**
 * 今のカメラの「反対側」を選ぶ。前面→背面、背面→前面を優先し、
 * 判別できないときは一覧の次のカメラへ順送りする。切替先が無ければ null。
 */
export function nextCameraDeviceId(
  cams: ReadonlyArray<{ deviceId: string; label?: string }>,
  currentId: string | null | undefined,
): string | null {
  const list = cams.filter((c) => c.deviceId);
  if (list.length < 2) return null;
  const idx = Math.max(0, list.findIndex((c) => c.deviceId === currentId));
  const cur = list[idx];
  const curFacing = cameraFacingFromLabel(cur.label);
  const wanted: CameraFacing | null = curFacing === "front" ? "back" : curFacing === "back" ? "front" : null;
  if (wanted) {
    const opposite = list.find((c, i) => i !== idx && cameraFacingFromLabel(c.label) === wanted);
    if (opposite) return opposite.deviceId;
  }
  return list[(idx + 1) % list.length].deviceId;
}

// 2026-12-16 連続スイープ 2141 通話 #7: 現在使用中のカメラトラックの
// 登録簿。外カメ/内カメ切替は保存ID基準だと、既定カメラ使用時
// (保存IDなし) に一覧先頭を現在とみなして同じカメラを選び直すことが
// あった。通話フック (useVoiceChannel / CallModal) が現在の映像
// トラックを登録し、切替は getSettings().deviceId を基準にする。
let activeVideoTrack: MediaStreamTrack | null = null;

export function registerActiveVideoTrack(track: MediaStreamTrack | null): void {
  activeVideoTrack = track;
}

export function unregisterActiveVideoTrack(track: MediaStreamTrack | null): void {
  if (track && activeVideoTrack === track) activeVideoTrack = null;
}

export function getActiveVideoDeviceId(): string | null {
  const track = activeVideoTrack;
  if (!track || track.readyState !== "live") return null;
  try {
    return track.getSettings().deviceId || null;
  } catch {
    return null;
  }
}
