"use client";

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useState } from "react";
import { Radio, RefreshCw, Users, Video } from "lucide-react";

type Stream = {
  id: string; title: string; description: string | null; startedAt: string | null;
  viewerCount: number; messageCount: number;
  creator: { username: string; displayName: string | null; avatarUrl: string | null; isVerified: boolean };
};

export default function LiveIndex() {
  const [streams, setStreams] = useState<Stream[]>([]);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [visibility, setVisibility] = useState<"public" | "followers">("public");
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const [missingEnv, setMissingEnv] = useState<string[]>([]);

  const refresh = useCallback(async () => {
    setError("");
    try {
      const response = await fetch("/api/live/rooms", { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "配信一覧を取得できませんでした");
      setStreams(data.streams || []); setMissingEnv(data.missingEnv || []);
    } catch (e) { setError(e instanceof Error ? e.message : "通信に失敗しました"); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 30000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  async function createStream(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setCreating(true); setError("");
    try {
      const response = await fetch("/api/live/rooms", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, description, visibility }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "配信を開始できませんでした");
      window.location.assign(`/live/${data.id}`);
    } catch (e) { setError(e instanceof Error ? e.message : "通信に失敗しました"); }
    finally { setCreating(false); }
  }

  return <main className="mx-auto w-full max-w-6xl px-4 py-8">
    <header className="mb-8 flex flex-wrap items-center justify-between gap-4">
      <div><p className="mb-2 flex items-center gap-2 text-sm font-semibold text-rose-500"><Radio size={16}/> XCORD LIVE</p>
        <h1 className="text-3xl font-bold">ライブ配信</h1>
        <p className="mt-2 text-sm text-muted-foreground">ゲームやコミュニティの様子をリアルタイムで共有できます。</p></div>
      <button onClick={() => void refresh()} className="inline-flex items-center gap-2 rounded-lg border px-4 py-2 text-sm" aria-label="一覧を更新"><RefreshCw size={16}/>更新</button>
    </header>

    {missingEnv.length > 0 && <section role="alert" className="mb-8 rounded-2xl border border-amber-500/50 bg-amber-500/10 p-5 text-sm">
      <p className="font-semibold">ライブ配信はまだ使えません（配信サーバー未設定）</p>
      <p className="mt-1 text-muted-foreground">管理者がRenderに次の環境変数を設定すると使えるようになります：{missingEnv.join(" / ")}。LiveKit Cloudでプロジェクトを作り、URLとAPIキー・シークレットを入れてください。OBS配信も同じ設定で使えます。</p>
    </section>}
    <section className="mb-8 rounded-2xl border bg-card p-5">
      <h2 className="mb-4 flex items-center gap-2 text-lg font-semibold"><Video size={19}/>配信を始める</h2>
      <form onSubmit={createStream} className="grid gap-3 md:grid-cols-2">
        <label className="text-sm">タイトル
          <input required maxLength={100} value={title} onChange={e => setTitle(e.target.value)} className="mt-1 w-full rounded-lg border bg-background px-3 py-2" placeholder="配信タイトル" />
        </label>
        <label className="text-sm">公開範囲
          <select value={visibility} onChange={e => setVisibility(e.target.value as "public" | "followers")} className="mt-1 w-full rounded-lg border bg-background px-3 py-2">
            <option value="public">全体公開</option><option value="followers">フォロワー限定</option>
          </select>
        </label>
        <label className="text-sm md:col-span-2">説明（任意）
          <textarea maxLength={500} value={description} onChange={e => setDescription(e.target.value)} className="mt-1 min-h-20 w-full rounded-lg border bg-background px-3 py-2" placeholder="配信内容" />
        </label>
        <div className="flex items-center justify-between gap-3 md:col-span-2"><span aria-live="polite" className="text-sm text-destructive">{error}</span><button disabled={creating || !title.trim()} className="rounded-lg bg-primary px-5 py-2 font-medium text-primary-foreground disabled:opacity-50">{creating ? "準備中…" : "配信ルームを作成"}</button></div>
      </form>
    </section>

    <section>
      <h2 className="mb-4 text-xl font-bold">配信中</h2>
      {loading ? <p className="py-10 text-center text-muted-foreground">読み込み中…</p> : streams.length === 0 ? <p className="rounded-xl border py-12 text-center text-muted-foreground">現在配信中のライブはありません。</p> :
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{streams.map(stream => <Link key={stream.id} href={`/live/${stream.id}`} className="overflow-hidden rounded-xl border transition hover:border-primary">
          <div className="flex aspect-video items-center justify-center bg-neutral-950 text-rose-500"><Radio size={38}/></div>
          <div className="p-4"><p className="mb-1 text-xs font-bold text-rose-500">LIVE</p><h3 className="truncate font-semibold">{stream.title}</h3>
            <p className="mt-1 text-sm text-muted-foreground">{stream.creator.displayName || stream.creator.username}</p>
            <div className="mt-3 flex items-center gap-4 text-xs text-muted-foreground"><span className="flex items-center gap-1"><Users size={14}/>{stream.viewerCount}</span><span>チャット {stream.messageCount}</span></div>
          </div></Link>)}</div>}
    </section>
  </main>;
}
