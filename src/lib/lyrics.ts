// 歌詞の読み込み・パース・設定。
// 歌詞本文は public/lyrics/<songId>.lrc.b64 (base64) にネイティブ保存してあり、
// 実行時の外部依存はない (LRCLIB へのアクセスは取得時のみ)。
// 同期歌詞は LRC 形式 ([mm:ss.xx] 行)、通常歌詞はタイムスタンプなしの
// テキスト。歌詞がない曲は LYRICS_INDEX に存在しない。
import { LYRICS_INDEX, type LyricsMeta } from "./lyricsIndex";

export interface LyricLine {
  timeMs: number;
  text: string;
}

export type LyricsData =
  | { kind: "synced"; lines: LyricLine[] }
  | { kind: "plain"; lines: string[] };

/** 歌詞ファイルのキャッシュバスター。歌詞の中身を差し替えたら上げる。 */
const LYRICS_VERSION = "lyrics1";

/** 音源ファイル側に余分なイントロがあり、歌詞が早く出る曲の補正 (ms)。
 * h2h-iconic-heart-jp: 実音源 232.7s に対し公式 189s。エンベロープ相互相関で
 * +33.2s・相関 0.939 を確認 (2026-11-20)。音源の頭を切ると譜面の再測定が
 * 要るため、歌詞側だけずらす。 */
const LYRICS_OFFSET_MS: Record<string, number> = {
  "h2h-iconic-heart-jp": 33200,
};

const cache = new Map<string, Promise<LyricsData | null>>();

export function hasLyrics(songId: string): boolean {
  return songId in LYRICS_INDEX;
}

export function getLyricsMeta(songId: string): LyricsMeta | null {
  return LYRICS_INDEX[songId] ?? null;
}

const TS_RE = /\[(\d+):(\d+(?:\.\d+)?)\]/g;
const OFFSET_RE = /\[offset:\s*([+-]?\d+)\]/i;

/** LRC テキストをパースする。タイムスタンプのない行は捨てる。 */
export function parseLrc(text: string): LyricLine[] {
  let offsetMs = 0;
  const m = OFFSET_RE.exec(text);
  if (m) offsetMs = Number(m[1]);
  const out: LyricLine[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trimEnd();
    if (!line) continue;
    TS_RE.lastIndex = 0;
    const stamps: number[] = [];
    let sm: RegExpExecArray | null;
    while ((sm = TS_RE.exec(line)) !== null) {
      stamps.push((Number(sm[1]) * 60 + Number(sm[2])) * 1000);
    }
    if (stamps.length === 0) continue;
    const body = line.replace(TS_RE, "").trim();
    for (const t of stamps) {
      out.push({ timeMs: Math.max(0, t + offsetMs), text: body });
    }
  }
  out.sort((a, b) => a.timeMs - b.timeMs);
  return out;
}

/** 歌詞を読み込む (1曲1回だけ fetch し、メモリにキャッシュする)。 */
export function loadLyrics(songId: string): Promise<LyricsData | null> {
  const meta = LYRICS_INDEX[songId];
  if (!meta) return Promise.resolve(null);
  const hit = cache.get(songId);
  if (hit) return hit;
  const p = fetch(`/lyrics/${songId}.lrc.b64?v=${LYRICS_VERSION}`)
    .then((r) => (r.ok ? r.text() : null))
    .then((b64) => {
      if (!b64) return null;
      const text = decodeB64(b64.trim());
      if (meta.kind === "synced") {
        const off = LYRICS_OFFSET_MS[songId] ?? 0;
        const lines = parseLrc(text).map((l) => ({ ...l, timeMs: l.timeMs + off }));
        return { kind: "synced", lines } satisfies LyricsData;
      }
      return { kind: "plain", lines: text.split("\n") } satisfies LyricsData;
    })
    .catch(() => null);
  cache.set(songId, p);
  return p;
}

function decodeB64(b64: string): string {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder("utf-8").decode(bytes);
}

/** 再生位置 (ms) における現在の行のインデックス。まだ始まっていなければ -1。 */
export function findCurrentLine(lines: LyricLine[], timeMs: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].timeMs <= timeMs) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

// ---- 設定 (localStorage。RhythmGame の offset 保存と同じ方式) ----

const KANA_KEY = "xcord:lyrics-kana";
const RHYTHM_KEY = "xcord:rhythm-lyrics";

/** カタカナ読みの表示 (既定 ON)。 */
export function loadLyricsKanaEnabled(): boolean {
  try {
    return localStorage.getItem(KANA_KEY) !== "0";
  } catch {
    return true;
  }
}

export function saveLyricsKanaEnabled(v: boolean): void {
  try {
    localStorage.setItem(KANA_KEY, v ? "1" : "0");
  } catch {
    /* 保存できなくても表示は続ける */
  }
}

/** リズムゲーム中の歌詞表示 (既定 ON。OFF にすれば歌詞は一切出ない)。 */
export function loadRhythmLyricsEnabled(): boolean {
  try {
    return localStorage.getItem(RHYTHM_KEY) !== "0";
  } catch {
    return true;
  }
}

export function saveRhythmLyricsEnabled(v: boolean): void {
  try {
    localStorage.setItem(RHYTHM_KEY, v ? "1" : "0");
  } catch {
    /* 保存できなくても表示は続ける */
  }
}
