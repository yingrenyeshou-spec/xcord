"use client";
// サイト全体で音楽を操作するミニプレイヤー。ルートレイアウトに常駐し、
// /music を離れても・ゲーム中でも音楽を聴き続けられる。
// 従来は /games 進入時に IllitBgmPlayer が音楽を一時停止していたが、
// ユーザー要望 (2026-11-20「ゲーム中も曲聞けるように」) により
// ゲーム中も止めない。停止はここの一時停止ボタンが担う。
// 再生エンジンは既存の illitBgm.ts をそのまま使う
// (/music のプレイヤーバーと同じ API。挙動は変えない)。
// ゲーム画面を邪魔しないよう小さく・ドラッグで移動でき、
// キーボードは使わない (ゲームのキー操作と競合させない)。
// ボタンはクリック後にフォーカスを外す (Space などがゲームに届くように)。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { createPortal } from "react-dom";
import { usePathname } from "next/navigation";
import {
  ChevronDown,
  Clapperboard,
  Clock,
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
} from "lucide-react";
import MusicQueuePanel from "@/components/MusicQueuePanel";
import type { NowPlayingMode } from "@/components/MusicNowPlaying";
const MusicNowPlaying = dynamic(() => import("@/components/MusicNowPlaying"), {
  ssr: false,
});
import {
  LyricsFloatLive,
  loadLyricsFloatOpen,
  saveLyricsFloatOpen,
} from "@/components/LyricsFloat";
import { MusicProgressBar, MusicTimeLabel } from "@/components/MusicProgress";
import { getMusicArtist, getMusicSong, type MusicSong } from "@/lib/musicLibrary";
// MV プレイヤーは開いたときだけ読み込む (閉じている間はマウントもしない)。
const MvPlayer = dynamic(() => import("@/components/MvPlayer"), { ssr: false });
import { getMvSongs } from "@/lib/mvSongs";
import { hasMv } from "@/lib/mvLibrary";
import { CoverImage, jacketStyle } from "@/components/SongCover";
import {
  cycleIllitRepeat,
  getIllitBgmVolume,
  getIllitPlayerState,
  getIllitPlayerTimes,
  isIllitAutoplayActive,
  nextIllitSong,
  pauseIllitBgm,
  playIllitQueue,
  playableBgmSongIds,
  resumeIllitBgmUser,
  prevIllitSong,
  seekIllitBgmBySeconds,
  seekIllitBgmToRatio,
  setIllitBgmVolume,
  setIllitShuffle,
  setMusicAutoplayEnabled,
  stopIllitBgm,
  subscribeIllitPlayerProgress,
  ILLIT_PLAYER_EVENT,
  type IllitPlayerState,
} from "@/lib/illitBgm";
import { recordMusicPlay } from "@/lib/musicDiscovery";
import { loadMusicQueueSnapshot } from "@/lib/musicQueue";
import {
  recordCompleteEvent,
  recordPlayEvent,
  recordSkipEvent,
} from "@/lib/musicPlayLog";
import {
  useMusicMediaSession,
  type MusicMediaSessionTrack,
} from "@/lib/useMusicMediaSession";
import {
  SLEEP_TIMER_OPTIONS_MINUTES,
  clearSleepTimerEnd,
  computeSleepTimerEndMs,
  formatSleepRemaining,
  loadSleepTimerEnd,
  remainingSleepMs,
  saveSleepTimerEnd,
} from "@/lib/musicSleepTimer";
import { setActivitySource } from "@/lib/activity";

const MINI_KEY = "xcord:global-music:mini";
const USER_VOLUME_KEY = "xcord:global-music:user-volume";
const DUCK_KEY = "xcord:global-music:duck-in-games";
/** ゲーム中に音楽を小さくする倍率 (ユーザー音量 × この値)。 */
const DUCK_FACTOR = 0.35;
/** 再生ログ (M-4): スキップ判定。再生開始からこの ms 以内に
 * 「次へ/前へ」を押したらスキップとして記録する。 */
const PLAY_LOG_SKIP_MS = 15_000;
/** 再生ログ (M-4): 自然終了とみなす終端マージン。直前の観測位置が
 * 曲の終わりからこの秒数以内で曲が変わったら、最後まで聴いたとみなす。 */
const PLAY_LOG_END_MARGIN_SEC = 2;
/** 再生ログ (M-4): ユーザーの「次へ/前へ」操作とみなす有効期間。
 * エンジンは操作直後に ILLIT_PLAYER_EVENT を出すため、3 秒で十分。 */
const PLAY_LOG_USER_SKIP_WINDOW_MS = 3_000;

interface MiniGeom {
  x: number;
  y: number;
  collapsed: boolean;
}

function defaultGeom(): MiniGeom {
  if (typeof window === "undefined") return { x: 16, y: 16, collapsed: false };
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  // 既定は右下。幅 320・高さ ~110 を想定し、画面内に収める。
  return {
    x: Math.max(8, vw - 336),
    y: Math.max(8, vh - 128),
    collapsed: false,
  };
}

