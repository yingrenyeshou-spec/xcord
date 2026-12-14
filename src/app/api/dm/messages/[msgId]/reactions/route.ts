import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { notExpiredWhere } from "@/lib/dmPrivacy";
import { isRateLimited } from "@/lib/rateLimit";
import { cancelledHiddenPartnerIds, declinedHiddenPartnerIds, dmHiddenBeforeAt } from "@/lib/dmRequests";

export async function GET(req: Request, context: { params: Promise<{ msgId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-11 連続スイープ 2141 #7: リアクション一覧 GET にも他の DM
  // 読み取り系と同じ 30回/分を付ける。
  if (isRateLimited(`dm-reactions-list:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "リアクション一覧の取得が多すぎます。少し待ってください" }, { status: 429 });
  }
  const { searchParams } = new URL(req.url);
  const emoji = String(searchParams.get("emoji") || "");
  if (emoji.length > 32) return NextResponse.json({ error: "絵文字が不正です" }, { status: 400 });
  if (!emoji) return NextResponse.json({ error: "emoji必須" }, { status: 400 });

  // 2026-11-22 05:41 #3: 期限切れメッセージのリアクション一覧は読めない。
  // 期限切れなら 404 になり、#1 で相手画面に残っている期限切れメッセージの
  // リアクションが読めるすり抜けを防ぐ (POST 側と同じ notExpiredWhere)。
  const message = await prisma.directMessage.findFirst({ where: { id: params.msgId, ...notExpiredWhere() }, select: { senderId: true, receiverId: true, createdAt: true } });
  if (!message) return NextResponse.json({ error: "メッセージが見つかりません" }, { status: 404 });
  if (message.senderId !== session.user.id && message.receiverId !== session.user.id) {
    return NextResponse.json({ error: "アクセス権がありません" }, { status: 403 });
  }
  // ブロック関係がある相手のリアクション一覧は読めない (DM履歴 GET と同じ確認)。
  const partnerId = message.senderId === session.user.id ? message.receiverId : message.senderId;
  const block = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: session.user.id, blockedId: partnerId },
        { blockerId: partnerId, blockedId: session.user.id },
      ],
    },
    select: { id: true },
  });
  if (block) return NextResponse.json({ error: "ブロック関係のため表示できません" }, { status: 403 });
  // 2026-12-11 連続スイープ 2141 #7: 履歴 GET と同じ pending／
  // declined-hidden 確認を付ける（リアクション POST・dm/[userId]/reaction
  // と同型。従来はブロック確認だけで、承認前の受信者がリアクション一覧
  // からやり取りの気配を読めた）。POST 側は触らない。
  // 2026-12-12 連続スイープ 0541 DM #4: 履歴 GET と同じく、受信者が
  // 送信者をフォロー中なら pending 行が残っていても申請不要のため
  // 一覧を止めない（従来は pending の有無だけで止めていた）。
  // 2026-12-13 連続スイープ 2141 #19: 取消 (cancelled) はフォロー例外
  // なし (履歴 GET と同じ)。従来は declinedHidden のフォロー例外に
  // 取消も巻き込まれ、フォロー中なら取消済み会話のリアクション一覧が
  // 読めた。pending のフォロー例外より先に判定する。取消・却下前の
  // 相手の分 (hiddenBeforeAt 以前) も境界で弾く。
  const cancelledHidden = await cancelledHiddenPartnerIds(session.user.id);
  if (cancelledHidden.includes(partnerId)) {
    return NextResponse.json({ error: "メッセージ申請が取り消されたため表示できません" }, { status: 403 });
  }
  if (message.senderId === partnerId) {
    const hiddenBefore = await dmHiddenBeforeAt(partnerId, session.user.id);
    if (hiddenBefore && message.createdAt <= hiddenBefore) {
      return NextResponse.json({ error: "メッセージが見つかりません" }, { status: 404 });
    }
  }
  const [incomingPending, followsSender] = await Promise.all([
    prisma.dMRequest.findFirst({
      where: { fromUserId: partnerId, toUserId: session.user.id, status: "pending" },
      select: { id: true },
    }),
    prisma.follow.findUnique({
      where: { followerId_followingId: { followerId: session.user.id, followingId: partnerId } },
      select: { followerId: true },
    }),
  ]);
  if (incomingPending && !followsSender) return NextResponse.json({ error: "メッセージ申請の承認が必要です" }, { status: 403 });
  const declinedHidden = await declinedHiddenPartnerIds(session.user.id);
  if (declinedHidden.includes(partnerId) && !followsSender) {
    return NextResponse.json({ error: "メッセージ申請が却下されたため表示できません" }, { status: 403 });
  }

  const rows = await prisma.dMReaction.findMany({
    where: { messageId: params.msgId, emoji },
    orderBy: { createdAt: "asc" },
    take: 100,
    include: {
      user: { select: { id: true, username: true, displayName: true, avatarUrl: true, isPrivate: true, isVerified: true, isAdmin: true } },
    },
  });
  return NextResponse.json({ users: rows.map((r) => ({ ...r.user, reactedAt: r.createdAt })) });
}
