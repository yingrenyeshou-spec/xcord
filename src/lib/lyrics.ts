// 歌詞の読み込み・パース・設定。
// 歌詞本文は public/lyrics/<songId>.lrc.b64 (base64) にネイティブ保存してあり、
// 実行時の外部依存はない (LRCLIB へのアクセスは取得時のみ)。
// 同期歌詞は LRC 形式 ([mm:ss.xx] 行)、通常歌詞はタイムスタンプなしの
// テキスト。歌詞がない曲は LYRICS_INDEX に存在しない。
import { LYRICS_INDEX, type LyricsKind, type LyricsMeta } from "./lyricsIndex";

export interface LyricLine {
  timeMs: number;
  text: string;
}

export type LyricsData =
  | { kind: "synced"; lines: LyricLine[] }
  | { kind: "plain"; lines: string[] };

/** 歌詞ファイルのキャッシュバスター。歌詞の中身を差し替えたら上げる。 */
const LYRICS_VERSION = "lyrics2";

/** 和訳ファイルのキャッシュバスター。LYRICS_VERSION とは別。
 * 和訳の中身を差し替えたら上げる (原文の差し替えでは上げない)。 */
const TRANSLATION_VERSION = "ja1";

/**
 * 和訳がある曲の songId 集合。fetch 不要で同期的に判定するための
 * 唯一の真実の源 (source of truth)。
 *
 * 和訳ファイル (public/lyrics/<songId>.ja.lrc.b64) を追加・削除するときは
 * この集合も同時に更新すること。ずれていると hasTranslation() が誤判定し、
 * loadTranslation() が 404 を fetch して null を返す (安全側には倒れるが
 * 無駄な fetch が発生する)。プローブ
 * (~/workspace/xcord-impl/lyrics-translation-probe-2026-11-26/probe.cjs)
 * が集合とディスク上の .ja.lrc.b64 の一致を検証する。
 */
const TRANSLATION_SONG_IDS: ReadonlySet<string> = new Set<string>([
  // 和訳あり 36 曲 (2026-11-26 第1弾。ディスク上の .ja.lrc.b64 と一致)。
  // 新しい曲の和訳を追加するときはここにも songId を追加すること。
  "aespa-armageddon",
  "aespa-drama",
  "aespa-next-level",
  "aespa-spicy",
  "aespa-supernova",
  "aespa-whiplash",
  "all-for-you",
  "cherish",
  "h2h-butterflies",
  "h2h-iconic-heart",
  "h2h-the-chase",
  "ive-after-like",
  "ive-attitude",
  "ive-baddie",
  "ive-eleven",
  "ive-heya",
  "ive-i-am",
  "ive-kitsch",
  "ive-looks-can-kill",
  "ive-love-dive",
  "ive-rebel-heart",
  "lessera-antifragile",
  "lessera-crazy",
  "lessera-easy",
  "lessera-fearless",
  "lessera-perfect-night",
  "lucky-girl-syndrome",
  "magnetic",
  "newjeans-attention",
  "newjeans-ditto",
  "newjeans-how-sweet",
  "newjeans-hype-boy",
  "newjeans-omg",
  "newjeans-super-shy",
  "twice-cheer-up",
  "twice-fancy",
]);

/** 音源ファイル側に余分なイントロがあり、歌詞が早く出る曲の補正 (ms)。
 * h2h-iconic-heart-jp: 実音源 232.7s に対し公式 189s。エンベロープ相互相関で
 * +33.2s・相関 0.939 を確認 (2026-11-20)。音源の頭を切ると譜面の再測定が
 * 要るため、歌詞側だけずらす。 */
const LYRICS_OFFSET_MS: Record<string, number> = {
};

const cache = new Map<string, Promise<LyricsData | null>>();
const translationCache = new Map<string, Promise<LyricsData | null>>();

export function hasLyrics(songId: string): boolean {
  return songId in LYRICS_INDEX;
}

/**
 * 和訳があるかどうか。fetch 不要の同期的判定。
 * TRANSLATION_SONG_IDS (定数集合) を見るだけなので、描画時の条件分岐
 * (トグル表示の有無など) にそのまま使える。loadTranslation() の結果で
 * 判定する方式は非同期になり、表示のちらつきと曲ごとの余分な fetch が
 * 出るため採用していない。集合がディスクとずれた場合の検出はプローブに
 * 任せる (上記 TRANSLATION_SONG_IDS のコメント参照)。
 */
