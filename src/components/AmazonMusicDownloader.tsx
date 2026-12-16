"use client";
// 曲検索 (iTunes) → ダウンロード (2026-12-17 代替経路)。試聴は30秒プレビュー。
// 1 日上限はサーバー側で判定し、ここでは残り曲数の表示と結果の反映だけ行う。
// ダウンロード成功時は "music-downloads-changed" を飛ばして
// DownloadedTracks の一覧を更新させる。
import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Download, Loader2, Music2, Pause, Play, Search } from "lucide-react";

export type MusicQuota = { limit: number; used: number; remaining: number; isVerified: boolean };

type SearchResult = {
  asin: string;
  title: string;
  artist: string;
  album: string | null;
  durationSec: number | null;
  coverUrl: string | null;
  previewUrl: string | null;
  owned: boolean;
};

function formatDuration(sec: number | null): string {
  if (!sec) return "";
  return `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;
}

export default function AmazonMusicDownloader() {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [downloading, setDownloading] = useState<string | null>(null);
  const [quota, setQuota] = useState<MusicQuota | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState<string | null>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);

  const togglePreview = useCallback((track: SearchResult) => {
    if (!track.previewUrl) return;
    if (previewing === track.asin) {
      previewAudioRef.current?.pause();
      setPreviewing(null);
      return;
    }
    previewAudioRef.current?.pause();
    const audio = new Audio(track.previewUrl);
    previewAudioRef.current = audio;
    audio.onended = () => setPreviewing(null);
    void audio.play().catch(() => setPreviewing(null));
    setPreviewing(track.asin);
  }, [previewing]);

  useEffect(() => () => previewAudioRef.current?.pause(), []);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/music-download/quota")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data) setQuota(data);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const search = useCallback(async () => {
    const q = query.trim();
    if (!q || searching) return;
    setSearching(true);
    setError(null);
    try {
      const res = await fetch(`/api/music-download/search?q=${encodeURIComponent(q)}`);
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setResults(null);
        setError(data?.error || "現在、曲を取得できません。しばらくしてから再度お試しください");
        return;
      }
      setResults(Array.isArray(data?.results) ? data.results : []);
    } catch {
      setResults(null);
      setError("現在、曲を取得できません。しばらくしてから再度お試しください");
    } finally {
      setSearching(false);
    }
  }, [query, searching]);

  const download = useCallback(
    async (track: SearchResult) => {
      if (downloading || track.owned) return;
      setDownloading(track.asin);
      setError(null);
      try {
        const res = await fetch("/api/music-download", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ asin: track.asin }),
        });
        const data = await res.json().catch(() => null);
        if (data?.quota) setQuota(data.quota);
        if (!res.ok) {
          setError(data?.error || "曲の取得に失敗しました。しばらくしてから再度お試しください");
          return;
        }
        setResults((prev) =>
          prev ? prev.map((r) => (r.asin === track.asin ? { ...r, owned: true } : r)) : prev
        );
        window.dispatchEvent(new CustomEvent("music-downloads-changed"));
      } catch {
        setError("曲の取得に失敗しました。しばらくしてから再度お試しください");
      } finally {
        setDownloading(null);
      }
    },
    [downloading]
  );

  const remaining = quota?.remaining ?? null;

  return (
    <div className="card p-4">
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <h2 className="text-base font-bold flex items-center gap-1.5">
          <Download size={17} /> 曲をダウンロード
        </h2>
        {remaining !== null && (
          <span className="text-xs font-bold text-[var(--accent)] bg-[var(--accent)]/15 px-2 py-0.5 rounded-full">
            今日あと{remaining}曲
          </span>
        )}
      </div>
      <div className="flex gap-2">
        <div className="relative flex-1 min-w-0">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void search();
            }}
            placeholder="曲名・アーティストで検索"
            aria-label="曲名・アーティストで検索"
            className="input pl-9 w-full"
          />
        </div>
        <button onClick={() => void search()} disabled={searching || !query.trim()} className="btn shrink-0 disabled:opacity-40">
          {searching ? <Loader2 size={16} className="animate-spin" /> : "検索"}
        </button>
      </div>
      {error && <p className="text-sm font-bold text-red-500 mt-3">{error}</p>}
      {results !== null && results.length === 0 && !error && (
        <p className="text-sm text-muted mt-3">見つかりませんでした</p>
      )}
      {results !== null && results.length > 0 && (
        <div className="mt-2 divide-y divide-[var(--panel-border)]">
          {results.map((track) => (
            <div key={track.asin} className="flex items-center gap-3 py-2 min-w-0">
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
                <div className="text-sm font-bold truncate">{track.title}</div>
                <div className="text-xs text-muted truncate">
                  {track.artist}
                  {track.album ? ` ・ ${track.album}` : ""}
                </div>
              </div>
              <span className="text-xs text-muted tabular-nums shrink-0">{formatDuration(track.durationSec)}</span>
              {track.previewUrl && (
                <button
                  onClick={() => togglePreview(track)}
                  className="btn !px-2 !py-1 shrink-0"
                  aria-label={previewing === track.asin ? "試聴を止める" : "試聴する"}
                  title="試聴"
                >
                  {previewing === track.asin ? <Pause size={15} /> : <Play size={15} />}
                </button>
              )}
              {track.owned ? (
                <span className="btn !px-2.5 !py-1 shrink-0 opacity-60 cursor-default" aria-label="追加済み">
                  <Check size={15} /> 追加済み
                </span>
              ) : (
                <button
                  onClick={() => void download(track)}
                  disabled={downloading !== null || remaining === 0}
                  className="btn btn-accent !px-2.5 !py-1 shrink-0 disabled:opacity-40"
                  title={remaining === 0 ? "今日のダウンロード上限に達しています" : "ダウンロード"}
                >
                  {downloading === track.asin ? (
                    <Loader2 size={15} className="animate-spin" />
                  ) : (
                    <Download size={15} />
                  )}
                  {downloading === track.asin ? "取得中" : "ダウンロード"}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
