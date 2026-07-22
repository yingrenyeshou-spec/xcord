"use client";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { X, ChevronLeft, ChevronRight, FileText } from "lucide-react";
import { getAttachmentKind, getAttachmentFileName } from "@/lib/attachments";

// 投稿の画像を「元の縦横比を保ったまま」タイムラインでいい感じに見せて、
// クリックしたら元画像を拡大表示するためのコンポーネント。

function Lightbox({ images, index, onClose, onChangeIndex }: { images: string[]; index: number; onClose: () => void; onChangeIndex: (i: number) => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowRight" && images.length > 1) onChangeIndex((index + 1) % images.length);
      if (e.key === "ArrowLeft" && images.length > 1) onChangeIndex((index - 1 + images.length) % images.length);
    };
    window.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [index, images.length, onClose, onChangeIndex]);

  if (typeof document === "undefined") return null;

  return createPortal(
    <div
      className="fixed inset-0 bg-black/90 z-[100] flex items-center justify-center animate-fade-in"
      onClick={onClose}
    >
      <button
        onClick={(e) => { e.stopPropagation(); onClose(); }}
        className="absolute top-4 right-4 text-white/80 hover:text-white p-2 rounded-full hover:bg-white/10 transition-colors"
        title="閉じる"
      >
        <X size={26} />
      </button>
      {images.length > 1 && (
        <button
          onClick={(e) => { e.stopPropagation(); onChangeIndex((index - 1 + images.length) % images.length); }}
          className="absolute left-2 sm:left-4 text-white/80 hover:text-white p-2 rounded-full hover:bg-white/10 transition-colors"
          title="前の画像"
        >
          <ChevronLeft size={30} />
        </button>
      )}
      {(() => {
        const url = images[index];
        const kind = getAttachmentKind(url);
        if (kind === "video") {
          return (
            <video
              src={url}
              controls
              autoPlay
              onClick={(e) => e.stopPropagation()}
              className="max-w-[92vw] max-h-[92vh] select-none"
            />
          );
        }
        if (kind === "file") {
          return (
            <a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
              className="flex items-center gap-3 bg-secondary rounded-xl px-6 py-5 text-white"
            >
              <FileText size={24} />
              <span>{getAttachmentFileName(url)}</span>
            </a>
          );
        }
        return (
          <img
            src={url}
            alt=""
            onClick={(e) => e.stopPropagation()}
            className="max-w-[92vw] max-h-[92vh] object-contain select-none"
            draggable={false}
          />
        );
      })()}
      {images.length > 1 && (
        <button
          onClick={(e) => { e.stopPropagation(); onChangeIndex((index + 1) % images.length); }}
          className="absolute right-2 sm:right-4 text-white/80 hover:text-white p-2 rounded-full hover:bg-white/10 transition-colors"
          title="次の画像"
        >
          <ChevronRight size={30} />
        </button>
      )}
      {images.length > 1 && (
        <div className="absolute bottom-4 left-1/2 -translate-x-1/2 text-white/70 text-sm tabular-nums">
          {index + 1} / {images.length}
        </div>
      )}
    </div>,
    document.body
  );
}

export default function PostImages({ images, rounded = "rounded-lg" }: { images: string[]; rounded?: string }) {
  const [openIndex, setOpenIndex] = useState<number | null>(null);
  // 画像1枚のときは元の縦横比を計測して、クロップせず自然なサイズで表示する
  const [singleRatio, setSingleRatio] = useState<number | null>(null);

  if (!images.length) return null;

  const openAt = (i: number) => (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setOpenIndex(i);
  };

  if (images.length === 1) {
    const kind = getAttachmentKind(images[0]);
    return (
      <>
        <div
          className={`mt-2 ${rounded} overflow-hidden border border-app bg-tertiary/30 cursor-zoom-in max-h-[500px] flex items-center justify-center`}
          style={kind === "image" && singleRatio ? { aspectRatio: `${singleRatio}` } : undefined}
          onClick={openAt(0)}
        >
          {kind === "image" && (
            <img
              src={images[0]}
              className="w-full h-full object-contain transition-transform duration-300 hover:scale-[1.02]"
              alt=""
              onLoad={(e) => {
                const img = e.currentTarget;
                if (img.naturalWidth && img.naturalHeight) {
                  // 極端に縦長・横長すぎる画像はタイムラインの高さを抑える
                  const r = Math.min(Math.max(img.naturalWidth / img.naturalHeight, 0.55), 2.2);
                  setSingleRatio(r);
                }
              }}
            />
          )}
          {kind === "video" && (
            <video src={images[0]} className="w-full max-h-[500px] object-contain" muted />
          )}
          {kind === "file" && (
            <div className="flex items-center gap-2 text-muted py-8">
              <FileText size={20} />
              <span className="text-sm">{getAttachmentFileName(images[0])}</span>
            </div>
          )}
        </div>
        {openIndex !== null && (
          <Lightbox images={images} index={openIndex} onClose={() => setOpenIndex(null)} onChangeIndex={setOpenIndex} />
        )}
      </>
    );
  }

  const gridCols = images.length === 2 ? "grid-cols-2" : images.length === 3 ? "grid-cols-2" : "grid-cols-2";

  return (
    <>
      <div className={`grid gap-1 mt-2 ${gridCols} ${rounded} overflow-hidden`}>
        {images.slice(0, 4).map((img, i) => (
          <div
            key={i}
            className={`relative bg-tertiary/30 cursor-zoom-in overflow-hidden ${images.length === 3 && i === 0 ? "row-span-2" : ""}`}
            style={{ aspectRatio: images.length === 3 && i === 0 ? "1 / 2" : "1 / 1" }}
            onClick={openAt(i)}
          >
            {getAttachmentKind(img) === "image" && (
              <img src={img} className="w-full h-full object-cover transition-transform duration-300 hover:scale-[1.03]" alt="" />
            )}
            {getAttachmentKind(img) === "video" && (
              <video src={img} className="w-full h-full object-cover" muted />
            )}
            {getAttachmentKind(img) === "file" && (
              <div className="w-full h-full flex flex-col items-center justify-center gap-1 text-muted px-2">
                <FileText size={20} />
                <span className="text-[10px] truncate w-full text-center">{getAttachmentFileName(img)}</span>
              </div>
            )}
            {i === 3 && images.length > 4 && (
              <div className="absolute inset-0 bg-black/50 flex items-center justify-center text-white font-bold text-lg">
                +{images.length - 4}
              </div>
            )}
          </div>
        ))}
      </div>
      {openIndex !== null && (
        <Lightbox images={images} index={openIndex} onClose={() => setOpenIndex(null)} onChangeIndex={setOpenIndex} />
      )}
    </>
  );
}
