"use client";

// ライブ詳細設定フォーム（配信作成時と、配信前・配信中の編集で共用）。
// 注意: このサイトの tailwind には bg-card / text-muted-foreground 等の
// shadcn 系ユーティリティが無く、bg-primary は「ページ背景色」を指す。
// そのため色は CSS 変数と明示色で指定し、背景と同化しないようにする。

import { FormEvent, useRef, useState } from "react";
import { CalendarClock, Captions, Film, Globe, ImagePlus, Loader2, Lock, MessageSquare, X } from "lucide-react";
import { LIVE_CATEGORIES, normalizeLiveTags, type LiveSettingsInput } from "@/lib/liveSettings";

export type LiveSettingsValues = LiveSettingsInput;

const inputClass =
  "mt-1.5 w-full rounded-xl border-2 border-[color-mix(in_srgb,var(--text-primary)_30%,transparent)] " +
  "bg-[var(--bg-primary)] px-3.5 py-2.5 text-[15px] font-semibold text-[var(--text-primary)] " +
  "placeholder:font-medium placeholder:text-[color-mix(in_srgb,var(--text-primary)_45%,transparent)] " +
  "outline-none transition focus:border-rose-500 focus:ring-4 focus:ring-rose-500/20";
const labelClass = "block text-sm font-bold text-[var(--text-primary)]";

