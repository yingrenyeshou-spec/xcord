import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { pushGroupMemberRemoved, pushGroupMessage, pushGroupUpdated, pushNotification, pushUnreadChanged } from "@/lib/realtimeNotify";
import { encrypt } from "@/lib/dmCrypto";
import { decryptMessage } from "@/lib/dmPrivacy";
import { getNotifyExcludedRecipientIds, shouldNotify } from "@/lib/notifyPrefs";
import { isRateLimited } from "@/lib/rateLimit";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import { removePinnedGroupId } from "@/lib/groupPins";
import { refreshGroupMemberHash } from "@/lib/groupMemberHash";

const userSelect = { id: true, username: true, displayName: true, avatarUrl: true } as const;

// 2026-12-09 日次 #5: システムメッセージ行を作る (ChannelMessage.isSystem と同型)。
// 加入・退出・キック・名前変更・オーナー譲渡を履歴に残す。通常メッセージと同じく
// 本文は暗号化して保存し、復号して配信する。expiresAt は付けない (履歴として残す)。
// 配信・未読はブロック関係のあるメンバーを除く (通常メッセージ送信時と同じ除外)。
// 失敗しても本体の操作は成功しているため、内部で握りつぶして throw しない。
async function createGroupSystemMessage(conversationId: string, actorId: string, text: string) {
  try {
    const msg = await prisma.groupMessage.create({
      data: { conversationId, senderId: actorId, content: encrypt(text), isSystem: true },
      include: { sender: { select: userSelect } },
    });
    const view = decryptMessage(msg);
    const members = await prisma.groupMember.findMany({ where: { conversationId }, select: { userId: true } });
    const recipientIds = members.map((m) => m.userId).filter((id) => id !== actorId);
    let audienceIds = recipientIds;
    if (recipientIds.length > 0) {
      const blocks = await prisma.block.findMany({
        where: {
          OR: [
            { blockerId: actorId, blockedId: { in: recipientIds } },
            { blockerId: { in: recipientIds }, blockedId: actorId },
          ],
        },
        select: { blockerId: true, blockedId: true },
      });
      const blocked = new Set<string>();
      for (const b of blocks) blocked.add(b.blockerId === actorId ? b.blockedId : b.blockerId);
      audienceIds = recipientIds.filter((id) => !blocked.has(id));
    }
    pushGroupMessage(conversationId, view, [actorId, ...audienceIds]);
    pushUnreadChanged(audienceIds, { kind: "group", conversationId });
  } catch (e) {
    console.error("[createGroupSystemMessage] failed", e);
  }
}

// グループの管理人まわりの権限:
// - オーナー(GroupConversation.creatorId) は常に全権限を持つ。isAdmin フラグとは別枠で扱い、
//   誰にも降格・キックされない。
// - isAdmin=true の副管理人は、一般メンバーのキックはできるが、他の管理人やオーナーはキックできない。
// - 管理人の任命/解任(isAdmin の切り替え)はオーナーのみ行える。
async function loadContext(conversationId: string, requesterId: string, targetUserId: string) {
  const conversation = await prisma.groupConversation.findUnique({
    where: { id: conversationId },
    select: { id: true, creatorId: true, name: true },
  });
  if (!conversation) return { conversation: null, requester: null, target: null };

  const [requester, target] = await Promise.all([
    prisma.groupMember.findUnique({ where: { conversationId_userId: { conversationId, userId: requesterId } } }),
    prisma.groupMember.findUnique({ where: { conversationId_userId: { conversationId, userId: targetUserId } } }),
  ]);
  return { conversation, requester, target };
}

