"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import useSWR from "swr";
import Avatar from "@/components/Avatar";
import UserBadge from "@/components/UserBadge";
import LoadingScreen from "@/components/LoadingScreen";
import { normalizeHandle } from "@/lib/displayName";

type FollowListType = "followers" | "following";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

export default function ProfileFollowListPage({ type }: { type: FollowListType }) {
  const params = useParams();
  const username = params?.username as string;
  const { data } = useSWR(username ? `/api/users/${username}/follows?type=${type}` : null, fetcher);

  if (!data) {
    return <LoadingScreen />;
  }

  if (data.error) {
    return <div className="p-8 text-muted animate-fade-in">{data.error}</div>;
  }

  const items = data.items || [];
  const verified = items.filter((item: any) => item.isVerified || item.isAdmin);
  const regular = items.filter((item: any) => !item.isVerified && !item.isAdmin);
  const title = type === "following" ? "フォロー中" : "フォロワー";

  return (
    <div className="flex-1 overflow-y-auto p-6 max-w-3xl mx-auto w-full space-y-6">
      <div>
        <Link href={`/profile/${data.user.username}`} className="text-sm text-muted hover:text-primary">← プロフィールに戻る</Link>
        <h1 className="text-2xl font-bold mt-2">{data.user.displayName}さんの{title}</h1>
        <div className="text-sm text-muted mt-1">@{data.user.username}</div>
      </div>

      {items.length === 0 && (
        <div className="card text-muted text-sm">まだ{title}ユーザーはいません</div>
      )}

      {verified.length > 0 && (
        <section className="card">
          <div className="font-bold mb-3">認証済みアカウント</div>
          <div className="space-y-2">
            {verified.map((item: any) => (
              <FollowUserRow key={item.id} item={item} />
            ))}
          </div>
        </section>
      )}

      {regular.length > 0 && (
        <section className="card">
          <div className="font-bold mb-3">すべてのユーザー</div>
          <div className="space-y-2">
            {regular.map((item: any) => (
              <FollowUserRow key={item.id} item={item} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function FollowUserRow({ item }: { item: any }) {
  return (
    <Link href={`/profile/${item.username}`} className="flex items-start gap-3 p-3 rounded-2xl bg-tertiary/40 hover:bg-tertiary/60 transition-colors">
      <Avatar src={item.avatarUrl} name={item.displayName} size={48} />
      <div className="flex-1 min-w-0">
        <div className="font-medium hover:underline inline-flex items-center gap-1.5 max-w-full">
          <span className="truncate">{item.displayName}</span>
          <UserBadge isVerified={item.isVerified} isAdmin={item.isAdmin} isPrivate={item.isPrivate} size={14} />
        </div>
        <div className="text-sm text-muted truncate">@{normalizeHandle(item.username)}</div>
        {item.bio && <div className="text-sm mt-1 line-clamp-2 break-words">{item.bio}</div>}
        <div className="text-xs text-muted mt-2">
          投稿 {item._count?.posts || 0} · フォロー中 {item._count?.following || 0} · フォロワー {item._count?.followers || 0}
        </div>
      </div>
    </Link>
  );
}
