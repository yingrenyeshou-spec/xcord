"use client";
// ILLIT ミュージック (/music)。Spotify 風の音楽ページ。
// ILLIT の全曲 (シンセ再現) を一覧・再生し、プレイリストの作成・編集もできる。
// 再生そのものはグローバルプレイヤー (IllitBgmPlayer / illitBgm.ts) が担い、
// このページは UI だけ。ページ遷移しても音は途切れない。
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import {
  Play, Pause, SkipBack, SkipForward, Shuffle, Repeat, Repeat1,
  Volume2, VolumeX, Plus, Trash2, Pencil, Search, Music2,
  ChevronUp, ChevronDown, ChevronLeft, ChevronRight, X, ListMusic, Heart, Sparkles,
  ScrollText, RotateCcw, Dices, ListPlus, LayoutGrid, List, MoreHorizontal, Clapperboard, ArrowUpRight, Gamepad2, Copy, Check, Library,
} from "lucide-react";
import {
  ALL_MUSIC_SONGS,
  MUSIC_ARTISTS,
  getMusicArtist,
  getMusicSong,
  getMusicSongsByArtist,
  isMusicSongPlayable,
  playableMusicSongs,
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
  playIllitNext,
  restartIllitSongFromStart,
  getIllitNextSongId,
  getIllitPlaybackOrder,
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
  addSongToIllitPlaylistResult,
  createIllitPlaylistFromQueue,
  dedupeIllitSongIds,
  defaultQueuePlaylistName,
  removeSongFromIllitPlaylist,
  moveSongInIllitPlaylist,
  type IllitPlaylist,
} from "@/lib/illitPlaylists";
import { jacketStyle, CoverImage } from "@/components/SongCover";
import PlayerBarSongInfo, { useLastPlayedSongId } from "@/components/PlayerBarSongInfo";
import LyricsFloat, { loadLyricsFloatOpen, saveLyricsFloatOpen } from "@/components/LyricsFloat";
const MvPlayer = dynamic(() => import("@/components/MvPlayer"), { ssr: false });
import { getMvSongs } from "@/lib/mvSongs";
import MusicKeyboardSeek from "@/components/MusicKeyboardSeek";
import Link from "next/link";
import { hasMv } from "@/lib/mvLibrary";
import {
  buildRecommendations,
  getArtistCover,
  getArtistPlayCounts,
  getPopularSongs,
  getRecentPlayedSongs,
  getRhythmBestDifficultyBySong,
  getTopPlayedSongs30d,
  loadFavorites,
  loadPlayHistory,
  loadRecentSearches,
  recordMusicPlay,
  removeRecentSearch,
  saveFavorites,
  saveRecentSearch,
  songMatchesQuery,
  sortEasySongsByNoteCount,
  toggleFavorite,
  type EasySongEntry,
  type PlayHistory,
  type RecommendedSong,
  type RhythmDifficultyId,
} from "@/lib/musicDiscovery";
import { groupSongsByMood } from "@/lib/musicMood";
import { formatAlbumDuration, getMusicAlbum, getPopularMusicAlbums, type MusicAlbum } from "@/lib/albumLibrary";
import { loadMusicQueueSnapshot } from "@/lib/musicQueue";
import {
  EMPTY_MUSIC_FILTERS,
  hasMusicFilters,
  matchesMusicFilters,
  type MusicFilters,
  type MusicLengthFilter,
} from "@/lib/musicFilters";
const AlbumGrid = dynamic(() => import("@/components/AlbumGrid"), { ssr: false });
const MusicQueuePanel = dynamic(() => import("@/components/MusicQueuePanel"), { ssr: false });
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
const MusicMixes = dynamic(() => import("@/components/MusicMixes"), { ssr: false });
import MusicHero from "@/components/MusicHero";
import { EqualizerBars, ListenStreakStrip, MusicEmptyState, pickMusicQuip } from "@/components/MusicCraft";
import type { NowPlayingMode } from "@/components/MusicNowPlaying";
const MusicNowPlaying = dynamic(() => import("@/components/MusicNowPlaying"), { ssr: false });
const MvShelf = dynamic(() => import("@/components/MvShelf"), { ssr: false });
import DeferredMount from "@/components/DeferredMount";
// Amazon Music ダウンロード＋ダウンロード済み曲の再生 (2026-12-16)。
// ページ本体を重くしないよう遅延読み込みする。
const AmazonMusicDownloader = dynamic(() => import("@/components/AmazonMusicDownloader"), {
  ssr: false,
});
const DownloadedTracks = dynamic(() => import("@/components/DownloadedTracks"), {
  ssr: false,
});
const MusicWrapped = dynamic(() => import("@/components/MusicWrapped"), { ssr: false });
const MusicLyricsSearch = dynamic(() => import("@/components/MusicLyricsSearch"), { ssr: false });
const MusicPlaybackSettings = dynamic(() => import("@/components/MusicPlaybackSettings"), { ssr: false });
const MusicNowPlaying = dynamic(() => import("@/components/MusicNowPlaying"), {
  ssr: false,
});

