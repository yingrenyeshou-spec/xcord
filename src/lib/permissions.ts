// サーバーロールに設定できる権限の一覧(Discordのカテゴリ分けに準拠)
export const SERVER_PERMISSIONS = [
  { id: "MANAGE_SERVER", label: "サーバー設定の変更(名前・アイコン・公開設定)", category: "全般" },
  { id: "MANAGE_ROLES", label: "ロールの作成・編集・削除・割り当て", category: "全般" },
  { id: "MANAGE_CHANNELS", label: "チャンネルの作成・削除・並び替え", category: "全般" },
  { id: "MANAGE_EMOJIS", label: "サーバー絵文字の管理", category: "全般" },
  { id: "KICK_MEMBERS", label: "メンバーの削除(キック)", category: "メンバーシップ" },
  { id: "BAN_MEMBERS", label: "メンバーのBAN", category: "メンバーシップ" },
  { id: "TIMEOUT_MEMBERS", label: "メンバーのタイムアウト", category: "メンバーシップ" },
  { id: "MANAGE_MESSAGES", label: "他人のメッセージの削除・ピン留め", category: "テキストチャンネル" },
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

// メンバーが実質的に持つ権限の集合(オーナーは全権限)。ロール編集時の権限昇格防止に使う。
export function effectivePermissions(opts: { isOwner: boolean; roles?: { permissions: string[] }[] }): Set<string> {
  if (opts.isOwner) return new Set(SERVER_PERMISSIONS.map((p) => p.id));
  const set = new Set<string>();
  for (const r of opts.roles || []) for (const p of r.permissions) set.add(p);
  return set;
}

// メンバーが持つロールのうち最も高い position(ロール階層の判定用。色の有無は問わない)
export function topRolePosition(roles?: { position: number }[]): number {
  if (!roles || roles.length === 0) return -1;
  return Math.max(...roles.map((r) => r.position));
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

// 非公開チャンネルを閲覧できるかどうかの判定。
// - オーナー、または MANAGE_CHANNELS 権限を持つメンバーは常に閲覧・管理可能(設定のため)
// - それ以外は「許可されたロールのいずれか」または「個別に許可されたメンバー」に該当する場合のみ閲覧可
// - isPrivate が false の通常チャンネルは誰でも閲覧可
export function canViewChannel(
  channel: { isPrivate: boolean; allowedRoles?: { roleId: string }[]; allowedMembers?: { serverMemberId: string }[] },
  opts: { isOwner: boolean; roles?: { id: string; permissions: string[] }[]; serverMemberId?: string | null }
): boolean {
  if (!channel.isPrivate) return true;
  if (opts.isOwner) return true;
  if (hasServerPermission("MANAGE_CHANNELS", { isOwner: false, roles: opts.roles })) return true;
  const allowedRoleIds = new Set((channel.allowedRoles || []).map((a) => a.roleId));
  if ((opts.roles || []).some((r) => allowedRoleIds.has(r.id))) return true;
  const allowedMemberIds = new Set((channel.allowedMembers || []).map((a) => a.serverMemberId));
  if (opts.serverMemberId && allowedMemberIds.has(opts.serverMemberId)) return true;
  return false;
}

// メンバーの表示用ロール(アイコン用)を、icon が設定されたロールの中で position が
// 最も高いものとして決定する(色付けロールとは独立: 色なしロールでもアイコンだけ設定できる)
export function topIconRole<T extends { icon?: string | null; position: number }>(
  roles: T[] | undefined
): T | null {
  if (!roles || roles.length === 0) return null;
  const withIcon = roles.filter((r) => r.icon);
  if (withIcon.length === 0) return null;
  return withIcon.reduce((top, r) => (r.position > top.position ? r : top), withIcon[0]);
}
