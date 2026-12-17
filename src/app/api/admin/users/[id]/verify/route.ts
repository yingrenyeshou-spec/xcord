import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdminSession } from "@/lib/requireAdmin";
import { isRateLimited } from "@/lib/rateLimit";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { pushNotification } from "@/lib/realtimeNotify";
import { shouldNotify, getNotifyExcludedRecipientIds } from "@/lib/notifyPrefs";
import { logAudit } from "@/lib/auditLog";

export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  // C5: JWT クレームではなく DB の isAdmin を再確認する
  const session = await requireAdminSession();
  if (!session) return NextResponse.json({ error: "権限なし" }, { status: 403 });
  // 2026-12-11 連続スイープ 0141 #5: バッジの付与・剥奪は 10回/分まで (管理者セッション奪取時の連打を防ぐ)
  if (isRateLimited(`admin-user-verify:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }

  // 2026-12-15 連続スイープ 0141 #1: 生 req.json() を parseJsonBody に寄せる (1MB 上限・413。
  // チャンク転送でも上限が効く)。不正 JSON・空ボディは従来通り {} 扱い。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const value = !!body.value;
  const user = await prisma.user.findUnique({
    where: { id: params.id },
    select: { id: true, username: true, isAdmin: true, isVerified: true },
  });
  if (!user) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (user.isAdmin) return NextResponse.json({ error: "管理アカウントは常に金色バッジです" }, { status: 400 });

  const updated = await prisma.user.update({
    where: { id: params.id },
    data: { isVerified: value },
    select: { id: true, isVerified: true },
  });
  // 2026-12-17 日次 #14: 直接付与・解除も本人通知と監査ログを残す
  // (申請審査経由だけ通知・監査があり、直接操作は無言だった)。
  // 値が変わっていない再送では通知・監査を重ねない。
  if (user.isVerified !== value) {
    await logAudit({
      actorId: session.user.id,
      action: value ? "admin.user.verify" : "admin.user.unverify",
      targetType: "user",
      targetId: user.id,
      targetName: `@${user.username}`,
    });
    try {
      const preview = value
        ? "管理者により青い認証バッジが付与されました"
        : "管理者により青い認証バッジが解除されました";
      const excluded = await getNotifyExcludedRecipientIds(session.user.id, [user.id]);
      if (!excluded.has(user.id) && (await shouldNotify(user.id, "verification_reviewed"))) {
        await prisma.notification.create({
          data: {
            type: "verification_reviewed",
            recipientId: user.id,
            actorId: session.user.id,
            entityId: user.id,
            preview,
          },
        });
        await pushNotification({
          recipientId: user.id,
          type: "verification_reviewed",
          actorId: session.user.id,
          entityId: user.id,
          preview,
        });
      }
    } catch (e) {
      console.error("[admin/users/verify] failed to notify user", e);
    }
  }
  return NextResponse.json(updated);
}
