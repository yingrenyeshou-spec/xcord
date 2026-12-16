"use client";
// 今ログ: setlog風ルーム (2秒動画・1時間枠・分割画面) + BeReal (
// 1日1回・前後カメラ・投稿するまで友達の今日は見えない)。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import useSWR from "swr";
import { Camera, Plus, Users, Copy, Trash2, LogOut, ChevronLeft, ChevronRight, Video, RefreshCw, Play, Pause, X } from "lucide-react";
import { jstDayKey, jstHour } from "@/lib/dayLog";
import { BDR_REACTION_EMOJIS } from "@/lib/bdrReactions";
import { isAllowedPostImageUrl, optimizedImageUrl } from "@/lib/imagekitUrl";
import { callAudioConstraints, getUserMediaWithSavedMicFallback } from "@/lib/callDevices";
import CallDeviceSettings from "@/components/CallDeviceSettings";
import Avatar from "@/components/Avatar";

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

// 2026-12-15 ユーザー報告「BeReal投稿できない」追補:
// - アップロード済みの写真は Blob 単位で URL を覚え、2枚目や投稿APIで
//   失敗して再投稿しても1枚目を送り直さない (回数制限・日次枠の節約と、
//   再送のたびに新しい失敗を引く問題の回避)。
// - 通信エラー・5xx・回数制限429は少し待って再試行する。日次上限429と
//   形式エラー等の4xxは即失敗して理由を表示する。
const uploadedUrlByBlob = new WeakMap<Blob, string>();

async function uploadMedia(file: Blob, name: string): Promise<string> {
  const cached = uploadedUrlByBlob.get(file);
  if (cached) return cached;
  // 2026-12-15 ユーザー報告「この種類のファイルはアップロードできません」:
  // MediaRecorder の Blob type は "video/webm;codecs=vp9,opus" のように
  // codecs パラメータ付きで、サーバーの許可判定で弾かれていた。
  // 送る前に素の MIME ("video/webm") へ直す。type が空の場合は
  // ファイル名の拡張子から補う (サーバー側でも中身から判定する)。
  const baseType = (file.type || "").split(";")[0].trim().toLowerCase();
  const extType: Record<string, string> = {
    jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif",
    webp: "image/webp", heic: "image/heic", heif: "image/heif", avif: "image/avif",
    bmp: "image/bmp", mp4: "video/mp4", m4v: "video/mp4", webm: "video/webm",
    mov: "video/quicktime", mkv: "video/x-matroska", "3gp": "video/3gpp", avi: "video/x-msvideo",
  };
  const sendType = baseType || extType[name.split(".").pop()?.toLowerCase() || ""] || "";
  const sendFile = sendType && sendType !== file.type ? new Blob([file], { type: sendType }) : file;
  // /api/upload は1人同時1本まで。前後2枚を Promise.all で同時送信すると
  // 片方が必ず 429「混み合っています」になり投稿できなかったため、
  // 呼び出し側は直列送信にしている (2026-12-15 前回修正)。
  let lastErr: Error | null = null;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const fd = new FormData();
      fd.append("file", sendFile, name);
      fd.append("folder", "logs");
      const r = await fetch("/api/upload", { method: "POST", body: fd });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.url) {
        uploadedUrlByBlob.set(file, j.url as string);
        return j.url as string;
      }
      const msg = j?.error || `アップロードに失敗しました (${r.status})`;
      lastErr = new Error(msg);
      const retryable =
        r.status >= 500 ||
        (r.status === 429 && !String(msg).includes("上限"));
      if (!retryable) throw lastErr;
    } catch (e: any) {
      // 上の throw (再試行不可) はそのまま外へ。fetch 自体の失敗
      // (通信断・TypeError) だけ再試行する。
      if (e === lastErr) throw e;
      lastErr = new Error("通信に失敗しました。電波のいいところでもう一度押してね");
    }
    if (attempt < 5) await new Promise((res) => setTimeout(res, 800 * (attempt + 1)));
  }
  throw lastErr ?? new Error("アップロードに失敗しました");
}

// ファイル選択で選んだ写真は HEIC 等や巨大な PNG のことがある。
// 送る前に長辺1600pxの JPEG へ変換する (カメラ撮影分は既に JPEG)。
// 変換できない環境では、サーバーが受け付ける形式 (HEIC/AVIF/BMP 等)
// なら元のまま送り、受け付けない形式は理由を表示して止める。
const normalizedByBlob = new WeakMap<Blob, Blob>();
async function normalizePhoto(file: Blob): Promise<Blob> {
  const cached = normalizedByBlob.get(file);
  if (cached) return cached;
  if (file.type === "image/jpeg" && file.size <= 3 * 1024 * 1024) return file;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/jpeg", 0.85));
    const out = blob && blob.size > 0 ? blob : file;
    normalizedByBlob.set(file, out);
    return out;
  } catch {
    const okTypes = ["image/jpeg", "image/png", "image/gif", "image/webp", "image/heic", "image/heif", "image/avif", "image/bmp"];
    if (okTypes.includes((file.type || "").split(";")[0].trim().toLowerCase())) return file;
    throw new Error("この写真の形式は投稿できないよ。JPEGかPNGの写真を選んでね");
  }
}

function shiftDay(dayKey: string, diff: number): string {
  const d = new Date(`${dayKey}T12:00:00+09:00`);
  d.setDate(d.getDate() + diff);
  return jstDayKey(d);
}

export default function DayLog() {
  const [tab, setTab] = useState<"log" | "bdr" | "memo">("log");
  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get("tab");
    if (t === "bdr" || t === "memo") setTab(t);
  }, []);
  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-4 sm:px-6">
      <div className="flex items-center gap-3">
        <h1 className="text-xl font-bold">今ログ</h1>
        <div className="ml-auto flex rounded-full border border-app p-1">
          {(["log", "bdr", "memo"] as const).map((t) => (
            <button key={t} type="button" onClick={() => setTab(t)}
              className={`rounded-full px-4 py-1 text-sm font-bold ${tab === t ? "bg-accent text-white" : "text-muted"}`}>
              {t === "log" ? "ログ" : t === "bdr" ? "BeReal" : "思い出"}
            </button>
          ))}
        </div>
      </div>
      {tab === "log" ? <LogRooms /> : tab === "bdr" ? <Bdr /> : <BdrMemories />}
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

