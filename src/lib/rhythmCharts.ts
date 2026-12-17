// リズムゲームの曲リスト・譜面生成・判定ロジック。
// 曲は原曲音源 (.b64) で鳴らす。ILLIT は illitBgm.ts の audioFile 付きの
// 曲だけを自動で拾う (音源が増えればリストにも自動で増える)。
// aespa / H2H / IVE / NewJeans 以外のアーティストも原曲音源が
// public/<group>-audio/ に入ったら *_RHYTHM_SONGS に同じ形で追加する
// (ミュージックの多アーティスト対応と同じ 28 アーティスト構成)。
// 譜面は BPM と曲長から自動生成 (決定的な疑似乱数で毎回同じ譜面)。
// ノーツは 16 分グリッド上にのみ置き、各小節のダウンビートには必ず
// ノーツを置く (拍に合う譜面)。ロングは 1 拍・2 拍の長さ。
// このファイルの関数はすべて純粋関数 (ブラウザ依存なし) で、
// プローブ probe-rhythm-game.js から直接検証できる。
import { ILLIT_SONGS } from "./illitBgm";
import { versionedAudioUrl } from "./audioCacheVersion";
import { loadAudioWithFallback } from "./audioSource";

export type RhythmGroup =
  | "illit"
  | "aespa"
  | "h2h"
  | "ive"
  | "newjeans"
  | "ichijo-yuu"
  | "vaundy"
  | "ayumu-imazu"
  | "mrs-green-apple"
  | "milk"
  | "befirst"
  | "xg"
  | "ae-group"
  | "hana"
  | "genin"
  | "tws"
  | "issue"
  | "twice"
  | "ateez"
  | "a2o"
  | "news"
  | "yoasobi"
  | "riize"
  | "lessera"
  | "inmuking"
  | "yena"
  | "higedan"
  | "kingnu"
  | "kiiikiii"
;

export interface RhythmGroupMeta {
  id: RhythmGroup;
  label: string;
  artist: string;
  /** ジャケットのグラデーション (CSS)。 */
  gradient: string;
  /** アクセント色。 */
  accent: string;
}

export const RHYTHM_GROUPS: Record<RhythmGroup, RhythmGroupMeta> = {
  illit: {
    id: "illit",
    label: "ILLIT",
    artist: "ILLIT",
    gradient: "linear-gradient(135deg,#f472b6 0%,#a78bfa 55%,#38bdf8 100%)",
    accent: "#f472b6",
  },
  aespa: {
    id: "aespa",
    label: "aespa",
    artist: "aespa",
    gradient: "linear-gradient(135deg,#38bdf8 0%,#818cf8 55%,#e879f9 100%)",
    accent: "#38bdf8",
  },
  h2h: {
    id: "h2h",
    label: "Hearts2Hearts",
    artist: "Hearts2Hearts",
    gradient: "linear-gradient(135deg,#fb7185 0%,#fbbf24 55%,#f472b6 100%)",
    accent: "#fb7185",
  },
  ive: {
    id: "ive",
    label: "IVE",
    artist: "IVE",
    gradient: "linear-gradient(135deg,#e879f9 0%,#f472b6 55%,#818cf8 100%)",
    accent: "#e879f9",
  },
  newjeans: {
    id: "newjeans",
    label: "NewJeans",
    artist: "NewJeans",
    gradient: "linear-gradient(135deg,#60a5fa 0%,#38bdf8 55%,#a5b4fc 100%)",
    accent: "#60a5fa",
  },
  "ichijo-yuu": {
    id: "ichijo-yuu",
    label: "一条ゆう",
    artist: "一条ゆう",
    gradient: "linear-gradient(135deg,#22d3ee 0%,#38bdf8 55%,#a5f3fc 100%)",
    accent: "#22d3ee",
  },
  vaundy: {
    id: "vaundy",
    label: "Vaundy",
    artist: "Vaundy",
    gradient: "linear-gradient(135deg,#fb923c 0%,#f97316 55%,#ef4444 100%)",
    accent: "#f97316",
  },
  "ayumu-imazu": {
    id: "ayumu-imazu",
    label: "Ayumu Imazu",
    artist: "Ayumu Imazu",
    gradient: "linear-gradient(135deg,#fbbf24 0%,#f59e0b 55%,#fde68a 100%)",
    accent: "#f59e0b",
  },
  "mrs-green-apple": {
    id: "mrs-green-apple",
    label: "Mrs. GREEN APPLE",
    artist: "Mrs. GREEN APPLE",
    gradient: "linear-gradient(135deg,#4ade80 0%,#22c55e 55%,#86efac 100%)",
    accent: "#22c55e",
  },
  milk: {
    id: "milk",
    label: "M!LK",
    artist: "M!LK",
    gradient: "linear-gradient(135deg,#7dd3fc 0%,#38bdf8 55%,#bae6fd 100%)",
    accent: "#38bdf8",
  },
  befirst: {
    id: "befirst",
    label: "BE:FIRST",
    artist: "BE:FIRST",
    gradient: "linear-gradient(135deg,#facc15 0%,#eab308 55%,#a16207 100%)",
    accent: "#eab308",
  },
  xg: {
    id: "xg",
    label: "XG",
    artist: "XG",
    gradient: "linear-gradient(135deg,#a78bfa 0%,#8b5cf6 55%,#c4b5fd 100%)",
    accent: "#8b5cf6",
  },
  "ae-group": {
    id: "ae-group",
    label: "Aぇ! group",
    artist: "Aぇ! group",
    gradient: "linear-gradient(135deg,#f87171 0%,#ef4444 55%,#fca5a5 100%)",
    accent: "#ef4444",
  },
  hana: {
    id: "hana",
    label: "HANA",
    artist: "HANA",
    gradient: "linear-gradient(135deg,#f9a8d4 0%,#ec4899 55%,#fbcfe8 100%)",
    accent: "#ec4899",
  },
  genin: {
    id: "genin",
    label: "原因は自分にある。",
    artist: "原因は自分にある。",
    gradient: "linear-gradient(135deg,#c084fc 0%,#7c3aed 55%,#a78bfa 100%)",
    accent: "#7c3aed",
  },
  tws: {
    id: "tws",
    label: "TWS",
    artist: "TWS",
    gradient: "linear-gradient(135deg,#93c5fd 0%,#38bdf8 55%,#67e8f9 100%)",
    accent: "#60a5fa",
  },
  issue: {
    id: "issue",
    label: "IS:SUE",
    artist: "IS:SUE",
    gradient: "linear-gradient(135deg,#e879f9 0%,#d946ef 55%,#c026d3 100%)",
    accent: "#d946ef",
  },
  twice: {
    id: "twice",
    label: "TWICE",
    artist: "TWICE",
    gradient: "linear-gradient(135deg,#ff8fab 0%,#ffc2d1 55%,#ff4d9d 100%)",
    accent: "#ff4d9d",
  },
  ateez: {
    id: "ateez",
    label: "ATEEZ",
    artist: "ATEEZ",
    gradient: "linear-gradient(135deg,#f43f5e 0%,#f59e0b 55%,#7c3aed 100%)",
    accent: "#f43f5e",
  },
  a2o: {
    id: "a2o",
    label: "A2O",
    artist: "A2O",
    gradient: "linear-gradient(135deg,#38bdf8 0%,#a78bfa 55%,#f472b6 100%)",
    accent: "#38bdf8",
  },
  news: {
    id: "news",
    label: "NEWS",
    artist: "NEWS",
    gradient: "linear-gradient(135deg,#facc15 0%,#f97316 55%,#dc2626 100%)",
    accent: "#f59e0b",
  },
  yoasobi: {
    id: "yoasobi",
    label: "YOASOBI",
    artist: "YOASOBI",
    gradient: "linear-gradient(135deg,#ef4444 0%,#b91c1c 55%,#7f1d1d 100%)",
    accent: "#ef4444",
  },
  riize: {
    id: "riize",
    label: "RIIZE",
    artist: "RIIZE",
    gradient: "linear-gradient(135deg,#fb923c 0%,#ea580c 55%,#9a3412 100%)",
    accent: "#ea580c",
  },
  lessera: {
    id: "lessera",
    label: "LE SSERAFIM",
    artist: "LE SSERAFIM",
    gradient: "linear-gradient(135deg,#1e40af 0%,#3b82f6 55%,#0f172a 100%)",
    accent: "#3b82f6",
  },
  inmuking: {
    id: "inmuking",
    label: "YAJU-MC",
    artist: "YAJU-MC",
    gradient: "linear-gradient(135deg,#eab308 0%,#f59e0b 55%,#78350f 100%)",
    accent: "#eab308",
  },
  yena: {
    id: "yena",
    label: "YENA",
    artist: "YENA",
    gradient: "linear-gradient(135deg,#f472b6 0%,#fb7185 55%,#be185d 100%)",
    accent: "#f472b6",
  },
  higedan: {
    id: "higedan",
    label: "Official髭男dism",
    artist: "Official髭男dism",
    gradient: "linear-gradient(135deg,#ea580c 0%,#f97316 55%,#7c2d12 100%)",
    accent: "#ea580c",
  },
  kingnu: {
    id: "kingnu",
    label: "King Gnu",
    artist: "King Gnu",
    gradient: "linear-gradient(135deg,#b91c1c 0%,#7f1d1d 55%,#111827 100%)",
    accent: "#b91c1c",
  },
  kiiikiii: {
    id: "kiiikiii",
    label: "KiiiKiii",
    artist: "KiiiKiii",
    gradient: "linear-gradient(135deg,#67e8f9 0%,#22d3ee 55%,#0e7490 100%)",
    accent: "#22d3ee",
  },
};

export type RhythmDifficulty = "easy" | "normal" | "hard" | "expert";

export const RHYTHM_DIFFICULTIES: { id: RhythmDifficulty; label: string; color: string }[] = [
  { id: "easy", label: "EASY", color: "#4ade80" },
  { id: "normal", label: "NORMAL", color: "#38bdf8" },
  { id: "hard", label: "HARD", color: "#fbbf24" },
  { id: "expert", label: "EXPERT", color: "#f472b6" },
];

export interface RhythmSong {
  /** グループ内で一意 (例: "magnetic")。 */
  id: string;
  group: RhythmGroup;
  title: string;
  /** 原曲のテンポ (BPM)。譜面生成の拍グリッドに使う。 */
  bpm: number;
  /** 原曲音源の長さ (秒)。 */
  durationSec: number;
  /** 原曲音源ファイル (public 以下の .b64 パス)。 */
  audioFile: string;
  /** 原曲音源が分割されている場合の分割数 (例: 2)。
   * プッシュ上限 (~5MB) を超える曲は .opus.b64 を 4 文字境界で分割し
   * `${audioFile}.part1` / `.part2` … に置く。省略時は 1 (分割なし)。 */
  audioParts?: number;
  /** 曲頭の無音・カウント分 (ms)。既定 0。 */
  offsetMs?: number;
  /** 区間別オフセット。譜面時刻 (grid time, 秒) の区切り untilSec と、その
   * 区間に適用する絶対オフセット offsetMs の配列。untilSec 昇順、最後の区間は
   * 曲末まで。指定がない区間は offsetMs が適用される。区間ずれ (単一オフセッ
   * トでは直らない曲) 用。 */
  offsetSections?: Array<{ untilSec: number; offsetMs: number }>;
  /** パリティシフト (ms)。奇数16分ステップ (16分裏拍) のノーツだけに加える
   * 追加シフト。偶数層 (8分グリッド) と奇数層で残差が系統的にずれる曲用。
   * + なら奇数ノーツがその分だけ遅く鳴る (音源イベントに寄る)。区間別
   * オフセットと併用可 (両シフトの和が適用される)。 */
  parityShiftMs?: number;
  /** 難易度別オフセット (ms)。難易度ごとの実効オフセットへの加算分。
   * 例: { expert: -35 } は expert だけ実効オフセットが 35ms 小さくなる
   * (ノーツが 35ms 早く鳴る)。値が無い難易度は 0。曲共通の offsetMs
   * では直らない難易度固有のずれ (弱ノーツ比率の違いによる測定器との
   * 相互作用など) 用。区間別オフセット・パリティシフトと併用可
   * (全シフトの和が適用される)。 */
  difficultyOffsets?: { easy?: number; normal?: number; hard?: number; expert?: number };
}

/** aespa の曲。原曲音源が public/aespa-audio/ に入ったらここに追加する。
 * 形は ILLIT と同じ (id / group: "aespa" / title / bpm / durationSec /
 * audioFile: "/aespa-audio/<id>.opus.b64")。 */
export const AESPA_RHYTHM_SONGS: RhythmSong[] = [
  { id: "aespa-supernova", group: "aespa", title: "Supernova", bpm: 120, durationSec: 179, audioFile: "/aespa-audio/supernova.opus.b64" },
  { id: "aespa-armageddon", group: "aespa", title: "Armageddon", bpm: 92, durationSec: 196, audioFile: "/aespa-audio/armageddon.opus.b64" },
  { id: "aespa-whiplash", group: "aespa", title: "Whiplash", bpm: 126, durationSec: 183, audioFile: "/aespa-audio/whiplash.opus.b64" },
  { id: "aespa-next-level", group: "aespa", title: "Next Level", bpm: 109, durationSec: 221, audioFile: "/aespa-audio/next-level.opus.b64" },
  { id: "aespa-savage", group: "aespa", title: "Savage", bpm: 147, durationSec: 238, audioFile: "/aespa-audio/savage.opus.b64", audioParts: 2 },
  { id: "aespa-black-mamba", group: "aespa", title: "Black Mamba", bpm: 90, durationSec: 175, audioFile: "/aespa-audio/black-mamba.opus.b64" },
  { id: "aespa-spicy", group: "aespa", title: "Spicy", bpm: 115, durationSec: 197, audioFile: "/aespa-audio/spicy.opus.b64" },
  { id: "aespa-drama", group: "aespa", title: "Drama", bpm: 131, durationSec: 215, audioFile: "/aespa-audio/drama.opus.b64" },
  { id: "aespa-girls", group: "aespa", title: "Girls", bpm: 140, durationSec: 186, audioFile: "/aespa-audio/girls.opus.b64" },
  { id: "aespa-illusion", group: "aespa", title: "Illusion", bpm: 102, durationSec: 194, audioFile: "/aespa-audio/illusion.opus.b64" },
  { id: "aespa-hold-on-tight", group: "aespa", title: "Hold On Tight", bpm: 100, durationSec: 150, audioFile: "/aespa-audio/hold-on-tight.opus.b64" },
  { id: "aespa-better-things", group: "aespa", title: "Better Things", bpm: 104, durationSec: 150, audioFile: "/aespa-audio/better-things.opus.b64" },
  { id: "aespa-hot-mess", group: "aespa", title: "Hot Mess", bpm: 128, durationSec: 150, audioFile: "/aespa-audio/hot-mess.opus.b64" },
  { id: "aespa-dirty-work", group: "aespa", title: "Dirty Work", bpm: 124, durationSec: 150, audioFile: "/aespa-audio/dirty-work.opus.b64" },
  { id: "aespa-rich-man", group: "aespa", title: "Rich Man", bpm: 122, durationSec: 150, audioFile: "/aespa-audio/rich-man.opus.b64" },
  { id: "aespa-lemonade", group: "aespa", title: "LEMONADE", bpm: 128, durationSec: 191, audioFile: "/aespa-audio/lemonade.opus.b64" },
  { id: "aespa-drift", group: "aespa", title: "Drift", bpm: 200, durationSec: 177, audioFile: "/aespa-audio/drift.opus.b64" },
];

/** Hearts2Hearts の曲。原曲音源が public/h2h-audio/ に入ったらここに追加する。
 * 形は ILLIT と同じ (audioFile: "/h2h-audio/<id>.opus.b64")。 */
export const H2H_RHYTHM_SONGS: RhythmSong[] = [
  { id: "h2h-the-chase", group: "h2h", title: "The Chase", bpm: 120, durationSec: 150, audioFile: "/h2h-audio/the-chase.opus.b64" },
  { id: "h2h-butterflies", group: "h2h", title: "Butterflies", bpm: 112, durationSec: 150, audioFile: "/h2h-audio/butterflies.opus.b64" },
  { id: "h2h-style", group: "h2h", title: "STYLE", bpm: 122, durationSec: 209, audioFile: "/h2h-audio/style.opus.b64" },
  { id: "h2h-focus", group: "h2h", title: "FOCUS", bpm: 122, durationSec: 177, audioFile: "/h2h-audio/focus.opus.b64" },
  { id: "h2h-pretty-please", group: "h2h", title: "Pretty Please", bpm: 204, durationSec: 204, audioFile: "/h2h-audio/pretty-please.opus.b64" },
  { id: "h2h-rude", group: "h2h", title: "RUDE!", bpm: 128, durationSec: 200, audioFile: "/h2h-audio/rude.opus.b64" },
  { id: "h2h-lemon-tang", group: "h2h", title: "Lemon Tang", bpm: 125, durationSec: 163, audioFile: "/h2h-audio/lemon-tang.opus.b64" },
  { id: "h2h-iconic-heart", group: "h2h", title: "ICONIC HEART", bpm: 150, durationSec: 189, audioFile: "/h2h-audio/iconic-heart.opus.b64" },
  { id: "h2h-moonride", group: "h2h", title: "Moonride", bpm: 129, durationSec: 175, audioFile: "/h2h-audio/moonride.opus.b64" },
  { id: "h2h-apple-pie", group: "h2h", title: "Apple Pie", bpm: 110, durationSec: 186, audioFile: "/h2h-audio/apple-pie.opus.b64" },
  { id: "h2h-flutter", group: "h2h", title: "Flutter", bpm: 120, durationSec: 185, audioFile: "/h2h-audio/flutter.opus.b64" },
  { id: "h2h-blue-moon", group: "h2h", title: "Blue Moon", bpm: 95, durationSec: 177, audioFile: "/h2h-audio/blue-moon.opus.b64" },
  { id: "h2h-iconic-heart-jp", group: "h2h", title: "ICONIC HEART (Japanese Ver.)", bpm: 150, durationSec: 189, audioFile: "/h2h-audio/iconic-heart-jp.opus.b64" },
  { id: "h2h-lemon-tang-jp", group: "h2h", title: "Lemon Tang (Japanese Ver.)", bpm: 125, durationSec: 161, audioFile: "/h2h-audio/lemon-tang-jp.opus.b64" },
  { id: "h2h-rude-jp", group: "h2h", title: "RUDE! (Japanese Ver.)", bpm: 128, durationSec: 196, audioFile: "/h2h-audio/rude-jp.opus.b64" },
  { id: "h2h-candy-box-lover", group: "h2h", title: "Candy Box Lover", bpm: 128, durationSec: 175, audioFile: "/h2h-audio/candy-box-lover.opus.b64" },
  { id: "h2h-baby-steps", group: "h2h", title: "Baby Steps", bpm: 142, durationSec: 171, audioFile: "/h2h-audio/baby-steps.opus.b64" },
  { id: "h2h-next-chapter", group: "h2h", title: "Next Chapter", bpm: 133, durationSec: 179, audioFile: "/h2h-audio/next-chapter.opus.b64" },
];

