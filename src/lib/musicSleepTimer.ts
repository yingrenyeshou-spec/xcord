// スリープタイマーの純粋ロジック (GlobalMusicMiniPlayer 用)。
// UI・再生エンジンに依存しないため node プローブで検証できる。
// 終了時刻は localStorage に epoch ms で保存し、リロード後も継続する。

export const SLEEP_TIMER_KEY = "xcord:music:sleep-timer-end";

/** メニューに出す選択肢 (分)。 */
export const SLEEP_TIMER_OPTIONS_MINUTES = [15, 30, 60] as const;

export type SleepTimerStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** 指定分数後の終了時刻 (epoch ms) を求める。 */
export function computeSleepTimerEndMs(minutes: number, nowMs: number): number {
  return nowMs + minutes * 60_000;
}

/** 終了時刻までの残り ms。過ぎていれば 0。 */
export function remainingSleepMs(endMs: number, nowMs: number): number {
  return Math.max(0, endMs - nowMs);
}

/** 終了時刻を過ぎているか。 */
export function isSleepTimerExpired(endMs: number, nowMs: number): boolean {
  return nowMs >= endMs;
}

/** 残り時間を「分:秒」表示にする (例: 14:59、0:05)。 */
export function formatSleepRemaining(remainingMs: number): string {
  const totalSec = Math.max(0, Math.ceil(remainingMs / 1000));
  return `${Math.floor(totalSec / 60)}:${String(totalSec % 60).padStart(2, "0")}`;
}

/** 終了時刻を保存する。 */
export function saveSleepTimerEnd(endMs: number, storage: SleepTimerStorage): void {
  try {
    storage.setItem(SLEEP_TIMER_KEY, String(endMs));
  } catch {
    /* 保存できなくてもタイマー自体は動く */
  }
}

/** 保存された終了時刻を読み、期限切れ・不正値なら破棄して null を返す。 */
export function loadSleepTimerEnd(storage: SleepTimerStorage, nowMs: number): number | null {
  try {
    const raw = storage.getItem(SLEEP_TIMER_KEY);
    if (raw == null) return null;
    const endMs = Number(raw);
    if (!Number.isFinite(endMs) || endMs <= 0) {
      storage.removeItem(SLEEP_TIMER_KEY);
      return null;
    }
    if (isSleepTimerExpired(endMs, nowMs)) {
      storage.removeItem(SLEEP_TIMER_KEY);
      return null;
    }
    return endMs;
  } catch {
    return null;
  }
}

/** 保存された終了時刻を消す。 */
export function clearSleepTimerEnd(storage: SleepTimerStorage): void {
  try {
    storage.removeItem(SLEEP_TIMER_KEY);
  } catch {
    /* 消せなくても動く */
  }
}
