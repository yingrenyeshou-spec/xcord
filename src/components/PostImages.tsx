"use client";
import { useEffect, useState } from "react";
import { FileText, Maximize2, Mic } from "lucide-react";
import { getAttachmentKind, getAttachmentFileName } from "@/lib/attachments";
import { isAllowedPostImageUrl, optimizedImageUrl } from "@/lib/imagekitUrl";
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
  fill = false,
}: {
  src: string;
  meta?: AttachmentMeta;
  className: string;
  onExpand: () => void;
  // 2026-12-15 連続スイープ 0341 #12: グリッドセル内では absolute inset-0
  // でセルいっぱいに敷く。従来はルートに高さが無く video の h-full が
  // auto 扱いになり、縦長動画はセル (1/1 + overflow-hidden) の外へ
  // はみ出してコントロールが切れ操作できなかった。
  fill?: boolean;
}) {
  const [duration, setDuration] = useState<number | null>(meta?.durationSec ?? null);
  const label = formatDuration(duration);
  return (
    <div className={fill ? "absolute inset-0" : "relative w-full"} onClick={(e) => e.stopPropagation()}>
      <video
        src={src}
        className={className}
        controls
        playsInline
        preload="metadata"
        poster={meta?.posterUrl && isAllowedPostImageUrl(meta.posterUrl) ? meta.posterUrl : undefined}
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

  // C1 (2026-11-19): 修正前に保存された外部ホストの画像 URL は表示しない。
  // 生 URL を <img>/<video> に入れると閲覧者の IP・UA・閲覧時刻がそのホストへ
  // 漏れる (トラッキングピクセル)。許可ホストは ImageKit + Giphy のみ。
  // 以降このコンポーネント内では images ではなく safeImages を使う
  // (Lightbox へ渡す配列も同じものにし、インデックスのズレを防ぐ)。
  const safeImages = images.filter((u) => isAllowedPostImageUrl(u));

  // 2026-12-15 連続スイープ 0341 #13: 添付が減って openIndex が範囲外に
  // なったら末尾へ clamp し、0枚なら閉じる (従来は範囲外表示のまま残り、
  // 添付が戻ると勝手に再オープンしていた)。
  useEffect(() => {
    if (openIndex === null) return;
    if (safeImages.length === 0) setOpenIndex(null);
    else if (openIndex >= safeImages.length) setOpenIndex(safeImages.length - 1);
    else if (openIndex < 0) setOpenIndex(0);
  }, [openIndex, safeImages.length]);
  // effect 反映前の一描画でも範囲外を渡さない。
  const clampedOpenIndex =
    openIndex === null || safeImages.length === 0
      ? null
      : Math.min(Math.max(openIndex, 0), safeImages.length - 1);

  if (!safeImages.length) return null;

  const openAt = (i: number) => (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setOpenIndex(i);
  };

  if (safeImages.length === 1) {
    const kind = getAttachmentKind(safeImages[0]);
    return (
      <>
        <div
          className={`mt-2 ${rounded} overflow-hidden border border-app bg-tertiary/30 cursor-zoom-in max-h-[500px] flex items-center justify-center`}
          style={kind === "image" && singleRatio ? { aspectRatio: `${singleRatio}` } : undefined}
          onClick={openAt(0)}
        >
          {kind === "image" && (
            <img
              src={optimizedImageUrl(safeImages[0], 1200)}
              loading="lazy"
              className="w-full h-full object-contain transition-transform duration-300 hover:scale-[1.02]"
              alt={findAttachmentMeta(meta, safeImages[0])?.alt || ""}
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
              src={safeImages[0]}
              meta={findAttachmentMeta(meta, safeImages[0])}
              className="w-full max-h-[500px] object-contain bg-black"
              onExpand={() => setOpenIndex(0)}
            />
          )}
          {kind === "audio" && (
            <div className="w-full px-4 py-5 flex flex-col items-center gap-2">
              <Mic size={22} className="text-muted" />
              <audio controls src={safeImages[0]} preload="metadata" className="w-full max-w-md" onClick={(e) => e.stopPropagation()} />
              <span className="text-xs text-muted truncate max-w-full">{getAttachmentFileName(safeImages[0])}</span>
            </div>
          )}
          {kind === "file" && (
            <div className="flex items-center gap-2 text-muted py-8">
              <FileText size={20} />
              <span className="text-sm">{getAttachmentFileName(safeImages[0])}</span>
            </div>
          )}
        </div>
        {clampedOpenIndex !== null && (
          <Lightbox images={safeImages} index={clampedOpenIndex} onClose={() => setOpenIndex(null)} onChangeIndex={setOpenIndex} />
        )}
      </>
    );
  }

  const gridCols = safeImages.length === 2 ? "grid-cols-2" : safeImages.length === 3 ? "grid-cols-2" : "grid-cols-2";

  return (
    <>
      <div className={`grid gap-1 mt-2 ${gridCols} ${rounded} overflow-hidden`}>
        {safeImages.slice(0, 4).map((img, i) => (
          <div
            key={i}
            className={`relative bg-tertiary/30 cursor-zoom-in overflow-hidden ${safeImages.length === 3 && i === 0 ? "row-span-2" : ""}`}
            style={{ aspectRatio: safeImages.length === 3 && i === 0 ? "1 / 2" : "1 / 1" }}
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
                fill
                onExpand={() => setOpenIndex(i)}
              />
            )}
            {getAttachmentKind(img) === "audio" && (
              <div className="w-full h-full flex flex-col items-center justify-center gap-1 text-muted px-2">
                <Mic size={20} />
                <audio controls src={img} preload="metadata" className="w-full max-w-[180px]" onClick={(e) => e.stopPropagation()} />
                <span className="text-[11px] truncate w-full text-center">{getAttachmentFileName(img)}</span>
              </div>
            )}
            {getAttachmentKind(img) === "file" && (
              <div className="w-full h-full flex flex-col items-center justify-center gap-1 text-muted px-2">
                <FileText size={20} />
                <span className="text-[11px] truncate w-full text-center">{getAttachmentFileName(img)}</span>
              </div>
            )}
            {i === 3 && safeImages.length > 4 && (
              <div className="absolute inset-0 bg-black/50 flex items-center justify-center text-white font-bold text-lg pointer-events-none">
                +{safeImages.length - 4}
              </div>
            )}
          </div>
        ))}
      </div>
      {clampedOpenIndex !== null && (
        <Lightbox images={safeImages} index={clampedOpenIndex} onClose={() => setOpenIndex(null)} onChangeIndex={setOpenIndex} />
      )}
    </>
  );
}