async function fetcherPost(url: string, body: any, retries = 0) {
  // retries は冪等な投稿 (BeReal の upsert) だけに使う。通信断・5xx の
  // ときだけ少し待って送り直し、4xx は理由を表示して即失敗する。
  let lastErr: Error | null = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      if (r.ok) return j;
      lastErr = new Error(j?.error || `失敗 (${r.status})`);
      if (r.status < 500) throw lastErr;
    } catch (e: any) {
      if (e === lastErr) throw e;
      lastErr = new Error("通信に失敗しました。電波のいいところでもう一度押してね");
    }
    if (attempt < retries) await new Promise((res) => setTimeout(res, 800 * (attempt + 1)));
  }
  throw lastErr ?? new Error("失敗しました");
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
  const [playing, setPlaying] = useState(false);
  const posters = useMemo(() => new Set(clips.map((c) => c.author?.id)).size, [clips]);
  const myThisHour = clips.some((c) => c.isMine && jstHour(new Date(c.slotAt)) === jstHour(new Date()) && day === today);

  const sendClip = async (blob: Blob, mediaType: "video" | "image", caption: string) => {
    // 録画形式はブラウザで違う (Chrome=webm、Safari=mp4)。ファイル選択の
    // mov/mkv 等も含め、MIME と元の拡張子から正しい拡張子を付ける。
    // 従来は mp4 以外すべて .webm 名で送っていたため、MOV 等が
    // 「形式と拡張子が一致しません」で弾かれていた。
    const baseType = (blob.type || "").split(";")[0].trim().toLowerCase();
    const nameExt = (blob as File).name?.split(".").pop()?.toLowerCase() || "";
    const extByType: Record<string, string> = {
      "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov",
      "video/x-matroska": "mkv", "video/3gpp": "3gp", "video/x-msvideo": "avi",
      "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp",
      "image/heic": "heic", "image/heif": "heif", "image/avif": "avif", "image/bmp": "bmp",
    };
    const knownExts = ["mp4", "m4v", "webm", "mov", "mkv", "3gp", "avi", "jpg", "jpeg", "png", "gif", "webp", "heic", "heif", "avif", "bmp"];
    const ext = extByType[baseType] || (knownExts.includes(nameExt) ? nameExt : mediaType === "video" ? "webm" : "jpg");
    const sendBlob = mediaType === "image" ? await normalizePhoto(blob) : blob;
    const sendExt = sendBlob !== blob && sendBlob.type === "image/jpeg" ? "jpg" : ext;
    const url = await uploadMedia(sendBlob, `log-${Date.now()}.${sendExt}`);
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
        {clips.length > 0 && (
          <button type="button" onClick={() => setPlaying(true)}
            className="inline-flex items-center gap-1.5 rounded-full border border-app px-3 py-2 text-sm font-bold">
            <Play size={15} /> まとめて再生
          </button>
        )}
        <button type="button" onClick={() => setCapture(true)}
          className="inline-flex items-center gap-1.5 rounded-full bg-accent px-4 py-2 text-sm font-bold text-white">
          <Video size={16} /> {myThisHour ? "今の時間を取り直す" : "2秒撮る"}
        </button>
      </div>
      {room && clips.length > 0 && (
        <p className="mt-2 text-xs text-muted">
          {day === today ? "今日" : day}は {posters}/{room.members?.length ?? posters}人が残した・{clips.length}クリップ
        </p>
      )}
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

      {playing && <DayPlayer clips={clips} onClose={() => setPlaying(false)} />}
      {capture && (
        <ClipCapture
          onClose={() => setCapture(false)}
          onSend={async (blob, type, caption) => {
            await sendClip(blob, type, caption);
            setErr("");
            setCapture(false);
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
  const [camReady, setCamReady] = useState(false);
  const [sendErr, setSendErr] = useState("");
  const [facing, setFacing] = useState<"user" | "environment">("environment");
  const facingRef = useRef<"user" | "environment">("environment");
  const previewUrl = useMemo(() => (blob ? URL.createObjectURL(blob) : null), [blob]);
  useEffect(() => () => { if (previewUrl) URL.revokeObjectURL(previewUrl); }, [previewUrl]);

  const stopStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  }, []);
  // 2026-12-15 外部マイク対応: 保存済みマイク選択で開く。マイクが
  // 使えなくても映像だけは撮れるよう、失敗時は映像のみへ落とす。
  const openStream = useCallback(async (): Promise<boolean> => {
    stopStream();
    try {
      const stream = await getUserMediaWithSavedMicFallback(() =>
        navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: facingRef.current } }, audio: callAudioConstraints() }),
      );
      streamRef.current = stream;
      if (videoRef.current) { videoRef.current.srcObject = stream; await videoRef.current.play().catch(() => {}); }
      return true;
    } catch {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: true });
        streamRef.current = stream;
        if (videoRef.current) { videoRef.current.srcObject = stream; await videoRef.current.play().catch(() => {}); }
        return true;
      } catch { return false; }
    }
  }, [stopStream]);
  useEffect(() => {
    let cancelled = false;
    void openStream().then((ok) => { if (!ok && !cancelled) setPhase("nocam"); });
    return () => { cancelled = true; stopStream(); };
  }, [openStream, stopStream]);
  const flip = async () => {
    const next = facingRef.current === "user" ? "environment" : "user";
    facingRef.current = next;
    setFacing(next);
    setCamReady(false);
    if (!(await openStream())) setPhase("nocam");
  };

  const record = () => {
    const stream = streamRef.current;
    if (!stream || typeof MediaRecorder === "undefined") { setPhase("nocam"); return; }
    const chunks: Blob[] = [];
    // ブラウザごとの録画形式: Chrome/Firefox は webm、Safari は mp4。
    // 対応する形式を明示的に選び、Blob の type は codecs パラメータを
    // 落とした素の MIME にする (そのままだとアップロードで弾かれた)。
    const candidates = [
      "video/webm;codecs=vp9,opus",
      "video/webm;codecs=vp8,opus",
      "video/webm",
      "video/mp4;codecs=avc1,mp4a.40.2",
      "video/mp4",
    ];
    const mimeType = candidates.find((c) => {
      try { return MediaRecorder.isTypeSupported(c); } catch { return false; }
    });
    const rec = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    rec.onstop = () => {
      const baseType = (rec.mimeType || mimeType || "video/webm").split(";")[0].trim().toLowerCase();
      setBlob(new Blob(chunks, { type: baseType || "video/webm" }));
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
        {phase === "ready" && (
          <span className="ml-auto flex items-center gap-2">
            <button type="button" onClick={flip} aria-label="カメラを切り替える" className="rounded-full bg-white/15 p-2">
              <RefreshCw size={16} />
            </button>
            <CallDeviceSettings micOnly compact micTest placement="bottom" onSwitchAudio={async () => openStream()} />
          </span>
        )}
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
                  <input type="file" accept="video/*,image/*,.mov,.mkv,.m4v,.heic,.heif,.avif" className="hidden" onChange={(e) => {
                    const f = e.target.files?.[0]; if (!f) return;
                    setBlob(f);
                    setMediaType(f.type.startsWith("video/") || /\.(mp4|m4v|webm|mov|mkv|3gp|avi)$/i.test(f.name) ? "video" : "image");
                    setPhase("preview");
                  }} />
                </label>
              </div>
            : <>
                <video ref={videoRef} className="absolute inset-0 h-full w-full object-cover" autoPlay muted playsInline
                  style={facing === "user" ? { transform: "scaleX(-1)" } : undefined}
                  onPlaying={() => setCamReady(true)} />
                {phase === "recording" && (
                  <div className="absolute inset-x-4 top-2 h-1 overflow-hidden rounded-full bg-white/25">
                    <div className="h-full origin-left animate-[clipbar_2.5s_linear_forwards] bg-red-500" />
                  </div>
                )}
                {!camReady && phase === "ready" && (
                  <div className="absolute inset-0 flex items-center justify-center">
                    <span className="rounded-full bg-black/60 px-4 py-2 text-sm font-bold">カメラ起動中…</span>
                  </div>
                )}
              </>}
      </div>
      {sendErr && <p className="px-4 pb-1 text-center text-sm font-bold text-red-400">{sendErr}</p>}
      <div className="flex items-center gap-2 p-4">
        {phase === "preview" ? (
          <>
            <input value={caption} onChange={(e) => setCaption(e.target.value)} placeholder="ひとこと" maxLength={60}
              className="min-w-0 flex-1 rounded-full bg-white/15 px-4 py-2.5 text-sm placeholder:text-white/60" />
            <button type="button" className="rounded-full bg-white/15 px-3 py-2.5 text-sm font-bold" onClick={() => { setBlob(null); setPhase("nocam"); }}>
              <RefreshCw size={15} className="inline" /> 選び直す
            </button>
            <button type="button" disabled={!blob} className="rounded-full bg-accent px-5 py-2.5 text-sm font-bold disabled:opacity-50"
              onClick={async () => {
                if (!blob) return;
                setSendErr("");
                setPhase("sending");
                try { await onSend(blob, mediaType, caption); }
                catch (e: any) { setSendErr(e?.message || "送信に失敗しました。もう一度押してね"); setPhase("preview"); }
              }}>
              残す
            </button>
          </>
        ) : phase !== "nocam" && (
          <button type="button" disabled={phase === "recording" || !camReady} onClick={record}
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
  // ホームの「今を撮る」から来たらそのままカメラ画面へ。
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("capture") === "1") setCapture(true);
  }, []);
  const [err, setErr] = useState("");
  const promptAt = data?.promptAt ? new Date(data.promptAt) : null;
  const promptLabel = promptAt ? `${promptAt.toLocaleTimeString("ja-JP", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Tokyo" })}` : "";
  const posted = data?.friendPostedCount ?? 0;
  // 日付ラベル (JST) と、今日投稿した友達のアバター (最大4人)。
  const todayLabel = new Date().toLocaleDateString("ja-JP", { month: "long", day: "numeric", weekday: "short", timeZone: "Asia/Tokyo" });
  const faceAuthors: any[] = ((data?.mine ? data?.friends : data?.teasers) ?? []).map((p: any) => p?.author).filter(Boolean).slice(0, 4);

  return (
    <div className="mt-4">
      {!data ? (
        // 読み込み中は枠だけ先に出す (文字だけの表示より待ち時間が短く感じる)。
        <div aria-busy="true" aria-label="読み込み中">
          <div className="bdr-skeleton h-[76px] rounded-3xl" />
          <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="bdr-skeleton aspect-[3/4] rounded-3xl" />
            <div className="bdr-skeleton aspect-[3/4] rounded-3xl hidden sm:block" />
          </div>
        </div>
      ) : (
        <>
          <div className="overflow-hidden rounded-3xl bg-black text-white">
            <div className="flex items-center gap-3 px-4 py-4">
              <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-white text-black">
                <Camera size={24} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-[11px] font-bold tracking-[.18em] text-white/55">{todayLabel}</p>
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
              {faceAuthors.length > 0 && (
                <span className="hidden shrink-0 items-center sm:flex" aria-hidden="true">
                  {faceAuthors.map((a, i) => (
                    <span key={a.id ?? i} className={`rounded-full ring-2 ring-black ${i > 0 ? "-ml-2" : ""}`}>
                      <Avatar src={a.avatarUrl} name={a.displayName} size={28} />
                    </span>
                  ))}
                </span>
              )}
              <button type="button" onClick={() => setCapture(true)}
                className="shrink-0 rounded-full bg-white px-5 py-2.5 text-sm font-black text-black min-h-[44px] transition-transform active:scale-95">
                {data.mine ? "撮り直す" : "撮る"}
              </button>
            </div>
          </div>
          {err && <p className="mt-2 text-sm text-red-500">{err}</p>}

          {data.mine ? (
            <>
              {data.friends.length > 0 && (
                <h3 className="mt-6 text-sm font-bold text-muted">友達の今日 <span className="font-normal">· {data.friends.length}人</span></h3>
              )}
              <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2">
                <BdrCard post={data.mine} onChanged={() => mutate()} onDelete={async () => { await fetch("/api/bdr", { method: "DELETE" }); mutate(); }} />
                {data.friends.map((p: any) => <BdrCard key={p.id} post={p} onChanged={() => mutate()} />)}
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
            // 同時送信は /api/upload の1人1本制限で片方が429になるため直列。
            // 失敗時は例外を投げて撮影画面側で表示し、写真を保持したまま
            // 再投稿できるようにする (従来は画面が閉じて写真も消えた)。
            const frontPhoto = await normalizePhoto(front);
            const backPhoto = await normalizePhoto(back);
            const frontUrl = await uploadMedia(frontPhoto, `bdr-front-${Date.now()}.jpg`);
            const backUrl = await uploadMedia(backPhoto, `bdr-back-${Date.now()}.jpg`);
            await fetcherPost("/api/bdr", { frontUrl, backUrl, caption }, 2);
            setErr("");
            setCapture(false);
            // 投稿自体は成功しているので、再読み込みの失敗で
            // 「投稿できなかった」扱いにしない。
            await mutate().catch(() => {});
          }}
        />
      )}
    </div>
  );
}

