"use client";
// ILLIT ミュージック (/music)。Spotify 風の音楽ページ。
// ILLIT の全曲 (シンセ再現) を一覧・再生し、プレイリストの作成・編集もできる。
// 再生そのものはグローバルプレイヤー (IllitBgmPlayer / illitBgm.ts) が担い、
// このページは UI だけ。ページ遷移しても音は途切れない。
import { useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import {
  Play, Pause, SkipBack, SkipForward, Shuffle, Repeat, Repeat1,
  Volume2, VolumeX, Plus, Trash2, Pencil, Search, Music2,
  ChevronUp, ChevronDown, X, ListMusic, Heart, Sparkles,
  ScrollText, RotateCcw, Clapperboard, ArrowUpRight, Gamepad2,
} from "lucide-react";
import {
  ALL_MUSIC_SONGS,
  MUSIC_ARTISTS,
  getMusicArtist,
  getMusicSong,
  getMusicSongsByArtist,
  isMusicSongPlayable,
  playableMusicSongs,
  countMusicAudioSongs,
  type MusicSong,
  type MusicArtistId,
} from "@/lib/musicLibrary";
import {
  getIllitPlayerState,
  getIllitPlayerProgress,
  getIllitPlayerTimes,
  seekIllitBgmToRatio,
  playIllitQueue,
  pauseIllitBgm,
  resumeIllitBgmUser,
  stopIllitBgm,
  nextIllitSong,
  prevIllitSong,
  setIllitShuffle,
  cycleIllitRepeat,
  getIllitBgmVolume,
  setIllitBgmVolume,
  notifyIllitBgmChanged,
  setIllitBgmEnabled,
  setIllitBgmSong,
  restartIllitSongFromStart,
  getIllitNextSongId,
  isIllitAutoplayActive,
  loadMusicAutoplayEnabled,
  setMusicAutoplayEnabled,
  ILLIT_PLAYER_EVENT,
  type IllitPlayerState,
} from "@/lib/illitBgm";
import {
  loadIllitPlaylists,
  saveIllitPlaylists,
  createIllitPlaylist,
  renameIllitPlaylist,
  deleteIllitPlaylist,
  addSongToIllitPlaylist,
  removeSongFromIllitPlaylist,
  moveSongInIllitPlaylist,
  type IllitPlaylist,
} from "@/lib/illitPlaylists";
import { jacketStyle, CoverImage } from "@/components/SongCover";
import LyricsView from "@/components/LyricsView";
import LyricsFloat, { loadLyricsFloatOpen, saveLyricsFloatOpen } from "@/components/LyricsFloat";
import MvPlayer from "@/components/MvPlayer";
import MvShelf, { getMvSongs } from "@/components/MvShelf";
import MusicKeyboardSeek from "@/components/MusicKeyboardSeek";
import Link from "next/link";
import { hasMv } from "@/lib/mvLibrary";
import { getAudioQuality } from "@/lib/audioSource";
import { hasLyrics } from "@/lib/lyrics";
import {
  buildRecommendations,
  getArtistCover,
  getArtistPlayCounts,
  getPopularSongs,
  getRecentPlayedSongs,
  getRhythmBestDifficultyBySong,
  loadFavorites,
  loadPlayHistory,
  recordMusicPlay,
  saveFavorites,
  songMatchesQuery,
  toggleFavorite,
  type PlayHistory,
  type RecommendedSong,
  type RhythmDifficultyId,
} from "@/lib/musicDiscovery";
import { getMusicAlbum, getPopularMusicAlbums, type MusicAlbum } from "@/lib/albumLibrary";
import AlbumGrid from "@/components/AlbumGrid";
import MusicQueuePanel from "@/components/MusicQueuePanel";
import {
  buildArtistRadioQueue,
  buildRadioQueue,
  loadRadioStation,
  radioQueueToSongs,
  startArtistRadio,
  startSongRadio,
  stopRadio,
  type RadioStation,
} from "@/lib/musicRadio";
import { MusicRadioStation, RadioArtistButton, RadioSongButton, RadioSongButtonWide } from "@/components/MusicRadio";
import MusicMixes from "@/components/MusicMixes";
import type { NowPlayingMode } from "@/components/MusicNowPlaying";
const MusicNowPlaying = dynamic(() => import("@/components/MusicNowPlaying"), {
  ssr: false,
});

function formatDuration(sec?: number): string {
  if (sec === undefined || sec === null) return "";
  return `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;
}

export default function MusicPage() {
  const [player, setPlayer] = useState<IllitPlayerState>(() => getIllitPlayerState());
  const [progress, setProgress] = useState(0);
  const [times, setTimes] = useState({ positionSec: 0, durationSec: 0 });
  const [volume, setVolume] = useState(1);
  const [sort, setSort] = useState<"default" | "title" | "new" | "long">("default");
  const [playlists, setPlaylists] = useState<IllitPlaylist[]>([]);
  const [selected, setSelected] = useState<string>("all");
  const [artist, setArtist] = useState<MusicArtistId | "all">("all");
  const [query, setQuery] = useState("");
  const [favorites, setFavorites] = useState<string[]>([]);
  const [favView, setFavView] = useState(false);
  const [artistSort, setArtistSort] = useState<"popular" | "name" | "new">("popular");
  // おすすめの再計算用 (再生履歴が変わったときに上げる)。
  const [historyVersion, setHistoryVersion] = useState(0);
  // おすすめの更新 (シャッフル) ボタン用。変えると組み合わせが変わる。
  const [recommendationSeed, setRecommendationSeed] = useState(0);
  // 最近再生した曲シェルフ・再生回数表示用 (マウント後に localStorage から読む)。
  const [recentPlayed, setRecentPlayed] = useState<MusicSong[]>([]);
  const [playHistory, setPlayHistory] = useState<PlayHistory>({});
  // リズム譜面がある曲の id 集合と、遊んだ中で一番上の難易度。
  // rhythmCharts は重いので動的 import で読む (アーティストページと同じ方式)。
  const [rhythmIds, setRhythmIds] = useState<ReadonlySet<string>>(new Set());
  const [rhythmBest, setRhythmBest] = useState<Record<string, RhythmDifficultyId>>({});
  // 再生バーの「次：○○」表示用。
  const [nextSongId, setNextSongId] = useState<string | null>(null);
  // 自動再生 (既定オン。localStorage xcord:music:autoplay)。
  const [autoplayEnabled, setAutoplayEnabled] = useState(true);
  const [autoplayActive, setAutoplayActive] = useState(false);
  // 現在のラジオステーション (localStorage xcord:music:radio)。
  const [radioStation, setRadioStation] = useState<RadioStation | null>(null);
  // ヘッダー説明文の詳細 (折りたたみ)。
  const [headerDetailsOpen, setHeaderDetailsOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  // 停止したときに再開するための最後のキュー (再生できる曲だけ)。
  const lastQueueRef = useRef<{ ids: string[]; index: number }>({
    ids: playableMusicSongs().map((s) => s.id),
    index: 0,
  });
  // ミュート前に戻すための直前の音量 (0 より大きい値だけ覚える)。
  const prevVolumeRef = useRef(1);
  // 履歴に記録済みの曲 (同じ曲の繰り返しで重複記録しないため)。
  const lastRecordedRef = useRef<string | null>(null);
  // 最後に再生していた曲とキュー (停止後に再開・最初から再生するため。
  // エンジンのキューは停止で消えるので、ページ側で覚えておく)。
  const lastPlayedRef = useRef<{ ids: string[]; index: number; songId: string | null }>({
    ids: [],
    index: 0,
    songId: null,
  });
  // 歌詞フロート (右上に常に表示するモード) の開閉。開いていたら次回も開く。
  // localStorage は描画時には読まない (SSR とのハイドレーション不一致を防ぐため)。
  // 初回は閉じた状態で描画し、マウント後に保存された開閉状態を反映する。
  const [lyricsFloatOpen, setLyricsFloatOpen] = useState(false);
  // 曲一覧の下に出す歌詞パネル。開いたときだけ表示する (既定は閉じたまま)。
  const [showLyrics, setShowLyrics] = useState(false);
  // MV を観ている曲 (モーダル表示用)。null のときは閉じている。
  const [mvSong, setMvSong] = useState<MusicSong | null>(null);
  // MV がある曲の一覧 (MvPlayer の連続再生プレイリスト用)。
  const mvSongs = useMemo(() => getMvSongs(), []);
  // キュー一覧ポップアップ (P1-2) とフルスクリーン再生 (P1-3)。
  const [queueOpen, setQueueOpen] = useState(false);
  const [nowPlayingOpen, setNowPlayingOpen] = useState(false);
  const [nowPlayingMode, setNowPlayingMode] = useState<NowPlayingMode>("player");
  // 「BGMに設定しました」の表示用 (2 秒で消える)。
  const [bgmSetAt, setBgmSetAt] = useState(0);
  // 人気の曲シェルフ (P1-5)・アルバムシェルフ (P1-1)。履歴を読むため
  // マウント後に読む (SSR とのハイドレーション不一致を防ぐため)。
  const [popularSongs, setPopularSongs] = useState<MusicSong[]>([]);
  const [popularAlbums, setPopularAlbums] = useState<MusicAlbum[]>([]);
  useEffect(() => {
    setPlaylists(loadIllitPlaylists());
    setFavorites(loadFavorites());
    setVolume(getIllitBgmVolume());
    setLyricsFloatOpen(loadLyricsFloatOpen());
    setAutoplayEnabled(loadMusicAutoplayEnabled());
    setRadioStation(loadRadioStation());
    const onPlayer = () => setPlayer(getIllitPlayerState());
    window.addEventListener(ILLIT_PLAYER_EVENT, onPlayer);
    const timer = setInterval(() => {
      setProgress(getIllitPlayerProgress());
      setTimes(getIllitPlayerTimes());
      // 再生が止まった (キュー終了など) ときも状態を追従する。
      const st = getIllitPlayerState();
      setPlayer(st);
      // 再生中の曲・キューを覚えておく (停止後の再開・最初から再生用)。
      if (st.songId) {
        lastPlayedRef.current = { ids: st.queue, index: st.queueIndex, songId: st.songId };
      }
      // 再生バーの「次」と自動再生の表示を追従する。
      setNextSongId(getIllitNextSongId());
      setAutoplayActive(isIllitAutoplayActive());
      // 曲が変わって再生が始まったら履歴に記録する (おすすめの元)。
      // /music を開いていない間の BGM 再生は記録されない。
      if (st.playing && st.songId && lastRecordedRef.current !== st.songId) {
        lastRecordedRef.current = st.songId;
        recordMusicPlay(st.songId);
        setHistoryVersion((v) => v + 1);
      }
    }, 500);
    return () => {
      window.removeEventListener(ILLIT_PLAYER_EVENT, onPlayer);
      clearInterval(timer);
    };
  }, []);

  const persistPlaylists = (next: IllitPlaylist[]) => {
    setPlaylists(next);
    saveIllitPlaylists(next);
  };

  const selectedPlaylist = selected === "all" ? null : playlists.find((p) => p.id === selected) ?? null;

  const visibleSongs = useMemo(() => {
    const q = query.trim();
    // お気に入り表示・検索中はアーティスト絞り込みを外す (141 曲から探しやすく)。
    const base = selectedPlaylist
      ? selectedPlaylist.songIds
          .map((id) => getMusicSong(id))
          .filter((s): s is MusicSong => !!s)
      : favView
        ? favorites.map((id) => getMusicSong(id)).filter((s): s is MusicSong => !!s)
        : q
          ? ALL_MUSIC_SONGS
          : artist === "all"
            ? ALL_MUSIC_SONGS
            : getMusicSongsByArtist(artist);
    const filtered = !q ? base : base.filter((s) => songMatchesQuery(s, q));
    // プレイリスト表示中はユーザーの並びを守り、全曲一覧のときだけ並び替える。
    if (selectedPlaylist || sort === "default") return filtered;
    const sorted = [...filtered];
    if (sort === "title") sorted.sort((a, b) => a.title.localeCompare(b.title, "ja"));
    else if (sort === "new") sorted.sort((a, b) => b.year - a.year);
    else if (sort === "long") sorted.sort((a, b) => (b.durationSec ?? 0) - (a.durationSec ?? 0));
    return sorted;
  }, [query, selectedPlaylist, artist, sort, favView, favorites]);

  // 「BGMに設定しました」の表示を 2 秒で消す。
  useEffect(() => {
    if (!bgmSetAt) return;
    const t = setTimeout(() => setBgmSetAt(0), 2000);
    return () => clearTimeout(t);
  }, [bgmSetAt]);

  // 人気の曲・アルバム (履歴が変わったときに読む)。
  useEffect(() => {
    setPopularSongs(getPopularSongs(15));
    setPopularAlbums(getPopularMusicAlbums(10));
  }, [historyVersion]);

  // 検索結果の 3 セクション (P1-5): 曲 + アーティスト + アルバム。
  // visibleSongs は検索で絞り込んだ曲一覧。アーティストとアルバムは
  // その曲一覧から集める (検索語に合う曲があるものだけ出す)。
  const searchSections = useMemo(() => {
    const q = query.trim();
    if (!q || favView || selectedPlaylist) return null;
    const artistCounts = new Map<MusicArtistId, number>();
    const albumCounts = new Map<string, number>();
    for (const s of visibleSongs) {
      artistCounts.set(s.artist, (artistCounts.get(s.artist) ?? 0) + 1);
      const k = `${s.artist}::${s.album}`;
      albumCounts.set(k, (albumCounts.get(k) ?? 0) + 1);
    }
    const artists = [...artistCounts.entries()]
      .map(([id, count]) => ({ id, count }))
      .sort((a, b) => b.count - a.count);
    const albums = [...albumCounts.entries()]
      .map(([key, count]) => {
        const sep = key.indexOf("::");
        return { key, album: key.slice(sep + 2), artist: key.slice(0, sep) as MusicArtistId, count };
      })
      .sort((a, b) => b.count - a.count);
    return { artists, albums };
  }, [query, visibleSongs, favView, selectedPlaylist]);
  // 描画時には localStorage を読まない (SSR とのハイドレーション不一致を防ぐため)。
  // 初回は空で描画し、マウント後・条件変更時に読む (プレイリスト・お気に入りと同じ方式)。
  const [recommendations, setRecommendations] = useState<RecommendedSong[]>([]);
  useEffect(() => {
    setRecommendations(
      selectedPlaylist || favView || query.trim() ? [] : buildRecommendations(recommendationSeed),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [historyVersion, favorites, selectedPlaylist, favView, query, recommendationSeed]);

  // 最近再生した曲・再生回数・リズム情報 (履歴が変わったときに読む)。
  useEffect(() => {
    setRecentPlayed(getRecentPlayedSongs(10));
    setPlayHistory(loadPlayHistory());
    setRhythmBest(getRhythmBestDifficultyBySong());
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
  }, [historyVersion]);

  // アーティスト一覧用 (カバー・曲数・再生回数・最新年)。
  // 再生回数だけが localStorage 由来のため、初回は 0 で描画し、マウント後に読む (同上)。
  const buildArtistStats = (plays: Record<string, number>) =>
    MUSIC_ARTISTS.map((a) => {
      const songs = getMusicSongsByArtist(a.id);
      return {
        ...a,
        songCount: songs.length,
        playableCount: songs.filter(isMusicSongPlayable).length,
        plays: plays[a.id] ?? 0,
        maxYear: songs.reduce((m, s) => Math.max(m, s.year), 0),
        cover: getArtistCover(a.id),
      };
    });
  const [artistStats, setArtistStats] = useState(() => buildArtistStats({}));
  useEffect(() => {
    setArtistStats(buildArtistStats(getArtistPlayCounts()));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [historyVersion]);

  const sortedArtists = useMemo(() => {
    const list = [...artistStats];
    if (artistSort === "name") list.sort((a, b) => a.name.localeCompare(b.name, "ja"));
    else if (artistSort === "new") list.sort((a, b) => b.maxYear - a.maxYear || b.songCount - a.songCount);
    else list.sort((a, b) => b.plays - a.plays || b.songCount - a.songCount);
    return list;
  }, [artistStats, artistSort]);

  // アルバムごとにまとめた一覧用。検索中・お気に入り表示・並び替え中・
  // プレイリスト表示中はフラットな曲グリッドのままにする。
  // 1 曲だけのアルバムは「シングル」コーナーにまとめる (P0-1)。
  const albumGroups = useMemo(() => {
    if (favView || query.trim() || sort !== "default" || selectedPlaylist) return null;
    const groups: { key: string; album: string; artistName: string; year: number; songs: MusicSong[] }[] = [];
    const byKey = new Map<string, (typeof groups)[number]>();
    for (const song of visibleSongs) {
      const key = `${song.artist}::${song.album}`;
      let g = byKey.get(key);
      if (!g) {
        g = { key, album: song.album, artistName: getMusicArtist(song.artist).name, year: song.year, songs: [] };
        byKey.set(key, g);
        groups.push(g);
      }
      g.songs.push(song);
    }
    const multi = groups.filter((g) => g.songs.length >= 2);
    const singles = groups.filter((g) => g.songs.length === 1).flatMap((g) => g.songs);
    if (singles.length > 0) {
      multi.push({
        key: "__singles__",
        album: "シングル",
        artistName: "さまざまなアーティスト",
        year: 0,
        songs: singles,
      });
    }
    return multi;
  }, [visibleSongs, favView, query, sort, selectedPlaylist]);

  const toggleFav = (songId: string) => {
    setFavorites((prev) => {
      const next = toggleFavorite(prev, songId);
      saveFavorites(next);
      return next;
    });
  };

  const currentSong = player.songId ? getMusicSong(player.songId) ?? null : null;
  const nextSong = nextSongId ? getMusicSong(nextSongId) ?? null : null;

  /** 今の曲 (または指定した曲) をサイト全体の BGM にする (P1-8)。 */
  const setAsBgm = (song?: MusicSong | null) => {
    const target = song ?? currentSong;
    if (!target) return;
    setIllitBgmSong(target.id);
    setIllitBgmEnabled(true);
    notifyIllitBgmChanged();
    setBgmSetAt(Date.now());
  };

  const openNowPlaying = (mode: NowPlayingMode = "player") => {
    setNowPlayingMode(mode);
    setNowPlayingOpen(true);
  };

  /** 自動再生のオン/オフ切替 (既定オン。localStorage に保存)。 */
  const toggleAutoplay = () => {
    const next = !autoplayEnabled;
    setAutoplayEnabled(next);
    setMusicAutoplayEnabled(next);
    if (!next) setAutoplayActive(false);
  };

  /** 曲リストを再生する (再生できない曲は外し、開始曲の位置を合わせる)。 */
  const playSongs = (songs: MusicSong[], startId?: string, shuffle = false) => {
    const playable = songs.filter(isMusicSongPlayable);
    if (playable.length === 0) return;
    const ids = playable.map((s) => s.id);
    const index = startId ? Math.max(0, ids.indexOf(startId)) : 0;
    lastQueueRef.current = { ids, index };
    playIllitQueue(ids, index, { shuffle, fromStart: true });
  };

  /** この曲からラジオを開始する (シード曲を先頭にした 50 曲キューで再生)。 */
  const startRadioFromSong = (songId: string) => {
    const song = getMusicSong(songId);
    if (!song) return;
    const queue = buildRadioQueue(song.id);
    if (queue.length === 0) return;
    playSongs(radioQueueToSongs(queue), song.id);
    setRadioStation(startSongRadio(song.id));
  };

  /** このアーティストでラジオを開始する。 */
  const startRadioFromArtist = (artistId: MusicArtistId) => {
    const queue = buildArtistRadioQueue(artistId);
    if (queue.length === 0) return;
    playSongs(radioQueueToSongs(queue));
    setRadioStation(startArtistRadio(artistId));
  };

  /** ラジオを停止する (ステーション表示を消すだけ。再生中のキューは止めない)。 */
  const stopRadioStation = () => {
    stopRadio();
    setRadioStation(null);
  };

  /** 進捗バーのクリック位置からシークする (0..1)。 */
  const seekFromBarClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    seekIllitBgmToRatio((e.clientX - rect.left) / rect.width);
    setProgress(getIllitPlayerProgress());
    setTimes(getIllitPlayerTimes());
  };

  const togglePlay = () => {
    if (player.playing) {
      // 真の一時停止: デコード済みバッファを残すので再開が即鳴る。
      pauseIllitBgm();
    } else if (player.songId) {
      // 止めた曲が残っていればそこから即再開する。
      if (resumeIllitBgmUser()) return;
      // 残っていなければ (完全停止していた場合) キューから再生し直す。
      const last = lastPlayedRef.current;
      if (last.songId && last.ids.length > 0) {
        playIllitQueue(last.ids, last.index);
      } else {
        const { ids, index } = lastQueueRef.current;
        playIllitQueue(ids, index);
      }
    } else {
      // 止めた曲・キューから再開する (エンジンが止めた位置を覚えている)。
      // lastQueueRef は最初に選んだ曲のまま古くなるため、タイマーで
      // 追っている最後の再生曲を使う。
      const last = lastPlayedRef.current;
      if (last.songId && last.ids.length > 0) {
        playIllitQueue(last.ids, last.index);
      } else {
        const { ids, index } = lastQueueRef.current;
        playIllitQueue(ids, index);
      }
    }
  };

  /** 今の曲を最初から再生する。再生中はその場で頭へ戻し、停止中は
   * 同じキュー・曲を頭から再生する。 */
  const restartFromStart = () => {
    if (player.playing) {
      restartIllitSongFromStart();
      return;
    }
    const last = lastPlayedRef.current;
    if (last.ids.length > 0) {
      playIllitQueue(last.ids, last.index, { fromStart: true });
    } else {
      const { ids, index } = lastQueueRef.current;
      playIllitQueue(ids, index, { fromStart: true });
    }
  };

  const toggleLyricsFloat = () => {
    setLyricsFloatOpen((prev) => {
      const next = !prev;
      saveLyricsFloatOpen(next);
      return next;
    });
  };

  const createPlaylist = () => {
    const pl = createIllitPlaylist(newName);
    persistPlaylists([...playlists, pl]);
    setNewName("");
    setSelected(pl.id);
  };

  const deleteSelectedPlaylist = () => {
    if (!selectedPlaylist) return;
    if (!window.confirm(`プレイリスト「${selectedPlaylist.name}」を削除しますか？`)) return;
    persistPlaylists(deleteIllitPlaylist(playlists, selectedPlaylist.id));
    setSelected("all");
  };

  const saveRename = () => {
    if (!selectedPlaylist) return;
    persistPlaylists(renameIllitPlaylist(playlists, selectedPlaylist.id, renameValue));
    setRenaming(false);
  };

  const addToPlaylist = (songId: string, playlistId: string) => {
    if (!playlistId) return;
    persistPlaylists(addSongToIllitPlaylist(playlists, playlistId, songId));
  };

  const repeatLabel =
    player.repeat === "all" ? "すべて繰り返し" : player.repeat === "one" ? "1曲繰り返し" : "繰り返しなし";

  return (
    <div className="flex-1 overflow-y-auto">
      <MusicKeyboardSeek />
      <div className="max-w-6xl mx-auto px-4 py-5 pb-8">
        <div className="flex flex-wrap items-center gap-3 mb-4">
          <div className="w-11 h-11 rounded-xl flex items-center justify-center text-white shrink-0" style={{ background: "linear-gradient(135deg, #ec4899, #8b5cf6)" }}>
            <Music2 size={24} />
          </div>
          <div className="min-w-0">
            <h1 className="text-xl font-bold leading-tight">ミュージック</h1>
            <p className="text-xs text-muted">
              {MUSIC_ARTISTS.length} アーティストの全 {ALL_MUSIC_SONGS.length} 曲。原曲音源 {countMusicAudioSongs()} 曲が聴けます。
              <button
                onClick={() => setHeaderDetailsOpen((v) => !v)}
                className="ml-1 font-bold text-[var(--accent)]"
                aria-expanded={headerDetailsOpen}
              >
                {headerDetailsOpen ? "詳細を閉じる" : "詳細を見る"}
              </button>
            </p>
            {headerDetailsOpen && (
              <p className="text-xs text-muted mt-1">ページを移動しても再生は続きます。サイト全体で流すには設定 → 外観・テーマ →「BGMを流す」をオンにしてください。曲を選ぶと頭から再生します。一時停止→再生だけ途中から再開します。歌詞は「歌詞を見る」を押したときだけ表示します。</p>
            )}
          </div>
          <div className="ml-auto relative">
            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="曲・アルバムで検索"
              className="input pl-9 w-56"
            />
          </div>
        </div>

        <div className="flex flex-col lg:flex-row gap-4">
          {/* プレイリスト一覧 */}
          <aside className="w-full lg:w-60 shrink-0 card p-3">
            <div className="flex items-center gap-2 font-bold mb-2">
              <ListMusic size={18} /> プレイリスト
            </div>
            <button
              onClick={() => { setSelected("all"); setFavView(false); }}
              className={`w-full text-left px-3 py-2 rounded-lg text-sm mb-1 ${selected === "all" && !favView ? "bg-[var(--accent)]/15 font-bold" : "hover:bg-tertiary"}`}
            >
              全曲 ({ALL_MUSIC_SONGS.length})
            </button>
            <button
              onClick={() => { setSelected("all"); setFavView(true); }}
              className={`w-full text-left px-3 py-2 rounded-lg text-sm mb-1 ${favView ? "bg-[var(--accent)]/15 font-bold" : "hover:bg-tertiary"}`}
            >
              <Heart size={14} className="inline mr-1 text-pink-500" /> お気に入り ({favorites.length})
            </button>
            {playlists.map((pl) => (
              <button
                key={pl.id}
                onClick={() => { setSelected(pl.id); setFavView(false); }}
                className={`w-full text-left px-3 py-2 rounded-lg text-sm mb-1 truncate ${selected === pl.id ? "bg-[var(--accent)]/15 font-bold" : "hover:bg-tertiary"}`}
              >
                {pl.name} ({pl.songIds.length})
              </button>
            ))}
            <div className="flex gap-2 mt-3">
              <input
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") createPlaylist(); }}
                placeholder="新しいプレイリスト名"
                className="input flex-1 min-w-0"
              />
              <button onClick={createPlaylist} className="btn shrink-0" title="プレイリストを作成">
                <Plus size={16} />
              </button>
            </div>
            <p className="text-xs text-muted mt-3">プレイリストはこの端末に保存されます。曲の追加は各曲カードの「＋追加」から。</p>
          </aside>

          {/* 曲一覧 / プレイリスト詳細 */}
          <div className="flex-1 min-w-0">
            {selectedPlaylist ? (
              <div className="card p-4 mb-4">
                <div className="flex flex-wrap items-center gap-2">
                  {renaming ? (
                    <>
                      <input
                        value={renameValue}
                        onChange={(e) => setRenameValue(e.target.value)}
                        onKeyDown={(e) => { if (e.key === "Enter") saveRename(); }}
                        className="input flex-1 min-w-0"
                        autoFocus
                      />
                      <button onClick={saveRename} className="btn">保存</button>
                      <button onClick={() => setRenaming(false)} className="btn">やめる</button>
                    </>
                  ) : (
                    <>
                      <h2 className="text-lg font-bold truncate">{selectedPlaylist.name}</h2>
                      <span className="text-xs text-muted">{selectedPlaylist.songIds.length} 曲</span>
                      <button
                        onClick={() => { setRenameValue(selectedPlaylist.name); setRenaming(true); }}
                        className="btn !px-2 !py-1"
                        title="名前を変更"
                      >
                        <Pencil size={14} />
                      </button>
                      <button onClick={deleteSelectedPlaylist} className="btn !px-2 !py-1" title="プレイリストを削除">
                        <Trash2 size={14} />
                      </button>
                    </>
                  )}
                </div>
                <div className="flex gap-2 mt-3">
                  <button
                    onClick={() => playSongs(visibleSongs, undefined)}
                    disabled={visibleSongs.filter(isMusicSongPlayable).length === 0}
                    className="btn"
                  >
                    <Play size={16} /> すべて再生
                  </button>
                  <button
                    onClick={() => playSongs(visibleSongs, undefined, true)}
                    disabled={visibleSongs.filter(isMusicSongPlayable).length === 0}
                    className="btn"
                  >
                    <Shuffle size={16} /> シャッフル再生
                  </button>
                </div>
                {selectedPlaylist.songIds.length === 0 && (
                  <p className="text-sm text-muted mt-3">まだ曲がありません。全曲一覧から「＋追加」で曲を入れてください。</p>
                )}
                <div className="mt-3 divide-y divide-[var(--border)]">
                  {visibleSongs.map((song) => {
                    const idx = selectedPlaylist.songIds.indexOf(song.id);
                    return (
                    <div key={song.id} className="flex items-center gap-2 py-2">
                      <span className="text-xs text-muted w-6 text-center shrink-0">{idx + 1}</span>
                      <button
                        onClick={() => playSongs(visibleSongs, song.id)}
                        className="w-9 h-9 rounded-lg shrink-0 relative overflow-hidden flex items-center justify-center text-white font-bold text-sm"
                        style={jacketStyle(song.id)}
                        title="ここから再生"
                      >
                        {song.cover && <CoverImage src={song.cover} alt={song.title} className="absolute inset-0 w-full h-full object-cover" />}
                        {song.title[0]}
                      </button>
                      <button onClick={() => playSongs(visibleSongs, song.id)} className="flex-1 min-w-0 text-left">
                        <div className="text-sm font-medium truncate">
                          {song.title}
                          {hasMv(song.id) && (
                            <span className="ml-2 inline-flex items-center gap-0.5 align-middle text-[10px] font-bold bg-[var(--accent)]/15 text-[var(--accent)] px-1.5 py-0.5 rounded-full">
                              <Clapperboard size={10} /> MV
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-muted truncate">{getMusicArtist(song.artist).name}・{song.album}・{song.key}・{song.bpm} BPM</div>
                      </button>
                      <span className="text-xs text-muted shrink-0">{formatDuration(song.durationSec)}</span>
                      <div className="flex shrink-0">
                        {hasMv(song.id) && (
                          <button
                            onClick={() => setMvSong(song)}
                            className="btn !px-1.5 !py-1"
                            title="MVを観る"
                            aria-label="MVを観る"
                          >
                            <Clapperboard size={14} /> <span className="hidden sm:inline text-xs">MV</span>
                          </button>
                        )}
                        <button
                          onClick={() => toggleFav(song.id)}
                          className="btn !px-1.5 !py-1"
                          title={favorites.includes(song.id) ? "お気に入りから外す" : "お気に入りに追加"}
                        >
                          <Heart size={14} className={favorites.includes(song.id) ? "fill-pink-500 text-pink-500" : ""} />
                        </button>
                        <RadioSongButton songId={song.id} onStart={startRadioFromSong} />
                        <button
                          onClick={() => persistPlaylists(moveSongInIllitPlaylist(playlists, selectedPlaylist.id, idx, idx - 1))}
                          disabled={idx === 0}
                          className="btn !px-1.5 !py-1 disabled:opacity-30"
                          title="上へ"
                        >
                          <ChevronUp size={14} />
                        </button>
                        <button
                          onClick={() => persistPlaylists(moveSongInIllitPlaylist(playlists, selectedPlaylist.id, idx, idx + 1))}
                          disabled={idx === selectedPlaylist.songIds.length - 1}
                          className="btn !px-1.5 !py-1 disabled:opacity-30"
                          title="下へ"
                        >
                          <ChevronDown size={14} />
                        </button>
                        <button
                          onClick={() => persistPlaylists(removeSongFromIllitPlaylist(playlists, selectedPlaylist.id, song.id))}
                          className="btn !px-1.5 !py-1"
                          title="プレイリストから外す"
                        >
                          <X size={14} />
                        </button>
                      </div>
                    </div>
                    );
                  })}
                </div>
              </div>
            ) : (
              <>
                {favView ? (
                  <h2 className="text-lg font-bold mb-3">お気に入り ({favorites.length})</h2>
                ) : (
                  <>
                    {/* アーティスト (横スクロールの丸アイコン1列。曲一覧を押し下げない) */}
                <div className="flex flex-wrap items-center gap-2 mb-2">
                  <h2 className="text-sm font-bold">アーティスト</h2>
                  <select
                    value={artist}
                    onChange={(e) => setArtist(e.target.value as MusicArtistId | "all")}
                    className="input !w-auto !py-1 text-xs ml-auto"
                    aria-label="アーティストで絞り込み"
                    title="曲一覧をアーティストで絞り込む (円タップはアーティストページへ)"
                  >
                    <option value="all">絞り込み: すべて</option>
                    {MUSIC_ARTISTS.map((a) => (
                      <option key={a.id} value={a.id}>{a.name}</option>
                    ))}
                  </select>
                  <select
                    value={artistSort}
                    onChange={(e) => setArtistSort(e.target.value as typeof artistSort)}
                    className="input !w-auto !py-1 text-xs"
                    aria-label="アーティストの並び替え"
                  >
                    <option value="popular">並び順: よく聴く順</option>
                    <option value="name">名前順</option>
                    <option value="new">新しい順</option>
                  </select>
                </div>
                <div className="flex gap-3 overflow-x-auto pb-2 mb-3">
                  <button
                    onClick={() => setArtist("all")}
                    className="shrink-0 w-16 text-center"
                    title="すべてのアーティスト"
                  >
                    <span className={`block w-14 h-14 mx-auto rounded-full flex items-center justify-center text-white font-bold text-xl ${artist === "all" ? "ring-2 ring-[var(--accent)]" : ""}`} style={{ background: "linear-gradient(135deg, #ec4899, #8b5cf6)" }}>
                      全
                    </span>
                    <span className="block text-[11px] font-bold truncate mt-1">すべて</span>
                    <span className="block text-[10px] text-muted">{ALL_MUSIC_SONGS.length} 曲</span>
                  </button>
                  {sortedArtists.map((a) => (
                    <Link
                      key={a.id}
                      href={`/music/artist/${a.id}`}
                      className="shrink-0 w-16 text-center"
                      title={`${a.blurb} (タップでアーティストページへ)`}
                    >
                      <span className={`relative block w-14 h-14 mx-auto rounded-full overflow-hidden flex items-center justify-center ${artist === a.id ? "ring-2 ring-[var(--accent)]" : ""}`} style={{ background: a.gradient }}>
                        {a.cover ? (
                          <CoverImage src={a.cover} alt={a.name} className="absolute inset-0 w-full h-full object-cover" />
                        ) : (
                          <span className="text-xl font-bold text-white/90">{a.name[0]}</span>
                        )}
                      </span>
                      <span className="block text-[11px] font-bold truncate mt-1">{a.name}</span>
                      <span className="block text-[10px] text-muted truncate">{a.playableCount}/{a.songCount} 曲</span>
                    </Link>
                  ))}
                </div>
                {artist !== "all" && (
                  <div className="flex flex-wrap items-center gap-2 -mt-1 mb-3">
                    <p className="text-xs text-muted flex-1 min-w-0">
                      {getMusicArtist(artist).blurb}{" "}
                      <Link href={`/music/artist/${artist}`} className="font-bold text-[var(--accent)]">
                        アーティストページを開く →
                      </Link>
                    </p>
                    <RadioArtistButton artistId={artist} artistName={getMusicArtist(artist).name} onStart={startRadioFromArtist} />
                  </div>
                )}
                    {/* 最近再生した曲 (lastPlayedAt 順 10 件。データは既にある履歴から) */}
                    {recentPlayed.length > 0 && (
                      <div className="card p-3 mb-4">
                        <div className="flex flex-wrap items-center gap-2 mb-2">
                          <Music2 size={16} className="text-sky-500" />
                          <h2 className="text-sm font-bold">最近再生した曲</h2>
                          <button onClick={() => playSongs(recentPlayed)} className="btn !px-2 !py-1 ml-auto">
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
                                  {song.cover && <CoverImage src={song.cover} alt={song.title} className="absolute inset-0 w-full h-full object-cover" />}
                                  <span className="text-4xl font-bold text-white/90">{song.title[0]}</span>
                                  <span className="absolute bottom-2 right-2 w-8 h-8 rounded-full bg-black/60 text-white flex items-center justify-center">
                                    {isCurrent ? <Pause size={14} /> : <Play size={14} className="ml-0.5" />}
                                  </span>
                                </button>
                                <div className="font-bold text-xs mt-1.5 truncate" title={song.title}>{song.title}</div>
                                <div className="text-[11px] text-muted truncate">{getMusicArtist(song.artist).name}</div>
                                <div className="flex items-center gap-1 mt-1">
                                  <span className="text-[10px] text-muted truncate flex-1">{count > 0 ? `${count} 回再生` : ""}</span>
                                  <button onClick={() => toggleFav(song.id)} className="shrink-0" title={fav ? "お気に入りから外す" : "お気に入りに追加"} aria-label={fav ? "お気に入りから外す" : "お気に入りに追加"}>
                                    <Heart size={14} className={fav ? "fill-pink-500 text-pink-500" : "text-muted"} />
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                    {/* 現在のラジオステーション (おすすめシェルフの近く) */}
                    {radioStation && (
                      <MusicRadioStation station={radioStation} onStop={stopRadioStation} />
                    )}
                    {/* おすすめ (プレイ傾向・お気に入り・リズムゲームから。理由つき) */}
                    {recommendations.length > 0 && (
                      <div className="card p-3 mb-4">
                        <div className="flex flex-wrap items-center gap-2 mb-2">
                          <Sparkles size={16} className="text-pink-500" />
                          <h2 className="text-sm font-bold">あなたへのおすすめ</h2>
                          <button
                            onClick={() => setRecommendationSeed((s) => s + 1)}
                            className="btn !px-2 !py-1 ml-auto"
                            title="別の組み合わせを出す"
                          >
                            <Shuffle size={14} /> 更新
                          </button>
                          <button onClick={() => playSongs(recommendations.map((r) => r.song))} className="btn !px-2 !py-1">
                            <Play size={14} /> すべて再生
                          </button>
                        </div>
                        <div className="flex gap-2 overflow-x-auto pb-1">
                          {recommendations.map(({ song, reason }) => {
                            const isCurrent = player.songId === song.id && player.playing;
                            const fav = favorites.includes(song.id);
                            return (
                              <div key={song.id} className="w-36 shrink-0 card p-2">
                                <button
                                  onClick={() => playSongs(recommendations.map((r) => r.song), song.id)}
                                  className="relative w-full aspect-square rounded-lg overflow-hidden flex items-center justify-center"
                                  style={jacketStyle(song.id)}
                                  title="再生"
                                >
                                  {song.cover && <CoverImage src={song.cover} alt={song.title} className="absolute inset-0 w-full h-full object-cover" />}
                                  <span className="text-4xl font-bold text-white/90">{song.title[0]}</span>
                                  <span className="absolute bottom-2 right-2 w-8 h-8 rounded-full bg-black/60 text-white flex items-center justify-center">
                                    {isCurrent ? <Pause size={14} /> : <Play size={14} className="ml-0.5" />}
                                  </span>
                                </button>
                                <div className="font-bold text-xs mt-1.5 truncate" title={song.title}>{song.title}</div>
                                <div className="text-[11px] text-muted truncate">{getMusicArtist(song.artist).name}</div>
                                <div className="flex items-center gap-1 mt-1">
                                  <span className="text-[10px] font-bold bg-[var(--accent)]/15 px-1.5 py-0.5 rounded-full truncate flex-1" title={reason}>{reason}</span>
                                  <button onClick={() => toggleFav(song.id)} className="shrink-0" title={fav ? "お気に入りから外す" : "お気に入りに追加"} aria-label={fav ? "お気に入りから外す" : "お気に入りに追加"}>
                                    <Heart size={14} className={fav ? "fill-pink-500 text-pink-500" : "text-muted"} />
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </>
                )}
                {/* ミックス (今週の発見・お気に入りミックス)。お気に入り・プレイリスト・検索中は出さない。 */}
                {!favView && !selectedPlaylist && !query.trim() && (
                  <div className="card p-3 mb-4">
                    <MusicMixes />
                  </div>
                )}
                {/* 人気の曲 (P1-5)。お気に入り・プレイリスト・検索中は出さない。 */}
                {!favView && !selectedPlaylist && !query.trim() && popularSongs.length > 0 && (
                  <div className="card p-3 mb-4">
                    <div className="flex flex-wrap items-center gap-2 mb-2">
                      <Sparkles size={16} className="text-amber-500" />
                      <h2 className="text-sm font-bold">人気の曲</h2>
                      <button onClick={() => playSongs(popularSongs)} className="btn !px-2 !py-1 ml-auto">
                        <Play size={14} /> すべて再生
                      </button>
                    </div>
                    <div className="flex gap-2 overflow-x-auto pb-1">
                      {popularSongs.map((song) => {
                        const isCurrent = player.songId === song.id && player.playing;
                        const fav = favorites.includes(song.id);
                        const count = playHistory[song.id]?.count ?? 0;
                        return (
                          <div key={song.id} className="w-36 shrink-0 card p-2">
                            <button
                              onClick={() => playSongs(popularSongs, song.id)}
                              className="relative w-full aspect-square rounded-lg overflow-hidden flex items-center justify-center"
                              style={jacketStyle(song.id)}
                              title="再生"
                            >
                              {song.cover && <CoverImage src={song.cover} alt={song.title} className="absolute inset-0 w-full h-full object-cover" />}
                              <span className="text-4xl font-bold text-white/90">{song.title[0]}</span>
                              <span className="absolute bottom-2 right-2 w-8 h-8 rounded-full bg-black/60 text-white flex items-center justify-center">
                                {isCurrent ? <Pause size={14} /> : <Play size={14} className="ml-0.5" />}
                              </span>
                            </button>
                            <div className="font-bold text-xs mt-1.5 truncate" title={song.title}>{song.title}</div>
                            <div className="text-[11px] text-muted truncate">{getMusicArtist(song.artist).name}</div>
                            <div className="flex items-center gap-1 mt-1">
                              <span className="text-[10px] text-muted truncate flex-1">{count > 0 ? `${count} 回再生` : ""}</span>
                              <button onClick={() => toggleFav(song.id)} className="shrink-0" title={fav ? "お気に入りから外す" : "お気に入りに追加"} aria-label={fav ? "お気に入りから外す" : "お気に入りに追加"}>
                                <Heart size={14} className={fav ? "fill-pink-500 text-pink-500" : "text-muted"} />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
                {/* アルバム (P1-1)。よく聴くアルバム順。お気に入り・プレイリスト・検索中は出さない。 */}
                {!favView && !selectedPlaylist && !query.trim() && (
                  <AlbumGrid albums={popularAlbums} title="アルバム" />
                )}
                {/* MVのある曲シェルフ (MV最大化ラウンド 2026-11-22)。お気に入り・検索中でも表示される位置。 */}
                <MvShelf />
                {query.trim() && (
                  <p className="text-sm mb-3">
                    「{query.trim()}」に合う曲 {visibleSongs.length} 曲
                    {searchSections && searchSections.artists.length > 0 && `・アーティスト ${searchSections.artists.length}`}
                    {searchSections && searchSections.albums.length > 0 && `・アルバム ${searchSections.albums.length}`}
                  </p>
                )}
                {/* 検索結果のアーティスト (P1-5)。検索語に合う曲があるアーティストだけ出す。 */}
                {searchSections && searchSections.artists.length > 0 && (
                  <div className="card p-3 mb-4">
                    <h2 className="text-sm font-bold mb-2">アーティスト</h2>
                    <div className="flex gap-3 overflow-x-auto pb-1">
                      {searchSections.artists.map(({ id, count }) => {
                        const a = getMusicArtist(id);
                        const cover = getArtistCover(id);
                        return (
                          <Link key={id} href={`/music/artist/${id}`} className="shrink-0 w-16 text-center" title={`${a.name} (${count} 曲)`}>
                            <span className="relative block w-14 h-14 mx-auto rounded-full overflow-hidden flex items-center justify-center" style={{ background: a.gradient }}>
                              {cover ? (
                                <CoverImage src={cover} alt={a.name} className="absolute inset-0 w-full h-full object-cover" />
                              ) : (
                                <span className="text-xl font-bold text-white/90">{a.name[0]}</span>
                              )}
                            </span>
                            <span className="block text-[11px] font-bold truncate mt-1">{a.name}</span>
                            <span className="block text-[10px] text-muted">{count} 曲</span>
                          </Link>
                        );
                      })}
                    </div>
                  </div>
                )}
                {/* 検索結果のアルバム (P1-5)。検索語に合う曲があるアルバムだけ出す。 */}
                {searchSections && searchSections.albums.length > 0 && (
                  <AlbumGrid
                    albums={searchSections.albums
                      .map(({ key }) => getMusicAlbum(encodeURIComponent(key)))
                      .filter((a): a is MusicAlbum => !!a)}
                    title="アルバム"
                  />
                )}
                <div className="flex flex-wrap gap-2 mb-3">
                  <button onClick={() => playSongs(visibleSongs)} className="btn">
                    <Play size={16} /> すべて再生
                  </button>
                  <button onClick={() => playSongs(visibleSongs, undefined, true)} className="btn">
                    <Shuffle size={16} /> シャッフル再生
                  </button>
                  <select
                    value={sort}
                    onChange={(e) => setSort(e.target.value as typeof sort)}
                    className="input !w-auto !py-1 text-xs ml-auto"
                    aria-label="曲の並び替え"
                  >
                    <option value="default">並び順: 既定</option>
                    <option value="title">タイトル順</option>
                    <option value="new">新しい順</option>
                    <option value="long">長い順</option>
                  </select>
                </div>
                {visibleSongs.length === 0 && (
                  <p className="text-sm text-muted">
                    {favView
                      ? "お気に入りはまだありません。各曲のハートを押すとここに集まります。"
                      : `「${query}」に合う曲がありません。`}
                  </p>
                )}
                {albumGroups ? (
                  /* アルバムごとにまとめた一覧 (既定の並び順のときだけ) */
                  <div className="space-y-5">
                    {albumGroups.map((g) => (
                      <section key={g.key}>
                        <div className="flex items-center gap-3 mb-2">
                          <div className="w-12 h-12 rounded-lg shrink-0 relative overflow-hidden flex items-center justify-center text-white font-bold" style={jacketStyle(g.songs[0].id)}>
                            {g.songs[0].cover && <CoverImage src={g.songs[0].cover} alt={g.album} className="absolute inset-0 w-full h-full object-cover" />}
                            {g.album[0]}
                          </div>
                          <div className="min-w-0 flex-1">
                            {g.key === "__singles__" ? (
                              <div className="font-bold truncate">{g.album}</div>
                            ) : (
                              <Link href={`/music/album/${encodeURIComponent(g.key)}`} className="font-bold truncate block hover:text-[var(--accent)]" title="アルバムページを開く">
                                {g.album}
                              </Link>
                            )}
                            <div className="text-xs text-muted truncate">{g.artistName}・{g.songs.length} 曲{g.year ? `・${g.year}年` : ""}</div>
                          </div>
                          <button onClick={() => playSongs(g.songs)} className="btn !px-2 !py-1 shrink-0">
                            <Play size={14} /> すべて再生
                          </button>
                        </div>
                        <div className="card divide-y divide-[var(--border)] overflow-hidden">
                          {g.songs.map((song, i) => {
                            const isCurrent = player.songId === song.id && player.playing;
                            const playable = isMusicSongPlayable(song);
                            const fav = favorites.includes(song.id);
                            const playCount = playHistory[song.id]?.count ?? 0;
                            const bestDiff = rhythmBest[song.id];
                            return (
                              <div key={song.id} className="flex items-center gap-2 px-2 py-2">
                                {isCurrent ? (
                                  <span className="w-5 text-center shrink-0 text-[var(--accent)]"><Pause size={13} className="inline" /></span>
                                ) : (
                                  <span className="text-xs text-muted w-5 text-center shrink-0">{i + 1}</span>
                                )}
                                <button
                                  onClick={() => playSongs(g.songs, song.id)}
                                  disabled={!playable}
                                  className="flex-1 min-w-0 text-left disabled:opacity-50"
                                  title={playable ? "再生" : "原曲音源のダウンロード待ちです"}
                                >
                                  <div className="text-sm font-medium truncate">
                                    {song.title}
                                    {hasMv(song.id) && (
                                      <span className="ml-2 inline-flex items-center gap-0.5 align-middle text-[10px] font-bold bg-[var(--accent)]/15 text-[var(--accent)] px-1.5 py-0.5 rounded-full">
                                        <Clapperboard size={10} /> MV
                                      </span>
                                    )}
                                  </div>
                                  <div className="text-[11px] text-muted truncate">{song.key}・{song.bpm} BPM{formatDuration(song.durationSec) ? `・${formatDuration(song.durationSec)}` : ""}{song.audioFile ? `・原曲 ${song.id === player.songId ? player.quality : getAudioQuality(song)}` : ""}{playCount > 0 ? `・${playCount} 回再生` : ""}{bestDiff ? `・リズム ${bestDiff.toUpperCase()}` : ""}</div>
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
                                  onClick={() => setAsBgm(song)}
                                  className="btn !px-1.5 !py-1 shrink-0"
                                  title="この曲をサイト全体の BGM にする"
                                  aria-label="この曲をサイト全体の BGM にする"
                                >
                                  <Music2 size={14} />
                                </button>
                                <RadioSongButton songId={song.id} disabled={!playable} onStart={startRadioFromSong} />
                                <button
                                  onClick={() => toggleFav(song.id)}
                                  className="shrink-0"
                                  title={fav ? "お気に入りから外す" : "お気に入りに追加"}
                                  aria-label={fav ? "お気に入りから外す" : "お気に入りに追加"}
                                >
                                  <Heart size={15} className={fav ? "fill-pink-500 text-pink-500" : "text-muted"} />
                                </button>
                                <select
                                  value=""
                                  onChange={(e) => { addToPlaylist(song.id, e.target.value); e.target.value = ""; }}
                                  className="input !w-auto !py-1 text-xs shrink-0"
                                  aria-label="プレイリストに追加"
                                >
                                  <option value="">＋追加</option>
                                  {playlists.map((pl) => (
                                    <option key={pl.id} value={pl.id}>{pl.name}</option>
                                  ))}
                                </select>
                              </div>
                            );
                          })}
                        </div>
                      </section>
                    ))}
                  </div>
                ) : (
                /* 曲グリッド (検索中・お気に入り表示・並び替え中はフラット表示) */
                <div className="grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-3">
                  {visibleSongs.map((song) => {
                    const isCurrent = player.songId === song.id && player.playing;
                    const playable = isMusicSongPlayable(song);
                    const artistMeta = getMusicArtist(song.artist);
                    const playCount = playHistory[song.id]?.count ?? 0;
                    const bestDiff = rhythmBest[song.id];
                    return (
                      <div key={song.id} className="card p-3 min-w-0">
                        <button
                          onClick={() => playSongs(visibleSongs, song.id)}
                          disabled={!playable}
                          className="relative w-full aspect-square rounded-lg overflow-hidden flex items-center justify-center disabled:opacity-50"
                          style={jacketStyle(song.id)}
                          title={playable ? "再生" : "原曲音源のダウンロード待ちです"}
                        >
                          {song.cover && <CoverImage src={song.cover} alt={song.title} className="absolute inset-0 w-full h-full object-cover" />}
                          <span className="text-5xl font-bold text-white/90">{song.title[0]}</span>
                          <span className="absolute bottom-2 right-2 w-9 h-9 rounded-full bg-black/60 text-white flex items-center justify-center">
                            {isCurrent ? <Pause size={16} /> : <Play size={16} className="ml-0.5" />}
                          </span>
                          {isCurrent && (
                            <span className="absolute top-2 left-2 text-[10px] font-bold bg-black/60 text-white px-2 py-0.5 rounded-full">再生中</span>
                          )}
                          {!playable && (
                            <span className="absolute top-2 left-2 text-[10px] font-bold bg-black/60 text-white px-2 py-0.5 rounded-full">ダウンロード待ち</span>
                          )}
                        </button>
                        <div className="flex items-start gap-1 mt-2">
                          <div className="font-bold text-sm truncate flex-1" title={song.title}>{song.title}</div>
                          {rhythmIds.has(song.id) && (
                            <Link href={`/games#rhythm/${song.id}`} className="shrink-0 mt-0.5 flex items-center gap-0.5 bg-[var(--accent)]/15 text-[var(--accent)] font-bold text-[11px] px-1.5 py-0.5 rounded-full" title="この曲でリズムゲーム" aria-label="この曲でリズムゲーム">
                              <Gamepad2 size={12} />
                            </Link>
                          )}
                          {hasMv(song.id) && (
                            <button onClick={() => setMvSong(song)} className="shrink-0 mt-0.5 flex items-center gap-0.5 bg-[var(--accent)]/15 text-[var(--accent)] font-bold text-[11px] px-1.5 py-0.5 rounded-full" title="MVを観る" aria-label="MVを観る">
                              <Clapperboard size={12} /> MV
                            </button>
                          )}
                          <button onClick={() => toggleFav(song.id)} className="shrink-0 mt-0.5" title={favorites.includes(song.id) ? "お気に入りから外す" : "お気に入りに追加"} aria-label={favorites.includes(song.id) ? "お気に入りから外す" : "お気に入りに追加"}>
                            <Heart size={15} className={favorites.includes(song.id) ? "fill-pink-500 text-pink-500" : "text-muted"} />
                          </button>
                        </div>
                        <div className="text-xs text-muted truncate">{artistMeta.name}・{song.album}・{song.year}</div>
                        <div className="text-xs text-muted">{song.key}・{song.bpm} BPM{formatDuration(song.durationSec) ? `・${formatDuration(song.durationSec)}` : ""}{song.audioFile ? `・原曲 ${song.id === player.songId ? player.quality : getAudioQuality(song)}` : song.artist === "illit" ? "・シンセ" : ""}{playCount > 0 ? `・${playCount} 回再生` : ""}{bestDiff ? `・リズム ${bestDiff.toUpperCase()}` : ""}</div>
                        <select
                          value=""
                          onChange={(e) => { addToPlaylist(song.id, e.target.value); e.target.value = ""; }}
                          className="input w-full mt-2 !py-1 text-xs"
                          aria-label="プレイリストに追加"
                        >
                          <option value="">＋ プレイリストに追加</option>
                          {playlists.map((pl) => (
                            <option key={pl.id} value={pl.id}>{pl.name}</option>
                          ))}
                        </select>
                        <RadioSongButtonWide songId={song.id} disabled={!playable} onStart={startRadioFromSong} />
                      </div>
                    );
                  })}
                </div>
                )}
              </>
            )}
            <p className="text-xs text-muted mt-4">※ ILLIT は全 {getMusicSongsByArtist("illit").length} 曲のうち原曲音源 {getMusicSongsByArtist("illit").filter((s) => !!s.audioFile).length} 曲です。aespa・H2H・IVE は全曲原曲音源、NewJeans は「New Jeans」以外が原曲音源です。音源がまだの曲は「ダウンロード待ち」と表示され、音源が届き次第聴けるようになります。キー・テンポは公開データで検証済みの曲と、推定の曲があります。再生時間は実際の音源から測ったものです。</p>
          </div>
        </div>

        {/* 歌詞 (原曲音源の曲だけ。シンセ再現は再生位置が原曲と合わないため出さない)。
            開いたときだけ表示する (既定は閉じたまま。自動では出さない)。
            外側を不透明な背景で包む (.card は 86% 透過 + blur のため、単体では下が透ける)。 */}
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

        {/* 再生バー */}
        <div className="sticky bottom-0 z-20 mt-6">
          <div className="card p-3 flex flex-wrap items-center gap-3 shadow-lg">
            {player.playing && player.audioBlocked && (
              <div className="w-full text-xs font-bold text-amber-600 dark:text-amber-400">
                ブラウザの自動再生制限で音が出ていません。画面をタップすると再生されます。
              </div>
            )}
            <div className="w-full sm:hidden">
              <div
                className="h-1.5 bg-tertiary rounded-full overflow-hidden cursor-pointer"
                onClick={seekFromBarClick}
                title="タップでシーク"
                role="slider"
                aria-label="再生位置"
                aria-valuenow={Math.round(progress * 100)}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <div className="h-full bg-[var(--accent)] rounded-full transition-all" style={{ width: `${Math.round(progress * 100)}%` }} />
              </div>
              {times.durationSec > 0 && (
                <div className="text-right text-[11px] text-muted tabular-nums mt-1">{formatDuration(times.positionSec)} / {formatDuration(times.durationSec)}</div>
              )}
            </div>
            <div className="flex items-center gap-2 min-w-40 flex-1">
              {currentSong ? (
                <>
                  <div className="w-10 h-10 rounded-lg shrink-0 relative overflow-hidden flex items-center justify-center text-white font-bold" style={jacketStyle(currentSong.id)}>
                    {currentSong.cover && <CoverImage src={currentSong.cover} alt={currentSong.title} className="absolute inset-0 w-full h-full object-cover" />}
                    {currentSong.title[0]}
                  </div>
                  <div className="min-w-0">
                    <button onClick={() => openNowPlaying("player")} className="text-sm font-bold truncate block hover:text-[var(--accent)]" title="フルスクリーンで開く">
                      {currentSong.title}
                    </button>
                    <div className="text-xs text-muted truncate">{getMusicArtist(currentSong.artist).name}・{currentSong.album}・{player.mode === "queue" ? "キュー再生中" : "BGM (1曲ループ)"}{currentSong.audioFile ? `・${player.quality}` : ""}</div>
                    {nextSong && (
                      <div className="text-[11px] text-muted truncate">次：{nextSong.title} — {getMusicArtist(nextSong.artist).name}</div>
                    )}
                    {!nextSong && player.mode === "queue" && autoplayEnabled && player.playing && (
                      <div className="text-[11px] text-muted truncate">次：自動再生で続きます</div>
                    )}
                    {autoplayActive && (
                      <div className="text-[11px] font-bold text-[var(--accent)] truncate">
                        自動再生で続けています
                        <button onClick={toggleAutoplay} className="ml-2 underline">オフにする</button>
                      </div>
                    )}
                  </div>
                </>
              ) : (
                <div className="text-sm text-muted">停止中です。曲を選んで再生してください。</div>
              )}
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <button onClick={() => setIllitShuffle(!player.shuffle)} className={`btn !px-2 !py-1 ${player.shuffle ? "bg-[var(--accent)]/15 font-bold" : ""}`} title="シャッフル">
                <Shuffle size={16} />
              </button>
              <button onClick={prevIllitSong} className="btn !px-2 !py-1" title="前の曲">
                <SkipBack size={18} />
              </button>
              <button onClick={togglePlay} className="btn !px-3 !py-1.5" title={player.playing ? "停止" : "再生"}>
                {player.playing ? <Pause size={18} /> : <Play size={18} />}
              </button>
              <button onClick={nextIllitSong} className="btn !px-2 !py-1" title="次の曲">
                <SkipForward size={18} />
              </button>
              <button onClick={cycleIllitRepeat} className={`btn !px-2 !py-1 ${player.repeat !== "off" ? "bg-[var(--accent)]/15 font-bold" : ""}`} title={repeatLabel}>
                {player.repeat === "one" ? <Repeat1 size={16} /> : <Repeat size={16} />}
              </button>
              <button
                onClick={() => setQueueOpen((v) => !v)}
                className={`btn !px-2 !py-1 ${queueOpen ? "bg-[var(--accent)]/15 font-bold" : ""}`}
                title="キュー一覧を見る"
                aria-label="キュー一覧を見る"
                aria-pressed={queueOpen}
              >
                <ListMusic size={16} />
                <span className="hidden sm:inline text-xs">キュー</span>
              </button>
              <button
                onClick={() => setAsBgm()}
                disabled={!currentSong}
                className="btn !px-2 !py-1 disabled:opacity-40"
                title="今の曲をサイト全体の BGM にする"
              >
                <Music2 size={16} />
                <span className="hidden sm:inline text-xs">BGMに設定</span>
              </button>
              <button
                onClick={toggleAutoplay}
                className={`btn !px-2 !py-1 ${autoplayEnabled ? "bg-[var(--accent)]/15 font-bold" : ""}`}
                title={autoplayEnabled ? "自動再生: オン (キューが終わったら似た曲で続ける)" : "自動再生: オフ"}
                aria-pressed={autoplayEnabled}
              >
                <Sparkles size={16} />
                <span className="hidden sm:inline text-xs">自動再生</span>
              </button>
              <button
                onClick={toggleLyricsFloat}
                className={`btn !px-2 !py-1 ${lyricsFloatOpen ? "bg-[var(--accent)]/15 font-bold" : ""}`}
                title="歌詞を右上に常に表示する"
                aria-label="歌詞を表示"
                aria-pressed={lyricsFloatOpen}
              >
                <ScrollText size={16} />
                <span className="hidden sm:inline text-xs">歌詞</span>
              </button>
              {currentSong && hasMv(currentSong.id) && (
                <button
                  onClick={() => setMvSong(currentSong)}
                  className="btn !px-2 !py-1"
                  title="MVを観る"
                  aria-label="MVを観る"
                >
                  <Clapperboard size={16} />
                  <span className="hidden sm:inline text-xs">MV</span>
                </button>
              )}
              <button
                onClick={restartFromStart}
                disabled={!player.playing && !lastPlayedRef.current.songId && lastQueueRef.current.ids.length === 0}
                className="btn !px-2 !py-1 disabled:opacity-30"
                title="最初から再生"
                aria-label="最初から再生"
              >
                <RotateCcw size={16} />
                <span className="hidden sm:inline text-xs">最初から</span>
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
                <span className="hidden sm:inline text-xs text-muted tabular-nums">{formatDuration(times.positionSec)} / {formatDuration(times.durationSec)}</span>
              )}
              <button
                onClick={() => {
                  // ミュート解除はミュート前の音量に戻す (0 のまま保存されるのを防ぐ)。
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
                onChange={(e) => { const v = Number(e.target.value) / 100; setVolume(v); setIllitBgmVolume(v); }}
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
        {/* フローティング歌詞 (右上に常に表示するモード) */}
        <LyricsFloat
          open={lyricsFloatOpen}
          onClose={() => { setLyricsFloatOpen(false); saveLyricsFloatOpen(false); }}
          songId={currentSong?.id ?? null}
          songTitle={currentSong ? `${currentSong.title} — ${getMusicArtist(currentSong.artist).name}` : null}
          hasAudioFile={!!currentSong?.audioFile}
          positionSec={times.positionSec}
        />
        {/* キュー一覧 (P1-2。再生バーの「キュー」ボタンから開く小窓) */}
        {queueOpen && <MusicQueuePanel variant="popover" onClose={() => setQueueOpen(false)} />}
        {/* フルスクリーン再生 (P1-3。モーダル) */}
        <MusicNowPlaying
          open={nowPlayingOpen}
          initialMode={nowPlayingMode}
          onClose={() => setNowPlayingOpen(false)}
          onOpenMv={(s) => {
            setNowPlayingOpen(false);
            setMvSong(s);
          }}
        />
        {/* MV プレイヤー (曲の「MV」ボタンから開くモーダル) */}
        <MvPlayer song={mvSong} onClose={() => setMvSong(null)} playlist={mvSongs} onSongChange={setMvSong} />
      </div>
    </div>
  );
}
