// ILLIT BGM 再現 (WebAudio シンセ) + 原曲音源再生。
// サイト設定から流せる ILLIT の曲。audioFile がある曲は原曲音源
// (public/illit-audio/*.opus.b64、公式アルバム音源を最高音質で取得) を
// HTMLAudioElement で再生する。audioFile が無い曲は従来通り
// メロディ + ハモリ + ベース + ドラムのイベント列 [MIDI, 長さ(拍)]
// を 30ms 間隔の tick で 0.15 秒先まで予約するシンセで鳴らす
// (MarioBros.tsx と同じ方針)。キー・テンポは tunebat / Hooktheory 等の
// 公開データで検証済みの曲と、未確認 (推定) の曲がある。
// 対象は ILLIT の全オリジナル曲＋派生版 (リミックス / Sped Up /
// インストゥルメンタル等を含む。ILLIT MIX フェーズ2、2026-11-22)。
// 他アーティスト (aespa / H2H / IVE / NewJeans) の曲一覧は各ファイルにあり、
// プレイヤーは ALL_BGM_SONGS (下記) で全アーティストの曲を探す。
// ILLIT_SONGS・BPM・既存の関数名はそのまま (リズムゲーム等が読む)。
import { AESPA_SONGS } from "./aespaBgm";
import { H2H_SONGS } from "./h2hBgm";
import { IVE_SONGS } from "./iveBgm";
import { NEWJEANS_SONGS } from "./newjeansBgm";
import { ICHIJO_YUU_SONGS } from "./ichijoYuuBgm";
import { VAUNDY_SONGS } from "./vaundyBgm";
import { AYUMU_IMAZU_SONGS } from "./ayumuImazuBgm";
import { MRS_GREEN_APPLE_SONGS } from "./mrsGreenAppleBgm";
import { MILK_SONGS } from "./milkBgm";
import { BEFIRST_SONGS } from "./befirstBgm";
import { XG_SONGS } from "./xgBgm";
import { AE_GROUP_SONGS } from "./aeGroupBgm";
import { HANA_SONGS } from "./hanaBgm";
import { GENIN_SONGS } from "./geninBgm";
import { TWS_SONGS } from "./twsBgm";
import { ISSUE_SONGS } from "./issueBgm";
import { TWICE_SONGS } from "./twiceBgm";
import { ATEEZ_SONGS } from "./ateezBgm";
import { A2O_SONGS } from "./a2oBgm";
import { NEWS_SONGS } from "./newsBgm";
import { YENA_SONGS } from "./yenaBgm";
import { YOASOBI_SONGS } from "./yoasobiBgm";
import { RIIZE_SONGS } from "./riizeBgm";
import { LESSERA_SONGS } from "./lesseraBgm";
import { KINGNU_SONGS } from "./kingnuBgm";
import { HIGEDAN_SONGS } from "./higedanBgm";
import { INMUKING_SONGS } from "./inmukingBgm";
import { KIIIKIII_SONGS } from "./kiiikiiiBgm";
import { versionedAudioUrl } from "./audioCacheVersion";
import {
  resolveAudioSource,
  startMegaFlacDownload,
  type MegaFlacDownload,
} from "./audioSource";
import type { MegaFlacEntry } from "./megaFlac";
import { saveMusicQueueSnapshot, clearMusicQueueSnapshot } from "./musicQueue";
import {
  getMusicPlaybackSettings,
  isMusicFxEnabled,
  shouldUseMegaFlac,
  subscribeMusicPlaybackSettings,
  MUSIC_EQ_BAND_FREQS,
} from "./musicPlaybackSettings";

export type IllitSongId = string;

export interface IllitSong {
  id: IllitSongId;
  /** 曲名 (設定画面・音楽ページの表示用)。 */
  title: string;
  /** 収録アルバム / シングル名。 */
  album: string;
  /** 発売年。 */
  year: number;
  /** 原曲のキー (表示用)。"C major (推定)" のように推定と明記する。 */
  key: string;
  /** 原曲のテンポ (BPM)。 */
  bpm: number;
  /** 原曲の長さ (秒)。不明な場合は省略。 */
  durationSec?: number;
  /** メロディ (square)。[MIDI, 拍] の平坦配列。MIDI 0 = 休符。 */
  melody: number[];
  /** ハモリ (square)。[MIDI, 拍] の平坦配列。 */
  harmony: number[];
  /** ベース (triangle)。[MIDI, 拍] の平坦配列。 */
  bass: number[];
  /** ドラム。[種別, 拍] の平坦配列。1 = キック、2 = ハット。 */
  drums: number[];
  /** 原曲音源ファイル (public 以下のパス)。ある曲はシンセではなく
   * HTMLAudioElement で原曲を再生する。例: "/illit-audio/magnetic.opus.b64"
   * (.b64 は base64 テキスト化した音源。公式動画の
   * public/official-videos/*.mp4.b64 と同じ方式)。無い曲はシンセ。 */
  audioFile?: string;
  /** 原曲音源が分割されている場合の分割数 (例: 2)。
   * プッシュ上限 (~5MB) を超える曲は .opus.b64 を 4 文字境界で分割し
   * `${audioFile}.part1` / `.part2` … に置く。省略時は 1 (分割なし)。
   * 音質は変わらない (base64 の連結は可逆)。 */
  audioParts?: number;
  /** ジャケット画像 (公式MVサムネイル、public 以下のパス)。
   * 例: "/illit-audio/magnetic.jpg"。無い曲は省略 (テキスト表示)。 */
  cover?: string;
  /** キューモードでこの曲を何ループしたら次へ進むか。
   * 省略時は ILLIT_LOOPS_PER_SONG。フル構成の曲 (Magnetic) は 1:
   * 曲全体を 1 回通して再生し、サビだけのループはしない。 */
  loopsPerSong?: number;
}

export const ILLIT_BGM_ENABLED_KEY = "xcord:illit-bgm:enabled";
export const ILLIT_BGM_SONG_KEY = "xcord:illit-bgm:song";
export const ILLIT_BGM_VOLUME_KEY = "xcord:illit-bgm:volume";
/** 設定変更時に settings 画面から dispatch するイベント名。 */
export const ILLIT_BGM_CHANGED_EVENT = "xcord:illit-bgm-changed";
/** プレイヤー状態の変更時に dispatch するイベント名 (音楽ページ用)。 */
export const ILLIT_PLAYER_EVENT = "xcord:illit-player";
/** キューモードで 1 曲を何ループしたら次へ進むか。 */
export const ILLIT_LOOPS_PER_SONG = 4;

/** 1 ループの拍数 = メロディの合計拍 (全チャンネルは同じ長さ)。
 * サビだけの曲は 32 拍、フル構成の Magnetic は 344 拍 (86 小節)。 */
export function illitSongLoopBeats(song: IllitSong): number {
  let total = 0;
  for (let i = 1; i < song.melody.length; i += 2) total += song.melody[i];
  return total;
}

/** キューモードでこの曲を何ループするか (曲ごとの指定が優先)。
 * 原曲音源の曲は 1 回通しで再生し、サビだけのループはしない
 * (loopsPerSong を付け忘れた原曲 35 曲が既定の 4 ループで
 * フル音源を 4 回繰り返していた不具合の修正。Magnetic だけ
 * loopsPerSong: 1 が付いていた)。シンセ曲は従来通り
 * loopsPerSong ?? 4 ループ (サビ部分の繰り返し)。 */
export function illitSongLoops(song: IllitSong): number {
  if (song.audioFile) return 1;
  return song.loopsPerSong ?? ILLIT_LOOPS_PER_SONG;
}

export type IllitRepeatMode = "off" | "all" | "one";

// シンセデータ (melody/harmony/bass/drums) と ev ヘルパー・ドラム定数は
// src/lib/illitSynth.ts へ移動済み (遅延読み込み)。ここにはメタデータのみ。

