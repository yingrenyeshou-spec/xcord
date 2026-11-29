"use client";
import { useState } from "react";
import useSWR from "swr";
import Link from "next/link";
import Avatar from "@/components/Avatar";

// 2026-11-29 連続スイープ 0741 #7: 失敗時に throw する strictFetcher にする。
// 従来は {error} が data 扱いになり、読込失敗時に無言の空白になった。
// 他のカード（MutedWordsManager 等）と同じ形に統一する。
const fetcher = async (url: string) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`読み込みに失敗しました (${r.status})`);
  return r.json();
};

// ブロック中/ミュート中の一覧管理ページ
export default function BlockedMutedPage() {
  const { data, error, mutate } = useSWR("/api/me/blocks", fetcher);
  // B2 (2026-11-18 23:41): ブロック／ミュート API はトグル式のため、解除の
  // 連打で解除→再ブロックと反転する。送信中のユーザー名を保持しガードする。
  const [busyUser, setBusyUser] = useState<string | null>(null);

  const unblock = async (username: string) => {
    if (busyUser === username) return;
    setBusyUser(username);
    try {
      // 2026-11-26 日次 #15: 解除は解除専用 action で送る（トグルではない）。
      // 送信前に一覧を再取得し、既に解除済みなら送らずに一覧だけ更新する。
      // 一覧が古いままトグルを送ると解除のつもりが再ブロックになるため。
      const fresh = await fetch("/api/me/blocks").then((r) => r.json()).catch(() => null);
      if (fresh && Array.isArray(fresh.blocked) && !fresh.blocked.some((u: any) => u.username === username)) {
        mutate();
        return;
      }
      const res = await fetch(`/api/users/${username}/block`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "unblock" }) });
      const data = await res.json().catch(() => ({}));
      if (res.ok) mutate();
      else alert(data.error || "ブロックの変更に失敗しました");
    } finally {
      setBusyUser(null);
    }
  };
  const unmute = async (username: string) => {
    if (busyUser === username) return;
    setBusyUser(username);
    try {
      // 2026-11-26 日次 #15: 解除は解除専用 action で送る（トグルではない）。
      // 送信前に一覧を再取得し、既に解除済みなら送らずに一覧だけ更新する。
      const fresh = await fetch("/api/me/blocks").then((r) => r.json()).catch(() => null);
      if (fresh && Array.isArray(fresh.muted) && !fresh.muted.some((u: any) => u.username === username)) {
        mutate();
        return;
      }
      const res = await fetch(`/api/users/${username}/mute`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "unmute" }) });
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
      {error && (
        <div className="card text-sm text-red-400 p-4">
          一覧の読み込みに失敗しました <button onClick={() => mutate()} className="underline">再試行</button>
        </div>
      )}
      <div>
        <h2 className="text-lg font-bold mb-2">ブロック中のユーザー</h2>
        <div className="card divide-y divide-app">
          {data?.blocked?.length === 0 && <div className="text-muted text-sm py-2">なし</div>}
          {data?.blocked?.map((u: any) => (
            <div key={u.id} className="flex items-center justify-between py-2">
              <Link href={`/profile/${u.username}`} className="flex items-center gap-2">
                <Avatar src={u.avatarUrl} name={u.displayName} size={32} />
                <span>@{u.username}</span>
              </Link>
              <button onClick={() => unblock(u.username)} disabled={busyUser === u.username} className="btn-ghost text-sm border border-app disabled:opacity-50">解除</button>
            </div>
          ))}
        </div>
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
