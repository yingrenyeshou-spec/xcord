"use client";
// DBダウン時のバナー。/api/health を30秒ごとに確認し、DBに繋がらない間だけ
// 画面上部に復旧待ちの表示を出す。ログイン状態（JWT Cookie）はDB不要のため
// 維持され、ログアウトはしない。表示だけで、一切の操作は行わない。
import { useEffect, useState } from "react";

export default function DbDownBanner() {
  const [down, setDown] = useState(false);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setInterval> | undefined;
    const check = async () => {
      try {
        const r = await fetch("/api/health", { cache: "no-store" });
        const d = await r.json().catch(() => null);
        if (alive) setDown(!r.ok || d?.db !== "ok");
      } catch {
        // ヘルスチェック自体が叩けない（Web Serviceごと落ちている）場合は
        // バナーを出さない。ページ自体が表示できていないため。
        if (alive) setDown(false);
      }
    };
    void check();
    timer = setInterval(check, 30_000);
    return () => {
      alive = false;
      if (timer) clearInterval(timer);
    };
  }, []);

  if (!down) return null;
  return (
    <div className="bg-amber-500/90 text-black text-sm font-medium px-4 py-2 text-center shrink-0">
      データベースに接続できません。復旧までしばらくお待ちください。ログイン状態は維持されます。
    </div>
  );
}
