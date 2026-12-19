"use client";
import { SessionProvider, useSession } from "next-auth/react";
import { SWRConfig } from "swr";
import { useEffect, useRef } from "react";
import { migrateLocalToServer, syncAccountMirror } from "@/lib/accountSync";
import SiteRedirectBanner from "@/components/SiteRedirectBanner";

/** ログイン時に一度だけ、localStorage の進捗・下書きをサーバーへ取り込む。
 * セッションが authenticated になったタイミングで走る (初回ログイン・再読み込み時)。
 * アカウントごとにフラグが分かれているため、別アカウントのログインでも取り込みが走る。
 * 通信失敗時はフラグが立たず、次回ログイン時に再試行される。 */
function AccountSyncBootstrap() {
  const { data: session, status } = useSession();
  const userId = session?.user?.id ?? null;
  const triedForRef = useRef<string | null>(null);
  useEffect(() => {
    if (status !== "authenticated" || !userId) return;
    if (triedForRef.current === userId) return;
    triedForRef.current = userId;
    // 初回取り込みの後、ゲーマーレベル等のミラー同期 (サーバー⇄localStorage
    // マージ＋変更監視) を開始する。サイト移行・端末変更でも続きから遊べる。
    void migrateLocalToServer(userId)
      .catch(() => {})
      .then(() => syncAccountMirror(userId))
      .catch(() => {});
  }, [status, userId]);
  return null;
}

export default function Providers({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    // ローカル保存のテーマを反映
    const theme = localStorage.getItem("theme") || "dark";
    document.documentElement.className = theme;
  }, []);
  return (
    <SessionProvider>
      <AccountSyncBootstrap />
      <SiteRedirectBanner />
      {/* 全体の既定値: 5秒以内の重複取得を1回にまとめ、タブ復帰時の一斉再取得を止める。
          個別の useSWR で明示した設定（refreshInterval など）はそちらが優先される。 */}
      <SWRConfig value={{ dedupingInterval: 5000, revalidateOnFocus: false }}>
        {children}
      </SWRConfig>
    </SessionProvider>
  );
}
