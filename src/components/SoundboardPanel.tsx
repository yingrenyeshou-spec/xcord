"use client";
import { useRef, useState } from "react";
import useSWR from "swr";
import { Loader2, Plus, Trash2, Upload, Volume2, X } from "lucide-react";

type Sound = {
  id: string;
  name: string;
  audioUrl: string;
  emoji: string | null;
  createdAt: string;
};

const fetcher = (url: string) => fetch(url).then((r) => r.json());
const MAX_NAME_LENGTH = 32;
const MAX_SOUNDS = 8;
// 2026-12-13 1341 #16: 登録APIと同じ長さ上限。アップロード前に
// loadedmetadata で測り、登録時に durationSec として申告する。
const MAX_SOUND_SECONDS = 5;

function measureAudioDurationSec(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const audio = new Audio();
    let settled = false;
    // 2026-12-13 連続スイープ 2141 #52: loadedmetadata も error も来ない
    // ファイルで無言ハングしないよう、10秒で測定不能として打ち切る。
    const timer = window.setTimeout(() => done(null), 10_000);
    const done = (value: number | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      URL.revokeObjectURL(url);
      resolve(value);
    };
    audio.onloadedmetadata = () => done(Number.isFinite(audio.duration) ? audio.duration : null);
    audio.onerror = () => done(null);
    audio.src = url;
  });
}

function toast(text: string) {
  window.dispatchEvent(new CustomEvent("app:toast", { detail: { text } }));
}

