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
      <header className="notif-header">通知</header>
      {!data && (
        <div className="p-5 space-y-4">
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
      {data?.length === 0 && (
        <div className="py-16 px-8 text-center animate-fade-in">
          <Bell size={40} className="mx-auto mb-3 text-muted opacity-50" />
          <div className="font-bold text-lg mb-1">まだ通知はありません</div>
          <div className="text-sm text-muted">新しいいいねやメンション、チャンネルへのメッセージはここに表示されます。</div>
        </div>
      )}
      {data?.map((n: any, i: number) => {
        const actors = n.actors || [n.actor];
        const primaryActor = n.actor || actors[0];
        const others = actors.length - 1;
        const content = (
          <div
            className={`notif-row post-enter ${!n.read ? "is-unread" : ""}`}
            style={{ "--enter-delay": `${Math.min(i, 8) * 30}ms` } as React.CSSProperties}
          >
            <div className={`notif-icon-chip ${n.type}`} aria-hidden>{icon(n.type)}</div>
            <div className="flex-1 min-w-0">
              {actors.length > 1 ? (
                <div className="notif-actor-stack mb-2">
                  {actors.slice(0, 3).map((a: any, idx: number) => (
                    <Avatar key={(a.id || a.displayName || idx) + idx} src={a.avatarUrl} name={a.displayName} size={28} />
                  ))}
                </div>
              ) : primaryActor ? (
                <Avatar src={primaryActor.avatarUrl} name={primaryActor.displayName} size={32} className="mb-2" />
              ) : null}
              <div className="notif-body">
                {primaryActor?.username ? (
                  <Link href={`/profile/${primaryActor.username}`} className="actor-name hover:underline inline-flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                    {primaryActor.displayName}
                    <UserBadge isPrivate={primaryActor.isPrivate} isVerified={primaryActor.isVerified} isAdmin={primaryActor.isAdmin} size={14} />
                  </Link>
                ) : (
                  <span className="actor-name">{primaryActor?.displayName || "システム"}</span>
                )}
                {others > 0 && <span className="text-muted"> 他{others}人</span>}
                <span className="text-muted">{label(n.type)}</span>
                {n.type === "channel_message" && n.contextLabel && (
                  <div className="notif-context">{n.contextLabel}</div>
                )}
                {(n.type === "channel_message" || n.type === "dm" || n.type === "like" || n.type === "reaction" || n.type === "repost" || n.type === "comment" || n.type === "post") && n.preview && (
                  <div className="notif-preview truncate">{n.preview}</div>
                )}
                <div className="notif-time">{timeAgo(n.createdAt)}</div>
              </div>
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
    // B5: フォロー申請の通知は設定画面の申請一覧へ
    case "follow_request":
      return "/settings";
    default:
      return "/home";
  }
}

function icon(type: string) {
  const cls = "w-5 h-5";
  switch (type) {
    case "announcement": return <Megaphone className={cls} />;
    case "like": return <Heart className={cls} fill="currentColor" />;
    case "reaction": return <Smile className={cls} />;
    case "repost": return <Repeat2 className={cls} />;
    case "follow": return <UserPlus className={cls} />;
    case "follow_request": return <UserPlus className={cls} />;
    case "comment": return <MessageCircle className={cls} />;
    case "mention": return <AtSign className={cls} />;
    case "post": return <Bell className={cls} />;
    case "dm": return <Mail className={cls} />;
    case "channel_message": return <Hash className={cls} />;
    default: return null;
  }
}

function label(type: string) {
  switch (type) {
    case "announcement": return " が全体通知を投稿しました";
    case "like": return " があなたの投稿にいいねしました";
    case "reaction": return " があなたの投稿にリアクションしました";
    case "repost": return " があなたの投稿をリポストしました";
    case "follow": return " があなたをフォローしました";
    case "follow_request": return " がフォローを申請しました";
    case "comment": return " があなたの投稿に返信しました";
    case "mention": return " があなたをメンションしました";
    case "post": return " が新しい投稿をしました";
    case "dm": return " からメッセージが届きました";
    case "channel_message": return " がチャンネルにメッセージを送信しました";
    default: return "";
  }
}
