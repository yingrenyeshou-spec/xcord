"use client";
import useSWR from "swr";
import Link from "next/link";
import { Check, Clock, UserPlus, X, Users } from "lucide-react";
import ExperiencePageHeader from "@/components/ExperiencePageHeader";
import Avatar from "@/components/Avatar";
import UserBadge from "@/components/UserBadge";
import { useEffect, useMemo, useRef, useState } from "react";
import { usePresenceStatus } from "@/hooks/usePresenceStatus";
import { useActivity } from "@/hooks/useActivity";
import { activityText } from "@/lib/activity";

const STATUS_LABEL: Record<string, string> = { online: "オンライン", idle: "退席中", dnd: "取り込み中" };

const fetcher = (url: string) => fetch(url).then((r) => r.json());

export default function FriendsPage() {
  const { data, mutate } = useSWR("/api/friends", fetcher);
  // 2026-12-06 連続スイープ 0741 #6: フレンド申請の到着を即時反映する。
  // 従来は getSocket の参照自体がなく、申請が届いても一覧は変わらなかった。
  // 申請作成時にサーバーが type: "friend_request" をソケットで送る
  // (friends/request/[username]) ため、通知ページ・DM画面と同じ
  // app:notification 購読で受けて mutate() する。DM画面の
  // dm_request_accepted と同じく、画面側トリガー専用の内部種別
  // (RealtimeConnector の SILENT_INTERNAL_TYPES 参照)。
  // 2026-12-07 blitz C1 (2341 #6): 自分が出したフレンド申請の承認も即時反映する。
  // サーバーは承認時に type: "friend_accepted" を申請者へ送る
  // (friends/request/by-id/[id]) ため、送信中の申請が消えてフレンド欄に
  // 増える。従来は friend_request (受信) しか購読せず、承認されても
  // 再読込まで送信中表示のままだった。
  useEffect(() => {
    const onNotification = (e: Event) => {
      const detail = (e as CustomEvent<any>).detail;
      if (detail?.type === "friend_request" || detail?.type === "friend_accepted") mutate();
    };
    window.addEventListener("app:notification", onNotification);
    return () => window.removeEventListener("app:notification", onNotification);
  }, [mutate]);
  // 2026-12-13 連続スイープ 0741 #11: 200件超をカーソルで追加取得する。
  // 追加分は初回ページと id で dedup して描画する。再取得 (mutate) 時は
  // 追加分を捨てて初回ページから読み直す (削除済み行を残さない)。
  const [extraFriends, setExtraFriends] = useState<any[]>([]);
  const [extraIncoming, setExtraIncoming] = useState<any[]>([]);
  const [extraOutgoing, setExtraOutgoing] = useState<any[]>([]);
  const [loadingMore, setLoadingMore] = useState<string | null>(null);
  const [moreError, setMoreError] = useState("");
  const cursorRef = useRef<Record<string, { cursor: string | null; cursorId: string | null }>>({});
  const loadGenRef = useRef(0);
  const dedupById = (rows: any[]) => {
    const seen = new Set<string>();
    return rows.filter((r: any) => r?.id && !seen.has(r.id) && (seen.add(r.id), true));
  };
  const allFriends = dedupById([...(data?.friends || []), ...extraFriends]);
  const allIncoming = dedupById([...(data?.incomingRequests || []), ...extraIncoming]);
  const allOutgoing = dedupById([...(data?.outgoingRequests || []), ...extraOutgoing]);
  const resetExtras = () => {
    loadGenRef.current++;
    setExtraFriends([]);
    setExtraIncoming([]);
    setExtraOutgoing([]);
    cursorRef.current = {};
    setLoadingMore(null);
  };
  const loadMore = async (kind: "friends" | "incoming" | "outgoing") => {
    if (loadingMore) return;
    const initial =
      kind === "friends"
        ? { cursor: data?.nextCursor, cursorId: data?.nextCursorId, hasMore: data?.hasMore }
        : kind === "incoming"
          ? { cursor: data?.incomingNextCursor, cursorId: data?.incomingNextCursorId, hasMore: data?.incomingHasMore }
          : { cursor: data?.outgoingNextCursor, cursorId: data?.outgoingNextCursorId, hasMore: data?.outgoingHasMore };
    const cur = cursorRef.current[kind] ?? initial;
    if (!cur.cursor) return;
    const gen = loadGenRef.current;
    setLoadingMore(kind);
    setMoreError("");
    try {
      const param =
        kind === "friends"
          ? { cursor: cur.cursor, cursorId: cur.cursorId || "" }
          : kind === "incoming"
            ? { incomingCursor: cur.cursor, incomingCursorId: cur.cursorId || "" }
            : { outgoingCursor: cur.cursor, outgoingCursorId: cur.cursorId || "" };
      const res = await fetch(`/api/friends?${new URLSearchParams(param).toString()}`);
      if (!res.ok) throw new Error("failed");
      const page = await res.json();
      if (gen !== loadGenRef.current) return;
      if (kind === "friends") {
        setExtraFriends((prev) => dedupById([...prev, ...(page.friends || [])]));
        cursorRef.current[kind] = page.hasMore ? { cursor: page.nextCursor, cursorId: page.nextCursorId } : { cursor: null, cursorId: null };
      } else if (kind === "incoming") {
        setExtraIncoming((prev) => dedupById([...prev, ...(page.incomingRequests || [])]));
        cursorRef.current[kind] = page.incomingHasMore
          ? { cursor: page.incomingNextCursor, cursorId: page.incomingNextCursorId }
          : { cursor: null, cursorId: null };
      } else {
        setExtraOutgoing((prev) => dedupById([...prev, ...(page.outgoingRequests || [])]));
        cursorRef.current[kind] = page.outgoingHasMore
          ? { cursor: page.outgoingNextCursor, cursorId: page.outgoingNextCursorId }
          : { cursor: null, cursorId: null };
      }
    } catch {
      if (gen === loadGenRef.current) setMoreError("追加の読み込みに失敗しました");
    } finally {
      if (gen === loadGenRef.current) setLoadingMore(null);
    }
  };
  const hasMoreFor = (kind: "friends" | "incoming" | "outgoing") => {
    const cur = cursorRef.current[kind];
    if (cur) return !!cur.cursor;
    return kind === "friends" ? !!data?.hasMore : kind === "incoming" ? !!data?.incomingHasMore : !!data?.outgoingHasMore;
  };
  const friendIds = useMemo(() => allFriends.map((f: any) => f.id), [data?.friends, extraFriends]);
  const presence = usePresenceStatus(friendIds);
  // Discord風アクティビティ表示: フレンドが今していること。
  const activities = useActivity(friendIds);
  // オンラインの人を上に並べる(同じ状態の中では名前順)
  const sortedFriends = useMemo(() => {
    return [...allFriends].sort((a: any, b: any) => {
      const ao = presence[a.id]?.online ? 0 : 1;
      const bo = presence[b.id]?.online ? 0 : 1;
      if (ao !== bo) return ao - bo;
      return String(a.displayName).localeCompare(String(b.displayName), "ja");
    });
  }, [data?.friends, extraFriends, presence]);
  const onlineCount = sortedFriends.filter((f: any) => presence[f.id]?.online).length;

  const act = async (id: string, action: "accept" | "reject" | "cancel") => {
    const res = await fetch(`/api/friends/request/by-id/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action }),
    });
    if (res.ok) {
      resetExtras();
      mutate();
    }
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
    else {
      resetExtras();
      mutate();
    }
  };

  return (
    <div className="flex-1 overflow-y-auto p-6 max-w-5xl mx-auto w-full space-y-6">
      <ExperiencePageHeader
        eyebrow="YOUR COMMUNITY"
        title="フレンド"
        description="オンラインの仲間やフレンド申請をここから管理。"
        icon={<Users size={21} />}
      >
        <div className="xc-experience-hero__stat">
          <span>オンライン</span>
          <strong>{onlineCount}</strong>
        </div>
        <div className="xc-experience-hero__stat">
          <span>フレンド</span>
          <strong>{sortedFriends.length}</strong>
        </div>
      </ExperiencePageHeader>

      <section className="card">
        <div className="font-bold mb-3">フレンド — オンライン {onlineCount} / {sortedFriends.length}</div>
        {allFriends.length === 0 && <div className="text-sm text-muted">まだフレンドがいません</div>}
        <div className="space-y-2">
          {sortedFriends.map((f: any) => {
            const info = presence[f.id];
            const online = !!info?.online;
            return (
              <div key={f.id} className="flex items-center gap-3 p-3 rounded-2xl bg-tertiary/40">
                <div className="relative">
                  <Avatar src={f.avatarUrl} name={f.displayName} size={44} />
                  <span className={`presence-dot ${online ? info?.status || "online" : ""}`} />
                </div>
                <div className="flex-1 min-w-0">
                  <Link href={`/profile/${f.username}`} className="font-medium hover:underline inline-flex items-center gap-1.5 truncate max-w-full">
                    <span className="truncate">{f.displayName}</span>
                    <UserBadge isVerified={f.isVerified} isAdmin={f.isAdmin} isPrivate={f.isPrivate} size={14} />
                  </Link>
                  <div className="text-sm text-muted truncate">@{f.username} · {online ? STATUS_LABEL[info?.status || "online"] : "オフライン"}</div>
                  {activities[f.id]?.[0] && <div className="text-xs text-muted truncate">{activityText(activities[f.id][0])}</div>}
                </div>
                <Link href={`/dm/${f.id}`} className="btn-ghost border border-app text-sm">DM</Link>
                <button onClick={() => removeFriend(f.id)} className="btn-ghost border border-app text-sm">解除</button>
              </div>
            );
          })}
        </div>
        {moreError && <div className="text-sm text-red-400 mt-2">{moreError}</div>}
        {hasMoreFor("friends") && (
          <button onClick={() => loadMore("friends")} disabled={!!loadingMore} className="text-sm accent disabled:opacity-50 mt-2">
            {loadingMore === "friends" ? "読み込み中..." : "もっと見る"}
          </button>
        )}
      </section>

      <section className="grid gap-6 lg:grid-cols-2">
        <div className="card">
          <div className="font-bold mb-3">受信した申請</div>
          {allIncoming.length === 0 && <div className="text-sm text-muted">保留中の申請はありません</div>}
          <div className="space-y-2">
            {allIncoming.map((req: any) => (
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
          {hasMoreFor("incoming") && (
            <button onClick={() => loadMore("incoming")} disabled={!!loadingMore} className="text-sm accent disabled:opacity-50 mt-2">
              {loadingMore === "incoming" ? "読み込み中..." : "もっと見る"}
            </button>
          )}
        </div>

        <div className="card">
          <div className="font-bold mb-3">送信した申請</div>
          {allOutgoing.length === 0 && <div className="text-sm text-muted">送信中の申請はありません</div>}
          <div className="space-y-2">
            {allOutgoing.map((req: any) => (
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
          {hasMoreFor("outgoing") && (
            <button onClick={() => loadMore("outgoing")} disabled={!!loadingMore} className="text-sm accent disabled:opacity-50 mt-2">
              {loadingMore === "outgoing" ? "読み込み中..." : "もっと見る"}
            </button>
          )}
        </div>
      </section>
    </div>
  );
}