/** IVE の曲。原曲音源が public/ive-audio/ に入ったらここに追加する。
 * 形は ILLIT と同じ (audioFile: "/ive-audio/<id>.opus.b64")。 */
export const IVE_RHYTHM_SONGS: RhythmSong[] = [
  { id: "ive-looks-can-kill", group: "ive", title: "Looks Can Kill", bpm: 130, durationSec: 196, audioFile: "/ive-audio/looks-can-kill.opus.b64" },
  { id: "ive-eleven", group: "ive", title: "ELEVEN", bpm: 120, durationSec: 179, audioFile: "/ive-audio/eleven.opus.b64" },
  { id: "ive-love-dive", group: "ive", title: "LOVE DIVE", bpm: 118, durationSec: 177, audioFile: "/ive-audio/love-dive.opus.b64" },
  { id: "ive-after-like", group: "ive", title: "After LIKE", bpm: 125, durationSec: 177, audioFile: "/ive-audio/after-like.opus.b64" },
  { id: "ive-kitsch", group: "ive", title: "Kitsch", bpm: 130, durationSec: 194, audioFile: "/ive-audio/kitsch.opus.b64" },
  { id: "ive-i-am", group: "ive", title: "I AM", bpm: 120, durationSec: 183, audioFile: "/ive-audio/i-am.opus.b64" },
  { id: "ive-baddie", group: "ive", title: "Baddie", bpm: 132, durationSec: 154, audioFile: "/ive-audio/baddie.opus.b64" },
  { id: "ive-either-way", group: "ive", title: "Either Way", bpm: 96, durationSec: 167, audioFile: "/ive-audio/either-way.opus.b64" },
  { id: "ive-heya", group: "ive", title: "HEYA", bpm: 128, durationSec: 189, audioFile: "/ive-audio/heya.opus.b64" },
  { id: "ive-accendio", group: "ive", title: "Accendio", bpm: 126, durationSec: 192, audioFile: "/ive-audio/accendio.opus.b64" },
  { id: "ive-rebel-heart", group: "ive", title: "REBEL HEART", bpm: 132, durationSec: 188, audioFile: "/ive-audio/rebel-heart.opus.b64" },
  { id: "ive-attitude", group: "ive", title: "ATTITUDE", bpm: 118, durationSec: 206, audioFile: "/ive-audio/attitude.opus.b64" },
  { id: "ive-tko", group: "ive", title: "TKO", bpm: 105, durationSec: 186, audioFile: "/ive-audio/tko.opus.b64" },
  { id: "ive-xoxz", group: "ive", title: "XOXZ", bpm: 98, durationSec: 157, audioFile: "/ive-audio/xoxz.opus.b64" },
  { id: "ive-mirror-mirror", group: "ive", title: "Mirror Mirror", bpm: 97, durationSec: 196, audioFile: "/ive-audio/mirror-mirror.opus.b64" },
  { id: "ive-snakeskin", group: "ive", title: "SNAKESKIN", bpm: 160, durationSec: 197, audioFile: "/ive-audio/snakeskin.opus.b64" },
  { id: "ive-glow-motion", group: "ive", title: "Glow Motion", bpm: 140, durationSec: 175, audioFile: "/ive-audio/glow-motion.opus.b64" },
  { id: "ive-girls-girls-girls", group: "ive", title: "Girls Girls Girls", bpm: 100, durationSec: 159, audioFile: "/ive-audio/girls-girls-girls.opus.b64" },
  { id: "ive-crumbs", group: "ive", title: "CRUMBS", bpm: 130, durationSec: 185, audioFile: "/ive-audio/crumbs.opus.b64" },
  { id: "ive-bang-bang", group: "ive", title: "BANG BANG", bpm: 152, durationSec: 178, audioFile: "/ive-audio/bang-bang.opus.b64" },
  { id: "ive-blackhole", group: "ive", title: "BLACKHOLE", bpm: 126, durationSec: 194, audioFile: "/ive-audio/blackhole.opus.b64" },
  { id: "ive-fireworks", group: "ive", title: "Fireworks", bpm: 132, durationSec: 180, audioFile: "/ive-audio/fireworks.opus.b64" },
  { id: "ive-mine", group: "ive", title: "Mine", bpm: 129, durationSec: 190, audioFile: "/ive-audio/mine.opus.b64" },
  { id: "ive-off-the-record", group: "ive", title: "Off The Record", bpm: 108, durationSec: 189, audioFile: "/ive-audio/off-the-record.opus.b64" },
];

/** NewJeans の曲。原曲音源が public/newjeans-audio/ に入ったらここに追加する。
 * 形は ILLIT と同じ (audioFile: "/newjeans-audio/<id>.opus.b64")。 */
export const NEWJEANS_RHYTHM_SONGS: RhythmSong[] = [
  { id: "newjeans-attention", group: "newjeans", title: "Attention", bpm: 105, durationSec: 180, audioFile: "/newjeans-audio/attention.opus.b64" },
  { id: "newjeans-hype-boy", group: "newjeans", title: "Hype Boy", bpm: 100, durationSec: 179, audioFile: "/newjeans-audio/hype-boy.opus.b64" },
  { id: "newjeans-ditto", group: "newjeans", title: "Ditto", bpm: 134, durationSec: 186, audioFile: "/newjeans-audio/ditto.opus.b64" },
  { id: "newjeans-omg", group: "newjeans", title: "OMG", bpm: 127, durationSec: 212, audioFile: "/newjeans-audio/omg.opus.b64" },
  { id: "newjeans-super-shy", group: "newjeans", title: "Super Shy", bpm: 150, durationSec: 155, audioFile: "/newjeans-audio/super-shy.opus.b64" },
  { id: "newjeans-eta", group: "newjeans", title: "ETA", bpm: 130, durationSec: 151, audioFile: "/newjeans-audio/eta.opus.b64" },
  { id: "newjeans-cool-with-you", group: "newjeans", title: "Cool With You", bpm: 100, durationSec: 147, audioFile: "/newjeans-audio/cool-with-you.opus.b64" },
  { id: "newjeans-how-sweet", group: "newjeans", title: "How Sweet", bpm: 120, durationSec: 219, audioFile: "/newjeans-audio/how-sweet.opus.b64", audioParts: 2 },
  { id: "newjeans-bubble-gum", group: "newjeans", title: "Bubble Gum", bpm: 105, durationSec: 199, audioFile: "/newjeans-audio/bubble-gum.opus.b64" },
  { id: "newjeans-supernatural", group: "newjeans", title: "Supernatural", bpm: 109, durationSec: 191, audioFile: "/newjeans-audio/supernatural.opus.b64" },
  { id: "newjeans-right-now", group: "newjeans", title: "Right Now", bpm: 172, durationSec: 175, audioFile: "/newjeans-audio/right-now.opus.b64" },
  { id: "newjeans-cookie", group: "newjeans", title: "Cookie", bpm: 157, durationSec: 234, audioFile: "/newjeans-audio/cookie.opus.b64", audioParts: 2 },
  { id: "newjeans-hurt", group: "newjeans", title: "Hurt", bpm: 180, durationSec: 174, audioFile: "/newjeans-audio/hurt.opus.b64" },
  { id: "newjeans-gods", group: "newjeans", title: "GODS", bpm: 146, durationSec: 220, audioFile: "/newjeans-audio/gods.opus.b64" },
  { id: "newjeans-asap", group: "newjeans", title: "ASAP", bpm: 130, durationSec: 134, audioFile: "/newjeans-audio/asap.opus.b64" },
  { id: "newjeans-get-up", group: "newjeans", title: "Get Up", bpm: 85, durationSec: 37, audioFile: "/newjeans-audio/get-up.opus.b64" },
  { id: "newjeans-zero", group: "newjeans", title: "Zero", bpm: 172, durationSec: 154, audioFile: "/newjeans-audio/zero.opus.b64" },
];
/** 一条ゆう の曲。原曲音源が public/ichijo-yuu-audio/ に入ったらここに追加する。 */
export const ICHIJO_YUU_RHYTHM_SONGS: RhythmSong[] = [
  { id: "ichijo-yuu-tamagawa", group: "ichijo-yuu", title: "多摩川で、恋…したい♡", bpm: 122, durationSec: 267, audioFile: "/ichijo-yuu-audio/tamagawa.opus.b64", audioParts: 2 },
];

/** Vaundy の曲。原曲音源が public/vaundy-audio/ に入ったらここに追加する。 */
export const VAUNDY_RHYTHM_SONGS: RhythmSong[] = [
  { id: "vaundy-shiawase", group: "vaundy", title: "しわあわせ", bpm: 80, durationSec: 255, audioFile: "/vaundy-audio/shiawase.opus.b64", audioParts: 2 },
  { id: "vaundy-kaiju-no-hanauta", group: "vaundy", title: "怪獣の花唄", bpm: 150, durationSec: 225, audioFile: "/vaundy-audio/kaiju-no-hanauta.opus.b64" },
  { id: "vaundy-odori-ko", group: "vaundy", title: "踊り子", bpm: 157, durationSec: 245, audioFile: "/vaundy-audio/odori-ko.opus.b64" },
  { id: "vaundy-fukakouryoku", group: "vaundy", title: "不可幸力", bpm: 94, durationSec: 201, audioFile: "/vaundy-audio/fukakouryoku.opus.b64" },
  { id: "vaundy-napori", group: "vaundy", title: "napori", bpm: 130, durationSec: 204, audioFile: "/vaundy-audio/napori.opus.b64" },
  { id: "vaundy-hanauranai", group: "vaundy", title: "花占い", bpm: 135, durationSec: 236, audioFile: "/vaundy-audio/hanauranai.opus.b64" },
  { id: "vaundy-tokyo-flash", group: "vaundy", title: "東京フラッシュ", bpm: 110.3, durationSec: 262, audioFile: "/vaundy-audio/tokyo-flash.opus.b64", audioParts: 2 },
  { id: "vaundy-time-paradox", group: "vaundy", title: "タイムパラドックス", bpm: 82, durationSec: 285, audioFile: "/vaundy-audio/time-paradox.opus.b64", audioParts: 2 },
  { id: "vaundy-sonna-bitter-na-hanashi", group: "vaundy", title: "そんなbitterな話", bpm: 178, durationSec: 302, audioFile: "/vaundy-audio/sonna-bitter-na-hanashi.opus.b64", audioParts: 2 },
  { id: "vaundy-koikaze-ni-nosete", group: "vaundy", title: "恋風邪にのせて", bpm: 118, durationSec: 302, audioFile: "/vaundy-audio/koikaze-ni-nosete.opus.b64", audioParts: 2 },
  { id: "vaundy-chainsaw-blood", group: "vaundy", title: "CHAINSAW BLOOD", bpm: 147, durationSec: 227, audioFile: "/vaundy-audio/chainsaw-blood.opus.b64" },
  { id: "vaundy-nakijizo", group: "vaundy", title: "泣き地蔵", bpm: 120, durationSec: 163, audioFile: "/vaundy-audio/nakijizo.opus.b64" },
];

/** Ayumu Imazu の曲。原曲音源が public/ayumu-imazu-audio/ に入ったらここに追加する。 */
export const AYUMU_IMAZU_RHYTHM_SONGS: RhythmSong[] = [
  { id: "ayumu-imazu-musubi", group: "ayumu-imazu", title: "結び", bpm: 106, durationSec: 205, audioFile: "/ayumu-imazu-audio/musubi.opus.b64" },
];

/** Mrs. GREEN APPLE の曲。原曲音源が public/mrs-green-apple-audio/ に入ったらここに追加する。 */
export const MRS_GREEN_APPLE_RHYTHM_SONGS: RhythmSong[] = [
  { id: "mrs-green-apple-cinderella", group: "mrs-green-apple", title: "シンデレラ", bpm: 135, durationSec: 275, audioFile: "/mrs-green-apple-audio/cinderella.opus.b64", audioParts: 2 },
  { id: "mrs-green-apple-wanted-wanted", group: "mrs-green-apple", title: "WanteD! WanteD!", bpm: 160, durationSec: 213, audioFile: "/mrs-green-apple-audio/wanted-wanted.opus.b64" },
  { id: "mrs-green-apple-dance-hall", group: "mrs-green-apple", title: "ダンスホール", bpm: 110, durationSec: 203, audioFile: "/mrs-green-apple-audio/dance-hall.opus.b64" },
  { id: "mrs-green-apple-ao-to-natsu", group: "mrs-green-apple", title: "青と夏", bpm: 185, durationSec: 273, audioFile: "/mrs-green-apple-audio/ao-to-natsu.opus.b64", audioParts: 2 },
  { id: "mrs-green-apple-inferno", group: "mrs-green-apple", title: "インフェルノ", bpm: 185, durationSec: 221, audioFile: "/mrs-green-apple-audio/inferno.opus.b64" },
  { id: "mrs-green-apple-lilac", group: "mrs-green-apple", title: "ライラック", bpm: 150, durationSec: 288, audioFile: "/mrs-green-apple-audio/lilac.opus.b64", audioParts: 2 },
];

/** M!LK の曲。原曲音源が public/milk-audio/ に入ったらここに追加する。 */
export const MILK_RHYTHM_SONGS: RhythmSong[] = [
  { id: "milk-zattsu-choujou", group: "milk", title: "ザッツ!超常", bpm: 152, durationSec: 203, audioFile: "/milk-audio/zattsu-choujou.opus.b64" },
  { id: "milk-iijan", group: "milk", title: "イイじゃん", bpm: 135, durationSec: 198, audioFile: "/milk-audio/iijan.opus.b64" },
];

/** BE:FIRST の曲。原曲音源が public/befirst-audio/ に入ったらここに追加する。 */
export const BEFIRST_RHYTHM_SONGS: RhythmSong[] = [
  { id: "befirst-now-u-know", group: "befirst", title: "NOW U KNOW", bpm: 100, durationSec: 187, audioFile: "/befirst-audio/now-u-know.opus.b64" },
  { id: "befirst-boom-boom-back", group: "befirst", title: "Boom Boom Back", bpm: 100, durationSec: 188, audioFile: "/befirst-audio/boom-boom-back.opus.b64" },
  { id: "befirst-mainstream", group: "befirst", title: "Mainstream", bpm: 100, durationSec: 207, audioFile: "/befirst-audio/mainstream.opus.b64", audioParts: 1 },
  { id: "befirst-smile-again", group: "befirst", title: "Smile Again", bpm: 108, durationSec: 222, audioFile: "/befirst-audio/smile-again.opus.b64", audioParts: 1 },
];

/** XG の曲。原曲音源が public/xg-audio/ に入ったらここに追加する。 */
export const XG_RHYTHM_SONGS: RhythmSong[] = [
  { id: "xg-depends", group: "xg", title: "DEPENDS", bpm: 111, durationSec: 195, audioFile: "/xg-audio/depends.opus.b64" },
  { id: "xg-shooting-star", group: "xg", title: "SHOOTING STAR", bpm: 163, durationSec: 204, audioFile: "/xg-audio/shooting-star.opus.b64" },
  { id: "xg-woke-up", group: "xg", title: "WOKE UP", bpm: 147, durationSec: 192, audioFile: "/xg-audio/woke-up.opus.b64", audioParts: 1 },
  { id: "xg-left-right", group: "xg", title: "LEFT RIGHT", bpm: 100, durationSec: 208, audioFile: "/xg-audio/left-right.opus.b64", audioParts: 1 },
];

/** Aぇ! group の曲。原曲音源が public/ae-group-audio/ に入ったらここに追加する。 */
export const AE_GROUP_RHYTHM_SONGS: RhythmSong[] = [
  { id: "ae-group-emotion", group: "ae-group", title: "Emotion", bpm: 190, durationSec: 187, audioFile: "/ae-group-audio/emotion.opus.b64" },
  { id: "ae-group-beginning", group: "ae-group", title: "《A》BEGINNING", bpm: 125, durationSec: 234, audioFile: "/ae-group-audio/beginning.opus.b64" },
];

/** HANA の曲。原曲音源が public/hana-audio/ に入ったらここに追加する。 */
export const HANA_RHYTHM_SONGS: RhythmSong[] = [
  { id: "hana-slidin", group: "hana", title: "Slidin", bpm: 150, durationSec: 159, audioFile: "/hana-audio/slidin.opus.b64" },
  { id: "hana-rose", group: "hana", title: "ROSE", bpm: 83, durationSec: 166, audioFile: "/hana-audio/rose.opus.b64" },
  { id: "hana-blue-jeans", group: "hana", title: "Blue Jeans", bpm: 74, durationSec: 206, audioFile: "/hana-audio/blue-jeans.opus.b64", audioParts: 1 },
];

/** 原因は自分にある。 の曲。原曲音源が public/genin-audio/ に入ったらここに追加する。 */
export const GENIN_RHYTHM_SONGS: RhythmSong[] = [
  { id: "genin-lovelyson", group: "genin", title: "ラブリーズン", bpm: 83, durationSec: 217, audioFile: "/genin-audio/lovelyson.opus.b64" },
];

/** TWS の曲。原曲音源が public/tws-audio/ に入ったらここに追加する。 */
export const TWS_RHYTHM_SONGS: RhythmSong[] = [
  { id: "tws-call-my-name", group: "tws", title: "Call My Name", bpm: 166, durationSec: 158, audioFile: "/tws-audio/call-my-name.opus.b64" },
  { id: "tws-overdrive", group: "tws", title: "OVERDRIVE", bpm: 104, durationSec: 160, audioFile: "/tws-audio/overdrive.opus.b64" },
  { id: "tws-hajimemashite", group: "tws", title: "はじめまして", bpm: 113, durationSec: 184, audioFile: "/tws-audio/hajimemashite.opus.b64", audioParts: 1 },
];

/** IS:SUE の曲。原曲音源が public/issue-audio/ に入ったらここに追加する。 */
export const ISSUE_RHYTHM_SONGS: RhythmSong[] = [
  { id: "issue-new-look", group: "issue", title: "New Look", bpm: 130, durationSec: 186, audioFile: "/issue-audio/new-look.opus.b64" },
];


