// /music の再生イベントログ (M-4 年間まとめの前提)。
// append-only のイベント列を localStorage に持つ。既存の count 形式
// (musicDiscovery.ts の PlayHistory) とは別構造で、過去分は復元できない
// ため集計はこのログの記録開始日からしかできない。
// 将来の DB 同期を見据え、各イベントは { v, songId, at, kind } の安定形。
// kind: "play" = 再生開始、"skip" = 15 秒以内に次へ (スキップ)、
// "complete" = 最後まで再生。
// このファイルはログ班が実装する。型と公開関数のシグネチャは
// おすすめ班との取り決めのため、勝手に変えないこと。

export const MUSIC_PLAY_LOG_KEY = "xcord:music:play-events";
/** イベントの最大保持件数 (古いものから捨てる)。 */
export const MUSIC_PLAY_LOG_MAX_EVENTS = 5000;

export type PlayEventKind = "play" | "skip" | "complete";

export interface PlayEvent {
  v: 1;
  songId: string;
  /** イベント時刻 (ms)。 */
  at: number;
  kind: PlayEventKind;
  /** その曲の再生開始からの経過 ms (skip/complete のみ)。 */
  playedMs?: number;
}

export interface SkipCount {
  count: number;
  lastSkippedAt: number;
}

export interface PlayLogStats {
  totalEvents: number;
  /** 最初のイベント時刻 (記録開始日)。まだ無ければ null。 */
  firstEventAt: number | null;
  /** 日別再生数 (YYYY-MM-DD → 件数)。直近 30 日分。 */
  playsByDay: Record<string, number>;
  /** 直近 30 日の再生回数上位 (最大 10 件)。 */
  topSongs30d: { songId: string; count: number }[];
}

/** recordMusicPlay (musicDiscovery.ts) と同じ 30 秒ガード。 */
const PLAY_EVENT_DEDUPE_MS = 30_000;
/** 統計の対象期間。 */
const STATS_WINDOW_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

function isBrowser(): boolean {
  return typeof window !== "undefined" && typeof localStorage !== "undefined";
}

function isValidPlayEvent(e: unknown): e is PlayEvent {
  if (!e || typeof e !== "object") return false;
  const o = e as Record<string, unknown>;
  return (
    o.v === 1 &&
    typeof o.songId === "string" &&
    o.songId.length > 0 &&
    typeof o.at === "number" &&
    Number.isFinite(o.at) &&
    (o.kind === "play" || o.kind === "skip" || o.kind === "complete") &&
    (o.playedMs === undefined ||
      (typeof o.playedMs === "number" && Number.isFinite(o.playedMs) && o.playedMs >= 0))
  );
}

function readEvents(): PlayEvent[] {
  try {
    if (!isBrowser()) return [];
    const raw = localStorage.getItem(MUSIC_PLAY_LOG_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    // 壊れた要素は落とす (壊れた JSON 全体は [] 扱い)。
    return parsed.filter(isValidPlayEvent);
  } catch {
    return [];
  }
}

function writeEvents(events: PlayEvent[]): void {
  try {
    if (!isBrowser()) return;
    localStorage.setItem(MUSIC_PLAY_LOG_KEY, JSON.stringify(events));
  } catch {
    /* 保存できなくても表示は続ける */
  }
}

function appendEvent(ev: PlayEvent): void {
  if (!isBrowser()) return;
  const events = readEvents();
  events.push(ev);
  // 最大件数で古いものから捨てる。
  const trimmed =
    events.length > MUSIC_PLAY_LOG_MAX_EVENTS
      ? events.slice(events.length - MUSIC_PLAY_LOG_MAX_EVENTS)
      : events;
  writeEvents(trimmed);
}

function dayKey(at: number): string {
  const d = new Date(at);
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

/** 同じ曲の 30 秒以内の重複記録はここで弾く (recordMusicPlay と同じ流儀)。
 * 呼び出し側も曲が変わったときだけ呼ぶこと。 */
const lastPlayRecordedAt = new Map<string, number>();
/** 再生開始を記録する。呼び出し側は曲が変わったときだけ呼ぶこと。 */
export function recordPlayEvent(songId: string): void {
  if (!songId) return;
  const now = Date.now();
  const prevAt = lastPlayRecordedAt.get(songId);
  if (prevAt !== undefined && now - prevAt < PLAY_EVENT_DEDUPE_MS) return;
  lastPlayRecordedAt.set(songId, now);
  appendEvent({ v: 1, songId, at: now, kind: "play" });
}

/** 15 秒以内に「次へ」を押したスキップを記録する。 */
export function recordSkipEvent(songId: string, playedMs: number): void {
  if (!songId) return;
  appendEvent({
    v: 1,
    songId,
    at: Date.now(),
    kind: "skip",
    playedMs: Math.max(0, Math.round(playedMs)),
  });
}

/** 最後まで再生したことを記録する。 */
export function recordCompleteEvent(songId: string, playedMs: number): void {
  if (!songId) return;
  appendEvent({
    v: 1,
    songId,
    at: Date.now(),
    kind: "complete",
    playedMs: Math.max(0, Math.round(playedMs)),
  });
}

/** 全イベントを古い順に読む。壊れていれば []。 */
export function loadPlayEvents(): PlayEvent[] {
  return readEvents();
}

/** 曲ごとのスキップ回数 (おすすめ班が減点に使う)。 */
export function loadSkipCounts(): Record<string, SkipCount> {
  const out: Record<string, SkipCount> = {};
  for (const ev of readEvents()) {
    if (ev.kind !== "skip") continue;
    const prev = out[ev.songId];
    out[ev.songId] = {
      count: (prev?.count ?? 0) + 1,
      lastSkippedAt: Math.max(prev?.lastSkippedAt ?? 0, ev.at),
    };
  }
  return out;
}

/** 集計サマリ (年間まとめの土台)。 */
export function getPlayLogStats(): PlayLogStats {
  const events = readEvents();
  const now = Date.now();
  const windowStart = now - STATS_WINDOW_DAYS * DAY_MS;
  let firstEventAt: number | null = null;
  for (const ev of events) {
    if (firstEventAt === null || ev.at < firstEventAt) firstEventAt = ev.at;
  }
  // 直近 30 日分を 0 件の日も含めて用意する (グラフ側で穴埋め不要)。
  const playsByDay: Record<string, number> = {};
  for (let i = STATS_WINDOW_DAYS - 1; i >= 0; i--) {
    playsByDay[dayKey(now - i * DAY_MS)] = 0;
  }
  const counts30d = new Map<string, number>();
  for (const ev of events) {
    if (ev.kind !== "play" || ev.at < windowStart) continue;
    const key = dayKey(ev.at);
    if (key in playsByDay) playsByDay[key] += 1;
    counts30d.set(ev.songId, (counts30d.get(ev.songId) ?? 0) + 1);
  }
  const topSongs30d = [...counts30d.entries()]
    .map(([songId, count]) => ({ songId, count }))
    .sort((a, b) => b.count - a.count || a.songId.localeCompare(b.songId))
    .slice(0, 10);
  return { totalEvents: events.length, firstEventAt, playsByDay, topSongs30d };
}

/** ログを全削除する (設定画面の「履歴を消す」用)。 */
export function clearPlayLog(): void {
  try {
    if (!isBrowser()) return;
    localStorage.removeItem(MUSIC_PLAY_LOG_KEY);
  } catch {
    /* 消せなくても表示は続ける */
  }
}
