import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { hasServerPermission, canViewChannel, canSendInChannel } from "@/lib/permissions";
import { isRateLimited } from "@/lib/rateLimit";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { safeText } from "@/lib/validation";
import { checkVerificationLevel, findBlockedWord } from "@/lib/serverSafety";
import { notifyChannelMentions, notifyPlainChannelMessage } from "@/lib/channelMentions";
import { canUseSpecialMention, getChannelAudience } from "@/lib/channelAudience";
import { createWithSlowmode, slowmodeRemainSeconds } from "@/lib/channelSlowmode";
import { pushChannelMessage, pushUnreadChanged } from "@/lib/realtimeNotify";

// スレッド（B-49）。スレッドは Channel 行そのもの（threadOfId 付き）で、
// メッセージ基盤は通常チャンネルと共通。
async function getParent(serverId: string, channelId: string, userId: string) {
  const server = await prisma.server.findUnique({ where: { id: serverId } });
  if (!server) return { error: "見つかりません", status: 404 } as const;
  const channel = await prisma.channel.findUnique({
    where: { id: channelId },
    include: { allowedRoles: true, allowedMembers: true },
  });
  if (!channel || channel.serverId !== serverId) return { error: "見つかりません", status: 404 } as const;
  if (channel.threadOfId) return { error: "スレッドの中にスレッドは作れません" , status: 400 } as const;
  if (channel.type !== "text" && channel.type !== "forum") {
    return { error: "テキストチャンネルにのみ作成できます", status: 400 } as const;
  }
  const isOwner = server.ownerId === userId;
  const member = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId, serverId } },
    include: { roles: { include: { role: true } } },
  });
  if (!member) return { error: "このサーバーのメンバーではありません", status: 403 } as const;
  const myRoles = member.roles.map((r) => r.role);
  if (!canViewChannel(channel, { isOwner, roles: myRoles, serverMemberId: member.id })) {
    return { error: "権限がありません", status: 403 } as const;
  }
  return { server, channel, member, myRoles, isOwner } as const;
}

const rootMessageSelect = {
  id: true,
  content: true,
  createdAt: true,
  user: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
} as const;

