// /music のラジオ UI。開始・停止ボタンと現在のステーション表示。
// 再生そのものは page.tsx の playSongs に任せ、このコンポーネントは
// UI だけ (エンジンには触らない)。歌詞と同じく、余計な自動表示はしない。
import { Radio, X } from "lucide-react";
import {
  getRadioStationSubtitle,
  getRadioStationTitle,
  type RadioStation,
} from "@/lib/musicRadio";
import type { MusicArtistId } from "@/lib/musicLibrary";

/** 曲行用の小さい「ラジオ」ボタン (既存の再生ボタンの隣に置く)。 */
export function RadioSongButton({
  songId,
  disabled,
  onStart,
}: {
  songId: string;
  disabled?: boolean;
  onStart: (songId: string) => void;
}) {
  return (
    <button
      onClick={() => onStart(songId)}
      disabled={disabled}
      className="btn !px-1.5 !py-1 shrink-0 disabled:opacity-30"
      title="この曲からラジオ"
      aria-label="この曲からラジオ"
    >
      <Radio size={14} />
    </button>
  );
}

/** 曲カード用の「この曲からラジオ」ボタン (フル幅の小さいボタン)。 */
export function RadioSongButtonWide({
  songId,
  disabled,
  onStart,
}: {
  songId: string;
  disabled?: boolean;
  onStart: (songId: string) => void;
}) {
  return (
    <button
      onClick={() => onStart(songId)}
      disabled={disabled}
      className="btn w-full mt-2 !py-1 text-xs disabled:opacity-30"
      title="この曲からラジオ"
      aria-label="この曲からラジオ"
    >
      <Radio size={14} /> この曲からラジオ
    </button>
  );
}

/** アーティスト起点のラジオ開始ボタン。 */
export function RadioArtistButton({
  artistId,
  artistName,
  onStart,
}: {
  artistId: MusicArtistId;
  artistName?: string;
  onStart: (artistId: MusicArtistId) => void;
}) {
  return (
    <button
      onClick={() => onStart(artistId)}
      className="btn !px-2 !py-1 shrink-0"
      title={artistName ? `${artistName}でラジオ` : "このアーティストでラジオ"}
    >
      <Radio size={14} /> このアーティストでラジオ
    </button>
  );
}

/** 現在のステーション表示 (シード曲名／アーティスト名＋「ラジオ再生中」＋停止)。
 * 停止はステーション表示を消すだけ (再生中のキューは止めない)。 */
export function MusicRadioStation({
  station,
  onStop,
}: {
  station: RadioStation;
  onStop: () => void;
}) {
  const title = getRadioStationTitle(station);
  const subtitle = getRadioStationSubtitle(station);
  return (
    <div className="card p-3 mb-4 flex flex-wrap items-center gap-2">
      <span className="w-8 h-8 rounded-full bg-[var(--accent)]/15 text-[var(--accent)] flex items-center justify-center shrink-0">
        <Radio size={16} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-sm font-bold truncate">
          ラジオ再生中：{title}
          {station.kind === "artist" && <span className="ml-1 text-xs font-bold text-[var(--accent)]">アーティストラジオ</span>}
        </div>
        {subtitle && <div className="text-xs text-muted truncate">{subtitle}</div>}
      </div>
      <button onClick={onStop} className="btn !px-2 !py-1 shrink-0" title="ラジオを停止 (ステーション表示を消す)">
        <X size={14} /> 停止
      </button>
    </div>
  );
}
