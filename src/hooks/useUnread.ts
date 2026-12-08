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
// 軽量カウント専用エンドポイント /api/notifications?count=1 を使う。
// 数え方は一覧と同じ（最新200件・陳腐化した通知の除外・
// いいね/リアクションのグループ化・返信グループの件数合計。
// 2026-12-07 1541 #6: 窓が満杯のときは count() で窓外分を補うため
// 200 件超の未読も数える）なので、SidebarNav のバッジと件数が一致する。
export function useNotificationCount() {
  // 2026-12-07 blitz C2 (2341 #8): 429 時に無限リトライしないよう
  // shouldRetryOnError: false を付ける (探索ページの検索キーと同じ方式)。
  const { data } = useSWR<{ count: number }>("/api/notifications?count=1", notifFetcher, {
    // P0-10: 30秒→60秒に延ばす（useUnread と同じ理由）。
    refreshInterval: 60000,
    revalidateOnFocus: true,
    dedupingInterval: 1000,
    keepPreviousData: true,
    shouldRetryOnError: false,
  });
  return data?.count ?? 0;
}
