"use client";
import { useState } from "react";
import useSWR from "swr";
import Link from "next/link";
import Avatar from "@/components/Avatar";

// 2026-11-29 連続スイープ 0741 #7（1541 巡で対応）: 失敗時に throw する strictFetcher にする。
// 従来は {error} が data 扱いになり、読込失敗時に無言の空白になった。
// ブロック一覧 (settings/blocked) と同じ形に統一する。
const fetcher = async (url: string) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`読み込みに失敗しました (${r.status})`);
  return r.json();
};

// ミュート中のユーザー一覧。ブロック一覧 (settings/blocked) と同じ
// /api/me/blocks を使い、ミュート側だけを表示する。
export default function MutedPage() {
  const { data, error, mutate, isLoading } = useSWR("/api/me/blocks", fetcher);
  // B2 (2026-11-18 23:41): ミュート API はトグル式のため、解除の連打で
  // 解除→再ミュートと反転する。送信中のユーザー名を保持しガードする。
  const [busyUser, setBusyUser] = useState<string | null>(null);

  const unmute = async (username: string) => {
    if (busyUser === username) return;
    setBusyUser(username);
    try {
      // 2026-11-26 日次 #15: 解除は解除専用 action で送る（トグルではない）。
      // 送信前に一覧を再取得し、既に解除済みなら送らずに一覧だけ更新する。
      // 一覧が古いままトグルを送ると解除のつもりが再ミュートになるため。
      const fresh = await fetch("/api/me/blocks").then((r) => r.json()).catch(() => null);
      if (fresh && Array.isArray(fresh.muted) && !fresh.muted.some((u: any) => u.username === username)) {
        mutate();
        return;
      }
      const res = await fetch(`/api/users/${username}/mute`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "unmute" }) });
      const data = await res.json().catch(() => ({}));
      if (res.ok) mutate();
      else alert(data.error || "ミュートの変更に失敗しました");
      // 2026-11-29 連続スイープ 1541 #13: close-friends add と同じ形で
      // catch + alert を付ける。従来は POST の fetch throw 時に busy が
      // 戻るだけで、無言失敗し行も残った。
    } catch {
      alert("ミュートの解除に失敗しました。通信を確認してもう一度お試しください");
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
        <h2 className="text-lg font-bold mb-2">ミュート中のユーザー</h2>
        <div className="card divide-y divide-app">
          {/* 2026-11-29 連続スイープ 1541 #32: 読込中は「読み込み中…」を出す
              (blocked ページと同じ。従来は空のカードだけだった)。 */}
          {isLoading && <div className="text-muted text-sm py-2">読み込み中…</div>}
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