function loadMiniGeom(): MiniGeom {
  const d = defaultGeom();
  try {
    if (typeof window === "undefined" || typeof localStorage === "undefined") return d;
    const raw = localStorage.getItem(MINI_KEY);
    if (!raw) return d;
    const s = JSON.parse(raw) as Partial<MiniGeom>;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    return {
      x: typeof s.x === "number" ? Math.min(Math.max(s.x, -240), Math.max(8, vw - 80)) : d.x,
      y: typeof s.y === "number" ? Math.min(Math.max(s.y, 0), Math.max(0, vh - 48)) : d.y,
      collapsed: s.collapsed === true,
    };
  } catch {
    return d;
  }
}

function saveMiniGeom(g: MiniGeom): void {
  try {
    if (typeof window === "undefined" || typeof localStorage === "undefined") return;
    localStorage.setItem(MINI_KEY, JSON.stringify(g));
  } catch {
    /* 保存できなくても表示は続ける */
  }
}

function loadUserVolume(): number {
  try {
    if (typeof window === "undefined" || typeof localStorage === "undefined") return 1;
    const raw = localStorage.getItem(USER_VOLUME_KEY);
    if (raw != null) {
      const v = Number(raw);
      if (Number.isFinite(v) && v >= 0 && v <= 1) return v;
    }
    // 初回はエンジンの音量 (設定済みの音量) を引き継ぐ。
    return getIllitBgmVolume();
  } catch {
    return 1;
  }
}

function saveUserVolume(v: number): void {
  try {
    if (typeof window !== "undefined" && typeof localStorage !== "undefined") {
      localStorage.setItem(USER_VOLUME_KEY, String(v));
    }
  } catch {
    /* 保存できなくても動く */
  }
}

function loadDuck(): boolean {
  try {
    if (typeof window === "undefined" || typeof localStorage === "undefined") return true;
    // 既定はオン (ゲーム中は小さくする)。
    return localStorage.getItem(DUCK_KEY) !== "0";
  } catch {
    return true;
  }
}

function saveDuck(on: boolean): void {
  try {
    if (typeof window !== "undefined" && typeof localStorage !== "undefined") {
      localStorage.setItem(DUCK_KEY, on ? "1" : "0");
    }
  } catch {
    /* 保存できなくても動く */
  }
}

/** プレイヤー状態の同値判定。getIllitPlayerState() は呼ぶたびに新しい
 * オブジェクト (queue はコピー) を返すため、そのまま setPlayer すると
 * 進捗イベント (約 4Hz) のたびに全体が再描画される。内容が同じなら
 * 前の state を返して再描画を止める (/music ページと同じ方式)。 */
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

/** クリック後にフォーカスを外す (Space / Enter がゲームに届くように)。 */
function blurAfter(e: React.SyntheticEvent): void {
  try {
    (e.currentTarget as HTMLElement).blur();
  } catch {
    /* なくても動く */
  }
}

/** Media Session 接続専用の子。再生位置 (約 4Hz) の state をここに閉じ込め、
 * ミニプレイヤー全体が位置更新で再描画されないようにする。 */
function MiniMediaSession({
  track,
  playing,
  controls,
}: {
  track: MusicMediaSessionTrack | null;
  playing: boolean;
  controls: Parameters<typeof useMusicMediaSession>[4];
}) {
  const [times, setTimes] = useState({ positionSec: 0, durationSec: 0 });
  useEffect(() => {
    const update = () => {
      const t = getIllitPlayerTimes();
      setTimes((prev) =>
        prev.positionSec === t.positionSec && prev.durationSec === t.durationSec ? prev : t,
      );
    };
    update();
    return subscribeIllitPlayerProgress(update);
  }, []);
  useMusicMediaSession(track, playing, times.positionSec, times.durationSec, controls);
  return null;
}

