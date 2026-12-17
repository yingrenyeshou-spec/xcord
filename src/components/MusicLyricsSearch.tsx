// 歌詞フレーズ検索。全曲の歌詞からフレーズ部分一致で探し、
// 該当行を押すとその時刻から再生できるよう onPlayAt を呼ぶ。
// 初回検索時は全曲分の歌詞 fetch が走る (musicLyricsSearch.ts が
// 同時数制限 + メモリキャッシュを持つ) ので進捗バーを出す。
// 2 回目以降は即時で、入力のたびに検索し直す。
// このコンポーネント自体は /music への配線をしていない (親が置くだけで使える)。
"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { LoaderCircle, Play, Search } from "lucide-react";
import {
  isLyricsIndexReady,
  lyricsSearchSongCount,
  normalizeLyricsText,
  searchLyrics,
  type LyricsIndexProgress,
  type LyricsSearchHit,
} from "@/lib/musicLyricsSearch";

export interface MusicLyricsSearchProps {
  /** 該当行を押したとき。timeMs は同期歌詞の時刻 (plain 歌詞は 0)。 */
  onPlayAt?: (songId: string, timeMs: number) => void;
  /** 入力欄に最初からフォーカスするか。 */
  autoFocus?: boolean;
}

function formatTime(timeMs: number | null): string {
  if (timeMs === null) return "—";
  const totalSec = Math.floor(timeMs / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/** 該当部分を太字にする。空白・句読点の正規化で当たった場合はそのまま返す。 */
function renderHighlightedLine(lineText: string, query: string) {
  const q = query.trim();
  if (!q) return lineText;
  const at = lineText.toLowerCase().indexOf(q.toLowerCase());
  if (at < 0) return lineText;
  return (
    <>
      {lineText.slice(0, at)}
      <mark className="bg-transparent font-bold text-[var(--accent)]">
        {lineText.slice(at, at + q.length)}
      </mark>
      {lineText.slice(at + q.length)}
    </>
  );
}

export default function MusicLyricsSearch({ onPlayAt, autoFocus = false }: MusicLyricsSearchProps) {
  const [query, setQuery] = useState("");
  const [searchedQuery, setSearchedQuery] = useState("");
  const [hits, setHits] = useState<LyricsSearchHit[] | null>(null);
  const [total, setTotal] = useState(0);
  const [progress, setProgress] = useState<LyricsIndexProgress | null>(null);
  const [searching, setSearching] = useState(false);
  // 古い検索の結果で新しい結果を上書きしないための世代番号。
  const searchSeq = useRef(0);
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const runSearch = useCallback(async (rawQuery: string) => {
    const seq = ++searchSeq.current;
    if (!normalizeLyricsText(rawQuery)) {
      setHits(null);
      setTotal(0);
      setSearchedQuery("");
      setProgress(null);
      setSearching(false);
      return;
    }
    setSearching(true);
    try {
      const result = await searchLyrics(rawQuery, {
        onProgress: (p) => {
          if (searchSeq.current === seq && p.loaded < p.total) setProgress(p);
        },
      });
      if (searchSeq.current !== seq) return;
      setHits(result.hits);
      setTotal(result.total);
      setSearchedQuery(rawQuery);
    } finally {
      if (searchSeq.current === seq) {
        setSearching(false);
        setProgress(null);
      }
    }
  }, []);

  useEffect(
    () => () => {
      if (debounceTimer.current) clearTimeout(debounceTimer.current);
    },
    [],
  );

  const handleChange = (value: string) => {
    setQuery(value);
    // インデックス構築済みなら入力のたびに即時検索。
    // 未構築の間は重い fetch を勝手に始めず、検索ボタン / Enter を待つ。
    if (!isLyricsIndexReady()) return;
    if (debounceTimer.current) clearTimeout(debounceTimer.current);
    debounceTimer.current = setTimeout(() => void runSearch(value), 150);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (debounceTimer.current) clearTimeout(debounceTimer.current);
    void runSearch(query);
  };

  const progressPct =
    progress && progress.total > 0 ? Math.round((progress.loaded / progress.total) * 100) : 0;

  return (
    <section
      aria-label="歌詞検索"
      className="rounded-[var(--radius-lg)] border border-[var(--panel-border)] bg-[var(--bg-secondary)] p-4 text-[var(--text-primary)]"
    >
      <div className="flex items-center gap-2">
        <span className="shrink-0 text-[var(--accent)]">
          <Search size={18} />
        </span>
        <h3 className="flex-1 text-[length:var(--font-size-lg)] font-bold">歌詞検索</h3>
        <span className="text-[length:var(--font-size-xs)] text-[var(--text-muted)]">
          {lyricsSearchSongCount()}曲
        </span>
      </div>

      <form onSubmit={handleSubmit} className="mt-3 flex gap-2">
        <input
          type="search"
          value={query}
          onChange={(e) => handleChange(e.target.value)}
          autoFocus={autoFocus}
          placeholder="歌詞のフレーズ"
          aria-label="歌詞のフレーズ"
          className="h-10 min-w-0 flex-1 rounded-[var(--radius-md)] bg-[var(--bg-tertiary)] px-3 text-[length:var(--font-size-base)] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:outline focus:outline-2 focus:outline-[var(--accent)]"
        />
        <button
          type="submit"
          disabled={searching || !normalizeLyricsText(query)}
          className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-[var(--radius-md)] bg-[var(--accent-btn)] px-4 text-[length:var(--font-size-sm)] font-semibold text-white transition-opacity disabled:opacity-50"
        >
          {searching ? <LoaderCircle size={14} className="animate-spin" /> : <Search size={14} />}
          検索
        </button>
      </form>

      {progress && (
        <div className="mt-3" role="status" aria-live="polite">
          <div className="flex items-center justify-between text-[length:var(--font-size-xs)] text-[var(--text-muted)]">
            <span>歌詞を読み込み中</span>
            <span>
              {progress.loaded} / {progress.total}曲
            </span>
          </div>
          <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-[var(--bg-tertiary)]">
            <div
              className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-[var(--motion-base)]"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        </div>
      )}

      {hits !== null && !searching && (
        <p className="mt-3 text-[length:var(--font-size-xs)] text-[var(--text-muted)]">
          {total === 0
            ? `「${searchedQuery}」を含む歌詞はありません`
            : total > hits.length
              ? `${total}行（先頭${hits.length}行を表示）`
              : `${total}行`}
        </p>
      )}

      {hits !== null && hits.length > 0 && (
        <ul className="mt-1 max-h-96 divide-y divide-[var(--panel-border)] overflow-y-auto overscroll-contain">
          {hits.map((hit) => {
            const row = (
              <>
                <span className="w-10 shrink-0 pt-0.5 text-right text-[length:var(--font-size-xs)] tabular-nums text-[var(--text-muted)]">
                  {formatTime(hit.timeMs)}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[length:var(--font-size-base)] leading-snug">
                    {renderHighlightedLine(hit.lineText, searchedQuery)}
                  </span>
                  <span className="mt-0.5 block truncate text-[length:var(--font-size-xs)] text-[var(--text-muted)]">
                    {hit.title}
                    {hit.artistName ? ` ・ ${hit.artistName}` : ""}
                  </span>
                </span>
                {onPlayAt && <Play size={14} className="mt-1 shrink-0 text-[var(--text-muted)]" />}
              </>
            );
            return (
              <li key={`${hit.songId}-${hit.lineIndex}`}>
                {onPlayAt ? (
                  <button
                    type="button"
                    onClick={() => onPlayAt(hit.songId, hit.timeMs ?? 0)}
                    className="flex w-full items-start gap-2 rounded-[var(--radius-md)] px-2 py-2 text-left transition-colors hover:bg-[var(--bg-tertiary)]"
                  >
                    {row}
                  </button>
                ) : (
                  <div className="flex items-start gap-2 px-2 py-2">{row}</div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
