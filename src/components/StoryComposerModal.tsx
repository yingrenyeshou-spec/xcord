"use client";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X, Image as ImageIcon, Type, Loader2, Globe, Users, Star } from "lucide-react";
import { uploadAttachments } from "@/lib/upload";
import {
  checkVideoFile,
  STORY_VIDEO_MAX_SECONDS,
  STORY_VIDEO_MAX_BYTES,
  type AttachmentMeta,
} from "@/lib/videoLimits";

const GRADIENTS = [
  "linear-gradient(135deg,#F58529,#DD2A7B,#8134AF,#515BD4)",
  "linear-gradient(135deg,#5865F2,#3BA55D)",
  "linear-gradient(135deg,#EB459E,#5865F2)",
  "linear-gradient(135deg,#FEE140,#FA709A)",
  "linear-gradient(135deg,#0F2027,#203A43,#2C5364)",
];

const VIS_OPTIONS = [
  { key: "public", label: "全員に公開", icon: Globe },
  { key: "followers", label: "フォロワーのみ", icon: Users },
  { key: "close", label: "親しい友達", icon: Star },
] as const;

export default function StoryComposerModal({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const [mode, setMode] = useState<"media" | "text">("media");
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [caption, setCaption] = useState("");
  const [text, setText] = useState("");
  const [bgColor, setBgColor] = useState(GRADIENTS[0]);
  const [visibility, setVisibility] = useState<"public" | "followers" | "close">("public");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // P1-2: 動画の事前チェック結果。警告 (.mov) は受け入れるが表示し、
  // メタデータ (長さ・解像度) は投稿時にサーバーへ送る (Story.meta に保存)。
  const [videoWarning, setVideoWarning] = useState<string | null>(null);
  const [videoMeta, setVideoMeta] = useState<AttachmentMeta | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // 動画チェック (非同期) 中に別のファイルを選んだ場合、遅れて終わった
  // 前のチェック結果で選択が上書きされないよう世代で守る。
  const fileCheckSeqRef = useRef(0);

  // Escape で閉じる (送信中は閉じない)。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const handleFile = async (f: File | null) => {
    const seq = ++fileCheckSeqRef.current;
    if (!f) return;
    if (!f.type.startsWith("image/") && !f.type.startsWith("video/")) {
      setError("画像または動画ファイルを選択してください");
      return;
    }
    // P1-2: 上限はサーバー側 (/api/upload) と統一して 40MB。
    // 従来クライアントは 100MB まで通し、41〜100MB はサーバーで弾かれて汎用エラーになっていた。
    if (f.size > STORY_VIDEO_MAX_BYTES) {
      setError("ファイルは40MB以下にしてください");
      return;
    }
    setVideoWarning(null);
    setVideoMeta(null);
    if (f.type.startsWith("video/")) {
      // 長さは loadedmetadata で事前チェックする (ストーリー動画は 60 秒まで)。
      const check = await checkVideoFile(f, { maxSeconds: STORY_VIDEO_MAX_SECONDS, maxBytes: STORY_VIDEO_MAX_BYTES });
      if (seq !== fileCheckSeqRef.current) return;
      if (!check.ok) {
        setError(check.error || "動画を確認できませんでした");
        return;
      }
      if (check.warning) setVideoWarning(check.warning);
      setVideoMeta({
        url: "",
        kind: "video",
        mime: f.type || null,
        sizeBytes: f.size ?? null,
        durationSec: check.probe?.durationSec ?? null,
        width: check.probe?.width ?? null,
        height: check.probe?.height ?? null,
        posterUrl: null,
      });
    }
    setError(null);
    setFile(f);
    setPreviewUrl((previous) => {
      if (previous) URL.revokeObjectURL(previous);
      return URL.createObjectURL(f);
    });
  };

  const submit = async () => {
    if (busy) return;
    setError(null);

    if (mode === "media" && !file) {
      setError("画像または動画を選択してください");
      return;
    }
    if (mode === "text" && !text.trim()) {
      setError("テキストを入力してください");
      return;
    }

    setBusy(true);
    try {
      let mediaUrl: string | null = null;
      let mediaType: "image" | "video" = "image";
      let meta: { durationSec?: number | null; width?: number | null; height?: number | null; mime?: string | null; sizeBytes?: number | null } | null = null;
      if (mode === "media" && file) {
        // P1-2: ストーリー動画の上限 (60 秒 / 40MB) はアップロード時にも適用する。
        const { urls, errors, warnings } = await uploadAttachments([file], "stories", 1, {
          maxSeconds: STORY_VIDEO_MAX_SECONDS,
          maxBytes: STORY_VIDEO_MAX_BYTES,
        });
        if (warnings.length > 0) setVideoWarning(warnings[0]);
        if (errors.length > 0 || urls.length === 0) {
          setError(errors[0] || "アップロードに失敗しました");
          return;
        }
        mediaUrl = urls[0];
        mediaType = file.type.startsWith("video/") ? "video" : "image";
        // 選択時に取得したメタデータを送る (URL はここで確定するため url は含めない)。
        if (mediaType === "video" && videoMeta) {
          const { url: _url, kind: _kind, posterUrl: _poster, ...rest } = videoMeta as any;
          meta = rest;
        }
      }

      const res = await fetch("/api/stories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mediaUrl,
          mediaType,
          caption: mode === "media" ? caption.trim() || null : text.trim(),
          bgColor: mode === "text" ? bgColor : null,
          visibility,
          meta,
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error || "投稿に失敗しました");
        return;
      }
      // サーバー側のpushStoryUpdateが全クライアントへ配信するため、
      // クライアントから同じイベントを再送して二重通知しない。
      onCreated();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "投稿に失敗しました。通信状態を確認してください");
    } finally {
      setBusy(false);
    }
  };

  if (typeof document === "undefined") return null;

  return createPortal(
    <div className="fixed inset-0 bg-black/80 z-[100] flex items-center justify-center p-4" onClick={() => { if (!busy) onClose(); }}>
      <div
        className="w-full max-w-sm max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-2xl border border-app bg-secondary shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-app">
          <span className="font-bold">ストーリーを作成</span>
          <button onClick={onClose} disabled={busy} className="text-muted hover:accent disabled:opacity-40" aria-label="閉じる"><X size={18} /></button>
        </div>

        <div className="flex gap-2 px-4 pt-3">
          <button
            onClick={() => setMode("media")}
            className={`flex-1 flex items-center justify-center gap-1.5 rounded-full py-1.5 text-sm font-semibold border transition-colors ${mode === "media" ? "accent-bg text-white border-transparent" : "border-app text-muted hover:bg-tertiary"}`}
          >
            <ImageIcon size={14} /> 写真/動画
          </button>
          <button
            onClick={() => setMode("text")}
            className={`flex-1 flex items-center justify-center gap-1.5 rounded-full py-1.5 text-sm font-semibold border transition-colors ${mode === "text" ? "accent-bg text-white border-transparent" : "border-app text-muted hover:bg-tertiary"}`}
          >
            <Type size={14} /> テキスト
          </button>
        </div>

        <div className="px-4 pt-3">
          {mode === "media" ? (
            <>
              <input ref={inputRef} type="file" accept="image/*,video/mp4,video/webm,video/quicktime" hidden onChange={(e) => { handleFile(e.target.files?.[0] || null); e.currentTarget.value = ""; }} />
              {previewUrl ? (
                <div className="relative w-full aspect-[9/16] max-h-[320px] rounded-xl overflow-hidden bg-black">
                  {file?.type.startsWith("video/") ? (
                    <video src={previewUrl} className="w-full h-full object-contain" muted controls />
                  ) : (
                    <img src={previewUrl} className="w-full h-full object-contain" alt="" />
                  )}
                  <button
                    onClick={() => { fileCheckSeqRef.current += 1; setFile(null); setVideoMeta(null); setVideoWarning(null); setPreviewUrl((previous) => { if (previous) URL.revokeObjectURL(previous); return null; }); }}
                    className="absolute top-2 right-2 bg-black/60 text-white rounded-full p-1"
                  >
                    <X size={14} />
                  </button>
                </div>
              ) : (
                <button
                  onClick={() => inputRef.current?.click()}
                  className="w-full aspect-[9/16] max-h-[320px] rounded-xl border-2 border-dashed border-app flex flex-col items-center justify-center gap-2 text-muted hover:bg-tertiary/50 transition-colors"
                >
                  <ImageIcon size={28} />
                  <span className="text-sm">タップして画像/動画を選択</span>
                </button>
              )}
              <input
                value={caption}
                onChange={(e) => setCaption(e.target.value.slice(0, 200))}
                placeholder="キャプションを追加(任意)"
                className="w-full mt-3 bg-tertiary rounded-full px-4 py-2 text-sm outline-none"
              />
            </>
          ) : (
            <div
              className="w-full aspect-[9/16] max-h-[320px] rounded-xl flex items-center justify-center p-6"
              style={{ background: bgColor }}
            >
              <textarea
                value={text}
                onChange={(e) => setText(e.target.value.slice(0, 200))}
                placeholder="今なにしてる?"
                rows={4}
                className="w-full bg-transparent text-white text-center text-xl font-bold placeholder-white/70 outline-none resize-none"
              />
            </div>
          )}
          {mode === "text" && (
            <div className="flex gap-2 mt-3 justify-center">
              {GRADIENTS.map((g) => (
                <button
                  key={g}
                  onClick={() => setBgColor(g)}
                  className={`w-7 h-7 rounded-full border-2 ${bgColor === g ? "border-white" : "border-transparent"}`}
                  style={{ background: g }}
                />
              ))}
            </div>
          )}
        </div>

        <div className="px-4 pt-3">
          <div className="text-[11px] font-bold text-muted uppercase tracking-wider mb-1.5">公開範囲</div>
          <div className="flex gap-2">
            {VIS_OPTIONS.map((o) => {
              const Icon = o.icon;
              const selected = visibility === o.key;
              return (
                <button
                  key={o.key}
                  onClick={() => setVisibility(o.key)}
                  className={`flex-1 flex flex-col items-center gap-1 rounded-xl py-2 text-[11px] font-semibold border transition-colors ${selected ? "border-[var(--accent)] accent bg-tertiary" : "border-app text-muted hover:bg-tertiary"}`}
                >
                  <Icon size={15} />
                  {o.label}
                </button>
              );
            })}
          </div>
        </div>

        {error && <div className="px-4 pt-3 text-xs text-red-400">{error}</div>}
        {videoWarning && <div className="px-4 pt-3 text-xs text-amber-300">{videoWarning}</div>}

        <div className="p-4">
          <button
            onClick={submit}
            disabled={busy}
            className="w-full accent-bg text-white rounded-full py-2.5 font-bold disabled:opacity-60 flex items-center justify-center gap-2"
          >
            {busy && <Loader2 size={16} className="animate-spin" />}
            シェアする
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