export async function GET(req: Request, context: { params: Promise<{ id: string; channelId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-15 連続スイープ 0141 #12: GET に 30回/分の RL (認可DBより前)。
  if (isRateLimited(`thread-list:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const parent = await getParent(params.id, params.channelId, session.user.id);
  if ("error" in parent) return NextResponse.json({ error: parent.error }, { status: parent.status });
  // 2026-12-08 日次 #16: ページングなしで全件返していた。50 件ずつ＋ hasMore。
  // 2026-12-15 連続スイープ 0141 #12: offset=1e21 級は OFFSET 範囲エラーで
  // 500 になる恐れがあるため 1万にクランプする。
  const offsetRaw = Number(new URL(req.url).searchParams.get("offset") || "0");
  const offset = Number.isFinite(offsetRaw) && offsetRaw > 0 ? Math.min(10000, Math.floor(offsetRaw)) : 0;
  const threads = await prisma.channel.findMany({
    where: { serverId: params.id, threadOfId: params.channelId },
    orderBy: [{ archivedAt: "asc" }, { createdAt: "desc" }],
    skip: offset,
    take: 51,
    include: {
      rootMessage: { select: rootMessageSelect },
      _count: { select: { messages: true } },
      messages: { orderBy: { createdAt: "desc" }, take: 1, select: { createdAt: true } },
    },
  });
  return NextResponse.json({
    threads: threads.slice(0, 50).map((t) => ({
      id: t.id,
      name: t.name,
      createdAt: t.createdAt,
      archivedAt: t.archivedAt,
      createdById: t.createdById,
      rootMessage: t.rootMessage,
      messageCount: t._count.messages,
      lastMessageAt: t.messages[0]?.createdAt || null,
    })),
    hasMore: threads.length > 50,
  });
}

export async function POST(req: Request, context: { params: Promise<{ id: string; channelId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const parent = await getParent(params.id, params.channelId, session.user.id);
  if ("error" in parent) return NextResponse.json({ error: parent.error }, { status: parent.status });
  // #14: 通常のメッセージ送信と同じゲートを通す（閲覧権限は getParent で確認済み）。
  // B-52: チャンネルごとの送信上書き（拒否されると作成できない）。
  if (!canSendInChannel(parent.channel, { isOwner: parent.isOwner, roles: parent.myRoles, serverMemberId: parent.member.id })) {
    return NextResponse.json({ error: "このチャンネルでは投稿できません" }, { status: 403 });
  }
  // 2026-12-15 日次スイープ #9: お知らせチャンネルでは MANAGE_MESSAGES
  // 保持者 (オーナー含む) のみスレッドを作成できる。従来は一般メンバーが
  // スレッドを作って自由投稿でき、親へシステムメッセージも投稿されるため
  // 告知制限 (messages/route.ts) の迂回になっていた。
  if (
    parent.channel.isAnnouncement &&
    !hasServerPermission("MANAGE_MESSAGES", { isOwner: parent.isOwner, roles: parent.myRoles })
  ) {
    return NextResponse.json({ error: "お知らせチャンネルでは管理者のみスレッドを作成できます" }, { status: 403 });
  }
  if (parent.member.timeoutUntil && new Date(parent.member.timeoutUntil) > new Date()) {
    return NextResponse.json({ error: "タイムアウト中はスレッドを作成できません" }, { status: 403 });
  }
  // 安全設定: 認証レベル (B-14)。オーナーとサイト管理者は免除。
  const account = await prisma.user.findUnique({ where: { id: session.user.id }, select: { createdAt: true, isAdmin: true } });
  if (account && parent.server.ownerId !== session.user.id && !account.isAdmin && parent.member.joinedAt) {
    const check = checkVerificationLevel(parent.server.verificationLevel, account.createdAt, parent.member.joinedAt);
    if (!check.ok) return NextResponse.json({ error: check.reason }, { status: 403 });
  }
  if (isRateLimited(`thread-create:${session.user.id}`, 5, 60_000)) {
    return NextResponse.json({ error: "スレッドの作成間隔が短すぎます" }, { status: 429 });
  }
  // 安全設定: ブロックワード (B-14)。オーナーとメッセージ管理権限者は免除。
  const bypassBlockedWords = parent.isOwner || hasServerPermission("MANAGE_MESSAGES", { isOwner: false, roles: parent.myRoles });
  let parsedBody;
  try {
    parsedBody = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (!parsedBody || typeof parsedBody !== "object" || Array.isArray(parsedBody)) {
    return NextResponse.json({ error: "入力内容が不正です" }, { status: 400 });
  }
  const body = parsedBody as Record<string, unknown>;
  // B-51: フォーラムチャンネルではタイトル＋本文で新規投稿（スレッド）を作る。
  if (parent.channel.type === "forum") {
    const title = String(body.title || "").trim().slice(0, 100);
    const postBody = String(body.body || "").trim().slice(0, 2000);
    if (!title) return NextResponse.json({ error: "タイトルを入力してください" }, { status: 400 });
    if (!postBody) return NextResponse.json({ error: "本文を入力してください" }, { status: 400 });
    if (!safeText(100).safeParse(title).success) return NextResponse.json({ error: "タイトルに使用できない文字が含まれています" }, { status: 400 });
    if (!safeText(2000).safeParse(postBody).success) return NextResponse.json({ error: "本文に使用できない文字が含まれています" }, { status: 400 });
    if (!bypassBlockedWords && (findBlockedWord(title, parent.server.blockedWords) || findBlockedWord(postBody, parent.server.blockedWords))) {
      return NextResponse.json({ error: "このサーバーでは使用できない言葉が含まれています" }, { status: 403 });
    }
    // 2026-12-15 日次スイープ #10: フォーラム投稿にも通常送信と同じ
    // スローモード＋全体メンション制限を通す。従来はどちらも無く、
    // スローモード6時間のフォーラムでも @everyone を連打できた。
    // スローモードの起点は「親フォーラム配下で最後に自分が作った投稿」
    // (スレッド作成時刻)。免除は通常送信と同じオーナー／
    // MANAGE_MESSAGES 保持者。
    const forumSlowmodeSeconds = parent.channel.slowmodeSeconds ?? 0;
    const forumSlowmodeBypass =
      parent.isOwner || hasServerPermission("MANAGE_MESSAGES", { isOwner: false, roles: parent.myRoles });
    const findLastForumPostAt = async (client: any): Promise<Date | null> => {
      const last = await client.channel.findFirst({
        where: { threadOfId: params.channelId, createdById: session.user.id },
        orderBy: { createdAt: "desc" },
        select: { createdAt: true },
      });
      return last?.createdAt ?? null;
    };
    if (forumSlowmodeSeconds > 0 && !forumSlowmodeBypass) {
      const lastAt = await findLastForumPostAt(prisma);
      if (lastAt) {
        const remain = slowmodeRemainSeconds(forumSlowmodeSeconds, lastAt);
        if (remain > 0) return NextResponse.json({ error: `スローモード中です。あと${remain}秒待ってください` }, { status: 429 });
      }
    }
    // 全体メンションは通常送信と同じバケット (サーバー・送信者ごとに
    // 10分に5回)。タイトル＋本文が通知対象のため両方を見る。
    {
      const rlLower = `${title}\n${postBody}`.toLowerCase();
      const rlUsesSpecial =
        /(^|[^a-z0-9_])@everyone(?![a-z0-9_])/.test(rlLower) || /(^|[^a-z0-9_])@here(?![a-z0-9_])/.test(rlLower);
      if (
        rlUsesSpecial &&
        (await canUseSpecialMention(params.id, session.user.id, parent.server.ownerId)) &&
        isRateLimited(`special-mention:${params.id}:${session.user.id}`, 5, 10 * 60_000)
      ) {
        return NextResponse.json({ error: "全体メンションは10分に5回までです。少し待ってください" }, { status: 429 });
      }
    }
    const createForumPost = async (client: any) => {
      const thread = await client.channel.create({
        data: {
          serverId: params.id,
          name: title,
          type: "text",
          categoryId: null,
          position: 0,
          threadOfId: params.channelId,
          createdById: session.user.id,
          // 2026-11-24 日次 #1: 親チャンネルの非公開設定を継承する。
          // 指定しないと既定の公開行になり、非公開チャンネル内の投稿が
          // 全サーバーメンバーに丸見えになる。
          isPrivate: parent.channel.isPrivate,
          // 2026-12-15 日次スイープ #10: 投稿内の返信にもフォーラムの
          // スローモードを効かせるため継承する (従来は既定0で返信が
          // 無制限だった)。
          slowmodeSeconds: forumSlowmodeSeconds,
          allowedRoles: parent.channel.allowedRoles.length
            ? { create: parent.channel.allowedRoles.map((r) => ({ roleId: r.roleId, canView: r.canView, allow: r.allow, deny: r.deny })) }
            : undefined,
          allowedMembers: parent.channel.allowedMembers.length
            ? { create: parent.channel.allowedMembers.map((m) => ({ serverMemberId: m.serverMemberId, canView: m.canView, allow: m.allow, deny: m.deny })) }
            : undefined,
        },
      });
      const firstMessage = await client.channelMessage.create({
        data: { channelId: thread.id, userId: session.user.id, content: postBody },
        select: rootMessageSelect,
      });
      await client.channel.update({ where: { id: thread.id }, data: { rootMessageId: firstMessage.id } });
      return { thread, firstMessage };
    };
    // 2026-12-15 日次スイープ低優先: スローモード対象時は判定と作成を
    // advisory lock 内で原子化する。それ以外もスレッド＋初投稿＋
    // rootMessageId を1トランザクションにし、途中失敗で空スレッドを
    // 残さない。
    let thread: any;
    let firstMessage: any;
    if (forumSlowmodeSeconds > 0 && !forumSlowmodeBypass) {
      const outcome = await createWithSlowmode({
        channelId: params.channelId,
        userId: session.user.id,
        slowmodeSeconds: forumSlowmodeSeconds,
        findLastAt: findLastForumPostAt,
        create: createForumPost,
      });
      if (outcome.ok === false) {
        return NextResponse.json({ error: `スローモード中です。あと${outcome.remain}秒待ってください` }, { status: 429 });
      }
      ({ thread, firstMessage } = outcome.value);
    } else {
      ({ thread, firstMessage } = await prisma.$transaction((tx) => createForumPost(tx)));
    }
    // 2026-12-13 連続スイープ 1541 #8: フォーラム初投稿も通常送信と同じく
    // メンション通知・平文バナー・未読更新を送る (従来は一切無かった)。
    // タイトルもメンション抽出対象に含める。
    try {
      const notifyContent = `${title}\n${postBody}`;
      const mentionedIds = await notifyChannelMentions({
        channelId: thread.id, serverId: params.id, actorId: session.user.id,
        content: notifyContent, messageId: firstMessage.id,
      }).catch(() => [] as string[]);
      await notifyPlainChannelMessage({
        channelId: thread.id, serverId: params.id, actorId: session.user.id,
        content: notifyContent, messageId: firstMessage.id, excludeIds: mentionedIds,
      }).catch(() => null);
      const audience = await getChannelAudience(thread.id).catch(() => null);
      if (audience) {
        pushUnreadChanged(audience.memberUserIds.filter((id) => id !== session.user.id), {
          kind: "channel", channelId: thread.id, serverId: params.id,
        });
      }
      pushChannelMessage({ ...firstMessage, channelId: thread.id, reactions: [] as any[] }, thread.id);
    } catch {
      // 通知の失敗で投稿自体を失敗させない。
    }
    return NextResponse.json({
      id: thread.id,
      name: thread.name,
      createdAt: thread.createdAt,
      archivedAt: null,
      createdById: thread.createdById,
      rootMessage: firstMessage,
      messageCount: 1,
      lastMessageAt: thread.createdAt,
    }, { status: 201 });
  }
  const messageId = String(body.messageId || "");
  const message = await prisma.channelMessage.findUnique({
    where: { id: messageId },
    select: { id: true, channelId: true, content: true, isSystem: true },
  });
  if (!message || message.channelId !== params.channelId) {
    return NextResponse.json({ error: "メッセージが見つかりません" }, { status: 404 });
  }
  if (message.isSystem) {
    return NextResponse.json({ error: "システムメッセージからは作成できません" }, { status: 400 });
  }
  const rawName = String(body.name || "").trim().slice(0, 100);
  let name: string;
  if (rawName) {
    if (!safeText(100).safeParse(rawName).success) return NextResponse.json({ error: "スレッド名に使用できない文字が含まれています" }, { status: 400 });
    if (!bypassBlockedWords && findBlockedWord(rawName, parent.server.blockedWords)) {
      return NextResponse.json({ error: "このサーバーでは使用できない言葉が含まれています" }, { status: 403 });
    }
    name = rawName;
  } else {
    // 元メッセージの本文から付ける名前は、メッセージ作成時に検証済みのため再検証しない。
    name = message.content.trim().slice(0, 40) || "スレッド";
  }
  // #19: 同じ元メッセージのスレッドが既にあれば新規作成せずそれを返す。
  // 2026-12-15 日次スイープ低優先: 確認と作成を元メッセージ単位の
  // advisory lock 内で原子化する (従来は非原子で、並行作成が両方
  // 「既存なし」を見てスレッドが重複した)。
  const findExisting = (client: any) =>
    client.channel.findFirst({
      where: { threadOfId: params.channelId, rootMessageId: message.id },
      include: {
        rootMessage: { select: rootMessageSelect },
        _count: { select: { messages: true } },
        messages: { orderBy: { createdAt: "desc" }, take: 1, select: { createdAt: true } },
      },
    });
  const existingResponse = (existing: any) =>
    NextResponse.json({
      id: existing.id,
      name: existing.name,
      createdAt: existing.createdAt,
      archivedAt: existing.archivedAt,
      createdById: existing.createdById,
      rootMessage: existing.rootMessage,
      messageCount: existing._count.messages,
      lastMessageAt: existing.messages[0]?.createdAt || null,
    });
  const existing = await findExisting(prisma);
  if (existing) return existingResponse(existing);
  const outcome = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"thread-create:" + message.id}))`;
    const raced = await findExisting(tx);
    if (raced) return { existing: raced, thread: null as any };
    const thread = await tx.channel.create({
      data: {
        serverId: params.id,
        name,
        type: "text",
        categoryId: null,
        position: 0,
        threadOfId: params.channelId,
        rootMessageId: message.id,
        createdById: session.user.id,
        // 2026-11-24 日次 #1: 親チャンネルの非公開設定を継承する（フォーラム投稿と同じ）。
        isPrivate: parent.channel.isPrivate,
        allowedRoles: parent.channel.allowedRoles.length
          ? { create: parent.channel.allowedRoles.map((r) => ({ roleId: r.roleId, canView: r.canView, allow: r.allow, deny: r.deny })) }
          : undefined,
        allowedMembers: parent.channel.allowedMembers.length
          ? { create: parent.channel.allowedMembers.map((m) => ({ serverMemberId: m.serverMemberId, canView: m.canView, allow: m.allow, deny: m.deny })) }
          : undefined,
      },
    });
    // スレッド内と親チャンネルに作成の記録を残す（Discord と同じ）。
    await tx.channelMessage.createMany({
      data: [
        { channelId: thread.id, userId: session.user.id, content: "スレッドを作成しました", isSystem: true },
        { channelId: params.channelId, userId: session.user.id, content: `スレッド「${name}」を作成しました`, isSystem: true },
      ],
    });
    return { existing: null as any, thread };
  });
  if (outcome.existing) return existingResponse(outcome.existing);
  const thread = outcome.thread;
  const rootMessage = await prisma.channelMessage.findUnique({ where: { id: message.id }, select: rootMessageSelect });
  return NextResponse.json({
    id: thread.id,
    name: thread.name,
    createdAt: thread.createdAt,
    archivedAt: null,
    createdById: thread.createdById,
    rootMessage,
    messageCount: 1,
    lastMessageAt: thread.createdAt,
  }, { status: 201 });
}