/** TWICE の曲。原曲音源が public/twice-audio/ に入ったらここに追加する。 */
export const TWICE_RHYTHM_SONGS: RhythmSong[] = [
  { id: "twice-what-is-love", group: "twice", title: "What is Love?", bpm: 105, durationSec: 209, audioFile: "/twice-audio/what-is-love.opus.b64" },
  { id: "twice-fancy", group: "twice", title: "FANCY", bpm: 100, durationSec: 214, audioFile: "/twice-audio/fancy.opus.b64" },
  { id: "twice-the-feels", group: "twice", title: "The Feels", bpm: 120, durationSec: 198, audioFile: "/twice-audio/the-feels.opus.b64" },
  { id: "twice-i-cant-stop-me", group: "twice", title: "I CAN'T STOP ME", bpm: 118, durationSec: 206, audioFile: "/twice-audio/i-cant-stop-me.opus.b64" },
  { id: "twice-feel-special", group: "twice", title: "Feel Special", bpm: 110, durationSec: 206, audioFile: "/twice-audio/feel-special.opus.b64" },
  { id: "twice-strategy", group: "twice", title: "Strategy (feat. Megan Thee Stallion)", bpm: 110, durationSec: 202, audioFile: "/twice-audio/strategy.opus.b64" },
  { id: "twice-talk-that-talk", group: "twice", title: "Talk that Talk", bpm: 200, durationSec: 172, audioFile: "/twice-audio/talk-that-talk.opus.b64" },
  { id: "twice-yes-or-yes", group: "twice", title: "YES or YES", bpm: 110, durationSec: 238, audioFile: "/twice-audio/yes-or-yes.opus.b64", audioParts: 2 },
  { id: "twice-dance-the-night-away", group: "twice", title: "Dance The Night Away", bpm: 120, durationSec: 182, audioFile: "/twice-audio/dance-the-night-away.opus.b64" },
  { id: "twice-tt", group: "twice", title: "TT", bpm: 123, durationSec: 213, audioFile: "/twice-audio/tt.opus.b64", audioParts: 2 },
  { id: "twice-cheer-up", group: "twice", title: "CHEER UP", bpm: 115, durationSec: 208, audioFile: "/twice-audio/cheer-up.opus.b64" },
  { id: "twice-one-spark", group: "twice", title: "ONE SPARK", bpm: 104, durationSec: 184, audioFile: "/twice-audio/one-spark.opus.b64" },
  { id: "twice-this-is-for", group: "twice", title: "THIS IS FOR", bpm: 224, durationSec: 131, audioFile: "/twice-audio/this-is-for.opus.b64" },
  { id: "twice-set-me-free", group: "twice", title: "SET ME FREE", bpm: 132, durationSec: 182, audioFile: "/twice-audio/set-me-free.opus.b64" },
  { id: "twice-moonlight-sunrise", group: "twice", title: "MOONLIGHT SUNRISE", bpm: 100, durationSec: 180, audioFile: "/twice-audio/moonlight-sunrise.opus.b64" },
  { id: "twice-takedown", group: "twice", title: "TAKEDOWN", bpm: 140, durationSec: 181, audioFile: "/twice-audio/takedown.opus.b64" },
  { id: "twice-likey", group: "twice", title: "LIKEY", bpm: 132, durationSec: 208, audioFile: "/twice-audio/likey.opus.b64" },
  { id: "twice-knock-knock", group: "twice", title: "KNOCK KNOCK", bpm: 130, durationSec: 196, audioFile: "/twice-audio/knock-knock.opus.b64" },
  { id: "twice-heart-shaker", group: "twice", title: "Heart Shaker", bpm: 164, durationSec: 188, audioFile: "/twice-audio/heart-shaker.opus.b64" },
  { id: "twice-signal", group: "twice", title: "SIGNAL", bpm: 104, durationSec: 197, audioFile: "/twice-audio/signal.opus.b64" },
  { id: "twice-alcohol-free", group: "twice", title: "Alcohol-Free", bpm: 97, durationSec: 213, audioFile: "/twice-audio/alcohol-free.opus.b64" },
  { id: "twice-more-and-more", group: "twice", title: "More & More", bpm: 107, durationSec: 200, audioFile: "/twice-audio/more-and-more.opus.b64" },
  { id: "twice-scientist", group: "twice", title: "SCIENTIST", bpm: 113, durationSec: 196, audioFile: "/twice-audio/scientist.opus.b64" },
  { id: "twice-like-ooh-ahh", group: "twice", title: "Like OOH-AHH", bpm: 94.7, durationSec: 214, audioFile: "/twice-audio/like-ooh-ahh.opus.b64" },
  { id: "twice-cry-for-me", group: "twice", title: "CRY FOR ME", bpm: 145, durationSec: 204, audioFile: "/twice-audio/cry-for-me.opus.b64" },
  { id: "twice-one-more-time", group: "twice", title: "One More Time", bpm: 130, durationSec: 181, audioFile: "/twice-audio/one-more-time.opus.b64" },
  { id: "twice-bdz", group: "twice", title: "BDZ", bpm: 138, durationSec: 198, audioFile: "/twice-audio/bdz.opus.b64" },
];
/** ATEEZ の曲。原曲音源が public/ateez-audio/ に入ったらここに追加する。 */
export const ATEEZ_RHYTHM_SONGS: RhythmSong[] = [
  { id: "ateez-bad", group: "ateez", title: "BAD", bpm: 124, durationSec: 156, audioFile: "/ateez-audio/bad.opus.b64" },
  { id: "ateez-bouncy", group: "ateez", title: "BOUNCY (K-HOT CHILLI PEPPERS)", bpm: 100, durationSec: 187, audioFile: "/ateez-audio/bouncy.opus.b64" },
  { id: "ateez-drip", group: "ateez", title: "Drip", bpm: 158, durationSec: 191, audioFile: "/ateez-audio/drip.opus.b64" },
  { id: "ateez-lemon-drop", group: "ateez", title: "Lemon Drop", bpm: 104, durationSec: 179, audioFile: "/ateez-audio/lemon-drop.opus.b64" },
  { id: "ateez-crazy-form", group: "ateez", title: "Crazy Form", bpm: 79, durationSec: 209, audioFile: "/ateez-audio/crazy-form.opus.b64", audioParts: 1 },
  { id: "ateez-work", group: "ateez", title: "WORK", bpm: 100, durationSec: 181, audioFile: "/ateez-audio/work.opus.b64", audioParts: 1 },
];

/** A2O ファミリー (A2O MAY / A2O LITE / A2O SOUL) の曲。 */
export const A2O_RHYTHM_SONGS: RhythmSong[] = [
  { id: "a2o-boss", group: "a2o", title: "BOSS", bpm: 110, durationSec: 176, audioFile: "/a2o-audio/boss.opus.b64" },
  { id: "a2o-under-my-skin", group: "a2o", title: "Under My Skin (A2O)", bpm: 100, durationSec: 214, audioFile: "/a2o-audio/under-my-skin.opus.b64" },
  { id: "a2o-bbb", group: "a2o", title: "B.B.B (Bigger Badder Better) (feat. A2O LTG)", bpm: 108, durationSec: 216, audioFile: "/a2o-audio/bbb.opus.b64" },
  { id: "a2o-love-got-me-ooh", group: "a2o", title: "Love Got Me Ooh", bpm: 196, durationSec: 174, audioFile: "/a2o-audio/love-got-me-ooh.opus.b64" },
  { id: "a2o-bad-habits-tonite", group: "a2o", title: "BAD HABITS TONITE", bpm: 118, durationSec: 190, audioFile: "/a2o-audio/bad-habits-tonite.opus.b64" },
  { id: "a2o-neon", group: "a2o", title: "NEON", bpm: 130, durationSec: 208, audioFile: "/a2o-audio/neon.opus.b64" },
  { id: "a2o-superstar", group: "a2o", title: "SUPERSTAR", bpm: 110, durationSec: 248, audioFile: "/a2o-audio/superstar.opus.b64" },
  { id: "a2o-dancing-in-the-dark", group: "a2o", title: "Dancing in the Dark", bpm: 63.5, durationSec: 168, audioFile: "/a2o-audio/dancing-in-the-dark.opus.b64" },
  { id: "a2o-paparazzi-arrive", group: "a2o", title: "PAPARAZZI ARRIVE", bpm: 76, durationSec: 173, audioFile: "/a2o-audio/paparazzi-arrive.opus.b64" },
  { id: "a2o-while-were-young", group: "a2o", title: "While We're Young", bpm: 113, durationSec: 198, audioFile: "/a2o-audio/while-were-young.opus.b64" },
  { id: "a2o-very-first-love", group: "a2o", title: "Very First Love", bpm: 117, durationSec: 188, audioFile: "/a2o-audio/very-first-love.opus.b64" },
  { id: "a2o-moonlight-shadow", group: "a2o", title: "Moonlight Shadow", bpm: 96, durationSec: 208, audioFile: "/a2o-audio/moonlight-shadow.opus.b64" },
  { id: "a2o-melody", group: "a2o", title: "MELODY", bpm: 128, durationSec: 255, audioFile: "/a2o-audio/melody.opus.b64", audioParts: 2 },
  { id: "a2o-i-follow", group: "a2o", title: "I Follow", bpm: 129.5, durationSec: 160, audioFile: "/a2o-audio/i-follow.opus.b64" },
  { id: "a2o-rain-on-my-parade", group: "a2o", title: "Rain On My Parade", bpm: 135, durationSec: 257, audioFile: "/a2o-audio/rain-on-my-parade.opus.b64", audioParts: 2 },
];

/** NEWS の曲。原曲音源が public/news-audio/ に入ったらここに追加する。 */
export const NEWS_RHYTHM_SONGS: RhythmSong[] = [
  { id: "news-chankapana", group: "news", title: "チャンカパーナ", bpm: 130, durationSec: 286, audioFile: "/news-audio/chankapana.opus.b64", audioParts: 2 },
  { id: "news-weeeek", group: "news", title: "weeeek", bpm: 110, durationSec: 228, audioFile: "/news-audio/weeeek.opus.b64" },
  { id: "news-koi-wo-shiranai-kimi-e", group: "news", title: "恋を知らない君へ", bpm: 128, durationSec: 274, audioFile: "/news-audio/koi-wo-shiranai-kimi-e.opus.b64", audioParts: 2 },
  { id: "news-emma", group: "news", title: "EMMA", bpm: 131, durationSec: 236, audioFile: "/news-audio/emma.opus.b64", audioParts: 1 },
];

/** YOASOBI の曲。原曲音源が public/yoasobi-audio/ に入ったらここに追加する。 */
export const YOASOBI_RHYTHM_SONGS: RhythmSong[] = [
  { id: "yoasobi-idol", group: "yoasobi", title: "アイドル", bpm: 166, durationSec: 213, audioFile: "/yoasobi-audio/idol.opus.b64" },
  { id: "yoasobi-yoru-ni-kakeru", group: "yoasobi", title: "夜に駆ける", bpm: 130, durationSec: 261, audioFile: "/yoasobi-audio/yoru-ni-kakeru.opus.b64", audioParts: 2 },
  { id: "yoasobi-gunjou", group: "yoasobi", title: "群青", bpm: 135, durationSec: 248, audioFile: "/yoasobi-audio/gunjou.opus.b64", audioParts: 2 },
  { id: "yoasobi-yuusha", group: "yoasobi", title: "勇者", bpm: 208, durationSec: 204, audioFile: "/yoasobi-audio/yuusha.opus.b64", audioParts: 1 },
];

/** RIIZE の曲。原曲音源が public/riize-audio/ に入ったらここに追加する。 */
export const RIIZE_RHYTHM_SONGS: RhythmSong[] = [
  { id: "riize-love-119", group: "riize", title: "Love 119", bpm: 99, durationSec: 174, audioFile: "/riize-audio/love-119.opus.b64" },
  { id: "riize-talk-saxy", group: "riize", title: "Talk Saxy", bpm: 89, durationSec: 191, audioFile: "/riize-audio/talk-saxy.opus.b64", audioParts: 1 },
  { id: "riize-insomnia", group: "riize", title: "Insomnia", bpm: 144, durationSec: 200, audioFile: "/riize-audio/insomnia.opus.b64", audioParts: 1 },
];

/** LE SSERAFIM の曲。原曲音源が public/lessera-audio/ に入ったらここに追加する。 */
export const LESSERA_RHYTHM_SONGS: RhythmSong[] = [
  { id: "lessera-fearless", group: "lessera", title: "FEARLESS", bpm: 104, durationSec: 169, audioFile: "/lessera-audio/fearless.opus.b64" },
  { id: "lessera-antifragile", group: "lessera", title: "ANTIFRAGILE", bpm: 105, durationSec: 185, audioFile: "/lessera-audio/antifragile.opus.b64" },
  { id: "lessera-perfect-night", group: "lessera", title: "Perfect Night", bpm: 136, durationSec: 159, audioFile: "/lessera-audio/perfect-night.opus.b64" },
  { id: "lessera-easy", group: "lessera", title: "EASY", bpm: 165, durationSec: 165, audioFile: "/lessera-audio/easy.opus.b64" },
  { id: "lessera-crazy", group: "lessera", title: "CRAZY", bpm: 130, durationSec: 165, audioFile: "/lessera-audio/crazy.opus.b64" },
  { id: "lessera-hot", group: "lessera", title: "HOT", bpm: 128, durationSec: 144, audioFile: "/lessera-audio/hot.opus.b64" },
  { id: "lessera-smart", group: "lessera", title: "Smart", bpm: 120, durationSec: 166, audioFile: "/lessera-audio/smart.opus.b64" },
  { id: "lessera-unforgiven", group: "lessera", title: "UNFORGIVEN (feat. Nile Rodgers)", bpm: 130, durationSec: 182, audioFile: "/lessera-audio/unforgiven.opus.b64" },
  { id: "lessera-spaghetti", group: "lessera", title: "SPAGHETTI (feat. j-hope of BTS)", bpm: 111.5, durationSec: 172, audioFile: "/lessera-audio/spaghetti.opus.b64" },
  { id: "lessera-eve-psyche", group: "lessera", title: "Eve, Psyche & The Bluebeard's wife", bpm: 143, durationSec: 186, audioFile: "/lessera-audio/eve-psyche.opus.b64" },
  { id: "lessera-sour-grapes", group: "lessera", title: "Sour Grapes", bpm: 140, durationSec: 197, audioFile: "/lessera-audio/sour-grapes.opus.b64" },
  { id: "lessera-iconic-by-mistake", group: "lessera", title: "ICONIC BY MISTAKE", bpm: 150, durationSec: 178, audioFile: "/lessera-audio/iconic-by-mistake.opus.b64" },
  { id: "lessera-impurities", group: "lessera", title: "Impurities", bpm: 90, durationSec: 196, audioFile: "/lessera-audio/impurities.opus.b64" },
  { id: "lessera-1-800-hot-n-fun", group: "lessera", title: "1-800-hot-n-fun", bpm: 119, durationSec: 173, audioFile: "/lessera-audio/1-800-hot-n-fun.opus.b64" },
  { id: "lessera-blue-flame", group: "lessera", title: "Blue Flame", bpm: 112, durationSec: 202, audioFile: "/lessera-audio/blue-flame.opus.b64" },
  { id: "lessera-good-parts", group: "lessera", title: "Good Parts (when the quality is bad but I am)", bpm: 151, durationSec: 156, audioFile: "/lessera-audio/good-parts.opus.b64" },
  { id: "lessera-boompala", group: "lessera", title: "BOOMPALA", bpm: 106, durationSec: 177, audioFile: "/lessera-audio/boompala.opus.b64" },
  { id: "lessera-celebration", group: "lessera", title: "CELEBRATION", bpm: 150, durationSec: 153, audioFile: "/lessera-audio/celebration.opus.b64" },
  { id: "lessera-come-over", group: "lessera", title: "Come Over", bpm: 104, durationSec: 137, audioFile: "/lessera-audio/come-over.opus.b64" },
  { id: "lessera-different", group: "lessera", title: "DIFFERENT", bpm: 111, durationSec: 142, audioFile: "/lessera-audio/different.opus.b64" },
  { id: "lessera-made-my-night", group: "lessera", title: "Made My Night", bpm: 124, durationSec: 126, audioFile: "/lessera-audio/made-my-night.opus.b64" },
  { id: "lessera-ash", group: "lessera", title: "Ash", bpm: 112, durationSec: 198, audioFile: "/lessera-audio/ash.opus.b64" },
  { id: "lessera-star-signs", group: "lessera", title: "Star Signs", bpm: 117, durationSec: 161, audioFile: "/lessera-audio/star-signs.opus.b64" },
];

/** INMU KING / YAJU-MC の曲。原曲音源は public/inmuking-audio/ にある。 */
export const INMUKING_RHYTHM_SONGS: RhythmSong[] = [
  { id: "inmu-king", group: "inmuking", title: "INMU KING", bpm: 133, durationSec: 243, audioFile: "/inmuking-audio/inmu-king.opus.b64", audioParts: 2 },
];

/** YENA の曲。原曲音源が public/yena-audio/ に入ったらここに追加する。 */
export const YENA_RHYTHM_SONGS: RhythmSong[] = [
  { id: "yena-smiley", group: "yena", title: "SMILEY (feat. BIBI)", bpm: 104, durationSec: 173, audioFile: "/yena-audio/smiley.opus.b64" },
  { id: "yena-smartphone", group: "yena", title: "SMARTPHONE", bpm: 88, durationSec: 199, audioFile: "/yena-audio/smartphone.opus.b64" },
  { id: "yena-hate-rodrigo", group: "yena", title: "Hate Rodrigo (feat. YUQI)", bpm: 113.3, durationSec: 181, audioFile: "/yena-audio/hate-rodrigo.opus.b64" },
  { id: "yena-nemonemo", group: "yena", title: "NEMONEMO", bpm: 138, durationSec: 178, audioFile: "/yena-audio/nemonemo.opus.b64" },
  { id: "yena-love-war", group: "yena", title: "Love War (feat. BE'O)", bpm: 150, durationSec: 188, audioFile: "/yena-audio/love-war.opus.b64" },
  { id: "yena-good-morning", group: "yena", title: "Good Morning", bpm: 182, durationSec: 185, audioFile: "/yena-audio/good-morning.opus.b64" },
  { id: "yena-dna", group: "yena", title: "DNA", bpm: 175, durationSec: 197, audioFile: "/yena-audio/dna.opus.b64" },
  { id: "yena-catch-catch", group: "yena", title: "Catch Catch", bpm: 138, durationSec: 180, audioFile: "/yena-audio/catch-catch.opus.b64" },
];

