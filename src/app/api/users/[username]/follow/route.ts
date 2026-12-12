import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { shouldNotify, getNotifyExcludedRecipientIds } from "@/lib/notifyPrefs";
import { pushNotification } from "@/lib/realtimeNotify";
import { ensureMutualFollowFriendship } from "@/lib/friends";
import { isRateLimited } from "@/lib/rateLimit";

export async function POST(_: Request, context: { params: Promise<{ username: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  // 2026-11-29 連続スイープ 1541 #23: 対象の解決（404・自己チェック）をレート制限より先に行う。
  // 従来は存在しないユーザー名への試行でも枠を消費していた。
  const target = await prisma.user.findUnique({ where: { username: params.username.toLowerCase() } });
  if (!target) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (target.id === session.user.id) return NextResponse.json({ error: "自分は不可" }, { status: 400 });

  // フォロー/解除の連打で通知が蓄積しないよう、10分に20回まで。
  if (isRateLimited(`follow:${session.user.id}`, 20, 10 * 60_000)) {
    return NextResponse.json({ error: "フォローの操作が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }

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
    // 並走した解除リクエストが先に消していた場合は現状 (解除済み) を返す。
    try {
      await prisma.follow.delete({ where: { id: existing.id } });
    } catch (e: any) {
      if (e?.code !== "P2025") throw e;
    }
    // フォロー解除時: 既読の follow 通知も消す (リアクション解除時と同様)。
    // 2026-11-22 0741 #17: 未読だけだと既読行がフォロー／解除の繰り返しで
    // 溜まるため、read フィルタを外して全件消す。
    await prisma.notification.deleteMany({
      where: { type: "follow", recipientId: target.id, actorId: session.user.id },
    });
    // 2026-11-24 0541 #1: フォロー解除時、自動成立の Friendship 行も削除する。
    // フォロー行を消した時点で相互フォローは切れているため、残すと
    // canCallBetween / areFriends が Friendship だけで true になり、
    // フォローを外した相手から今まで通り通話をかけられる。
    // 手動のフレンド申請で成立した Friendship (source=manual) は
    // フォローと独立の関係のため残す (removeFriendshipIfAllowed と同じ区分)。
    // 相互フォロー継続中はこの分岐に来ない (フォロー行を消した時点で
    // 相互ではなくなる) ため、再生成される心配もない。
    await prisma.friendship.deleteMany({
      where: {
        OR: [
          { userAId: session.user.id, userBId: target.id },
          { userAId: target.id, userBId: session.user.id },
        ],
        source: "auto-mutual-follow",
      },
    });
    // 2026-11-29 連続スイープ 2341 #18: フォロー解除時、解除者の投稿通知
    // 購読も消す。残すと再フォローで忘れていたベルが黙って復活する
    // （block/route.ts と同じ書き方）。
    await prisma.postNotifySubscription.deleteMany({
      where: { subscriberId: session.user.id, targetId: target.id },
    });
    return NextResponse.json({ following: false });
  }

  // B5: 鍵アカウントは即フォローさせない。申請 (FollowRequest) を作り、
  // 承認されるまで Follow 行は作らない。承認前はフォロワーとして数えず、
  // canViewPrivateAccount / 可視性チェックでもフォロワー扱いしない。
  // 申請済みの状態で再度叩くと申請を取り消す (トグル)。
  if (target.isPrivate) {
    const pending = await prisma.followRequest.findFirst({
      where: { requesterId: session.user.id, targetId: target.id, status: "pending" },
    });
    if (pending) {
      // 並走した取消リクエストが先に消していた場合は現状 (取消済み) を返す。
      try {
        await prisma.followRequest.delete({ where: { id: pending.id } });
      } catch (e: any) {
        if (e?.code !== "P2025") throw e;
      }
      await prisma.notification.deleteMany({
        where: { type: "follow_request", recipientId: target.id, actorId: session.user.id },
      });
      return NextResponse.json({ following: false, requested: false });
    }
    // 2026-12-12 連続スイープ 2341 #20: 却下後 24 時間は再申請できない
    // (フレンド申請・DM申請と同じクールダウン。resolvedAt で判定)。
    const recentRejected = await prisma.followRequest.findFirst({
      where: {
        requesterId: session.user.id,
        targetId: target.id,
        status: "rejected",
        resolvedAt: { gt: new Date(Date.now() - 24 * 60 * 60_000) },
      },
      select: { id: true },
    });
    if (recentRejected) {
      return NextResponse.json(
        { error: "却下されたばかりの相手には24時間経たないと再度申請できません" },
        { status: 429 }
      );
    }
    // 2026-12-12 連続スイープ 2341 #1: 解決済み行 (approved / rejected /
    // accepted 等) を消してから作る。@@unique([requesterId,targetId,
    // status]) のため、残したまま再申請→再承認/再却下すると updateMany
    // が P2002 で 500 になり pending のまま詰まった。
    await prisma.followRequest.deleteMany({
      where: { requesterId: session.user.id, targetId: target.id, status: { not: "pending" } },
    });
    try {
      await prisma.followRequest.create({
        data: { requesterId: session.user.id, targetId: target.id, status: "pending" },
      });
    } catch (e: any) {
      // 並走した申請リクエストが先に作っていた場合は現状 (申請中) を返す。
      if (e?.code === "P2002") return NextResponse.json({ following: false, requested: true });
      throw e;
    }
    // 2026-11-22 0741 #6/#21: 受信者が申請者をミュートしている場合は
    // 申請通知を送らない。フォロー申請は専用の notifyFollowRequests で
    // ゲートする（follow トグルとは分離）。
    const requestExcluded = await getNotifyExcludedRecipientIds(session.user.id, [target.id]);
    if (!requestExcluded.has(target.id) && (await shouldNotify(target.id, "follow_request"))) {
      await prisma.notification.create({
        data: { type: "follow_request", recipientId: target.id, actorId: session.user.id },
      });
      await pushNotification({ recipientId: target.id, type: "follow_request", actorId: session.user.id });
    }
    return NextResponse.json({ following: false, requested: true });
  }

  try {
    await prisma.follow.create({
      data: { followerId: session.user.id, followingId: target.id },
    });
  } catch (e: any) {
    // 並走したフォローリクエストが先に作っていた場合は現状 (フォロー中) を返す。
    if (e?.code === "P2002") {
      // 2026-11-20 07:41 #4: 公開化前に作られた stale な申請行も消す。
      await prisma.followRequest.deleteMany({
        where: { requesterId: session.user.id, targetId: target.id, status: "pending" },
      });
      // 2026-12-06 連続スイープ 0741 #4: 申請行と対の follow_request
      // 通知行も消す (残すと通知一覧に幽霊行が残る)。
      await prisma.notification.deleteMany({
        where: { type: "follow_request", recipientId: target.id, actorId: session.user.id },
      });
      return NextResponse.json({ following: true });
    }
    throw e;
  }
  // 2026-11-20 07:41 #4: 公開化前に作られた stale な申請行が残っていれば消す
  // (オーナーの「フォロー申請」一覧に幽霊申請が残るのを防ぐ)。
  await prisma.followRequest.deleteMany({
    where: { requesterId: session.user.id, targetId: target.id, status: "pending" },
  });
  // 2026-12-06 連続スイープ 0741 #4: 申請行と対の follow_request
  // 通知行も消す (残すと通知一覧に幽霊行が残る)。
  await prisma.notification.deleteMany({
    where: { type: "follow_request", recipientId: target.id, actorId: session.user.id },
  });
  // 相互フォロー成立で自動的に Friendship を作成(プロフィールで「フレンド」と表示される)
  const autoFriend = await ensureMutualFollowFriendship(session.user.id, target.id);
  // 2026-11-22 0741 #6: 受信者がフォロワーをミュートしている場合は
  // フォロー通知を送らない（ブロックは上の行為レベルで既に 403）。
  const followExcluded = await getNotifyExcludedRecipientIds(session.user.id, [target.id]);
  if (!followExcluded.has(target.id) && (await shouldNotify(target.id, "follow"))) {
    await prisma.notification.create({
      data: { type: "follow", recipientId: target.id, actorId: session.user.id },
    });
    await pushNotification({ recipientId: target.id, type: "follow", actorId: session.user.id });
  }
  return NextResponse.json({ following: true, autoFriendCreated: !!autoFriend });
}
