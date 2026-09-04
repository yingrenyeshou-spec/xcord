import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { shouldNotify } from "@/lib/notifyPrefs";
import { pushNotification } from "@/lib/realtimeNotify";
import { ensureMutualFollowFriendship } from "@/lib/friends";

export async function POST(_: Request, context: { params: Promise<{ username: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const target = await prisma.user.findUnique({ where: { username: params.username.toLowerCase() } });
  if (!target) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (target.id === session.user.id) return NextResponse.json({ error: "自分は不可" }, { status: 400 });

  const block = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: session.user.id, blockedId: target.id },
        { blockerId: target.id, blockedId: session.user.id },
      ],
    },
  });
  if (block) return NextResponse.json({ error: "ブロック関係のためフォローできません" }, { status: 403 });

  const existing = await prisma.follow.findUnique({
    where: { followerId_followingId: { followerId: session.user.id, followingId: target.id } },
  });
  if (existing) {
    await prisma.follow.delete({ where: { id: existing.id } });
    // フォロー解除時: 既にフレンド成立していた場合は、相互フォローが継続しているなら自動フレンドを残す
    // (相互フォロー継続中はフレンド解除制限が UI 側でかかるため普通は残る)
    return NextResponse.json({ following: false });
  }
  await prisma.follow.create({
    data: { followerId: session.user.id, followingId: target.id },
  });
  // 相互フォロー成立で自動的に Friendship を作成(プロフィールで「フレンド」と表示される)
  const autoFriend = await ensureMutualFollowFriendship(session.user.id, target.id);
  if (await shouldNotify(target.id, "follow")) {
    await prisma.notification.create({
      data: { type: "follow", recipientId: target.id, actorId: session.user.id },
    });
    await pushNotification({ recipientId: target.id, type: "follow", actorId: session.user.id });
  }
  return NextResponse.json({ following: true, autoFriendCreated: !!autoFriend });
}