/** Official髭男dism の曲。原曲音源は public/higedan-audio/ にある。 */
export const HIGEDAN_RHYTHM_SONGS: RhythmSong[] = [
  { id: "higedan-pretender", group: "higedan", title: "Pretender", bpm: 92, durationSec: 336, audioFile: "/higedan-audio/pretender.opus.b64", audioParts: 2 },
  { id: "higedan-subtitle", group: "higedan", title: "Subtitle", bpm: 130, durationSec: 306, audioFile: "/higedan-audio/subtitle.opus.b64", audioParts: 2 },
  { id: "higedan-i-love", group: "higedan", title: "I LOVE...", bpm: 129, durationSec: 288, audioFile: "/higedan-audio/i-love.opus.b64", audioParts: 2 },
  { id: "higedan-115man-kiro-no-film", group: "higedan", title: "115万キロのフィルム", bpm: 97, durationSec: 324, audioFile: "/higedan-audio/115man-kiro-no-film.opus.b64", audioParts: 2 },
  { id: "higedan-mixed-nuts", group: "higedan", title: "ミックスナッツ", bpm: 150, durationSec: 229, audioFile: "/higedan-audio/mixed-nuts.opus.b64" },
  { id: "higedan-shukumei", group: "higedan", title: "宿命", bpm: 109.3, durationSec: 283, audioFile: "/higedan-audio/shukumei.opus.b64", audioParts: 2 },
  { id: "higedan-cry-baby", group: "higedan", title: "Cry Baby", bpm: 100, durationSec: 240, audioFile: "/higedan-audio/cry-baby.opus.b64" },
  { id: "higedan-yesterday", group: "higedan", title: "イエスタデイ", bpm: 130, durationSec: 300, audioFile: "/higedan-audio/yesterday.opus.b64", audioParts: 2 },
  { id: "higedan-no-doubt", group: "higedan", title: "ノーダウト", bpm: 150, durationSec: 199, audioFile: "/higedan-audio/no-doubt.opus.b64" },
  { id: "higedan-tattoo", group: "higedan", title: "TATTOO", bpm: 97, durationSec: 296, audioFile: "/higedan-audio/tattoo.opus.b64", audioParts: 2 },
  { id: "higedan-laughter", group: "higedan", title: "Laughter", bpm: 120, durationSec: 380, audioFile: "/higedan-audio/laughter.opus.b64", audioParts: 2 },
  { id: "higedan-universe", group: "higedan", title: "Universe", bpm: 93, durationSec: 334, audioFile: "/higedan-audio/universe.opus.b64", audioParts: 2 },
  { id: "higedan-hello", group: "higedan", title: "HELLO", bpm: 127, durationSec: 294, audioFile: "/higedan-audio/hello.opus.b64", audioParts: 2 },
  { id: "higedan-soul-soup", group: "higedan", title: "SOULSOUP", bpm: 144, durationSec: 314, audioFile: "/higedan-audio/soul-soup.opus.b64", audioParts: 2 },
  { id: "higedan-chessboard", group: "higedan", title: "Chessboard", bpm: 82, durationSec: 346, audioFile: "/higedan-audio/chessboard.opus.b64", audioParts: 2 },
  { id: "higedan-anarchy", group: "higedan", title: "Anarchy", bpm: 134, durationSec: 267, audioFile: "/higedan-audio/anarchy.opus.b64", audioParts: 2 },
];

/** King Gnu の曲。原曲音源が public/kingnu-audio/ にある。 */
export const KINGNU_RHYTHM_SONGS: RhythmSong[] = [
  { id: "kingnu-specialz", group: "kingnu", title: "SPECIALZ", bpm: 117, durationSec: 239, audioFile: "/kingnu-audio/specialz.opus.b64" },
  { id: "kingnu-hakujitsu", group: "kingnu", title: "白日", bpm: 94, durationSec: 276, audioFile: "/kingnu-audio/hakujitsu.opus.b64", audioParts: 2 },
  { id: "kingnu-ichizu", group: "kingnu", title: "一途", bpm: 160, durationSec: 191, audioFile: "/kingnu-audio/ichizu.opus.b64" },
  { id: "kingnu-sakayume", group: "kingnu", title: "逆夢", bpm: 89, durationSec: 308, audioFile: "/kingnu-audio/sakayume.opus.b64", audioParts: 2 },
  { id: "kingnu-chameleon", group: "kingnu", title: "カメレオン", bpm: 80, durationSec: 192, audioFile: "/kingnu-audio/chameleon.opus.b64" },
  { id: "kingnu-hikoutei", group: "kingnu", title: "飛行艇", bpm: 80, durationSec: 261, audioFile: "/kingnu-audio/hikoutei.opus.b64", audioParts: 2 },
  { id: "kingnu-teenager-forever", group: "kingnu", title: "Teenager Forever", bpm: 115, durationSec: 189, audioFile: "/kingnu-audio/teenager-forever.opus.b64" },
  { id: "kingnu-prayer-x", group: "kingnu", title: "Prayer X", bpm: 174, durationSec: 195, audioFile: "/kingnu-audio/prayer-x.opus.b64" },
  { id: "kingnu-kasa", group: "kingnu", title: "傘", bpm: 105, durationSec: 203, audioFile: "/kingnu-audio/kasa.opus.b64" },
  { id: "kingnu-doron", group: "kingnu", title: "どろん", bpm: 120, durationSec: 183, audioFile: "/kingnu-audio/doron.opus.b64" },
];

/** KiiiKiii の曲。 */
export const KIIIKIII_RHYTHM_SONGS: RhythmSong[] = [
  { id: "kiiikiii-404-new-era", group: "kiiikiii", title: "404 (New Era)", bpm: 127, durationSec: 180, audioFile: "/kiiikiii-audio/404-new-era.opus.b64" , audioParts: 2 },
  { id: "kiiikiii-i-do-me", group: "kiiikiii", title: "I DO ME", bpm: 97, durationSec: 191, audioFile: "/kiiikiii-audio/i-do-me.opus.b64" , audioParts: 2 },
  { id: "kiiikiii-pop-off-pop-off", group: "kiiikiii", title: "Pop Off Pop Off", bpm: 131, durationSec: 141, audioFile: "/kiiikiii-audio/pop-off-pop-off.opus.b64" , audioParts: 2 },
  { id: "kiiikiii-dancing-alone", group: "kiiikiii", title: "DANCING ALONE", bpm: 169, durationSec: 199, audioFile: "/kiiikiii-audio/dancing-alone.opus.b64" , audioParts: 2 },
  { id: "kiiikiii-debut-song", group: "kiiikiii", title: "DEBUT SONG", bpm: 158, durationSec: 122, audioFile: "/kiiikiii-audio/debut-song.opus.b64" , audioParts: 2 },
  { id: "kiiikiii-btg", group: "kiiikiii", title: "BTG", bpm: 110, durationSec: 190, audioFile: "/kiiikiii-audio/btg.opus.b64" , audioParts: 2 },
  { id: "kiiikiii-groundwork", group: "kiiikiii", title: "GROUNDWORK", bpm: 96, durationSec: 153, audioFile: "/kiiikiii-audio/groundwork.opus.b64" , audioParts: 2 },
  { id: "kiiikiii-delulu", group: "kiiikiii", title: "Delulu", bpm: 122, durationSec: 144, audioFile: "/kiiikiii-audio/delulu.opus.b64" , audioParts: 2 },
  { id: "kiiikiii-underdogs", group: "kiiikiii", title: "UNDERDOGS", bpm: 162, durationSec: 183, audioFile: "/kiiikiii-audio/underdogs.opus.b64" , audioParts: 2 },
  { id: "kiiikiii-ever2late", group: "kiiikiii", title: "Ever2Late!", bpm: 150, durationSec: 153, audioFile: "/kiiikiii-audio/ever2late.opus.b64" , audioParts: 2 },
  { id: "kiiikiii-candy-pink-magic-hole-flip-phone", group: "kiiikiii", title: "Candy Pink Magic Hole Flip Phone", bpm: 148, durationSec: 166, audioFile: "/kiiikiii-audio/candy-pink-magic-hole-flip-phone.opus.b64" , audioParts: 2 },
  { id: "kiiikiii-to-me-from-me", group: "kiiikiii", title: "To Me From Me", bpm: 100, durationSec: 198, audioFile: "/kiiikiii-audio/to-me-from-me.opus.b64" , audioParts: 2 },
];

/** 遊べる曲一覧。ILLIT は audioFile 付き (＝原曲音源がディスクにある)
 * の曲だけを自動で拾う。無い曲はリストに入れない。 */
export const RHYTHM_SONGS: RhythmSong[] = [
  ...ILLIT_SONGS.filter((s) => s.audioFile).map((s): RhythmSong => ({
    id: s.id,
    group: "illit",
    title: s.title,
    bpm: s.bpm,
    durationSec: s.durationSec ?? 150,
    audioFile: s.audioFile as string,
    ...(s.audioParts ? { audioParts: s.audioParts } : {}),
  })),
  ...AESPA_RHYTHM_SONGS,
  ...H2H_RHYTHM_SONGS,
  ...IVE_RHYTHM_SONGS,
  ...NEWJEANS_RHYTHM_SONGS,
  ...ICHIJO_YUU_RHYTHM_SONGS,
  ...VAUNDY_RHYTHM_SONGS,
  ...AYUMU_IMAZU_RHYTHM_SONGS,
  ...MRS_GREEN_APPLE_RHYTHM_SONGS,
  ...MILK_RHYTHM_SONGS,
  ...BEFIRST_RHYTHM_SONGS,
  ...XG_RHYTHM_SONGS,
  ...AE_GROUP_RHYTHM_SONGS,
  ...HANA_RHYTHM_SONGS,
  ...GENIN_RHYTHM_SONGS,
  ...TWS_RHYTHM_SONGS,
  ...ISSUE_RHYTHM_SONGS,
  ...TWICE_RHYTHM_SONGS,
  ...ATEEZ_RHYTHM_SONGS,
  ...A2O_RHYTHM_SONGS,
  ...NEWS_RHYTHM_SONGS,
  ...YENA_RHYTHM_SONGS,
  ...YOASOBI_RHYTHM_SONGS,
  ...RIIZE_RHYTHM_SONGS,
  ...LESSERA_RHYTHM_SONGS,
  ...INMUKING_RHYTHM_SONGS,
  ...HIGEDAN_RHYTHM_SONGS,
  ...KINGNU_RHYTHM_SONGS,
  ...KIIIKIII_RHYTHM_SONGS,
];

/** 実測による曲データの修正 (2026-11-19 の音声解析・第2版)。
 * 全 94 曲の原曲音源をデコードし、100ms 窓の RMS から以下を測った。
 * - offsetMs: 最初の強いビート (RMS が -20dBFS を初めて超えた時刻)。
 *   旧版は「最初の音 (-60dBFS)」を起点にしていたが、MV 音源は静かな
 *   イントロ (ピアノ・環境音・セリフ) の後にビートが始まる曲が多く、
 *   起点が 0.5〜16.7 秒ずれていた (Ditto 16.7s、How Sweet 12.2s、
 *   Either Way 旧MV版 3.1s)。譜面の拍グリッドは音の開始ではなく
 *   ビートの開始に合わせるのが正しいため、offsetMs をビート起点に
 *   取り直した。これにより静かなイントロにノーツが流れる問題も消える
 *   (最初のノーツはビート開始から 2 小節後)。
 * - durationSec: 最後の強いビート (RMS が -20dBFS を最後に超えた時刻、
 *   秒・四捨五入)。ベースの曲長と 1 秒以上違う場合のみ記載。
 * - bpm: h2hBgm.ts と推定値の両方が一致した 2 曲だけ修正
 *   (butterflies 112→88、focus 122→130)。h2h-pretty-please は
 *   2026-11-19 の再検証で 108→204 に修正 (TuneBat・SongBPM ともに
 *   204 BPM、オンセット自己相関の推定も 204.3。旧 108 は両ファイル
 *   とも誤りで、旧推定 101 は半分テンポだった)。
 * 手書きの曲リストは読めるままにし、修正だけをここに集約する。
 * 測定スクリプト: ~/workspace/xcord-impl/rh-an/analyze_profiles.py。
 * Either Way / Accendio / Baddie / Super Shy は 2026-11-19 に公式
 * アルバム音源 (YouTube 公式チャンネルのアルバム曲) に差し替え済みで、
 * この表の値は新音源での実測値。音源ファイル自体は触らない。
 * 2026-11-19 のアルバム版化ラウンドでさらに 44 曲（ILLIT 14＋新規 2、aespa 13、
 * H2H 6、IVE 5、NewJeans 4）を公式アルバム音源に差し替え、この表の値は新音源での実測値。 */
