import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { pushGroupMemberRemoved, pushGroupUpdated, pushNotification } from "@/lib/realtimeNotify";
import { isRateLimited } from "@/lib/rateLimit";
import { getNotifyExcludedRecipientIds, shouldNotify } from "@/lib/notifyPrefs";
import { groupNameSchema } from "@/lib/validation";
import { isAllowedPostImageUrl } from "@/lib/imagekitUrl";
import { removePinnedGroupId, removePinnedGroupIdForAll } from "@/lib/groupPins";

const userSelect = { id: true, username: true, displayName: true, avatarUrl: true } as const;

async function ensureMember(conversationId: string, userId: string) {
  const member = await prisma.groupMember.findUnique({ where: { conversationId_userId: { conversationId, userId } } });
  return !!member;
}

export async function GET(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  if (!(await ensureMember(params.id, session.user.id))) {
    return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });
  }
  const group = await prisma.groupConversation.findUnique({
    where: { id: params.id },
    // 2026-12-06 1341 #3: メンバー行は user・isAdmin・joinedAt だけ返す。
    // 従来は include で GroupMember の全スカラー (notifyLevel・
    // disappearSeconds・screenshotProtection・lastReadAt) が全員分返っていた。
    include: { members: { select: { userId: true, isAdmin: true, joinedAt: true, user: { select: userSelect } } } },
  });
  if (!group) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  return NextResponse.json(group);
}