// 反応の絵文字。自作絵文字 (RealMoji) があれば自撮り写真の丸、無ければ標準の絵文字。
function MojiFace({ emoji, imageUrl, size = 28 }: { emoji: string; imageUrl?: string | null; size?: number }) {
  if (imageUrl && isLogMediaUrl(imageUrl)) {
    return (
      <span className="relative inline-block shrink-0" style={{ width: size, height: size }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={imageUrl} alt="" className="h-full w-full rounded-full object-cover" />
        <span className="absolute -bottom-1 -right-1 text-[0.55em] leading-none" style={{ fontSize: size * 0.5 }}>{emoji}</span>
      </span>
    );
  }
  return <span className="inline-block text-center leading-none" style={{ width: size, fontSize: size * 0.8 }}>{emoji}</span>;
}

function BdrReactions({ post, onChanged }: { post: any; onChanged?: () => void }) {
  const [counts, setCounts] = useState<Record<string, number>>(post.reactions ?? {});
  const [mine, setMine] = useState<string | null>(post.myReaction ?? null);
  const [reactors, setReactors] = useState<any[]>(post.reactors ?? []);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [making, setMaking] = useState<string | null>(null);
  const { data: mojiData, mutate: mutateMojis } = useSWR<{ realmojis: Record<string, string> }>(open || making ? "/api/bdr/realmoji" : null, fetcher);
  const myMojis = mojiData?.realmojis ?? {};
  // サーバー側の値 (30秒ごとの再取得) に追従する。
  useEffect(() => { setCounts(post.reactions ?? {}); setMine(post.myReaction ?? null); setReactors(post.reactors ?? []); }, [post.reactions, post.myReaction, post.reactors]);
  const react = async (emoji: string) => {
    if (busy) return;
    const next = mine === emoji ? null : emoji;
    const prevCounts = counts; const prevMine = mine;
    // 楽観更新
    const c = { ...counts };
    if (mine) { c[mine] = Math.max(0, (c[mine] ?? 1) - 1); if (!c[mine]) delete c[mine]; }
    if (next) c[next] = (c[next] ?? 0) + 1;
    setCounts(c); setMine(next); setOpen(false); setBusy(true);
    try {
      const j = await fetcherPost(`/api/bdr/${post.id}/react`, { emoji: next });
      setCounts(j.reactions ?? {}); setMine(j.myReaction ?? null); setReactors(j.reactors ?? []);
      onChanged?.();
    } catch { setCounts(prevCounts); setMine(prevMine); }
    finally { setBusy(false); }
  };
  const shown = Object.entries(counts).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  return (
    <div className="px-1 pt-2">
      <div className="flex flex-wrap items-center gap-1.5">
        {shown.map(([emoji, n]) => (
          <button key={emoji} type="button" onClick={() => react(emoji)} aria-pressed={mine === emoji}
            className={`rounded-full border px-2.5 py-1 text-sm font-bold ${mine === emoji ? "border-transparent bg-accent text-white" : "border-app"}`}>
            {emoji} <span className="text-xs">{n}</span>
          </button>
        ))}
        <button type="button" onClick={() => setOpen((v) => !v)} aria-label="リアクションする" aria-expanded={open}
          className="rounded-full border border-app px-2.5 py-1 text-sm text-muted">＋</button>
      </div>
      {open && (
        <div className="mt-2 rounded-2xl border border-app bg-secondary p-2">
          <div className="flex flex-wrap gap-1">
            {BDR_REACTION_EMOJIS.map((e) => (
              <button key={e} type="button" onClick={() => react(e)} aria-label={`${e}で反応`}
                className="rounded-full p-1 transition-transform active:scale-125">
                <MojiFace emoji={e} imageUrl={myMojis[e]} size={34} />
              </button>
            ))}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-1 border-t border-app pt-2 text-xs text-muted">
            <span>自分の絵文字を作る:</span>
            {BDR_REACTION_EMOJIS.map((e) => (
              <button key={e} type="button" onClick={() => setMaking(e)} aria-label={`${e}を自撮りで作る`}
                className="rounded-full border border-app px-2 py-0.5 text-sm">{myMojis[e] ? "✎" : "＋"}{e}</button>
            ))}
          </div>
        </div>
      )}
      {reactors.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-2" aria-label="反応した人">
          {reactors.map((r, k) => (
            <span key={k} title={r.name} className="inline-flex items-center gap-1 text-xs text-muted">
              <MojiFace emoji={r.emoji} imageUrl={r.imageUrl} size={30} />
              <span className="max-w-[5rem] truncate">{r.name}</span>
            </span>
          ))}
        </div>
      )}
      {making && (
        <RealmojiMaker
          emoji={making}
          onClose={() => setMaking(null)}
          onSaved={async () => { setMaking(null); await mutateMojis(); }}
        />
      )}
    </div>
  );
}