function formatDuration(sec?: number): string {
  if (sec === undefined || sec === null) return "";
  return `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;
}

/** 横スクロールシェルフの行＋デスクトップ用スクロールボタン (D-U7)。
 * カードの中身は呼び出し側が渡す。モバイルはスワイプ、デスクトップは
 * 矢印でも送れる。矢印はホバー／フォーカス時だけ出し、普段は棚を隠さない。 */
function ShelfRow({ label, children }: { label: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const scrollBy = (dir: 1 | -1) => {
    const el = ref.current;
    if (!el) return;
    el.scrollBy({ left: dir * Math.max(200, el.clientWidth * 0.8), behavior: "smooth" });
  };
  return (
    <div className="relative group/shelf">
      <div ref={ref} className="flex gap-2 overflow-x-auto pb-1 scroll-smooth">
        {children}
      </div>
      <button
        type="button"
        onClick={() => scrollBy(-1)}
        aria-label={`${label}を左へスクロール`}
        title="左へスクロール"
        className="hidden md:flex absolute left-0 top-1/2 -translate-y-1/2 z-10 w-8 h-8 rounded-full bg-secondary border border-app shadow items-center justify-center opacity-0 group-hover/shelf:opacity-100 focus-visible:opacity-100 transition-opacity"
      >
        <ChevronLeft size={18} />
      </button>
      <button
        type="button"
        onClick={() => scrollBy(1)}
        aria-label={`${label}を右へスクロール`}
        title="右へスクロール"
        className="hidden md:flex absolute right-0 top-1/2 -translate-y-1/2 z-10 w-8 h-8 rounded-full bg-secondary border border-app shadow items-center justify-center opacity-0 group-hover/shelf:opacity-100 focus-visible:opacity-100 transition-opacity"
      >
        <ChevronRight size={18} />
      </button>
    </div>
  );
}

// IllitPlayerState は getIllitPlayerState() が呼ぶたびに新しいオブジェクト
// (queue はコピー) を返すため、そのまま setPlayer すると 500ms ごとに
// 常に再レンダーする。内容が同じなら前の state を返して再レンダーを止める
// (停止中・一時停止中は進捗も変わらないため、/music を開きっぱなしの
// 常駐コストが消える。再生中は progress/times が変わるため従来通り更新される)。
function samePlayerState(a: IllitPlayerState, b: IllitPlayerState): boolean {
  return (
    a.playing === b.playing &&
    a.songId === b.songId &&
    a.mode === b.mode &&
    a.queueIndex === b.queueIndex &&
    a.shuffle === b.shuffle &&
    a.repeat === b.repeat &&
    a.volume === b.volume &&
    a.loopCount === b.loopCount &&
    a.loopsPerSong === b.loopsPerSong &&
    a.audioBlocked === b.audioBlocked &&
    a.quality === b.quality &&
    a.queue.length === b.queue.length &&
    a.queue.every((id, i) => id === b.queue[i])
  );
}

export default function MusicPage() {
  const [player, setPlayer] = useState<IllitPlayerState>(() => getIllitPlayerState());
  const [progress, setProgress] = useState(0);
  const [times, setTimes] = useState({ positionSec: 0, durationSec: 0 });
  const [volume, setVolume] = useState(1);
  const [sort, setSort] = useState<"default" | "title" | "artist" | "plays" | "new" | "long" | "short">("default");
  const [filters, setFilters] = useState<MusicFilters>(EMPTY_MUSIC_FILTERS);
  // 検索・絞り込み結果の見せ方 (ジャケット / リスト)。
  const [flatView, setFlatView] = useState<"grid" | "list">("grid");
  // スマホの再生バーで、よく使わないボタンを開いているか。
  const [dockMore, setDockMore] = useState(false);
  const [queuedSongId, setQueuedSongId] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [playlists, setPlaylists] = useState<IllitPlaylist[]>([]);
  const [selected, setSelected] = useState<string>("all");
  const [artist, setArtist] = useState<MusicArtistId | "all">("all");
  const [query, setQuery] = useState("");
  const [favorites, setFavorites] = useState<string[]>([]);
  const [favView, setFavView] = useState(false);
  const [artistSort, setArtistSort] = useState<"popular" | "name" | "new">("popular");
  // アーティストグリッドの「すべて表示」開閉 (既定は 8 件だけ見せ、曲一覧を押し下げない)。
  const [artistGridOpen, setArtistGridOpen] = useState(false);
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
  const [newName, setNewName] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  // プレイリスト操作のフィードバック (追加・重複・キュー保存。数秒で消える)。
  const [playlistNotice, setPlaylistNotice] = useState<{ text: string; at: number } | null>(null);
  // 再生キューをプレイリストに保存するフォームの開閉と名前入力。
  const [queueSaveOpen, setQueueSaveOpen] = useState(false);
  const [queueSaveName, setQueueSaveName] = useState("");
  // 停止中のキューのスナップショット (再生していないときの保存元)。
  const [queueSnapshotIds, setQueueSnapshotIds] = useState<string[]>([]);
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
  // 気分で選ぶシェルフ (BPM・キーだけから分ける。ALL_MUSIC_SONGS は静的なので初回だけ計算)。
  const moodGroups = useMemo(() => groupSongsByMood(playableMusicSongs()), []);
  // 最近 30 日でよく聴いた曲シェルフ (履歴が空なら出さない)。
  const [top30d, setTop30d] = useState<{ song: MusicSong; count: number }[]>([]);
  // 最近の検索 (検索 input の下のチップ用)。
  const [recentSearches, setRecentSearches] = useState<string[]>([]);
  // EASY の曲シェルフ (開いたときだけ rhythmCharts を動的 import して読む)。
  const [easyOpen, setEasyOpen] = useState(false);
  const [easyLoading, setEasyLoading] = useState(false);
  const [easyQuip, setEasyQuip] = useState("");
  const [easySongs, setEasySongs] = useState<EasySongEntry[] | null>(null);
  // 共有リンクのコピー済み表示用 (曲 id。2 秒で消す)。
  const [copiedSongId, setCopiedSongId] = useState<string | null>(null);
  useEffect(() => {
    setPlaylists(loadIllitPlaylists());
    setFavorites(loadFavorites());
    setVolume(getIllitBgmVolume());
    setLyricsFloatOpen(loadLyricsFloatOpen());
    setAutoplayEnabled(loadMusicAutoplayEnabled());
    setRadioStation(loadRadioStation());
    setRecentSearches(loadRecentSearches());
    setTop30d(getTopPlayedSongs30d(10));
    const onPlayer = () => setPlayer(getIllitPlayerState());
    window.addEventListener(ILLIT_PLAYER_EVENT, onPlayer);
    const timer = setInterval(() => {
      setProgress(getIllitPlayerProgress());
      // getIllitPlayerTimes() も呼ぶたびに新しいオブジェクトを返すため、
      // 値が変わっていないときは前の state を返して再レンダーを止める
      // (停止中は {0,0} のままなので、500ms ごとの再レンダーが消える)。
      setTimes((prev) => {
        const t = getIllitPlayerTimes();
        return prev.positionSec === t.positionSec && prev.durationSec === t.durationSec ? prev : t;
      });
      // 再生が止まった (キュー終了など) ときも状態を追従する。
      const st = getIllitPlayerState();
      setPlayer((prev) => (samePlayerState(prev, st) ? prev : st));
      // 2026-11-29 日次 #13: ミニプレイヤー側で音量を変えたときも
      // スライダー表示を追従させる (ミニプレイヤーの追従 effect と同じ方式)。
      // 値が変わっていないときは前の state を返して再レンダーを止める。
      const v = getIllitBgmVolume();
      setVolume((prev) => (Math.abs(prev - v) < 0.001 ? prev : v));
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
    }, 1000);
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

  // プレイリスト一覧のカバー (先頭 4 曲) と合計時間。library 側のカードと揃える。
  const playlistMeta = useMemo(() => {
    const meta = new Map<string, { count: number; totalSec: number; coverSongs: MusicSong[] }>();
    for (const pl of playlists) {
      const songs = pl.songIds
        .map((id) => getMusicSong(id))
        .filter((song): song is MusicSong => !!song);
      meta.set(pl.id, {
        count: songs.length,
        totalSec: songs.reduce((sum, song) => sum + (song.durationSec ?? 0), 0),
        coverSongs: songs.slice(0, 4),
      });
    }
    return meta;
  }, [playlists]);

  // キュー保存の対象曲数。再生中はライブのキュー、停止中はスナップショット。
  const queueSaveCount =
    player.mode === "queue" && player.queue.length > 0
      ? player.queue.length
      : queueSnapshotIds.length;

  useEffect(() => {
    try {
      if (localStorage.getItem("xcord:music:view") === "list") setFlatView("list");
    } catch {
      /* 読めなくても既定の表示 */
    }
    // 「/」キーで検索欄へ移動する。
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      e.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const filtersActive = hasMusicFilters(filters);
  // 検索か条件で絞り込んでいる間は、おすすめ棚を隠して結果をすぐ見せる。
  const narrowing = query.trim() !== "" || filtersActive;
  const songYears = useMemo(
    () => [...new Set(ALL_MUSIC_SONGS.map((s) => s.year))].filter((y) => y > 0).sort((a, b) => b - a),
    [],
  );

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
    const matched = !q ? base : base.filter((s) => songMatchesQuery(s, q));
    // 条件の絞り込みはプレイリスト表示には掛けない (並べ替え操作がずれるため)。
    const filtered =
      selectedPlaylist || !hasMusicFilters(filters)
        ? matched
        : matched.filter((s) =>
            matchesMusicFilters(s, filters, {
              hasMv,
              rhythmIds,
              playCount: (id) => playHistory[id]?.count ?? 0,
            }),
          );
    // プレイリスト表示中はユーザーの並びを守り、全曲一覧のときだけ並び替える。
    if (selectedPlaylist || sort === "default") return filtered;
    const sorted = [...filtered];
    if (sort === "title") sorted.sort((a, b) => a.title.localeCompare(b.title, "ja"));
    else if (sort === "new") sorted.sort((a, b) => b.year - a.year);
    else if (sort === "long") sorted.sort((a, b) => (b.durationSec ?? 0) - (a.durationSec ?? 0));
    else if (sort === "short") sorted.sort((a, b) => (a.durationSec ?? Infinity) - (b.durationSec ?? Infinity));
    else if (sort === "artist") sorted.sort((a, b) => getMusicArtist(a.artist).name.localeCompare(getMusicArtist(b.artist).name, "ja") || a.title.localeCompare(b.title, "ja"));
    else if (sort === "plays") sorted.sort((a, b) => (playHistory[b.id]?.count ?? 0) - (playHistory[a.id]?.count ?? 0));
    return sorted;
  }, [query, selectedPlaylist, artist, sort, favView, favorites, filters, rhythmIds, playHistory]);

  // 「すべて再生」「シャッフル再生」ボタンの disabled 判定用。
  // レンダーごとに filter を走らせない (200 曲超の一覧を 2 回走査していた)。
  const playableVisibleCount = useMemo(() => visibleSongs.filter(isMusicSongPlayable).length, [visibleSongs]);

  useEffect(() => {
    if (!bgmSetAt) return;
    const t = setTimeout(() => setBgmSetAt(0), 2000);
    return () => clearTimeout(t);
  }, [bgmSetAt]);

  useEffect(() => {
    if (!playlistNotice) return;
    const t = setTimeout(() => setPlaylistNotice(null), 3000);
    return () => clearTimeout(t);
  }, [playlistNotice]);

  // 停止でスナップショットが書かれるため、プレイヤー状態の変化で読み直す。
  useEffect(() => {
    setQueueSnapshotIds(loadMusicQueueSnapshot()?.orderIds ?? []);
  }, [player]);

  // 人気の曲・アルバム・最近 30 日でよく聴いた曲 (履歴が変わったときに読む)。
  useEffect(() => {
    setPopularSongs(getPopularSongs(15));
    setPopularAlbums(getPopularMusicAlbums(10));
    setTop30d(getTopPlayedSongs30d(10));
  }, [historyVersion]);

  // 共有リンク (?song=<id>) で開かれたら、その曲を頭から再生する。
  // useSearchParams は使わない (Suspense 境界なしで読めるよう window から直接読む)。
  const deepLinkHandledRef = useRef(false);
  useEffect(() => {
    if (deepLinkHandledRef.current) return;
    deepLinkHandledRef.current = true;
    try {
      const songId = new URLSearchParams(window.location.search).get("song");
      if (!songId) return;
      const song = getMusicSong(songId);
      if (!song || !isMusicSongPlayable(song)) return;
      lastQueueRef.current = { ids: [song.id], index: 0 };
      playIllitQueue([song.id], 0, { fromStart: true });
    } catch {
      /* 読めなくてもページは開く */
    }
  }, []);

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
    if (favView || narrowing || sort !== "default" || selectedPlaylist) return null;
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
  }, [visibleSongs, favView, narrowing, sort, selectedPlaylist]);

  const toggleFav = (songId: string) => {
    setFavorites((prev) => {
      const next = toggleFavorite(prev, songId);
      saveFavorites(next);
      return next;
    });
  };

  const currentSong = player.songId ? getMusicSong(player.songId) ?? null : null;
  const nextSong = nextSongId ? getMusicSong(nextSongId) ?? null : null;
  // 再生バーに表示する曲。停止中 (songId が null) は最後に再生していた曲を
  // 出す (まだ何も選んでいないときだけプレースホルダー)。
  const lastSongId = useLastPlayedSongId(player.songId);
  const displaySong = currentSong ?? (lastSongId ? getMusicSong(lastSongId) ?? null : null);
  const displaySubtitle = displaySong
    ? `${getMusicArtist(displaySong.artist).name}・${displaySong.album}・${player.mode === "queue" ? "キュー再生中" : "BGM (1曲ループ)"}${displaySong.audioFile ? `・${player.quality}` : ""}${!player.songId ? "・停止中" : !player.playing ? "・一時停止中" : ""}`
    : "";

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

  /** 歌詞検索から該当箇所へ飛ぶ。曲を頭から再生し、少し待ってシークする。 */
  const playSongAt = (songId: string, timeMs: number) => {
    const song = getMusicSong(songId);
    if (!song) return;
    playSongs(ALL_MUSIC_SONGS, songId);
    if (timeMs > 0 && song.durationSec && song.durationSec > 0) {
      const ratio = Math.min(0.99, timeMs / 1000 / song.durationSec);
      window.setTimeout(() => seekIllitBgmToRatio(ratio), 600);
    }
  };

  /** 今の曲の次に再生する (キューに差し込む)。 */
  const queueNext = (songId: string) => {
    if (!playIllitNext(songId)) return;
    setNextSongId(getIllitNextSongId());
    setQueuedSongId(songId);
    window.setTimeout(() => setQueuedSongId((prev) => (prev === songId ? null : prev)), 2000);
  };

  /** 今の一覧から1曲おまかせで選び、そのまま一覧を続けて再生する。 */
  const playRandomPick = () => {
    const playable = visibleSongs.filter(isMusicSongPlayable);
    const others = playable.filter((s) => s.id !== player.songId);
    const pool = others.length > 0 ? others : playable;
    if (pool.length === 0) return;
    playSongs(playable, pool[Math.floor(Math.random() * pool.length)].id);
  };

  const changeFlatView = (view: "grid" | "list") => {
    setFlatView(view);
    try {
      localStorage.setItem("xcord:music:view", view);
    } catch {
      /* 保存できなくても切り替えはする */
    }
  };

  /** 検索を実行した (Enter) ときに最近の検索へ保存する。 */
  const commitSearch = (term: string) => {
    if (!term.trim()) return;
    setRecentSearches(saveRecentSearch(term));
  };

  /** 曲の共有リンク (/music?song=<id>) をクリップボードにコピーする。 */
  const copySongLink = async (song: MusicSong) => {
    const url = `${window.location.origin}/music?song=${encodeURIComponent(song.id)}`;
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      // クリップボードが使えない環境では何もしない (ページは開いたまま)。
      return;
    }
    setCopiedSongId(song.id);
    window.setTimeout(() => {
      setCopiedSongId((prev) => (prev === song.id ? null : prev));
    }, 2000);
  };

  /** EASY の曲一覧を読み込む (開いたときだけ rhythmCharts を動的 import)。
   * EASY 譜面のノーツ数が少ない順に上位 20 曲。譜面がない曲は出さない。 */
  const loadEasySongs = () => {
    setEasyOpen(true);
    setEasyQuip(pickMusicQuip());
    if (easySongs !== null || easyLoading) return;
    setEasyLoading(true);
    let cancelled = false;
    void import("@/lib/rhythmCharts")
      .then(({ RHYTHM_SONGS, rhythmSongById, generateChart }) => {
        if (cancelled) return;
        const entries: EasySongEntry[] = [];
        for (const r of RHYTHM_SONGS) {
          try {
            const rhythmSong = rhythmSongById(r.id);
            if (!rhythmSong) continue;
            const song = getMusicSong(r.id);
            if (!song || !isMusicSongPlayable(song)) continue;
            const chart = generateChart(rhythmSong, "easy");
            entries.push({ song, noteCount: chart.notes.length });
          } catch {
            /* 1 曲の譜面生成に失敗しても他は出す */
          }
        }
        if (!cancelled) setEasySongs(sortEasySongsByNoteCount(entries, 20));
      })
      .catch(() => {
        /* 読めなくてもシェルフは閉じたまま */
      })
      .finally(() => {
        if (!cancelled) setEasyLoading(false);
      });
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
    const result = addSongToIllitPlaylistResult(playlists, playlistId, songId);
    const playlistName = playlists.find((pl) => pl.id === playlistId)?.name ?? "";
    const songTitle = getMusicSong(songId)?.title ?? "";
    if (result.added) {
      persistPlaylists(result.list);
      setPlaylistNotice({ text: `「${songTitle}」を「${playlistName}」に追加しました`, at: Date.now() });
    } else if (result.duplicate) {
      setPlaylistNotice({ text: `「${songTitle}」はすでに「${playlistName}」に入っています`, at: Date.now() });
    }
  };

  // キュー保存フォームを開く。名前は自動生成名を入れておき、そのまま保存もできる。
  const openQueueSave = () => {
    setQueueSaveName(defaultQueuePlaylistName(playlists.map((pl) => pl.name)));
    setQueueSaveOpen(true);
  };

  const saveQueueAsPlaylist = () => {
    const order = getIllitPlaybackOrder();
    const sourceIds =
      order.mode === "queue" && order.ids.length > 0 ? order.ids : queueSnapshotIds;
    if (sourceIds.length === 0) return;
    const playlist = createIllitPlaylistFromQueue(
      sourceIds,
      queueSaveName,
      playlists.map((pl) => pl.name),
    );
    const removedDuplicates = sourceIds.length - dedupeIllitSongIds(sourceIds).length;
    persistPlaylists([...playlists, playlist]);
    setQueueSaveOpen(false);
    setSelected(playlist.id);
    setFavView(false);
    setPlaylistNotice({
      text:
        `プレイリスト「${playlist.name}」を作成しました (${playlist.songIds.length} 曲)` +
        (removedDuplicates > 0 ? `。重複 ${removedDuplicates} 曲を除きました` : ""),
      at: Date.now(),
    });
  };

  /** 曲の1行 (アルバム表示とリスト表示で共用)。queue は押したときの再生キュー。 */
  const renderSongRow = (song: MusicSong, i: number, queue: MusicSong[]) => {
                            const isCurrent = player.songId === song.id && player.playing;
                            const playable = isMusicSongPlayable(song);
                            const fav = favorites.includes(song.id);
                            const playCount = playHistory[song.id]?.count ?? 0;
                            const bestDiff = rhythmBest[song.id];
                            return (
                              <div key={song.id} className={`flex items-center gap-2 px-2 py-2 rounded-lg ${isCurrent ? "bg-[var(--accent)]/10" : ""}`}>
                                {isCurrent ? (
                                  <span className="w-5 text-center shrink-0 text-[var(--accent)]"><Pause size={13} className="inline" /></span>
                                ) : (
                                  <span className="text-xs text-muted w-5 text-center shrink-0">{i + 1}</span>
                                )}
                                <button
                                  onClick={() => playSongs(queue, song.id)}
                                  disabled={!playable}
                                  className={`music-jacket w-10 h-10 rounded-lg shrink-0 relative overflow-hidden flex items-center justify-center text-white font-bold text-sm disabled:opacity-50${isCurrent ? " music-now-playing" : ""}`}
                                  style={jacketStyle(song.id)}
                                  title={playable ? "再生" : "原曲音源のダウンロード待ちです"}
                                >
                                  {song.cover && <CoverImage src={song.cover} alt={song.title} className="absolute inset-0 w-full h-full object-cover" />}
                                  {song.title[0]}
                                </button>
                                <button
                                  onClick={() => playSongs(queue, song.id)}
                                  disabled={!playable}
                                  className="flex-1 min-w-0 text-left disabled:opacity-50"
                                  title={playable ? "再生" : "原曲音源のダウンロード待ちです"}
                                >
                                  <div className={`text-sm truncate ${isCurrent ? "font-bold text-[var(--accent)]" : "font-medium"}`}>
                                    {song.title}
                                    {hasMv(song.id) && (
                                      <span className="ml-2 inline-flex items-center gap-0.5 align-middle text-[11px] font-bold bg-[var(--accent)]/15 text-[var(--accent)] px-1.5 py-0.5 rounded-full">
                                        <Clapperboard size={10} /> MV
                                      </span>
                                    )}
                                  </div>
                                  {!albumGroups && (
                                    <div className="text-xs text-muted truncate">{getMusicArtist(song.artist).name}・{song.album}</div>
                                  )}
                                  {(playCount > 0 || bestDiff) && (
                                    <div className="text-[11px] text-muted truncate">{playCount > 0 ? `${playCount} 回再生` : ""}{playCount > 0 && bestDiff ? "・" : ""}{bestDiff ? `リズム ${bestDiff.toUpperCase()}` : ""}</div>
                                  )}
                                </button>
                                <span className="text-xs text-muted tabular-nums shrink-0">{formatDuration(song.durationSec)}</span>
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
                                    <Clapperboard size={14} /> <span className="hidden sm:inline text-xs">MV</span>
                                  </button>
                                )}
                                <button
                                  onClick={() => setAsBgm(song)}
                                  className="btn !px-1.5 !py-1 shrink-0 hidden sm:inline-flex"
                                  title="この曲をサイト全体の BGM にする"
                                  aria-label="この曲をサイト全体の BGM にする"
                                >
                                  <Music2 size={14} />
                                </button>
                                <span className="hidden shrink-0 sm:inline-flex"><RadioSongButton songId={song.id} disabled={!playable} onStart={startRadioFromSong} /></span>
                                <button
                                  onClick={() => queueNext(song.id)}
                                  disabled={!playable}
                                  className="shrink-0 disabled:opacity-40"
                                  title={queuedSongId === song.id ? "次に再生します" : "次に再生"}
                                  aria-label="次に再生"
                                >
                                  {queuedSongId === song.id ? <Check size={16} className="text-emerald-500" /> : <ListPlus size={16} className="text-muted" />}
                                </button>
                                <button
                                  onClick={() => toggleFav(song.id)}
                                  className="shrink-0"
                                  title={fav ? "お気に入りから外す" : "お気に入りに追加"}
                                  aria-label={fav ? "お気に入りから外す" : "お気に入りに追加"}
                                >
                                  <Heart size={15} className={fav ? "fill-pink-500 text-pink-500" : "text-muted"} />
                                </button>
                                <button
                                  onClick={() => void copySongLink(song)}
                                  className="shrink-0 hidden sm:block"
                                  title={copiedSongId === song.id ? "コピーしました" : "曲のリンクをコピー"}
                                  aria-label="曲のリンクをコピー"
                                >
                                  {copiedSongId === song.id ? <Check size={15} className="text-emerald-500" /> : <Copy size={15} className="text-muted" />}
                                </button>
                                <select
                                  value=""
                                  onChange={(e) => { addToPlaylist(song.id, e.target.value); e.target.value = ""; }}
                                  className="input !w-auto !py-1 text-xs shrink-0 hidden sm:block"
                                  aria-label="プレイリストに追加"
                                >
                                  <option value="">＋追加</option>
                                  {playlists.map((pl) => (
                                    <option key={pl.id} value={pl.id}>{pl.name}</option>
                                  ))}
                                </select>
                              </div>
                            );
  };

  const repeatLabel =
    player.repeat === "all" ? "すべて繰り返し" : player.repeat === "one" ? "1曲繰り返し" : "繰り返しなし";

  return (
    <div className="music-main-page flex-1 overflow-y-auto">
      <MusicKeyboardSeek />
      <div className="max-w-6xl mx-auto px-4 py-5 pb-8">
        <div className="sticky top-0 z-20 -mx-4 px-4 pt-2 pb-3 mb-4 bg-[var(--bg-primary)]/95 backdrop-blur">
          <div className="flex flex-wrap items-center gap-3">
          <div className="w-11 h-11 rounded-xl flex items-center justify-center text-white shrink-0" style={{ background: "var(--accent-btn)" }}>
            <Music2 size={24} />
          </div>
          <div className="min-w-0">
            <h1 className="text-xl font-bold leading-tight">ミュージック</h1>
            <p className="text-xs text-muted">
              全 {ALL_MUSIC_SONGS.length} 曲
            </p>
          </div>
            <div className="relative w-full sm:w-auto sm:ml-auto">
              <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
              <input
                ref={searchRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") commitSearch(query); }}
                placeholder="曲・アルバム・アーティストで検索 ( / )"
                aria-label="曲・アルバム・アーティストで検索"
                className="input !pl-9 !pr-8 w-full sm:w-64 lg:w-80"
              />
              {query && (
                <button
                  onClick={() => setQuery("")}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-muted hover:text-[var(--text)]"
                  aria-label="検索をクリア"
                  title="検索をクリア"
                >
                  <X size={16} />
                </button>
              )}
            </div>
          </div>

        {/* 最近の検索 (最大 8 件。タップで検索、×で 1 件削除)。検索中は出さない。 */}
        {recentSearches.length > 0 && !narrowing && (
          <div className="flex flex-wrap items-center gap-1.5 mt-3">
            <span className="text-xs text-muted">最近の検索:</span>
            {recentSearches.map((term) => (
              <span key={term} className="inline-flex items-center gap-1 bg-tertiary rounded-full pl-2.5 py-1 text-xs">
                <button
                  onClick={() => { setQuery(term); commitSearch(term); }}
                  className="font-bold"
                  title={`「${term}」で検索`}
                >
                  {term}
                </button>
                <button
                  onClick={() => setRecentSearches(removeRecentSearch(term))}
                  className="text-muted hover:text-[var(--text)] pr-1.5"
                  title={`「${term}」を削除`}
                  aria-label={`「${term}」を最近の検索から削除`}
                >
                  <X size={12} />
                </button>
              </span>
            ))}
          </div>
        )}
        </div>

        {/* 条件で曲を選ぶ。押すとすぐ下の一覧が絞り込まれる。 */}
        {!selectedPlaylist && (
          <div className="flex flex-wrap items-center gap-2 mb-4" role="group" aria-label="曲の絞り込み">
            {!favView && (
              <select
                value={artist}
                onChange={(e) => setArtist(e.target.value as MusicArtistId | "all")}
                className="input !w-auto !py-1 text-xs"
                aria-label="アーティスト"
              >
                <option value="all">歌手: すべて</option>
                {MUSIC_ARTISTS.map((a) => (
                  <option key={a.id} value={a.id}>{a.name}</option>
                ))}
              </select>
            )}
            <select
              value={filters.length}
              onChange={(e) => setFilters((f) => ({ ...f, length: e.target.value as MusicLengthFilter }))}
              className="input !w-auto !py-1 text-xs"
              aria-label="曲の長さ"
            >
              <option value="all">長さ: すべて</option>
              <option value="short">3分未満</option>
              <option value="mid">3〜4分</option>
              <option value="long">4分より長い</option>
            </select>
            <select
              value={filters.year}
              onChange={(e) => setFilters((f) => ({ ...f, year: Number(e.target.value) }))}
              className="input !w-auto !py-1 text-xs"
              aria-label="発売年"
            >
              <option value={0}>年: すべて</option>
              {songYears.map((y) => (
                <option key={y} value={y}>{y}年</option>
              ))}
            </select>
            {([
              ["mv", "MVあり"],
              ["rhythm", "リズムゲーム対応"],
              ["unplayed", "まだ聴いていない"],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilters((f) => ({ ...f, [key]: !f[key] }))}
                aria-pressed={filters[key]}
                className={`rounded-full px-3 py-1.5 text-xs font-bold ${filters[key] ? "btn-accent" : "border border-app hover:bg-tertiary"}`}
              >
                {label}
              </button>
            ))}
            {filtersActive && (
              <button type="button" onClick={() => setFilters(EMPTY_MUSIC_FILTERS)} className="text-xs font-bold underline text-muted">
                条件をリセット
              </button>
            )}
          </div>
        )}

        {/* 聴取記録ストリップ (連続日数 🔥・累計・曲数。既存の再生履歴から計算) */}
        {!favView && !selectedPlaylist && !narrowing && (
          <MusicHero
            songs={ALL_MUSIC_SONGS}
            onPlay={(song) => playSongs(ALL_MUSIC_SONGS, song.id)}
            onShuffle={() => playSongs(ALL_MUSIC_SONGS, undefined, true)}
          />
        )}

        <ListenStreakStrip history={playHistory} />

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
            <Link
              href="/music/library"
              className="w-full text-left px-3 py-2 rounded-lg text-sm mb-1 hover:bg-tertiary block"
            >
              <Library size={14} className="inline mr-1 text-accent" /> ライブラリ
            </Link>
            {playlists.map((pl) => {
              const meta = playlistMeta.get(pl.id);
              const coverSongs = meta?.coverSongs ?? [];
              return (
                <button
                  key={pl.id}
                  onClick={() => { setSelected(pl.id); setFavView(false); }}
                  className={`w-full text-left px-2 py-2 rounded-lg text-sm mb-1 flex items-center gap-2 ${selected === pl.id ? "bg-[var(--accent)]/15 font-bold" : "hover:bg-tertiary"}`}
                  title={pl.name}
                >
                  <span className="grid grid-cols-2 gap-px w-10 h-10 shrink-0 rounded-md overflow-hidden bg-tertiary">
                    {coverSongs.length > 0 ? (
                      <>
                        {coverSongs.map((song) => (
                          <span
                            key={song.id}
                            className="relative flex items-center justify-center overflow-hidden"
                            style={jacketStyle(song.id)}
                          >
                            {song.cover ? (
                              <CoverImage src={song.cover} alt="" className="absolute inset-0 w-full h-full object-cover" />
                            ) : (
                              <span className="text-[10px] font-bold text-white/90">{song.title[0]}</span>
                            )}
                          </span>
                        ))}
                        {coverSongs.length < 4 &&
                          Array.from({ length: 4 - coverSongs.length }).map((_, i) => (
                            <span key={`empty-${i}`} className="flex items-center justify-center bg-tertiary">
                              <Music2 size={10} className="text-muted" />
                            </span>
                          ))}
                      </>
                    ) : (
                      <span className="col-span-2 row-span-2 flex items-center justify-center text-muted">
                        <ListMusic size={18} />
                      </span>
                    )}
                  </span>
                  <span className="flex-1 min-w-0">
                    <span className="block truncate">{pl.name}</span>
                    <span className="block text-[11px] font-normal text-muted truncate">
                      {meta?.count ?? pl.songIds.length} 曲
                      {meta && meta.totalSec > 0 ? `・${formatAlbumDuration(meta.totalSec)}` : ""}
                    </span>
                  </span>
                </button>
              );
            })}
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
            <div className="border-t border-[var(--border)] mt-3 pt-3">
              {queueSaveOpen ? (
                <div className="flex gap-2">
                  <input
                    value={queueSaveName}
                    onChange={(e) => setQueueSaveName(e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Enter") saveQueueAsPlaylist(); }}
                    placeholder="プレイリスト名"
                    aria-label="キューから作るプレイリスト名"
                    className="input flex-1 min-w-0"
                    autoFocus
                  />
                  <button onClick={saveQueueAsPlaylist} className="btn shrink-0" title="キューをプレイリストとして保存">
                    保存
                  </button>
                  <button onClick={() => setQueueSaveOpen(false)} className="btn shrink-0" title="やめる" aria-label="やめる">
                    <X size={16} />
                  </button>
                </div>
              ) : (
                <button
                  onClick={openQueueSave}
                  disabled={queueSaveCount === 0}
                  className="btn w-full disabled:opacity-40"
                  title={queueSaveCount > 0 ? "今の再生キューをプレイリストとして保存" : "キューが空です"}
                >
                  <ListPlus size={16} /> キューを保存{queueSaveCount > 0 ? ` (${queueSaveCount} 曲)` : ""}
                </button>
              )}
            </div>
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
                      <span className="text-xs text-muted">
                        {playlistMeta.get(selectedPlaylist.id)?.count ?? selectedPlaylist.songIds.length} 曲
                        {(playlistMeta.get(selectedPlaylist.id)?.totalSec ?? 0) > 0
                          ? `・${formatAlbumDuration(playlistMeta.get(selectedPlaylist.id)?.totalSec ?? 0)}`
                          : ""}
                      </span>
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
                    disabled={playableVisibleCount === 0}
                    className="btn"
                  >
                    <Play size={16} /> すべて再生
                  </button>
                  <button
                    onClick={() => playSongs(visibleSongs, undefined, true)}
                    disabled={playableVisibleCount === 0}
                    className="btn"
                  >
                    <Shuffle size={16} /> シャッフル再生
                  </button>
                </div>
                {selectedPlaylist.songIds.length === 0 && (
                  <MusicEmptyState variant="playlist" />
                )}
                <div className="mt-3 divide-y divide-[var(--border)]">
                  {visibleSongs.map((song) => {
                    const idx = selectedPlaylist.songIds.indexOf(song.id);
                    const isCurrent = player.songId === song.id && player.playing;
                    return (
                    <div key={song.id} className={`flex items-center gap-2 py-2 rounded-lg ${isCurrent ? "bg-[var(--accent)]/10" : ""}`}>
                      {isCurrent ? (
                        <span className="w-6 text-center shrink-0 text-[var(--accent)]"><Pause size={13} className="inline" /></span>
                      ) : (
                        <span className="text-xs text-muted w-6 text-center shrink-0">{idx + 1}</span>
                      )}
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
                        <div className={`text-sm truncate ${isCurrent ? "font-bold text-[var(--accent)]" : "font-medium"}`}>
                          {song.title}
                          {hasMv(song.id) && (
                            <span className="ml-2 inline-flex items-center gap-0.5 align-middle text-[11px] font-bold bg-[var(--accent)]/15 text-[var(--accent)] px-1.5 py-0.5 rounded-full">
                              <Clapperboard size={10} /> MV
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-muted truncate">{getMusicArtist(song.artist).name}・{song.album}</div>
                      </button>
                      <span className="text-xs text-muted tabular-nums shrink-0">{formatDuration(song.durationSec)}</span>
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
                        <span className="hidden shrink-0 sm:inline-flex"><RadioSongButton songId={song.id} onStart={startRadioFromSong} /></span>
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
                    {/* 最近再生した曲 (lastPlayedAt 順 10 件。データは既にある履歴から) */}
                    {recentPlayed.length > 0 && !narrowing && (
                      <div className="card p-3 mb-4">
                        <div className="flex flex-wrap items-center gap-2 mb-2">
                          <Music2 size={16} className="text-sky-500" />
                          <h2 className="text-lg font-bold">最近再生した曲</h2>
                          <button onClick={() => playSongs(recentPlayed)} className="btn music-btn-pop !px-2 !py-1 ml-auto">
                            <Play size={14} /> すべて再生
                          </button>
                        </div>
                        <ShelfRow label="最近再生した曲">
                          {recentPlayed.map((song) => {
                            const isCurrent = player.songId === song.id && player.playing;
                            const fav = favorites.includes(song.id);
                            const count = playHistory[song.id]?.count ?? 0;
                            return (
                              <div key={song.id} className={`w-36 shrink-0 card p-2 ${isCurrent ? "ring-2 ring-[var(--accent)]" : ""}`}>
                                <button
                                  onClick={() => playSongs(recentPlayed, song.id)}
                                  className="song-art relative w-full aspect-square rounded-lg overflow-hidden flex items-center justify-center"
                                  style={jacketStyle(song.id)}
                                  title="再生"
                                >
                                  {song.cover && <CoverImage src={song.cover} alt={song.title} className="absolute inset-0 w-full h-full object-cover" />}
                                  <span className="text-4xl font-bold text-white/90">{song.title[0]}</span>
                                  <span className="song-art-badge absolute bottom-2 right-2 w-8 h-8 rounded-full bg-black/60 text-white flex items-center justify-center">
                                    {isCurrent ? <Pause size={14} /> : <Play size={14} className="ml-0.5" />}
                                  </span>
                                </button>
                                <div className="font-bold text-xs mt-1.5 truncate" title={song.title}>{song.title}</div>
                                <div className="text-xs text-muted truncate">{getMusicArtist(song.artist).name}</div>
                                <div className="flex items-center gap-1 mt-1">
                                  <span className="text-xs text-muted truncate flex-1">{count > 0 ? `${count} 回再生` : ""}</span>
                                  <button onClick={() => toggleFav(song.id)} className="shrink-0" title={fav ? "お気に入りから外す" : "お気に入りに追加"} aria-label={fav ? "お気に入りから外す" : "お気に入りに追加"}>
                                    <Heart size={14} className={fav ? "fill-pink-500 text-pink-500" : "text-muted"} />
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </ShelfRow>
                      </div>
                    )}
                    {/* 最近再生がまだ空のときの面白い表示 (検索中は出さない) */}
                    {recentPlayed.length === 0 && !narrowing && (
                      <div className="mb-4">
                        <MusicEmptyState variant="history" />
                      </div>
                    )}
                    {/* 現在のラジオステーション (おすすめシェルフの近く) */}
                    {radioStation && !narrowing && (
                      <MusicRadioStation station={radioStation} onStop={stopRadioStation} />
                    )}
                    {/* おすすめ (プレイ傾向・お気に入り・リズムゲームから。理由つき) */}
                    {recommendations.length > 0 && !narrowing && (
                      <div className="card p-3 mb-4">
                        <div className="flex flex-wrap items-center gap-2 mb-2">
                          <Sparkles size={16} className="text-pink-500" />
                          <h2 className="text-lg font-bold">あなたへのおすすめ</h2>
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
                        <ShelfRow label="あなたへのおすすめ">
                          {recommendations.map(({ song, reason }) => {
                            const isCurrent = player.songId === song.id && player.playing;
                            const fav = favorites.includes(song.id);
                            return (
                              <div key={song.id} className={`w-36 shrink-0 card p-2 ${isCurrent ? "ring-2 ring-[var(--accent)]" : ""}`}>
                                <button
                                  onClick={() => playSongs(recommendations.map((r) => r.song), song.id)}
                                  className="song-art relative w-full aspect-square rounded-lg overflow-hidden flex items-center justify-center"
                                  style={jacketStyle(song.id)}
                                  title="再生"
                                >
                                  {song.cover && <CoverImage src={song.cover} alt={song.title} className="absolute inset-0 w-full h-full object-cover" />}
                                  <span className="text-4xl font-bold text-white/90">{song.title[0]}</span>
                                  <span className="song-art-badge absolute bottom-2 right-2 w-8 h-8 rounded-full bg-black/60 text-white flex items-center justify-center">
                                    {isCurrent ? <Pause size={14} /> : <Play size={14} className="ml-0.5" />}
                                  </span>
                                </button>
                                <div className="font-bold text-xs mt-1.5 truncate" title={song.title}>{song.title}</div>
                                <div className="text-xs text-muted truncate">{getMusicArtist(song.artist).name}</div>
                                <div className="flex items-center gap-1 mt-1">
                                  <span className="text-xs font-bold bg-[var(--accent)]/15 px-1.5 py-0.5 rounded-full truncate flex-1" title={reason}>{reason}</span>
                                  <button onClick={() => toggleFav(song.id)} className="shrink-0" title={fav ? "お気に入りから外す" : "お気に入りに追加"} aria-label={fav ? "お気に入りから外す" : "お気に入りに追加"}>
                                    <Heart size={14} className={fav ? "fill-pink-500 text-pink-500" : "text-muted"} />
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </ShelfRow>
                      </div>
                    )}
                  </>
                )}
                {/* ミックス (今週の発見・お気に入りミックス)。お気に入り・プレイリスト・検索中は出さない。 */}
                {!favView && !selectedPlaylist && !narrowing && (
                  <div className="card p-3 mb-4">
                    <DeferredMount minHeight={132}>
                      <MusicMixes />
                    </DeferredMount>
                  </div>
                )}
                {/* 人気の曲 (P1-5)。お気に入り・プレイリスト・検索中は出さない。 */}
                {!favView && !selectedPlaylist && !narrowing && popularSongs.length > 0 && (
                  <div className="card p-3 mb-4">
                    <div className="flex flex-wrap items-center gap-2 mb-2">
                      <Sparkles size={16} className="text-amber-500" />
                      <h2 className="text-lg font-bold">人気の曲</h2>
                      <button onClick={() => playSongs(popularSongs)} className="btn !px-2 !py-1 ml-auto">
                        <Play size={14} /> すべて再生
                      </button>
                    </div>
                    <ShelfRow label="人気の曲">
                      {popularSongs.map((song) => {
                        const isCurrent = player.songId === song.id && player.playing;
                        const fav = favorites.includes(song.id);
                        const count = playHistory[song.id]?.count ?? 0;
                        return (
                          <div key={song.id} className={`w-36 shrink-0 card p-2 ${isCurrent ? "ring-2 ring-[var(--accent)]" : ""}`}>
                            <button
                              onClick={() => playSongs(popularSongs, song.id)}
                              className="song-art relative w-full aspect-square rounded-lg overflow-hidden flex items-center justify-center"
                              style={jacketStyle(song.id)}
                              title="再生"
                            >
                              {song.cover && <CoverImage src={song.cover} alt={song.title} className="absolute inset-0 w-full h-full object-cover" />}
                              <span className="text-4xl font-bold text-white/90">{song.title[0]}</span>
                              <span className="song-art-badge absolute bottom-2 right-2 w-8 h-8 rounded-full bg-black/60 text-white flex items-center justify-center">
                                {isCurrent ? <Pause size={14} /> : <Play size={14} className="ml-0.5" />}
                              </span>
                            </button>
                            <div className="font-bold text-xs mt-1.5 truncate" title={song.title}>{song.title}</div>
                            <div className="text-xs text-muted truncate">{getMusicArtist(song.artist).name}</div>
                            <div className="flex items-center gap-1 mt-1">
                              <span className="text-xs text-muted truncate flex-1">{count > 0 ? `${count} 回再生` : ""}</span>
                              <button onClick={() => toggleFav(song.id)} className="shrink-0" title={fav ? "お気に入りから外す" : "お気に入りに追加"} aria-label={fav ? "お気に入りから外す" : "お気に入りに追加"}>
                                <Heart size={14} className={fav ? "fill-pink-500 text-pink-500" : "text-muted"} />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </ShelfRow>
                  </div>
                )}
                {/* 気分で選ぶ (BPM・キーだけから分けたグループ。タップでその一覧をキュー再生)。
                    お気に入り・プレイリスト・検索中は出さない。 */}
                {!favView && !selectedPlaylist && !narrowing && moodGroups.length > 0 && (
                  <div className="card p-3 mb-4">
                    <div className="flex flex-wrap items-center gap-2 mb-2">
                      <Sparkles size={16} className="text-accent" />
                      <h2 className="text-base font-bold">気分で選ぶ</h2>
                    </div>
                    <ShelfRow label="気分で選ぶ">
                      {moodGroups.map((group) => (
                        <div key={group.id} className="w-56 shrink-0 card p-3">
                          <div className="text-sm font-bold">{group.title}</div>
                          <div className="text-xs text-muted mt-1">{group.description}</div>
                          <div className="flex items-center justify-between gap-2 mt-2">
                            <span className="text-xs text-muted">{group.songs.length} 曲</span>
                            <button
                              onClick={() => playSongs(group.songs)}
                              className="btn !px-2 !py-1 shrink-0"
                              title={`${group.title}の曲をすべて再生`}
                            >
                              <Play size={14} /> 再生
                            </button>
                          </div>
                        </div>
                      ))}
                    </ShelfRow>
                  </div>
                )}
                {/* 最近 30 日でよく聴いた曲 (再生回数上位 10 曲。履歴が空なら出さない)。
                    お気に入り・プレイリスト・検索中は出さない。 */}
                {!favView && !selectedPlaylist && !narrowing && top30d.length > 0 && (
                  <div className="card p-3 mb-4">
                    <div className="flex flex-wrap items-center gap-2 mb-2">
                      <Music2 size={16} className="text-emerald-500" />
                      <h2 className="text-base font-bold">最近30日でよく聴いた曲</h2>
                      <button onClick={() => playSongs(top30d.map((t) => t.song))} className="btn !px-2 !py-1 ml-auto">
                        <Play size={14} /> すべて再生
                      </button>
                    </div>
                    <ShelfRow label="最近30日でよく聴いた曲">
                      {top30d.map(({ song, count }) => {
                        const isCurrent = player.songId === song.id && player.playing;
                        const fav = favorites.includes(song.id);
                        return (
                          <div key={song.id} className={`w-36 shrink-0 card p-2 ${isCurrent ? "ring-2 ring-[var(--accent)]" : ""}`}>
                            <button
                              onClick={() => playSongs(top30d.map((t) => t.song), song.id)}
                              className="song-art relative w-full aspect-square rounded-lg overflow-hidden flex items-center justify-center"
                              style={jacketStyle(song.id)}
                              title="再生"
                            >
                              {song.cover && <CoverImage src={song.cover} alt={song.title} className="absolute inset-0 w-full h-full object-cover" />}
                              <span className="text-4xl font-bold text-white/90">{song.title[0]}</span>
                              <span className="song-art-badge absolute bottom-2 right-2 w-8 h-8 rounded-full bg-black/60 text-white flex items-center justify-center">
                                {isCurrent ? <Pause size={14} /> : <Play size={14} className="ml-0.5" />}
                              </span>
                            </button>
                            <div className="font-bold text-xs mt-1.5 truncate" title={song.title}>{song.title}</div>
                            <div className="text-xs text-muted truncate">{getMusicArtist(song.artist).name}</div>
                            <div className="flex items-center gap-1 mt-1">
                              <span className="text-xs text-muted truncate flex-1">最近30日で {count} 回</span>
                              <button onClick={() => toggleFav(song.id)} className="shrink-0" title={fav ? "お気に入りから外す" : "お気に入りに追加"} aria-label={fav ? "お気に入りから外す" : "お気に入りに追加"}>
                                <Heart size={14} className={fav ? "fill-pink-500 text-pink-500" : "text-muted"} />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </ShelfRow>
                  </div>
                )}
                {/* EASY の曲 (リズム譜面のノーツ数が少ない順に上位 20 曲。開いたときだけ読む)。
                    お気に入り・プレイリスト・検索中は出さない。 */}
                {!favView && !selectedPlaylist && !narrowing && (
                  <div className="card p-3 mb-4">
                    <div className="flex flex-wrap items-center gap-2 mb-2">
                      <Gamepad2 size={16} className="text-sky-500" />
                      <h2 className="text-base font-bold">EASYの曲</h2>
                      {!easyOpen ? (
                        <button onClick={loadEasySongs} className="btn !px-2 !py-1 ml-auto">
                          EASYの曲を見る
                        </button>
                      ) : (
                        <>
                          <button onClick={() => setEasyOpen(false)} className="btn !px-2 !py-1 ml-auto">
                            閉じる
                          </button>
                          {easySongs && easySongs.length > 0 && (
                            <button onClick={() => playSongs(easySongs.map((e) => e.song))} className="btn music-btn-pop !px-2 !py-1">
                              <Play size={14} /> すべて再生
                            </button>
                          )}
                        </>
                      )}
                    </div>
                    {easyOpen && (
                      <>
                        <p className="text-xs text-muted mb-2">EASY譜面のノーツが少ない順・上位20曲。</p>
                        {easyLoading && (
                          <p className="text-sm text-muted">
                            <span className="music-note-bob" aria-hidden="true">♪</span> {easyQuip || "読み込み中…"}
                          </p>
                        )}
                        {!easyLoading && easySongs !== null && easySongs.length === 0 && (
                          <MusicEmptyState variant="easy" />
                        )}
                        {!easyLoading && easySongs !== null && easySongs.length > 0 && (
                          <ShelfRow label="EASYの曲">
                            {easySongs.map(({ song, noteCount }, i) => {
                              const isCurrent = player.songId === song.id && player.playing;
                              return (
                                <div key={song.id} className={`w-40 shrink-0 card p-2 ${isCurrent ? "ring-2 ring-[var(--accent)]" : ""}`}>
                                  <button
                                    onClick={() => playSongs(easySongs.map((e) => e.song), song.id)}
                                    className="song-art relative w-full aspect-square rounded-lg overflow-hidden flex items-center justify-center"
                                    style={jacketStyle(song.id)}
                                    title="再生"
                                  >
                                    {song.cover && <CoverImage src={song.cover} alt={song.title} className="absolute inset-0 w-full h-full object-cover" />}
                                    <span className="text-4xl font-bold text-white/90">{song.title[0]}</span>
                                    <span className="absolute top-2 left-2 text-[11px] font-bold bg-black/60 text-white px-2 py-0.5 rounded-full">{i + 1}位</span>
                                    <span className="song-art-badge absolute bottom-2 right-2 w-8 h-8 rounded-full bg-black/60 text-white flex items-center justify-center">
                                      {isCurrent ? <Pause size={14} /> : <Play size={14} className="ml-0.5" />}
                                    </span>
                                  </button>
                                  <div className="font-bold text-xs mt-1.5 truncate" title={song.title}>{song.title}</div>
                                  <div className="text-xs text-muted truncate">{getMusicArtist(song.artist).name}</div>
                                  <div className="flex items-center gap-1 mt-1">
                                    <span className="text-xs text-muted truncate flex-1">EASY {noteCount} ノーツ・{formatDuration(song.durationSec)}</span>
                                    <Link href={`/games#rhythm/${song.id}`} className="shrink-0 flex items-center gap-0.5 bg-[var(--accent)]/15 text-[var(--accent)] font-bold text-[11px] px-1.5 py-0.5 rounded-full" title="この曲でリズムゲーム (EASY)" aria-label="この曲でリズムゲーム">
                                      <Gamepad2 size={12} />
                                    </Link>
                                  </div>
                                </div>
                              );
                            })}
                          </ShelfRow>
                        )}
                      </>
                    )}
                  </div>
                )}
                {!favView && !filtersActive && (
                  <>
                        {/* アーティスト (ブラウズ用の索引。最近・おすすめ・人気の下に置く) */}
                    <div className="flex flex-wrap items-center gap-2 mb-2">
                      <h2 className="text-base font-bold">アーティスト</h2>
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
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2 mb-2">
                      <button
                        onClick={() => setArtist("all")}
                        className={`flex items-center gap-2.5 rounded-lg px-2 py-2 text-left hover:bg-tertiary ${artist === "all" ? "ring-2 ring-[var(--accent)] bg-[var(--accent)]/10" : ""}`}
                        title="すべてのアーティスト"
                      >
                        <span className="w-12 h-12 rounded-full shrink-0 flex items-center justify-center text-white font-bold text-xl" style={{ background: "var(--accent-btn)" }}>
                          全
                        </span>
                        <span className="min-w-0">
                          <span className="block text-sm font-bold truncate">すべて</span>
                          <span className="block text-xs text-muted">{ALL_MUSIC_SONGS.length} 曲</span>
                        </span>
                      </button>
                      {(artistGridOpen ? sortedArtists : sortedArtists.slice(0, 7)).map((a) => (
                        <Link
                          key={a.id}
                          href={`/music/artist/${a.id}`}
                          className={`flex items-center gap-2.5 rounded-lg px-2 py-2 hover:bg-tertiary ${artist === a.id ? "ring-2 ring-[var(--accent)] bg-[var(--accent)]/10" : ""}`}
                          title={`${a.blurb} (タップでアーティストページへ)`}
                        >
                          <span className="relative w-12 h-12 rounded-full shrink-0 overflow-hidden flex items-center justify-center" style={{ background: a.gradient }}>
                            {a.cover ? (
                              <CoverImage src={a.cover} alt={a.name} className="absolute inset-0 w-full h-full object-cover" />
                            ) : (
                              <span className="text-xl font-bold text-white/90">{a.name[0]}</span>
                            )}
                          </span>
                          <span className="min-w-0">
                            <span className="block text-sm font-bold truncate">{a.name}</span>
                            <span className="block text-xs text-muted truncate">{a.playableCount}/{a.songCount} 曲{a.plays > 0 ? `・${a.plays} 回再生` : ""}</span>
                          </span>
                        </Link>
                      ))}
                    </div>
                    {sortedArtists.length > 7 && (
                      <button
                        onClick={() => setArtistGridOpen((v) => !v)}
                        className="btn !px-3 !py-1.5 mb-3"
                        aria-expanded={artistGridOpen}
                      >
                        {artistGridOpen ? "アーティストを閉じる" : `すべてのアーティストを見る (${sortedArtists.length})`}
                      </button>
                    )}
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
                  </>
                )}
                {/* アルバム (P1-1)。よく聴くアルバム順。お気に入り・プレイリスト・検索中は出さない。 */}
                {!favView && !selectedPlaylist && !narrowing && (
                  <DeferredMount minHeight={164}>
                    <AlbumGrid albums={popularAlbums} title="アルバム" />
                  </DeferredMount>
                )}
                {/* MVのある曲シェルフ (MV最大化ラウンド 2026-11-22)。お気に入り・検索中でも表示される位置。 */}
                {!filtersActive && (
                  <DeferredMount minHeight={190}>
                    <MvShelf />
                  </DeferredMount>
                )}
                {narrowing && (
                  <p className="text-sm font-bold mb-3">
                    {query.trim() ? `「${query.trim()}」に合う曲` : "条件に合う曲"} {visibleSongs.length} 曲
                    {searchSections && searchSections.artists.length > 0 && `・アーティスト ${searchSections.artists.length}`}
                    {searchSections && searchSections.albums.length > 0 && `・アルバム ${searchSections.albums.length}`}
                  </p>
                )}
                {/* 検索結果のアーティスト (P1-5)。検索語に合う曲があるアーティストだけ出す。 */}
                {searchSections && searchSections.artists.length > 0 && (
                  <div className="card p-3 mb-4">
                    <h2 className="text-base font-bold mb-2">アーティスト</h2>
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
                      {searchSections.artists.map(({ id, count }) => {
                        const a = getMusicArtist(id);
                        const cover = getArtistCover(id);
                        return (
                          <Link key={id} href={`/music/artist/${id}`} className="flex items-center gap-2.5 rounded-lg px-2 py-2 hover:bg-tertiary" title={`${a.name} (${count} 曲)`}>
                            <span className="relative w-12 h-12 rounded-full shrink-0 overflow-hidden flex items-center justify-center" style={{ background: a.gradient }}>
                              {cover ? (
                                <CoverImage src={cover} alt={a.name} className="absolute inset-0 w-full h-full object-cover" />
                              ) : (
                                <span className="text-xl font-bold text-white/90">{a.name[0]}</span>
                              )}
                            </span>
                            <span className="min-w-0">
                              <span className="block text-sm font-bold truncate">{a.name}</span>
                              <span className="block text-xs text-muted">{count} 曲</span>
                            </span>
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
                {!favView && !narrowing && (
                  <h2 className="text-lg font-bold mb-2">
                    {artist === "all" ? "全曲" : getMusicArtist(artist).name} ({visibleSongs.length} 曲)
                  </h2>
                )}
                <div className="flex flex-wrap gap-2 mb-3">
                  <button onClick={() => playSongs(visibleSongs)} className="btn music-btn-pop">
                    <Play size={16} /> すべて再生
                  </button>
                  <button onClick={() => playSongs(visibleSongs, undefined, true)} className="btn music-btn-pop">
                    <Shuffle size={16} /> シャッフル再生
                  </button>
                  <button onClick={playRandomPick} className="btn music-btn-pop" title="この一覧から1曲おまかせで再生">
                    <Dices size={16} /> おまかせ1曲
                  </button>
                  <select
                    value={sort}
                    onChange={(e) => setSort(e.target.value as typeof sort)}
                    className="input !w-auto !py-1 text-xs ml-auto"
                    aria-label="曲の並び替え"
                  >
                    <option value="default">並び順: 既定</option>
                    <option value="title">タイトル順</option>
                    <option value="artist">アーティスト順</option>
                    <option value="plays">よく聴く順</option>
                    <option value="new">新しい順</option>
                    <option value="long">長い順</option>
                    <option value="short">短い順</option>
                  </select>
                  {!albumGroups && (
                    <button
                      type="button"
                      onClick={() => changeFlatView(flatView === "grid" ? "list" : "grid")}
                      className="btn !px-2 !py-1"
                      title={flatView === "grid" ? "リスト表示にする" : "ジャケット表示にする"}
                      aria-label={flatView === "grid" ? "リスト表示にする" : "ジャケット表示にする"}
                    >
                      {flatView === "grid" ? <List size={16} /> : <LayoutGrid size={16} />}
                    </button>
                  )}
                </div>
                {visibleSongs.length === 0 && (
                  favView ? (
                    <MusicEmptyState variant="favorites" />
                  ) : (
                    <MusicEmptyState variant="search" query={query.trim()} />
                  )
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
                              <div className="text-base font-bold truncate">{g.album}</div>
                            ) : (
                              <Link href={`/music/album/${encodeURIComponent(g.key)}`} className="text-base font-bold truncate block hover:text-[var(--accent)]" title="アルバムページを開く">
                                {g.album}
                              </Link>
                            )}
                            <div className="text-xs text-muted truncate">{g.artistName}・{g.songs.length} 曲{g.year ? `・${g.year}年` : ""}</div>
                          </div>
                          <button onClick={() => playSongs(g.songs)} className="btn music-btn-pop !px-2 !py-1 shrink-0">
                            <Play size={14} /> すべて再生
                          </button>
                        </div>
                        <div className="card divide-y divide-[var(--border)] overflow-hidden">
                          {g.songs.map((song, i) => renderSongRow(song, i, g.songs))}
                        </div>
                      </section>
                    ))}
                  </div>
                ) : flatView === "list" ? (
                <div className="card divide-y divide-[var(--border)] overflow-hidden">
                  {visibleSongs.map((song, i) => renderSongRow(song, i, visibleSongs))}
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
                      <div key={song.id} className={`card p-3 min-w-0 ${isCurrent ? "ring-2 ring-[var(--accent)]" : ""}`}>
                        <button
                          onClick={() => playSongs(visibleSongs, song.id)}
                          disabled={!playable}
                          className={`song-art music-jacket relative w-full aspect-square rounded-lg overflow-hidden flex items-center justify-center disabled:opacity-50${isCurrent ? " music-now-playing" : ""}`}
                          style={jacketStyle(song.id)}
                          title={playable ? "再生" : "原曲音源のダウンロード待ちです"}
                        >
                          {song.cover && <CoverImage src={song.cover} alt={song.title} className="absolute inset-0 w-full h-full object-cover" />}
                          <span className="text-5xl font-bold text-white/90">{song.title[0]}</span>
                          <span className="music-jacket-play absolute bottom-2 right-2 w-9 h-9 rounded-full bg-black/60 text-white flex items-center justify-center">
                            {isCurrent ? <Pause size={16} /> : <Play size={16} className="ml-0.5" />}
                          </span>
                          {isCurrent && (
                            <span className="absolute top-2 left-2 text-[11px] font-bold bg-black/60 text-white px-2 py-0.5 rounded-full inline-flex items-center gap-1">
                              <EqualizerBars playing />再生中
                            </span>
                          )}
                          {!playable && (
                            <span className="absolute top-2 left-2 text-[11px] font-bold bg-black/60 text-white px-2 py-0.5 rounded-full">ダウンロード待ち</span>
                          )}
                        </button>
                        <div className="flex flex-wrap items-center gap-1.5 mt-2">
                          <div className="font-bold text-sm truncate w-full" title={song.title}>{song.title}</div>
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
                          <button onClick={() => queueNext(song.id)} disabled={!playable} className="shrink-0 mt-0.5 disabled:opacity-40" title={queuedSongId === song.id ? "次に再生します" : "次に再生"} aria-label="次に再生">
                            {queuedSongId === song.id ? <Check size={15} className="text-emerald-500" /> : <ListPlus size={15} className="text-muted" />}
                          </button>
                          <button onClick={() => toggleFav(song.id)} className="shrink-0 mt-0.5" title={favorites.includes(song.id) ? "お気に入りから外す" : "お気に入りに追加"} aria-label={favorites.includes(song.id) ? "お気に入りから外す" : "お気に入りに追加"}>
                            <Heart size={15} className={favorites.includes(song.id) ? "fill-pink-500 text-pink-500" : "text-muted"} />
                          </button>
                          <button onClick={() => void copySongLink(song)} className="shrink-0 mt-0.5" title={copiedSongId === song.id ? "コピーしました" : "曲のリンクをコピー"} aria-label="曲のリンクをコピー">
                            {copiedSongId === song.id ? <Check size={15} className="text-emerald-500" /> : <Copy size={15} className="text-muted" />}
                          </button>
                        </div>
                        <div className="text-xs text-muted truncate">{artistMeta.name}・{song.album}</div>
                        <div className="text-xs text-muted">{formatDuration(song.durationSec)}{!song.audioFile && song.artist === "illit" ? <span className="text-[11px] opacity-70">・シンセ</span> : null}{playCount > 0 ? <span className="text-[11px] opacity-70">・{playCount} 回再生</span> : null}{bestDiff ? <span className="text-[11px] opacity-70">・リズム {bestDiff.toUpperCase()}</span> : null}</div>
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
          </div>
        </div>

        {/* 再生バー */}
        {/* 曲をダウンロード (Amazon Music) ＋ ダウンロードした曲の再生 */}
        <section className="grid gap-4 lg:grid-cols-2 mt-6 items-start">
          <div className="card p-3">
            <MusicWrapped onPlaySong={(id) => playSongs(ALL_MUSIC_SONGS, id)} />
          </div>
          <div className="card p-3">
            <MusicLyricsSearch onPlayAt={playSongAt} />
          </div>
          <div className="card p-3 lg:col-span-2">
            <MusicPlaybackSettings />
          </div>
        </section>
        <section className="grid gap-4 lg:grid-cols-2 mt-6 items-start">
          <AmazonMusicDownloader />
          <DownloadedTracks />
        </section>

        <div className="music-player-sticky sticky bottom-0 z-20 mt-6">
          <div className="music-player-dock card p-3 flex flex-wrap items-center gap-3 shadow-lg">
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
                <div className="text-right text-xs text-muted tabular-nums mt-1">{formatDuration(times.positionSec)} / {formatDuration(times.durationSec)}</div>
              )}
            </div>
            <div className="flex items-center gap-2 min-w-40 flex-1">
              <PlayerBarSongInfo
                song={displaySong}
                onTitleClick={() => openNowPlaying("player")}
                middle={<EqualizerBars playing={player.playing} className="shrink-0" />}
              >
                <div className="text-xs text-muted truncate">{displaySubtitle}</div>
                {nextSong && (
                  <div className="text-xs text-muted truncate">次：{nextSong.title} — {getMusicArtist(nextSong.artist).name}</div>
                )}
                {!nextSong && player.mode === "queue" && autoplayEnabled && player.playing && (
                  <div className="text-xs text-muted truncate">次：自動再生で続きます</div>
                )}
                {autoplayActive && (
                  <div className="text-[11px] font-bold text-[var(--accent)] truncate">
                    自動再生で続けています
                    <button onClick={toggleAutoplay} className="ml-2 underline">オフにする</button>
                  </div>
                )}
              </PlayerBarSongInfo>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-1 sm:shrink-0 sm:flex-nowrap">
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
                type="button"
                onClick={() => setDockMore((v) => !v)}
                className={`btn !px-2 !py-1 sm:hidden ${dockMore ? "bg-[var(--accent)]/15 font-bold" : ""}`}
                aria-label="その他の操作"
                aria-expanded={dockMore}
              >
                <MoreHorizontal size={16} />
              </button>
              <div className={dockMore ? "contents" : "hidden sm:contents"}>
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
            </div>
            <div className={`items-center gap-2 shrink-0 ${dockMore ? "flex" : "hidden sm:flex"}`}>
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
        {playlistNotice && (
          <div
            key={playlistNotice.at}
            role="status"
            aria-live="polite"
            className="fixed left-1/2 -translate-x-1/2 bottom-24 z-50 max-w-[calc(100vw-24px)] rounded-[var(--radius-md)] border border-[var(--panel-border)] bg-[var(--bg-floating)] px-3 py-2 text-sm shadow-[var(--shadow-md)]"
          >
            {playlistNotice.text}
          </div>
        )}
        {/* フルスクリーン再生 (P1-3。モーダル) */}
        {nowPlayingOpen && <MusicNowPlaying
          open={nowPlayingOpen}
          initialMode={nowPlayingMode}
          onClose={() => setNowPlayingOpen(false)}
          onOpenMv={(s) => {
            setNowPlayingOpen(false);
            setMvSong(s);
          }}
        />}
        {/* MV プレイヤーは開いたときだけロードする。 */}
        {mvSong && <MvPlayer song={mvSong} onClose={() => setMvSong(null)} playlist={mvSongs} onSongChange={setMvSong} />}
      </div>
    </div>
  );
}
