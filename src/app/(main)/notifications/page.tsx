"use client";
import { useEffect, useRef, useState } from "react";
import useSWR from "swr";
import Link from "next/link";
import { Heart, Repeat2, UserPlus, MessageCircle, Mail, AtSign, Smile, Hash, Megaphone, Bell, Gamepad2, Shield, Users, Crown, Flag } from "lucide-react";
import { timeAgo } from "@/lib/utils";
import Avatar from "@/components/Avatar";
import UserBadge from "@/components/UserBadge";
import { refreshUnreadSoon } from "@/lib/unreadSync";

const fetcher = (url: string) =>
  fetch(url).then((r) => {
    if (!r.ok) throw new Error(`通知の取得に失敗しました (${r.status})`);
    return r.json();
  });

// タブごとの種別絞り込み（API の ?type= に渡すカンマ区切り）。
const TYPE_PARAMS: Record<string, string> = {
  mention: "mention",
  like: "like,reaction",
  comment: "comment",
  follow: "follow,follow_request",
};
const TABS = [
  { id: "all", label: "すべて" },
  { id: "mention", label: "メンション" },
  { id: "like", label: "いいね" },
  { id: "comment", label: "返信" },
  { id: "follow", label: "フォロー" },
  { id: "unread", label: "未読のみ" },
] as const;

// 一覧の行を一意に識別するキー（描画の key と同じ考え方。返信グループは
// id が無いので type:postId で代用する）。
const rowKey = (n: any) => n.id || `${n.type}:${n.entityId}`;

