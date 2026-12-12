import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { decrementMentionBadgesForActor } from "@/lib/mentionBadgeCleanup";

export async function POST(req: Request, context: { params: Promise<{ username: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-11-29 連続スイープ 1541 #23: 対象の解決（404・自己チェック）をレート制限より先に行う。
  // 従来は存在しないユーザー名への試行でも枠を消費していた。
  // 2026-11-26 日次 #15: 解除専用の意図を受け付ける。action が
  // "unblock" のときは解除だけを行い、既に解除済みなら何も作らない
  // （冪等）。指定がなければ従来どおりトグル動作（他画面の互換用）。
  let body: any = null;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const action = typeof body?.action === "string" ? body.action : null;
  const target = await prisma.user.findUnique({ where: { username: params.username.toLowerCase() } });
  if (!target) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (target.id === session.user.id) return NextResponse.json({ error: "自分は不可" }, { status: 400 });
  // 2026-11-23 設定班 0741 #19: ブロック／解除の連打にレート制限を付ける
  // (フォローと同じ 20回/10分。トグル式のため解除側も同じ枠で数える)。
  if (isRateLimited(`block:${session.user.id}`, 20, 10 * 60_000)) {
    return NextResponse.json({ error: "ブロックの回数が多すぎます。少し待ってください" }, { status: 429 });
  }

  const existing = await prisma.block.findUnique({
    where: { blockerId_blockedId: { blockerId: session.user.id, blockedId: target.id } },
  });
  if (action === "unblock") {
    if (existing) {
      try {
        await prisma.block.delete({ where: { id: existing.id } });
      } catch (e: any) {
        if (e?.code !== "P2025") throw e;
      }
    }
    return NextResponse.json({ blocked: false });
  }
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
  // 2026-11-29 連続スイープ 2341 #4: ブロック時は両方向の Friendship 行を
  // 両 source とも削除する。従来は削除が無く、手動フレンド (source=manual)
  // の行が残って areFriends が true を返し続けた（auto 行だけが
  // friends.ts のバックストップで自己修復される）。ブロック解除時に
  // 復活させないこと（ここでは削除のみで、解除側には何も追加しない）。
  await prisma.friendship.deleteMany({
    where: {
      OR: [
        { userAId: session.user.id, userBId: target.id },
        { userAId: target.id, userBId: session.user.id },
      ],
    },
  });
  // 2026-12-07 連続スイープ 2341 #8: ブロック時は両方向の親しい友達行も
  // 消す。残すとブロック解除後に再追加なしで close ストーリーの閲覧権限が
  // 黙って復活する（フォロー解除と同じ箇所）。
  await prisma.closeFriend.deleteMany({
    where: {
      OR: [
        { ownerId: session.user.id, targetId: target.id },
        { ownerId: target.id, targetId: session.user.id },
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
  // 2026-12-06 連続スイープ 0741 #1: ブロック時は両方向の pending
  // 手動フレンド申請 (FriendRequest) も消す。残すと、ブロック中に受信者が
  // 承認して Friendship が復活し、ブロックが意図して消したはずのフレンド
  // 関係が成立してしまう（フォロー申請と同じ抜け）。
  await prisma.friendRequest.deleteMany({
    where: {
      status: "pending",
      OR: [
        { senderId: session.user.id, receiverId: target.id },
        { senderId: target.id, receiverId: session.user.id },
      ],
    },
  });
  // 2026-12-12 連続スイープ 1541 #7: ブロック時は両方向の pending
  // DM申請 (DMRequest) も消す。従来は一覧側でブロック中のみ除外して
  // いたため、解除すると古い申請が復活した (フォロー申請・フレンド
  // 申請と同じ抜け)。declined 行はクールダウン判定のため残す。
  // 2026-12-12 連続スイープ 2341 #8: accepted も消す。残すとブロック
  // 解除後にフォロー無しで DM が解錠されたまま復活する。
  await prisma.dMRequest.deleteMany({
    where: {
      status: { in: ["pending", "accepted"] },
      OR: [
        { fromUserId: session.user.id, toUserId: target.id },
        { fromUserId: target.id, toUserId: session.user.id },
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
  // 2026-11-23 設定班 0741 #4 / 2341 #6 (同一原因のため1件として修正):
  // グループ招待・管理人任命／解任の3種も同じく消す。招待者・オーナーが
  // ブロック相手の行が一覧・バッジに残っていた。
  // 2026-12-12 連続スイープ 2341 #26: mention 行を消す前に、未読
  // チャンネルメンション分だけ MentionReadState (赤バッジ) を減算する。
  await decrementMentionBadgesForActor(session.user.id, target.id);
  await prisma.notification.deleteMany({
    where: {
      recipientId: session.user.id,
      actorId: target.id,
      type: { in: ["like", "reaction", "repost", "mention", "follow", "game_hosted", "group_invite", "group_admin_promoted", "group_admin_demoted", "group_owner_transferred", "group_call_started", "group_call_ended", "friend_accepted"]},
    },
  });
  // 2026-12-11 連続スイープ 0741 #2: ブロックしても返信グループ
  // (PostReplyNotifState) が残り、ブロック相手の名前と「返信N件」が
  // 通知一覧・バッジに残る。ブロック相手の自分の投稿への返信分だけ
  // 各グループの count を減らす（グループの count を超えないよう
  // 切り詰める）。最後の返信者がブロック相手なら、最新の非除外
  // リプライ者（ブロック／ミュート相手を除く）に更新する。0件に
  // なった行は消す。返信が通知グループを作らなかった場合（通知設定
  // OFF 等）もあり得るため、減算はライブの返信数からの近似とする。
  const myReplyGroups = await prisma.postReplyNotifState.findMany({
    where: { userId: session.user.id },
    select: { postId: true, count: true, lastActorId: true },
  });
  if (myReplyGroups.length > 0) {
    const groupPostIds = myReplyGroups.map((g) => g.postId);
    const blockedReplyCounts = await prisma.post
      .groupBy({
        by: ["parentId"],
        where: { parentId: { in: groupPostIds }, authorId: target.id, deletedAt: null },
        _count: { _all: true },
      })
      .catch(() => [] as { parentId: string | null; _count: { _all: number } }[]);
    const blockedByPost = new Map<string, number>();
    for (const r of blockedReplyCounts) {
      if (r.parentId) blockedByPost.set(r.parentId, r._count._all);
    }
    const groupsToFix = myReplyGroups.filter((g) => (blockedByPost.get(g.postId) ?? 0) > 0);
    if (groupsToFix.length > 0) {
      const [blockedByMe, blockedMe, mutedByMe] = await Promise.all([
        prisma.block.findMany({ where: { blockerId: session.user.id }, select: { blockedId: true } }),
        prisma.block.findMany({ where: { blockedId: session.user.id }, select: { blockerId: true } }),
        prisma.mute.findMany({ where: { muterId: session.user.id }, select: { mutedId: true } }),
      ]);
      const excludedAuthorIds = new Set([
        ...blockedByMe.map((b) => b.blockedId),
        ...blockedMe.map((b) => b.blockerId),
        ...mutedByMe.map((m) => m.mutedId),
      ]);
      for (const g of groupsToFix) {
        const dec = Math.min(blockedByPost.get(g.postId) ?? 0, g.count);
        const newCount = g.count - dec;
        if (newCount <= 0) {
          await prisma.postReplyNotifState.deleteMany({ where: { userId: session.user.id, postId: g.postId } });
          continue;
        }
        let lastActorPatch: { lastActorId?: string | null; lastActorName?: string | null } = {};
        if (g.lastActorId === target.id) {
          const latest = await prisma.post.findFirst({
            where: { parentId: g.postId, deletedAt: null, authorId: { notIn: Array.from(excludedAuthorIds) } },
            orderBy: { createdAt: "desc" },
            select: { authorId: true, author: { select: { displayName: true } } },
          });
          lastActorPatch = latest
            ? { lastActorId: latest.authorId, lastActorName: latest.author.displayName }
            : { lastActorId: null, lastActorName: null };
        }
        await prisma.postReplyNotifState.updateMany({
          where: { userId: session.user.id, postId: g.postId },
          data: { count: newCount, ...lastActorPatch },
        });
      }
    }
  }
  return NextResponse.json({ blocked: true });
}
