"use client";
// ゲームハブ (/games)。ミニゲーム集 + 戦績・実績 + 全体ランキング + デイリーチャレンジ + ゲームまとめ + オンライン対戦。
// - 各ゲームは next/dynamic で遊ぶときだけ読み込む (初期表示を軽く保つ)
// - 戦績・XP・実績は localStorage のみ (src/lib/gameStats.ts)。全体ランキングはサーバー保存 (GameResult)
// - 開いているタブ/ゲームは URL のハッシュ (#minesweeper, #ranking, #leaderboard, #matome, #fighter-online) に反映する
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import {
  ArrowLeft, Bomb, BookOpen, Brain, CalendarCheck, CircleDot, Clock, Crosshair, Crown, Flame, Flag, Gamepad2, Hash, History, LayoutGrid, Link2, Loader2, Megaphone, MousePointerClick,
  Music, Newspaper, Play, RefreshCw, Search, Send, Spade, Sparkles, Star, Swords, Target, Trophy, User, Users, Wifi, Worm, X, type LucideIcon,
} from "lucide-react";
import {
  ACHIEVEMENTS, GAME_KEYS, GAME_LABELS, dailyGame, levelFromXp, loadStats, rankTitle, resetServerResults, resetStats,
  subscribeGameResult, subscribeGameStats, type GameKey, type GameStats,
} from "@/lib/gameStats";
import { getMusicSong } from "@/lib/musicLibrary";
import { setActivitySource } from "@/lib/activity";
import { formatCountdown, seasonInfo } from "@/lib/rankTiers";
import { useFullscreen } from "@/lib/useFullscreen";
import FullscreenButton from "@/components/FullscreenButton";
import { bestPeekLabel } from "@/lib/gameCraft";
// D-07 (2026-11-26 UI監査): スマッシュ対戦カードのキービジュアル (既存の公式レンダー3キャラを遅延読み込み)。
import { FighterKeyVisualStrip, FIGHTER_HUB_KEY_CHARS } from "./FighterKeyVisual";
import { formatResumeAge, listResumes, type ResumeSummary } from "@/lib/gameResume";

const GameLoading = () => (
  <div className="py-16 flex flex-col items-center gap-3 text-sm text-muted">
    <Loader2 size={28} className="animate-spin accent" />
    <span className="animate-pulse font-bold">読み込み中…</span>
    <div className="w-full max-w-md h-40 rounded-2xl bg-white/5 animate-pulse" />
  </div>
);

/** Team C（ランキング工夫）：今週シーズンの終了までのカウントダウン。
 * rankTiers.ts の契約関数 (seasonInfo / formatCountdown) だけを使う。
 * 1 分ごとの更新で十分 (秒単位のチカチカは不要)。Leaderboard 本体は変えない。 */
function SeasonCountdown() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  const season = seasonInfo(new Date(now));
  return (
    <div className="flex items-center justify-center gap-1.5 text-xs text-muted">
      <Clock size={13} className="text-amber-300" />
      <span>
        今週のシーズン（{season.label}）終了まで {formatCountdown(season.endsAt.getTime() - now)}
      </span>
    </div>
  );
}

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

type GameCategory = "対戦" | "パズル" | "アクション" | "育成";
type GameInfo = { id: GameKey; title: string; desc: string; howTo: string; category: GameCategory; players: string; solo: boolean; icon: LucideIcon; light?: boolean; tile: string };

