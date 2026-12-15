"use client";
// 今ログ: setlog風ルーム (2秒動画・1時間枠・分割画面) + BeReal (
// 1日1回・前後カメラ・投稿するまで友達の今日は見えない)。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import useSWR from "swr";
import { Camera, Plus, Users, Copy, Trash2, LogOut, ChevronLeft, ChevronRight, Video, RefreshCw } from "lucide-react";
import { jstDayKey, jstHour } from "@/lib/dayLog";
import { isAllowedPostImageUrl, optimizedImageUrl } from "@/lib/imagekitUrl";

const fetcher = async (url: string) => {
  const r = await fetch(url);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.error || `失敗 (${r.status})`);
  return j;
};

// 2026-12-15 連続スイープ 0941 B班 新規#1: 保存済みメディアも描画前に
// logs/ 配下 (自アカウント) か検証する。従来は生 URL をそのまま
// <video>/<img> に入れており、書き込み検証強化前に保存された dm/・
// 他アカウント・外部 URL がルーム/友達全員のブラウザに読み込まれた。
function isLogMediaUrl(url: unknown): url is string {
  return typeof url === "string" && isAllowedPostImageUrl(url, { allowPrivateFolders: ["logs"] });
}

async function uploadMedia(file: Blob, name: string): Promise<string> {
  const fd = new FormData();
  fd.append("file", file, name);
  fd.append("folder", "logs");
  const r = await fetch("/api/upload", { method: "POST", body: fd });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.url) throw new Error(j?.error || "アップロードに失敗しました");
  return j.url as string;
}

function shiftDay(dayKey: string, diff: number): string {
  const d = new Date(`${dayKey}T12:00:00+09:00`);
  d.setDate(d.getDate() + diff);
  return jstDayKey(d);
}

export default function DayLog() {
  const [tab, setTab] = useState<"log" | "bdr">("log");
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("tab") === "bdr") setTab("bdr");
  }, []);
  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-4 sm:px-6">
      <div className="flex items-center gap-3">
        <h1 className="text-xl font-bold">今ログ</h1>
        <div className="ml-auto flex rounded-full border border-app p-1">
          {(["log", "bdr"] as const).map((t) => (
            <button key={t} type="button" onClick={() => setTab(t)}
              className={`rounded-full px-4 py-1 text-sm font-bold ${tab === t ? "bg-accent text-white" : "text-muted"}`}>
              {t === "log" ? "ログ" : "BeReal"}
            </button>
          ))}
        </div>
      </div>
      {tab === "log" ? <LogRooms /> : <Bdr />}
    </div>
  );
}

/* ---------------- ログ (setlog風) ---------------- */

