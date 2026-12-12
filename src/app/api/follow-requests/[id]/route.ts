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

  // 承認: pending 条件付き更新で approved にしてから Follow を作る
  // (1541 #6)。既にフォロー済み
  // (承認済みの別経路など) の場合は重複作成しない。
  // 2026-11-21 B2 (0741 #2): 承認時にブロック関係があれば 403 にする。
  // ブロック中に承認すると、解除後に鍵アカのフォロワーになってしまうため。
  const blockedRelation = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: session.user.id, blockedId: request.requesterId },
        { blockerId: request.requesterId, blockedId: session.user.id },
      ],
    },
    select: { id: true },
  });
  if (blockedRelation) {
    return NextResponse.json({ error: "ブロック関係のため承認できません" }, { status: 403 });
  }
  // 2026-12-12 連続スイープ 1541 #6: Follow を作る前に pending 条件付き
  // 更新で承認を確定させる。従来は Follow 作成後に無条件 update して
  // いたため、間に申請取消 (行削除) が挟まると「500 なのにフォロー
  // 成立」になった。0件なら Follow 作成・通知をせず現在状態を返す。
  // 2026-12-12 連続スイープ 2341 #1: 旧データの同ペア approved 行が
  // 残っていると @@unique 違反 (P2002) で承認できないため先に消す。
  await prisma.followRequest.deleteMany({
    where: { requesterId: request.requesterId, targetId: request.targetId, status: "approved", id: { not: params.id } },
  });
  const approved = await prisma.followRequest.updateMany({
    where: { id: params.id, status: "pending" },
    data: { status: "approved", resolvedAt: new Date() },
  });
  if (approved.count === 0) {
    const current = await prisma.followRequest.findUnique({
      where: { id: params.id },
      select: { status: true },
    });
    return NextResponse.json({ ok: true, action: current?.status ?? "cancelled" });
  }
  const existing = await prisma.follow.findUnique({
    where: {
      followerId_followingId: { followerId: request.requesterId, followingId: request.targetId },
    },
  });
  if (!existing) {
    try {
      await prisma.follow.create({
        data: { followerId: request.requesterId, followingId: request.targetId },
      });
    } catch (e: any) {
      // B1 (2026-11-18 23:41): 2タブで同時承認すると片方の create が
      // P2002 になる。既にフォロー済み＝承認済みとして扱い、500 にしない。
      // フォロー API (src/app/api/users/[username]/follow/route.ts) と同じ方式。
      if (e?.code !== "P2002") throw e;
    }
    await ensureMutualFollowFriendship(request.requesterId, request.targetId);
  }
  // 承認済みの申請通知は残さない (申請者へは下の「フォローが承認された」
  // 通知が別途飛ぶため、申請通知自体は不要)。
  await prisma.notification.deleteMany({
    where: { type: "follow_request", recipientId: session.user.id, actorId: request.requesterId },
  });
  // 申請者へは「フォローが承認された」ことを通知する (type は既存の follow)。
  // 2026-11-22 0741 #6: 申請者が承認者をミュートしている場合は送らない。
  const approveExcluded = await getNotifyExcludedRecipientIds(session.user.id, [request.requesterId]);
  if (!approveExcluded.has(request.requesterId) && (await shouldNotify(request.requesterId, "follow"))) {
    await prisma.notification.create({
      data: { type: "follow", recipientId: request.requesterId, actorId: session.user.id },
    });
    await pushNotification({ recipientId: request.requesterId, type: "follow", actorId: session.user.id });
  }
  return NextResponse.json({ ok: true, action: "approved" });
}
