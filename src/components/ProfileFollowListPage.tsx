"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import useSWR from "swr";
import { ArrowLeft, Search, Users, UserPlus, UserCheck, Loader2 } from "lucide-react";
import { useMemo, useState, type MouseEvent } from "react";
import Avatar from "@/components/Avatar";
import UserBadge from "@/components/UserBadge";
import LoadingScreen from "@/components/LoadingScreen";
import { normalizeHandle } from "@/lib/displayName";

type FollowListType = "followers" | "following";
const fetcher = (url: string) => fetch(url).then((r) => r.json());

export default function ProfileFollowListPage({ type }: { type: FollowListType }) {
  const params = useParams();
  const username = params?.username as string;
  const [query, setQuery] = useState("");
  const { data } = useSWR(username ? `/api/users/${username}/follows?type=${type}` : null, fetcher);

  const items = useMemo(() => {
    const raw = Array.isArray(data?.items) ? data.items : [];
    const q = query.trim().toLowerCase();
    if (!q) return raw;
    return raw.filter((item: any) =>
      String(item.displayName || "").toLowerCase().includes(q) ||
      String(item.username || "").toLowerCase().includes(q) ||
      String(item.bio || "").toLowerCase().includes(q)
    );
  }, [data?.items, query]);

  if (!data) return <LoadingScreen />;
  if (data.error) return <div className="flex-1 p-8 text-muted">{data.error}</div>;

  const title = type === "following" ? "フォロー中" : "フォロワー";
  const followerCount = Number(data.user?._count?.followers ?? 0);
  const followingCount = Number(data.user?._count?.following ?? 0);

  return (
    <div className="flex-1 overflow-y-auto xc-follow-page">
      <div className="xc-follow-wrap">
        <header className="xc-follow-header">
          <div className="xc-follow-top">
            <Link href={`/profile/${data.user.username}`} className="xc-follow-back" aria-label="プロフィールへ戻る" title="プロフィールへ戻る">
              <ArrowLeft size={19} />
            </Link>
            <div className="min-w-0">
              <div className="xc-follow-title truncate">{data.user.displayName}</div>
              <div className="xc-follow-sub truncate">@{normalizeHandle(data.user.username)} · {title}</div>
            </div>
          </div>
          <nav className="xc-follow-tabs" aria-label="フォロー関係">
            <Link href={`/profile/${data.user.username}/followers`} className={type === "followers" ? "is-active" : ""}>
              フォロワー <span className="ml-1 text-xs opacity-70">{followerCount}</span>
            </Link>
            <Link href={`/profile/${data.user.username}/following`} className={type === "following" ? "is-active" : ""}>
              フォロー中 <span className="ml-1 text-xs opacity-70">{followingCount}</span>
            </Link>
          </nav>
        </header>

        <div className="relative mb-3">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted pointer-events-none" />
          <input
            className="input w-full pl-9 h-10 rounded-lg"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={`${title}を検索`}
            aria-label={`${title}を検索`}
          />
        </div>

        {items.length === 0 ? (
          <div className="xc-follow-empty">
            <Users size={22} className="mx-auto mb-2 opacity-70" />
            <div>{query ? "条件に一致するユーザーがいません" : `まだ${title}ユーザーはいません`}</div>
          </div>
        ) : (
          <div className="xc-follow-list">
            {items.map((item: any) => <FollowUserRow key={item.id} item={item} viewerId={data.viewerId || null} />)}
          </div>
        )}
      </div>
    </div>
  );
}

function FollowUserRow({ item, viewerId }: { item: any; viewerId?: string | null }) {
  const [following, setFollowing] = useState(Boolean(item.isFollowing));
  const [busy, setBusy] = useState(false);

  const toggle = async (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (!viewerId || viewerId === item.id || busy) return;
    setBusy(true);
    const previous = following;
    setFollowing(!previous);
    try {
      const res = await fetch(`/api/users/${encodeURIComponent(item.username)}/follow`, { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "変更できませんでした");
      setFollowing(Boolean(data.following));
    } catch {
      setFollowing(previous);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="xc-follow-row">
      <Link href={`/profile/${item.username}`} className="xc-follow-row-link">
        <Avatar src={item.avatarUrl} name={item.displayName} size={44} />
        <div className="xc-follow-row-main">
          <div className="xc-follow-row-name inline-flex items-center gap-1.5 max-w-full">
            <span className="truncate">{item.displayName}</span>
            <UserBadge isVerified={item.isVerified} isAdmin={item.isAdmin} isPrivate={item.isPrivate} size={14} />
          </div>
          <div className="xc-follow-row-handle truncate">@{normalizeHandle(item.username)}</div>
          {item.bio && <div className="xc-follow-row-bio line-clamp-2 break-words">{item.bio}</div>}
          <div className="xc-follow-row-meta">
            投稿 {item._count?.posts || 0} · フォロー中 {item._count?.following || 0} · フォロワー {item._count?.followers || 0}
          </div>
        </div>
      </Link>
      {viewerId && viewerId !== item.id ? (
        <button
          type="button"
          onClick={toggle}
          className={`xc-follow-row-action ${following ? "is-following" : ""}`}
          disabled={busy}
          title={following ? "フォローを外す" : "フォローする"}
          aria-label={following ? `${item.displayName}のフォローを外す` : `${item.displayName}をフォローする`}
        >
          {busy ? <Loader2 size={14} className="animate-spin" /> : following ? <UserCheck size={14} /> : <UserPlus size={14} />}
          <span>{following ? "フォロー中" : "フォロー"}</span>
        </button>
      ) : (
        <div className="xc-follow-row-stats">
          <div>{item.isPrivate ? "鍵" : "公開"}</div>
        </div>
      )}
    </div>
  );
}