const GAMES: GameInfo[] = [
  { id: "tictactoe", title: "三目並べ", desc: "3×3のマスに ○× を並べる、定番の対戦ゲーム", howTo: "○×を3つ並べたら勝ち。CPUの強さは3段階から選べる", category: "対戦", players: "CPU対戦(3段階)・2人対戦", solo: false, icon: Hash, tile: "bg-violet-500/20 text-violet-400" },
  { id: "connectfour", title: "四目並べ", desc: "コマを落として4つ並べる、頭脳戦の対戦ゲーム", howTo: "コマを落として縦・横・斜めに4つ並べたら勝ち", category: "対戦", players: "CPU対戦(3段階)・2人対戦", solo: false, icon: CircleDot, tile: "bg-sky-500/20 text-sky-400" },
  { id: "reversi", title: "リバーシ", desc: "石をひっくり返して陣地を奪う、奥深い対戦ゲーム", howTo: "相手の石を挟んでひっくり返し、最後に多い方が勝ち", category: "対戦", players: "CPU対戦(3段階)・2人対戦", solo: false, icon: RefreshCw, tile: "bg-emerald-500/20 text-emerald-400" },
  { id: "game2048", title: "2048", desc: "数字を合体させて2048を目指す、ひとり用パズル", howTo: "矢印キー／スワイプで動かして同じ数字を合体。2048を目指そう", category: "パズル", players: "ひとり用", solo: true, icon: LayoutGrid, light: true, tile: "bg-amber-500/20 text-amber-400" },
  { id: "minesweeper", title: "マインスイーパー", desc: "地雷を避けて全部のマスを開く、定番の推理パズル", howTo: "数字をヒントに地雷の場所を推理して、全部のマスを開こう", category: "パズル", players: "ひとり用・3難易度", solo: true, icon: Bomb, tile: "bg-rose-500/20 text-rose-400" },
  { id: "memory", title: "神経衰弱", desc: "同じ絵柄のペアを最短で見つける、記憶力ゲーム", howTo: "カードをめくって同じ絵柄のペアを探そう。少ない手数・短い時間が目標", category: "パズル", players: "ひとり用・3難易度", solo: true, icon: Brain, tile: "bg-pink-500/20 text-pink-400" },
  { id: "fighter", title: "スマッシュ対戦", desc: "ダメージを蓄積させてふっとばせ。ストック制の対戦アクション", howTo: "攻撃でダメージをためて相手を画面外へふっとばせ。ストック制", category: "対戦", players: "CPU対戦(3段階)・2人対戦", solo: false, icon: Swords, tile: "bg-red-500/20 text-red-400" },
  { id: "clicker", title: "クリッカー", desc: "クリックで稼いで施設を増やす、放置もできる生産ゲーム", howTo: "クリックでコインを稼ぎ、施設を買って自動で増やそう", category: "育成", players: "ひとり用・自動保存", solo: true, icon: MousePointerClick, tile: "bg-yellow-500/20 text-yellow-300" },
  { id: "solitaire", title: "ソリティア", desc: "カードを並び替えて4つの組札を完成させる、定番のひとり用カードゲーム", howTo: "カードを順番に並べ替えて4つの組札を完成させよう", category: "パズル", players: "ひとり用", solo: true, icon: Spade, tile: "bg-teal-500/20 text-teal-400" },
  { id: "snake", title: "蛇ゲーム", desc: "エサを食べて長くなれ。壁と自分の体に気をつけて", howTo: "エサを食べて長くなろう。壁と自分の体にぶつかったら終わり", category: "アクション", players: "ひとり用・3段階の速さ", solo: true, icon: Worm, tile: "bg-lime-500/20 text-lime-400" },
  { id: "mario", title: "マリオブラザーズ", desc: "走って跳んで敵を踏んで、旗を目指す横スクロールアクション", howTo: "走って・跳んで・敵を踏んで旗を目指そう。協力プレイもできる", category: "アクション", players: "ひとり用・3ステージ", solo: true, icon: Flag, tile: "bg-orange-500/20 text-orange-400" },
  { id: "mario3", title: "スーパーマリオブラザーズ3風", desc: "ゴールは四角い箱！ルーレットでカードを当てて、3枚そろえてボーナス。タヌキマリオはしっぽ攻撃", howTo: "ゴールは四角い箱。タヌキマリオはしっぽで攻撃できる", category: "アクション", players: "ひとり用・9ステージ", solo: true, icon: Flag, tile: "bg-amber-500/20 text-amber-400" },
  { id: "rhythm", title: "リズムゲーム", desc: "ILLIT・aespa・H2H・IVE・NewJeansの原曲で叩く5レーンノーツゲーム", howTo: "流れてくるノーツをタイミングよく叩こう。好きな曲と難易度を選べる", category: "アクション", players: "ひとり用・4難易度", solo: true, icon: Music, tile: "bg-fuchsia-500/20 text-fuchsia-400" },
  { id: "rhythm-versus", title: "リズム対戦", desc: "曲を出し合って2人で叩く対戦。10コンボで相手の盤面をすこし妨害できる", howTo: "曲を出し合って2人で叩く対戦。10コンボで相手の盤面を妨害できる", category: "対戦", players: "2人対戦・4難易度", solo: false, icon: Swords, tile: "bg-fuchsia-500/20 text-fuchsia-300" },
  { id: "fortnite", title: "フォートナイト", desc: "バスから降下して武器と建築で戦う、100人のバトルロイヤル。最後の1人を目指せ", howTo: "バスから降りて武器を集め、最後の1人を目指そう", category: "アクション", players: "ひとり用・100人バトルロイヤル", solo: true, icon: Crosshair, tile: "bg-indigo-500/20 text-indigo-400" },
  { id: "tabletennis", title: "卓球", desc: "スピンをかけて打ち合う、11点先取の卓球。CPU戦とオンライン対戦あり", howTo: "スピンをかけて打ち合い、11点先取を目指そう。CPU戦とオンライン対戦あり", category: "対戦", players: "CPU対戦・オンライン対戦", solo: false, icon: Target, tile: "bg-green-500/20 text-green-400" },
];

