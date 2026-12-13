"use client";
import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { handleEscKey } from "@/lib/escStack";

// Discord風グローバルキーボードショートカット（D3）。
// ナビゲーション系はカスタムイベントで各常駐コンポーネントへ委譲する
// （サーバー一覧は ServerRail、チャンネル一覧はチャンネルページが持つため、
// ここでは一覧データを取らず、順序の知識を分散させない）。
// Ctrl+K は QuickSwitcher 側が持つため、ここでは扱わない。
export default function GlobalShortcuts() {
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    const inChannel = /^\/servers\/[^/]+\/channels\/[^/]+/.test(pathname || "");
    // 2026-12-13 日次 #5: /games 配下では N (Fortnite の素材切替等) を
    // ゲーム側のキーとして残し、投稿モーダルを開かない。
    const inGames = pathname === "/games" || (pathname || "").startsWith("/games/");
    // クイック切り替え・ショートカット一覧・ダイアログが開いている間は、
    // ナビゲーション系ショートカットを発火させない（Esc スタックが閉じる役）。
    const overlayOpen = () =>
      !!document.querySelector("[data-quickswitcher]") ||
      !!document.querySelector("[data-shortcuts-help]") ||
      !!document.querySelector('[role="dialog"]');

    // F6: セクション移動（サーバーレール → チャンネル一覧 → メッセージ一覧 → 入力欄）。
    const focusCycle = () => {
      const targets = [
        document.querySelector(".server-rail a[href]"),
        document.querySelector(".channel-sidebar a[href*='/channels/']"),
        document.querySelector(".chat-message-scroll"),
        document.querySelector(".chat-composer-input input, .chat-composer-input textarea"),
      ].filter((el): el is HTMLElement => !!el);
      if (!targets.length) return;
      const active = document.activeElement as HTMLElement | null;
      const idx = targets.findIndex((t) => t === active || t.contains(active));
      const next = targets[(idx + 1) % targets.length];
      next?.focus();
    };

    const handler = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      // Shift+Esc: 今のサーバーを既読にする（オーバーレイが開いているときは Esc スタックに任せる）。
      if (e.key === "Escape" && e.shiftKey && !mod && !e.altKey && !overlayOpen()) {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent("app:mark-server-read"));
        return;
      }
      // Esc: 優先順位スタック（モーダル → ピッカー → 検索 → 既読化）へ。
      if (e.key === "Escape") {
        if (handleEscKey()) {
          e.preventDefault();
          e.stopPropagation();
        }
        return;
      }
      if (e.key === "F6") {
        e.preventDefault();
        focusCycle();
        return;
      }
      // N: 新規投稿を作成（入力中でないとき。ComposePostModal を開くイベント）。
      if (!mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "n" && !inGames && !overlayOpen()) {
        const target = e.target as HTMLElement | null;
        const typing = !!target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
        if (!typing) {
          e.preventDefault();
          window.dispatchEvent(new CustomEvent("app:compose-open"));
          return;
        }
      }
      // Ctrl/Cmd+Alt+↑↓: サーバー移動。
      if (mod && e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        e.preventDefault();
        window.dispatchEvent(
          new CustomEvent("app:server-nav", { detail: { dir: e.key === "ArrowUp" ? -1 : 1 } })
        );
        return;
      }
      // Alt+↑↓: チャンネル移動（サーバー画面のみ。クイックスイッチャー等が開いている間は無効）。
      if (e.altKey && !mod && (e.key === "ArrowUp" || e.key === "ArrowDown") && inChannel && !overlayOpen()) {
        e.preventDefault();
        window.dispatchEvent(
          new CustomEvent("app:channel-nav", { detail: { dir: e.key === "ArrowUp" ? -1 : 1 } })
        );
        return;
      }
      if (!mod || e.altKey) return;
      const key = e.key.toLowerCase();
      // Ctrl/Cmd+F: チャンネル内検索（チャンネル画面以外ではブラウザの検索に任せる）。
      if (key === "f" && inChannel) {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent("app:channel-search-open"));
        return;
      }
      // Ctrl/Cmd+G: DMへ移動。
      if (key === "g") {
        e.preventDefault();
        router.push("/dm");
        return;
      }
      // Ctrl/Cmd+P: ピン留め（チャンネル画面のみ）。
      if (key === "p" && inChannel) {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent("app:pins-open"));
        return;
      }
      // Ctrl/Cmd+U: メンバー一覧の表示切替（チャンネル画面のみ）。
      if (key === "u" && inChannel) {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent("app:toggle-members"));
        return;
      }
      // Ctrl/Cmd+E: 絵文字ピッカーを開く（チャンネル画面のみ）。
      if (key === "e" && inChannel) {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent("app:emoji-picker-open"));
        return;
      }
      // Ctrl/Cmd+/: ショートカット一覧を開く。
      if (key === "/") {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent("app:shortcuts-open"));
        return;
      }
    };
    // capture フェーズで受ける。Esc スタックが処理した場合は、各モーダル独自の
    // Escape リスナー（bubble 側）へ届く前に止める。
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [pathname, router]);

  return null;
}