export default function GlobalMusicMiniPlayer() {
  const pathname = usePathname();
  const [mounted, setMounted] = useState(false);
  const [player, setPlayer] = useState<IllitPlayerState>(() => getIllitPlayerState());
  // 初回の refresh() が済んだかどうか。済むまでは丸いボタンの表示判定を
  // 従来通り (常に表示) にしておき、リロード復帰の完了前にボタンが
  // 一瞬消えるちらつきを防ぐ (下の showRoundButton 参照)。
  const [playerSynced, setPlayerSynced] = useState(false);
  const [geom, setGeom] = useState<MiniGeom>(() => defaultGeom());
  const [userVolume, setUserVolume] = useState(1);
  const [duckInGames, setDuckInGames] = useState(true);
  const [lyricsOpen, setLyricsOpen] = useState(false);
  // MV モーダルで観ている曲 (null のときは閉じている)。
  const [mvSong, setMvSong] = useState<MusicSong | null>(null);
  // キュー一覧ポップアップ (P1-2) とフルスクリーン再生 (P1-3)。
  const [queueOpen, setQueueOpen] = useState(false);
  // スリープタイマー (M-6+): 終了時刻 (epoch ms)。設定中のみ非 null。
  const [sleepEndMs, setSleepEndMs] = useState<number | null>(null);
  // スリープタイマーのメニュー開閉・終了表示・1 秒ごとの現在時刻。
  const [sleepMenuOpen, setSleepMenuOpen] = useState(false);
  const [sleepEndedFlash, setSleepEndedFlash] = useState(false);
  const [sleepNowMs, setSleepNowMs] = useState(() => Date.now());
  const [nowPlayingOpen, setNowPlayingOpen] = useState(false);
  const [nowPlayingMode, setNowPlayingMode] = useState<NowPlayingMode>("player");
  // MV 連続再生プレイリスト (全 MV 曲)。
  const mvSongs = useMemo(() => getMvSongs(), []);
  // 自動再生で続けているときの表示用。
  const [autoplayActive, setAutoplayActive] = useState(false);
  // 履歴に記録済みの曲 (同じ曲の繰り返しで重複記録しないため)。
  // /music 側も記録するため、recordMusicPlay 側の 30 秒ガードと二重で防ぐ。
  const lastRecordedRef = useRef<string | null>(null);
  // 再生ログ (M-4) 用の直前観測状態。曲の遷移から自然終了・スキップを判定する。
  const playLogPrevRef = useRef<{
    songId: string | null;
    positionSec: number;
    durationSec: number;
  }>({ songId: null, positionSec: 0, durationSec: 0 });
  // ユーザーが「次へ/前へ」を押した時刻 (自然終了との区別用)。
  const playLogUserSkipAtRef = useRef<number | null>(null);
  // 停止後に再開するための最後のキュー (/music ページと同じ方式)。
  const lastQueueRef = useRef<{ ids: string[]; index: number; songId: string | null }>({
    ids: [],
    index: 0,
    songId: null,
  });
  // ミュート前に戻すための直前の音量 (0 より大きい値だけ覚える)。
  const prevVolumeRef = useRef(1);
  const geomRef = useRef(geom);
  const duckedRef = useRef(false);
  const dragRef = useRef<{
    startX: number;
    startY: number;
    startGeom: MiniGeom;
  } | null>(null);

  const inGames = !!pathname && pathname.startsWith("/games");
  const ducked = inGames && duckInGames;

  useEffect(() => {
    geomRef.current = geom;
  }, [geom]);

  /** 再生ログ (M-4): 曲の遷移を観測して skip / complete を記録する。
   * エンジン (illitBgm) は自然終了時にだけキューを自動で進めるため、
   * ユーザーの「次へ/前へ」操作が無ければ曲の切り替わり = 自然終了とみなす
   * (ただし直前の観測位置が終端近くの場合に限る。停止や他画面からの
   * 操作による切り替わりを complete と誤認しないため)。
   * ユーザー操作による切り替わりは、再生開始から 15 秒以内なら skip。
   * 「前へ」で同曲を頭出しした場合は曲が変わらないため何も記録しない。 */
  const observePlayLogTransition = useCallback(
    (songId: string | null, positionSec: number, durationSec: number) => {
      const prev = playLogPrevRef.current;
      const userSkipAt = playLogUserSkipAtRef.current;
      const userSkipped =
        userSkipAt !== null && Date.now() - userSkipAt < PLAY_LOG_USER_SKIP_WINDOW_MS;
      // 古いフラグは捨てる (次曲へ進まなかった操作の残り)。
      if (userSkipAt !== null && !userSkipped) playLogUserSkipAtRef.current = null;
      const nearEnd =
        prev.songId !== null &&
        prev.durationSec > 0 &&
        prev.positionSec >= prev.durationSec - PLAY_LOG_END_MARGIN_SEC;
      if (prev.songId && prev.songId !== songId) {
        // 曲が変わった (次曲へ / キュー終了で停止)。
        if (userSkipped) {
          if (prev.positionSec * 1000 < PLAY_LOG_SKIP_MS) {
            recordSkipEvent(prev.songId, Math.round(prev.positionSec * 1000));
          }
          playLogUserSkipAtRef.current = null;
        } else if (nearEnd) {
          recordCompleteEvent(prev.songId, Math.round(prev.positionSec * 1000));
        }
      } else if (prev.songId && prev.songId === songId) {
        // 同じ曲で位置が終端近くから頭に戻った = リピートで最後まで再生。
        if (nearEnd && positionSec < PLAY_LOG_END_MARGIN_SEC) {
          if (!userSkipped) {
            recordCompleteEvent(prev.songId, Math.round(prev.positionSec * 1000));
          }
          playLogUserSkipAtRef.current = null;
        }
      }
      playLogPrevRef.current = { songId, positionSec, durationSec };
    },
    [],
  );

  /** ユーザーの「次へ/前へ」操作の印を付ける (再生ログの skip 判定用)。
   * 記録そのものは曲の切り替わりを観測したときに行う
   * (「前へ」は同曲の頭出しになる場合があり、そのときは skip ではないため)。 */
  const markPlayLogUserSkip = useCallback(() => {
    playLogUserSkipAtRef.current = Date.now();
  }, []);

  // マウント後に localStorage を読む (SSR とのハイドレーション不一致を防ぐ)。
  useEffect(() => {
    setGeom(loadMiniGeom());
    setUserVolume(loadUserVolume());
    setDuckInGames(loadDuck());
    setLyricsOpen(loadLyricsFloatOpen());
    // スリープタイマー (M-6+): リロード後も継続する。期限切れ・不正値は
    // loadSleepTimerEnd が破棄して null を返す。
    setSleepEndMs(loadSleepTimerEnd(localStorage, Date.now()));
    setMounted(true);
    // 進捗・時刻の表示は MusicProgress の子が自己購読する。ここでは
    // 状態の追従と再生ログの観測だけを行い、同値では再描画しない。
    const refresh = () => {
      const timesNow = getIllitPlayerTimes();
      const st = getIllitPlayerState();
      setPlayer((prev) => (samePlayerState(prev, st) ? prev : st));
      if (st.songId) {
        lastQueueRef.current = { ids: st.queue, index: st.queueIndex, songId: st.songId };
      }
      // どのページで聴いても履歴に記録する (おすすめ・よく聴く順・
      // 最近再生した曲の元。/music を開いていない間の再生も記録される)。
      if (st.playing && st.songId && lastRecordedRef.current !== st.songId) {
        lastRecordedRef.current = st.songId;
        recordMusicPlay(st.songId);
        // 再生ログ (M-4): 曲が変わって再生が始まった。
        recordPlayEvent(st.songId);
      }
      // 再生ログ (M-4): 曲の遷移から skip / complete を判定する。
      observePlayLogTransition(st.songId ?? null, timesNow.positionSec, timesNow.durationSec);
      const autoplay = isIllitAutoplayActive();
      setAutoplayActive((prev) => (prev === autoplay ? prev : autoplay));
      // 初回のエンジン状態の読み込みが済んだ (これ以降は player.songId が
      // 確定しているので、丸いボタンの表示判定に使ってよい)。
      setPlayerSynced((prev) => (prev ? prev : true));
    };
    const onPlayer = () => refresh();
    window.addEventListener(ILLIT_PLAYER_EVENT, onPlayer);
    // 進捗の更新は Audio 要素の timeupdate (約 4Hz・再生中のみ) で受ける。
    // 停止中はイベントが来ないため更新も止まる
    // (従来の 500ms ポーリングは廃止。全ページ常駐の毎秒 2 回の再レンダーが無くなる)。
    const unsubscribe = subscribeIllitPlayerProgress(refresh);
    refresh();
    return () => {
      window.removeEventListener(ILLIT_PLAYER_EVENT, onPlayer);
      unsubscribe();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // スリープタイマー (M-6+): 1 秒ごとに残り時間を更新し、時間切れで
  // 明示停止する (stopIllitBgm(true) = ユーザー明示停止と同じ流儀。
  // 自動再開も抑止される)。停止したらタイマーは自動でオフになる。
  useEffect(() => {
    if (sleepEndMs === null) return;
    const id = window.setInterval(() => {
      const now = Date.now();
      setSleepNowMs(now);
      if (now >= sleepEndMs) {
        window.clearInterval(id);
        stopIllitBgm(true);
        clearSleepTimerEnd(localStorage);
        setSleepEndMs(null);
        setSleepMenuOpen(false);
        setSleepEndedFlash(true);
        window.setTimeout(() => setSleepEndedFlash(false), 4000);
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [sleepEndMs]);

  // ページ移動時に歌詞フロートの開閉を localStorage から同期する
  // (/music ページのフロートと開閉状態を共有するため)。
  useEffect(() => {
    if (!mounted) return;
    setLyricsOpen(loadLyricsFloatOpen());
  }, [pathname, mounted]);

  // ゲーム中のダッキング (エンジンは触らず、音量だけを変える)。
  // 小さくした音量をそのまま保存するとユーザーの音量が上書きされるため、
  // ユーザーの音量は別キー (USER_VOLUME_KEY) で管理し、エンジンへの
  // 適用値だけを切り替える。/games を離れたら元の音量に戻す。
  useEffect(() => {
    if (!mounted) return;
    duckedRef.current = ducked;
    // 2026-12-13 日次 #14: ダッキング適用値は保存しない (保存すると
    // リロードで二重に下がる)。通常音量に戻すときだけ保存する。
    setIllitBgmVolume(ducked ? userVolume * DUCK_FACTOR : userVolume, {
      persist: !ducked,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname, duckInGames, userVolume, mounted]);

  // /music の音量スライダー等、他所で音量が変わったときの追従。
  // ダッキング中は適用値 (小さくした音量) が飛んでくるため無視する。
  useEffect(() => {
    // 2026-12-13 日次 #14: リスナーは常時登録する。従来は mounted 時に
    // ダッキング中だと未登録のままになり、ゲームを離れても他所の
    // 音量変更に追従しなかった (ダッキング中の無視は内側で判定)。
    if (!mounted) return;
    const onPlayer = () => {
      if (duckedRef.current) return;
      const v = getIllitPlayerState().volume;
      setUserVolume((prev) => {
        if (Math.abs(prev - v) < 0.001) return prev;
        saveUserVolume(v);
        return v;
      });
    };
    window.addEventListener(ILLIT_PLAYER_EVENT, onPlayer);
    return () => window.removeEventListener(ILLIT_PLAYER_EVENT, onPlayer);
  }, [mounted]);

  const changeUserVolume = useCallback((v: number) => {
    const clamped = Math.min(1, Math.max(0, v));
    if (clamped > 0) prevVolumeRef.current = clamped;
    saveUserVolume(clamped);
    setUserVolume(clamped);
  }, []);

  const toggleMute = useCallback(() => {
    if (userVolume > 0) {
      prevVolumeRef.current = userVolume;
      changeUserVolume(0);
    } else {
      changeUserVolume(prevVolumeRef.current > 0 ? prevVolumeRef.current : 1);
    }
  }, [userVolume, changeUserVolume]);

  /** 停止中の再生を再開する (キューが残っていればそこから、なければ最後の
   * キューから、それもなければ全曲キューから。/music のプレイヤーバーと同じ方式)。
   * Media Session の play ハンドラからも呼ぶ。 */
  const resumePlay = useCallback(() => {
    // 止めた曲がエンジンに残っていればデコード済みバッファから即再開する。
    if (resumeIllitBgmUser()) return;
    const st = getIllitPlayerState();
    // エンジンにキューが残っていればそこから、なければ最後に再生した
    // キューから、それもなければ全曲キューから再生する。
    if (st.songId && st.queue.length > 0) {
      playIllitQueue(st.queue, st.queueIndex);
      return;
    }
    const last = lastQueueRef.current;
    if (last.songId && last.ids.length > 0) {
      playIllitQueue(last.ids, last.index);
      return;
    }
    // 2026-12-13 日次 #6: リロード直後 (エンジンにも lastQueueRef にも
    // 無い) は保存済みキューを優先する。fromStart を付けないので
    // 曲ごとの記憶位置から再開する (全曲の先頭に戻さない)。
    const snapshot = loadMusicQueueSnapshot();
    if (snapshot && snapshot.orderIds.length > 0) {
      playIllitQueue(snapshot.orderIds, snapshot.currentPos);
      return;
    }
    const ids = playableBgmSongIds();
    // キューも履歴も無い状態からの新規再生なので、曲は頭から始める
    // (fromStart: true)。1・2番目の分岐は一時停止からの再開なので付けない。
    if (ids.length > 0) playIllitQueue(ids, 0, { fromStart: true });
  }, []);

  /** 再生 / 一時停止 (/music のプレイヤーバーと同じ方式)。 */
  const togglePlay = useCallback(() => {
    const st = getIllitPlayerState();
    if (st.playing) {
      pauseIllitBgm();
      return;
    }
    resumePlay();
  }, [resumePlay]);

  // 今の曲 (Media Session のメタデータ用。純粋な静的参照なので
  // early return より前で求めてよい)。
  const currentSong = player.songId ? getMusicSong(player.songId) ?? null : null;
  const artist = currentSong ? getMusicArtist(currentSong.artist) : null;
  const songTitle = currentSong
    ? `${currentSong.title} — ${artist ? artist.name : ""}`
    : null;

  // Media Session 対応: ロック画面・通知欄・イヤホン・メディアキーからの
  // 再生 / 一時停止 / 前の曲 / 次の曲 / シークと、曲情報の OS 表示。
  // 再生エンジンは触らず、ここのコールバック経由で操作するだけ。
  const mediaTrack = useMemo<MusicMediaSessionTrack | null>(() => {
    if (!currentSong) return null;
    return {
      title: currentSong.title,
      artist: artist ? artist.name : "",
      album: currentSong.album,
      artworkSrc: currentSong.cover ?? null,
    };
  }, [currentSong, artist]);
  const mediaControls = {
    play: resumePlay,
    pause: () => {
      if (getIllitPlayerState().playing) pauseIllitBgm();
    },
    next: () => {
      markPlayLogUserSkip();
      nextIllitSong();
    },
    prev: () => {
      markPlayLogUserSkip();
      prevIllitSong();
    },
    seekTo: (sec: number) => {
      const t = getIllitPlayerTimes();
      if (t.durationSec > 0) seekIllitBgmToRatio(sec / t.durationSec);
    },
    seekBy: (delta: number) => seekIllitBgmBySeconds(delta),
  };

  // Discord風アクティビティ表示: 再生中の曲を「🎵 ○○を聴いている」として公開する。
  // 停止・曲なしのときは消す。アンマウント時も消す。
  useEffect(() => {
    setActivitySource(
      "music",
      player.playing && currentSong
        ? { type: "listening", label: currentSong.title, detail: artist ? artist.name : undefined }
        : null
    );
    return () => setActivitySource("music", null);
  }, [player.playing, currentSong, artist]);


  const onPointerDown = (e: React.PointerEvent) => {
    // ボタン・スライダー・進捗バーからのドラッグ開始は無視する。
    if ((e.target as HTMLElement).closest("button, input, [data-nodrag]")) return;
    e.preventDefault();
    dragRef.current = { startX: e.clientX, startY: e.clientY, startGeom: geomRef.current };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const next: MiniGeom = {
      ...drag.startGeom,
      x: Math.min(Math.max(drag.startGeom.x + e.clientX - drag.startX, -240), Math.max(8, vw - 80)),
      y: Math.min(Math.max(drag.startGeom.y + e.clientY - drag.startY, 0), Math.max(0, vh - 48)),
    };
    setGeom(next);
  };

  const onPointerUp = () => {
    if (!dragRef.current) return;
    dragRef.current = null;
    saveMiniGeom(geomRef.current);
  };

  const toggleCollapsed = () => {
    setGeom((prev) => {
      const next = { ...prev, collapsed: !prev.collapsed };
      saveMiniGeom(next);
      return next;
    });
  };

  const toggleDuck = () => {
    const next = !duckInGames;
    setDuckInGames(next);
    saveDuck(next);
  };

  /** スリープタイマーを設定する (再生中のみ呼ぶ)。 */
  const setSleepTimer = (minutes: number) => {
    const end = computeSleepTimerEndMs(minutes, Date.now());
    saveSleepTimerEnd(end, localStorage);
    setSleepEndMs(end);
    setSleepNowMs(Date.now());
    setSleepMenuOpen(false);
  };

  /** スリープタイマーをオフにする。 */
  const cancelSleepTimer = () => {
    clearSleepTimerEnd(localStorage);
    setSleepEndMs(null);
    setSleepMenuOpen(false);
  };

  const openLyrics = () => {
    setLyricsOpen(true);
    saveLyricsFloatOpen(true);
  };

  const closeLyrics = () => {
    setLyricsOpen(false);
    saveLyricsFloatOpen(false);
  };

  if (!mounted || typeof document === "undefined") return null;

  // 折りたたみ時の丸いボタンの表示条件 (2026-11-24: 曲なし・停止後も
  // ずっと表示されて邪魔、というユーザー報告の修正)。
  // `player.songId !== null` = 再生中 + 一時停止中 (一時停止は曲・キュー・
  // 再生位置を保持したセッション継続中で、ここの再開が唯一の再開手段
  // なので残す。`playing` のみにすると一時停止のたびに消えてしまう)。
  // 明示停止ではエンジンが songId を null にするので表示も消える。
  // playerSynced が false (初回 refresh 前) の間は従来通り表示し、
  // リロード復帰の完了前にボタンが一瞬消えるちらつきを防ぐ。
  // 展開パネルはユーザーが明示的に開いているものなので条件を付けない。
  const showRoundButton = !playerSynced || player.songId !== null;

  // スリープタイマー (M-6+): 残り時間と設定可否。停止中は設定できない
  // (設定済みのときだけオフにできるよう、ボタンは有効のままにする)。
  const sleepRemainingMs = sleepEndMs === null ? 0 : remainingSleepMs(sleepEndMs, sleepNowMs);
  const sleepCanSet = player.playing || sleepEndMs !== null;

  const body = geom.collapsed ? (
    // 折りたたみ時は丸いボタンだけ (邪魔にならない)。曲がないときは
    // ボタン自体を出さず、ミニプレイヤー全体が消える
    // (/music から曲を選べばまた出る)。
    showRoundButton ? (
    <button
      onClick={(e) => {
        toggleCollapsed();
        blurAfter(e);
      }}
      className="w-12 h-12 rounded-full border border-app bg-primary shadow-xl flex items-center justify-center"
      style={artist ? { background: artist.color } : undefined}
      title={player.playing ? `再生中: ${songTitle ?? ""} (タップで開く)` : "音楽プレイヤーを開く"}
      aria-label="音楽プレイヤーを開く"
    >
      <Music2 size={22} className="text-white shrink-0" />
      {player.playing && (
        <span className="absolute -top-0.5 -right-0.5 w-3 h-3 rounded-full bg-green-500 border-2 border-[var(--bg-primary)]" />
      )}
    </button>
    ) : null
  ) : (
    // overflow-hidden は付けない: 上に開くスリープメニューがパネル上端で切れて押せなくなるため。
    <div className="w-[320px] max-w-[calc(100vw-32px)] rounded-xl border border-app bg-primary shadow-xl">
      {/* 1行目: 曲情報 + 再生/停止 + 折りたたみ */}
      <div className="flex items-center gap-2 px-2.5 pt-2">
        <div
          className="w-9 h-9 rounded-lg shrink-0 relative overflow-hidden flex items-center justify-center text-white font-bold"
          style={currentSong ? jacketStyle(currentSong.id) : { background: artist ? artist.color : "var(--bg-tertiary)" }}
        >
          {currentSong?.cover ? (
            <CoverImage src={currentSong.cover} alt={currentSong.title} className="absolute inset-0 w-full h-full object-cover" />
          ) : (
            <Music2 size={18} className="text-white shrink-0" />
          )}
        </div>
        <button
          className="flex-1 min-w-0 text-left"
          onClick={(e) => {
            // 曲名タップはフルスクリーン再生を開く (P1-3)。
            // /music へはフルスクリーン画面下のリンクから行ける。
            setNowPlayingMode("player");
            setNowPlayingOpen(true);
            blurAfter(e);
          }}
          title="フルスクリーンで開く"
          aria-label="フルスクリーンで開く"
        >
          <span className="block text-[13px] font-bold truncate">
            {currentSong ? currentSong.title : "まだ曲がありません"}
            {currentSong?.audioFile && (
              <span className="ml-1.5 text-[11px] font-bold bg-[var(--accent)]/15 text-[var(--accent)] px-1.5 py-0.5 rounded-full whitespace-nowrap">
                {player.quality}
              </span>
            )}
          </span>
          <span className="block text-[11px] text-muted truncate">
            {currentSong ? (
              <>
                {artist ? artist.name : ""} ・ <MusicTimeLabel />
              </>
            ) : (
              "タップでフルスクリーン"
            )}
          </span>
        </button>
        <button
          onClick={(e) => {
            togglePlay();
            blurAfter(e);
          }}
          className="w-9 h-9 rounded-full bg-[var(--accent)] text-white flex items-center justify-center shrink-0"
          title={player.playing ? "一時停止" : "再生"}
          aria-label={player.playing ? "一時停止" : "再生"}
        >
          {player.playing ? <Pause size={18} /> : <Play size={18} className="ml-0.5" />}
        </button>
        <button
          onClick={(e) => {
            toggleCollapsed();
            blurAfter(e);
          }}
          className="btn !px-1.5 !py-1 shrink-0"
          title="小さくする"
          aria-label="プレイヤーを小さくする"
        >
          <ChevronDown size={15} />
        </button>
      </div>
      {/* 2行目: 前へ / 次へ / 進捗バー / ミュート / 音量 / 歌詞 */}
      <div className="flex items-center gap-1 px-2.5 py-2">
        <button
          onClick={(e) => {
            markPlayLogUserSkip();
            prevIllitSong();
            blurAfter(e);
          }}
          className="btn !px-1.5 !py-1 shrink-0"
          title="前の曲"
          aria-label="前の曲"
        >
          <SkipBack size={15} />
        </button>
        <button
          onClick={(e) => {
            markPlayLogUserSkip();
            nextIllitSong();
            blurAfter(e);
          }}
          className="btn !px-1.5 !py-1 shrink-0"
          title="次の曲"
          aria-label="次の曲"
        >
          <SkipForward size={15} />
        </button>
        <button
          onClick={(e) => {
            setIllitShuffle(!player.shuffle);
            blurAfter(e);
          }}
          className={`btn !px-1.5 !py-1 shrink-0 ${player.shuffle ? "bg-[var(--accent)]/15 font-bold" : ""}`}
          title="シャッフル"
          aria-label="シャッフル"
          aria-pressed={player.shuffle}
        >
          <Shuffle size={15} />
        </button>
        <button
          onClick={(e) => {
            cycleIllitRepeat();
            blurAfter(e);
          }}
          className={`btn !px-1.5 !py-1 shrink-0 ${player.repeat !== "off" ? "bg-[var(--accent)]/15 font-bold" : ""}`}
          title={player.repeat === "all" ? "すべて繰り返し" : player.repeat === "one" ? "1曲繰り返し" : "繰り返しなし"}
          aria-label="繰り返し"
        >
          {player.repeat === "one" ? <Repeat1 size={15} /> : <Repeat size={15} />}
        </button>
        {/* キュー一覧 (P1-2)。 */}
        <button
          onClick={(e) => {
            setQueueOpen((v) => !v);
            blurAfter(e);
          }}
          className={`btn !px-1.5 !py-1 shrink-0 ${queueOpen ? "bg-[var(--accent)]/15 font-bold" : ""}`}
          title="キュー一覧を見る"
          aria-label="キュー一覧を見る"
          aria-pressed={queueOpen}
        >
          <ListMusic size={15} />
        </button>
        {/* スリープタイマー (M-6+)。再生中のみ設定可 (停止中は無効)。 */}
        <div className="relative shrink-0" data-nodrag>
          <button
            onClick={(e) => {
              setSleepMenuOpen((v) => !v);
              blurAfter(e);
            }}
            disabled={!sleepCanSet}
            className={`btn !px-1.5 !py-1 shrink-0 ${sleepEndMs !== null ? "bg-[var(--accent)]/15 font-bold" : ""}`}
            title={
              sleepEndMs !== null
                ? `スリープタイマー: あと ${formatSleepRemaining(sleepRemainingMs)} で停止`
                : player.playing
                  ? "スリープタイマー"
                  : "再生中に設定できます"
            }
            aria-label="スリープタイマー"
            aria-pressed={sleepMenuOpen}
          >
            <Clock size={15} />
          </button>
          {sleepMenuOpen && (
            <>
              <button
                aria-hidden
                tabIndex={-1}
                className="fixed inset-0 z-10 cursor-default bg-transparent border-0 p-0"
                onClick={() => setSleepMenuOpen(false)}
              />
              <div className="absolute bottom-full right-0 mb-1 z-20 w-40 max-h-[min(60dvh,320px)] overflow-y-auto overscroll-contain rounded-lg border border-app bg-primary shadow-xl p-1.5">
                <div className="px-1.5 pb-1 text-[11px] font-bold">スリープタイマー</div>
                {sleepEndMs !== null && (
                  <div className="px-1.5 pb-1 text-[11px] text-muted">
                    あと {formatSleepRemaining(sleepRemainingMs)} で停止
                  </div>
                )}
                {SLEEP_TIMER_OPTIONS_MINUTES.map((m) => (
                  <button
                    key={m}
                    onClick={(e) => {
                      setSleepTimer(m);
                      blurAfter(e);
                    }}
                    className="btn !justify-start w-full !px-2 !py-1 text-[12px]"
                  >
                    {m}分後に停止
                  </button>
                ))}
                {sleepEndMs !== null && (
                  <button
                    onClick={(e) => {
                      cancelSleepTimer();
                      blurAfter(e);
                    }}
                    className="btn !justify-start w-full !px-2 !py-1 text-[12px]"
                  >
                    オフにする
                  </button>
                )}
              </div>
            </>
          )}
        </div>
        {/* 残り時間表示 (設定中のみ、1 秒ごとに更新)。 */}
        {sleepEndMs !== null && (
          <span className="text-[11px] font-bold shrink-0" title="スリープタイマー残り時間">
            {formatSleepRemaining(sleepRemainingMs)}
          </span>
        )}
        {/* タイマー終了の表示 (4 秒で消える)。 */}
        {sleepEndedFlash && (
          <span className="text-[11px] font-bold text-[var(--accent)] shrink-0">タイマー終了</span>
        )}
        <MusicProgressBar
          className="flex-1 h-4 flex items-center cursor-pointer min-w-0"
          trackClassName="w-full h-1.5 rounded-full bg-tertiary overflow-hidden"
          title="タップでシーク"
          stopPointerDown
        />
        <button
          onClick={(e) => {
            toggleMute();
            blurAfter(e);
          }}
          className="btn !px-1.5 !py-1 shrink-0"
          title={userVolume > 0 ? "ミュート" : "ミュート解除"}
          aria-label={userVolume > 0 ? "ミュート" : "ミュート解除"}
        >
          {userVolume > 0 ? <Volume2 size={15} /> : <VolumeX size={15} />}
        </button>
        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={userVolume}
          onChange={(e) => changeUserVolume(parseFloat(e.target.value))}
          onPointerDown={(e) => e.stopPropagation()}
          className="w-16 shrink-0"
          aria-label="音量"
        />
        {/* 歌詞ボタン (/music ではページ側の歌詞ボタンがあるため隠す)。 */}
        {pathname !== "/music" && (
          <button
            onClick={(e) => {
              openLyrics();
              blurAfter(e);
            }}
            className="btn !px-1.5 !py-1 shrink-0"
            title="歌詞を表示"
            aria-label="歌詞を表示"
          >
            <ScrollText size={15} />
          </button>
        )}
        {/* MV ボタン (MV がある曲だけ。1 タップで MV モーダルを開く)。 */}
        {currentSong && hasMv(currentSong.id) && (
          <button
            onClick={(e) => {
              setMvSong(currentSong);
              blurAfter(e);
            }}
            className="btn !px-1.5 !py-1 shrink-0"
            title="MVを観る"
            aria-label="MVを観る"
          >
            <Clapperboard size={15} />
          </button>
        )}
      </div>
      {/* 自動再生で続けているときの表示 (オフにするボタン付き)。 */}
      {autoplayActive && (
        <div className="flex items-center gap-2 px-2.5 pb-2">
          <span className="text-[11px] font-bold text-[var(--accent)]">自動再生で続けています</span>
          <button
            onClick={(e) => {
              setMusicAutoplayEnabled(false);
              setAutoplayActive(false);
              blurAfter(e);
            }}
            className="btn !px-2 !py-0.5 shrink-0 text-[11px] ml-auto"
            title="自動再生をオフにする"
          >
            オフにする
          </button>
        </div>
      )}
      {/* ゲーム中だけ: ダッキングの表示・切り替え */}
      {inGames && (
        <div className="flex items-center gap-2 px-2.5 pb-2">
          <span className="text-[11px] text-muted">
            {ducked ? "ゲーム中は小さく鳴らしています" : "ゲーム中もそのままの音量で鳴らしています"}
          </span>
          <button
            onClick={(e) => {
              toggleDuck();
              blurAfter(e);
            }}
            className="btn !px-2 !py-0.5 shrink-0 text-[11px] ml-auto"
            aria-pressed={duckInGames}
            title={duckInGames ? "ゲーム中の小音量をオフにする" : "ゲーム中の小音量をオンにする"}
          >
            {duckInGames ? "小音量: オン" : "小音量: オフ"}
          </button>
        </div>
      )}
    </div>
  );

  return createPortal(
    <>
      <div
        // 2026-12-13 日次 #低a: フルスクリーン再生/MV モーダル (z-50)
        // より下、モバイルナビ (45)・投稿FAB (46) より上にする。
        className="fixed z-[49] select-none"
        style={{ left: geom.x, top: geom.y, touchAction: "none" }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        role="region"
        aria-label="音楽ミニプレイヤー"
      >
        {body}
      </div>
      {/* 歌詞フロート (/music ではページ側のものを使うため、ここでは出さない)。 */}
      {pathname !== "/music" && lyricsOpen && (
        <LyricsFloatLive
          open={lyricsOpen}
          onClose={closeLyrics}
          songId={currentSong?.id ?? null}
          songTitle={songTitle}
          hasAudioFile={!!currentSong?.audioFile}
        />
      )}
      {/* キュー一覧 (P1-2。ミニプレイヤーの「キュー」ボタンから開く小窓)。 */}
      {queueOpen && <MusicQueuePanel variant="popover" onClose={() => setQueueOpen(false)} />}
      {/* フルスクリーン再生 (P1-3。モーダル)。 */}
      {nowPlayingOpen && (
      <MusicNowPlaying
        open={nowPlayingOpen}
        initialMode={nowPlayingMode}
        onClose={() => setNowPlayingOpen(false)}
        onOpenMv={(s) => {
          setNowPlayingOpen(false);
          setMvSong(s);
        }}
      />
      )}
      {/* MV プレイヤー (ミニプレイヤーの MV ボタンから開く。連続再生付き。
          開いている間だけマウントし、コードも遅延読み込みする)。 */}
      {mvSong && (
        <MvPlayer song={mvSong} onClose={() => setMvSong(null)} playlist={mvSongs} onSongChange={setMvSong} />
      )}
      {/* Media Session の位置更新は小さい子に閉じ込める (全体を再描画しない)。 */}
      <MiniMediaSession track={mediaTrack} playing={player.playing} controls={mediaControls} />
    </>,
    document.body,
  );
}
