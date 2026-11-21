import { prisma } from "./prisma";

const PREF_FIELD: Record<string, "notifyLikes" | "notifyReposts" | "notifyReplies" | "notifyMentions" | "notifyFollows" | "notifyGameHosted" | "notifyAnnouncement"> = {
  like: "notifyLikes",
  reaction: "notifyLikes",
  repost: "notifyReposts",
  comment: "notifyReplies",
  mention: "notifyMentions",
  follow: "notifyFollows",
  // 2026-11-20 日次スイープ #9: ゲーム開催通知の ON/OFF。
  game_hosted: "notifyGameHosted",
  // 2026-11-21 B2 日次スイープ #1: 管理者からの全体通知 (announcement) のオプトアウト。
  announcement: "notifyAnnouncement",
};

// 通知タイプごとのON/OFF設定を見て、送るべきかどうかを判定する。
// dm / channel_message はそもそも通知一覧に残さない方針のため対象外(常に許可)。
export async function shouldNotify(recipientId: string, type: string): Promise<boolean> {
  const field = PREF_FIELD[type];
  if (!field) return true;
  const user = await prisma.user.findUnique({ where: { id: recipientId }, select: { [field]: true } as any });
  return (user as any)?.[field] !== false;
}

// 複数の受信者から、設定でOFFにしていない人だけを絞り込む
export async function filterNotifiable(recipientIds: string[], type: string): Promise<string[]> {
  const field = PREF_FIELD[type];
  if (!field || recipientIds.length === 0) return recipientIds;
  const users = await prisma.user.findMany({
    where: { id: { in: recipientIds }, [field]: false } as any,
    select: { id: true },
  });
  const off = new Set(users.map((u) => u.id));
  return recipientIds.filter((id) => !off.has(id));
}
