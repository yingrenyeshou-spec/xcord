"use client";
// サーバーの予定イベント一覧＋作成＋参加表明（サーバーヘッダーのカレンダーから開く）。
import { useState } from "react";
import useSWR from "swr";
import { Calendar, MapPin, Trash2 } from "lucide-react";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

// datetime-local 用のローカル時刻文字列（YYYY-MM-DDTHH:mm）。
// toISOString() は UTC になるため、min に使うと日本時間で 9 時間ずれる。
function toLocalInputValue(d: Date) {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function isLive(ev: any) {
  const now = Date.now();
  const start = new Date(ev.startsAt).getTime();
  const end = ev.endsAt ? new Date(ev.endsAt).getTime() : start + 2 * 60 * 60 * 1000;
  return now >= start && now < end;
}

export default function ServerEventsPanel({ serverId, voiceChannels, canCreate }: { serverId: string; voiceChannels: any[]; canCreate: boolean }) {
  const { data, mutate } = useSWR(`/api/servers/${serverId}/events`, fetcher);
  const events: any[] = data?.events || [];
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [startsAt, setStartsAt] = useState("");
  const [endsAt, setEndsAt] = useState("");
  const [channelId, setChannelId] = useState("");
  const [saving, setSaving] = useState(false);

  const create = async () => {
    if (!name.trim() || !startsAt || saving) return;
    setSaving(true);
    const res = await fetch(`/api/servers/${serverId}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: name.trim(), description: description.trim() || null, startsAt: new Date(startsAt).toISOString(), endsAt: endsAt ? new Date(endsAt).toISOString() : null, channelId: channelId || null }),
    });
    const json = await res.json().catch(() => ({}));
    setSaving(false);
    if (res.ok) {
      setName(""); setDescription(""); setStartsAt(""); setEndsAt(""); setChannelId(""); setShowForm(false);
      mutate();
    } else {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: json.error || "イベントの作成に失敗しました。", kind: "discord" } }));
    }
  };

  const rsvp = async (eventId: string, status: string | null) => {
    if (status === null) {
      await fetch(`/api/servers/${serverId}/events/${eventId}/rsvp`, { method: "DELETE" });
    } else {
      await fetch(`/api/servers/${serverId}/events/${eventId}/rsvp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
    }
    mutate();
  };

  const remove = async (eventId: string) => {
    if (!confirm("このイベントを削除しますか？")) return;
    try {
      const res = await fetch(`/api/servers/${serverId}/events/${eventId}`, { method: "DELETE" });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: json.error || "イベントの削除に失敗しました。", kind: "discord" } }));
        return;
      }
      mutate();
    } catch {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "イベントの削除に失敗しました。通信環境を確認してください", kind: "discord" } }));
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div className="font-bold flex items-center gap-2"><Calendar size={16} /> サーバーイベント</div>
        {canCreate && (
          <button className="text-xs accent" onClick={() => setShowForm((v) => !v)}>{showForm ? "閉じる" : "+ 作成"}</button>
        )}
      </div>

      {showForm && (
        <div className="space-y-2 border border-app rounded-lg p-3">
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={100} placeholder="イベント名（例：ゲーム大会）" />
          <textarea className="input min-h-[60px]" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} placeholder="説明（任意）" />
          <label className="block text-xs text-muted">開始日時
            <input type="datetime-local" className="input mt-1" value={startsAt} min={toLocalInputValue(new Date(Date.now() + 60_000))} onChange={(e) => setStartsAt(e.target.value)} />
          </label>
          <label className="block text-xs text-muted">終了日時（任意）
            <input type="datetime-local" className="input mt-1" value={endsAt} min={startsAt || undefined} onChange={(e) => setEndsAt(e.target.value)} />
          </label>
          {voiceChannels.length > 0 && (
            <label className="block text-xs text-muted">ボイスチャンネル（任意）
              <select className="input mt-1" value={channelId} onChange={(e) => setChannelId(e.target.value)}>
                <option value="">指定しない</option>
                {voiceChannels.map((c: any) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </label>
          )}
          <div className="flex justify-end">
            <button className="btn text-sm" onClick={create} disabled={!name.trim() || !startsAt || saving}>イベントを作成</button>
          </div>
        </div>
      )}

      {events.length === 0 ? (
        <div className="text-muted text-sm">予定されているイベントはありません。</div>
      ) : (
        events.map((ev: any) => (
          <div key={ev.id} className="border border-app rounded-lg p-3 space-y-1.5">
            <div className="flex items-start justify-between gap-2">
              <div className="font-medium break-words">{ev.name}</div>
              {isLive(ev) && <span className="text-[11px] font-bold text-emerald-400 shrink-0">開催中</span>}
            </div>
            <div className="text-xs text-muted">
              {new Date(ev.startsAt).toLocaleString("ja-JP", { month: "numeric", day: "numeric", weekday: "short", hour: "2-digit", minute: "2-digit" })}
              {ev.endsAt && ` 〜 ${new Date(ev.endsAt).toLocaleString("ja-JP", { hour: "2-digit", minute: "2-digit" })}`}
            </div>
            {ev.channelName && <div className="text-xs text-muted inline-flex items-center gap-1"><MapPin size={12} /> {ev.channelName}</div>}
            {ev.description && <div className="text-sm text-muted break-words">{ev.description}</div>}
            <div className="text-xs text-muted">作成者: {ev.createdBy?.displayName || ev.createdBy?.username} · 行く {ev.counts.going}人 · 興味あり {ev.counts.interested}人</div>
            <div className="flex items-center gap-2 pt-1">
              <button
                className={`px-2 py-1 rounded text-xs border border-app ${ev.myStatus === "going" ? "accent-bg text-white" : "hover:bg-tertiary"}`}
                onClick={() => rsvp(ev.id, ev.myStatus === "going" ? null : "going")}
              >行く</button>
              <button
                className={`px-2 py-1 rounded text-xs border border-app ${ev.myStatus === "interested" ? "accent-bg text-white" : "hover:bg-tertiary"}`}
                onClick={() => rsvp(ev.id, ev.myStatus === "interested" ? null : "interested")}
              >興味あり</button>
              {ev.canDelete && (
                <button className="ml-auto text-muted hover:text-red-400" title="イベントを削除" onClick={() => remove(ev.id)}>
                  <Trash2 size={14} />
                </button>
              )}
            </div>
          </div>
        ))
      )}
    </div>
  );
}
