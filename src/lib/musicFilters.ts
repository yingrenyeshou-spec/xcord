// /music の「条件で曲を選ぶ」。画面に依存しない絞り込みだけを置く。

export type MusicLengthFilter = "all" | "short" | "mid" | "long";

export interface MusicFilters {
  length: MusicLengthFilter;
  /** 発売年 (0 はすべて)。 */
  year: number;
  mv: boolean;
  rhythm: boolean;
  unplayed: boolean;
}

export const EMPTY_MUSIC_FILTERS: MusicFilters = {
  length: "all",
  year: 0,
  mv: false,
  rhythm: false,
  unplayed: false,
};

export function hasMusicFilters(f: MusicFilters): boolean {
  return f.length !== "all" || f.year !== 0 || f.mv || f.rhythm || f.unplayed;
}

export function matchesMusicFilters(
  song: { id: string; year: number; durationSec?: number },
  f: MusicFilters,
  ctx: {
    hasMv: (id: string) => boolean;
    rhythmIds: ReadonlySet<string>;
    playCount: (id: string) => number;
  },
): boolean {
  if (f.length !== "all") {
    const d = song.durationSec;
    if (!d) return false;
    if (f.length === "short" && d >= 180) return false;
    if (f.length === "mid" && (d < 180 || d > 240)) return false;
    if (f.length === "long" && d <= 240) return false;
  }
  if (f.year !== 0 && song.year !== f.year) return false;
  if (f.mv && !ctx.hasMv(song.id)) return false;
  if (f.rhythm && !ctx.rhythmIds.has(song.id)) return false;
  if (f.unplayed && ctx.playCount(song.id) > 0) return false;
  return true;
}
