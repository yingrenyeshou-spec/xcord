// B5: フォロー申請の承認・拒否。承認時に初めて Follow 行を作る。
// 申請中の相手はこの時点までフォロワーとして数えない。
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { shouldNotify, getNotifyExcludedRecipientIds } from "@/lib/notifyPrefs";
import { pushNotification } from "@/lib/realtimeNotify";
import { ensureMutualFollowFriendship } from "@/lib/friends";
import { isRateLimited } from "@/lib/rateLimit";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { lockBlockPair, isBlockedPair } from "@/lib/blockPairLock";
import { notifyLiveFollow } from "@/lib/liveFollowNotify";

export async function PATCH(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-11 連続スイープ 0141 #6: フォロー申請の承認・却下は 30回/分まで (申請送信側と同じ)
  if (isRateLimited(`follow-request-resolve:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }

  // 2026-12-12 連続スイープ 2341 #14: 生 req.json() を parseJsonBody
  // (1MB 上限・413 定型) に寄せる。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const action = String(body.action || "");
  if (action !== "approve" && action !== "reject") {
    return NextResponse.json({ error: "action は approve / reject を指定してください" }, { status: 400 });
  }

  const request = await prisma.followRequest.findUnique({ where: { id: params.id } });
  if (!request || request.targetId !== session.user.id || request.status !== "pending") {
    return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  }

  if (action === "reject") {
    // 2026-12-12 連続スイープ 1541 #6: pending 条件付き更新を先に行う
    // (DM申請 src/app/api/dm/requests/route.ts と同型)。確認後に取消
    // (行削除) や承認が並走した場合、無条件 update は P2025 で 500 に
    // なる／確定済み状態を上書きする。0件なら現在状態を返し、通知削除
    // もしない (行が消えていれば取消済みとして "cancelled")。
    // 2026-12-12 連続スイープ 2341 #1: 旧データの同ペア rejected 行が
    // 残っていると @@unique 違反 (P2002) で却下できないため先に消す。
    await prisma.followRequest.deleteMany({
      where: { requesterId: request.requesterId, targetId: request.targetId, status: "rejected", id: { not: params.id } },
    });
    const rejected = await prisma.followRequest.updateMany({
      where: { id: params.id, status: "pending" },
      data: { status: "rejected", resolvedAt: new Date() },
    });
    if (rejected.count === 0) {
      const current = await prisma.followRequest.findUnique({
        where: { id: params.id },
        select: { status: true },
      });
      return NextResponse.json({ ok: true, action: current?.status ?? "cancelled" });
    }
    // 却下した申請の通知は残さない (取り消し時と同じく削除する)。
    await prisma.notification.deleteMany({
      where: { type: "follow_request", recipientId: session.user.id, actorId: request.requesterId },
    });
    return NextResponse.json({ ok: true, action: "rejected" });
  }

  // 承認: 2026-12-13 連続スイープ 1541 #38/#25: 確定 (approved 化)〜
  // Follow 作成〜通知行の付け替えを単一 Tx にし、block-pair ロック内で
  // ブロック関係を再確認する。従来は非原子的で、途中失敗すると
  // 「承認済みなのに未フォロー」で詰まり、ブロック掃除との競合で
  // ブロック中に承認が成立することもあった。
  // 通知可否 (ミュート・設定) は Tx 前に判定し、通知行の作成だけ
  // Tx 内で行う。プッシュとフレンド同期はコミット後。
  const approveExcluded = await getNotifyExcludedRecipientIds(session.user.id, [request.requesterId]);
  const shouldSendApproveNotice =
    !approveExcluded.has(request.requesterId) && (await shouldNotify(request.requesterId, "follow"));
  let outcome: "approved" | "blocked" | string;
  try {
    outcome = await prisma.$transaction(async (tx) => {
      await lockBlockPair(tx, session.user.id, request.requesterId);
      if (await isBlockedPair(tx, session.user.id, request.requesterId)) return "blocked" as const;
      // 旧データの同ペア approved 行が残っていると @@unique 違反に
      // なるため先に消す。
      await tx.followRequest.deleteMany({
        where: { requesterId: request.requesterId, targetId: request.targetId, status: "approved", id: { not: params.id } },
      });
      const approved = await tx.followRequest.updateMany({
        where: { id: params.id, status: "pending" },
        data: { status: "approved", resolvedAt: new Date() },
      });
      if (approved.count === 0) {
        const current = await tx.followRequest.findUnique({
          where: { id: params.id },
          select: { status: true },
        });
        return current?.status ?? "cancelled";
      }
      await tx.follow.createMany({
        data: [{ followerId: request.requesterId, followingId: request.targetId }],
        skipDuplicates: true,
      });
      // 承認済みの申請通知は残さない。
      await tx.notification.deleteMany({
        where: { type: "follow_request", recipientId: session.user.id, actorId: request.requesterId },
      });
      // 申請者へは「フォローが承認された」ことを通知する (type は既存の follow)。
      if (shouldSendApproveNotice) {
        await tx.notification.create({
          data: { type: "follow", recipientId: request.requesterId, actorId: session.user.id },
        });
      }
      return "approved" as const;
    });
  } catch (e: any) {
    if (e?.code !== "P2002") throw e;
    // 並走経路で先に確定していた場合は現在状態を返す。
    const current = await prisma.followRequest.findUnique({
      where: { id: params.id },
      select: { status: true },
    });
    return NextResponse.json({ ok: true, action: current?.status ?? "cancelled" });
  }
  if (outcome === "blocked") {
    return NextResponse.json({ error: "ブロック関係のため承認できません" }, { status: 403 });
  }
  if (outcome !== "approved") {
    return NextResponse.json({ ok: true, action: outcome });
  }
  // 相互フォローならフレンド同期 (全体 prisma を使うためコミット後)。
  await ensureMutualFollowFriendship(request.requesterId, request.targetId);
  if (shouldSendApproveNotice) {
    await pushNotification({ recipientId: request.requesterId, type: "follow", actorId: session.user.id });
  }
  // 承認でフォローが成立したので、承認した側が配信中なら知らせる。
  await notifyLiveFollow({ followerId: request.requesterId, followingId: request.targetId });
  return NextResponse.json({ ok: true, action: "approved" });
}
