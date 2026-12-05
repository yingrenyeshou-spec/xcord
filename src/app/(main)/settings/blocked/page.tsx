"use client";
import { useState } from "react";
import useSWR from "swr";
import Link from "next/link";
import Avatar from "@/components/Avatar";

// 2026-11-29 連続スイープ 0741 #7（1541 巡で対応）: 失敗時に throw する strictFetcher にする。
// 従来は {error} が data 扱いになり、読込失敗時に無言の空白になった。
// 他のカード（MutedWordsManager 等）と同じ形に統一する。
const fetcher = async (url: string) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`読み込みに失敗しました (${r.status})`);
  return r.json();
};

// ブロック中/ミュート中の一覧管理ページ
export default function BlockedMutedPage() {
  const { data, error, mutate, isLoading } = useSWR("/api/me/blocks", fetcher);
  // 2026-11-30 連続スイープ 2341 #30: 操作単位の busy キー
  // (`block:${username}` / `mute:${username}`)。従来は busyUser を
  // 共有し、同じユーザーのブロック解除とミュート解除が互いに
  // 黙って捨てられた。
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const unblock = async (username: string) => {
    if (busyKey === `block:${username}`) return;
    setBusyKey(`block:${username}`);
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
      // 2026-11-29 連続スイープ 1541 #13: close-friends add と同じ形で
      // catch + alert を付ける。従来は POST の fetch throw 時に busy が
      // 戻るだけで、無言失敗し行も残った。
    } catch {
      alert("ブロックの解除に失敗しました。通信を確認してもう一度お試しください");
    } finally {
      setBusyKey(null);
    }
  };
  const unmute = async (username: string) => {
    if (busyKey === `mute:${username}`) return;
    setBusyKey(`mute:${username}`);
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
      // 2026-11-29 連続スイープ 1541 #13: unblock と同じく catch + alert
      // を付ける (従来は POST の fetch throw 時に無言失敗)。
    } catch {
      alert("ミュートの解除に失敗しました。通信を確認してもう一度お試しください");
    } finally {
      setBusyKey(null);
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
          {/* 2026-11-29 連続スイープ 1541 #32: 読込中は「読み込み中…」を出す。
              従来は data が undefined の間は空のカードだけで、読込中か本当に
              空か区別できなかった (close-friends と同じ形)。 */}
          {isLoading && <div className="text-muted text-sm py-2">読み込み中…</div>}
          {data?.blocked?.length === 0 && <div className="text-muted text-sm py-2">なし</div>}
          {data?.blocked?.map((u: any) => (
            <div key={u.id} className="flex items-center justify-between py-2">
              <Link href={`/profile/${u.username}`} className="flex items-center gap-2">
                <Avatar src={u.avatarUrl} name={u.displayName} size={32} />
                <span>@{u.username}</span>
              </Link>
              <button onClick={() => unblock(u.username)} disabled={busyKey === `block:${u.username}`} className="btn-ghost text-sm border border-app disabled:opacity-50">解除</button>
            </div>
          ))}
        </div>
      </div>
      <div>
        <h2 className="text-lg font-bold mb-2">ミュート中のユーザー</h2>
        <div className="card divide-y divide-app">
          {/* 2026-11-29 連続スイープ 1541 #32: ブロック側と同じく読込中表示を出す。 */}
          {isLoading && <div className="text-muted text-sm py-2">読み込み中…</div>}
          {data?.muted?.length === 0 && <div className="text-muted text-sm py-2">なし</div>}
          {data?.muted?.map((u: any) => (
            <div key={u.id} className="flex items-center justify-between py-2">
              <Link href={`/profile/${u.username}`} className="flex items-center gap-2">
                <Avatar src={u.avatarUrl} name={u.displayName} size={32} />
                <span>@{u.username}</span>
              </Link>
              <button onClick={() => unmute(u.username)} disabled={busyKey === `mute:${u.username}`} className="btn-ghost text-sm border border-app disabled:opacity-50">解除</button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