function Toggle({
  on, onChange, icon, label, sub, disabled = false,
}: {
  on: boolean; onChange: (v: boolean) => void; icon: React.ReactNode; label: string; sub: string; disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={`flex w-full items-center gap-3 rounded-xl border-2 px-3.5 py-3 text-left transition disabled:cursor-not-allowed disabled:opacity-55 ${
        on
          ? "border-rose-500/70 bg-rose-500/10"
          : "border-[color-mix(in_srgb,var(--text-primary)_22%,transparent)] bg-[var(--bg-primary)]"
      }`}
    >
      <span className={on ? "text-rose-500" : "text-[color-mix(in_srgb,var(--text-primary)_55%,transparent)]"}>{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-bold text-[var(--text-primary)]">{label}</span>
        <span className="block text-xs font-medium text-[color-mix(in_srgb,var(--text-primary)_60%,transparent)]">{sub}</span>
      </span>
      <span className={`relative h-6 w-11 shrink-0 rounded-full transition ${on ? "bg-rose-600" : "bg-[color-mix(in_srgb,var(--text-primary)_30%,transparent)]"}`}>
        <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${on ? "left-[22px]" : "left-0.5"}`} />
      </span>
    </button>
  );
}

export default function LiveSettingsForm({
  initial, submitLabel, busy, onSubmit, archiveEditable = true,
  scheduledAt, onScheduledAtChange, scheduledRequired = false,
  onCancelScheduled, cancelScheduledBusy = false,
}: {
  initial: LiveSettingsValues;
  submitLabel: string;
  busy: boolean;
  onSubmit: (values: LiveSettingsValues) => void;
  archiveEditable?: boolean;
  /** datetime-local の値。undefined のとき予約日時欄を出さない（配信中の設定編集など）。
   *  空文字は「予約なし（すぐ配信）」。予約の編集では scheduledRequired で空欄を禁止する。 */
  scheduledAt?: string;
  onScheduledAtChange?: (value: string) => void;
  scheduledRequired?: boolean;
  /** 渡すと「予約を取り消す」ボタンを出す（予約の編集時のみ想定）。 */
  onCancelScheduled?: () => void;
  cancelScheduledBusy?: boolean;
}) {
  const [title, setTitle] = useState(initial.title);
  const [description, setDescription] = useState(initial.description);
  const [category, setCategory] = useState(initial.category);
  const [thumbnailUrl, setThumbnailUrl] = useState<string | null>(initial.thumbnailUrl);
  const [tagsText, setTagsText] = useState(initial.tags.join(" "));
  const [visibility, setVisibility] = useState<"public" | "followers">(initial.visibility);
  const [chatEnabled, setChatEnabled] = useState(initial.chatEnabled);
  const [captionsDefault, setCaptionsDefault] = useState(initial.captionsDefault);
  const [archiveEnabled, setArchiveEnabled] = useState(initial.archiveEnabled !== false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  async function uploadThumbnail(file: File) {
    setUploading(true); setUploadError("");
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("folder", "live");
      const res = await fetch("/api/upload", { method: "POST", body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.url) throw new Error(data.error || "サムネイルをアップロードできませんでした");
      setThumbnailUrl(data.url);
    } catch (e) {
      setUploadError(e instanceof Error ? e.message : "サムネイルをアップロードできませんでした");
    } finally { setUploading(false); }
  }

  // 予約日時の検証はサーバー（現在より後・30日以内）と同じ条件を先に見る。
  const scheduledError = (() => {
    if (scheduledAt === undefined) return "";
    if (!scheduledAt) return scheduledRequired ? "予約日時を指定してください" : "";
    const ahead = new Date(scheduledAt).getTime() - Date.now();
    if (!(ahead > 0)) return "予約日時は現在より後を指定してください";
    if (ahead > 30 * 24 * 60 * 60_000) return "予約日時は30日以内で指定してください";
    return "";
  })();
  const toLocalInput = (d: Date) => {
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onSubmit({
      title: title.trim(), description: description.trim(), category,
      thumbnailUrl, tags: normalizeLiveTags(tagsText), visibility,
      chatEnabled, captionsDefault, archiveEnabled,
    });
  }

  return (
    <form onSubmit={submit} className="grid gap-4">
      <label className={labelClass}>
        タイトル <span className="text-rose-500">*</span>
        <input required maxLength={100} value={title} onChange={(e) => setTitle(e.target.value)}
          className={inputClass} placeholder="例: テトリス対戦！格上挑戦" />
      </label>

      {scheduledAt !== undefined && (
        <label className={labelClass}>
          <span className="inline-flex items-center gap-1.5"><CalendarClock size={16} className="text-rose-500" />配信予約日時
            {!scheduledRequired && <span className="font-medium text-[color-mix(in_srgb,var(--text-primary)_55%,transparent)]">（空欄ならすぐに配信ルームを作ります・30日以内）</span>}
            {scheduledRequired && <span className="font-medium text-[color-mix(in_srgb,var(--text-primary)_55%,transparent)]">（30日以内）</span>}
          </span>
          <input type="datetime-local" value={scheduledAt} required={scheduledRequired}
            min={toLocalInput(new Date())} max={toLocalInput(new Date(Date.now() + 30 * 24 * 60 * 60_000))}
            onChange={(e) => onScheduledAtChange?.(e.target.value)}
            className={inputClass} aria-invalid={!!scheduledError} />
          {scheduledError && <span role="alert" className="mt-1 block text-sm font-bold text-rose-500">{scheduledError}</span>}
        </label>
      )}

      <div>
        <span className={labelClass}>カテゴリ</span>
        <div className="mt-2 flex flex-wrap gap-1.5" role="radiogroup" aria-label="カテゴリ">
          {LIVE_CATEGORIES.map((c) => (
            <button key={c} type="button" role="radio" aria-checked={category === c}
              onClick={() => setCategory(c)}
              className={`rounded-full border-2 px-3.5 py-1.5 text-sm font-bold transition ${
                category === c
                  ? "border-rose-600 bg-rose-600 text-white shadow-md shadow-rose-600/30"
                  : "border-[color-mix(in_srgb,var(--text-primary)_28%,transparent)] bg-[var(--bg-primary)] text-[var(--text-primary)] hover:border-rose-500"
              }`}>
              {c}
            </button>
          ))}
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <span className={labelClass}>サムネイル</span>
          <div className="relative mt-1.5 aspect-video overflow-hidden rounded-xl border-2 border-[color-mix(in_srgb,var(--text-primary)_25%,transparent)] bg-black">
            {thumbnailUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={thumbnailUrl} alt="サムネイル" className="h-full w-full object-cover" />
            ) : (
              <div className="flex h-full flex-col items-center justify-center gap-1 bg-gradient-to-br from-rose-900 via-neutral-900 to-indigo-950 text-white/85">
                <ImagePlus size={26} />
                <span className="text-xs font-bold">未設定</span>
              </div>
            )}
            {thumbnailUrl && (
              <button type="button" aria-label="サムネイルを外す" onClick={() => setThumbnailUrl(null)}
                className="absolute right-2 top-2 rounded-full bg-black/70 p-1.5 text-white">
                <X size={15} />
              </button>
            )}
          </div>
          <input ref={fileRef} type="file" accept="image/*" className="hidden"
            onChange={(e) => { const f = e.target.files?.[0]; if (f) void uploadThumbnail(f); e.target.value = ""; }} />
          <button type="button" disabled={uploading} onClick={() => fileRef.current?.click()}
            className="mt-2 inline-flex items-center gap-2 rounded-lg border-2 border-[color-mix(in_srgb,var(--text-primary)_30%,transparent)] bg-[var(--bg-primary)] px-3.5 py-2 text-sm font-bold text-[var(--text-primary)] transition hover:border-rose-500 disabled:opacity-50">
            {uploading ? <Loader2 size={16} className="animate-spin" /> : <ImagePlus size={16} />}
            {uploading ? "アップロード中…" : thumbnailUrl ? "画像を変える" : "画像を選ぶ"}
          </button>
          {uploadError && <p role="alert" className="mt-1.5 text-sm font-semibold text-rose-500">{uploadError}</p>}
        </div>

        <div className="grid content-start gap-4">
          <div>
            <span className={labelClass}>公開範囲</span>
            <div className="mt-1.5 grid grid-cols-2 gap-1.5" role="radiogroup" aria-label="公開範囲">
              {([
                { v: "public" as const, icon: <Globe size={16} />, label: "全体公開" },
                { v: "followers" as const, icon: <Lock size={16} />, label: "フォロワー限定" },
              ]).map((o) => (
                <button key={o.v} type="button" role="radio" aria-checked={visibility === o.v}
                  onClick={() => setVisibility(o.v)}
                  className={`inline-flex items-center justify-center gap-1.5 rounded-xl border-2 px-2 py-2.5 text-sm font-bold transition ${
                    visibility === o.v
                      ? "border-rose-600 bg-rose-600 text-white shadow-md shadow-rose-600/30"
                      : "border-[color-mix(in_srgb,var(--text-primary)_28%,transparent)] bg-[var(--bg-primary)] text-[var(--text-primary)] hover:border-rose-500"
                  }`}>
                  {o.icon}{o.label}
                </button>
              ))}
            </div>
          </div>
          <label className={labelClass}>
            タグ <span className="font-medium text-[color-mix(in_srgb,var(--text-primary)_55%,transparent)]">（空白区切り・最大5つ）</span>
            <input value={tagsText} onChange={(e) => setTagsText(e.target.value)} maxLength={120}
              className={inputClass} placeholder="例: 対戦 初見歓迎" />
          </label>
        </div>
      </div>

      <label className={labelClass}>
        説明
        <textarea maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)}
          className={`${inputClass} min-h-20 resize-y`} placeholder="配信の内容・ルール・参加方法など" />
      </label>

      <div className="grid gap-2 sm:grid-cols-2">
        <Toggle on={chatEnabled} onChange={setChatEnabled} icon={<MessageSquare size={19} />}
          label="コメント" sub={chatEnabled ? "視聴者がコメントできます" : "コメント欄を閉じます"} />
        <Toggle on={captionsDefault} onChange={setCaptionsDefault} icon={<Captions size={19} />}
          label="字幕の初期表示" sub={captionsDefault ? "開いたとき字幕ON" : "開いたとき字幕OFF"} />
        <Toggle on={archiveEnabled} onChange={setArchiveEnabled} icon={<Film size={19} />}
          label="アーカイブを残す" disabled={!archiveEditable}
          sub={!archiveEditable ? "配信開始後は変更できません" : archiveEnabled ? "配信の映像と音声を録画し、終了後に自分だけ再生できます" : "この配信は録画・保存しません"} />
      </div>

      <button disabled={busy || uploading || !title.trim() || !!scheduledError}
        className="rounded-xl bg-rose-600 px-6 py-3 text-[15px] font-extrabold text-white shadow-lg shadow-rose-600/30 transition hover:bg-rose-500 disabled:opacity-50">
        {busy ? "保存中…" : submitLabel}
      </button>
      {onCancelScheduled && (
        <button type="button" disabled={busy || cancelScheduledBusy} onClick={onCancelScheduled}
          className="rounded-xl border-2 border-rose-500/60 px-6 py-2.5 text-sm font-extrabold text-rose-500 transition hover:bg-rose-500/10 disabled:opacity-50">
          {cancelScheduledBusy ? "取り消し中…" : "この予約を取り消す"}
        </button>
      )}
    </form>
  );
}
