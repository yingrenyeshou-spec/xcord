"use client";
// /music 系ページ専用のキーボードシーク (←/→ で 5 秒、Shift+←/→ で 10 秒)。
// グローバルには付けない: ゲーム画面 (ファイター・マリオ・リズム) は
// 矢印キーや D/F/G/H/J を使うため、サイト全体のミニプレイヤーでは
// キーボードを意図的に使わない設計になっている (GlobalMusicMiniPlayer 参照)。
// このコンポーネントを置いたページ (/music・/music/artist/*) でのみ有効で、
// 入力欄・セレクト・テキストエリアにフォーカスがあるときは無効。
// 曲が流れていないときは何もしない。
import { useEffect } from "react";
import { getIllitPlayerState, seekIllitBgmBySeconds } from "@/lib/illitBgm";

export default function MusicKeyboardSeek({ enabled = true }: { enabled?: boolean }) {
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      const t = e.target as HTMLElement | null;
      if (
        t &&
        (t.tagName === "INPUT" ||
          t.tagName === "TEXTAREA" ||
          t.tagName === "SELECT" ||
          t.isContentEditable)
      ) {
        return;
      }
      const st = getIllitPlayerState();
      if (!st.songId) return;
      // ページの横スクロールを止めてシークに使う。
      e.preventDefault();
      const step = e.shiftKey ? 10 : 5;
      seekIllitBgmBySeconds(e.key === "ArrowLeft" ? -step : step);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled]);
  return null;
}
