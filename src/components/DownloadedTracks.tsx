"use client";
// ダウンロード済みの曲の一覧と再生 (2026-12-16)。
// 再生はこのコンポーネント内の HTMLAudioElement で行い、曲が終わったら
// 次の曲へ自動で送る。グローバルプレイヤーと二重に鳴らないよう、
// 再生開始時にそちらを止める。
import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Music2, Pause, Play, SkipForward, Trash2 } from "lucide-react";
import { pauseIllitBgm } from "@/lib/illitBgm";

export type DownloadedTrack = {
  id: string;
  asin: string;
  title: string;
  artist: string;
  album: string | null;
  durationSec: number | null;
  coverUrl: string | null;
  audioUrl: string;
  createdAt: string;
};

function formatDuration(sec: number | null | undefined): string {
  if (!sec || !Number.isFinite(sec)) return "";
  return `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;
}

export default function DownloadedTracks() {
  const [tracks, setTracks] = useState<DownloadedTrack[] | null>(null);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [positionSec, setPositionSec] = useState(0);
  const [durationSec, setDurationSec] = useState(0);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const tracksRef = useRef<DownloadedTrack[]>([]);
  tracksRef.current = tracks ?? [];

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/music-download/tracks");
      const data = await res.json().catch(() => null);
      setTracks(res.ok && Array.isArray(data?.tracks) ? data.tracks : []);
    } catch {
      setTracks([]);
    }
  }, []);

  useEffect(() => {
    void load();
    const onChanged = () => void load();
    window.addEventListener("music-downloads-changed", onChanged);
    return () => window.removeEventListener("music-downloads-changed", onChanged);
  }, [load]);

  // ページを離れたら止める (要素ごと消えるので念のため)。
  useEffect(() => {
    const audio = audioRef.current;
    return () => audio?.pause();
  }, []);

  const playTrack = useCallback((track: DownloadedTrack) => {
    const audio = audioRef.current;
    if (!audio) return;
    pauseIllitBgm();
    if (audio.src !== track.audioUrl) {
      audio.src = track.audioUrl;
      setPositionSec(0);
      setDurationSec(track.durationSec ?? 0);
    }
    setCurrentId(track.id);
    void audio.play().catch(() => setPlaying(false));
  }, []);

  const toggle = useCallback(
    (track: DownloadedTrack) => {
      const audio = audioRef.current;
      if (!audio) return;
      if (currentId === track.id && playing) {
        audio.pause();
        return;
      }
      playTrack(track);
    },
    [currentId, playing, playTrack]
  );

  const playNext = useCallback(() => {
    const list = tracksRef.current;
    const idx = list.findIndex((t) => t.id === currentId);
    const next = idx >= 0 ? list[idx + 1] : undefined;
    if (next) playTrack(next);
    else {
      setPlaying(false);
      setCurrentId(null);
    }
  }, [currentId, playTrack]);

  const remove = useCallback(
    async (track: DownloadedTrack) => {
      if (deletingId) return;
      if (!window.confirm(`「${track.title}」を削除しますか？`)) return;
      setDeletingId(track.id);
      try {
        const res = await fetch(`/api/music-download/tracks/${track.id}`, { method: "DELETE" });
        if (!res.ok) return;
        if (currentId === track.id) {
          audioRef.current?.pause();
          setPlaying(false);
          setCurrentId(null);
        }
        setTracks((prev) => (prev ? prev.filter((t) => t.id !== track.id) : prev));
      } catch {
        // 失敗時は一覧をそのまま残す。
      } finally {
        setDeletingId(null);
      }
    },
    [currentId, deletingId]
  );

  const current = tracks?.find((t) => t.id === currentId) ?? null;

  return (
    <div className="card p-4">
      <div className="flex items-center gap-2 mb-2">
        <h2 className="text-base font-bold flex items-center gap-1.5">
          <Music2 size={17} /> ダウンロードした曲
        </h2>
        {tracks !== null && tracks.length > 0 && (
          <span className="text-xs text-muted">{tracks.length} 曲</span>
        )}
        {current && (
          <button onClick={playNext} className="btn !px-2 !py-1 ml-auto" title="次の曲" aria-label="次の曲">
            <SkipForward size={15} />
          </button>
        )}
      </div>

      <audio
        ref={audioRef}
        preload="none"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={playNext}
        onTimeUpdate={(e) => setPositionSec(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => {
          if (Number.isFinite(e.currentTarget.duration)) setDurationSec(e.currentTarget.duration);
        }}
      />

      {tracks === null ? (
        <div className="flex items-center gap-2 text-sm text-muted py-3">
          <Loader2 size={16} className="animate-spin" /> 読み込み中
        </div>
      ) : tracks.length === 0 ? (
        <p className="text-sm text-muted py-2">ダウンロードした曲はまだありません</p>
      ) : (
        <div className="divide-y divide-[var(--panel-border)]">
          {tracks.map((track) => {
            const isCurrent = track.id === currentId;
            return (
              <div key={track.id} className="py-2 min-w-0">
                <div className="flex items-center gap-3 min-w-0">
                  <button
                    onClick={() => toggle(track)}
                    className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${
                      isCurrent ? "bg-[var(--accent)] text-white" : "bg-tertiary hover:brightness-110"
                    }`}
                    title={isCurrent && playing ? "一時停止" : "再生"}
                    aria-label={isCurrent && playing ? "一時停止" : `${track.title} を再生`}
                  >
                    {isCurrent && playing ? <Pause size={16} /> : <Play size={16} className="ml-0.5" />}
                  </button>
                  {track.coverUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={track.coverUrl}
                      alt=""
                      className="w-10 h-10 rounded-md object-cover shrink-0"
                      loading="lazy"
                      referrerPolicy="no-referrer"
                    />
                  ) : (
                    <div className="w-10 h-10 rounded-md bg-tertiary flex items-center justify-center shrink-0">
                      <Music2 size={18} className="text-muted" />
                    </div>
                  )}
                  <div className="flex-1 min-w-0">
                    <div className={`text-sm font-bold truncate ${isCurrent ? "text-[var(--accent)]" : ""}`}>
                      {track.title}
                    </div>
                    <div className="text-xs text-muted truncate">
                      {track.artist}
                      {track.album ? ` ・ ${track.album}` : ""}
                    </div>
                  </div>
                  <span className="text-xs text-muted tabular-nums shrink-0">
                    {isCurrent && durationSec > 0
                      ? `${formatDuration(positionSec)} / ${formatDuration(durationSec)}`
                      : formatDuration(track.durationSec)}
                  </span>
                  <button
                    onClick={() => void remove(track)}
                    disabled={deletingId !== null}
                    className="shrink-0 text-muted hover:text-red-500 disabled:opacity-40"
                    title="削除"
                    aria-label={`${track.title} を削除`}
                  >
                    {deletingId === track.id ? (
                      <Loader2 size={16} className="animate-spin" />
                    ) : (
                      <Trash2 size={16} />
                    )}
                  </button>
                </div>
                {isCurrent && durationSec > 0 && (
                  <div
                    className="h-1.5 bg-tertiary rounded-full overflow-hidden cursor-pointer mt-2 ml-12"
                    role="slider"
                    aria-label="再生位置"
                    aria-valuenow={Math.round((positionSec / durationSec) * 100)}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    onClick={(e) => {
                      const audio = audioRef.current;
                      if (!audio) return;
                      const rect = e.currentTarget.getBoundingClientRect();
                      const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
                      audio.currentTime = ratio * durationSec;
                      setPositionSec(audio.currentTime);
                    }}
                  >
                    <div
                      className="h-full bg-[var(--accent)] rounded-full"
                      style={{ width: `${Math.min(100, (positionSec / durationSec) * 100)}%` }}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
