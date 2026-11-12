"use client";
import { useState } from "react";
import { FileText, Maximize2 } from "lucide-react";
import { getAttachmentKind, getAttachmentFileName } from "@/lib/attachments";
import { optimizedImageUrl } from "@/lib/imagekitUrl";
import { findAttachmentMeta, type AttachmentMeta } from "@/lib/videoLimits";
import Lightbox from "./Lightbox";

// 投稿の画像を「元の縦横比を保ったまま」タイムラインでいい感じに見せて、
// クリックしたら元画像を拡大表示するためのコンポーネント。
// 拡大表示自体(閉じる/前後移動/保存)は共通コンポーネント Lightbox に切り出し済み。

function formatDuration(sec: number | null | undefined): string | null {
  if (sec === null || sec === undefined || !Number.isFinite(sec) || sec < 0) return null;
  const s = Math.round(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

// P1-1: タイムラインの動画は従来 `<video muted>` だけで、再生 UI・長さ・
// サムネイルが無く「無音の静止画」扱いだった。Lightbox と同じ扱いにする:
// controls + playsInline + preload="metadata" + 長さバッジ。
// poster は attachmentMeta.posterUrl があれば使い、無ければ preload="metadata" で
// ブラウザが先頭フレームを出す (ポスター生成は P2 のトランスコードと一緒に検討)。
// 動画本体のクリックは Lightbox を開かない (コントロール操作と競合するため)。
// 拡大は右上のボタンで行う。
function TimelineVideo({
  src,
  meta,
  className,
  onExpand,
}: {
  src: string;
  meta?: AttachmentMeta;
  className: string;
  onExpand: () => void;
}) {
  const [duration, setDuration] = useState<number | null>(meta?.durationSec ?? null);
  const label = formatDuration(duration);
  return (
    <div className="relative" onClick={(e) => e.stopPropagation()}>
      <video
        src={src}
        className={className}
        controls
        playsInline
        preload="metadata"
        poster={meta?.posterUrl || undefined}
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d)) setDuration(d);
        }}
      />
      {label && (
        <span className="absolute bottom-2 right-2 bg-black/70 text-white text-[11px] px-1.5 py-0.5 rounded tabular-nums pointer-events-none">
          {label}
        </span>
      )}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onExpand();
        }}
        className="absolute top-2 right-2 bg-black/60 hover:bg-black/80 text-white p-1.5 rounded-full"
        title="拡大表示"
        aria-label="動画を拡大表示"
      >
        <Maximize2 size={14} />
      </button>
    </div>
  );
}

export default function PostImages({ images, rounded = "rounded-lg", meta }: { images: string[]; rounded?: string; meta?: AttachmentMeta[] | null }) {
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
              src={optimizedImageUrl(images[0], 1200)}
              className="w-full h-full object-contain transition-transform duration-300 hover:scale-[1.02]"
              alt={findAttachmentMeta(meta, images[0])?.alt || ""}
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
            <TimelineVideo
              src={images[0]}
              meta={findAttachmentMeta(meta, images[0])}
              className="w-full max-h-[500px] object-contain bg-black"
              onExpand={() => setOpenIndex(0)}
            />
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
              <img
                src={optimizedImageUrl(img, 800)}
                loading="lazy"
                className="w-full h-full object-cover transition-transform duration-300 hover:scale-[1.03]"
                alt={findAttachmentMeta(meta, img)?.alt || ""}
              />
            )}
            {getAttachmentKind(img) === "video" && (
              <TimelineVideo
                src={img}
                meta={findAttachmentMeta(meta, img)}
                className="w-full h-full object-cover bg-black"
                onExpand={() => setOpenIndex(i)}
              />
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
