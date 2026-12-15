"use client";

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { Room, RoomEvent, Track } from "livekit-client";
import { ArrowLeft, Camera, CameraOff, Mic, MicOff, Radio, Send, Users, Monitor } from "lucide-react";

type Message = { id: string; content: string; createdAt: string; user: { id: string; username: string; displayName: string | null } };
type Stream = { id: string; title: string; description: string | null; status: string; viewerCount: number; creator: { id: string; username: string; displayName: string | null } };

export default function LiveRoomClient({ streamId }: { streamId: string }) {
  const videoRef = useRef<HTMLDivElement>(null);
  const roomRef = useRef<Room | null>(null);
  const [stream, setStream] = useState<Stream | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [chat, setChat] = useState("");
  const [isHost, setIsHost] = useState(false);
  const [connected, setConnected] = useState(false);
  const [cameraOn, setCameraOn] = useState(false);
  const [micOn, setMicOn] = useState(false);
  const [screenShareOn, setScreenShareOn] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch(`/api/live/rooms/${streamId}`, { cache: "no-store" });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "配信を取得できませんでした");
    setStream(data);
    setIsHost(Boolean(data.isHost));
    return data as Stream;
  }, [streamId]);

  const loadChat = useCallback(async () => {
    const res = await fetch(`/api/live/rooms/${streamId}/chat`, { cache: "no-store" });
    const data = await res.json();
    if (res.ok) setMessages(data.messages || []);
  }, [streamId]);

  useEffect(() => {
    let alive = true;
    void (async () => { try { const s = await load(); if (alive && s.status === "live") await loadChat(); } catch (e) { if (alive) setError(e instanceof Error ? e.message : "読み込みに失敗しました"); } })();
    return () => { alive = false; roomRef.current?.disconnect(); roomRef.current = null; };
  }, [load, loadChat]);

  async function join() {
    if (busy) return;
    setBusy(true); setError("");
    try {
      const tokenResponse = await fetch(`/api/live/rooms/${streamId}/token`, { method: "POST" });
      const tokenData = await tokenResponse.json();
      if (!tokenResponse.ok) throw new Error(tokenData.error || "配信に接続できませんでした");
      const room = new Room({ adaptiveStream: true, dynacast: true });
      roomRef.current = room;
      room.on(RoomEvent.TrackSubscribed, (track) => {
        const element = track.attach();
        element.className = track.kind === "video" ? `absolute inset-0 h-full w-full object-contain ${track.source === Track.Source.ScreenShare ? "z-10" : "z-0"}` : "sr-only";
        videoRef.current?.appendChild(element);
      });
      room.on(RoomEvent.LocalTrackPublished, (publication) => {
        const track = publication.track;
        // Do not play the host's microphone back locally; attach only camera or shared screen.
        if (!track || track.kind !== "video" || !videoRef.current) return;
        const element = track.attach();
        element.className = `absolute inset-0 h-full w-full object-contain ${publication.source === Track.Source.ScreenShare ? "z-10" : "z-0"}`;
        videoRef.current.appendChild(element);
      });
      room.on(RoomEvent.TrackUnsubscribed, (track) => { track.detach().forEach(element => element.remove()); });
      room.on(RoomEvent.LocalTrackUnpublished, (publication) => { if (publication.source === Track.Source.ScreenShare) setScreenShareOn(false); });
      room.on(RoomEvent.DataReceived, (payload) => {
        try {
          const event = JSON.parse(new TextDecoder().decode(payload));
          if (event.type === "chat" && event.message?.deleted) setMessages(prev => prev.filter(m => m.id !== event.message.id));
          else if (event.type === "chat" && event.message) setMessages(prev => prev.some(m => m.id === event.message.id) ? prev : [...prev, event.message].slice(-100));
          if (event.type === "delete" && event.messageId) setMessages(prev => prev.filter(m => m.id !== event.messageId));
        } catch { /* ignore malformed realtime packet */ }
      });
      room.on(RoomEvent.ParticipantConnected, () => setStream(s => s ? { ...s, viewerCount: s.viewerCount + 1 } : s));
      room.on(RoomEvent.ParticipantDisconnected, () => setStream(s => s ? { ...s, viewerCount: Math.max(0, s.viewerCount - 1) } : s));
      await room.connect(tokenData.url, tokenData.token);
      setConnected(true);
      if (isHost) {
        await room.localParticipant.setCameraEnabled(true);
        await room.localParticipant.setMicrophoneEnabled(true);
        setCameraOn(true); setMicOn(true);
        const statusResponse = await fetch(`/api/live/rooms/${streamId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: "live" }) });
        const statusData = await statusResponse.json().catch(() => ({}));
        if (!statusResponse.ok) throw new Error(statusData.error || "配信を開始できませんでした");
        setStream(s => s ? { ...s, status: "live" } : s);
      }
    } catch (e) { roomRef.current?.disconnect(); roomRef.current = null; setConnected(false); setError(e instanceof Error ? e.message : "接続に失敗しました"); }
    finally { setBusy(false); }
  }

  async function endStream() {
    setBusy(true);
    try {
      const response = await fetch(`/api/live/rooms/${streamId}`, { method: "DELETE" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "配信を終了できませんでした");
      roomRef.current?.disconnect(); roomRef.current = null; setConnected(false); setStream(s => s ? { ...s, status: "ended" } : s);
    } catch (e) { setError(e instanceof Error ? e.message : "配信を終了できませんでした"); }
    finally { setBusy(false); }
  }

  async function sendChat(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = chat.trim();
    if (!body) return;
    const res = await fetch(`/api/live/rooms/${streamId}/chat`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: body }) });
    const data = await res.json();
    if (!res.ok) { setError(data.error || "コメントを送信できませんでした"); return; }
    setMessages(prev => prev.some(m => m.id === data.message.id) ? prev : [...prev, data.message].slice(-100));
    setChat("");
  }

  if (error && !stream) return <main className="mx-auto max-w-4xl p-6"><p role="alert">{error}</p><Link href="/live" className="mt-4 inline-flex items-center gap-2"><ArrowLeft size={16}/>配信一覧へ</Link></main>;
  if (!stream) return <main className="p-10 text-center">読み込み中…</main>;

  return <main className="mx-auto max-w-7xl px-4 py-6">
    <Link href="/live" className="mb-5 inline-flex items-center gap-2 text-sm text-muted-foreground"><ArrowLeft size={16}/>配信一覧</Link>
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
      <section className="min-w-0">
        <div ref={videoRef} className="relative flex aspect-video items-center justify-center overflow-hidden rounded-xl bg-black text-center text-white">
          {!connected && <div><Radio className="mx-auto mb-3 text-rose-500" size={40}/><p>{stream.status === "ended" ? "この配信は終了しました" : "ライブ映像は接続後に表示されます"}</p></div>}
        </div>
        <h1 className="mt-4 text-2xl font-bold">{stream.title}</h1>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground"><span>{stream.creator.displayName || stream.creator.username}</span><span className="flex items-center gap-1"><Users size={16}/>{stream.viewerCount} 人</span></div>
        {stream.description && <p className="mt-3 whitespace-pre-wrap text-sm">{stream.description}</p>}
        {error && <p role="alert" className="mt-3 text-sm text-destructive">{error}</p>}
        <div className="mt-5 flex flex-wrap gap-2">
          {!connected && stream.status !== "ended" && <button disabled={busy} onClick={() => void join()} className="rounded-lg bg-primary px-4 py-2 font-medium text-primary-foreground">{busy ? "接続中…" : isHost ? "カメラとマイクを開始" : "視聴する"}</button>}
          {connected && isHost && <>
            <button onClick={async () => { const next = !cameraOn; await roomRef.current?.localParticipant.setCameraEnabled(next); setCameraOn(next); }} className="inline-flex items-center gap-2 rounded-lg border px-3 py-2">{cameraOn ? <Camera size={16}/> : <CameraOff size={16}/>}カメラ</button>
            <button onClick={async () => { const next = !micOn; await roomRef.current?.localParticipant.setMicrophoneEnabled(next); setMicOn(next); }} className="inline-flex items-center gap-2 rounded-lg border px-3 py-2">{micOn ? <Mic size={16}/> : <MicOff size={16}/>}マイク</button>
            <button onClick={async () => {
              try {
                const next = !screenShareOn;
                await roomRef.current?.localParticipant.setScreenShareEnabled(next);
                setScreenShareOn(next);
                setError("");
              } catch (e) {
                setError(e instanceof Error ? e.message : "画面共有を開始できませんでした");
              }
            }} className="inline-flex items-center gap-2 rounded-lg border px-3 py-2"><Monitor size={16}/>{screenShareOn ? "画面共有を停止" : "画面を共有"}</button>
            <button disabled={busy} onClick={() => void endStream()} className="rounded-lg bg-rose-600 px-4 py-2 text-white">配信を終了</button>
          </>}
          {connected && !isHost && <button onClick={() => { roomRef.current?.startAudio(); }} className="rounded-lg border px-3 py-2">音声を有効にする</button>}
        </div>
      </section>
      <aside className="flex min-h-[420px] flex-col rounded-xl border">
        <h2 className="border-b p-4 font-semibold">ライブチャット <span className="font-normal text-muted-foreground">({messages.length})</span></h2>
        <div className="flex-1 space-y-3 overflow-y-auto p-4" aria-live="polite">{messages.map(m => <article key={m.id} className="text-sm"><p><strong>{m.user.displayName || m.user.username}</strong><span className="ml-2 text-xs text-muted-foreground">{new Date(m.createdAt).toLocaleTimeString()}</span></p><p className="break-words">{m.content}</p></article>)}{messages.length === 0 && <p className="text-sm text-muted-foreground">コメントはまだありません。</p>}</div>
        <form onSubmit={sendChat} className="flex gap-2 border-t p-3"><input value={chat} onChange={e => setChat(e.target.value)} maxLength={500} className="min-w-0 flex-1 rounded-lg border bg-background px-3 py-2 text-sm" placeholder="コメントを書く" aria-label="コメント"/><button disabled={!chat.trim()} aria-label="送信" className="rounded-lg bg-primary p-2 text-primary-foreground disabled:opacity-50"><Send size={17}/></button></form>
      </aside>
    </div>
  </main>;
}
