// アルバムページ (/music/album/<albumId>)。P1-1。
// ヘッダー (ジャケット大 + アルバム名 + アーティスト + 年 + 合計時間 +
// 曲数) + 全曲再生 / シャッフル + 曲一覧 (トラック番号付き・
// リズム・MV・歌詞・音質バッジ付き) + 他のバージョン (P1-4) +
// アーティストページへのリンク。シングルもページを持つ。
"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import dynamic from "next/dynamic";
import {
  ArrowLeft,
  Clapperboard,
  Gamepad2,
  Heart,
  ListMusic,
  Music2,
  Pause,
  Play,
  ScrollText,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  getMusicArtist,
  getMusicSong,
  isMusicSongPlayable,
  type MusicSong,
} from "@/lib/musicLibrary";
import {
  formatAlbumDuration,
  getAlbumVersions,
  getMusicAlbum,
  getSongVersions,
} from "@/lib/albumLibrary";
import {
  getIllitBgmVolume,
  getIllitPlayerProgress,
  getIllitPlayerState,
  getIllitPlayerTimes,
  nextIllitSong,
  notifyIllitBgmChanged,
  playIllitQueue,
  prevIllitSong,
  seekIllitBgmToRatio,
  setIllitBgmEnabled,
  setIllitBgmSong,
  setIllitBgmVolume,
  stopIllitBgm,
  ILLIT_PLAYER_EVENT,
  type IllitPlayerState,
} from "@/lib/illitBgm";
import { jacketStyle, CoverImage } from "@/components/SongCover";
import AlbumGrid from "@/components/AlbumGrid";
import LyricsView from "@/components/LyricsView";
import MusicQueuePanel from "@/components/MusicQueuePanel";
import MvPlayer from "@/components/MvPlayer";
import MusicKeyboardSeek from "@/components/MusicKeyboardSeek";
import { hasMv } from "@/lib/mvLibrary";
import { getAudioQuality } from "@/lib/audioSource";
import { hasLyrics } from "@/lib/lyrics";
import {
  loadFavorites,
  recordMusicPlay,
  saveFavorites,
  toggleFavorite,
} from "@/lib/musicDiscovery";
import type { NowPlayingMode } from "@/components/MusicNowPlaying";

const MusicNowPlaying = dynamic(() => import("@/components/MusicNowPlaying"), {
  ssr: false,
});

