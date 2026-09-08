"use client";

import { useEffect, useState } from "react";
import { timeAgo } from "@/lib/utils";

/** 投稿/メッセージの相対時刻を自動更新する軽量表示。
 * 投稿直後は「0秒前」から始まり、1秒ごとに更新。その後は1分/1時間/1日単位へ自然に切り替える。
 */
export default function LiveTimeAgo({ date, className = "", title = true }: { date: Date | string | number; className?: string; title?: boolean }) {
  const [now, setNow] = useState(() => Date.now());
  const ts = new Date(date).getTime();

  useEffect(() => {
    if (!Number.isFinite(ts)) return;
    const tick = () => setNow(Date.now());
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [ts]);

  const safeTs = Number.isFinite(ts) ? ts : now;
  const diffSeconds = Math.max(0, Math.floor((now - safeTs) / 1000));
  const label = diffSeconds < 60 ? `${diffSeconds}秒前` : timeAgo(new Date(safeTs));
  const absolute = Number.isFinite(ts) ? new Date(ts).toLocaleString("ja-JP") : undefined;
  return <span className={className} title={title ? absolute : undefined} suppressHydrationWarning>{label}</span>;
}
