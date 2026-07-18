"use client";
import { useEffect } from "react";
import { getSocket } from "@/lib/socket";

// アプリ全体で1度だけソケット接続を確立、通知を受け取る
// uiMode を渡すと、Xモードで見ている最中にDiscordモード(チャンネル)の
// メッセージを受信した場合でも「どこで・誰から」を明示した画面通知を出す。
export default function RealtimeConnector({ userId, uiMode = "hybrid", hiddenOnlineStatus = false }: { userId: string; uiMode?: string; hiddenOnlineStatus?: boolean }) {
  useEffect(() => {
    const s = getSocket();
    const resolveHidden = (forcedHidden = hiddenOnlineStatus) => {
      if (typeof document === "undefined") return !!forcedHidden;
      return !!forcedHidden || document.visibilityState !== "visible";
    };

    s.emit("join:user", { userId, hidden: resolveHidden() });
    s.emit("join:timeline");

    const updatePresenceVisibility = (forcedHidden = hiddenOnlineStatus) => {
      s.emit("presence:visibility", { hidden: resolveHidden(forcedHidden) });
    };

    const onVisibilityChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ hidden: boolean }>).detail;
      updatePresenceVisibility(!!detail?.hidden);
    };

    const onDocumentVisibilityChange = () => {
      updatePresenceVisibility(hiddenOnlineStatus);
    };

    const handler = (n: any) => {
      const text = notifText(n);
      if (typeof window !== "undefined" && "Notification" in window && Notification.permission === "granted") {
        const title = n?.type === "channel_message" ? `Discord通知 — ${n.contextLabel || ""}` : "SocialHub";
        new Notification(title, { body: text, tag: n?.type === "channel_message" ? `ch-${n.entityId}` : undefined });
      }
      window.dispatchEvent(new CustomEvent("app:notification", { detail: n }));
      if (uiMode === "x" && n?.type === "channel_message") {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text, kind: "discord" } }));
      }
    };

    s.on("notification:new", handler);
    window.addEventListener("presence:visibility-changed", onVisibilityChanged as EventListener);
    document.addEventListener("visibilitychange", onDocumentVisibilityChange);
    window.addEventListener("focus", onDocumentVisibilityChange);
    window.addEventListener("pageshow", onDocumentVisibilityChange);

    if (typeof window !== "undefined" && "Notification" in window && Notification.permission === "default") {
      Notification.requestPermission();
    }

    return () => {
      s.off("notification:new", handler);
      window.removeEventListener("presence:visibility-changed", onVisibilityChanged as EventListener);
      document.removeEventListener("visibilitychange", onDocumentVisibilityChange);
      window.removeEventListener("focus", onDocumentVisibilityChange);
      window.removeEventListener("pageshow", onDocumentVisibilityChange);
    };
  }, [userId, uiMode, hiddenOnlineStatus]);

  return null;
}

function notifText(n: any) {
  switch (n?.type) {
    case "like":
      return "投稿にいいねがつきました";
    case "reaction":
      return "投稿にリアクションがつきました";
    case "repost":
      return "投稿がリツイートされました";
    case "follow":
      return "新しいフォロワーがいます";
    case "announcement":
      return "管理アカウントからお知らせが届きました";
    case "mention":
      return "メンションされました";
    case "dm":
      return `DM: ${n.message?.content?.slice(0, 50) || ""}`;
    case "channel_message": {
      const who = n.actor?.displayName || n.actor?.username || "だれか";
      const where = n.contextLabel || "Discordチャンネル";
      const body = n.preview ? `: ${n.preview}` : "";
      return `【${where}】${who}さんから新着メッセージ${body}`;
    }
    default:
      return "新しい通知";
  }
}
