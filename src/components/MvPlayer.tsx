"use client";
// MV (ミュージックビデオ) プレイヤー (/music 用)。
// 曲の「MV」ボタンから開くモーダル。公式 MV は Google ドライブ (専用フォルダ xcord-mv) に
// 置いてあり、Google の正式な方法であるプレビュー iframe で流す (mvLibrary.ts の
// MV_PLAYBACK を "direct" にすれば直リンク <video> に切り替えられる。直リンクは混雑時に
// 上限エラーが出ることがあるため、未認証での実測で安定すると確認できた場合のみ切り替える)。
// YouTube の iframe / リンクは使わない (学校の PC でブロックされるため)。
// 開いたら BGM を一時停止する (MV の音と二重にならないため。閉じたら同じ位置から再開する)。
// 閉じたら動画も止まる (アンマウントで停止 + 明示的に pause)。
// 全画面はプレイヤーの標準コントロールから使える。
// 透明バグ注意: 以前は bg-[var(--bg)] / border-[var(--border)] を使っていたが、
// --bg / --border はリポジトリ内に存在しないため背景が完全な透明になっていた。
// 必ず bg-primary (全テーマで不透明) と border-app を使うこと (LyricsFloat.tsx と同じ修正)。
// 連続再生: playlist を渡すと「前のMV / 次のMV」ボタンと自動で次へ進む切替が出る。
// 歌詞: 歌詞がある曲だけ「歌詞を見る」ボタンが出る。歌詞はボタンで開いたときだけ
// 表示する (自動表示しない。ユーザー決定)。同期位置は MV の映像時刻から
// MV 開始オフセット (mvOffsetSec) を引いたもの。
// 再生の確実性 (2026-11-22): 直リンク <video> がエラーになったら 1 回だけ
// 再読み込みし、それでもダメなら Drive プレビュー iframe に切り替える
// (無言の黒画面にしない)。プレビューでも観られない場合は直リンクへの
// 再試行ボタンを出す。MEGA ミラーは未実装 (Drive の 1 日のダウンロード上限に
// 達したときの最終手段として検討課題に残す)。
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Clapperboard, ListVideo, ScrollText, SkipBack, SkipForward, X } from "lucide-react";
import { getMvEntry, getMvPreviewUrl, getMvUrl, MV_PLAYBACK } from "@/lib/mvLibrary";
import { mvOffsetSec, rhythmMvSongId } from "@/components/RhythmBgMv";
import { isIllitBgmPlaying, pauseIllitBgm, resumeIllitBgmUser, setIllitMvOpen } from "@/lib/illitBgm";
import { hasLyrics } from "@/lib/lyrics";
import LyricsView from "@/components/LyricsView";
import type { MusicSong } from "@/lib/musicLibrary";

