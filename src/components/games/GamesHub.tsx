"use client";
// ゲームハブ (/games)。ミニゲーム集 + 戦績・実績 + 全体ランキング + デイリーチャレンジ + ゲームまとめ + オンライン対戦。
// - 各ゲームは next/dynamic で遊ぶときだけ読み込む (初期表示を軽く保つ)
// - 戦績・XP・実績は localStorage のみ (src/lib/gameStats.ts)。全体ランキングはサーバー保存 (GameResult)
// - 開いているタブ/ゲームは URL のハッシュ (#minesweeper, #ranking, #leaderboard, #matome, #fighter-online) に反映する
import { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import {
  ArrowLeft, Blocks, Bomb, Brain, CalendarCheck, CircleDot, Crosshair, Crown, Flame, Flag, Gamepad2, Hash, LayoutGrid, Loader2, MousePointerClick,
  ChevronDown, ChevronUp, Maximize, Minimize, Music, Newspaper, Play, RefreshCw, Spade, Star, Swords, Target, Trophy, User, Users, Wifi, Worm, type LucideIcon,
} from "lucide-react";
import {
  ACHIEVEMENTS, GAME_KEYS, GAME_LABELS, dailyGame, levelFromXp, loadStats, rankTitle, resetServerResults, resetStats,
  subscribeGameResult, subscribeGameStats, type GameKey, type GameStats,
} from "@/lib/gameStats";
import { getMusicSong } from "@/lib/musicLibrary";
import { setActivitySource } from "@/lib/activity";
import { shouldHandleFighterFullscreenKey, useFullscreen } from "@/lib/useFullscreen";
import FullscreenButton from "@/components/FullscreenButton";
import { formatResumeAge, listResumes, RESUME_KEY_PREFIX, type ResumeSummary } from "@/lib/gameResume";
import { bestPeekLabel } from "@/lib/gameCraft";
import {
  loadFavoriteGames, moveFavoriteId, saveFavoriteGames, sortByFavorites, toggleFavoriteId,
  type FavoriteSource,
} from "@/lib/gameFavorites";
// D-07 (2026-11-26 UI監査): スマッシュ対戦カードのキービジュアル (既存の公式レンダー3キャラを遅延読み込み)。
import { FighterSmashEmblem } from "./FighterKeyVisual";

const GameLoading = () => (
  <div className="py-16 flex flex-col items-center gap-3 text-sm text-muted">
    <Loader2 size={28} className="animate-spin accent" />
    <span className="animate-pulse font-bold">読み込み中…</span>
    <div className="w-full max-w-md h-40 rounded-2xl bg-white/5 animate-pulse" />
  </div>
);

const TicTacToe = dynamic(() => import("./TicTacToe"), { ssr: false, loading: GameLoading });
const ConnectFour = dynamic(() => import("./ConnectFour"), { ssr: false, loading: GameLoading });
const Reversi = dynamic(() => import("./Reversi"), { ssr: false, loading: GameLoading });
const Game2048 = dynamic(() => import("./Game2048"), { ssr: false, loading: GameLoading });
const Minesweeper = dynamic(() => import("./Minesweeper"), { ssr: false, loading: GameLoading });
const Memory = dynamic(() => import("./Memory"), { ssr: false, loading: GameLoading });
const GameMatome = dynamic(() => import("./GameMatome"), { ssr: false, loading: GameLoading });
// 新規: スマブラ風対戦の基盤 / クリッカー (どちらも重いので必要時のみ読む)
const FighterGame = dynamic(() => import("./FighterGame"), { ssr: false, loading: GameLoading });
const ClickerGame = dynamic(() => import("./ClickerGame"), { ssr: false, loading: GameLoading });
// オンライン対戦 (別エージェントが作成する FighterOnline.tsx) / 全体ランキング
const FighterOnline = dynamic(() => import("./FighterOnline"), { ssr: false, loading: GameLoading });
// ファイターのタイトル画面 (モード選択: ローカル / オンライン / トレーニング)
const FighterTitleScreen = dynamic(() => import("./FighterTitleScreen"), { ssr: false, loading: GameLoading });
const Leaderboard = dynamic(() => import("./Leaderboard"), { ssr: false, loading: GameLoading });
// 新規 3 本: ソリティア / 蛇ゲーム / マリオブラザーズ
const Solitaire = dynamic(() => import("./Solitaire"), { ssr: false, loading: GameLoading });
const Snake = dynamic(() => import("./Snake"), { ssr: false, loading: GameLoading });
const MarioBros = dynamic(() => import("./MarioBros"), { ssr: false, loading: GameLoading });
// 新規: スーパーマリオブラザーズ3風 (ゴールボックス・ルーレットカード)
const MarioBros3 = dynamic(() => import("./MarioBros3"), { ssr: false, loading: GameLoading });
// 新規: マリオ協力プレイのロビー (部屋作成・コード参加・?marioCoop= 自動参加)
const MarioCoopLobby = dynamic(() => import("./MarioCoopLobby"), { ssr: false, loading: GameLoading });
// 新規: リズムゲーム (5 レーン・原曲音源)
const RhythmGame = dynamic(() => import("./RhythmGame"), { ssr: false, loading: GameLoading });
// 新規: リズム対戦 (曲を出し合って 2 人で叩く・10 コンボで妨害)
const RhythmVersus = dynamic(() => import("./RhythmVersus"), { ssr: false, loading: GameLoading });
// 新規: フォートナイト風 3D バトルロイヤル
const FortniteGame = dynamic(() => import("./FortniteGame"), { ssr: false, loading: GameLoading });
// 新規: 卓球 (本体チームの TableTennis.tsx・default export)。
// 読み込みに失敗したとき (チャンク読み込み失敗など) は準備中の表示に
// フォールバックする (ファイル自体は本体チームが着地済み)。
const TableTennisMissing = () => (
  <div className="card py-10 text-center space-y-2">
    <p className="font-bold">卓球はただいま準備中です</p>
    <p className="text-sm text-muted">本体チームが作成中です。もうしばらくお待ちください。</p>
  </div>
);
const TableTennis = dynamic(
  () => import("./TableTennis").catch(() => ({ default: TableTennisMissing })),
  { ssr: false, loading: GameLoading },
);
// 新規: テトリス (エンジン班の TetrisEngine + UI・配線班の TetrisGame)。
const TetrisGame = dynamic(() => import("./TetrisGame"), { ssr: false, loading: GameLoading });

type GameInfo = { id: GameKey; title: string; desc: string; players: string; solo: boolean; icon: LucideIcon; light?: boolean; tile: string };

const GAMES: GameInfo[] = [
  { id: "tictactoe", title: "三目並べ", desc: "3×3のマスに ○× を並べる、定番の対戦ゲーム", players: "CPU対戦(3段階)・2人対戦", solo: false, icon: Hash, tile: "bg-violet-500/20 text-violet-400" },
  { id: "connectfour", title: "四目並べ", desc: "コマを落として4つ並べる、頭脳戦の対戦ゲーム", players: "CPU対戦(3段階)・2人対戦", solo: false, icon: CircleDot, tile: "bg-sky-500/20 text-sky-400" },
  { id: "reversi", title: "リバーシ", desc: "石をひっくり返して陣地を奪う、奥深い対戦ゲーム", players: "CPU対戦(3段階)・2人対戦", solo: false, icon: RefreshCw, tile: "bg-emerald-500/20 text-emerald-400" },
  { id: "game2048", title: "2048", desc: "数字を合体させて2048を目指す、ひとり用パズル", players: "ひとり用", solo: true, icon: LayoutGrid, light: true, tile: "bg-amber-500/20 text-amber-400" },
  { id: "minesweeper", title: "マインスイーパー", desc: "地雷を避けて全部のマスを開く、定番の推理パズル", players: "ひとり用・3難易度", solo: true, icon: Bomb, tile: "bg-rose-500/20 text-rose-400" },
  { id: "memory", title: "神経衰弱", desc: "同じ絵柄のペアを最短で見つける、記憶力ゲーム", players: "ひとり用・3難易度", solo: true, icon: Brain, tile: "bg-pink-500/20 text-pink-400" },
  { id: "fighter", title: "スマッシュ対戦", desc: "ダメージを蓄積させてふっとばせ。ストック制の対戦アクション", players: "CPU対戦(3段階)・2人対戦", solo: false, icon: Swords, tile: "bg-red-500/20 text-red-400" },
  { id: "clicker", title: "クリッカー", desc: "クリックで稼いで施設を増やす、放置もできる生産ゲーム", players: "ひとり用・自動保存", solo: true, icon: MousePointerClick, tile: "bg-yellow-500/20 text-yellow-300" },
  { id: "solitaire", title: "ソリティア", desc: "カードを並び替えて4つの組札を完成させる、定番のひとり用カードゲーム", players: "ひとり用", solo: true, icon: Spade, tile: "bg-teal-500/20 text-teal-400" },
  { id: "snake", title: "蛇ゲーム", desc: "エサを食べて長くなれ。壁と自分の体に気をつけて", players: "ひとり用・3段階の速さ", solo: true, icon: Worm, tile: "bg-lime-500/20 text-lime-400" },
  { id: "mario", title: "マリオブラザーズ", desc: "走って跳んで敵を踏んで、旗を目指す横スクロールアクション", players: "ひとり用・3ステージ", solo: true, icon: Flag, tile: "bg-orange-500/20 text-orange-400" },
  { id: "mario3", title: "スーパーマリオブラザーズ3風", desc: "ゴールは四角い箱！ルーレットでカードを当てて、3枚そろえてボーナス。タヌキマリオはしっぽ攻撃", players: "ひとり用・9ステージ", solo: true, icon: Flag, tile: "bg-amber-500/20 text-amber-400" },
  { id: "rhythm", title: "リズムゲーム", desc: "ILLIT・aespa・H2H・IVE・NewJeansの原曲で叩く5レーンノーツゲーム", players: "ひとり用・4難易度", solo: true, icon: Music, tile: "bg-fuchsia-500/20 text-fuchsia-400" },
  { id: "rhythm-versus", title: "リズム対戦", desc: "曲を出し合って2人で叩く対戦。10コンボで相手の盤面をすこし妨害できる", players: "2人対戦・4難易度", solo: false, icon: Swords, tile: "bg-fuchsia-500/20 text-fuchsia-300" },
  { id: "fortnite", title: "フォートナイト", desc: "バスから降下して武器と建築で戦う、100人のバトルロイヤル。最後の1人を目指せ", players: "ひとり用・100人バトルロイヤル", solo: true, icon: Crosshair, tile: "bg-indigo-500/20 text-indigo-400" },
  { id: "tabletennis", title: "卓球", desc: "スピンをかけて打ち合う、11点先取の卓球。CPU戦とオンライン対戦あり", players: "CPU対戦・オンライン対戦", solo: false, icon: Target, tile: "bg-green-500/20 text-green-400" },
  { id: "tetris", title: "テトリス", desc: "ブロックをそろえて消す、定番の落ちものパズル", players: "ひとり用・オンライン対戦", solo: false, icon: Blocks, tile: "bg-cyan-500/20 text-cyan-400" },
];

type Tab = "play" | "ranking" | "leaderboard" | "matome";

// 途中再開に対応しているゲーム (チケット cmwvfuu1e)。
// 2048・マインスイーパー・神経衰弱・蛇ゲーム: 状態が JSON 化しやすいため。
const RESUMABLE_GAME_IDS: GameKey[] = ["game2048", "minesweeper", "memory", "snake"];

// ハブ側のフルスクリーンボタンを出すゲーム (B班 2026-11-26)。
// フォートナイト・リズム (・対戦)・マリオ・スマブラ・クリッカーは自前ボタン
// を持つためハブ側は出さない (二重ボタン防止)。mario3 は自前ボタンが無い
// ため小ゲーム扱いに含める。
const HUB_FULLSCREEN_GAME_IDS: GameKey[] = [
  "tictactoe", "connectfour", "reversi", "game2048", "minesweeper",
  "memory", "solitaire", "snake", "mario3", "tetris",
  // 2026-12-15: 卓球・リズム対戦は自前ボタンが無く全画面にできなかった。
  "tabletennis", "rhythm-versus",
];

function parseHash(): { tab: Tab; game: GameKey | null; online: boolean; rhythmSongId: string | null; fighterTitle: boolean } {
  if (typeof window === "undefined") return { tab: "play", game: null, online: false, rhythmSongId: null, fighterTitle: false };
  const h = window.location.hash.replace(/^#/, "");
  if (h === "ranking" || h === "matome" || h === "leaderboard") return { tab: h, game: null, online: false, rhythmSongId: null, fighterTitle: false };
  // #fighter / #fighter-online はどちらもタイトル画面を開く (モード選択はタイトル画面に任せる)。
  if (h === "fighter-online") return { tab: "play", game: "fighter", online: true, rhythmSongId: null, fighterTitle: true };
  // アーティストページからの深リンク: #rhythm/<曲ID> でその曲を選んだ状態で開く。
  if (h.startsWith("rhythm/")) {
    const songId = h.slice("rhythm/".length);
    return { tab: "play", game: "rhythm", online: false, rhythmSongId: songId || null, fighterTitle: false };
  }
  if ((GAME_KEYS as string[]).includes(h)) return { tab: "play", game: h as GameKey, online: false, rhythmSongId: null, fighterTitle: h === "fighter" };
  return { tab: "play", game: null, online: false, rhythmSongId: null, fighterTitle: false };
}

function setHash(value: string, push = false) {
  if (typeof window === "undefined") return;
  try {
    const url = `${window.location.pathname}${window.location.search}${value ? `#${value}` : ""}`;
    // 2026-12-06 日次 #7: ゲーム開閉・タブ切替は pushState で履歴に積む
    // (replaceState だとゲーム画面で「戻る」を押したとき一覧に戻らず
    // /games から出てしまう)。ハッシュが変わらない遷移 (例:
    // タイトル画面→ローカル対戦で #fighter のまま) では履歴を積まない。
    if (push && url !== `${window.location.pathname}${window.location.search}${window.location.hash}`) {
      window.history.pushState(null, "", url);
      pushedDepthRef.current += 1;
    } else {
      window.history.replaceState(null, "", url);
    }
  } catch {
    /* noop */
  }
}

// 2026-12-06 日次 #7: この画面で pushState した回数 (初期ロードからの
// 深さ)。ブラウザの「戻る/進む」で hashchange が発火したら 0 に戻す
// (その時点の履歴位置はブラウザが管理するため、closeGame の go(-n)
// が古い深さで戻りすぎるのを防ぐ)。setHash より先に宣言すること
// (モジュール直下の関数宣言は巻き上げられるが ref は巻き上げられない)。
const pushedDepthRef = { current: 0 };
// #1 (2026-12-11 日次スイープ): 初期エントリ自体がゲーム画面だったか
// (深リンク直開き)。closeGame の go(-n) 先がゲーム画面になるため区別する。
const initialDeepLinkRef = { current: false };
// #1: closeGame の go(-n) で初期エントリに戻るとき、hashchange ハンドラに
// タイトル画面の復元をさせないためのフラグ (次の hashchange で消費)。
const ignoreInitialGameHashRef = { current: false };

type Toast = { id: number; text: string; tone: "xp" | "achievement" | "level" | "daily" };

const DIFF_LABEL: Record<"easy" | "normal" | "hard", string> = { easy: "かんたん", normal: "ふつう", hard: "むずかしい" };

/** ベストタイム表示 (60 秒以上は m:ss)。 */
function fmtBestTime(sec: number): string {
  return sec >= 60 ? `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}` : `${sec}秒`;
}

export default function GamesHub() {
  const [tab, setTab] = useState<Tab>("play");
  const [activeId, setActiveId] = useState<GameKey | null>(null);
  const [fighterOnline, setFighterOnline] = useState(false);
  // ファイターのタイトル画面 (モード選択) を表示中かどうか。
  const [fighterTitle, setFighterTitle] = useState(false);
  // タイトル画面で選んだローカルの初期モード (training のときだけ "training")。
  // FighterGame の initialMode (E班が追加する optional prop) に渡す。
  const [fighterInitialMode, setFighterInitialMode] = useState<"cpu" | "two" | "ffa" | "training" | null>(null);
  // V-2706-NEW36: アトラクトモード (デモ対戦) を表示中かどうか。
  const [fighterDemo, setFighterDemo] = useState(false);
  const [marioCoop, setMarioCoop] = useState(false);
  // テトリス招待リンク (?tetrisRoom=CODE) から来たときの部屋コード (B班 2026-12-07)。
  const [tetrisRoomCode, setTetrisRoomCode] = useState<string | null>(null);
  // ハッシュ (#rhythm/<曲ID>) から来たときに最初に選ぶリズムの曲。
  const [rhythmSongId, setRhythmSongId] = useState<string | null>(null);
  const [stats, setStats] = useState<GameStats | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastId = useRef(0);
  const toastTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
  // 途中保存があるゲームの一覧 (ハブの「つづきから」表示用)。
  const [resumes, setResumes] = useState<ResumeSummary[]>([]);
  // お気に入りゲーム (2026-12-15): ☆を付けたゲームが一覧の上に来る。
  // アカウントごとにサーバー保存 (未ログイン時は端末内保存)。
  // favoriteSource が null の間 (読み込み中・取得失敗) は保存しない
  // (サーバーの既存お気に入りを空で上書きしないため)。
  const [favoriteIds, setFavoriteIds] = useState<GameKey[]>([]);
  const [favoriteSource, setFavoriteSource] = useState<FavoriteSource | null>(null);
  useEffect(() => {
    let cancelled = false;
    void loadFavoriteGames(GAMES.map((g) => g.id)).then((loaded) => {
      if (cancelled || !loaded) return;
      setFavoriteIds(loaded.ids as GameKey[]);
      setFavoriteSource(loaded.source);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  const applyFavorites = (next: string[]) => {
    setFavoriteIds(next as GameKey[]);
    if (favoriteSource) saveFavoriteGames(next, favoriteSource);
  };
  // 「つづきから再開」で開いたゲーム (key の付け替えで復元マウントにする)。
  const [resumeRequest, setResumeRequest] = useState<{ id: GameKey; tick: number } | null>(null);
  // 小ゲーム共通フルスクリーン (B班 2026-11-26): Fキーは付けない (各ゲーム
  // の自前フルスクリーンと二重に発火するため。ボタンだけ)。
  const hubGameRef = useRef<HTMLDivElement | null>(null);
  const { isFullscreen: hubFullscreen, isSupported: hubFullscreenSupported, toggle: toggleHubFullscreen } =
    useFullscreen(hubGameRef, { enableFKey: false });
  const showHubFullscreen = activeId !== null && HUB_FULLSCREEN_GAME_IDS.includes(activeId);
  // 2026-12-15: ハブ担当ゲームでも F / Alt+Enter で全画面を切り替える
  // (ボタンだけだとキー操作中に手が止まる)。F を操作に使うゲームは
  // HUB 一覧に無い (リズム単体・フォートナイト等は自前処理) ため競合しない。
  useEffect(() => {
    if (!showHubFullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.metaKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      const isF = !e.altKey && (e.key === "f" || e.key === "F");
      const isAltEnter = e.altKey && (e.code === "Enter" || e.code === "NumpadEnter");
      if (isF || isAltEnter) {
        e.preventDefault();
        toggleHubFullscreen();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showHubFullscreen, toggleHubFullscreen]);
  // ファイター全画面: 対象はこの外枠 (hubGameRef)。タイトル→キャラ
  // セレクト→試合→オンラインを行き来しても解除されない。内側の
  // ボタンも同じ外枠を対象にする (toggleFullscreenFrom)。
  const fighterFullscreen = hubFullscreen && activeId === "fighter";
  // タイトル画面ではファイター本体が未マウントのため、ここで全画面
  // キー (F / Alt+Enter) を受ける。本体マウント中は本体側が受ける
  // (二重に切り替わらないようタイトル表示中だけ有効)。
  useEffect(() => {
    if (activeId !== "fighter" || !fighterTitle) return;
    const onKey = (e: KeyboardEvent) => {
      if (shouldHandleFighterFullscreenKey(e, [])) {
        e.preventDefault();
        toggleHubFullscreen();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeId, fighterTitle, toggleHubFullscreen]);

  // 初回: ハッシュから状態を復元、戦績を読み込む (SSR との不一致を避けるためマウント後に実行)
  useEffect(() => {
    // 2026-12-06 日次 #7: 初期ロード時は push した履歴はない。
    pushedDepthRef.current = 0;
    const { tab: t, game, online, rhythmSongId: rs, fighterTitle: ft } = parseHash();
    // #1: 初期エントリ自体がゲーム画面 (深リンク直開き) かどうかを記録する。
    initialDeepLinkRef.current = game !== null;
    setTab(t);
    setActiveId(game);
    setFighterOnline(online);
    setFighterTitle(ft);
    setRhythmSongId(rs);
    // ?marioCoop=CODE の共有リンクから来たらマリオ協力ロビーを開く
    // (ロビー側がコードで自動参加する)。
    const coopCode = new URLSearchParams(window.location.search).get("marioCoop");
    if (coopCode) {
      setTab("play");
      setActiveId("mario");
      setMarioCoop(true);
    }
    // ?tetrisRoom=CODE の共有リンクから来たらテトリス画面を開く
    // (コードは TetrisGame へ initialRoomCode として渡す。A班が joinRoom する)。
    const tetrisCode = new URLSearchParams(window.location.search).get("tetrisRoom");
    if (tetrisCode) {
      setTab("play");
      setActiveId("tetris");
      setTetrisRoomCode(tetrisCode.trim().toUpperCase());
    }
    setStats(loadStats());
    const onHash = () => {
      // 2026-12-06 日次 #7: ブラウザの戻る/進むでハッシュが変わったときは
      // push した深さを 0 に戻す (closeGame の go(-n) が古い深さで戻りすぎないように)。
      pushedDepthRef.current = 0;
      const p = parseHash();
      // #1 (2026-12-11 日次スイープ): 深リンク直開きで「一覧に戻る」を押した場合、
      // go(-n) で初期エントリ (#fighter) に戻るとこのハンドラがタイトル画面を
      // 復元してしまう。closeGame が立てたフラグがある間はゲーム画面を復元せず、
      // 一覧のまま URL だけ整える (replaceState のため再発火しない)。
      if (ignoreInitialGameHashRef.current && p.game) {
        ignoreInitialGameHashRef.current = false;
        setHash("");
        setTab("play");
        setActiveId(null);
        setFighterOnline(false);
        setFighterTitle(false);
        setFighterDemo(false);
        setFighterInitialMode(null);
        setMarioCoop(false);
        setRhythmSongId(null);
        setTetrisRoomCode(null);
        setResumeRequest(null);
        return;
      }
      ignoreInitialGameHashRef.current = false;
      setTab(p.tab);
      setActiveId(p.game);
      setFighterOnline(p.online);
      setFighterTitle(p.fighterTitle);
      setRhythmSongId(p.rhythmSongId);
      // 一覧 (ゲームなし) に戻ったときはタイトル画面の残り状態も消す
      // (デモ対戦のまま一覧に戻ると、次に開いたときデモから始まってしまう)。
      if (!p.game) {
        setFighterDemo(false);
        setMarioCoop(false);
        setTetrisRoomCode(null);
        setResumeRequest(null);
        setFighterInitialMode(null);
      }
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => subscribeGameStats(() => setStats(loadStats())), []);

  // 一覧に戻るたびに途中保存の一覧を読み直す (7日以上前のものは表示しない)。
  useEffect(() => {
    if (!activeId) setResumes(listResumes());
  }, [activeId]);

  // #5 (2026-12-11 日次スイープ): 別タブで保存された「つづきから」も拾う。
  // storage イベントは同一タブでは発火しないため、自分の保存は上の
  // useEffect (activeId 変化時) と closeGame 側の再読込でまかなう。
  useEffect(() => {
    if (activeId) return;
    const onStorage = (e: StorageEvent) => {
      if (!e.key || e.key.startsWith(RESUME_KEY_PREFIX)) setResumes(listResumes());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [activeId]);

  // Discord風アクティビティ表示: 開いているゲームを「🎮 ○○をプレイ中」として公開する。
  // FighterOnline.tsx / FighterGame.tsx 自体は触らず、ハブ側の開閉状態だけを見る。
  // 一覧に戻る・タブ切替・閉じるときは消す。
  useEffect(() => {
    if (!activeId) {
      setActivitySource("game", null);
      return;
    }
    const g = GAMES.find((x) => x.id === activeId);
    if (!g) {
      setActivitySource("game", null);
      return;
    }
    let detail: string | undefined;
    if (activeId === "fighter") detail = fighterOnline ? "オンライン対戦" : "CPU・2人対戦";
    else if (activeId === "rhythm" && rhythmSongId) detail = getMusicSong(rhythmSongId)?.title;
    else if (activeId === "rhythm-versus") detail = "対戦中";
    else if (activeId === "mario" && marioCoop) detail = "協力プレイ";
    setActivitySource("game", { type: "playing", label: g.title, detail });
    return () => setActivitySource("game", null);
  }, [activeId, fighterOnline, rhythmSongId, marioCoop]);

  const pushToast = useCallback((text: string, tone: Toast["tone"]) => {
    const id = ++toastId.current;
    setToasts((t) => [...t.slice(-3), { id, text, tone }]);
    const timer = setTimeout(() => {
      // 発火後に配列から除去する (溜まり続けないように)。
      toastTimers.current = toastTimers.current.filter((t) => t !== timer);
      setToasts((t) => t.filter((x) => x.id !== id));
    }, 4200);
    toastTimers.current.push(timer);
  }, []);

  useEffect(() => {
    const timers = toastTimers.current;
    return () => timers.forEach(clearTimeout);
  }, []);

  useEffect(
    () =>
      subscribeGameResult((o) => {
        pushToast(`+${o.xpGained} XP`, "xp");
        if (o.newRecord) pushToast("🏅 自己ベスト更新！", "achievement");
        if (o.dailyCompleted) pushToast("📅 デイリーチャレンジ達成！ボーナス +50 XP", "daily");
        if (o.levelUp) pushToast(`⬆️ レベル ${o.levelUp} になりました！`, "level");
        for (const a of o.newAchievements) pushToast(`${a.icon} 実績解除: ${a.title}`, "achievement");
      }),
    [pushToast],
  );

  // 2026-12-06 日次 #8: ゲームを開いたらハブの先頭へスクロールする。
  // window.scrollTo(0, 0) は効かない (実際のスクロール容器は
  // games/page.tsx の内側 div で、文書自体はスクロールしないため)。
  // ハブのルート要素 (hubGameRef) へ scrollIntoView すれば内側の容器が
  // スクロールする。タイトル画面→モード選択でも先頭に戻す。
  useEffect(() => {
    if (activeId) hubGameRef.current?.scrollIntoView({ block: "start" });
  }, [activeId, fighterTitle]);

  const openGame = (id: GameKey, online = false) => {
    setTab("play");
    setActiveId(id);
    setFighterOnline(id === "fighter" && online);
    setMarioCoop(false);
    // 通常の「遊ぶ」では途中保存を使わない (最初から始める)。
    setResumeRequest(null);
    // タイルから開くときは曲指定を消す (ハッシュの #rhythm/<曲ID> は使わない)。
    setRhythmSongId(null);
    if (id === "fighter") {
      // スマッシュ対戦はタイル / オンライン対戦ボタンのどちらからでも、
      // まずタイトル画面 (モード選択) を開く。ハッシュは #fighter。
      setFighterTitle(true);
      setFighterInitialMode(null);
      setHash("fighter", true);
    } else {
      setFighterTitle(false);
      setFighterInitialMode(null);
      setHash(online ? "fighter-online" : id, true);
    }
  };
  const closeGame = () => {
    setActiveId(null);
    setFighterOnline(false);
    setFighterTitle(false);
    setFighterDemo(false);
    setFighterInitialMode(null);
    setMarioCoop(false);
    setRhythmSongId(null);
    setResumeRequest(null);
    // 2026-12-06 日次 #7: この画面で pushState した分だけまとめて戻る
    // (history.go(-n)。一覧に戻るボタンとブラウザの「戻る」が重複して
    // 2段戻らないよう、戻る先は初期ロード時のエントリちょうどにする)。
    // push していない (深リンク直開きなど) ときは従来通り置き換える。
    if (typeof window !== "undefined" && pushedDepthRef.current > 0) {
      const n = pushedDepthRef.current;
      pushedDepthRef.current = 0;
      if (initialDeepLinkRef.current) {
        // #1 (2026-12-11 日次スイープ): 初期エントリ自体がゲーム画面の深リンク直開き
        // では、go(-n) で戻ると初期エントリ (#fighter) の hashchange がタイトル画面を
        // 復元してしまう。フラグを立ててから戻り、ハンドラ側で一覧のままにする。
        // (2 秒の安全弁: 万一 hashchange が来なくてもフラグが残らないように。)
        ignoreInitialGameHashRef.current = true;
        window.setTimeout(() => {
          ignoreInitialGameHashRef.current = false;
        }, 2000);
      }
      try {
        window.history.go(-n);
      } catch {
        setHash("");
      }
    } else {
      setHash("");
    }
  };
  // 途中保存があるゲームを保存された状態で開く。
  // key を付け替えて作り直す (同じマウントを使い回すと useState の初期値が再適用されないため)。
  const resumeGame = (id: GameKey) => {
    openGame(id);
    setResumeRequest({ id, tick: Date.now() });
  };
  const switchTab = (t: Tab) => {
    setTab(t);
    setActiveId(null);
    setFighterOnline(false);
    setFighterTitle(false);
    setFighterInitialMode(null);
    setMarioCoop(false);
    setRhythmSongId(null);
    setResumeRequest(null);
    setHash(t === "play" ? "" : t, true);
  };

  // タイトル画面でのモード選択。
  const selectFighterMode = (mode: "local" | "online" | "training") => {
    setFighterDemo(false);
    if (mode === "online") {
      setFighterOnline(true);
      setFighterInitialMode(null);
      setFighterTitle(false);
      setHash("fighter-online", true);
    } else if (mode === "training") {
      setFighterOnline(false);
      setFighterInitialMode("training");
      setFighterTitle(false);
      setHash("fighter", true);
    } else {
      setFighterOnline(false);
      setFighterInitialMode(null);
      setFighterTitle(false);
      setHash("fighter", true);
    }
  };
  // タイトルへ戻る (FighterGame / FighterOnline の onBackToTitle から呼ぶ)。
  // fighterInitialMode は null に戻す (次にローカルを開いたとき既定の cpu から始めるため)。
  const backToFighterTitle = () => {
    setFighterDemo(false);
    setFighterTitle(true);
    setFighterInitialMode(null);
    // 2026-12-15: オンラインからタイトルへ戻ったとき fighterOnline が
    // true のまま残ると、次にローカルを選んでも状態がずれる。タイトルは
    // モード未選択なので online フラグとハッシュも戻す。
    setFighterOnline(false);
    setHash("fighter", true);
  };
  // 2026-12-15 ユーザー報告「ソロからオンラインに行けない」: ソロ画面
  // (選択 / 結果 / ポーズ) から直接オンライン対戦へ移る。全画面中は
  // 見出しの切替タブが隠れるため、画面内ボタンからここへ来る。
  const goFighterOnline = () => {
    setFighterDemo(false);
    setFighterOnline(true);
    setFighterInitialMode(null);
    setFighterTitle(false);
    setHash("fighter-online", true);
  };

  // V-2706-NEW36: アトラクトモード (本家 SmashWiki「Title screen」: 放置すると
  // デモ対戦が流れる)。タイトル画面で 30 秒無操作なら CPU 同士のデモ対戦を始める。
  // 任意の入力でタイマーを 30 秒に戻す。デモ中はタイマーを止める。
  useEffect(() => {
    if (activeId !== "fighter" || !fighterTitle || fighterDemo) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const arm = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        setFighterDemo(true);
        setFighterTitle(false);
      }, 30000);
    };
    const onInput = () => arm();
    // 2026-12-06 日次 #14: マウス移動・ホイールでもタイマーを戻す。
    // mousemove は 500ms に 1 回までに間引く (毎フレームの arm は避ける)。
    // wheel はスクロール中の連続発火でも arm 自体が軽い (clearTimeout +
    // setTimeout) ためそのまま受け付ける。
    let lastMouseReset = 0;
    const onMouseMove = () => {
      const now = Date.now();
      if (now - lastMouseReset < 500) return;
      lastMouseReset = now;
      arm();
    };
    arm();
    window.addEventListener("keydown", onInput);
    window.addEventListener("pointerdown", onInput);
    window.addEventListener("touchstart", onInput);
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("wheel", onInput, { passive: true });
    return () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener("keydown", onInput);
      window.removeEventListener("pointerdown", onInput);
      window.removeEventListener("touchstart", onInput);
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("wheel", onInput);
    };
  }, [activeId, fighterTitle, fighterDemo]);

  const active = GAMES.find((g) => g.id === activeId);
  const daily = dailyGame();
  const lv = stats ? levelFromXp(stats.xp) : null;

  const toastLayer = (
    <div className="fixed left-1/2 -translate-x-1/2 bottom-20 sm:bottom-6 z-50 flex flex-col items-center gap-2 pointer-events-none" aria-live="polite">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`game-pop px-4 py-2 rounded-full text-sm font-bold shadow-lg text-white ${
            t.tone === "xp" ? "bg-violet-600/95" : t.tone === "level" ? "bg-pink-600/95" : t.tone === "daily" ? "bg-emerald-600/95" : "bg-amber-600/95"
          }`}
        >
          {t.text}
        </div>
      ))}
    </div>
  );

  // ゲームを開いているときは一覧の代わりにゲーム本体を表示する。
  if (active) {
    return (
      // フルスクリーン時 (hubFullscreen): スマッシュ (.fg-wrap:fullscreen)・
      // リズム (isFullscreen 分岐) と同じく背景・縦スクロール・余白を付ける。
      // 無いと画面の高さに収まらないゲーム (テトリス: ヘッダ+HUD+480px盤面
      // +ボタンで約700px) の下部が全画面ではスクロールできず切れたままになる。
      // 非フルスクリーン時は従来通り (クラスは付けない)。
      <div
        ref={hubGameRef}
        data-xcord-fullscreen-host=""
        className={`space-y-4${hubFullscreen ? " h-full w-full overflow-y-auto overscroll-contain bg-[#0b1020] p-2 sm:p-3" : ""}`}
      >
        {/* ファイター全画面中はハブの見出しを隠して試合画面を広く使う
            (解除は各画面の全画面ボタン / F / Alt+Enter / Esc)。 */}
        <button type="button" onClick={closeGame} className={`${fighterFullscreen ? "hidden " : ""}rounded-full border border-app bg-white/5 px-4 py-2 text-sm font-bold inline-flex items-center gap-1.5 hover:border-accent hover:bg-accent/10 hover:-translate-x-0.5 active:scale-[0.97] transition-all shadow-sm`}>
          <ArrowLeft size={16} /> 一覧に戻る
        </button>
        <div className={`${fighterFullscreen ? "hidden" : "flex"} items-center gap-2 flex-wrap${hubFullscreen ? " sticky top-0 z-40 rounded-2xl bg-[#0b1020]/90 px-2 py-1.5 backdrop-blur" : ""}`}>
          <active.icon size={22} className="accent" />
          <h2 className="font-bold text-lg">{active.title}</h2>
          <span className="text-xs text-muted inline-flex items-center gap-1">
            {active.solo ? <User size={13} /> : <Users size={13} />}
            {active.players}
          </span>
          {daily === active.id && stats && !stats.daily.done && (
            <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-400">今日のお題 +50XP</span>
          )}
          {/* タイトル表示中はローカル/オンライン切替タブを隠す (タイトル画面がその選択を担うため)。 */}
          {activeId === "fighter" && !fighterTitle && (
            <span className="inline-flex rounded-xl border border-app overflow-hidden">
              <button
                type="button"
                onClick={() => {
                  setFighterOnline(false);
                  setFighterInitialMode(null);
                  setHash("fighter", true);
                }}
                className={`px-2.5 py-1 text-xs font-bold ${!fighterOnline ? "bg-accent/15" : "text-muted"}`}
              >
                CPU・2人対戦
              </button>
              <button
                type="button"
                onClick={() => {
                  setFighterOnline(true);
                  setFighterInitialMode(null);
                  setHash("fighter-online", true);
                }}
                className={`px-2.5 py-1 text-xs font-bold inline-flex items-center gap-1 ${fighterOnline ? "bg-accent/15" : "text-muted"}`}
              >
                <Wifi size={12} /> オンライン対戦
              </button>
            </span>
          )}
          {/* 小ゲーム共通フルスクリーン (B班 2026-11-26): 小ゲーム + mario3 のときだけ。
              フォートナイト・リズム・マリオ・スマブラは自前ボタンを持つため出さない。 */}
          {showHubFullscreen && (
            <FullscreenButton isFullscreen={hubFullscreen} isSupported={hubFullscreenSupported} onToggle={toggleHubFullscreen} />
          )}
          {/* ファイターはタイトル画面から全画面に入れるよう、見出しにも
              ボタンを出す (各画面内にも同じボタンがある)。 */}
          {activeId === "fighter" && hubFullscreenSupported && (
            <button
              type="button"
              onClick={toggleHubFullscreen}
              aria-label={hubFullscreen ? "全画面を終了" : "全画面表示"}
              aria-pressed={hubFullscreen}
              title={hubFullscreen ? "全画面を終了 (F / Alt+Enter)" : "全画面 (F / Alt+Enter)"}
              className="inline-flex shrink-0 items-center gap-1 rounded-full bg-white/10 px-3 py-1.5 text-sm font-bold text-white hover:bg-white/20 active:scale-95"
            >
              {hubFullscreen ? <Minimize size={14} /> : <Maximize size={14} />}
              {hubFullscreen ? "全画面終了" : "全画面"}
            </button>
          )}
        </div>
        {/* 2048 は明るい配色、他のゲームは暗い配色で作られているため、背景を出し分ける */}
        <div className={`${active.light ? "game-card p-4" : `game-shell rounded-3xl ${hubFullscreen ? "p-1.5 sm:p-2" : "p-3 sm:p-4"}`} game-pop`}>
          {activeId === "tictactoe" && <TicTacToe />}
          {activeId === "connectfour" && <ConnectFour />}
          {activeId === "reversi" && <Reversi />}
          {activeId === "game2048" && (
            <Game2048
              key={resumeRequest?.id === "game2048" ? `resume-${resumeRequest.tick}` : "fresh"}
              resumeFromSave={resumeRequest?.id === "game2048"}
            />
          )}
          {activeId === "minesweeper" && (
            <Minesweeper
              key={resumeRequest?.id === "minesweeper" ? `resume-${resumeRequest.tick}` : "fresh"}
              resumeFromSave={resumeRequest?.id === "minesweeper"}
            />
          )}
          {activeId === "memory" && (
            <Memory
              key={resumeRequest?.id === "memory" ? `resume-${resumeRequest.tick}` : "fresh"}
              resumeFromSave={resumeRequest?.id === "memory"}
            />
          )}
          {activeId === "fighter" &&
            (fighterDemo ? (
              // V-2706-NEW36: アトラクトモード (デモ対戦)。key を付けて作り直す。
              <FighterGame key="demo" demo onBackToTitle={backToFighterTitle} />
            ) : fighterTitle ? (
              <FighterTitleScreen onSelect={selectFighterMode} onBack={closeGame} />
            ) : fighterOnline ? (
              // onBackToTitle は F班が追加する optional prop。
              <FighterOnline onBackToTitle={backToFighterTitle} />
            ) : (
              // initialMode / onBackToTitle は E班が追加する optional prop。
              // key を付けないと initialMode が変わっても同じマウントを使い回し、
              // useState の初期値が再適用されないため、mode ごとに作り直す。
              <FighterGame
                key={fighterInitialMode ?? "default"}
                initialMode={fighterInitialMode ?? undefined}
                onBackToTitle={backToFighterTitle}
                onGoOnline={goFighterOnline}
              />
            ))}
          {activeId === "clicker" && <ClickerGame />}
          {activeId === "solitaire" && <Solitaire />}
          {activeId === "snake" && (
            <Snake
              key={resumeRequest?.id === "snake" ? `resume-${resumeRequest.tick}` : "fresh"}
              resumeFromSave={resumeRequest?.id === "snake"}
            />
          )}
          {activeId === "mario" && (marioCoop ? <MarioCoopLobby onExit={() => setMarioCoop(false)} /> : <MarioBros onOpenCoopLobby={() => setMarioCoop(true)} />)}
          {activeId === "mario3" && <MarioBros3 />}
          {activeId === "rhythm" && <RhythmGame initialSongId={rhythmSongId ?? undefined} />}
          {activeId === "rhythm-versus" && <RhythmVersus />}
          {activeId === "fortnite" && <FortniteGame />}
          {activeId === "tabletennis" && <TableTennis />}
          {activeId === "tetris" && <TetrisGame initialRoomCode={tetrisRoomCode ?? undefined} />}
        </div>
        <div className={`${fighterFullscreen ? "hidden" : "flex"} justify-center pt-1`}>
          <button type="button" onClick={closeGame} className="rounded-full border border-app bg-white/5 px-4 py-2 text-sm font-bold inline-flex items-center gap-1.5 hover:border-accent hover:bg-accent/10 hover:-translate-x-0.5 active:scale-[0.97] transition-all shadow-sm">
            <ArrowLeft size={16} /> 一覧に戻る
          </button>
        </div>
        {toastLayer}
      </div>
    );
  }

  // 2026-11-24 calls-persist B: ビデオ通話は (main)/layout.tsx の1マウントに集約した。

  const tabs: { id: Tab; label: string; icon: LucideIcon }[] = [
    { id: "play", label: "遊ぶ", icon: Gamepad2 },
    { id: "ranking", label: "戦績・実績", icon: Trophy },
    { id: "leaderboard", label: "ランキング", icon: Crown },
    { id: "matome", label: "まとめ", icon: Newspaper },
  ];

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2" role="tablist">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => switchTab(t.id)}
            className={`py-2.5 rounded-xl text-sm font-bold inline-flex items-center justify-center gap-1.5 border transition-all duration-200 active:scale-[0.97] ${
              tab === t.id ? "game-btn-primary border-transparent shadow-lg" : "border-app hover:border-accent hover:bg-accent/5"
            }`}
          >
            <t.icon size={15} /> {t.label}
          </button>
        ))}
      </div>

      {tab === "play" && (
        <div key="play" className="game-pop space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
            {sortByFavorites(GAMES, favoriteIds).map((g, i) => {
              const rec = stats?.games[g.id];
              // ベスト記録のチラ見せ (B班)。無いカードでも h-4 の行を確保し、
              // カードの高さが揃うようにする (Team F 【4】)。
              const peek = stats ? bestPeekLabel(g.id, stats.records) : null;
              // 途中保存があるゲームには「つづきから再開」を出す (チケット cmwvfuu1e)。
              // 「遊ぶ」は最初から、「つづきから再開」は保存された盤面から始める。
              const resume = RESUMABLE_GAME_IDS.includes(g.id) ? resumes.find((r) => r.gameId === g.id) : undefined;
              // カードの下に付く追加ボタン (Team F 【4】: カードの外ではなく
              // 中に収め、グリッドの行の高さが崩れないようにする)。
              const extra =
                resume !== undefined
                  ? { label: `つづきから再開（${formatResumeAge(resume.savedAt)}）`, icon: Play, onClick: () => resumeGame(g.id) }
                  : g.id === "fighter"
                    ? { label: "オンライン対戦", icon: Wifi, onClick: () => openGame("fighter", true) }
                    : g.id === "mario"
                      ? {
                          label: "マリオ協力",
                          icon: Users,
                          onClick: () => {
                            openGame("mario");
                            setMarioCoop(true);
                          },
                        }
                      : null;
              const ExtraIcon = extra?.icon;
              return (
                <div key={g.id} className="game-pop h-full" style={{ animationDelay: `${i * 45}ms` }}>
                  <div className="card group relative h-full flex flex-col text-left transition-all duration-200 hover:-translate-y-1 hover:border-accent/70 hover:shadow-[0_20px_44px_rgba(124,92,255,0.28)]">
                    {/* お気に入り☆ (2026-12-15): 押すと一覧の上に来る。
                        お気に入り同士の並びは ↑↓ で変えられる。 */}
                    <span className="absolute right-2 top-2 z-10 inline-flex items-center gap-0.5">
                      {favoriteIds.includes(g.id) && (
                        <>
                          <button
                            type="button"
                            aria-label={`${g.title}を上へ`}
                            title="上へ"
                            disabled={favoriteIds.indexOf(g.id) === 0}
                            onClick={() => applyFavorites(moveFavoriteId(favoriteIds, g.id, -1))}
                            className="rounded-full p-1 text-muted hover:bg-white/10 hover:text-amber-400 disabled:opacity-30 disabled:hover:bg-transparent active:scale-90 transition-all"
                          >
                            <ChevronUp size={16} />
                          </button>
                          <button
                            type="button"
                            aria-label={`${g.title}を下へ`}
                            title="下へ"
                            disabled={favoriteIds.indexOf(g.id) === favoriteIds.length - 1}
                            onClick={() => applyFavorites(moveFavoriteId(favoriteIds, g.id, 1))}
                            className="rounded-full p-1 text-muted hover:bg-white/10 hover:text-amber-400 disabled:opacity-30 disabled:hover:bg-transparent active:scale-90 transition-all"
                          >
                            <ChevronDown size={16} />
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        aria-label={favoriteIds.includes(g.id) ? `${g.title}のお気に入りを外す` : `${g.title}をお気に入りにする`}
                        aria-pressed={favoriteIds.includes(g.id)}
                        title={favoriteIds.includes(g.id) ? "お気に入りを外す" : "お気に入り"}
                        onClick={() => applyFavorites(toggleFavoriteId(favoriteIds, g.id))}
                        className={`rounded-full p-1.5 active:scale-90 transition-all ${
                          favoriteIds.includes(g.id) ? "text-amber-400 hover:bg-amber-400/15" : "text-muted hover:bg-white/10 hover:text-amber-400"
                        }`}
                      >
                        <Star size={18} fill={favoriteIds.includes(g.id) ? "currentColor" : "none"} />
                      </button>
                    </span>
                    <button type="button" onClick={() => openGame(g.id)} className="flex-1 flex flex-col gap-3 text-left min-w-0">
                      <span className="flex items-center gap-3">
                        <span className={`craft-tile-icon w-12 h-12 rounded-2xl ${g.tile} flex items-center justify-center shrink-0 transition-transform duration-200 group-hover:scale-110 group-hover:-rotate-6`}>
                          <g.icon size={26} />
                        </span>
                        <span className={`min-w-0 ${favoriteIds.includes(g.id) ? "pr-20" : "pr-8"}`}>
                          <span className="block font-bold text-base">{g.title}</span>
                          <span className="block text-xs text-muted inline-flex items-center gap-1">
                            {g.solo ? <User size={12} /> : <Users size={12} />}
                            {g.players}
                          </span>
                        </span>
                      </span>
                      <span className="block text-sm text-muted min-h-[2.5rem]">{g.desc}</span>
                      {/* D-07 (2026-11-26 UI監査) + Team F 【5】: スマッシュ対戦だけ
                          キービジュアルを大きく見やすく出す。V-2706-NEW40: キャラ絵3人
                          (マリオ・ピカチュウ・リンク) は「なぜこの3人?」になるため廃止し、
                          スマブラのエンブレム (○に十字) を出す。 */}
                      {g.id === "fighter" && (
                        <span className="block rounded-2xl bg-gradient-to-r from-red-500/15 via-violet-500/10 to-sky-500/10 px-2 pt-1.5 pb-0.5">
                          <span className="flex items-center justify-center py-1" aria-hidden="true">
                            <FighterSmashEmblem size={56} />
                          </span>
                        </span>
                      )}
                      {rec && rec.played > 0 ? (
                        <span className="block h-4 text-xs text-muted tabular-nums">
                          {rec.played}戦 {rec.wins}勝{rec.bestStreak >= 2 ? ` ・ 最高${rec.bestStreak}連勝` : ""}
                        </span>
                      ) : (
                        <span className="block h-4" aria-hidden="true" />
                      )}
                      {peek ? (
                        <span className="block h-4 text-xs font-bold text-amber-400/90 tabular-nums">🏆 {peek}</span>
                      ) : (
                        <span className="block h-4" aria-hidden="true" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => openGame(g.id)}
                      className="game-btn-primary w-full mt-3 py-2.5 rounded-xl font-bold text-sm inline-flex items-center justify-center gap-1.5 group-hover:brightness-110"
                    >
                      <Play size={16} /> 遊ぶ
                    </button>
                    {extra && ExtraIcon && (
                      <button
                        type="button"
                        onClick={extra.onClick}
                        className="w-full mt-2 py-2.5 rounded-xl font-bold text-sm inline-flex items-center justify-center gap-1.5 border border-accent bg-accent/10 hover:bg-accent/20 active:scale-[0.98] transition-all"
                      >
                        <ExtraIcon size={16} /> {extra.label}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Team F 【1】: レベル/XPは1行の細いバーに圧縮 (タップで戦績・実績タブへ)。
              ゲーム一覧を最優先にするため、グリッドの後ろに置く。 */}
          {stats && lv && (
            <button
              type="button"
              onClick={() => switchTab("ranking")}
              className="w-full flex items-center gap-2 rounded-xl border border-app bg-white/5 px-3 py-1.5 hover:border-accent transition-colors"
            >
              <span className="text-xs font-black whitespace-nowrap">
                Lv.{lv.level} <span className="font-medium text-muted">{rankTitle(lv.level)}</span>
              </span>
              <span className="h-1.5 flex-1 rounded-full bg-black/20 overflow-hidden" role="progressbar" aria-valuenow={Math.round(lv.progress * 100)} aria-valuemin={0} aria-valuemax={100}>
                <span className="block h-full rounded-full game-btn-primary transition-[width] duration-700 ease-out" style={{ width: `${Math.round(lv.progress * 100)}%` }} />
              </span>
              <span className="text-[11px] text-muted tabular-nums whitespace-nowrap">
                {lv.current} / {lv.next} XP
              </span>
            </button>
          )}

          {/* Team F 【1】: デイリーチャレンジも大きなカードではなく1行の細い行に。 */}
          <button
            type="button"
            onClick={() => openGame(daily)}
            className="w-full flex items-center gap-2 rounded-xl border border-app bg-white/5 px-3 py-1.5 text-left hover:border-accent transition-colors"
          >
            <CalendarCheck size={15} className={`text-emerald-400 shrink-0 ${stats?.daily.done ? "" : "game-wiggle"}`} />
            <span className="min-w-0 flex-1 truncate text-xs font-bold">今日のお題: {GAME_LABELS[daily]}</span>
            {stats && stats.daily.streak > 0 && (
              <span className="inline-flex items-center gap-0.5 text-[11px] font-bold text-orange-400 shrink-0">
                <Flame size={12} /> {stats.daily.streak}日連続
              </span>
            )}
            <span className="text-[11px] font-bold text-emerald-400 shrink-0">{stats?.daily.done ? "達成済み" : "+50 XP"}</span>
            <Play size={14} className="text-muted shrink-0" />
          </button>
        </div>
      )}

      {tab === "ranking" && stats && lv && (
        <div className="space-y-4 game-pop">
          {/* Team F 【3】: レベル表示とデイリーチャレンジの重複を解消し、1本の細い行にまとめる。 */}
          <div className="flex items-center gap-2 flex-wrap rounded-xl border border-app bg-white/5 px-3 py-1.5">
            <span className="text-xs font-black whitespace-nowrap">
              Lv.{lv.level} <span className="font-medium text-muted">{rankTitle(lv.level)}</span>
            </span>
            <span className="h-1.5 w-24 sm:flex-1 rounded-full bg-black/20 overflow-hidden" role="progressbar" aria-valuenow={Math.round(lv.progress * 100)} aria-valuemin={0} aria-valuemax={100}>
              <span className="block h-full rounded-full game-btn-primary transition-[width] duration-700 ease-out" style={{ width: `${Math.round(lv.progress * 100)}%` }} />
            </span>
            <span className="text-[11px] text-muted tabular-nums whitespace-nowrap">
              合計 {stats.xp} XP ・ あと {lv.next - lv.current} XP
            </span>
            <span className="hidden sm:block h-4 w-px bg-white/10" aria-hidden="true" />
            <CalendarCheck size={14} className="text-emerald-400 shrink-0" />
            <span className="min-w-0 flex-1 truncate text-xs font-bold">今日のお題: {GAME_LABELS[daily]}</span>
            {stats.daily.streak > 0 && (
              <span className="inline-flex items-center gap-0.5 text-[11px] font-bold text-orange-400 shrink-0">
                <Flame size={12} /> {stats.daily.streak}日連続
              </span>
            )}
            {stats.daily.done ? (
              <span className="text-[11px] font-bold text-emerald-400 shrink-0">達成済み</span>
            ) : (
              <button type="button" onClick={() => openGame(daily)} className="game-btn-primary px-3 py-1.5 rounded-xl text-xs font-bold inline-flex items-center gap-1 shrink-0">
                <Play size={13} /> 挑戦する
              </button>
            )}
          </div>

          {/* B班 (2026-11-26 再開): まだ1戦もしていないときの空状態。表だけが0で並ぶのを避ける。 */}
          {Object.values(stats.games).every((g) => g.played === 0) && (
            <div className="card py-8 text-center space-y-2">
              <div className="craft-float-soft text-5xl" aria-hidden="true">
                🏆
              </div>
              <p className="font-bold text-sm">まだ戦績がありません</p>
              <p className="text-xs text-muted">ゲームで遊ぶと、ここにプレイ数・勝利数・ベスト記録が残ります。</p>
              <button
                type="button"
                onClick={() => switchTab("play")}
                className="game-btn-primary px-4 py-2 rounded-xl text-sm font-bold inline-flex items-center gap-1.5"
              >
                <Play size={15} /> ゲーム一覧へ
              </button>
            </div>
          )}

          <div className="card space-y-2">
            <h3 className="font-bold text-sm">ゲーム別の戦績</h3>
            <div className="overflow-x-auto overscroll-x-contain">
              <table className="w-full text-sm tabular-nums">
                <thead>
                  <tr className="text-xs text-muted text-left">
                    <th className="py-1 pr-2 font-medium">ゲーム</th>
                    <th className="py-1 px-2 font-medium">プレイ</th>
                    <th className="py-1 px-2 font-medium">勝</th>
                    <th className="py-1 px-2 font-medium">負</th>
                    <th className="py-1 px-2 font-medium">分</th>
                    <th className="py-1 pl-2 font-medium">最高連勝</th>
                  </tr>
                </thead>
                <tbody>
                  {GAME_KEYS.map((k) => {
                    const r = stats.games[k];
                    return (
                      <tr key={k} className="border-t border-app">
                        <td className="py-1.5 pr-2 font-medium whitespace-nowrap">{GAME_LABELS[k]}</td>
                        <td className="py-1.5 px-2">{r.played}</td>
                        <td className="py-1.5 px-2">{r.wins}</td>
                        <td className="py-1.5 px-2">{r.losses}</td>
                        <td className="py-1.5 px-2">{r.draws}</td>
                        <td className="py-1.5 pl-2">{r.bestStreak}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="text-xs text-muted space-y-0.5 pt-1">
              {stats.records["game2048:score"] !== undefined && <div>2048 最高スコア: {stats.records["game2048:score"]}</div>}
              {(["easy", "normal", "hard"] as const).map((d) =>
                stats.records[`minesweeper:${d}`] !== undefined ? (
                  <div key={`ms-${d}`}>マインスイーパー({DIFF_LABEL[d]}) ベスト: {stats.records[`minesweeper:${d}`]}秒</div>
                ) : null,
              )}
              {stats.records["fighter:best_damage"] !== undefined && <div>スマッシュ対戦 最多与ダメージ: {stats.records["fighter:best_damage"]}%</div>}
              {stats.records["clicker:total"] !== undefined && <div>クリッカー 累計獲得: {stats.records["clicker:total"]} コイン</div>}
              {stats.records["solitaire:time"] !== undefined && <div>ソリティア ベスト: {fmtBestTime(stats.records["solitaire:time"])}</div>}
              {stats.records["snake:score"] !== undefined && <div>蛇ゲーム ベストスコア: {stats.records["snake:score"]}</div>}
              {stats.records["mario:score"] !== undefined && <div>マリオブラザーズ ベストスコア: {stats.records["mario:score"]}</div>}
              {(["easy", "normal", "hard"] as const).map((d) =>
                stats.records[`memory:${d}:time`] !== undefined ? (
                  <div key={`mem-${d}`}>
                    神経衰弱({DIFF_LABEL[d]}) ベスト: {stats.records[`memory:${d}:time`]}秒
                    {stats.records[`memory:${d}:moves`] !== undefined ? ` / ${stats.records[`memory:${d}:moves`]}手` : ""}
                  </div>
                ) : null,
              )}
            </div>
          </div>

          <div className="card space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-bold text-sm">
                実績 {Object.keys(stats.achievements).length} / {ACHIEVEMENTS.length}
              </h3>
              <span className="text-xs font-bold text-amber-400 tabular-nums">
                {Math.round((Object.keys(stats.achievements).length / ACHIEVEMENTS.length) * 100)}%
              </span>
            </div>
            <div className="h-2 rounded-full bg-black/20 overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-r from-amber-400 to-yellow-300 transition-[width] duration-700 ease-out"
                style={{ width: `${Math.round((Object.keys(stats.achievements).length / ACHIEVEMENTS.length) * 100)}%` }}
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2">
              {ACHIEVEMENTS.map((a) => {
                const unlocked = !!stats.achievements[a.id];
                return (
                  <div
                    key={a.id}
                    className={`flex items-center gap-3 rounded-xl border p-2.5 transition-all duration-200 ${
                      unlocked ? "border-amber-400/50 bg-amber-400/10 shadow-[0_0_18px_rgba(251,191,36,0.12)]" : "border-app opacity-50"
                    }`}
                  >
                    <span className="text-2xl w-8 text-center shrink-0" aria-hidden>
                      {unlocked ? a.icon : "🔒"}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-bold">{a.title}</span>
                      <span className="block text-xs text-muted">{a.desc}</span>
                    </span>
                    {unlocked && <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-400/20 text-amber-300 shrink-0">解除済み</span>}
                  </div>
                );
              })}
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              if (window.confirm("戦績・XP・実績をすべてリセットします。全体ランキングの記録も削除されます。よろしいですか？")) {
                resetStats();
                // #22 (2026-11-20): サーバー側の GameResult も消す (失敗してもローカルは消す)。
                void resetServerResults();
              }
            }}
            className="text-xs text-muted hover:text-red-400 underline"
          >
            戦績をリセットする
          </button>
        </div>
      )}

      {tab === "leaderboard" && (
        <div className="game-pop space-y-2">
          <Leaderboard />
        </div>
      )}

      {tab === "matome" && (
        <div className="game-pop">
          <GameMatome />
        </div>
      )}

      {toastLayer}
    </div>
  );
}
