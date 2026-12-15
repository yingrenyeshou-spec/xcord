import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { logAudit } from "@/lib/auditLog";
import { hasServerPermission, canViewChannel } from "@/lib/permissions";
import { pushServerEvent, pushUserEvent } from "@/lib/realtimeNotify";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { safeText } from "@/lib/validation";
import { isAllowedPostImageUrl } from "@/lib/imagekitUrl";
import { isRateLimited } from "@/lib/rateLimit";
import { clearHands } from "@/lib/stageHands";

// ページング用クエリの解析。未指定なら undefined。
// 2026-12-13: 未指定時の既定 take。クライアントはメンバー50人超の
// サーバーで全メンバー取得のためクエリ無しでも呼ぶ (メンション候補・
// 権限判定用) ため、通常のサーバーでは全件返る値にする。スレッドも同様。
const DEFAULT_MEMBERS_TAKE = 1000;
const DEFAULT_THREADS_TAKE = 500;
function parsePagingParam(raw: string | null, max: number): number | undefined {
  if (raw === null) return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return undefined;
  return Math.min(Math.floor(n), max);
}

export async function GET(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-13: 重い include 取得の前に 30回/分のレート制限を付ける。
  if (isRateLimited(`server:get:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  // 2026-12-13: メンバー確認を重い include 取得より先に行う。
  // 非メンバーに全メンバー・全チャンネルを DB から引かせない。
  // 404 (不存在) と 403 (非メンバー) の区別は従来通り保つため、
  // 存在確認は軽い select で先に行う。
  const serverMeta = await prisma.server.findUnique({
    where: { id: params.id },
    select: { id: true },
  });
  if (!serverMeta) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  // メンバー確認はページング窓の外で別クエリ (userId_serverId) で行う
  // (2026-12-06 日次スイープ #1。窓の中から本人を探すと 51人目以降に
  // 参加した正規メンバーが 403 になっていた)。
  const me = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId: session.user.id, serverId: params.id } },
    include: { roles: { include: { role: true } } },
  });
  if (!me) return NextResponse.json({ error: "このサーバーのメンバーではありません" }, { status: 403 });

  // #32: メンバー・スレッドのページング (クエリ無指定時は既定上限まで)。
  const query = new URL(req.url).searchParams;
  const membersLimit = parsePagingParam(query.get("membersLimit"), 500);
  const membersOffset = parsePagingParam(query.get("membersOffset"), 100000);
  const threadsLimit = parsePagingParam(query.get("threadsLimit"), 500);
  const threadsOffset = parsePagingParam(query.get("threadsOffset"), 100000);
  const paginating =
    membersLimit !== undefined || membersOffset !== undefined ||
    threadsLimit !== undefined || threadsOffset !== undefined;

  const server = await prisma.server.findUnique({
    where: { id: params.id },
    include: {
      channels: {
        orderBy: [{ position: "asc" }, { createdAt: "asc" }],
        include: { allowedRoles: true, allowedMembers: true },
      },
      categories: { orderBy: { position: "asc" } },
      members: {
        take: membersLimit ?? DEFAULT_MEMBERS_TAKE,
        skip: membersOffset ?? 0,
        orderBy: { joinedAt: "asc" as const },
        include: {
          user: { select: { id: true, username: true, displayName: true, avatarUrl: true, bannerUrl: true, accentColor: true, customStatus: true, avatarDecoration: true, badges: true, isAdmin: true, isBot: true, createdAt: true, bio: true } },
          roles: { include: { role: true } },
        },
      },
      roles: { orderBy: { position: "desc" } },
    },
  });
  if (!server) return NextResponse.json({ error: "見つかりません" }, { status: 404 });

  const shapedMembers = server.members.map((m) => ({ ...m, roles: m.roles.map((mr) => mr.role) }));
  const isOwner = server.ownerId === session.user.id;
  const myRoles = me.roles.map((r) => r.role);

  // 非公開チャンネルは、閲覧権限のないメンバーには一覧にも出さない(存在自体を隠す)
  // スレッド（B-49）はサイドバーの一覧には出さない。別キー threads で返す。
  const visibleChannels = server.channels.filter((c) =>
    !c.threadOfId && canViewChannel(c, { isOwner, roles: myRoles, serverMemberId: me.id })
  );
  const threads = await prisma.channel.findMany({
    where: { serverId: params.id, threadOfId: { not: null } },
    orderBy: [{ archivedAt: "asc" }, { createdAt: "desc" }],
    take: threadsLimit ?? DEFAULT_THREADS_TAKE,
    skip: threadsOffset ?? 0,
    include: {
      allowedRoles: true,
      allowedMembers: true,
      rootMessage: {
        select: {
          id: true, content: true, createdAt: true,
          user: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
        },
      },
    },
  });
  const visibleThreads = threads.filter((c) =>
    canViewChannel(c, { isOwner, roles: myRoles, serverMemberId: me.id })
  );

  // 閲覧できるチャンネルが 0 件でも、チャンネル自体は存在する場合がある。
  // 概要ページで文言を分けるため、非スレッドの総数を返す（フィルタ前）。
  const totalChannels = await prisma.channel.count({ where: { serverId: params.id, threadOfId: null } });

  // ページング指定時と、既定上限で頭打ちになった可能性があるときは
  // 総件数も返す (クライアントの「もっと見る」判定用)。
  const needsTotals =
    paginating || server.members.length >= DEFAULT_MEMBERS_TAKE || threads.length >= DEFAULT_THREADS_TAKE;
  const totals = needsTotals
    ? {
        membersTotal: await prisma.serverMember.count({ where: { serverId: params.id } }),
        threadsTotal: await prisma.channel.count({ where: { serverId: params.id, threadOfId: { not: null } } }),
      }
    : {};

  // 2026-12-15 日次 #3: inviteCode / blockedWords はオーナーまたは
  // MANAGE_SERVER 保持者にだけ返す (一覧・発見と同型。一般メンバーが
  // 詳細を叩くだけで恒久招待コードとブロックワード一覧を取れた)。
  const { inviteCode, blockedWords, ...serverPublic } = server;
  const canSeeSettings = isOwner || hasServerPermission("MANAGE_SERVER", { isOwner: false, roles: myRoles });
  return NextResponse.json({
    ...serverPublic,
    ...(canSeeSettings ? { inviteCode, blockedWords } : {}),
    channels: visibleChannels, threads: visibleThreads, members: shapedMembers, totalChannels, ...totals,
  });
}

// サーバー設定の変更(名前・アイコン・説明・公開設定。オーナー、またはMANAGE_SERVER権限を持つメンバー)
export async function PATCH(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-15 連続スイープ 0141 #11: RL を認証直後へ前倒し (従来は認可DB・
  // ボディ解析の後で、連打が重処理を無制限に叩けた。失敗試行も数える)。
  // #31: サーバー設定 PATCH の連打を防ぐ (ユーザー単位 10回/分)。
  if (isRateLimited(`server:update:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "設定の変更回数が多すぎます。少し待ってください" }, { status: 429 });
  }

  const server = await prisma.server.findUnique({ where: { id: params.id } });
  if (!server) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (server.ownerId !== session.user.id) {
    const member = await prisma.serverMember.findUnique({
      where: { userId_serverId: { userId: session.user.id, serverId: params.id } },
      include: { roles: { include: { role: true } } },
    });
    const roles = member?.roles.map((r) => r.role) || [];
    if (!hasServerPermission("MANAGE_SERVER", { isOwner: false, roles })) {
      return NextResponse.json({ error: "設定を変更する権限がありません" }, { status: 403 });
    }
  }

  let body: any;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (!body) return NextResponse.json({ error: "リクエストの形式が不正です" }, { status: 400 });
  const data: any = {};
  if (typeof body.isPublic === "boolean") data.isPublic = body.isPublic;
  if (typeof body.verificationLevel === "string") {
    if (!["none", "low", "medium", "high", "very_high"].includes(body.verificationLevel)) {
      return NextResponse.json({ error: "認証レベルが不正です" }, { status: 400 });
    }
    data.verificationLevel = body.verificationLevel;
  }
  if (Array.isArray(body.blockedWords)) {
    const words = body.blockedWords
      .filter((w: unknown) => typeof w === "string")
      .map((w: string) => w.trim().slice(0, 100))
      .filter(Boolean)
      .slice(0, 50);
    // #26: ブロックワード各要素にも制御文字チェックを入れる。
    if (words.some((w: string) => !safeText(100).safeParse(w).success)) {
      return NextResponse.json({ error: "ブロックワードに制御文字は使用できません" }, { status: 400 });
    }
    data.blockedWords = words;
  }
  if (typeof body.name === "string") {
    const name = body.name.slice(0, 50).trim();
    if (!name) return NextResponse.json({ error: "名前は必須です" }, { status: 400 });
    if (!safeText(50).safeParse(name).success) {
      return NextResponse.json({ error: "サーバー名に制御文字は使用できません" }, { status: 400 });
    }
    data.name = name;
  }
  // #26: description・welcomeMessage に制御文字チェック、iconUrl・bannerUrl に URL 形式チェックを追加する。
  if (typeof body.description === "string") {
    const description = body.description.slice(0, 200);
    if (description.trim() && !safeText(200).safeParse(description).success) {
      return NextResponse.json({ error: "説明に制御文字は使用できません" }, { status: 400 });
    }
    data.description = description.trim() || null;
  }
  // B1 (2026-11-21 01:41 #3): iconUrl・bannerUrl も投稿画像と同じ allowlist で弾く。
  if (typeof body.iconUrl === "string") {
    const iconUrl = body.iconUrl.trim();
    if (iconUrl && !isAllowedPostImageUrl(iconUrl)) {
      return NextResponse.json({ error: "アイコンはアップロードした画像を指定してください" }, { status: 400 });
    }
    data.iconUrl = iconUrl || null;
  }
  if (typeof body.bannerUrl === "string") {
    const bannerUrl = body.bannerUrl.trim();
    if (bannerUrl && !isAllowedPostImageUrl(bannerUrl)) {
      return NextResponse.json({ error: "バナーはアップロードした画像を指定してください" }, { status: 400 });
    }
    data.bannerUrl = bannerUrl || null;
  }
  if (typeof body.welcomeEnabled === "boolean") data.welcomeEnabled = body.welcomeEnabled;
  if (typeof body.welcomeMessage === "string") {
    const welcomeMessage = body.welcomeMessage.slice(0, 500);
    if (welcomeMessage.trim() && !safeText(500).safeParse(welcomeMessage).success) {
      return NextResponse.json({ error: "ウェルカムメッセージに制御文字は使用できません" }, { status: 400 });
    }
    data.welcomeMessage = welcomeMessage.trim() || null;
  }
  if (typeof body.welcomeChannelId === "string" || body.welcomeChannelId === null) {
    if (body.welcomeChannelId) {
      const channel = await prisma.channel.findFirst({
        where: { id: body.welcomeChannelId, serverId: params.id, type: "text" },
        select: { id: true },
      });
      if (!channel) return NextResponse.json({ error: "送信先チャンネルが見つかりません" }, { status: 400 });
    }
    data.welcomeChannelId = body.welcomeChannelId || null;
  }

  // AIチャンネル設定
  if (typeof body.aiEnabled === "boolean") data.aiEnabled = body.aiEnabled;
  if (typeof body.aiAutoReplyAll === "boolean") data.aiAutoReplyAll = body.aiAutoReplyAll;
  if (typeof body.aiProvider === "string") {
    if (!["openrouter", "gemini", "groq"].includes(body.aiProvider)) {
      return NextResponse.json({ error: "AIプロバイダーが不正です" }, { status: 400 });
    }
    data.aiProvider = body.aiProvider;
  }
  if (typeof body.aiChannelId === "string" || body.aiChannelId === null) {
    if (body.aiChannelId) {
      const channel = await prisma.channel.findFirst({
        where: { id: body.aiChannelId, serverId: params.id, type: "text" },
        select: { id: true },
      });
      if (!channel) return NextResponse.json({ error: "AIチャンネルが見つかりません" }, { status: 400 });
    }
    data.aiChannelId = body.aiChannelId || null;
  }

  if (Object.keys(data).length === 0) {
    return NextResponse.json({ error: "変更する項目がありません" }, { status: 400 });
  }

  const updated = await prisma.server.update({
    where: { id: params.id },
    data,
    select: {
      id: true,
      ownerId: true,
      isPublic: true,
      name: true,
      description: true,
      iconUrl: true,
      bannerUrl: true,
      welcomeEnabled: true,
      welcomeChannelId: true,
      welcomeMessage: true,
      aiEnabled: true,
      aiAutoReplyAll: true,
      aiProvider: true,
      aiChannelId: true,
    },
  });
  pushServerEvent(updated.id, "server:update", { server: updated });
  await logAudit({ serverId: updated.id, actorId: session.user.id, action: "server.update", targetType: "server", targetId: updated.id, targetName: updated.name, details: { changedFields: Object.keys(data) } });
  pushUserEvent(updated.ownerId, "server:list-changed", { action: "updated", server: updated });
  return NextResponse.json(updated);
}