const RHYTHM_DATA_FIXES: Record<string, { durationSec?: number; offsetMs?: number; bpm?: number; offsetSections?: Array<{ untilSec: number; offsetMs: number }>; parityShiftMs?: number; difficultyOffsets?: { easy?: number; normal?: number; hard?: number; expert?: number } }> = {
  "kiiikiii-404-new-era": { durationSec: 176, offsetMs: 0 },
  "kiiikiii-i-do-me": { durationSec: 186, offsetMs: 2731 },
  "kiiikiii-pop-off-pop-off": { durationSec: 139, offsetMs: 6 },
  "kiiikiii-dancing-alone": { durationSec: 191, offsetMs: 634 },
  "kiiikiii-debut-song": { durationSec: 118, offsetMs: 400 },
  "kiiikiii-btg": { durationSec: 188, offsetMs: 434 },
  "kiiikiii-groundwork": { durationSec: 149, offsetMs: 289 },
  "kiiikiii-delulu": { durationSec: 142, offsetMs: 1113 },
  "kiiikiii-underdogs": { durationSec: 181, offsetMs: 353 },
  "kiiikiii-ever2late": { durationSec: 148, offsetMs: 240 },
  "kiiikiii-candy-pink-magic-hole-flip-phone": { durationSec: 163, offsetMs: 74 },
  "kiiikiii-to-me-from-me": { durationSec: 194, offsetMs: 1500 },
  "vaundy-odori-ko": { durationSec: 229, offsetMs: 210 },
  "vaundy-fukakouryoku": { durationSec: 196, offsetMs: 660, parityShiftMs: 30},
  "vaundy-napori": { durationSec: 194, offsetMs: 325 },
  "vaundy-hanauranai": { durationSec: 203, offsetMs: 285 },
  "vaundy-tokyo-flash": { durationSec: 255, offsetMs: 270 },
  "vaundy-time-paradox": { durationSec: 250, offsetMs: 705, bpm: 82 },
  "vaundy-sonna-bitter-na-hanashi": { durationSec: 279, offsetMs: 240 },
  "vaundy-koikaze-ni-nosete": { durationSec: 267, offsetMs: 470 },
  "vaundy-chainsaw-blood": { durationSec: 203, offsetMs: 220 },
  "vaundy-nakijizo": { durationSec: 151, offsetMs: 450 },
  "kingnu-specialz": { durationSec: 230, offsetMs: 500 },
  "kingnu-hakujitsu": { durationSec: 268, offsetMs: 1500 },
  "kingnu-ichizu": { durationSec: 184, offsetMs: 300 },
  "kingnu-sakayume": { durationSec: 302, offsetMs: 4600 },
  "kingnu-chameleon": { durationSec: 192, offsetMs: 2671 },
  "kingnu-hikoutei": { durationSec: 257, offsetMs: 1562 },
  "kingnu-teenager-forever": { durationSec: 186, offsetMs: 600 },
  "kingnu-prayer-x": { durationSec: 193, offsetMs: 1200 },
  "kingnu-kasa": { durationSec: 198, offsetMs: 400 },
  "kingnu-doron": { durationSec: 180, offsetMs: 500 },
  "higedan-pretender": { durationSec: 315, offsetMs: 190 },
  "higedan-subtitle": { durationSec: 295, offsetMs: 315 },
  "higedan-i-love": { durationSec: 267, offsetMs: 195 },
  "higedan-115man-kiro-no-film": { durationSec: 317, offsetMs: 520 },
  "higedan-mixed-nuts": { durationSec: 218, offsetMs: 395 },
  "higedan-shukumei": { durationSec: 275, offsetMs: 0 },
  "higedan-cry-baby": { durationSec: 235, offsetMs: 60 },
  "higedan-yesterday": { durationSec: 294, offsetMs: 115 },
  "higedan-no-doubt": { durationSec: 198, offsetMs: 10 },
  "higedan-tattoo": { durationSec: 285, offsetMs: 310 },
  "higedan-laughter": { durationSec: 345, offsetMs: 220 },
  "higedan-universe": { durationSec: 311, offsetMs: 425 },
  "higedan-hello": { durationSec: 276, offsetMs: 5 },
  "higedan-soul-soup": { durationSec: 309, offsetMs: 135 },
  "higedan-chessboard": { durationSec: 313, offsetMs: 410 },
  "higedan-anarchy": { durationSec: 262, offsetMs: 30 },
  "a2o-neon": { durationSec: 203, offsetMs: 185 },
  "a2o-superstar": { durationSec: 243, offsetMs: 295 },
  "a2o-dancing-in-the-dark": { durationSec: 163, offsetMs: 340 },
  "a2o-paparazzi-arrive": { durationSec: 171, offsetMs: 540 },
  "a2o-while-were-young": { durationSec: 192, offsetMs: 455 },
  "a2o-very-first-love": { durationSec: 181, offsetMs: 380 },
  "a2o-moonlight-shadow": { durationSec: 205, offsetMs: 70 },
  "a2o-melody": { durationSec: 251, offsetMs: 410 },
  "a2o-i-follow": { durationSec: 156, offsetMs: 230 },
  "a2o-rain-on-my-parade": { durationSec: 249, offsetMs: 170 },
  "lessera-smart": { durationSec: 162, offsetMs: 120 },
  "lessera-unforgiven": { durationSec: 178, offsetMs: 25 },
  "lessera-spaghetti": { durationSec: 169, offsetMs: 125 },
  "lessera-eve-psyche": { durationSec: 183, offsetMs: 260 },
  "lessera-sour-grapes": { durationSec: 193, offsetMs: 200 },
  "lessera-iconic-by-mistake": { durationSec: 176, offsetMs: 145 },
  "lessera-impurities": { durationSec: 191, offsetMs: 680, parityShiftMs: -50 },
  "lessera-1-800-hot-n-fun": { durationSec: 170, offsetMs: 410 },
  "lessera-blue-flame": { durationSec: 199, offsetMs: 215 },
  "lessera-good-parts": { durationSec: 154, offsetMs: 365 },
  "lessera-boompala": { durationSec: 174, offsetMs: 355 },
  "lessera-celebration": { durationSec: 150, offsetMs: 30 },
  "lessera-come-over": { durationSec: 134, offsetMs: 130 },
  "lessera-different": { durationSec: 139, offsetMs: 250 },
  "lessera-made-my-night": { durationSec: 124, offsetMs: 45 },
  "lessera-ash": { durationSec: 193, offsetMs: 160 },
  "twice-knock-knock": { durationSec: 192, offsetMs: 46 },
  "twice-heart-shaker": { durationSec: 184, offsetMs: 201 },
  "twice-signal": { durationSec: 194, offsetMs: 306 },
  "twice-alcohol-free": { durationSec: 209, offsetMs: 497 },
  "twice-more-and-more": { durationSec: 198, offsetMs: 57 },
  "twice-scientist": { durationSec: 192, offsetMs: 12 },
  "twice-like-ooh-ahh": { durationSec: 215, offsetMs: 23 },
  "twice-cry-for-me": { durationSec: 202, offsetMs: 159 },
  "twice-one-more-time": { durationSec: 179, offsetMs: 208 },
  "twice-bdz": { durationSec: 192, offsetMs: 86 },
  "yena-smiley": { durationSec: 172, offsetMs: 435 },
  "yena-smartphone": { durationSec: 197, offsetMs: 345 },
  "yena-hate-rodrigo": { durationSec: 179, offsetMs: 500 },
  "yena-nemonemo": { durationSec: 176, offsetMs: 190 },
  "yena-love-war": { durationSec: 185, offsetMs: 105 },
  "yena-good-morning": { durationSec: 180, offsetMs: 160 },
  "yena-catch-catch": { durationSec: 177, offsetMs: 360 },
  "yena-dna": { durationSec: 190, offsetMs: 160 },
  "mrs-green-apple-dance-hall": { durationSec: 194, offsetMs: 857 },
  "vaundy-kaiju-no-hanauta": { durationSec: 221, offsetMs: 730 },
  "befirst-boom-boom-back": { durationSec: 183, offsetMs: 0 },
  "befirst-mainstream": { durationSec: 202, offsetMs: 320 },
  "befirst-smile-again": { durationSec: 202, offsetMs: 5612 },
  "tws-overdrive": { durationSec: 159, offsetMs: 262 },
  "tws-hajimemashite": { durationSec: 177, offsetMs: 1553 },
  "hana-rose": { durationSec: 163, offsetMs: 500 },
  "hana-blue-jeans": { durationSec: 203, offsetMs: 100 },
  "xg-shooting-star": { durationSec: 200, offsetMs: 500 },
  "xg-woke-up": { durationSec: 183, offsetMs: 6652 },
  "xg-left-right": { durationSec: 205, offsetMs: 435 },
  "milk-iijan": { durationSec: 195, offsetMs: 800 },
  "ae-group-beginning": { durationSec: 230, offsetMs: 2500 },
  "yoasobi-idol": { durationSec: 211, offsetMs: 300 },
  "yoasobi-yoru-ni-kakeru": { durationSec: 259, offsetMs: 1685 },
  "yoasobi-gunjou": { durationSec: 244, offsetMs: 978 },
  "yoasobi-yuusha": { durationSec: 191, offsetMs: 866 },
  "riize-love-119": { durationSec: 169, offsetMs: 900 },
  "riize-talk-saxy": { durationSec: 189, offsetMs: 43 },
  "riize-insomnia": { durationSec: 187, offsetMs: 1261 },
  "ive-blackhole": { durationSec: 188, offsetMs: 200 },
  "ive-fireworks": { durationSec: 175, offsetMs: 660 },
  "ive-mine": { durationSec: 189, offsetMs: 400 },
  "ive-off-the-record": { durationSec: 185, offsetMs: 400 },
  "h2h-baby-steps": { durationSec: 167, offsetMs: 2300 },
  "h2h-next-chapter": { durationSec: 169, offsetMs: 1600 },
  "aespa-lemonade": { durationSec: 185, offsetMs: 100 },
  "aespa-drift": { durationSec: 176, offsetMs: 100 },
  "twice-takedown": { durationSec: 175, offsetMs: 1100 },
  "ateez-drip": { durationSec: 179, offsetMs: 300 },
  "a2o-love-got-me-ooh": { durationSec: 161, offsetMs: 1500 },
  "twice-likey": { durationSec: 205, offsetMs: 440 },
  "ateez-lemon-drop": { durationSec: 176, offsetMs: 140 },
  "a2o-bad-habits-tonite": { durationSec: 187, offsetMs: 165 },
  "inmu-king": { durationSec: 243, offsetMs: 300 },
  "lessera-fearless": { durationSec: 167, offsetMs: 286 },
  "lessera-antifragile": { durationSec: 184, offsetMs: 174 },
  "lessera-perfect-night": { durationSec: 156, offsetMs: 267 },
  "lessera-easy": { durationSec: 164, offsetMs: 244 },
  "lessera-crazy": { durationSec: 163, offsetMs: 195 },
  "lessera-hot": { durationSec: 143, offsetMs: 190 },
  "lessera-star-signs": { durationSec: 156, offsetMs: 200 },
  "ateez-bad": { durationSec: 153, offsetMs: 154 },
  "ateez-bouncy": { durationSec: 184, offsetMs: 2000 },
  "ateez-crazy-form": { durationSec: 200, offsetMs: 5716 },
  "ateez-work": { durationSec: 182, offsetMs: 4755 },
  "a2o-boss": { durationSec: 173, offsetMs: 482 },
  "a2o-under-my-skin": { durationSec: 212, offsetMs: 480 },
  "a2o-bbb": { durationSec: 214, offsetMs: 800 },
  "news-chankapana": { durationSec: 286, offsetMs: 3100 },
  "news-weeeek": { durationSec: 225, offsetMs: 404, bpm: 109.975 },
  "news-koi-wo-shiranai-kimi-e": { durationSec: 273, offsetMs: 2030 },
  "news-emma": { durationSec: 227, offsetMs: 3937 },
  "twice-what-is-love": { durationSec: 205, offsetMs: 700 },
  "twice-fancy": { durationSec: 214, offsetMs: 1800 },
  "twice-the-feels": { durationSec: 195, offsetMs: 983 },
  "twice-i-cant-stop-me": { durationSec: 206, offsetMs: 300 },
  "twice-feel-special": { durationSec: 203, offsetMs: 400 },
  "twice-strategy": { durationSec: 201, offsetMs: 137 },
  "twice-talk-that-talk": { durationSec: 172, offsetMs: 1300 },
  "twice-yes-or-yes": { durationSec: 236, offsetMs: 200 },
  "twice-dance-the-night-away": { durationSec: 180, offsetMs: 500 },
  "twice-tt": { durationSec: 210, offsetMs: 600 },
  "twice-cheer-up": { durationSec: 203, offsetMs: 300 },
  "twice-one-spark": { durationSec: 182, offsetMs: 2500 },
  "twice-this-is-for": { durationSec: 129, offsetMs: -1100 },
  "twice-set-me-free": { durationSec: 178, offsetMs: 900 },
  "twice-moonlight-sunrise": { durationSec: 178, offsetMs: 300 },
  "ae-group-emotion": { durationSec: 186, offsetMs: 1200 },
  "aespa-armageddon": { durationSec: 194, offsetMs: 572 },
  "aespa-better-things": { durationSec: 200, offsetMs: 400 },
  "aespa-black-mamba": { durationSec: 172, offsetMs: 2686 },
  "aespa-dirty-work": { durationSec: 178 },
  "aespa-drama": { durationSec: 213, offsetMs: 375 },
  "aespa-girls": { durationSec: 238, offsetMs: 900 },
  "aespa-hold-on-tight": { durationSec: 148, offsetMs: 3000 },
  "aespa-hot-mess": { durationSec: 191, offsetMs: 200 },
  "aespa-illusion": { durationSec: 193, offsetMs: 700 },
  "aespa-next-level": { durationSec: 218, offsetMs: 590 },
  "aespa-rich-man": { durationSec: 195 },
  "aespa-savage": { durationSec: 235, offsetMs: 730 },
  "aespa-spicy": { durationSec: 195, offsetMs: 200 },
  "aespa-supernova": { durationSec: 175, offsetMs: 500 },
  "aespa-whiplash": { durationSec: 181, offsetMs: 640 },
  "all-for-you": { durationSec: 166, offsetMs: 200 },
  "almond-chocolate": { durationSec: 199, offsetMs: 2555 },
  "ayumu-imazu-musubi": { durationSec: 204, offsetMs: 1564 },
  "baby-its-both": { durationSec: 190, offsetMs: 1700 },
  "bamsopoong": { durationSec: 134, offsetMs: 500 },
  "befirst-now-u-know": { durationSec: 186, offsetMs: 200 },
  "bubee": { durationSec: 180, offsetMs: 200 },
  "cherish": { durationSec: 174, offsetMs: 1210 },
  "do-the-dance": { durationSec: 187, offsetMs: 4310 },
  "genin-lovelyson": { durationSec: 216, offsetMs: 542 },
  "grwm": { durationSec: 166, offsetMs: 600 },
  "h2h-apple-pie": { durationSec: 183, offsetMs: 60},
  "h2h-blue-moon": { durationSec: 174, offsetMs: 2581 },
  "h2h-butterflies": { durationSec: 174, bpm: 88, offsetMs: -61 },
  "h2h-candy-box-lover": { durationSec: 175, offsetMs: 240 },
  "h2h-flutter": { durationSec: 182, offsetMs: 1500 },
  "h2h-focus": { durationSec: 174, bpm: 130, offsetMs: 90},
  "h2h-iconic-heart": { offsetMs: 6500 },
  "h2h-iconic-heart-jp": { durationSec: 188, offsetMs: 400 },
  "h2h-lemon-tang": { durationSec: 161, offsetMs: 1450 },
  "h2h-lemon-tang-jp": { durationSec: 161, offsetMs: 1137 },
  "h2h-moonride": { durationSec: 174, offsetMs: 420 },
  "h2h-pretty-please": { durationSec: 200, offsetMs: 370 },
  "h2h-rude": { durationSec: 199, offsetMs: 1016 },
  "h2h-rude-jp": { durationSec: 196, offsetMs: 1270 },
  "h2h-style": { durationSec: 206, offsetMs: 300 },
  "h2h-the-chase": { durationSec: 176, offsetMs: 300 },
  "hana-slidin": { durationSec: 157, offsetMs: 0 },
  "i-got-your-back": { durationSec: 140, offsetMs: 200 },
  "ichijo-yuu-tamagawa": { durationSec: 270, offsetMs: 380 },
  "iconic-by-mistake": { durationSec: 177, offsetMs: 200 },
  "ill-like-you": { durationSec: 126, offsetMs: 300 },
  "issue-new-look": { durationSec: 186, offsetMs: 5716 },
  "its-me": { durationSec: 136, offsetMs: 140 },
  "ive-accendio": { durationSec: 188, offsetMs: 700 },
  "ive-after-like": { durationSec: 174, offsetMs: -50 },
  "ive-attitude": { durationSec: 192, offsetMs: -42 },
  "ive-baddie": { durationSec: 152, offsetMs: 500 },
  "ive-bang-bang": { durationSec: 174, offsetMs: 29 },
  "ive-crumbs": { durationSec: 185, offsetMs: 423 },
  "ive-either-way": { durationSec: 165, offsetMs: 500 },
  "ive-eleven": { durationSec: 176, offsetMs: 2384, offsetSections: [{ untilSec: 40.5, offsetMs: 2444 }, { untilSec: 88.5, offsetMs: 2362 }]},
  "ive-girls-girls-girls": { durationSec: 159, offsetMs: 702 },
  "ive-glow-motion": { durationSec: 175, offsetMs: 2850 },
  "ive-heya": { durationSec: 188, offsetMs: 2000 },
  "ive-i-am": { durationSec: 179, offsetMs: 1400 },
  "ive-kitsch": { durationSec: 193, offsetMs: 300 },
  "ive-looks-can-kill": { durationSec: 191, offsetMs: 224 },
  "ive-love-dive": { durationSec: 173, offsetMs: 300 },
  "ive-mirror-mirror": { durationSec: 196, offsetMs: 11400 },
  "ive-rebel-heart": { durationSec: 185, offsetMs: 300 },
  "ive-snakeskin": { durationSec: 197, offsetMs: 333 },
  "ive-tko": { durationSec: 185, offsetMs: 430 },
  "ive-xoxz": { durationSec: 152, offsetMs: -60 },
  "iykyk": { durationSec: 142, offsetMs: 300 },
  "jellyous": { durationSec: 161, offsetMs: 184 },
  "little-monster": { durationSec: 143, offsetMs: 200 },
  "love-older-you": { durationSec: 156, offsetMs: 15120 },
  "lucky-girl-syndrome": { offsetMs: 3400 },
  "magnetic": { durationSec: 158, offsetMs: 176 },
  "mamihlapinatapai": { durationSec: 173, offsetMs: 200 },
  "midnight-fiction": { durationSec: 163, offsetMs: 640 },
  "milk-zattsu-choujou": { durationSec: 203, offsetMs: 1470 },
  "more": { durationSec: 171, offsetMs: 200 },
  "mrs-green-apple-ao-to-natsu": { durationSec: 269, offsetMs: 2411 },
  "mrs-green-apple-cinderella": { durationSec: 269, offsetMs: 862 },
  "mrs-green-apple-inferno": { durationSec: 211, offsetMs: 413 },
  "mrs-green-apple-lilac": { durationSec: 286, offsetMs: 330 },
  "mrs-green-apple-wanted-wanted": { durationSec: 213, offsetMs: 300 },
  "my-world": { durationSec: 102, offsetMs: 300 },
  "newjeans-asap": { durationSec: 133, offsetMs: 3475 },
  "newjeans-attention": { durationSec: 175, offsetMs: 400 },
  "newjeans-bubble-gum": { durationSec: 195, offsetMs: 280 },
  "newjeans-cookie": { durationSec: 233, offsetMs: 274 },
  "newjeans-cool-with-you": { durationSec: 142, offsetMs: 300 },
  "newjeans-ditto": { durationSec: 185, offsetMs: 2070 },
  "newjeans-eta": { durationSec: 150, offsetMs: 300 },
  "newjeans-get-up": { durationSec: 36, offsetMs: 1800 },
  "newjeans-gods": { durationSec: 222, offsetMs: 75 },
  "newjeans-how-sweet": { durationSec: 215, offsetMs: 300 },
  "newjeans-hurt": { durationSec: 172, offsetMs: 158 },
  "newjeans-hype-boy": { durationSec: 173, offsetMs: 200 },
  "newjeans-omg": { offsetMs: 1340 },
  "newjeans-right-now": { durationSec: 157, offsetMs: 300 },
  "newjeans-super-shy": { durationSec: 154, offsetMs: 573 },
  "newjeans-supernatural": { durationSec: 185, offsetMs: 300 },
  "newjeans-zero": { durationSec: 155, offsetMs: 2640 },
  "not-cute-anymore": { durationSec: 130, offsetMs: 200 },
  "not-me": { durationSec: 152, offsetMs: 340 },
  "oops": { durationSec: 160, offsetMs: 200 },
  "paw-paw": { durationSec: 146, offsetMs: 200 },
  "pimple": { durationSec: 155, offsetMs: 800 },
  "pop": { durationSec: 141, offsetMs: 2074 },
  "secret-quest": { durationSec: 208, offsetMs: 1000 },
  "sunday-morning": { durationSec: 169, offsetMs: 1850 },
  "super-in-love": { durationSec: 175, offsetMs: 200 },
  "swingin-magic": { durationSec: 173, offsetMs: 200 },
  "the-look-in-your-eyes": { durationSec: 224, offsetMs: 400 },
  "tick-tack": { durationSec: 128, offsetMs: 171 },
  "toki-yo-tomare": { durationSec: 185, offsetMs: 175 },
  "topping": { durationSec: 164, offsetMs: 550 },
  "tws-call-my-name": { durationSec: 158, offsetMs: 1460 },
  "vaundy-shiawase": { durationSec: 254, offsetMs: 300},
  "xg-depends": { durationSec: 195, offsetMs: 80},
  "youre-under-arrest": { durationSec: 179, offsetMs: 200 },
  "my-world-sped-up": { durationSec: 77, offsetMs: 148 },
  "magnetic-sped-up": { durationSec: 122, offsetMs: 300 },
  "midnight-fiction-sped-up": { durationSec: 127, offsetMs: 500 },
  "lucky-girl-syndrome-sped-up": { durationSec: 102, offsetMs: -65 },
  "magnetic-rb-remix": { durationSec: 169, offsetMs: 200 },
  "magnetic-starlight-remix": { durationSec: 165, offsetMs: 189 },
  "magnetic-city-night-remix": { durationSec: 171, offsetMs: 75 },
  "cherish-deep-dive-remix": { durationSec: 146, offsetMs: 345 },
  "cherish-moonlight-remix": { durationSec: 199, offsetMs: 970 },
  "cherish-fever-remix": { durationSec: 165, offsetMs: 640 },
  "cherish-sped-up": { durationSec: 134, offsetMs: 950, bpm: 185.89 },
  "cherish-slowed-reverb": { durationSec: 217, offsetMs: 1600 },
  "cherish-inst": { durationSec: 173, offsetMs: 1250 },
  "almond-chocolate-korean-ver": { durationSec: 199, offsetMs: 650 },
  "do-the-dance-snails-house-remix": { durationSec: 184, offsetMs: 845 },
  "do-the-dance-sunlight-remix": { durationSec: 193, offsetMs: 175 },
  "do-the-dance-fig-tape-remix": { durationSec: 172, offsetMs: 170 },
  "do-the-dance-breakbot-irfane-remix": { durationSec: 180, offsetMs: 0 },
  "do-the-dance-slowed-reverb": { durationSec: 232, offsetMs: 5441 },
  "do-the-dance-inst": { durationSec: 186, offsetMs: 4343 },
  "jellyous-feat-sophie-powers": { durationSec: 160, offsetMs: 200 },
  "do-the-dance-japanese-ver": { durationSec: 186, offsetMs: 5130 },
  "secret-quest-inst": { durationSec: 208, offsetMs: 2065 },
  "all-for-you-inst": { durationSec: 166, offsetMs: 140 },
  "not-cute-anymore-holiday-party-ver": { durationSec: 150, offsetMs: 4200 },
  "not-cute-anymore-holiday-night-ver": { durationSec: 129, offsetMs: 1225 },
  "not-cute-anymore-sped-up-ver": { durationSec: 100, offsetMs: 150 },
  "not-cute-anymore-holiday-party-sped-up-ver": { durationSec: 111, offsetMs: 865 },
  "not-cute-anymore-holiday-night-sped-up-ver": { durationSec: 86, offsetMs: 800 },
  "not-cute-anymore-inst": { durationSec: 129, offsetMs: 235 },
  "bubee-korean-ver": { durationSec: 181, offsetMs: 196 },
  "i-got-your-back-korean-ver": { durationSec: 140, offsetMs: 150 },
  "swingin-magic-korean-ver": { durationSec: 173, offsetMs: 215 },
  "youre-under-arrest-kids-remix": { durationSec: 139, offsetMs: 500 },
  "youre-under-arrest-whistle-remix": { durationSec: 149, offsetMs: 900 },
  "youre-under-arrest-club-remix": { durationSec: 229, offsetMs: 170 },
  "youre-under-arrest-hyper-remix": { durationSec: 187, offsetMs: -45 },
  "youre-under-arrest-sped-up": { durationSec: 136, offsetMs: 130 },
  "youre-under-arrest-slowed-reverb": { durationSec: 233, offsetMs: 2100 },
  "iconic-by-mistake-clean-edit": { durationSec: 190, offsetMs: 500 },
  "iconic-by-mistake-inst": { durationSec: 176, offsetMs: 170 },
  "its-me-sped-up": { durationSec: 107, offsetMs: 100 },
  "jellyous-sped-up": { durationSec: 123, offsetMs: 200 },
  "bubee-tv-size": { durationSec: 89, offsetMs: 500 },
  "youre-under-arrest-alarm-remix": { durationSec: 23, offsetMs: 100 },
  "youre-under-arrest-alarm-remix-english-ver": { durationSec: 24, offsetMs: 100 },
  "youre-under-arrest-alarm-remix-japanese-ver": { durationSec: 24, offsetMs: 100 },
  "not-cute-anymore-meme-ver": { durationSec: 19, offsetMs: 1176, bpm: 158.4, offsetSections: [{ untilSec: 4.5, offsetMs: 1224 }] },
};

for (const s of RHYTHM_SONGS) {
  const fix = RHYTHM_DATA_FIXES[s.id];
  if (fix) Object.assign(s, fix);
}

export function rhythmSongById(id: string): RhythmSong | undefined {
  return RHYTHM_SONGS.find((s) => s.id === id);
}