export function hasTranslation(songId: string): boolean {
  return TRANSLATION_SONG_IDS.has(songId);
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

/**
 * 和訳を読み込む (1曲1回だけ fetch し、メモリにキャッシュする)。
 * 形式は public/lyrics/<songId>.ja.lrc.b64 (base64 の UTF-8 LRC テキスト)。
 * 原文と同じ parseLrc / split("\n") でパースし、原文と同じ
 * LYRICS_OFFSET_MS を適用する (和訳は原文と同一タイムスタンプのため)。
 * 和訳がない曲 (hasTranslation() が false) や 404 の場合は null を返す。
 * キャッシュバスターは原文とは別の TRANSLATION_VERSION。
 */
export function loadTranslation(songId: string): Promise<LyricsData | null> {
  if (!hasTranslation(songId)) return Promise.resolve(null);
  const hit = translationCache.get(songId);
  if (hit) return hit;
  const meta = LYRICS_INDEX[songId];
  const p = fetch(`/lyrics/${songId}.ja.lrc.b64?v=${TRANSLATION_VERSION}`)
    .then((r) => (r.ok ? r.text() : null))
    .then((b64) => {
      if (!b64) return null;
      const text = decodeB64(b64.trim());
      // kind は原文のメタに合わせる。メタが無い場合 (通常は起きない) は
      // タイムスタンプの有無で自動判定する。
      const kind: LyricsKind = meta
        ? meta.kind
        : parseLrc(text).length > 0
          ? "synced"
          : "plain";
      if (kind === "synced") {
        const off = LYRICS_OFFSET_MS[songId] ?? 0;
        const lines = parseLrc(text).map((l) => ({ ...l, timeMs: l.timeMs + off }));
        return { kind: "synced", lines } satisfies LyricsData;
      }
      return { kind: "plain", lines: text.split("\n") } satisfies LyricsData;
    })
    .catch(() => null);
  translationCache.set(songId, p);
  return p;
}

export interface PairedLyricLine {
  /** 原文側の行番号 (0始まり)。 */
  index: number;
  /** 原文の行本文。plain の場合は行文字列そのもの。 */
  original: string;
  /** 対応する和訳の行本文。対応する行がない場合は null。 */
  translation: string | null;
  /** 同期歌詞の場合のタイムスタンプ (ms)。plain の場合は null。 */
  timeMs: number | null;
}

export interface PairLyricsResult {
  /** 警告が1件も無ければ true。false の場合も pairs は安全に使える。 */
  ok: boolean;
  /** 行数・タイムスタンプのずれなどの警告文 (表示側はログ/開発者向け)。 */
  warnings: string[];
  /**
   * 原文と和訳を i行目同士で対応付けたもの。行数がずれている場合は
   * 短い方までの行だけを並べ、余った行は警告に回して捨てる
   * (表示側は原文のみ表示にフォールバックする)。
   */
  pairs: PairedLyricLine[];
}

/** タイムスタンプ比較の許容誤差 (ms)。同一文字列からのパースでも
 * 浮動小数点で 1ms 未満の誤差が出うるため。 */
const PAIR_TIME_TOLERANCE_MS = 1;

/**
 * 原文と和訳の対応付け。行数・タイムスタンプの一致を検証する。
 * ずれている場合も例外を投げず、warnings に理由を入れて ok: false を返し、
 * pairs は短い方までの安全な対応付けにする。表示側 (Aチーム) は
 * ok が false のとき和訳表示をやめて原文のみ表示する、などの
 * フォールバックに使うこと。
 */
export function pairLyrics(
  original: LyricsData,
  translation: LyricsData,
): PairLyricsResult {
  const warnings: string[] = [];
  if (original.kind !== translation.kind) {
    warnings.push(
      `kind が不一致です (原文: ${original.kind}, 和訳: ${translation.kind})。`,
    );
  }
  if (original.kind === "synced" && translation.kind === "synced") {
    const oLines = original.lines;
    const tLines = translation.lines;
    if (oLines.length !== tLines.length) {
      warnings.push(
        `行数が不一致です (原文: ${oLines.length}行, 和訳: ${tLines.length}行)。`,
      );
    }
    const n = Math.min(oLines.length, tLines.length);
    const pairs: PairedLyricLine[] = [];
    for (let i = 0; i < n; i++) {
      const o = oLines[i];
      const t = tLines[i];
      if (Math.abs(o.timeMs - t.timeMs) > PAIR_TIME_TOLERANCE_MS) {
        warnings.push(
          `${i + 1}行目のタイムスタンプが不一致です ` +
            `(原文: ${o.timeMs}ms, 和訳: ${t.timeMs}ms)。`,
        );
      }
      if (o.text.trim() !== "" && t.text.trim() === "") {
        warnings.push(`${i + 1}行目の和訳が空です。`);
      }
      pairs.push({ index: i, original: o.text, translation: t.text, timeMs: o.timeMs });
    }
    return { ok: warnings.length === 0, warnings, pairs };
  }
  // plain 同士 (または kind 不一致で片方が plain) は行文字列で対応付ける。
  const oLines: string[] =
    original.kind === "plain" ? original.lines : original.lines.map((l) => l.text);
  const tLines: string[] =
    translation.kind === "plain" ? translation.lines : translation.lines.map((l) => l.text);
  if (oLines.length !== tLines.length) {
    warnings.push(
      `行数が不一致です (原文: ${oLines.length}行, 和訳: ${tLines.length}行)。`,
    );
  }
  const n = Math.min(oLines.length, tLines.length);
  const pairs: PairedLyricLine[] = [];
  for (let i = 0; i < n; i++) {
    if (oLines[i].trim() !== "" && tLines[i].trim() === "") {
      warnings.push(`${i + 1}行目の和訳が空です。`);
    }
    pairs.push({
      index: i,
      original: oLines[i],
      translation: tLines[i],
      timeMs: original.kind === "synced" ? original.lines[i].timeMs : null,
    });
  }
  return { ok: warnings.length === 0, warnings, pairs };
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
const TRANSLATION_KEY = "xcord:lyrics-translation";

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

/** 和訳の表示 (既定 ON)。カタカナ表示の設定と同型。 */
export function loadLyricsTranslationEnabled(): boolean {
  try {
    return localStorage.getItem(TRANSLATION_KEY) !== "0";
  } catch {
    return true;
  }
}

export function saveLyricsTranslationEnabled(v: boolean): void {
  try {
    localStorage.setItem(TRANSLATION_KEY, v ? "1" : "0");
  } catch {
    /* 保存できなくても表示は続ける */
  }
}
