"use client";

import { useEffect, useState } from "react";
import { formatLiveElapsed } from "@/lib/liveSettings";

// LiveRoomClient から切り出した共通部品（挙動は同一）。
// 色は明示指定（shadcn系ユーティリティは無く、bg-primaryは背景色を指すため同化する）
export const liveBtnClass = "inline-flex items-center gap-2 rounded-xl border-2 border-[color-mix(in_srgb,var(--text-primary)_28%,transparent)] bg-[var(--bg-secondary)] px-3.5 py-2 text-sm font-bold text-[var(--text-primary)] transition hover:border-rose-500";
export const livePrimaryBtnClass = "inline-flex items-center gap-2 rounded-xl bg-rose-600 px-5 py-2.5 font-extrabold text-white shadow-lg shadow-rose-600/30 transition hover:bg-rose-500 disabled:opacity-50";

// 経過時間だけを毎秒更新する。以前はページ全体が毎秒再描画され、
// コメント一覧まで描き直されてカクつきの一因になっていた。
export function LiveElapsed({ startedAt }: { startedAt: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(tick);
  }, []);
  return <span className="tabular-nums">{formatLiveElapsed(startedAt, now)}</span>;
}