/* 自撮りで自分だけの絵文字 (RealMoji) を作る。正方形に切り抜いた丸で登録する。 */
function RealmojiMaker({ emoji, onClose, onSaved }: { emoji: string; onClose: () => void; onSaved: () => void | Promise<void> }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [camReady, setCamReady] = useState(false);
  const [camErr, setCamErr] = useState("");
  const [blob, setBlob] = useState<Blob | null>(null);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");
  const previewUrl = useMemo(() => (blob ? URL.createObjectURL(blob) : null), [blob]);
  useEffect(() => () => { if (previewUrl) URL.revokeObjectURL(previewUrl); }, [previewUrl]);

  const stopStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setCamReady(false);
  }, []);
  const openCam = useCallback(async () => {
    stopStream(); setCamErr("");
    if (!navigator.mediaDevices?.getUserMedia) { setCamErr("このブラウザではカメラが使えないよ。写真を選んでね"); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "user" }, width: { ideal: 720 }, height: { ideal: 720 } } });
      streamRef.current = stream;
      const v = videoRef.current;
      if (v) { v.srcObject = stream; await v.play().catch(() => {}); setCamReady(!!v.videoWidth); }
    } catch (e: any) {
      setCamErr(e?.name === "NotAllowedError" ? "カメラの許可が下りてないよ。写真を選んでも作れるよ" : "カメラを起動できなかったよ。写真を選んでね");
    }
  }, [stopStream]);
  useEffect(() => { void openCam(); return stopStream; }, [openCam, stopStream]);

  // 中央の正方形を 320px に切り抜く (自撮りの顔が丸に収まる)。
  const cropSquare = async (source: CanvasImageSource, w: number, h: number, mirror: boolean): Promise<Blob | null> => {
    const side = Math.min(w, h);
    const canvas = document.createElement("canvas");
    canvas.width = 320; canvas.height = 320;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    // 鏡像で見ていた通りの向きに保存する (絵文字は「見たままの自分」)。
    if (mirror) { ctx.translate(320, 0); ctx.scale(-1, 1); }
    ctx.drawImage(source, (w - side) / 2, (h - side) / 2, side, side, 0, 0, 320, 320);
    return new Promise((res) => canvas.toBlob(res, "image/jpeg", 0.85));
  };
  const shoot = async () => {
    const v = videoRef.current;
    if (!v || !v.videoWidth) { setCamErr("カメラがまだ起動してないよ"); return; }
    const out = await cropSquare(v, v.videoWidth, v.videoHeight, true);
    if (!out) { setCamErr("撮影に失敗したよ。もう一度押してね"); return; }
    setBlob(out); stopStream();
  };
  const pick = async (f: File | undefined) => {
    if (!f) return;
    try {
      const bmp = await createImageBitmap(f);
      const out = await cropSquare(bmp, bmp.width, bmp.height, false);
      bmp.close?.();
      if (!out) throw new Error("x");
      setBlob(out); stopStream();
    } catch { setErr("この写真は使えないよ。JPEGかPNGを選んでね"); }
  };
  const save = async () => {
    if (!blob || saving) return;
    setSaving(true); setErr("");
    try {
      const url = await uploadMedia(blob, `realmoji-${Date.now()}.jpg`);
      await fetcherPost("/api/bdr/realmoji", { emoji, url }, 2);
      await onSaved();
    } catch (e: any) { setErr(e?.message || "保存に失敗しました。もう一度押してね"); }
    finally { setSaving(false); }
  };

  return (
    <div className="fixed inset-0 z-[60] flex flex-col bg-black text-white" role="dialog" aria-label="自分の絵文字を作る">
      <div className="flex items-center p-3">
        <button type="button" onClick={() => { stopStream(); onClose(); }} className="rounded-full bg-white/15 px-3 py-1.5 text-sm font-bold">閉じる</button>
        <span className="ml-3 text-sm font-bold">{emoji} を自撮りで作る</span>
      </div>
      <div className="relative flex flex-1 items-center justify-center">
        <div className="relative aspect-square w-[min(80vw,360px)] overflow-hidden rounded-full border-4 border-white bg-neutral-900">
          {previewUrl
            // eslint-disable-next-line @next/next/no-img-element
            ? <img src={previewUrl} alt="" className="h-full w-full object-cover" />
            : <video ref={videoRef} className="h-full w-full object-cover" style={{ transform: "scaleX(-1)" }} autoPlay muted playsInline onPlaying={() => setCamReady(true)} />}
          {!previewUrl && !camReady && !camErr && <span className="absolute inset-0 flex items-center justify-center text-sm font-bold">カメラ起動中…</span>}
        </div>
        <span className="absolute bottom-[12%] right-[10%] text-5xl drop-shadow">{emoji}</span>
      </div>
      {(camErr || err) && <p className="px-4 pb-1 text-center text-sm font-bold text-red-400">{err || camErr}</p>}
      <div className="flex items-center justify-center gap-2 p-4">
        {previewUrl ? (
          <>
            <button type="button" className="rounded-full bg-white/15 px-4 py-2.5 text-sm font-bold" disabled={saving}
              onClick={() => { setBlob(null); setErr(""); void openCam(); }}>撮り直す</button>
            <button type="button" className="rounded-full bg-white px-6 py-2.5 text-sm font-black text-black disabled:opacity-50" disabled={saving} onClick={save}>
              {saving ? "保存中…" : "この絵文字にする"}
            </button>
          </>
        ) : (
          <>
            <label className="cursor-pointer rounded-full bg-white/15 px-4 py-2.5 text-sm font-bold">
              写真を選ぶ
              <input type="file" accept="image/*" className="hidden" onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ""; }} />
            </label>
            <button type="button" onClick={shoot} disabled={!camReady} aria-label="撮る"
              className="h-16 w-16 rounded-full border-[5px] border-white bg-white/90 active:scale-95 disabled:opacity-40" />
          </>
        )}
      </div>
    </div>
  );
}

