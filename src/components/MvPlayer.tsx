"use client";
// MV (ミュージックビデオ) プレイヤー (/music 用)。
// 曲の「MV」ボタンから開くモーダル。公式 MV は Google ドライブ (専用フォルダ xcord-mv) に
// 置いてあり、Google の正式な方法であるプレビュー iframe で流す (mvLibrary.ts の
// MV_PLAYBACK を "direct" にすれば直リンク <video> に切り替えられる。直リンクは混雑時に
// 上限エラーが出ることがあるため、未認証での実測で安定すると確認できた場合のみ切り替える)。
// YouTube の iframe / リンクは使わない (学校の PC でブロックされるため)。
// 開いたら BGM を止める (MV の音と二重にならないため。位置はレジューム用に保存される)。
// 閉じたら動画も止まる (アンマウントで停止 + 明示的に pause)。
// 全画面はプレイヤーの標準コントロールから使える。
// 透明バグ注意: 以前は bg-[var(--bg)] / border-[var(--border)] を使っていたが、
// --bg / --border はリポジトリ内に存在しないため背景が完全な透明になっていた。
// 必ず bg-primary (全テーマで不透明) と border-app を使うこと (LyricsFloat.tsx と同じ修正)。
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Clapperboard, X } from "lucide-react";
import { getMvEntry, getMvUrl, MV_PLAYBACK } from "@/lib/mvLibrary";
import { stopIllitBgm } from "@/lib/illitBgm";
import type { MusicSong } from "@/lib/musicLibrary";

function formatDuration(sec?: number): string {
  if (sec === undefined || sec === null || !Number.isFinite(sec)) return "";
  return `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;
}

export default function MvPlayer({
  song,
  onClose,
}: {
  /** 観る曲。null のときは表示しない。 */
  song: MusicSong | null;
  onClose: () => void;
}) {
  const entry = song ? getMvEntry(song.id) : undefined;
  const url = entry ? getMvUrl(entry) : null;
  const [failed, setFailed] = useState(false);
  const [duration, setDuration] = useState<number | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);

  // MV を開いたら BGM を止める (MV の音と二重にならないため)。
  // stopIllitBgm() は今の位置をレジューム用に保存する。
  useEffect(() => {
    if (!song || !entry) return;
    stopIllitBgm();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [song?.id]);

  // 曲が変わったら状態をリセットする。
  useEffect(() => {
    setFailed(false);
    setDuration(null);
  }, [entry?.songId]);

  // Esc で閉じる。
  useEffect(() => {
    if (!song) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [song, onClose]);

  const close = () => {
    try {
      videoRef.current?.pause();
    } catch {
      /* 止められなくても閉じる */
    }
    onClose();
  };

  if (!song || !entry || typeof document === "undefined") return null;

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
      role="dialog"
      aria-label={`MV: ${entry.title}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="w-full max-w-3xl rounded-xl border border-app bg-primary shadow-xl overflow-hidden">
        <div className="flex items-center gap-2 px-3 py-2">
          <Clapperboard size={16} className="shrink-0 text-muted" />
          <span className="text-sm font-bold truncate flex-1" title={`${entry.title} — ${entry.artist}`}>
            {entry.title} — {entry.artist}
          </span>
          <button onClick={close} className="btn !px-1.5 !py-1 shrink-0" title="MVを閉じる" aria-label="MVを閉じる">
            <X size={16} />
          </button>
        </div>
        <div className="relative bg-black aspect-video">
          {!url ? (
            <div className="absolute inset-0 flex items-center justify-center px-6 text-center text-sm text-white/70">
              MVを準備中です
            </div>
          ) : failed ? (
            <div className="absolute inset-0 flex items-center justify-center px-6 text-center text-sm text-white/70">
              MVを読み込めませんでした
            </div>
          ) : MV_PLAYBACK === "preview" ? (
            <iframe
              src={url}
              className="absolute inset-0 h-full w-full border-0"
              allow="autoplay; fullscreen"
              allowFullScreen
              title={`MV: ${entry.title}`}
            />
          ) : (
            <video
              ref={videoRef}
              src={url}
              className="absolute inset-0 h-full w-full"
              controls
              autoPlay
              playsInline
              preload="auto"
              onLoadedMetadata={(e) => {
                const d = e.currentTarget.duration;
                if (Number.isFinite(d)) setDuration(d);
              }}
              onError={() => setFailed(true)}
            />
          )}
        </div>
        <div className="flex items-center gap-2 px-3 py-2 text-xs text-muted">
          <span className="tabular-nums">{duration ? formatDuration(duration) : formatDuration(entry.durationSec)}</span>
          <span>公式MV (Google ドライブに保存)</span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