// 管理人の任命 / 解任(オーナーのみ)
export async function PATCH(req: Request, context: { params: Promise<{ id: string; userId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  // 2026-11-22 0741 #18: 任命／解任の連打で通知を撒けないよう、
  // オーナー単位で 10回/分まで。
  if (isRateLimited(`group-admin:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "管理人の変更が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }

  const { conversation, target } = await loadContext(params.id, session.user.id, params.userId);
  if (!conversation) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (!target) return NextResponse.json({ error: "このユーザーはグループのメンバーではありません" }, { status: 404 });

  if (conversation.creatorId !== session.user.id) {
    return NextResponse.json({ error: "管理人の任命・解任はオーナーのみ行えます" }, { status: 403 });
  }
  if (params.userId === conversation.creatorId) {
    return NextResponse.json({ error: "オーナーの権限は変更できません" }, { status: 400 });
  }

  // 2026-11-29 連続スイープ 2141 #10: 生 req.json() を parseJsonBody に寄せる (1MB 上限・413)。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (typeof body.isAdmin !== "boolean") {
    return NextResponse.json({ error: "isAdminが必要です" }, { status: 400 });
  }

  const updated = await prisma.groupMember.update({
    where: { conversationId_userId: { conversationId: params.id, userId: params.userId } },
    data: { isAdmin: body.isAdmin },
  }).catch((e: any) => {
    // 2026-12-07 連続スイープ 2141 #8: loadContext と書き込みの間に対象が
    // 退出すると P2025 が未処理の 500 になる。リアクションと同じく捕捉し、
    // 任命は 404 として返す。
    if (e?.code === "P2025") return null;
    throw e;
  });
  if (!updated) return NextResponse.json({ error: "このユーザーはグループのメンバーではありません" }, { status: 404 });
  // 2026-11-21 21:41 #6: 管理人の任命／解任をグループ部屋の全員へ即時反映し、
  // 対象者へ通知を送る (任命／解任で文言・type を分ける)。
  // 招待経路 (members/route.ts) と同じく pushNotification はソケット配信のみで、
  // 失敗しても任命自体は成功しているためレスポンスは待たない。
  pushGroupUpdated(params.id);
  // 2026-11-22 0741 #18: 変化なし（既に管理人の人を再度任命する等）の
  // 再送では通知を作らない。連打で同じ行が溜まるのを防ぐ。
  // 2026-11-22 0741 #4: 任命者をミュートした相手・グループ通知を OFF に
  // した相手には DB行＋プッシュを送らない（任命自体は成立する）。
  const adminNotifType = body.isAdmin ? "group_admin_promoted" : "group_admin_demoted";
  const adminChanged = target.isAdmin !== body.isAdmin;
  // 2026-12-09 日次 #5: 任命／解任を履歴に残す (変化があったときのみ)。
  if (adminChanged) {
    const [actor, targetUser] = await Promise.all([
      prisma.user.findUnique({ where: { id: session.user.id }, select: { displayName: true } }),
      prisma.user.findUnique({ where: { id: params.userId }, select: { displayName: true } }),
    ]);
    await createGroupSystemMessage(
      params.id,
      session.user.id,
      body.isAdmin
        ? `${actor?.displayName || "誰か"}さんが${targetUser?.displayName || "誰か"}さんを管理人に任命しました`
        : `${actor?.displayName || "誰か"}さんが${targetUser?.displayName || "誰か"}さんの管理人を解任しました`
    );
  }
  let adminNotifiable = false;
  if (adminChanged) {
    const adminExcluded = await getNotifyExcludedRecipientIds(session.user.id, [params.userId]);
    adminNotifiable = !adminExcluded.has(params.userId) && (await shouldNotify(params.userId, adminNotifType));
  }
  if (adminNotifiable) {
    // 2026-11-22 2341 #11: 任命／解任も DB の通知行に残す (招待と同じ理由)。
    prisma.notification.create({
      data: {
        type: adminNotifType,
        recipientId: params.userId,
        actorId: session.user.id,
        entityId: params.id,
        contextLabel: conversation.name || "グループ",
        preview: body.isAdmin ? "管理人に任命されました" : "管理人を解任されました",
      },
    }).catch(() => {});
    pushNotification({
      recipientId: params.userId,
      type: adminNotifType,
      actorId: session.user.id,
      entityId: params.id,
      contextLabel: conversation.name || "グループ",
      preview: body.isAdmin ? "管理人に任命されました" : "管理人を解任されました",
    }).catch(() => {});
  }
  // 2026-12-08 0541 #1: 対象メンバーの個人設定 (notifyLevel・
  // disappearSeconds・screenshotProtection・lastReadAt 等) を丸ごと返さない。
  // 呼び出し側は res.ok しか見ないため最小限の3項目に絞る。
  return NextResponse.json({ conversationId: params.id, userId: params.userId, isAdmin: updated.isAdmin });
}

// メンバーをグループから削除(キック)
export async function DELETE(_: Request, context: { params: Promise<{ id: string; userId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-11-22 1341 #16: キックにも任命／解任と同じ方式のレート制限を付ける。
  // 無いと管理人が短時間に連続キックでメンバーを一掃できる。
  if (isRateLimited(`group-kick:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "メンバーのキックが多すぎます。しばらく待ってください" }, { status: 429 });
  }
  if (session.user.id === params.userId) {
    return NextResponse.json({ error: "自分自身をキックすることはできません(退出機能を使ってください)" }, { status: 400 });
  }

  const { conversation, requester, target } = await loadContext(params.id, session.user.id, params.userId);
  if (!conversation) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (!requester) return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });
  if (!target) return NextResponse.json({ error: "対象のユーザーはメンバーではありません" }, { status: 404 });

  const requesterIsOwner = conversation.creatorId === session.user.id;
  const requesterIsAdmin = requesterIsOwner || requester.isAdmin;
  if (!requesterIsAdmin) {
    return NextResponse.json({ error: "メンバーのキックには管理人権限が必要です" }, { status: 403 });
  }
  if (params.userId === conversation.creatorId) {
    return NextResponse.json({ error: "オーナーをキックすることはできません" }, { status: 403 });
  }
  // 副管理人同士はキック不可。オーナーだけが管理人をキックできる。
  if (target.isAdmin && !requesterIsOwner) {
    return NextResponse.json({ error: "他の管理人をキックできるのはオーナーのみです" }, { status: 403 });
  }

  // 2026-12-07 連続スイープ 2141 #8: loadContext と書き込みの間に対象が
  // 退出すると P2025 が未処理の 500 になる。リアクションと同じく捕捉し、
  // 対象が既にいない場合は削除済みとして後片付けだけ行い ok:true を返す。
  // 2026-12-10 連続スイープ 0541 #2/#5: delete (P2025 捕捉) から
  // deleteMany (件数で結果を見るため行が無くても throw しない) に替え、
  // 削除と memberHash 再計算を同じトランザクションに包む。削除 0 件
  // (対象が権限確認と削除の間に自発退出) のときは、退出側が別途作る
  // 「退出しました」行と矛盾する「削除しました」行を残さないよう、
  // キックのシステムメッセージ作成もスキップする (後片付けは行う)。
  const deletedCount = await prisma.$transaction(async (tx) => {
    const res = await tx.groupMember.deleteMany({ where: { conversationId: params.id, userId: params.userId } });
    await refreshGroupMemberHash(tx, params.id);
    return res.count;
  });
  // 2026-11-24 0541 #5: キックされた本人の pinnedGroupIds から当該 ID を
  // 除去する。残すと死んだ ID がピン上限 20 件のカウントに含まれ続ける。
  await removePinnedGroupId(params.userId, params.id);
  // 2026-11-22 0741 #9: キックされた人の、このグループへの招待／任命／解任
  // 行はもう開けないため一緒に消す（削除済みグループへのデッドリンク防止）。
  await prisma.notification.deleteMany({
    where: {
      type: { in: ["group_invite", "group_admin_promoted", "group_admin_demoted", "group_owner_transferred", "group_call_started", "group_call_ended"]},
      recipientId: params.userId,
      entityId: params.id,
    },
  });
  // キックされたメンバーのソケットを group 部屋から外す。外さないと
  // 開いたままの画面へ新着メッセージが復号済みで送られ続ける。
  // (内部で失敗してもキック自体は成功しているため、レスポンスは待たない)
  // 2026-12-09 日次 #5: キックを履歴に残す (システムメッセージ行)。
  // 2026-12-10 連続スイープ 0541 #5: 実際に削除できたときだけ作る。
  // 削除 0 件 (対象が先に自発退出) のときは作らない。
  if (deletedCount > 0) {
    const [kickActor, kickTargetUser] = await Promise.all([
      prisma.user.findUnique({ where: { id: session.user.id }, select: { displayName: true } }),
      prisma.user.findUnique({ where: { id: params.userId }, select: { displayName: true } }),
    ]);
    await createGroupSystemMessage(
      params.id,
      session.user.id,
      `${kickActor?.displayName || "誰か"}さんが${kickTargetUser?.displayName || "誰か"}さんをグループから削除しました`
    );
  }
  // 2026-12-07 連続スイープ 0541 #8: 追い出しで通話部屋が空になった場合、
  // 終了通知を出す (pushGroupMemberRemoved は server.js の
  // broadcastGroupCallState を通らないため、完了後に global 経由で判定する)。
  void pushGroupMemberRemoved(params.id, params.userId)
    .then(() => (global as any)._notifyGroupCallEndedIfEmpty?.(params.id))
    .catch(() => {});
  return NextResponse.json({ ok: true });
}