function formatDuration(sec?: number): string {
  if (sec === undefined || sec === null || !Number.isFinite(sec)) return "";
  return `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;
}

/** 連続再生 (自動で次の MV へ) のオン/オフの localStorage キー。既定はオン。 */
export const MV_AUTO_ADVANCE_KEY = "xcord:mv:auto-advance";

function loadMvAutoAdvance(): boolean {
  try {
    if (typeof localStorage === "undefined") return true;
    const v = localStorage.getItem(MV_AUTO_ADVANCE_KEY);
    if (v === null) return true;
    return v !== "0" && v !== "false";
  } catch {
    return true;
  }
}

function saveMvAutoAdvance(enabled: boolean): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(MV_AUTO_ADVANCE_KEY, enabled ? "1" : "0");
  } catch {
    /* 保存できなくても進む */
  }
}

export default function MvPlayer({
  song,
  onClose,
  playlist,
  onSongChange,
}: {
  /** 観る曲。null のときは表示しない。 */
  song: MusicSong | null;
  onClose: () => void;
  /** MV 連続再生する曲一覧 (この曲を含む)。渡すと前/次のボタンと自動進行が出る。 */
  playlist?: MusicSong[] | null;
  /** 次/前へで曲が変わったとき (親が mvSong を持つ場合に渡す)。
   * 渡さないときは MvPlayer 内で曲を持ち替える。 */
  onSongChange?: (song: MusicSong) => void;
}) {
  // 親が onSongChange を渡さないときの内部持ち替え用。
  const [localSong, setLocalSong] = useState<MusicSong | null>(null);
  const effectiveSong = onSongChange ? song : (localSong ?? song);
  const entry = effectiveSong ? getMvEntry(effectiveSong.id) : undefined;
  const url = entry ? getMvUrl(entry) : null;
  const previewUrl = entry ? getMvPreviewUrl(entry) : null;
  const [duration, setDuration] = useState<number | null>(null);
  // 再生フォールバックの状態: "direct" (直リンク <video>) → エラー時に 1 回再読込 →
  // それでもダメなら "preview" (Drive プレビュー iframe) → 手動で "direct" に戻せる。
  const [playbackMode, setPlaybackMode] = useState<"direct" | "preview">("direct");
  const [retried, setRetried] = useState(false);
  const [videoKey, setVideoKey] = useState(0);
  const [autoAdvance, setAutoAdvance] = useState(() => loadMvAutoAdvance());
  const [showLyrics, setShowLyrics] = useState(false);
  const [videoTimeSec, setVideoTimeSec] = useState(0);
  const videoRef = useRef<HTMLVideoElement>(null);
  // MV を開く前に音楽が鳴っていたかどうか (閉じたときに再開するため)。
  // 曲送りで MV が切り替わっても初回だけ記録する (2曲目以降は一時停止中のため
  // isIllitBgmPlaying() が false になり、再記録すると再開しなくなる)。
  const mvMusicRef = useRef<{ wasPlaying: boolean } | null>(null);

  // 連続再生の位置。
  const playlistIndex =
    playlist && effectiveSong ? playlist.findIndex((s) => s.id === effectiveSong.id) : -1;
  const hasPlaylist = !!playlist && playlist.length > 1 && playlistIndex >= 0;
  const prevSong = hasPlaylist && playlistIndex > 0 ? playlist[playlistIndex - 1] : undefined;
  const nextSong =
    hasPlaylist && playlistIndex < playlist.length - 1 ? playlist[playlistIndex + 1] : undefined;
  // Driveプレビュー再生中かどうか (直リンク失敗時のフォールバック含む)。
  // 2026-11-29 日次 #14: プレビューでは iframe から ended / 再生時刻が
  // 取れないため、自動連続再生と歌詞同期が動かない。
  const isPreview = playbackMode === "preview" || MV_PLAYBACK === "preview";

  const navigate = (target: MusicSong) => {
    if (onSongChange) onSongChange(target);
    else setLocalSong(target);
  };

  // 親が別の曲を開いたら内部持ち替えも追従する (onSongChange なしのときだけ)。
  useEffect(() => {
    if (!onSongChange) setLocalSong(song);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [song?.id]);

  // MV を開いたら BGM を一時停止する (MV の音と二重にならないため)。
  // 2026-11-29 日次 #9: pauseIllitBgm() は曲・キュー・再生位置・デコード済み
  // バッファを残すため、閉じたら同じ位置から即再開できる (従来の
  // stopIllitBgm() はキューを空にし、閉じた後の再開手段が無く、
  // ミニプレイヤー自体が消えていた)。MV モーダルが開いている間は
  // resumeOnGesture の自動再開も抑止する (日次 #10)。
  useEffect(() => {
    if (!effectiveSong || !entry) return;
    setIllitMvOpen(true);
    if (mvMusicRef.current == null) {
      const wasPlaying = isIllitBgmPlaying();
      mvMusicRef.current = { wasPlaying };
      if (wasPlaying) pauseIllitBgm();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveSong?.id]);

  // アンマウント時 (閉じる処理を経ずに消えた場合の保険) に音楽を戻す。
  useEffect(() => {
    return () => {
      setIllitMvOpen(false);
      const state = mvMusicRef.current;
      mvMusicRef.current = null;
      if (state?.wasPlaying) resumeIllitBgmUser();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 曲が変わったら状態をリセットする。
  useEffect(() => {
    setDuration(null);
    setShowLyrics(false);
    setVideoTimeSec(0);
    setPlaybackMode("direct");
    setRetried(false);
    setVideoKey(0);
  }, [entry?.songId]);

  // 直リンク <video> のエラー処理: 1 回だけ再読み込みし、ダメならプレビューへ。
  const handleVideoError = () => {
    if (!retried) {
      setRetried(true);
      setVideoKey((k) => k + 1);
      return;
    }
    setPlaybackMode("preview");
  };

  // プレビューから直リンクに戻して再試行する。
  const retryDirect = () => {
    setRetried(false);
    setVideoKey((k) => k + 1);
    setPlaybackMode("direct");
  };

  // Esc で閉じる (close() 経由で音楽の再開も行う)。
  useEffect(() => {
    if (!effectiveSong) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveSong, onClose]);

  const close = () => {
    try {
      videoRef.current?.pause();
    } catch {
      /* 止められなくても閉じる */
    }
    // 2026-11-29 日次 #9: MV を閉じたら、開く前に鳴っていた音楽を
    // 同じ位置から再開する (鳴っていなかったときは何もしない)。
    setIllitMvOpen(false);
    const state = mvMusicRef.current;
    mvMusicRef.current = null;
    if (state?.wasPlaying) resumeIllitBgmUser();
    onClose();
  };

  const toggleAutoAdvance = () => {
    const next = !autoAdvance;
    setAutoAdvance(next);
    saveMvAutoAdvance(next);
  };

  if (!effectiveSong || !entry || typeof document === "undefined") return null;

  const lyricsAvailable = hasLyrics(effectiveSong.id);
  // 歌詞の同期位置: MV の映像時刻から MV 版の開始オフセットを引く
  // (MV はアルバム音源よりイントロが長いことが多いため)。
  // ILLIT は曲 ID が素のもの ("magnetic") なので mvLibrary 形式に直して引く。
  const lyricPositionSec = Math.max(
    0,
    videoTimeSec - mvOffsetSec(rhythmMvSongId(effectiveSong.id, effectiveSong.artist)),
  );

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
      role="dialog"
      aria-label={`MV: ${entry.title}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="w-full max-w-3xl max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain rounded-xl border border-app bg-primary shadow-xl">
        <div className="flex items-center gap-2 px-3 py-2">
          <Clapperboard size={16} className="shrink-0 text-muted" />
          <span className="text-sm font-bold truncate flex-1" title={`${entry.title} — ${entry.artist}`}>
            {entry.title} — {entry.artist}
          </span>
          {hasPlaylist && (
            <span className="text-xs text-muted tabular-nums shrink-0">
              {playlistIndex + 1} / {playlist.length}
            </span>
          )}
          <button onClick={close} className="btn !px-1.5 !py-1 shrink-0" title="MVを閉じる" aria-label="MVを閉じる">
            <X size={16} />
          </button>
        </div>
        <div className="relative bg-black aspect-video">
          {!url ? (
            <div className="absolute inset-0 flex items-center justify-center px-6 text-center text-sm text-white/70">
              MVを準備中です
            </div>
          ) : playbackMode === "preview" || MV_PLAYBACK === "preview" ? (
            previewUrl ? (
              <iframe
                key={entry.songId}
                src={previewUrl}
                className="absolute inset-0 h-full w-full border-0"
                allow="autoplay; fullscreen"
                allowFullScreen
                title={`MV: ${entry.title}`}
              />
            ) : (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center text-sm text-white/70">
                <span>MVを読み込めませんでした</span>
                <button onClick={retryDirect} className="btn !px-3 !py-1.5">
                  もう一度試す
                </button>
              </div>
            )
          ) : (
            <video
              key={`${entry.songId}-${videoKey}`}
              ref={videoRef}
              src={url}
              crossOrigin="anonymous"
              className="absolute inset-0 h-full w-full"
              controls
              autoPlay
              playsInline
              preload="auto"
              onLoadedMetadata={(e) => {
                const d = e.currentTarget.duration;
                if (Number.isFinite(d)) setDuration(d);
              }}
              onTimeUpdate={(e) => setVideoTimeSec(e.currentTarget.currentTime)}
              onEnded={() => {
                // 連続再生オンのときだけ自動で次の MV へ。最後の曲では止まる。
                if (autoAdvance && nextSong) navigate(nextSong);
              }}
              onError={handleVideoError}
            />
          )}
        </div>
        {isPreview && (
          <div className="flex flex-wrap items-center gap-2 px-3 pt-2 text-xs text-muted">
            {playbackMode === "preview" && MV_PLAYBACK !== "preview" && (
              <span>直リンクで再生できなかったため、Driveプレビューで再生しています。</span>
            )}
            {/* 2026-11-29 日次 #14: プレビューでは自動で次のMVへ進まない
                (iframe から ended が取れないため手動送りのみ)。歌詞も同期なしの全文表示。 */}
            <span>
              プレビュー再生では、終わっても自動で次のMVへ進みません
              {hasPlaylist ? "。「次のMV」ボタンで手動で進んでください。" : "。"}
              歌詞は同期なしの全文表示になります。
            </span>
            {playbackMode === "preview" && MV_PLAYBACK !== "preview" && (
              <button onClick={retryDirect} className="btn !px-2 !py-1">
                直リンクで再試行
              </button>
            )}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2 px-3 py-2 text-xs">
          {hasPlaylist && (
            <>
              <button
                onClick={() => prevSong && navigate(prevSong)}
                disabled={!prevSong}
                className="btn !px-2 !py-1 disabled:opacity-40"
                title={prevSong ? `前のMV: ${prevSong.title}` : "最初のMVです"}
                aria-label="前のMV"
              >
                <SkipBack size={14} /> 前のMV
              </button>
              <button
                onClick={() => nextSong && navigate(nextSong)}
                disabled={!nextSong}
                className="btn !px-2 !py-1 disabled:opacity-40"
                title={nextSong ? `次のMV: ${nextSong.title}` : "最後のMVです"}
                aria-label="次のMV"
              >
                次のMV <SkipForward size={14} />
              </button>
              <button
                onClick={toggleAutoAdvance}
                className={`btn !px-2 !py-1 ${autoAdvance ? "bg-[var(--accent)]/15 font-bold" : ""}`}
                title={autoAdvance ? "終わったら自動で次のMVへ進みます" : "終わっても次へ進みません"}
                aria-pressed={autoAdvance}
              >
                <ListVideo size={14} /> 連続再生 {autoAdvance ? "オン" : "オフ"}
              </button>
            </>
          )}
          {lyricsAvailable && (
            <button
              onClick={() => setShowLyrics((v) => !v)}
              className={`btn !px-2 !py-1 ${showLyrics ? "bg-[var(--accent)]/15 font-bold" : ""}`}
              title={showLyrics ? "歌詞を閉じる" : "MVを見ながら歌詞を表示する"}
              aria-pressed={showLyrics}
            >
              <ScrollText size={14} /> 歌詞 {showLyrics ? "閉じる" : "見る"}
            </button>
          )}
          <span className="tabular-nums text-muted ml-auto">
            {duration ? formatDuration(duration) : formatDuration(entry.durationSec)}
          </span>
        </div>
        {showLyrics && lyricsAvailable && (
          <div className="border-t border-app">
            {/* 2026-11-29 日次 #14: プレビュー再生では映像時刻が取れないため
                positionSec=-1 で同期なしの全文表示にする (findCurrentLine が
                -1 を返し、ハイライト・自動スクロールが付かない)。 */}
            <LyricsView songId={effectiveSong.id} positionSec={isPreview ? -1 : lyricPositionSec} />
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
