"use client";
import useSWR from "swr";

export type UnreadSummary = {
  dmByUser: Record<string, number>;
  dmTotal: number;
  groupById: Record<string, number>;
  groupTotal: number;
  messageTotal: number;
};

const EMPTY: UnreadSummary = { dmByUser: {}, dmTotal: 0, groupById: {}, groupTotal: 0, messageTotal: 0 };

const fetcher = async (url: string): Promise<UnreadSummary> => {
  const res = await fetch(url);
  if (!res.ok) throw new Error("failed");
  return res.json();
};

// 「メッセージ」(DM + グループDM + 不在着信)の未読集計。
// サイドバー・サーバーレール・モバイルナビ・DM一覧で同じSWRキーを共有するので、
// RealtimeConnector がソケットイベントで再取得すると全部の赤バッジが同時に更新される。
export function useUnread() {
  const { data, mutate } = useSWR<UnreadSummary>("/api/unread", fetcher, {
    // P0-10: 30秒→60秒に延ばす。ソケットイベントで RealtimeConnector が
    // mutate するため、リアルタイム性はソケットが担い、ポーリングは保険のみ。
    refreshInterval: 60000,
    revalidateOnFocus: true,
    dedupingInterval: 1000,
    keepPreviousData: true,
  });
  return { unread: data ?? EMPTY, refresh: mutate };
}

const notifFetcher = async (url: string) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error("failed");
  return res.json();
};

// 通知(いいね・メンション・フォロー・返信など)の未読件数。
// SidebarNav と同じ SWR キー("/api/notifications")・同じ数え方なので、どこで表示しても件数が一致する。
export function useNotificationCount() {
  const { data } = useSWR<any[]>("/api/notifications", notifFetcher, {
    // P0-10: 30秒→60秒に延ばす（useUnread と同じ理由）。
    refreshInterval: 60000,
    revalidateOnFocus: true,
    dedupingInterval: 1000,
    keepPreviousData: true,
  });
  if (!Array.isArray(data)) return 0;
  const plain = data.filter((n: any) => !n.read && n.type !== "comment").length;
  const replies = data
    .filter((n: any) => n._kind === "reply-group" && !n.read)
    .reduce((a: number, g: any) => a + (g.count || 1), 0);
  return plain + replies;
}
