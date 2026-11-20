"use client";
// ミュージック BGM のグローバルプレイヤー。ルートレイアウト (src/app/layout.tsx)
// に置き、サイト内のどのページへ移動しても生き続ける。描画するものはない。
// ゲーム画面 (/games) でも音楽は止めない (ユーザー要望 2026-11-20
// 「ゲーム中も曲聞けるように」。以前は /games 進入時に一時停止していたが
// 廃止した)。停止は GlobalMusicMiniPlayer の一時停止ボタンが担う。
// 画面上の操作 UI は GlobalMusicMiniPlayer が出す。
// ILLIT・aespa・H2H・IVE・NewJeans の全曲に対応する (エンジンは illitBgm.ts)。
import { useEffect } from "react";
import {
  applyIllitBgmSettings,
  suspendIllitBgm,
  saveIllitBgmState,
  ILLIT_BGM_CHANGED_EVENT,
} from "@/lib/illitBgm";

export default function IllitBgmPlayer() {
  useEffect(() => {
    const sync = () => {
      // 設定 BGM の自動開始だけを同期する。キュー再生中・ユーザー明示停止中は
      // applyIllitBgmSettings が何もしないため、再生中の音楽は邪魔しない。
      // (以前は /games 進入で suspend → 離脱で resume していたが廃止。
      // ゲーム中も音楽を流すのが今の仕様。ダッキングはミニプレイヤーが行う。)
      applyIllitBgmSettings();
    };
    sync();
    window.addEventListener(ILLIT_BGM_CHANGED_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(ILLIT_BGM_CHANGED_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  // プレイヤー自体が外れたとき (ログアウトしてログイン画面へ行く等) は
  // 音を止めて位置を保存しておく。再ログイン時に同じ位置から再開できる。
  useEffect(() => {
    return () => {
      saveIllitBgmState(true);
      suspendIllitBgm();
    };
  }, []);

  return null;
}
