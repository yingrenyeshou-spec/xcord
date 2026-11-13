"use client";
import { SessionProvider } from "next-auth/react";
import { SWRConfig } from "swr";
import { useEffect } from "react";

export default function Providers({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    // ローカル保存のテーマを反映
    const theme = localStorage.getItem("theme") || "dark";
    document.documentElement.className = theme;
  }, []);
  return (
    <SessionProvider>
      {/* 全体の既定値: 5秒以内の重複取得を1回にまとめ、タブ復帰時の一斉再取得を止める。
          個別の useSWR で明示した設定（refreshInterval など）はそちらが優先される。 */}
      <SWRConfig value={{ dedupingInterval: 5000, revalidateOnFocus: false }}>
        {children}
      </SWRConfig>
    </SessionProvider>
  );
}
