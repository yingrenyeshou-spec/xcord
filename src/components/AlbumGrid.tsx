// アルバムのカード・グリッド (P1-1・P1-6 共用)。
// /music トップの「アルバム」シェルフとアーティストページの
// 「アルバム」一覧で同じ部品を使う。タップでアルバムページへ行く。
"use client";
import { useRef } from "react";
import Link from "next/link";
import { ChevronLeft, ChevronRight, Play } from "lucide-react";
import { CoverImage, jacketStyle } from "@/components/SongCover";
import { formatAlbumDuration, type MusicAlbum } from "@/lib/albumLibrary";

export function AlbumCard({ album }: { album: MusicAlbum }) {
  return (
    <Link
      href={`/music/album/${album.id}`}
      className="w-40 shrink-0 card p-2 block hover:bg-tertiary"
      title={`${album.album} — ${album.artistName} (${album.songs.length} 曲)`}
    >
      <span
        className="relative block w-full aspect-square rounded-lg overflow-hidden flex items-center justify-center"
        style={jacketStyle(album.songs[0]?.id ?? album.key)}
      >
        {album.cover ? (
          <CoverImage src={album.cover} alt={album.album} className="absolute inset-0 w-full h-full object-cover" />
        ) : (
          <span className="text-4xl font-bold text-white/90">{album.album[0]}</span>
        )}
        <span className="absolute bottom-2 right-2 w-8 h-8 rounded-full bg-black/60 text-white flex items-center justify-center">
          <Play size={14} className="ml-0.5" />
        </span>
      </span>
      <span className="block font-bold text-xs mt-1.5 truncate" title={album.album}>
        {album.album}
      </span>
      <span className="block text-[11px] text-muted truncate">{album.artistName}</span>
      <span className="block text-[11px] text-muted truncate">
        {album.songs.length} 曲{album.year ? `・${album.year}年` : ""}
        {album.totalDurationSec > 0 ? `・${formatAlbumDuration(album.totalDurationSec)}` : ""}
      </span>
    </Link>
  );
}

export default function AlbumGrid({
  albums,
  title,
}: {
  albums: MusicAlbum[];
  title?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  if (albums.length === 0) return null;
  const scrollBy = (dir: 1 | -1) => {
    const el = ref.current;
    if (!el) return;
    el.scrollBy({ left: dir * Math.max(200, el.clientWidth * 0.8), behavior: "smooth" });
  };
  return (
    <div className="card p-3 mb-4">
      <div className="flex flex-wrap items-center gap-2 mb-2">
        <h2 className="text-lg font-bold">{title ?? "アルバム"}</h2>
        <span className="ml-auto hidden md:inline-flex items-center gap-1">
          <button
            type="button"
            onClick={() => scrollBy(-1)}
            aria-label="アルバムを左へスクロール"
            title="左へスクロール"
            className="w-7 h-7 rounded-full border border-app inline-flex items-center justify-center hover:bg-tertiary"
          >
            <ChevronLeft size={16} />
          </button>
          <button
            type="button"
            onClick={() => scrollBy(1)}
            aria-label="アルバムを右へスクロール"
            title="右へスクロール"
            className="w-7 h-7 rounded-full border border-app inline-flex items-center justify-center hover:bg-tertiary"
          >
            <ChevronRight size={16} />
          </button>
        </span>
      </div>
      <div ref={ref} className="flex gap-2 overflow-x-auto overscroll-x-contain pb-1 scroll-smooth">
        {albums.map((album) => (
          <AlbumCard key={album.id} album={album} />
        ))}
      </div>
    </div>
  );
}
