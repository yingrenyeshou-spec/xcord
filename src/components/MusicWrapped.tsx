// 年間まとめ (Wrapped 風)。再生イベントログ (musicPlayLog.ts) を集計して
// トップ曲・アーティスト・総再生時間・月別推移・完走率・時間帯を 1 画面に出す。
// ログは記録開始日より前を復元できないため、その旨を画面に明記する。
// 総再生時間は skip/complete に付いた playedMs の合計のみで、
// 未完了分の推定はしない。
// このコンポーネント自体は /music への配線をしていない (親が置くだけで使える)。
"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChartColumn, Check, Copy, Music2, Play } from "lucide-react";
import { loadPlayEvents, type PlayEvent } from "@/lib/musicPlayLog";
import { getMusicArtist, getMusicSong, type MusicArtistId } from "@/lib/musicLibrary";

export interface MusicWrappedProps {
  /** 集計する年。省略時は今年。 */
  year?: number;
  /** トップ曲の行を押したとき。省略時は行は押せない表示になる。 */
  onPlaySong?: (songId: string) => void;
}

interface RankedSong {
  songId: string;
  title: string;
  artistName: string;
  count: number;
}

interface RankedArtist {
  artistId: MusicArtistId;
  name: string;
  color: string;
  count: number;
}

interface WrappedStats {
  totalPlays: number;
  totalPlayedMs: number;
  completeCount: number;
  skipCount: number;
  topSongs: RankedSong[];
  topArtists: RankedArtist[];
  /** 月別再生回数 (1 月始まり)。表示する月数だけ入る。 */
  monthly: number[];
  /** 4 時間ごとの再生回数 (0-4, 4-8, ..., 20-24)。 */
  byTimeBand: number[];
}

const TIME_BAND_LABELS = ["0–4時", "4–8時", "8–12時", "12–16時", "16–20時", "20–24時"];

function formatDate(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}

/** 総再生時間の表示。1 時間未満は分だけ、1 分未満は秒だけ。 */
function formatPlayedTime(ms: number): string {
  const totalSec = Math.floor(ms / 1000);
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  if (hours > 0) return `${hours}時間${minutes}分`;
  if (minutes > 0) return `${minutes}分`;
  return `${totalSec}秒`;
}

function computeStats(events: PlayEvent[], year: number, monthCount: number): WrappedStats {
  const inYear = events.filter((ev) => new Date(ev.at).getFullYear() === year);
  let totalPlays = 0;
  let totalPlayedMs = 0;
  let completeCount = 0;
  let skipCount = 0;
  const songCounts = new Map<string, number>();
  const artistCounts = new Map<MusicArtistId, number>();
  const monthly = new Array<number>(monthCount).fill(0);
  const byTimeBand = new Array<number>(6).fill(0);

  for (const ev of inYear) {
    if (ev.kind === "complete") completeCount += 1;
    if (ev.kind === "skip") skipCount += 1;
    if (ev.playedMs !== undefined) totalPlayedMs += ev.playedMs;
    if (ev.kind !== "play") continue;
    totalPlays += 1;
    songCounts.set(ev.songId, (songCounts.get(ev.songId) ?? 0) + 1);
    const song = getMusicSong(ev.songId);
    if (song) artistCounts.set(song.artist, (artistCounts.get(song.artist) ?? 0) + 1);
    const d = new Date(ev.at);
    if (d.getMonth() < monthCount) monthly[d.getMonth()] += 1;
    byTimeBand[Math.floor(d.getHours() / 4)] += 1;
  }

  // ライブラリから消えた曲は名前が出せないのでランキングからは外す
  // (総再生回数などの合計には含めたまま)。
  const topSongs: RankedSong[] = [...songCounts.entries()]
    .map(([songId, count]) => {
      const song = getMusicSong(songId);
      if (!song) return null;
      return {
        songId,
        title: song.title,
        artistName: getMusicArtist(song.artist).name,
        count,
      };
    })
    .filter((s): s is RankedSong => s !== null)
    .sort((a, b) => b.count - a.count || a.title.localeCompare(b.title))
    .slice(0, 5);

  const topArtists: RankedArtist[] = [...artistCounts.entries()]
    .map(([artistId, count]) => {
      const artist = getMusicArtist(artistId);
      return { artistId, name: artist.name, color: artist.color, count };
    })
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, 5);

  return {
    totalPlays,
    totalPlayedMs,
    completeCount,
    skipCount,
    topSongs,
    topArtists,
    monthly,
    byTimeBand,
  };
}

