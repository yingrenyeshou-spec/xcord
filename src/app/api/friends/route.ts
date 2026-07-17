import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { areFriends, ensureMutualFollowFriendship, removeFriendshipIfAllowed, pairIds } from "@/lib/friends";

// GET: フレンド一覧と受信した保留中のフレンド申請を返す
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;

  const [friendships, incomingRequests, outgoingRequests] = await Promise.all([
    // Friendship は (userAId, userBId) で正規化されているため、自分に絡む行を両方拾う
    prisma.friendship.findMany({
      where: { OR: [{ userAId: me }, { userBId: me }] },
      include: {
        userA: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
        userB: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
      },
      orderBy: { createdAt: "desc" },
    }),
    prisma.friendRequest.findMany({
      where: { receiverId: me, status: "pending" },
      include: { sender: { select: { id: true, username: true, displayName: true, avatarUrl: true } } },
      orderBy: { createdAt: "desc" },
    }),
    prisma.friendRequest.findMany({
      where: { senderId: me, status: "pending" },
      include: { receiver: { select: { id: true, username: true, displayName: true, avatarUrl: true } } },
      orderBy: { createdAt: "desc" },
    }),
  ]);

  const friends = friendships.map((f) => {
    const other = f.userAId === me ? f.userB : f.userA;
    return { ...other, friendshipSource: f.source, since: f.createdAt };
  });

  return NextResponse.json({ friends, incomingRequests, outgoingRequests });
}

// DELETE: フレンド解除(相互フォロー中は解除不可 → removeFriendshipIfAllowed 内で拒否)
export async function DELETE(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const { otherId } = await req.json();
  if (!otherId) return NextResponse.json({ error: "otherId が必要です" }, { status: 400 });
  const res = await removeFriendshipIfAllowed(session.user.id, otherId);
  if ("reason" in res) return NextResponse.json({ error: res.reason }, { status: 400 });
  return NextResponse.json({ ok: true });
}
