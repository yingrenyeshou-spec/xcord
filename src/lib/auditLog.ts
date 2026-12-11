import { prisma } from "./prisma";
import type { AuditAction } from "./auditActionLabels";
import { AUDIT_ACTION_LABELS } from "./auditActionLabels";

// 既存の import 元（@/lib/auditLog）から型・ラベルを読み続けられるよう再公開。
export { AUDIT_ACTION_LABELS };
export type { AuditAction };

// 監査ログの書き込みは管理操作の成功を妨げてはいけないため、失敗は握りつぶす。
// 2026-12-10 日次 #1: serverId は任意になった (NULL = サイト単位の管理操作)。
export async function logAudit(params: {
  serverId?: string | null;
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
        serverId: params.serverId ?? null,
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
