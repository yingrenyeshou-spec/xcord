"use client";
// 歌詞ビュー。/music の再生中カードとリズムゲームの歌詞ストリップで共用する。
// 同期歌詞: 現在の行をハイライトし、自動スクロールで追いかける。
// 通常歌詞: 全文を表示する (ハイライトなし)。
// 韓国語の行には原文の下にカタカナの読みを表示する (オン/オフ可)。
// 歌詞がない曲・読み込み失敗のときは何も表示しない。
import { useEffect, useMemo, useRef, useState } from "react";
import {
  findCurrentLine,
  hasLyrics,
  loadLyrics,
  loadLyricsKanaEnabled,
  saveLyricsKanaEnabled,
  type LyricLine,
  type LyricsData,
} from "@/lib/lyrics";
import { hangulToKatakana, hasHangul } from "@/lib/koreanKana";

interface LyricsViewProps {
  /** 曲 ID。null のときは何も表示しない。 */
  songId: string | null;
  /** 再生位置 (秒)。同期歌詞の現在行の判定に使う。 */
  positionSec: number;
  /** true のとき現在行だけを表示する (リズムゲーム用)。 */
  compact?: boolean;
  className?: string;
  /** フローティング表示用：カード枠・外側パディングなしで中身だけ描く
   * (外側のパネルが枠になる)。自動スクロールも内側の枠の中だけで行う。 */
  bare?: boolean;
  /** 同期歌詞の行タップでその行の時刻 (ms) にシークする (渡したときだけ行がタップ可)。
   * 時刻を持たない通常歌詞の行はタップ不可のまま。 */
  onSeekLine?: (timeMs: number) => void;
  /** true のとき現在行を text-2xl 級に大きくする (フルスクリーン再生画面用)。
   * 既定は従来どおり text-lg。 */
  largeCurrent?: boolean;
}

