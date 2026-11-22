// 再生キュー (P1-2)。
// エンジン (illitBgm.ts) は停止するとキューを消すため、最後のキューを
// localStorage にスナップショットとして残し、停止後も一覧を表示・
// 再生できるようにする (再設計書 §3.5)。
// このファイルは illitBgm.ts を import しない (循環参照を避けるため)。
// ライブのキューはエンジンの getIllitPlaybackOrder() から読む。
export const MUSIC_QUEUE_SNAPSHOT_KEY = "xcord:music:queue-snapshot";

/** キューのスナップショット (再生順の id 列 + 現在位置)。 */
export interface MusicQueueSnapshot {
  /** 再生順の曲 id 列 (シャッフル時はシャッフル後の順番)。 */
  orderIds: string[];
  /** 現在の曲の位置 (0 起点)。 */
  currentPos: number;
  /** 保存時刻 (ms)。 */
  savedAt: number;
}

export function saveMusicQueueSnapshot(orderIds: string[], currentPos: number): void {
  try {
    if (typeof window === "undefined" || typeof localStorage === "undefined") return;
    if (orderIds.length === 0) {
      localStorage.removeItem(MUSIC_QUEUE_SNAPSHOT_KEY);
      return;
    }
    const snap: MusicQueueSnapshot = {
      orderIds: [...orderIds],
      currentPos: Math.min(Math.max(0, currentPos), orderIds.length - 1),
      savedAt: Date.now(),
    };
    localStorage.setItem(MUSIC_QUEUE_SNAPSHOT_KEY, JSON.stringify(snap));
  } catch {
    /* 保存できなくても表示は続ける */
  }
}

export function loadMusicQueueSnapshot(): MusicQueueSnapshot | null {
  try {
    if (typeof window === "undefined" || typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(MUSIC_QUEUE_SNAPSHOT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as MusicQueueSnapshot;
    if (!parsed || !Array.isArray(parsed.orderIds) || parsed.orderIds.length === 0) return null;
    return {
      orderIds: parsed.orderIds.filter((id) => typeof id === "string"),
      currentPos: Math.min(Math.max(0, parsed.currentPos ?? 0), parsed.orderIds.length - 1),
      savedAt: typeof parsed.savedAt === "number" ? parsed.savedAt : 0,
    };
  } catch {
    return null;
  }
}

export function clearMusicQueueSnapshot(): void {
  try {
    if (typeof window !== "undefined" && typeof localStorage !== "undefined") {
      localStorage.removeItem(MUSIC_QUEUE_SNAPSHOT_KEY);
    }
  } catch {
    /* 消せなくても動く */
  }
}