// ---- Magnetic (B♭ minor = D♭ major, 131 BPM) ----
// フル構成 (86 小節・344 拍・約 158 秒): イントロ 4 → Aメロ 8 → Bメロ 4 →
// ビルド 4 → サビ 8 → Aメロ(2番) 8 → サビ 8 → Bメロ 4 → サビ(3番) 12 →
// ブリッジ 8 → ブレス 1 → 間奏 1 → ラスサビ 8 → アウトロ 8。
// サビだけのループではない (loopsPerSong: 1 で曲全体を 1 回通して再生)。
// メロディは Roblox ピアノ譜 (YouTube "Magnetic - ILLIT | Roblox piano",
// https://www.youtube.com/watch?v=aB8-TcqQVsQ, 概要欄の譜面全 86 行) の
// 各行 (1 行 = 1 小節) の最高音を採用。1 行のイベントは均等割り
// (4 拍 / イベント数)、最後のイベントで 4 拍に調整。
// オクターブ: 前ラウンドは -36 (F7→F4) だったが、iTunes プレビュー
// (30 秒) のピッチ解析で Aメロ・Bメロの声は 5 オクターブ域
// (C5–Bb5、フックは F5) と判明し、1 オクターブ上げた (-24 相当)。
// これが「フレーズ少しある感じしかせん」の主因とみられる
// (輪郭は合っているが 1 オクターブ低いと別曲に聴こえる)。
// @piano.eric の楽譜 (Patreon 173121298、28 小節) で照合:
// サビ 1・2 小節目の Bb5 はエリック版では F5 のため F5 に置換
// (21・25 小節目)。2 小節目の A5 (81) はエリック版にも
// ナチュラル記号付きで存在するため (F7 コードの 3rd) そのまま残した。
// サビ後半 (25–28 小節目) は Roblox 譜面が 21–24 小節目の繰り返しで、
// エリック版は簡略化された F/Eb の繰り返しのため Roblox を採用
// (エリック版はピアノ編曲で、声部そのものではない)。
// 低音キー (単音の 3/4/5/6 等) はベース音のためメロディから除外
// (休符化)。イントロ (2026-11-18 第2弾で修正): Roblox 譜面の
// イントロはピアノ編曲のアルペジオで、[77,89] に折りたたむと原曲に
// 存在しない高音の連続になってしまう (「無駄な音」の主因)。
// イントロはエリック版のランで書き直した ([休符 1 拍][16 分 4 音]
// [休符 1 拍][16 分 4 音]、GbMaj7/F7/Bbm7/Ab7 の 7th コード)。
// イントロのドラムは全拍キック (ハットなし)、ベース・ハモリは
// 1 小節目休符・2 小節目からコードループ (プレビューで確認)。
// Aメロ 6・10 小節目の 2 拍目はプレビューでほぼ無音のため全
// チャンネル休符。ビルド 20 小節目はエリック版のアクセント付き
// 4 連コード (メロディ上声 Bb5/A5/Gb5/F5、ハモリ下声 C5/Bb4/Ab4/G4、
// ベースは根音 C3/Bb2/Ab2/G2)。19 小節目後半は 16 分ハットフィル。
// 49–52 小節目は第2ビルドではなくサビ (Roblox 行がサビ 2 の
// 37–40 小節目と同一のため、サビ 3 は 12 小節)。
// コード進行は全曲 GbMaj7 → F7 → Bbm7 → Abm7 の 4 コードループ
// (ベースはルート、ハモリはルート + 3rd)。ドラムはセクション別:
// Aメロ・Bメロ・ブリッジ・アウトロは DRUM_BAR、ビルド・サビ・
// ラスサビは 4つ打ち、イントロはキックのみ。
const MAGNETIC: IllitSong = {
  id: "magnetic",
  title: "Magnetic",
  album: "SUPER REAL ME",
  year: 2024,
  key: "B♭ minor",
  bpm: 131,
  durationSec: 161,
  loopsPerSong: 1,
  // 原曲音源 (YouTube Music のアルバムトラック SUPER REAL ME から
  // opus 141kbps で取得し、末尾の無音をトリム。MV 版は 2:49 まであり
  // 9 秒長いためアルバム版に置き換えた)。
  // この曲はシンセではなく原曲が鳴る。シンセのイベント列は残してあり、
  // 音源の読み込みに失敗したときのフォールバックとして使う。
  audioFile: "/illit-audio/magnetic.opus.b64",
  cover: "/illit-audio/magnetic.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Lucky Girl Syndrome (F major, 120 BPM) ----
// コード進行 (公開データより): B♭ → Gm → Am → Dm → B♭ → Gm → C → F。
// サビは 1 音の繰り返しが特徴のスタッカートのフック
// ("Lucky girl syndrome")。メロディ音域は C5–G5。
const LUCKY_GIRL_SYNDROME: IllitSong = {
  id: "lucky-girl-syndrome",
  title: "Lucky Girl Syndrome",
  album: "SUPER REAL ME",
  year: 2024,
  key: "B♭ Lydian",
  bpm: 121,
  durationSec: 140,
  audioFile: "/illit-audio/lucky-girl-syndrome.opus.b64",
  cover: "/illit-audio/lucky-girl-syndrome.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Cherish (My Love) (C# minor, 143 BPM) ----
// コード進行 (Chordify / mymusic5 より): C#m7 → F#m7 → B7 → Emaj7 →
// Amaj7 → D#7 → G#maj7 → C#m7。サビは "ch-ch-ch-ch-cherish my love" の
// 同音連打が特徴。メロディ音域は C#4–B4。
const CHERISH: IllitSong = {
  id: "cherish",
  title: "Cherish (My Love)",
  album: "I'LL LIKE YOU",
  year: 2024,
  key: "C# minor",
  bpm: 143,
  durationSec: 176,
  audioFile: "/illit-audio/cherish.opus.b64",
  cover: "/illit-audio/cherish.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Tick-Tack (D major, 130 BPM) ----
// コード進行 (ChordU より): D → Em → F#m → A → D → Em → F#m → E。
// サビは "Tick tack, ti-tack" の跳ねる掛け声が特徴。
const TICK_TACK: IllitSong = {
  id: "tick-tack",
  title: "Tick-Tack",
  album: "I'LL LIKE YOU",
  year: 2024,
  key: "D major",
  bpm: 130,
  durationSec: 130,
  audioFile: "/illit-audio/tick-tack.opus.b64",
  cover: "/illit-audio/tick-tack.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Midnight Fiction (E major, 130 BPM) ----
// メロディはピアノチュートリアル動画の書き起こしが根拠:
// 右手 "G D D D D E (×3), B A G F#, D E D E D C# B D E D E D,
// F# E F# F# F# G, end E"、左手 "E E C# C#, F# F# F# F# (×4), end E"
// (Instagram @vimi.rika のチュートリアル)。E major に当てはめて採譜。
const MIDNIGHT_FICTION: IllitSong = {
  id: "midnight-fiction",
  title: "Midnight Fiction",
  album: "SUPER REAL ME",
  year: 2024,
  key: "E major",
  bpm: 130,
  durationSec: 168,
  audioFile: "/illit-audio/midnight-fiction.opus.b64",
  cover: "/illit-audio/midnight-fiction.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- My World (C major, 128 BPM — キー・テンポは推定) ----
// デビュー EP のオープニング曲。明るい C major の書き起こし。
const MY_WORLD: IllitSong = {
  id: "my-world",
  title: "My World",
  album: "SUPER REAL ME",
  year: 2024,
  key: "C major (推定)",
  bpm: 128,
  durationSec: 107,
  audioFile: "/illit-audio/my-world.opus.b64",
  cover: "/illit-audio/my-world.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- IYKYK (If You Know You Know) (F major, 126 BPM — キー・テンポは推定) ----
const IYKYK: IllitSong = {
  id: "iykyk",
  title: "IYKYK (If You Know You Know)",
  album: "I'LL LIKE YOU",
  year: 2024,
  key: "F major (推定)",
  bpm: 126,
  durationSec: 144,
  audioFile: "/illit-audio/iykyk.opus.b64",
  cover: "/illit-audio/iykyk.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Pimple (G major, 124 BPM — キー・テンポは推定) ----
const PIMPLE: IllitSong = {
  id: "pimple",
  title: "Pimple",
  album: "I'LL LIKE YOU",
  year: 2024,
  key: "E major",
  bpm: 105,
  durationSec: 160,
  audioFile: "/illit-audio/pimple.opus.b64",
  cover: "/illit-audio/pimple.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- I'll Like You (D major, 120 BPM — キー・テンポは推定) ----
const ILL_LIKE_YOU: IllitSong = {
  id: "ill-like-you",
  title: "I'll Like You",
  album: "I'LL LIKE YOU",
  year: 2024,
  key: "D major (推定)",
  bpm: 120,
  durationSec: 127,
  audioFile: "/illit-audio/ill-like-you.opus.b64",
  cover: "/illit-audio/ill-like-you.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Little Monster (G minor, 128 BPM — tunebat) ----
// bomb のオープニング曲。自信に満ちた強いダウンビートのライン。
const LITTLE_MONSTER: IllitSong = {
  id: "little-monster",
  title: "Little Monster",
  album: "bomb",
  year: 2025,
  key: "B♭ major",
  bpm: 128,
  durationSec: 149,
  audioFile: "/illit-audio/little-monster.opus.b64",
  cover: "/illit-audio/little-monster.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Do the Dance (빌려온 고양이) (C# minor, 130 BPM — tunebat) ----
// bomb のタイトル曲。跳ねるユーロダンスのフック。
const DO_THE_DANCE: IllitSong = {
  id: "do-the-dance",
  title: "Do the Dance (빌려온 고양이)",
  album: "bomb",
  year: 2025,
  key: "E major",
  bpm: 130,
  durationSec: 189,
  audioFile: "/illit-audio/do-the-dance.opus.b64",
  cover: "/illit-audio/do-the-dance.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Jellyous (A♭ major, 162 BPM — tunebat) ----
// チップチューン風の速い曲。子どもっぽい嫉妬のラップも入る。
const JELLYOUS: IllitSong = {
  id: "jellyous",
  title: "Jellyous",
  album: "bomb",
  year: 2025,
  key: "A♭ major",
  bpm: 162,
  durationSec: 163,
  audioFile: "/illit-audio/jellyous.opus.b64",
  cover: "/illit-audio/jellyous.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Oops! (C major, 120 BPM — キー・テンポは推定) ----
// 口笛のポストコーラスとファンキーなベースが特徴。
const OOPS: IllitSong = {
  id: "oops",
  title: "Oops!",
  album: "bomb",
  year: 2025,
  key: "C major (推定)",
  bpm: 120,
  durationSec: 162,
  audioFile: "/illit-audio/oops.opus.b64",
  cover: "/illit-audio/oops.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Bamsopoong (밤소풍) (A major, 176 BPM — tunebat) ----
// ローファイな夜のピクニックの曲。176 BPM 表記だがハーフタイムの感覚。
const BAMSOPOONG: IllitSong = {
  id: "bamsopoong",
  title: "Bamsopoong (밤소풍)",
  album: "bomb",
  year: 2025,
  key: "A major",
  bpm: 176,
  durationSec: 139,
  audioFile: "/illit-audio/bamsopoong.opus.b64",
  cover: "/illit-audio/bamsopoong.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Not Cute Anymore (C# major, 99 BPM — tunebat) ----
// 1st シングルアルバムのタイトル曲。生意気でキャッチーなミドルテンポ。
const NOT_CUTE_ANYMORE: IllitSong = {
  id: "not-cute-anymore",
  title: "Not Cute Anymore",
  album: "NOT CUTE ANYMORE",
  year: 2025,
  key: "C# major",
  bpm: 99,
  durationSec: 132,
  audioFile: "/illit-audio/not-cute-anymore.opus.b64",
  cover: "/illit-audio/not-cute-anymore.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Not Me (C# major, 160 BPM — tunebat) ----
const NOT_ME: IllitSong = {
  id: "not-me",
  title: "Not Me",
  album: "NOT CUTE ANYMORE",
  year: 2025,
  key: "C# Phrygian Dominant",
  bpm: 160,
  durationSec: 154,
  audioFile: "/illit-audio/not-me.opus.b64",
  cover: "/illit-audio/not-me.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- GRWM (Get Ready With Me) (A major, 122 BPM — キー・テンポは推定) ----
const GRWM: IllitSong = {
  id: "grwm",
  title: "GRWM (Get Ready With Me)",
  album: "MAMIHLAPINATAPAI",
  year: 2026,
  key: "E major",
  bpm: 162,
  durationSec: 169,
  audioFile: "/illit-audio/grwm.opus.b64",
  cover: "/illit-audio/grwm.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- It's Me (B♭ major, 146 BPM — 推定キー、テンポは music.mdworks) ----
// 4th ミニアルバムのタイトル曲。
const ITS_ME: IllitSong = {
  id: "its-me",
  title: "It's Me",
  album: "MAMIHLAPINATAPAI",
  year: 2026,
  key: "B♭ minor",
  bpm: 147,
  durationSec: 138,
  audioFile: "/illit-audio/its-me.opus.b64",
  cover: "/illit-audio/its-me.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Paw, Paw! (C# major, 140 BPM — tunebat) ----
const PAW_PAW: IllitSong = {
  id: "paw-paw",
  title: "Paw, Paw!",
  album: "MAMIHLAPINATAPAI",
  year: 2026,
  key: "B♭ minor",
  bpm: 143,
  durationSec: 150,
  audioFile: "/illit-audio/paw-paw.opus.b64",
  cover: "/illit-audio/paw-paw.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Mamihlapinatapai (E major, 124 BPM — キー・テンポは推定) ----
const MAMIHLAPINATAPAI: IllitSong = {
  id: "mamihlapinatapai",
  title: "Mamihlapinatapai",
  album: "MAMIHLAPINATAPAI",
  year: 2026,
  key: "D major",
  bpm: 123,
  durationSec: 181,
  audioFile: "/illit-audio/mamihlapinatapai.opus.b64",
  cover: "/illit-audio/mamihlapinatapai.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Love, Older You (C# major, 128 BPM — tunebat) ----
const LOVE_OLDER_YOU: IllitSong = {
  id: "love-older-you",
  title: "Love, Older You",
  album: "MAMIHLAPINATAPAI",
  year: 2026,
  key: "C# major",
  bpm: 128,
  durationSec: 158,
  audioFile: "/illit-audio/love-older-you.opus.b64",
  cover: "/illit-audio/love-older-you.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Super in Love (G major, 120 BPM — キー・テンポは推定) ----
const SUPER_IN_LOVE: IllitSong = {
  id: "super-in-love",
  title: "Super in Love",
  album: "BREAK EVEN",
  year: 2026,
  key: "B♭ major",
  bpm: 120,
  durationSec: 179,
  audioFile: "/illit-audio/super-in-love.opus.b64",
  cover: "/illit-audio/super-in-love.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- More (C major, 139 BPM — キーは推定、テンポは Hooktheory) ----
const MORE: IllitSong = {
  id: "more",
  title: "More",
  album: "BREAK EVEN",
  year: 2026,
  key: "E minor",
  bpm: 139,
  durationSec: 173,
  audioFile: "/illit-audio/more.opus.b64",
  cover: "/illit-audio/more.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- You're Under Arrest (체포하겠어) (C minor, 146 BPM — music.mdworks 推定) ----
// 5th ミニアルバムのタイトル曲。エレクトロポップ。
const YOURE_UNDER_ARREST: IllitSong = {
  id: "youre-under-arrest",
  title: "You're Under Arrest (체포하겠어)",
  album: "BREAK EVEN",
  year: 2026,
  key: "C minor",
  bpm: 146,
  durationSec: 182,
  audioFile: "/illit-audio/youre-under-arrest.opus.b64",
  cover: "/illit-audio/youre-under-arrest.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Pop (D major, 128 BPM — キー・テンポは推定) ----
const POP: IllitSong = {
  id: "pop",
  title: "Pop",
  album: "BREAK EVEN",
  year: 2026,
  key: "B minor",
  bpm: 127,
  durationSec: 143,
  audioFile: "/illit-audio/pop.opus.b64",
  cover: "/illit-audio/pop.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Almond Chocolate (B♭ major, 109 BPM — tunebat) ----
// 映画「顔だけじゃ好きになりません」主題歌。甘くて中毒性のある曲。
const ALMOND_CHOCOLATE: IllitSong = {
  id: "almond-chocolate",
  title: "Almond Chocolate",
  album: "Almond Chocolate (シングル)",
  year: 2025,
  key: "B♭ major",
  bpm: 109,
  durationSec: 202,
  audioFile: "/illit-audio/almond-chocolate.opus.b64",
  cover: "/illit-audio/almond-chocolate.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Topping (F major, 122 BPM — キー・テンポは推定) ----
// 日本 1st シングル「Toki Yo Tomare」収録曲。
const TOPPING: IllitSong = {
  id: "topping",
  title: "Topping",
  album: "Toki Yo Tomare",
  year: 2025,
  key: "E♭ major",
  bpm: 119,
  durationSec: 166,
  audioFile: "/illit-audio/topping.opus.b64",
  cover: "/illit-audio/topping.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Toki Yo Tomare (時よ止まれ) (F major, 120 BPM — tunebat) ----
// 日本デビューシングルのタイトル曲。
const TOKI_YO_TOMARE: IllitSong = {
  id: "toki-yo-tomare",
  title: "Toki Yo Tomare (時よ止まれ)",
  album: "Toki Yo Tomare",
  year: 2025,
  key: "F major",
  bpm: 120,
  durationSec: 187,
  audioFile: "/illit-audio/toki-yo-tomare.opus.b64",
  cover: "/illit-audio/toki-yo-tomare.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Sunday Morning (E major, 157 BPM — edjing) ----
// 日本 2nd デジタルシングル。アニメ「姫様“拷問”の時間です」OST。
// 157 BPM 表記だがハーフタイム (78.5 BPM) の感覚。
const SUNDAY_MORNING: IllitSong = {
  id: "sunday-morning",
  title: "Sunday Morning",
  album: "Sunday Morning (シングル)",
  year: 2026,
  key: "E major",
  bpm: 157,
  durationSec: 172,
  audioFile: "/illit-audio/sunday-morning.opus.b64",
  cover: "/illit-audio/sunday-morning.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Bubee (C major, 126 BPM — キー・テンポは推定) ----
const BUBEE: IllitSong = {
  id: "bubee",
  title: "Bubee",
  album: "Bubee (シングル)",
  year: 2026,
  key: "C major (推定)",
  bpm: 126,
  durationSec: 181,
  audioFile: "/illit-audio/bubee.opus.b64",
  cover: "/illit-audio/bubee.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- I Got Your Back (G major, 118 BPM — キー・テンポは推定) ----
// 日本 2nd シングル。Hana の Jisoo・Momoka とのコラボ。
const I_GOT_YOUR_BACK: IllitSong = {
  id: "i-got-your-back",
  title: "I Got Your Back",
  album: "I Got Your Back",
  year: 2026,
  key: "G major (推定)",
  bpm: 118,
  durationSec: 143,
  audioFile: "/illit-audio/i-got-your-back.opus.b64",
  cover: "/illit-audio/i-got-your-back.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Baby It's Both (D major, 130 BPM — Tick-Tack の英語版) ----
// Tick-Tack の英語バージョン (feat. Ava Max)。同じ音楽で英語詞。
const BABY_ITS_BOTH: IllitSong = {
  id: "baby-its-both",
  title: "Baby It's Both (Tick-Tack English Ver.)",
  album: "Baby It's Both (シングル)",
  year: 2024,
  key: "D major",
  bpm: 130,
  durationSec: 193,
  audioFile: "/illit-audio/baby-its-both.opus.b64",
  cover: "/illit-audio/baby-its-both.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- All for You (F major, 116 BPM — キー・テンポは推定) ----
// プロモーションシングル「ALL FOR YOU, 2027」。
const ALL_FOR_YOU: IllitSong = {
  id: "all-for-you",
  title: "All for You",
  album: "ALL FOR YOU, 2027 (シングル)",
  year: 2025,
  key: "F major (推定)",
  bpm: 116,
  durationSec: 170,
  audioFile: "/illit-audio/all-for-you.opus.b64",
  cover: "/illit-audio/all-for-you.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- The Look In Your Eyes (C major, 112 BPM — キー・テンポは推定) ----
// OST (2025)。バラード調。
const THE_LOOK_IN_YOUR_EYES: IllitSong = {
  id: "the-look-in-your-eyes",
  title: "The Look In Your Eyes",
  album: "The Look In Your Eyes (OST)",
  year: 2025,
  key: "C major (推定)",
  bpm: 112,
  durationSec: 228,
  audioFile: "/illit-audio/the-look-in-your-eyes.opus.b64",
  cover: "/illit-audio/the-look-in-your-eyes.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Secret Quest (秘密찾기) (D major, 132 BPM — キー・テンポは推定) ----
// ポケットモンスター OST。冒険感のある曲。
const SECRET_QUEST: IllitSong = {
  id: "secret-quest",
  title: "Secret Quest (秘密찾기)",
  album: "Pokémon Horizons OST",
  year: 2025,
  key: "D major (推定)",
  bpm: 132,
  durationSec: 211,
  audioFile: "/illit-audio/secret-quest.opus.b64",
  cover: "/illit-audio/secret-quest.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Iconic by Mistake (A minor, 128 BPM — キー・テンポは推定) ----
// LE SSERAFIM・KATSEYE とのコラボ曲 (英語)。
const ICONIC_BY_MISTAKE: IllitSong = {
  id: "iconic-by-mistake",
  title: "Iconic by Mistake",
  album: "Iconic by Mistake (シングル)",
  year: 2026,
  key: "A minor (推定)",
  bpm: 128,
  durationSec: 177,
  audioFile: "/illit-audio/iconic-by-mistake.opus.b64",
  cover: "/illit-audio/iconic-by-mistake.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Swingin' Magic (C major, 124 BPM — キー・テンポは推定) ----
const SWINGIN_MAGIC: IllitSong = {
  id: "swingin-magic",
  title: "Swingin' Magic",
  album: "Swingin' Magic (シングル)",
  year: 2026,
  key: "C major (推定)",
  bpm: 124,
  durationSec: 178,
  audioFile: "/illit-audio/swingin-magic.opus.b64",
  cover: "/illit-audio/swingin-magic.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- See U Tonight (F major, 120 BPM — キー・テンポは推定) ----
// YUNAH・MINJU がフィーチャーされたコラボ曲。
const SEE_U_TONIGHT: IllitSong = {
  id: "see-u-tonight",
  title: "See U Tonight (feat. YUNAH & MINJU)",
  album: "See U Tonight (シングル)",
  year: 2025,
  key: "F major (推定)",
  bpm: 120,
  durationSec: 130,
  audioFile: "/illit-audio/see-u-tonight.opus.b64",
  cover: "/illit-audio/see-u-tonight.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- My World (Sped Up) (A major (推定), 144 BPM — フェーズ1測定値。確信度: BPM 中 / キー 低) ----
// SUPER REAL ME (Sped Up) 収録のSped Up版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const MY_WORLD_SPED_UP: IllitSong = {
  id: "my-world-sped-up",
  title: "My World (Sped Up)",
  album: "SUPER REAL ME (Sped Up)",
  year: 2024,
  key: "A major (推定)",
  bpm: 144,
  durationSec: 81,
  audioFile: "/illit-audio/my-world-sped-up.opus.b64",
  cover: "/illit-audio/my-world-sped-up.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Magnetic (Sped Up) (E major (推定), 168 BPM — フェーズ1測定値。確信度: BPM 高 / キー 低) ----
// SUPER REAL ME (Sped Up) 収録のSped Up版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const MAGNETIC_SPED_UP: IllitSong = {
  id: "magnetic-sped-up",
  title: "Magnetic (Sped Up)",
  album: "SUPER REAL ME (Sped Up)",
  year: 2024,
  key: "E major (推定)",
  bpm: 168,
  durationSec: 124,
  audioFile: "/illit-audio/magnetic-sped-up.opus.b64",
  cover: "/illit-audio/magnetic-sped-up.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Midnight Fiction (Sped Up) (B minor (推定), 167 BPM — フェーズ1測定値。確信度: BPM 高 / キー 低) ----
// SUPER REAL ME (Sped Up) 収録のSped Up版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const MIDNIGHT_FICTION_SPED_UP: IllitSong = {
  id: "midnight-fiction-sped-up",
  title: "Midnight Fiction (Sped Up)",
  album: "SUPER REAL ME (Sped Up)",
  year: 2024,
  key: "B minor (推定)",
  bpm: 167,
  durationSec: 131,
  audioFile: "/illit-audio/midnight-fiction-sped-up.opus.b64",
  cover: "/illit-audio/midnight-fiction-sped-up.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Lucky Girl Syndrome (Sped Up) (F minor (推定), 160 BPM — フェーズ1測定値。確信度: BPM 高 / キー 低) ----
// SUPER REAL ME (Sped Up) 収録のSped Up版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const LUCKY_GIRL_SYNDROME_SPED_UP: IllitSong = {
  id: "lucky-girl-syndrome-sped-up",
  title: "Lucky Girl Syndrome (Sped Up)",
  album: "SUPER REAL ME (Sped Up)",
  year: 2024,
  key: "F minor (推定)",
  bpm: 160,
  durationSec: 105,
  audioFile: "/illit-audio/lucky-girl-syndrome-sped-up.opus.b64",
  cover: "/illit-audio/lucky-girl-syndrome-sped-up.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Magnetic (R&B Remix) (F minor (推定), 121 BPM — フェーズ1測定値。確信度: BPM 高 / キー 中) ----
// Magnetic (Remixes) 収録のRemix版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const MAGNETIC_RB_REMIX: IllitSong = {
  id: "magnetic-rb-remix",
  title: "Magnetic (R&B Remix)",
  album: "Magnetic (Remixes)",
  year: 2024,
  key: "F minor (推定)",
  bpm: 121,
  durationSec: 172,
  audioFile: "/illit-audio/magnetic-rb-remix.opus.b64",
  cover: "/illit-audio/magnetic-rb-remix.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Magnetic (Starlight Remix) (F minor (推定), 131 BPM — フェーズ1測定値。確信度: BPM 高 / キー 中) ----
// Magnetic (Remixes) 収録のRemix版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const MAGNETIC_STARLIGHT_REMIX: IllitSong = {
  id: "magnetic-starlight-remix",
  title: "Magnetic (Starlight Remix)",
  album: "Magnetic (Remixes)",
  year: 2024,
  key: "F minor (推定)",
  bpm: 131,
  durationSec: 169,
  audioFile: "/illit-audio/magnetic-starlight-remix.opus.b64",
  cover: "/illit-audio/magnetic-starlight-remix.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Magnetic (City Night Remix) (F minor (推定), 121 BPM — フェーズ1測定値。確信度: BPM 高 / キー 中) ----
// Magnetic (Remixes) 収録のRemix版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const MAGNETIC_CITY_NIGHT_REMIX: IllitSong = {
  id: "magnetic-city-night-remix",
  title: "Magnetic (City Night Remix)",
  album: "Magnetic (Remixes)",
  year: 2024,
  key: "F minor (推定)",
  bpm: 121,
  durationSec: 175,
  audioFile: "/illit-audio/magnetic-city-night-remix.opus.b64",
  cover: "/illit-audio/magnetic-city-night-remix.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Cherish (My Love) (Deep Dive Remix) (C# minor, 152 BPM — フェーズ1測定値。確信度: BPM 中 / キー 高) ----
// Cherish (My Love) (Remixes) 収録のRemix版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const CHERISH_DEEP_DIVE_REMIX: IllitSong = {
  id: "cherish-deep-dive-remix",
  title: "Cherish (My Love) (Deep Dive Remix)",
  album: "Cherish (My Love) (Remixes)",
  year: 2024,
  key: "C# minor",
  bpm: 152,
  durationSec: 148,
  audioFile: "/illit-audio/cherish-deep-dive-remix.opus.b64",
  cover: "/illit-audio/cherish-deep-dive-remix.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Cherish (My Love) (Moonlight Remix) (C# minor, 135 BPM — フェーズ1測定値。確信度: BPM 高 / キー 高) ----
// Cherish (My Love) (Remixes) 収録のRemix版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const CHERISH_MOONLIGHT_REMIX: IllitSong = {
  id: "cherish-moonlight-remix",
  title: "Cherish (My Love) (Moonlight Remix)",
  album: "Cherish (My Love) (Remixes)",
  year: 2024,
  key: "C# minor",
  bpm: 135,
  durationSec: 204,
  audioFile: "/illit-audio/cherish-moonlight-remix.opus.b64",
  cover: "/illit-audio/cherish-moonlight-remix.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Cherish (My Love) (Fever Remix) (C# minor, 153 BPM — フェーズ1測定値。確信度: BPM 高 / キー 高) ----
// Cherish (My Love) (Remixes) 収録のRemix版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const CHERISH_FEVER_REMIX: IllitSong = {
  id: "cherish-fever-remix",
  title: "Cherish (My Love) (Fever Remix)",
  album: "Cherish (My Love) (Remixes)",
  year: 2024,
  key: "C# minor",
  bpm: 153,
  durationSec: 166,
  audioFile: "/illit-audio/cherish-fever-remix.opus.b64",
  cover: "/illit-audio/cherish-fever-remix.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Cherish (My Love) (Sped Up) (C# minor (推定), 186 BPM — フェーズ1測定値。確信度: BPM 高 / キー 低) ----
// Cherish (My Love) (Remixes) 収録のSped Up版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const CHERISH_SPED_UP: IllitSong = {
  id: "cherish-sped-up",
  title: "Cherish (My Love) (Sped Up)",
  album: "Cherish (My Love) (Remixes)",
  year: 2024,
  key: "C# minor (推定)",
  bpm: 186,
  durationSec: 136,
  audioFile: "/illit-audio/cherish-sped-up.opus.b64",
  cover: "/illit-audio/cherish-sped-up.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Cherish (My Love) (Slowed + Reverb) (C# minor, 114 BPM — フェーズ1測定値。確信度: BPM 中 / キー 高) ----
// Cherish (My Love) (Remixes) 収録のSlowed + Reverb版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const CHERISH_SLOWED_REVERB: IllitSong = {
  id: "cherish-slowed-reverb",
  title: "Cherish (My Love) (Slowed + Reverb)",
  album: "Cherish (My Love) (Remixes)",
  year: 2024,
  key: "C# minor",
  bpm: 114,
  durationSec: 221,
  audioParts: 2,
  audioFile: "/illit-audio/cherish-slowed-reverb.opus.b64",
  cover: "/illit-audio/cherish-slowed-reverb.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Cherish (My Love) (Inst.) (C# minor, 143 BPM — フェーズ1測定値。確信度: BPM 高 / キー 高) ----
// Cherish (My Love) (Remixes) 収録のInstrumental版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const CHERISH_INST: IllitSong = {
  id: "cherish-inst",
  title: "Cherish (My Love) (Inst.)",
  album: "Cherish (My Love) (Remixes)",
  year: 2024,
  key: "C# minor",
  bpm: 143,
  durationSec: 177,
  audioFile: "/illit-audio/cherish-inst.opus.b64",
  cover: "/illit-audio/cherish-inst.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Almond Chocolate (Korean ver.) (B♭ major, 109 BPM — フェーズ1測定値。確信度: BPM 高 / キー 高) ----
// Almond Chocolate (Korean ver.) 収録のKorean ver.版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const ALMOND_CHOCOLATE_KOREAN_VER: IllitSong = {
  id: "almond-chocolate-korean-ver",
  title: "Almond Chocolate (Korean ver.)",
  album: "Almond Chocolate (Korean ver.)",
  year: 2025,
  key: "B♭ major",
  bpm: 109,
  durationSec: 202,
  audioFile: "/illit-audio/almond-chocolate-korean-ver.opus.b64",
  cover: "/illit-audio/almond-chocolate-korean-ver.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Do the Dance (Snail's House Remix) (E major, 133 BPM — フェーズ1測定値。確信度: BPM 中 / キー 高) ----
// Billyeoon Goyangi (Do the Dance) (Remixes) 収録のRemix版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const DO_THE_DANCE_SNAILS_HOUSE_REMIX: IllitSong = {
  id: "do-the-dance-snails-house-remix",
  title: "Do the Dance (Snail's House Remix)",
  album: "Billyeoon Goyangi (Do the Dance) (Remixes)",
  year: 2025,
  key: "E major",
  bpm: 133,
  durationSec: 195,
  audioFile: "/illit-audio/do-the-dance-snails-house-remix.opus.b64",
  cover: "/illit-audio/do-the-dance-snails-house-remix.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Do the Dance (Sunlight Remix) (E major, 130 BPM — フェーズ1測定値。確信度: BPM 高 / キー 高) ----
// Billyeoon Goyangi (Do the Dance) (Remixes) 収録のRemix版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const DO_THE_DANCE_SUNLIGHT_REMIX: IllitSong = {
  id: "do-the-dance-sunlight-remix",
  title: "Do the Dance (Sunlight Remix)",
  album: "Billyeoon Goyangi (Do the Dance) (Remixes)",
  year: 2025,
  key: "E major",
  bpm: 130,
  durationSec: 195,
  audioFile: "/illit-audio/do-the-dance-sunlight-remix.opus.b64",
  cover: "/illit-audio/do-the-dance-sunlight-remix.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Do the Dance (Fig Tape Remix) (E major, 64 BPM — フェーズ1測定値。確信度: BPM 中 / キー 高) ----
// Billyeoon Goyangi (Do the Dance) (Remixes) 収録のRemix版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const DO_THE_DANCE_FIG_TAPE_REMIX: IllitSong = {
  id: "do-the-dance-fig-tape-remix",
  title: "Do the Dance (Fig Tape Remix)",
  album: "Billyeoon Goyangi (Do the Dance) (Remixes)",
  year: 2025,
  key: "E major",
  bpm: 64,
  durationSec: 174,
  audioFile: "/illit-audio/do-the-dance-fig-tape-remix.opus.b64",
  cover: "/illit-audio/do-the-dance-fig-tape-remix.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Do the Dance (Breakbot & Irfane Remix) (E major, 130 BPM — フェーズ1測定値。確信度: BPM 高 / キー 高) ----
// Billyeoon Goyangi (Do the Dance) (Remixes) 収録のRemix版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const DO_THE_DANCE_BREAKBOT_IRFANE_REMIX: IllitSong = {
  id: "do-the-dance-breakbot-irfane-remix",
  title: "Do the Dance (Breakbot & Irfane Remix)",
  album: "Billyeoon Goyangi (Do the Dance) (Remixes)",
  year: 2025,
  key: "E major",
  bpm: 130,
  durationSec: 184,
  audioFile: "/illit-audio/do-the-dance-breakbot-irfane-remix.opus.b64",
  cover: "/illit-audio/do-the-dance-breakbot-irfane-remix.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Do the Dance (Slowed + Reverb) (E major, 104 BPM — フェーズ1測定値。確信度: BPM 高 / キー 高) ----
// Billyeoon Goyangi (Do the Dance) (Remixes) 収録のSlowed + Reverb版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const DO_THE_DANCE_SLOWED_REVERB: IllitSong = {
  id: "do-the-dance-slowed-reverb",
  title: "Do the Dance (Slowed + Reverb)",
  album: "Billyeoon Goyangi (Do the Dance) (Remixes)",
  year: 2025,
  key: "E major",
  bpm: 104,
  durationSec: 236,
  audioParts: 2,
  audioFile: "/illit-audio/do-the-dance-slowed-reverb.opus.b64",
  cover: "/illit-audio/do-the-dance-slowed-reverb.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Do the Dance (Inst.) (E major, 130 BPM — フェーズ1測定値。確信度: BPM 高 / キー 高) ----
// Billyeoon Goyangi (Do the Dance) (Remixes) 収録のInstrumental版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const DO_THE_DANCE_INST: IllitSong = {
  id: "do-the-dance-inst",
  title: "Do the Dance (Inst.)",
  album: "Billyeoon Goyangi (Do the Dance) (Remixes)",
  year: 2025,
  key: "E major",
  bpm: 130,
  durationSec: 189,
  audioFile: "/illit-audio/do-the-dance-inst.opus.b64",
  cover: "/illit-audio/do-the-dance-inst.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- jellyous (feat. Sophie Powers) (G minor (推定), 162 BPM — フェーズ1測定値。確信度: BPM 高 / キー 中) ----
// jellyous 収録のCollab ver.版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const JELLYOUS_FEAT_SOPHIE_POWERS: IllitSong = {
  id: "jellyous-feat-sophie-powers",
  title: "jellyous (feat. Sophie Powers)",
  album: "jellyous",
  year: 2025,
  key: "G minor (推定)",
  bpm: 162,
  durationSec: 163,
  audioFile: "/illit-audio/jellyous-feat-sophie-powers.opus.b64",
  cover: "/illit-audio/jellyous-feat-sophie-powers.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Do the Dance (Japanese ver.) (E major, 130 BPM — フェーズ1測定値。確信度: BPM 高 / キー 高) ----
// Toki Yo Tomare 収録のJapanese ver.版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const DO_THE_DANCE_JAPANESE_VER: IllitSong = {
  id: "do-the-dance-japanese-ver",
  title: "Do the Dance (Japanese ver.)",
  album: "Toki Yo Tomare",
  year: 2025,
  key: "E major",
  bpm: 130,
  durationSec: 189,
  audioFile: "/illit-audio/do-the-dance-japanese-ver.opus.b64",
  cover: "/illit-audio/do-the-dance-japanese-ver.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Secret Quest (Inst.) (E♭ major, 142 BPM — フェーズ1測定値。確信度: BPM 高 / キー 高) ----
// Pokémon | Secret Quest 収録のInstrumental版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const SECRET_QUEST_INST: IllitSong = {
  id: "secret-quest-inst",
  title: "Secret Quest (Inst.)",
  album: "Pokémon | Secret Quest",
  year: 2025,
  key: "E♭ major",
  bpm: 142,
  durationSec: 211,
  audioFile: "/illit-audio/secret-quest-inst.opus.b64",
  cover: "/illit-audio/secret-quest-inst.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- All for You (Inst.) (B♭ major, 105 BPM — フェーズ1測定値。確信度: BPM 高 / キー 高) ----
// ALL FOR YOU, 2027 収録のInstrumental版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const ALL_FOR_YOU_INST: IllitSong = {
  id: "all-for-you-inst",
  title: "All for You (Inst.)",
  album: "ALL FOR YOU, 2027",
  year: 2025,
  key: "B♭ major",
  bpm: 105,
  durationSec: 170,
  audioFile: "/illit-audio/all-for-you-inst.opus.b64",
  cover: "/illit-audio/all-for-you-inst.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- NOT CUTE ANYMORE (Holiday Party ver.) (A♭ major (推定), 126 BPM — フェーズ1測定値。確信度: BPM 中 / キー 中) ----
// NOT CUTE ANYMORE (Holiday Remixes) 収録のHoliday ver.版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const NOT_CUTE_ANYMORE_HOLIDAY_PARTY_VER: IllitSong = {
  id: "not-cute-anymore-holiday-party-ver",
  title: "NOT CUTE ANYMORE (Holiday Party ver.)",
  album: "NOT CUTE ANYMORE (Holiday Remixes)",
  year: 2025,
  key: "A♭ major (推定)",
  bpm: 126,
  durationSec: 159,
  audioFile: "/illit-audio/not-cute-anymore-holiday-party-ver.opus.b64",
  cover: "/illit-audio/not-cute-anymore-holiday-party-ver.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- NOT CUTE ANYMORE (Holiday Night ver.) (A♭ major (推定), 96 BPM — フェーズ1測定値。確信度: BPM 高 / キー 中) ----
// NOT CUTE ANYMORE (Holiday Remixes) 収録のHoliday ver.版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const NOT_CUTE_ANYMORE_HOLIDAY_NIGHT_VER: IllitSong = {
  id: "not-cute-anymore-holiday-night-ver",
  title: "NOT CUTE ANYMORE (Holiday Night ver.)",
  album: "NOT CUTE ANYMORE (Holiday Remixes)",
  year: 2025,
  key: "A♭ major (推定)",
  bpm: 96,
  durationSec: 136,
  audioFile: "/illit-audio/not-cute-anymore-holiday-night-ver.opus.b64",
  cover: "/illit-audio/not-cute-anymore-holiday-night-ver.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- NOT CUTE ANYMORE (Sped Up ver.) (A minor (推定), 128 BPM — フェーズ1測定値。確信度: BPM 高 / キー 低) ----
// NOT CUTE ANYMORE (Holiday Remixes) 収録のSped Up版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const NOT_CUTE_ANYMORE_SPED_UP_VER: IllitSong = {
  id: "not-cute-anymore-sped-up-ver",
  title: "NOT CUTE ANYMORE (Sped Up ver.)",
  album: "NOT CUTE ANYMORE (Holiday Remixes)",
  year: 2025,
  key: "A minor (推定)",
  bpm: 128,
  durationSec: 102,
  audioFile: "/illit-audio/not-cute-anymore-sped-up-ver.opus.b64",
  cover: "/illit-audio/not-cute-anymore-sped-up-ver.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- NOT CUTE ANYMORE (Holiday Party Sped Up ver.) (E major (推定), 164 BPM — フェーズ1測定値。確信度: BPM 中 / キー 中) ----
// NOT CUTE ANYMORE (Holiday Remixes) 収録のHoliday Sped Up版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const NOT_CUTE_ANYMORE_HOLIDAY_PARTY_SPED_UP_VER: IllitSong = {
  id: "not-cute-anymore-holiday-party-sped-up-ver",
  title: "NOT CUTE ANYMORE (Holiday Party Sped Up ver.)",
  album: "NOT CUTE ANYMORE (Holiday Remixes)",
  year: 2025,
  key: "E major (推定)",
  bpm: 164,
  durationSec: 112,
  audioFile: "/illit-audio/not-cute-anymore-holiday-party-sped-up-ver.opus.b64",
  cover: "/illit-audio/not-cute-anymore-holiday-party-sped-up-ver.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- NOT CUTE ANYMORE (Holiday Night Sped Up ver.) (A♭ major (推定), 144 BPM — フェーズ1測定値。確信度: BPM 高 / キー 低) ----
// NOT CUTE ANYMORE (Holiday Remixes) 収録のHoliday Sped Up版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const NOT_CUTE_ANYMORE_HOLIDAY_NIGHT_SPED_UP_VER: IllitSong = {
  id: "not-cute-anymore-holiday-night-sped-up-ver",
  title: "NOT CUTE ANYMORE (Holiday Night Sped Up ver.)",
  album: "NOT CUTE ANYMORE (Holiday Remixes)",
  year: 2025,
  key: "A♭ major (推定)",
  bpm: 144,
  durationSec: 91,
  audioFile: "/illit-audio/not-cute-anymore-holiday-night-sped-up-ver.opus.b64",
  cover: "/illit-audio/not-cute-anymore-holiday-night-sped-up-ver.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- NOT CUTE ANYMORE (Inst.) (C# major, 99 BPM — フェーズ1測定値。確信度: BPM 高 / キー 高) ----
// NOT CUTE ANYMORE (Holiday Remixes) 収録のInstrumental版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const NOT_CUTE_ANYMORE_INST: IllitSong = {
  id: "not-cute-anymore-inst",
  title: "NOT CUTE ANYMORE (Inst.)",
  album: "NOT CUTE ANYMORE (Holiday Remixes)",
  year: 2025,
  key: "C# major",
  bpm: 99,
  durationSec: 132,
  audioFile: "/illit-audio/not-cute-anymore-inst.opus.b64",
  cover: "/illit-audio/not-cute-anymore-inst.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Bubee (Korean ver.) (D major, 181 BPM — フェーズ1測定値。確信度: BPM 中 / キー 高) ----
// Bubee (Korean ver.) 収録のKorean ver.版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const BUBEE_KOREAN_VER: IllitSong = {
  id: "bubee-korean-ver",
  title: "Bubee (Korean ver.)",
  album: "Bubee (Korean ver.)",
  year: 2026,
  key: "D major",
  bpm: 181,
  durationSec: 182,
  audioFile: "/illit-audio/bubee-korean-ver.opus.b64",
  cover: "/illit-audio/bubee-korean-ver.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- I Got Your Back (Korean ver.) (C major, 172 BPM — フェーズ1測定値。確信度: BPM 高 / キー 高) ----
// I Got Your Back (Korean ver.) 収録のKorean ver.版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const I_GOT_YOUR_BACK_KOREAN_VER: IllitSong = {
  id: "i-got-your-back-korean-ver",
  title: "I Got Your Back (Korean ver.)",
  album: "I Got Your Back (Korean ver.)",
  year: 2026,
  key: "C major",
  bpm: 172,
  durationSec: 143,
  audioFile: "/illit-audio/i-got-your-back-korean-ver.opus.b64",
  cover: "/illit-audio/i-got-your-back-korean-ver.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Swingin' Magic (Korean ver.) (C major, 125 BPM — フェーズ1測定値。確信度: BPM 高 / キー 中) ----
// Swingin' Magic 収録のKorean ver.版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const SWINGIN_MAGIC_KOREAN_VER: IllitSong = {
  id: "swingin-magic-korean-ver",
  title: "Swingin' Magic (Korean ver.)",
  album: "Swingin' Magic",
  year: 2026,
  key: "C major",
  bpm: 125,
  durationSec: 178,
  audioFile: "/illit-audio/swingin-magic-korean-ver.opus.b64",
  cover: "/illit-audio/swingin-magic-korean-ver.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- You're Under Arrest (Kids Remix) (C minor, 133 BPM — フェーズ1測定値。確信度: BPM 高 / キー 高) ----
// You're Under Arrest (Remixes) 収録のRemix版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const YOURE_UNDER_ARREST_KIDS_REMIX: IllitSong = {
  id: "youre-under-arrest-kids-remix",
  title: "You're Under Arrest (Kids Remix)",
  album: "You're Under Arrest (Remixes)",
  year: 2026,
  key: "C minor",
  bpm: 133,
  durationSec: 141,
  audioFile: "/illit-audio/youre-under-arrest-kids-remix.opus.b64",
  cover: "/illit-audio/youre-under-arrest-kids-remix.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- You're Under Arrest (Whistle Remix) (A minor (推定), 138 BPM — フェーズ1測定値。確信度: BPM 中 / キー 低) ----
// You're Under Arrest (Remixes) 収録のRemix版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const YOURE_UNDER_ARREST_WHISTLE_REMIX: IllitSong = {
  id: "youre-under-arrest-whistle-remix",
  title: "You're Under Arrest (Whistle Remix)",
  album: "You're Under Arrest (Remixes)",
  year: 2026,
  key: "A minor (推定)",
  bpm: 138,
  durationSec: 152,
  audioFile: "/illit-audio/youre-under-arrest-whistle-remix.opus.b64",
  cover: "/illit-audio/youre-under-arrest-whistle-remix.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- You're Under Arrest (Club Remix) (C major (推定), 140 BPM — フェーズ1測定値。確信度: BPM 高 / キー 低) ----
// You're Under Arrest (Remixes) 収録のRemix版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const YOURE_UNDER_ARREST_CLUB_REMIX: IllitSong = {
  id: "youre-under-arrest-club-remix",
  title: "You're Under Arrest (Club Remix)",
  album: "You're Under Arrest (Remixes)",
  year: 2026,
  key: "C major (推定)",
  bpm: 140,
  durationSec: 230,
  audioParts: 2,
  audioFile: "/illit-audio/youre-under-arrest-club-remix.opus.b64",
  cover: "/illit-audio/youre-under-arrest-club-remix.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- You're Under Arrest (Hyper Remix) (G minor (推定), 156 BPM — フェーズ1測定値。確信度: BPM 中 / キー 中) ----
// You're Under Arrest (Remixes) 収録のRemix版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const YOURE_UNDER_ARREST_HYPER_REMIX: IllitSong = {
  id: "youre-under-arrest-hyper-remix",
  title: "You're Under Arrest (Hyper Remix)",
  album: "You're Under Arrest (Remixes)",
  year: 2026,
  key: "G minor (推定)",
  bpm: 156,
  durationSec: 189,
  audioFile: "/illit-audio/youre-under-arrest-hyper-remix.opus.b64",
  cover: "/illit-audio/youre-under-arrest-hyper-remix.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- You're Under Arrest (Sped Up) (A♭ minor (推定), 190 BPM — フェーズ1測定値。確信度: BPM 高 / キー 低) ----
// You're Under Arrest (Remixes) 収録のSped Up版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const YOURE_UNDER_ARREST_SPED_UP: IllitSong = {
  id: "youre-under-arrest-sped-up",
  title: "You're Under Arrest (Sped Up)",
  album: "You're Under Arrest (Remixes)",
  year: 2026,
  key: "A♭ minor (推定)",
  bpm: 190,
  durationSec: 140,
  audioFile: "/illit-audio/youre-under-arrest-sped-up.opus.b64",
  cover: "/illit-audio/youre-under-arrest-sped-up.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- You're Under Arrest (Slowed + Reverb) (B♭ minor (推定), 112 BPM — フェーズ1測定値。確信度: BPM 高 / キー 低) ----
// You're Under Arrest (Remixes) 収録のSlowed + Reverb版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const YOURE_UNDER_ARREST_SLOWED_REVERB: IllitSong = {
  id: "youre-under-arrest-slowed-reverb",
  title: "You're Under Arrest (Slowed + Reverb)",
  album: "You're Under Arrest (Remixes)",
  year: 2026,
  key: "B♭ minor (推定)",
  bpm: 112,
  durationSec: 237,
  audioParts: 2,
  audioFile: "/illit-audio/youre-under-arrest-slowed-reverb.opus.b64",
  cover: "/illit-audio/youre-under-arrest-slowed-reverb.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- ICONIC BY MISTAKE (Clean Edit) (A minor (推定), 150 BPM — フェーズ1測定値。確信度: BPM 高 / キー 中) ----
// ICONIC BY MISTAKE 収録のClean Edit版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const ICONIC_BY_MISTAKE_CLEAN_EDIT: IllitSong = {
  id: "iconic-by-mistake-clean-edit",
  title: "ICONIC BY MISTAKE (Clean Edit)",
  album: "ICONIC BY MISTAKE",
  year: 2026,
  key: "A minor (推定)",
  bpm: 150,
  durationSec: 200,
  audioFile: "/illit-audio/iconic-by-mistake-clean-edit.opus.b64",
  cover: "/illit-audio/iconic-by-mistake-clean-edit.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- ICONIC BY MISTAKE (Inst.) (A minor (推定), 150 BPM — フェーズ1測定値。確信度: BPM 高 / キー 中) ----
// ICONIC BY MISTAKE 収録のInstrumental版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const ICONIC_BY_MISTAKE_INST: IllitSong = {
  id: "iconic-by-mistake-inst",
  title: "ICONIC BY MISTAKE (Inst.)",
  album: "ICONIC BY MISTAKE",
  year: 2026,
  key: "A minor (推定)",
  bpm: 150,
  durationSec: 178,
  audioFile: "/illit-audio/iconic-by-mistake-inst.opus.b64",
  cover: "/illit-audio/iconic-by-mistake-inst.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- It's Me (SpedUp) (D major (推定), 184 BPM — フェーズ1測定値。確信度: BPM 中 / キー 低) ----
// It's Me (SpedUp) 収録のSped Up版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const ITS_ME_SPED_UP: IllitSong = {
  id: "its-me-sped-up",
  title: "It's Me (SpedUp)",
  album: "It's Me (SpedUp)",
  year: 2026,
  key: "D major (推定)",
  bpm: 184,
  durationSec: 111,
  audioFile: "/illit-audio/its-me-sped-up.opus.b64",
  cover: "/illit-audio/its-me-sped-up.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- jellyous (Spedup) (A minor (推定), 208 BPM — フェーズ1測定値。確信度: BPM 低 / キー 低) ----
// jellyous (Spedup) 収録のSped Up版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const JELLYOUS_SPED_UP: IllitSong = {
  id: "jellyous-sped-up",
  title: "jellyous (Spedup)",
  album: "jellyous (Spedup)",
  year: 2025,
  key: "A minor (推定)",
  bpm: 208,
  durationSec: 126,
  audioFile: "/illit-audio/jellyous-sped-up.opus.b64",
  cover: "/illit-audio/jellyous-sped-up.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- Bubee (TV size) (D major, 181 BPM — フェーズ1測定値。確信度: BPM 中 / キー 高) ----
// TVアニメ『魔法の姉妹ルルットリリィ』Song Collection&Soundtrack 収録のTV size版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const BUBEE_TV_SIZE: IllitSong = {
  id: "bubee-tv-size",
  title: "Bubee (TV size)",
  album: "TVアニメ『魔法の姉妹ルルットリリィ』Song Collection&Soundtrack",
  year: 2026,
  key: "D major",
  bpm: 181,
  durationSec: 92,
  audioFile: "/illit-audio/bubee-tv-size.opus.b64",
  cover: "/illit-audio/bubee-tv-size.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- You're Under Arrest (Alarm Remix) (A minor (推定), 146 BPM — フェーズ1測定値。確信度: BPM 中 / キー 低) ----
// You're Under Arrest (Alarm Remix) 収録のAlarm Remix版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const YOURE_UNDER_ARREST_ALARM_REMIX: IllitSong = {
  id: "youre-under-arrest-alarm-remix",
  title: "You're Under Arrest (Alarm Remix)",
  album: "You're Under Arrest (Alarm Remix)",
  year: 2026,
  key: "A minor (推定)",
  bpm: 146,
  durationSec: 27,
  audioFile: "/illit-audio/youre-under-arrest-alarm-remix.opus.b64",
  cover: "/illit-audio/youre-under-arrest-alarm-remix.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- You're Under Arrest (Alarm Remix English ver.) (A minor (推定), 146 BPM — フェーズ1測定値。確信度: BPM 中 / キー 低) ----
// You're Under Arrest (Alarm Remix) 収録のAlarm Remix版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const YOURE_UNDER_ARREST_ALARM_REMIX_ENGLISH_VER: IllitSong = {
  id: "youre-under-arrest-alarm-remix-english-ver",
  title: "You're Under Arrest (Alarm Remix English ver.)",
  album: "You're Under Arrest (Alarm Remix)",
  year: 2026,
  key: "A minor (推定)",
  bpm: 146,
  durationSec: 27,
  audioFile: "/illit-audio/youre-under-arrest-alarm-remix-english-ver.opus.b64",
  cover: "/illit-audio/youre-under-arrest-alarm-remix-english-ver.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- You're Under Arrest (Alarm Remix Japanese ver.) (A minor (推定), 146 BPM — フェーズ1測定値。確信度: BPM 中 / キー 低) ----
// You're Under Arrest (Alarm Remix) 収録のAlarm Remix版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const YOURE_UNDER_ARREST_ALARM_REMIX_JAPANESE_VER: IllitSong = {
  id: "youre-under-arrest-alarm-remix-japanese-ver",
  title: "You're Under Arrest (Alarm Remix Japanese ver.)",
  album: "You're Under Arrest (Alarm Remix)",
  year: 2026,
  key: "A minor (推定)",
  bpm: 146,
  durationSec: 27,
  audioFile: "/illit-audio/youre-under-arrest-alarm-remix-japanese-ver.opus.b64",
  cover: "/illit-audio/youre-under-arrest-alarm-remix-japanese-ver.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};

// ---- NOT CUTE ANYMORE (Meme ver.) (A major (推定), 99 BPM — フェーズ1測定値。確信度: BPM 中 / キー 中) ----
// NOT CUTE ANYMORE (Sped up) 収録のMeme ver.版。原曲の派生版（ILLIT MIX フェーズ1、2026-11-21）。
const NOT_CUTE_ANYMORE_MEME_VER: IllitSong = {
  id: "not-cute-anymore-meme-ver",
  title: "NOT CUTE ANYMORE (Meme ver.)",
  album: "NOT CUTE ANYMORE (Sped up)",
  year: 2025,
  key: "A major (推定)",
  bpm: 99,
  durationSec: 21,
  audioFile: "/illit-audio/not-cute-anymore-meme-ver.opus.b64",
  cover: "/illit-audio/not-cute-anymore-meme-ver.jpg",
  melody: [],
  harmony: [],
  bass: [],
  drums: [],
};
export const ILLIT_SONGS: IllitSong[] = [
  MAGNETIC, LUCKY_GIRL_SYNDROME, MIDNIGHT_FICTION, MY_WORLD,
  CHERISH, IYKYK, PIMPLE, TICK_TACK, ILL_LIKE_YOU,
  LITTLE_MONSTER, DO_THE_DANCE, JELLYOUS, OOPS, BAMSOPOONG,
  NOT_CUTE_ANYMORE, NOT_ME, GRWM, ITS_ME,
  PAW_PAW, MAMIHLAPINATAPAI, LOVE_OLDER_YOU,
  SUPER_IN_LOVE, MORE, YOURE_UNDER_ARREST, POP,
  ALMOND_CHOCOLATE, TOPPING, TOKI_YO_TOMARE, SUNDAY_MORNING,
  BUBEE, I_GOT_YOUR_BACK, BABY_ITS_BOTH,
  ALL_FOR_YOU, THE_LOOK_IN_YOUR_EYES, SECRET_QUEST,
  ICONIC_BY_MISTAKE, SWINGIN_MAGIC, SEE_U_TONIGHT,
  MY_WORLD_SPED_UP, MAGNETIC_SPED_UP, MIDNIGHT_FICTION_SPED_UP, LUCKY_GIRL_SYNDROME_SPED_UP, MAGNETIC_RB_REMIX, MAGNETIC_STARLIGHT_REMIX, MAGNETIC_CITY_NIGHT_REMIX, CHERISH_DEEP_DIVE_REMIX, CHERISH_MOONLIGHT_REMIX, CHERISH_FEVER_REMIX, CHERISH_SPED_UP, CHERISH_SLOWED_REVERB,
  CHERISH_INST, ALMOND_CHOCOLATE_KOREAN_VER, DO_THE_DANCE_SNAILS_HOUSE_REMIX, DO_THE_DANCE_SUNLIGHT_REMIX, DO_THE_DANCE_FIG_TAPE_REMIX, DO_THE_DANCE_BREAKBOT_IRFANE_REMIX, DO_THE_DANCE_SLOWED_REVERB, DO_THE_DANCE_INST, JELLYOUS_FEAT_SOPHIE_POWERS, DO_THE_DANCE_JAPANESE_VER, SECRET_QUEST_INST, ALL_FOR_YOU_INST,
  NOT_CUTE_ANYMORE_HOLIDAY_PARTY_VER, NOT_CUTE_ANYMORE_HOLIDAY_NIGHT_VER, NOT_CUTE_ANYMORE_SPED_UP_VER, NOT_CUTE_ANYMORE_HOLIDAY_PARTY_SPED_UP_VER, NOT_CUTE_ANYMORE_HOLIDAY_NIGHT_SPED_UP_VER, NOT_CUTE_ANYMORE_INST, BUBEE_KOREAN_VER, I_GOT_YOUR_BACK_KOREAN_VER, SWINGIN_MAGIC_KOREAN_VER, YOURE_UNDER_ARREST_KIDS_REMIX, YOURE_UNDER_ARREST_WHISTLE_REMIX, YOURE_UNDER_ARREST_CLUB_REMIX,
  YOURE_UNDER_ARREST_HYPER_REMIX, YOURE_UNDER_ARREST_SPED_UP, YOURE_UNDER_ARREST_SLOWED_REVERB, ICONIC_BY_MISTAKE_CLEAN_EDIT, ICONIC_BY_MISTAKE_INST, ITS_ME_SPED_UP, JELLYOUS_SPED_UP, BUBEE_TV_SIZE, YOURE_UNDER_ARREST_ALARM_REMIX, YOURE_UNDER_ARREST_ALARM_REMIX_ENGLISH_VER, YOURE_UNDER_ARREST_ALARM_REMIX_JAPANESE_VER, NOT_CUTE_ANYMORE_MEME_VER,
];

/** 全アーティストの曲 (ILLIT + aespa + H2H + IVE + NewJeans +
 * 一条ゆう + Vaundy + Ayumu Imazu + Mrs. GREEN APPLE + M!LK + BE:FIRST +
 * XG + Aぇ! group + HANA + 原因は自分にある。+ TWS + IS:SUE + King Gnu)。
 * プレイヤー・設定・音楽ページは曲をこの一覧で探す。
 * ILLIT_SONGS 自体は従来通り ILLIT のみ。 */
export const ALL_BGM_SONGS: IllitSong[] = [
  ...ILLIT_SONGS,
  ...AESPA_SONGS,
  ...H2H_SONGS,
  ...IVE_SONGS,
  ...NEWJEANS_SONGS,
  ...ICHIJO_YUU_SONGS,
  ...VAUNDY_SONGS,
  ...AYUMU_IMAZU_SONGS,
  ...MRS_GREEN_APPLE_SONGS,
  ...MILK_SONGS,
  ...BEFIRST_SONGS,
  ...XG_SONGS,
  ...AE_GROUP_SONGS,
  ...HANA_SONGS,
  ...GENIN_SONGS,
  ...TWS_SONGS,
  ...ISSUE_SONGS,
  ...TWICE_SONGS,
  ...ATEEZ_SONGS,
  ...A2O_SONGS,
  ...NEWS_SONGS,
  ...YENA_SONGS,
  ...YOASOBI_SONGS,
  ...RIIZE_SONGS,
  ...LESSERA_SONGS,
  ...KINGNU_SONGS,
  ...HIGEDAN_SONGS,
  ...INMUKING_SONGS,
  ...KIIIKIII_SONGS,
];

/** 今すぐ再生できる曲 (原曲音源があるか、シンセデータがあるもの) の id。
 * ILLIT はシンセ再現があるため常に可、他アーティストは audioFile が
 * ある曲だけ可 (無い曲はキューから外す)。 */
/** シンセデータがある曲の id (ILLIT 38 曲)。データ本体は illitSynth.ts。 */
const ILLIT_SYNTH_SONG_IDS: ReadonlySet<string> = new Set(["magnetic", "lucky-girl-syndrome", "cherish", "tick-tack", "midnight-fiction", "my-world", "iykyk", "pimple", "ill-like-you", "little-monster", "do-the-dance", "jellyous", "oops", "bamsopoong", "not-cute-anymore", "not-me", "grwm", "its-me", "paw-paw", "mamihlapinatapai", "love-older-you", "super-in-love", "more", "youre-under-arrest", "pop", "almond-chocolate", "topping", "toki-yo-tomare", "sunday-morning", "bubee", "i-got-your-back", "baby-its-both", "all-for-you", "the-look-in-your-eyes", "secret-quest", "iconic-by-mistake", "swingin-magic", "see-u-tonight"]);

export function playableBgmSongIds(): IllitSongId[] {
  return ALL_BGM_SONGS.filter((s) => s.audioFile || s.melody.length > 0).map((s) => s.id);
}

export function getIllitSong(id: string | null | undefined): IllitSong {
  return ALL_BGM_SONGS.find((s) => s.id === id) ?? MAGNETIC;
}

// ---- 設定の読み書き (localStorage) ----

export function getIllitBgmEnabled(): boolean {
  try {
    if (typeof window === "undefined" || typeof localStorage === "undefined") return false;
    return localStorage.getItem(ILLIT_BGM_ENABLED_KEY) === "1";
  } catch {
    return false;
  }
}

export function setIllitBgmEnabled(enabled: boolean): void {
  // ユーザーがオンにした = 聴きたい意思表示なので明示停止フラグを解除する。
  if (enabled) illitUserStopped = false;
  try {
    if (typeof window === "undefined" || typeof localStorage === "undefined") return;
    localStorage.setItem(ILLIT_BGM_ENABLED_KEY, enabled ? "1" : "0");
  } catch {
    /* 保存できなくても動く */
  }
}

export function getIllitBgmSong(): IllitSongId {
  try {
    if (typeof window === "undefined" || typeof localStorage === "undefined") return "magnetic";
    const v = localStorage.getItem(ILLIT_BGM_SONG_KEY);
    return ALL_BGM_SONGS.some((s) => s.id === v) ? (v as IllitSongId) : "magnetic";
  } catch {
    return "magnetic";
  }
}

export function setIllitBgmSong(id: IllitSongId): void {
  // ユーザーが曲を選んだ = 聴きたい意思表示なので明示停止フラグを解除する。
  illitUserStopped = false;
  try {
    if (typeof window === "undefined" || typeof localStorage === "undefined") return;
    localStorage.setItem(ILLIT_BGM_SONG_KEY, id);
  } catch {
    /* 保存できなくても動く */
  }
}

/** 設定変更をグローバルプレイヤーへ伝える (settings 画面から呼ぶ)。 */
export function notifyIllitBgmChanged(): void {
  try {
    if (typeof window === "undefined") return;
    window.dispatchEvent(new Event(ILLIT_BGM_CHANGED_EVENT));
  } catch {
    /* なくても動く */
  }
}

// ---- プレイヤー (MarioBros.tsx の BGM と同じ tick 方式) ----

let illitAudioCtx: AudioContext | null = null;
let illitTimer: ReturnType<typeof setInterval> | null = null;
let illitSong: IllitSong | null = null;
let illitMelIdx = 0;
let illitMelNext = 0;
let illitHarIdx = 0;
let illitHarNext = 0;
let illitBasIdx = 0;
let illitBasNext = 0;
let illitDrmIdx = 0;
let illitDrmNext = 0;
/** 現在のループが始まった AudioContext 時刻 (進捗表示用)。 */
let illitLoopStart = 0;
/** 再生モード: single = 設定の 1 曲を無限ループ、queue = キューを順に再生。 */
let illitMode: "single" | "queue" = "single";
/** キュー (曲 id の列)。 */
let illitQueue: IllitSongId[] = [];
/** 再生順 (キューへのインデックス列。シャッフル時は並べ替え済み)。 */
let illitOrder: number[] = [];
/** illitOrder の現在位置。 */
let illitOrderPos = 0;
let illitShuffle = false;
let illitRepeat: IllitRepeatMode = "off";
/** 今の曲を何ループしたか (キューモード用)。 */
let illitLoopCount = 0;
/** 音量 0..1 (マスター)。 */
let illitVolume = 1;
/** ユーザーが明示的に停止した (設定の自動再開を抑止する)。 */
let illitUserStopped = false;
/** O-NEW106: アリーナ部屋BGMのセッション限定オーバーライド (曲ID)。
 *  localStorage には書かない (参加者の永続設定を書き換えないため)。
 *  アクティブな間だけ BGM 無効ユーザーでも部屋の曲が流れる。 */
let illitArenaBgm: IllitSongId | null = null;
/** O-NEW106: 部屋BGMオーバーライドを設定/解除する (null で解除)。 */
export function setArenaBgmActive(songId: IllitSongId | null): void {
  illitArenaBgm = songId;
}
/** MV モーダルが開いている (開いている間は resumeOnGesture の自動再開を抑止する)。 */
let illitMvOpen = false;
/** MV モーダルの開閉をエンジンに知らせる (MvPlayer から呼ぶ)。
 * 2026-11-29 日次 #10: MV を開いた直後のクリックで設定 BGM が MV の音と
 * 重なって鳴り出すのを防ぐ (stopIllitBgm() は illitUserStopped を立てないため)。 */
export function setIllitMvOpen(open: boolean): void {
  illitMvOpen = open;
}
/** /games 進入時に一時停止した (離れたら再開する)。 */
let illitSuspended = false;
/** 再生状態の保存先 (リロード後に途中から再開するため)。 */
export const ILLIT_BGM_STATE_KEY = "xcord:illit-bgm:state";
/** 保存した再生状態の有効期限 (24h)。 */
const ILLIT_BGM_STATE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** 原曲音源の読み込み完了後に適用するシーク位置 (リロード復帰用)。
 * 要素ができる前に曲が変わったら破棄するため曲 id と一緒に持つ。 */
let illitPendingSeek: { songId: string; positionSec: number } | null = null;
/** 再生状態の保存は 5 秒に 1 回まで (illitTick から呼ぶ)。 */
let illitLastStateSave = 0;
/** リロード復帰は 1 ページ読み込みにつき 1 回だけ試す。 */
let illitRestoreAttempted = false;
/** 曲ごとの再生位置の記憶 (レジューム用)。停止・曲切り替え・リロード後も
 * 止めた位置から再開する。曲が最後まで終わったときだけ消す。
 * 値は { [songId]: { positionSec, durationSec, updatedAt } }。
 * durationSec が 0 のときはシンセのループ内位置 (「終わり」が無い)。 */
export const ILLIT_BGM_RESUME_KEY = "xcord:illit-bgm:resume";
/** 記憶した再生位置の有効期限 (30日)。 */
const ILLIT_BGM_RESUME_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
/** 記憶する曲数の上限 (古いものから捨てる)。 */
const ILLIT_BGM_RESUME_MAX_SONGS = 300;
/** 再開とみなす最小位置 (秒)。これより前は頭からと変わらない。 */
const ILLIT_BGM_RESUME_MIN_SEC = 1;
/** 終了とみなす末尾の余白 (秒)。ここまで来ていたら次は頭から。 */
const ILLIT_BGM_RESUME_END_MARGIN_SEC = 5;

interface IllitResumeEntry {
  positionSec: number;
  durationSec: number;
  updatedAt: number;
}

function loadIllitResumeMap(): Record<string, IllitResumeEntry> {
  try {
    if (typeof window === "undefined" || typeof localStorage === "undefined") return {};
    const raw = localStorage.getItem(ILLIT_BGM_RESUME_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, IllitResumeEntry>;
    if (!parsed || typeof parsed !== "object") return {};
    const now = Date.now();
    let pruned = false;
    for (const [id, e] of Object.entries(parsed)) {
      if (
        !e ||
        typeof e.positionSec !== "number" ||
        !Number.isFinite(e.positionSec) ||
        typeof e.updatedAt !== "number" ||
        now - e.updatedAt > ILLIT_BGM_RESUME_MAX_AGE_MS
      ) {
        delete parsed[id];
        pruned = true;
      }
    }
    if (pruned) saveIllitResumeMap(parsed);
    return parsed;
  } catch {
    return {};
  }
}

function saveIllitResumeMap(map: Record<string, IllitResumeEntry>): void {
  try {
    if (typeof window === "undefined" || typeof localStorage === "undefined") return;
    localStorage.setItem(ILLIT_BGM_RESUME_KEY, JSON.stringify(map));
  } catch {
    /* 保存できなくても動く */
  }
}

/** 曲の再生位置をレジューム用に保存する。頭 (<1秒) なら記憶を消す
 * (最初から聴き直したのと同じ)。末尾付近なら「終わった」とみなして
 * 記憶を消す。durationSec が 0 のときは末尾判定をしない (シンセの
 * ループ内位置)。 */
export function saveIllitResumePosition(
  songId: string,
  positionSec: number,
  durationSec: number,
): void {
  if (!songId || !Number.isFinite(positionSec)) return;
  if (positionSec < ILLIT_BGM_RESUME_MIN_SEC) {
    clearIllitResumePosition(songId);
    return;
  }
  if (
    Number.isFinite(durationSec) &&
    durationSec > 0 &&
    positionSec > durationSec - ILLIT_BGM_RESUME_END_MARGIN_SEC
  ) {
    clearIllitResumePosition(songId);
    return;
  }
  const map = loadIllitResumeMap();
  map[songId] = {
    positionSec,
    durationSec: Number.isFinite(durationSec) ? durationSec : 0,
    updatedAt: Date.now(),
  };
  const keys = Object.keys(map);
  if (keys.length > ILLIT_BGM_RESUME_MAX_SONGS) {
    keys.sort((a, b) => (map[a]?.updatedAt ?? 0) - (map[b]?.updatedAt ?? 0));
    for (const k of keys.slice(0, keys.length - ILLIT_BGM_RESUME_MAX_SONGS)) delete map[k];
  }
  saveIllitResumeMap(map);
}

/** 曲の記憶した再生位置を消す (終わった・最初から聴き直すとき)。 */
export function clearIllitResumePosition(songId: string): void {
  if (!songId) return;
  const map = loadIllitResumeMap();
  if (!(songId in map)) return;
  delete map[songId];
  saveIllitResumeMap(map);
}

/** 曲の記憶した再生位置 (秒)。なければ null。期限切れ・末尾付近は
 * null (その場合は記憶も消す)。 */
export function getIllitResumePosition(songId: string): number | null {
  if (!songId) return null;
  const map = loadIllitResumeMap();
  const e = map[songId];
  if (!e) return null;
  if (Date.now() - e.updatedAt > ILLIT_BGM_RESUME_MAX_AGE_MS) {
    delete map[songId];
    saveIllitResumeMap(map);
    return null;
  }
  if (e.positionSec < ILLIT_BGM_RESUME_MIN_SEC) return null;
  if (e.durationSec > 0 && e.positionSec > e.durationSec - ILLIT_BGM_RESUME_END_MARGIN_SEC) {
    delete map[songId];
    saveIllitResumeMap(map);
    return null;
  }
  return e.positionSec;
}

/** 今の再生位置 (秒) と全体の長さ。再生していない・まだ位置が
 * 確定していない (音源の読み込み中など) ときは null。 */
function illitCurrentPosition(): { positionSec: number; durationSec: number } | null {
  const song = illitSong;
  if (!song || illitTimer == null) return null;
  if (song.audioFile) {
    if (illitFlacActive) {
      const pos = illitFlacPosition();
      if (pos == null) return null;
      return { positionSec: pos, durationSec: illitFlacDuration() };
    }
    if (!illitAudioEl || illitAudioEl.readyState < 1) return null;
    if (!Number.isFinite(illitAudioEl.currentTime)) return null;
    const dur =
      Number.isFinite(illitAudioEl.duration) && illitAudioEl.duration > 0
        ? illitAudioEl.duration
        : song.durationSec ?? 0;
    return { positionSec: Math.max(0, illitAudioEl.currentTime), durationSec: dur };
  }
  if (!illitAudioCtx) return null;
  const loopDur = (illitSongLoopBeats(song) * 60) / song.bpm;
  if (loopDur <= 0) return null;
  return {
    positionSec: Math.min(Math.max(0, illitAudioCtx.currentTime - illitLoopStart), loopDur),
    durationSec: 0,
  };
}

/** 今の曲の再生位置をレジューム用に保存する (定期保存・停止時に呼ぶ)。
 * シンセはループ内位置のため durationSec は 0 (末尾判定なし)。 */
function saveCurrentIllitResumePosition(): void {
  const song = illitSong;
  if (!song) return;
  const cur = illitCurrentPosition();
  if (!cur) return;
  saveIllitResumePosition(song.id, cur.positionSec, cur.durationSec);
}

/** 今の曲に記憶した再生位置があれば、そこから再生し直す。 */
function applyIllitResumePosition(): void {
  const song = illitSong;
  if (!song) return;
  const pos = getIllitResumePosition(song.id);
  if (pos == null || pos <= 0) return;
  seekIllitTo(pos);
}
/** 原曲音源再生用の HTMLAudioElement (audioFile がある曲のみ)。
 * Node (プローブ) では Audio が無いため null のまま。 */
let illitAudioEl: HTMLAudioElement | null = null;
/** 今の曲の原曲音源の読み込みに失敗した (シンセにフォールバックする)。 */
let illitAudioFailed = false;
/** 直近の play() がブラウザの自動再生制限で失敗した
 * (無音のまま「再生中」表示になるのを防ぐため、次ジェスチャで再試行する)。 */
let illitAudioBlocked = false;
/** 原曲音源の Blob URL キャッシュ (曲 id → URL。公式動画と同じ方式)。 */
const illitAudioUrlCache = new Map<string, string>();
/** MEGA FLAC (ロスレス) 再生用のデコード済みバッファ。 */
let illitFlacBuffer: AudioBuffer | null = null;
/** MEGA FLAC 再生中のソースノード (BufferSource は 1 回きりのため、
 *  シーク・一時停止・再開のたびに作り直す)。 */
let illitFlacSource: AudioBufferSourceNode | null = null;
/** MEGA FLAC 再生用のゲイン (音量・ダッキング用)。 */
let illitFlacGain: GainNode | null = null;
/** FLAC ソースの開始位置 (バッファ内オフセット秒)。 */
let illitFlacOffsetSec = 0;
/** FLAC ソースを開始した AudioContext 時刻。 */
let illitFlacStartCtx = 0;
/** FLAC で一時停止中の位置 (秒)。null = 再生中。 */
let illitFlacPausedAt: number | null = null;
/** 今の曲が FLAC (MEGA) で再生中 (Opus 要素ではない)。 */
let illitFlacActive = false;
/** ソースを手動で止めた直後 (onended の誤発防止用フラグ)。 */
let illitFlacStopping = false;
/** 今の曲の実際の音質ラベル ("Opus" / "24/96" / "24/48" / "16/44.1")。 */
let illitAudioQuality = "Opus";
/** FLAC 進捗通知の最終送信時刻 (throttle 用)。 */
let illitFlacLastProgressEmit = 0;
/** デコード済み FLAC バッファのキャッシュ (最大 2 曲)。
 *  プリフェッチした次曲と、直前に再生した曲を残し、
 *  曲戻し・再タップを即再生にする。 */
const illitFlacBufferCache = new Map<string, AudioBuffer>();
const ILLIT_FLAC_CACHE_MAX = 2;
/** 今の曲の FLAC が全ファイル分デコード済みか。false = プレフィックス再生中。 */
let illitFlacFullReady = false;
/** 今の曲でデコード済みのプレフィックスの平文バイト数。 */
let illitFlacPrefixBytes = 0;
/** 今の曲の FLAC ダウンロードが失敗したか (プレフィックス再生中の
 *  末尾到達を曲終了扱いにするため)。 */
let illitFlacDownloadFailed = false;
/** 進行中の FLAC ダウンロード (曲ごと。プリフェッチ分も含む)。 */
const illitFlacDownloads = new Map<string, MegaFlacDownload>();
/** 進行中の FLAC 読み込みの世代 (曲切り替えで古い非同期処理を捨てる)。 */
let illitFlacLoadGen = 0;
/** プレフィックスの先頭バイト数 (初回再生の開始目安。6MiB ≈ 25 秒分)。 */
const ILLIT_FLAC_FIRST_PREFIX_BYTES = 6 * 1024 * 1024;
/** プレフィックス拡大の最小幅 (到着量がデコード済みの 2 倍かつ
 *  +4MiB 以上になったらデコードし直す)。 */
const ILLIT_FLAC_PREFIX_GROW_BYTES = 4 * 1024 * 1024;
/** プレフィックス到着の待ち時間の上限 (超えたら Opus へフォールバック)。 */
const ILLIT_FLAC_FIRST_PREFIX_TIMEOUT_MS = 90_000;
/** プレフィックスの範囲外へのシーク予約 (全バッファ到着まで待つ)。 */
let illitFlacPendingSeekSec: number | null = null;

/** ---- 再生設定 (クロスフェード / 音質 / EQ / 音量均一化) ----
 * 設定本体は musicPlaybackSettings.ts。既定値 (クロスフェード 0 秒・
 * ロスレス優先・EQ フラット・均一化オフ) では従来の再生経路と
 * まったく同じになるよう、WebAudio チェーンは EQ か均一化が
 * 有効なときだけ通す。 */

/** EQ / 均一化チェーン (有効化されたときだけ作る)。 */
interface IllitFxChain {
  input: GainNode;
  filters: BiquadFilterNode[];
  compressor: DynamicsCompressorNode;
  makeup: GainNode;
}
let illitFxChain: IllitFxChain | null = null;
/** MediaElementSource 化済みの Opus 要素 (要素ごとに 1 回だけ作れる)。
 *  一度繋いだ要素は外せないため、無効化時はフラット + バイパスで素通しにする。
 *  Blob URL (同一オリジン) のため CORS で無音になることはない。 */
const illitRoutedAudioEls = new Map<
  HTMLAudioElement,
  { src: MediaElementAudioSourceNode; gain: GainNode }
>();
/** 今の FLAC ゲインが FX チェーンに繋がっているか。 */
let illitFlacGainRouted = false;
/** FX 有効時に AudioContext が止まっていたら再開を試みる間隔管理。 */
let illitFxResumeLastTry = 0;

/** クロスフェード中の旧曲デッキ (フェードアウト側)。 */
type IllitCrossfadeTail =
  | { kind: "opus"; el: HTMLAudioElement }
  | { kind: "flac"; src: AudioBufferSourceNode; gain: GainNode };
let illitCrossfade: { tail: IllitCrossfadeTail; startedAtMs: number; durSec: number } | null =
  null;
/** クロスフェード自身の advanceIllitQueue 実行中 (loadIllitSong の
 *  キャンセル判定から除外するため)。 */
let illitCrossfadeAdvanceDepth = 0;
/** 先読み済みの次曲 Opus 要素 (ギャップレス / クロスフェード用)。
 *  Blob URL の取得だけでなく要素まで作っておき、曲送り時はそのまま再生する。 */
let illitPreparedNextEl: { songId: string; el: HTMLAudioElement } | null = null;
/** 先読み取得中の曲 id (tick からの重複取得防止)。 */
let illitPrefetchInFlightId: string | null = null;
/** 先読みの最終試行 (失敗時の tick からの連打防止。60 秒あける)。 */
let illitPrefetchLastAttempt: { songId: string; atMs: number } | null = null;

function discardIllitPreparedNext(): void {
  if (!illitPreparedNextEl) return;
  try {
    illitPreparedNextEl.el.pause();
  } catch {
    /* なくても動く */
  }
  illitRoutedAudioEls.delete(illitPreparedNextEl.el);
  illitPreparedNextEl = null;
}

/** クロスフェードの進行度 0..1。していないときは null。 */
function illitCrossfadeProgress(): number | null {
  if (!illitCrossfade) return null;
  const p = (Date.now() - illitCrossfade.startedAtMs) / (illitCrossfade.durSec * 1000);
  return Math.min(1, Math.max(0, p));
}

/** 今の曲の音量係数 (クロスフェード中は等パワーでフェードイン)。 */
function illitCurrentFadeFactor(): number {
  const p = illitCrossfadeProgress();
  if (p == null) return 1;
  return Math.sin((p * Math.PI) / 2);
}

/** 旧曲デッキの音量係数 (等パワーでフェードアウト)。 */
function illitTailFadeFactor(): number {
  const p = illitCrossfadeProgress();
  if (p == null) return 0;
  return Math.cos((p * Math.PI) / 2);
}

/** マスター音量 × フェード係数を両デッキへ反映する。 */
function applyIllitDeckVolumes(): void {
  const cur = Math.min(1, Math.max(0, illitVolume * illitCurrentFadeFactor()));
  if (illitAudioEl) {
    const routed = illitRoutedAudioEls.get(illitAudioEl);
    if (routed) {
      // チェーン経由の要素はデッキゲインで音量を決める (要素の volume は 1)。
      routed.gain.gain.value = cur;
    } else {
      try {
        illitAudioEl.volume = cur;
      } catch {
        /* なくても動く */
      }
    }
  }
  if (illitFlacGain) illitFlacGain.gain.value = cur;
  if (illitCrossfade) {
    const tailVol = Math.min(1, Math.max(0, illitVolume * illitTailFadeFactor()));
    const tail = illitCrossfade.tail;
    if (tail.kind === "opus") {
      const routed = illitRoutedAudioEls.get(tail.el);
      if (routed) {
        routed.gain.gain.value = tailVol;
      } else {
        try {
          tail.el.volume = tailVol;
        } catch {
          /* なくても動く */
        }
      }
    } else {
      try {
        tail.gain.gain.cancelScheduledValues(illitAudioCtx?.currentTime ?? 0);
      } catch {
        /* なくても動く */
      }
      tail.gain.gain.value = tailVol;
    }
  }
}

/** 旧曲デッキを止めて破棄する。 */
function stopIllitCrossfadeTail(tail: IllitCrossfadeTail): void {
  if (tail.kind === "opus") {
    try {
      tail.el.pause();
    } catch {
      /* なくても動く */
    }
    tail.el.onended = null;
    illitRoutedAudioEls.delete(tail.el);
  } else {
    try {
      tail.src.onended = null;
      tail.src.stop();
    } catch {
      /* なくても動く */
    }
    try {
      tail.src.disconnect();
    } catch {
      /* なくても動く */
    }
    try {
      tail.gain.disconnect();
    } catch {
      /* なくても動く */
    }
  }
}

/** クロスフェードを打ち切る (旧曲を即止め、今の曲を通常音量に戻す)。
 *  一時停止・停止・シーク・手動の曲送りで呼ぶ。 */
function cancelIllitCrossfade(): void {
  if (!illitCrossfade) return;
  stopIllitCrossfadeTail(illitCrossfade.tail);
  illitCrossfade = null;
  applyIllitDeckVolumes();
}

/** EQ / 均一化チェーンを作る (無ければ)。作れなければ null (素通し)。 */
function ensureIllitFxChain(ctx: AudioContext): IllitFxChain | null {
  if (illitFxChain) return illitFxChain;
  try {
    const input = ctx.createGain();
    const types: BiquadFilterType[] = ["lowshelf", "peaking", "peaking", "peaking", "highshelf"];
    const filters = MUSIC_EQ_BAND_FREQS.map((freq, i) => {
      const f = ctx.createBiquadFilter();
      f.type = types[i] ?? "peaking";
      f.frequency.value = freq;
      f.Q.value = 1;
      f.gain.value = 0;
      return f;
    });
    const compressor = ctx.createDynamicsCompressor();
    const makeup = ctx.createGain();
    let node: AudioNode = input;
    for (const f of filters) {
      node.connect(f);
      node = f;
    }
    node.connect(compressor);
    compressor.connect(makeup);
    makeup.connect(ctx.destination);
    illitFxChain = { input, filters, compressor, makeup };
    applyIllitFxSettings();
    return illitFxChain;
  } catch {
    return null;
  }
}

/** 設定を FX チェーンへ反映する。無効化時はフラット + バイパスで素通し
 *  (一度繋いだ Opus 要素は外せないため)。有効化時は今のデッキも繋ぐ。 */
function applyIllitFxSettings(): void {
  const settings = getMusicPlaybackSettings();
  const enabled = isMusicFxEnabled(settings);
  const ctx = illitAudioCtx;
  if (enabled && ctx) {
    const chain = ensureIllitFxChain(ctx);
    if (chain) {
      if (illitAudioEl) routeIllitAudioElThroughFx(illitAudioEl);
      if (illitFlacGain && !illitFlacGainRouted) {
        try {
          illitFlacGain.disconnect();
          illitFlacGain.connect(chain.input);
          illitFlacGainRouted = true;
        } catch {
          /* 繋げなければ素通しのまま */
        }
      }
    }
  }
  if (!illitFxChain || !ctx) return;
  const t = ctx.currentTime;
  illitFxChain.filters.forEach((f, i) => {
    const db = enabled ? settings.eqBands[i] ?? 0 : 0;
    try {
      f.gain.setTargetAtTime(db, t, 0.03);
    } catch {
      f.gain.value = db;
    }
  });
  const comp = illitFxChain.compressor;
  if (enabled && settings.normalize) {
    // 簡易均一化: 曲ごとのラウドネス測定値が無いため、コンプレッサーで
    // 大きい曲を抑えて少し持ち上げる方式 (ReplayGain ではない)。
    comp.threshold.value = -18;
    comp.knee.value = 20;
    comp.ratio.value = 3;
    comp.attack.value = 0.01;
    comp.release.value = 0.3;
    illitFxChain.makeup.gain.value = 1.1;
  } else {
    comp.threshold.value = 0;
    comp.knee.value = 0;
    comp.ratio.value = 1;
    comp.attack.value = 0.003;
    comp.release.value = 0.25;
    illitFxChain.makeup.gain.value = 1;
  }
}

/** FLAC ゲインの接続先 (FX 有効時はチェーン入口、無効時は直接出力)。 */
function illitFxDestination(ctx: AudioContext): AudioNode {
  if (isMusicFxEnabled()) {
    const chain = ensureIllitFxChain(ctx);
    if (chain) {
      illitFlacGainRouted = true;
      return chain.input;
    }
  }
  illitFlacGainRouted = false;
  return ctx.destination;
}

/** Opus 要素を FX チェーンへ繋ぐ (要素ごとに 1 回だけ)。
 *  AudioContext が止まっていると無音になるため、再開も試みる
 *  (設定変更はユーザー操作起点のため通常は再開できる)。 */
function routeIllitAudioElThroughFx(el: HTMLAudioElement): void {
  const ctx = illitAudioCtx;
  if (!ctx || illitRoutedAudioEls.has(el)) return;
  const chain = ensureIllitFxChain(ctx);
  if (!chain) return;
  try {
    const src = ctx.createMediaElementSource(el);
    const gain = ctx.createGain();
    gain.gain.value = Math.min(1, Math.max(0, illitVolume * illitCurrentFadeFactor()));
    src.connect(gain);
    gain.connect(chain.input);
    illitRoutedAudioEls.set(el, { src, gain });
    try {
      el.volume = 1;
    } catch {
      /* なくても動く */
    }
    if (ctx.state === "suspended") void ctx.resume();
  } catch {
    /* 繋げなければ素通しのまま鳴る */
  }
}

/** 短い待ち (ポーリング用)。 */
function illitSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** デコード済み FLAC バッファをキャッシュに入れる (最大 2 曲。古いものから捨てる)。 */
function cacheIllitFlacBuffer(songId: string, buf: AudioBuffer): void {
  illitFlacBufferCache.delete(songId);
  illitFlacBufferCache.set(songId, buf);
  while (illitFlacBufferCache.size > ILLIT_FLAC_CACHE_MAX) {
    const oldest = illitFlacBufferCache.keys().next().value;
    if (oldest === undefined) break;
    illitFlacBufferCache.delete(oldest);
  }
}

/** 再生位置の変化の購読 (GlobalMusicMiniPlayer の進捗更新用)。
 * Audio 要素の timeupdate / loadedmetadata / seeked / pause / play /
 * ended で通知する。停止中は timeupdate が来ないため更新も止まる
 * (従来の 500ms ポーリングの代替)。シンセ曲には Audio 要素が無いため
 * 通知は来ない (ILLIT_PLAYER_EVENT による曲・状態の更新のみ)。 */
const illitProgressListeners = new Set<() => void>();
export function subscribeIllitPlayerProgress(cb: () => void): () => void {
  illitProgressListeners.add(cb);
  return () => {
    illitProgressListeners.delete(cb);
  };
}
function emitIllitPlayerProgress(): void {
  for (const cb of [...illitProgressListeners]) {
    try {
      cb();
    } catch {
      /* なくても動く */
    }
  }
}
/** シンセエンジン (遅延読み込み)。原曲音源の再生では読まない。
 * ILLIT 38 曲のシンセデータ (melody/harmony/bass/drums) と発音関数
 * (オシレータ・キック・ハット) は src/lib/illitSynth.ts にある。
 * 全曲が原曲音源で再生されるため、通常はこのモジュールを読まない。 */
let illitSynthMod: typeof import("./illitSynth") | null = null;
let illitSynthPromise: Promise<typeof import("./illitSynth")> | null = null;
function ensureIllitSynth(): Promise<typeof import("./illitSynth")> {
  if (illitSynthMod) return Promise.resolve(illitSynthMod);
  if (!illitSynthPromise) {
    illitSynthPromise = import("./illitSynth")
      .then((mod) => {
        illitSynthMod = mod;
        if (illitSong) applyIllitSynthData(illitSong);
        return mod;
      })
      .catch((err) => {
        illitSynthPromise = null;
        throw err;
      });
  }
  return illitSynthPromise;
}
/** 曲にシンセデータを戻す (遅延ロード後に呼ぶ。未ロードなら false)。 */
function applyIllitSynthData(song: IllitSong): boolean {
  if (!illitSynthMod) return false;
  const data = illitSynthMod.ILLIT_SYNTH_DATA[song.id];
  if (!data) return false;
  if (song.melody.length === 0) song.melody = data.melody;
  if (song.harmony.length === 0) song.harmony = data.harmony;
  if (song.bass.length === 0) song.bass = data.bass;
  if (song.drums.length === 0) song.drums = data.drums;
  return true;
}
/** この曲にシンセデータがあるか (ILLIT 38 曲)。 */
function hasIllitSynthData(song: IllitSong): boolean {
  return ILLIT_SYNTH_SONG_IDS.has(song.id);
}


function ensureIllitAudio(): AudioContext | null {
  try {
    if (typeof window === "undefined") return null;
    if (!illitAudioCtx) {
      const AC =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return null;
      illitAudioCtx = new AC();
    }
    if (illitAudioCtx.state === "suspended") void illitAudioCtx.resume();
    return illitAudioCtx;
  } catch {
    return null;
  }
}

/** 予約時刻が現在時刻から大きく遅れているときに前に戻す
 * (タブを隠すと setInterval が 1Hz に絞られ、復帰時に溜まった音符を
 * 一気に鳴らしてしまう。MarioBros.tsx の snapBgmForward / N13c と同じ対策)。 */
function snapIllitForward(): void {
  const ctx = illitAudioCtx;
  if (!ctx || !illitSong) return;
  const ahead = ctx.currentTime + 0.05;
  if (illitMelNext < ctx.currentTime - 0.05) illitMelNext = ahead;
  if (illitHarNext < ctx.currentTime - 0.05) illitHarNext = ahead;
  if (illitBasNext < ctx.currentTime - 0.05) illitBasNext = ahead;
  if (illitDrmNext < ctx.currentTime - 0.05) illitDrmNext = ahead;
}

/** 全チャンネルの予約位置をループ先頭に戻す。 */
function resetIllitIndices(t: number): void {
  illitMelIdx = 0;
  illitMelNext = t;
  illitHarIdx = 0;
  illitHarNext = t;
  illitBasIdx = 0;
  illitBasNext = t;
  illitDrmIdx = 0;
  illitDrmNext = t;
  illitLoopStart = t;
}

/** シンセ曲をループ内の offsetSec (秒) の位置から再生し直す。
 * 各チャンネルで offset を過ぎたイベントまで進め、次のイベントが
 * ちょうどその位置に来るよう予約位置を合わせる。途中のイベントの
 * 尻尾が最大 1 イベント分だけ飛ぶが、聴感上は分からない。 */
function seekIllitSynth(song: IllitSong, offsetSec: number): void {
  const ctx = illitAudioCtx;
  if (!ctx) return;
  const beatSec = 60 / song.bpm;
  if (beatSec <= 0) return;
  const loopDur = (illitSongLoopBeats(song) * 60) / song.bpm;
  const offset = loopDur > 0 ? Math.min(Math.max(0, offsetSec), loopDur) : 0;
  const now = ctx.currentTime + 0.05;
  // [MIDI, 拍] の平坦配列を、offset を過ぎたイベントまで進める。
  // 戻り値は [次に鳴らすイベントの index, その予約時刻]。
  const seekChannel = (arr: number[]): [number, number] => {
    let t = 0;
    let i = 0;
    while (i + 1 < arr.length && t + arr[i + 1] * beatSec <= offset) {
      t += arr[i + 1] * beatSec;
      i += 2;
    }
    if (i + 1 >= arr.length) return [arr.length, now];
    const dur = arr[i + 1] * beatSec;
    if (t >= offset) return [i, now];
    // イベントの途中：このイベントは飛ばし、次のイベントの開始に合わせる。
    return [i + 2, now + (t + dur - offset)];
  };
  const [melIdx, melNext] = seekChannel(song.melody);
  const [harIdx, harNext] = seekChannel(song.harmony);
  const [basIdx, basNext] = seekChannel(song.bass);
  const [drmIdx, drmNext] = seekChannel(song.drums);
  illitMelIdx = melIdx;
  illitMelNext = melNext;
  illitHarIdx = harIdx;
  illitHarNext = harNext;
  illitBasIdx = basIdx;
  illitBasNext = basNext;
  illitDrmIdx = drmIdx;
  illitDrmNext = drmNext;
  illitLoopStart = ctx.currentTime - offset;
}

/** 原曲音源 (.b64 / 生 .opus / 分割 .b64) を fetch して Blob URL にする (キャッシュあり)。
 * 公式動画の public/official-videos/*.mp4.b64 と同じ方式。
 * .opus は Ogg コンテナのため MIME は audio/ogg。
 * 生 .opus は base64 ではないので arrayBuffer でそのまま読む
 * （.opus.b64 より約25%小さく、プッシュ上限を超える曲の回避策）。
 * 分割 .b64 は audioParts が 2 以上のとき `${audioFile}.part1` … を
 * 順に fetch して連結してからデコードする（音質は変わらない）。 */
async function getIllitAudioUrl(song: IllitSong): Promise<string | null> {
  const cached = illitAudioUrlCache.get(song.id);
  if (cached) return cached;
  if (!song.audioFile || typeof window === "undefined") return null;
  try {
    let bytes: Uint8Array<ArrayBuffer>;
    if (song.audioParts && song.audioParts > 1) {
      let b64 = "";
      for (let i = 1; i <= song.audioParts; i++) {
        const part = await fetch(versionedAudioUrl(`${song.audioFile}.part${i}`));
        if (!part.ok) return null;
        b64 += (await part.text()).trim();
      }
      const bin = atob(b64);
      bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    } else if (song.audioFile.endsWith(".opus")) {
      const res = await fetch(versionedAudioUrl(song.audioFile));
      if (!res.ok) return null;
      bytes = new Uint8Array(await res.arrayBuffer());
    } else {
      const res = await fetch(versionedAudioUrl(song.audioFile));
      if (!res.ok) return null;
      const b64 = (await res.text()).trim();
      const bin = atob(b64);
      bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    }
    const url = URL.createObjectURL(new Blob([bytes], { type: "audio/ogg; codecs=opus" }));
    illitAudioUrlCache.set(song.id, url);
    return url;
  } catch {
    return null;
  }
}

/** 原曲音源の Audio 要素を止めて破棄する (Blob URL はキャッシュに残す)。
 *  FLAC 再生中ならそちらも止める。 */
function stopIllitAudioEl(): void {
  stopIllitFlac();
  if (!illitAudioEl) return;
  try {
    illitAudioEl.pause();
  } catch {
    /* 止められなくても進む */
  }
  illitAudioEl.onended = null;
  illitRoutedAudioEls.delete(illitAudioEl);
  illitAudioEl = null;
}

/** ---- MEGA FLAC (WebAudio 再生) ---- */

// FLAC は HTMLAudioElement ではなく AudioBuffer + AudioBufferSourceNode で
// 鳴らす (decodeAudioData でデコードする。Opus 要素とは別の経路)。
// 位置は「ソース開始時のバッファ内オフセット + (ctx 現在時刻 - 開始時刻)」
// で求める。BufferSource は 1 回きりのため、シーク・一時停止・再開の
// たびに新しいソースを作り直す (バッファ自体は使い回す)。

/** FLAC の今の再生位置 (秒)。再生していないときは null。 */
function illitFlacPosition(): number | null {
  if (!illitFlacActive || !illitFlacBuffer) return null;
  if (illitFlacPausedAt != null) {
    return Math.min(Math.max(0, illitFlacPausedAt), illitFlacBuffer.duration);
  }
  const ctx = illitAudioCtx;
  if (!ctx) return null;
  return Math.min(
    illitFlacBuffer.duration,
    Math.max(0, illitFlacOffsetSec + (ctx.currentTime - illitFlacStartCtx)),
  );
}

/** FLAC の全体の長さ (秒)。プレフィックス再生中は曲の実測長さを
 *  全体の長さにする (進捗バー・シーク位置が正しくなる)。 */
function illitFlacDuration(): number {
  if (!illitFlacBuffer) return 0;
  if (!illitFlacFullReady && illitSong?.durationSec) return illitSong.durationSec;
  return illitFlacBuffer.duration;
}

/** FLAC が末尾まで到達したか。プレフィックス再生中は、DL が失敗して
 *  続きが来ない場合にだけプレフィックス末尾で曲終了扱いにする。 */
function illitFlacEnded(): boolean {
  if (!illitFlacActive || !illitFlacBuffer) return false;
  if (!illitFlacFullReady && !illitFlacDownloadFailed) return false;
  const pos = illitFlacPosition();
  return pos != null && pos >= illitFlacBuffer.duration - 0.05;
}

/** FLAC のソースだけを止める (バッファは残す。曲切り替え時は
 *  呼び出し側がキャッシュへ退避する)。 */
function stopIllitFlacSource(): void {
  const src = illitFlacSource;
  illitFlacSource = null;
  illitFlacStopping = true;
  if (src) {
    try {
      src.onended = null;
      src.stop();
    } catch {
      /* 止められなくても進む */
    }
    try {
      src.disconnect();
    } catch {
      /* なくても動く */
    }
  }
  if (illitFlacGain) {
    try {
      illitFlacGain.disconnect();
    } catch {
      /* なくても動く */
    }
    illitFlacGain = null;
    illitFlacGainRouted = false;
  }
}

/** FLAC の再生を完全に止める (曲切り替え・停止時)。今の曲以外の
 *  ダウンロードも止める (プリフェッチ済みの今の曲の DL は残す)。 */
function stopIllitFlac(): void {
  stopIllitFlacSource();
  illitFlacActive = false;
  illitFlacPausedAt = null;
  illitFlacOffsetSec = 0;
  illitFlacFullReady = false;
  illitFlacPrefixBytes = 0;
  illitFlacDownloadFailed = false;
  illitFlacPendingSeekSec = null;
  for (const [id, dl] of [...illitFlacDownloads]) {
    if (id !== illitSong?.id) {
      try {
        dl.cancel();
      } catch {
        /* なくても動く */
      }
      illitFlacDownloads.delete(id);
    }
  }
}

/** FLAC を offsetSec (秒) の位置から鳴らし始める。既存のソースは止める。 */
function startIllitFlacSource(offsetSec: number): void {
  const ctx = illitAudioCtx;
  const buf = illitFlacBuffer;
  if (!ctx || !buf || !illitFlacActive) return;
  stopIllitFlacSource();
  const offset = Math.min(Math.max(0, offsetSec), Math.max(0, buf.duration - 0.05));
  const gain = ctx.createGain();
  gain.gain.value = illitVolume * illitCurrentFadeFactor();
  gain.connect(illitFxDestination(ctx));
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(gain);
  illitFlacStopping = false;
  src.onended = () => {
    // 手動停止・シーク・曲切り替えによる onended は無視する。
    // 曲の末尾まで到達したときだけ次の処理へ進む。
    if (illitFlacStopping || illitFlacSource !== src) return;
    if (illitSong == null || illitTimer == null || illitSuspended) return;
    if (illitFlacEnded()) onIllitAudioEnded();
  };
  illitFlacGain = gain;
  illitFlacSource = src;
  illitFlacOffsetSec = offset;
  illitFlacStartCtx = ctx.currentTime;
  illitFlacPausedAt = null;
  try {
    src.start(0, offset);
  } catch {
    /* 開始できなければ tick のフォールバックに任せる */
  }
  emitIllitPlayerProgress();
}

/** FLAC を一時停止する (位置を残す。/games 進入時)。 */
function pauseIllitFlac(): void {
  if (!illitFlacActive) return;
  const pos = illitFlacPosition();
  stopIllitFlacSource();
  illitFlacPausedAt = pos ?? 0;
}

/** FLAC を止めた位置から鳴らし直す (/games 離脱時・ジェスチャ時)。 */
function resumeIllitFlac(): void {
  if (!illitFlacActive || illitFlacPausedAt == null) return;
  const pos = illitFlacPausedAt;
  startIllitFlacSource(pos);
}

/** FLAC を指定位置 (秒) へシークする。プレフィックスの範囲外への
 *  シークは、全バッファ到着まで予約だけして待つ。 */
function seekIllitFlacTo(sec: number): void {
  if (!illitFlacActive || !illitFlacBuffer) return;
  const bufDur = illitFlacBuffer.duration;
  if (!illitFlacFullReady && sec > bufDur - 0.05) {
    illitFlacPendingSeekSec = Math.min(
      Math.max(0, sec),
      Math.max(0, (illitSong?.durationSec ?? bufDur) - 0.05),
    );
    return;
  }
  const target = Math.min(Math.max(0, sec), Math.max(0, bufDur - 0.05));
  if (illitFlacPausedAt != null) {
    illitFlacPausedAt = target;
    return;
  }
  startIllitFlacSource(target);
}

/** FLAC の進捗通知 (ミニプレイヤー・Media Session 用)。Audio 要素の
 *  timeupdate が無いため illitTick から呼ぶ。250ms に 1 回まで。 */
function emitIllitFlacProgress(): void {
  if (!illitFlacActive) return;
  const now = Date.now();
  if (now - illitFlacLastProgressEmit < 250) return;
  illitFlacLastProgressEmit = now;
  emitIllitPlayerProgress();
}

/** 原曲音源の Audio 要素を再生する。play() は読み込み完了後の非同期
 * 呼び出しになるため、自動再生制限で失敗することがある (初回読み込み
 * 直後・リロード復帰時など)。失敗を握りつぶすだけだと、タイマーは
 * 回ったまま無音で「再生中」表示になり、キューも進まなくなるため、
 * 失敗したら illitAudioBlocked を立て、次ジェスチャで resumeOnGesture
 * が再試行する。成功したらフラグを下ろす。 */
function playIllitAudioEl(el: HTMLAudioElement): void {
  try {
    const p = el.play();
    if (p && typeof p.catch === "function") {
      p.then(() => {
        if (illitAudioEl === el && illitAudioBlocked) {
          illitAudioBlocked = false;
          emitIllitPlayer();
        }
      }).catch(() => {
        if (illitAudioEl === el && !illitAudioBlocked) {
          illitAudioBlocked = true;
          emitIllitPlayer();
        }
      });
    }
  } catch {
    if (illitAudioEl === el && !illitAudioBlocked) {
      illitAudioBlocked = true;
      emitIllitPlayer();
    }
  }
}

/** FLAC のバッファを差し替える (プレフィックス→フル、プレフィックスの拡大)。
 *  同じ位置・同じ音量で 80ms クロスフェードするため、切り替えは聞こえない
 *  (中身は同じマスターのため位相も一致する)。一時停止中は音を出さず
 *  バッファだけ差し替える。シーク予約が新しいバッファの範囲内なら適用する。 */
function swapIllitFlacBuffer(nextBuf: AudioBuffer, fullReady: boolean): void {
  const ctx = illitAudioCtx;
  if (!ctx || !illitFlacBuffer) return;
  const pos = illitFlacPausedAt ?? illitFlacPosition() ?? 0;
  const wasPaused = illitFlacPausedAt != null;
  const oldSrc = illitFlacSource;
  const oldGain = illitFlacGain;
  const offset = Math.min(Math.max(0, pos), Math.max(0, nextBuf.duration - 0.05));
  if (wasPaused) {
    illitFlacBuffer = nextBuf;
    illitFlacFullReady = fullReady;
    illitFlacPausedAt = offset;
    if (illitFlacPendingSeekSec != null && illitFlacPendingSeekSec <= nextBuf.duration - 0.05) {
      illitFlacPausedAt = illitFlacPendingSeekSec;
      illitFlacPendingSeekSec = null;
    }
    return;
  }
  const gain = ctx.createGain();
  gain.gain.value = 0;
  gain.connect(illitFxDestination(ctx));
  const src = ctx.createBufferSource();
  src.buffer = nextBuf;
  src.connect(gain);
  const now = ctx.currentTime;
  gain.gain.setValueAtTime(0, now);
  gain.gain.linearRampToValueAtTime(illitVolume * illitCurrentFadeFactor(), now + 0.08);
  if (oldGain) {
    try {
      oldGain.gain.setValueAtTime(oldGain.gain.value, now);
      oldGain.gain.linearRampToValueAtTime(0, now + 0.08);
    } catch {
      /* なくても動く */
    }
  }
  illitFlacStopping = false;
  src.onended = () => {
    if (illitFlacStopping || illitFlacSource !== src) return;
    if (illitSong == null || illitTimer == null || illitSuspended) return;
    if (illitFlacEnded()) onIllitAudioEnded();
  };
  illitFlacGain = gain;
  illitFlacSource = src;
  illitFlacBuffer = nextBuf;
  illitFlacFullReady = fullReady;
  illitFlacOffsetSec = offset;
  illitFlacStartCtx = now;
  illitFlacPausedAt = null;
  if (illitFlacPendingSeekSec != null) {
    const seek = illitFlacPendingSeekSec;
    illitFlacPendingSeekSec = null;
    if (seek <= nextBuf.duration - 0.05) seekIllitFlacTo(seek);
    else illitFlacPendingSeekSec = seek;
  }
  try {
    src.start(0, offset);
  } catch {
    /* 開始できなければ tick のフォールバックに任せる */
  }
  window.setTimeout(() => {
    try {
      oldSrc?.stop();
    } catch {
      /* なくても動く */
    }
    try {
      oldSrc?.disconnect();
    } catch {
      /* なくても動く */
    }
    try {
      oldGain?.disconnect();
    } catch {
      /* なくても動く */
    }
  }, 120);
  emitIllitPlayerProgress();
}

/** プレフィックス再生中に、到着した分だけプレフィックスを広げる。
 *  到着量がデコード済みの 2 倍 (かつ +4MiB 以上) になったら
 *  デコードし直してクロスフェードで差し替える。 */
async function growIllitFlacPrefix(song: IllitSong, dl: MegaFlacDownload, gen: number): Promise<void> {
  const ctx = illitAudioCtx;
  if (!ctx) return;
  while (
    gen === illitFlacLoadGen &&
    illitSong?.id === song.id &&
    illitFlacActive &&
    !illitFlacFullReady
  ) {
    const downloaded = dl.plainDownloaded();
    const decoded = illitFlacPrefixBytes;
    if (
      downloaded < dl.total() &&
      downloaded >= decoded * 2 &&
      downloaded - decoded >= ILLIT_FLAC_PREFIX_GROW_BYTES
    ) {
      try {
        const prefix = dl.plainPrefix(downloaded);
        const buf = await ctx.decodeAudioData(prefix.slice().buffer as ArrayBuffer);
        if (
          gen !== illitFlacLoadGen ||
          illitSong?.id !== song.id ||
          !illitFlacActive ||
          illitFlacFullReady
        ) {
          return;
        }
        illitFlacPrefixBytes = downloaded;
        swapIllitFlacBuffer(buf, false);
      } catch {
        // 拡大デコード失敗 → そのまま今のプレフィックスで続ける。
      }
    }
    await illitSleep(500);
  }
}

/** FLAC の全 DL 完了時の処理: フルバッファにデコードして差し替え、
 *  キャッシュに入れる。プレフィックス再生が始まる前に終わった場合は
 *  そのままフルで再生開始する。 */
async function finishIllitFlacDownload(song: IllitSong, dl: MegaFlacDownload, gen: number): Promise<void> {
  let plain: Uint8Array;
  try {
    plain = await dl.done;
  } catch {
    if (gen === illitFlacLoadGen && illitSong?.id === song.id) illitFlacDownloadFailed = true;
    return;
  }
  if (gen !== illitFlacLoadGen || illitSong?.id !== song.id) return;
  const ctx = illitAudioCtx;
  if (!ctx) return;
  try {
    const full = await ctx.decodeAudioData(plain.slice().buffer as ArrayBuffer);
    if (gen !== illitFlacLoadGen || illitSong?.id !== song.id) return;
    cacheIllitFlacBuffer(song.id, full);
    illitFlacDownloads.delete(song.id);
    if (illitFlacActive && illitFlacBuffer) {
      swapIllitFlacBuffer(full, true);
    } else if (illitSong?.id === song.id && !illitFlacActive) {
      // まだ何も鳴っていない (プレフィックス失敗時など) → フルで開始。
      illitFlacBuffer = full;
      illitFlacFullReady = true;
      illitFlacPrefixBytes = plain.length;
      illitAudioQuality = resolveAudioSource(song).qualityLabel;
      illitFlacActive = true;
      const seekSec =
        illitPendingSeek && illitPendingSeek.songId === song.id
          ? illitPendingSeek.positionSec
          : null;
      if (illitPendingSeek && illitPendingSeek.songId === song.id) illitPendingSeek = null;
      if (illitSuspended) {
        illitFlacPausedAt = seekSec ?? 0;
      } else {
        startIllitFlacSource(seekSec ?? 0);
      }
      emitIllitPlayer();
    }
    maybePrefetchIllitNext();
  } catch {
    illitFlacDownloads.delete(song.id);
    // フルデコード失敗。プレフィックス再生中ならそのまま続ける。
    // そうでなければ呼び出し側が Opus へフォールバックする。
  }
}

/** FLAC をストリーミング再生する (プレフィックス→フル)。
 *  再生開始できたら true、FLAC が使えなかったら false
 *  (呼び出し側は Opus にフォールバックする)。 */
async function playIllitFlacStreaming(
  song: IllitSong,
  entry: MegaFlacEntry,
  gen: number,
): Promise<boolean> {
  const ctx = ensureIllitAudio();
  if (!ctx) return false;
  let dl = illitFlacDownloads.get(song.id);
  if (!dl) {
    illitFlacDownloadFailed = false;
    dl = startMegaFlacDownload(entry);
    illitFlacDownloads.set(song.id, dl);
  }
  // 全 DL の完了を別途走らせる (フル到着時の差し替え用)。
  void finishIllitFlacDownload(song, dl, gen);
  const seekSec =
    illitPendingSeek && illitPendingSeek.songId === song.id ? illitPendingSeek.positionSec : null;
  // プレフィックスの初回到着を待つ (100ms 間隔・最大 90 秒)。
  const deadline = Date.now() + ILLIT_FLAC_FIRST_PREFIX_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (gen !== illitFlacLoadGen || illitSong?.id !== song.id) return false;
    if (illitFlacActive && illitSong?.id === song.id) return true;
    if (dl.failed()) return false;
    if (dl.plainDownloaded() >= ILLIT_FLAC_FIRST_PREFIX_BYTES) {
      try {
        const prefix = dl.plainPrefix(ILLIT_FLAC_FIRST_PREFIX_BYTES);
        const buf = await ctx.decodeAudioData(prefix.slice().buffer as ArrayBuffer);
        if (gen !== illitFlacLoadGen || illitSong?.id !== song.id) return false;
        // リロード復帰のシーク位置がプレフィックスの範囲外なら、
        // プレフィックス再生は始めずフル到着を待つ
        // (finishIllitFlacDownload が illitPendingSeek を適用する)。
        if (seekSec != null && seekSec > buf.duration - 0.05) {
          break;
        }
        illitFlacBuffer = buf;
        illitFlacPrefixBytes = ILLIT_FLAC_FIRST_PREFIX_BYTES;
        illitFlacFullReady = false;
        illitAudioQuality = resolveAudioSource(song).qualityLabel;
        illitFlacActive = true;
        if (illitPendingSeek && illitPendingSeek.songId === song.id) illitPendingSeek = null;
        if (illitSuspended) {
          // /games 進入中に読み込みが終わった場合：ここで鳴らさない。
          illitFlacPausedAt = seekSec ?? 0;
        } else {
          startIllitFlacSource(seekSec ?? 0);
        }
        emitIllitPlayer();
        void growIllitFlacPrefix(song, dl, gen);
        return true;
      } catch {
        // プレフィックスのデコード失敗 → 全 DL 待ちに切り替える。
        break;
      }
    }
    await illitSleep(100);
  }
  // プレフィックス再生できなかった場合: 全 DL の完了を待つ。
  try {
    await dl.done;
  } catch {
    return false;
  }
  const t1 = Date.now() + 5000;
  while (Date.now() < t1) {
    if (gen !== illitFlacLoadGen || illitSong?.id !== song.id) return false;
    if (illitFlacActive && illitSong?.id === song.id) return true;
    if (dl.failed()) return false;
    await illitSleep(100);
  }
  return illitFlacActive && illitSong?.id === song.id;
}

/** 次の曲を先読みする (キュー再生時のみ)。今の曲のフル読み込みが
 *  終わってから始める (MEGA の ~2MB/s を今の曲と分け合わないため)。
 *  FLAC は DL＋全デコードまで済ませてキャッシュに置き、
 *  Opus は Blob URL と Audio 要素まで作っておく (ギャップレス /
 *  クロスフェードでそのまま再生できる)。失敗は無視する
 *  (本番の読み込みで再試行する)。
 *  音質が data-saver / auto (回線が細い) のときは FLAC を落とさず、
 *  Opus の先読みも曲の終わり近く (illitTick の force) まで遅らせる。 */
function maybePrefetchIllitNext(opts?: { force?: boolean }): void {
  if (illitMode !== "queue" || illitTimer == null || illitUserStopped) return;
  const nextId = getIllitNextSongId();
  if (!nextId || nextId === illitSong?.id) return;
  const next = getIllitSong(nextId);
  if (!next.audioFile) return;
  const resolved = resolveAudioSource(next);
  const useFlac = !!resolved.megaEntry && shouldUseMegaFlac();
  if (
    illitPrefetchLastAttempt?.songId === nextId &&
    Date.now() - illitPrefetchLastAttempt.atMs < 60_000 &&
    !illitFlacBufferCache.has(nextId) &&
    illitPreparedNextEl?.songId !== nextId
  ) {
    return;
  }
  if (!useFlac) {
    if (illitPreparedNextEl?.songId === nextId) return;
    if (illitPrefetchInFlightId === nextId) return;
    // 音質を落とす設定のときは、終わり近くまで先読みしない (通信量節約)。
    if (!opts?.force && getMusicPlaybackSettings().quality !== "lossless") return;
    illitPrefetchInFlightId = nextId;
    illitPrefetchLastAttempt = { songId: nextId, atMs: Date.now() };
    void getIllitAudioUrl(next)
      .then((url) => {
        if (!url || typeof Audio === "undefined") return;
        if (getIllitNextSongId() !== nextId) return;
        if (illitPreparedNextEl?.songId === nextId) return;
        discardIllitPreparedNext();
        const el = new Audio(url);
        el.preload = "auto";
        el.volume = 0;
        illitPreparedNextEl = { songId: nextId, el };
      })
      .catch(() => {})
      .finally(() => {
        if (illitPrefetchInFlightId === nextId) illitPrefetchInFlightId = null;
      });
    return;
  }
  if (illitFlacBufferCache.has(nextId)) return;
  if (illitFlacDownloads.has(nextId)) return;
  const curId = illitSong?.id;
  const entry = resolved.megaEntry;
  if (!entry) return;
  illitPrefetchLastAttempt = { songId: nextId, atMs: Date.now() };
  const dl = startMegaFlacDownload(entry);
  illitFlacDownloads.set(nextId, dl);
  void (async () => {
    try {
      const plain = await dl.done;
      if (illitSong?.id !== curId && illitSong?.id !== nextId) return;
      const ctx = illitAudioCtx;
      if (!ctx) return;
      const full = await ctx.decodeAudioData(plain.slice().buffer as ArrayBuffer);
      cacheIllitFlacBuffer(nextId, full);
    } catch {
      /* 先読み失敗は無視 (本番の読み込みで再試行する) */
    } finally {
      illitFlacDownloads.delete(nextId);
    }
  })();
}

/** 次の曲がクロスフェードで即再生できる状態か (先読み完了済みか)。
 *  準備できていなければクロスフェードせず、曲終わりの通常送りに任せる
 *  (旧曲だけフェードアウトして無音の間が空く方が悪いため)。 */
function isIllitNextReadyForCrossfade(next: IllitSong): boolean {
  if (!next.audioFile) return false;
  const resolved = resolveAudioSource(next);
  if (resolved.megaEntry && shouldUseMegaFlac()) {
    return illitFlacBufferCache.has(next.id);
  }
  return illitAudioUrlCache.has(next.id) || illitPreparedNextEl?.songId === next.id;
}

/** クロスフェード開始の判定 (illitTick から呼ぶ)。キュー再生で次の曲が
 *  決まっていて先読み済みのときだけ、残り時間が設定秒数以下になったら
 *  旧曲デッキをフェードアウト側へ切り離して次曲を頭から始める。
 *  リピート1曲・シングル (1曲ループ)・自動再生への接続・シンセ曲は対象外。 */
function maybeStartIllitCrossfade(): void {
  const settings = getMusicPlaybackSettings();
  if (settings.crossfadeSec <= 0 || illitCrossfade) return;
  if (illitMode !== "queue" || illitRepeat === "one") return;
  if (illitTimer == null || illitSuspended || illitUserStopped) return;
  const song = illitSong;
  if (!song?.audioFile || illitAudioFailed) return;
  const nextId = getIllitNextSongId();
  if (!nextId || nextId === song.id) return;
  const next = getIllitSong(nextId);
  if (!isIllitNextReadyForCrossfade(next)) return;
  const cur = illitCurrentPosition();
  if (!cur || cur.durationSec <= 0) return;
  const remaining = cur.durationSec - cur.positionSec;
  // 短い曲では曲長の 4 割までに抑える。
  const effSec = Math.min(settings.crossfadeSec, cur.durationSec * 0.4);
  if (effSec < 0.5 || remaining > effSec || remaining < 0.35) return;
  // 一時停止・自動再生ブロック中は始めない。
  if (illitFlacActive && illitFlacPausedAt != null) return;
  if (!illitFlacActive && illitAudioEl?.paused) return;
  // 旧曲デッキを切り離す (loadIllitSong の停止処理に巻き込まれないように)。
  let tail: IllitCrossfadeTail | null = null;
  if (illitFlacActive && illitFlacSource && illitFlacGain) {
    tail = { kind: "flac", src: illitFlacSource, gain: illitFlacGain };
    tail.src.onended = null;
    illitFlacSource = null;
    illitFlacGain = null;
    illitFlacGainRouted = false;
    illitFlacActive = false;
    illitFlacPausedAt = null;
  } else if (illitAudioEl) {
    tail = { kind: "opus", el: illitAudioEl };
    tail.el.onended = null;
    illitAudioEl = null;
  }
  if (!tail) return;
  illitCrossfade = { tail, startedAtMs: Date.now(), durSec: remaining };
  // 旧曲は最後まで聴いた扱いにする (次は頭から)。
  clearIllitResumePosition(song.id);
  illitCrossfadeAdvanceDepth += 1;
  let advanced = false;
  try {
    advanced = advanceIllitQueue();
  } finally {
    illitCrossfadeAdvanceDepth -= 1;
  }
  if (!advanced) {
    // 次曲が決まっていた以上ここには来ない想定。来たら旧曲を止めて通常終了へ。
    cancelIllitCrossfade();
    onIllitAudioEnded();
    return;
  }
  applyIllitDeckVolumes();
  emitIllitPlayer();
}

/** クロスフェードの進行 (illitTick から呼ぶ)。完了したら旧曲を破棄する。 */
function updateIllitCrossfade(): void {
  if (!illitCrossfade) {
    maybeStartIllitCrossfade();
    return;
  }
  if ((illitCrossfadeProgress() ?? 1) >= 1) {
    stopIllitCrossfadeTail(illitCrossfade.tail);
    illitCrossfade = null;
    applyIllitDeckVolumes();
    return;
  }
  applyIllitDeckVolumes();
}

/** 原曲音源の再生を開始する (非同期)。読み込みに失敗したら
 * illitAudioFailed を立て、illitTick がシンセにフォールバックする。 */
async function startIllitAudioEl(song: IllitSong): Promise<void> {
  stopIllitAudioEl();
  illitAudioFailed = false;
  illitAudioQuality = null;
  illitFlacLoadGen += 1;
  const gen = illitFlacLoadGen;
  if (typeof window === "undefined" || typeof Audio === "undefined") {
    illitAudioFailed = true;
    return;
  }
  if (!song.audioFile) return;
  const ctx = ensureIllitAudio();
  if (!ctx) return;
  const resolved = resolveAudioSource(song);
  // FLAC: まずキャッシュを当てる (プリフェッチ済み・直前に再生した曲)。
  if (resolved.megaEntry && shouldUseMegaFlac()) {
    const cached = illitFlacBufferCache.get(song.id);
    if (cached) {
      illitFlacBuffer = cached;
      illitFlacPrefixBytes = resolved.megaEntry.size;
      illitFlacFullReady = true;
      illitAudioQuality = resolved.qualityLabel;
      illitFlacActive = true;
      const seekSec =
        illitPendingSeek && illitPendingSeek.songId === song.id ? illitPendingSeek.positionSec : null;
      if (illitPendingSeek && illitPendingSeek.songId === song.id) illitPendingSeek = null;
      if (illitSuspended) {
        // /games 進入中に読み込みが終わった場合：ここで鳴らさない。
        illitFlacPausedAt = seekSec ?? 0;
      } else {
        startIllitFlacSource(seekSec ?? 0);
      }
      emitIllitPlayer();
      maybePrefetchIllitNext();
      return;
    }
    // FLAC があれば FLAC を優先。プレフィックスから再生開始する
    // (全 DL 待ちはしない。45MB の曲で 20 秒以上かかるため)。
    const ok = await playIllitFlacStreaming(song, resolved.megaEntry, gen);
    if (gen !== illitFlacLoadGen || illitSong?.id !== song.id) return;
    if (ok) return;
    // FLAC が失敗したら Opus へフォールバックする
    // (Opus も無ければ getIllitAudioUrl が null を返してシンセへ)。
  }
  // Opus: 全文取得は変わらない (平均 3MB ほどで、b64 デコードは数十 ms
  // のため、ボトルネックは MEGA FLAC ほどではない)。
  const url = await getIllitAudioUrl(song);
  // 読み込み中に曲が変わっていたら破棄する。
  if (gen !== illitFlacLoadGen || !url || illitSong?.id !== song.id) {
    if (!url) illitAudioFailed = true;
    return;
  }
  // 先読み済みの要素があればそのまま使う (ギャップレス)。
  let el: HTMLAudioElement;
  if (illitPreparedNextEl?.songId === song.id) {
    el = illitPreparedNextEl.el;
    illitPreparedNextEl = null;
  } else {
    el = new Audio(url);
  }
  el.preload = "auto";
  el.volume = illitVolume * illitCurrentFadeFactor();
  // EQ / 均一化が有効なときだけ WebAudio チェーンを通す。
  if (isMusicFxEnabled()) routeIllitAudioElThroughFx(el);
  // 進捗の購読者へ通知する (ミニプレイヤーの timeupdate 駆動用)。
  el.addEventListener("timeupdate", emitIllitPlayerProgress);
  el.addEventListener("loadedmetadata", emitIllitPlayerProgress);
  el.addEventListener("seeked", emitIllitPlayerProgress);
  el.addEventListener("pause", emitIllitPlayerProgress);
  el.addEventListener("play", emitIllitPlayerProgress);
  el.addEventListener("ended", emitIllitPlayerProgress);
  el.onended = () => {
    if (illitSong?.id === song.id) onIllitAudioEnded();
  };
  // デコード失敗 (壊れた音源ファイル等) の対策: 何もしないと
  // ended が来ずキューが無音のまま止まるため、失敗フラグを立てて
  // illitTick のフォールバック (シンセ／次の曲へ) に落とす。
  el.onerror = () => {
    if (illitSong?.id === song.id) illitAudioFailed = true;
  };
  illitAudioQuality = "Opus";
  illitAudioEl = el;
  // リロード復帰のシーク位置があれば適用する (読み込み中なら完了後に)。
  if (illitPendingSeek && illitPendingSeek.songId === song.id) {
    const seekSec = illitPendingSeek.positionSec;
    illitPendingSeek = null;
    const applySeek = () => {
      const cur = illitAudioEl;
      if (!cur || illitSong?.id !== song.id) return;
      try {
        if (Number.isFinite(cur.duration) && cur.duration > 0) {
          cur.currentTime = Math.min(Math.max(0, seekSec), Math.max(0, cur.duration - 0.5));
        }
      } catch {
        /* シークできなくても頭から鳴る */
      }
    };
    if (el.readyState >= 1) applySeek();
    else el.addEventListener("loadedmetadata", applySeek, { once: true });
  }
  // /games 進入中に読み込みが終わった場合：ここで鳴らさない。
  // resumeIllitBgm が離れたときに止めた位置から鳴らす。
  if (illitSuspended) return;
  playIllitAudioEl(el);
  emitIllitPlayer();
  maybePrefetchIllitNext();
}

/** 原曲音源を最初から再生し直す (リピート / ループ用)。
 * 一時停止中 (/games) は鳴らさない。 */
function restartIllitAudioEl(): void {
  if (illitFlacActive) {
    if (illitSuspended) return;
    seekIllitFlacTo(0);
    return;
  }
  if (!illitAudioEl || illitSuspended) return;
  try {
    illitAudioEl.currentTime = 0;
    playIllitAudioEl(illitAudioEl);
  } catch {
    /* 再生できなくても進む */
  }
}

/** 原曲音源が 1 曲終わったときの処理。illitTick のループ終了部と
 * 同じ規則 (リピート one → 最初から、ループ数到達 → 次の曲へ)。 */
function onIllitAudioEnded(): void {
  const song = illitSong;
  if (!song || illitTimer == null || illitSuspended) return;
  if (illitMode === "queue") {
    illitLoopCount++;
    if (illitRepeat === "one") {
      illitLoopCount = 0;
      restartIllitAudioEl();
    } else if (illitLoopCount >= illitSongLoops(song)) {
      illitLoopCount = 0;
      // 曲が最後まで終わったのでレジューム位置を消す (次は頭から)。
      clearIllitResumePosition(song.id);
      if (!advanceIllitQueue()) {
        // キュー終了。設定 BGM がオンなら設定の曲に戻る。
        const enabled = getIllitBgmEnabled();
        stopIllitBgm();
        if (!illitUserStopped && enabled) startIllitBgm(getIllitBgmSong());
        return;
      }
    } else {
      restartIllitAudioEl();
    }
  } else {
    restartIllitAudioEl();
  }
  emitIllitPlayer();
}

/** 曲をロードして予約位置を初期化する (タイマーは触らない)。
 * audioFile がある曲は原曲音源の再生も開始する (非同期)。
 * シンセの予約位置も初期化しておく (音源の読み込み失敗時の
 * フォールバック用。illitTick は音源がある間はシンセを鳴らさない)。
 * 曲を選んだときは必ず頭から (fromStart)。一時停止からの再開だけが
 * 記憶した再生位置を使う (fromStart なしのとき)。 */
function loadIllitSong(song: IllitSong, startTime: number, opts?: { fromStart?: boolean }): void {
  // 手動の曲切り替えではクロスフェードを打ち切る (自身の送りは除く)。
  if (illitCrossfadeAdvanceDepth === 0) cancelIllitCrossfade();
  // 先読み要素が次の曲のものでなければ捨てる。
  if (illitPreparedNextEl && illitPreparedNextEl.songId !== song.id) discardIllitPreparedNext();
  // 2026-11-29 日次 #15: 直前の曲のデコード済み FLAC バッファをキャッシュに
  // 退避する (全ファイル分デコード済みのときだけ)。従来は illitSong = song
  // の代入後に `illitSong.id !== song.id` を判定していたため常に false の
  // 到達不能な分岐だった。旧曲 id を先に変数へ退避してから代入する。
  const prevSong = illitSong;
  illitSong = song;
  illitAudioFailed = false;
  illitAudioBlocked = false;
  // 別の曲に変わったら、前の曲のシーク予約は破棄する。
  if (illitPendingSeek && illitPendingSeek.songId !== song.id) illitPendingSeek = null;
  resetIllitIndices(startTime);
  // シンセ曲はエンジンを先読みしておく (原曲音源の曲は読まない)。
  if (!song.audioFile) void ensureIllitSynth().catch(() => {});
  // 直前の曲のデコード済み FLAC バッファをキャッシュに退避する
  // (全ファイル分デコード済みのときだけ)。曲戻し・再タップが即再生になる。
  if (illitFlacBuffer && illitFlacFullReady && prevSong && prevSong.id !== song.id) {
    cacheIllitFlacBuffer(prevSong.id, illitFlacBuffer);
  }
  stopIllitAudioEl();
  if (song.audioFile) {
    void startIllitAudioEl(song);
  }
  if (opts?.fromStart) {
    // 頭から聴き直すので、古い記憶位置は捨てる (次の一時停止→再生で
    // 途中から戻ってしまうのを防ぐ)。
    clearIllitResumePosition(song.id);
  } else {
    applyIllitResumePosition();
  }
}

/** キューの次の曲へ進む。進めたら true、もう次がなければ false。 */
function advanceIllitQueue(): boolean {
  if (illitOrderPos + 1 < illitOrder.length) {
    illitOrderPos++;
    illitLoopCount = 0;
    const next = getIllitSong(illitQueue[illitOrder[illitOrderPos]]);
    const ctx = illitAudioCtx;
    loadIllitSong(next, ctx ? Math.max(ctx.currentTime + 0.02, illitMelNext) : 0, { fromStart: true });
    saveCurrentIllitQueueSnapshot();
    return true;
  }
  if (illitRepeat === "all") {
    if (illitShuffle) {
      illitOrder = shuffleIllitOrder(illitQueue.length);
    }
    illitOrderPos = 0;
    illitLoopCount = 0;
    const next = getIllitSong(illitQueue[illitOrder[0]]);
    const ctx = illitAudioCtx;
    loadIllitSong(next, ctx ? Math.max(ctx.currentTime + 0.02, illitMelNext) : 0, { fromStart: true });
    saveCurrentIllitQueueSnapshot();
    return true;
  }
  // キュー終了。自動再生がオンなら、最後の曲をシードにした
  // 自動再生キューを作って続ける (P0-10。既定オン)。
  if (tryStartIllitAutoplay(illitSong)) return true;
  return false;
}

// ---- 自動再生 (P0-10。シンプル版。追加のみ) ----
// キューが終わった後、最後の曲と同じアーティスト → 人気曲で
// 20 曲程度のキューを作って再生を続ける。既定オンで、
// localStorage (xcord:music:autoplay) でオフにできる。
// ユーザーが明示的に停止した後 (illitUserStopped) は自動再生しない。

const MUSIC_AUTOPLAY_KEY = "xcord:music:autoplay";
const MUSIC_AUTOPLAY_COUNT = 20;

/** 自動再生のオン/オフ (既定オン)。 */
export function loadMusicAutoplayEnabled(): boolean {
  try {
    if (typeof window === "undefined" || typeof localStorage === "undefined") return true;
    return localStorage.getItem(MUSIC_AUTOPLAY_KEY) !== "0";
  } catch {
    return true;
  }
}

export function setMusicAutoplayEnabled(on: boolean): void {
  try {
    if (typeof window !== "undefined" && typeof localStorage !== "undefined") {
      localStorage.setItem(MUSIC_AUTOPLAY_KEY, on ? "1" : "0");
    }
  } catch {
    /* 保存できなくても動く */
  }
  if (!on) {
    illitAutoplayActive = false;
    illitAutoplayQueueIds = [];
  }
  emitIllitPlayer();
}

/** 曲 id → アーティスト (エンジンが既に import している各 Bgm 配列から作る)。 */
function illitAutoplayArtistOf(id: string): string | null {
  const lists: [IllitSong[], string][] = [
    [ILLIT_SONGS, "illit"],
    [AESPA_SONGS, "aespa"],
    [H2H_SONGS, "h2h"],
    [IVE_SONGS, "ive"],
    [NEWJEANS_SONGS, "newjeans"],
    [ICHIJO_YUU_SONGS, "ichijo-yuu"],
    [VAUNDY_SONGS, "vaundy"],
    [AYUMU_IMAZU_SONGS, "ayumu-imazu"],
    [MRS_GREEN_APPLE_SONGS, "mrs-green-apple"],
    [MILK_SONGS, "milk"],
    [BEFIRST_SONGS, "befirst"],
    [XG_SONGS, "xg"],
    [AE_GROUP_SONGS, "ae-group"],
    [HANA_SONGS, "hana"],
    [GENIN_SONGS, "genin"],
    [TWS_SONGS, "tws"],
    [ISSUE_SONGS, "issue"],
    [TWICE_SONGS, "twice"],
    [ATEEZ_SONGS, "ateez"],
    [A2O_SONGS, "a2o"],
    [NEWS_SONGS, "news"],
    [YENA_SONGS, "yena"],
    [YOASOBI_SONGS, "yoasobi"],
    [RIIZE_SONGS, "riize"],
    [LESSERA_SONGS, "lessera"],
    [KINGNU_SONGS, "kingnu"],
    [HIGEDAN_SONGS, "higedan"],
    [INMUKING_SONGS, "inmuking"],
    [KIIIKIII_SONGS, "kiiikiii"],
  ];
  for (const [songs, artist] of lists) {
    if (songs.some((s) => s.id === id)) return artist;
  }
  return null;
}

/** 自動再生キューを作る (同じアーティスト → 同じアルバム → 人気曲 → その他)。 */
function buildIllitAutoplayQueue(seedSong: IllitSong): IllitSongId[] {
  const artist = illitAutoplayArtistOf(seedSong.id);
  const popularIds: IllitSongId[] = [
    "magnetic",
    "aespa-supernova",
    "h2h-iconic-heart",
    "ive-looks-can-kill",
    "twice-what-is-love",
    "newjeans-how-sweet",
    "lucky-girl-syndrome",
    "aespa-whiplash",
    "h2h-focus",
    "ive-bang-bang",
    "twice-fancy",
    "newjeans-super-shy",
    "kingnu-hakujitsu",
    "vaundy-kaiju-no-hanauta",
    "higedan-pretender",
  ];
  const out: IllitSongId[] = [];
  const used = new Set<string>([seedSong.id]);
  const push = (song: IllitSong | undefined) => {
    if (!song || used.has(song.id) || out.length >= MUSIC_AUTOPLAY_COUNT) return;
    if (!song.audioFile && !hasIllitSynthData(song)) return;
    used.add(song.id);
    out.push(song.id);
  };
  if (artist) {
    for (const s of ALL_BGM_SONGS) {
      if (illitAutoplayArtistOf(s.id) === artist) push(s);
    }
    for (const s of ALL_BGM_SONGS) {
      if (illitAutoplayArtistOf(s.id) === artist && s.album === seedSong.album) push(s);
    }
  }
  for (const id of popularIds) push(ALL_BGM_SONGS.find((s) => s.id === id));
  for (const s of ALL_BGM_SONGS) push(s);
  return out;
}

/** 今のキューが自動再生で作られたものかどうか (UI の表示用)。
 * キューが別物に置き換わった・止まった場合は false になる。 */
let illitAutoplayActive = false;
let illitAutoplayQueueIds: IllitSongId[] = [];

export function isIllitAutoplayActive(): boolean {
  if (!illitAutoplayActive || illitQueue.length === 0) return false;
  if (illitAutoplayQueueIds.length !== illitQueue.length) return false;
  return illitAutoplayQueueIds.every((id, i) => illitQueue[i] === id);
}

/** キュー終了時に自動再生キューを作って再生する。作れたら true。 */
function tryStartIllitAutoplay(seedSong: IllitSong | null): boolean {
  if (!seedSong) return false;
  if (illitMode !== "queue") return false;
  if (illitUserStopped) return false;
  if (!loadMusicAutoplayEnabled()) return false;
  const ids = buildIllitAutoplayQueue(seedSong);
  if (ids.length === 0) return false;
  playIllitQueue(ids, 0, { fromStart: true });
  illitAutoplayActive = true;
  illitAutoplayQueueIds = [...ids];
  return true;
}

/** 再生バーに「次：○○」を出すための、次の曲の id。
 * キューの末尾でリピート all なら先頭、リピート one なら今の曲。
 * それ以外 (自動再生に任せる場合を含む) は null。 */
export function getIllitNextSongId(): IllitSongId | null {
  if (illitMode !== "queue" || illitQueue.length === 0 || !illitSong) return null;
  if (illitRepeat === "one") return illitSong.id;
  if (illitOrderPos + 1 < illitOrder.length) {
    return illitQueue[illitOrder[illitOrderPos + 1]] ?? null;
  }
  if (illitRepeat === "all" && illitOrder.length > 0) {
    return illitQueue[illitOrder[0]] ?? null;
  }
  return null;
}

// ---- 再生キュー一覧 (P1-2。追加のみ) ----
// 位置はすべて「再生順 (illitOrder) での位置」(0 起点)。
// キュー一覧 UI (MusicQueuePanel) が使う。

/** 今の再生順を返す (再生順の id 列 + 現在位置)。シングルモードの
 * ときは今の曲だけを返す。再生していないときは空。 */
export function getIllitPlaybackOrder(): {
  mode: "single" | "queue";
  ids: IllitSongId[];
  currentPos: number;
  shuffle: boolean;
  repeat: IllitRepeatMode;
} {
  if (illitMode !== "queue" || illitQueue.length === 0 || !illitSong) {
    return {
      mode: illitMode,
      ids: illitSong ? [illitSong.id] : [],
      currentPos: 0,
      shuffle: illitShuffle,
      repeat: illitRepeat,
    };
  }
  return {
    mode: "queue",
    ids: illitOrder.map((qi) => illitQueue[qi]),
    currentPos: illitOrderPos,
    shuffle: illitShuffle,
    repeat: illitRepeat,
  };
}

/** 今のキューをスナップショットに保存する (停止後も一覧を表示するため)。 */
function saveCurrentIllitQueueSnapshot(): void {
  if (illitMode !== "queue" || illitQueue.length === 0 || !illitSong) return;
  saveMusicQueueSnapshot(
    illitOrder.map((qi) => illitQueue[qi]),
    illitOrderPos,
  );
}

/** キュー内の 1 曲を動かす (fromPos → toPos。再生順での位置)。
 * 今の曲の追従もする。動かしたら true。 */
export function moveIllitQueueItem(fromPos: number, toPos: number): boolean {
  if (illitMode !== "queue" || illitQueue.length < 2) return false;
  if (
    fromPos < 0 || fromPos >= illitOrder.length ||
    toPos < 0 || toPos >= illitOrder.length || fromPos === toPos
  ) return false;
  const curQueueIdx = illitOrder[illitOrderPos];
  const [moved] = illitOrder.splice(fromPos, 1);
  illitOrder.splice(toPos, 0, moved);
  illitOrderPos = illitOrder.indexOf(curQueueIdx);
  saveCurrentIllitQueueSnapshot();
  emitIllitPlayer();
  return true;
}

/** キューから 1 曲を消す (再生順での位置)。
 * 今の曲を消したときは次の曲へ進み、末尾なら停止する。消したら true。 */
export function removeIllitQueueItem(pos: number): boolean {
  if (illitMode !== "queue" || illitQueue.length === 0) return false;
  if (pos < 0 || pos >= illitOrder.length) return false;
  if (illitOrder.length === 1) {
    stopIllitBgm(true);
    // 最後の 1 曲を消したので、残すスナップショットも消す。
    clearMusicQueueSnapshot();
    return true;
  }
  const removedQueueIdx = illitOrder[pos];
  const curQueueIdx = illitOrder[illitOrderPos];
  const removingCurrent = pos === illitOrderPos;
  const isLast = pos === illitOrder.length - 1;
  // キュー本体から抜き、再生順のインデックスを付け直す。
  illitQueue = illitQueue.filter((_, i) => i !== removedQueueIdx);
  illitOrder = illitOrder
    .filter((_, i) => i !== pos)
    .map((qi) => (qi > removedQueueIdx ? qi - 1 : qi));
  if (removingCurrent) {
    if (isLast) {
      stopIllitBgm(true);
      return true;
    }
    illitOrderPos = pos;
    illitLoopCount = 0;
    loadIllitSong(
      getIllitSong(illitQueue[illitOrder[illitOrderPos]]),
      illitStartTime(),
      { fromStart: true },
    );
  } else {
    const curQueueIdxAfter = curQueueIdx > removedQueueIdx ? curQueueIdx - 1 : curQueueIdx;
    illitOrderPos = illitOrder.indexOf(curQueueIdxAfter);
  }
  saveCurrentIllitQueueSnapshot();
  emitIllitPlayer();
  return true;
}

/** 指定の曲を「次に再生」にする (現在の曲の直後に差し込む)。
 * キューに既にあれば一度抜いてから差し込む (重複を作らない)。
 * シングルモードのときは今の曲 + 指定の曲のキューを作る
 * (今の曲は鳴らし続け、終わったら指定の曲へ進む)。 */
export function playIllitNext(id: IllitSongId): boolean {
  const song = ALL_BGM_SONGS.find((s) => s.id === id);
  if (!song || (!song.audioFile && !hasIllitSynthData(song))) return false;
  if (!illitSong) {
    playIllitQueue([id], 0, { fromStart: true });
    return true;
  }
  if (id === illitSong.id) return true;
  if (illitMode === "queue" && illitQueue.length > 0) {
    // 既にキューにある分を抜く (重複防止。現在の曲は抜かない)。
    const existingQi = illitQueue.indexOf(id);
    if (existingQi >= 0) {
      const curQueueIdx = illitOrder[illitOrderPos];
      illitQueue = illitQueue.filter((_, i) => i !== existingQi);
      illitOrder = illitOrder
        .filter((qi) => qi !== existingQi)
        .map((qi) => (qi > existingQi ? qi - 1 : qi));
      illitOrderPos = illitOrder.indexOf(
        curQueueIdx > existingQi ? curQueueIdx - 1 : curQueueIdx,
      );
    }
    const newQi = illitQueue.length;
    illitQueue.push(id);
    illitOrder.splice(illitOrderPos + 1, 0, newQi);
    saveCurrentIllitQueueSnapshot();
    emitIllitPlayer();
    return true;
  }
  // シングルモード: 今の曲 + 指定の曲のキューにする。
  // 今の曲は鳴らし続け (loadIllitSong は呼ばない)、終わったら次へ進む。
  // 現在のループが最後になるようループ回数を進めておく
  // (シンセ曲は既定 4 ループのため、そのままでは次へ進むまで 4 ループかかる)。
  illitMode = "queue";
  illitQueue = [illitSong.id, id];
  illitOrder = [0, 1];
  illitOrderPos = 0;
  illitLoopCount = Math.max(0, illitSongLoops(illitSong) - 1);
  illitUserStopped = false;
  saveCurrentIllitQueueSnapshot();
  emitIllitPlayer();
  return true;
}

/** 再生順の指定位置の曲を今すぐ再生する (キュー一覧からのタップ用)。 */
export function playIllitQueueAt(pos: number): boolean {
  if (illitMode !== "queue" || illitQueue.length === 0 || !illitSong) return false;
  if (pos < 0 || pos >= illitOrder.length) return false;
  illitOrderPos = pos;
  illitLoopCount = 0;
  loadIllitSong(
    getIllitSong(illitQueue[illitOrder[illitOrderPos]]),
    illitStartTime(),
    { fromStart: true },
  );
  saveCurrentIllitQueueSnapshot();
  emitIllitPlayer();
  return true;
}

/** 0..n-1 のシャッフル順列 (Fisher-Yates)。 */
function shuffleIllitOrder(n: number): number[] {
  const order = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = order[i];
    order[i] = order[j];
    order[j] = tmp;
  }
  return order;
}

function illitTick(): void {
  const ctx = illitAudioCtx;
  const song = illitSong;
  if (!ctx || !song || illitTimer == null) return;
  // 再生位置を定期保存する (リロード後に途中から再開するため)。
  saveIllitBgmState();
  // 一時停止中は音を出さない (音源の読み込み失敗でシンセに落ちた場合も)。
  if (illitSuspended) return;
  // 原曲音源の曲は Audio 要素が再生する (読み込み待ちを含む)。
  // 音源の読み込みに失敗したときだけシンセにフォールバックする。
  // クロスフェードの開始・進行 (開始時は illitSong が次曲に変わる)。
  updateIllitCrossfade();
  const curSong = illitSong ?? song;
  if (curSong.audioFile && !illitAudioFailed) {
    // 終わり近くでの先読み (data-saver の遅延先読み・FLAC プレフィックス中の保険)。
    const posNow = illitCurrentPosition();
    if (posNow && posNow.durationSec > 0 && posNow.durationSec - posNow.positionSec <= 75) {
      maybePrefetchIllitNext({ force: true });
    }
    // FX チェーン経由のとき AudioContext が止まると無音になるため再開を試みる。
    if (
      isMusicFxEnabled() &&
      ctx.state === "suspended" &&
      Date.now() - illitFxResumeLastTry > 2000
    ) {
      illitFxResumeLastTry = Date.now();
      void ctx.resume();
    }
    // ended イベントの取りこぼし対策: 終了していたら同じ処理をする。
    if (illitAudioEl && illitAudioEl.ended) onIllitAudioEnded();
    if (illitFlacActive && illitFlacEnded()) onIllitAudioEnded();
    // FLAC は Audio 要素の timeupdate が無いため、ここで進捗を通知する
    // (ミニプレイヤー・Media Session の更新用。250ms に 1 回まで)。
    emitIllitFlacProgress();
    return;
  }
  // シンセエンジンが未ロードなら読み込んで次ティックから鳴らす
  // (原曲音源の読み込み失敗でフォールバックしたときもここで読む)。
  const synth = illitSynthMod;
  if (!synth) {
    void ensureIllitSynth().catch(() => {});
    return;
  }
  snapIllitForward();
  const beatSec = 60 / song.bpm;
  const horizon = ctx.currentTime + 0.15;
  while (illitMelNext < horizon && illitMelIdx < song.melody.length) {
    const m = song.melody[illitMelIdx];
    const b = song.melody[illitMelIdx + 1];
    const dur = b * beatSec;
    // メロディはリードのため 0.07 (ハモリ 0.04・ベース 0.05 より大きく)。
    if (m > 0) synth.illitSquareNote(ctx, synth.midiFreq(m), illitMelNext, dur, 0.07 * illitVolume);
    illitMelNext += dur;
    illitMelIdx += 2;
  }
  while (illitHarNext < horizon && illitHarIdx < song.harmony.length) {
    const m = song.harmony[illitHarIdx];
    const b = song.harmony[illitHarIdx + 1];
    const dur = b * beatSec;
    if (m > 0) synth.illitSquareNote(ctx, synth.midiFreq(m), illitHarNext, dur, 0.04 * illitVolume);
    illitHarNext += dur;
    illitHarIdx += 2;
  }
  while (illitBasNext < horizon && illitBasIdx < song.bass.length) {
    const m = song.bass[illitBasIdx];
    const b = song.bass[illitBasIdx + 1];
    const dur = b * beatSec;
    if (m > 0) synth.illitTriNote(ctx, synth.midiFreq(m), illitBasNext, dur, 0.05 * illitVolume);
    illitBasNext += dur;
    illitBasIdx += 2;
  }
  while (illitDrmNext < horizon && illitDrmIdx < song.drums.length) {
    const t = song.drums[illitDrmIdx];
    const b = song.drums[illitDrmIdx + 1];
    if (t === 1) synth.illitKick(ctx, illitDrmNext, 0.06 * illitVolume);
    else if (t === 2) synth.illitHat(ctx, illitDrmNext, 0.015 * illitVolume);
    illitDrmNext += b * beatSec;
    illitDrmIdx += 2;
  }
  if (
    illitMelIdx >= song.melody.length &&
    illitHarIdx >= song.harmony.length &&
    illitBasIdx >= song.bass.length &&
    illitDrmIdx >= song.drums.length
  ) {
    // シンセデータが無い原曲オンリーの曲で、音源が読めなかった場合:
    // 鳴らすものが無いので無音ループせず、キューなら次の曲へ進み、
    // 次が無ければ (シングル、またはキューの末尾で) 停止する。
    if (illitSongLoopBeats(song) === 0) {
      const hasNext =
        illitOrderPos + 1 < illitOrder.length ||
        (illitRepeat === "all" && illitQueue.length > 1);
      if (illitMode === "queue" && hasNext && advanceIllitQueue()) {
        emitIllitPlayer();
        return;
      }
      stopIllitBgm();
      return;
    }
    const t = Math.max(illitMelNext, ctx.currentTime + 0.02);
    if (illitMode === "queue") {
      illitLoopCount++;
      if (illitRepeat === "one") {
        illitLoopCount = 0;
        resetIllitIndices(t);
      } else if (illitLoopCount >= illitSongLoops(song)) {
        illitLoopCount = 0;
        // 曲が最後まで終わったのでレジューム位置を消す (次は頭から)。
        clearIllitResumePosition(song.id);
        if (!advanceIllitQueue()) {
          // キュー終了。設定 BGM がオンなら設定の曲に戻る。
          const enabled = getIllitBgmEnabled();
          stopIllitBgm();
          if (!illitUserStopped && enabled) startIllitBgm(getIllitBgmSong());
          return;
        }
      } else {
        resetIllitIndices(t);
      }
    } else {
      resetIllitIndices(t);
    }
    emitIllitPlayer();
  }
}

export interface IllitPlayerState {
  playing: boolean;
  songId: IllitSongId | null;
  mode: "single" | "queue";
  queue: IllitSongId[];
  queueIndex: number;
  shuffle: boolean;
  repeat: IllitRepeatMode;
  volume: number;
  loopCount: number;
  loopsPerSong: number;
  /** 直近の play() がブラウザの自動再生制限で失敗した
   * (playing は true のまま無音。次ジェスチャで再試行する)。 */
  audioBlocked: boolean;
  /** 今の曲の実際の音質 ("Opus" / "24/96" / "24/48" / "16/44.1")。
   *  MEGA FLAC で再生中はその音質、Opus フォールバック時は "Opus"。 */
  quality: string;
}

export function getIllitPlayerState(): IllitPlayerState {
  return {
    playing: !illitSuspended && illitTimer != null && illitSong != null,
    songId: illitSong ? illitSong.id : null,
    mode: illitMode,
    queue: [...illitQueue],
    queueIndex: illitQueue.length > 0 ? illitOrder[illitOrderPos] ?? 0 : 0,
    shuffle: illitShuffle,
    repeat: illitRepeat,
    volume: illitVolume,
    loopCount: illitLoopCount,
    loopsPerSong: illitSong ? illitSongLoops(illitSong) : ILLIT_LOOPS_PER_SONG,
    audioBlocked: illitAudioBlocked,
    quality: illitAudioQuality,
  };
}

/** 今の曲の実際の音質ラベル (ミニプレイヤー・/music のバッジ用)。 */
export function getIllitPlayerQuality(): string {
  return illitAudioQuality;
}

/** プレイヤー状態の変更を音楽ページへ伝える。 */
export function emitIllitPlayer(): void {
  try {
    if (typeof window === "undefined") return;
    window.dispatchEvent(new CustomEvent(ILLIT_PLAYER_EVENT, { detail: getIllitPlayerState() }));
  } catch {
    /* なくても動く */
  }
}

/** 今の曲の再生進捗 0..1。キューモードは全ループに対する進捗、
 * シングルモードは 1 ループ内の進捗。
 * 原曲音源の曲は Audio 要素の現在位置 / 長さを使う。 */
export function getIllitPlayerProgress(): number {
  const song = illitSong;
  if (!song || illitTimer == null) return 0;
  if (song.audioFile && illitFlacActive && illitFlacDuration() > 0) {
    const inLoop = Math.min(1, Math.max(0, (illitFlacPosition() ?? 0) / illitFlacDuration()));
    if (illitMode === "queue" && illitRepeat !== "one") {
      return Math.min(1, (illitLoopCount + inLoop) / illitSongLoops(song));
    }
    return inLoop;
  }
  if (
    song.audioFile &&
    illitAudioEl &&
    Number.isFinite(illitAudioEl.duration) &&
    illitAudioEl.duration > 0
  ) {
    const inLoop = Math.min(1, Math.max(0, illitAudioEl.currentTime / illitAudioEl.duration));
    if (illitMode === "queue" && illitRepeat !== "one") {
      return Math.min(1, (illitLoopCount + inLoop) / illitSongLoops(song));
    }
    return inLoop;
  }
  const ctx = illitAudioCtx;
  if (!ctx) return 0;
  const loopDur = (illitSongLoopBeats(song) * 60) / song.bpm;
  if (loopDur <= 0) return 0;
  const inLoop = Math.min(1, Math.max(0, (ctx.currentTime - illitLoopStart) / loopDur));
  if (illitMode === "queue" && illitRepeat !== "one") {
    return Math.min(1, (illitLoopCount + inLoop) / illitSongLoops(song));
  }
  return inLoop;
}

/** 今の曲の再生位置と全体の長さ (秒)。進捗バーと同じ定義で、
 * キューモードのシンセ曲は全ループ分の合計 (ループ数 × 1 ループ長)。
 * 原曲音源は Audio 要素の長さ (読み込み中は durationSec の実測値)。
 * 再生していないときは両方 0。 */
export function getIllitPlayerTimes(): { positionSec: number; durationSec: number } {
  const song = illitSong;
  if (!song || illitTimer == null) return { positionSec: 0, durationSec: 0 };
  if (song.audioFile) {
    if (illitFlacActive && illitFlacDuration() > 0) {
      // 原曲は 1 ループ (illitSongLoops が 1 を返す) のため全体 = 1 曲分。
      return {
        positionSec: Math.min(Math.max(0, illitFlacPosition() ?? 0), illitFlacDuration()),
        durationSec: illitFlacDuration(),
      };
    }
    if (
      illitAudioEl &&
      Number.isFinite(illitAudioEl.duration) &&
      illitAudioEl.duration > 0
    ) {
      // 原曲は 1 ループ (illitSongLoops が 1 を返す) のため全体 = 1 曲分。
      return {
        positionSec: Math.min(Math.max(0, illitAudioEl.currentTime), illitAudioEl.duration),
        durationSec: illitAudioEl.duration,
      };
    }
    // 読み込み中は durationSec (実測済み) を使う。
    return { positionSec: 0, durationSec: song.durationSec ?? 0 };
  }
  const ctx = illitAudioCtx;
  if (!ctx) return { positionSec: 0, durationSec: song.durationSec ?? 0 };
  const loopDur = (illitSongLoopBeats(song) * 60) / song.bpm;
  if (loopDur <= 0) return { positionSec: 0, durationSec: song.durationSec ?? 0 };
  const loops = illitMode === "queue" && illitRepeat !== "one" ? illitSongLoops(song) : 1;
  const total = loopDur * loops;
  const inLoop = Math.min(1, Math.max(0, (ctx.currentTime - illitLoopStart) / loopDur));
  return {
    positionSec: Math.min(total, (illitLoopCount + inLoop) * loopDur),
    durationSec: total,
  };
}

/** 進捗バーのクリック用シーク。ratio 0..1 を全体の長さに換算する
 * (getIllitPlayerTimes と同じ定義)。原曲音源は Audio 要素の位置を
 * 動かし、シンセは該当ループ・位置へイベントを進める。 */
export function seekIllitBgmToRatio(ratio: number): void {
  const song = illitSong;
  if (!song || illitTimer == null) return;
  cancelIllitCrossfade();
  const r = Math.min(1, Math.max(0, ratio));
  if (song.audioFile && !illitAudioFailed) {
    if (illitFlacActive) {
      const dur = illitFlacDuration() > 0 ? illitFlacDuration() : song.durationSec ?? 0;
      if (dur <= 0) return;
      const target = Math.min(Math.max(0, r * dur), Math.max(0, dur - 0.25));
      seekIllitFlacTo(target);
      emitIllitPlayer();
      return;
    }
    const dur =
      illitAudioEl && Number.isFinite(illitAudioEl.duration) && illitAudioEl.duration > 0
        ? illitAudioEl.duration
        : song.durationSec ?? 0;
    if (dur <= 0) return;
    const target = Math.min(Math.max(0, r * dur), Math.max(0, dur - 0.25));
    if (illitAudioEl) {
      const el = illitAudioEl;
      const applySeek = () => {
        if (illitSong?.id !== song.id) return;
        try {
          el.currentTime = target;
        } catch {
          /* シークできなくても鳴り続ける */
        }
      };
      if (el.readyState >= 1) applySeek();
      else el.addEventListener("loadedmetadata", applySeek, { once: true });
    } else {
      illitPendingSeek = { songId: song.id, positionSec: target };
    }
    emitIllitPlayer();
    return;
  }
  if (!illitAudioCtx) return;
  // シンセエンジン未ロードなら読んでからシークし直す。
  if (!illitSynthMod) {
    void ensureIllitSynth()
      .then(() => {
        if (illitSong === song) seekIllitBgmToRatio(r);
      })
      .catch(() => {});
    return;
  }
  const loopDur = (illitSongLoopBeats(song) * 60) / song.bpm;
  if (loopDur <= 0) return;
  const loops = illitMode === "queue" && illitRepeat !== "one" ? illitSongLoops(song) : 1;
  const total = loopDur * loops;
  const target = r * total;
  const loop = Math.min(loops - 1, Math.floor(target / loopDur));
  const offset = target - loop * loopDur;
  illitLoopCount = illitRepeat === "one" ? 0 : loop;
  if (offset <= 0.01) {
    resetIllitIndices(illitAudioCtx.currentTime + 0.05);
  } else {
    seekIllitTo(offset);
  }
  emitIllitPlayer();
}

/** 今の曲を指定秒数だけ前後へシークする (+ で進む、- で戻る)。
 * キーボードシーク用 (←/→ 5秒、Shift+←/→ 10秒)。
 * 曲が流れていない・長さが分からないときは何もしない。 */
export function seekIllitBgmBySeconds(deltaSec: number): void {
  const times = getIllitPlayerTimes();
  const dur = times.durationSec;
  if (dur <= 0) return;
  const target = Math.min(Math.max(0, times.positionSec + deltaSec), dur);
  seekIllitBgmToRatio(target / dur);
}

/** タイマーと発音中ノードだけ止める (モード・キューは残す)。 */
function haltIllitAudio(): void {
  cancelIllitCrossfade();
  discardIllitPreparedNext();
  if (illitTimer != null) {
    clearInterval(illitTimer);
    illitTimer = null;
  }
  // 2026-11-29 日次 #15: 旧曲 id を先に変数へ退避してから null にする。
  // 従来は illitSong = null の後に `illitSong` を判定していたため常に false の
  // 到達不能な分岐だった。
  const haltedSong = illitSong;
  illitSong = null;
  illitPendingSeek = null;
  illitAudioBlocked = false;
  illitAudioQuality = "Opus";
  // デコード済みの FLAC バッファをキャッシュに退避する (全ファイル分
  // デコード済みのときだけ。プレフィックスだけのものは部分的なので
  // 捨てる)。次に同じ曲を選んだら即再生できる。
  if (illitFlacBuffer && illitFlacFullReady && haltedSong) {
    cacheIllitFlacBuffer(haltedSong.id, illitFlacBuffer);
  }
  illitFlacBuffer = null;
  stopIllitAudioEl();
  illitSynthMod?.stopIllitSynthNodes();
}

export function isIllitBgmPlaying(): boolean {
  return !illitSuspended && illitTimer != null && illitSong != null;
}

export function getIllitBgmCurrentSong(): IllitSongId | null {
  return illitSong ? illitSong.id : null;
}

/** AudioContext の現在時刻 (+0.06s)。なければ 0 (Node プローブ用)。 */
function illitStartTime(): number {
  const ctx = ensureIllitAudio();
  return ctx ? ctx.currentTime + 0.06 : 0;
}

/** 設定の 1 曲を無限ループで再生する (設定 BGM モード)。 */
export function startIllitBgm(songId?: IllitSongId): void {
  const song = getIllitSong(songId ?? getIllitBgmSong());
  // 再生できない曲 (原曲音源もシンセデータも無い) は開始しない
  // (今の再生はそのまま残す)。
  if (!song.audioFile && !hasIllitSynthData(song)) return;
  if (illitSong && illitSong.id === song.id && illitTimer != null && illitMode === "single") return;
  illitUserStopped = false;
  illitSuspended = false;
  haltIllitAudio();
  illitMode = "single";
  illitQueue = [];
  illitOrder = [];
  illitOrderPos = 0;
  illitLoopCount = 0;
  loadIllitSong(song, illitStartTime(), { fromStart: true });
  illitTimer = setInterval(illitTick, 30);
  illitTick();
  emitIllitPlayer();
}

/** 停止する。userInitiated=true なら設定の自動再開も抑止する。
 * 明示的な停止では保存した再生状態 (全体) は消すが、曲ごとの
 * レジューム位置は残す (次に再生したら止めた位置から再開する)。
 * 曲が最後まで終わっていた場合はレジューム位置も消える
 * (saveIllitResumePosition の末尾判定)。 */
export function stopIllitBgm(userInitiated = false): void {
  if (userInitiated) {
    illitUserStopped = true;
    clearIllitBgmState();
  }
  // haltIllitAudio が曲を消す前に、今の位置をレジューム用に保存する。
  saveCurrentIllitResumePosition();
  // キューもスナップショットに残す (停止後も一覧を表示・再開できるように)。
  saveCurrentIllitQueueSnapshot();
  illitSuspended = false;
  haltIllitAudio();
  illitMode = "single";
  illitQueue = [];
  illitOrder = [];
  illitOrderPos = 0;
  illitLoopCount = 0;
  emitIllitPlayer();
}

/** 今の曲を最初から再生し直す (レジューム位置も消す)。
 * 再生していないときは何もしない。 */
export function restartIllitSongFromStart(): void {
  const song = illitSong;
  if (!song || illitTimer == null) return;
  cancelIllitCrossfade();
  clearIllitResumePosition(song.id);
  illitLoopCount = 0;
  if (song.audioFile && illitFlacActive) {
    seekIllitFlacTo(0);
  } else if (song.audioFile && illitAudioEl) {
    try {
      illitAudioEl.currentTime = 0;
      playIllitAudioEl(illitAudioEl);
    } catch {
      /* 再生できなくても進む */
    }
  } else if (illitAudioCtx) {
    resetIllitIndices(illitAudioCtx.currentTime + 0.05);
  }
  emitIllitPlayer();
}

/** キューを再生する。startIndex はキュー内の開始位置 (0 起点)。 */
export function playIllitQueue(
  ids: IllitSongId[],
  startIndex = 0,
  opts?: { shuffle?: boolean; fromStart?: boolean },
): void {
  // 再生できない曲 (原曲音源もシンセデータも無い) はキューから外す。
  const valid = ids.filter((id) => {
    const s = ALL_BGM_SONGS.find((x) => x.id === id);
    return !!s && (!!s.audioFile || hasIllitSynthData(s));
  });
  if (valid.length === 0) return;
  if (typeof opts?.shuffle === "boolean") illitShuffle = opts.shuffle;
  illitUserStopped = false;
  illitSuspended = false;
  haltIllitAudio();
  illitMode = "queue";
  illitQueue = valid;
  const start = Math.min(Math.max(0, startIndex), valid.length - 1);
  illitOrder = illitShuffle ? shuffleIllitOrder(valid.length) : valid.map((_, i) => i);
  if (illitShuffle) {
    // シャッフル時も開始曲を先頭にする。
    const pos = illitOrder.indexOf(start);
    if (pos > 0) {
      const tmp = illitOrder[0];
      illitOrder[0] = illitOrder[pos];
      illitOrder[pos] = tmp;
    }
    illitOrderPos = 0;
  } else {
    illitOrderPos = start;
  }
  illitLoopCount = 0;
  loadIllitSong(getIllitSong(valid[illitOrder[illitOrderPos]]), illitStartTime(), { fromStart: opts?.fromStart });
  illitTimer = setInterval(illitTick, 30);
  illitTick();
  saveCurrentIllitQueueSnapshot();
  emitIllitPlayer();
}

/** 次の曲へ。シングルモードのときは同じアーティストの次の曲にする
 * (C-2。従来は全曲キューに切り替わっていた)。同じアーティストの
 * 再生できる曲が 1 曲しかないときだけ従来通り全曲キューにする。 */
export function nextIllitSong(): void {
  if (illitMode !== "queue" || illitQueue.length === 0) {
    const curSong = illitSong ?? getIllitSong(getIllitBgmSong());
    const artist = illitAutoplayArtistOf(curSong.id);
    const sameArtist = artist
      ? ALL_BGM_SONGS.filter(
          (s) => illitAutoplayArtistOf(s.id) === artist && (!!s.audioFile || hasIllitSynthData(s)),
        ).map((s) => s.id)
      : [];
    if (sameArtist.length > 1) {
      const cur = sameArtist.indexOf(curSong.id);
      playIllitQueue(sameArtist, (cur + 1) % sameArtist.length, { fromStart: true });
      return;
    }
    const ids = playableBgmSongIds();
    const cur = illitSong ? ids.indexOf(illitSong.id) : ids.indexOf(getIllitBgmSong());
    playIllitQueue(ids, (cur + 1) % ids.length, { fromStart: true });
    return;
  }
  if (advanceIllitQueue()) {
    emitIllitPlayer();
  } else {
    stopIllitBgm(true);
  }
}

/** 前の曲へ。キューの先頭では今の曲を最初から再生し直す。 */
export function prevIllitSong(): void {
  if (illitMode !== "queue" || illitQueue.length === 0 || !illitSong) {
    if (illitSong) {
      // シングルモードの「前へ」は今の曲を最初から (レジューム位置も消す)。
      clearIllitResumePosition(illitSong.id);
      loadIllitSong(illitSong, illitStartTime(), { fromStart: true });
      illitLoopCount = 0;
      emitIllitPlayer();
    }
    return;
  }
  if (illitOrderPos > 0) {
    illitOrderPos--;
    illitLoopCount = 0;
    loadIllitSong(getIllitSong(illitQueue[illitOrder[illitOrderPos]]), illitStartTime(), { fromStart: true });
    emitIllitPlayer();
  } else {
    // キューの先頭での「前へ」は今の曲を最初から (レジューム位置も消す)。
    clearIllitResumePosition(illitSong.id);
    illitLoopCount = 0;
    loadIllitSong(illitSong, illitStartTime(), { fromStart: true });
    emitIllitPlayer();
  }
}

export function setIllitShuffle(on: boolean): void {
  if (illitShuffle === on) return;
  illitShuffle = on;
  if (illitMode === "queue" && illitQueue.length > 1) {
    // 今の曲を先頭に残して残りをシャッフルし直す。
    const cur = illitOrder[illitOrderPos];
    const rest = illitQueue.map((_, i) => i).filter((i) => i !== cur);
    if (on) {
      const shuffled = shuffleIllitOrder(rest.length).map((i) => rest[i]);
      illitOrder = [cur, ...shuffled];
    } else {
      illitOrder = illitQueue.map((_, i) => i);
    }
    illitOrderPos = illitOrder.indexOf(cur);
  }
  saveCurrentIllitQueueSnapshot();
  emitIllitPlayer();
}

export function setIllitRepeat(mode: IllitRepeatMode): void {
  if (illitRepeat === mode) return;
  illitRepeat = mode;
  emitIllitPlayer();
}

/** リピートを off → all → one → off の順で切り替える。 */
export function cycleIllitRepeat(): IllitRepeatMode {
  illitRepeat = illitRepeat === "off" ? "all" : illitRepeat === "all" ? "one" : "off";
  emitIllitPlayer();
  return illitRepeat;
}

export function getIllitBgmVolume(): number {
  try {
    if (typeof window === "undefined" || typeof localStorage === "undefined") return illitVolume;
    // 2026-12-13 日次 #4: 未保存時は Number(null)===0 で音量 0 に
    // なっていた。生値が無いときは既定値 (illitVolume) を返す。
    const raw = localStorage.getItem(ILLIT_BGM_VOLUME_KEY);
    if (raw == null || raw.trim() === "") return illitVolume;
    const v = Number(raw);
    if (Number.isFinite(v) && v >= 0 && v <= 1) {
      illitVolume = v;
      return v;
    }
    return illitVolume;
  } catch {
    return illitVolume;
  }
}

export function setIllitBgmVolume(v: number, opts?: { persist?: boolean }): void {
  const clamped = Math.min(1, Math.max(0, v));
  illitVolume = clamped;
  applyIllitDeckVolumes();
  // 2026-12-13 日次 #14: ゲーム中のダッキング適用は永続化しない
  // (persist:false)。保存するとリロード後にダッキング済み音量を
  // ユーザー音量と誤認し、さらに 0.35 倍されて二重に下がっていた。
  if (opts?.persist === false) {
    emitIllitPlayer();
    return;
  }
  try {
    if (typeof window !== "undefined" && typeof localStorage !== "undefined") {
      localStorage.setItem(ILLIT_BGM_VOLUME_KEY, String(clamped));
    }
  } catch {
    /* 保存できなくても動く */
  }
  emitIllitPlayer();
}

/** 今の再生状態を localStorage に保存する (リロード後に途中から再開するため)。
 * force=false のときは 5 秒に 1 回まで (illitTick から呼ぶ)。 */
export function saveIllitBgmState(force = false): void {
  try {
    if (typeof window === "undefined" || typeof localStorage === "undefined") return;
    if (!illitSong) return;
    if (illitTimer == null && !illitSuspended) return;
    const now = Date.now();
    if (!force && now - illitLastStateSave < 5000) return;
    illitLastStateSave = now;
    let positionSec = 0;
    if (illitPendingSeek && illitPendingSeek.songId === illitSong.id) {
      // 2026-12-13 日次 #6: 音源読み込み待ちでシーク未適用の間は、
      // 予約位置を保存する (要素が無い間の定期保存が位置を 0 付近で
      // 上書きし、リロード復帰の位置が消えていた)。
      positionSec = Math.max(0, illitPendingSeek.positionSec);
    } else if (illitSong.audioFile && illitFlacActive) {
      positionSec = Math.max(0, illitFlacPosition() ?? 0);
    } else if (illitSong.audioFile && illitAudioEl && Number.isFinite(illitAudioEl.currentTime)) {
      positionSec = Math.max(0, illitAudioEl.currentTime);
    } else if (illitAudioCtx) {
      const loopDur = (illitSongLoopBeats(illitSong) * 60) / illitSong.bpm;
      positionSec =
        loopDur > 0
          ? Math.min(Math.max(0, illitAudioCtx.currentTime - illitLoopStart), loopDur)
          : 0;
    }
    const state = {
      v: 1,
      songId: illitSong.id,
      mode: illitMode,
      queue: [...illitQueue],
      loopCount: illitLoopCount,
      positionSec,
      shuffle: illitShuffle,
      repeat: illitRepeat,
      updatedAt: now,
    };
    localStorage.setItem(ILLIT_BGM_STATE_KEY, JSON.stringify(state));
    // 曲ごとのレジューム位置も一緒に保存する (停止・切り替え・リロード後の再開用)。
    saveCurrentIllitResumePosition();
  } catch {
    /* 保存できなくても動く */
  }
}

/** 保存した再生状態を消す (ユーザーが明示的に止めたとき)。 */
export function clearIllitBgmState(): void {
  try {
    if (typeof window !== "undefined" && typeof localStorage !== "undefined") {
      localStorage.removeItem(ILLIT_BGM_STATE_KEY);
    }
  } catch {
    /* なくても動く */
  }
}

/** 今の曲を指定位置 (秒) から再生し直す。原曲音源は要素がまだ無い
 * 場合、読み込み完了後にシークする。シンセはイベントを進める。 */
function seekIllitTo(positionSec: number): void {
  const song = illitSong;
  if (!song || positionSec <= 0) return;
  if (song.audioFile && !illitAudioFailed) {
    if (illitFlacActive) {
      seekIllitFlacTo(positionSec);
      return;
    }
    if (illitAudioEl) {
      const el = illitAudioEl;
      const applySeek = () => {
        if (illitSong?.id !== song.id) return;
        try {
          if (Number.isFinite(el.duration) && el.duration > 0) {
            el.currentTime = Math.min(Math.max(0, positionSec), Math.max(0, el.duration - 0.5));
          }
        } catch {
          /* シークできなくても頭から鳴る */
        }
      };
      if (el.readyState >= 1) applySeek();
      else el.addEventListener("loadedmetadata", applySeek, { once: true });
    } else {
      illitPendingSeek = { songId: song.id, positionSec };
    }
  } else if (illitAudioCtx) {
    // シンセエンジン未ロードなら読んでからシークし直す。
    if (!illitSynthMod) {
      void ensureIllitSynth()
        .then(() => {
          if (illitSong === song) seekIllitSynth(song, positionSec);
        })
        .catch(() => {});
      return;
    }
    seekIllitSynth(song, positionSec);
  }
}

/** リロード後の初回だけ、保存した再生状態から途中再開する。
 * 復帰できたら true。曲が再生できない・期限切れのときは false。
 * 2026-12-13 日次 #6: paused=true のときは曲・キュー・位置だけを
 * 一時停止状態として復元し、再生は始めない (BGM 設定オフでも
 * リロード後の再開を失わないため。従来は設定オフで stopIllitBgm が
 * キューごと消し、再開が全曲の先頭からになっていた)。
 * 現行の復元は playIllitQueue/startIllitBgm で自動再生を始めるため、
 * 復元直後に pauseIllitBgm で止める。音源の非同期読み込み完了側は
 * illitSuspended を見て鳴らさない (FLAC/Opus とも対応済み) ので、
 * 読み込みが後から終わっても音は出ず、位置はシーク予約で残る。 */
function restoreIllitBgmState(paused = false): boolean {
  if (illitRestoreAttempted) return false;
  illitRestoreAttempted = true;
  try {
    if (typeof window === "undefined" || typeof localStorage === "undefined") return false;
    const raw = localStorage.getItem(ILLIT_BGM_STATE_KEY);
    if (!raw) return false;
    const s = JSON.parse(raw) as {
      v?: number;
      songId?: string;
      mode?: string;
      queue?: string[];
      loopCount?: number;
      positionSec?: number;
      shuffle?: boolean;
      repeat?: IllitRepeatMode;
      updatedAt?: number;
    };
    if (s.v !== 1 || !s.songId) return false;
    if (!s.updatedAt || Date.now() - s.updatedAt > ILLIT_BGM_STATE_MAX_AGE_MS) return false;
    const song = ALL_BGM_SONGS.find((x) => x.id === s.songId);
    if (!song || (!song.audioFile && !hasIllitSynthData(song))) return false;
    illitUserStopped = false;
    illitSuspended = false;
    illitShuffle = !!s.shuffle;
    illitRepeat = s.repeat ?? "off";
    const pos = Math.max(0, s.positionSec || 0);
    if (s.mode === "queue" && Array.isArray(s.queue) && s.queue.length > 0) {
      const valid = s.queue.filter((id) => {
        const x = ALL_BGM_SONGS.find((y) => y.id === id);
        return !!x && (!!x.audioFile || hasIllitSynthData(x));
      });
      if (valid.length > 0 && valid.includes(s.songId)) {
        playIllitQueue(valid, valid.indexOf(s.songId));
        illitLoopCount = Math.min(Math.max(0, s.loopCount || 0), Math.max(0, illitSongLoops(song) - 1));
        seekIllitTo(pos);
        if (paused) pauseIllitBgm();
        return true;
      }
    }
    startIllitBgm(s.songId);
    illitLoopCount = 0;
    seekIllitTo(pos);
    if (paused) pauseIllitBgm();
    return true;
  } catch {
    return false;
  }
}

/** /games 進入時に一時停止する。曲・キュー・再生位置は残し、離れたら
 * 同じ位置から再開する (以前は halt して頭から再生し直していた)。
 * 原曲音源：Audio 要素を pause するだけ。シンセ：AudioContext を凍結し、
 * スケジューラを止める (予約位置は ctx 時刻のまま残るので続きから鳴る)。 */
export function suspendIllitBgm(): void {
  if (illitTimer == null || illitSuspended) return;
  cancelIllitCrossfade();
  illitSuspended = true;
  const song = illitSong;
  if (song?.audioFile && !illitAudioFailed) {
    // FLAC: ソースを止めて位置を残す (バッファは残す。離れたら同じ位置から鳴らす)。
    if (illitFlacActive) {
      pauseIllitFlac();
    } else if (illitAudioEl) {
      // 原曲音源：要素があれば pause して位置を残す。読み込み中 (要素がまだ無い)
      // の場合は何もしない — 読み込み完了時の startIllitAudioEl が
      // illitSuspended を見て鳴らさない。タイマーは残す。
      try {
        illitAudioEl.pause();
      } catch {
        /* 止められなくても進む */
      }
    }
  } else if (song && illitAudioCtx) {
    // シンセ: AudioContext を凍結し、スケジューラを止める
    // (予約位置は ctx 時刻のまま残るので続きから鳴る)。
    const ctx = illitAudioCtx;
    clearInterval(illitTimer);
    illitTimer = null;
    try {
      void ctx.suspend();
    } catch {
      /* 止められなくても進む */
    }
  }
  saveIllitBgmState(true);
  emitIllitPlayer();
}

/** /games から離れたときに一時停止を解除する。止めた位置から再開する。
 * ユーザーが明示的に一時停止した曲はここでは再開しない
 * (再開は resumeIllitBgmUser() から)。 */
export function resumeIllitBgm(): void {
  if (!illitSuspended || illitUserStopped) return;
  illitSuspended = false;
  const song = illitSong;
  if (!song) {
    applyIllitBgmSettings();
    return;
  }
  if (song.audioFile && !illitAudioFailed && illitFlacActive) {
    // FLAC: 止めた位置から鳴らし直す。
    resumeIllitFlac();
    emitIllitPlayer();
    return;
  }
  if (song.audioFile && !illitAudioFailed && illitAudioEl) {
    // 原曲音源：止めた位置からそのまま再生する。
    playIllitAudioEl(illitAudioEl);
    emitIllitPlayer();
    return;
  }
  // 音源読み込み中かシンセ曲：AudioContext を再開し、タイマーが
  // 止まっていれば再開する。要素ができたら startIllitAudioEl が鳴らす。
  const ctx = illitAudioCtx;
  if (ctx) {
    try {
      void ctx.resume();
    } catch {
      /* 再開できなくても進む */
    }
    if (illitTimer == null) {
      illitTimer = setInterval(illitTick, 30);
      illitTick();
    }
    emitIllitPlayer();
    return;
  }
  applyIllitBgmSettings();
}

/** ユーザーによる一時停止。suspendIllitBgm と同じく音源・デコード済み
 * バッファを残したまま止めるため、再開はダウンロード・再デコードなしで
 * 即鳴る (従来は stopIllitBgm(true) でバッファを捨て、再開時に MEGA から
 * FLAC を落とし直して全デコードしていたため数秒かかっていた)。
 * /games 離脱時の自動再開がかからないよう illitUserStopped も立てる。 */
export function pauseIllitBgm(): void {
  illitUserStopped = true;
  suspendIllitBgm();
}

/** ユーザーによる再開。止めた曲が残っていればデコード済みバッファから
 * 即鳴る。残っていなければ false を返す (呼び出し側がキューから再生し直す)。 */
export function resumeIllitBgmUser(): boolean {
  if (!illitSuspended || !illitSong) return false;
  illitUserStopped = false;
  resumeIllitBgm();
  return true;
}

/** localStorage の設定を今の再生状態に反映する (グローバルプレイヤー用)。
 * キューモード中やユーザー明示停止中は触らない。 */
export function applyIllitBgmSettings(): void {
  // O-NEW106: キューが存在する間 (一時停止中含む) は触らない
  // (startIllitBgm がキューを空にしてしまうため)。
  if (illitMode === "queue" && (illitTimer != null || illitQueue.length > 0)) return;
  if (illitUserStopped) return;
  // O-NEW106: 部屋BGMがアクティブな間は BGM 無効でも部屋の曲を流す。
  if (getIllitBgmEnabled() || illitArenaBgm != null) {
    // リロード直後など何も再生していないときは、保存した位置から再開する。
    // 復帰できなければ設定の曲を頭から再生する。部屋BGM中は復帰より
    // 部屋の曲を優先する。
    if (illitArenaBgm == null && illitTimer == null && illitSong == null && restoreIllitBgmState()) return;
    startIllitBgm(illitArenaBgm ?? getIllitBgmSong());
  } else if (illitTimer == null && illitSong == null) {
    // 2026-12-13 日次 #6: BGM 設定オフでも、保存した再生状態は
    // 一時停止として復元する (再生は始めない)。ミニプレイヤーの
    // 再生ボタンでキュー・位置そのまま再開できる。復元できる状態が
    // 無ければ何もしない (従来の stopIllitBgm は空のキューを消すだけ
    // だったが、再開時の手がかりまで消していた)。
    restoreIllitBgmState(true);
  } else {
    stopIllitBgm();
  }
}

// 自動再生制限の対策: ページ読み込み時に AudioContext が suspended の場合、
// 最初のユーザー操作 (クリック / キー) で resume し、設定がオンなら再生開始する。
if (typeof window !== "undefined") {
  // 再生設定の変更を今の再生へ反映する (EQ / 均一化は即時、
  // 音質は次の曲から、クロスフェードは次の曲送り判定から)。
  subscribeMusicPlaybackSettings(() => applyIllitFxSettings());
  const resumeOnGesture = () => {
    // /games 進入中の一時停止では何もしない (離れたら resume が再開する)。
    if (illitSuspended) return;
    // 2026-11-29 日次 #10: MV モーダルが開いている間は自動再開しない
    // (MV の音と設定 BGM が重なるのを防ぐ)。
    if (illitMvOpen) return;
    // 再生中の原曲音源が止まっていたら、設定のオン/オフに関わらず再試行する。
    // 音楽ページは設定とは別に playIllitQueue で再生するため、ここで BGM 設定を
    // 条件にすると、初回 play() の失敗が二度と回復しない (既定で BGM はオフ)。
    // AudioContext の再開と audio 要素の再試行は else-if にしない:
    // 両方止まっているときに 1 回のジェスチャで両方直すため (旧式は
    // ctx 再開だけして audio の再試行を次ジェスチャまで遅らせていた)。
    if (illitAudioEl && illitAudioEl.paused && illitTimer != null && !illitUserStopped) {
      playIllitAudioEl(illitAudioEl);
    }
    if (illitFlacActive && illitFlacPausedAt != null && illitTimer != null && !illitUserStopped) {
      resumeIllitFlac();
    }
    if (illitAudioCtx && illitAudioCtx.state === "suspended") {
      void illitAudioCtx.resume();
    }
    if (illitUserStopped || !getIllitBgmEnabled()) return;
    if (illitTimer == null) {
      if (illitMode === "queue" && illitQueue.length > 0) {
        resumeIllitBgm();
      } else {
        startIllitBgm(getIllitBgmSong());
      }
    }
  };
  window.addEventListener("pointerdown", resumeOnGesture);
  window.addEventListener("keydown", resumeOnGesture);
  // タブを閉じる・リロードする・隠す直前に再生位置を保存する。
  // (ログイン後の location.href や設定の location.reload でも途中から再開できる)
  window.addEventListener("pagehide", () => saveIllitBgmState(true));
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") saveIllitBgmState(true);
  });
}
