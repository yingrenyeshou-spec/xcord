"use client";
import { useState } from "react";
import useSWR from "swr";
import Link from "next/link";
import Avatar from "@/components/Avatar";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

// ミュート中のユーザー一覧。ブロック一覧 (settings/blocked) と同じ
// /api/me/blocks を使い、ミュート側だけを表示する。
export default function MutedPage() {
  const { data, mutate } = useSWR("/api/me/blocks", fetcher);
  // B2 (2026-11-18 23:41): ミュート API はトグル式のため、解除の連打で
  // 解除→再ミュートと反転する。送信中のユーザー名を保持しガードする。
  const [busyUser, setBusyUser] = useState<string | null>(null);

  const unmute = async (username: string) => {
    if (busyUser === username) return;
    setBusyUser(username);
    try {
      const res = await fetch(`/api/users/${username}/mute`, { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (res.ok) mutate();
      else alert(data.error || "ミュートの変更に失敗しました");
    } finally {
      setBusyUser(null);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto p-6 max-w-2xl mx-auto w-full space-y-6">
      <div>
        <Link href="/settings" className="text-sm accent hover:underline">← 設定に戻る</Link>
      </div>
      <div>
        <h2 className="text-lg font-bold mb-2">ミュート中のユーザー</h2>
        <div className="card divide-y divide-app">
          {data?.muted?.length === 0 && <div className="text-muted text-sm py-2">なし</div>}
          {data?.muted?.map((u: any) => (
            <div key={u.id} className="flex items-center justify-between py-2">
              <Link href={`/profile/${u.username}`} className="flex items-center gap-2">
                <Avatar src={u.avatarUrl} name={u.displayName} size={32} />
                <span>@{u.username}</span>
              </Link>
              <button onClick={() => unmute(u.username)} disabled={busyUser === u.username} className="btn-ghost text-sm border border-app disabled:opacity-50">解除</button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
