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

export async function GET(req: Request) {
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

  // 2026-12-13 連続スイープ 0741 #11: 3リストともカーソルページングに
  // する (従来は各 take:200 で打ち切り、201件目以降に辿れなかった)。
  // カーソルは createdAt + id の複合で、応答の nextCursor/nextCursorId
  // (申請は incomingNextCursor 等) をそのまま次回に渡す。
  const { searchParams } = new URL(req.url);
  const parseCursor = (dateParam: string, idParam: string) => {
    const raw = searchParams.get(dateParam);
    if (!raw) return { where: {}, invalid: false };
    if (Number.isNaN(Date.parse(raw))) return { where: {}, invalid: true };
    const date = new Date(raw);
    const id = searchParams.get(idParam) || "";
    return {
      invalid: false,
      where: {
        OR: id
          ? [{ createdAt: { lt: date } }, { createdAt: date, id: { lt: id } }]
          : [{ createdAt: { lt: date } }],
      },
    };
  };
  const friendsCursor = parseCursor("cursor", "cursorId");
  const incomingCursor = parseCursor("incomingCursor", "incomingCursorId");
  const outgoingCursor = parseCursor("outgoingCursor", "outgoingCursorId");
  if (friendsCursor.invalid || incomingCursor.invalid || outgoingCursor.invalid) {
    return NextResponse.json({ error: "カーソルが不正です" }, { status: 400 });
  }
  const isFirstPage =
    !searchParams.get("cursor") && !searchParams.get("incomingCursor") && !searchParams.get("outgoingCursor");
  // 同期は初回ページだけ (追加ページのたびに相互フォロー全体を見直さない)。
  if (isFirstPage) await syncMutualFollowFriendships(me);

  // 2026-12-13 連続スイープ 1541 #51: 送信中申請にも受信側と同じ
  // ブロック/ミュート/成立済み除外を付ける (従来は送信側だけ残った)。
  // 除外集合の取得も、保留中申請の相手 ID に絞って全件取得をやめる
  // (従来はブロック・ミュート・フレンド全件を毎回読んでいた)。
  const [pendingIncoming, pendingOutgoing] = await Promise.all([
    prisma.friendRequest.findMany({
      where: { receiverId: me, status: "pending" },
      select: { senderId: true },
    }),
    prisma.friendRequest.findMany({
      where: { senderId: me, status: "pending" },
      select: { receiverId: true },
    }),
  ]);
  const counterpartIds = [
    ...new Set([
      ...pendingIncoming.map((r) => r.senderId),
      ...pendingOutgoing.map((r) => r.receiverId),
    ]),
  ];
  let blockedIds: string[] = [];
  let mutedIds: string[] = [];
  let friendIds = new Set<string>();
  if (counterpartIds.length > 0) {
    const [blocks, mutes, friendshipPairs] = await Promise.all([
      prisma.block.findMany({
        where: {
          OR: [
            { blockerId: me, blockedId: { in: counterpartIds } },
            { blockedId: me, blockerId: { in: counterpartIds } },
          ],
        },
        select: { blockerId: true, blockedId: true },
      }),
      prisma.mute.findMany({
        where: { muterId: me, mutedId: { in: counterpartIds } },
        select: { mutedId: true },
      }),
      prisma.friendship.findMany({
        where: {
          OR: [
            { userAId: me, userBId: { in: counterpartIds } },
            { userBId: me, userAId: { in: counterpartIds } },
          ],
        },
        select: { userAId: true, userBId: true },
      }),
    ]);
    blockedIds = blocks.map((b) => (b.blockerId === me ? b.blockedId : b.blockerId));
    mutedIds = mutes.map((m) => m.mutedId);
    friendIds = new Set(friendshipPairs.map((f) => (f.userAId === me ? f.userBId : f.userAId)));
  }
  const excludedIds = [...blockedIds, ...mutedIds, ...friendIds];

  const PAGE_SIZE = 200;
  const friendshipRows = await prisma.friendship.findMany({
    // カーソル側も OR を持つため AND で合成する (スプレッドだと上書きされる)。
    where: { AND: [{ OR: [{ userAId: me }, { userBId: me }] }, friendsCursor.where] },
    include: { userA: { select: userSelect }, userB: { select: userSelect } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: PAGE_SIZE + 1,
  });
  const friendsHasMore = friendshipRows.length > PAGE_SIZE;
  const friendships = friendshipRows.slice(0, PAGE_SIZE);
  const lastFriendship = friendships[friendships.length - 1];
  const [incomingRows, outgoingRows] = await Promise.all([
    prisma.friendRequest.findMany({
      // フレンド成立済みの相手からの幽霊申請は受信一覧に出さない。
      where: {
        receiverId: me,
        status: "pending",
        senderId: { notIn: excludedIds },
        ...incomingCursor.where,
      },
      include: { sender: { select: userSelect } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: PAGE_SIZE + 1,
    }),
    prisma.friendRequest.findMany({
      where: {
        senderId: me,
        status: "pending",
        receiverId: { notIn: excludedIds },
        ...outgoingCursor.where,
      },
      include: { receiver: { select: userSelect } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: PAGE_SIZE + 1,
    }),
  ]);
  const incomingHasMore = incomingRows.length > PAGE_SIZE;
  const incomingRequests = incomingRows.slice(0, PAGE_SIZE);
  const lastIncoming = incomingRequests[incomingRequests.length - 1];
  const outgoingHasMore = outgoingRows.length > PAGE_SIZE;
  const outgoingRequests = outgoingRows.slice(0, PAGE_SIZE);
  const lastOutgoing = outgoingRequests[outgoingRequests.length - 1];

  const friends = friendships.map((f) => {
    const other = f.userAId === me ? f.userB : f.userA;
    return { ...other, friendshipId: f.id, friendshipSource: f.source, since: f.createdAt };
  });

  return NextResponse.json({
    friends,
    incomingRequests,
    outgoingRequests,
    hasMore: friendsHasMore,
    nextCursor: friendsHasMore && lastFriendship ? lastFriendship.createdAt.toISOString() : null,
    nextCursorId: friendsHasMore && lastFriendship ? lastFriendship.id : null,
    incomingHasMore,
    incomingNextCursor: incomingHasMore && lastIncoming ? lastIncoming.createdAt.toISOString() : null,
    incomingNextCursorId: incomingHasMore && lastIncoming ? lastIncoming.id : null,
    outgoingHasMore,
    outgoingNextCursor: outgoingHasMore && lastOutgoing ? lastOutgoing.createdAt.toISOString() : null,
    outgoingNextCursorId: outgoingHasMore && lastOutgoing ? lastOutgoing.id : null,
  });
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