function BdrCard({ post, onDelete, onChanged, noReactions }: { post: any; onDelete?: () => void; onChanged?: () => void; noReactions?: boolean }) {
  const [swapped, setSwapped] = useState(false);
  // 裏カメラを左上に小さく表示し、タップで前後を入れ替える
  // (2026-12-15 ユーザー要望)。
  const main = swapped ? post.backUrl : post.frontUrl;
  const sub = swapped ? post.frontUrl : post.backUrl;
  const timeLabel = new Date(post.createdAt).toLocaleTimeString("ja-JP", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Tokyo" });
  return (
    <div className="bdr-card-in">
    {/* 投稿者ヘッダー: 写真の上に文字を重ねず、誰がいつ撮ったかを先に読める */}
    <div className="mb-2 flex items-center gap-2 px-1">
      <Avatar src={post.author.avatarUrl} name={post.author.displayName} size={32} />
      <div className="min-w-0 flex-1 leading-tight">
        <p className="truncate text-sm font-bold">
          {post.author.displayName}
          {post.isMine && <span className="ml-1.5 rounded-full bg-tertiary px-1.5 py-0.5 text-[11px] font-bold text-muted">あなた</span>}
        </p>
        <p className="text-[11px] text-muted">{post.scene} · {timeLabel}</p>
      </div>
      {post.onTime
        ? <span className="shrink-0 rounded-full bg-amber-400 px-2 py-0.5 text-[11px] font-black text-black">合図ぴったり</span>
        : post.isLate && <span className="shrink-0 rounded-full bg-tertiary px-2 py-0.5 text-[11px] font-bold text-muted">あとから</span>}
    </div>
    <figure className="relative overflow-hidden rounded-3xl bg-black shadow-lg">
      <button type="button" className="block w-full" onClick={() => setSwapped(!swapped)} aria-label="前後を入れ替える">
        {isLogMediaUrl(main) ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={main} alt="" className="aspect-[3/4] w-full object-cover" />
        ) : (
          <div className="flex aspect-[3/4] w-full items-center justify-center text-xs text-white/60">表示できない写真です</div>
        )}
        {isLogMediaUrl(sub) && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={sub} alt="" className="absolute left-3 top-3 aspect-[3/4] w-24 rounded-2xl border-2 border-white object-cover shadow-xl" />
        )}
      </button>
      {post.caption && (
        <figcaption className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 via-black/30 to-transparent px-4 pb-3 pt-10 text-center text-[15px] font-semibold text-white">
          {post.caption}
        </figcaption>
      )}
      {onDelete && (
        <button type="button" aria-label="取り消す" className="absolute right-2 top-2 flex h-9 w-9 items-center justify-center rounded-full bg-black/55 text-white"
          onClick={() => { if (confirm("今日のBeRealを取り消しますか？")) onDelete(); }}>
          <Trash2 size={14} />
        </button>
      )}
    </figure>
    {!noReactions && <BdrReactions post={post} onChanged={onChanged} />}
    </div>
  );
}

/* 後カメラ→前カメラの順に1枚ずつ。2枚目 (自分) の画面では
   裏カメラの写真を左上に小さく表示する (2026-12-15 ユーザー要望)。
   シャッター音は鳴らさない (音声トラックも要求しない)。
   カメラ不可ならファイル2枚。
   2026-12-15 ユーザー報告「カメラの画面移んない」対応:
   - カメラ起動完了 (映像が実際に流れる) までシャッターを無効化し
     「カメラ起動中…」を出す。従来は未起動時に押しても無言で何も
     起きず、画面が進まないように見えた。
   - 後カメラへの切替失敗時は黒画面で止まらずファイル選択へ落とす
     (従来は失敗を握りつぶして死んだ映像のままだった)。
   - 権限拒否・カメラ無し等の理由を表示する。
   - 投稿失敗時はプレビューに戻ってエラーを出し、写真を保持する。 */