export default function MusicWrapped({ year, onPlaySong }: MusicWrappedProps) {
  const targetYear = year ?? new Date().getFullYear();
  const [events, setEvents] = useState<PlayEvent[] | null>(null);
  const [copied, setCopied] = useState(false);
  const [manualCopyText, setManualCopyText] = useState<string | null>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const reload = useCallback(() => setEvents(loadPlayEvents()), []);
  useEffect(() => {
    reload();
    // 曲を聴いて戻ってきたときに集計が古いままにならないよう、
    // ウィンドウが再び前面に来たら読み直す。
    window.addEventListener("focus", reload);
    return () => window.removeEventListener("focus", reload);
  }, [reload]);
  useEffect(
    () => () => {
      if (copyTimer.current) clearTimeout(copyTimer.current);
    },
    [],
  );

  const now = new Date();
  const monthCount =
    targetYear === now.getFullYear() ? now.getMonth() + 1 : targetYear < now.getFullYear() ? 12 : 0;

  const stats = useMemo(
    () => (events ? computeStats(events, targetYear, Math.max(monthCount, 1)) : null),
    [events, targetYear, monthCount],
  );
  const firstEventAt = useMemo(() => {
    if (!events || events.length === 0) return null;
    return events.reduce((min, ev) => Math.min(min, ev.at), events[0].at);
  }, [events]);

  const peakBand = stats ? stats.byTimeBand.indexOf(Math.max(...stats.byTimeBand)) : 0;
  const completionRate =
    stats && stats.totalPlays > 0
      ? Math.round((stats.completeCount / stats.totalPlays) * 100)
      : null;

  const buildShareText = useCallback((): string => {
    if (!stats) return "";
    const lines = [
      `${targetYear}年のまとめ`,
      `総再生 ${stats.totalPlays}回 / ${formatPlayedTime(stats.totalPlayedMs)}`,
    ];
    stats.topSongs.forEach((song, i) => {
      lines.push(`${i + 1}位 ${song.title}（${song.artistName}） ${song.count}回`);
    });
    if (stats.topArtists.length > 0) {
      lines.push(`よく聴いたアーティスト ${stats.topArtists[0].name}`);
    }
    lines.push(`いちばん聴く時間帯 ${TIME_BAND_LABELS[peakBand]}`);
    if (firstEventAt !== null) {
      lines.push(`集計は記録開始（${formatDate(firstEventAt)}）以降`);
    }
    return lines.join("\n");
  }, [stats, targetYear, peakBand, firstEventAt]);

  const copyShareText = useCallback(async () => {
    const text = buildShareText();
    if (!text) return;
    const done = () => {
      setCopied(true);
      setManualCopyText(null);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(false), 2000);
    };
    try {
      await navigator.clipboard.writeText(text);
      done();
      return;
    } catch {
      /* clipboard API が使えない環境は下のフォールバックへ */
    }
    // フォールバック: 一時 textarea + execCommand。
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      if (ok) {
        done();
        return;
      }
    } catch {
      /* 手動コピー表示へ */
    }
    setManualCopyText(text);
  }, [buildShareText]);

  const hasData = stats !== null && stats.totalPlays > 0;
  const maxMonthly = stats ? Math.max(1, ...stats.monthly) : 1;
  const maxBand = stats ? Math.max(1, ...stats.byTimeBand) : 1;
  const maxArtist = stats && stats.topArtists.length > 0 ? stats.topArtists[0].count : 1;

  return (
    <section
      aria-label={`${targetYear}年のまとめ`}
      className="rounded-[var(--radius-lg)] border border-[var(--panel-border)] bg-[var(--bg-secondary)] p-4 text-[var(--text-primary)]"
    >
      <div className="flex items-center gap-2">
        <span className="shrink-0 text-[var(--accent)]">
          <ChartColumn size={18} />
        </span>
        <h3 className="flex-1 text-[length:var(--font-size-lg)] font-bold">
          {targetYear}年のまとめ
        </h3>
        {hasData && (
          <button
            type="button"
            onClick={() => void copyShareText()}
            className="inline-flex h-9 items-center gap-1.5 rounded-[var(--radius-md)] border border-[var(--panel-border)] px-3 text-[length:var(--font-size-sm)] font-semibold transition-colors hover:bg-[var(--bg-tertiary)]"
          >
            {copied ? <Check size={14} /> : <Copy size={14} />}
            {copied ? "コピーしました" : "シェア用にコピー"}
          </button>
        )}
      </div>

      {events === null ? (
        <p className="py-6 text-center text-[length:var(--font-size-sm)] text-[var(--text-muted)]">
          読み込み中…
        </p>
      ) : !hasData ? (
        <div className="flex flex-col items-center gap-2 py-8 text-[var(--text-muted)]">
          <Music2 size={28} />
          <p className="text-[length:var(--font-size-sm)]">
            {events.length === 0
              ? "まだ再生記録がありません"
              : `${targetYear}年の再生記録はまだありません`}
          </p>
        </div>
      ) : (
        <>
          {firstEventAt !== null && (
            <p className="mt-1 text-[length:var(--font-size-xs)] text-[var(--text-muted)]">
              集計は記録開始（{formatDate(firstEventAt)}）以降
            </p>
          )}

          <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
            <div>
              <dt className="text-[length:var(--font-size-xs)] text-[var(--text-muted)]">
                総再生回数
              </dt>
              <dd className="text-[length:var(--font-size-2xl)] font-bold leading-tight">
                {stats.totalPlays}
                <span className="ml-0.5 text-[length:var(--font-size-sm)] font-semibold">回</span>
              </dd>
            </div>
            <div>
              <dt className="text-[length:var(--font-size-xs)] text-[var(--text-muted)]">
                総再生時間
              </dt>
              <dd className="text-[length:var(--font-size-2xl)] font-bold leading-tight">
                {formatPlayedTime(stats.totalPlayedMs)}
              </dd>
            </div>
            <div>
              <dt className="text-[length:var(--font-size-xs)] text-[var(--text-muted)]">完走率</dt>
              <dd className="text-[length:var(--font-size-2xl)] font-bold leading-tight">
                {completionRate === null ? "—" : `${completionRate}%`}
              </dd>
            </div>
            <div>
              <dt className="text-[length:var(--font-size-xs)] text-[var(--text-muted)]">
                スキップ
              </dt>
              <dd className="text-[length:var(--font-size-2xl)] font-bold leading-tight">
                {stats.skipCount}
                <span className="ml-0.5 text-[length:var(--font-size-sm)] font-semibold">回</span>
              </dd>
            </div>
          </dl>

          <div className="mt-5 grid gap-x-6 gap-y-5 border-t border-[var(--panel-border)] pt-4 md:grid-cols-2">
            <div>
              <h4 className="text-[length:var(--font-size-sm)] font-bold">よく聴いた曲</h4>
              <ol className="mt-2">
                {stats.topSongs.map((song, i) => {
                  const row = (
                    <>
                      <span className="w-5 shrink-0 text-right text-[length:var(--font-size-sm)] font-bold text-[var(--text-muted)]">
                        {i + 1}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[length:var(--font-size-base)] font-semibold">
                          {song.title}
                        </span>
                        <span className="block truncate text-[length:var(--font-size-xs)] text-[var(--text-muted)]">
                          {song.artistName}
                        </span>
                      </span>
                      <span className="shrink-0 text-[length:var(--font-size-sm)] text-[var(--text-secondary)]">
                        {song.count}回
                      </span>
                      {onPlaySong && (
                        <Play size={14} className="shrink-0 text-[var(--text-muted)]" />
                      )}
                    </>
                  );
                  return (
                    <li key={song.songId}>
                      {onPlaySong ? (
                        <button
                          type="button"
                          onClick={() => onPlaySong(song.songId)}
                          className="flex w-full items-center gap-2 rounded-[var(--radius-md)] px-2 py-1.5 text-left transition-colors hover:bg-[var(--bg-tertiary)]"
                        >
                          {row}
                        </button>
                      ) : (
                        <div className="flex items-center gap-2 px-2 py-1.5">{row}</div>
                      )}
                    </li>
                  );
                })}
              </ol>
            </div>

            <div>
              <h4 className="text-[length:var(--font-size-sm)] font-bold">
                よく聴いたアーティスト
              </h4>
              <ol className="mt-2 space-y-2">
                {stats.topArtists.map((artist) => (
                  <li key={artist.artistId} className="px-2">
                    <div className="flex items-center gap-2">
                      <span
                        aria-hidden
                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ background: artist.color }}
                      />
                      <span className="min-w-0 flex-1 truncate text-[length:var(--font-size-base)] font-semibold">
                        {artist.name}
                      </span>
                      <span className="shrink-0 text-[length:var(--font-size-sm)] text-[var(--text-secondary)]">
                        {artist.count}回
                      </span>
                    </div>
                    <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-[var(--bg-tertiary)]">
                      <div
                        className="h-full rounded-full bg-[var(--accent)]"
                        style={{ width: `${Math.max(4, (artist.count / maxArtist) * 100)}%` }}
                      />
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          </div>

          <div className="mt-5 border-t border-[var(--panel-border)] pt-4">
            <h4 className="text-[length:var(--font-size-sm)] font-bold">月別</h4>
            <div className="mt-3 flex h-28 items-stretch gap-1">
              {stats.monthly.map((count, i) => (
                <div key={i} className="flex min-w-0 flex-1 flex-col items-center justify-end">
                  <span className="text-[11px] leading-tight text-[var(--text-muted)]">
                    {count > 0 ? count : ""}
                  </span>
                  <div
                    className={`mt-1 w-full max-w-8 rounded-t-[var(--radius-sm)] ${
                      count > 0 ? "bg-[var(--accent)]" : "bg-[var(--bg-tertiary)]"
                    }`}
                    style={{
                      height: count > 0 ? `${Math.max(6, (count / maxMonthly) * 72)}px` : "3px",
                    }}
                  />
                  <span
                    className={`mt-1 text-[11px] leading-tight ${
                      targetYear === now.getFullYear() && i === now.getMonth()
                        ? "font-bold text-[var(--text-primary)]"
                        : "text-[var(--text-muted)]"
                    }`}
                  >
                    {i + 1}月
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="mt-5 border-t border-[var(--panel-border)] pt-4">
            <h4 className="text-[length:var(--font-size-sm)] font-bold">
              よく聴く時間帯
              <span className="ml-2 font-semibold text-[var(--text-secondary)]">
                いちばんは {TIME_BAND_LABELS[peakBand]}
              </span>
            </h4>
            <ul className="mt-3 space-y-1.5">
              {stats.byTimeBand.map((count, i) => (
                <li key={i} className="flex items-center gap-2">
                  <span
                    className={`w-14 shrink-0 text-right text-[length:var(--font-size-xs)] ${
                      i === peakBand && count > 0
                        ? "font-bold text-[var(--text-primary)]"
                        : "text-[var(--text-muted)]"
                    }`}
                  >
                    {TIME_BAND_LABELS[i]}
                  </span>
                  <span className="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-[var(--bg-tertiary)]">
                    <span
                      className="block h-full rounded-full bg-[var(--accent)]"
                      style={{
                        width: count > 0 ? `${Math.max(3, (count / maxBand) * 100)}%` : "0%",
                        opacity: i === peakBand ? 1 : 0.55,
                      }}
                    />
                  </span>
                  <span className="w-10 shrink-0 text-[length:var(--font-size-xs)] text-[var(--text-secondary)]">
                    {count}回
                  </span>
                </li>
              ))}
            </ul>
          </div>

          {manualCopyText !== null && (
            <textarea
              readOnly
              value={manualCopyText}
              rows={manualCopyText.split("\n").length}
              onFocus={(e) => e.currentTarget.select()}
              className="mt-4 w-full rounded-[var(--radius-md)] bg-[var(--bg-tertiary)] p-3 text-[length:var(--font-size-sm)] text-[var(--text-primary)] outline-none focus:outline focus:outline-2 focus:outline-[var(--accent)]"
            />
          )}
        </>
      )}
    </section>
  );
}
