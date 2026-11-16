"use client";
import { useEffect } from "react";
import { getSocket, reconnectSocket } from "@/lib/socket";
import { refreshUnreadSoon } from "@/lib/unreadSync";

// アプリ全体で1度だけソケット接続を確立、通知を受け取る
// uiMode を渡すと、Xモードで見ている最中にDiscordモード(チャンネル)の
// メッセージを受信した場合でも「どこで・誰から」を明示した画面通知を出す。
export default function RealtimeConnector({
  userId,
  uiMode = "hybrid",
  initialStatus = "online",
}: {
  userId: string;
  uiMode?: string;
  hiddenOnlineStatus?: boolean; // 互換のため受け取るが使わない(在席設定はサーバー側がDBを正として管理する)
  initialStatus?: string;
}) {
  useEffect(() => {
    const s = getSocket();
    let currentStatus = initialStatus;

    // 在席設定(非表示/ステータス)はサーバーがDBから読むので、ここでは部屋への参加だけを行う。
    // 以前はレイアウトのSSR時の古い値を接続・フォーカスのたびに送っていて、
    // 「非表示」や「取り込み中」が勝手に元へ戻る原因になっていた。
    const joinRealtimeRooms = () => {
      s.emit("join:user");
      s.emit("join:timeline");
      // 再接続の間に取りこぼした通知・未読を取り直す
      refreshUnreadSoon();
    };

    joinRealtimeRooms();

    // 設定画面・ステータスピッカーで変更した時のみサーバーへ即時通知(APIからも反映されるが二重で確実に)
    const onVisibilityChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ hidden: boolean }>).detail;
      if (typeof detail?.hidden === "boolean") s.emit("presence:visibility", { hidden: detail.hidden });
    };
    const onStatusChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ status: string }>).detail;
      currentStatus = detail?.status || "online";
      s.emit("presence:set-status", { status: currentStatus });
    };

    // いまその通知の行き先を開いていて、画面もアクティブなら、通知は不要(二重に出さない)
    const isViewing = (href?: string) => {
      if (!href || typeof document === "undefined") return false;
      return document.visibilityState === "visible" && document.hasFocus() && window.location.pathname === href;
    };
    // 「取り込み中」の間は、バナーとデスクトップ通知を出さない(赤バッジと未読は通常どおり更新する)
    const muted = () => currentStatus === "dnd";

    const showOsNotification = (title: string, body: string, tag?: string, href?: string) => {
      if (typeof window === "undefined" || !("Notification" in window) || Notification.permission !== "granted") return;
      // 画面を見ている時はバナーで十分。バックグラウンドの時だけOS通知を出す
      if (document.visibilityState === "visible" && document.hasFocus()) return;
      try {
        const n = new Notification(title, { body, tag });
        n.onclick = () => {
          window.focus();
          if (href) window.location.assign(href);
          n.close();
        };
      } catch {}
    };

    const handler = (n: any) => {
      // 通知が届いたら、赤バッジ(メッセージ・通知・サーバー)を即時に再取得する
      refreshUnreadSoon();
      window.dispatchEvent(new CustomEvent("app:notification", { detail: n }));

      const text = notifText(n);
      const meta = toastMeta(n);
      const tag = toastTag(n);
      const viewing = isViewing(meta.href);

      if (!viewing && !muted()) {
        const title = n?.contextLabel ? `Xcord — ${n.contextLabel}` : "Xcord";
        showOsNotification(title, text, tag, meta.href);
      }

      // サーバーのメッセージ(メンション)・DM・通知ONにしているユーザーの投稿は、
      // 見ている画面に関わらずバナーで表示する(行き先を開いている時と「取り込み中」は除く)。
      const bannerTypes = ["channel_message", "mention", "dm", "post", "group_message", "announcement"];
      if (bannerTypes.includes(n?.type) && !viewing && !muted()) {
        window.dispatchEvent(
          new CustomEvent("app:toast", {
            detail: {
              tag,
              text,
              kind: n.type === "dm" ? "dm" : n.type === "post" ? "post" : n.type === "group_message" ? "dm" : "discord",
              avatarUrl: meta.avatarUrl,
              href: meta.href,
            },
          })
        );
      }
    };

    // 通話ログ(不在着信・応答・終了)の更新をDM一覧/DM画面へ即時反映し、
    // 不在着信は着信側に消えない通知(sticky)として表示する。
    const onCallLog = (detail: any) => {
      window.dispatchEvent(new CustomEvent("app:dm-call-log", { detail }));
      refreshUnreadSoon();
      if (detail?.phase === "end" && detail?.status === "missed" && detail?.toId === userId) {
        const href = `/dm/${detail.fromId}`;
        const kind = detail.video ? "ビデオ通話" : "音声通話";
        const text = `${detail.fromName || "だれか"}さんからの不在着信(${kind})`;
        if (!isViewing(href) && !muted()) {
          showOsNotification("不在着信", text, `missed-${detail.fromId}`, href);
          window.dispatchEvent(
            new CustomEvent("app:toast", {
              detail: { tag: `missed-${detail.fromId}`, text, kind: "missed-call", href, sticky: true },
            })
          );
        }
      }
    };

    // 既読・新着で未読数が変わった(自分の別端末での既読、チャンネルの新着など)
    const onUnreadChanged = () => refreshUnreadSoon();

    // ソケットの JWT が切れるとサーバーが切断し、クライアントは再接続ループに入る。
    // そのままでは着信を含む全てのリアルタイム通知が黙って届かなくなるため、
    // 再接続を止めて再ログインを促す。
    // P0-1: ただし disconnect() したままでは二度と繋がらないキルチェーンになる
    // (ファイターの流れのどこも connect() を呼ばない) ため、再ログイン後に
    // 自動で復帰できる経路を作る: タブへ戻った時・表示状態が変わった時に
    // 再接続を試みる (JWT がまだ期限切れならサーバーが拒否するだけで無害)。
    // 再ログインは別タブでも可 (Cookie はタブ間で共有される)。
    // トークンのリフレッシュ経路はコードベースにない (NextAuth の JWT は
    // ログイン時にしか再発行されない) ため、再ログインによる新しい
    // セッションでの再接続が回復の経路になる。
    let authExpired = false;
    let lastRecoverAttempt = 0;
    const tryRecoverSocket = () => {
      if (!authExpired) return;
      const s2 = getSocket();
      if (s2.connected) { authExpired = false; return; }
      const now = Date.now();
      if (now - lastRecoverAttempt < 10000) return; // フォーカス連打での試行は10秒に1回まで
      lastRecoverAttempt = now;
      reconnectSocket();
    };
    const onAuthExpired = () => {
      authExpired = true;
      lastRecoverAttempt = Date.now();
      s.disconnect();
      window.dispatchEvent(
        new CustomEvent("app:toast", {
          detail: { text: "セッションの期限が切れました。再度ログインしてください。", kind: "discord", sticky: true, href: "/login" },
        })
      );
    };

    // 再接続が成功したら期限切れフラグを消す (joinRealtimeRooms が部屋へ再参加する)。
    const onConnect = () => { authExpired = false; joinRealtimeRooms(); };

    s.on("connect", onConnect);
    s.on("notification:new", handler);
    s.on("dm:call-log", onCallLog);
    s.on("unread:changed", onUnreadChanged);
    s.on("auth:expired", onAuthExpired);
    window.addEventListener("presence:visibility-changed", onVisibilityChanged as EventListener);
    window.addEventListener("presence:status-changed", onStatusChanged as EventListener);
    // タブに戻った時は、スリープ中に取りこぼした未読を取り直す。
    // P0-1: JWT期限切れで切断されていた場合は再接続も試みる (再ログイン済みなら復帰する)。
    const onVisible = () => { if (document.visibilityState === "visible") { refreshUnreadSoon(); tryRecoverSocket(); } };
    const onFocus = () => { tryRecoverSocket(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onFocus);

    // 通知許可は、ページ読み込み直後ではなく最初のユーザー操作の時にお願いする
    // (読み込み直後の自動リクエストはブラウザにブロックされやすく、一度拒否されると戻せない)
    const askPermissionOnce = () => {
      if (typeof window !== "undefined" && "Notification" in window && Notification.permission === "default") {
        Notification.requestPermission().catch(() => {});
      }
      window.removeEventListener("pointerdown", askPermissionOnce);
    };
    window.addEventListener("pointerdown", askPermissionOnce, { once: true });

    return () => {
      s.off("connect", onConnect);
      s.off("notification:new", handler);
      s.off("dm:call-log", onCallLog);
      s.off("unread:changed", onUnreadChanged);
      s.off("auth:expired", onAuthExpired);
      window.removeEventListener("presence:visibility-changed", onVisibilityChanged as EventListener);
      window.removeEventListener("presence:status-changed", onStatusChanged as EventListener);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("pointerdown", askPermissionOnce);
    };
  }, [userId, uiMode, initialStatus]);

  return null;
}

// 同じ会話からの通知を1枚のバナーにまとめるためのキー
function toastTag(n: any): string {
  switch (n?.type) {
    case "dm":
      return `dm-${n.from}`;
    case "group_message":
      return `grp-${n.entityId}`;
    case "channel_message":
    case "mention":
      return `ch-${n.entityId}`;
    default:
      return `${n?.type || "n"}-${n?.entityId || n?.actorId || ""}`;
  }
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
    case "follow_request":
      return "フォロー申請が届きました";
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
