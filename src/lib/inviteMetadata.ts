// 招待リンクの OGP メタタグ生成 (純粋関数。DB を触らないので node でも検証できる)。
// X / Discord / LINE のクローラはサーバー側の静的 HTML しか読まないため、
// クライアント描画ではなく generateMetadata 経由でこのメタを返す。
// 画像はサーバーアイコンがある場合のみ (許可ホストの https URL に限る)。
// OGP 画像がない場合は画像なし (twitter:card は summary のまま)。
import type { Metadata } from "next";
import { isAllowedPostImageUrl } from "./imagekitUrl";
import type { InvitePreview } from "./invitePreview";

function truncate(text: string, maxLength: number): string {
  return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
}

function formatExpiresAt(expiresAt: Date): string {
  return new Date(expiresAt).toLocaleDateString("ja-JP", {
    timeZone: "Asia/Tokyo",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

// 招待内容が分かる一文を作る。例:
// 「○○さんが「ゲーム部」への参加に招待しています。メンバー12人・5チャンネル」
export function buildInviteDescription(preview: Extract<InvitePreview, { status: "ok" }>): string {
  const inviter =
    preview.ownerDisplayName ?? (preview.ownerUsername ? `@${preview.ownerUsername}` : "誰か");
  const parts = [
    `${inviter}さんが「${preview.serverName}」への参加に招待しています。メンバー${preview.memberCount}人・${preview.channelCount}チャンネル`,
  ];
  if (preview.description) parts.push(truncate(preview.description, 80));
  if (preview.expiresAt) parts.push(`この招待は${formatExpiresAt(preview.expiresAt)}まで有効です。`);
  if (preview.usesLeft !== null) parts.push(`残り${preview.usesLeft}回利用できます。`);
  return parts.join(" ");
}

export function buildInviteMetadata(preview: InvitePreview): Metadata {
  if (preview.status === "invalid") {
    const title = "招待が見つかりません | Xcord";
    const description =
      "この招待リンクは無効か、有効期限が切れています。新しい招待リンクを発行してもらってください。";
    return {
      title,
      description,
      openGraph: { title, description, type: "website", siteName: "Xcord" },
      twitter: { card: "summary", title, description },
    };
  }

  if (preview.status === "unknown") {
    // DB が読めず招待内容が分からないときは、汎用の招待プレビューにする
    // (無効と決めつけず、ページ本体のクライアント取得に任せる)。
    const title = "サーバーへの招待 | Xcord";
    const description = "Xcord のサーバーへの招待リンクです。開いて参加しましょう。";
    return {
      title,
      description,
      openGraph: { title, description, type: "website", siteName: "Xcord" },
      twitter: { card: "summary", title, description },
    };
  }

  const title = `「${preview.serverName}」への招待 | Xcord`;
  const description = buildInviteDescription(preview);
  const iconUrl = preview.iconUrl && isAllowedPostImageUrl(preview.iconUrl) ? preview.iconUrl : null;
  return {
    title,
    description,
    openGraph: {
      title,
      description,
      type: "website",
      siteName: "Xcord",
      ...(iconUrl ? { images: [{ url: iconUrl }] } : {}),
    },
    twitter: {
      card: "summary",
      title,
      description,
      ...(iconUrl ? { images: [iconUrl] } : {}),
    },
  };
}
