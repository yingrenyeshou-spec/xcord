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

export async function PATCH(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-11 連続スイープ 0141 #6: フォロー申請の承認・却下は 30回/分まで (申請送信側と同じ)
  if (isRateLimited(`follow-request-resolve:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }

  const body = await req.json().catch(() => ({}));
  const action = String(body.action || "");
  if (action !== "approve" && action !== "reject") {
    return NextResponse.json({ error: "action は approve / reject を指定してください" }, { status: 400 });
  }

  const request = await prisma.followRequest.findUnique({ where: { id: params.id } });
  if (!request || request.targetId !== session.user.id || request.status !== "pending") {
    return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  }

  if (action === "reject") {
    await prisma.followRequest.update({
      where: { id: params.id },
      data: { status: "rejected", resolvedAt: new Date() },
    });
    // 却下した申請の通知は残さない (取り消し時と同じく削除する)。
    await prisma.notification.deleteMany({
      where: { type: "follow_request", recipientId: session.user.id, actorId: request.requesterId },
    });
    return NextResponse.json({ ok: true, action: "rejected" });
  }

  // 承認: Follow を作ってから申請を approved にする。既にフォロー済み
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
  await prisma.followRequest.update({
    where: { id: params.id },
    data: { status: "approved", resolvedAt: new Date() },
  });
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
