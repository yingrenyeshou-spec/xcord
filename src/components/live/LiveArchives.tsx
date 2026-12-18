"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Download, Film, RefreshCw, Radio, RotateCcw, Trash2, HardDrive } from "lucide-react";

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
  status: string;
  archiveStatus: string;
  archiveError: string | null;
  archiveReadyAt: string | null;
  archiveFileSizeBytes: string | null;
};

type Usage = {
  ownBytes: string; ownCount: number; totalBytes: string; totalCount: number;
  quotaBytes: string; storageConfigured: boolean;
};

function formatBytes(value: string | null): string {
  if (!value) return "0 B";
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

const PENDING_STATUSES = ["waiting", "starting", "recording", "processing"];

function archiveStatusLabel(archive: Archive): string {
  if (archive.status === "live") {
    return archive.archiveStatus === "recording" ? "配信中・録画中" : "配信中・録画準備中";
  }
  switch (archive.archiveStatus) {
    case "ready": return "保存完了";
    case "processing": return "動画を処理中";
    case "starting": return "録画を開始中";
    case "recording": return "録画中";
    case "waiting": return "録画待ち";
    case "failed": return "録画に失敗";
    case "unavailable": return "保存先未設定";
    default: return "確認中";
  }
}

function formatDate(value: string | null): string {
  if (!value) return "日時不明";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "日時不明" : date.toLocaleString("ja-JP");
}

export default function LiveArchives() {
  const [archives, setArchives] = useState<Archive[]>([]);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const pollCountRef = useRef(0);

  const load = useCallback(async (manual = false) => {
    if (manual) setRefreshing(true);
    try {
      const response = await fetch("/api/live/archives", { cache: "no-store" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "アーカイブを取得できませんでした");
      setArchives(Array.isArray(data.archives) ? data.archives : []);
      setUsage(data.usage ?? null);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "通信に失敗しました");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);
  // 録画中・処理中のものがある間だけ、間隔を段階的にあけて自動更新する
  // （10秒→20秒→60秒）。ずっと10秒ポーリングすると開きっぱなしの負荷が高い。
  const hasPending = archives.some((archive) => PENDING_STATUSES.includes(archive.archiveStatus));
  useEffect(() => {
    if (!hasPending) { pollCountRef.current = 0; return; }
    const delay = pollCountRef.current < 6 ? 10_000 : pollCountRef.current < 18 ? 20_000 : 60_000;
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      pollCountRef.current += 1;
      void load();
    }, delay);
    return () => window.clearInterval(timer);
  }, [hasPending, archives, load]);

  const runAction = useCallback(async (archive: Archive, kind: "delete" | "retry") => {
    setBusyId(archive.id);
    setNotice("");
    try {
      const response = await fetch(`/api/live/rooms/${encodeURIComponent(archive.id)}/archive`, kind === "delete"
        ? { method: "DELETE" }
        : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "retry" }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "操作に失敗しました");
      setConfirmDeleteId(null);
      setNotice(kind === "delete" ? "アーカイブを削除しました" : "アーカイブを復旧しました");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "通信に失敗しました");
    } finally {
      setBusyId(null);
    }
  }, [load]);

  const quota = usage ? Number(usage.quotaBytes) : 0;
  const totalUsed = usage ? Number(usage.totalBytes) : 0;
  const usedPct = quota > 0 ? Math.min(100, (totalUsed / quota) * 100) : 0;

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
      {notice && <p role="status" className="mb-5 rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-3 text-sm font-bold text-emerald-600">{notice}</p>}

      {usage && (
        <section aria-label="アーカイブ使用容量" className="mb-5 rounded-2xl border border-app bg-secondary p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span className="inline-flex items-center gap-2 font-extrabold text-primary"><HardDrive size={16} className="text-rose-500" />保存容量</span>
            <span className="font-bold text-primary">{formatBytes(usage.totalBytes)} / 無料枠 {formatBytes(usage.quotaBytes)}（{usedPct.toFixed(1)}%）</span>
          </div>
          <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-primary" role="progressbar" aria-valuenow={Math.round(usedPct)} aria-valuemin={0} aria-valuemax={100}>
            <div className={`h-full rounded-full ${usedPct >= 90 ? "bg-rose-600" : usedPct >= 70 ? "bg-amber-500" : "bg-emerald-500"}`} style={{ width: `${usedPct}%` }} />
          </div>
          <p className="mt-2 text-xs text-muted">
            全体 {usage.totalCount} 件・あなたの分 {formatBytes(usage.ownBytes)}（{usage.ownCount} 件）。不要なアーカイブを削除すると容量が空きます。
            {!usage.storageConfigured && " 保存先ストレージは現在未設定です（録画・削除・復旧は設定後に使えます）。"}
          </p>
        </section>
      )}

      {usage && !usage.storageConfigured && (
        <section className="mb-5 rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm text-primary" aria-label="アーカイブ保存先の設定手順">
          <p className="font-extrabold">アーカイブの保存先が未設定です（録画は保存されません）</p>
          <p className="mt-1 text-muted">管理者向け：S3互換の非公開バケット（Cloudflare R2 など）を作り、次の環境変数を設定してください。</p>
          <ul className="mt-2 list-disc space-y-0.5 pl-5 font-mono text-xs text-primary">
            <li>LIVE_ARCHIVE_S3_BUCKET（バケット名）</li>
            <li>LIVE_ARCHIVE_S3_ACCESS_KEY / LIVE_ARCHIVE_S3_SECRET（バケット専用キー）</li>
            <li>LIVE_ARCHIVE_S3_REGION（R2は auto）</li>
            <li>LIVE_ARCHIVE_S3_ENDPOINT（R2は https://&lt;ACCOUNT_ID&gt;.r2.cloudflarestorage.com）</li>
          </ul>
          <p className="mt-2 text-xs text-muted">設定手順の詳細はリポジトリ内の docs/LIVE_ARCHIVES_SETUP.md を参照してください。設定後は、保存待ちになっていたアーカイブが自動で録画を開始します。</p>
        </section>
      )}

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
              {archive.status === "live" ? (
                <div className="flex aspect-video items-center justify-center bg-primary p-5 text-center">
                  <div>
                    <span className="mx-auto mb-2 inline-flex items-center gap-1.5 rounded-full bg-rose-600/10 px-3 py-1 text-xs font-extrabold text-rose-500">
                      <span className="h-2 w-2 animate-pulse rounded-full bg-rose-500" />{archiveStatusLabel(archive)}
                    </span>
                    <p className="mt-1 text-sm font-extrabold text-primary">配信終了後にアーカイブが作成されます</p>
                    <Link href={`/live/${encodeURIComponent(archive.id)}`} className="mt-3 inline-flex min-h-10 items-center rounded-xl border border-app bg-secondary px-3 py-2 text-sm font-bold text-primary hover:border-rose-500">
                      配信ページへ
                    </Link>
                  </div>
                </div>
              ) : archive.archiveStatus === "ready" ? (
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
                          : archive.archiveStatus === "unavailable"
                            ? "保存先が未設定のため録画できませんでした"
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
                  <span>{archive.archiveReadyAt ? `保存完了：${formatDate(archive.archiveReadyAt)}` : ["processing", "starting", "waiting", "recording"].includes(archive.archiveStatus) ? "自動更新中・処理完了を待っています" : "保存状態を確認してください"}</span>
                  <span className="flex items-center gap-2">
                    <span className="rounded-full bg-rose-600/10 px-2 py-0.5 font-extrabold text-rose-500">{archiveStatusLabel(archive)}</span>
                    {archive.archiveFileSizeBytes && <span>{formatBytes(archive.archiveFileSizeBytes)}</span>}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2 border-t border-app pt-3">
                  {archive.archiveStatus === "ready" && archive.status !== "live" && (
                    <a
                      href={`/api/live/rooms/${encodeURIComponent(archive.id)}/archive?download=1`}
                      download={`live-${archive.id}.mp4`}
                      className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-app bg-primary px-3 py-2 text-sm font-bold text-primary hover:border-rose-500"
                    >
                      <Download size={15} />ダウンロード
                    </a>
                  )}
                  {(archive.archiveStatus === "failed" || archive.archiveStatus === "unavailable" || archive.archiveStatus === "processing") && archive.status !== "live" && (
                    <button type="button" disabled={busyId === archive.id} onClick={() => void runAction(archive, "retry")}
                      className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-app bg-primary px-3 py-2 text-sm font-bold text-primary disabled:opacity-50">
                      <RotateCcw size={15} className={busyId === archive.id ? "animate-spin" : ""} />再試行
                    </button>
                  )}
                  {confirmDeleteId === archive.id ? (
                    <>
                      <span className="text-sm font-bold text-rose-500">動画を完全に削除しますか？</span>
                      <button type="button" disabled={busyId === archive.id} onClick={() => void runAction(archive, "delete")}
                        className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-rose-600 px-3 py-2 text-sm font-extrabold text-white disabled:opacity-50">
                        <Trash2 size={15} />削除する
                      </button>
                      <button type="button" disabled={busyId === archive.id} onClick={() => setConfirmDeleteId(null)}
                        className="inline-flex min-h-11 items-center rounded-xl border border-app bg-primary px-3 py-2 text-sm font-bold text-primary disabled:opacity-50">キャンセル</button>
                    </>
                  ) : (
                    <button type="button" disabled={busyId === archive.id || ["starting", "recording", "processing"].includes(archive.archiveStatus)}
                      onClick={() => setConfirmDeleteId(archive.id)}
                      className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-rose-500/40 px-3 py-2 text-sm font-bold text-rose-500 disabled:opacity-50">
                      <Trash2 size={15} />削除
                    </button>
                  )}
                </div>
              </div>
            </article>
          ))}
        </div>
      )}
    </main>
  );
}
