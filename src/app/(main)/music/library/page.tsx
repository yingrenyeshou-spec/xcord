// /music/library — ユーザーの音楽ライブラリを1ページに集約 (再設計書 P2-3)。
// お気に入り・プレイリスト・最近再生した曲・よく聴くアーティスト・
// アルバム一覧。データが空のセクションは出さない。
// 再生は既存の playIllitQueue の流儀で、曲を選んだら必ず頭から再生する。
"use client";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  Clock,
  Disc3,
  Heart,
  ListMusic,
  Music2,
  Pause,
  Play,
  Shuffle,
  Star,
} from "lucide-react";
import {
  getMusicArtist,
  getMusicSong,
  isMusicSongPlayable,
  type MusicArtistId,
  type MusicSong,
} from "@/lib/musicLibrary";
import {
  ILLIT_PLAYER_EVENT,
  getIllitPlayerState,
  playIllitQueue,
  type IllitPlayerState,
} from "@/lib/illitBgm";
import { loadIllitPlaylists, type IllitPlaylist } from "@/lib/illitPlaylists";
import {
  getArtistPlayCounts,
  getRecentPlayedSongs,
  loadFavorites,
  loadPlayHistory,
  saveFavorites,
  toggleFavorite,
  type PlayHistory,
} from "@/lib/musicDiscovery";
import { formatAlbumDuration, getPopularMusicAlbums, type MusicAlbum } from "@/lib/albumLibrary";
import { CoverImage, jacketStyle } from "@/components/SongCover";
import { AlbumCard } from "@/components/AlbumGrid";
import { hasMv } from "@/lib/mvLibrary";

