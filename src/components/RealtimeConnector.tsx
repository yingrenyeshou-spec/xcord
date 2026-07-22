"use client";
import { useEffect } from "react";
import { getSocket } from "@/lib/socket";

// アプリ全体で1度だけソケット接続を確立、通知を受け取る
// uiMode を渡すと、Xモードで見ている最中にDiscordモード(チャンネル)の
// メッセージを受信した場合でも「どこで・誰から」を明示した画面通知を出す。
export default function RealtimeConnector({
  userId,
  uiMode = "hybrid",
  hiddenOnlineStatus = false,
  initialStatus = "online",
}: {
  userId: string;
  uiMode?: string;
  hiddenOnlineStatus?: boolean;
  initialStatus?: string;
}) {
  useEffect(() => {
    const s = getSocket();
    const resolveHidden = (forcedHidden = hiddenOnlineStatus) => !!forcedHidden;
    let currentStatus = initialStatus;

    const joinRealtimeRooms = () => {
      s.emit("join:user", { userId, hidden: resolveHidden(), status: currentStatus });
      s.emit("join:timeline");
    };

    joinRealtimeRooms();

    const updatePresenceVisibility = (forcedHidden = hiddenOnlineStatus) => {
      s.emit("presence:visibility", { hidden: resolveHidden(forcedHidden) });
    };

    const onVisibilityChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ hidden: boolean }>).detail;
      updatePresenceVisibility(!!detail?.hidden);
    };

    // ステータスピッカー(ボイスユーザーパネル)から発火する「オンライン/退席中/取り込み中」の切り替え
    const onStatusChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ status: string }>).detail;
      currentStatus = detail?.status || "online";
      s.emit("presence:set-status", { status: currentStatus });
    };

    const onPageShow = () => {
      updatePresenceVisibility(hiddenOnlineStatus);
    };

    const handler = (n: any) => {
      const text = notifText(n);
      if (typeof window !== "undefined" && "Notification" in window && Notification.permission === "granted") {
        const title = n?.type === "channel_message" ? `Social Hub通知 — ${n.contextLabel || ""}` : "Social Hub";
        new Notification(title, { body: text, tag: n?.type === "channel_message" ? `ch-${n.entityId}` : n?.type === "group_message" ? `grp-${n.entityId}` : undefined });
      }
      window.dispatchEvent(new CustomEvent("app:notification", { detail: n }));
      // サーバーのメッセージ(メンション)・DM・通知ONにしているユーザーの投稿は、
      // 見ている画面に関わらず常にバナーで表示する。クリックでその場に飛べるよう
      // アバターと遷移先リンクも一緒に渡す。
      const bannerTypes = ["channel_message", "mention", "dm", "post", "group_message", "announcement"];
      if (bannerTypes.includes(n?.type)) {
        const meta = toastMeta(n);
        window.dispatchEvent(
          new CustomEvent("app:toast", {
            detail: {
              text,
              kind: n.type === "dm" ? "dm" : n.type === "post" ? "post" : n.type === "group_message" ? "dm" : "discord",
              avatarUrl: meta.avatarUrl,
              href: meta.href,
            },
          })
        );
      }
    };

    // 通話ログ(不在着信・応答・終了)の更新をDM一覧/DM画面へ即時反映する。
    // これまでは60秒ポーリングのみに頼っていたため、不在着信がDM欄の最新メッセージに
    // 反映されるまで時間がかかっていた(相手側の画面にも即座に届く必要があるため
    // window event ではなくソケット経由で全端末にプッシュする)。
    const onCallLog = (detail: any) => {
      window.dispatchEvent(new CustomEvent("app:dm-call-log", { detail }));
    };

    s.on("connect", joinRealtimeRooms);
    s.on("notification:new", handler);
    s.on("dm:call-log", onCallLog);
    window.addEventListener("presence:visibility-changed", onVisibilityChanged as EventListener);
    window.addEventListener("presence:status-changed", onStatusChanged as EventListener);
    window.addEventListener("focus", onPageShow);
    window.addEventListener("pageshow", onPageShow);

    if (typeof window !== "undefined" && "Notification" in window && Notification.permission === "default") {
      Notification.requestPermission();
    }

    return () => {
      s.off("connect", joinRealtimeRooms);
      s.off("notification:new", handler);
      s.off("dm:call-log", onCallLog);
      window.removeEventListener("presence:visibility-changed", onVisibilityChanged as EventListener);
      window.removeEventListener("presence:status-changed", onStatusChanged as EventListener);
      window.removeEventListener("focus", onPageShow);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [userId, uiMode, hiddenOnlineStatus, initialStatus]);

  return null;
}

// バナー(トースト)をクリックした時の遷移先と、表示するアバター画像を組み立てる。
// /notifications 一覧の linkFor と同じルールに合わせている。
function toastMeta(n: any): { avatarUrl?: string | null; href: string } {
  switch (n?.type) {
    case "dm":
      return { avatarUrl: n.message?.sender?.avatarUrl, href: n.from ? `/dm/${n.from}` : "/dm" };
    case "post":
      return { avatarUrl: n.actor?.avatarUrl, href: n.entityId ? `/post/${n.entityId}` : "/home" };
    case "announcement":
      return { avatarUrl: n.actor?.avatarUrl, href: n.entityId ? `/post/${n.entityId}` : "/home" };
    case "mention":
      if (n.serverId && n.entityId) return { avatarUrl: n.actor?.avatarUrl, href: `/servers/${n.serverId}/channels/${n.entityId}` };
      return { avatarUrl: n.actor?.avatarUrl, href: n.entityId ? `/post/${n.entityId}` : "/home" };
    case "channel_message":
      return { avatarUrl: n.actor?.avatarUrl, href: n.serverId && n.entityId ? `/servers/${n.serverId}/channels/${n.entityId}` : "/home" };
    case "group_message":
      return { avatarUrl: n.actor?.avatarUrl, href: n.entityId ? `/groups/${n.entityId}` : "/home" };
    default:
      return { href: "/home" };
  }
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
      return n.preview ? `管理アカウントからお知らせ: ${n.preview}` : "管理アカウントからお知らせが届きました";
    case "mention": {
      if (n.contextLabel || n.actor) {
        const who = n.actor?.displayName || n.actor?.username || "だれか";
        const where = n.contextLabel || "サーバー";
        const body = n.preview ? `: ${n.preview}` : "";
        return `【${where}】${who}さんがあなたにメンションしました${body}`;
      }
      return "メンションされました";
    }
    case "dm": {
      const who = n.message?.sender?.displayName || "";
      const body = n.message?.content?.slice(0, 50) || "";
      return who ? `${who}さんからDM: ${body}` : `DM: ${body}`;
    }
    case "post": {
      const who = n.actor?.displayName || n.actor?.username || "フォロー中のユーザー";
      const body = n.preview ? `: ${n.preview}` : "";
      return `${who}さんが投稿しました${body}`;
    }
    case "channel_message": {
      const who = n.actor?.displayName || n.actor?.username || "だれか";
      const where = n.contextLabel || "Discordチャンネル";
      const body = n.preview ? `: ${n.preview}` : "";
      return `【${where}】${who}さんから新着メッセージ${body}`;
    }
    case "group_message": {
      const who = n.actor?.displayName || n.actor?.username || "だれか";
      const where = n.contextLabel || "グループ";
      const body = n.preview ? `: ${n.preview}` : "";
      return `【${where}】${who}さんから新着メッセージ${body}`;
    }
    default:
      return "新しい通知";
  }
}