function LogRooms() {
  const { data, mutate } = useSWR("/api/log", fetcher);
  const rooms: any[] = data?.rooms ?? [];
  const [roomId, setRoomId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const activeId = roomId && rooms.some((r) => r.id === roomId) ? roomId : rooms[0]?.id ?? null;

  const act = async (fn: () => Promise<any>) => {
    setBusy(true); setErr("");
    try { const j = await fn(); await mutate(); if (j?.room?.id) setRoomId(j.room.id); }
    catch (e: any) { setErr(e?.message || "失敗しました"); }
    finally { setBusy(false); }
  };

  return (
    <div className="mt-4">
      <div className="flex flex-wrap gap-2">
        {rooms.map((r) => (
          <button key={r.id} type="button" onClick={() => setRoomId(r.id)}
            className={`rounded-full px-3 py-1.5 text-sm font-bold border ${r.id === activeId ? "bg-accent text-white border-transparent" : "border-app text-muted"}`}>
            {r.name} <span className="opacity-70">{r.members.length}人・今日{r.todayCount}</span>
          </button>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="新しいルーム名" maxLength={40}
          className="min-w-0 flex-1 rounded-xl border border-app bg-secondary px-3 py-2 text-sm" />
        <button type="button" disabled={busy || !name.trim()} className="rounded-xl bg-accent px-3 py-2 text-sm font-bold text-white disabled:opacity-50"
          onClick={() => act(async () => { const j = await fetcherPost("/api/log", { name }); setName(""); return j; })}>
          <Plus size={15} className="inline" /> 作る
        </button>
        <input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="招待コード" maxLength={16}
          className="w-32 rounded-xl border border-app bg-secondary px-3 py-2 text-sm uppercase" />
        <button type="button" disabled={busy || !code.trim()} className="rounded-xl border border-app px-3 py-2 text-sm font-bold disabled:opacity-50"
          onClick={() => act(async () => { const j = await fetcherPost("/api/log/join", { code }); setCode(""); return j; })}>
          参加
        </button>
      </div>
      {err && <p className="mt-2 text-sm text-red-500">{err}</p>}
      {!data ? <p className="mt-6 text-sm text-muted">読み込み中…</p>
        : activeId ? <RoomView key={activeId} roomId={activeId} onLeft={() => { setRoomId(null); mutate(); }} />
        : <p className="mt-10 text-center text-sm text-muted">ルームを作って、招待コードを友達に送ろう</p>}
    </div>
  );
}

async function fetcherPost(url: string, body: any) {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.error || `失敗 (${r.status})`);
  return j;
}

function RoomView({ roomId, onLeft }: { roomId: string; onLeft: () => void }) {
  const today = jstDayKey(new Date());
  const [day, setDay] = useState(today);
  const { data, mutate } = useSWR(`/api/log/${roomId}?day=${day}`, fetcher, { refreshInterval: 30000 });
  const [capture, setCapture] = useState(false);
  const [err, setErr] = useState("");
  const room = data?.room;
  const clips: any[] = data?.clips ?? [];
  const byHour = useMemo(() => {
    const m = new Map<number, any[]>();
    for (const c of clips) {
      const h = jstHour(new Date(c.slotAt));
      m.set(h, [...(m.get(h) ?? []), c]);
    }
    return [...m.entries()].sort((a, b) => b[0] - a[0]);
  }, [clips]);
  const myThisHour = clips.some((c) => c.isMine && jstHour(new Date(c.slotAt)) === jstHour(new Date()) && day === today);

  const sendClip = async (blob: Blob, mediaType: "video" | "image", caption: string) => {
    const ext = mediaType === "video" ? (blob.type.includes("mp4") ? "mp4" : "webm") : "jpg";
    const url = await uploadMedia(blob, `log-${Date.now()}.${ext}`);
    await fetcherPost(`/api/log/${roomId}`, { mediaUrl: url, mediaType, caption });
    setDay(today);
    await mutate();
  };

  return (
    <div className="mt-4">
      <div className="flex flex-wrap items-center gap-2">
        <Users size={16} className="text-muted" />
        <span className="text-sm text-muted">{room?.members?.map((m: any) => m.displayName).join("・")}</span>
        <span className="flex-1" />
        {room?.inviteCode && (
          <button type="button" className="inline-flex items-center gap-1 rounded-full border border-app px-2.5 py-1 text-xs font-bold"
            onClick={() => navigator.clipboard?.writeText(room.inviteCode).catch(() => {})}>
            <Copy size={12} /> {room.inviteCode}
          </button>
        )}
        <button type="button" aria-label="ルームから抜ける" className="rounded-full border border-app p-1.5 text-muted"
          onClick={async () => { if (confirm("このルームから抜けますか？")) { await fetch(`/api/log/${roomId}`, { method: "DELETE" }); onLeft(); } }}>
          <LogOut size={14} />
        </button>
      </div>

      <div className="mt-3 flex items-center gap-2">
        <button type="button" aria-label="前の日" className="rounded-full border border-app p-1.5" onClick={() => setDay(shiftDay(day, -1))}><ChevronLeft size={16} /></button>
        <span className="text-sm font-bold">{day === today ? "今日" : day}</span>
        <button type="button" aria-label="次の日" className="rounded-full border border-app p-1.5 disabled:opacity-40" disabled={day >= today} onClick={() => setDay(shiftDay(day, 1))}><ChevronRight size={16} /></button>
        <span className="flex-1" />
        <button type="button" onClick={() => setCapture(true)}
          className="inline-flex items-center gap-1.5 rounded-full bg-accent px-4 py-2 text-sm font-bold text-white">
          <Video size={16} /> {myThisHour ? "今の時間を取り直す" : "2秒撮る"}
        </button>
      </div>
      {err && <p className="mt-2 text-sm text-red-500">{err}</p>}

      {!data ? <p className="mt-6 text-sm text-muted">読み込み中…</p>
        : byHour.length === 0 ? <p className="mt-10 text-center text-sm text-muted">まだ何もない。最初の2秒を残そう</p>
        : byHour.map(([hour, list]) => (
          <section key={hour} className="mt-5">
            <h2 className="text-sm font-bold text-muted">{hour}:00</h2>
            <div className={`mt-2 grid gap-1 overflow-hidden rounded-2xl ${list.length === 1 ? "grid-cols-1" : "grid-cols-2"}`}>
              {list.map((c) => (
                <figure key={c.id} className="relative aspect-[3/4] bg-black">
                  {!isLogMediaUrl(c.mediaUrl)
                    ? <div className="flex h-full w-full items-center justify-center text-xs text-white/60">表示できないメディアです</div>
                    : c.mediaType === "video"
                      ? <video src={c.mediaUrl} className="h-full w-full object-cover" autoPlay muted loop playsInline />
                      : // eslint-disable-next-line @next/next/no-img-element
                        <img src={c.mediaUrl} alt="" className="h-full w-full object-cover" />}
                  <figcaption className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 to-transparent px-2 pb-1.5 pt-6 text-white">
                    <span className="text-xs font-bold">{c.author.displayName}</span>
                    {c.caption && <span className="ml-2 text-xs">{c.caption}</span>}
                  </figcaption>
                  {c.isMine && (
                    <button type="button" aria-label="消す" className="absolute right-1.5 top-1.5 rounded-full bg-black/50 p-1.5 text-white"
                      onClick={async () => { await fetch(`/api/log/clips/${c.id}`, { method: "DELETE" }); mutate(); }}>
                      <Trash2 size={13} />
                    </button>
                  )}
                </figure>
              ))}
            </div>
          </section>
        ))}

      {capture && (
        <ClipCapture
          onClose={() => setCapture(false)}
          onSend={async (blob, type, caption) => {
            try { await sendClip(blob, type, caption); setCapture(false); }
            catch (e: any) { setErr(e?.message || "送信に失敗しました"); setCapture(false); }
          }}
        />
      )}
    </div>
  );
}

/* カメラで約2.5秒録画。カメラが無い環境はファイル選択に落とす。 */
function ClipCapture({ onClose, onSend }: { onClose: () => void; onSend: (b: Blob, t: "video" | "image", c: string) => Promise<void> }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [phase, setPhase] = useState<"ready" | "recording" | "preview" | "sending" | "nocam">("ready");
  const [blob, setBlob] = useState<Blob | null>(null);
  const [mediaType, setMediaType] = useState<"video" | "image">("video");
  const [caption, setCaption] = useState("");
  const previewUrl = useMemo(() => (blob ? URL.createObjectURL(blob) : null), [blob]);
  useEffect(() => () => { if (previewUrl) URL.revokeObjectURL(previewUrl); }, [previewUrl]);

  const stopStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  }, []);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: true });
        if (cancelled) { stream.getTracks().forEach((t) => t.stop()); return; }
        streamRef.current = stream;
        if (videoRef.current) videoRef.current.srcObject = stream;
      } catch {
        try {
          const stream = await navigator.mediaDevices.getUserMedia({ video: true });
          if (cancelled) { stream.getTracks().forEach((t) => t.stop()); return; }
          streamRef.current = stream;
          if (videoRef.current) videoRef.current.srcObject = stream;
        } catch { if (!cancelled) setPhase("nocam"); }
      }
    })();
    return () => { cancelled = true; stopStream(); };
  }, [stopStream]);

  const record = () => {
    const stream = streamRef.current;
    if (!stream || typeof MediaRecorder === "undefined") { setPhase("nocam"); return; }
    const chunks: Blob[] = [];
    const rec = new MediaRecorder(stream);
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    rec.onstop = () => {
      setBlob(new Blob(chunks, { type: rec.mimeType || "video/webm" }));
      setMediaType("video");
      setPhase("preview");
      stopStream();
    };
    setPhase("recording");
    rec.start();
    setTimeout(() => { if (rec.state !== "inactive") rec.stop(); }, 2500);
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black text-white">
      <div className="flex items-center p-3">
        <button type="button" onClick={() => { stopStream(); onClose(); }} className="rounded-full bg-white/15 px-3 py-1.5 text-sm font-bold">閉じる</button>
        {phase === "recording" && <span className="ml-3 inline-flex items-center gap-1.5 text-sm font-bold"><span className="h-2.5 w-2.5 animate-pulse rounded-full bg-red-500" /> 録画中</span>}
      </div>
      <div className="relative flex-1">
        {phase === "preview" && previewUrl
          ? (mediaType === "video"
            ? <video src={previewUrl} className="absolute inset-0 h-full w-full object-contain" autoPlay muted loop playsInline />
            : // eslint-disable-next-line @next/next/no-img-element
              <img src={previewUrl} alt="" className="absolute inset-0 h-full w-full object-contain" />)
          : phase === "nocam"
            ? <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
                <Camera size={36} />
                <p className="text-sm">カメラが使えないので、ファイルから選んでね</p>
                <label className="cursor-pointer rounded-full bg-white px-4 py-2 text-sm font-bold text-black">
                  動画・写真を選ぶ
                  <input type="file" accept="video/*,image/*" className="hidden" onChange={(e) => {
                    const f = e.target.files?.[0]; if (!f) return;
                    setBlob(f); setMediaType(f.type.startsWith("video/") ? "video" : "image"); setPhase("preview");
                  }} />
                </label>
              </div>
            : <video ref={videoRef} className="absolute inset-0 h-full w-full object-cover" autoPlay muted playsInline />}
      </div>
      <div className="flex items-center gap-2 p-4">
        {phase === "preview" ? (
          <>
            <input value={caption} onChange={(e) => setCaption(e.target.value)} placeholder="ひとこと" maxLength={60}
              className="min-w-0 flex-1 rounded-full bg-white/15 px-4 py-2.5 text-sm placeholder:text-white/60" />
            <button type="button" className="rounded-full bg-white/15 px-3 py-2.5 text-sm font-bold" onClick={() => { setBlob(null); setPhase("nocam"); }}>
              <RefreshCw size={15} className="inline" /> 選び直す
            </button>
            <button type="button" disabled={!blob} className="rounded-full bg-accent px-5 py-2.5 text-sm font-bold disabled:opacity-50"
              onClick={async () => { if (!blob) return; setPhase("sending"); await onSend(blob, mediaType, caption); }}>
              残す
            </button>
          </>
        ) : phase !== "nocam" && (
          <button type="button" disabled={phase === "recording"} onClick={record}
            className="mx-auto h-16 w-16 rounded-full border-4 border-white bg-red-500 disabled:opacity-60" aria-label="2秒録画" />
        )}
        {phase === "sending" && <span className="text-sm">送信中…</span>}
      </div>
    </div>
  );
}

