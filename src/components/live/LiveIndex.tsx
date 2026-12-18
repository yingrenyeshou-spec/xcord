"use client";

// ライブ配信一覧＋作成。色は CSS 変数と明示色で指定する
// （bg-card / text-muted-foreground 等のユーティリティはこのサイトに無く、
//   bg-primary はページ背景色を指すため使うと背景と同化する）。

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BadgeCheck, CalendarClock, ChevronDown, Eye, Heart, MessageSquare, Pencil, Radio, RefreshCw, Video, X } from "lucide-react";
import LiveSettingsForm, { type LiveSettingsValues } from "@/components/live/LiveSettingsForm";
import { LIVE_CATEGORIES, formatLiveElapsed } from "@/lib/liveSettings";
import { isAllowedPostImageUrl } from "@/lib/imagekitUrl";

type Stream = {
  id: string; title: string; description: string | null; startedAt: string | null; status?: string; scheduledAt?: string | null;
  category: string; thumbnailUrl: string | null; tags: string[];
  chatEnabled: boolean; captionsDefault?: boolean; archiveEnabled?: boolean;
  visibility?: string; isMine?: boolean; likeCount: number;
  viewerCount: number; messageCount: number;
  creator: { id: string; username: string; displayName: string | null; avatarUrl: string | null; isVerified: boolean };
};

const panelClass =
  "rounded-2xl border-2 border-[color-mix(in_srgb,var(--text-primary)_16%,transparent)] bg-[var(--bg-secondary)] shadow-xl";

type StatusFilter = "all" | "live" | "scheduled";

