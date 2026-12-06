import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { removeFriendshipIfAllowed, syncMutualFollowFriendships } from "@/lib/friends";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { isRateLimited } from "@/lib/rateLimit";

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
  // 2026-12-06 連続スイープ 0741 #11: 他の読み取り系と同じユーザー単位
  // 30回/分のバケットを付ける。GET には syncMutualFollowFriendships の
  // 書き込みが付くため、制限到達時は一覧ごと 429 にする (書き込みだけ
  // 走って一覧が返らない中途半端な状態を作らない)。通常の画面表示は
  // 数回/分に収まるため壊れない。
  if (isRateLimited(`friends:${me}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  await syncMutualFollowFriendships(me);

  // 2026-12-06 連続スイープ 0741 #1: ブロック関係の相手からの受信中申請は
  // 一覧に出さない（ブロック時に pending 申請は消されるが、競合で残った
  // 行が表示され続けるのを防ぐための二重の防壁）。
  const blocks = await prisma.block.findMany({
    where: { OR: [{ blockerId: me }, { blockedId: me }] },
    select: { blockerId: true, blockedId: true },
  });
  const blockedIds = blocks.map((b) => (b.blockerId === me ? b.blockedId : b.blockerId));

  const [friendships, incomingRequests, outgoingRequests] = await Promise.all([
    prisma.friendship.findMany({
      where: { OR: [{ userAId: me }, { userBId: me }] },
      include: { userA: { select: userSelect }, userB: { select: userSelect } },
      orderBy: { createdAt: "desc" },
    }),
    prisma.friendRequest.findMany({
      where: { receiverId: me, status: "pending", senderId: { notIn: blockedIds } },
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
