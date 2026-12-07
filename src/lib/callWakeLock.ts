// 通話中の画面スリープ防止（Screen Wake Lock）。
// 2026-12-07 blitz I班 #15: リポジトリ全体に wakeLock の参照が0件で、
// モバイルの長時間通話中に画面がスリープして通話が切れやすい。
// DM通話（useWebRTCCall）とボイスチャンネル（useVoiceChannel）の両方から
// 使う。両方が同時に生きることは無いが、参照カウントで多重取得・
// 早期解放を防ぐ。非対応ブラウザでは何もしない（例外を投げない）。
// タブが非表示になるとブラウザがロックを自動解放するため、再表示時に
// 取り直す（visibilitychange を購読する）。

let holders = 0;
let sentinel: { release: () => Promise<void> } | null = null;
let requestInFlight = false;
let visibilityListenerAttached = false;

async function requestLock(): Promise<void> {
  if (typeof navigator === "undefined") return;
  const wakeLock = (navigator as unknown as { wakeLock?: { request: (type: "screen") => Promise<{ release: () => Promise<void> }> } }).wakeLock;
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
  if (holders !== 1) return;
  attachVisibilityListener();
  void requestLock();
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
