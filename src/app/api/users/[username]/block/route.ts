import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export async function POST(_: Request, context: { params: Promise<{ username: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const target = await prisma.user.findUnique({ where: { username: params.username.toLowerCase() } });
  if (!target) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (target.id === session.user.id) return NextResponse.json({ error: "自分は不可" }, { status: 400 });

  const existing = await prisma.block.findUnique({
    where: { blockerId_blockedId: { blockerId: session.user.id, blockedId: target.id } },
  });
  if (existing) {
    // 並走した解除リクエストが先に消していた場合は現状 (解除済み) を返す。
    try {
      await prisma.block.delete({ where: { id: existing.id } });
    } catch (e: any) {
      if (e?.code !== "P2025") throw e;
    }
    return NextResponse.json({ blocked: false });
  }
  try {
    await prisma.block.create({ data: { blockerId: session.user.id, blockedId: target.id } });
  } catch (e: any) {
    // 並走したブロックリクエストが先に作っていた場合は現状 (ブロック中) を返す。
    if (e?.code === "P2002") return NextResponse.json({ blocked: true });
    throw e;
  }
  // ブロックすると相互フォローも解除
  await prisma.follow.deleteMany({
    where: {
      OR: [
        { followerId: session.user.id, followingId: target.id },
        { followerId: target.id, followingId: session.user.id },
      ],
    },
  });
  // 2026-11-20 07:41 #2: ブロック時は投稿通知の購読も両方向とも消す。
  // 残すと、ブロック後に購読経由で投稿の本文プレビューが届き続ける
  // (配信側のフィルタが二重の防壁になる)。
  await prisma.postNotifySubscription.deleteMany({
    where: {
      OR: [
        { subscriberId: session.user.id, targetId: target.id },
        { subscriberId: target.id, targetId: session.user.id },
      ],
    },
  });
  // 2026-11-21 B2 (0741 #2): 両方向の pending フォロー申請も消す。
  // 残すと、ブロック中に承認されて解除後に鍵アカのフォロワーになれる。
  await prisma.followRequest.deleteMany({
    where: {
      status: "pending",
      OR: [
        { requesterId: session.user.id, targetId: target.id },
        { requesterId: target.id, targetId: session.user.id },
      ],
    },
  });
  await prisma.notification.deleteMany({
    where: {
      type: "follow_request",
      OR: [
        { recipientId: session.user.id, actorId: target.id },
        { recipientId: target.id, actorId: session.user.id },
      ],
    },
  });
  // 2026-11-22 0741 #11: 配信後に管理者をブロックしても全体通知が残る
  // のを防ぐ。相手を actor とする未読の announcement 行を消す。
  await prisma.notification.deleteMany({
    where: { type: "announcement", recipientId: session.user.id, actorId: target.id, read: false },
  });
  // 2026-11-22 0741 #12: ブロック後も配信済みの未読の投稿通知（購読経由）
  // が残るのを防ぐ。両方向とも消す。
  await prisma.notification.deleteMany({
    where: {
      type: "post",
      read: false,
      OR: [
        { recipientId: session.user.id, actorId: target.id },
        { recipientId: target.id, actorId: session.user.id },
      ],
    },
  });
  // 2026-11-22 1541 #6: ブロックした相手からのいいね・リアクション・
  // リポスト・メンション・フォロー・ゲーム開催通知も消す。従来は
  // follow_request / announcement / post だけ掃除され、残りが一覧と
  // バッジに残り続けた (announcement・post と同じ方式)。
  await prisma.notification.deleteMany({
    where: {
      recipientId: session.user.id,
      actorId: target.id,
      type: { in: ["like", "reaction", "repost", "mention", "follow", "game_hosted"] },
    },
  });
  return NextResponse.json({ blocked: true });
}
