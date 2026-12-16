"use client";
import { useMemo } from "react";
import { Play, Shuffle } from "lucide-react";
import { CoverImage, jacketStyle } from "@/components/SongCover";
import { useCoverTint } from "@/lib/coverTint";
import { MUSIC_ARTISTS, isMusicSongPlayable, type MusicSong } from "@/lib/musicLibrary";

/**
 * /music トップの「今日の一曲」ヒーロー (UI監査 C-01)。
 * - 曲のジャケット画像そのものを背景にぼかして使う。色は曲ごとに変わり、
 *   固定のグラデーションに頼らない。
 * - 日付で決まる1曲 (同じ日は同じ曲)。ジャケットのある再生可能な曲から選ぶ。
 * - 無限アニメーションは使わない (弱いPC向け)。
 */
export default function MusicHero({
  songs,
  onPlay,
  onShuffle,
}: {
  songs: MusicSong[];
  onPlay: (song: MusicSong) => void;
  onShuffle: () => void;
}) {
  const featured = useMemo(() => {
    const pool = songs.filter((s) => s.cover && isMusicSongPlayable(s));
    if (pool.length === 0) return null;
    const d = new Date();
    const dayKey = d.getFullYear() * 372 + d.getMonth() * 31 + d.getDate();
    return pool[dayKey % pool.length];
  }, [songs]);

  const tint = useCoverTint(featured?.cover);
  if (!featured || !featured.cover) return null;
  const artist = MUSIC_ARTISTS.find((a) => a.id === featured.artist)?.name ?? "";

  return (
    <section
      className="music-hero"
      aria-label="今日の一曲"
      style={tint ? { boxShadow: `0 24px 60px -24px rgba(${tint.r}, ${tint.g}, ${tint.b}, .65)`, borderColor: `rgba(${tint.r}, ${tint.g}, ${tint.b}, .35)` } : undefined}
    >
      <div className="music-hero-bg" style={jacketStyle(featured.id)} aria-hidden="true">
        <CoverImage src={featured.cover} alt="" className="absolute inset-0 w-full h-full object-cover" />
      </div>
      <div className="music-hero-scrim" aria-hidden="true" />
      <div className="music-hero-body">
        <div className="music-hero-art" style={jacketStyle(featured.id)}>
          <CoverImage src={featured.cover} alt={featured.title} className="absolute inset-0 w-full h-full object-cover" />
        </div>
        <div className="min-w-0">
          <p className="music-hero-kicker">今日の一曲</p>
          <h2 className="music-hero-title">{featured.title}</h2>
          <p className="music-hero-sub">
            {artist}
            {featured.album ? ` ・ ${featured.album}` : ""}
            {featured.year ? ` ・ ${featured.year}` : ""}
          </p>
          <div className="music-hero-actions">
            <button type="button" className="music-hero-play" onClick={() => onPlay(featured)}>
              <Play size={18} fill="currentColor" /> 再生
            </button>
            <button type="button" className="music-hero-shuffle" onClick={onShuffle}>
              <Shuffle size={16} /> シャッフル
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
