"use client";
// アーティストページ (/music/artist/<artistId>)。
// ミュージックとリズムゲームを同じアーティスト・曲でつなぐためのページ。
// そのアーティストの全曲を、再生・リズム・歌詞・MV まとめて 1 画面で扱える。
// 曲行をタップすると詳細 (歌詞・MV・リズム・プレイリスト追加・ベストスコア) が開く。
// キーボードシーク (←/→ 5秒、Shift で 10秒) は MusicKeyboardSeek 経由。
import { useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Clapperboard,
  Gamepad2,
  Heart,
  ListMusic,
  Music2,
  Pause,
  Play,
  ScrollText,
  Search,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  MUSIC_ARTISTS,
  getMusicArtist,
  getMusicSong,
  getMusicSongsByArtist,
  isMusicSongPlayable,
  type MusicArtistId,
  type MusicSong,
} from "@/lib/musicLibrary";
import {
  getIllitPlayerState,
  getIllitPlayerProgress,
  getIllitPlayerTimes,
  seekIllitBgmToRatio,
  playIllitQueue,
  stopIllitBgm,
  nextIllitSong,
  prevIllitSong,
  getIllitBgmVolume,
  setIllitBgmVolume,
  notifyIllitBgmChanged,
  setIllitBgmEnabled,
  setIllitBgmSong,
  ILLIT_PLAYER_EVENT,
  type IllitPlayerState,
} from "@/lib/illitBgm";
import { jacketStyle, CoverImage } from "@/components/SongCover";
import AlbumGrid from "@/components/AlbumGrid";
import MusicQueuePanel from "@/components/MusicQueuePanel";
import type { NowPlayingMode } from "@/components/MusicNowPlaying";
const MusicNowPlaying = dynamic(() => import("@/components/MusicNowPlaying"), {
  ssr: false,
});
import LyricsView from "@/components/LyricsView";
import MvPlayer from "@/components/MvPlayer";
import MvShelf from "@/components/MvShelf";
import MusicKeyboardSeek from "@/components/MusicKeyboardSeek";
import { hasMv } from "@/lib/mvLibrary";
import { hasLyrics } from "@/lib/lyrics";
import { getMusicAlbumsByArtist } from "@/lib/albumLibrary";
import {
  getArtistCover,
  loadFavorites,
  loadPlayHistory,
  recordMusicPlay,
  saveFavorites,
  songMatchesQuery,
  toggleFavorite,
} from "@/lib/musicDiscovery";
import { loadStats } from "@/lib/gameStats";

