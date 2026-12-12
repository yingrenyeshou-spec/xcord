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
  // 2026-12-12 連続スイープ 2341 #20: ミュートした相手からの受信申請も
  // 一覧に出さない (ブロックのみ除外されていた)。
  const mutes = await prisma.mute.findMany({
    where: { muterId: me },
    select: { mutedId: true },
  });
  const mutedIds = mutes.map((m) => m.mutedId);

  // 2026-12-07 blitz C1 (2341 #12): 3本とも take: 200 を付ける。従来は
  // 無制限の全件返却で、フレンド・申請が多いユーザーで巨大レスポンスに
  // なった。ブロック／ミュート一覧 (200件) と同じ上限。フレンド画面は
  // 全件描画のため、200件超はこの上限で切られる (カーソルページング＋
  // 「もっと見る」は別途クライアント側の対応が必要なため本ラウンドでは
  // 上限のみ)。
  const friendships = await prisma.friendship.findMany({
    where: { OR: [{ userAId: me }, { userBId: me }] },
    include: { userA: { select: userSelect }, userB: { select: userSelect } },
    orderBy: { createdAt: "desc" },
    take: 200,
  });
  const friendIds = new Set(friendships.map((f) => (f.userAId === me ? f.userBId : f.userAId)));
  const [incomingRequests, outgoingRequests] = await Promise.all([
    prisma.friendRequest.findMany({
      // 2026-12-07 連続スイープ 2341 #6: フレンド成立済みの相手からの
      // 幽霊申請（逆方向 pending の残り）は受信一覧に出さない。
      where: { receiverId: me, status: "pending", senderId: { notIn: [...blockedIds, ...mutedIds, ...friendIds] } },
      include: { sender: { select: userSelect } },
      orderBy: { createdAt: "desc" },
      take: 200,
    }),
    prisma.friendRequest.findMany({
      where: { senderId: me, status: "pending" },
      include: { receiver: { select: userSelect } },
      orderBy: { createdAt: "desc" },
      take: 200,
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
  // 2026-12-12 連続スイープ 2341 #13: otherId の型未検証で数値・
  // オブジェクトを渡すと Prisma が throw して 500 になっていた。
  if (typeof otherId !== "string" || !otherId) {
    return NextResponse.json({ error: "otherId が必要です" }, { status: 400 });
  }
  if (isRateLimited(`friends-remove:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const res = await removeFriendshipIfAllowed(session.user.id, otherId);
  if ("reason" in res) return NextResponse.json({ error: res.reason }, { status: 400 });
  return NextResponse.json({ ok: true });
}
