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
// 逆方向の申請が既に承認済みの場合は、その会話は両者で成立しているため、
// 逆方向を pending では作らず accepted として記録する。
// これがないと、承認した側 (B) の返信が相手 (A) に「承認前の申請」扱いされ、
// A は返信を読む前に B からの申請を承認しなければならなくなる
// （GET の pending 判定で 403 になり、ライブ配信も dmRequestNeeded で止まる）。
// なお「逆申請を作らない」だけでは直らない：GET は pending 行の有無で判定するため
// 403 は消えるが、pushDmMessage 側の dmRequestNeeded は逆方向 accepted を見ない
// ためライブ配信が止まったままになる。accepted 行を作ることで両方が通る。
export async function ensureDMRequest(fromUserId: string, toUserId: string) {
  if (!(await dmRequestNeeded(fromUserId, toUserId))) return null;
  const reverse = await prisma.dMRequest.findUnique({
    where: { fromUserId_toUserId: { fromUserId: toUserId, toUserId: fromUserId } },
    select: { status: true },
  });
  if (reverse?.status === "accepted") {
    return prisma.dMRequest.upsert({
      where: { fromUserId_toUserId: { fromUserId, toUserId } },
      create: { fromUserId, toUserId, status: "accepted" },
      update: { status: "accepted" },
    });
  }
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
