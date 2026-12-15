"use client";
// 「MVのある曲」シェルフ (/music トップ用。横スクロール)。
// MV がある曲 (mvLibrary.ts の MV_ENTRIES) をカードで並べ、タップで MvPlayer を開く。
// 親が onOpenMv を渡すときは開く処理を親に任せ (親の MvPlayer + playlist を使う)、
// 渡さないときはこのコンポーネント内で MvPlayer を持ち、連続再生 (playlist) 付きで開く。
// /music トップへの差し込みは mv-page-insertion-2026-11-22.md の仕様書を参照
// (page.tsx は音楽 P0 班が所有しているため、このファイル自体は page.tsx を触らない)。
import { useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Clapperboard, Play } from "lucide-react";
import { getMvEntry, MV_ENTRIES } from "@/lib/mvLibrary";
import { getMusicArtist, getMusicSong, type MusicSong } from "@/lib/musicLibrary";
import { jacketStyle, CoverImage } from "@/components/SongCover";
import MvPlayer from "@/components/MvPlayer";

function formatDuration(sec?: number): string {
  if (sec === undefined || sec === null || !Number.isFinite(sec)) return "";
  return `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;
}

/** MV がある曲の一覧 (MV_ENTRIES の順)。曲データがないものは除く。 */
export function getMvSongs(): MusicSong[] {
  const out: MusicSong[] = [];
  for (const e of MV_ENTRIES) {
    // ILLIT は mvLibrary が "illit-magnetic"、musicLibrary が "magnetic" のため
    // 接頭辞を外した ID でも探す (getMvEntry の正規化と対になる処理)。
    const s = getMusicSong(e.songId) ?? getMusicSong(e.songId.replace(/^illit-/, ""));
    if (s) out.push(s);
  }
  return out;
}

export default function MvShelf({
  songs,
  title = "MVのある曲",
  subtitle,
  onOpenMv,
}: {
  /** 並べる曲。省略時は MV がある全曲。 */
  songs?: MusicSong[];
  /** シェルフの見出し。 */
  title?: string;
  /** 見出しの下の補足 (省略時は「MV がある曲 N 曲」を自動表示)。 */
  subtitle?: string;
  /** カードをタップしたときの開く処理。省略時は内部の MvPlayer で開く。 */
  onOpenMv?: (song: MusicSong) => void;
}) {
  const allMvSongs = useMemo(() => getMvSongs(), []);
  const list = songs ?? allMvSongs;
  // 内部 MvPlayer 用 (onOpenMv がないときだけ使う)。
  const [mvSong, setMvSong] = useState<MusicSong | null>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const scrollBy = (dir: 1 | -1) => {
    const el = rowRef.current;
    if (!el) return;
    el.scrollBy({ left: dir * Math.max(200, el.clientWidth * 0.8), behavior: "smooth" });
  };

  if (list.length === 0) return null;

  const open = (s: MusicSong) => {
    if (onOpenMv) onOpenMv(s);
    else setMvSong(s);
  };

  return (
    <div className="card p-3 mb-4">
      <div className="flex flex-wrap items-center gap-2 mb-2">
        <Clapperboard size={16} className="text-red-500" />
        <h2 className="text-lg font-bold">{title}</h2>
        <span className="text-xs text-muted">
          {subtitle ?? `MVがある曲 ${list.length}曲`}
        </span>
        <span className="ml-auto hidden md:inline-flex items-center gap-1">
          <button
            type="button"
            onClick={() => scrollBy(-1)}
            aria-label="MVを左へスクロール"
            title="左へスクロール"
            className="w-7 h-7 rounded-full border border-app inline-flex items-center justify-center hover:bg-tertiary"
          >
            <ChevronLeft size={16} />
          </button>
          <button
            type="button"
            onClick={() => scrollBy(1)}
            aria-label="MVを右へスクロール"
            title="右へスクロール"
            className="w-7 h-7 rounded-full border border-app inline-flex items-center justify-center hover:bg-tertiary"
          >
            <ChevronRight size={16} />
          </button>
        </span>
        <button onClick={() => open(list[0])} className="btn !px-2 !py-1">
          <Play size={14} /> 最初から連続で観る
        </button>
      </div>
      <div ref={rowRef} className="flex gap-2 overflow-x-auto overscroll-x-contain pb-1 scroll-smooth">
        {list.map((song) => {
          const entry = getMvEntry(song.id);
          const durationSec = entry?.durationSec ?? song.durationSec;
          return (
            <div key={song.id} className="w-44 shrink-0 card p-2">
              <button
                onClick={() => open(song)}
                className="relative w-full aspect-video rounded-lg overflow-hidden flex items-center justify-center text-white"
                style={jacketStyle(song.id)}
                title={`${song.title} のMVを観る`}
                aria-label={`${song.title} のMVを観る`}
              >
                {song.cover && (
                  <CoverImage src={song.cover} alt={song.title} className="absolute inset-0 w-full h-full object-cover" />
                )}
                <span className="text-2xl font-bold text-white/90 drop-shadow">{song.title[0]}</span>
                {/* MV バッジ (サムネイル左上。目立つよう黒地+白文字)。 */}
                <span className="absolute top-1.5 left-1.5 inline-flex items-center gap-0.5 text-[10px] font-bold bg-black/70 text-white px-1.5 py-0.5 rounded-full">
                  <Clapperboard size={10} /> MV
                </span>
                <span className="absolute bottom-1.5 right-1.5 w-8 h-8 rounded-full bg-black/60 text-white flex items-center justify-center">
                  <Play size={14} className="ml-0.5" />
                </span>
                <span className="absolute bottom-1.5 left-1.5 text-[10px] font-bold bg-black/60 text-white px-1.5 py-0.5 rounded-full tabular-nums">
                  {formatDuration(durationSec)}
                </span>
              </button>
              <div className="flex items-start gap-1 mt-1.5">
                <div className="font-bold text-xs truncate flex-1" title={song.title}>
                  {song.title}
                </div>
                {/* MV バッジ (タイトル横。曲行と同じ目立つピル型)。 */}
                <span className="shrink-0 inline-flex items-center gap-0.5 bg-[var(--accent)]/15 text-[var(--accent)] font-bold text-[10px] px-1.5 py-0.5 rounded-full">
                  <Clapperboard size={10} /> MV
                </span>
              </div>
              <div className="text-[11px] text-muted truncate">
                {getMusicArtist(song.artist).name}
              </div>
            </div>
          );
        })}
      </div>
      {!onOpenMv && (
        <MvPlayer song={mvSong} onClose={() => setMvSong(null)} playlist={list} onSongChange={setMvSong} />
      )}
    </div>
  );
}
