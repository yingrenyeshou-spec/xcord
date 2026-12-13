// 通話中の画面スリープ防止（Screen Wake Lock）。
// 2026-12-07 blitz I班 #15: リポジトリ全体に wakeLock の参照が0件で、
// モバイルの長時間通話中に画面がスリープして通話が切れやすい。
// DM通話（useWebRTCCall）とボイスチャンネル（useVoiceChannel）の両方から
// 使う。両方が同時に生きることは無いが、参照カウントで多重取得・
// 早期解放を防ぐ。非対応ブラウザでは何もしない（例外を投げない）。
// タブが非表示になるとブラウザがロックを自動解放するため、再表示時に
// 取り直す（visibilitychange を購読する）。

let holders = 0;
// 2026-12-13 連続スイープ 0541 #28: release イベントを購読できる型にする。
// 従来は release() だけの型で、ブラウザが自動解放（タブ非表示・省電力等）
// しても sentinel が非 null のまま残り、再表示時の取り直し条件
// (!sentinel) を満たせず二度と取得できなかった。
type WakeLockSentinelLike = {
  release: () => Promise<void>;
  addEventListener?: (type: "release", listener: () => void) => void;
};
let sentinel: WakeLockSentinelLike | null = null;
let requestInFlight = false;
let visibilityListenerAttached = false;

async function requestLock(): Promise<void> {
  if (typeof navigator === "undefined") return;
  const wakeLock = (navigator as unknown as { wakeLock?: { request: (type: "screen") => Promise<WakeLockSentinelLike> } }).wakeLock;
  if (!wakeLock || typeof wakeLock.request !== "function") return;
  if (sentinel || requestInFlight) return;
  requestInFlight = true;
  try {
    const s = await wakeLock.request("screen");
    // 解放済み（holders が 0 になっていた）なら即解放する。
    if (holders <= 0) {
      try { await s.release(); } catch {}
      return;
    }
    sentinel = s;
    // 自動解放されたら sentinel を落とす。再表示時の visibilitychange や
    // 次の acquireCallWakeLock で取り直せるようになる。自分で解放した
    // 場合（releaseCallWakeLock が先に sentinel を null にしている）は
    // 同一性チェックで何もしない。
    try {
      s.addEventListener?.("release", () => {
        if (sentinel === s) sentinel = null;
      });
    } catch {}
  } catch {
    // 非対応・拒否・タブ非表示中の取得失敗は無視する（通話自体は続ける）。
    sentinel = null;
  } finally {
    requestInFlight = false;
  }
}

function attachVisibilityListener(): void {
  if (visibilityListenerAttached || typeof document === "undefined") return;
  visibilityListenerAttached = true;
  document.addEventListener("visibilitychange", () => {
    // 非表示→表示の復帰時にロックを取り直す（非表示中に自動解放されるため）。
    if (!document.hidden && holders > 0 && !sentinel) void requestLock();
  });
}

/** 通話の開始時に呼ぶ。参照カウントが 0→1 になるときだけ取得する。 */
export function acquireCallWakeLock(): void {
  holders += 1;
  attachVisibilityListener();
  // 2026-12-13 連続スイープ 0541 #28: 2人目以降の取得でも、自動解放で
  // sentinel が落ちていれば取り直す（従来は holders!==1 で即 return し、
  // 解放済みのまま誰も取り直さなかった）。requestLock 側で多重取得は弾く。
  if (holders === 1 || !sentinel) void requestLock();
}

/** 通話の終了時に呼ぶ。参照カウントが 1→0 になるときだけ解放する。 */
export function releaseCallWakeLock(): void {
  holders = Math.max(0, holders - 1);
  if (holders !== 0) return;
  const s = sentinel;
  sentinel = null;
  if (s) {
    try {
      void s.release().catch(() => {});
    } catch {}
  }
}
