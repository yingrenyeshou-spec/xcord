import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdminSession } from "@/lib/requireAdmin";
import { pushNotification } from "@/lib/realtimeNotify";
import { removeChannelMessageMentions } from "@/lib/channelMentions";
import { decrementPostReplyNotifOnReplyDelete } from "@/lib/postReplyNotif";
import { shouldNotify, getNotifyExcludedRecipientIds } from "@/lib/notifyPrefs";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import { logAudit } from "@/lib/auditLog";
import { isRateLimited } from "@/lib/rateLimit";

// POST /api/admin/reports/[id]/resolve  body: { action: "dismiss" | "remove" }
// "dismiss" = 問題なしとして閉じる。"remove" = 通報対象の投稿/メッセージを削除する。
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  // C5: JWT クレームではなく DB の isAdmin を再確認する (降格したら即座に権限を失う)。
  const session = await requireAdminSession();
  if (!session) return NextResponse.json({ error: "管理者のみ利用できます" }, { status: 403 });
  // 2026-12-11 連続スイープ 0141 #5: 通報の解決は 10回/分まで (管理者セッション奪取時の連打を防ぐ)
  if (isRateLimited(`admin-report-resolve:${session.user.id}`, 10, 60_000)) {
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
  if (action !== "dismiss" && action !== "remove") return NextResponse.json({ error: "指定が不正です" }, { status: 400 });

  const report = await prisma.report.findUnique({ where: { id: params.id } });
  if (!report) return NextResponse.json({ error: "通報が見つかりません" }, { status: 404 });
  if (report.status !== "open") return NextResponse.json({ error: "既に対応済みです" }, { status: 400 });
  // 削除で対応できない種別は claim 前に弾く (claim 後に 400 を返すと
  // 通報だけ閉じてしまうため)。
  if (
    action === "remove" &&
    report.targetType !== "post" &&
    report.targetType !== "channel_message" &&
    report.targetType !== "fighter_replay"
  ) {
    return NextResponse.json({ error: "ユーザーの通報は削除で対応できません（ブロック等で対応してください）" }, { status: 400 });
  }
  // 2026-12-17 日次 #9: open 確認と状態更新を原子的 claim にする。
  // claim に勝ったリクエストだけが削除・通知・監査を実行し、競合した側は
  // 400 で終わる (削除済みなのに dismissed 上書き・矛盾通知の二重送信防止)。
  const claimedStatus = action === "remove" ? "removed" : "dismissed";
  const claimed = await prisma.report.updateMany({
    where: { id: params.id, status: "open" },
    data: { status: claimedStatus, resolvedById: session.user.id, resolvedAt: new Date() },
  });
  if (claimed.count === 0) return NextResponse.json({ error: "既に対応済みです" }, { status: 400 });

  // 2026-12-10 日次 #8: 削除された投稿／メッセージの作者。通報者への通知とは
  // 別に、作者にも削除と復元の可否を知らせる。
  let targetAuthorId: string | null = null;
  try {
    if (action === "remove") {
      if (report.targetType === "post") {
        // 2026-11-21: 通報対応の削除もゴミ箱行きにする (完全削除ではなく、
        // 誤って消した場合に投稿者・管理者が復元できるように)。
        // deleteMany は拡張の対象外のため、updateMany で deletedAt を付ける。
        const targetPost = await prisma.post.findUnique({ where: { id: report.targetId }, select: { authorId: true, parentId: true, createdAt: true } });
        if (targetPost) targetAuthorId = targetPost.authorId;
        await prisma.post.updateMany({ where: { id: report.targetId }, data: { deletedAt: new Date() } });
        // 2026-12-10 日次 #3 (C班): 通報解決のソフト削除でも pinnedPostIds から外す。
        // 投稿一覧のピン留め上限 5 件に、削除済み投稿が数え続けるのを防ぐ。
        if (targetPost) {
          await prisma.$executeRaw`UPDATE "User" SET "pinnedPostIds" = array_remove("pinnedPostIds", ${report.targetId}) WHERE id = ${targetPost.authorId}`.catch(() => {});
        }
        await prisma.notification.deleteMany({ where: { entityId: report.targetId } });
        await prisma.postReplyNotifState.deleteMany({ where: { postId: report.targetId } });
        // 2026-12-11 連続スイープ 0741 #5: 通報で消した投稿が返信なら、親投稿の
        // 返信グループの件数も 1 減らす（通常 DELETE と同じ）。従来は減らず、
        // 親投稿の「返信N件」とバッジが永久に膨らんだ。0件になった行は消す。
        if (targetPost?.parentId) {
          const parent = await prisma.post.findUnique({ where: { id: targetPost.parentId }, select: { authorId: true } });
          if (parent) {
            // 2026-12-12 連続スイープ 2341 #27: 既読リセット前の返信を
            // 消しても別の未読分を減算しない (通常 DELETE と同じ
            // 共有ヘルパー。lastActor の取り直しも含む)。
            await decrementPostReplyNotifOnReplyDelete({
              parentPostId: targetPost.parentId,
              parentAuthorId: parent.authorId,
              deletedReplyId: report.targetId,
              deletedReplyAuthorId: targetPost.authorId,
              deletedReplyCreatedAt: targetPost.createdAt,
            });
          }
        }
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
            createdAt: true,
            channel: { select: { serverId: true, name: true, threadOfId: true, rootMessageId: true } },
          },
        });
        await prisma.channelMessage.deleteMany({ where: { id: report.targetId } });
        if (targetMsg) {
          targetAuthorId = targetMsg.userId;
          await removeChannelMessageMentions({
            channelId: targetMsg.channelId,
            serverId: targetMsg.channel.serverId,
            actorId: targetMsg.userId,
            // 2026-12-13 連続スイープ 2341 #18: フォーラム初投稿は
            // タイトル中のメンションでも通知が作られるため、通常削除と
            // 同じくタイトルを前置して宛先解決する。
            content:
              targetMsg.channel.threadOfId && targetMsg.channel.rootMessageId === targetMsg.id
                ? `${targetMsg.channel.name}\n${targetMsg.content}`
                : targetMsg.content,
            messageId: targetMsg.id,
            messageCreatedAt: targetMsg.createdAt,
          }).catch(() => null);
        }
      } else if (report.targetType === "fighter_replay") {
        // O-NEW102: 共有リプレイの通報。removed 時はリプレイ行と Yeah! 行を消す。
        const targetReplay = await prisma.fighterReplay.findUnique({
          where: { id: report.targetId },
          select: { userId: true },
        });
        if (targetReplay) targetAuthorId = targetReplay.userId;
        await prisma.fighterReplayYeah.deleteMany({ where: { replayId: report.targetId } });
        await prisma.fighterReplay.deleteMany({ where: { id: report.targetId } });
      } else {
        // claim 前チェック済みのため到達しない。万一の場合は throw して claim を戻す。
        throw new Error("REPORT_REMOVE_UNSUPPORTED_TARGET");
      }
    }
  } catch (e) {
    // 削除に失敗したら claim を戻し、通報を open のまま再対応可能にする。
    await prisma.report.updateMany({
      where: { id: params.id, status: claimedStatus, resolvedById: session.user.id },
      data: { status: "open", resolvedById: null, resolvedAt: null },
    }).catch(() => {});
    console.error("[reports/resolve] failed to remove target", e);
    return NextResponse.json({ error: "対応に失敗しました。もう一度お試しください" }, { status: 500 });
  }

  // 状態は上の claim で確定済み。応答用にその値をそのまま使う。
  const updated = { id: params.id, status: claimedStatus };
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
  // 2026-12-10 日次 #8: 作者にも通報結果を知らせる。投稿はゴミ箱行きのため
  // 復元できる旨を、チャンネルメッセージは完全削除のため復元できない旨を
  // それぞれ案内する。自己通報 (作者＝通報者) の場合は通報者通知と重なるため送らない。
  if (action === "remove" && targetAuthorId && targetAuthorId !== report.reporterId) {
    try {
      const preview =
        report.targetType === "post"
          ? "あなたの投稿が通報への対応で削除されました。ゴミ箱から復元できます。"
          : report.targetType === "fighter_replay"
            ? "あなたの共有リプレイが通報への対応で削除されました。復元できません。"
            : "あなたのメッセージが通報への対応で削除されました。チャンネルメッセージは復元できません。";
      const excluded = await getNotifyExcludedRecipientIds(session.user.id, [targetAuthorId]);
      if (!excluded.has(targetAuthorId) && (await shouldNotify(targetAuthorId, "report_removed"))) {
        await prisma.notification.create({
          data: {
            type: "report_removed",
            recipientId: targetAuthorId,
            actorId: session.user.id,
            entityId: report.id,
            preview,
          },
        });
        await pushNotification({
          recipientId: targetAuthorId,
          type: "report_removed",
          actorId: session.user.id,
          entityId: report.id,
          preview,
        });
      }
    } catch (e) {
      console.error("[reports/resolve] failed to notify author", e);
    }
  }
  // 2026-12-10 日次 #1: サイト管理者の操作を監査ログに残す (serverId は NULL)。
  await logAudit({
    actorId: session.user.id,
    action: action === "remove" ? "admin.report.remove" : "admin.report.dismiss",
    targetType: report.targetType,
    targetId: report.targetId,
    details: { reportId: report.id },
  });
  return NextResponse.json({ ok: true, ...updated });
}
