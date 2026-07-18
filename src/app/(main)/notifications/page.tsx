"use client";
import { useEffect } from "react";
import useSWR from "swr";
import Link from "next/link";
import { Heart, Repeat2, UserPlus, MessageCircle, Mail, AtSign, Smile, Hash, Megaphone, Bell } from "lucide-react";
import { timeAgo } from "@/lib/utils";
import Avatar from "@/components/Avatar";
import UserBadge from "@/components/UserBadge";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

export default function NotificationsPage() {
  const { data, mutate } = useSWR("/api/notifications", fetcher);

  useEffect(() => {
    fetch("/api/notifications", { method: "PATCH" });
    const handler = () => mutate();
    window.addEventListener("app:notification", handler);
    return () => window.removeEventListener("app:notification", handler);
  }, [mutate]);

  return (
    <div className="flex-1 overflow-y-auto">
      <header className="sticky top-0 bg-primary/90 backdrop-blur border-b border-app z-10 px-4 py-3 font-bold text-xl">
        通知
      </header>
      {!data && (
        <div className="p-4 space-y-3">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="flex gap-3 animate-fade-in" style={{ animationDelay: `${i * 60}ms` }}>
              <div className="w-9 h-9 rounded-full skeleton shrink-0" />
              <div className="flex-1 space-y-2 py-1">
                <div className="h-3 w-40 rounded skeleton" />
                <div className="h-3 w-24 rounded skeleton" />
              </div>
            </div>
          ))}
        </div>
      )}
      {data?.length === 0 && <div className="p-8 text-center text-muted animate-fade-in">通知はありません</div>}
      {data?.map((n: any, i: number) => {
        const actors = n.actors || [n.actor];
        const primaryActor = n.actor || actors[0];
        const others = actors.length - 1;
        const content = (
          <div
            className={`post-enter flex items-start gap-3 px-4 py-3 border-b border-app hover:bg-secondary/40 transition-colors ${!n.read ? "bg-secondary/60" : ""}`}
            style={{ "--enter-delay": `${Math.min(i, 8) * 30}ms` } as React.CSSProperties}
          >
            <div className="mt-1">{icon(n.type)}</div>
            {actors.length > 1 ? (
              <div className="flex -space-x-2 shrink-0">
                {actors.slice(0, 3).map((a: any, idx: number) => (
                  <Avatar key={(a.id || a.displayName || idx) + idx} src={a.avatarUrl} name={a.displayName} size={28} className="border-2 border-primary" />
                ))}
              </div>
            ) : primaryActor ? (
              <Avatar src={primaryActor.avatarUrl} name={primaryActor.displayName} size={32} className="shrink-0" />
            ) : null}
            <div className="flex-1 min-w-0">
              {primaryActor?.username ? (
                <Link href={`/profile/${primaryActor.username}`} className="font-bold hover:underline inline-flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                  {primaryActor.displayName}
                  <UserBadge isPrivate={primaryActor.isPrivate} isVerified={primaryActor.isVerified} isAdmin={primaryActor.isAdmin} size={14} />
                </Link>
              ) : (
                <span className="font-bold">{primaryActor?.displayName || "システム"}</span>
              )}
              {others > 0 && <span className="text-muted"> 他{others}人</span>}
              <span className="text-muted"> {label(n.type)}</span>
              {n.type === "channel_message" && n.contextLabel && (
                <div className="text-xs mt-0.5 accent">{n.contextLabel}</div>
              )}
              {(n.type === "channel_message" || n.type === "dm" || n.type === "like" || n.type === "reaction" || n.type === "repost" || n.type === "comment" || n.type === "post") && n.preview && (
                <div className="text-xs text-muted mt-1 truncate border-l-2 border-app pl-2">{n.preview}</div>
              )}
              <div className="text-xs text-muted mt-0.5">{timeAgo(n.createdAt)}</div>
            </div>
          </div>
        );
        return <Link key={n.id || `${n.type}-${i}`} href={linkFor(n)}>{content}</Link>;
      })}
    </div>
  );
}

function linkFor(n: any): string {
  switch (n.type) {
    case "dm":
      return `/dm/${n.actor.id}`;
    case "channel_message":
      return n.serverId && n.entityId ? `/servers/${n.serverId}/channels/${n.entityId}` : "/home";
    case "mention":
      if (n.serverId && n.entityId) return `/servers/${n.serverId}/channels/${n.entityId}`;
      return n.entityId ? `/post/${n.entityId}` : "/home";
    case "announcement":
    case "like":
    case "reaction":
    case "repost":
    case "comment":
    case "post":
      return n.entityId ? `/post/${n.entityId}` : "/home";
    case "follow":
      return `/profile/${n.actor.username}`;
    default:
      return "/home";
  }
}

function icon(type: string) {
  const cls = "w-5 h-5";
  switch (type) {
    case "announcement": return <Megaphone className={`${cls} text-amber-400`} />;
    case "like": return <Heart className={`${cls} text-red-400`} />;
    case "reaction": return <Smile className={`${cls} text-yellow-400`} />;
    case "repost": return <Repeat2 className={`${cls} text-green-400`} />;
    case "follow": return <UserPlus className={`${cls} text-blue-400`} />;
    case "comment": return <MessageCircle className={`${cls} text-yellow-400`} />;
    case "mention": return <AtSign className={`${cls} accent`} />;
    case "post": return <Bell className={`${cls} text-purple-400`} />;
    case "dm": return <Mail className={`${cls} accent`} />;
    case "channel_message": return <Hash className={`${cls} accent`} />;
    default: return null;
  }
}

function label(type: string) {
  switch (type) {
    case "announcement": return "が全体通知を投稿しました";
    case "like": return "があなたの投稿にいいねしました";
    case "reaction": return "があなたの投稿にリアクションしました";
    case "repost": return "があなたの投稿をリツイートしました";
    case "follow": return "があなたをフォローしました";
    case "comment": return "があなたの投稿にコメントしました";
    case "mention": return "があなたをメンションしました";
    case "post": return "が新しい投稿をしました";
    case "dm": return "からDMが届きました";
    case "channel_message": return "がチャンネルにメッセージを送信しました";
    default: return "";
  }
}
