"use client";
// 再生バーの曲情報セル (3箇所共通: /music、アーティストページ、
// アルバムページ)。カバー + タイトル + 副情報 (アーティスト・アルバム等)
// を描く。曲が1つも選ばれていないときだけプレースホルダーを出す。
// 停止中 (エンジンの songId が null) のときは、最後に再生していた曲を
// 覚えておいてその曲を表示する (停止中の文言は出さない)。
// 再生/一時停止の操作は各ページの既存ボタンが担う (ここは表示だけ)。
import { useEffect, useState, type ReactNode } from "react";
import { CoverImage, jacketStyle } from "@/components/SongCover";
import type { MusicSong } from "@/lib/musicLibrary";

/** 最後に再生していた曲 id を覚える。songId が null (停止) になっても
 * 直前の曲を返し続ける。まだ何も再生していないときだけ null。 */
export function useLastPlayedSongId(songId: string | null): string | null {
  const [last, setLast] = useState<string | null>(songId);
  useEffect(() => {
    if (songId) setLast(songId);
  }, [songId]);
  return last;
}

interface PlayerBarSongInfoProps {
  /** 表示する曲。null のときはプレースホルダーだけを出す。 */
  song: MusicSong | null;
  /** タイトルタップ時 (フルスクリーン再生を開く等)。 */
  onTitleClick?: () => void;
  /** カバーとタイトル文の間に入れるもの (/music のイコライザー等)。 */
  middle?: ReactNode;
  /** タイトルの下の副情報行 (アーティスト・アルバム・次曲等)。 */
  children?: ReactNode;
}

export default function PlayerBarSongInfo({ song, onTitleClick, middle, children }: PlayerBarSongInfoProps) {
  if (!song) {
    return <div className="text-sm text-muted">まだ曲がありません。曲を選んで再生してください。</div>;
  }
  return (
    <>
      <div
        className="w-10 h-10 rounded-lg shrink-0 relative overflow-hidden flex items-center justify-center text-white font-bold"
        style={jacketStyle(song.id)}
      >
        {song.cover && (
          <CoverImage src={song.cover} alt={song.title} className="absolute inset-0 w-full h-full object-cover" />
        )}
        {song.title[0]}
      </div>
      {middle}
      <div className="min-w-0 flex-1">
        <button
          onClick={onTitleClick}
          className="text-sm font-bold truncate block hover:text-[var(--accent)]"
          title="フルスクリーンで開く"
        >
          {song.title}
        </button>
        {children}
      </div>
    </>
  );
}
