import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { removeFriendshipIfAllowed, syncMutualFollowFriendships } from "@/lib/friends";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";

const userSelect = {
  id: true,
  username: true,
  displayName: true,
  avatarUrl: true,
  isPrivate: true,
  isVerified: true,
  isAdmin: true,
} as const;

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  await syncMutualFollowFriendships(me);

  const [friendships, incomingRequests, outgoingRequests] = await Promise.all([
    prisma.friendship.findMany({
      where: { OR: [{ userAId: me }, { userBId: me }] },
      include: { userA: { select: userSelect }, userB: { select: userSelect } },
      orderBy: { createdAt: "desc" },
    }),
    prisma.friendRequest.findMany({
      where: { receiverId: me, status: "pending" },
      include: { sender: { select: userSelect } },
      orderBy: { createdAt: "desc" },
    }),
    prisma.friendRequest.findMany({
      where: { senderId: me, status: "pending" },
      include: { receiver: { select: userSelect } },
      orderBy: { createdAt: "desc" },
    }),
  ]);

  const friends = friendships.map((f) => {
    const other = f.userAId === me ? f.userB : f.userA;
    return { ...other, friendshipSource: f.source, since: f.createdAt };
  });

  return NextResponse.json({ friends, incomingRequests, outgoingRequests });
}

export async function DELETE(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  let body: any;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (!body) return NextResponse.json({ error: "リクエストの形式が不正です" }, { status: 400 });
  const { otherId } = body;
  if (!otherId) return NextResponse.json({ error: "otherId が必要です" }, { status: 400 });
  const res = await removeFriendshipIfAllowed(session.user.id, otherId);
  if ("reason" in res) return NextResponse.json({ error: res.reason }, { status: 400 });
  return NextResponse.json({ ok: true });
}
