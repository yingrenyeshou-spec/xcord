// サーバーロールに設定できる権限の一覧
export const SERVER_PERMISSIONS = [
  { id: "MANAGE_CHANNELS", label: "チャンネルの作成・削除" },
  { id: "MANAGE_MESSAGES", label: "他人のメッセージの削除" },
  { id: "MANAGE_EMOJIS", label: "サーバー絵文字の管理" },
  { id: "KICK_MEMBERS", label: "メンバーの削除(キック)" },
  { id: "BAN_MEMBERS", label: "メンバーのBAN" },
] as const;

export type ServerPermission = (typeof SERVER_PERMISSIONS)[number]["id"];

// サーバーオーナーは常に全権限。それ以外は付与されたロールの権限の和集合で判定する。
export function hasServerPermission(
  perm: ServerPermission,
  opts: { isOwner: boolean; roles?: { permissions: string[] }[] }
): boolean {
  if (opts.isOwner) return true;
  return (opts.roles || []).some((r) => r.permissions.includes(perm));
}

// メンバーの表示用ロール(色付け用)を、position が最も高いロールとして決定する
export function topColorRole<T extends { name: string; color: string | null; position: number }>(
  roles: T[] | undefined
): T | null {
  if (!roles || roles.length === 0) return null;
  const colored = roles.filter((r) => r.color);
  if (colored.length === 0) return null;
  return colored.reduce((top, r) => (r.position > top.position ? r : top), colored[0]);
}
