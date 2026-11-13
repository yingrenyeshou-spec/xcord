"use client";
import { useState } from "react";
import { FileText } from "lucide-react";
import { safeHref } from "@/lib/safeHref";
import { getAttachmentKind, getAttachmentFileName } from "@/lib/attachments";
import { optimizedImageUrl } from "@/lib/imagekitUrl";
import Lightbox from "./Lightbox";

// チャンネル/DM/グループメッセージの添付(images配列)を、種類に応じて
// 画像はサムネイル、動画は再生プレイヤー、それ以外(HTML等)はダウンロードリンクとして表示する。
//
// 画像・動画のサムネイルはクリックで共通のLightboxを開き、拡大表示・前後移動・
// 保存ができるようにする(以前はサムネイルを開く/保存する手段が無く、
// 縮小されたサムネイルを右クリック/長押しするしかなかった)。
export default function AttachmentGrid({
  urls,
  maxSize = 220,
}: {
  urls: string[];
  maxSize?: number;
}) {
  const [openIndex, setOpenIndex] = useState<number | null>(null);

  if (!urls || urls.length === 0) return null;

  return (
    <div className="flex gap-1 flex-wrap mt-1">
      {urls.map((url, i) => {
        const kind = getAttachmentKind(url);
        if (kind === "image") {
          return (
            <img
              key={i}
              src={optimizedImageUrl(url, 800)}
              loading="lazy"
              // maxSize(チャンネル 360px)固定だと、狭い画面のメッセージバブル
              // より幅が広くなって右にはみ出す。コンテナ幅で頭打ちにする。
              style={{ maxWidth: `min(100%, ${maxSize}px)`, maxHeight: maxSize }}
              className="rounded-lg object-cover cursor-zoom-in"
              alt=""
              onClick={() => setOpenIndex(i)}
            />
          );
        }
        if (kind === "video") {
          return (
            <video
              key={i}
              src={url}
              controls
              playsInline
              preload="metadata"
              style={{ maxWidth: `min(100%, ${maxSize}px)`, maxHeight: maxSize }}
              className="rounded-lg bg-black"
            />
          );
        }
        const name = getAttachmentFileName(url);
        const href = safeHref(url);
        if (!href) return null;
        return (
          <a
            key={i}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-2 px-3 py-2 rounded-lg border border-app bg-tertiary/50 hover:bg-tertiary text-xs max-w-[220px]"
            title={name}
          >
            <FileText size={16} className="shrink-0" />
            <span className="truncate">{name}</span>
          </a>
        );
      })}
      {openIndex !== null && (
        <Lightbox images={urls} index={openIndex} onClose={() => setOpenIndex(null)} onChangeIndex={setOpenIndex} />
      )}
    </div>
  );
}
