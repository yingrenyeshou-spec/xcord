// パーソナライズドミックスの一覧 (おすすめ班)。
// 「今週の発見」(30 曲) と「お気に入りミックス」(20 曲) の 2 つ。
// 保存は musicLibrary.ts の xcord:music:mixes、生成は musicDiscovery.ts。
// 再生は /music の playSongs と同じキュー再生の呼び方
// (playIllitQueue(ids, 0, { fromStart: true })。選んだ曲は頭から再生)。
// このコンポーネント自体は /music への配線をしていない
// (page.tsx は他班が同時作業中のため触れない)。親が置くだけで使える。
"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Heart, Play, RefreshCw, Sparkles } from "lucide-react";
import {
  getMusicArtist,
  getMusicSong,
  loadMusicMixes,
  saveMusicMix,
  type SavedMusicMix,
} from "@/lib/musicLibrary";
import {
  buildFavoritesMix,
  buildWeeklyDiscoveryMix,
  FAVORITES_MIX_NAME,
  WEEKLY_DISCOVERY_MIX_NAME,
} from "@/lib/musicDiscovery";
import { playIllitQueue } from "@/lib/illitBgm";

const MIX_META: Record<string, { description: string }> = {
  [WEEKLY_DISCOVERY_MIX_NAME]: {
    description: "まだあまり聴いていない曲から、新しい出会いを 30 曲。",
  },
  [FAVORITES_MIX_NAME]: {
    description: "お気に入りと、よく聴く系統の曲を 20 曲。",
  },
};

export default function MusicMixes({
  compact = false,
  onPlayMix,
}: {
  /** true なら冒頭 3 曲のプレビューを出さない (モーダル内など狭い場所用)。 */
  compact?: boolean;
  /** ミックスの再生が始まったとき (親がプレイヤーを開く場合に使う)。 */
  onPlayMix?: (name: string, songIds: string[]) => void;
}) {
  const [mixes, setMixes] = useState<SavedMusicMix[]>([]);
  const [playingName, setPlayingName] = useState<string | null>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const scrollBy = (dir: 1 | -1) => {
    const el = rowRef.current;
    if (!el) return;
    el.scrollBy({ left: dir * Math.max(200, el.clientWidth * 0.8), behavior: "smooth" });
  };

  /** 2 つのミックスを生成し直して保存する。 */
  const refreshMixes = useCallback(() => {
    saveMusicMix(WEEKLY_DISCOVERY_MIX_NAME, buildWeeklyDiscoveryMix(30));
    saveMusicMix(FAVORITES_MIX_NAME, buildFavoritesMix(20));
    setMixes(loadMusicMixes());
  }, []);

  // 初回: 保存済みが両方あればそれを使い、無ければ生成する。
  useEffect(() => {
    const saved = loadMusicMixes();
    const hasWeekly = saved.some(
      (m) => m.name === WEEKLY_DISCOVERY_MIX_NAME && m.songIds.length > 0,
    );
    const hasFav = saved.some(
      (m) => m.name === FAVORITES_MIX_NAME && m.songIds.length > 0,
    );
    if (hasWeekly && hasFav) setMixes(saved);
    else refreshMixes();
  }, [refreshMixes]);

  const playMix = (mix: SavedMusicMix) => {
    if (mix.songIds.length === 0) return;
    playIllitQueue(mix.songIds, 0, { fromStart: true });
    setPlayingName(mix.name);
    onPlayMix?.(mix.name, mix.songIds);
  };

  const ordered = [WEEKLY_DISCOVERY_MIX_NAME, FAVORITES_MIX_NAME]
    .map((name) => mixes.find((m) => m.name === name))
    .filter((m): m is SavedMusicMix => !!m);

  return (
    <div>
      <div className="flex items-center gap-2">
        <h3 className="text-lg font-bold flex-1">ミックス</h3>
        <span className="hidden md:inline-flex items-center gap-1">
          <button
            type="button"
            onClick={() => scrollBy(-1)}
            aria-label="ミックスを左へスクロール"
            title="左へスクロール"
            className="w-7 h-7 rounded-full border border-app inline-flex items-center justify-center hover:bg-tertiary"
          >
            <ChevronLeft size={16} />
          </button>
          <button
            type="button"
            onClick={() => scrollBy(1)}
            aria-label="ミックスを右へスクロール"
            title="右へスクロール"
            className="w-7 h-7 rounded-full border border-app inline-flex items-center justify-center hover:bg-tertiary"
          >
            <ChevronRight size={16} />
          </button>
        </span>
        <button
          onClick={refreshMixes}
          className="btn !px-2 !py-1 text-xs"
          title="ミックスを作り直す"
        >
          <RefreshCw size={13} /> 作り直す
        </button>
      </div>
      <div ref={rowRef} className="mt-2 flex gap-2 overflow-x-auto overscroll-x-contain pb-1 scroll-smooth">
        {ordered.length === 0 && (
          <p className="text-xs text-muted py-2">ミックスを作っています…</p>
        )}
        {ordered.map((mix) => {
          const preview = compact
            ? []
            : mix.songIds
                .slice(0, 3)
                .map((id) => getMusicSong(id))
                .filter((s): s is NonNullable<typeof s> => !!s);
          const isWeekly = mix.name === WEEKLY_DISCOVERY_MIX_NAME;
          return (
            <div
              key={mix.name}
              className="min-w-64 flex-1 shrink-0 rounded-xl border border-app bg-primary px-3 py-2.5"
            >
              <div className="flex items-center gap-2">
                <span className="shrink-0 text-[var(--accent)]">
                  {isWeekly ? <Sparkles size={18} /> : <Heart size={18} />}
                </span>
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-bold truncate">{mix.name}</div>
                  <div className="text-xs text-muted truncate">
                    {mix.songIds.length} 曲・
                    {MIX_META[mix.name]?.description ?? ""}
                  </div>
                </div>
                <button
                  onClick={() => playMix(mix)}
                  disabled={mix.songIds.length === 0}
                  className="btn !px-3 !py-1.5 shrink-0 disabled:opacity-40"
                  title={`${mix.name}を頭から再生`}
                  aria-label={`${mix.name}を再生`}
                >
                  <Play size={15} />
                  {playingName === mix.name ? "再生中" : "再生"}
                </button>
              </div>
              {preview.length > 0 && (
                <div className="text-xs text-muted mt-1.5 truncate">
                  {preview
                    .map((s) => `${s.title} — ${getMusicArtist(s.artist).name}`)
                    .join(" / ")}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