// ボイスチャンネル参加中に表示するサウンドボード (Discord 相当)。
// 効果音ボタン (絵文字 + 名前) を押すと、そのチャンネルの参加者全員に鳴る。
// 追加・削除はサーバーのオーナー / MANAGE_EMOJIS 権限のメンバーのみ。
export default function SoundboardPanel({ serverId, channelId }: { serverId: string; channelId: string }) {
  const { data, mutate } = useSWR<{ sounds: Sound[]; canManage: boolean }>(
    `/api/servers/${serverId}/sounds`,
    fetcher
  );
  const sounds = data?.sounds ?? [];
  const canManage = data?.canManage ?? false;

  const [showAdd, setShowAdd] = useState(false);
  const [name, setName] = useState("");
  const [emoji, setEmoji] = useState("");
  const [audioUrl, setAudioUrl] = useState("");
  // 2026-12-13 1341 #16: 選択ファイルの長さ (秒)。登録時に申告する。
  const [durationSec, setDurationSec] = useState<number | null>(null);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const play = async (sound: Sound) => {
    setPlayingId(sound.id);
    try {
      const res = await fetch(`/api/servers/${serverId}/sounds/${sound.id}/play`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channelId }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        toast(d.error || "再生できませんでした");
      }
    } catch {
      toast("再生できませんでした");
    } finally {
      setTimeout(() => setPlayingId((v) => (v === sound.id ? null : v)), 600);
    }
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    // 2026-12-13 1341 #16: アップロード前に長さを測る。5秒超・測定不能は
    // 登録できないため、アップロード自体を行わない。
    const measured = await measureAudioDurationSec(file);
    if (measured === null) {
      toast("音声の長さを確認できませんでした。別のファイルを選択してください");
      return;
    }
    if (measured > MAX_SOUND_SECONDS) {
      toast(`サウンドは${MAX_SOUND_SECONDS}秒以内の音声にしてください`);
      return;
    }
    setUploading(true);
    try {
      const form = new FormData();
      form.append("file", file, file.name);
      // /api/upload の許可フォルダに "sounds" は無いため、サーバー関連の "channels" を使う。
      form.append("folder", "channels");
      const res = await fetch("/api/upload", { method: "POST", body: form });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || "アップロードに失敗しました");
      setAudioUrl(d.url as string);
      setDurationSec(measured);
      if (!name) setName(file.name.replace(/\.[^.]+$/, "").slice(0, MAX_NAME_LENGTH));
    } catch (e) {
      toast(e instanceof Error ? e.message : "アップロードに失敗しました");
    } finally {
      setUploading(false);
    }
  };

  const save = async () => {
    if (!name.trim() || !audioUrl || durationSec === null) return;
    setSaving(true);
    try {
      const res = await fetch(`/api/servers/${serverId}/sounds`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim(), audioUrl, emoji: emoji.trim() || undefined, durationSec }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || "追加できませんでした");
      setName("");
      setEmoji("");
      setAudioUrl("");
      setDurationSec(null);
      setShowAdd(false);
      await mutate();
    } catch (e) {
      toast(e instanceof Error ? e.message : "追加できませんでした");
    } finally {
      setSaving(false);
    }
  };

  const remove = async (sound: Sound) => {
    if (!window.confirm(`「${sound.name}」を削除しますか？`)) return;
    // 2026-12-13 連続スイープ 2141 #52: fetch の reject を無言にしない。
    try {
      const res = await fetch(`/api/servers/${serverId}/sounds/${sound.id}`, { method: "DELETE" });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        toast(d.error || "削除できませんでした");
        return;
      }
    } catch {
      toast("削除できませんでした");
      return;
    }
    try {
      await mutate();
    } catch {}
  };

  return (
    <div className="px-4 pb-4">
      <div className="rounded-lg bg-secondary border border-app p-3">
        <div className="flex items-center gap-2 mb-2">
          <Volume2 size={16} className="text-muted shrink-0" />
          <span className="font-bold text-sm">サウンドボード</span>
          <span className="text-xs text-muted">
            {sounds.length}/{MAX_SOUNDS}
          </span>
          {canManage && (
            <button
              onClick={() => setShowAdd((v) => !v)}
              className="ml-auto text-xs px-2 py-1 rounded bg-tertiary hover:bg-tertiary/70 flex items-center gap-1"
              title="効果音を追加"
            >
              {showAdd ? <X size={13} /> : <Plus size={13} />}
              {showAdd ? "閉じる" : "追加"}
            </button>
          )}
        </div>

        {sounds.length === 0 ? (
          <p className="text-xs text-muted">
            まだ効果音がありません{canManage ? "。「追加」から音声ファイル (mp3 / m4a / webm / ogg / wav) を登録できます。" : ""}
          </p>
        ) : (
          <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
            {sounds.map((s) => (
              <div key={s.id} className="relative group">
                <button
                  onClick={() => void play(s)}
                  className={`w-full rounded-lg bg-tertiary hover:bg-tertiary/70 border border-app px-2 py-2 flex flex-col items-center gap-1 min-w-0 ${
                    playingId === s.id ? "ring-2 ring-violet-400" : ""
                  }`}
                  title={`${s.name} を鳴らす`}
                >
                  <span className="text-lg leading-none">{s.emoji || "🔊"}</span>
                  <span className="text-xs truncate w-full text-center">{s.name}</span>
                </button>
                {canManage && (
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      void remove(s);
                    }}
                    className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-red-500 text-white flex items-center justify-center opacity-80 hover:opacity-100"
                    title="削除"
                    aria-label={`${s.name} を削除`}
                  >
                    <Trash2 size={11} />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        {canManage && showAdd && (
          <div className="mt-3 pt-3 border-t border-app space-y-2">
            <div className="flex gap-2">
              <input
                value={name}
                onChange={(e) => setName(e.target.value.slice(0, MAX_NAME_LENGTH))}
                placeholder="名前 (例: ドラムロール)"
                className="flex-1 min-w-0 bg-primary border border-app rounded px-2 py-1.5 text-sm"
              />
              <input
                value={emoji}
                onChange={(e) => setEmoji(e.target.value.slice(0, 8))}
                placeholder="絵文字"
                className="w-20 bg-primary border border-app rounded px-2 py-1.5 text-sm text-center"
              />
            </div>
            <input
              ref={fileRef}
              type="file"
              accept="audio/*"
              className="hidden"
              onChange={(e) => void onFile(e.target.files?.[0])}
            />
            <div className="flex items-center gap-2">
              <button
                onClick={() => fileRef.current?.click()}
                disabled={uploading}
                className="text-xs px-2 py-1.5 rounded bg-tertiary hover:bg-tertiary/70 flex items-center gap-1 disabled:opacity-60"
              >
                {uploading ? <Loader2 size={13} className="animate-spin" /> : <Upload size={13} />}
                {uploading ? "アップロード中…" : audioUrl ? "音声を変更" : "音声ファイルを選択"}
              </button>
              {audioUrl && <span className="text-xs text-emerald-400">アップロード済み</span>}
            </div>
            {audioUrl && (
              <audio src={audioUrl} controls preload="none" className="w-full h-8" />
            )}
            <button
              onClick={() => void save()}
              disabled={!name.trim() || !audioUrl || saving}
              className="btn w-full text-sm disabled:opacity-60"
            >
              {saving ? "追加中…" : "サウンドを追加"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