// H-05: 最近追加されたゲーム (新着バッジ用。サーバー集計なしの静的リスト)。
const NEW_GAME_IDS: GameKey[] = ["mario3", "rhythm-versus", "fortnite"];
const GAME_CATEGORIES: ("すべて" | GameCategory)[] = ["すべて", "対戦", "パズル", "アクション", "育成"];
type HubSort = "default" | "name" | "recent" | "played";

// H-12: 初めての人におすすめの 3 本。
const RECOMMENDED_GAMES: { id: GameKey; reason: string }[] = [
  { id: "tictactoe", reason: "ルールがすぐ分かる・CPUと気軽に対戦" },
  { id: "game2048", reason: "ひとりでじっくり・1 回 5 分で遊べる" },
  { id: "mario", reason: "走って跳ぶだけ・アクションの入門に" },
];

// H-13: 運営からのお知らせ (静的リスト。先頭がバナーに、残りは「過去のお知らせ」に)。
const GAME_NEWS: { date: string; text: string }[] = [
  { date: "2026-11-26", text: "ゲーム一覧に検索・カテゴリ・並び替え・お気に入りを追加しました" },
  { date: "2026-11-25", text: "マリオブラザーズに協力プレイが追加されました。友達と一緒に旗を目指そう" },
  { date: "2026-11-20", text: "デイリーチャレンジ開催中！毎日 1 ゲーム勝つとボーナス +50 XP" },
];

// H-06: お気に入り (ピン留め) と初回案内の表示済みフラグの保存キー。
const FAVORITES_KEY = "xcord.games.favorites.v1";
const GUIDE_KEY = "xcord.games.guide.v1";

function loadFavorites(): GameKey[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(FAVORITES_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x): x is GameKey => typeof x === "string" && (GAME_KEYS as string[]).includes(x));
  } catch {
    return [];
  }
}