function formatDuration(sec?: number): string {
  if (sec === undefined || sec === null) return "";
  return `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;
}

/** 難易度 id → 表示ラベル。 */
const DIFF_JA: Record<string, string> = {
  easy: "EASY",
  normal: "NORMAL",
  hard: "HARD",
  expert: "EXPERT",
};

interface BestScore {
  /** 精度 (0..1)。 */
  acc: number;
  difficulty: string;
}

export default function ArtistPage() {
  const params = useParams();
  const artistId = params?.artistId as string | undefined;
  const artist = artistId
    ? MUSIC_ARTISTS.find((a) => a.id === artistId)
    : undefined;

  const [player, setPlayer] = useState<IllitPlayerState>(() => getIllitPlayerState());
  const [progress, setProgress] = useState(0);
  const [times, setTimes] = useState({ positionSec: 0, durationSec: 0 });
  const [volume, setVolume] = useState(1);
  const [query, setQuery] = useState("");
  const [favorites, setFavorites] = useState<string[]>([]);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [showLyricsId, setShowLyricsId] = useState<string | null>(null);
  const [mvSong, setMvSong] = useState<MusicSong | null>(null);
  const [bestScores, setBestScores] = useState<Record<string, BestScore>>({});
  // キュー一覧ポップアップ (P1-2) とフルスクリーン再生 (P1-3)。
  const [queueOpen, setQueueOpen] = useState(false);
  const [nowPlayingOpen, setNowPlayingOpen] = useState(false);
  const [nowPlayingMode, setNowPlayingMode] = useState<NowPlayingMode>("player");
  // 「BGMに設定しました」の表示用 (2 秒で消える)。
  const [bgmSetAt, setBgmSetAt] = useState(0);
  // よく聴く曲トップ5 (P1-6。再生履歴順) とその再生回数。
  const [topSongs, setTopSongs] = useState<MusicSong[]>([]);
  const [topCounts, setTopCounts] = useState<Record<string, number>>({});
  // リズム譜面がある曲の id 集合。rhythmCharts (オンセット込みで重い) は
  // 動的 import で読むため、最初は空で、読み込み後に表示が増える。
  const [rhythmIds, setRhythmIds] = useState<ReadonlySet<string>>(new Set());
  const prevVolumeRef = useRef(1);
  const lastRecordedRef = useRef<string | null>(null);
  const lastQueueRef = useRef<{ ids: string[]; index: number }>({ ids: [], index: 0 });

  const songs = useMemo(
    () => (artist ? getMusicSongsByArtist(artist.id as MusicArtistId) : []),
    [artist],
  );
  const playable = useMemo(() => songs.filter(isMusicSongPlayable), [songs]);
  const mvSongs = useMemo(() => songs.filter((s) => hasMv(s.id)), [songs]);
  const rhythmCount = useMemo(
    () => songs.filter((s) => rhythmIds.has(s.id)).length,
    [songs, rhythmIds],
  );
  const cover = artist ? getArtistCover(artist.id) : undefined;

  const visibleSongs = useMemo(() => {
    const q = query.trim();
    if (!q) return songs;
    return songs.filter((s) => songMatchesQuery(s, q));
  }, [songs, query]);

  // このアーティストのアルバム一覧 (P1-6)。
  const artistAlbums = useMemo(
    () => (artist ? getMusicAlbumsByArtist(artist.id as MusicArtistId) : []),
    [artist],
  );

  // アルバムごとに分けた曲一覧 (P1-6)。検索中はフラット表示のまま。
  // 1 曲だけのアルバムは「シングル」コーナーにまとめる (/music と同じ)。
  const songGroups = useMemo(() => {
    if (query.trim()) return [{ key: "all", album: "", year: 0, songs: visibleSongs }];
    const groups: { key: string; album: string; year: number; songs: MusicSong[] }[] = [];
    const byKey = new Map<string, (typeof groups)[number]>();
    for (const song of visibleSongs) {
      const key = `${song.artist}::${song.album}`;
      let g = byKey.get(key);
      if (!g) {
        g = { key, album: song.album, year: song.year, songs: [] };
        byKey.set(key, g);
        groups.push(g);
      }
      g.songs.push(song);
    }
    const multi = groups.filter((g) => g.songs.length >= 2);
    const singles = groups.filter((g) => g.songs.length === 1).flatMap((g) => g.songs);
    if (singles.length > 0) {
      multi.push({ key: "__singles__", album: "シングル", year: 0, songs: singles });
    }
    return multi;
  }, [visibleSongs, query]);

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

  // よく聴く曲トップ5 (P1-6)。曲が変わるたびに履歴を読み直す。
  useEffect(() => {
    if (!artist) return;
    const history = loadPlayHistory();
    const ranked = songs
      .filter((s) => (history[s.id]?.count ?? 0) > 0)
      .sort(
        (a, b) =>
          (history[b.id]?.count ?? 0) - (history[a.id]?.count ?? 0) ||
          (history[b.id]?.lastPlayedAt ?? 0) - (history[a.id]?.lastPlayedAt ?? 0),
      );
    const counts: Record<string, number> = {};
    for (const s of ranked) counts[s.id] = history[s.id]?.count ?? 0;
    setTopSongs(ranked.slice(0, 5));
    setTopCounts(counts);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [artist?.id, player.songId]);

  // 「BGMに設定しました」の表示を 2 秒で消す。
  useEffect(() => {
    if (!bgmSetAt) return;
    const t = setTimeout(() => setBgmSetAt(0), 2000);
    return () => clearTimeout(t);
  }, [bgmSetAt]);

  // リズム情報 (譜面のある曲・ベストスコア) を読む。rhythmCharts は
  // オンセット込みで重いので動的 import し、このアーティストの曲だけ扱う。
  // ベストは記録がある曲・難易度だけ譜面を生成して
  // 精度 = スコア / (総判定数 × 1000) を計算し、曲ごとに最大値を残す。
  useEffect(() => {
    if (!artist) return;
    let cancelled = false;
    setRhythmIds(new Set());
    setBestScores({});
    void import("@/lib/rhythmCharts").then(({ RHYTHM_SONGS, rhythmSongById, generateChart }) => {
      if (cancelled) return;
      const ids = new Set<string>();
      for (const s of songs) {
        if (RHYTHM_SONGS.some((r) => r.id === s.id)) ids.add(s.id);
      }
      setRhythmIds(ids);
      try {
        const records = loadStats().records ?? {};
        const pairs: { songId: string; difficulty: string; score: number }[] = [];
        for (const s of songs) {
          if (!ids.has(s.id)) continue;
          for (const d of ["easy", "normal", "hard", "expert"]) {
            const v = records[`rhythm:score:${s.id}:${d}`];
            if (typeof v === "number" && v > 0) pairs.push({ songId: s.id, difficulty: d, score: v });
          }
        }
        if (pairs.length === 0) return;
        const next: Record<string, BestScore> = {};
        for (const p of pairs) {
          try {
            const song = rhythmSongById(p.songId);
            if (!song) continue;
            const chart = generateChart(song, p.difficulty as "easy" | "normal" | "hard" | "expert");
            const total = chart.totalJudgments;
            if (!total || total <= 0) continue;
            const acc = Math.min(1, Math.max(0, p.score / (total * 1000)));
            if (!next[p.songId] || acc > next[p.songId].acc) {
              next[p.songId] = { acc, difficulty: p.difficulty };
            }
          } catch {
            /* 譜面が作れない曲はベスト無し扱い */
          }
        }
        setBestScores(next);
      } catch {
        setBestScores({});
      }
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [artist?.id]);

  if (!artist) {
    return (
      <div className="flex-1 overflow-y-auto">
        <div className="max-w-6xl mx-auto px-4 py-8">
          <p className="font-bold">アーティストが見つかりませんでした。</p>
          <Link href="/music" className="text-sm text-[var(--accent)] font-bold">
            ← ミュージックへ戻る
          </Link>
        </div>
      </div>
    );
  }

  const currentSong = player.songId ? getMusicSong(player.songId) ?? null : null;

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

        {/* アーティストヘッダー */}
        <div
          className="rounded-2xl p-5 text-white mb-4 relative overflow-hidden"
          style={{ background: artist.gradient }}
        >
          {cover && (
            <CoverImage
              src={cover}
              alt={artist.name}
              className="absolute inset-0 w-full h-full object-cover opacity-30"
            />
          )}
          <div className="relative">
            <div className="flex flex-wrap items-end gap-3">
              <div className="w-20 h-20 rounded-2xl bg-black/30 flex items-center justify-center text-4xl font-bold shrink-0 overflow-hidden">
                {cover ? (
                  <CoverImage src={cover} alt={artist.name} className="w-full h-full object-cover" />
                ) : (
                  artist.name[0]
                )}
              </div>
              <div className="min-w-0">
                <h1 className="text-2xl font-bold leading-tight">{artist.name}</h1>
                <p className="text-sm text-white/85 mt-1">{artist.blurb}</p>
                <p className="text-xs text-white/75 mt-1">
                  {songs.length} 曲・原曲音源 {playable.length} 曲・リズム {rhythmCount} 曲
                  {mvSongs.length > 0 && `・MV ${mvSongs.length} 曲`}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2 mt-4">
              <button
                onClick={() => playSongs(songs)}
                disabled={playable.length === 0}
                className="bg-white text-black font-bold px-4 py-2 rounded-full text-sm inline-flex items-center gap-1 disabled:opacity-50"
              >
                <Play size={16} /> すべて再生
              </button>
              <button
                onClick={() => playSongs(songs, undefined, true)}
                disabled={playable.length === 0}
                className="bg-black/30 text-white font-bold px-4 py-2 rounded-full text-sm inline-flex items-center gap-1 disabled:opacity-50"
              >
                <Shuffle size={16} /> シャッフル再生
              </button>
              <Link
                href="/games#rhythm"
                className="bg-black/30 text-white font-bold px-4 py-2 rounded-full text-sm inline-flex items-center gap-1"
              >
                <Gamepad2 size={16} /> リズムゲームで遊ぶ
              </Link>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 mb-3">
          <div className="relative">
            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="このアーティストの曲を検索"
              className="input pl-9 w-64"
            />
          </div>
          <span className="text-xs text-muted ml-auto">曲をタップすると詳細 (歌詞・MV・リズム・ベスト) が開きます</span>
        </div>

        {/* このアーティストの MV (ある曲だけ。横スクロールで連続再生できる)。 */}
        {mvSongs.length > 0 && (
          <MvShelf
            songs={mvSongs}
            title={`${artist.name} のMV`}
            onOpenMv={(s) => setMvSong(s)}
          />
        )}

        {/* このアーティストのアルバム (P1-6)。 */}
        {artistAlbums.length > 0 && (
          <AlbumGrid albums={artistAlbums} title={`${artist.name} のアルバム`} />
        )}

        {/* よく聴く曲トップ5 (P1-6。再生履歴順。履歴がなければ出さない)。 */}
        {topSongs.length > 0 && (
          <div className="card p-3 mb-4">
            <div className="flex flex-wrap items-center gap-2 mb-2">
              <Music2 size={16} className="text-pink-500" />
              <h2 className="text-sm font-bold">よく聴く曲トップ5</h2>
              <button onClick={() => playSongs(topSongs)} className="btn !px-2 !py-1 ml-auto">
                <Play size={14} /> すべて再生
              </button>
            </div>
            <div className="divide-y divide-[var(--border)]">
              {topSongs.map((song, i) => {
                const isCurrent = player.songId === song.id && player.playing;
                return (
                  <div key={song.id} className="flex items-center gap-2 py-2">
                    <span className="text-sm font-bold w-6 text-center shrink-0">{i + 1}</span>
                    <button
                      onClick={() => playSongs(topSongs, song.id)}
                      className="w-9 h-9 rounded-lg shrink-0 relative overflow-hidden flex items-center justify-center text-white font-bold text-sm"
                      style={jacketStyle(song.id)}
                      title="再生"
                    >
                      {song.cover && (
                        <CoverImage src={song.cover} alt={song.title} className="absolute inset-0 w-full h-full object-cover" />
                      )}
                      {song.title[0]}
                    </button>
                    <button onClick={() => playSongs(topSongs, song.id)} className="flex-1 min-w-0 text-left">
                      <span className="block text-sm font-medium truncate">{song.title}</span>
                      <span className="block text-[11px] text-muted truncate">
                        {song.album}・{topCounts[song.id] ?? 0} 回再生
                      </span>
                    </button>
                    {isCurrent && (
                      <span className="text-[10px] font-bold bg-black/60 text-white px-2 py-0.5 rounded-full shrink-0">再生中</span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {visibleSongs.length === 0 && (
          <p className="text-sm text-muted">「{query}」に合う曲がありません。</p>
        )}

        {songGroups.map((g) => (
          <section key={g.key} className="mb-5">
            {g.album && (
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
                  <div className="text-xs text-muted truncate">{g.songs.length} 曲{g.year ? `・${g.year}年` : ""}</div>
                </div>
                <button onClick={() => playSongs(g.songs)} className="btn !px-2 !py-1 shrink-0">
                  <Play size={14} /> すべて再生
                </button>
              </div>
            )}
            <div className="card divide-y divide-[var(--border)]">
              {g.songs.map((song, i) => {
            const isCurrent = player.songId === song.id && player.playing;
            const playableSong = isMusicSongPlayable(song);
            const rhythm = rhythmIds.has(song.id);
            const best = bestScores[song.id];
            const expanded = expandedId === song.id;
            const fav = favorites.includes(song.id);
            return (
              <div key={song.id} className="px-3 py-2">
                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted w-6 text-center shrink-0">{i + 1}</span>
                  <button
                    onClick={() => playSongs(visibleSongs, song.id)}
                    disabled={!playableSong}
                    className="w-9 h-9 rounded-lg shrink-0 relative overflow-hidden flex items-center justify-center text-white font-bold text-sm disabled:opacity-50"
                    style={jacketStyle(song.id)}
                    title={playableSong ? "ここから再生" : "原曲音源のダウンロード待ちです"}
                  >
                    {song.cover && (
                      <CoverImage src={song.cover} alt={song.title} className="absolute inset-0 w-full h-full object-cover" />
                    )}
                    {song.title[0]}
                  </button>
                  <button
                    onClick={() => setExpandedId(expanded ? null : song.id)}
                    className="flex-1 min-w-0 text-left"
                    aria-expanded={expanded}
                  >
                    <div className="text-sm font-medium truncate">
                      {song.title}
                      {hasMv(song.id) && (
                        <span className="ml-2 inline-flex items-center gap-0.5 align-middle text-[10px] font-bold bg-[var(--accent)]/15 text-[var(--accent)] px-1.5 py-0.5 rounded-full">
                          <Clapperboard size={10} /> MV
                        </span>
                      )}
                      {isCurrent && <span className="ml-2 text-[10px] font-bold bg-black/60 text-white px-2 py-0.5 rounded-full">再生中</span>}
                    </div>
                    <div className="text-xs text-muted truncate">
                      {song.album}・{song.year}・{song.key}・{song.bpm} BPM
                    </div>
                    <div className="text-xs text-muted">
                      {formatDuration(song.durationSec)}
                      {song.audioFile ? "・原曲" : song.artist === "illit" ? "・シンセ" : "・ダウンロード待ち"}
                      {best && (
                        <span className="ml-2 font-bold text-pink-500">
                          ベスト {(best.acc * 100).toFixed(1)}% ({DIFF_JA[best.difficulty] ?? best.difficulty})
                        </span>
                      )}
                    </div>
                  </button>
                  <div className="flex shrink-0">
                    {rhythm && (
                      <Link
                        href={`/games#rhythm/${song.id}`}
                        className="btn !px-1.5 !py-1"
                        title="この曲でリズムゲーム"
                        aria-label="この曲でリズムゲーム"
                      >
                        <Gamepad2 size={14} />
                      </Link>
                    )}
                    {hasMv(song.id) && (
                      <button
                        onClick={() => setMvSong(song)}
                        className="btn !px-1.5 !py-1"
                        title="MVを観る"
                        aria-label="MVを観る"
                      >
                        <Clapperboard size={14} />
                      </button>
                    )}
                    <button
                      onClick={() => toggleFav(song.id)}
                      className="btn !px-1.5 !py-1"
                      title={fav ? "お気に入りから外す" : "お気に入りに追加"}
                    >
                      <Heart size={14} className={fav ? "fill-pink-500 text-pink-500" : ""} />
                    </button>
                    <button
                      onClick={() => setExpandedId(expanded ? null : song.id)}
                      className="btn !px-1.5 !py-1"
                      title={expanded ? "詳細を閉じる" : "詳細を開く"}
                      aria-label={expanded ? "詳細を閉じる" : "詳細を開く"}
                    >
                      {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                    </button>
                  </div>
                </div>

                {expanded && (
                  <div className="mt-2 ml-8 mr-1 rounded-xl bg-tertiary p-3">
                    <div className="flex flex-wrap gap-2">
                      <button onClick={() => playSongs(visibleSongs, song.id)} disabled={!playableSong} className="btn">
                        <Play size={14} /> 再生する
                      </button>
                      {rhythm ? (
                        <Link href={`/games#rhythm/${song.id}`} className="btn">
                          <Gamepad2 size={14} /> リズムで遊ぶ
                        </Link>
                      ) : (
                        <span className="text-xs text-muted self-center">リズム譜面はまだありません</span>
                      )}
                      {hasMv(song.id) && (
                        <button onClick={() => setMvSong(song)} className="btn">
                          <Clapperboard size={14} /> MVを観る
                        </button>
                      )}
                      <button onClick={() => setAsBgm(song)} className="btn">
                        <Music2 size={14} /> BGMに設定
                      </button>
                      {song.audioFile && hasLyrics(song.id) && (
                        <button
                          onClick={() => setShowLyricsId(showLyricsId === song.id ? null : song.id)}
                          className="btn"
                        >
                          <ScrollText size={14} /> {showLyricsId === song.id ? "歌詞を閉じる" : "歌詞を見る"}
                        </button>
                      )}
                    </div>
                    <div className="text-xs text-muted mt-2">
                      アルバム: {song.album}・{song.year}年・{song.key}・{song.bpm} BPM・
                      {formatDuration(song.durationSec)}
                      {best
                        ? `・リズムベスト ${(best.acc * 100).toFixed(1)}% (${DIFF_JA[best.difficulty] ?? best.difficulty})`
                        : rhythm
                          ? "・リズムはまだ未プレイです"
                          : ""}
                    </div>
                    {showLyricsId === song.id && song.audioFile && hasLyrics(song.id) && (
                      <div className="mt-3 rounded-xl bg-primary">
                        <LyricsView
                          songId={song.id}
                          positionSec={player.songId === song.id ? times.positionSec : 0}
                        />
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
              })}
            </div>
          </section>
        ))}

        {/* 再生バー (コンパクト版。/music のバーと同じエンジン) */}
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
                  <div className="min-w-0">
                    <button onClick={() => openNowPlaying("player")} className="text-sm font-bold truncate block hover:text-[var(--accent)]" title="フルスクリーンで開く">
                      {currentSong.title}
                    </button>
                    <div className="text-xs text-muted truncate">
                      {getMusicArtist(currentSong.artist).name}・{currentSong.album}
                    </div>
                  </div>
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
                onClick={() => setAsBgm()}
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
                title="クリックでシーク (←/→ キーでも 5 秒シーク)"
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
