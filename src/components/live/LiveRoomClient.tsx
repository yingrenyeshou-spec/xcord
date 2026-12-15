"use client";

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { Room, RoomEvent, Track } from "livekit-client";
import { ArrowLeft, Camera, CameraOff, Captions, CaptionsOff, Copy, Mic, MicOff, Radio, Send, Users, Monitor } from "lucide-react";
import { CAPTION_SIZES, captionDisplayMs, cleanCaptionText, splitCaptionLines, type CaptionSizeId } from "@/lib/liveCaptions";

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
  const [captionFinal, setCaptionFinal] = useState("");
  const [captionInterim, setCaptionInterim] = useState("");
  const [captionsOn, setCaptionsOn] = useState(true);
  const [captionSize, setCaptionSize] = useState<CaptionSizeId>("m");
  const [captioning, setCaptioning] = useState(false);
  const [obs, setObs] = useState<{ url: string | null; streamKey: string | null } | null>(null);
  const [obsBusy, setObsBusy] = useState(false);
  const recognitionRef = useRef<any>(null);
  const captionTimerRef = useRef<number | null>(null);
  const captionSeqRef = useRef(0);
  const lastCaptionSeqRef = useRef(0);
  const lastInterimSentRef = useRef(0);
  const recognitionRestartRef = useRef<{ timer: number | null; failures: number }>({ timer: null, failures: 0 });

  useEffect(() => {
    const saved = window.localStorage.getItem("xcord-live-caption-size");
    if (saved && CAPTION_SIZES.some(s => s.id === saved)) setCaptionSize(saved as CaptionSizeId);
  }, []);

  const showCaption = useCallback((finalText: string, interimText: string) => {
    if (finalText) {
      setCaptionFinal(finalText);
      if (captionTimerRef.current) window.clearTimeout(captionTimerRef.current);
      captionTimerRef.current = window.setTimeout(() => setCaptionFinal(""), captionDisplayMs(finalText));
    }
    setCaptionInterim(interimText);
  }, []);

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
    return () => { alive = false; if (recognitionRestartRef.current.timer) window.clearTimeout(recognitionRestartRef.current.timer); recognitionRef.current?.stop(); recognitionRef.current = null; roomRef.current?.disconnect(); roomRef.current = null; };
  }, [load, loadChat]);

  async function join(mode: "browser" | "obs" = "browser") {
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
          if (event.type === "caption") {
            // 順序が入れ替わった古い字幕は捨てる
            const seq = typeof event.seq === "number" ? event.seq : 0;
            if (seq && seq < lastCaptionSeqRef.current) return;
            if (seq) lastCaptionSeqRef.current = seq;
            const finalText = typeof event.final === "string" ? event.final.slice(0, 200) : (typeof event.text === "string" ? event.text.slice(0, 200) : "");
            const interimText = typeof event.interim === "string" ? event.interim.slice(0, 200) : "";
            showCaption(finalText, interimText);
          }
        } catch { /* ignore malformed realtime packet */ }
      });
      room.on(RoomEvent.ParticipantConnected, () => setStream(s => s ? { ...s, viewerCount: s.viewerCount + 1 } : s));
      room.on(RoomEvent.ParticipantDisconnected, () => setStream(s => s ? { ...s, viewerCount: Math.max(0, s.viewerCount - 1) } : s));
      await room.connect(tokenData.url, tokenData.token);
      setConnected(true);
      if (isHost && mode === "browser") {
        // Camera/mic denial must not kill the stream: fall back step by step.
        let cam = false, mic = false; const notes: string[] = [];
        try { await room.localParticipant.setCameraEnabled(true); cam = true; } catch { notes.push("カメラを使えませんでした"); }
        try { await room.localParticipant.setMicrophoneEnabled(true); mic = true; } catch { notes.push("マイクを使えませんでした"); }
        setCameraOn(cam); setMicOn(mic);
        if (notes.length) setError(`${notes.join("・")}。画面共有やOBS配信はそのまま使えます。カメラ/マイクの許可を確認してください。`);
        const statusResponse = await fetch(`/api/live/rooms/${streamId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: "live" }) });
        const statusData = await statusResponse.json().catch(() => ({}));
        if (!statusResponse.ok) throw new Error(statusData.error || "配信を開始できませんでした");
        setStream(s => s ? { ...s, status: "live" } : s);
      }
      if (!isHost) { try { await room.startAudio(); } catch { /* button remains */ } }
    } catch (e) { roomRef.current?.disconnect(); roomRef.current = null; setConnected(false); setError(e instanceof Error ? e.message : "接続に失敗しました"); }
    finally { setBusy(false); }
  }

  async function fetchObsKey(regenerate = false) {
    setObsBusy(true); setError("");
    try {
      const res = await fetch(`/api/live/rooms/${streamId}/ingress`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ regenerate }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "OBS用配信キーを発行できませんでした");
      setObs({ url: data.url, streamKey: data.streamKey });
    } catch (e) { setError(e instanceof Error ? e.message : "OBS用配信キーを発行できませんでした"); }
    finally { setObsBusy(false); }
  }

  function publishCaption(finalText: string, interimText: string, reliable: boolean) {
    const seq = ++captionSeqRef.current;
    const payload = new TextEncoder().encode(JSON.stringify({ type: "caption", final: finalText, interim: interimText, seq }));
    void roomRef.current?.localParticipant.publishData(payload, { reliable, topic: "xcord-live-caption" }).catch(() => undefined);
  }

  function stopCaptions() {
    const restart = recognitionRestartRef.current;
    if (restart.timer) window.clearTimeout(restart.timer);
    restart.timer = null; restart.failures = 0;
    recognitionRef.current?.stop(); recognitionRef.current = null;
    setCaptioning(false); setCaptionInterim("");
  }

  async function toggleCaptions() {
    if (captioning) { stopCaptions(); return; }
    const Ctor = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!Ctor) { setError("このブラウザは音声認識（リアルタイム字幕）に対応していません。Chromeで開いてください。"); return; }
    // OBS配信でも字幕を出せるよう、未接続なら字幕送信用に接続する
    if (!roomRef.current) await join("obs");
    if (!roomRef.current) { setError("字幕を送るための接続ができませんでした。先に配信へ接続してください。"); return; }
    const rec = new Ctor();
    rec.lang = "ja-JP"; rec.continuous = true; rec.interimResults = true; rec.maxAlternatives = 3;
    rec.onresult = (ev: any) => {
      recognitionRestartRef.current.failures = 0;
      let finalRaw = ""; let interimRaw = ""; let confidence: number | undefined;
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const result = ev.results[i];
        // 候補の中で信頼度が一番高いものを採る
        let best = result[0];
        for (let j = 1; j < result.length; j++) if ((result[j].confidence || 0) > (best.confidence || 0)) best = result[j];
        if (result.isFinal) { finalRaw += best.transcript; confidence = best.confidence; }
        else interimRaw += best.transcript;
      }
      const finalText = cleanCaptionText(finalRaw, { final: true, confidence });
      const interimText = cleanCaptionText(interimRaw, { final: false });
      if (!finalText && !interimText) return;
      showCaption(finalText, interimText);
      if (finalText) {
        publishCaption(finalText, interimText, true);
      } else {
        // 途中結果は送りすぎない（150ms間隔）
        const now = Date.now();
        if (now - lastInterimSentRef.current >= 150) { lastInterimSentRef.current = now; publishCaption("", interimText, false); }
      }
    };
    rec.onerror = (ev: any) => {
      if (ev.error === "not-allowed" || ev.error === "service-not-allowed") {
        setError("マイク許可がないため字幕を出せません。ブラウザのマイク許可を確認してください。");
        stopCaptions();
      }
      // no-speech / network / audio-capture は onend 側で再開する
    };
    rec.onend = () => {
      if (recognitionRef.current !== rec) return;
      // 無音や一時的な切断で止まらないよう、少し待って再開する。
      // 短時間に何度も落ちる場合は間隔を伸ばす。
      const restart = recognitionRestartRef.current;
      restart.failures += 1;
      const delay = Math.min(5000, 250 * restart.failures);
      restart.timer = window.setTimeout(() => {
        if (recognitionRef.current !== rec) return;
        try { rec.start(); } catch { /* 次のonendで再試行 */ }
      }, delay);
    };
    recognitionRef.current = rec;
    try { rec.start(); setCaptioning(true); setError(""); } catch { setError("字幕を開始できませんでした。"); recognitionRef.current = null; }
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
          {captionsOn && (captionFinal || captionInterim) && (() => {
            const size = CAPTION_SIZES.find(s => s.id === captionSize) || CAPTION_SIZES[1];
            const lines = splitCaptionLines(captionFinal || captionInterim, size.maxChars);
            const isInterimOnly = !captionFinal;
            return <div className="pointer-events-none absolute inset-x-0 bottom-4 z-20 flex justify-center px-3 sm:bottom-6">
              <p aria-live="polite" className={`max-w-[94%] rounded-lg bg-black/70 px-4 py-2 text-center font-bold leading-snug ${size.className} ${isInterimOnly ? "text-yellow-100/90" : "text-white"}`}
                style={{ textShadow: "0 2px 0 #000, 2px 0 0 #000, -2px 0 0 #000, 0 -2px 0 #000, 2px 2px 0 #000, -2px -2px 0 #000, 0 4px 12px rgba(0,0,0,.8)" }}>
                {lines.map((line, i) => <span key={i} className="block">{line}</span>)}
                {captionFinal && captionInterim && <span className="block text-[0.72em] font-semibold text-yellow-100/90">{splitCaptionLines(captionInterim, size.maxChars + 6).join(" ")}</span>}
              </p>
            </div>;
          })()}
        </div>
        <h1 className="mt-4 text-2xl font-bold">{stream.title}</h1>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground"><span>{stream.creator.displayName || stream.creator.username}</span><span className="flex items-center gap-1"><Users size={16}/>{stream.viewerCount} 人</span></div>
        {stream.description && <p className="mt-3 whitespace-pre-wrap text-sm">{stream.description}</p>}
        {error && <p role="alert" className="mt-3 text-sm text-destructive">{error}</p>}
        <div className="mt-5 flex flex-wrap gap-2">
          {!connected && stream.status !== "ended" && <button disabled={busy} onClick={() => void join()} className="rounded-lg bg-primary px-4 py-2 font-medium text-primary-foreground">{busy ? "接続中…" : isHost ? "カメラとマイクを開始" : "視聴する"}</button>}
          {!connected && stream.status !== "ended" && isHost && <button disabled={busy} onClick={() => void join("obs")} className="rounded-lg border px-4 py-2 font-medium">OBSで配信する</button>}
          <button onClick={() => setCaptionsOn(v => !v)} aria-pressed={captionsOn} className="inline-flex items-center gap-2 rounded-lg border px-3 py-2">{captionsOn ? <Captions size={16}/> : <CaptionsOff size={16}/>}字幕{captionsOn ? "ON" : "OFF"}</button>
          {captionsOn && <span className="inline-flex items-center gap-1" role="group" aria-label="字幕の文字サイズ">
            {CAPTION_SIZES.map(s => <button key={s.id} aria-pressed={captionSize === s.id} onClick={() => { setCaptionSize(s.id); window.localStorage.setItem("xcord-live-caption-size", s.id); }} className={`rounded-lg border px-2.5 py-2 text-sm ${captionSize === s.id ? "bg-primary font-bold text-primary-foreground" : ""}`}>{s.label}</button>)}
          </span>}
          {isHost && stream.status !== "ended" && !connected && <button onClick={() => void toggleCaptions()} aria-pressed={captioning} className="inline-flex items-center gap-2 rounded-lg border px-3 py-2"><Captions size={16}/>{captioning ? "字幕を止める" : "リアルタイム字幕（OBSでも可）"}</button>}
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
            <button onClick={toggleCaptions} aria-pressed={captioning} className="inline-flex items-center gap-2 rounded-lg border px-3 py-2"><Captions size={16}/>{captioning ? "字幕を止める" : "リアルタイム字幕"}</button>
            <button disabled={busy} onClick={() => void endStream()} className="rounded-lg bg-rose-600 px-4 py-2 text-white">配信を終了</button>
          </>}
          {connected && !isHost && <button onClick={() => { roomRef.current?.startAudio(); }} className="rounded-lg border px-3 py-2">音声を有効にする</button>}
        </div>
        {isHost && stream.status !== "ended" && <div className="mt-5 rounded-xl border p-4">
          <h2 className="font-semibold">OBSから配信</h2>
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
            <li>下のボタンで配信キーを発行する</li>
            <li>OBSの「設定 → 配信」でサービスを「カスタム」にし、サーバーとストリームキーに貼る</li>
            <li>OBSで「配信開始」を押す（映像が届くと自動でLIVEになります）</li>
            <li>字幕はこの画面で「リアルタイム字幕」を押すと、OBS配信中でもあなたのマイクの声が字幕になります（Chrome推奨）</li>
          </ol>
          {!obs ? <button disabled={obsBusy} onClick={() => void fetchObsKey()} className="mt-3 rounded-lg bg-primary px-4 py-2 font-medium text-primary-foreground disabled:opacity-50">{obsBusy ? "発行中…" : "OBS用配信キーを発行"}</button> :
          <div className="mt-3 space-y-2 text-sm">
            <label className="block">サーバー<span className="mt-1 flex gap-2"><input readOnly value={obs.url || ""} className="min-w-0 flex-1 rounded-lg border bg-background px-3 py-2 font-mono text-xs"/><button aria-label="サーバーをコピー" onClick={() => void navigator.clipboard?.writeText(obs.url || "")} className="rounded-lg border p-2"><Copy size={15}/></button></span></label>
            <label className="block">ストリームキー（この画面でしか表示されません）<span className="mt-1 flex gap-2"><input readOnly value={obs.streamKey || "発行済み（再表示できません）"} className="min-w-0 flex-1 rounded-lg border bg-background px-3 py-2 font-mono text-xs"/><button aria-label="ストリームキーをコピー" disabled={!obs.streamKey} onClick={() => void navigator.clipboard?.writeText(obs.streamKey || "")} className="rounded-lg border p-2 disabled:opacity-50"><Copy size={15}/></button></span></label>
            <button disabled={obsBusy} onClick={() => void fetchObsKey(true)} className="rounded-lg border px-3 py-2 disabled:opacity-50">キーを再発行（古いキーは無効）</button>
          </div>}
        </div>}
      </section>
      <aside className="flex min-h-[420px] flex-col rounded-xl border">
        <h2 className="border-b p-4 font-semibold">ライブチャット <span className="font-normal text-muted-foreground">({messages.length})</span></h2>
        <div className="flex-1 space-y-3 overflow-y-auto p-4" aria-live="polite">{messages.map(m => <article key={m.id} className="text-sm"><p><strong>{m.user.displayName || m.user.username}</strong><span className="ml-2 text-xs text-muted-foreground">{new Date(m.createdAt).toLocaleTimeString()}</span></p><p className="break-words">{m.content}</p></article>)}{messages.length === 0 && <p className="text-sm text-muted-foreground">コメントはまだありません。</p>}</div>
        <form onSubmit={sendChat} className="flex gap-2 border-t p-3"><input value={chat} onChange={e => setChat(e.target.value)} maxLength={500} className="min-w-0 flex-1 rounded-lg border bg-background px-3 py-2 text-sm" placeholder="コメントを書く" aria-label="コメント"/><button disabled={!chat.trim()} aria-label="送信" className="rounded-lg bg-primary p-2 text-primary-foreground disabled:opacity-50"><Send size={17}/></button></form>
      </aside>
    </div>
  </main>;
}