export default function NotificationsPage() {
  const [tab, setTab] = useState<(typeof TABS)[number]["id"]>("all");
  const swrKey =
    tab === "all" || tab === "unread"
      ? "/api/notifications"
      : `/api/notifications?type=${TYPE_PARAMS[tab]}`;
  const { data, error, mutate } = useSWR(swrKey, fetcher);

  // 2026-11-21 B2 (0741 #3): 一覧 API は {items, nextCursor, nextCursorId} を
  // 返す。旧形式 (配列) が返ってきた場合も読めるよう両対応する。
  const baseItems: any[] = Array.isArray(data) ? data : (data?.items ?? []);
  const [extraItems, setExtraItems] = useState<any[]>([]);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const nextCursorRef = useRef<{ cursor: string | null; cursorId: string | null }>({ cursor: null, cursorId: null });
  // タブ切替時は追加分を捨てる。
  useEffect(() => {
    setExtraItems([]);
    setLoadingMore(false);
  }, [swrKey]);
  // 先頭ページの nextCursor を覚えておく。
  useEffect(() => {
    setHasMore(!!(data as any)?.nextCursor);
    nextCursorRef.current = { cursor: (data as any)?.nextCursor ?? null, cursorId: (data as any)?.nextCursorId ?? null };
  }, [data]);

  // 「未読のみ」は、開いた瞬間の既読化 PATCH より前に SWR が取得した
  // 最初の未絞り込み一覧から未読のキーを覚えておき、その場で絞る。
  // （PATCH 後に ?unread=1 で取り直すと全て既読済みで空になってしまうため、
  // 未読タブはサーバー絞り込みを使わずローカルで絞り込む。後から届いた
  // 未読通知も拾えるよう、未読キーは和集合で増やしていく。）
  const [unreadKeys, setUnreadKeys] = useState<Set<string> | null>(null);
  useEffect(() => {
    if (tab !== "all" && tab !== "unread") return;
    const fresh = baseItems.filter((n: any) => !n.read).map(rowKey);
    setUnreadKeys((prev) => {
      const next = new Set(prev ?? []);
      fresh.forEach((k) => next.add(k));
      return next;
    });
  }, [data, tab]);

  // 2026-11-21 B2 (daily #6): 「未読のみ」は unreadKeys だけでなく
  // n.read も見る。別タブで既読になった通知が残り続けないようにする。
  const list = tab === "unread"
    ? [...baseItems, ...extraItems].filter((n: any) => !n.read && unreadKeys?.has(rowKey(n)))
    : [...baseItems, ...extraItems];

  // 追加ページの読み込み。窓の境界で割れたいいね/リアクショングループは
  // 同じキー (type:entityId) で束ね直す。重複行は rowKey で弾く。
  const loadMore = async () => {
    if (loadingMore || !hasMore) return;
    const { cursor, cursorId } = nextCursorRef.current;
    if (!cursor) return;
    setLoadingMore(true);
    try {
      const typeQ = tab !== "all" && tab !== "unread" ? `&type=${encodeURIComponent(TYPE_PARAMS[tab])}` : "";
      const res = await fetch(`/api/notifications?cursor=${encodeURIComponent(cursor)}${cursorId ? `&cursorId=${encodeURIComponent(cursorId)}` : ""}${typeQ}`);
      if (!res.ok) throw new Error("load more failed");
      const page = await res.json();
      const items: any[] = Array.isArray(page) ? page : (page?.items ?? []);
      setExtraItems((prev) => {
        const all = [...baseItems, ...prev];
        const seen = new Set(all.map(rowKey));
        const merged = [...prev];
        const indexByKey = new Map<string, number>();
        merged.forEach((g, i) => {
          if ((g.type === "like" || g.type === "reaction") && g.entityId) indexByKey.set(`${g.type}:${g.entityId}`, i);
        });
        for (const g of items) {
          if (seen.has(rowKey(g))) continue;
          seen.add(rowKey(g));
          const key = (g.type === "like" || g.type === "reaction") && g.entityId ? `${g.type}:${g.entityId}` : null;
          if (key && indexByKey.has(key)) {
            const t = merged[indexByKey.get(key)!];
            const seenActorIds = new Set((t.actors || []).map((a: any) => a?.id).filter(Boolean));
            merged[indexByKey.get(key)!] = {
              ...t,
              actors: [...(t.actors || []), ...(g.actors || []).filter((a: any) => !a?.id || !seenActorIds.has(a.id))],
              count: (t.count || 1) + (g.count || 1),
              read: t.read && g.read,
            };
          } else {
            if (key) indexByKey.set(key, merged.length);
            merged.push(g);
          }
        }
        return merged;
      });
      setUnreadKeys((prev) => {
        const next = new Set(prev ?? []);
        items.filter((n: any) => !n.read).forEach((n: any) => next.add(rowKey(n)));
        return next;
      });
      nextCursorRef.current = { cursor: page?.nextCursor ?? null, cursorId: page?.nextCursorId ?? null };
      setHasMore(!!page?.nextCursor);
    } catch {
      // 失敗時は hasMore を残し、再試行できるようにする。
    } finally {
      setLoadingMore(false);
    }
  };

  // 既読化 PATCH は最初の GET が返ってから打つ。PATCH が先に着地すると
  // 最初の GET が全既読を返し、上の未読スナップショットが空になるため。
  // (この useEffect は上のスナップショット用より後に宣言されており、
  // 同じコミットではスナップショットが先に走る。)
  const didMarkRead = useRef(false);
  useEffect(() => {
    if (!data || didMarkRead.current) return;
    didMarkRead.current = true;
    fetch("/api/notifications", { method: "PATCH" })
      .then(() => {
        // バッジを即更新する (60 秒ポーリング待ちだとバッジが残る)。
        refreshUnreadSoon();
      })
      .catch(() => {});
  }, [data]);

  // ソケット駆動の再検証は 500ms デバウンスする。バースト時に即 mutate すると
  // 30回/分制限を食い潰して 429 になる。
  const mutateTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const handler = () => {
      if (mutateTimer.current) clearTimeout(mutateTimer.current);
      mutateTimer.current = setTimeout(() => {
        mutateTimer.current = null;
        mutate();
      }, 500);
    };
    window.addEventListener("app:notification", handler);
    return () => {
      window.removeEventListener("app:notification", handler);
      if (mutateTimer.current) clearTimeout(mutateTimer.current);
    };
  }, [mutate]);

  return (
    <div className="flex-1 overflow-y-auto">
      <header className="notif-header">通知</header>
      <div className="flex gap-1.5 px-3 pt-2 pb-2 border-b border-app overflow-x-auto">
        {TABS.map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`shrink-0 rounded-full px-3 py-1.5 text-sm transition-colors ${
              tab === t.id
                ? "accent-bg text-white font-bold"
                : "text-muted hover:bg-tertiary"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>
      {!data && !error && (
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
      {error && !data && (
        <div className="py-16 px-8 text-center animate-fade-in">
          <Bell size={40} className="mx-auto mb-3 text-muted opacity-50" />
          <div className="font-bold text-lg mb-1">通知の読み込みに失敗しました</div>
          <div className="text-sm text-muted mb-4">通信エラーか、取得回数の制限に達した可能性があります。少し待ってからお試しください。</div>
          <button
            onClick={() => mutate()}
            className="rounded-full px-4 py-2 text-sm accent-bg text-white font-bold"
          >
            再読み込み
          </button>
        </div>
      )}
      {data && list.length === 0 && (
        <div className="py-16 px-8 text-center animate-fade-in">
          <Bell size={40} className="mx-auto mb-3 text-muted opacity-50" />
          <div className="font-bold text-lg mb-1">{tab === "unread" ? "未読の通知はありません" : "まだ通知はありません"}</div>
          <div className="text-sm text-muted">{tab === "all" ? "新しいいいねやメンション、チャンネルへのメッセージはここに表示されます。" : "この種類の通知はまだありません。"}</div>
        </div>
      )}
      {list.map((n: any, i: number) => {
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
                <span className="text-muted">{label(n.type, n)}</span>
                {n.type === "channel_message" && n.contextLabel && (
                  <div className="notif-context">{n.contextLabel}</div>
                )}
                {n.type === "game_hosted" && n.contextLabel && (
                  <div className="notif-context">{n.contextLabel}</div>
                )}
                {/* 2026-11-22 0741 #23: チャンネルメンションもサーバー／
                    チャンネル名 (contextLabel) と本文プレビューを出す。 */}
                {n.type === "mention" && n.contextLabel && (
                  <div className="notif-context">{n.contextLabel}</div>
                )}
                {(n.type === "group_invite" || n.type === "group_admin_promoted" || n.type === "group_admin_demoted" || n.type === "group_owner_transferred") && n.contextLabel && (
                  <div className="notif-context">{n.contextLabel}</div>
                )}
                {(n.type === "channel_message" || n.type === "dm" || n.type === "like" || n.type === "reaction" || n.type === "repost" || n.type === "comment" || n.type === "post" || n.type === "game_hosted" || n.type === "mention" || n.type === "group_admin_promoted" || n.type === "group_admin_demoted" || n.type === "group_owner_transferred" || n.type === "report_resolved") && n.preview && (
                  <div className="notif-preview truncate">{n.preview}</div>
                )}
                <div className="notif-time">{timeAgo(n.createdAt)}</div>
              </div>
            </div>
          </div>
        );
        return <Link key={n.id || `${n.type}-${i}`} href={linkFor(n)}>{content}</Link>;
      })}
      {data && hasMore && (
        <button onClick={loadMore} disabled={loadingMore} className="w-full py-3 text-sm text-muted hover:text-primary disabled:opacity-50">
          {loadingMore ? "読み込み中…" : "もっと見る"}
        </button>
      )}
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
    // 伝言ゲームの開催通知: チャンネルを開いてゲームパネルを直接開く。
    // channelId は一覧 API が Game から補完して返す (DB 行には無い)。
    case "game_hosted":
      return n.serverId && n.channelId && n.entityId
        ? `/servers/${n.serverId}/channels/${n.channelId}?game=${n.entityId}`
        : "/home";
    // 2026-11-22 2341 #11: グループ招待・管理人任命／解任の行き先はグループ画面。
    case "group_invite":
    case "group_admin_promoted":
    case "group_admin_demoted":
    // 2026-11-23 2141 #11: オーナー譲渡の行き先もグループ画面。
    case "group_owner_transferred":
      return n.entityId ? `/groups/${n.entityId}` : "/home";
    // 2026-11-22 0741 #24: group_message の DB行は現在作られないが、
    // 将来永続化された場合に備えて行き先を用意する（hardening）。
    case "group_message":
      return n.entityId ? `/groups/${n.entityId}` : "/home";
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
    case "game_hosted": return <Gamepad2 className={cls} />;
    // 2026-11-22 2341 #11: グループ招待・管理人任命／解任のアイコン。
    case "group_invite": return <Users className={cls} />;
    case "group_admin_promoted":
    case "group_admin_demoted": return <Shield className={cls} />;
    // 2026-11-23 2141 #11: オーナー譲渡は王冠アイコン。
    case "group_owner_transferred": return <Crown className={cls} />;
    // 2026-11-22 0741 #24: group_message の表示対応（現在は到達不能の hardening）。
    case "group_message": return <Users className={cls} />;
    // 2026-11-26 日次 #7: 通報解決の通知アイコン。
    case "report_resolved": return <Flag className={cls} />;
    default: return null;
  }
}

function label(type: string, n?: any) {
  switch (type) {
    case "announcement": return " が全体通知を投稿しました";
    case "like": return " があなたの投稿にいいねしました";
    case "reaction": return " があなたの投稿にリアクションしました";
    // 2026-11-22 0741 #15: 引用は「リポストしました」と誤表示されていた。
    // 一覧 API が付ける isQuote で「引用しました」と表示する。
    case "repost": return n?.isQuote ? " があなたの投稿を引用しました" : " があなたの投稿をリポストしました";
    case "follow": return " があなたをフォローしました";
    case "follow_request": return " がフォローを申請しました";
    case "comment": return " があなたの投稿に返信しました";
    case "mention": return " があなたをメンションしました";
    case "post": return " が新しい投稿をしました";
    case "dm": return " からメッセージが届きました";
    case "channel_message": return " がチャンネルにメッセージを送信しました";
    case "game_hosted": return " が伝言ゲームを始めました";
    // 2026-11-22 2341 #11: グループ招待・管理人任命／解任の文言。
    case "group_invite": return " があなたをグループに招待しました";
    case "group_admin_promoted": return " があなたをグループの管理人に任命しました";
    case "group_admin_demoted": return " があなたのグループ管理人を解任しました";
    // 2026-11-23 2141 #11: オーナー譲渡の文言 (actor は退出した旧オーナー)。
    case "group_owner_transferred": return " がグループのオーナー権限をあなたに譲渡しました";
    // 2026-11-22 0741 #24: group_message の表示対応（hardening）。
    case "group_message": return " がグループにメッセージを送信しました";
    // 2026-11-26 日次 #7: 通報解決の通知文言。
    case "report_resolved": return " があなたの通報に対応しました";
    default: return "";
  }
}