export default function LyricsView({ songId, positionSec, compact, className, bare, onSeekLine, largeCurrent }: LyricsViewProps) {
  const [lyrics, setLyrics] = useState<LyricsData | null | undefined>(undefined);
  const [kanaEnabled, setKanaEnabled] = useState(() => loadLyricsKanaEnabled());
  const lineRefs = useRef<(HTMLDivElement | null)[]>([]);
  // bare 表示のときのスクロール枠 (自動スクロールはこの中だけで行う)。
  const containerRef = useRef<HTMLDivElement | null>(null);
  // ユーザーが手でスクロールしてから 10 秒は自動スクロールを止める。
  const userScrolledAtRef = useRef(0);
  const programmaticUntilRef = useRef(0);

  useEffect(() => {
    if (!songId || !hasLyrics(songId)) {
      setLyrics(null);
      return;
    }
    let alive = true;
    setLyrics(undefined);
    loadLyrics(songId).then((d) => {
      if (alive) setLyrics(d);
    });
    return () => {
      alive = false;
    };
  }, [songId]);

  const currentIndex = useMemo(() => {
    if (!lyrics || lyrics.kind !== "synced") return -1;
    return findCurrentLine(lyrics.lines, positionSec * 1000);
  }, [lyrics, positionSec]);

  // 現在行が変わったら自動スクロール (ユーザーが手で読んでいるときは邪魔しない)。
  // ページ全体は動かさず、歌詞の枠の中だけスクロールする
  // (旧式は scrollIntoView でページ全体を動かしていたため、再生中に
  // ページが勝手に動いて見えた)。
  useEffect(() => {
    if (compact || currentIndex < 0) return;
    if (Date.now() - userScrolledAtRef.current < 10000) return;
    const el = lineRefs.current[currentIndex];
    if (!el) return;
    programmaticUntilRef.current = Date.now() + 700;
    const container = containerRef.current;
    if (!container) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    container.scrollTo({
      top: el.offsetTop - container.clientHeight / 2 + el.clientHeight / 2,
      behavior: "smooth",
    });
  }, [currentIndex, compact, bare]);

  const onScroll = () => {
    if (Date.now() < programmaticUntilRef.current) return;
    userScrolledAtRef.current = Date.now();
  };

  const toggleKana = () => {
    const next = !kanaEnabled;
    setKanaEnabled(next);
    saveLyricsKanaEnabled(next);
  };

  const hasAnyHangul = useMemo(() => {
    if (!lyrics) return false;
    const texts = lyrics.kind === "synced" ? lyrics.lines.map((l) => l.text) : lyrics.lines;
    return texts.some((t) => hasHangul(t));
  }, [lyrics]);

  const kanaFor = useMemo(() => {
    if (!lyrics || !kanaEnabled) return null;
    const map = new Map<string, string>();
    const texts = lyrics.kind === "synced" ? lyrics.lines.map((l) => l.text) : lyrics.lines;
    for (const t of texts) {
      if (t && hasHangul(t) && !map.has(t)) map.set(t, hangulToKatakana(t));
    }
    return map;
  }, [lyrics, kanaEnabled]);

  // 同期歌詞の 1 行。bare / 通常の両方で共用する (表示の差が出ないように)。
  // onSeekLine があるときだけ行がタップ可 (hover で強調)。現在行は
  // largeCurrent のとき text-2xl 級・太字・明るい色、他行は text-sm・muted。
  const renderSyncedLine = (line: LyricLine, i: number) => {
    const isCurrent = i === currentIndex;
    const kana = kanaFor ? kanaFor.get(line.text) : undefined;
    const canSeek = !!onSeekLine && Number.isFinite(line.timeMs) && line.timeMs >= 0;
    return (
      <div
        key={`${line.timeMs}-${i}`}
        ref={(el) => {
          lineRefs.current[i] = el;
        }}
        onClick={canSeek ? () => onSeekLine(line.timeMs) : undefined}
        onKeyDown={
          canSeek
            ? (e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onSeekLine(line.timeMs);
                }
              }
            : undefined
        }
        role={canSeek ? "button" : undefined}
        tabIndex={canSeek ? 0 : undefined}
        title={canSeek ? "タップしてこの行から再生" : undefined}
        aria-label={canSeek ? `この行から再生: ${line.text || "♪"}` : undefined}
        className={`px-2 py-1.5 rounded-lg transition-colors ${
          isCurrent
            ? largeCurrent
              ? "bg-[var(--accent)]/15 font-bold text-2xl leading-snug"
              : "bg-[var(--accent)]/15 font-bold text-lg leading-snug"
            : "text-sm text-muted"
        } ${canSeek ? "cursor-pointer hover:bg-[var(--accent)]/10 hover:text-inherit" : ""}`}
      >
        <div>{line.text || "♪"}</div>
        {kana && (
          <div className={`text-xs ${isCurrent ? "text-muted" : "text-muted/70"}`}>{kana}</div>
        )}
      </div>
    );
  };

  if (!songId || lyrics === null) return null;
  if (lyrics === undefined) {
    if (compact) return null;
    if (bare) return <p className="text-sm text-muted px-1 py-2">読み込み中…</p>;
    return (
      <div className={`card p-4 ${className ?? ""}`}>
        <div className="font-bold mb-2">歌詞</div>
        <p className="text-sm text-muted">読み込み中…</p>
      </div>
    );
  }

  // ---- コンパクト表示 (リズムゲーム用): 現在行だけ ----
  if (compact) {
    if (lyrics.kind !== "synced") return null;
    const line = currentIndex >= 0 ? lyrics.lines[currentIndex] : null;
    const kana = line && kanaFor ? kanaFor.get(line.text) : undefined;
    return (
      <div className={`min-h-[3.25rem] flex flex-col items-center justify-center px-2 py-1 ${className ?? ""}`}>
        {line ? (
          <>
            <div className="text-sm font-bold text-center leading-snug line-clamp-1">{line.text || "♪"}</div>
            {kana && <div className="text-xs text-muted text-center leading-snug line-clamp-1">{kana}</div>}
          </>
        ) : (
          <div className="text-sm text-muted">♪</div>
        )}
      </div>
    );
  }

  // ---- フル表示 (/music 用) ----
  // bare のときはカード枠なしで中身だけ描く (外側がフロートパネルになる)。
  // スクロール枠は高さいっぱい (max-h-80 ではなく flex-1)。
  const header = (
    <div className="flex items-center gap-2 mb-2">
      <span className="font-bold">歌詞</span>
      <span className="text-xs text-muted">{lyrics.kind === "synced" ? "再生に合わせてハイライト" : "時間情報なし・全文表示"}</span>
      {hasAnyHangul && (
        <button
          onClick={toggleKana}
          className={`ml-auto btn !px-2 !py-1 text-xs ${kanaEnabled ? "bg-[var(--accent)]/15 font-bold" : ""}`}
          title={kanaEnabled ? "カタカナの読みを隠す" : "カタカナの読みを表示する"}
        >
          カタカナ {kanaEnabled ? "オン" : "オフ"}
        </button>
      )}
    </div>
  );
  if (bare) {
    return (
      <div className={`flex h-full flex-col ${className ?? ""}`}>
        {header}
        {lyrics.kind === "synced" ? (
          <div
            ref={containerRef}
            onScroll={onScroll}
            className="relative flex-1 overflow-y-auto pr-1 space-y-1"
          >
            {lyrics.lines.map((line, i) => renderSyncedLine(line, i))}
          </div>
        ) : (
          <div
            ref={containerRef}
            className="relative flex-1 overflow-y-auto pr-1 space-y-1"
          >
            {lyrics.lines.map((text, i) => {
              const kana = kanaFor ? kanaFor.get(text) : undefined;
              return (
                <div key={i} className="px-2 py-0.5 text-sm">
                  <div>{text || " "}</div>
                  {kana && <div className="text-xs text-muted/70">{kana}</div>}
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }
  return (
    <div className={`card p-4 ${className ?? ""}`}>
      {header}
      {lyrics.kind === "synced" ? (
        <div
          ref={containerRef}
          onScroll={onScroll}
          className={`relative overflow-y-auto pr-1 space-y-1 ${largeCurrent ? "max-h-[55vh]" : "max-h-80"}`}
        >
          {lyrics.lines.map((line, i) => renderSyncedLine(line, i))}
        </div>
      ) : (
        <div className="max-h-80 overflow-y-auto pr-1 space-y-1">
          {lyrics.lines.map((text, i) => {
            const kana = kanaFor ? kanaFor.get(text) : undefined;
            return (
              <div key={i} className="px-2 py-0.5 text-sm">
                <div>{text || " "}</div>
                {kana && <div className="text-xs text-muted/70">{kana}</div>}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
