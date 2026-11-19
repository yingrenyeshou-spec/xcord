// バグ報告・要望・問い合わせフォームの共有ヘルパー (純粋関数)。
// cron (メインチャットへの報告) も同じ抽出・文面ルールを使う。

export const SUPPORT_KINDS = ["bug", "feature", "inquiry"] as const;
export type SupportKind = (typeof SUPPORT_KINDS)[number];

export const SUPPORT_KIND_LABELS: Record<SupportKind, string> = {
bug: "バグ報告",
feature: "要望",
inquiry: "問い合わせ",
};

/** 種別がフォームの新種別かどうか。パスワード復旧 ("password" / 未指定) は旧経路。 */
export function isSupportFormKind(kind: unknown): kind is SupportKind {
return kind === "bug" || kind === "feature" || kind === "inquiry";
}

export function supportKindLabel(kind: string): string {
return isSupportFormKind(kind)? SUPPORT_KIND_LABELS[kind]: "パスワード復旧";
}

export type SupportTicketLike = {
id: string;
kind: string;
title: string;
username: string;
contactInfo: string;
reason: string;
steps: string;
status: string;
reportedAt: Date | string | null;
createdAt: Date | string;
};

/** 未報告チケット = 対応中で、まだメインチャットへ報告されていないもの。 */
export function isUnreportedTicket(t: SupportTicketLike): boolean {
  return t.status === "open" && !t.reportedAt;
}

/** 未報告チケットを古いものから順に抽出する (cron の重複報告防止の核)。 */
export function selectUnreportedTickets(tickets: SupportTicketLike[]): SupportTicketLike[] {
return tickets.filter(isUnreportedTicket).sort(
(a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
);
}

/** 1件分のメインチャット向け文面 (日本語)。 */
export function formatTicketForChat(t: SupportTicketLike): string {
const lines = [
`${t.title || "(タイトルなし)"}`,
`投稿者: @${t.username}${t.contactInfo? ` / 連絡先: ${t.contactInfo}`: ""}`,
`受付: ${new Date(t.createdAt).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo"})} / ID: ${t.id}`,
``,
t.reason,
];
if (t.steps) lines.push(``, `再現手順:`, t.steps);
return lines.join("\n");
}
