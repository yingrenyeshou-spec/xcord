"use client";
import { useParams } from "next/navigation";
import useSWR from "swr";
import { useCallback, useState } from "react";
import Link from "next/link";
import { ArrowLeft, ListPlus, UserPlus, X } from "lucide-react";
import PostCard from "@/components/PostCard";
import Avatar from "@/components/Avatar";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

// P2-3: リストのタイムライン (所有者のみ)。メンバーの投稿を時系列で表示し、
// 所有者はここでメンバーを追加・削除できる。
export default function ListTimelinePage() {
  const params = useParams();
  const id = params?.id as string;
  const { data: list, mutate: mutateList } = useSWR(id ? `/api/lists/${id}` : null, fetcher);
  const { data: posts, mutate: mutatePosts } = useSWR(id ? `/api/lists/${id}/timeline` : null, fetcher);
  const [username, setUsername] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const addMember = useCallback(async () => {
    const name = username.trim().replace(/^@/, "");
    if (!name || busy) return;
    setBusy(true);
    setError(null);
    const res = await fetch(`/api/lists/${id}/members`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: name }),
    });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) {
      setError(data.error || "追加に失敗しました");
      return;
    }
    setUsername("");
    await mutateList();
    await mutatePosts();
  }, [username, busy, id, mutateList, mutatePosts]);

  const removeMember = useCallback(async (userId: string) => {
    const res = await fetch(`/api/lists/${id}/members?userId=${encodeURIComponent(userId)}`, { method: "DELETE" });
    if (res.ok) {
      await mutateList();
      await mutatePosts();
    }
  }, [id, mutateList, mutatePosts]);

  if (list?.error) {
    return (
      <div className="flex-1 overflow-y-auto p-6 max-w-2xl mx-auto w-full">
        <Link href="/home" className="text-muted hover:text-primary inline-flex items-center gap-1 text-sm"><ArrowLeft size={16} /> ホームに戻る</Link>
        <div className="mt-6 text-muted">{list.error}</div>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto min-w-0">
      <div className="max-w-2xl mx-auto w-full">
        <header className="sticky top-0 bg-primary/90 backdrop-blur-xl border-b border-app z-10 px-4 py-3 flex items-center gap-3">
          <Link href="/home" className="text-muted hover:text-primary"><ArrowLeft size={20} /></Link>
          <ListPlus size={20} className="text-muted shrink-0" />
          <div className="min-w-0 flex-1">
            <div className="font-bold truncate">{list?.name ?? "リスト"}</div>
            <div className="text-xs text-muted truncate">{list?.description || `メンバー ${list?.members?.length ?? 0}人 · 所有者のみ閲覧可能`}</div>
          </div>
        </header>

        {list && (
          <section className="border-b border-app px-4 py-3">
            <div className="flex items-center gap-2 mb-2">
              <input
                className="input flex-1"
                placeholder="@ユーザー名でメンバーを追加"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") addMember(); }}
              />
              <button onClick={addMember} disabled={busy || !username.trim()} className="btn inline-flex items-center gap-1 disabled:opacity-50">
                <UserPlus size={16} /> 追加
              </button>
            </div>
            {error && <div className="text-sm text-red-400 mb-2">{error}</div>}
            <div className="flex flex-wrap gap-2">
              {list.members?.map((m: any) => (
                <span key={m.userId} className="inline-flex items-center gap-1.5 pl-1 pr-2 py-1 rounded-full bg-tertiary text-sm">
                  <Avatar src={m.user?.avatarUrl} name={m.user?.displayName} size={20} />
                  <Link href={`/profile/${m.user?.username}`} className="hover:underline">@{m.user?.username}</Link>
                  <button onClick={() => removeMember(m.userId)} className="text-muted hover:text-red-400" title="リストから外す" aria-label="リストから外す">
                    <X size={14} />
                  </button>
                </span>
              ))}
              {list.members?.length === 0 && <div className="text-sm text-muted">まだメンバーがいません。上の入力欄から追加してください。</div>}
            </div>
          </section>
        )}

        {!posts && <div className="p-8 text-center text-muted">読み込み中...</div>}
        {posts?.length === 0 && <div className="p-8 text-center text-muted">メンバーの投稿はまだありません</div>}
        {posts?.map((p: any, i: number) => (
          <PostCard key={p.id} post={p} onDelete={() => mutatePosts()} index={i} />
        ))}
      </div>
    </div>
  );
}