function formatDuration(sec?: number): string {
  if (sec === undefined || sec === null) return "";
  return `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;
}

export default function MusicLibraryPage() {
  const [player, setPlayer] = useState<IllitPlayerState>(() => getIllitPlayerState());
  const [favorites, setFavorites] = useState<string[]>([]);
  const [playlists, setPlaylists] = useState<IllitPlaylist[]>([]);
  const [recentPlayed, setRecentPlayed] = useState<MusicSong[]>([]);
  const [playHistory, setPlayHistory] = useState<PlayHistory>({});
  const [artistPlays, setArtistPlays] = useState<Record<string, number>>({});
  const [popularAlbums, setPopularAlbums] = useState<MusicAlbum[]>([]);
  // その場で曲一覧を開いているプレイリスト (null = 閉じている)。
  const [expandedPlaylistId, setExpandedPlaylistId] = useState<string | null>(null);

  // localStorage は描画時には読まない (SSR とのハイドレーション不一致を防ぐため)。
  // 初回は空で描画し、マウント後に読む (/music と同じ方式)。
  useEffect(() => {
    setFavorites(loadFavorites());
    setPlaylists(loadIllitPlaylists());
    setRecentPlayed(getRecentPlayedSongs(10));
    setPlayHistory(loadPlayHistory());
    setArtistPlays(getArtistPlayCounts());
    setPopularAlbums(getPopularMusicAlbums(12));
    const onPlayer = () => setPlayer(getIllitPlayerState());
    window.addEventListener(ILLIT_PLAYER_EVENT, onPlayer);
    return () => window.removeEventListener(ILLIT_PLAYER_EVENT, onPlayer);
  }, []);

  const toggleFav = (songId: string) => {
    setFavorites((prev) => {
      const next = toggleFavorite(prev, songId);
      saveFavorites(next);
      return next;
    });
  };

  /** 曲リストを再生する (再生できない曲は外し、開始曲の位置を合わせる)。 */
  const playSongs = (songs: MusicSong[], startId?: string, shuffle = false) => {
    const playable = songs.filter(isMusicSongPlayable);
    if (playable.length === 0) return;
    const ids = playable.map((s) => s.id);
    const index = startId ? Math.max(0, ids.indexOf(startId)) : 0;
    playIllitQueue(ids, index, { shuffle, fromStart: true });
  };

  const favoriteSongs = useMemo(
    () =>
      favorites
        .map((id) => getMusicSong(id))
        .filter((s): s is MusicSong => !!s),
    [favorites],
  );
  const playableFavoriteCount = useMemo(
    () => favoriteSongs.filter(isMusicSongPlayable).length,
    [favoriteSongs],
  );

  // よく聴くアーティスト (再生回数順・上位 8 件。再生がなければ出さない)。
  const topArtists = useMemo(() => {
    return Object.entries(artistPlays)
      .filter(([, count]) => count > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([id, plays]) => ({ artist: getMusicArtist(id as MusicArtistId), plays }));
  }, [artistPlays]);

  const expandedPlaylist = expandedPlaylistId
    ? playlists.find((p) => p.id === expandedPlaylistId) ?? null
    : null;
  const expandedSongs = useMemo(
    () =>
      expandedPlaylist
        ? expandedPlaylist.songIds
            .map((id) => getMusicSong(id))
            .filter((s): s is MusicSong => !!s)
        : [],
    [expandedPlaylist],
  );

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="max-w-6xl mx-auto px-4 py-5 pb-8">
        <div className="flex flex-wrap items-center gap-3 mb-4">
          <div
            className="w-11 h-11 rounded-xl flex items-center justify-center text-white shrink-0"
            style={{ background: "linear-gradient(135deg, #ec4899, #8b5cf6)" }}
          >
            <Music2 size={24} />
          </div>
          <div className="min-w-0">
            <h1 className="text-xl font-bold leading-tight">ライブラリ</h1>
            <p className="text-xs text-muted">
              お気に入り・プレイリスト・最近聴いた曲をまとめて見られます。曲を選ぶと頭から再生します。
            </p>
          </div>
          <Link href="/music" className="btn ml-auto">
            ミュージックへ →
          </Link>
        </div>

        {/* 1. お気に入り */}
        {favoriteSongs.length > 0 && (
          <section className="card p-3 mb-4">
            <div className="flex flex-wrap items-center gap-2 mb-2">
              <Heart size={16} className="fill-pink-500 text-pink-500" />
              <h2 className="text-sm font-bold">お気に入り ({favoriteSongs.length})</h2>
              <button
                onClick={() => playSongs(favoriteSongs, undefined, true)}
                disabled={playableFavoriteCount === 0}
                className="btn !px-2 !py-1 ml-auto"
              >
                <Shuffle size={14} /> お気に入りをシャッフル再生
              </button>
              <button
                onClick={() => playSongs(favoriteSongs)}
                disabled={playableFavoriteCount === 0}
                className="btn !px-2 !py-1"
              >
                <Play size={14} /> すべて再生
              </button>
            </div>
            <div className="divide-y divide-[var(--border)]">
              {favoriteSongs.map((song) => (
                <SongRow
                  key={song.id}
                  song={song}
                  isCurrent={player.songId === song.id && player.playing}
                  isFavorite
                  onPlay={() => playSongs(favoriteSongs, song.id)}
                  onToggleFav={() => toggleFav(song.id)}
                />
              ))}
            </div>
          </section>
        )}

        {/* 2. プレイリスト */}
        {playlists.length > 0 && (
          <section className="card p-3 mb-4">
            <div className="flex flex-wrap items-center gap-2 mb-2">
              <ListMusic size={16} className="text-violet-500" />
              <h2 className="text-sm font-bold">プレイリスト ({playlists.length})</h2>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {playlists.map((pl) => (
                <PlaylistCard
                  key={pl.id}
                  playlist={pl}
                  expanded={expandedPlaylistId === pl.id}
                  onToggle={() =>
                    setExpandedPlaylistId((prev) => (prev === pl.id ? null : pl.id))
                  }
                />
              ))}
            </div>
            {expandedPlaylist && (
              <div className="mt-3 border-t border-[var(--border)] pt-3">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-bold truncate">{expandedPlaylist.name}</h3>
                  <span className="text-xs text-muted">{expandedSongs.length} 曲</span>
                  <button
                    onClick={() => playSongs(expandedSongs)}
                    disabled={expandedSongs.filter(isMusicSongPlayable).length === 0}
                    className="btn !px-2 !py-1 ml-auto"
                  >
                    <Play size={14} /> すべて再生
                  </button>
                  <button
                    onClick={() => playSongs(expandedSongs, undefined, true)}
                    disabled={expandedSongs.filter(isMusicSongPlayable).length === 0}
                    className="btn !px-2 !py-1"
                  >
                    <Shuffle size={14} /> シャッフル再生
                  </button>
                </div>
                {expandedSongs.length === 0 ? (
                  <p className="text-sm text-muted mt-2">
                    まだ曲がありません。/music の曲一覧から「＋追加」で曲を入れてください。
                  </p>
                ) : (
                  <div className="divide-y divide-[var(--border)] mt-1">
                    {expandedSongs.map((song, i) => (
                      <SongRow
                        key={song.id}
                        song={song}
                        index={i + 1}
                        isCurrent={player.songId === song.id && player.playing}
                        isFavorite={favorites.includes(song.id)}
                        onPlay={() => playSongs(expandedSongs, song.id)}
                        onToggleFav={() => toggleFav(song.id)}
                      />
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>
        )}

        {/* 3. 最近再生した曲 (/music トップのシェルフと同じ部品・見た目) */}
        {recentPlayed.length > 0 && (
          <section className="card p-3 mb-4">
            <div className="flex flex-wrap items-center gap-2 mb-2">
              <Clock size={16} className="text-sky-500" />
              <h2 className="text-sm font-bold">最近再生した曲</h2>
              <button
                onClick={() => playSongs(recentPlayed)}
                className="btn !px-2 !py-1 ml-auto"
              >
                <Play size={14} /> すべて再生
              </button>
            </div>
            <div className="flex gap-2 overflow-x-auto pb-1">
              {recentPlayed.map((song) => {
                const isCurrent = player.songId === song.id && player.playing;
                const fav = favorites.includes(song.id);
                const count = playHistory[song.id]?.count ?? 0;
                return (
                  <div key={song.id} className="w-36 shrink-0 card p-2">
                    <button
                      onClick={() => playSongs(recentPlayed, song.id)}
                      className="relative w-full aspect-square rounded-lg overflow-hidden flex items-center justify-center"
                      style={jacketStyle(song.id)}
                      title="再生"
                    >
                      {song.cover && (
                        <CoverImage
                          src={song.cover}
                          alt={song.title}
                          className="absolute inset-0 w-full h-full object-cover"
                        />
                      )}
                      <span className="text-4xl font-bold text-white/90">{song.title[0]}</span>
                      <span className="absolute bottom-2 right-2 w-8 h-8 rounded-full bg-black/60 text-white flex items-center justify-center">
                        {isCurrent ? <Pause size={14} /> : <Play size={14} className="ml-0.5" />}
                      </span>
                    </button>
                    <div className="font-bold text-xs mt-1.5 truncate" title={song.title}>
                      {song.title}
                    </div>
                    <div className="text-[11px] text-muted truncate">
                      {getMusicArtist(song.artist).name}
                    </div>
                    <div className="flex items-center gap-1 mt-1">
                      <span className="text-[10px] text-muted truncate flex-1">
                        {count > 0 ? `${count} 回再生` : ""}
                      </span>
                      <button
                        onClick={() => toggleFav(song.id)}
                        className="shrink-0"
                        title={fav ? "お気に入りから外す" : "お気に入りに追加"}
                        aria-label={fav ? "お気に入りから外す" : "お気に入りに追加"}
                      >
                        <Heart
                          size={14}
                          className={fav ? "fill-pink-500 text-pink-500" : "text-muted"}
                        />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* 4. よく聴くアーティスト */}
        {topArtists.length > 0 && (
          <section className="card p-3 mb-4">
            <div className="flex flex-wrap items-center gap-2 mb-2">
              <Star size={16} className="text-amber-500" />
              <h2 className="text-sm font-bold">よく聴くアーティスト</h2>
            </div>
            <div className="flex gap-3 overflow-x-auto pb-2">
              {topArtists.map(({ artist, plays }) => (
                <Link
                  key={artist.id}
                  href={`/music/artist/${artist.id}`}
                  className="shrink-0 w-20 text-center"
                  title={`${artist.name} (${plays} 回再生。タップでアーティストページへ)`}
                >
                  <span
                    className="relative block w-16 h-16 mx-auto rounded-full overflow-hidden flex items-center justify-center"
                    style={{ background: artist.gradient }}
                  >
                    <span className="text-xl font-bold text-white/90">{artist.name[0]}</span>
                  </span>
                  <span className="block text-[11px] font-bold truncate mt-1">{artist.name}</span>
                  <span className="block text-[10px] text-muted">{plays} 回再生</span>
                </Link>
              ))}
            </div>
          </section>
        )}

        {/* 5. アルバム一覧 (人気順 = 収録曲の再生回数合計順) */}
        {popularAlbums.length > 0 && (
          <section className="card p-3 mb-4">
            <div className="flex flex-wrap items-center gap-2 mb-2">
              <Disc3 size={16} className="text-emerald-500" />
              <h2 className="text-sm font-bold">アルバム</h2>
              <span className="text-xs text-muted">よく聴かれている順</span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
              {popularAlbums.map((album) => (
                <AlbumCard key={album.id} album={album} />
              ))}
            </div>
          </section>
        )}

        {favoriteSongs.length === 0 &&
          playlists.length === 0 &&
          recentPlayed.length === 0 &&
          topArtists.length === 0 && (
            <p className="text-sm text-muted">
              まだライブラリがありません。/music で曲を聴いたり、お気に入りやプレイリストを作るとここに集まります。
            </p>
          )}
      </div>
    </div>
  );
}

/** /music の曲行と同じ流儀 (ジャケット・曲名・アーティスト・時間・お気に入り)。 */
function SongRow({
  song,
  index,
  isCurrent,
  isFavorite,
  onPlay,
  onToggleFav,
}: {
  song: MusicSong;
  index?: number;
  isCurrent: boolean;
  isFavorite: boolean;
  onPlay: () => void;
  onToggleFav: () => void;
}) {
  return (
    <div className="flex items-center gap-2 py-2">
      {index !== undefined && (
        <span className="text-xs text-muted w-6 text-center shrink-0">{index}</span>
      )}
      <button
        onClick={onPlay}
        className="w-9 h-9 rounded-lg shrink-0 relative overflow-hidden flex items-center justify-center text-white font-bold text-sm"
        style={jacketStyle(song.id)}
        title="ここから再生"
      >
        {song.cover && (
          <CoverImage
            src={song.cover}
            alt={song.title}
            className="absolute inset-0 w-full h-full object-cover"
          />
        )}
        {song.title[0]}
      </button>
      <button onClick={onPlay} className="flex-1 min-w-0 text-left">
        <div className="text-sm font-medium truncate">
          {song.title}
          {hasMv(song.id) && (
            <span className="ml-2 inline-flex items-center gap-0.5 align-middle text-[10px] font-bold bg-[var(--accent)]/15 text-[var(--accent)] px-1.5 py-0.5 rounded-full">
              MV
            </span>
          )}
        </div>
        <div className="text-xs text-muted truncate">
          {getMusicArtist(song.artist).name}・{song.album}・{song.key}・{song.bpm} BPM
        </div>
      </button>
      <span className="text-xs text-muted shrink-0">{formatDuration(song.durationSec)}</span>
      <div className="flex shrink-0">
        <button
          onClick={onToggleFav}
          className="btn !px-1.5 !py-1"
          title={isFavorite ? "お気に入りから外す" : "お気に入りに追加"}
        >
          <Heart size={14} className={isFavorite ? "fill-pink-500 text-pink-500" : ""} />
        </button>
      </div>
    </div>
  );
}

/** プレイリストカード (名前・曲数・合計時間・先頭 4 曲のジャケット)。 */
function PlaylistCard({
  playlist,
  expanded,
  onToggle,
}: {
  playlist: IllitPlaylist;
  expanded: boolean;
  onToggle: () => void;
}) {
  const songs = playlist.songIds
    .map((id) => getMusicSong(id))
    .filter((s): s is MusicSong => !!s);
  const totalSec = songs.reduce((sum, s) => sum + (s.durationSec ?? 0), 0);
  const firstFour = songs.slice(0, 4);
  return (
    <button
      onClick={onToggle}
      className={`card p-2 text-left hover:bg-tertiary ${expanded ? "ring-2 ring-[var(--accent)]" : ""}`}
      aria-expanded={expanded}
      title={`${playlist.name} (${songs.length} 曲。タップで曲一覧を開く)`}
    >
      <span className="grid grid-cols-2 gap-0.5 w-full aspect-[2/1] rounded-lg overflow-hidden">
        {firstFour.length > 0 ? (
          firstFour.map((song) => (
            <span
              key={song.id}
              className="relative flex items-center justify-center overflow-hidden"
              style={jacketStyle(song.id)}
            >
              {song.cover ? (
                <CoverImage
                  src={song.cover}
                  alt={song.title}
                  className="absolute inset-0 w-full h-full object-cover"
                />
              ) : (
                <span className="text-lg font-bold text-white/90">{song.title[0]}</span>
              )}
            </span>
          ))
        ) : (
          <span
            className="col-span-2 flex items-center justify-center text-white/80"
            style={{ background: "linear-gradient(135deg, #64748b, #334155)" }}
          >
            <ListMusic size={24} />
          </span>
        )}
        {/* 4 曲未満のときは残りのマスを埋める */}
        {firstFour.length > 0 &&
          firstFour.length < 4 &&
          Array.from({ length: 4 - firstFour.length }).map((_, i) => (
            <span
              key={`empty-${i}`}
              className="flex items-center justify-center bg-tertiary"
            >
              <Music2 size={16} className="text-muted" />
            </span>
          ))}
      </span>
      <span className="block font-bold text-sm mt-1.5 truncate" title={playlist.name}>
        {playlist.name}
      </span>
      <span className="block text-[11px] text-muted truncate">
        {songs.length} 曲
        {totalSec > 0 ? `・${formatAlbumDuration(totalSec)}` : ""}
      </span>
    </button>
  );
}
