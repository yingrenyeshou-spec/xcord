"use client";
// 予約投稿の一覧（/scheduled）。予約の取り消し・編集もここから行う。
import useSWR from "swr";
import { useRef, useState } from "react";
import Link from "next/link";
import { CalendarClock, Pencil, Trash2, X } from "lucide-react";
import ExperiencePageHeader from "@/components/ExperiencePageHeader";

// 2026-11-23 0341 #16: !r.ok 時に throw し、SWR の error でエラー表示を出す
// (従来は { error } が data になり「予約中の投稿はありません」と誤表示された)。
const fetcher = async (url: string) => {
  const r = await fetch(url);
  if (!r.ok) {
    const err: any = new Error(`読み込みに失敗しました (${r.status})`);
    err.status = r.status;
    throw err;
  }
  return r.json();
};

const VISIBILITY_LABELS: Record<string, string> = {
  public: "公開",
  followers: "フォロワー",
  close: "親しい友達",
  self: "自分のみ",
};

// datetime-local input 用にローカル時刻へ変換する
// (toISOString は UTC になるためそのまま slice すると時差分ずれる)。
function toLocalInputValue(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function ScheduledPage() {
  const { data, error: scheduledError, mutate } = useSWR("/api/scheduled-posts", fetcher);
  const [cancelling, setCancelling] = useState<string | null>(null);
  const posts: any[] = data?.posts || [];

  // 2026-11-20 11:41 #24: 予約の編集モーダル。本文・日時・公開範囲・
  // 返信設定・センシティブを変更でき、PATCH /api/scheduled-posts/[id] で保存する。
  // 画像は編集対象外 (差し替え手段がないため UI に明記)、引用は外すだけ可。
  const [editing, setEditing] = useState<any | null>(null);
  const [editContent, setEditContent] = useState("");
  const [editScheduledAt, setEditScheduledAt] = useState("");
  const [editVisibility, setEditVisibility] = useState("public");
  const [editReplyPolicy, setEditReplyPolicy] = useState("everyone");
  const [editSensitive, setEditSensitive] = useState(false);
  const [editRemoveQuote, setEditRemoveQuote] = useState(false);
  const [editError, setEditError] = useState("");
  const [saving, setSaving] = useState(false);
  // 保存の二重送信ガード。state だけだと再描画前の連打を防げないため ref ロック。
  const savingRef = useRef(false);

  const openEdit = (p: any) => {
    setEditing(p);
    setEditContent(p.content || "");
    setEditScheduledAt(toLocalInputValue(p.scheduledAt));
    setEditVisibility(p.visibility || "public");
    setEditReplyPolicy(p.replyPolicy || "everyone");
    setEditSensitive(!!p.isSensitive);
    setEditRemoveQuote(false);
    setEditError("");
  };

  const saveEdit = async () => {
    if (!editing || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setEditError("");
    try {
      // 2026-11-23 19:41 #15: 日時を変更していない場合は scheduledAt を
      // 送らない (従来は既存値を必ず送り、期限切れの予約は日時を未来へ
      // 動かさない限り本文だけの編集も 400 で弾かれていた)。
      const scheduledAtChanged = editScheduledAt !== toLocalInputValue(editing.scheduledAt);
      const res = await fetch(`/api/scheduled-posts/${editing.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: editContent,
          ...(scheduledAtChanged ? { scheduledAt: editScheduledAt ? new Date(editScheduledAt).toISOString() : undefined } : {}),
          visibility: editVisibility,
          replyPolicy: editReplyPolicy,
          isSensitive: editSensitive,
          ...(editRemoveQuote ? { quotePostId: null } : {}),
        }),
      });
      const result = await res.json().catch(() => ({}));
      if (!res.ok) {
        setEditError(result.error || "保存に失敗しました");
        return;
      }
      setEditing(null);
      mutate();
    } catch {
      setEditError("保存に失敗しました");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const cancel = async (id: string) => {
    if (!confirm("この予約を取り消しますか？")) return;
    setCancelling(id);
    try {
      // 2026-11-20 19:41 #17: 取り消し失敗が無言だった (公開済み等で DELETE が
      // 404 でも何も出ない)。失敗時はトーストで知らせる (編集の saveEdit と同じ形)。
      const res = await fetch(`/api/scheduled-posts/${id}`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: data.error || "予約の取り消しに失敗しました。", kind: "discord" } }));
        return;
      }
      mutate();
    } catch {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "通信に失敗しました。", kind: "discord" } }));
    } finally {
      setCancelling(null);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="p-4 sm:p-6 space-y-3 w-full max-w-4xl mx-auto">
        <ExperiencePageHeader
          eyebrow="PUBLISH PLANNER"
          title="予約投稿"
          description="投稿する日時を決めて、あとから自動で公開。"
          icon={<CalendarClock size={21} />}
        >
          <div className="xc-experience-hero__stat">
            <span>予約中</span>
            <strong>{scheduledError ? "—" : posts.length}</strong>
          </div>
        </ExperiencePageHeader>
        <p className="text-sm text-muted">予約は30日先まで{!scheduledError && `、${posts.length}件予約中です`}</p>
        {scheduledError && (
          <div className="p-8 text-center text-muted animate-fade-in">
            <p>予約投稿を読み込めませんでした</p>
            <button onClick={() => mutate()} className="btn mt-4">再試行</button>
          </div>
        )}
        {!scheduledError && posts.length === 0 ? (
          <div className="text-center text-muted py-12">
            予約中の投稿はありません。
          </div>
        ) : (
          posts.map((p: any) => (
            <div key={p.id} className="card space-y-2">
              <div className="text-sm font-bold">
                {new Date(p.scheduledAt).toLocaleString("ja-JP", { month: "numeric", day: "numeric", weekday: "short", hour: "2-digit", minute: "2-digit" })}
              </div>
              {new Date(p.scheduledAt).getTime() < Date.now() && (
                // 2026-12-11 連続スイープ 1941 #9: 24 時間の文言は引用付きの行だけに出す。
                // 引用なしの遅れ (本文・画像なしの永久スキップやタイムアウト中の延期) は
                // 24 時間の引用クロックに載らないため、編集・取消を促す文言にする。
                <div className="text-xs text-amber-400">
                  {p.quotePostId
                    ? "公開が遅れています。引用元が見られなくなった場合、24時間後に引用を外して公開されます。"
                    : "公開が遅れています。編集するか、予約を取り消してください。"}
                </div>
              )}
              <div className="text-sm whitespace-pre-wrap break-words">{p.content}</div>
              {p.images?.length > 0 && <div className="text-xs text-muted">画像 {p.images.length}枚</div>}
              {p.quotePostId && <div className="text-xs text-muted">引用付き</div>}
              <div className="flex items-center justify-between">
                <span className="text-xs text-muted">
                  {VISIBILITY_LABELS[p.visibility] || "公開"}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    className="btn-ghost border border-app text-sm inline-flex items-center gap-1"
                    onClick={() => openEdit(p)}
                  >
                    <Pencil size={14} /> 編集
                  </button>
                  <button
                    className="btn-ghost border border-app text-sm text-red-400 inline-flex items-center gap-1"
                    onClick={() => cancel(p.id)}
                    disabled={cancelling === p.id}
                  >
                    <Trash2 size={14} /> 予約を取り消す
                  </button>
                </div>
              </div>
            </div>
          ))
        )}
        <Link href="/home" className="text-sm accent inline-block">ホームに戻る</Link>
      </div>

      {editing && (
        <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 p-4 pt-20" onClick={() => { if (!saving) setEditing(null); }}>
          <div className="card modal-panel w-full max-w-lg space-y-3 p-4" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <div className="font-bold">予約を編集</div>
              <button onClick={() => setEditing(null)} disabled={saving} className="text-muted hover:text-primary disabled:opacity-50" aria-label="閉じる"><X size={18} /></button>
            </div>
            <div>
              <label className="text-xs text-muted font-bold">本文</label>
              <textarea
                className="input w-full mt-1"
                rows={4}
                maxLength={500}
                value={editContent}
                onChange={(e) => setEditContent(e.target.value)}
              />
              <div className="text-right text-xs text-muted">{editContent.length}/500</div>
            </div>
            <div>
              <label className="text-xs text-muted font-bold">予約日時</label>
              <input
                type="datetime-local"
                className="input w-full mt-1"
                value={editScheduledAt}
                min={toLocalInputValue(new Date(Date.now() + 60_000).toISOString())}
                max={toLocalInputValue(new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString())}
                onChange={(e) => setEditScheduledAt(e.target.value)}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs text-muted font-bold">公開範囲</label>
                <select className="input w-full mt-1" value={editVisibility} onChange={(e) => setEditVisibility(e.target.value)}>
                  <option value="public">公開</option>
                  <option value="followers">フォロワー</option>
                  <option value="close">親しい友達</option>
                  <option value="self">自分のみ</option>
                </select>
              </div>
              <div>
                <label className="text-xs text-muted font-bold">返信できる人</label>
                <select className="input w-full mt-1" value={editReplyPolicy} onChange={(e) => setEditReplyPolicy(e.target.value)}>
                  <option value="everyone">全員が返信可能</option>
                  <option value="following">フォロー中のアカウント</option>
                  <option value="mentioned">メンションされたアカウント</option>
                </select>
              </div>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={editSensitive} onChange={(e) => setEditSensitive(e.target.checked)} />
              センシティブな内容を含む
            </label>
            {editing.images?.length > 0 && (
              <div className="text-xs text-muted">画像 {editing.images.length}枚付き：画像の差し替えはできません。画像を変更したい場合は取り消して作り直してください。</div>
            )}
            {editing.quotePostId && (
              <div className="space-y-1">
                <div className="text-xs text-muted">引用付きの予約です。引用先の変更はできません。</div>
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={editRemoveQuote} onChange={(e) => setEditRemoveQuote(e.target.checked)} />
                  引用を外す
                </label>
              </div>
            )}
            {editError && <div className="text-sm text-red-400">{editError}</div>}
            {/* 2026-12-08 0341 #9: 日時が空でも保存できる (日時は変更されない)。従来はボタンが無言で無効だった。 */}
            {!editScheduledAt && (
              <div className="text-xs text-muted">日時が空の場合は日時は変更されず、本文などだけ保存されます。</div>
            )}
            <div className="flex justify-end gap-2">
              <button className="btn-ghost border border-app text-sm" onClick={() => setEditing(null)} disabled={saving}>キャンセル</button>
              <button className="px-3 py-1.5 text-sm rounded accent-bg text-white disabled:opacity-50" onClick={saveEdit} disabled={saving}>保存する</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