// onlyAdminsInvite の変更はオーナーのみ
export async function PATCH(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-11-24 1341 #10: 設定変更の連打で pushGroupUpdated が全員に撒かれ、
  // 全員の画面が mutateGroup で再取得するのを防ぐ。招待 20回/分・任命／
  // キック 10回/分と同じ書き方で、ユーザー単位 10回/分まで。
  if (isRateLimited(`group-settings:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "グループ設定の変更が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }
  if (!(await ensureMember(params.id, session.user.id))) {
    return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });
  }
  let body;
  try {
    body = (await parseJsonBody(req)) as Record<string, any> | null;
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (!body || typeof body !== "object") return NextResponse.json({ error: "JSONが不正です" }, { status: 400 });
  // 2026-11-22 05:41 #7: グループ名・アイコンの変更は管理人／オーナー限定にする。
  // 従来はメンバーなら誰でも上書きでき、オーナーの決めた名前・アイコンを
  // 任意のメンバーが変えられた (onlyAdminsInvite だけがオーナー限定だった)。
  // 管理人かどうかは GroupMember.isAdmin、オーナーは creatorId で見る
  // (作成時にオーナーは isAdmin=true だが、譲渡で creatorId が移った後継者は
  // isAdmin ではない場合があるため両方を見る)。
  if (typeof body.name === "string" || typeof body.iconUrl === "string") {
    const [member, conversation] = await Promise.all([
      prisma.groupMember.findUnique({
        where: { conversationId_userId: { conversationId: params.id, userId: session.user.id } },
        select: { isAdmin: true },
      }),
      prisma.groupConversation.findUnique({ where: { id: params.id }, select: { creatorId: true } }),
    ]);
    const canEditProfile = !!member?.isAdmin || conversation?.creatorId === session.user.id;
    if (!canEditProfile) {
      return NextResponse.json({ error: "グループ名・アイコンの変更は管理人のみ行えます" }, { status: 403 });
    }
  }
  const data: any = {};
  if (typeof body.name === "string") {
    // 作成時と同じ groupNameSchema を通す (制御文字チェック)。
    const nameRaw = body.name.slice(0, 50).trim();
    if (nameRaw && !groupNameSchema.safeParse(nameRaw).success) {
      return NextResponse.json({ error: "グループ名に制御文字は使用できません" }, { status: 400 });
    }
    data.name = nameRaw || null;
  }
  // B1 (2026-11-21 01:41 #5): グループアイコンも投稿画像と同じ allowlist で弾く。
  // safeHref + https だけだと任意ホストが通り、グループアイコンが
  // トラッキングピクセルになる。
  if (typeof body.iconUrl === "string") {
    const iconUrl = body.iconUrl.trim().slice(0, 1000);
    if (iconUrl && !isAllowedPostImageUrl(iconUrl)) {
      return NextResponse.json({ error: "グループアイコンはアップロードした画像を指定してください" }, { status: 400 });
    }
    data.iconUrl = iconUrl || null;
  }
  if (typeof body.onlyAdminsInvite === "boolean") {
    const conversation = await prisma.groupConversation.findUnique({
      where: { id: params.id },
      select: { creatorId: true },
    });
    if (conversation?.creatorId !== session.user.id) {
      return NextResponse.json({ error: "この設定の変更はオーナーのみ行えます" }, { status: 403 });
    }
    data.onlyAdminsInvite = body.onlyAdminsInvite;
  }
  // 2026-11-23 1341 #10: 認識できるフィールドが無いと data={} のまま
  // update され、Prisma のクライアント検証で弾かれて 500 になる。兄弟
  // ルートと同じく、空なら 400 を返す。
  if (Object.keys(data).length === 0) {
    return NextResponse.json({ error: "変更する項目がありません" }, { status: 400 });
  }
  const group = await prisma.groupConversation.update({ where: { id: params.id }, data });
  // 2026-11-19 13:41 #12: 名前・アイコン・onlyAdminsInvite の変更を
  // 他のメンバーが見ている画面へ即時反映する (group:updated → mutateGroup())。
  pushGroupUpdated(params.id);
  return NextResponse.json(group);
}

// グループを退出する
export async function DELETE(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const conversation = await prisma.groupConversation.findUnique({
    where: { id: params.id },
    select: { id: true, creatorId: true, name: true },
  });
  if (!conversation) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  // 2026-11-19 13:41 #11: 退出＋譲渡を $transaction で包む。
  // 別クエリだった頃は、選ばれた後継者が findFirst と update の間に
  // 退出すると creatorId が退出済みユーザーを指したままになり、
  // グループがオーナー不在 (管理不能) になった。並走するグループ削除で
  // update が P2025 → 500 になる問題も、updateMany / deleteMany
  // (件数で結果を見るため行が無くても throw しない) で回避する。
  const result = await prisma.$transaction(async (tx) => {
    const deleted = await tx.groupMember.deleteMany({ where: { conversationId: params.id, userId: session.user.id } });
    // 非メンバー(既に退出済み含む)の退出は 403。count を見ずに ok:true を返すと
    // 誤操作が成功に見え、pushGroupMemberRemoved まで発火してしまう。
    if (deleted.count === 0) return { notMember: true };
    const remaining = await tx.groupMember.count({ where: { conversationId: params.id } });
    if (remaining === 0) {
      await tx.groupConversation.deleteMany({ where: { id: params.id } });
      return { notMember: false, deletedGroup: true, successorId: null as string | null };
    } else if (conversation.creatorId === session.user.id) {
      // オーナー退出時: 管理人を優先し、次に最古参の残りメンバーへ creatorId を自動譲渡する。
      // 譲渡しないと管理人の任命・招待制限の変更が誰にもできなくなりグループが管理不能になる。
      // 後継者がまだメンバーであることを update の条件に含め、並走する退出で
      // 譲渡が空振りしたら次の後継者を選び直す (最大で残り人数分まで試す)。
      let successorId: string | null = null;
      for (let attempt = 0; attempt < remaining; attempt++) {
        const successor = await tx.groupMember.findFirst({
          where: { conversationId: params.id },
          orderBy: [{ isAdmin: "desc" }, { joinedAt: "asc" }],
          select: { userId: true },
        });
        if (!successor) break;
        const transferred = await tx.groupConversation.updateMany({
          where: { id: params.id, members: { some: { userId: successor.userId } } },
          data: { creatorId: successor.userId },
        });
        if (transferred.count > 0) {
          successorId = successor.userId;
          break;
        }
        // 空振り = 後継者がこのトランザクションの直前に退出した。
        // 次のループで findFirst が最新の残りメンバーを拾い直す。
      }
      return { notMember: false, deletedGroup: false, successorId };
    }
    return { notMember: false, deletedGroup: false, successorId: null as string | null };
  });
  if (result.notMember) {
    return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });
  }
  // 2026-11-24 0541 #5: 退出した本人の pinnedGroupIds から当該 ID を除去する。
  // グループ自体が削除された (最後の1人の退出) 場合は全員のピンから除去する。
  // 残すと死んだ ID がピン上限 20 件のカウントに含まれ続ける。
  if (result.deletedGroup) {
    await removePinnedGroupIdForAll(params.id);
  } else {
    await removePinnedGroupId(session.user.id, params.id);
  }
  // 2026-11-22 0741 #9: 退出した本人の、このグループへの招待／任命／解任
  // 行はもう開けないため消す。グループ自体が削除された場合は全員分の
  // 同種の行を消す（削除済みグループへのデッドリンク防止）。
  await prisma.notification.deleteMany({
    where: {
      type: { in: ["group_invite", "group_admin_promoted", "group_admin_demoted", "group_owner_transferred", "group_call_started"] },
      entityId: params.id,
      ...(result.deletedGroup ? {} : { recipientId: session.user.id }),
    },
  });
  // 2026-11-23 2141 #11: オーナー自動譲渡のとき新オーナーへ通知を送る。
  // 従来は group:updated の無言の更新だけで、後継者は自分がオーナーに
  // なったことに気付かなかった。任命／解任と同じ方式 (DB行＋プッシュ、
  // ミュート・グループ通知OFFの相手には送らない)。
  if (result.successorId) {
    const successorId = result.successorId;
    const excluded = await getNotifyExcludedRecipientIds(session.user.id, [successorId]);
    if (!excluded.has(successorId) && (await shouldNotify(successorId, "group_owner_transferred"))) {
      prisma.notification.create({
        data: {
          type: "group_owner_transferred",
          recipientId: successorId,
          actorId: session.user.id,
          entityId: params.id,
          contextLabel: conversation.name || "グループ",
          preview: "グループのオーナーになりました",
        },
      }).catch(() => {});
      pushNotification({
        recipientId: successorId,
        type: "group_owner_transferred",
        actorId: session.user.id,
        entityId: params.id,
        contextLabel: conversation.name || "グループ",
        preview: "グループのオーナーになりました",
      }).catch(() => {});
    }
  }
  // 退出した本人のソケットを group 部屋から外し、退出を通知する (キックと同じ経路)。
  // (内部で失敗しても退出自体は成功しているため、レスポンスは待たない)
  // 2026-12-07 連続スイープ 0541 #8: 退出で通話部屋が空になった場合、
  // 終了通知を出す (キックと同じく pushGroupMemberRemoved の完了後に判定)。
  void pushGroupMemberRemoved(params.id, session.user.id)
    .then(() => (global as any)._notifyGroupCallEndedIfEmpty?.(params.id))
    .catch(() => {});
  return NextResponse.json({ ok: true });
}
