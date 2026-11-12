import { prisma } from "./prisma";

// DM のメッセージ申請（フォロー外からの DM は承認制）。
// 受信者が送信者をフォローしている、または申請が承認済みなら申請は不要。
export async function dmRequestNeeded(fromUserId: string, toUserId: string): Promise<boolean> {
  const [follows, req] = await Promise.all([
    prisma.follow.findUnique({ where: { followerId_followingId: { followerId: toUserId, followingId: fromUserId } } }),
    prisma.dMRequest.findUnique({ where: { fromUserId_toUserId: { fromUserId, toUserId } } }),
  ]);
  return !follows && req?.status !== "accepted";
}

// DM 送信時に呼ぶ。申請が必要なら pending の申請を作る（却下済みなら再申請になる）。
export async function ensureDMRequest(fromUserId: string, toUserId: string) {
  if (!(await dmRequestNeeded(fromUserId, toUserId))) return null;
  return prisma.dMRequest.upsert({
    where: { fromUserId_toUserId: { fromUserId, toUserId } },
    create: { fromUserId, toUserId, status: "pending" },
    update: { status: "pending" },
  });
}

// 自分宛ての pending 申請を送ってきたユーザー ID 一覧（DM 一覧・未読バッジから隠すため）。
export async function pendingRequestSenderIds(toUserId: string): Promise<string[]> {
  const reqs = await prisma.dMRequest.findMany({ where: { toUserId, status: "pending" }, select: { fromUserId: true } });
  return reqs.map((r) => r.fromUserId);
}