/** ISO日時 → datetime-local 入力の値（ローカル時刻）。 */
function toLocalInputValue(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// 経過時間だけを小さな子コンポーネントに閉じ込める。
// 以前は一覧ページ全体を毎秒再描画し、配信カード・画像・操作ボタンまで
// まとめて更新していた。10秒ごとの更新で表示精度を保ちながら負荷を分離する。
function LiveElapsed({ startedAt }: { startedAt: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const timer = window.setInterval(tick, 10_000);
    const onVisibility = () => { if (!document.hidden) tick(); };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);
  return <span className="tabular-nums">{formatLiveElapsed(startedAt, now)}</span>;
}

export default function LiveIndex() {
  const [streams, setStreams] = useState<Stream[]>([]);
  const [filter, setFilter] = useState<string>("すべて");
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  // 作成フォームは折りたたみ式。見る側が先に配信一覧へ辿り着けるようにする。
  const [createOpen, setCreateOpen] = useState(false);
  const [scheduledAt, setScheduledAt] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editScheduledAt, setEditScheduledAt] = useState("");
  const [editBusy, setEditBusy] = useState(false);
  const [cancelBusyId, setCancelBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [missingEnv, setMissingEnv] = useState<string[]>([]);
  const refreshInFlightRef = useRef(false);
  // 配信中が無いときは一覧の再取得を間隔をあける (重い /api/live/rooms を
  // 開きっぱなしの全タブが叩き続けるのを抑える)。配信中があれば従来どおり30秒。
  const lastRefreshAtRef = useRef(0);
  const hasLiveRef = useRef(false);

  const refresh = useCallback(async () => {
    if (refreshInFlightRef.current) return;
    refreshInFlightRef.current = true;
    // 応答が返らない通信で「更新中」のまま固まり、以後の更新が全部無視されるのを防ぐ
    const controller = new AbortController();
    const abortTimer = window.setTimeout(() => controller.abort(), 15_000);
    try {
      const response = await fetch("/api/live/rooms", { cache: "no-store", signal: controller.signal });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "配信一覧を取得できませんでした。しばらくしてからもう一度お試しください");
      const nextStreams = data.streams || [];
      setStreams(nextStreams); setMissingEnv(data.missingEnv || []); setError("");
      hasLiveRef.current = nextStreams.some((s: Stream) => s.status === "live");
      lastRefreshAtRef.current = Date.now();
    } catch (e) {
      setError(controller.signal.aborted ? "配信一覧の取得に時間がかかっています。もう一度更新してください" : e instanceof Error ? e.message : "通信に失敗しました");
    } finally {
      window.clearTimeout(abortTimer);
      refreshInFlightRef.current = false;
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      const minGap = hasLiveRef.current ? 30_000 : 90_000;
      if (Date.now() - lastRefreshAtRef.current < minGap) return;
      void refresh();
    }, 15_000);
    // タブに戻った・回線が復帰したときは、次のポーリングを待たずにすぐ最新化する
    const onVisible = () => { if (!document.hidden) void refresh(); };
    const onOnline = () => { void refresh(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onOnline);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onOnline);
    };
  }, [refresh]);

  // 「配信中」は開始済みのものだけ数える (status が starting のものは自分の開始前ルーム)。
  const liveCount = useMemo(() => streams.filter((s) => s.status !== "starting" && s.status !== "scheduled").length, [streams]);

  const scheduledCount = useMemo(() => streams.filter((s) => s.status === "scheduled").length, [streams]);

  const visible = useMemo(() => {
    let list = streams;
    if (statusFilter === "live") list = list.filter((s) => s.status === "live");
    else if (statusFilter === "scheduled") {
      list = list.filter((s) => s.status === "scheduled")
        .slice()
        .sort((a, b) => (a.scheduledAt ?? "").localeCompare(b.scheduledAt ?? ""));
    }
    if (filter !== "すべて") list = list.filter((s) => s.category === filter);
    return list;
  }, [streams, filter, statusFilter]);

  const editingStream = editingId ? streams.find((s) => s.id === editingId && s.status === "scheduled") ?? null : null;

  async function createStream(values: LiveSettingsValues) {
    setCreating(true); setError("");
    try {
      const response = await fetch("/api/live/rooms", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...values, scheduledAt: scheduledAt ? new Date(scheduledAt).toISOString() : undefined }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "配信を開始できませんでした");
      window.location.assign(`/live/${data.id}`);
    } catch (e) { setError(e instanceof Error ? e.message : "通信に失敗しました"); }
    finally { setCreating(false); }
  }

  function openEdit(stream: Stream) {
    setEditingId(stream.id);
    setEditScheduledAt(toLocalInputValue(stream.scheduledAt));
    setError(""); setNotice("");
    window.setTimeout(() => document.getElementById("live-schedule-edit-panel")?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  }

  async function saveEdit(values: LiveSettingsValues) {
    if (!editingStream || editBusy) return;
    setEditBusy(true); setError("");
    try {
      const response = await fetch(`/api/live/rooms/${editingStream.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ settings: values, scheduledAt: new Date(editScheduledAt).toISOString() }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "予約を変更できませんでした");
      setNotice(`予約を変更しました（${new Date(editScheduledAt).toLocaleString([], { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })} 開始予定）`);
      setEditingId(null);
      await refresh();
    } catch (e) { setError(e instanceof Error ? e.message : "通信に失敗しました"); }
    finally { setEditBusy(false); }
  }

  async function cancelScheduled(stream: Stream) {
    if (cancelBusyId) return;
    const when = stream.scheduledAt
      ? new Date(stream.scheduledAt).toLocaleString([], { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })
      : "";
    if (!window.confirm(`「${stream.title}」の予約（${when} 開始予定）を取り消しますか？`)) return;
    setCancelBusyId(stream.id); setError("");
    try {
      const response = await fetch(`/api/live/rooms/${stream.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cancelScheduled: true }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "予約を取り消せませんでした");
      setStreams((prev) => prev.filter((s) => s.id !== stream.id));
      if (editingId === stream.id) setEditingId(null);
      setNotice("予約を取り消しました");
      void refresh();
    } catch (e) { setError(e instanceof Error ? e.message : "通信に失敗しました"); }
    finally { setCancelBusyId(null); }
  }

  return (
    <main className="mx-auto w-full max-w-6xl px-4 py-8">
      <header className="relative mb-8 overflow-hidden rounded-3xl bg-gradient-to-br from-rose-700 via-rose-900 to-neutral-950 px-6 py-8 text-white shadow-2xl shadow-rose-950/40 sm:px-8">
        <div className="pointer-events-none absolute -right-10 -top-16 h-56 w-56 rounded-full bg-rose-500/30 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-20 left-1/3 h-48 w-48 rounded-full bg-indigo-500/25 blur-3xl" />
        <div className="relative flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="mb-2 inline-flex items-center gap-2 rounded-full bg-white/15 px-3 py-1 text-xs font-extrabold tracking-widest">
              <span className="relative flex h-2.5 w-2.5">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-rose-300 opacity-80" />
                <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-white" />
              </span>
              XCORD LIVE
            </p>
            <h1 className="text-4xl font-black tracking-tight">ライブ配信</h1>
            <p className="mt-2 text-sm font-semibold text-white/85">
              {liveCount > 0 ? `いま ${liveCount} 件配信中` : "ゲームも雑談も、リアルタイムで。"}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link href="/live/archives"
              className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-white/35 bg-white/10 px-4 py-2.5 text-sm font-extrabold text-white shadow transition hover:bg-white/20">
              アーカイブ
            </Link>
            <button onClick={() => setCreateOpen((v) => !v)}
              className="inline-flex items-center gap-2 rounded-xl bg-rose-500 px-4 py-2.5 text-sm font-extrabold text-white shadow-lg ring-1 ring-white/30 transition hover:bg-rose-400"
              aria-expanded={createOpen} aria-controls="live-create-panel">
              <Video size={16} />配信を始める
            </button>
            <button onClick={() => void refresh()}
              className="inline-flex items-center gap-2 rounded-xl bg-white px-4 py-2.5 text-sm font-extrabold text-rose-700 shadow-lg transition hover:bg-rose-50"
              aria-label="一覧を更新">
              <RefreshCw size={16} />更新
            </button>
          </div>
        </div>
      </header>

      {missingEnv.length > 0 && (
        <section role="alert" className="mb-8 rounded-2xl border-2 border-amber-500/60 bg-amber-500/15 p-5 text-sm">
          <p className="font-extrabold text-[var(--text-primary)]">ライブ配信はまだ使えません（配信サーバー未設定）</p>
          <p className="mt-1 font-medium text-[color-mix(in_srgb,var(--text-primary)_75%,transparent)]">
            管理者がRenderに次の環境変数を設定すると使えるようになります：{missingEnv.join(" / ")}
          </p>
        </section>
      )}

      {notice && (
        <p role="status" className="mb-6 rounded-xl border-2 border-emerald-500/50 bg-emerald-500/10 px-4 py-3 text-sm font-bold text-emerald-600">{notice}</p>
      )}

      {error && !createOpen && (
        <p role="alert" className="mb-6 rounded-xl border-2 border-rose-500/50 bg-rose-500/10 px-4 py-3 text-sm font-bold text-rose-500">{error}</p>
      )}

      {createOpen && (
      <section id="live-create-panel" className={`${panelClass} mb-10 p-5 sm:p-6`}>
        <h2 className="mb-5 flex items-center gap-2.5 text-lg font-black text-[var(--text-primary)]">
          <span className="rounded-lg bg-rose-600 p-1.5 text-white"><Video size={18} /></span>
          配信を始める
          <button type="button" onClick={() => setCreateOpen(false)} aria-label="作成フォームを閉じる"
            className="ml-auto rounded-lg p-1.5 text-[color-mix(in_srgb,var(--text-primary)_70%,transparent)] hover:bg-[color-mix(in_srgb,var(--text-primary)_10%,transparent)]">
            <ChevronDown size={18} />
          </button>
        </h2>
        <LiveSettingsForm
          scheduledAt={scheduledAt}
          onScheduledAtChange={setScheduledAt}
          initial={{ title: "", description: "", category: "雑談", thumbnailUrl: null, tags: [], visibility: "public", chatEnabled: true, captionsDefault: true, archiveEnabled: true }}
          submitLabel={scheduledAt ? "配信を予約する" : "配信ルームを作成"}
          busy={creating}
          onSubmit={(v) => void createStream(v)}
        />
        {error && <p role="alert" className="mt-3 text-sm font-bold text-rose-500">{error}</p>}
      </section>
      )}

      <section>
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <h2 className="flex items-center gap-2 text-2xl font-black text-[var(--text-primary)]">
            <Radio size={22} className="text-rose-500" />
            {statusFilter === "scheduled" ? "予約済み" : statusFilter === "live" ? "配信中" : "配信一覧"}
            <span className="rounded-full bg-rose-600 px-2.5 py-0.5 text-sm font-extrabold text-white">
              {statusFilter === "scheduled" ? scheduledCount : statusFilter === "live" ? liveCount : streams.length}
            </span>
          </h2>
        </div>
        <div className="mb-3 flex flex-wrap gap-1.5" role="tablist" aria-label="状態で絞り込む">
          {([
            { id: "all" as const, label: "すべて", count: streams.length },
            { id: "live" as const, label: "配信中", count: liveCount },
            { id: "scheduled" as const, label: "予約済み", count: scheduledCount },
          ]).map((o) => (
            <button key={o.id} role="tab" aria-selected={statusFilter === o.id} onClick={() => setStatusFilter(o.id)}
              className={`inline-flex items-center gap-1.5 rounded-full border-2 px-3.5 py-1.5 text-sm font-bold transition ${
                statusFilter === o.id
                  ? o.id === "scheduled"
                    ? "border-indigo-600 bg-indigo-600 text-white shadow-md shadow-indigo-600/30"
                    : "border-rose-600 bg-rose-600 text-white shadow-md shadow-rose-600/30"
                  : "border-[color-mix(in_srgb,var(--text-primary)_28%,transparent)] bg-[var(--bg-secondary)] text-[var(--text-primary)] hover:border-rose-500"
              }`}>
              {o.id === "scheduled" && <CalendarClock size={15} />}
              {o.label}
              <span className={`rounded-full px-1.5 text-xs font-extrabold ${statusFilter === o.id ? "bg-white/25 text-white" : "bg-[color-mix(in_srgb,var(--text-primary)_12%,transparent)]"}`}>{o.count}</span>
            </button>
          ))}
        </div>
        <div className="mb-5 flex flex-wrap gap-1.5" role="tablist" aria-label="カテゴリで絞り込む">
          {["すべて", ...LIVE_CATEGORIES].map((c) => (
            <button key={c} role="tab" aria-selected={filter === c} onClick={() => setFilter(c)}
              className={`rounded-full border-2 px-3.5 py-1.5 text-sm font-bold transition ${
                filter === c
                  ? "border-rose-600 bg-rose-600 text-white shadow-md shadow-rose-600/30"
                  : "border-[color-mix(in_srgb,var(--text-primary)_28%,transparent)] bg-[var(--bg-secondary)] text-[var(--text-primary)] hover:border-rose-500"
              }`}>
              {c}
            </button>
          ))}
        </div>

        {editingStream && (
          <section id="live-schedule-edit-panel" className={`${panelClass} mb-6 border-indigo-500/60 p-5 sm:p-6`}>
            <h3 className="mb-5 flex items-center gap-2.5 text-lg font-black text-[var(--text-primary)]">
              <span className="rounded-lg bg-indigo-600 p-1.5 text-white"><CalendarClock size={18} /></span>
              予約を変更
              <button type="button" onClick={() => setEditingId(null)} aria-label="予約の変更を閉じる"
                className="ml-auto rounded-lg p-1.5 text-[color-mix(in_srgb,var(--text-primary)_70%,transparent)] hover:bg-[color-mix(in_srgb,var(--text-primary)_10%,transparent)]">
                <X size={18} />
              </button>
            </h3>
            <LiveSettingsForm
              key={editingStream.id}
              initial={{
                title: editingStream.title, description: editingStream.description || "",
                category: editingStream.category, thumbnailUrl: editingStream.thumbnailUrl,
                tags: editingStream.tags, visibility: editingStream.visibility === "followers" ? "followers" : "public",
                chatEnabled: editingStream.chatEnabled, captionsDefault: editingStream.captionsDefault !== false,
                archiveEnabled: editingStream.archiveEnabled !== false,
              }}
              submitLabel="予約を変更する"
              busy={editBusy}
              scheduledAt={editScheduledAt}
              onScheduledAtChange={setEditScheduledAt}
              scheduledRequired
              onCancelScheduled={() => void cancelScheduled(editingStream)}
              cancelScheduledBusy={cancelBusyId === editingStream.id}
              onSubmit={(v) => void saveEdit(v)}
            />
            {error && <p role="alert" className="mt-3 text-sm font-bold text-rose-500">{error}</p>}
          </section>
        )}

        {loading ? (
          <p className="py-14 text-center font-bold text-[color-mix(in_srgb,var(--text-primary)_65%,transparent)]">読み込み中…</p>
        ) : visible.length === 0 ? (
          <div className={`${panelClass} px-6 py-14 text-center`}>
            <Radio size={40} className="mx-auto mb-3 text-rose-500" />
            <p className="font-extrabold text-[var(--text-primary)]">
              {statusFilter === "scheduled"
                ? (filter === "すべて" ? "予約済みの配信はありません" : `「${filter}」の予約済み配信はありません`)
                : statusFilter === "live"
                  ? (filter === "すべて" ? "現在配信中のライブはありません" : `「${filter}」で配信中のライブはありません`)
                  : streams.length === 0 ? "現在配信中のライブはありません" : `「${filter}」の配信はありません`}
            </p>
            <p className="mt-1 text-sm font-medium text-[color-mix(in_srgb,var(--text-primary)_65%,transparent)]"><button type="button" onClick={() => { setCreateOpen(true); window.scrollTo({ top: 0, behavior: "smooth" }); }} className="underline underline-offset-2 hover:text-rose-500">「配信を始める」から最初の配信を始めよう</button></p>
          </div>
        ) : (
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {visible.map((stream) => (
              <div key={stream.id} className="flex flex-col gap-2">
              <Link href={`/live/${stream.id}`}
                className={`${panelClass} group flex-1 overflow-hidden transition hover:-translate-y-0.5 hover:border-rose-500/70 hover:shadow-2xl`}>
                <div className="relative aspect-video overflow-hidden bg-black">
                  {stream.thumbnailUrl && isAllowedPostImageUrl(stream.thumbnailUrl, { requireImageExtension: true }) ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={stream.thumbnailUrl} alt="" className="h-full w-full object-cover transition duration-300 group-hover:scale-105" />
                  ) : (
                    <div className="flex h-full items-center justify-center bg-gradient-to-br from-rose-900 via-neutral-900 to-indigo-950">
                      <Radio size={44} className="text-rose-400" />
                    </div>
                  )}
                  {stream.status === "scheduled" ? (
                  <span className="absolute left-2.5 top-2.5 rounded-md bg-indigo-600 px-2 py-0.5 text-xs font-black text-white shadow-lg">
                    予約 {stream.scheduledAt ? new Date(stream.scheduledAt).toLocaleString([], { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : ""}
                  </span>
                ) : stream.status === "starting" ? (
                    <span className="absolute left-2.5 top-2.5 inline-flex items-center gap-1.5 rounded-md bg-amber-500 px-2 py-0.5 text-xs font-black tracking-wider text-black shadow-lg">
                      開始前・あなたの配信
                    </span>
                  ) : (
                    <span className="absolute left-2.5 top-2.5 inline-flex items-center gap-1.5 rounded-md bg-rose-600 px-2 py-0.5 text-xs font-black tracking-wider text-white shadow-lg">
                      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-white" />LIVE
                    </span>
                  )}
                  <span className="absolute bottom-2.5 left-2.5 inline-flex items-center gap-1 rounded-md bg-black/75 px-2 py-0.5 text-xs font-extrabold text-white">
                    <Eye size={13} />{stream.viewerCount}
                  </span>
                  {stream.startedAt && (
                    <span className="absolute bottom-2.5 right-2.5 rounded-md bg-black/75 px-2 py-0.5 text-xs font-extrabold tabular-nums text-white">
                      <LiveElapsed startedAt={stream.startedAt} />
                    </span>
                  )}
                </div>
                <div className="p-4">
                  <div className="flex items-start gap-3">
                    {stream.creator.avatarUrl && isAllowedPostImageUrl(stream.creator.avatarUrl, { requireImageExtension: true }) ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={stream.creator.avatarUrl} alt="" className="h-10 w-10 shrink-0 rounded-full object-cover ring-2 ring-rose-500/70" />
                    ) : (
                      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-rose-600 text-base font-black text-white ring-2 ring-rose-500/70">
                        {(stream.creator.displayName || stream.creator.username).slice(0, 1)}
                      </span>
                    )}
                    <div className="min-w-0 flex-1">
                      <h3 className="line-clamp-2 font-extrabold leading-snug text-[var(--text-primary)]">{stream.title}</h3>
                      <p className="mt-0.5 flex items-center gap-1 truncate text-sm font-semibold text-[color-mix(in_srgb,var(--text-primary)_70%,transparent)]">
                        {stream.creator.displayName || stream.creator.username}
                        {stream.creator.isVerified && <BadgeCheck size={15} className="shrink-0 text-sky-500" />}
                      </p>
                    </div>
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-1.5">
                    <span className="rounded-full bg-rose-600/15 px-2.5 py-0.5 text-xs font-extrabold text-rose-500">{stream.category}</span>
                    {stream.tags.map((t) => (
                      <span key={t} className="rounded-full bg-[color-mix(in_srgb,var(--text-primary)_10%,transparent)] px-2.5 py-0.5 text-xs font-bold text-[color-mix(in_srgb,var(--text-primary)_75%,transparent)]">#{t}</span>
                    ))}
                    <span className="ml-auto inline-flex items-center gap-3 text-xs font-extrabold text-[color-mix(in_srgb,var(--text-primary)_70%,transparent)]">
                      <span className="inline-flex items-center gap-1"><Heart size={13} className="text-rose-500" />{stream.likeCount}</span>
                      <span className="inline-flex items-center gap-1"><MessageSquare size={13} />{stream.messageCount}</span>
                    </span>
                  </div>
                </div>
              </Link>
              {stream.isMine && stream.status === "scheduled" && (
                <div className="flex items-center gap-2">
                  <span className="text-xs font-extrabold text-indigo-500">あなたの予約</span>
                  <button type="button" onClick={() => openEdit(stream)}
                    className="ml-auto inline-flex min-h-10 items-center gap-1.5 rounded-xl border-2 border-indigo-500/60 px-3.5 py-2 text-sm font-extrabold text-indigo-500 transition hover:bg-indigo-500/10">
                    <Pencil size={15} />日時・内容を変更
                  </button>
                  <button type="button" disabled={cancelBusyId === stream.id} onClick={() => void cancelScheduled(stream)}
                    className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border-2 border-rose-500/60 px-3.5 py-2 text-sm font-extrabold text-rose-500 transition hover:bg-rose-500/10 disabled:opacity-50">
                    <X size={15} />{cancelBusyId === stream.id ? "取り消し中…" : "予約を取り消す"}
                  </button>
                </div>
              )}
              </div>
            ))}
          </div>
        )}
      </section>
    </main>
  );
}
