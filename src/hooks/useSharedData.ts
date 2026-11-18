"use client";
import useSWR from "swr";
import { useSession } from "next-auth/react";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

// #15: 同じ SWR キーを複数コンポーネントが同時にポーリングしていた問題の集約。
// 各キーごとにポーリング (refreshInterval) を持つのはレイアウトに常駐する
// コンポーネント 1 箇所だけにし、他のコンポーネントはキャッシュ読み取りのみ
// (SWR がキャッシュ更新を同じキーの全フックへ配信するため、表示は追従する)。
// - /api/me: SidebarNav がポーラー (120秒)。StoriesBar / NotesBar はキャッシュのみ。
//   SidebarNav は (main) レイアウトに常駐し、フックは描画の早期 return より
//   前に実行されるため、サーバー画面でもポーリングは止まらない。
// - /api/read-states: ServerRail がポーラー (60秒・フォーカス時も再取得)。
//   MobileServerStrip はキャッシュのみ。ServerRail もレイアウト常駐のため、
//   モバイルでもポーラーが存在する。チャンネル画面も同じキーをポーリングして
//   いるが、別ファイルのためここでは触らない。
// どちらもソケット (unread:changed / notification:new) で即時更新されるため、
// ポーリングは取りこぼし対策の保険のみ (2026-11-18 軽量化で間隔を延長)。

/** /api/me のポーラー。SidebarNav だけが使う。 */
export function useMe() {
  const { data: session } = useSession();
  return useSWR(session?.user ? "/api/me" : null, fetcher, { refreshInterval: 120000 });
}

/** /api/me のキャッシュ読み取り (ポーリングなし)。StoriesBar / NotesBar が使う。 */
export function useMeCached() {
  const { data: session } = useSession();
  return useSWR(session?.user ? "/api/me" : null, fetcher);
}

/** /api/read-states のポーラー。ServerRail だけが使う。 */
export function useReadStates() {
  return useSWR("/api/read-states", fetcher, { refreshInterval: 60000, revalidateOnFocus: true });
}

/** /api/read-states のキャッシュ読み取り (ポーリングなし)。MobileServerStrip が使う。 */
export function useReadStatesCached() {
  return useSWR("/api/read-states", fetcher);
}
