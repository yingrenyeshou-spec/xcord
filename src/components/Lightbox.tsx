"use client";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { X, ChevronLeft, ChevronRight, FileText, Download, Loader2, Mic } from "lucide-react";
import { getAttachmentKind, getAttachmentFileName } from "@/lib/attachments";
import { optimizedImageUrl } from "@/lib/imagekitUrl";
import { safeHref } from "@/lib/safeHref";

// 画像/動画を全画面表示するための共通ライトボックス。
// タイムライン投稿(PostImages)・チャンネル/DM/グループの添付(AttachmentGrid)の
// 両方から使い回す。
//
// 「保存」ボタンについて: 添付はImageKitなど別オリジンのCDN URLのため、
// <a download> をそのまま付けてもcrossOriginリソースではブラウザに無視され、
// ただ新しいタブで開くだけになって「保存できない」状態になりやすい。
// そのため fetch → Blob化 → blob: URL に対して download することで、
// オリジンに関わらず確実に保存ダイアログ/ダウンロードが走るようにする
// (fetch自体が失敗した場合のみ、新しいタブで開く従来動作にフォールバックする)。
async function saveAttachment(url: string, filename: string) {
  try {
    const res = await fetch(url, { mode: "cors" });
    if (!res.ok) throw new Error(`failed to fetch (${res.status})`);
    const blob = await res.blob();
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = blobUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 10_000);
  } catch {
    // CORSやネットワークエラーで取得できない場合は、せめて新しいタブで開いて
    // 右クリック/長押しで保存できるようにする
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

export default function Lightbox({
  images,
  index,
  onClose,
  onChangeIndex,
  protectedMode = false,
  watermarkText,
}: {
  images: string[];
  index: number;
  onClose: () => void;
  onChangeIndex: (i: number) => void;
  // 2026-12-13 連続スイープ 0541 #31: DMスクショ防止中はライトボックスが
  // bodyポータルでぼかし・透かしの外に出て保存ボタンまで使えた。
  // protectedMode では保存を隠し、右クリックを止め、ウィンドウが隠れたら
  // ぼかし、透かしを重ねる (DM画面側と同じ抑止をライトボックスにも効かせる)。
  protectedMode?: boolean;
  watermarkText?: string;
}) {
  const [saving, setSaving] = useState(false);
  // 2026-12-15 連続スイープ 0341 #13: 添付の増減で index が範囲外に
  // なっても範囲内へ clamp して表示し、親の state も追従させる
  // (0枚のときは下で何も描画しない)。
  const clampedIndex =
    images.length === 0 ? 0 : Math.min(Math.max(index, 0), images.length - 1);
  useEffect(() => {
    if (images.length > 0 && index !== clampedIndex) onChangeIndex(clampedIndex);
  }, [images.length, index, clampedIndex, onChangeIndex]);
  const [windowHidden, setWindowHidden] = useState(false);

  useEffect(() => {
    if (!protectedMode) { setWindowHidden(false); return; }
    const update = () => setWindowHidden(document.hidden || !document.hasFocus());
    update();
    window.addEventListener("blur", update);
    window.addEventListener("focus", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.removeEventListener("blur", update);
      window.removeEventListener("focus", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, [protectedMode]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowRight" && images.length > 1) onChangeIndex((clampedIndex + 1) % images.length);
      if (e.key === "ArrowLeft" && images.length > 1) onChangeIndex((clampedIndex - 1 + images.length) % images.length);
    };
    window.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [clampedIndex, images.length, onClose, onChangeIndex]);

  if (typeof document === "undefined") return null;
  if (images.length === 0) return null;

  const url = images[clampedIndex];
  const kind = getAttachmentKind(url);

  const handleSave = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (saving) return;
    setSaving(true);
    try {
      await saveAttachment(url, getAttachmentFileName(url));
    } finally {
      setSaving(false);
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 bg-black/90 z-[100] flex items-center justify-center animate-fade-in"
      onClick={onClose}
      onContextMenu={protectedMode ? (e) => e.preventDefault() : undefined}
    >
      <div className="absolute top-4 right-4 flex items-center gap-2">
        {kind !== "file" && !protectedMode && (
          <button
            onClick={handleSave}
            disabled={saving}
            className="text-white/80 hover:text-white p-2 rounded-full hover:bg-white/10 transition-colors disabled:opacity-60"
            title="保存"
          >
            {saving ? <Loader2 size={22} className="animate-spin" /> : <Download size={22} />}
          </button>
        )}
        <button
          onClick={(e) => { e.stopPropagation(); onClose(); }}
          className="text-white/80 hover:text-white p-2 rounded-full hover:bg-white/10 transition-colors"
          title="閉じる"
        >
          <X size={26} />
        </button>
      </div>
      {images.length > 1 && (
        <button
          onClick={(e) => { e.stopPropagation(); onChangeIndex((clampedIndex - 1 + images.length) % images.length); }}
          className="absolute left-2 sm:left-4 text-white/80 hover:text-white p-2 rounded-full hover:bg-white/10 transition-colors"
          title="前の画像"
        >
          <ChevronLeft size={30} />
        </button>
      )}
      {kind === "video" && (
        <video
          src={url}
          controls
          controlsList={protectedMode ? "nodownload" : undefined}
          autoPlay
          playsInline
          preload="metadata"
          onClick={(e) => e.stopPropagation()}
          className="max-w-[92vw] max-h-[92vh] select-none"
        />
      )}
      {kind === "audio" && (
        <div className="flex flex-col items-center gap-4 px-4" onClick={(e) => e.stopPropagation()}>
          <Mic size={32} className="text-white/80" />
          <audio
            src={url}
            controls
            autoPlay
            preload="metadata"
            className="w-[min(480px,92vw)]"
          />
          <span className="text-white/70 text-sm truncate max-w-[92vw]">{getAttachmentFileName(url)}</span>
        </div>
      )}
      {kind === "file" && protectedMode && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="flex items-center gap-3 bg-secondary rounded-xl px-6 py-5 text-white select-none"
        >
          <FileText size={24} />
          <span>{getAttachmentFileName(url)}</span>
        </div>
      )}
      {kind === "file" && !protectedMode && safeHref(url) && (
        <a
          href={safeHref(url) as string}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          className="flex items-center gap-3 bg-secondary rounded-xl px-6 py-5 text-white"
        >
          <FileText size={24} />
          <span>{getAttachmentFileName(url)}</span>
        </a>
      )}
      {kind === "image" && (
        <img
          src={optimizedImageUrl(url, 1600)}
          alt=""
          onClick={(e) => e.stopPropagation()}
          className="max-w-[92vw] max-h-[92vh] object-contain select-none"
          draggable={false}
        />
      )}
      {images.length > 1 && (
        <button
          onClick={(e) => { e.stopPropagation(); onChangeIndex((clampedIndex + 1) % images.length); }}
          className="absolute right-2 sm:right-4 text-white/80 hover:text-white p-2 rounded-full hover:bg-white/10 transition-colors"
          title="次の画像"
        >
          <ChevronRight size={30} />
        </button>
      )}
      {protectedMode && watermarkText && (
        <div className="absolute inset-0 overflow-hidden pointer-events-none select-none" aria-hidden="true">
          <div className="absolute -inset-8 flex flex-col justify-around -rotate-12 opacity-[0.08]">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="whitespace-nowrap text-center text-sm font-bold tracking-wide text-white">
                {`${watermarkText}\u3000\u3000`.repeat(4)}
              </div>
            ))}
          </div>
        </div>
      )}
      {protectedMode && windowHidden && (
        <div className="absolute inset-0 backdrop-blur-xl bg-black/40 pointer-events-none" aria-hidden="true" />
      )}
      {images.length > 1 && (
        <div className="absolute bottom-4 left-1/2 -translate-x-1/2 text-white/70 text-sm tabular-nums">
          {clampedIndex + 1} / {images.length}
        </div>
      )}
    </div>,
    document.body
  );
}
