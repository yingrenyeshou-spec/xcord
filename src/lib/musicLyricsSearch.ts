// 歌詞フレーズ検索 (全曲横断)。
// 歌詞本文は public/lyrics/<songId>.lrc.b64 (297 曲) にあり、
// 1 曲ずつ fetch しないと本文が分からない。全曲を一括で読むと重いので、
// 最初の検索実行時に同時数制限付きで並行 fetch してメモリ内インデックスを
// 構築し、2 回目以降はそのインデックスを即時検索する。
// 個別の fetch とキャッシュは lyrics.ts の loadLyrics に任せる
// (歌詞パネルで既に読んだ曲は再 fetch されない)。

import { loadLyrics } from "./lyrics";
import { LYRICS_INDEX } from "./lyricsIndex";
import { ALL_MUSIC_SONGS, getMusicArtist, getMusicSong } from "./musicLibrary";

/** 検索結果 1 件 (該当行)。 */
export interface LyricsSearchHit {
  songId: string;
  /** 曲名。ライブラリに無い曲は songId をそのまま入れる。 */
  title: string;
  /** アーティスト表示名。ライブラリに無い曲は空文字。 */
  artistName: string;
  /** 該当行の本文 (原文のまま)。 */
  lineText: string;
  /** 同期歌詞の時刻 (ms)。plain 歌詞は null。 */
  timeMs: number | null;
  /** 曲内での行番号 (0 始まり)。 */
  lineIndex: number;
}

export interface LyricsSearchResult {
  /** 上限 (limit) までの該当行。曲順 → 時刻順。 */
  hits: LyricsSearchHit[];
  /** 上限で切る前の総該当行数。 */
  total: number;
}

export interface LyricsIndexProgress {
  loaded: number;
  total: number;
}

/** インデックス構築時の同時 fetch 数。 */
const INDEX_CONCURRENCY = 8;
/** 既定の結果上限 (行数)。 */
const DEFAULT_LIMIT = 200;

interface IndexedLine {
  text: string;
  timeMs: number | null;
  /** 正規化済み本文 (照合用)。 */
  norm: string;
}

interface IndexedSong {
  songId: string;
  title: string;
  artistName: string;
  lines: IndexedLine[];
}

/**
 * 照合用の正規化: NFKC (全角→半角など) → 小文字化 →
 * 空白と句読点を全て除去する。歌詞はフレーズ間に空白が入ることが多く、
 * 入力側に空白が無くても当たるように空白は「圧縮」ではなく除去する。
 */
export function normalizeLyricsText(s: string): string {
  return s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s　、。・！？!?…‥「」『』（）()【】\[\]"'’‘“”~〜\-—–_.,:;：；/\\|]+/g, "");
}

/** 歌詞がある曲の総数 (検索対象)。fetch 不要。 */
export function lyricsSearchSongCount(): number {
  return Object.keys(LYRICS_INDEX).length;
}

let index: IndexedSong[] | null = null;
let indexPromise: Promise<IndexedSong[]> | null = null;
/** 構築中の進捗購読者と直近の進捗 (後から来た呼び出しにも届ける)。 */
const progressListeners = new Set<(progress: LyricsIndexProgress) => void>();
let lastProgress: LyricsIndexProgress = { loaded: 0, total: 0 };

function emitProgress(progress: LyricsIndexProgress): void {
  lastProgress = progress;
  for (const listener of progressListeners) listener(progress);
}

/** インデックス構築済みか (済んでいれば検索は即時)。 */
export function isLyricsIndexReady(): boolean {
  return index !== null;
}

/**
 * 検索対象の曲 id 列。ライブラリの曲順を優先し、
 * ライブラリに無い歌詞だけの曲は末尾に付ける。
 */