function formatDuration(sec?: number): string {
  if (sec === undefined || sec === null) return "";
  return `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;
}

export default function AlbumPage() {
  const params = useParams();
  const albumId = params?.albumId as string | undefined;
  const album = useMemo(() => getMusicAlbum(albumId), [albumId]);

  const [player, setPlayer] = useState<IllitPlayerState>(() => getIllitPlayerState());
  const [progress, setProgress] = useState(0);
  const [times, setTimes] = useState({ positionSec: 0, durationSec: 0 });
  const [volume, setVolume] = useState(1);
  const [favorites, setFavorites] = useState<string[]>([]);
  const [rhythmIds, setRhythmIds] = useState<ReadonlySet<string>>(new Set());
  const [mvSong, setMvSong] = useState<MusicSong | null>(null);
  const [showLyrics, setShowLyrics] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [nowPlayingOpen, setNowPlayingOpen] = useState(false);
  const [nowPlayingMode, setNowPlayingMode] = useState<NowPlayingMode>("player");
  const [bgmSetAt, setBgmSetAt] = useState(0);
  const prevVolumeRef = useRef(1);
  const lastRecordedRef = useRef<string | null>(null);
  const lastQueueRef = useRef<{ ids: string[]; index: number }>({ ids: [], index: 0 });

  const songs = useMemo(() => album?.songs ?? [], [album]);
  const playable = useMemo(() => songs.filter(isMusicSongPlayable), [songs]);
  const mvSongs = useMemo(() => songs.filter((s) => hasMv(s.id)), [songs]);
  const albumVersions = useMemo(() => (album ? getAlbumVersions(album) : []), [album]);
  // このアルバムの曲の別バージョン (他のアルバムにある同じ曲)。
  const songVersions = useMemo(() => {
    const out: MusicSong[] = [];
    const seen = new Set<string>();
    for (const s of songs) {
      for (const v of getSongVersions(s)) {
        if (!seen.has(v.id)) {
          seen.add(v.id);
          out.push(v);
        }
      }
    }
    return out;
  }, [songs]);

  useEffect(() => {
    setFavorites(loadFavorites());
    setVolume(getIllitBgmVolume());
    const onPlayer = () => setPlayer(getIllitPlayerState());
    window.addEventListener(ILLIT_PLAYER_EVENT, onPlayer);
    const timer = setInterval(() => {
      setProgress(getIllitPlayerProgress());
      setTimes(getIllitPlayerTimes());
      const st = getIllitPlayerState();
      setPlayer(st);
      if (st.playing && st.songId && lastRecordedRef.current !== st.songId) {
        lastRecordedRef.current = st.songId;
        recordMusicPlay(st.songId);
      }
    }, 500);
    return () => {
      window.removeEventListener(ILLIT_PLAYER_EVENT, onPlayer);
      clearInterval(timer);
    };
  }, []);

  // リズム譜面がある曲の id 集合 (動的 import)。
  useEffect(() => {
    let cancelled = false;
    void import("@/lib/rhythmCharts").then(({ RHYTHM_SONGS }) => {
      if (cancelled) return;
      setRhythmIds(new Set(RHYTHM_SONGS.map((r) => r.id)));
    }).catch(() => {
      /* 読めなくてもリズムボタンが出ないだけ */
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // 「BGMに設定しました」の表示を 2 秒で消す。
  useEffect(() => {
    if (!bgmSetAt) return;
    const t = setTimeout(() => setBgmSetAt(0), 2000);
    return () => clearTimeout(t);
  }, [bgmSetAt]);

  if (!album) {
    return (
      <div className="flex-1 overflow-y-auto">
        <div className="max-w-6xl mx-auto px-4 py-8">
          <p className="font-bold">アルバムが見つかりませんでした。</p>
          <Link href="/music" className="text-sm text-[var(--accent)] font-bold">
            ← ミュージックへ戻る
          </Link>
        </div>
      </div>
    );
  }

  const currentSong = player.songId ? getMusicSong(player.songId) ?? null : null;
  const artist = getMusicArtist(album.artist);
  const audioCount = songs.filter((s) => !!s.audioFile).length;

  const playSongs = (list: MusicSong[], startId?: string, shuffle = false) => {
    const ids = list.filter(isMusicSongPlayable).map((s) => s.id);
    if (ids.length === 0) return;
    const index = startId ? Math.max(0, ids.indexOf(startId)) : 0;
    lastQueueRef.current = { ids, index };
    playIllitQueue(ids, index, { shuffle, fromStart: true });
  };

  const togglePlay = () => {
    if (player.playing) {
      stopIllitBgm(true);
    } else {
      const { ids, index } = lastQueueRef.current;
      if (ids.length > 0) playIllitQueue(ids, index);
      else playSongs(songs);
    }
  };

  const seekFromBarClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    seekIllitBgmToRatio((e.clientX - rect.left) / rect.width);
    setProgress(getIllitPlayerProgress());
    setTimes(getIllitPlayerTimes());
  };

  const toggleFav = (songId: string) => {
    setFavorites((prev) => {
      const next = toggleFavorite(prev, songId);
      saveFavorites(next);
      return next;
    });
  };

  const setAsBgm = () => {
    if (!currentSong) return;
    setIllitBgmSong(currentSong.id);
    setIllitBgmEnabled(true);
    notifyIllitBgmChanged();
    setBgmSetAt(Date.now());
  };

  const openNowPlaying = (mode: NowPlayingMode = "player") => {
    setNowPlayingMode(mode);
    setNowPlayingOpen(true);
  };

  return (
    <div className="flex-1 overflow-y-auto">
      <MusicKeyboardSeek />
      <div className="max-w-6xl mx-auto px-4 py-5 pb-8">
        <Link
          href="/music"
          className="inline-flex items-center gap-1 text-sm font-bold text-muted hover:text-primary mb-3"
        >
          <ArrowLeft size={16} /> ミュージックへ戻る
        </Link>

        {/* アルバムヘッダー */}
        <div className="flex flex-wrap gap-4 mb-4">
          <div
            className="w-40 h-40 rounded-2xl shrink-0 relative overflow-hidden flex items-center justify-center"
            style={jacketStyle(songs[0]?.id ?? album.key)}
          >
            {album.cover ? (
              <CoverImage src={album.cover} alt={album.album} className="absolute inset-0 w-full h-full object-cover" />
            ) : (
              <span className="text-6xl font-bold text-white/90">{album.album[0]}</span>
            )}
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-xs font-bold text-muted">{album.isSingle ? "シングル" : "アルバム"}</p>
            <h1 className="text-2xl font-bold leading-tight mt-1">{album.album}</h1>
            <p className="text-sm mt-1">
              <Link href={`/music/artist/${album.artist}`} className="font-bold text-[var(--accent)]">
                {artist.name}
              </Link>
              {album.year ? <span className="text-muted">・{album.year}年</span> : null}
            </p>
            <p className="text-xs text-muted mt-1">
              {songs.length} 曲・原曲音源 {audioCount} 曲
              {album.totalDurationSec > 0 ? `・合計 ${formatAlbumDuration(album.totalDurationSec)}` : ""}
              {mvSongs.length > 0 && `・MV ${mvSongs.length} 曲`}
            </p>
            <div className="flex flex-wrap gap-2 mt-4">
              <button
                onClick={() => playSongs(songs)}
                disabled={playable.length === 0}
                className="btn"
              >
                <Play size={16} /> すべて再生
              </button>
              <button
                onClick={() => playSongs(songs, undefined, true)}
                disabled={playable.length === 0}
                className="btn"
              >
                <Shuffle size={16} /> シャッフル再生
              </button>
              <Link href={`/music/artist/${album.artist}`} className="btn">
                アーティストページへ
              </Link>
            </div>
          </div>
        </div>

        {/* 曲一覧 (トラック番号付き) */}
        <div className="card divide-y divide-[var(--border)]">
          {songs.map((song, i) => {
            const isCurrent = player.songId === song.id && player.playing;
            const playableSong = isMusicSongPlayable(song);
            const fav = favorites.includes(song.id);
            // 再生中の曲だけ実際の音質 (フォールバック時は Opus になる。P1-7)。
            const quality = song.id === player.songId ? player.quality : getAudioQuality(song);
            return (
              <div key={song.id} className="flex items-center gap-2 px-3 py-2">
                {isCurrent ? (
                  <span className="w-6 text-center shrink-0 text-[var(--accent)]"><Pause size={13} className="inline" /></span>
                ) : (
                  <span className="text-xs text-muted w-6 text-center shrink-0">{i + 1}</span>
                )}
                <button
                  onClick={() => playSongs(songs, song.id)}
                  disabled={!playableSong}
                  className="flex-1 min-w-0 text-left disabled:opacity-50"
                  title={playableSong ? "再生" : "原曲音源のダウンロード待ちです"}
                >
                  <div className="text-sm font-medium truncate">
                    {song.title}
                    {hasMv(song.id) && (
                      <span className="ml-2 inline-flex items-center gap-0.5 align-middle text-[10px] font-bold bg-[var(--accent)]/15 text-[var(--accent)] px-1.5 py-0.5 rounded-full">
                        <Clapperboard size={10} /> MV
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-muted truncate">
                    {song.key}・{song.bpm} BPM{formatDuration(song.durationSec) ? `・${formatDuration(song.durationSec)}` : ""}
                    {song.audioFile ? `・原曲 ${quality}` : song.artist === "illit" ? "・シンセ" : "・ダウンロード待ち"}
                  </div>
                </button>
                {rhythmIds.has(song.id) && (
                  <Link
                    href={`/games#rhythm/${song.id}`}
                    className="btn !px-2 !py-1 shrink-0"
                    title="この曲でリズムゲーム"
                    aria-label="この曲でリズムゲーム"
                  >
                    <Gamepad2 size={14} />
                  </Link>
                )}
                {hasMv(song.id) && (
                  <button
                    onClick={() => setMvSong(song)}
                    className="btn !px-2 !py-1 shrink-0"
                    title="MVを観る"
                    aria-label="MVを観る"
                  >
                    <Clapperboard size={14} /> <span className="text-xs">MV</span>
                  </button>
                )}
                <button
                  onClick={() => toggleFav(song.id)}
                  className="shrink-0"
                  title={fav ? "お気に入りから外す" : "お気に入りに追加"}
                  aria-label={fav ? "お気に入りから外す" : "お気に入りに追加"}
                >
                  <Heart size={15} className={fav ? "fill-pink-500 text-pink-500" : "text-muted"} />
                </button>
              </div>
            );
          })}
        </div>

        {/* 他のバージョン (同じ曲・同じアルバムの別バージョン。P1-4) */}
        {albumVersions.length > 0 && (
          <div className="mt-5">
            <AlbumGrid albums={albumVersions} title="このアルバムの他のバージョン" />
          </div>
        )}
        {songVersions.length > 0 && (
          <div className="card p-3 mt-4">
            <h2 className="text-sm font-bold mb-2">他のバージョンの曲</h2>
            <div className="divide-y divide-[var(--border)]">
              {songVersions.map((song) => {
                const playableSong = isMusicSongPlayable(song);
                return (
                  <div key={song.id} className="flex items-center gap-2 py-2">
                    <button
                      onClick={() => playSongs([song], song.id)}
                      disabled={!playableSong}
                      className="flex-1 min-w-0 text-left disabled:opacity-50"
                    >
                      <span className="block text-sm font-medium truncate">{song.title}</span>
                      <span className="block text-[11px] text-muted truncate">
                        {song.album}・{getMusicArtist(song.artist).name}
                      </span>
                    </button>
                    <span className="text-xs text-muted shrink-0">{formatDuration(song.durationSec)}</span>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* 歌詞 (再生中の曲だけ。開いたときだけ表示する。既定は閉じたまま)。 */}
        {currentSong?.audioFile && hasLyrics(currentSong.id) && (
          <div className="mt-4">
            <button
              onClick={() => setShowLyrics((v) => !v)}
              className="btn"
              aria-expanded={showLyrics}
            >
              <ScrollText size={16} /> {showLyrics ? "歌詞を閉じる" : "歌詞を見る"}
            </button>
            {showLyrics && (
              <div className="mt-3 rounded-xl bg-primary">
                <LyricsView songId={currentSong.id} positionSec={times.positionSec} />
              </div>
            )}
          </div>
        )}

        {/* 再生バー (コンパクト版。アーティストページと同じエンジン) */}
        <div className="sticky bottom-0 z-20 mt-6">
          <div className="card p-3 flex flex-wrap items-center gap-3 shadow-lg">
            <div className="flex items-center gap-2 min-w-40 flex-1">
              {currentSong ? (
                <>
                  <div
                    className="w-10 h-10 rounded-lg shrink-0 relative overflow-hidden flex items-center justify-center text-white font-bold"
                    style={jacketStyle(currentSong.id)}
                  >
                    {currentSong.cover && (
                      <CoverImage src={currentSong.cover} alt={currentSong.title} className="absolute inset-0 w-full h-full object-cover" />
                    )}
                    {currentSong.title[0]}
                  </div>
                  <button className="min-w-0 text-left flex-1" onClick={() => openNowPlaying("player")} title="フルスクリーンで開く">
                    <div className="text-sm font-bold truncate">{currentSong.title}</div>
                    <div className="text-xs text-muted truncate">
                      {getMusicArtist(currentSong.artist).name}・{currentSong.album}
                      {currentSong.audioFile ? `・${player.quality}` : ""}
                    </div>
                  </button>
                </>
              ) : (
                <div className="text-sm text-muted">停止中です。曲を選んで再生してください。</div>
              )}
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <button onClick={prevIllitSong} className="btn !px-2 !py-1" title="前の曲">
                <SkipBack size={18} />
              </button>
              <button onClick={togglePlay} className="btn !px-3 !py-1.5" title={player.playing ? "停止" : "再生"}>
                {player.playing ? <Pause size={18} /> : <Play size={18} />}
              </button>
              <button onClick={nextIllitSong} className="btn !px-2 !py-1" title="次の曲">
                <SkipForward size={18} />
              </button>
              <button
                onClick={() => setQueueOpen((v) => !v)}
                className={`btn !px-2 !py-1 ${queueOpen ? "bg-[var(--accent)]/15 font-bold" : ""}`}
                title="キュー一覧を見る"
                aria-label="キュー一覧を見る"
                aria-pressed={queueOpen}
              >
                <ListMusic size={16} />
              </button>
              <button
                onClick={setAsBgm}
                disabled={!currentSong}
                className="btn !px-2 !py-1 disabled:opacity-40"
                title="今の曲をサイト全体の BGM にする"
              >
                <Music2 size={16} />
                <span className="hidden sm:inline text-xs">BGMに設定</span>
              </button>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <div
                className="hidden sm:block w-32 h-1.5 bg-tertiary rounded-full overflow-hidden cursor-pointer"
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
              {times.durationSec > 0 && (
                <span className="hidden sm:inline text-xs text-muted tabular-nums">
                  {formatDuration(times.positionSec)} / {formatDuration(times.durationSec)}
                </span>
              )}
              <button
                onClick={() => {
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
                className="btn !px-1.5 !py-1"
                title={volume === 0 ? "ミュート解除" : "ミュート"}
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
                  setVolume(v);
                  setIllitBgmVolume(v);
                }}
                className="w-20"
                aria-label="音量"
              />
            </div>
            {bgmSetAt > 0 && (
              <p className="w-full text-[11px] font-bold text-[var(--accent)]">BGMに設定しました。設定の BGM がオンのときにサイト全体で流れます。</p>
            )}
            <p className="w-full text-[11px] text-muted">
              キーボード: ←/→ で 5 秒シーク (Shift を押しながらで 10 秒)。入力欄にカーソルがあるときは無効です。
            </p>
          </div>
        </div>

        {queueOpen && <MusicQueuePanel variant="popover" onClose={() => setQueueOpen(false)} />}
        <MusicNowPlaying
          open={nowPlayingOpen}
          initialMode={nowPlayingMode}
          onClose={() => setNowPlayingOpen(false)}
          onOpenMv={(s) => {
            setNowPlayingOpen(false);
            setMvSong(s);
          }}
        />
        <MvPlayer song={mvSong} onClose={() => setMvSong(null)} playlist={mvSongs} onSongChange={setMvSong} />
      </div>
    </div>
  );
}
