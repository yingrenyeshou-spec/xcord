"use client";
import { useEffect, useRef } from "react";
import { useReadStatesCached } from "@/hooks/useSharedData";
import { useNotificationCount, useUnread } from "@/hooks/useUnread";

const BASE_ICON = "/icon-192.png";

// D2 (Discord UI差分): ブラウザタブに未読メンション数とファビコンの赤ドットを出す
// (Discord はタブに `(n) Discord` + ファビコンの赤ドットを出す)。
// 既存のバッジ用 SWR キー (/api/read-states・/api/unread) を読むだけで、
// 新しいポーリングやフェッチは追加しない。ServerRail のポーラーと
// RealtimeConnector のソケット再取得でキャッシュが更新される。
export default function TabTitleNotifier() {
  const { data: rs } = useReadStatesCached();
  const { unread } = useUnread();
  // 2026-12-08 連続スイープ 0741 #4: 通知ベルと同じ件数もタブ表示に
  // 反映する。従来はメンション＋DM未読だけで、いいね・フォロー・返信が
  // 届いてもタブタイトル／ファビコンに出なかった。
  const notifCount = useNotificationCount();
  const baseTitleRef = useRef<string | null>(null);
  const baseIconRef = useRef<string | null>(null);
  const iconImgRef = useRef<HTMLImageElement | null>(null);

  // メンション数 = DM/グループDMの未読 + 通知ベル件数。
  // 2026-12-10 連続スイープ 0741 #13: 従来はサーバー内メンション
  // (rs.servers[].mentions) も足していたが、チャンネルメンションは
  // Notification 行 (type: "mention"・serverId 付き) としても作られ
  // notifCount に含まれるため、1件が2件になっていた。生成時は通知行と
  // MentionReadState が同一宛先にペアで作られ、既読化も両方向で同期
  // されているため、notifCount 経由で漏れなく1回だけ数えられる。
  // ベルバッジ・通知一覧・サーバーレールと一致させるため、チャンネル
  // メンションは notifCount 側で1回だけ数える (notifCount から除くと
  // ベルが一覧の未読行と食い違うため、こちら側を削る)。
  const mentions =
    (unread?.dmTotal || 0) +
    (unread?.groupTotal || 0) +
    notifCount;
  const unreadTotal =
    (rs?.servers || []).reduce((s: number, v: any) => s + (v.count || 0), 0) +
    (unread?.dmTotal || 0) +
    (unread?.groupTotal || 0) +
    notifCount;

  useEffect(() => {
    if (typeof document === "undefined") return;
    if (baseTitleRef.current === null) baseTitleRef.current = document.title || "Xcord";
    if (baseIconRef.current === null) {
      const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
      baseIconRef.current = link?.href || BASE_ICON;
    }
    const baseTitle = baseTitleRef.current;
    document.title = mentions > 0 ? `(${mentions > 99 ? "99+" : mentions}) ${baseTitle}` : baseTitle;

    const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (!link) return;
    if (unreadTotal <= 0) {
      if (link.href !== baseIconRef.current) link.href = baseIconRef.current as string;
      return;
    }
    // 赤ドット付きファビコンを canvas で生成して差し替える。
    const apply = (img: HTMLImageElement) => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = 64;
        canvas.height = 64;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.drawImage(img, 0, 0, 64, 64);
        ctx.beginPath();
        ctx.arc(50, 14, 13, 0, Math.PI * 2);
        ctx.fillStyle = "#ed4245";
        ctx.fill();
        ctx.lineWidth = 4;
        ctx.strokeStyle = "#ffffff";
        ctx.stroke();
        link.href = canvas.toDataURL("image/png");
      } catch {}
    };
    const img = iconImgRef.current;
    if (img?.complete && img.naturalWidth > 0) {
      apply(img);
      return;
    }
    const next = new Image();
    next.crossOrigin = "anonymous";
    next.onload = () => {
      iconImgRef.current = next;
      apply(next);
    };
    next.src = BASE_ICON;
  }, [mentions, unreadTotal]);

  return null;
}
