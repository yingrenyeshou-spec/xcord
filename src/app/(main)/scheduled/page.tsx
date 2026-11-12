"use client";
// 予約投稿の一覧（/scheduled）。予約の取り消しもここから行う。
import useSWR from "swr";
import { useState } from "react";
import Link from "next/link";
import { CalendarClock, Trash2 } from "lucide-react";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

export default function ScheduledPage() {
  const { data, mutate } = useSWR("/api/scheduled-posts", fetcher);
  const [cancelling, setCancelling] = useState<string | null>(null);
  const posts: any[] = data?.posts || [];

  const cancel = async (id: string) => {
    if (!confirm("この予約を取り消しますか？")) return;
    setCancelling(id);
    await fetch(`/api/scheduled-posts/${id}`, { method: "DELETE" });
    setCancelling(null);
    mutate();
  };

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="sticky top-0 z-10 bg-primary/80 backdrop-blur border-b border-app px-4 py-3 flex items-center gap-2">
        <CalendarClock size={18} />
        <h1 className="font-bold text-lg">予約投稿</h1>
      </div>
      <div className="p-4 space-y-3 max-w-2xl">
        <p className="text-sm text-muted">指定した時刻になると自動で投稿されます。予約は30日先まで、{posts.length}件予約中です。</p>
        {posts.length === 0 ? (
          <div className="text-center text-muted py-12">
            予約中の投稿はありません。<br />
            ホームの投稿欄にある時計アイコンから予約できます。
          </div>
        ) : (
          posts.map((p: any) => (
            <div key={p.id} className="card space-y-2">
              <div className="text-sm font-bold">
                {new Date(p.scheduledAt).toLocaleString("ja-JP", { month: "numeric", day: "numeric", weekday: "short", hour: "2-digit", minute: "2-digit" })}
              </div>
              <div className="text-sm whitespace-pre-wrap break-words">{p.content}</div>
              {p.images?.length > 0 && <div className="text-xs text-muted">画像 {p.images.length}枚</div>}
              <div className="flex items-center justify-between">
                <span className="text-xs text-muted">
                  {p.visibility === "public" ? "公開" : p.visibility === "followers" ? "フォロワー" : p.visibility === "close" ? "親しい友達" : "自分のみ"}
                </span>
                <button
                  className="btn-ghost border border-app text-sm text-red-400 inline-flex items-center gap-1"
                  onClick={() => cancel(p.id)}
                  disabled={cancelling === p.id}
                >
                  <Trash2 size={14} /> 予約を取り消す
                </button>
              </div>
            </div>
          ))
        )}
        <Link href="/home" className="text-sm accent inline-block">ホームに戻る</Link>
      </div>
    </div>
  );
}
