import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdminSession } from "@/lib/requireAdmin";
import { pushNotification } from "@/lib/realtimeNotify";
import { removeChannelMessageMentions } from "@/lib/channelMentions";
import { shouldNotify, getNotifyExcludedRecipientIds } from "@/lib/notifyPrefs";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";

// POST /api/admin/reports/[id]/resolve  body: { action: "dismiss" | "remove" }
// "dismiss" = 問題なしとして閉じる。"remove" = 通報対象の投稿/メッセージを削除する。
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  // C5: JWT クレームではなく DB の isAdmin を再確認する (降格したら即座に権限を失う)。
  const session = await requireAdminSession();
  if (!session) return NextResponse.json({ error: "管理者のみ利用できます" }, { status: 403 });

  // 2026-11-27 連続スイープ #10: 生 req.json() を parseJsonBody に寄せる (1MB 上限・413)。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const action = body.action;
  if (action !== "dismiss" && action !== "remove") return NextResponse.json({ error: "指定が不正です" }, { status: 400 });

  const report = await prisma.report.findUnique({ where: { id: params.id } });
  if (!report) return NextResponse.json({ error: "通報が見つかりません" }, { status: 404 });
  if (report.status !== "open") return NextResponse.json({ error: "既に対応済みです" }, { status: 400 });

  if (action === "remove") {
    if (report.targetType === "post") {
      // 2026-11-21: 通報対応の削除もゴミ箱行きにする (完全削除ではなく、
      // 誤って消した場合に投稿者・管理者が復元できるように)。
      // deleteMany は拡張の対象外のため、updateMany で deletedAt を付ける。
      await prisma.post.updateMany({ where: { id: report.targetId }, data: { deletedAt: new Date() } });
      await prisma.notification.deleteMany({ where: { entityId: report.targetId } });
      await prisma.postReplyNotifState.deleteMany({ where: { postId: report.targetId } });
    } else if (report.targetType === "channel_message") {
      // 2026-12-06 連続スイープ 0741 #5: 削除前にメッセージを取得し、
      // メンション通知も掃除する (通常削除と同じ removeChannelMessageMentions)。
      // 取得しないと本文から宛先が求められず、削除された本文のプレビューと
      // 未読カウント (MentionReadState) が残ってしまう。
      const targetMsg = await prisma.channelMessage.findUnique({
        where: { id: report.targetId },
        select: {
          id: true,
          content: true,
          channelId: true,
          userId: true,
          channel: { select: { serverId: true } },
        },
      });
      await prisma.channelMessage.deleteMany({ where: { id: report.targetId } });
      if (targetMsg) {
        await removeChannelMessageMentions({
          channelId: targetMsg.channelId,
          serverId: targetMsg.channel.serverId,
          actorId: targetMsg.userId,
          content: targetMsg.content,
          messageId: targetMsg.id,
        }).catch(() => null);
      }
    } else {
      return NextResponse.json({ error: "ユーザーの通報は削除で対応できません（ブロック等で対応してください）" }, { status: 400 });
    }
  }

  const updated = await prisma.report.update({
    where: { id: params.id },
    data: { status: action === "remove" ? "removed" : "dismissed", resolvedById: session.user.id, resolvedAt: new Date() },
    select: { id: true, status: true },
  });
  // 2026-11-26 日次 #7: 解決を通報者へ通知する (フォロー申請承認と同じ方式。
  // 通知行＋プッシュ)。通報者が対応者をミュート／ブロックしている場合は送らない。
  // 通知の作成に失敗しても解決自体は成功しているため、ここでは握りつぶして
  // 500 にしない (ログだけ残す)。
  try {
    const outcome = action === "remove" ? "対象を削除しました" : "問題なしとして閉じました";
    const preview = `あなたの通報に対応しました（${outcome}）`;
    const excluded = await getNotifyExcludedRecipientIds(session.user.id, [report.reporterId]);
    if (!excluded.has(report.reporterId) && (await shouldNotify(report.reporterId, "report_resolved"))) {
      await prisma.notification.create({
        data: {
          type: "report_resolved",
          recipientId: report.reporterId,
          actorId: session.user.id,
          entityId: report.id,
          preview,
        },
      });
      await pushNotification({
        recipientId: report.reporterId,
        type: "report_resolved",
        actorId: session.user.id,
        entityId: report.id,
        preview,
      });
    }
  } catch (e) {
    console.error("[reports/resolve] failed to notify reporter", e);
  }
  return NextResponse.json({ ok: true, ...updated });
}
