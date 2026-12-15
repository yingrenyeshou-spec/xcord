"use client";
import { useEffect, useState } from "react";
import { FileText } from "lucide-react";
import { safeHref } from "@/lib/safeHref";
import { getAttachmentKind, getAttachmentFileName } from "@/lib/attachments";
import { optimizedImageUrl, isAllowedPostImageUrl } from "@/lib/imagekitUrl";
import Lightbox from "./Lightbox";

// チャンネル/DM/グループメッセージの添付(images配列)を、種類に応じて
// 画像はサムネイル、動画は再生プレイヤー、音声は波形＋再生プレイヤー、
// それ以外(HTML等)はダウンロードリンクとして表示する。
//
// 画像・動画のサムネイルはクリックで共通のLightboxを開き、拡大表示・前後移動・
// 保存ができるようにする(以前はサムネイルを開く/保存する手段が無く、
// 縮小されたサムネイルを右クリック/長押しするしかなかった)。
// URL から決定的な疑似波形 (16 本) を作る。再描画しても同じ形になる
// (実際の音声波形ではなく見た目の目安。録音データの波形解析はしない)。
function waveformBars(url: string): number[] {
  let h = 0;
  for (let i = 0; i < url.length; i++) h = (h * 31 + url.charCodeAt(i)) >>> 0;
  const bars: number[] = [];
  for (let i = 0; i < 16; i++) {
    h = (h * 1103515245 + 12345) >>> 0;
    bars.push(5 + (h % 20));
  }
  return bars;
}

export default function AttachmentGrid({
  urls,
  maxSize = 220,
  protectedMode = false,
  watermarkText,
  allowPrivateFolders,
}: {
  urls: string[];
  maxSize?: number;
  // 2026-12-13 連続スイープ 0541 #31: DMスクショ防止をライトボックスへ伝える。
  protectedMode?: boolean;
  watermarkText?: string;
  // 2026-12-15 連続スイープ 0941 B班 #1: dm/ 等の私的フォルダ添付を
  // 表示してよい面 (DM/グループ) だけが明示する。チャンネルは未指定で
  // 私的フォルダを弾く。
  allowPrivateFolders?: readonly string[];
}) {
  const [openIndex, setOpenIndex] = useState<number | null>(null);

  // C1 (2026-11-19): 修正前に保存された外部ホストの添付 URL は表示しない。
  // <img>/<video>/<audio> に生 URL を入れると閲覧者の IP・UA・閲覧時刻が
  // そのホストへ漏れる (トラッキングピクセル)。許可ホストは ImageKit + Giphy のみ。
  // ファイル種別のダウンロードリンクも同じ配列のためまとめて弾く
  // (正規の添付はすべて /api/upload 経由の ImageKit URL か Giphy の GIF)。
  // Lightbox へ渡す配列も同じものにし、インデックスのズレを防ぐ。
  const safeUrls = (urls || []).filter((u) => isAllowedPostImageUrl(u, { allowPrivateFolders }));

  // 2026-12-15 連続スイープ 0341 #13 (PostImages と同型): 添付が減って
  // openIndex が範囲外になったら clamp し、0枚なら閉じる
  // (添付が戻ったときの勝手な再オープンを防ぐ)。
  useEffect(() => {
    if (openIndex === null) return;
    if (safeUrls.length === 0) setOpenIndex(null);
    else if (openIndex >= safeUrls.length) setOpenIndex(safeUrls.length - 1);
    else if (openIndex < 0) setOpenIndex(0);
  }, [openIndex, safeUrls.length]);
  const clampedOpenIndex =
    openIndex === null || safeUrls.length === 0
      ? null
      : Math.min(Math.max(openIndex, 0), safeUrls.length - 1);

  if (!safeUrls.length) return null;

  return (
    <div className="flex gap-1 flex-wrap mt-1">
      {safeUrls.map((url, i) => {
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
        if (kind === "audio") {
          const bars = waveformBars(url);
          return (
            <div key={i} className="flex items-center gap-2 px-3 py-2 rounded-lg border border-app bg-tertiary/50 w-full max-w-[280px]">
              <div className="flex items-end gap-[2px] h-6 shrink-0 text-muted" aria-hidden="true">
                {bars.map((h, j) => (
                  <span key={j} className="w-[3px] rounded-full bg-current opacity-60" style={{ height: `${h}px` }} />
                ))}
              </div>
              <audio src={url} controls preload="metadata" className="h-8 min-w-0 flex-1" />
            </div>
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
      {clampedOpenIndex !== null && (
        <Lightbox images={safeUrls} index={clampedOpenIndex} onClose={() => setOpenIndex(null)} onChangeIndex={setOpenIndex} protectedMode={protectedMode} watermarkText={watermarkText} />
      )}
    </div>
  );
}
