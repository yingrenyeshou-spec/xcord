import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";

// O-NEW132 第2段階: GET /api/fighter/past-opponents
// 自分の過去の対戦相手を lastPlayedAt 降順で直近100件返す。
// opponent の username / displayName / avatarUrl を join し、
// ブロック関係とフレンド状態をフラグで返す (行自体は本家通り残す。
// 通報はブロック済みでも可能、申請ボタンは UI 側で隠す)。
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  if (isRateLimited(`fighter-past-opponents:${me}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  const rows = await prisma.fighterPastOpponent.findMany({
    where: { userId: me },
    orderBy: [{ lastPlayedAt: "desc" }, { id: "desc" }],
    take: 100,
    select: {
      opponentId: true,
      charId: true,
      wins: true,
      losses: true,
      draws: true,
      lastPlayedAt: true,
      opponent: { select: { username: true, displayName: true, avatarUrl: true } },
    },
  });
  const opponentIds = rows.map((r) => r.opponentId);
  const [blocks, friendships, pending] = opponentIds.length === 0
    ? [[], [], []]
    : await Promise.all([
        prisma.block.findMany({
          where: {
            OR: [
              { blockerId: me, blockedId: { in: opponentIds } },
              { blockerId: { in: opponentIds }, blockedId: me },
            ],
          },
          select: { blockerId: true, blockedId: true },
        }),
        prisma.friendship.findMany({
          where: {
            OR: [
              { userAId: me, userBId: { in: opponentIds } },
              { userAId: { in: opponentIds }, userBId: me },
            ],
          },
          select: { userAId: true, userBId: true },
        }),
        prisma.friendRequest.findMany({
          where: {
            status: "pending",
            OR: [
              { senderId: me, receiverId: { in: opponentIds } },
              { senderId: { in: opponentIds }, receiverId: me },
            ],
          },
          select: { senderId: true, receiverId: true },
        }),
      ]);
  const blockedByMe = new Set(blocks.filter((b) => b.blockerId === me).map((b) => b.blockedId));
  const blockingMe = new Set(blocks.filter((b) => b.blockedId === me).map((b) => b.blockerId));
  const friendIds = new Set(friendships.map((f) => (f.userAId === me ? f.userBId : f.userAId)));
  const sentIds = new Set(pending.filter((r) => r.senderId === me).map((r) => r.receiverId));
  const receivedIds = new Set(pending.filter((r) => r.receiverId === me).map((r) => r.senderId));
  return NextResponse.json({
    opponents: rows.map((r) => ({
      userId: r.opponentId,
      username: r.opponent.username,
      name: r.opponent.displayName,
      avatarUrl: r.opponent.avatarUrl,
      charId: r.charId,
      wins: r.wins,
      losses: r.losses,
      draws: r.draws,
      lastPlayedAt: r.lastPlayedAt.getTime(),
      blockedByMe: blockedByMe.has(r.opponentId),
      blockingMe: blockingMe.has(r.opponentId),
      friendState: friendIds.has(r.opponentId)
        ? "friend"
        : sentIds.has(r.opponentId)
          ? "request-sent"
          : receivedIds.has(r.opponentId)
            ? "request-received"
            : "none",
    })),
  });
}
