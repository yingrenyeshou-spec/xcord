"use client";
import useSWR from "swr";
import { X, Eye, Heart, Repeat2, MessageCircle, Bookmark } from "lucide-react";
import { formatClockTime } from "@/lib/utils";

// 2026-12-04 連続スイープ 1141 #16: 詳細ページの fetcher と同じく !r.ok 時に
// throw し、SWR の error で失敗を表示する (従来は { error } を返して
// data.engagementRate が undefined になり「undefined%」と出ていた)。
const fetcher = async (url: string) => {
  const r = await fetch(url);
  if (!r.ok) {
    const err: any = new Error(`読み込みに失敗しました (${r.status})`);
    err.status = r.status;
    throw err;
  }
  return r.json();
};

// 投稿の分析モーダル（B-47）。投稿者だけが見られる数字：
// 閲覧数・いいね・リポスト・返信・ブックマーク・エンゲージメント率。
export default function PostAnalyticsModal({ postId, onClose }: { postId: string; onClose: () => void }) {
  const { data, error } = useSWR<any>(`/api/posts/${postId}/analytics`, fetcher);
  const stats = [
    { label: "閲覧数", value: data?.viewCount ?? "—", icon: <Eye size={18} /> },
    { label: "いいね", value: data?.likes ?? "—", icon: <Heart size={18} /> },
    { label: "リポスト", value: data?.reposts ?? "—", icon: <Repeat2 size={18} /> },
    { label: "返信", value: data?.replies ?? "—", icon: <MessageCircle size={18} /> },
    { label: "ブックマーク", value: data?.bookmarks ?? "—", icon: <Bookmark size={18} /> },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div className="card w-full max-w-md p-4 max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-1">
          <h2 className="font-bold text-lg">投稿の分析</h2>
          <button className="text-muted hover:text-primary p-1" onClick={onClose} aria-label="閉じる"><X size={18} /></button>
        </div>
        {data?.createdAt && (
          <div className="text-xs text-muted mb-4">投稿日 {formatClockTime(data.createdAt, true)}</div>
        )}
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
          {stats.map((s) => (
            <div key={s.label} className="border border-app rounded-lg p-3 text-center">
              <div className="flex justify-center text-muted mb-1">{s.icon}</div>
              <div className="font-bold text-lg leading-none">{typeof s.value === "number" ? s.value.toLocaleString() : s.value}</div>
              <div className="text-xs text-muted mt-1">{s.label}</div>
            </div>
          ))}
          <div className="border border-app rounded-lg p-3 text-center">
            <div className="font-bold text-lg leading-none">{data ? `${data.engagementRate}%` : "—"}</div>
            <div className="text-xs text-muted mt-1">エンゲージメント率</div>
            <div className="text-[10px] text-muted mt-0.5">反応数 ÷ 閲覧数</div>
          </div>
        </div>
        {data?.topReactions?.length > 0 && (
          <div className="mt-4">
            <div className="text-sm font-medium mb-2">リアクション</div>
            <div className="flex flex-wrap gap-2">
              {data.topReactions.map((r: any) => (
                <span key={r.emoji} className="inline-flex items-center gap-1 border border-app rounded-full px-2.5 py-1 text-sm">
                  {r.emoji} {r.count}
                </span>
              ))}
            </div>
          </div>
        )}
        {!data && !error && <div className="text-sm text-muted mt-2">読み込み中…</div>}
        {error && <div className="text-sm text-red-500 mt-2">読み込めませんでした</div>}
      </div>
    </div>
  );
}
