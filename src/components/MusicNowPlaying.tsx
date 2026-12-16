// フルスクリーン再生画面 (P1-3。モーダル形式。Q4 の決定は「モーダル」)。
// ミニプレイヤー・/music の再生バーの曲名タップから開く。
// プレイヤー / 歌詞 / キューの 3 モード。
// 歌詞はボタンで開いたときだけ表示する (自動表示しない。ユーザー決定)。
// 歌詞モードは LyricsView の流用 (P2-2 LyricsNowPlaying: 現在行 text-2xl・
// 行タップでシーク・歌詞モード時だけ 250ms ポーリング)。
// MV はここでは開かず、親 (onOpenMv) に渡して MvPlayer を開く
// (MvPlayer は BGM を止めるため、重ねて開かない)。
"use client";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import {
  ChevronLeft,
  Clapperboard,
  Gamepad2,
  ListMusic,
  Music2,
  Pause,
  Play,
  Repeat,
  Repeat1,
  ScrollText,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { CoverImage, jacketStyle } from "@/components/SongCover";
import LyricsView from "@/components/LyricsView";
import MusicMixes from "@/components/MusicMixes";
import MusicQueuePanel from "@/components/MusicQueuePanel";
import { getMusicArtist, getMusicSong, type MusicSong } from "@/lib/musicLibrary";
import {
  cycleIllitRepeat,
  getIllitBgmVolume,
  getIllitNextSongId,
  getIllitPlayerProgress,
  getIllitPlayerState,
  getIllitPlayerTimes,
  isIllitAutoplayActive,
  nextIllitSong,
  notifyIllitBgmChanged,
  pauseIllitBgm,
  prevIllitSong,
  restartIllitSongFromStart,
  resumeIllitBgmUser,
  seekIllitBgmToRatio,
  setIllitBgmEnabled,
  setIllitBgmSong,
  setIllitBgmVolume,
  setIllitShuffle,
  ILLIT_PLAYER_EVENT,
  type IllitPlayerState,
} from "@/lib/illitBgm";
import { hasMv } from "@/lib/mvLibrary";
import { hasLyrics } from "@/lib/lyrics";
import { useCoverTint } from "@/lib/coverTint";

export type NowPlayingMode = "player" | "lyrics" | "queue";

function formatDuration(sec?: number): string {
  if (sec === undefined || sec === null) return "";
  return `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;
}

export default function MusicNowPlaying({
  open,
  initialMode = "player",
  onClose,
  onOpenMv,
}: {
  /** 開いているかどうか。 */
  open: boolean;
  /** 開いたときのモード (既定はプレイヤー)。 */
  initialMode?: NowPlayingMode;
  onClose: () => void;
  /** MV ボタンが押されたとき (親が MvPlayer を開く)。 */
  onOpenMv?: (song: MusicSong) => void;
}) {
  const [mode, setMode] = useState<NowPlayingMode>(initialMode);
  const [player, setPlayer] = useState<IllitPlayerState>(() => getIllitPlayerState());
  const [progress, setProgress] = useState(0);
  const [times, setTimes] = useState({ positionSec: 0, durationSec: 0 });
  const [volume, setVolume] = useState(1);
  // ミュート前に戻すための直前の音量 (0 より大きい値だけ覚える。
  // ミニプレイヤー・/music ページと同じ方式)。
  const prevVolumeRef = useRef(1);
  const [nextSongId, setNextSongId] = useState<string | null>(null);
  const [autoplayActive, setAutoplayActive] = useState(false);
  // 「BGMに設定しました」の表示用 (2 秒で消える)。
  const [bgmSetAt, setBgmSetAt] = useState(0);

  // 開くたびにモードを初期化する。
  useEffect(() => {
    if (open) {
      setMode(initialMode);
      setVolume(getIllitBgmVolume());
    }
  }, [open, initialMode]);

  useEffect(() => {
    if (!open) return;
    const onPlayer = () => setPlayer(getIllitPlayerState());
    window.addEventListener(ILLIT_PLAYER_EVENT, onPlayer);
    // 歌詞モードのときだけ 250ms ポーリングにして現在行の追従をなめらかにする。
    // それ以外は 500ms のまま (負荷を上げない)。
    const timer = setInterval(() => {
      setProgress(getIllitPlayerProgress());
      setTimes(getIllitPlayerTimes());
      setPlayer(getIllitPlayerState());
      setNextSongId(getIllitNextSongId());
      setAutoplayActive(isIllitAutoplayActive());
    }, mode === "lyrics" ? 250 : 500);
    return () => {
      window.removeEventListener(ILLIT_PLAYER_EVENT, onPlayer);
      clearInterval(timer);
    };
  }, [open, mode]);

  // Esc で閉じる。
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  // 「BGMに設定しました」の表示を 2 秒で消す。
  useEffect(() => {
    if (!bgmSetAt) return;
    const t = setTimeout(() => setBgmSetAt(0), 2000);
    return () => clearTimeout(t);
  }, [bgmSetAt]);

  const currentSong = player.songId ? getMusicSong(player.songId) ?? null : null;
  // ジャケットの代表色。再生画面の背景とジャケットの影に使う (取れなければ従来の見た目)。
  const tint = useCoverTint(currentSong?.cover);
  const tintRgb = tint ? `${tint.r}, ${tint.g}, ${tint.b}` : null;
  const nextSong = nextSongId ? getMusicSong(nextSongId) ?? null : null;

  const togglePlay = () => {
    if (player.playing) {
      pauseIllitBgm();
    } else if (player.songId) {
      resumeIllitBgmUser();
    }
  };

  const seekFromBarClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    seekIllitBgmToRatio((e.clientX - rect.left) / rect.width);
    setProgress(getIllitPlayerProgress());
    setTimes(getIllitPlayerTimes());
  };

  // 歌詞の行タップでその行の時刻にシークする。曲の長さはプレイヤーの
  // state (times.durationSec、なければ曲の durationSec) から取る。
  // seekIllitBgmToRatio が 0〜1 にクランプする。長さが取れなければ何もしない。
  const seekToLyricLine = (timeMs: number) => {
    const durationSec = times.durationSec > 0 ? times.durationSec : currentSong?.durationSec ?? 0;
    if (durationSec <= 0) return;
    seekIllitBgmToRatio(timeMs / 1000 / durationSec);
    setProgress(getIllitPlayerProgress());
    setTimes(getIllitPlayerTimes());
  };

  const setAsBgm = () => {
    if (!currentSong) return;
    setIllitBgmSong(currentSong.id);
    setIllitBgmEnabled(true);
    notifyIllitBgmChanged();
    setBgmSetAt(Date.now());
  };

  if (!open || typeof document === "undefined") return null;

  const lyricsAvailable = !!currentSong?.audioFile && hasLyrics(currentSong.id);
  const rhythmAvailable = !!currentSong;
  const repeatLabel =
    player.repeat === "all" ? "すべて繰り返し" : player.repeat === "one" ? "1曲繰り返し" : "繰り返しなし";

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
      role="dialog"
      aria-label={currentSong ? `再生中: ${currentSong.title}` : "音楽プレイヤー"}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="w-full max-w-lg max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain rounded-2xl border border-app bg-primary shadow-xl flex flex-col"
        style={{
          backgroundImage: tintRgb
            ? `linear-gradient(180deg, rgba(${tintRgb}, .55) 0%, rgba(${tintRgb}, .18) 42%, transparent 78%)`
            : undefined,
          transition: "background-image .5s ease",
        }}
      >
        <div className="flex items-center gap-2 px-3 py-2">
          {mode !== "player" ? (
            <button onClick={() => setMode("player")} className="btn !px-2 !py-1 shrink-0" title="プレイヤーへ戻る">
              <ChevronLeft size={16} /> プレイヤー
            </button>
          ) : (
            <span className="text-sm font-bold flex-1">再生中</span>
          )}
          <span className="flex-1" />
          <button onClick={onClose} className="btn !px-1.5 !py-1 shrink-0" title="閉じる" aria-label="閉じる">
            <X size={16} />
          </button>
        </div>

        {mode === "queue" ? (
          <div className="px-4 pb-4 h-[min(62dvh,580px)]">
            <MusicQueuePanel variant="embedded" />
          </div>
        ) : mode === "lyrics" ? (
          <div className="px-4 pb-4 flex-1 min-h-[50vh] flex flex-col">
            {currentSong && lyricsAvailable ? (
              <div className="rounded-xl bg-primary flex-1">
                <LyricsView
                  songId={currentSong.id}
                  positionSec={times.positionSec}
                  largeCurrent
                  onSeekLine={seekToLyricLine}
                />
              </div>
            ) : (
              <p className="text-sm text-muted py-8 text-center">この曲の歌詞はありません。</p>
            )}
          </div>
        ) : !currentSong ? (
          <div className="px-4 pb-8 pt-4 text-center">
            <Music2 size={40} className="mx-auto text-muted mb-3" />
            <p className="text-sm text-muted">まだ曲がありません。/music で曲を選んでください。</p>
          </div>
        ) : (
          <div className="px-4 pb-4">
            {/* ジャケット大 */}
            <div
              className="relative w-full max-w-[320px] aspect-square mx-auto rounded-2xl overflow-hidden flex items-center justify-center"
              style={{ ...jacketStyle(currentSong.id), boxShadow: tintRgb ? `0 24px 60px -12px rgba(${tintRgb}, .7)` : undefined, transition: "box-shadow .5s ease" }}
            >
              {currentSong.cover && (
                <CoverImage src={currentSong.cover} alt={currentSong.title} className="absolute inset-0 w-full h-full object-cover" />
              )}
              {!currentSong.cover && (
                <span className="text-7xl font-bold text-white/90">{currentSong.title[0]}</span>
              )}
            </div>
            <div className="text-center mt-4">
              <div className="text-lg font-bold leading-snug">{currentSong.title}</div>
              <div className="text-sm text-muted mt-0.5">
                {getMusicArtist(currentSong.artist).name}・{currentSong.album}
                {currentSong.year ? `・${currentSong.year}年` : ""}
              </div>
              <div className="text-xs text-muted mt-1">
                {currentSong.key}・{currentSong.bpm} BPM
                {currentSong.audioFile ? `・原曲 ${player.quality}` : ""}
              </div>
              {nextSong && (
                <div className="text-xs text-muted mt-1 truncate">次：{nextSong.title} — {getMusicArtist(nextSong.artist).name}</div>
              )}
              {!nextSong && player.mode === "queue" && player.playing && (
                <div className="text-xs text-muted mt-1">次：自動再生で続きます</div>
              )}
              {autoplayActive && (
                <div className="text-xs font-bold text-[var(--accent)] mt-1">自動再生で続けています</div>
              )}
            </div>

            {/* 進捗 */}
            <div className="mt-4">
              <div
                className="h-2 bg-tertiary rounded-full overflow-hidden cursor-pointer"
                onClick={seekFromBarClick}
                title="クリックでシーク"
                role="slider"
                aria-label="再生位置"
                aria-valuenow={Math.round(progress * 100)}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <div className="h-full bg-[var(--accent)] rounded-full transition-all" style={{ width: `${Math.round(progress * 100)}%` }} />
              </div>
              <div className="flex justify-between text-[11px] text-muted tabular-nums mt-1">
                <span>{formatDuration(times.positionSec)}</span>
                <span>{times.durationSec > 0 ? formatDuration(times.durationSec) : formatDuration(currentSong.durationSec)}</span>
              </div>
            </div>

            {/* 操作 */}
            <div className="flex items-center justify-center gap-2 mt-3">
              <button
                onClick={() => setIllitShuffle(!player.shuffle)}
                className={`btn !px-2.5 !py-2 ${player.shuffle ? "bg-[var(--accent)]/15 font-bold" : ""}`}
                title="シャッフル"
                aria-label="シャッフル"
                aria-pressed={player.shuffle}
              >
                <Shuffle size={18} />
              </button>
              <button onClick={prevIllitSong} className="btn !px-2.5 !py-2" title="前の曲" aria-label="前の曲">
                <SkipBack size={20} />
              </button>
              <button
                onClick={togglePlay}
                className="w-14 h-14 rounded-full bg-[var(--accent)] text-white flex items-center justify-center shrink-0"
                title={player.playing ? "一時停止" : "再生"}
                aria-label={player.playing ? "一時停止" : "再生"}
              >
                {player.playing ? <Pause size={24} /> : <Play size={24} className="ml-0.5" />}
              </button>
              <button onClick={nextIllitSong} className="btn !px-2.5 !py-2" title="次の曲" aria-label="次の曲">
                <SkipForward size={20} />
              </button>
              <button
                onClick={cycleIllitRepeat}
                className={`btn !px-2.5 !py-2 ${player.repeat !== "off" ? "bg-[var(--accent)]/15 font-bold" : ""}`}
                title={repeatLabel}
                aria-label="繰り返し"
              >
                {player.repeat === "one" ? <Repeat1 size={18} /> : <Repeat size={18} />}
              </button>
            </div>

            {/* 音量 */}
            <div className="flex items-center gap-2 mt-4 max-w-xs mx-auto w-full">
              <button
                onClick={() => {
                  // 2026-11-29 日次 #12: ミュート解除はミュート前の音量に戻す
                  // (従来は常に 100% に戻っていた)。
                  if (volume === 0) {
                    const v = prevVolumeRef.current > 0 ? prevVolumeRef.current : 1;
                    setVolume(v);
                    setIllitBgmVolume(v);
                  } else {
                    prevVolumeRef.current = volume;
                    setVolume(0);
                    setIllitBgmVolume(0);
                  }
                }}
                className="btn !px-1.5 !py-1 shrink-0"
                title={volume === 0 ? "ミュート解除" : "ミュート"}
                aria-label={volume === 0 ? "ミュート解除" : "ミュート"}
              >
                {volume === 0 ? <VolumeX size={16} /> : <Volume2 size={16} />}
              </button>
              <input
                type="range"
                min={0}
                max={100}
                value={Math.round(volume * 100)}
                onChange={(e) => {
                  const v = Number(e.target.value) / 100;
                  if (v > 0) prevVolumeRef.current = v;
                  setVolume(v);
                  setIllitBgmVolume(v);
                }}
                className="flex-1"
                aria-label="音量"
              />
              <button
                onClick={restartIllitSongFromStart}
                className="btn !px-2 !py-1 shrink-0 text-xs"
                title="最初から再生"
              >
                最初から
              </button>
            </div>

            {/* キュー / 歌詞 / MV / リズム / BGMに設定 */}
            <div className="flex flex-wrap items-center justify-center gap-2 mt-4">
              <button onClick={() => setMode("queue")} className="btn !px-3 !py-1.5" title="キュー一覧を見る">
                <ListMusic size={16} /> キュー
              </button>
              <button
                onClick={() => setMode("lyrics")}
                disabled={!lyricsAvailable}
                className={`btn !px-3 !py-1.5 disabled:opacity-40`}
                title={lyricsAvailable ? "歌詞を見る" : "この曲の歌詞はありません"}
              >
                <ScrollText size={16} /> 歌詞
              </button>
              {hasMv(currentSong.id) && onOpenMv && (
                <button onClick={() => onOpenMv(currentSong)} className="btn !px-3 !py-1.5" title="MVを観る">
                  <Clapperboard size={16} /> MV
                </button>
              )}
              {rhythmAvailable && (
                <Link
                  href={`/games#rhythm/${currentSong.id}`}
                  onClick={onClose}
                  className="btn !px-3 !py-1.5"
                  title="この曲でリズムゲーム"
                >
                  <Gamepad2 size={16} /> リズム
                </Link>
              )}
              <button onClick={setAsBgm} className="btn !px-3 !py-1.5" title="この曲をサイト全体の BGM にする">
                <Music2 size={16} /> BGMに設定
              </button>
            </div>
            {bgmSetAt > 0 && (
              <p className="text-xs font-bold text-[var(--accent)] text-center mt-2">
                BGMに設定しました。設定の BGM がオンのときにサイト全体で流れます。
              </p>
            )}
            <p className="text-[11px] text-muted text-center mt-3">
              選んだ曲は頭から再生します。一時停止→再生だけ途中から再開します。
            </p>
            <p className="text-[11px] text-center mt-1">
              <Link href="/music" onClick={onClose} className="font-bold text-[var(--accent)]">
                ミュージックページへ →
              </Link>
            </p>
            {/* ミックス (セクションとして追加。既存の 3 モードは変えない)。
                再生すると 500ms のポーリングで表示中の曲が追従する。 */}
            <div className="mt-4 border-t border-app pt-3">
              <MusicMixes compact />
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
