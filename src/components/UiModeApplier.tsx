"use client";
import { useEffect } from "react";

// サーバー設定を基本値にしつつ、設定画面で行った「未保存プレビュー」は
// 同一タブ内の画面遷移でも維持する。保存時にプレビューキーを消す。
export default function UiModeApplier({ uiMode, theme, accentColor }: { uiMode: string; theme?: string; accentColor?: string }) {
  useEffect(() => {
    const apply = () => {
      document.documentElement.setAttribute("data-ui-mode", uiMode);
      let previewTheme = "";
      let previewAccent = "";
      try {
        previewTheme = sessionStorage.getItem("xcord:preview:theme") || "";
        previewAccent = sessionStorage.getItem("xcord:preview:accent") || "";
      } catch {}

      // 2026-12-13 連続スイープ 1541 #33: 不正なプレビュー値は無視して
      // サーバー値を適用し、キーも消す。従来は不正な色が残ると
      // サーバーの色が適用されず、次アカウントの外観まで固定された。
      const validPreviewTheme = ["dark", "light", "midnight", "ocean", "forest", "rose"].includes(previewTheme) ? previewTheme : "";
      const validPreviewAccent = /^#[0-9a-fA-F]{6}$/.test(previewAccent) ? previewAccent : "";
      try {
        if (previewTheme && !validPreviewTheme) sessionStorage.removeItem("xcord:preview:theme");
        if (previewAccent && !validPreviewAccent) sessionStorage.removeItem("xcord:preview:accent");
      } catch {}
      const nextTheme = validPreviewTheme || theme;
      const nextAccent = validPreviewAccent || accentColor;
      if (nextTheme) {
        document.documentElement.className = nextTheme;
        localStorage.setItem("theme", nextTheme);
      }
      if (nextAccent) {
        // #RRGGBB 形式のときだけ --accent に反映する。既存の不正値 (任意文字列)
        // をそのまま CSS 変数に入れると、var(--accent) の使用箇所で意図しない
        // CSS として解釈される恐れがあるため。
        if (/^#[0-9a-fA-F]{6}$/.test(nextAccent)) {
          document.documentElement.style.setProperty("--accent", nextAccent);
          document.documentElement.style.setProperty("--accent-soft", `${nextAccent}22`);
        }
      }
    };

    apply();
    const onPreview = () => apply();
    window.addEventListener("xcord:appearance-preview", onPreview);
    return () => window.removeEventListener("xcord:appearance-preview", onPreview);
  }, [uiMode, theme, accentColor]);
  return null;
}