// サーバー削除(オーナーのみ)
export async function DELETE(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-11 連続スイープ 0941 #2: サーバー削除は全カスケード＋fan-out で最も重い書き込みの1つのため 5回/時まで (兄弟 PATCH は 10回/分あり)。
  if (isRateLimited(`server:delete:${session.user.id}`, 5, 60 * 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const server = await prisma.server.findUnique({ where: { id: params.id } });
  if (!server) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (server.ownerId !== session.user.id) return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  // 削除前にメンバーを控えておき、全員のサーバーレールから消す(以前はオーナーにしか通知されず、
  // 他のメンバーは再読み込みするまで削除済みサーバーが残り、開くとエラーになっていた)
  const memberIds = (await prisma.serverMember.findMany({ where: { serverId: params.id }, select: { userId: true } })).map((m) => m.userId);
  // 2026-12-13 1341 #4: 削除前にボイス／ステージチャンネルを控える。
  // 従来は server:deleted 送信のみで、参加中のボイス通話・voice-list:
  // 購読がサーバー削除後も無期限に続いた (チャンネル削除は追い出し済み)。
  const voiceChannelIds = (await prisma.channel.findMany({
    where: { serverId: params.id, type: { in: ["voice", "stage"] } },
    select: { id: true },
  })).map((c) => c.id);
  await prisma.server.delete({ where: { id: params.id } });
  // 2026-12-13 1341 #4: チャンネル削除と同じ追い出し＋購読掃除
  // (_evictVoiceChannel が voice-list: / channel: / voice: 部屋も外す)。
  // StageSpeaker はリレーションが無くカスケードしないため明示的に消し、
  // 挙手も掃除する。削除後に呼ぶことで再 join の墓標も立つ。
  for (const channelId of voiceChannelIds) {
    (global as any)._evictVoiceChannel?.(channelId);
    clearHands(channelId);
  }
  if (voiceChannelIds.length > 0) {
    await prisma.stageSpeaker.deleteMany({ where: { channelId: { in: voiceChannelIds } } }).catch(() => null);
  }
  // 2026-11-22 2341 #10: 削除したサーバーのチャンネルメンション通知と
  // メンション未読状態を掃除する。Notification.serverId はリレーションが
  // ないただの String のためカスケードせず、残ると未読バッジの幽霊カウント
  // になる (キック/退出・チャンネル削除時は掃除済みで、サーバー削除だけ漏れていた)。
  await Promise.all([
    prisma.notification.deleteMany({ where: { type: "mention", serverId: params.id } }),
    prisma.mentionReadState.deleteMany({ where: { serverId: params.id } }),
  ]).catch(() => {});
  pushServerEvent(params.id, "server:deleted", {});
  for (const userId of new Set([server.ownerId, ...memberIds])) {
    pushUserEvent(userId, "server:list-changed", { action: "deleted", serverId: server.id });
  }
  return NextResponse.json({ ok: true });
}
