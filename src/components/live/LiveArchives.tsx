"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ArrowLeft, Film, RefreshCw, Radio } from "lucide-react";

type Archive = {
  id: string;
  title: string;
  description: string | null;
  category: string;
  thumbnailUrl: string | null;
  tags: string[];
  createdAt: string;
  startedAt: string | null;
  endedAt: string | null;
  archiveStatus: string;
  archiveError: string | null;
  archiveReadyAt: string | null;
  archiveFileSizeBytes: string | null;
};

function formatBytes(value: string | null): string {
  if (!value) return "";
  const bytes = Number(value);
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let current = bytes;
  let index = 0;
  while (current >= 1024 && index < units.length - 1) {
    current /= 1024;
    index += 1;
  }
  return `${current.toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

function formatDate(value: string | null): string {
  if (!value) return "日時不明";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "日時不明" : date.toLocaleString("ja-JP");
}

export default function LiveArchives() {
  const [archives, setArchives] = useState<Archive[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async (manual = false) => {
    if (manual) setRefreshing(true);
    try {
      const response = await fetch("/api/live/archives", { cache: "no-store" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "アーカイブを取得できませんでした");
      setArchives(Array.isArray(data.archives) ? data.archives : []);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "通信に失敗しました");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!archives.some((archive) => archive.archiveStatus === "processing" || archive.archiveStatus === "starting" || archive.archiveStatus === "waiting")) return;
    const timer = window.setInterval(() => void load(), 10_000);
    return () => window.clearInterval(timer);
  }, [archives, load]);

  return (
    <main className="mx-auto w-full max-w-5xl px-4 py-6 sm:py-8">
      <header className="mb-6 flex flex-wrap items-center gap-3">
        <Link href="/live" className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-app bg-secondary px-3 py-2 text-sm font-bold text-primary hover:border-rose-500">
          <ArrowLeft size={16} />ライブへ戻る
        </Link>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <Film size={22} className="text-rose-500" />
            <h1 className="text-2xl font-black text-primary">自分の配信アーカイブ</h1>
          </div>
          <p className="mt-1 text-sm text-muted">配信終了後に保存された動画を再生できます。</p>
        </div>
        <button type="button" onClick={() => void load(true)} disabled={refreshing}
          className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-app bg-secondary px-3 py-2 text-sm font-bold text-primary disabled:opacity-50">
          <RefreshCw size={15} className={refreshing ? "animate-spin" : ""} />更新
        </button>
      </header>

      {error && <p role="alert" className="mb-5 rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-sm font-bold text-rose-500">{error}</p>}

      {loading ? (
        <div className="rounded-2xl border border-app bg-secondary p-10 text-center text-sm font-bold text-muted">アーカイブを読み込み中…</div>
      ) : archives.length === 0 ? (
        <section className="rounded-2xl border border-app bg-secondary px-5 py-14 text-center">
          <Radio size={36} className="mx-auto mb-3 text-rose-500" />
          <h2 className="font-extrabold text-primary">まだアーカイブがありません</h2>
          <p className="mt-2 text-sm text-muted">次のライブ配信から、録画が自動で保存されます。</p>
          <Link href="/live" className="mt-5 inline-flex min-h-11 items-center rounded-xl bg-rose-600 px-4 py-2 text-sm font-extrabold text-white hover:bg-rose-500">ライブ配信を見る</Link>
        </section>
      ) : (
        <div className="grid gap-5 md:grid-cols-2">
          {archives.map((archive) => (
            <article key={archive.id} className="overflow-hidden rounded-2xl border border-app bg-secondary shadow-sm">
              {archive.archiveStatus === "ready" ? (
                <video
                  controls
                  preload="metadata"
                  playsInline
                  poster={archive.thumbnailUrl || undefined}
                  src={`/api/live/rooms/${encodeURIComponent(archive.id)}/archive`}
                  className="aspect-video w-full bg-black object-contain"
                  aria-label={`${archive.title} のアーカイブ動画`}
                />
              ) : (
                <div className="flex aspect-video items-center justify-center bg-primary p-5 text-center">
                  <div>
                    <Film size={30} className="mx-auto mb-2 text-muted" />
                    <p className="text-sm font-extrabold text-primary">
                      {archive.archiveStatus === "processing" || archive.archiveStatus === "starting" || archive.archiveStatus === "waiting"
                        ? "動画を準備しています…"
                        : archive.archiveStatus === "failed"
                          ? "録画に失敗しました"
                          : "アーカイブを利用できません"}
                    </p>
                    {archive.archiveError && <p className="mt-2 text-xs text-muted">{archive.archiveError}</p>}
                  </div>
                </div>
              )}
              <div className="space-y-2 p-4">
                <div className="flex items-start justify-between gap-3">
                  <h2 className="min-w-0 flex-1 break-words font-extrabold leading-snug text-primary">{archive.title}</h2>
                  <span className="shrink-0 rounded-full bg-rose-600/10 px-2 py-1 text-xs font-extrabold text-rose-500">{archive.category}</span>
                </div>
                <p className="text-xs text-muted">配信開始：{formatDate(archive.startedAt || archive.createdAt)}</p>
                <p className="text-xs text-muted">配信終了：{formatDate(archive.endedAt)}</p>
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-app pt-2 text-xs text-muted">
                  <span>{archive.archiveReadyAt ? `保存完了：${formatDate(archive.archiveReadyAt)}` : archive.archiveStatus === "processing" || archive.archiveStatus === "starting" || archive.archiveStatus === "waiting" ? "自動更新中・処理完了を待っています" : "保存状態を確認してください"}</span>
                  {formatBytes(archive.archiveFileSizeBytes) && <span>{formatBytes(archive.archiveFileSizeBytes)}</span>}
                </div>
              </div>
            </article>
          ))}
        </div>
      )}
    </main>
  );
}
