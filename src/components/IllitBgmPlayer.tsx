"use client";
// ミュージック BGM のグローバルプレイヤー。(main)/layout.tsx に置き、
// ページ遷移しても音が途切れないようにする。描画するものはない。
// ゲーム画面 (/games) ではマリオ BGM・ファイター音と被るため一時停止し、
// 離れるとキュー (音楽ページの再生) ごと再開する。設定 BGM の場合は
// applyIllitBgmSettings が再開する。ILLIT・aespa・H2H・IVE・NewJeans
// の全曲に対応する (エンジンは illitBgm.ts のまま)。
import { useEffect } from "react";
import { usePathname } from "next/navigation";
import {
  applyIllitBgmSettings,
  suspendIllitBgm,
  resumeIllitBgm,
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

  return null;
}
