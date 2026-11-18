"use client";
// ミュージック BGM のグローバルプレイヤー。ルートレイアウト (src/app/layout.tsx)
// に置き、サイト内のどのページへ移動しても生き続ける。描画するものはない。
// ゲーム画面 (/games) ではマリオ BGM・ファイター音と被るため一時停止し、
// 離れると同じ位置から再開する (エンジンの suspend/resume が位置を保持する)。
// ILLIT・aespa・H2H・IVE・NewJeans の全曲に対応する (エンジンは illitBgm.ts)。
import { useEffect } from "react";
import { usePathname } from "next/navigation";
import {
  applyIllitBgmSettings,
  suspendIllitBgm,
  resumeIllitBgm,
  saveIllitBgmState,
  ILLIT_BGM_CHANGED_EVENT,
} from "@/lib/illitBgm";

export default function IllitBgmPlayer() {
  const pathname = usePathname();

  useEffect(() => {
    const sync = () => {
      if (pathname && pathname.startsWith("/games")) {
        suspendIllitBgm();
        return;
      }
      resumeIllitBgm();
      applyIllitBgmSettings();
    };
    sync();
    window.addEventListener(ILLIT_BGM_CHANGED_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(ILLIT_BGM_CHANGED_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, [pathname]);

  // プレイヤー自体が外れたとき (ログアウトしてログイン画面へ行く等) は
  // 音を止めて位置を保存しておく。再ログイン時に同じ位置から再開できる。
  // (pathname 変化ではこの cleanup は走らない。依存配列が空のため)
  useEffect(() => {
    return () => {
      saveIllitBgmState(true);
      suspendIllitBgm();
    };
  }, []);

  return null;
}
