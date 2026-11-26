// ゲームハブB班 (2026-11-26): 遊び心の演出パーツ集。
// CSS アニメーション中心で軽量。Confetti は一度だけ落ちる紙吹雪
// (常駐ループなし)。CountUp は有限時間 (既定 800ms) の rAF で、
// 終了後は止まる。重いライブラリ・画像・動画は使わない。
"use client";

import { useEffect, useRef, useState } from "react";
import { confettiPieces, countUpValue, emptyLeaderboardCopy } from "@/lib/gameCraft";

/** 結果画面の紙吹雪。親要素は relative + overflow-hidden にすること。 */
export function Confetti({ count = 24 }: { count?: number }) {
  const pieces = confettiPieces(count);
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
      {pieces.map((p, i) => (
        <span
          key={i}
          className="craft-confetti-piece absolute -top-3"
          style={{
            left: `${p.left}%`,
            width: p.size,
            height: p.size * (p.round ? 1 : 0.55),
            backgroundColor: p.color,
            borderRadius: p.round ? "50%" : 2,
            animationDelay: `${p.delayMs}ms`,
            animationDuration: `${p.durationMs}ms`,
            // @ts-ignore: CSS 変数で初期回転を渡す
            "--craft-rot": `${p.rotate}deg`,
          }}
        />
      ))}
    </div>
  );
}

/**
 * スコアのカウントアップ。value が変わるたびに 0 (または from) から
 * duration かけて数え上げる。終了後は rAF を止める。
 */
export function CountUp({
  value,
  from = 0,
  duration = 800,
  format = (v: number) => String(v),
}: {
  value: number;
  from?: number;
  duration?: number;
  format?: (v: number) => string;
}) {
  const [shown, setShown] = useState(from);
  const rafRef = useRef<number>(0);
  useEffect(() => {
    const start = performance.now();
    const tick = (now: number) => {
      const v = countUpValue(now - start, duration, from, value);
      setShown(v);
      if (now - start < duration) rafRef.current = requestAnimationFrame(tick);
      else setShown(value);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafRef.current);
  }, [value, from, duration]);
  return <span className="tabular-nums">{format(Math.round(shown))}</span>;
}

/** 新記録バッジ (光るパルス付き)。 */
export function NewBestBadge({ children = "🏆 新記録！" }: { children?: React.ReactNode }) {
  return (
    <span className="craft-newbest inline-flex items-center rounded-full bg-amber-400 px-3 py-1 text-xs font-black text-black shadow">
      {children}
    </span>
  );
}

/** ランキング0件の空状態: ゆらゆら浮くトロフィー + ひとこと。 */
export function EmptyTrophy({ gameLabel }: { gameLabel: string }) {
  const copy = emptyLeaderboardCopy(gameLabel);
  return (
    <div className="py-10 text-center space-y-2">
      <div className="craft-float-soft text-5xl" aria-hidden="true">
        🏆
      </div>
      <p className="font-bold text-sm">{copy.title}</p>
      <p className="text-xs text-muted">{copy.body}</p>
      <p className="text-xs text-muted" aria-hidden="true">
        ( ･∀･)ﾉ おいでよ、チャンピオンの席
      </p>
    </div>
  );
}