/* ---------------- BDR (BeReal風) ---------------- */

function Bdr() {
  const { data, mutate } = useSWR("/api/bdr", fetcher, { refreshInterval: 30000 });
  const [capture, setCapture] = useState(false);
  const [err, setErr] = useState("");
  const promptAt = data?.promptAt ? new Date(data.promptAt) : null;
  const promptLabel = promptAt ? `${promptAt.toLocaleTimeString("ja-JP", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Tokyo" })}` : "";
  const posted = data?.friendPostedCount ?? 0;

  return (
    <div className="mt-4">
      {!data ? <p className="text-sm text-muted">読み込み中…</p> : (
        <>
          <div className="overflow-hidden rounded-3xl bg-black text-white">
            <div className="flex items-center gap-3 px-4 py-4">
              <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-white text-black">
                <Camera size={24} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-base font-black">
                  {data.mine ? "今日のBeReal、投稿済み" : posted > 0 ? `友達${posted}人の今日が待ってる` : "今日の今を撮ろう"}
                </p>
                <p className="text-xs text-white/70">
                  {data.mine
                    ? "撮り直すと今の自分に差し替わるよ"
                    : data.prompted
                      ? `合図は ${promptLabel} だったけど、いつでも撮れるよ`
                      : `合図は ${promptLabel}。待たなくても今撮れるよ`}
                  {data.streak > 1 && <span className="ml-2 font-bold text-orange-400">🔥{data.streak}日連続</span>}
                </p>
              </div>
              <button type="button" onClick={() => setCapture(true)}
                className="shrink-0 rounded-full bg-white px-5 py-2.5 text-sm font-black text-black">
                {data.mine ? "撮り直す" : "撮る"}
              </button>
            </div>
          </div>
          {err && <p className="mt-2 text-sm text-red-500">{err}</p>}

          {data.mine ? (
            <>
              <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
                <BdrCard post={data.mine} onDelete={async () => { await fetch("/api/bdr", { method: "DELETE" }); mutate(); }} />
                {data.friends.map((p: any) => <BdrCard key={p.id} post={p} />)}
              </div>
              {data.friends.length === 0 && (
                <p className="mt-6 text-center text-sm text-muted">
                  友達はまだ今日を投稿してないよ{data.friendCount > 0 ? `（フレンド${data.friendCount}人）` : ""}
                </p>
              )}
            </>
          ) : (data.teasers?.length ?? 0) > 0 ? (
            <>
              <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3">
                {data.teasers.map((t: any) => (
                  <button key={t.id} type="button" onClick={() => setCapture(true)}
                    className="relative aspect-[3/4] overflow-hidden rounded-3xl bg-neutral-800 text-left">
                    {t.author?.avatarUrl && isAllowedPostImageUrl(t.author.avatarUrl) && (
                      // 2026-12-15 連続スイープ 0141 #13: 旧行の任意ホスト
                      // URL を全員のブラウザに GET させないよう、Avatar 部品と
                      // 同じ allowlist 描画ガードを通す (ぼかし背景なので
                      // 縮小変換も付ける)。
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={optimizedImageUrl(t.author.avatarUrl, 400)} alt="" className="absolute inset-0 h-full w-full scale-150 object-cover blur-2xl" />
                    )}
                    <span className="absolute inset-0 bg-black/35" />
                    <span className="absolute inset-x-0 bottom-0 p-3 text-white">
                      <span className="block truncate text-sm font-bold">{t.author?.displayName}</span>
                      <span className="text-xs text-white/80">{t.scene}に投稿</span>
                    </span>
                    <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white px-3 py-1.5 text-xs font-black text-black">
                      撮ると見える
                    </span>
                  </button>
                ))}
              </div>
            </>
          ) : (
            <p className="mt-8 text-center text-sm text-muted">一番乗りで今日を残そう。学校でも、家でも、帰り道でも。</p>
          )}
        </>
      )}
      {capture && (
        <BdrCapture
          onClose={() => setCapture(false)}
          onSend={async (front, back, caption) => {
            try {
              const [frontUrl, backUrl] = await Promise.all([
                uploadMedia(front, `bdr-front-${Date.now()}.jpg`),
                uploadMedia(back, `bdr-back-${Date.now()}.jpg`),
              ]);
              await fetcherPost("/api/bdr", { frontUrl, backUrl, caption });
              setCapture(false);
              await mutate();
            } catch (e: any) { setErr(e?.message || "投稿に失敗しました"); setCapture(false); }
          }}
        />
      )}
    </div>
  );
}

