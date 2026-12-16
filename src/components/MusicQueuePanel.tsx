// 再生キュー一覧 (P1-2)。
// 今の曲 + 次に流れる曲を並べ替え・削除・タップ再生できる。
// 埋め込み (フルスクリーン再生画面のキューモード) と
// ポップアップ (再生バー・ミニプレイヤーからの小窓) の両方で使う。
// 再生していないときは停止中のキューのスナップショットを出し、
// 「このキューで再生」で再開できる。
"use client";
import { useEffect, useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  ListMusic,
  Pause,
  Play,
  X,
} from "lucide-react";
import { CoverImage, jacketStyle } from "@/components/SongCover";
import { getMusicSong } from "@/lib/musicLibrary";
import {
  getIllitPlaybackOrder,
  getIllitPlayerState,
  moveIllitQueueItem,
  playIllitQueue,
  playIllitQueueAt,
  removeIllitQueueItem,
  stopIllitBgm,
  ILLIT_PLAYER_EVENT,
  type IllitPlayerState,
} from "@/lib/illitBgm";
import { loadMusicQueueSnapshot } from "@/lib/musicQueue";

function formatDuration(sec?: number): string {
  if (sec === undefined || sec === null) return "";
  return `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;
}

export default function MusicQueuePanel({
  variant = "embedded",
  onClose,
}: {
  /** embedded: フルスクリーン内の 1 画面。popover: 小さな浮き窓。 */
  variant?: "embedded" | "popover";
  onClose?: () => void;
}) {
  const [player, setPlayer] = useState<IllitPlayerState>(() => getIllitPlayerState());
  // 再生順 (live)。変わるたびに ILLIT_PLAYER_EVENT で追従する。
  const [order, setOrder] = useState(() => getIllitPlaybackOrder());
  // 停止中のキューのスナップショット (live が空のときだけ使う)。
  const [snapshot, setSnapshot] = useState(() => loadMusicQueueSnapshot());

  useEffect(() => {
    const refresh = () => {
      setPlayer(getIllitPlayerState());
      setOrder(getIllitPlaybackOrder());
      setSnapshot(loadMusicQueueSnapshot());
    };
    window.addEventListener(ILLIT_PLAYER_EVENT, refresh);
    refresh();
    return () => window.removeEventListener(ILLIT_PLAYER_EVENT, refresh);
  }, []);

  const live = order.ids.length > 0;
  // live のときは現在位置から後ろだけ出す (再生済みの曲は出さない)。
  const displayIds = live ? order.ids.slice(order.currentPos) : [];
  const displaySongs = displayIds
    .map((id) => getMusicSong(id))
    .filter((s): s is NonNullable<typeof s> => !!s);
  const snapshotSongs = !live
    ? (snapshot?.orderIds ?? [])
        .map((id) => getMusicSong(id))
        .filter((s): s is NonNullable<typeof s> => !!s)
    : [];

  const body = (
    <div className={variant === "popover" ? "flex flex-col min-h-0" : "flex h-full flex-col min-h-0"}>
      <div className="flex items-center gap-2 mb-2">
        <ListMusic size={16} className="shrink-0" />
        <span className="font-bold text-sm flex-1">
          {live ? `次に再生される曲 (${displaySongs.length} 曲)` : "停止中のキュー"}
        </span>
        {live && player.mode === "queue" && order.shuffle && (
          <span className="text-[11px] font-bold bg-[var(--accent)]/15 text-[var(--accent)] px-1.5 py-0.5 rounded-full">
            シャッフル
          </span>
        )}
        {variant === "popover" && onClose && (
          <button onClick={onClose} className="btn !px-1.5 !py-1 shrink-0" title="キューを閉じる" aria-label="キューを閉じる">
            <X size={15} />
          </button>
        )}
      </div>

      {live ? (
        <>
          <div className={variant === "popover" ? "max-h-[50dvh] min-h-0 overflow-y-auto overscroll-contain divide-y divide-[var(--border)]" : "flex-1 min-h-0 overflow-y-auto overscroll-contain divide-y divide-[var(--border)]"}>
            {displaySongs.map((song, i) => {
              const pos = order.currentPos + i;
              const isCurrent = i === 0;
              return (
                <div key={`${song.id}-${pos}`} className="flex items-center gap-2 py-2">
                  <span className="text-xs text-muted w-5 text-center shrink-0">
                    {isCurrent ? (
                      player.playing ? <Pause size={12} className="inline text-[var(--accent)]" /> : <Play size={12} className="inline text-[var(--accent)]" />
                    ) : (
                      pos + 1
                    )}
                  </span>
                  <button
                    onClick={() => playIllitQueueAt(pos)}
                    className="w-8 h-8 rounded-md shrink-0 relative overflow-hidden flex items-center justify-center text-white font-bold text-xs"
                    style={jacketStyle(song.id)}
                    title={isCurrent ? "再生中の曲" : "この曲から再生"}
                  >
                    {song.cover && <CoverImage src={song.cover} alt={song.title} className="absolute inset-0 w-full h-full object-cover" />}
                    {song.title[0]}
                  </button>
                  <button onClick={() => playIllitQueueAt(pos)} className="flex-1 min-w-0 text-left" title={isCurrent ? "再生中の曲" : "この曲から再生"}>
                    <span className={`block text-sm truncate ${isCurrent ? "font-bold" : ""}`}>{song.title}</span>
                    <span className="block text-[11px] text-muted truncate">
                      {song.album}・{formatDuration(song.durationSec)}
                    </span>
                  </button>
                  {!isCurrent && (
                    <span className="flex shrink-0">
                      <button
                        onClick={() => moveIllitQueueItem(pos, pos - 1)}
                        // 直後の曲は今の曲より前には動かせない
                        // (再生済みの位置に入ると二度と流れなくなるため)。
                        disabled={pos === order.currentPos + 1}
                        className="btn !px-1.5 !py-1 disabled:opacity-30"
                        title="上へ"
                        aria-label="上へ"
                      >
                        <ChevronUp size={14} />
                      </button>
                      <button
                        onClick={() => moveIllitQueueItem(pos, pos + 1)}
                        disabled={pos >= order.ids.length - 1}
                        className="btn !px-1.5 !py-1 disabled:opacity-30"
                        title="下へ"
                        aria-label="下へ"
                      >
                        <ChevronDown size={14} />
                      </button>
                    </span>
                  )}
                  <button
                    onClick={() => removeIllitQueueItem(pos)}
                    className="btn !px-1.5 !py-1 shrink-0"
                    title={isCurrent ? "今の曲をキューから外す (次の曲へ)" : "キューから外す"}
                    aria-label="キューから外す"
                  >
                    <X size={14} />
                  </button>
                </div>
              );
            })}
          </div>
          <div className="flex items-center gap-2 mt-2">
            <span className="text-[11px] text-muted flex-1">
              行をタップするとそこから再生します。↑↓ で順番を変えられます。
            </span>
            <button
              onClick={() => stopIllitBgm(true)}
              className="btn !px-2 !py-1 text-xs shrink-0"
              title="再生を止めてキューを消す"
            >
              キューを消す
            </button>
          </div>
        </>
      ) : snapshotSongs.length > 0 ? (
        <>
          <p className="text-xs text-muted mb-2">
            停止する直前のキューです。このまま続きから再生できます。
          </p>
          <div className={variant === "popover" ? "max-h-[50dvh] min-h-0 overflow-y-auto overscroll-contain divide-y divide-[var(--border)]" : "flex-1 min-h-0 overflow-y-auto overscroll-contain divide-y divide-[var(--border)]"}>
            {snapshotSongs.map((song, i) => {
              const isCurrent = i === (snapshot?.currentPos ?? 0);
              return (
                <div key={song.id} className="flex items-center gap-2 py-2">
                  <span className="text-xs text-muted w-5 text-center shrink-0">{i + 1}</span>
                  <span
                    className="w-8 h-8 rounded-md shrink-0 relative overflow-hidden flex items-center justify-center text-white font-bold text-xs"
                    style={jacketStyle(song.id)}
                  >
                    {song.cover && <CoverImage src={song.cover} alt={song.title} className="absolute inset-0 w-full h-full object-cover" />}
                    {song.title[0]}
                  </span>
                  <span className="flex-1 min-w-0">
                    <span className={`block text-sm truncate ${isCurrent ? "font-bold" : ""}`}>
                      {song.title}
                      {isCurrent && <span className="ml-2 text-[11px] font-bold bg-black/60 text-white px-2 py-0.5 rounded-full">止めた曲</span>}
                    </span>
                    <span className="block text-[11px] text-muted truncate">{song.album}・{formatDuration(song.durationSec)}</span>
                  </span>
                </div>
              );
            })}
          </div>
          <div className="mt-2">
            <button
              onClick={() => {
                if (!snapshot) return;
                // 2026-11-29 日次 #11: 止めた曲は保存済みのレジューム位置から
                // 再開する。fromStart を付けると途中位置が捨てられ、文言の
                // 「続きから」と食い違う (以降の曲は頭から流れる)。
                playIllitQueue(snapshot.orderIds, snapshot.currentPos);
              }}
              className="btn w-full"
            >
              <Play size={15} /> このキューで再生
            </button>
          </div>
        </>
      ) : (
        <p className="text-sm text-muted py-4 text-center">キューは空です。/music で曲を選ぶとここに並びます。</p>
      )}
    </div>
  );

  if (variant === "popover") {
    return (
      <div className="fixed right-3 bottom-24 z-40 w-[min(360px,calc(100vw-24px))] card p-3 shadow-xl flex flex-col max-h-[calc(100dvh-7.5rem)]">
        {body}
      </div>
    );
  }
  return body;
}
