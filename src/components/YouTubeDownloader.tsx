"use client";

import { useState } from "react";
import { Download, Loader2 } from "lucide-react";

type DownloadOption = {
  quality: "360" | "720" | "1080" | "audio";
  label: string;
  hasAudio: boolean;
  sizeBytes: number | null;
  sizeEstimated: boolean;
};

type VideoInfo = {
  videoId: string;
  title: string;
  author: string;
  durationSec: number;
  thumbnailUrl: string;
  options: DownloadOption[];
};

function formatDuration(sec: number): string {
  if (!sec) return "";
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function formatSize(bytes: number | null, estimated: boolean): string {
  if (bytes === null) return "";
  const mb = bytes / (1024 * 1024);
  const text = mb >= 10 ? `${Math.round(mb)}MB` : `${mb.toFixed(1)}MB`;
  return estimated ? `約${text}` : text;
}

export default function YouTubeDownloader() {
  const [url, setUrl] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<VideoInfo | null>(null);

  const fetchInfo = async (e: React.FormEvent) => {
    e.preventDefault();
    const target = url.trim();
    if (!target || loading) return;
    setLoading(true);
    setError(null);
    setInfo(null);
    try {
      const res = await fetch("/api/youtube/info", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: target }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setError(data?.error || "動画情報の取得に失敗しました");
        return;
      }
      setInfo(data as VideoInfo);
    } catch {
      setError("通信に失敗しました。少し待ってからもう一度試してください");
    } finally {
      setLoading(false);
    }
  };

  const startDownload = (quality: DownloadOption["quality"]) => {
    if (!info) return;
    // 大きいファイルのため blob 化せず通常ナビゲーションで落とす
    // (進捗表示はブラウザのダウンロード UI に任せる)。
    window.location.href =
      `/api/youtube/download?videoId=${encodeURIComponent(info.videoId)}` +
      `&quality=${encodeURIComponent(quality)}`;
  };

  return (
    <section className="card">
      <h2 className="mb-3 text-base font-bold">YouTube</h2>
      <form onSubmit={fetchInfo} className="flex gap-2">
        <input
          className="input flex-1"
          type="text"
          inputMode="url"
          placeholder="YouTube の動画 URL"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          aria-label="YouTube の動画 URL"
        />
        <button type="submit" className="btn shrink-0" disabled={loading || !url.trim()}>
          {loading ? <Loader2 size={16} className="animate-spin" /> : "取得"}
        </button>
      </form>

      {error && (
        <p className="mt-3 text-sm" style={{ color: "#f23f42" }} role="alert">
          {error}
        </p>
      )}

      {info && (
        <div className="mt-4">
          <div className="flex gap-3">
            {/* サムネイルは i.ytimg.com の固定 URL。next/image の
                remotePatterns に依存しないよう素の img を使う。 */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={info.thumbnailUrl}
              alt=""
              width={160}
              height={90}
              className="h-[90px] w-[160px] shrink-0 rounded-md object-cover"
              loading="lazy"
            />
            <div className="min-w-0">
              <p className="line-clamp-2 font-semibold">{info.title}</p>
              <p
                className="mt-1 text-sm"
                style={{ color: "var(--text-secondary)" }}
              >
                {[info.author, formatDuration(info.durationSec)]
                  .filter(Boolean)
                  .join(" ・ ")}
              </p>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap gap-2">
            {info.options.map((option) => (
              <button
                key={option.quality}
                type="button"
                className={option.quality === "360" ? "btn" : "btn-ghost"}
                onClick={() => startDownload(option.quality)}
              >
                <Download size={16} className="mr-1.5" />
                {option.label}
                {formatSize(option.sizeBytes, option.sizeEstimated) &&
                  `（${formatSize(option.sizeBytes, option.sizeEstimated)}）`}
              </button>
            ))}
          </div>
          {info.options.some((o) => !o.hasAudio) && (
            <p
              className="mt-2 text-xs"
              style={{ color: "var(--text-secondary)" }}
            >
              「映像のみ」と表示された画質には音声が含まれません。
            </p>
          )}
        </div>
      )}
    </section>
  );
}
