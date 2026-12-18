"use client";
// 再生進捗の表示だけを担う小さな子コンポーネント群。
//
// 背景 (2026-12-19 軽量化残件): /music ページは 500ms 間隔で progress/times を
// ページ全体の state に入れていたため、再生中 2Hz で曲一覧 (341行) と全シェルフが
// 再描画されていた。ミニプレイヤーも timeupdate (約 4Hz) で全体 (1,016行) が
// 再描画されていた。進捗はここで自己購読し、表示値が変わったときだけ
// この子だけが再描画される形に閉じ込める。親は再生位置で再描画されない。
import { useEffect, useState } from "react";
import {
  getIllitPlayerProgress,
  getIllitPlayerTimes,
  seekIllitBgmToRatio,
  subscribeIllitPlayerProgress,
} from "@/lib/illitBgm";

/** 進捗の購読＋ポーリング。シンセ曲は timeupdate が来ないため 500ms 間隔の
 * ポーリングも併用する (従来 /music と同じ間隔)。update は表示値が
 * 変わったときだけ setState する前提で、同値なら再描画しない。 */
function useProgressTick(update: () => void): void {
  useEffect(() => {
    update();
    const unsubscribe = subscribeIllitPlayerProgress(update);
    const timer = window.setInterval(() => {
      if (!document.hidden) update();
    }, 500);
    return () => {
      unsubscribe();
      window.clearInterval(timer);
    };
    // update は毎回同じ読み取り関数を渡す前提 (state の setter だけを使う)。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

/** 再生進捗バー (タップでシーク)。表示は 0.1% 単位で、同値では再描画しない。 */
export function MusicProgressBar({
  className,
  trackClassName,
  fillClassName = "h-full bg-[var(--accent)] rounded-full",
  title,
  stopPointerDown = false,
}: {
  /** 外側の要素のクラス (クリック領域)。 */
  className: string;
  /** 指定すると内側にトラック要素を挟む (ミニプレイヤーの背の高いクリック領域用)。 */
  trackClassName?: string;
  fillClassName?: string;
  title: string;
  /** ドラッグ移動と競合する場所 (ミニプレイヤー) では pointerdown を止める。 */
  stopPointerDown?: boolean;
}) {
  const [percent, setPercent] = useState(0);
  useProgressTick(() => {
    const next = Math.round(getIllitPlayerProgress() * 1000) / 10;
    setPercent((prev) => (prev === next ? prev : next));
  });
  const fill = (
    <div
      className={fillClassName}
      style={{ width: `${Math.min(100, Math.max(0, percent))}%` }}
    />
  );
  return (
    <div
      className={className}
      {...(stopPointerDown ? { "data-nodrag": true } : {})}
      onPointerDown={stopPointerDown ? (e) => e.stopPropagation() : undefined}
      onClick={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        if (rect.width <= 0) return;
        seekIllitBgmToRatio((e.clientX - rect.left) / rect.width);
        const next = Math.round(getIllitPlayerProgress() * 1000) / 10;
        setPercent((prev) => (prev === next ? prev : next));
      }}
      title={title}
      role="slider"
      aria-label="再生位置"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(percent)}
    >
      {trackClassName ? <div className={trackClassName}>{fill}</div> : fill}
    </div>
  );
}

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return "0:00";
  return `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;
}

/** 「現在位置 / 全体」の時刻表示。秒単位で、同値では再描画しない。
 * hideWhenNoDuration のときは長さが取れるまで何も出さない (/music の再生バー)。 */
export function MusicTimeLabel({
  className,
  hideWhenNoDuration = false,
}: {
  className?: string;
  hideWhenNoDuration?: boolean;
}) {
  const [times, setTimes] = useState({ positionSec: 0, durationSec: 0 });
  useProgressTick(() => {
    const t = getIllitPlayerTimes();
    const next = {
      positionSec: Math.floor(t.positionSec),
      durationSec: Math.floor(t.durationSec),
    };
    setTimes((prev) =>
      prev.positionSec === next.positionSec && prev.durationSec === next.durationSec
        ? prev
        : next,
    );
  });
  if (hideWhenNoDuration && times.durationSec <= 0) return null;
  return (
    <span className={className}>
      {formatTime(times.positionSec)} / {formatTime(times.durationSec)}
    </span>
  );
}