function targetSongIds(): string[] {
  const inLibrary = ALL_MUSIC_SONGS.map((s) => s.id).filter((id) => id in LYRICS_INDEX);
  const seen = new Set(inLibrary);
  const rest = Object.keys(LYRICS_INDEX).filter((id) => !seen.has(id));
  return [...inLibrary, ...rest];
}

async function loadIndexedSong(songId: string): Promise<IndexedSong> {
  const song = getMusicSong(songId);
  const data = await loadLyrics(songId).catch(() => null);
  const lines: IndexedLine[] = [];
  if (data?.kind === "synced") {
    for (const line of data.lines) {
      const text = line.text.trim();
      if (!text) continue;
      lines.push({ text, timeMs: line.timeMs, norm: normalizeLyricsText(text) });
    }
  } else if (data?.kind === "plain") {
    for (const raw of data.lines) {
      const text = raw.trim();
      if (!text) continue;
      // plain でもタイムスタンプ付き行が混ざる場合に備え、行頭の [mm:ss] は落とす。
      const cleaned = text.replace(/^\[\d+:\d+(?:\.\d+)?\]\s*/, "");
      if (!cleaned) continue;
      lines.push({ text: cleaned, timeMs: null, norm: normalizeLyricsText(cleaned) });
    }
  }
  return {
    songId,
    title: song?.title ?? songId,
    artistName: song ? getMusicArtist(song.artist).name : "",
    lines,
  };
}

/**
 * インデックスを構築する (初回のみ fetch が走る)。
 * 同時に呼ばれても 1 回の構築を共有する。onProgress は
 * 構築中だけ呼ばれ、構築済みなら即座に完了分が 1 回呼ばれる。
 */
export function ensureLyricsIndex(
  onProgress?: (progress: LyricsIndexProgress) => void,
): Promise<void> {
  if (index) {
    onProgress?.({ loaded: index.length, total: index.length });
    return Promise.resolve();
  }
  if (onProgress) {
    progressListeners.add(onProgress);
    onProgress(lastProgress);
  }
  if (!indexPromise) {
    const ids = targetSongIds();
    const results: IndexedSong[] = new Array(ids.length);
    let next = 0;
    let loaded = 0;
    emitProgress({ loaded: 0, total: ids.length });
    const worker = async (): Promise<void> => {
      while (next < ids.length) {
        const i = next++;
        results[i] = await loadIndexedSong(ids[i]);
        loaded += 1;
        emitProgress({ loaded, total: ids.length });
      }
    };
    indexPromise = Promise.all(
      Array.from({ length: Math.min(INDEX_CONCURRENCY, ids.length) }, () => worker()),
    ).then(() => {
      index = results;
      progressListeners.clear();
      return results;
    });
  }
  return indexPromise.then(() => {
    if (onProgress) progressListeners.delete(onProgress);
  });
}

/**
 * フレーズ部分一致検索。大文字小文字・全角半角・空白・句読点の違いは
 * normalizeLyricsText で吸収する。初回はインデックス構築を待つため
 * onProgress で進捗を受け取れる。空クエリは結果 0 件。
 */
export async function searchLyrics(
  query: string,
  options?: {
    limit?: number;
    onProgress?: (progress: LyricsIndexProgress) => void;
  },
): Promise<LyricsSearchResult> {
  const normQuery = normalizeLyricsText(query);
  if (!normQuery) return { hits: [], total: 0 };
  await ensureLyricsIndex(options?.onProgress);
  const limit = options?.limit ?? DEFAULT_LIMIT;
  const hits: LyricsSearchHit[] = [];
  let total = 0;
  for (const song of index ?? []) {
    for (let i = 0; i < song.lines.length; i++) {
      const line = song.lines[i];
      if (!line.norm.includes(normQuery)) continue;
      total += 1;
      if (hits.length < limit) {
        hits.push({
          songId: song.songId,
          title: song.title,
          artistName: song.artistName,
          lineText: line.text,
          timeMs: line.timeMs,
          lineIndex: i,
        });
      }
    }
  }
  return { hits, total };
}
