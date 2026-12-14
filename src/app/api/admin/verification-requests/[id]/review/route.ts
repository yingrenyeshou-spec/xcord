import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdminSession } from "@/lib/requireAdmin";
import { forbiddenControlChars } from "@/lib/validation";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import { pushNotification } from "@/lib/realtimeNotify";
import { shouldNotify, getNotifyExcludedRecipientIds } from "@/lib/notifyPrefs";
import { logAudit } from "@/lib/auditLog";
import { isRateLimited } from "@/lib/rateLimit";

// 管理者用：認証バッジ申請の審査。承認すると User.isVerified を付与する。
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  // C5: JWT クレームではなく DB の isAdmin を再確認する (降格したら即座に権限を失う)。
  const session = await requireAdminSession();
  if (!session) return NextResponse.json({ error: "管理者専用です" }, { status: 403 });
  // 2026-12-11 連続スイープ 0141 #5: バッジ審査は 10回/分まで (管理者セッション奪取時の連打を防ぐ)
  if (isRateLimited(`admin-verification-review:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  // 2026-11-27 連続スイープ #10: 生 req.json() を parseJsonBody に寄せる (1MB 上限・413)。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const action = body.action;
  if (action !== "approve" && action !== "reject") {
    return NextResponse.json({ error: "action が不正です" }, { status: 400 });
  }
  const request = await prisma.verificationRequest.findUnique({ where: { id: params.id } });
  if (!request) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (request.status !== "pending") {
    return NextResponse.json({ error: "すでに審査済みです" }, { status: 400 });
  }
  const note = typeof body.note === "string" ? body.note.trim().slice(0, 500) : null;
  // 2026-11-27 連続スイープ #20: adminNote は申請者に表示されるため、制御文字を 400 にする。
  if (note !== null && !forbiddenControlChars.test(note)) {
    return NextResponse.json({ error: "審査メモに制御文字は使用できません" }, { status: 400 });
  }
  // 2026-11-22 2341 #3: 審査と同時に、同ユーザーの他の審査待ち行を掃除する
  // (二重申請レースで重複した行。承認済みユーザーに stale な審査待ち行が
  // 残ると管理者一覧に並び続ける)。却下時も同様に掃除し、再申請は審査済みの
  // この行を基準に 7 日制限がかかる。
  // 2026-11-26 日次 #12: isVerified の付与も同じトランザクションに入れる
  // (user.update だけ失敗するとバッジなしの承認済み状態になるため)。
  // 2026-12-13 連続スイープ 2341 #10: 申請側と同じユーザー単位
  // ロックを取り、ロック内で pending を再確認してから確定する
  // (申請側の isVerified・却下後7日の再確認と競合させない)。
  let updated: any;
  try {
    updated = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"verification-request:" + request.userId}))`;
      const fresh = await tx.verificationRequest.findUnique({ where: { id: params.id } });
      if (!fresh || fresh.status !== "pending") throw new Error("VERIFICATION_ALREADY_REVIEWED");
      const row = await tx.verificationRequest.update({
        where: { id: params.id },
        data: {
          status: action === "approve" ? "approved" : "rejected",
          adminNote: note || null,
          reviewedBy: session.user.id,
          reviewedAt: new Date(),
        },
      });
      await tx.verificationRequest.deleteMany({
        where: { userId: request.userId, status: "pending", id: { not: params.id } },
      });
      if (action === "approve") {
        await tx.user.update({ where: { id: request.userId }, data: { isVerified: true } });
      }
      return row;
    });
  } catch (e: any) {
    if (e?.message === "VERIFICATION_ALREADY_REVIEWED") {
      return NextResponse.json({ error: "すでに審査済みです" }, { status: 400 });
    }
    throw e;
  }
  // 2026-12-10 日次 #1: サイト管理者の操作を監査ログに残す (serverId は NULL)。
  const applicant = await prisma.user.findUnique({ where: { id: request.userId }, select: { username: true } }).catch(() => null);
  await logAudit({
    actorId: session.user.id,
    action: action === "approve" ? "admin.verification.approve" : "admin.verification.reject",
    targetType: "verification_request",
    targetId: request.id,
    targetName: applicant ? `@${applicant.username}` : null,
    details: { userId: request.userId },
  });
  // 2026-12-10 日次 #5: 承認／却下を申請者へ通知する (report_resolved と同型の
  // 通知行＋プッシュ。申請者が審査者をミュート／ブロックしている場合は送らない。
  // 通知の作成に失敗しても審査自体は成功しているため握りつぶして 500 にしない)。
  try {
    const preview =
      action === "approve"
        ? "認証バッジの申請が承認されました"
        : `認証バッジの申請が却下されました${note ? `（${note.slice(0, 100)}）` : ""}`;
    const excluded = await getNotifyExcludedRecipientIds(session.user.id, [request.userId]);
    if (!excluded.has(request.userId) && (await shouldNotify(request.userId, "verification_reviewed"))) {
      await prisma.notification.create({
        data: {
          type: "verification_reviewed",
          recipientId: request.userId,
          actorId: session.user.id,
          entityId: request.id,
          preview: preview.slice(0, 140),
        },
      });
      await pushNotification({
        recipientId: request.userId,
        type: "verification_reviewed",
        actorId: session.user.id,
        entityId: request.id,
        preview: preview.slice(0, 140),
      });
    }
  } catch (e) {
    console.error("[verification/review] failed to notify applicant", e);
  }
  return NextResponse.json(updated);
}