export function rhythmSongsByGroup(group: RhythmGroup): RhythmSong[] {
  return RHYTHM_SONGS.filter((s) => s.group === group);
}

// ---- 譜面 ----

export interface RhythmNote {
  /** 判定時刻 (ms、曲開始から)。 */
  time: number;
  /** レーン 0..4 (左→右)。 */
  lane: number;
  type: "tap" | "hold";
  /** hold の離す時刻 (ms)。tap は無し。 */
  endTime?: number;
}

export interface RhythmChart {
  songId: string;
  difficulty: RhythmDifficulty;
  /** 表示レベル (1..30、ノーツ密度から算出)。 */
  level: number;
  notes: RhythmNote[];
  /** 判定回数 (タップ 1 回、ホールドは頭＋尾で 2 回)。 */
  totalJudgments: number;
  /** ノーツ密度 (ノーツ/分)。 */
  notesPerMin: number;
}

/** FNV-1a ハッシュ (譜面生成のシード用)。 */
function fnv1a(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32 (決定的な疑似乱数。同じ曲・難易度なら毎回同じ譜面)。 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 難易度ごとの譜面パターン。1 小節 = 16 ステップ (16 分刻み)。
 * ノーツは必ず 16 分グリッド上に置く。ステップ位置ごとの出現確率で
 * 拍感を作る: ステップ 0 (各小節のダウンビート) には必ずノーツを置き、
 * ステップ 8 (3 拍目)・4/12 (2・4 拍目)・裏拍の 8 分・16 分の順に
 * 難易度が上がるほど埋める。holdProb = 拍ステップでホールドにする確率、
 * chordProb = 強拍 (ステップ 0・8) での同時押し確率。 */
const DIFF_CFG: Record<
  RhythmDifficulty,
  { beat3: number; quarter: number; eighth: number; sixteenth: number; holdProb: number; chordProb: number }
> = {
  // 4 分中心 + たまに 8 分。ダウンビートは必ず、3 拍目は 8 割。ホールドなし (単発のみ)。
  easy: { beat3: 0.8, quarter: 0.55, eighth: 0.25, sixteenth: 0, holdProb: 0, chordProb: 0 },
  // 8 分中心、16 分は少し。
  normal: { beat3: 0.9, quarter: 0.7, eighth: 0.5, sixteenth: 0.08, holdProb: 0.12, chordProb: 0.04 },
  // 8 分 + 16 分、強拍は必ず。
  hard: { beat3: 1, quarter: 0.85, eighth: 0.7, sixteenth: 0.25, holdProb: 0.18, chordProb: 0.1 },
  // 16 分も多め、同時押しあり。
  expert: { beat3: 1, quarter: 0.95, eighth: 0.85, sixteenth: 0.45, holdProb: 0.2, chordProb: 0.18 },
};

/** 難易度ごとの密度上限 (ノーツ/分)。確率はステップ単位のため BPM が高い曲ほど
 * 密度が上がってしまう (修正前: Hurt EXPERT 506/分・8.4 ノーツ/秒など、速い曲の
 * 上位難易度が実質叩けない壁になっていた)。上限を超えた分は弱い位置から順に
 * 間引く: (1) 16 分裏拍 (2) 8 分裏拍 (3) ダウンビート以外の 4 分タップ。
 * ダウンビート・ホールド・同時押しは残すため拍感は保たれる。間引きは決定的
 * (同じ曲・難易度なら毎回同じ譜面)。高 BPM では 4 分タップだけでも上限を
 * 超えるため (180BPM で 4 分 = 180/分 > EASY 上限 150)、第3段階まで必要。 */
export const DIFF_DENSITY_CAP: Record<RhythmDifficulty, number> = {
  easy: 150,
  normal: 220,
  hard: 290,
  expert: 360,
};

/** 従来の確率配置による譜面生成 (フォールバック用)。
 * オンセットデータが無い曲 (合成曲・将来の追加曲) で使う。
 * ノーツは 16 分グリッド (1 拍 = beatMs、1 ステップ = beatMs/4) 上にのみ置く。
 * 各小節のダウンビート (ステップ 0) には必ずノーツを置き、他のステップは
 * 難易度ごとの確率で埋める。開始は 2 小節の導入 (8 拍) の後。 */
function generateChartLegacy(song: RhythmSong, difficulty: RhythmDifficulty): RhythmChart {
  const cfg = DIFF_CFG[difficulty];
  const rand = mulberry32(fnv1a(`${song.id}:${difficulty}`));
  const beatMs = 60000 / song.bpm;
  const sixteenthMs = beatMs / 4;
  const startMs = 8 * beatMs; // 2 小節の導入 (プレイヤーが構える時間)
  // 曲末 1.5 秒前で打ち切り。durationSec はファイル先頭からの可聴終端、
  // offsetMs は最初の強いビート (譜面時刻 0 の位置) なので、譜面時刻での
  // 終端は durationSec - offsetMs。差し引かないと offsetMs 分だけ
  // 無音テールにノーツがはみ出す (Ditto は旧 offsetMs 1.8 秒分はみ出していた)。
  const endMs = song.durationSec * 1000 - (song.offsetMs ?? 0) - 1500;
  let notes: RhythmNote[] = [];
  // レーンごとのホールド占有終了時刻 (その時刻までは同レーンに置かない)。
  const blockedUntil: number[] = [0, 0, 0, 0, 0];
  let lastLane = -1;
  let sameLaneRun = 0;
  const totalSteps = Math.max(0, Math.floor((endMs - startMs) / sixteenthMs));
  for (let i = 0; i <= totalSteps; i++) {
    const t = Math.round(startMs + i * sixteenthMs);
    if (t > endMs) break;
    const stepInBar = i % 16;
    const isDownbeat = stepInBar === 0;
    const isStrong = stepInBar === 0 || stepInBar === 8;
    // ステップ位置ごとの出現確率 (ダウンビートは必ず 1)。
    let prob: number;
    if (stepInBar === 0) prob = 1;
    else if (stepInBar === 8) prob = cfg.beat3;
    else if (stepInBar % 4 === 0) prob = cfg.quarter;
    else if (stepInBar % 2 === 0) prob = cfg.eighth;
    else prob = cfg.sixteenth;
    if (!isDownbeat && rand() > prob) continue;
    // 空いているレーン (ホールドで占有されていない) から選ぶ。
    const free = [0, 1, 2, 3, 4].filter((l) => blockedUntil[l] <= t);
    if (free.length === 0) continue;
    // レーン選択 (同じレーン 3 連は避ける)。
    let lane = free[Math.floor(rand() * free.length)];
    if (lane === lastLane) {
      sameLaneRun++;
      if (sameLaneRun >= 3) {
        const others = free.filter((l) => l !== lane);
        if (others.length > 0) {
          lane = others[Math.floor(rand() * others.length)];
          sameLaneRun = 1;
        }
      }
    } else {
      sameLaneRun = 1;
    }
    // ロングノーツ (ホールド)。拍ステップからのみ、長さは 1 拍か 2 拍。
    if (stepInBar % 4 === 0 && cfg.holdProb > 0 && rand() < cfg.holdProb) {
      const lenBeats = rand() < 0.6 ? 1 : 2;
      const endTime = Math.round(t + lenBeats * beatMs);
      if (endTime <= endMs) {
        notes.push({ time: t, lane, type: "hold", endTime });
        blockedUntil[lane] = endTime + beatMs * 0.5;
        lastLane = lane;
        continue;
      }
      // 曲末に近すぎるホールドはタップに落とす。
    }
    notes.push({ time: t, lane, type: "tap" });
    // 同時押し (コード)。強拍のみ。
    if (isStrong && cfg.chordProb > 0 && rand() < cfg.chordProb) {
      const others = free.filter((l) => l !== lane);
      if (others.length > 0) {
        const lane2 = others[Math.floor(rand() * others.length)];
        notes.push({ time: t, lane: lane2, type: "tap" });
      }
    }
    lastLane = lane;
  }
  notes.sort((a, b) => a.time - b.time || a.lane - b.lane);
  // 密度キャップ: BPM が高い曲は 16 分グリッドの刻み自体が細かくなるため、
  // 確率が同じでもノーツ/分が跳ね上がる (修正前は EXPERT で最大 506/分)。
  // 上限を超えた分は弱い位置から順に等間隔で間引く (決定的)。
  // ダウンビート (ステップ 0)・ホールドは残るため、拍感・譜面の骨格は
  // 変わらない。同時押し (同じ時刻に 2 ノーツ) も片方だけ削らない。
  const playMin = (endMs - startMs) / 60000;
  if (playMin > 0) {
    const cap = DIFF_DENSITY_CAP[difficulty];
    const maxNotes = Math.floor(cap * playMin);
    const phases: ((step: number) => boolean)[] = [
      (step) => step % 2 === 1, // 16 分裏拍
      (step) => step % 4 === 2, // 8 分裏拍
      (step) => step % 4 === 0 && step % 16 !== 0, // 弱拍の 4 分タップ
    ];
    const timeCount = new Map<number, number>();
    for (const n of notes) timeCount.set(n.time, (timeCount.get(n.time) ?? 0) + 1);
    for (let p = 0; p < phases.length; p++) {
      if (notes.length <= maxNotes) break;
      const excess = notes.length - maxNotes;
      const eligible: number[] = [];
      for (let i = 0; i < notes.length; i++) {
        const n = notes[i];
        if (n.type !== "tap") continue;
        const step = Math.round((n.time - startMs) / sixteenthMs);
        if (step % 16 === 0) continue; // ダウンビートは残す
        if (p === 2 && (timeCount.get(n.time) ?? 0) > 1) continue; // 同時押しは残す
        if (phases[p](step)) eligible.push(i);
      }
      // 等間隔で間引く (決定的)。削る数が対象より多い場合は全て削る。
      const remove = new Set<number>();
      const k = Math.min(excess, eligible.length);
      for (let j = 0; j < k; j++) {
        remove.add(eligible[Math.floor((j * eligible.length) / k)]);
      }
      if (remove.size > 0) {
        notes = notes.filter((_, i) => !remove.has(i));
      }
    }
  }
  const taps = notes.filter((n) => n.type === "tap").length;
  const holds = notes.length - taps;
  const totalJudgments = taps + holds * 2;
  const notesPerMin = playMin > 0 ? Math.round(notes.length / playMin) : 0;
  // 密度が上がった分、レベル算出の割る数を 11 → 15 にして表示レベルを維持する。
  const level = Math.max(1, Math.min(30, Math.round(notesPerMin / 15)));
  return { songId: song.id, difficulty, level, notes, totalJudgments, notesPerMin };
}


/** 難易度ごとのオンセット閾値 (実効レベル。4分位置は +1 のブースト込み)。
 * レベル分布 (曲内パーセンタイルの8段階化) は曲によらずほぼ固定のため、
 * 閾値で密度が決まる: easy 約130/分、normal 約200/分、hard 約300/分、
 * expert 約360/分 (キャップ)。閾値の入れ子によりノーツ集合は
 * easy ⊂ normal ⊂ hard ⊂ expert になる。 */
const ONSET_MIN_LEVEL: Record<RhythmDifficulty, number> = {
  easy: 4,
  normal: 3,
  hard: 2,
  expert: 1,
};

/** EXPERT の同時押し・ホールドを保証する (無ければ決定的に追加・変換)。
 * 密度キャップ (maxNotes) を超えない範囲でのみ行う。 */
function ensureChordAndHold(
  notes: RhythmNote[],
  maxNotes: number,
  startMs: number,
  sixteenthMs: number,
  beatMs: number,
  endMs: number,
  effLevel: (i: number) => number,
): void {
  const stepOf = (n: RhythmNote): number => Math.round((n.time - startMs) / sixteenthMs);
  const hasChord = (() => {
    const seen = new Set<number>();
    for (const n of notes) {
      if (seen.has(n.time)) return true;
      seen.add(n.time);
    }
    return false;
  })();
  if (!hasChord && notes.length < maxNotes) {
    // 最も強いダウンビート (同点なら早い方) に 2 個目のノーツを追加。
    const cands = notes
      .filter((n) => n.type === "tap" && stepOf(n) % 16 === 0)
      .sort((a, b) => effLevel(stepOf(b)) - effLevel(stepOf(a)) || a.time - b.time);
    for (const c of cands) {
      const used = new Set(notes.filter((n) => n.time === c.time).map((n) => n.lane));
      const lane = [0, 1, 2, 3, 4].find((l) => !used.has(l));
      if (lane !== undefined) {
        notes.push({ time: c.time, lane, type: "tap" });
        break;
      }
    }
    notes.sort((a, b) => a.time - b.time || a.lane - b.lane);
  }
  const hasHold = notes.some((n) => n.type === "hold");
  if (!hasHold) {
    // 最も強い拍ステップのタップを 1 拍ホールドに変換する。
    // (そのレーンに次の 1 拍半以内に他のノーツが無いもの)。
    const cands = notes
      .filter((n) => n.type === "tap" && stepOf(n) % 4 === 0)
      .sort((a, b) => effLevel(stepOf(b)) - effLevel(stepOf(a)) || a.time - b.time);
    for (const c of cands) {
      const endTime = Math.round(c.time + beatMs);
      if (endTime > endMs) continue;
      const blocked = notes.some(
        (n) => n !== c && n.lane === c.lane && n.time > c.time && n.time < endTime + beatMs * 0.5,
      );
      if (blocked) continue;
      c.type = "hold";
      c.endTime = endTime;
      break;
    }
  }
}

/** 特別な音 (ウィンク等の効果音) に必ず置くノーツ。
 * 音声時刻 (ms) で指定し、チャート時刻 = 音声時刻 - offsetMs に
 * 変換する (オフセット変更に追従する) 。オンセット文字列は
 * 曲内パーセンタイルで量子化されるため、静かなアウトロの
 * 短い効果音はレベル 0 になり譜面に出ない。そんな音は
 * ここで明示的に置く。ノーツは 1 個の真ん中レーン (lane 2) のタップのみ
 * (指には限界があるため、無理な同時押し・連打にしない) 。
 * - h2h-iconic-heart-jp: 曲の最後のウィンク音。音声実測で
 *   185.662s に約 9.6kHz の短いパップがあることを確認。
 *   韓国語版には同等のウィンク音はない (2026-11-20 調査) 。 */
export const RHYTHM_SPECIAL_NOTES: Record<string, Array<{ audioTimeMs: number; lane: number }>> = {
  "h2h-iconic-heart-jp": [{ audioTimeMs: 185662, lane: 2 }],
};

/** 特別ノーツを譜面の末尾に適用する。各特別ノーツについて:
 * - 近く (±100ms = 16分1つ分) のノーツを除く
 *   (特別ノーツとの連打にならないように。移動はしない) 。
 * - 対象レーンを覆うホールドの体があればそれも除く
 *   (ホールド中の同レーンタップは押せないため) 。
 * - 同じ時刻・同レーンのノーツが既にあれば重ねて置かない。
 * 密度キャップ・最低ノーツ数・単調性の後に呼ぶため、
 * この処理でそれらは壊れない (1ノーツ増えるだけで、全難易度で同数) 。 */
function applySpecialNotes(notes: RhythmNote[], song: RhythmSong, endMs: number): RhythmNote[] {
  const specials = RHYTHM_SPECIAL_NOTES[song.id];
  if (!specials || specials.length === 0) return notes;
  const offsetMs = song.offsetMs ?? 0;
  let out = notes;
  for (const sp of specials) {
    const t = sp.audioTimeMs - offsetMs;
    if (t < 0 || t > endMs) continue;
    if (out.some((n) => n.time === t && n.lane === sp.lane)) continue;
    out = out.filter((n) => {
      if (Math.abs(n.time - t) <= 100) return false;
      if (n.lane === sp.lane && n.type === "hold" && n.endTime && n.time <= t && t <= n.endTime) return false;
      return true;
    });
    out.push({ time: t, lane: sp.lane, type: "tap" });
  }
  out.sort((a, b) => a.time - b.time || a.lane - b.lane);
  return out;
}

/** オンセット準拠の譜面生成 (2026-11-19 リズム感触ラウンド)。
 * 曲の実音声から測った 16 分ステップごとのオンセット強度
 * (src/lib/rhythmOnsets.ts、0..7) を使い、ノーツを実際の音の
 * 立ち上がりに置く。従来の確率配置は、音の無いステップにも
 * ノーツを置いてしまい譜面と曲が合わない (Magnetic NORMAL は
 * 強いオンセットへの一致率がランダム以下だった) ため置き換えた。
 * - 4 分位置は実効レベル +1 (拍の骨格を保つ)。
 * - 各小節のダウンビートには必ずノーツを置く (プローブ要件)。
 * - 難易度は閾値の入れ子 (ノーツ集合 easy ⊂ normal ⊂ hard ⊂ expert)。
 * - 密度キャップは従来通り (弱いオンセットから間引く)。
 * - 決定的: 同じ曲・難易度なら毎回同じ譜面。 */
/** 区間オフセットの差分 (ms)。譜面時刻 chartTimeMs が属する区間の offsetMs
 * から base offsetMs を引いたもの。区間が無ければ 0。 */
export function sectionShiftMs(song: RhythmSong, chartTimeMs: number): number {
  const secs = song.offsetSections;
  if (!secs || secs.length === 0) return 0;
  const base = song.offsetMs ?? 0;
  for (const s of secs) {
    if (chartTimeMs < s.untilSec * 1000) return s.offsetMs - base;
  }
  return 0;
}

/** 全区間の最小オフセット (譜面末尾の計算用。最も小さいオフセットの区間が
 * 最も長い grid を持つ)。 */
export function minOffsetMs(song: RhythmSong): number {
  const secs = song.offsetSections;
  if (!secs || secs.length === 0) return song.offsetMs ?? 0;
  let m = song.offsetMs ?? 0;
  for (const s of secs) m = Math.min(m, s.offsetMs);
  return m;
}

/** パリティシフト (ms)。譜面時刻 chartTimeMs が奇数16分ステップなら
 * song.parityShiftMs、偶数ステップなら 0。ステップは generateChartOnset と
 * 同じ startMs + step×16分グリッドで数える (区間シフト適用前の grid 時刻
 * で判定する)。 */
export function parityShiftMs(song: RhythmSong, chartTimeMs: number): number {
  const d = song.parityShiftMs ?? 0;
  if (d === 0) return 0;
  const beatMs = 60000 / song.bpm;
  const sixteenthMs = beatMs / 4;
  const startMs = 8 * beatMs;
  const step = Math.round((chartTimeMs - startMs) / sixteenthMs);
  return step % 2 === 1 ? d : 0;
}

/** 難易度別オフセット (ms)。指定難易度の実効オフセットへの加算分。
 * generateChartOnset の末尾でノーツ時刻に加える (区間・パリティシフト
 * と同じ場所)。+ ならその難易度のノーツがその分だけ遅く鳴る。値が無
 * ければ 0。 */
export function difficultyShiftMs(song: RhythmSong, difficulty: RhythmDifficulty): number {
  return song.difficultyOffsets?.[difficulty] ?? 0;
}

function generateChartOnset(
  song: RhythmSong,
  difficulty: RhythmDifficulty,
  levels: string,
): RhythmChart {
  const cfg = DIFF_CFG[difficulty];
  const rand = mulberry32(fnv1a(song.id + ":" + difficulty + ":onset"));
  const beatMs = 60000 / song.bpm;
  const sixteenthMs = beatMs / 4;
  const startMs = 8 * beatMs; // 2 小節の導入 (プレイヤーが構える時間)
  const endMs = song.durationSec * 1000 - minOffsetMs(song) - 1500;
  const minLevel = ONSET_MIN_LEVEL[difficulty];
  const totalSteps = Math.max(0, Math.floor((endMs - startMs) / sixteenthMs));
  const playMin = (endMs - startMs) / 60000;
  const maxNotes =
    playMin > 0 ? Math.floor(DIFF_DENSITY_CAP[difficulty] * playMin) : Number.POSITIVE_INFINITY;
  // 実効レベル: オンセット強度 + 4分位置ブースト (拍の骨格)。
  const effLevel = (i: number): number => {
    const lv = i < levels.length ? levels.charCodeAt(i) - 48 : 0;
    return lv + (i % 4 === 0 ? 1 : 0);
  };
  let notes: RhythmNote[] = [];
  // レーンごとのホールド占有終了時刻 (その時刻までは同レーンに置かない)。
  const blockedUntil: number[] = [0, 0, 0, 0, 0];
  let lastLane = -1;
  let sameLaneRun = 0;
  for (let i = 0; i <= totalSteps; i++) {
    const t = Math.round(startMs + i * sixteenthMs);
    if (t > endMs) break;
    const stepInBar = i % 16;
    const isDownbeat = stepInBar === 0;
    const isStrong = stepInBar === 0 || stepInBar === 8;
    // ダウンビートは必ず、他はオンセットが閾値以上のステップだけ。
    if (!isDownbeat && effLevel(i) < minLevel) continue;
    // 空いているレーン (ホールドで占有されていない) から選ぶ。
    const free = [0, 1, 2, 3, 4].filter((l) => blockedUntil[l] <= t);
    if (free.length === 0) continue;
    // レーン選択 (同じレーン 3 連は避ける)。
    let lane = free[Math.floor(rand() * free.length)];
    if (lane === lastLane) {
      sameLaneRun++;
      if (sameLaneRun >= 3) {
        const others = free.filter((l) => l !== lane);
        if (others.length > 0) {
          lane = others[Math.floor(rand() * others.length)];
          sameLaneRun = 1;
        }
      }
    } else {
      sameLaneRun = 1;
    }
    // ロングノーツ (ホールド)。拍ステップからのみ、長さは 1 拍か 2 拍。
    if (stepInBar % 4 === 0 && cfg.holdProb > 0 && rand() < cfg.holdProb) {
      const lenBeats = rand() < 0.6 ? 1 : 2;
      const endTime = Math.round(t + lenBeats * beatMs);
      if (endTime <= endMs) {
        notes.push({ time: t, lane, type: "hold", endTime });
        blockedUntil[lane] = endTime + beatMs * 0.5;
        lastLane = lane;
        continue;
      }
      // 曲末に近すぎるホールドはタップに落とす。
    }
    notes.push({ time: t, lane, type: "tap" });
    // 同時押し (コード)。強拍のみ。
    if (isStrong && cfg.chordProb > 0 && rand() < cfg.chordProb) {
      const others = free.filter((l) => l !== lane);
      if (others.length > 0) {
        const lane2 = others[Math.floor(rand() * others.length)];
        notes.push({ time: t, lane: lane2, type: "tap" });
      }
    }
    lastLane = lane;
  }
  notes.sort((a, b) => a.time - b.time || a.lane - b.lane);
  // 密度キャップ: 弱いオンセットから間引く (ダウンビート・ホールドは残す)。
  if (notes.length > maxNotes) {
    const excess = notes.length - maxNotes;
    const stepOf = (n: RhythmNote): number => Math.round((n.time - startMs) / sixteenthMs);
    const eligible: number[] = [];
    for (let i = 0; i < notes.length; i++) {
      const n = notes[i];
      if (n.type !== "tap") continue;
      if (stepOf(n) % 16 === 0) continue; // ダウンビートは残す
      eligible.push(i);
    }
    // 実効レベルが低い順 (同レベルなら 16分裏拍 → 8分裏拍 → 4分) に削る。
    eligible.sort((a, b) => {
      const na = notes[a];
      const nb = notes[b];
      const la = effLevel(stepOf(na));
      const lb = effLevel(stepOf(nb));
      if (la !== lb) return la - lb;
      const weak = (s: number): number => (s % 2 === 1 ? 0 : s % 4 === 2 ? 1 : 2);
      const wa = weak(stepOf(na));
      const wb = weak(stepOf(nb));
      if (wa !== wb) return wa - wb;
      return na.time - nb.time;
    });
    const remove = new Set(eligible.slice(0, excess));
    if (remove.size > 0) {
      notes = notes.filter((_, i) => !remove.has(i));
    }
  }
  // EXPERT は同時押しとホールドを必ず含む (プローブ要件)。
  if (difficulty === "expert") {
    ensureChordAndHold(notes, maxNotes, startMs, sixteenthMs, beatMs, endMs, effLevel);
  }
  // 最低ノーツ数 (30) と難易度間の単調性 (easy < normal < hard < expert) を
  // 保証する。前の難易度を同じ方式で生成して数え、足りなければ最も強い
  // 未使用ステップから決定的に追加する (密度キャップの範囲内で)。
  const order: RhythmDifficulty[] = ["easy", "normal", "hard", "expert"];
  const di = order.indexOf(difficulty);
  let minCount = 30;
  if (di > 0) {
    const prev = generateChartOnset(song, order[di - 1], levels);
    minCount = Math.max(minCount, prev.notes.length + 1);
  }
  if (notes.length < minCount) {
    const used = new Map<number, Set<number>>();
    // ホールドの体が通る区間 [head, endTime] はそのレーンを使えない。
    const holdCover: Array<{ lane: number; from: number; to: number }> = [];
    for (const n of notes) {
      if (!used.has(n.time)) used.set(n.time, new Set());
      used.get(n.time)!.add(n.lane);
      if (n.type === "hold" && n.endTime) {
        holdCover.push({ lane: n.lane, from: n.time, to: n.endTime });
      }
    }
    const cands: number[] = [];
    for (let i = 0; i <= totalSteps; i++) cands.push(i);
    // 実効レベルが高い順 (同点なら早い方)。
    cands.sort((a, b) => effLevel(b) - effLevel(a) || a - b);
    for (const i of cands) {
      if (notes.length >= minCount) break;
      if (notes.length >= maxNotes) break;
      const t = Math.round(startMs + i * sixteenthMs);
      if (t > endMs) continue;
      const taken = used.get(t);
      if (taken && taken.size >= 5) continue;
      // 空いているレーン (決定的に i から回す)。ホールドの体と重なるレーンは避ける。
      let lane = -1;
      for (let k = 0; k < 5; k++) {
        const l = (i + k) % 5;
        if (taken && taken.has(l)) continue;
        if (holdCover.some((h) => h.lane === l && t >= h.from && t <= h.to)) continue;
        lane = l;
        break;
      }
      if (lane < 0) continue;
      notes.push({ time: t, lane, type: "tap" });
      if (!used.has(t)) used.set(t, new Set());
      used.get(t)!.add(lane);
    }
    notes.sort((a, b) => a.time - b.time || a.lane - b.lane);
  }
  // 特別ノーツ (ウィンク音の真ん中レーンなど) を最後に置く。
  notes = applySpecialNotes(notes, song, endMs);
  // 区間別オフセット + パリティシフト + 難易度別オフセット: 譜面時刻 (grid)
  // ごとにシフトを適用する。判定・表示は grid 時刻基準 (RhythmGame の
  // nowMs は音源時刻 - base offset) なので、シフト済みノーツ時刻がそのまま
  // 音源イベント時刻と一致する。ホールドの終端も head と同じシフトを受ける。
  // 区間・パリティシフトは適用前の grid 時刻で決まる (パリティは元の16分
  // ステップで判定)。難易度シフトは難易度ごとに一定。
  if ((song.offsetSections && song.offsetSections.length > 0) ||
      (song.parityShiftMs ?? 0) !== 0 ||
      difficultyShiftMs(song, difficulty) !== 0) {
    for (const n of notes) {
      const d = sectionShiftMs(song, n.time) + parityShiftMs(song, n.time) +
        difficultyShiftMs(song, difficulty);
      if (d !== 0) {
        n.time += d;
        if (n.endTime !== undefined) n.endTime += d;
      }
    }
    notes.sort((a, b) => a.time - b.time || a.lane - b.lane);
  }
  const taps = notes.filter((n) => n.type === "tap").length;
  const holds = notes.length - taps;
  const totalJudgments = taps + holds * 2;
  const notesPerMin = playMin > 0 ? Math.round(notes.length / playMin) : 0;
  // 密度が上がった分、レベル算出の割る数を 11 → 15 にして表示レベルを維持する。
  const level = Math.max(1, Math.min(30, Math.round(notesPerMin / 15)));
  return { songId: song.id, difficulty, level, notes, totalJudgments, notesPerMin };
}

/** 譜面生成の入口。オンセットデータ (levels。曲選択後に
 * /api/rhythm-chart から対象曲の分だけ取得する。全曲分をクライアント
 * バンドルに入れないための分離で、値そのものは従来と同一) がある曲は
 * オンセット準拠、無い曲 (合成曲・将来の追加曲) は従来の確率配置に
 * フォールバックする。levels を渡し忘れると譜面が変わるため、呼び出し側は
 * 必ず取得済みデータを渡すこと。 */
export function generateChart(
  song: RhythmSong,
  difficulty: RhythmDifficulty,
  levels?: string | null,
): RhythmChart {
  if (levels && levels.length > 0) {
    // データが古くてステップ数が足りない場合はフォールバックする。
    const beatMs = 60000 / song.bpm;
    const sixteenthMs = beatMs / 4;
    const startMs = 8 * beatMs;
    const endMs = song.durationSec * 1000 - minOffsetMs(song) - 1500;
    const totalSteps = Math.max(0, Math.floor((endMs - startMs) / sixteenthMs));
    if (levels.length >= totalSteps + 1) {
      return generateChartOnset(song, difficulty, levels);
    }
  }
  return generateChartLegacy(song, difficulty);
}

// ---- 判定 ----

/** 判定窓 (ms)。 */
export const JUDGE_WINDOWS = { perfect: 40, great: 80, good: 120, bad: 160 } as const;

export type Judge = "perfect" | "great" | "good" | "bad" | "miss";

export function judgeDelta(deltaMs: number): Judge {
  const a = Math.abs(deltaMs);
  if (a <= JUDGE_WINDOWS.perfect) return "perfect";
  if (a <= JUDGE_WINDOWS.great) return "great";
  if (a <= JUDGE_WINDOWS.good) return "good";
  if (a <= JUDGE_WINDOWS.bad) return "bad";
  return "miss";
}

export const JUDGE_SCORE: Record<Judge, number> = {
  perfect: 1000,
  great: 800,
  good: 500,
  bad: 200,
  miss: 0,
};

export const JUDGE_LABEL: Record<Judge, string> = {
  perfect: "PERFECT",
  great: "GREAT",
  good: "GOOD",
  bad: "BAD",
  miss: "MISS",
};

export const JUDGE_COLOR: Record<Judge, string> = {
  perfect: "#22d3ee",
  great: "#4ade80",
  good: "#facc15",
  bad: "#fb923c",
  miss: "#94a3b8",
};

export type JudgeCounts = Record<Judge, number>;

export function emptyJudgeCounts(): JudgeCounts {
  return { perfect: 0, great: 0, good: 0, bad: 0, miss: 0 };
}

/** フルコンボ = BAD・MISS が 0 回 (コンボが一度も切れていない)。 */
export function isFullCombo(counts: JudgeCounts): boolean {
  return counts.bad === 0 && counts.miss === 0;
}

/** オールパーフェクト = 判定がすべて PERFECT。 */
export function isAllPerfect(counts: JudgeCounts, totalJudgments: number): boolean {
  return totalJudgments > 0 && counts.perfect === totalJudgments;
}

/** クリアランク (精度 = スコア / 満点)。 */
export function rankForAccuracy(acc: number): "S" | "A" | "B" | "C" {
  if (acc >= 0.95) return "S";
  if (acc >= 0.9) return "A";
  if (acc >= 0.8) return "B";
  return "C";
}

/** レーンのキー (左→右) と色。 */
export const LANE_KEYS = ["d", "f", "g", "h", "j"] as const;
export const LANE_COLORS = ["#f472b6", "#38bdf8", "#4ade80", "#facc15", "#a78bfa"];

/** ノーツが画面上端から判定ラインまで落ちる時間 (ms)。難易度で変える。 */
export const APPROACH_MS: Record<RhythmDifficulty, number> = {
  easy: 1400,
  normal: 1300,
  hard: 1200,
  expert: 1100,
};

// ---- 原曲音源の読み込み ----

const rhythmAudioUrlCache = new Map<string, string>();

function mimeForAudioFile(file: string): string {
  if (file.endsWith(".opus.b64") || file.endsWith(".opus")) return "audio/ogg";
  if (file.endsWith(".mp3.b64") || file.endsWith(".mp3")) return "audio/mpeg";
  if (file.endsWith(".m4a.b64") || file.endsWith(".m4a")) return "audio/mp4";
  return "audio/ogg";
}

/** Git に原曲音源が無い曲は MEGA FLAC を試す（ILLIT MIX 派生版など）。
 * MEGA エントリが無い・取得に失敗したときは null。
 * loadAudioWithFallback は失敗時に flacBytes: null を返す（Git Opus は
 * ここでは読まない — 呼び出し元が既に Git を試して失敗しているため）。 */
async function loadRhythmAudioFromMega(song: RhythmSong): Promise<Uint8Array<ArrayBuffer> | null> {
  try {
    const loaded = await loadAudioWithFallback(song);
    return loaded.flacBytes ? new Uint8Array(loaded.flacBytes) : null;
  } catch {
    return null;
  }
}

/** 原曲音源 (.b64 / 生 .opus / 分割 .b64) を fetch して Blob URL にする (キャッシュあり)。
 * illitBgm.ts の getIllitAudioUrl と同じ方式。ブラウザ専用。
 * 生 .opus は base64 ではないので arrayBuffer でそのまま読む。
 * 分割 .b64 は audioParts が 2 以上のとき `${audioFile}.part1` … を
 * 順に fetch して連結してからデコードする（音質は変わらない）。
 * Git に音源が無い曲は MEGA FLAC にフォールバックする（ILLIT MIX
 * 派生版 40 曲は Git に .opus.b64 が無く MEGA にしか無いため）。
 * FLAC の MIME は audio/flac。 */
export async function loadRhythmAudio(song: RhythmSong): Promise<string | null> {
  const cached = rhythmAudioUrlCache.get(song.id);
  if (cached) return cached;
  if (typeof window === "undefined") return null;
  try {
    let bytes: Uint8Array<ArrayBuffer>;
    let mime = mimeForAudioFile(song.audioFile);
    if (song.audioParts && song.audioParts > 1) {
      let b64 = "";
      let gitOk = true;
      for (let i = 1; i <= song.audioParts; i++) {
        const part = await fetch(versionedAudioUrl(`${song.audioFile}.part${i}`));
        if (!part.ok) {
          gitOk = false;
          break;
        }
        b64 += (await part.text()).trim();
      }
      if (gitOk) {
        const bin = atob(b64);
        bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      } else {
        const mega = await loadRhythmAudioFromMega(song);
        if (!mega) return null;
        bytes = mega;
        mime = "audio/flac";
      }
    } else if (song.audioFile.endsWith(".opus")) {
      const res = await fetch(versionedAudioUrl(song.audioFile));
      if (!res.ok) return null;
      bytes = new Uint8Array(await res.arrayBuffer());
    } else {
      const res = await fetch(versionedAudioUrl(song.audioFile));
      if (res.ok) {
        const b64 = (await res.text()).trim();
        const bin = atob(b64);
        bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      } else {
        const mega = await loadRhythmAudioFromMega(song);
        if (!mega) return null;
        bytes = mega;
        mime = "audio/flac";
      }
    }
    const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
    rhythmAudioUrlCache.set(song.id, url);
    return url;
  } catch {
    return null;
  }
}

// ---- ベストスコア (localStorage) ----

export function rhythmBestKey(songId: string, difficulty: RhythmDifficulty): string {
  return `xcord:rhythm:best:${songId}:${difficulty}`;
}

export function loadRhythmBest(songId: string, difficulty: RhythmDifficulty): number {
  try {
    return Number(localStorage.getItem(rhythmBestKey(songId, difficulty)) ?? 0) || 0;
  } catch {
    return 0;
  }
}

/** ベストを更新したら true。 */
export function saveRhythmBest(songId: string, difficulty: RhythmDifficulty, score: number): boolean {
  try {
    const prev = loadRhythmBest(songId, difficulty);
    if (score > prev) {
      localStorage.setItem(rhythmBestKey(songId, difficulty), String(score));
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

// ---- ベストコンボ (localStorage。ベストスコアとは別キー) ----

export function rhythmBestComboKey(songId: string, difficulty: RhythmDifficulty): string {
  return `xcord:rhythm:bestcombo:${songId}:${difficulty}`;
}

export function loadRhythmBestCombo(songId: string, difficulty: RhythmDifficulty): number {
  try {
    return Number(localStorage.getItem(rhythmBestComboKey(songId, difficulty)) ?? 0) || 0;
  } catch {
    return 0;
  }
}

/** ベストコンボを更新したら true。 */
export function saveRhythmBestCombo(songId: string, difficulty: RhythmDifficulty, combo: number): boolean {
  try {
    const prev = loadRhythmBestCombo(songId, difficulty);
    if (combo > prev) {
      localStorage.setItem(rhythmBestComboKey(songId, difficulty), String(combo));
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

// ---- サビ位置 (試聴用) ----

/** サビ試聴の長さ (秒)。 */
export const CHORUS_PREVIEW_SEC = 15;

/** サビの開始位置 (音源ファイル時刻・秒)。
 * オンセット強度 (RHYTHM_ONSETS。スペクトルフラックス + RMS 上昇の
 * 曲内パーセンタイル) が最も高い 15 秒区間の開始位置を返す。サビは
 * ふつう曲中で最も音が密で大きい区間のため、オンセット密度の最大区間
 * をサビとみなす。オンセットが無い曲は normal 譜面のノーツ密度が
 * 最も高い 15 秒区間を使う。
 * オンセットの 1 文字は 16 分ステップで、開始はビート開始から 2 小節後
 * (startMs = 8 拍。generateChartOnset と同じ対応)。譜面時刻は音源時刻
 * から offsetMs を引いたものなので、音源時刻に戻すときは offsetMs を足す。
 * 結果は曲ごとにキャッシュする (generateChart は決定的なため)。 */
/** サビの開始位置 (音源ファイル時刻・秒)。開発時に音声解析で決めた値。
 * 手法: オンセット密度 + RMSラウドネス + スペクトル繰り返し
 * + ウィンドウ内繰り返し (フック反復) + 立ち上がり + 歌詞の繰り返しブロック
 * を組み合わせたスコアで最もサビらしい 15 秒区間を選び、その開始を記録。
 * 生成: ~/workspace/xcord-impl/chorus-work/score_chorus.py
 * 検証セット 10 曲: 平均誤差 11.7 秒 -> 4.7 秒、中央値 5.7 -> 1.5 秒、
 * 15 秒試聴がサビと重なる割合 8/10 -> 10/10。
 * 無い曲は従来のオンセット密度方式 (computeChorusStartSec) にフォールバックする。 */
export const CHORUS_START_SEC: Record<string, number> = {
  "a2o-bad-habits-tonite": 167.0,
  "a2o-bbb": 54.0,
  "a2o-boss": 37.5,
  "a2o-dancing-in-the-dark": 131.5,
  "a2o-i-follow": 56.0,
  "a2o-love-got-me-ooh": 144.0,
  "a2o-melody": 211.0,
  "a2o-moonlight-shadow": 174.0,
  "a2o-neon": 186.5,
  "a2o-paparazzi-arrive": 143.5,
  "a2o-rain-on-my-parade": 216.0,
  "a2o-superstar": 191.5,
  "a2o-under-my-skin": 176.5,
  "a2o-very-first-love": 149.5,
  "a2o-while-were-young": 171.5,
  "ae-group-beginning": 212.0,
  "ae-group-emotion": 158.5,
  "aespa-armageddon": 163.0,
  "aespa-better-things": 110.0,
  "aespa-black-mamba": 104.5,
  "aespa-dirty-work": 137.0,
  "aespa-drama": 174.5,
  "aespa-drift": 146.0,
  "aespa-girls": 210.5,
  "aespa-hold-on-tight": 92.5,
  "aespa-hot-mess": 104.5,
  "aespa-illusion": 123.0,
  "aespa-lemonade": 154.0,
  "aespa-next-level": 44.5,
  "aespa-rich-man": 161.5,
  "aespa-savage": 206.0,
  "aespa-spicy": 153.0,
  "aespa-supernova": 40.5,
  "aespa-whiplash": 35.0,
  "all-for-you": 131.5,
  "almond-chocolate": 161.5,
  "ateez-bad": 38.5,
  "ateez-bouncy": 61.0,
  "ateez-crazy-form": 25.0,
  "ateez-work": 52.0,
  "ateez-drip": 51.0,
  "ateez-lemon-drop": 138.0,
  "ayumu-imazu-musubi": 106.0,
  "baby-its-both": 103.5,
  "bamsopoong": 92.5,
  "befirst-boom-boom-back": 146.0,
  "befirst-mainstream": 80.0,
  "befirst-smile-again": 55.0,
  "befirst-now-u-know": 98.5,
  "bubee": 143.0,
  "cherish": 136.5,
  "do-the-dance": 158.5,
  "genin-lovelyson": 52.5,
  "grwm": 65.5,
  "h2h-apple-pie": 156.5,
  "h2h-baby-steps": 50.0,
  "h2h-blue-moon": 132.5,
  "h2h-butterflies": 98.5,
  "h2h-candy-box-lover": 146.0,
  "h2h-flutter": 162.0,
  "h2h-focus": 159.0,
  "h2h-iconic-heart": 116.5,
  "h2h-iconic-heart-jp": 158.0,
  "h2h-lemon-tang": 44.0,
  "h2h-lemon-tang-jp": 129.5,
  "h2h-moonride": 99.5,
  "h2h-next-chapter": 59.0,
  "h2h-pretty-please": 167.0,
  "h2h-rude": 167.0,
  "h2h-rude-jp": 166.0,
  "h2h-style": 182.5,
  "h2h-the-chase": 32.5,
  "hana-rose": 85.0,
  "hana-blue-jeans": 50.0,
  "hana-slidin": 69.5,
  "higedan-115man-kiro-no-film": 204.0,
  "higedan-anarchy": 64.5,
  "higedan-chessboard": 222.5,
  "higedan-cry-baby": 189.5,
  "higedan-hello": 159.5,
  "higedan-i-love": 189.0,
  "higedan-laughter": 257.0,
  "higedan-mixed-nuts": 183.0,
  "higedan-no-doubt": 106.0,
  "higedan-pretender": 245.0,
  "higedan-shukumei": 216.0,
  "higedan-soul-soup": 202.0,
  "higedan-subtitle": 270.0,
  "higedan-tattoo": 244.0,
  "higedan-universe": 285.0,
  "higedan-yesterday": 272.0,
  "i-got-your-back": 74.0,
  "ichijo-yuu-tamagawa": 174.0,
  "iconic-by-mistake": 90.0,
  "ill-like-you": 82.5,
  "inmu-king": 99.5,
  "issue-new-look": 53.5,
  "its-me": 26.0,
  "ive-accendio": 121.5,
  "ive-after-like": 143.0,
  "ive-attitude": 53.5,
  "ive-baddie": 46.5,
  "ive-bang-bang": 149.0,
  "ive-blackhole": 158.0,
  "ive-crumbs": 111.5,
  "ive-either-way": 41.0,
  "ive-eleven": 143.0,
  "ive-fireworks": 149.5,
  "ive-girls-girls-girls": 34.5,
  "ive-glow-motion": 100.5,
  "ive-heya": 57.5,
  "ive-i-am": 152.5,
  "ive-kitsch": 173.5,
  "ive-looks-can-kill": 119.0,
  "ive-love-dive": 151.0,
  "ive-mine": 155.5,
  "ive-mirror-mirror": 111.0,
  "ive-off-the-record": 152.5,
  "ive-rebel-heart": 101.0,
  "ive-snakeskin": 175.0,
  "ive-tko": 67.0,
  "ive-xoxz": 83.5,
  "iykyk": 105.0,
  "jellyous": 46.5,
  "kingnu-chameleon": 168.5,
  "kingnu-doron": 129.5,
  "kingnu-hakujitsu": 199.0,
  "kingnu-hikoutei": 230.0,
  "kingnu-ichizu": 159.0,
  "kingnu-kasa": 169.5,
  "kingnu-prayer-x": 149.0,
  "kingnu-sakayume": 255.5,
  "kingnu-specialz": 185.0,
  "kingnu-teenager-forever": 138.5,
  "lessera-1-800-hot-n-fun": 77.0,
  "lessera-antifragile": 154.0,
  "lessera-ash": 159.0,
  "lessera-blue-flame": 171.5,
  "lessera-boompala": 120.0,
  "lessera-celebration": 134.0,
  "lessera-come-over": 79.0,
  "lessera-crazy": 122.0,
  "lessera-different": 115.0,
  "lessera-easy": 130.0,
  "lessera-eve-psyche": 167.0,
  "lessera-fearless": 148.0,
  "lessera-good-parts": 34.5,
  "lessera-hot": 37.0,
  "lessera-iconic-by-mistake": 47.0,
  "lessera-impurities": 168.5,
  "lessera-made-my-night": 107.0,
  "lessera-perfect-night": 126.0,
  "lessera-smart": 146.5,
  "lessera-sour-grapes": 122.5,
  "lessera-spaghetti": 150.5,
  "lessera-star-signs": 122.5,
  "lessera-unforgiven": 162.0,
  "little-monster": 83.0,
  "love-older-you": 102.5,
  "lucky-girl-syndrome": 114.0,
  "magnetic": 37.0,
  "mamihlapinatapai": 43.0,
  "midnight-fiction": 30.5,
  "milk-iijan": 120.5,
  "milk-zattsu-choujou": 167.0,
  "more": 55.0,
  "mrs-green-apple-ao-to-natsu": 45.0,
  "mrs-green-apple-cinderella": 227.5,
  "mrs-green-apple-dance-hall": 173.0,
  "mrs-green-apple-inferno": 55.0,
  "mrs-green-apple-lilac": 69.03,
  "mrs-green-apple-wanted-wanted": 18.0,
  "my-world": 30.5,
  "newjeans-asap": 57.0,
  "newjeans-attention": 117.5,
  "newjeans-bubble-gum": 154.5,
  "newjeans-cookie": 49.0,
  "newjeans-cool-with-you": 100.5,
  "newjeans-ditto": 143.5,
  "newjeans-eta": 52.5,
  "newjeans-get-up": 15.0,
  "newjeans-gods": 154.5,
  "newjeans-how-sweet": 167.5,
  "newjeans-hurt": 29.0,
  "newjeans-hype-boy": 145.0,
  "newjeans-omg": 62.0,
  "newjeans-right-now": 12.5,
  "newjeans-super-shy": 14.0,
  "newjeans-supernatural": 57.5,
  "newjeans-zero": 63.5,
  "news-chankapana": 146.0,
  "news-emma": 50.0,
  "news-koi-wo-shiranai-kimi-e": 30.0,
  "news-weeeek": 68.5,
  "not-cute-anymore": 89.0,
  "not-me": 135.0,
  "oops": 86.0,
  "paw-paw": 119.5,
  "pimple": 127.5,
  "pop": 47.0,
  "riize-love-119": 110.0,
  "riize-insomnia": 70.0,
  "riize-talk-saxy": 51.0,
  "secret-quest": 112.0,
  "see-u-tonight": 15.5,
  "sunday-morning": 42.5,
  "super-in-love": 110.0,
  "swingin-magic": 40.5,
  "the-look-in-your-eyes": 186.0,
  "tick-tack": 8.5,
  "toki-yo-tomare": 153.5,
  "topping": 42.5,
  "twice-alcohol-free": 154.5,
  "twice-bdz": 116.0,
  "twice-cheer-up": 120.5,
  "twice-cry-for-me": 110.0,
  "twice-dance-the-night-away": 154.5,
  "twice-fancy": 129.5,
  "twice-feel-special": 60.0,
  "twice-heart-shaker": 149.0,
  "twice-i-cant-stop-me": 40.0,
  "twice-knock-knock": 148.0,
  "twice-like-ooh-ahh": 190.0,
  "twice-likey": 78.5,
  "twice-moonlight-sunrise": 23.0,
  "twice-more-and-more": 182.0,
  "twice-one-more-time": 155.0,
  "twice-one-spark": 111.5,
  "twice-scientist": 157.0,
  "twice-set-me-free": 42.5,
  "twice-signal": 129.5,
  "twice-strategy": 47.0,
  "twice-takedown": 151.0,
  "twice-talk-that-talk": 147.5,
  "twice-the-feels": 173.5,
  "twice-this-is-for": 83.0,
  "twice-tt": 61.0,
  "twice-what-is-love": 161.0,
  "twice-yes-or-yes": 145.0,
  "tws-call-my-name": 101.0,
  "tws-overdrive": 96.5,
  "tws-hajimemashite": 70.0,
  "vaundy-chainsaw-blood": 56.0,
  "vaundy-fukakouryoku": 156.0,
  "vaundy-hanauranai": 187.5,
  "vaundy-kaiju-no-hanauta": 142.0,
  "vaundy-koikaze-ni-nosete": 212.5,
  "vaundy-nakijizo": 125.0,
  "vaundy-napori": 150.0,
  "vaundy-odori-ko": 195.0,
  "vaundy-shiawase": 171.5,
  "vaundy-sonna-bitter-na-hanashi": 243.0,
  "vaundy-time-paradox": 162.0,
  "vaundy-tokyo-flash": 207.0,
  "xg-depends": 93.0,
  "xg-shooting-star": 106.0,
  "xg-woke-up": 30.0,
  "xg-left-right": 19.0,
  "yena-catch-catch": 110.0,
  "yena-dna": 156.0,
  "yena-good-morning": 158.0,
  "yena-hate-rodrigo": 97.0,
  "yena-love-war": 146.5,
  "yena-nemonemo": 41.5,
  "yena-smartphone": 161.0,
  "yena-smiley": 148.0,
  "yoasobi-gunjou": 39.0,
  "yoasobi-idol": 99.0,
  "yoasobi-yoru-ni-kakeru": 75.0,
  "yoasobi-yuusha": 58.0,
  "youre-under-arrest": 143.5,
  "my-world-sped-up": 23.0,
  "magnetic-sped-up": 28.5,
  "midnight-fiction-sped-up": 69.5,
  "lucky-girl-syndrome-sped-up": 62.5,
  "magnetic-rb-remix": 139.5,
  "magnetic-starlight-remix": 15.0,
  "magnetic-city-night-remix": 42.2,
  "cherish-deep-dive-remix": 117.8,
  "cherish-moonlight-remix": 140.2,
  "cherish-fever-remix": 135.2,
  "cherish-sped-up": 70.2,
  "cherish-slowed-reverb": 174.0,
  "cherish-inst": 105.2,
  "almond-chocolate-korean-ver": 152.8,
  "do-the-dance-snails-house-remix": 144.8,
  "do-the-dance-sunlight-remix": 74.2,
  "do-the-dance-fig-tape-remix": 104.5,
  "do-the-dance-breakbot-irfane-remix": 144.2,
  "do-the-dance-slowed-reverb": 75.5,
  "do-the-dance-inst": 90.5,
  "jellyous-feat-sophie-powers": 105.0,
  "do-the-dance-japanese-ver": 134.2,
  "secret-quest-inst": 105.5,
  "all-for-you-inst": 131.2,
  "not-cute-anymore-holiday-party-ver": 58.0,
  "not-cute-anymore-holiday-night-ver": 100.8,
  "not-cute-anymore-sped-up-ver": 51.5,
  "not-cute-anymore-holiday-party-sped-up-ver": 38.2,
  "not-cute-anymore-holiday-night-sped-up-ver": 49.8,
  "not-cute-anymore-inst": 38.0,
  "bubee-korean-ver": 51.2,
  "i-got-your-back-korean-ver": 105.8,
  "swingin-magic-korean-ver": 131.0,
  "youre-under-arrest-kids-remix": 105.0,
  "youre-under-arrest-whistle-remix": 73.2,
  "youre-under-arrest-club-remix": 52.5,
  "youre-under-arrest-hyper-remix": 156.5,
  "youre-under-arrest-sped-up": 45.2,
  "youre-under-arrest-slowed-reverb": 81.0,
  "iconic-by-mistake-clean-edit": 140.2,
  "iconic-by-mistake-inst": 87.2,
  "its-me-sped-up": 54.8,
  "jellyous-sped-up": 31.8,
  "bubee-tv-size": 54.5,
  "youre-under-arrest-alarm-remix": 6.0,
  "youre-under-arrest-alarm-remix-english-ver": 6.0,
  "youre-under-arrest-alarm-remix-japanese-ver": 6.2,
  "not-cute-anymore-meme-ver": 0.0,
};
const chorusCache = new Map<string, number>();

export function findChorusStartSec(song: RhythmSong, levels?: string | null): number {
  const hit = chorusCache.get(song.id);
  if (hit !== undefined) return hit;
  const stored = CHORUS_START_SEC[song.id];
  const start =
    stored !== undefined
      ? Math.min(Math.max(0, song.durationSec - CHORUS_PREVIEW_SEC), Math.max(0, stored))
      : computeChorusStartSec(song, levels);
  chorusCache.set(song.id, start);
  return start;
}

function computeChorusStartSec(song: RhythmSong, levels?: string | null): number {
  const beatMs = 60000 / song.bpm;
  const sixteenthMs = beatMs / 4;
  const startMs = 8 * beatMs;
  const offsetMs = song.offsetMs ?? 0;
  const windowMs = CHORUS_PREVIEW_SEC * 1000;
  const clamp = (sec: number): number => {
    const maxStart = Math.max(0, song.durationSec - CHORUS_PREVIEW_SEC);
    return Math.min(maxStart, Math.max(0, sec));
  };
  if (levels && levels.length > 0) {
    const winSteps = Math.max(1, Math.round(windowMs / sixteenthMs));
    if (levels.length <= winSteps) {
      return clamp((startMs + offsetMs) / 1000);
    }
    let bestStart = 0;
    let bestSum = -1;
    let sum = 0;
    for (let i = 0; i < levels.length; i++) {
      const v = levels.charCodeAt(i) - 48;
      sum += v >= 0 && v <= 7 ? v : 0;
      if (i >= winSteps) {
        const out = levels.charCodeAt(i - winSteps) - 48;
        sum -= out >= 0 && out <= 7 ? out : 0;
      }
      if (i >= winSteps - 1 && sum > bestSum) {
        bestSum = sum;
        bestStart = i - winSteps + 1;
      }
    }
    return clamp((startMs + bestStart * sixteenthMs + offsetMs) / 1000);
  }
  // オンセット無し: normal 譜面のノーツ密度で決める。
  const chart = generateChart(song, "normal", levels);
  const notes = chart.notes;
  let bestStartMs = 0;
  let bestCount = -1;
  let j = 0;
  for (let i = 0; i < notes.length; i++) {
    const t0 = notes[i].time;
    while (j < notes.length && notes[j].time < t0 + windowMs) j++;
    const count = j - i;
    if (count > bestCount) {
      bestCount = count;
      bestStartMs = t0;
    }
  }
  return clamp((bestStartMs + offsetMs) / 1000);
}

// ---- 判定タイミング調整 (入力・出力遅延の補正) ----
// ブラウザや端末によって音と入力のずれが変わるため、プレイヤーが
// -200..+200ms の範囲で判定タイミングをずらせる。+ にすると判定が早まる (音より早く叩く人向け)、
// - にすると判定が遅れる (音より遅く叩く人向け)。符号の根拠: 判定は
// 時刻 t = 音声時刻 - offsetMs + judgeOffset で行い、遅く叩いた
// タップは delta = 遅延 + judgeOffset になるため、遅れを消すには
// judgeOffset をマイナスにする必要がある。localStorage に保存し、次回も使う。
// タップ較正 (RhythmGame.tsx の「タップで調整する」) はメトロノーム
// 8 回へのタップの中央値からこの値を自動で決める (遅いタップほど - 側)。

/** 判定タイミング調整の localStorage キー。 */
export const RHYTHM_OFFSET_KEY = "xcord:rhythm:judge-offset-ms";
export const RHYTHM_OFFSET_MIN = -200;
export const RHYTHM_OFFSET_MAX = 200;

export function loadRhythmOffset(): number {
  try {
    const v = Number(localStorage.getItem(RHYTHM_OFFSET_KEY) ?? 0);
    if (!Number.isFinite(v)) return 0;
    return Math.max(RHYTHM_OFFSET_MIN, Math.min(RHYTHM_OFFSET_MAX, Math.round(v)));
  } catch {
    return 0;
  }
}

export function saveRhythmOffset(ms: number): void {
  try {
    localStorage.setItem(
      RHYTHM_OFFSET_KEY,
      String(Math.max(RHYTHM_OFFSET_MIN, Math.min(RHYTHM_OFFSET_MAX, Math.round(ms)))),
    );
  } catch {
    /* 保存できなくても進む */
  }
}

/** 秒を m:ss にする。 */
export function formatRhythmTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}
