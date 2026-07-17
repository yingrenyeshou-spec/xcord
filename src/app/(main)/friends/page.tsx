"use client";
import useSWR from "swr";
import Link from "next/link";
import { Check, Clock, UserPlus, X } from "lucide-react";
import Avatar from "@/components/Avatar";
import UserBadge from "@/components/UserBadge";
import { usePresence } from "@/hooks/usePresence";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

export default function FriendsPage() {
  const { data, mutate } = useSWR("/api/friends", fetcher);
  const friendIds = (data?.friends || []).map((f: any) => f.id);
  const presence = usePresence(friendIds);

  const act = async (id: string, action: "accept" | "reject" | "cancel") => {
    const res = await fetch(`/api/friends/request/by-id/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action }),
    });
    if (res.ok) mutate();
  };

  const removeFriend = async (otherId: string) => {
    if (!confirm("このフレンドを解除しますか?")) return;
    const res = await fetch("/api/friends", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ otherId }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) alert(json.error || "解除できませんでした");
    else mutate();
  };

  return (
    <div className="flex-1 overflow-y-auto p-6 max-w-5xl mx-auto w-full space-y-6">
      <div>
        <h1 className="text-2xl font-bold">フレンド</h1>
        <p className="text-sm text-muted mt-1">相互フォローで自動フレンド化された相手もここに表示されます。</p>
      </div>

      <section className="card">
        <div className="font-bold mb-3">オンライン / オフライン</div>
        {data?.friends?.length === 0 && <div className="text-sm text-muted">まだフレンドがいません</div>}
        <div className="space-y-2">
          {data?.friends?.map((f: any) => {
            const online = !!presence[f.id];
            return (
              <div key={f.id} className="flex items-center gap-3 p-3 rounded-2xl bg-tertiary/40">
                <div className="relative">
                  <Avatar src={f.avatarUrl} name={f.displayName} size={44} />
                  <span className={`absolute right-0 bottom-0 w-3.5 h-3.5 rounded-full border-2 border-primary ${online ? "bg-emerald-400" : "bg-slate-500"}`} />
                </div>
                <div className="flex-1 min-w-0">
                  <Link href={`/profile/${f.username}`} className="font-medium hover:underline inline-flex items-center gap-1.5 truncate max-w-full">
                    <span className="truncate">{f.displayName}</span>
                    <UserBadge isVerified={f.isVerified} isAdmin={f.isAdmin} isPrivate={f.isPrivate} size={14} />
                  </Link>
                  <div className="text-sm text-muted truncate">@{f.username} · {online ? "オンライン" : "オフライン"}</div>
                  <div className="text-xs text-muted mt-0.5">
                    {f.friendshipSource === "auto-mutual-follow" ? "相互フォローで自動追加" : "手動でフレンド成立"}
                  </div>
                </div>
                <Link href={`/dm/${f.id}`} className="btn-ghost border border-app text-sm">DM</Link>
                <button onClick={() => removeFriend(f.id)} className="btn-ghost border border-app text-sm">解除</button>
              </div>
            );
          })}
        </div>
      </section>

      <section className="grid gap-6 lg:grid-cols-2">
        <div className="card">
          <div className="font-bold mb-3">受信した申請</div>
          {data?.incomingRequests?.length === 0 && <div className="text-sm text-muted">保留中の申請はありません</div>}
          <div className="space-y-2">
            {data?.incomingRequests?.map((req: any) => (
              <div key={req.id} className="flex items-center gap-3 p-3 rounded-2xl bg-tertiary/40">
                <Avatar src={req.sender.avatarUrl} name={req.sender.displayName} size={42} />
                <div className="flex-1 min-w-0">
                  <Link href={`/profile/${req.sender.username}`} className="font-medium hover:underline inline-flex items-center gap-1.5">
                    {req.sender.displayName}
                  </Link>
                  <div className="text-sm text-muted">@{req.sender.username}</div>
                  {req.message && <div className="text-xs text-muted mt-1 line-clamp-2">{req.message}</div>}
                </div>
                <button onClick={() => act(req.id, "accept")} className="btn p-2" title="承認"><Check size={16} /></button>
                <button onClick={() => act(req.id, "reject")} className="btn-ghost border border-app p-2" title="拒否"><X size={16} /></button>
              </div>
            ))}
          </div>
        </div>

        <div className="card">
          <div className="font-bold mb-3">送信した申請</div>
          {data?.outgoingRequests?.length === 0 && <div className="text-sm text-muted">送信中の申請はありません</div>}
          <div className="space-y-2">
            {data?.outgoingRequests?.map((req: any) => (
              <div key={req.id} className="flex items-center gap-3 p-3 rounded-2xl bg-tertiary/40">
                <Avatar src={req.receiver.avatarUrl} name={req.receiver.displayName} size={42} />
                <div className="flex-1 min-w-0">
                  <Link href={`/profile/${req.receiver.username}`} className="font-medium hover:underline inline-flex items-center gap-1.5">
                    {req.receiver.displayName}
                  </Link>
                  <div className="text-sm text-muted">@{req.receiver.username}</div>
                  <div className="text-xs text-muted mt-1 inline-flex items-center gap-1"><Clock size={12} /> 承認待ち</div>
                </div>
                <button onClick={() => act(req.id, "cancel")} className="btn-ghost border border-app p-2" title="キャンセル"><UserPlus size={16} /></button>
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}