/** 最終プレイ日時を「たった今 / ○分前 / ○時間前 / ○日前」に変換する。 */
function fmtLastPlayed(ts: number | null | undefined): string {
  if (!ts) return "";
  const diff = Date.now() - ts;
  if (diff < 60_000) return "たった今";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}分前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}時間前`;
  return `${Math.floor(diff / 86_400_000)}日前`;
}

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
  "memory", "solitaire", "snake", "mario3",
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

function setHash(value: string) {
  if (typeof window === "undefined") return;
  try {
    const url = `${window.location.pathname}${window.location.search}${value ? `#${value}` : ""}`;
    window.history.replaceState(null, "", url);
  } catch {
    /* noop */
  }
}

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
  const [marioCoop, setMarioCoop] = useState(false);
  // ハッシュ (#rhythm/<曲ID>) から来たときに最初に選ぶリズムの曲。
  const [rhythmSongId, setRhythmSongId] = useState<string | null>(null);
  const [stats, setStats] = useState<GameStats | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastId = useRef(0);
  const toastTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
  // 途中保存があるゲームの一覧 (ハブの「つづきから」表示用)。
  const [resumes, setResumes] = useState<ResumeSummary[]>([]);
  // H-05: 検索・カテゴリ・並び替えの状態。
  const [searchQuery, setSearchQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<"すべて" | GameCategory>("すべて");
  const [hubSort, setHubSort] = useState<HubSort>("default");
  // H-06: お気に入りピン留め (localStorage に保存)。
  const [favorites, setFavorites] = useState<GameKey[]>(() => loadFavorites());
  // H-12: 初回のみ表示する案内カード (閉じたら次回から出ない)。
  const [guideOpen, setGuideOpen] = useState(() => {
    if (typeof window === "undefined") return false;
    try {
      return window.localStorage.getItem(GUIDE_KEY) !== "seen";
    } catch {
      return true;
    }
  });
  // H-09: 戦績の投稿中フラグ (二重送信防止)。
  const [sharingStats, setSharingStats] = useState(false);
  // 「つづきから再開」で開いたゲーム (key の付け替えで復元マウントにする)。
  const [resumeRequest, setResumeRequest] = useState<{ id: GameKey; tick: number } | null>(null);
  // 小ゲーム共通フルスクリーン (B班 2026-11-26): Fキーは付けない (各ゲーム
  // の自前フルスクリーンと二重に発火するため。ボタンだけ)。
  const hubGameRef = useRef<HTMLDivElement | null>(null);
  const { isFullscreen: hubFullscreen, isSupported: hubFullscreenSupported, toggle: toggleHubFullscreen } =
    useFullscreen(hubGameRef, { enableFKey: false });
  const showHubFullscreen = activeId !== null && HUB_FULLSCREEN_GAME_IDS.includes(activeId);

  // 初回: ハッシュから状態を復元、戦績を読み込む (SSR との不一致を避けるためマウント後に実行)
  useEffect(() => {
    const { tab: t, game, online, rhythmSongId: rs, fighterTitle: ft } = parseHash();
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
    setStats(loadStats());
    const onHash = () => {
      const p = parseHash();
      setTab(p.tab);
      setActiveId(p.game);
      setFighterOnline(p.online);
      setFighterTitle(p.fighterTitle);
      setRhythmSongId(p.rhythmSongId);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => subscribeGameStats(() => setStats(loadStats())), []);

  // 一覧に戻るたびに途中保存の一覧を読み直す (7日以上前のものは表示しない)。
  useEffect(() => {
    if (!activeId) setResumes(listResumes());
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
      setHash("fighter");
    } else {
      setFighterTitle(false);
      setFighterInitialMode(null);
      setHash(online ? "fighter-online" : id);
    }
    if (typeof window !== "undefined") window.scrollTo(0, 0);
  };
  const closeGame = () => {
    setActiveId(null);
    setFighterOnline(false);
    setFighterTitle(false);
    setFighterInitialMode(null);
    setMarioCoop(false);
    setRhythmSongId(null);
    setResumeRequest(null);
    setHash("");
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
    setHash(t === "play" ? "" : t);
  };

  // タイトル画面でのモード選択。
  const selectFighterMode = (mode: "local" | "online" | "training") => {
    if (mode === "online") {
      setFighterOnline(true);
      setFighterInitialMode(null);
      setFighterTitle(false);
      setHash("fighter-online");
    } else if (mode === "training") {
      setFighterOnline(false);
      setFighterInitialMode("training");
      setFighterTitle(false);
      setHash("fighter");
    } else {
      setFighterOnline(false);
      setFighterInitialMode(null);
      setFighterTitle(false);
      setHash("fighter");
    }
    if (typeof window !== "undefined") window.scrollTo(0, 0);
  };
  // タイトルへ戻る (FighterGame / FighterOnline の onBackToTitle から呼ぶ)。
  // fighterInitialMode は null に戻す (次にローカルを開いたとき既定の cpu から始めるため)。
  const backToFighterTitle = () => {
    setFighterTitle(true);
    setFighterInitialMode(null);
  };

  const active = GAMES.find((g) => g.id === activeId);
  const daily = dailyGame();
  const lv = stats ? levelFromXp(stats.xp) : null;

  // H-06: お気に入りのピン留めを切り替える。
  const toggleFavorite = (id: GameKey) => {
    setFavorites((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      try {
        window.localStorage.setItem(FAVORITES_KEY, JSON.stringify(next));
      } catch {
        /* 保存できなくても表示は切り替える */
      }
      return next;
    });
  };
  // H-12: 案内カードを閉じて「見た」と記録する。
  const dismissGuide = () => {
    setGuideOpen(false);
    try {
      window.localStorage.setItem(GUIDE_KEY, "seen");
    } catch {
      /* noop */
    }
  };

  // H-05: 検索・カテゴリ・並び替えを適用したゲーム一覧。
  const visibleGames = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = GAMES.filter(
      (g) =>
        (categoryFilter === "すべて" || g.category === categoryFilter) &&
        (!q || g.title.toLowerCase().includes(q) || g.desc.toLowerCase().includes(q) || g.howTo.toLowerCase().includes(q)),
    );
    if (hubSort === "name") return [...list].sort((a, b) => a.title.localeCompare(b.title, "ja"));
    if (hubSort === "recent")
      return [...list].sort((a, b) => (stats?.games[b.id].lastPlayedAt ?? 0) - (stats?.games[a.id].lastPlayedAt ?? 0));
    if (hubSort === "played") return [...list].sort((a, b) => (stats?.games[b.id].played ?? 0) - (stats?.games[a.id].played ?? 0));
    return list;
  }, [searchQuery, categoryFilter, hubSort, stats]);

  // H-06: 最近遊んだゲーム (最終プレイ日時の新しい順・最大 4 本)。
  const recentGames = useMemo(() => {
    if (!stats) return [];
    return GAME_KEYS.map((k) => ({ key: k, at: stats.games[k].lastPlayedAt ?? null }))
      .filter((x): x is { key: GameKey; at: number } => x.at !== null)
      .sort((a, b) => b.at - a.at)
      .slice(0, 4);
  }, [stats]);

  // H-09: 戦績の投稿文テンプレート。
  const shareStatsText = (): string | null => {
    if (!stats || !lv) return null;
    const totalPlayed = GAME_KEYS.reduce((a, k) => a + stats.games[k].played, 0);
    const totalWins = GAME_KEYS.reduce((a, k) => a + stats.games[k].wins, 0);
    const most = [...GAME_KEYS].sort((a, b) => stats.games[b].played - stats.games[a].played)[0];
    return `🎮 xcord ゲーム戦績\nLv.${lv.level} ${rankTitle(lv.level)} ・ 合計 ${totalPlayed}戦 ${totalWins}勝 ・ ${stats.xp} XP\n一番遊んだゲーム: ${GAME_LABELS[most]} (${stats.games[most].played}戦)\n#ゲーム`;
  };
  const postStatsShare = async () => {
    const text = shareStatsText();
    if (!text || sharingStats) return;
    setSharingStats(true);
    try {
      const res = await fetch("/api/posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: text }),
      });
      pushToast(res.ok ? "戦績を投稿しました！" : "投稿に失敗しました", res.ok ? "achievement" : "xp");
    } catch {
      pushToast("投稿に失敗しました", "xp");
    } finally {
      setSharingStats(false);
    }
  };
  const copyStatsLink = async () => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${window.location.pathname}#ranking`);
      pushToast("戦績ページのリンクをコピーしました", "xp");
    } catch {
      pushToast("コピーできませんでした", "xp");
    }
  };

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
      <div ref={hubGameRef} className="space-y-4">
        <button type="button" onClick={closeGame} className="rounded-full border border-app bg-white/5 px-4 py-2 text-sm font-bold inline-flex items-center gap-1.5 hover:border-accent hover:bg-accent/10 hover:-translate-x-0.5 active:scale-[0.97] transition-all shadow-sm">
          <ArrowLeft size={16} /> 一覧に戻る
        </button>
        <div className="flex items-center gap-2 flex-wrap">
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
                  setHash("fighter");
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
                  setHash("fighter-online");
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
        </div>
        {/* 2048 は明るい配色、他のゲームは暗い配色で作られているため、背景を出し分ける */}
        <div className={`${active.light ? "game-card p-4" : "game-shell rounded-3xl p-3 sm:p-4"} game-pop`}>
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
            (fighterTitle ? (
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
        </div>
        <div className="flex justify-center pt-1">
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
          {/* プレイヤーカード */}
          {stats && lv && (
            <div className="card space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="font-bold">
                  Lv.{lv.level} <span className="text-sm font-medium text-muted">{rankTitle(lv.level)}</span>
                </div>
                <div className="text-xs text-muted tabular-nums">
                  {lv.current} / {lv.next} XP
                </div>
              </div>
              <div className="h-2 rounded-full bg-black/20 overflow-hidden" role="progressbar" aria-valuenow={Math.round(lv.progress * 100)} aria-valuemin={0} aria-valuemax={100}>
                <div className="h-full rounded-full game-btn-primary transition-[width] duration-700 ease-out" style={{ width: `${Math.round(lv.progress * 100)}%` }} />
              </div>
            </div>
          )}

          {/* デイリーチャレンジ */}
          <button
            type="button"
            onClick={() => openGame(daily)}
            className="card w-full text-left flex items-center gap-3 hover:border-accent transition-all duration-200 hover:-translate-y-0.5 active:scale-[0.98]"
          >
            <span className="w-11 h-11 rounded-2xl bg-emerald-500/15 flex items-center justify-center shrink-0">
              <CalendarCheck size={22} className={`text-emerald-400 ${stats?.daily.done ? "" : "game-wiggle"}`} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block font-bold text-sm">今日のデイリーチャレンジ: {GAME_LABELS[daily]}</span>
              <span className="block text-xs text-muted">
                {stats?.daily.done ? "達成済み！また明日挑戦しよう" : "勝つ (クリアする) とボーナス +50 XP"}
                {stats && stats.daily.streak > 0 && (
                  <span className="ml-2 inline-flex items-center gap-0.5 text-orange-400">
                    <Flame size={12} /> {stats.daily.streak}日連続
                  </span>
                )}
              </span>
            </span>
            <Play size={18} className="text-muted shrink-0" />
          </button>

          {/* H-13: 運営からのお知らせ (先頭をバナーに、残りは折りたたみ) */}
          <div className="card space-y-1.5">
            <div className="flex items-center gap-2">
              <Megaphone size={16} className="text-amber-400 shrink-0" />
              <h3 className="font-bold text-sm">運営からのお知らせ</h3>
              <span className="text-[10px] font-black px-1.5 py-0.5 rounded-full bg-rose-500 text-white">NEW</span>
            </div>
            <p className="text-sm">
              <span className="text-xs text-muted tabular-nums mr-1.5">{GAME_NEWS[0].date}</span>
              {GAME_NEWS[0].text}
            </p>
            <details className="text-xs">
              <summary className="cursor-pointer text-muted font-bold">過去のお知らせを見る</summary>
              <ul className="mt-1.5 space-y-1">
                {GAME_NEWS.slice(1).map((n) => (
                  <li key={n.date} className="text-muted">
                    <span className="tabular-nums mr-1.5">{n.date}</span>
                    {n.text}
                  </li>
                ))}
              </ul>
            </details>
          </div>

          {/* H-12: 初めての人への案内 (初回のみ表示・閉じると次回から出ない) */}
          {guideOpen && (
            <div className="card space-y-2" style={{ borderColor: "var(--accent)" }}>
              <div className="flex items-start justify-between gap-2">
                <h3 className="font-bold text-sm inline-flex items-center gap-1.5">
                  <Sparkles size={16} className="text-amber-400" /> はじめての人へ
                </h3>
                <button type="button" onClick={dismissGuide} aria-label="案内を閉じる" className="text-muted hover:text-primary shrink-0">
                  <X size={16} />
                </button>
              </div>
              <ol className="text-sm text-muted space-y-1 list-decimal list-inside">
                <li>下のタイルからゲームを選んで「遊ぶ」を押すだけ。登録や課金はいりません。</li>
                <li>勝つと XP がたまってレベルアップ。実績は「戦績・実績」タブで見られます。</li>
                <li>「今日のデイリーチャレンジ」を勝つとボーナス +50 XP がもらえます。</li>
              </ol>
            </div>
          )}

          {/* H-12: 初めての人におすすめ 3 本 */}
          <div className="card space-y-2">
            <h3 className="font-bold text-sm inline-flex items-center gap-1.5">
              <BookOpen size={15} className="text-emerald-400" /> 初めての人におすすめ
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {RECOMMENDED_GAMES.map((r) => {
                const g = GAMES.find((x) => x.id === r.id)!;
                return (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => openGame(r.id)}
                    className="rounded-xl border border-app p-3 text-left hover:border-accent active:scale-[0.98] transition-all"
                  >
                    <span className="flex items-center gap-2 font-bold text-sm">
                      <g.icon size={16} className="accent shrink-0" />
                      {g.title}
                    </span>
                    <span className="block text-xs text-muted mt-1">{r.reason}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* H-06: 最近遊んだゲーム (「つづきから」があるものは再開ボタン付き) */}
          {recentGames.length > 0 && (
            <div className="card space-y-2">
              <h3 className="font-bold text-sm inline-flex items-center gap-1.5">
                <History size={15} className="accent" /> 最近遊んだゲーム
              </h3>
              <div className="flex gap-2 overflow-x-auto pb-1">
                {recentGames.map(({ key, at }) => {
                  const g = GAMES.find((x) => x.id === key)!;
                  const resume = RESUMABLE_GAME_IDS.includes(key) ? resumes.find((r) => r.gameId === key) : undefined;
                  return (
                    <div key={key} className="flex gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => openGame(key)}
                        className="rounded-xl border border-app px-3 py-2 text-left hover:border-accent active:scale-[0.98] transition-all"
                      >
                        <span className="flex items-center gap-1.5 font-bold text-sm">
                          <g.icon size={15} className="accent" />
                          {g.title}
                        </span>
                        <span className="block text-xs text-muted mt-0.5">{fmtLastPlayed(at)}にプレイ</span>
                      </button>
                      {resume && (
                        <button
                          type="button"
                          onClick={() => resumeGame(key)}
                          className="rounded-xl border border-accent bg-accent/10 px-3 py-2 text-sm font-bold hover:bg-accent/20 active:scale-[0.98] transition-all whitespace-nowrap"
                        >
                          つづきから
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* H-06: お気に入り (ピン留めしたゲームのショートカット) */}
          {favorites.length > 0 && (
            <div className="card space-y-2">
              <h3 className="font-bold text-sm inline-flex items-center gap-1.5">
                <Star size={15} className="text-amber-400" /> お気に入り
              </h3>
              <div className="flex gap-2 flex-wrap">
                {favorites.map((id) => {
                  const g = GAMES.find((x) => x.id === id);
                  if (!g) return null;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => openGame(id)}
                      className="rounded-full border border-app px-3 py-1.5 text-sm font-bold inline-flex items-center gap-1.5 hover:border-accent active:scale-[0.97] transition-all"
                    >
                      <g.icon size={14} className="accent" />
                      {g.title}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* H-05: 検索・カテゴリ・並び替え */}
          <div className="space-y-2">
            <div className="relative">
              <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
              <input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="ゲームを検索（例：パズル・対戦）"
                aria-label="ゲームを検索"
                className="input w-full pl-9"
              />
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <div className="flex gap-1.5 flex-wrap" role="group" aria-label="カテゴリ">
                {GAME_CATEGORIES.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setCategoryFilter(c)}
                    aria-pressed={categoryFilter === c}
                    className={`px-3 py-1 rounded-full text-xs font-bold border border-app ${categoryFilter === c ? "bg-accent/15 border-accent" : "hover:border-accent"}`}
                  >
                    {c}
                  </button>
                ))}
              </div>
              <select
                value={hubSort}
                onChange={(e) => setHubSort(e.target.value as HubSort)}
                aria-label="並び替え"
                className="input ml-auto px-2 py-1 text-xs font-bold"
              >
                <option value="default">標準の順番</option>
                <option value="name">名前順</option>
                <option value="recent">最近遊んだ順</option>
                <option value="played">プレイ回数順</option>
              </select>
            </div>
            <p className="text-xs text-muted tabular-nums">
              {visibleGames.length}本のゲーム{searchQuery || categoryFilter !== "すべて" ? "が見つかりました" : ""}
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
            {visibleGames.map((g, i) => {
              const rec = stats?.games[g.id];
              const isFav = favorites.includes(g.id);
              const card = (
                <button
                  type="button"
                  onClick={() => openGame(g.id)}
                  className="card group relative text-left space-y-3 w-full transition-all duration-200 hover:-translate-y-1 hover:border-accent/70 hover:shadow-[0_20px_44px_rgba(124,92,255,0.28)] active:scale-[0.98]"
                >
                  {/* H-06: お気に入りのピン留め (カード内のボタンなので span で受け、親の onClick へは伝えない) */}
                  <span
                    role="button"
                    tabIndex={0}
                    aria-label={isFav ? "お気に入りから外す" : "お気に入りに追加"}
                    aria-pressed={isFav}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleFavorite(g.id);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        e.stopPropagation();
                        toggleFavorite(g.id);
                      }
                    }}
                    className="absolute top-2 right-2 z-10 w-8 h-8 rounded-full bg-black/30 flex items-center justify-center hover:bg-black/50"
                  >
                    <Star size={16} className={isFav ? "text-amber-400 fill-amber-400" : "text-white/70"} />
                  </span>
                  <div className="flex items-center gap-3">
                    <span className={`craft-tile-icon w-12 h-12 rounded-2xl ${g.tile} flex items-center justify-center shrink-0 transition-transform duration-200 group-hover:scale-110 group-hover:-rotate-6`}>
                      <g.icon size={26} />
                    </span>
                    <span className="min-w-0">
                      <span className="block font-bold text-base">
                        {g.title}
                        {NEW_GAME_IDS.includes(g.id) && (
                          <span className="ml-1.5 align-middle text-[10px] font-black px-1.5 py-0.5 rounded-full bg-rose-500 text-white">NEW</span>
                        )}
                      </span>
                      <span className="block text-xs text-muted inline-flex items-center gap-1">
                        {g.solo ? <User size={12} /> : <Users size={12} />}
                        {g.players}
                      </span>
                    </span>
                  </div>
                  <span className="block text-sm text-muted">{g.desc}</span>
                  {/* H-12: 各タイルへの「遊び方」表示 */}
                  <span className="block text-xs text-muted">遊び方：{g.howTo}</span>
                  {/* D-07 (2026-11-26 UI監査): スマッシュ対戦カードだけキャラ絵のキービジュアルを出す。
                      旧: 全カード均一のアイコン＋文字のみ。既存の公式レンダー3キャラを遅延読み込みする。 */}
                  {g.id === "fighter" && (
                    <span className="block">
                      <FighterKeyVisualStrip chars={FIGHTER_HUB_KEY_CHARS} size={44} />
                    </span>
                  )}
                  {rec && rec.played > 0 && (
                    <span className="block text-xs text-muted tabular-nums">
                      {rec.played}戦 {rec.wins}勝{rec.bestStreak >= 2 ? ` ・ 最高${rec.bestStreak}連勝` : ""}
                    </span>
                  )}
                  {(() => {
                    // B班: ベスト記録のチラ見せ (記録があるゲームだけ)。
                    const peek = stats ? bestPeekLabel(g.id, stats.records) : null;
                    return peek ? <span className="block text-xs font-bold text-amber-400/90 tabular-nums">🏆 {peek}</span> : null;
                  })()}
                  <span className="game-btn-primary w-full py-2.5 rounded-xl font-bold text-sm inline-flex items-center justify-center gap-1.5 group-hover:brightness-110">
                    <Play size={16} /> 遊ぶ
                  </span>
                </button>
              );
              // 途中保存があるゲームには「つづきから再開」を出す (チケット cmwvfuu1e)。
              // 「遊ぶ」は最初から、「つづきから再開」は保存された盤面から始める。
              const resume = RESUMABLE_GAME_IDS.includes(g.id) ? resumes.find((r) => r.gameId === g.id) : undefined;
              if (resume)
                return (
                  <div key={g.id} className="game-pop" style={{ animationDelay: `${i * 45}ms` }}>
                    <div className="space-y-2">
                      {card}
                      <button
                        type="button"
                        onClick={() => resumeGame(g.id)}
                        className="w-full py-2.5 rounded-xl font-bold text-sm inline-flex items-center justify-center gap-1.5 border border-accent bg-accent/10 hover:bg-accent/20 hover:-translate-y-0.5 active:scale-[0.98] transition-all"
                      >
                        <Play size={16} /> つづきから再開（{formatResumeAge(resume.savedAt)}）
                      </button>
                    </div>
                  </div>
                );
              // スマッシュ対戦だけオンライン対戦の入口を別ボタンで出す
              if (g.id !== "fighter" && g.id !== "mario")
                return (
                  <div key={g.id} className="game-pop" style={{ animationDelay: `${i * 45}ms` }}>
                    {card}
                  </div>
                );
              if (g.id === "mario")
                return (
                  <div key={g.id} className="game-pop" style={{ animationDelay: `${i * 45}ms` }}>
                    <div className="space-y-2">
                      {card}
                      <button
                        type="button"
                        onClick={() => {
                          openGame("mario");
                          setMarioCoop(true);
                        }}
                        className="w-full py-2.5 rounded-xl font-bold text-sm inline-flex items-center justify-center gap-1.5 border border-accent bg-accent/10 hover:bg-accent/20 hover:-translate-y-0.5 active:scale-[0.98] transition-all"
                      >
                        <Users size={16} /> マリオ協力
                      </button>
                    </div>
                  </div>
                );
              return (
                <div key={g.id} className="game-pop" style={{ animationDelay: `${i * 45}ms` }}>
                  <div className="space-y-2">
                    {card}
                    <button
                      type="button"
                      onClick={() => openGame("fighter", true)}
                      className="w-full py-2.5 rounded-xl font-bold text-sm inline-flex items-center justify-center gap-1.5 border border-accent bg-accent/10 hover:bg-accent/20 hover:-translate-y-0.5 active:scale-[0.98] transition-all"
                    >
                      <Wifi size={16} /> オンライン対戦
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
          {visibleGames.length === 0 && (
            <div className="card text-center py-8 space-y-1">
              <p className="font-bold text-sm">見つかりませんでした</p>
              <p className="text-xs text-muted">検索ワードやカテゴリを変えてみてください。</p>
              <button
                type="button"
                onClick={() => {
                  setSearchQuery("");
                  setCategoryFilter("すべて");
                }}
                className="btn-ghost border border-app text-sm mt-1 px-3 py-1.5 rounded-xl font-bold"
              >
                条件をリセット
              </button>
            </div>
          )}
          <p className="text-xs text-muted inline-flex items-center gap-1.5">
            <Gamepad2 size={14} /> 伝言ゲームはサーバー内のチャンネルから遊べます。戦績は CPU 対戦とひとり用ゲームのみ記録されます。
          </p>
        </div>
      )}

      {tab === "ranking" && stats && lv && (
        <div className="space-y-4 game-pop">
          <div className="card space-y-2">
            <div className="flex items-baseline gap-2">
              <span className="text-2xl font-black bg-gradient-to-r from-violet-400 to-pink-400 bg-clip-text text-transparent">Lv.{lv.level}</span>
              <span className="font-bold">{rankTitle(lv.level)}</span>
            </div>
            <div className="h-2.5 rounded-full bg-black/20 overflow-hidden" role="progressbar" aria-valuenow={Math.round(lv.progress * 100)} aria-valuemin={0} aria-valuemax={100}>
              <div className="h-full rounded-full game-btn-primary transition-[width] duration-700 ease-out" style={{ width: `${Math.round(lv.progress * 100)}%` }} />
            </div>
            <div className="text-xs text-muted tabular-nums">
              合計 {stats.xp} XP ・ 次のレベルまで {lv.next - lv.current} XP
            </div>
          </div>

          <div className="card flex items-center gap-3">
            <span className="w-11 h-11 rounded-2xl bg-emerald-500/15 flex items-center justify-center shrink-0">
              <CalendarCheck size={22} className="text-emerald-400" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block font-bold text-sm">今日のデイリーチャレンジ: {GAME_LABELS[daily]}</span>
              <span className="block text-xs text-muted">
                {stats.daily.done ? "達成済み！また明日挑戦しよう" : "勝つ (クリアする) とボーナス +50 XP"}
                {stats.daily.streak > 0 && (
                  <span className="ml-2 inline-flex items-center gap-0.5 text-orange-400">
                    <Flame size={12} /> {stats.daily.streak}日連続
                  </span>
                )}
              </span>
            </span>
            {!stats.daily.done && (
              <button type="button" onClick={() => openGame(daily)} className="game-btn-primary px-3.5 py-2 rounded-xl text-sm font-bold inline-flex items-center gap-1 shrink-0">
                <Play size={15} /> 挑戦する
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
            {/* H-09: 戦績の共有導線 (投稿文テンプレート付き・リンクをコピー) */}
            <div className="flex gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => void postStatsShare()}
                disabled={sharingStats}
                className="game-btn-primary px-3 py-1.5 rounded-xl text-xs font-bold inline-flex items-center gap-1 disabled:opacity-50"
              >
                <Send size={13} /> 戦績を投稿する
              </button>
              <button
                type="button"
                onClick={() => void copyStatsLink()}
                className="px-3 py-1.5 rounded-xl text-xs font-bold inline-flex items-center gap-1 border border-app hover:border-accent"
              >
                <Link2 size={13} /> リンクをコピー
              </button>
            </div>
            <div className="overflow-x-auto">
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
          <SeasonCountdown />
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