function BdrCard({ post, onDelete }: { post: any; onDelete?: () => void }) {
  const [swapped, setSwapped] = useState(false);
  const main = swapped ? post.frontUrl : post.backUrl;
  const sub = swapped ? post.backUrl : post.frontUrl;
  return (
    <figure className="relative overflow-hidden rounded-3xl bg-black">
      <button type="button" className="block w-full" onClick={() => setSwapped(!swapped)} aria-label="前後を入れ替える">
        {isLogMediaUrl(main) ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={main} alt="" className="aspect-[3/4] w-full object-cover" />
        ) : (
          <div className="flex aspect-[3/4] w-full items-center justify-center text-xs text-white/60">表示できない写真です</div>
        )}
        {isLogMediaUrl(sub) && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={sub} alt="" className="absolute left-3 top-3 aspect-[3/4] w-24 rounded-2xl border-2 border-white object-cover" />
        )}
      </button>
      <figcaption className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 to-transparent px-3 pb-2 pt-8 text-white">
        <span className="text-sm font-bold">{post.author.displayName}</span>
        <span className="ml-2 rounded-full bg-white/25 px-2 py-0.5 text-[11px] font-bold">
          {post.scene} {new Date(post.createdAt).toLocaleTimeString("ja-JP", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Tokyo" })}
        </span>
        {post.onTime && <span className="ml-1 rounded-full bg-amber-400 px-2 py-0.5 text-[11px] font-black text-black">合図ぴったり</span>}
        {post.caption && <span className="ml-2 text-sm">{post.caption}</span>}
      </figcaption>
      {onDelete && (
        <button type="button" aria-label="取り消す" className="absolute right-2 top-2 rounded-full bg-black/50 p-1.5 text-white"
          onClick={() => { if (confirm("今日のBeRealを取り消しますか？")) onDelete(); }}>
          <Trash2 size={14} />
        </button>
      )}
    </figure>
  );
}