function BdrCapture({ onClose, onSend }: { onClose: () => void; onSend: (f: Blob, b: Blob, c: string) => Promise<void> }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [step, setStep] = useState<"front" | "back" | "preview" | "nocam" | "sending">("back");
  const [front, setFront] = useState<Blob | null>(null);
  const [back, setBack] = useState<Blob | null>(null);
  const [caption, setCaption] = useState("");
  const [camReady, setCamReady] = useState(false);
  const [camErr, setCamErr] = useState("");
  const [sendErr, setSendErr] = useState("");
  const [previewSwapped, setPreviewSwapped] = useState(false);
  // 実際に開いているカメラの向き。インカメ (user) のライブ映像は鏡像で
  // 見せる (BeReal と同じ。撮れた写真は反転しない)。
  const [facing, setFacing] = useState<"user" | "environment">("environment");
  // 後ろを撮ったら自動で自撮りへ進み、カウントダウン後に自動で撮る
  // (BeReal の「前後を続けて撮る」感じ)。オフにすると手動シャッター。
  const [autoFront, setAutoFront] = useState(true);
  const [countdown, setCountdown] = useState<number | null>(null);
  useEffect(() => {
    try { if (localStorage.getItem("bdr.autoFront") === "0") setAutoFront(false); } catch { /* 保存できなくても動く */ }
  }, []);
  const frontUrl = useMemo(() => (front ? URL.createObjectURL(front) : null), [front]);
  const backUrl = useMemo(() => (back ? URL.createObjectURL(back) : null), [back]);
  useEffect(() => () => { if (frontUrl) URL.revokeObjectURL(frontUrl); if (backUrl) URL.revokeObjectURL(backUrl); }, [frontUrl, backUrl]);

  const stopStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setCamReady(false);
  }, []);

  const openCam = useCallback(async (facing: "user" | "environment"): Promise<boolean> => {
    stopStream();
    setCamErr("");
    setCountdown(null);
    setFacing(facing);
    if (!navigator.mediaDevices?.getUserMedia) {
      setCamErr("このブラウザではカメラが使えないよ");
      return false;
    }
    const tryOpen = async (constraints: MediaStreamConstraints) => {
      // 権限ダイアログで放置されても黒画面のまま固まらないよう
      // 15秒で打ち切る。遅れて許可されたストリームは即止める。
      let timedOut = false;
      const pending = navigator.mediaDevices.getUserMedia(constraints);
      const stream = await Promise.race([
        pending,
        new Promise<never>((_, reject) => setTimeout(() => { timedOut = true; reject(new Error("timeout")); }, 15000)),
      ]).catch((e) => {
        if (timedOut) pending.then((st) => st.getTracks().forEach((t) => t.stop())).catch(() => {});
        throw e;
      });
      streamRef.current = stream;
      const video = videoRef.current;
      if (video) {
        video.srcObject = stream;
        // autoPlay 任せだと環境によって再生が始まらず videoWidth=0 の
        // ままシャッターが効かないことがあるため明示的に再生する。
        await video.play().catch(() => {});
        if (!video.videoWidth) {
          await new Promise<void>((resolve) => {
            const done = () => resolve();
            video.addEventListener("loadedmetadata", done, { once: true });
            setTimeout(done, 3000);
          });
        }
      }
      setCamReady(!!videoRef.current?.videoWidth);
      return true;
    };
    try {
      return await tryOpen({ video: { facingMode: { ideal: facing }, width: { ideal: 1280 }, height: { ideal: 1707 } } });
    } catch (e: any) {
      // 指定カメラが無い/使えない場合は任意のカメラで再試行。
      // 権限拒否 (NotAllowedError) は再試行しても同じなので即諦める。
      if (e?.name !== "NotAllowedError" && e?.name !== "SecurityError") {
        try { return await tryOpen({ video: true }); } catch { /* 下で理由表示 */ }
      }
      setCamErr(
        e?.name === "NotAllowedError" || e?.name === "SecurityError"
          ? "カメラの許可が下りてないよ。ブラウザのサイト設定でカメラを許可してね"
          : e?.name === "NotFoundError" || e?.name === "OverconstrainedError"
            ? "カメラが見つからなかったよ"
            : e?.message === "timeout"
              ? "カメラの起動に時間がかかってるよ。許可ダイアログが出てたら許可してね"
              : "カメラを起動できなかったよ",
      );
      return false;
    }
  }, [stopStream]);

  useEffect(() => {
    let cancelled = false;
    openCam("environment").then((ok) => { if (!ok && !cancelled) setStep("nocam"); });
    return () => { cancelled = true; stopStream(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const shoot = async () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth) {
      setCamErr("カメラがまだ起動してないよ。少し待ってからもう一度押してね");
      return;
    }
    // 長辺1600pxまで縮小してアップロードを軽くする (表示は3:4で十分)。
    const scale = Math.min(1, 1600 / Math.max(video.videoWidth, video.videoHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/jpeg", 0.85));
    if (!blob) { setCamErr("撮影に失敗したよ。もう一度押してね"); return; }
    setCamErr("");
    if (step === "back") {
      setBack(blob);
      setStep("front");
      const ok = await openCam("user");
      if (!ok) setStep("nocam");
    } else if (step === "front") {
      setFront(blob);
      stopStream();
      setStep("preview");
    }
  };

  const shootRef = useRef(shoot);
  shootRef.current = shoot;
  // 自撮りステップ: カメラが映ったら 3→2→1 で自動撮影。
  useEffect(() => {
    if (step !== "front" || !camReady || !autoFront) { setCountdown(null); return; }
    let n = 3;
    setCountdown(n);
    const t = setInterval(() => {
      n -= 1;
      if (n <= 0) { clearInterval(t); setCountdown(null); void shootRef.current(); }
      else setCountdown(n);
    }, 800);
    return () => clearInterval(t);
  }, [step, camReady, autoFront]);

  const flipCamera = async () => {
    const ok = await openCam(facing === "user" ? "environment" : "user");
    if (!ok) setStep("nocam");
  };
  const toggleAuto = () => {
    setAutoFront((v) => {
      try { localStorage.setItem("bdr.autoFront", v ? "0" : "1"); } catch { /* ignore */ }
      return !v;
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black text-white">
      <div className="flex items-center gap-2 p-3">
        <button type="button" onClick={() => { stopStream(); onClose(); }} className="rounded-full bg-white/15 px-3 py-1.5 text-sm font-bold">閉じる</button>
        <span className="ml-1 text-sm font-bold">
          {step === "back" ? "まず目の前" : step === "front" ? "次に自分" : step === "preview" ? "これで投稿" : ""}
        </span>
        {(step === "back" || step === "front") && (
          <span className="ml-auto flex items-center gap-2">
            <button type="button" onClick={toggleAuto} aria-pressed={autoFront}
              className={`rounded-full px-3 py-1.5 text-xs font-bold ${autoFront ? "bg-white text-black" : "bg-white/15"}`}>
              自動で自撮り
            </button>
            <button type="button" onClick={flipCamera} aria-label="カメラを切り替える" className="rounded-full bg-white/15 p-2">
              <RefreshCw size={16} />
            </button>
          </span>
        )}
      </div>
      <div className="relative flex-1">
        {(step === "preview" || step === "sending") && frontUrl && backUrl ? (
          <button type="button" className="absolute inset-0 block h-full w-full" aria-label="前後を入れ替える"
            onClick={() => setPreviewSwapped(!previewSwapped)}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={previewSwapped ? backUrl : frontUrl} alt="" className="absolute inset-0 h-full w-full object-contain" />
            {/* 裏カメラを左上に小さく。タップで前後入れ替え。 */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={previewSwapped ? frontUrl : backUrl} alt="" className="absolute left-4 top-4 aspect-[3/4] w-28 rounded-2xl border-2 border-white object-cover" />
          </button>
        ) : step === "nocam" ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
            <Camera size={36} />
            <p className="text-sm">{camErr || "カメラが使えないので、写真を2枚選んでね"}</p>
            <p className="text-xs text-white/70">写真を選んでも投稿できるよ</p>
            <label className="cursor-pointer rounded-full bg-white px-4 py-2 text-sm font-bold text-black">
              {back ? "✓ 目の前の写真（選び直す）" : "目の前の写真"}
              <input type="file" accept="image/*" className="hidden" onChange={(e) => setBack(e.target.files?.[0] ?? back)} />
            </label>
            <label className="cursor-pointer rounded-full bg-white px-4 py-2 text-sm font-bold text-black">
              {front ? "✓ 自分の写真（選び直す）" : "自分の写真"}
              <input type="file" accept="image/*" className="hidden" onChange={(e) => setFront(e.target.files?.[0] ?? front)} />
            </label>
            <button type="button" disabled={!front || !back} className="rounded-full bg-accent px-5 py-2 text-sm font-bold disabled:opacity-50"
              onClick={() => setStep("preview")}>確認</button>
            <button type="button" className="rounded-full bg-white/15 px-4 py-2 text-sm font-bold"
              onClick={async () => { setStep(back ? "front" : "back"); const ok = await openCam(back ? "user" : "environment"); if (!ok) setStep("nocam"); }}>
              カメラをもう一度試す
            </button>
          </div>
        ) : (
          <>
            <video ref={videoRef} className="absolute inset-0 h-full w-full object-cover" autoPlay muted playsInline
              style={facing === "user" ? { transform: "scaleX(-1)" } : undefined}
              onPlaying={() => setCamReady(true)} />
            {!camReady && (
              <div className="absolute inset-0 flex items-center justify-center">
                <span className="rounded-full bg-black/60 px-4 py-2 text-sm font-bold">カメラ起動中…</span>
              </div>
            )}
            {countdown !== null && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <span className="text-8xl font-black text-white drop-shadow-[0_2px_12px_rgba(0,0,0,0.6)]" aria-live="assertive">{countdown}</span>
              </div>
            )}
            {step === "front" && backUrl && (
              // 裏カメラの写真を左上に小さく表示する。
              // eslint-disable-next-line @next/next/no-img-element
              <img src={backUrl} alt="" className="absolute left-4 top-4 aspect-[3/4] w-24 rounded-2xl border-2 border-white object-cover" />
            )}
          </>
        )}
      </div>
      {(camErr && step !== "nocam") && <p className="px-4 pb-1 text-center text-sm font-bold text-red-400">{camErr}</p>}
      {sendErr && <p className="px-4 pb-1 text-center text-sm font-bold text-red-400">{sendErr}</p>}
      <div className="flex items-center gap-2 p-4">
        {step === "preview" ? (
          <>
            <input value={caption} onChange={(e) => setCaption(e.target.value)} placeholder="ひとこと" maxLength={60}
              className="min-w-0 flex-1 rounded-full bg-white/15 px-4 py-2.5 text-sm placeholder:text-white/60" />
            <button type="button" className="rounded-full bg-white/15 px-3 py-2.5 text-sm font-bold"
              onClick={async () => { setFront(null); setBack(null); setSendErr(""); setStep("back"); const ok = await openCam("environment"); if (!ok) setStep("nocam"); }}>
              撮り直す
            </button>
            <button type="button" disabled={!front || !back} className="rounded-full bg-white px-6 py-2.5 text-sm font-black text-black disabled:opacity-50"
              onClick={async () => {
                if (!front || !back) return;
                setSendErr("");
                setStep("sending");
                try { await onSend(front, back, caption); }
                catch (e: any) { setSendErr(e?.message || "投稿に失敗しました。もう一度押してね"); setStep("preview"); }
              }}>
              投稿
            </button>
          </>
        ) : step === "front" || step === "back" ? (
          <button type="button" onClick={shoot} disabled={!camReady}
            className="mx-auto h-20 w-20 rounded-full border-[6px] border-white bg-white/90 active:scale-95 disabled:opacity-40" aria-label="撮る" />
        ) : step === "sending" ? <span className="text-sm">投稿中…</span> : null}
      </div>
    </div>
  );
}

/* ---------------- まとめて再生 (その日の Vlog) ---------------- */

// その日のクリップを時間順に連続再生する (setlog の「1日が1本の動画になる」感じ)。
// 上のバーが何本目か、左右タップで前後、中央ボタンで一時停止。
function DayPlayer({ clips, onClose }: { clips: any[]; onClose: () => void }) {
  const list = useMemo(
    () => [...clips].filter((c) => isLogMediaUrl(c.mediaUrl))
      .sort((a, b) => +new Date(a.slotAt) - +new Date(b.slotAt) || +new Date(a.createdAt) - +new Date(b.createdAt)),
    [clips],
  );
  const [i, setI] = useState(0);
  const [paused, setPaused] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const cur = list[i];
  const next = useCallback(() => setI((n) => { if (n + 1 >= list.length) { onClose(); return n; } return n + 1; }), [list.length, onClose]);
  const prev = useCallback(() => setI((n) => Math.max(0, n - 1)), []);

  useEffect(() => {
    if (!cur || paused) { videoRef.current?.pause(); return; }
    videoRef.current?.play().catch(() => {});
    // 動画は onEnded で進む。終了イベントが来ない場合に備えた保険 (4.5秒)。
    // 写真は2秒で進む。
    const t = setTimeout(next, cur.mediaType === "video" ? 4500 : 2000);
    return () => clearTimeout(t);
  }, [cur, paused, i, next]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowRight") next();
      else if (e.key === "ArrowLeft") prev();
      else if (e.key === " ") { e.preventDefault(); setPaused((p) => !p); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [next, prev, onClose]);

  if (!cur) {
    return (
      <div className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-3 bg-black text-white">
        <p className="text-sm">再生できるクリップがありません</p>
        <button type="button" onClick={onClose} className="rounded-full bg-white px-4 py-2 text-sm font-bold text-black">閉じる</button>
      </div>
    );
  }
  const t = new Date(cur.slotAt);
  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black text-white" role="dialog" aria-label="その日のまとめ再生">
      <div className="flex gap-1 p-3">
        {list.map((c, n) => (
          <span key={c.id} className="h-1 flex-1 overflow-hidden rounded-full bg-white/25">
            <span className={`block h-full bg-white ${n < i ? "w-full" : "w-0"} ${n === i && !paused ? "animate-[clipbar_var(--dur)_linear_forwards]" : ""}`}
              style={n === i ? ({ "--dur": cur.mediaType === "video" ? "2.5s" : "2s" } as any) : undefined} />
          </span>
        ))}
      </div>
      <div className="flex items-center gap-2 px-4 pb-2">
        <span className="text-sm font-bold">{cur.author?.displayName}</span>
        <span className="text-xs text-white/70">{jstHour(t)}:00</span>
        <button type="button" onClick={onClose} aria-label="閉じる" className="ml-auto rounded-full bg-white/15 p-2"><X size={16} /></button>
      </div>
      <div className="relative flex-1">
        {cur.mediaType === "video"
          ? <video key={cur.id} ref={videoRef} src={cur.mediaUrl} className="absolute inset-0 h-full w-full object-contain" autoPlay muted playsInline onEnded={next} />
          : // eslint-disable-next-line @next/next/no-img-element
            <img key={cur.id} src={cur.mediaUrl} alt="" className="absolute inset-0 h-full w-full object-contain" />}
        <button type="button" aria-label="前へ" className="absolute inset-y-0 left-0 w-1/3" onClick={prev} />
        <button type="button" aria-label="次へ" className="absolute inset-y-0 right-0 w-1/3" onClick={next} />
        <button type="button" aria-label={paused ? "再生" : "一時停止"} onClick={() => setPaused((p) => !p)}
          className="absolute bottom-6 left-1/2 -translate-x-1/2 rounded-full bg-white/20 p-3 backdrop-blur">
          {paused ? <Play size={20} /> : <Pause size={20} />}
        </button>
        {cur.caption && <p className="pointer-events-none absolute inset-x-0 bottom-20 px-6 text-center text-base font-bold drop-shadow">{cur.caption}</p>}
      </div>
    </div>
  );
}

/* ---------------- 思い出 (自分のBeRealカレンダー) ---------------- */

function BdrMemories() {
  const todayKey = jstDayKey(new Date());
  const [month, setMonth] = useState(todayKey.slice(0, 7));
  const { data, error } = useSWR(`/api/bdr/history?month=${month}`, fetcher);
  const [openPost, setOpenPost] = useState<any | null>(null);
  const [y, m] = month.split("-").map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const firstDow = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  const byDay = useMemo(() => {
    const map = new Map<string, any>();
    for (const p of data?.posts ?? []) map.set(p.dayKey, p);
    return map;
  }, [data]);
  const shiftMonth = (d: number) => {
    const dt = new Date(Date.UTC(y, m - 1 + d, 1));
    setMonth(`${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}`);
  };
  const isCurrent = month >= todayKey.slice(0, 7);
  return (
    <div className="mt-4">
      <div className="flex items-center gap-2">
        <button type="button" aria-label="前の月" className="rounded-full border border-app p-1.5" onClick={() => shiftMonth(-1)}><ChevronLeft size={16} /></button>
        <span className="text-sm font-bold">{y}年{m}月</span>
        <button type="button" aria-label="次の月" disabled={isCurrent} className="rounded-full border border-app p-1.5 disabled:opacity-40" onClick={() => shiftMonth(1)}><ChevronRight size={16} /></button>
        <span className="flex-1" />
        {data && (
          <span className="text-xs text-muted">
            {data.posts.length}日分・累計{data.total}日{data.streak > 1 && <span className="ml-2 font-bold text-orange-500">🔥{data.streak}日連続</span>}
          </span>
        )}
      </div>
      {error ? <p className="mt-4 text-sm text-red-500">{(error as Error).message}</p> : null}
      <div className="mt-3 grid grid-cols-7 gap-1 text-center text-[11px] text-muted">
        {["日", "月", "火", "水", "木", "金", "土"].map((d) => <span key={d}>{d}</span>)}
      </div>
      <div className="mt-1 grid grid-cols-7 gap-1">
        {Array.from({ length: firstDow }).map((_, k) => <span key={`b${k}`} />)}
        {Array.from({ length: daysInMonth }).map((_, k) => {
          const dayKey = `${month}-${String(k + 1).padStart(2, "0")}`;
          const post = byDay.get(dayKey);
          const future = dayKey > todayKey;
          return (
            <button key={dayKey} type="button" disabled={!post}
              onClick={() => post && setOpenPost({ ...post, author: { displayName: "自分" }, onTime: false })}
              aria-label={`${m}月${k + 1}日${post ? " 投稿あり" : ""}`}
              className={`relative aspect-[3/4] overflow-hidden rounded-lg text-xs ${post ? "bg-black" : future ? "opacity-30" : "bg-secondary"} ${dayKey === todayKey ? "ring-2 ring-accent" : ""}`}>
              {post && isLogMediaUrl(post.backUrl) && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={post.backUrl} alt="" className="absolute inset-0 h-full w-full object-cover" />
              )}
              <span className={`absolute left-1 top-0.5 font-bold ${post ? "text-white drop-shadow" : "text-muted"}`}>{k + 1}</span>
            </button>
          );
        })}
      </div>
      {data && data.posts.length === 0 && <p className="mt-6 text-center text-sm text-muted">この月の思い出はまだないよ</p>}
      {openPost && (
        <div className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black/80 p-4" onClick={() => setOpenPost(null)}>
          <div className="w-full max-w-sm text-white" onClick={(e) => e.stopPropagation()}>
            <BdrCard post={openPost} noReactions />
            <button type="button" onClick={() => setOpenPost(null)} className="mx-auto mt-3 block rounded-full bg-white px-5 py-2 text-sm font-bold text-black">閉じる</button>
          </div>
        </div>
      )}
    </div>
  );
}
