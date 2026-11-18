// プロセカ風リズムゲームの曲リスト・譜面生成・判定ロジック。
// 曲は原曲音源 (.b64) で鳴らす。ILLIT は illitBgm.ts の audioFile 付きの
// 曲だけを自動で拾う (音源が増えればリストにも自動で増える)。
// aespa / H2H / IVE / NewJeans は原曲音源が public/<group>-audio/ に
// 入ったら *_RHYTHM_SONGS に同じ形で追加する (ミュージックの
// 多アーティスト対応と同じ 5 アーティスト構成)。
// 譜面は BPM と曲長から自動生成 (決定的な疑似乱数で毎回同じ譜面)。
// このファイルの関数はすべて純粋関数 (ブラウザ依存なし) で、
// プローブ probe-rhythm-game.js から直接検証できる。
import { ILLIT_SONGS } from "./illitBgm";

export type RhythmGroup = "illit" | "aespa" | "h2h" | "ive" | "newjeans";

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
  /** 曲頭の無音・カウント分 (ms)。既定 0。 */
  offsetMs?: number;
}

/** aespa の曲。原曲音源が public/aespa-audio/ に入ったらここに追加する。
 * 形は ILLIT と同じ (id / group: "aespa" / title / bpm / durationSec /
 * audioFile: "/aespa-audio/<id>.opus.b64")。 */
export const AESPA_RHYTHM_SONGS: RhythmSong[] = [];

/** Hearts2Hearts の曲。原曲音源が public/h2h-audio/ に入ったらここに追加する。
 * 形は ILLIT と同じ (audioFile: "/h2h-audio/<id>.opus.b64")。 */
export const H2H_RHYTHM_SONGS: RhythmSong[] = [];

/** IVE の曲。原曲音源が public/ive-audio/ に入ったらここに追加する。
 * 形は ILLIT と同じ (audioFile: "/ive-audio/<id>.opus.b64")。 */
export const IVE_RHYTHM_SONGS: RhythmSong[] = [];

/** NewJeans の曲。原曲音源が public/newjeans-audio/ に入ったらここに追加する。
 * 形は ILLIT と同じ (audioFile: "/newjeans-audio/<id>.opus.b64")。 */
export const NEWJEANS_RHYTHM_SONGS: RhythmSong[] = [];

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
  })),
  ...AESPA_RHYTHM_SONGS,
  ...H2H_RHYTHM_SONGS,
  ...IVE_RHYTHM_SONGS,
  ...NEWJEANS_RHYTHM_SONGS,
];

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

/** 難易度ごとの譜面密度。stepBeats = 判定グリッドの刻み (拍)、
 * prob = その刻みにノーツを置く確率。 */
const DIFF_CFG: Record<
  RhythmDifficulty,
  { stepBeats: number; prob: number; holdProb: number; chordProb: number }
> = {
  // 4 分音符中心、単発のみ。
  easy: { stepBeats: 1, prob: 0.55, holdProb: 0, chordProb: 0 },
  // 8 分中心、ホールド少し。
  normal: { stepBeats: 0.5, prob: 0.5, holdProb: 0.05, chordProb: 0.03 },
  // 8 分中心で密度アップ、ホールド・同時押しあり。
  hard: { stepBeats: 0.5, prob: 0.62, holdProb: 0.1, chordProb: 0.08 },
  // 16 分も使う、最も密度が高い。
  expert: { stepBeats: 0.25, prob: 0.52, holdProb: 0.12, chordProb: 0.12 },
};

/** 曲の BPM と長さから譜面を自動生成する。 */
export function generateChart(song: RhythmSong, difficulty: RhythmDifficulty): RhythmChart {
  const cfg = DIFF_CFG[difficulty];
  const rand = mulberry32(fnv1a(`${song.id}:${difficulty}`));
  const beatMs = 60000 / song.bpm;
  const startMs = 8 * beatMs; // 2 小節の導入 (プレイヤーが構える時間)
  const endMs = song.durationSec * 1000 - 1500; // 曲末 1.5 秒前で打ち切り
  const notes: RhythmNote[] = [];
  // レーンごとのホールド占有終了時刻 (その時刻までは同レーンに置かない)。
  const blockedUntil: number[] = [0, 0, 0, 0, 0];
  let lastLane = -1;
  let sameLaneRun = 0;
  const stepMs = cfg.stepBeats * beatMs;
  const totalSteps = Math.max(0, Math.floor((endMs - startMs) / stepMs));
  for (let i = 0; i <= totalSteps; i++) {
    const t = Math.round(startMs + i * stepMs);
    if (t > endMs) break;
    if (rand() > cfg.prob) continue;
    // レーン選択 (同じレーン 3 連は避ける)。
    let lane = Math.floor(rand() * 5);
    if (lane === lastLane) {
      sameLaneRun++;
      if (sameLaneRun >= 3) {
        lane = (lane + 1 + Math.floor(rand() * 4)) % 5;
        sameLaneRun = 1;
      }
    } else {
      sameLaneRun = 1;
    }
    if (blockedUntil[lane] > t) continue;
    // ロングノーツ (ホールド)。
    if (cfg.holdProb > 0 && rand() < cfg.holdProb) {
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
    // 同時押し (コード)。
    if (cfg.chordProb > 0 && rand() < cfg.chordProb) {
      const others = [0, 1, 2, 3, 4].filter((l) => l !== lane && blockedUntil[l] <= t);
      if (others.length > 0) {
        const lane2 = others[Math.floor(rand() * others.length)];
        notes.push({ time: t, lane: lane2, type: "tap" });
      }
    }
    lastLane = lane;
  }
  notes.sort((a, b) => a.time - b.time || a.lane - b.lane);
  const taps = notes.filter((n) => n.type === "tap").length;
  const holds = notes.length - taps;
  const totalJudgments = taps + holds * 2;
  const playMin = (endMs - startMs) / 60000;
  const notesPerMin = playMin > 0 ? Math.round(notes.length / playMin) : 0;
  const level = Math.max(1, Math.min(30, Math.round(notesPerMin / 11)));
  return { songId: song.id, difficulty, level, notes, totalJudgments, notesPerMin };
}

// ---- 判定 ----

/** 判定窓 (ms)。プロセカの判定に近い値。 */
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

/** 原曲音源 (.b64) を fetch して Blob URL にする (キャッシュあり)。
 * illitBgm.ts の getIllitAudioUrl と同じ方式。ブラウザ専用。 */
export async function loadRhythmAudio(song: RhythmSong): Promise<string | null> {
  const cached = rhythmAudioUrlCache.get(song.id);
  if (cached) return cached;
  if (typeof window === "undefined") return null;
  try {
    const res = await fetch(song.audioFile);
    if (!res.ok) return null;
    const b64 = (await res.text()).trim();
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const url = URL.createObjectURL(new Blob([bytes], { type: mimeForAudioFile(song.audioFile) }));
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

/** 秒を m:ss にする。 */
export function formatRhythmTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}