/* 前カメラ→後カメラの順に1枚ずつ。カメラ不可ならファイル2枚。 */
function BdrCapture({ onClose, onSend }: { onClose: () => void; onSend: (f: Blob, b: Blob, c: string) => Promise<void> }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [step, setStep] = useState<"front" | "back" | "preview" | "nocam" | "sending">("front");
  const [front, setFront] = useState<Blob | null>(null);
  const [back, setBack] = useState<Blob | null>(null);
  const [caption, setCaption] = useState("");
  const frontUrl = useMemo(() => (front ? URL.createObjectURL(front) : null), [front]);
  const backUrl = useMemo(() => (back ? URL.createObjectURL(back) : null), [back]);
  useEffect(() => () => { if (frontUrl) URL.revokeObjectURL(frontUrl); if (backUrl) URL.revokeObjectURL(backUrl); }, [frontUrl, backUrl]);

  const stopStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  }, []);

  const openCam = useCallback(async (facing: "user" | "environment") => {
    stopStream();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing } });
      streamRef.current = stream;
      if (videoRef.current) videoRef.current.srcObject = stream;
      return true;
    } catch {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: true });
        streamRef.current = stream;
        if (videoRef.current) videoRef.current.srcObject = stream;
        return true;
      } catch { return false; }
    }
  }, [stopStream]);

  useEffect(() => {
    let cancelled = false;
    openCam("user").then((ok) => { if (!ok && !cancelled) setStep("nocam"); });
    return () => { cancelled = true; stopStream(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const shoot = async () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth) return;
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth; canvas.height = video.videoHeight;
    canvas.getContext("2d")?.drawImage(video, 0, 0);
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/jpeg", 0.85));
    if (!blob) return;
    if (step === "front") {
      setFront(blob);
      setStep("back");
      await openCam("environment");
    } else if (step === "back") {
      setBack(blob);
      stopStream();
      setStep("preview");
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black text-white">
      <div className="flex items-center p-3">
        <button type="button" onClick={() => { stopStream(); onClose(); }} className="rounded-full bg-white/15 px-3 py-1.5 text-sm font-bold">閉じる</button>
        <span className="ml-3 text-sm font-bold">
          {step === "front" ? "まず自分" : step === "back" ? "次に目の前" : step === "preview" ? "これで投稿" : ""}
        </span>
      </div>
      <div className="relative flex-1">
        {step === "preview" && backUrl ? (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={backUrl} alt="" className="absolute inset-0 h-full w-full object-contain" />
            {frontUrl && /* eslint-disable-next-line @next/next/no-img-element */ <img src={frontUrl} alt="" className="absolute left-4 top-4 aspect-[3/4] w-28 rounded-2xl border-2 border-white object-cover" />}
          </>
        ) : step === "nocam" ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
            <Camera size={36} />
            <p className="text-sm">カメラが使えないので、写真を2枚選んでね</p>
            <label className="cursor-pointer rounded-full bg-white px-4 py-2 text-sm font-bold text-black">
              自分の写真
              <input type="file" accept="image/*" className="hidden" onChange={(e) => setFront(e.target.files?.[0] ?? null)} />
            </label>
            <label className="cursor-pointer rounded-full bg-white px-4 py-2 text-sm font-bold text-black">
              目の前の写真
              <input type="file" accept="image/*" className="hidden" onChange={(e) => setBack(e.target.files?.[0] ?? null)} />
            </label>
            <button type="button" disabled={!front || !back} className="rounded-full bg-accent px-5 py-2 text-sm font-bold disabled:opacity-50"
              onClick={() => setStep("preview")}>確認</button>
          </div>
        ) : (
          <video ref={videoRef} className="absolute inset-0 h-full w-full object-cover" autoPlay muted playsInline />
        )}
      </div>
      <div className="flex items-center gap-2 p-4">
        {step === "preview" ? (
          <>
            <input value={caption} onChange={(e) => setCaption(e.target.value)} placeholder="ひとこと" maxLength={60}
              className="min-w-0 flex-1 rounded-full bg-white/15 px-4 py-2.5 text-sm placeholder:text-white/60" />
            <button type="button" className="rounded-full bg-white/15 px-3 py-2.5 text-sm font-bold"
              onClick={async () => { setFront(null); setBack(null); setStep("front"); await openCam("user"); }}>
              撮り直す
            </button>
            <button type="button" disabled={!front || !back} className="rounded-full bg-white px-6 py-2.5 text-sm font-black text-black disabled:opacity-50"
              onClick={async () => { if (!front || !back) return; setStep("sending"); await onSend(front, back, caption); }}>
              投稿
            </button>
          </>
        ) : step === "front" || step === "back" ? (
          <button type="button" onClick={shoot} className="mx-auto h-20 w-20 rounded-full border-[6px] border-white bg-white/90 active:scale-95" aria-label="撮る" />
        ) : step === "sending" ? <span className="text-sm">投稿中…</span> : null}
      </div>
    </div>
  );
}
