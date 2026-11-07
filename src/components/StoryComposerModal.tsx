"use client";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X, Image as ImageIcon, Type, Loader2, Globe, Users, Star } from "lucide-react";
import { uploadAttachments } from "@/lib/upload";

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
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const handleFile = (f: File | null) => {
    if (!f) return;
    if (!f.type.startsWith("image/") && !f.type.startsWith("video/")) {
      setError("画像または動画ファイルを選択してください");
      return;
    }
    if (f.size > 100 * 1024 * 1024) {
      setError("ファイルは100MB以下にしてください");
      return;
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
      if (mode === "media" && file) {
        const { urls, errors } = await uploadAttachments([file], "stories", 1);
        if (errors.length > 0 || urls.length === 0) {
          setError(errors[0] || "アップロードに失敗しました");
          return;
        }
        mediaUrl = urls[0];
        mediaType = file.type.startsWith("video/") ? "video" : "image";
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
        className="w-full max-w-sm rounded-2xl border border-app bg-secondary shadow-2xl overflow-hidden"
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
                    onClick={() => { setFile(null); setPreviewUrl((previous) => { if (previous) URL.revokeObjectURL(previous); return null; }); }}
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
