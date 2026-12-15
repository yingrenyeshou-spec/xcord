import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canManageMessagesInChannel, canViewChannel, hasServerPermission } from "@/lib/permissions";
import { canUseSpecialMention } from "@/lib/channelAudience";
import { findBlockedWord } from "@/lib/serverSafety";
import { dmSchema } from "@/lib/validation";
import { pushChannelMessageEdited, pushChannelMessageDeleted } from "@/lib/realtimeNotify";
import { notifyChannelMentions, removeChannelMessageMentions, resolveChannelMentionRecipientIds, updateChannelMessageMentionPreviews } from "@/lib/channelMentions";
import { isRateLimited } from "@/lib/rateLimit";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";

async function getContext(msgId: string) {
  const msg = await prisma.channelMessage.findUnique({
    where: { id: msgId },
    include: {
      channel: {
        select: {
          serverId: true,
          name: true,
          threadOfId: true,
          rootMessageId: true,
          archivedAt: true,
          isPrivate: true,
          allowedRoles: true,
          allowedMembers: true,
          server: { select: { ownerId: true, blockedWords: true } },
        },
      },
    },
  });
  if (!msg) return null;
  return msg;
}

type MsgContext = NonNullable<Awaited<ReturnType<typeof getContext>>>;

// 2026-12-13 連続スイープ 2341 #18: フォーラム初投稿 (スレッドの
// rootMessage) は作成時にタイトル＋本文でメンション通知が作られる。
// 編集・削除の宛先解決でもタイトルを前置し、タイトルだけのメンション
// 受信者が差分・掃除から漏れないようにする。
function mentionContentOf(msg: MsgContext, content: string): string {
  return msg.channel.threadOfId && msg.channel.rootMessageId === msg.id
    ? `${msg.channel.name}\n${content}`
    : content;
}

// 2026-12-15 日次スイープ #7: 編集・削除・ピン留めの冒頭で
// メンバーシップ＋canViewChannel を必須化する (リアクション route と
// 同型)。従来は確認が無く、サーバーを抜けた／閲覧権を剥奪された
// 投稿者が自分の旧メッセージを編集 (メンション通知の再発行込み)・
// 削除・ピン留めし続けられた。
async function getMemberView(msg: MsgContext, userId: string) {
  const isOwner = msg.channel.server.ownerId === userId;
  const member = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId, serverId: msg.channel.serverId } },
    include: { roles: { include: { role: true } } },
  });
  if (!member) return null;
  const roles = member.roles.map((r) => r.role);
  if (!canViewChannel(msg.channel, { isOwner, roles, serverMemberId: member.id })) return null;
  return { member, roles, isOwner };
}

type MemberView = NonNullable<Awaited<ReturnType<typeof getMemberView>>>;

// チャンネルごとの MANAGE_MESSAGES 上書き (拒否>許可>サーバー権限) を見る。
// 従来はサーバー権限のみの判定で、上書きで拒否されたメンバーが API 直叩きで
// 他人のメッセージを削除/ピン留めでき、逆に許可されたメンバーは 403 になっていた。
// 送信側 (POST) と同じ canManageMessagesInChannel を使う。
function canManageMessages(msg: MsgContext, view: MemberView) {
  return canManageMessagesInChannel(
    { allowedRoles: msg.channel.allowedRoles, allowedMembers: msg.channel.allowedMembers },
    { isOwner: view.isOwner, roles: view.roles, serverMemberId: view.member.id }
  );
}

