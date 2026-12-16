import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { shouldNotify, getNotifyExcludedRecipientIds } from "@/lib/notifyPrefs";
import { pushNotification } from "@/lib/realtimeNotify";
import { ensureMutualFollowFriendship } from "@/lib/friends";
import { isRateLimited } from "@/lib/rateLimit";
import { hasActiveTimeout } from "@/lib/timeout";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { lockBlockPair, isBlockedPair } from "@/lib/blockPairLock";
import { notifyLiveFollow } from "@/lib/liveFollowNotify";

export async function POST(req: Request, context: { params: Promise<{ username: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-15 連続スイープ 0141 #11: RL を認証直後へ前倒し (従来は認可DB・
  // ボディ解析の後で、連打が重処理を無制限に叩けた。失敗試行も数える)。
  // フォロー/解除の連打で通知が蓄積しないよう、10分に20回まで。
  if (isRateLimited(`follow:${session.user.id}`, 20, 10 * 60_000)) {
    return NextResponse.json({ error: "フォローの操作が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }
  // 2026-12-13 連続スイープ 1541 #40: desired-state 指定を受け付ける。
  // action: "follow" | "unfollow" は冪等で、古い画面から再送しても
  // 反転しない。指定なしは従来どおりトグル (既存クライアント互換)。
  // 不正な action は 400。
  let body: any = null;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (body?.action !== undefined && typeof body.action !== "string") {
    return NextResponse.json({ error: "action が不正です" }, { status: 400 });
  }
  const action = typeof body?.action === "string" ? body.action : null;
  if (action !== null && action !== "follow" && action !== "unfollow") {
    return NextResponse.json({ error: "action が不正です" }, { status: 400 });
  }

  const target = await prisma.user.findUnique({ where: { username: params.username.toLowerCase() } });
  if (!target) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (target.id === session.user.id) return NextResponse.json({ error: "自分は不可" }, { status: 400 });

  const existing = await prisma.follow.findUnique({
    where: { followerId_followingId: { followerId: session.user.id, followingId: target.id } },
  });
  const pending = existing
    ? null
    : await prisma.followRequest.findFirst({
        where: { requesterId: session.user.id, targetId: target.id, status: "pending" },
      });

  // 解除方向: unfollow 指定、またはトグルで既にフォロー中/申請中。
  // ブロック関係でも解除は許可する (関係の掃除のため)。
  const wantsRemove =
    action === "unfollow" || (action === null && (!!existing || (!!pending && target.isPrivate)));
  if (wantsRemove) {
    // 2026-12-14 連続スイープ 2341 #6: 解除も block-pair ロック内の
    // 単一 Tx で行い、既に解除済みの再送でも掃除 (通知・auto
    // Friendship・投稿通知購読・申請行) を冪等に再実行する。従来は
    // 非原子的・ロック外で、途中失敗後の再送は「解除済み」で即返り
    // 掃除が残ったまま再フォローと競合した。ロックにより再フォロー
    // (作成側も同じロック) と直列化される。
    await prisma.$transaction(async (tx) => {
      await lockBlockPair(tx, session.user.id, target.id);
      await tx.follow.deleteMany({
        where: { followerId: session.user.id, followingId: target.id },
      });
      await tx.followRequest.deleteMany({
        where: { requesterId: session.user.id, targetId: target.id, status: "pending" },
      });
      // フォロー解除時: follow / follow_request 通知も消す。
      await tx.notification.deleteMany({
        where: {
          type: { in: ["follow", "follow_request"] },
          recipientId: target.id,
          actorId: session.user.id,
        },
      });
      // フォロー解除時、自動成立の Friendship 行も削除する。
      // 手動フレンド (source=manual) はフォローと独立のため残す。
      await tx.friendship.deleteMany({
        where: {
          OR: [
            { userAId: session.user.id, userBId: target.id },
            { userAId: target.id, userBId: session.user.id },
          ],
          source: "auto-mutual-follow",
        },
      });
      // フォロー解除時、解除者の投稿通知購読も消す。
      await tx.postNotifySubscription.deleteMany({
        where: { subscriberId: session.user.id, targetId: target.id },
      });
    });
    return NextResponse.json({ following: false, requested: false });
  }

  // 作成方向: follow 指定で既にフォロー中/申請中なら冪等に返す。
  if (action === "follow" && existing) {
    return NextResponse.json({ following: true, requested: false });
  }
  if (action === "follow" && pending && target.isPrivate) {
    return NextResponse.json({ following: false, requested: true });
  }

  // 2026-12-13 日次 #28: タイムアウト中は新規フォロー/申請を作れない。
  if (await hasActiveTimeout(session.user.id)) {
    return NextResponse.json(
      { error: target.isPrivate ? "タイムアウト中はフォロー申請できません" : "タイムアウト中はフォローできません" },
      { status: 403 }
    );
  }

  // 2026-12-13 連続スイープ 1541 #25: ブロック掃除と競合しないよう、
  // block-pair ロック内でブロック関係・鍵状態・既存関係を再確認して
  // から Follow / FollowRequest を作る。
  // 2026-12-13 連続スイープ 2341 #4: 通知可否は Tx 前に判定し、
  // 通知行の作成は block-pair ロック内の Tx で行う。従来は
  // コミット後に作成していたため、ブロック掃除の後に通知が
  // 復活した。プッシュはコミット後 (作成できた場合のみ)。
  const notifyExcluded = await getNotifyExcludedRecipientIds(session.user.id, [target.id]);
  const shouldSendRequestNotice =
    !notifyExcluded.has(target.id) && (await shouldNotify(target.id, "follow_request"));
  const shouldSendFollowNotice =
    !notifyExcluded.has(target.id) && (await shouldNotify(target.id, "follow"));
  let outcome: "followed" | "requested" | "already-following" | "already-requested" | "blocked" | "cooldown" | "limit";
  try {
    outcome = await prisma.$transaction(async (tx) => {
      await lockBlockPair(tx, session.user.id, target.id);
      if (await isBlockedPair(tx, session.user.id, target.id)) return "blocked" as const;
      const freshTarget = await tx.user.findUnique({
        where: { id: target.id },
        select: { isPrivate: true },
      });
      if (!freshTarget) return "blocked" as const;
      const freshExisting = await tx.follow.findUnique({
        where: { followerId_followingId: { followerId: session.user.id, followingId: target.id } },
        select: { id: true },
      });
      if (freshExisting) return "already-following" as const;
      // 申請中の再送は上限判定より先に冪等に返す (申請中も上限に数えるため、
      // 上限到達後の再送が limit になってしまうのを防ぐ)。
      if (freshTarget.isPrivate) {
        const freshPending0 = await tx.followRequest.findFirst({
          where: { requesterId: session.user.id, targetId: target.id, status: "pending" },
          select: { id: true },
        });
        if (freshPending0) return "already-requested" as const;
      }
      // 2026-12-16 連続スイープ 0741 #6: フォロー作成件数に上限を付ける
      // (following-ids 返却上限 take:10000 と同じ値。解除・既フォロー
      // 再送は対象外)。申請中も数えることで、承認経路 (follow-requests /
      // 鍵解除一括承認) で上限を超えて増えない。作成者単位のロックで
      // 別相手への並走作成でも超えないようにする。
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"follow-create:" + session.user.id}))`;
      const [followCount, pendingCount] = await Promise.all([
        tx.follow.count({ where: { followerId: session.user.id } }),
        tx.followRequest.count({ where: { requesterId: session.user.id, status: "pending" } }),
      ]);
      if (followCount + pendingCount >= 10000) return "limit" as const;
      if (freshTarget.isPrivate) {
        // 鍵アカウントは申請 (FollowRequest) を作り、承認まで Follow は作らない。
        const freshPending = await tx.followRequest.findFirst({
          where: { requesterId: session.user.id, targetId: target.id, status: "pending" },
          select: { id: true },
        });
        if (freshPending) return "already-requested" as const;
        // 却下後 24 時間は再申請できない。
        const recentRejected = await tx.followRequest.findFirst({
          where: {
            requesterId: session.user.id,
            targetId: target.id,
            status: "rejected",
            resolvedAt: { gt: new Date(Date.now() - 24 * 60 * 60_000) },
          },
          select: { id: true },
        });
        if (recentRejected) return "cooldown" as const;
        // 解決済み行を消してから作る (@@unique 違反防止)。
        await tx.followRequest.deleteMany({
          where: { requesterId: session.user.id, targetId: target.id, status: { not: "pending" } },
        });
        await tx.followRequest.create({
          data: { requesterId: session.user.id, targetId: target.id, status: "pending" },
        });
        if (shouldSendRequestNotice) {
          await tx.notification.create({
            data: { type: "follow_request", recipientId: target.id, actorId: session.user.id },
          });
        }
        return "requested" as const;
      }
      await tx.follow.create({
        data: { followerId: session.user.id, followingId: target.id },
      });
      // 公開化前に作られた stale な申請行と対の通知も消す。
      await tx.followRequest.deleteMany({
        where: { requesterId: session.user.id, targetId: target.id, status: "pending" },
      });
      await tx.notification.deleteMany({
        where: { type: "follow_request", recipientId: target.id, actorId: session.user.id },
      });
      if (shouldSendFollowNotice) {
        await tx.notification.create({
          data: { type: "follow", recipientId: target.id, actorId: session.user.id },
        });
      }
      return "followed" as const;
    });
  } catch (e: any) {
    // ロック外経路 (承認等) と並走して先に作られていた場合は現状を返す。
    if (e?.code === "P2002") {
      const nowFollowing = await prisma.follow.findUnique({
        where: { followerId_followingId: { followerId: session.user.id, followingId: target.id } },
        select: { id: true },
      });
      if (nowFollowing) return NextResponse.json({ following: true, requested: false });
      return NextResponse.json({ following: false, requested: true });
    }
    throw e;
  }
  if (outcome === "limit") {
    return NextResponse.json(
      { error: "フォローできる人数の上限（10000人）に達しています。不要なフォローを解除してください" },
      { status: 400 }
    );
  }
  if (outcome === "blocked") {
    return NextResponse.json({ error: "ブロック関係のためフォローできません" }, { status: 403 });
  }
  if (outcome === "cooldown") {
    return NextResponse.json(
      { error: "却下されたばかりの相手には24時間経たないと再度申請できません" },
      { status: 429 }
    );
  }
  if (outcome === "already-following") {
    return NextResponse.json({ following: true, requested: false });
  }
  if (outcome === "already-requested") {
    return NextResponse.json({ following: false, requested: true });
  }
  if (outcome === "requested") {
    if (shouldSendRequestNotice) {
      await pushNotification({ recipientId: target.id, type: "follow_request", actorId: session.user.id });
    }
    return NextResponse.json({ following: false, requested: true });
  }
  // 相互フォロー成立で自動的に Friendship を作成
  // (ensureMutualFollowFriendship 自体が block-pair ロック内で再確認する)
  const autoFriend = await ensureMutualFollowFriendship(session.user.id, target.id);
  if (shouldSendFollowNotice) {
    await pushNotification({ recipientId: target.id, type: "follow", actorId: session.user.id });
  }
  // 配信中フォロー通知: 新規成立（outcome==="followed"）のときだけ。
  // 既フォロー再送・解除・申請ではここに来ない。
  await notifyLiveFollow({ followerId: session.user.id, followingId: target.id });
  return NextResponse.json({ following: true, requested: false, autoFriendCreated: !!autoFriend });
}
