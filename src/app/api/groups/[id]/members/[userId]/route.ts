import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { notifyNotificationsRemoved, pushGroupMemberRemoved, pushGroupMessage, pushGroupUpdated, pushNotification, pushUnreadChanged } from "@/lib/realtimeNotify";
import { encrypt } from "@/lib/dmCrypto";
import { decryptMessage } from "@/lib/dmPrivacy";
import { getNotifyExcludedRecipientIds, shouldNotify } from "@/lib/notifyPrefs";
import { isRateLimited } from "@/lib/rateLimit";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import { removePinnedGroupId } from "@/lib/groupPins";
import { refreshGroupMemberHash } from "@/lib/groupMemberHash";
import { hasActiveTimeout } from "@/lib/timeout";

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
  // 2026-12-16 連続スイープ 2141 #13: タイムアウト中は任命・解任も不可
  // (lib/timeout.ts の「サイト全体の書き込みを止める」設計)。
  if (await hasActiveTimeout(session.user.id)) {
    return NextResponse.json({ error: "タイムアウト中は管理人の任命・解任はできません" }, { status: 403 });
  }

  const { conversation, target } = await loadContext(params.id, session.user.id, params.userId);
  if (!conversation) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  // 2026-12-16 連続スイープ 0541 #7: オーナー判定を対象メンバー判定より
  // 先に行い、非オーナーには所属有無を漏らさない (一律403)。
  if (conversation.creatorId !== session.user.id) {
    return NextResponse.json({ error: "管理人の任命・解任はオーナーのみ行えます" }, { status: 403 });
  }
  if (params.userId === conversation.creatorId) {
    return NextResponse.json({ error: "オーナーの権限は変更できません" }, { status: 400 });
  }
  if (!target) return NextResponse.json({ error: "このユーザーはグループのメンバーではありません" }, { status: 404 });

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

  // 2026-12-12 連続スイープ 0541 グループ #7: 変化判定を更新前読み取り
  // (target.isAdmin) ではなく updateMany の件数で行う。従来は並走する
  // 2件が両方「変化あり」と判定し、システムメッセージと通知が二重に
  // 出た。where に現在の isAdmin が希望値と逆である条件を入れると、
  // 先に更新した1件だけが count=1 になり、2件目は count=0 で
  // 副作用 (システムメッセージ・通知・pushGroupUpdated) を出さない。
  // 対象がこの間に退出した場合も count=0 になるため、下で存在確認して
  // 404 と「変化なしの再送 (冪等な成功)」を分ける
  // (2026-12-07 2141 #8 の P2025 捕捉は updateMany 化で不要になった)。
  // 2026-12-12 連続スイープ 2141 #14: オーナー確認 (loadContext の
  // 読み取り) と書き込みが原子的でなく、確認後にオーナーを譲渡しても
  // 任命・解任が通っていた。where に「現 creatorId が自分であること」
  // (対象がオーナーでないことも兼ねる。対象=自分は上の
  // params.userId === creatorId 判定で弾かれている) を入れて単一文で
  // 判定する。
  const updateRes = await prisma.groupMember.updateMany({
    where: {
      conversationId: params.id,
      userId: params.userId,
      isAdmin: !body.isAdmin,
      conversation: { creatorId: session.user.id },
    },
    data: { isAdmin: body.isAdmin },
  });
  const adminChanged = updateRes.count > 0;
  if (!adminChanged) {
    const stillMember = await prisma.groupMember.findUnique({
      where: { conversationId_userId: { conversationId: params.id, userId: params.userId } },
      select: { userId: true },
    });
    if (!stillMember) return NextResponse.json({ error: "このユーザーはグループのメンバーではありません" }, { status: 404 });
    // 対象は残っているのに 0 件 = 変化なしの再送か、この間にオーナーで
    // なくなった。後者は 403 で止め、冪等な成功に見せない。
    const conversationNow = await prisma.groupConversation.findUnique({
      where: { id: params.id },
      select: { creatorId: true },
    });
    if (conversationNow?.creatorId !== session.user.id) {
      return NextResponse.json({ error: "管理人の任命・解任はオーナーのみ行えます" }, { status: 403 });
    }
  }
  // 2026-11-21 21:41 #6: 管理人の任命／解任をグループ部屋の全員へ即時反映し、
  // 対象者へ通知を送る (任命／解任で文言・type を分ける)。
  // 招待経路 (members/route.ts) と同じく pushNotification はソケット配信のみで、
  // 失敗しても任命自体は成功しているためレスポンスは待たない。
  // 2026-11-22 0741 #18: 変化なし（既に管理人の人を再度任命する等）の
  // 再送では通知を作らない。連打で同じ行が溜まるのを防ぐ。
  // 2026-11-22 0741 #4: 任命者をミュートした相手・グループ通知を OFF に
  // した相手には DB行＋プッシュを送らない（任命自体は成立する）。
  if (adminChanged) pushGroupUpdated(params.id);
  const adminNotifType = body.isAdmin ? "group_admin_promoted" : "group_admin_demoted";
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
    // 2026-12-13 連続スイープ 1541 #13: グループ内ミュート (notifyLevel
    // "none") も見る。コメントは従来からそう主張していたが未実装だった。
    adminNotifiable =
      target.notifyLevel !== "none" &&
      !adminExcluded.has(params.userId) &&
      (await shouldNotify(params.userId, adminNotifType));
  }
  if (adminNotifiable) {
    // 2026-11-22 2341 #11: 任命／解任も DB の通知行に残す (招待と同じ理由)。
    // 2026-12-16 連続スイープ 0741 #11: 作成を await し、成功したときだけ
    // バナー/Push を送る (作成失敗時の push だけ・幽霊行を防ぐ)。
    let adminNotifCreated = false;
    try {
      await prisma.notification.create({
        data: {
          type: adminNotifType,
          recipientId: params.userId,
          actorId: session.user.id,
          entityId: params.id,
          contextLabel: conversation.name || "グループ",
          preview: body.isAdmin ? "管理人に任命されました" : "管理人を解任されました",
        },
      });
      adminNotifCreated = true;
    } catch {
      // 通知行が作れなければ push も送らない (任命/解任自体は成立している)。
    }
    if (adminNotifCreated) pushNotification({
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
  return NextResponse.json({ conversationId: params.id, userId: params.userId, isAdmin: body.isAdmin });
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
  // #13: タイムアウト中はキックも不可 (自分の退出は対象外)。
  if (await hasActiveTimeout(session.user.id)) {
    return NextResponse.json({ error: "タイムアウト中はメンバーをキックできません" }, { status: 403 });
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
  // 2026-12-12 連続スイープ 2141 #3/#14: 権限確認 (loadContext の
  // 読み取り) と削除が原子的でなく、確認後に対象へオーナー譲渡されると
  // 現オーナーをキックして creatorId が退出済みユーザーを指したままに
  // なり、確認後に自分が解任・キックされても削除が通っていた。
  // 譲渡・退出と同じ advisory lock で直列化したうえで、削除条件に
  // 「対象が現 creatorId でない」「自分が現オーナー、または自分が
  // 管理人かつ対象が非管理人」を入れて単一文で判定する。
  const deletedCount = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"group-creator:" + params.id}))`;
    const res = await tx.groupMember.deleteMany({
      where: {
        conversationId: params.id,
        userId: params.userId,
        conversation: {
          creatorId: { not: params.userId },
          OR: [
            { creatorId: session.user.id },
            {
              AND: [
                { members: { some: { userId: session.user.id, isAdmin: true } } },
                { members: { some: { userId: params.userId, isAdmin: false } } },
              ],
            },
          ],
        },
      },
    });
    await refreshGroupMemberHash(tx, params.id);
    return res.count;
  });
  if (deletedCount === 0) {
    // 0 件のうち、対象がまだメンバーなら権限条件で弾かれた
    // (対象がオーナーになった／管理人になった／自分が権限を失った)。
    // この場合は後片付け (ピン・通知の削除) も行わず 403 を返す。
    // 対象が既にいない場合だけ従来通り後片付けして ok:true。
    const stillMember = await prisma.groupMember.findUnique({
      where: { conversationId_userId: { conversationId: params.id, userId: params.userId } },
      select: { isAdmin: true },
    });
    if (stillMember) {
      const conversationNow = await prisma.groupConversation.findUnique({
        where: { id: params.id },
        select: { creatorId: true },
      });
      if (conversationNow?.creatorId === params.userId) {
        return NextResponse.json({ error: "オーナーをキックすることはできません" }, { status: 403 });
      }
      if (stillMember.isAdmin && conversationNow?.creatorId !== session.user.id) {
        return NextResponse.json({ error: "他の管理人をキックできるのはオーナーのみです" }, { status: 403 });
      }
      return NextResponse.json({ error: "メンバーのキックには管理人権限が必要です" }, { status: 403 });
    }
  }
  // 2026-12-16 連続スイープ 0541 #2: 追い出しを掃除より先に実行し、
  // 掃除失敗でも対象が部屋・通話に残らないようにする。
  void pushGroupMemberRemoved(params.id, params.userId)
    .then(() => (global as any)._notifyGroupCallEndedIfEmpty?.(params.id))
    .catch(() => {});
  try {
  // 2026-11-24 0541 #5: キックされた本人の pinnedGroupIds から当該 ID を
  // 除去する。残すと死んだ ID がピン上限 20 件のカウントに含まれ続ける。
  await removePinnedGroupId(params.userId, params.id);
  // 2026-11-22 0741 #9: キックされた人の、このグループへの招待／任命／解任
  // 行はもう開けないため一緒に消す（削除済みグループへのデッドリンク防止）。
  const removedKickNotifs = await prisma.notification.deleteMany({
    where: {
      // 2026-12-16 連続スイープ 2141 #9: group_message (メンション) も消す。
      type: { in: ["group_invite", "group_admin_promoted", "group_admin_demoted", "group_owner_transferred", "group_call_started", "group_call_ended", "group_message"] },
      recipientId: params.userId,
      entityId: params.id,
    },
  });
  // 2026-12-13 連続スイープ 1541 #16: ベルキャッシュ・他端末も更新する。
  if (removedKickNotifs.count > 0) notifyNotificationsRemoved([params.userId]);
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
  } catch (e) {
    console.error("[group kick cleanup] failed", e);
  }
  return NextResponse.json({ ok: true });
}