// 内容の編集(投稿者のみ) or ピン留めの切り替え(投稿者・権限保持者・オーナー)
export async function PATCH(req: Request, context: { params: Promise<{ id: string; msgId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  // 2026-11-27 連続スイープ #22: 編集のたびにメンション通知が再発行されるため、
  // 作成と同じスロットル (8回/10秒) を編集にも付ける。
  if (isRateLimited(`channel-msg-edit:${session.user.id}`, 8, 10_000)) {
    return NextResponse.json({ error: "メッセージの編集間隔が短すぎます" }, { status: 429 });
  }

  const msg = await getContext(params.msgId);
  // 2026-12-14 連続スイープ 2341 #9: URL の channelId とメッセージの
  // 所属チャンネルが食い違う場合は 404。従来は検証が無く、別 channelId
  // で編集・削除するとメンション掃除が別チャンネル宛に走り、プレビュー・
  // 未読・赤バッジが残った (ピン留めの配信先も別チャンネルになっていた)。
  if (!msg || msg.channelId !== params.id) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  // 2026-12-15 日次スイープ #7: メンバーシップ＋閲覧権が無ければ
  // 編集・ピン留めとも不可。
  const view = await getMemberView(msg, session.user.id);
  if (!view) return NextResponse.json({ error: "アクセス権がありません" }, { status: 403 });

  // 2026-12-08 日次 #26: 巨大ボディをそのまま読まない（1MB 上限・413）。
  let body: any = null;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (!body || typeof body !== "object") return NextResponse.json({ error: "入力内容が不正です" }, { status: 400 });

  if (typeof body.pinned === "boolean") {
    const allowed = msg.userId === session.user.id || canManageMessages(msg, view);
    if (!allowed) return NextResponse.json({ error: "権限がありません" }, { status: 403 });
    // 2026-11-24 日次 #5: アーカイブ済みスレッドは読み取り専用。編集と同じく
    // ピン留めの付け外しもできない（従来はこの分岐が早期 return し素通りしていた）。
    if (msg.channel.archivedAt) {
      return NextResponse.json({ error: "このスレッドはアーカイブされています" }, { status: 403 });
    }
    // 日次 11-17 #16: ピン留めは 1 チャンネルにつき 50 件まで (Discord と同じ)。
    // 既にピン留め済みのメッセージの再設定は件数に含めない。
    // 2026-12-15 日次スイープ低優先: 件数判定と更新をチャンネル単位の
    // advisory lock 内で原子化する (従来は非原子で、並行ピン留めが
    // 全て 49 件時点の判定を通過して 50 件を超えられた)。
    let updated;
    try {
      updated = await prisma.$transaction(async (tx) => {
        if (body.pinned) {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"channel-pin:" + msg.channelId}))`;
          const current = await tx.channelMessage.findUnique({
            where: { id: params.msgId },
            select: { pinned: true, channelId: true },
          });
          if (!current || current.channelId !== params.id) throw new Error("PIN_NOT_FOUND");
          if (!current.pinned) {
            const pinnedCount = await tx.channelMessage.count({ where: { channelId: msg.channelId, pinned: true } });
            if (pinnedCount >= 50) throw new Error("PIN_LIMIT");
          }
        }
        return tx.channelMessage.update({ where: { id: params.msgId }, data: { pinned: body.pinned } });
      });
    } catch (e: any) {
      if (e?.message === "PIN_LIMIT") {
        return NextResponse.json({ error: "ピン留めは1チャンネルにつき50件までです" }, { status: 400 });
      }
      if (e?.message === "PIN_NOT_FOUND" || e?.code === "P2025") {
        return NextResponse.json({ error: "見つかりません" }, { status: 404 });
      }
      throw e;
    }
    // 2026-11-23 RT-P0-1: ピン留め切替を他クライアントへライブ配信する。
    pushChannelMessageEdited(updated, params.id);
    return NextResponse.json(updated);
  }

  if (msg.userId !== session.user.id) return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  // 日次 11-17 #15: アーカイブ済みスレッドのメッセージは編集できない (読むだけ)。
  // POST 側の B-49 と同じ禁止。
  if (msg.channel.archivedAt) {
    return NextResponse.json({ error: "このスレッドはアーカイブされています" }, { status: 403 });
  }
  if (typeof body.content !== "string" || !body.content.trim()) return NextResponse.json({ error: "内容が空です" }, { status: 400 });
  const parsedContent = dmSchema.safeParse(body.content);
  if (!parsedContent.success) return NextResponse.json({ error: "入力内容が不正です" }, { status: 400 });
  const content = parsedContent.data;

  // 2026-12-13 日次 #12: 編集でも通常送信 (messages/route.ts) と同じ
  // タイムアウト・ブロックワード・全体メンション制限を通す。従来は
  // 編集で全て迂回でき、@everyone を後付けして全体通知を連打できた。
  {
    const serverId = msg.channel.serverId;
    const isOwner = view.isOwner;
    // 2026-12-15 日次スイープ #7: member は冒頭の getMemberView で
    // 必須化済み (従来は member null でもタイムアウト判定を素通りした)。
    const member = view.member;
    if (member.timeoutUntil && new Date(member.timeoutUntil) > new Date()) {
      return NextResponse.json({ error: "タイムアウト中はメッセージを送信できません" }, { status: 403 });
    }
    const roles = view.roles;
    const bypass = isOwner || hasServerPermission("MANAGE_MESSAGES", { isOwner: false, roles });
    if (!bypass && msg.channel.server.blockedWords?.length && findBlockedWord(content, msg.channel.server.blockedWords)) {
      return NextResponse.json({ error: "このサーバーでは使用できない言葉が含まれています" }, { status: 403 });
    }
    // 全体メンションは「増えた分」だけ制限する。既に含まれていた
    // @everyone/@here を残すだけの編集は二重カウントしない。
    const usesSpecial = (text: string) => {
      const lower = text.toLowerCase();
      return {
        everyone: /(^|[^a-z0-9_])@everyone(?![a-z0-9_])/.test(lower),
        here: /(^|[^a-z0-9_])@here(?![a-z0-9_])/.test(lower),
      };
    };
    const before = usesSpecial(msg.content);
    const after = usesSpecial(content);
    const specialAdded = (after.everyone && !before.everyone) || (after.here && !before.here);
    if (
      specialAdded &&
      (await canUseSpecialMention(serverId, session.user.id, msg.channel.server.ownerId)) &&
      isRateLimited(`special-mention:${serverId}:${session.user.id}`, 5, 10 * 60_000)
    ) {
      return NextResponse.json({ error: "全体メンションは10分に5回までです。少し待ってください" }, { status: 429 });
    }
  }

  // 2026-12-13 連続スイープ 1541 #9: 旧本文を条件にした CAS で並行編集を
  // 直列化する。両方が同じ旧本文から差分計算するとメンション通知が
  // 二重化していた (作成側の冪等化と合わせて防ぐ)。
  const cas = await prisma.channelMessage.updateMany({
    where: { id: params.msgId, content: msg.content },
    data: { content, editedAt: new Date() },
  });
  if (cas.count === 0) {
    return NextResponse.json({ error: "他の場所で編集されました。最新の内容を確認してから再度編集してください" }, { status: 409 });
  }
  const updated = await prisma.channelMessage.findUnique({ where: { id: params.msgId } });
  if (!updated) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  // 2026-11-23 設定班 0741 #3: 編集でメンションが増減したら通知に反映する。
  // 減った分は掃除し、増えた分だけ新規通知する (変わらない分は二重通知しない)。
  // 返信先は編集前後で同じため、両方の集合に入り差分から消える。
  try {
    const replyToUserId = msg.replyToId
      ? (await prisma.channelMessage.findUnique({ where: { id: msg.replyToId }, select: { userId: true } }))?.userId ?? null
      : null;
    const base = { channelId: params.id, serverId: msg.channel.serverId, actorId: msg.userId, messageId: params.msgId, replyToUserId, messageCreatedAt: msg.createdAt };
    const oldContent = mentionContentOf(msg, msg.content);
    const newContent = mentionContentOf(msg, content);
    // 2026-12-13 連続スイープ 2341 #20: 差分は 20 人上限を掛ける前の
    // 集合で取る。上限後の集合で比べると、上限境界をまたぐ編集で
    // まだメンションされている人の通知が消えたり、境界の外から入った
    // 人へ新規 Push が出たりしていた。追加通知は新本文の上限内
    // (先頭 20 人) に入った分だけに絞る。
    const [oldIds, newIds, newCappedIds] = await Promise.all([
      resolveChannelMentionRecipientIds({ ...base, content: oldContent }, { uncapped: true }),
      resolveChannelMentionRecipientIds({ ...base, content: newContent }, { uncapped: true }),
      resolveChannelMentionRecipientIds({ ...base, content: newContent }),
    ]);
    const oldSet = new Set(oldIds);
    const newSet = new Set(newIds);
    const newCappedSet = new Set(newCappedIds);
    const removed = oldIds.filter((id) => !newSet.has(id));
    const added = newIds.filter((id) => !oldSet.has(id) && newCappedSet.has(id));
    if (removed.length > 0) {
      await removeChannelMessageMentions({ ...base, content: oldContent, recipientIds: removed }).catch(() => null);
    }
    if (added.length > 0) {
      await notifyChannelMentions({ ...base, content: newContent, recipientIds: added }).catch(() => null);
    }
    // 2026-12-10 連続スイープ 1541 #9: 宛先が変わらない受信者の既存行の
    // preview も新しい文面に書き換える (増減だけでは古い文面が残る)。
    const unchanged = oldIds.filter((id) => newSet.has(id));
    if (unchanged.length > 0) {
      await updateChannelMessageMentionPreviews({ ...base, content: newContent, recipientIds: unchanged }).catch(() => null);
    }
  } catch {
    // メンション差分の失敗で編集自体を失敗させない。
  }
  // 2026-11-23 RT-P0-1: 内容編集を他クライアントへライブ配信する。
  pushChannelMessageEdited(updated, params.id);
  return NextResponse.json(updated);
}

// 削除(投稿者・MANAGE_MESSAGES権限保持者・オーナー)
export async function DELETE(_: Request, context: { params: Promise<{ id: string; msgId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-11 連続スイープ 0941 #3: PATCH と同じ 8回/10秒のバケット (編集・削除の往復をまとめて制限)。
  if (isRateLimited(`channel-msg-edit:${session.user.id}`, 8, 10_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }

  const msg = await getContext(params.msgId);
  // 2026-12-14 連続スイープ 2341 #9: PATCH と同じ channelId 一致確認。
  if (!msg || msg.channelId !== params.id) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  // 2026-12-15 日次スイープ #7: メンバーシップ＋閲覧権が無ければ削除不可。
  const view = await getMemberView(msg, session.user.id);
  if (!view) return NextResponse.json({ error: "アクセス権がありません" }, { status: 403 });

  const allowed = msg.userId === session.user.id || canManageMessages(msg, view);
  if (!allowed) return NextResponse.json({ error: "権限がありません" }, { status: 403 });

  // 2026-11-24 日次 #5: アーカイブ済みスレッドのメッセージは削除できない（編集と同じ禁止）。
  if (msg.channel.archivedAt) {
    return NextResponse.json({ error: "このスレッドはアーカイブされています" }, { status: 403 });
  }

  // 2026-11-23 設定班 0741 #3: 削除前にメンション宛先を求め、削除後に
  // そのメンション通知を掃除する (preview null 化 + MentionReadState 減算)。
  // 削除してからでは本文から宛先が求められないため、削除前に解決しておく。
  let deleteMentionCtx: { channelId: string; serverId: string; actorId: string; content: string; messageId: string; replyToUserId: string | null; messageCreatedAt: Date } | null = null;
  try {
    const replyToUserId = msg.replyToId
      ? (await prisma.channelMessage.findUnique({ where: { id: msg.replyToId }, select: { userId: true } }))?.userId ?? null
      : null;
    deleteMentionCtx = { channelId: params.id, serverId: msg.channel.serverId, actorId: msg.userId, content: mentionContentOf(msg, msg.content), messageId: params.msgId, replyToUserId, messageCreatedAt: msg.createdAt };
  } catch {
    deleteMentionCtx = null;
  }

  await prisma.channelMessage.delete({ where: { id: params.msgId } });
  if (deleteMentionCtx) {
    await removeChannelMessageMentions(deleteMentionCtx).catch(() => null);
  }
  // 2026-11-23 RT-P0-1: 削除を他クライアントへライブ配信する。
  pushChannelMessageDeleted(params.id, params.msgId);
  return NextResponse.json({ ok: true });
}
