import { prisma } from "./prisma";

export type AuditAction =
  | "role.create" | "role.update" | "role.delete"
  | "channel.create" | "channel.update" | "channel.delete"
  | "category.create" | "category.update" | "category.delete"
  | "server.update"
  | "member.kick" | "member.timeout" | "member.untimeout" | "member.ban" | "member.unban"
  | "invite.create" | "invite.delete";

export const AUDIT_ACTION_LABELS: Record<AuditAction, string> = {
  "role.create": "ロールを作成",
  "role.update": "ロールを更新",
  "role.delete": "ロールを削除",
  "channel.create": "チャンネルを作成",
  "channel.update": "チャンネルを更新",
  "channel.delete": "チャンネルを削除",
  "category.create": "カテゴリーを作成",
  "category.update": "カテゴリーを更新",
  "category.delete": "カテゴリーを削除",
  "server.update": "サーバー設定を変更",
  "member.kick": "メンバーをキック",
  "member.timeout": "タイムアウトを設定",
  "member.untimeout": "タイムアウトを解除",
  "member.ban": "メンバーをBAN",
  "member.unban": "BANを解除",
  "invite.create": "招待を作成",
  "invite.delete": "招待を削除",
};

// 監査ログの書き込みは管理操作の成功を妨げてはいけないため、失敗は握りつぶす。
export async function logAudit(params: {
  serverId: string;
  actorId: string;
  action: AuditAction;
  targetType?: string | null;
  targetId?: string | null;
  targetName?: string | null;
  details?: Record<string, string | number | boolean | string[] | null> | null;
}) {
  try {
    await prisma.auditLog.create({
      data: {
        serverId: params.serverId,
        actorId: params.actorId,
        action: params.action,
        targetType: params.targetType || null,
        targetId: params.targetId || null,
        targetName: params.targetName || null,
        details: params.details || null,
      },
    });
  } catch (err) {
    console.error("[auditLog] failed", err);
  }
}
