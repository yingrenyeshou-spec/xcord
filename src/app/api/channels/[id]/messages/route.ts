import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { extractMentions } from "@/lib/mentions";
import { isRateLimited } from "@/lib/rateLimit";
import { filterNotifiable, getNotifyExcludedRecipientIds } from "@/lib/notifyPrefs";
import { getChannelNotifyLevels, canPushMention, canPushPlain } from "@/lib/channelNotify";
import { canViewChannel, canSendInChannel } from "@/lib/permissions";
import { maybeGenerateAiChannelReply } from "@/lib/aiChannelReply";
import { pushChannelMessage, pushNotification, pushUnreadChanged } from "@/lib/realtimeNotify";
import { getChannelAudience, canUseSpecialMention } from "@/lib/channelAudience";
import { hasServerPermission } from "@/lib/permissions";
import { dmCreateSchema } from "@/lib/validation";
import { checkVerificationLevel, findBlockedWord } from "@/lib/serverSafety";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { getAttachmentKind } from "@/lib/attachments";

const forwardedFromInclude = {
  forwardedFrom: {
    select: {
      id: true,
      content: true,
      channelId: true,
      user: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
      channel: { select: { id: true, name: true } },
    },
  },
} as const;

const replyInclude = {
  replyTo: {
    select: {
      id: true,
      content: true,
      images: true,
      user: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
    },
  },
} as const;

async function ensureMember(channelId: string, userId: string) {
  const channel = await prisma.channel.findUnique({
    where: { id: channelId },
    select: {
      serverId: true,
      type: true,
      isPrivate: true,
      isAnnouncement: true,
      archivedAt: true,
      allowedRoles: true,
      allowedMembers: true,
      server: { select: { ownerId: true } },
    },
  });
  if (!channel) return { ok: false as const };
  const member = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId, serverId: channel.serverId } },
    include: { roles: { include: { role: true } } },
  });
  if (!member) return { ok: false as const, serverId: channel.serverId, member: null };

  const isOwner = channel.server.ownerId === userId;
  const roles = member.roles.map((r) => r.role);
  const canView = canViewChannel(channel, { isOwner, roles, serverMemberId: member.id });

  return { ok: canView, serverId: channel.serverId, member, archivedAt: channel.archivedAt, type: channel.type, isAnnouncement: channel.isAnnouncement, isOwner, allowedRoles: channel.allowedRoles, allowedMembers: channel.allowedMembers };
}

export async function GET(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const access = await ensureMember(params.id, session.user.id);
  if (!access.ok) return NextResponse.json({ error: "このチャンネルへのアクセス権がありません" }, { status: 403 });

  const { searchParams } = new URL(req.url);
  // 2026-12-08 連続スイープ 0741 #7: 投稿検索と同じく 200 字で切り詰める
  // （巨大な LIKE パターンを DB に投げない）。
  const q = searchParams.get("q")?.trim().slice(0, 200);
  // P0-7: カーソルページング。`before` は ISO 時刻で、その時刻より前の
  // メッセージを新しい順に 50 件取る。検索（q）時は従来通り新しい順 50 件。
  // 画面は時系列（古い→新しい）で表示するため、サーバー側で反転して返す。
  // 従来の `asc + take: 200` は「最古の 200 件」しか返さず、長い
  // チャンネルでは最近の履歴が取得できなかった。
  // before 未指定の初回取得は最新 50 件。さらに古い分は
  // before=<返却された最古メッセージの createdAt>&beforeId=<同 id> で辿る。
  // 同一ミリ秒のメッセージが複数あると createdAt だけでは境界が欠落するため、
  // (createdAt, id) の複合カーソルにしている（下の findMany を参照）。
  const beforeParam = searchParams.get("before");
  const beforeDate =
    beforeParam && !Number.isNaN(Date.parse(beforeParam)) ? new Date(beforeParam) : null;
  const beforeIdParam = searchParams.get("beforeId");
  // 2026-12-08 連続スイープ 0941 #1: 解析不能な before / before なしの孤立した
  // beforeId は 400 にする (従来は黙って 1 ページ目を返し直していた)。
  if (beforeParam && Number.isNaN(Date.parse(beforeParam))) {
    return NextResponse.json({ error: "カーソルが不正です" }, { status: 400 });
  }
  if (!beforeParam && beforeIdParam) {
    return NextResponse.json({ error: "カーソルが不正です" }, { status: 400 });
  }

  if (q) {
    // 2026-12-07 連続スイープ 2341 #4: チャンネル検索にも 30回/分の
    // レート制限を付ける。サーバー・グループ・投稿の検索は全て 30回/分。
    if (isRateLimited(`channel-msg-search:${session.user.id}`, 30, 60_000)) {
      return NextResponse.json({ error: "検索が多すぎます。少し待ってください" }, { status: 429 });
    }
    // サーバー横断検索と同じく、ブロックしたユーザーのメッセージは除外する。
    const blocks = await prisma.block.findMany({ where: { blockerId: session.user.id }, select: { blockedId: true } });
    const blockedIds = blocks.map((b) => b.blockedId);
    // 2026-12-07 連続スイープ 2341 #15: from:/has: 演算子に対応する。
    // 従来は content contains のリテラル検索だけで、from:alice は本文検索
    // になり、本文が空の画像だけのメッセージは絶対にヒットしなかった。
    // サーバー検索と同じ演算子セットのうち、チャンネルで意味のある
    // from: と has: だけを抜き出す（未知の演算子は従来どおりリテラル扱い）。
    let searchText: string | null = q;
    let fromName: string | null = null;
    let hasKind: string | null = null;
    {
      const fromQuoted = q.match(/from:"([^"]+)"/i) || q.match(/from:'([^']+)'/i);
      let rest = q;
      if (fromQuoted) {
        fromName = fromQuoted[1].trim().replace(/^@/, "") || null;
        rest = rest.replace(fromQuoted[0], " ");
      }
      const textParts: string[] = [];
      for (const t of rest.split(/\s+/).filter(Boolean)) {
        const fm = t.match(/^from:(.+)$/i);
        if (fm && !fromName) { fromName = fm[1].replace(/^@/, ""); continue; }
        const hm = t.match(/^has:(image|video|file|link)$/i);
        if (hm) { hasKind = hm[1].toLowerCase(); continue; }
        // 2026-12-08 日次 #20: 「画像」「動画」「ファイル」だけの検索語も
        // has: 演算子と同じ扱いにし、本文のない添付だけのメッセージに届くようにする。
        if (/^(画像|写真|添付|イメージ|images?|photos?|pics?)$/i.test(t) && !hasKind) { hasKind = "image"; continue; }
        if (/^(動画|ビデオ|videos?)$/i.test(t) && !hasKind) { hasKind = "video"; continue; }
        if (/^(ファイル|files?)$/i.test(t) && !hasKind) { hasKind = "file"; continue; }
        textParts.push(t);
      }
      searchText = textParts.join(" ") || null;
    }
    const URL_RE = /https?:\/\/\S+/;
    const hasFilter = (m: any) => {
      if (!hasKind) return true;
      const urls = [...(m.images || []), ...(m.imageUrl ? [m.imageUrl] : [])];
      if (hasKind === "image") return urls.some((u) => getAttachmentKind(u) === "image");
      if (hasKind === "video") return urls.some((u) => getAttachmentKind(u) === "video");
      if (hasKind === "file") return urls.some((u) => getAttachmentKind(u) === "file");
      if (hasKind === "link") return URL_RE.test(m.content || "");
      return true;
    };
    // has: は添付の種類で判定するため JS で後処理する。その分だけ広めに取る。
    const messages = await prisma.channelMessage.findMany({
      where: {
        channelId: params.id,
        ...(searchText ? { content: { contains: searchText, mode: "insensitive" } } : {}),
        ...(fromName
          ? { user: { OR: [{ username: { contains: fromName, mode: "insensitive" } }, { displayName: { contains: fromName, mode: "insensitive" } }] } }
          : {}),
        userId: { notIn: blockedIds },
        ...(beforeDate
          ? beforeIdParam
            ? { OR: [{ createdAt: { lt: beforeDate } }, { createdAt: beforeDate, id: { lt: beforeIdParam } }] }
            : { createdAt: { lt: beforeDate } }
          : {}),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: hasKind ? 200 : 51,
      include: {
        user: { select: { id: true, username: true, displayName: true, avatarUrl: true, avatarDecoration: true, badges: true, isAdmin: true, isBot: true } },
        // 2026-12-07 連続スイープ 2341 #16: ブロックしたユーザーの
        // リアクションを検索結果から除外する（グループ検索と同じ方式）。
        reactions: { ...(blockedIds.length > 0 ? { where: { userId: { notIn: blockedIds } } } : {}), select: { userId: true, emoji: true } },
        ...replyInclude,
        ...forwardedFromInclude,
      },
    });
    const filtered = hasKind ? messages.filter(hasFilter) : messages;
    // 2026-12-09 連続スイープ 0741 #6: グループ検索（2341 #27）と同じく、
    // 窓いっぱいの 200件の中にちょうど 50件の一致があると、窓より古い一致が
    // まだある可能性があるのに hasMore が false になった。窓が満杯かつ一致が
    // 50件以上なら続きがあるとみなす。has: 無し時は take: 51 のため
    // messages.length >= 200 は常に false で従来式と等価。
    return NextResponse.json({ results: filtered.slice(0, 50), hasMore: filtered.length > 50 || (messages.length >= 200 && filtered.length >= 50) });
  }

  // B-36: around — 指定メッセージを含む前後 12 件＋対象（計 25 件）。
  // ?message= ジャンプで、最新 50 件に無い古いメッセージへ飛ぶため。
  // 従来は対象＋前 24 件だけで対象より後のメッセージが 0 件だったため、
  // 対象の前後 12 件ずつを 2 クエリで取る（対象は古い側に含める）。
  const aroundParam = searchParams.get("around");
  if (aroundParam) {
    const target = await prisma.channelMessage.findUnique({
      where: { id: aroundParam },
      select: { id: true, channelId: true, createdAt: true },
    });
    if (!target || target.channelId !== params.id) return NextResponse.json([]);
    const older = await prisma.channelMessage.findMany({
      where: {
        channelId: params.id,
        OR: [
          { createdAt: { lt: target.createdAt } },
          { createdAt: target.createdAt, id: { lte: target.id } },
        ],
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 13,
      include: {
        user: { select: { id: true, username: true, displayName: true, avatarUrl: true, avatarDecoration: true, badges: true, isAdmin: true, isBot: true } },
        reactions: { select: { userId: true, emoji: true } },
        ...replyInclude,
        ...forwardedFromInclude,
      },
    });
    const newer = await prisma.channelMessage.findMany({
      where: {
        channelId: params.id,
        OR: [
          { createdAt: { gt: target.createdAt } },
          { createdAt: target.createdAt, id: { gt: target.id } },
        ],
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: 12,
      include: {
        user: { select: { id: true, username: true, displayName: true, avatarUrl: true, avatarDecoration: true, badges: true, isAdmin: true, isBot: true } },
        reactions: { select: { userId: true, emoji: true } },
        ...replyInclude,
        ...forwardedFromInclude,
      },
    });
    return NextResponse.json([...older.reverse(), ...newer]);
  }

  const messages = await prisma.channelMessage.findMany({
    where: {
      channelId: params.id,
      ...(beforeDate
        ? beforeIdParam
          ? { OR: [{ createdAt: { lt: beforeDate } }, { createdAt: beforeDate, id: { lt: beforeIdParam } }] }
          : { createdAt: { lt: beforeDate } }
        : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 50,
    include: {
      user: { select: { id: true, username: true, displayName: true, avatarUrl: true, avatarDecoration: true, badges: true, isAdmin: true, isBot: true } },
      reactions: { select: { userId: true, emoji: true } },
      ...replyInclude,
      ...forwardedFromInclude,
    },
  });
  return NextResponse.json(messages.reverse());
}

export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const access = await ensureMember(params.id, session.user.id);
  if (!access.ok) return NextResponse.json({ error: "このチャンネルへのアクセス権がありません" }, { status: 403 });
  // B-49: アーカイブ済みスレッドには投稿できない（読むだけ）。
  if (access.archivedAt) {
    return NextResponse.json({ error: "このスレッドはアーカイブされています" }, { status: 403 });
  }
  // フォーラムチャンネルへの直投稿は禁止（フォーラム投稿はスレッド作成経由）。
  // text（スレッドは type: "text"＋threadOfId）・voice・stage への投稿は従来通り可。
  if (access.type === "forum") {
    return NextResponse.json({ error: "フォーラムチャンネルには直接投稿できません" }, { status: 400 });
  }
  // B-52: チャンネルごとの送信上書き（拒否されると投稿できない）。
  if (!canSendInChannel(
    { allowedRoles: access.allowedRoles, allowedMembers: access.allowedMembers },
    { isOwner: access.isOwner, roles: (access.member?.roles || []).map((r: any) => r.role), serverMemberId: access.member?.id }
  )) {
    return NextResponse.json({ error: "このチャンネルではメッセージを送信できません" }, { status: 403 });
  }
  // 告知チャンネルはオーナー／MANAGE_MESSAGES 保持者のみ送信可。
  if (access.isAnnouncement && !hasServerPermission("MANAGE_MESSAGES", { isOwner: access.isOwner, roles: (access.member?.roles || []).map((r: any) => r.role) })) {
    return NextResponse.json({ error: "お知らせチャンネルには管理者のみ投稿できます" }, { status: 403 });
  }
  if (access.member?.timeoutUntil && new Date(access.member.timeoutUntil) > new Date()) {
    return NextResponse.json({ error: "タイムアウト中はメッセージを送信できません" }, { status: 403 });
  }

  // 安全設定: 認証レベル (B-14)。オーナーとサイト管理者は免除。
  const [safetyServer, account] = await Promise.all([
    prisma.server.findUnique({ where: { id: access.serverId }, select: { verificationLevel: true, blockedWords: true, ownerId: true } }),
    prisma.user.findUnique({ where: { id: session.user.id }, select: { createdAt: true, isAdmin: true } }),
  ]);
  if (safetyServer && account && safetyServer.ownerId !== session.user.id && !account.isAdmin && access.member?.joinedAt) {
    const check = checkVerificationLevel(safetyServer.verificationLevel, account.createdAt, access.member.joinedAt);
    if (!check.ok) return NextResponse.json({ error: check.reason }, { status: 403 });
  }

  if (isRateLimited(`channel-msg:${session.user.id}`, 8, 10_000)) {
    return NextResponse.json({ error: "メッセージの送信間隔が短すぎます" }, { status: 429 });
  }

  // スローモード：このチャンネルで設定された間隔より早く連投できない
  // （サーバーオーナー・メッセージ管理権限は対象外）。
  const ch = await prisma.channel.findUnique({ where: { id: params.id }, select: { slowmodeSeconds: true, server: { select: { ownerId: true } } } });
  if (ch && ch.slowmodeSeconds > 0) {
    const roles = (access.member?.roles || []).map((r: any) => r.role);
    const bypass = ch.server.ownerId === session.user.id || hasServerPermission("MANAGE_MESSAGES", { isOwner: false, roles });
    if (!bypass) {
      const last = await prisma.channelMessage.findFirst({ where: { channelId: params.id, userId: session.user.id }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
      if (last) {
        const remain = Math.ceil(ch.slowmodeSeconds - (Date.now() - new Date(last.createdAt).getTime()) / 1000);
        if (remain > 0) return NextResponse.json({ error: `スローモード中です。あと${remain}秒待ってください` }, { status: 429 });
      }
    }
  }

  // 2026-12-08 日次 #26: 巨大ボディをそのまま読まない（1MB 上限・413）。
  let rawBody: unknown = null;
  try {
    rawBody = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const parsed = dmCreateSchema.safeParse(rawBody);
  if (!parsed.success) return NextResponse.json({ error: "入力内容が不正です" }, { status: 400 });
  const body = parsed.data;
  const content = body.content;
  const images: string[] = body.images;
  const singleImageUrl: string | null = body.imageUrl ?? null;
  const replyToId = body.replyToId || null;
  if (!content.trim() && images.length === 0 && !singleImageUrl) return NextResponse.json({ error: "内容が空" }, { status: 400 });

  // 安全設定: ブロックワード (B-14)。オーナーとメッセージ管理権限者は免除。
  if (safetyServer?.blockedWords?.length && content.trim()) {
    const roles = (access.member?.roles || []).map((r: any) => r.role);
    const bypass = safetyServer.ownerId === session.user.id || hasServerPermission("MANAGE_MESSAGES", { isOwner: false, roles });
    if (!bypass && findBlockedWord(content, safetyServer.blockedWords)) {
      return NextResponse.json({ error: "このサーバーでは使用できない言葉が含まれています" }, { status: 403 });
    }
  }

  let safeReplyToId: string | null = null;
  if (replyToId) {
    const replyTarget = await prisma.channelMessage.findFirst({ where: { id: replyToId, channelId: params.id } });
    if (!replyTarget) return NextResponse.json({ error: "返信先メッセージが見つかりません" }, { status: 400 });
    safeReplyToId = replyTarget.id;
  }

  const msg = await prisma.channelMessage.create({
    data: {
      content,
      imageUrl: images[0] || singleImageUrl || null,
      images,
      channelId: params.id,
      userId: session.user.id,
      replyToId: safeReplyToId,
    },
    include: {
      user: { select: { id: true, username: true, displayName: true, avatarUrl: true, avatarDecoration: true, badges: true, isAdmin: true, isBot: true } },
      channel: { select: { name: true, server: { select: { id: true, name: true } } } },
      ...replyInclude,
    },
  });

  const contextLabel = `${msg.channel.server.name} ・ #${msg.channel.name}`;
  const preview = content.slice(0, 80);
  const mentionedRaw = extractMentions(content, { specialMentionsEnabled: true });
  const rawLower = content.toLowerCase();
  const usesEveryone = /(^|[^a-z0-9_])@everyone(?![a-z0-9_])/.test(rawLower);
  const usesHere = /(^|[^a-z0-9_])@here(?![a-z0-9_])/.test(rawLower);

  // このチャンネルを閲覧できるメンバー(= 未読・通知の宛先)。非公開チャンネルの権限も考慮する。
  const audience = await getChannelAudience(params.id);
  const audienceIds = (audience?.memberUserIds ?? []).filter((id) => id !== session.user.id);
  const audienceSet = new Set(audienceIds);

  const candidateIds = new Set<string>();
  if (mentionedRaw.length > 0) {
    const users = await prisma.user.findMany({ where: { username: { in: mentionedRaw } }, select: { id: true } });
    for (const u of users) candidateIds.add(u.id);
  }
  // B-50: @ロール名のメンション（mentionable なロールのみ）。@everyone は
  // 下の usesEveryone 経路で扱うためここでは除外する。
  {
    const tokens = Array.from(content.matchAll(/@([\p{L}\p{N}_]{1,30})/gu)).map((m) => m[1].toLowerCase());
    const uniqueTokens = Array.from(new Set(tokens)).filter((t) => t !== "everyone" && t !== "here");
    if (uniqueTokens.length > 0) {
      const mentionableRoles = await prisma.role.findMany({
        where: { serverId: access.serverId, mentionable: true, isEveryone: false },
        select: { id: true, name: true },
      });
      const matchedRoleIds = mentionableRoles
        .filter((r) => uniqueTokens.includes(r.name.toLowerCase()))
        .map((r) => r.id);
      if (matchedRoleIds.length > 0) {
        const roleMembers = await prisma.serverMemberRole.findMany({
          where: { roleId: { in: matchedRoleIds } },
          include: { member: { select: { userId: true } } },
        });
        for (const rm of roleMembers) candidateIds.add(rm.member.userId);
      }
    }
  }
  // 返信された相手にも通知する(Discordと同じ)
  if (msg.replyTo?.user?.id) candidateIds.add(msg.replyTo.user.id);
  // @everyone / @here は権限のある人のみ。@here はオンライン中のメンバーだけが対象
  if ((usesEveryone || usesHere) && audience && (await canUseSpecialMention(access.serverId, session.user.id, audience.ownerId))) {
    const isOnline = (id: string) => !!(global as any)._presenceControl?.isOnline?.(id);
    for (const id of audienceIds) if (usesEveryone || isOnline(id)) candidateIds.add(id);
  }
  // サーバーに参加していない人・このチャンネルを見られない人には通知しない(情報漏えい防止)
  const targetIds = Array.from(candidateIds).filter((id) => id !== session.user.id && audienceSet.has(id));
  // 2026-11-22 2341 #7: 送信者とブロック関係 (双方向)・ミュート関係にある
  // 人にはメンション通知を送らない。投稿メンション・グループメッセージと
  // 同じ除外 (isNotifyExcluded 相当)。@everyone/@here・ロールメンション・
  // 返信先メンションも同じく除外される。
  const excludedIds = await getNotifyExcludedRecipientIds(session.user.id, targetIds);
  const unblockedIds = targetIds.filter((id) => !excludedIds.has(id));
  const notifiableIds = await filterNotifiable(unblockedIds, "mention");
  // チャンネルをミュート中／通知レベル「なし」のメンバーにはメンション通知を送らない
  // （read-states の未読・メンション非表示と同じ判定: muted または notifyLevel=none）。
  let mentionedTargets = notifiableIds.map((id) => ({ id }));
  if (notifiableIds.length > 0) {
    // 2026-11-28 0741 #1: サーバー全体のミュート / notifyLevel "none" の
    // 人にはメンションのプッシュも送らない (赤バッジ自体は残す。
    // 判定は channelNotify の effectiveLevel で 3 箇所共有)。
    const levels = await getChannelNotifyLevels(notifiableIds, params.id, access.serverId);
    mentionedTargets = notifiableIds
      .filter((id) => canPushMention(levels.get(id) ?? { muted: false, level: "all" }))
      .map((id) => ({ id }));
  }
  // 2026-11-23 RT-P1-6: actor はメンション通知と平文通知の両方で使うため
  // ここで定義する (従来はメンション分岐の中だけにあった)。
  const actor = {
    id: msg.user.id,
    username: msg.user.username,
    displayName: msg.user.displayName,
    avatarUrl: msg.user.avatarUrl,
    isAdmin: msg.user.isAdmin,
  };
  if (mentionedTargets.length > 0) {
    // 2026-11-22 0741 #13: 1メッセージのメンション通知は最大20人まで
    // （投稿と同じ。@everyone/@here・ロール経由の大量ファンアウトを抑える）。
    mentionedTargets = mentionedTargets.slice(0, 20);
    await prisma.notification.createMany({
      data: mentionedTargets.map((u) => ({
        type: "mention",
        recipientId: u.id,
        actorId: session.user.id,
        entityId: params.id,
        serverId: access.serverId,
        messageId: msg.id,
        contextLabel,
        preview,
      })),
    });
    await Promise.all(
      mentionedTargets.map((u) =>
        prisma.mentionReadState.upsert({
          where: { userId_channelId: { userId: u.id, channelId: params.id } },
          update: { count: { increment: 1 }, read: false, lastSeenAt: new Date(), serverId: access.serverId },
          create: { userId: u.id, channelId: params.id, serverId: access.serverId, count: 1, read: false, lastSeenAt: new Date() },
        })
      )
    );
    // DBに保存するだけでなく、リアルタイムにもプッシュする(以前はここが抜けていて、
    // メンションされても通知トーストも赤バッジも出なかった)
    await Promise.all(
      mentionedTargets.map((u) =>
        pushNotification({
          recipientId: u.id,
          type: "mention",
          actorId: session.user.id,
          actor,
          entityId: params.id,
          serverId: access.serverId,
          // 2026-12-09 連続スイープ 0741 #1: バナー／OS通知タップでも
          // 該当メッセージへ ?message= で直行できるよう、DB 行と同じ
          // messageId をペイロードに載せる。
          messageId: msg.id,
          contextLabel,
          preview,
        })
      )
    );
  }
  // メンションの有無に関わらず、閲覧できるメンバー全員のサーバー/チャンネル未読バッジを更新させる
  pushUnreadChanged(audienceIds, { kind: "channel", channelId: params.id, serverId: access.serverId });

  // 2026-11-23 RT-P1-6: 平文チャンネルメッセージにも notification:new
  // (type: "channel_message") を送る。これまで pushNotification を呼ぶ箇所が
  // 無く、RealtimeConnector の channel_message 扱い (バナー／OS通知／効果音)
  // が死にコードになっていた。pushNotification は DB 保存せずソケット emit
  // のみのため、通知一覧には残らない (notifyPrefs.ts の「dm /
  // channel_message はそもそも通知一覧に残さない方針」通り)。
  // 二重通知を避けるためメンション対象者 (mention を受け取る人) は除外し、
  // 送信者本人は audienceIds の時点で除外済み。ブロック／ミュート除外は
  // メンションと同じ getNotifyExcludedRecipientIds を流用し、チャンネルを
  // ミュート中／通知レベル「なし」の人もメンションと同じ readStates 判定で
  // 除外する。チャンネルを開いている人へのバナー抑制と取り込み中 (dnd) の
  // 抑制は受信側 (RealtimeConnector の isViewing / muted) が行う。
  const mentionedIdSet = new Set(mentionedTargets.map((u) => u.id));
  const plainCandidateIds = audienceIds.filter((id) => !mentionedIdSet.has(id));
  const plainExcludedIds = await getNotifyExcludedRecipientIds(session.user.id, plainCandidateIds);
  let plainTargets = plainCandidateIds.filter((id) => !plainExcludedIds.has(id));
  if (plainTargets.length > 0) {
    // 2026-11-28 0741 #1/#7: サーバーの無音設定に加え、通知レベル
    // 「メンションのみ」の人にも平文のバナー通知は送らない
    // (メンション経路はそのまま通す)。判定は channelNotify で共有。
    const levels = await getChannelNotifyLevels(plainTargets, params.id, access.serverId);
    plainTargets = plainTargets.filter((id) => canPushPlain(levels.get(id) ?? { muted: false, level: "all" }));
  }
  if (plainTargets.length > 0) {
    await Promise.all(
      plainTargets.map((id) =>
        pushNotification({
          recipientId: id,
          type: "channel_message",
          actorId: session.user.id,
          actor,
          entityId: params.id,
          serverId: access.serverId,
          // 2026-12-09 連続スイープ 1541 #1: バナー／OS通知タップでも
          // 該当メッセージへ ?message= で直行できるよう、メンションと
          // 同じく messageId をペイロードに載せる。
          messageId: msg.id,
          contextLabel,
          preview,
        })
      )
    );
  }

  // AIチャンネル / AIメンション / AI発言への返信: レスポンスを遅らせないよう fire-and-forget で生成する
  maybeGenerateAiChannelReply({
    channelId: params.id,
    serverId: access.serverId,
    message: { id: msg.id, content, userId: session.user.id, replyToId: safeReplyToId },
  }).catch((err) => console.error("[maybeGenerateAiChannelReply] failed", err));

    const { channel, ...msgOut } = msg;
  const result = { ...msgOut, reactions: [] as any[] };
  // DBに保存できたメッセージだけを配信し、送信者・他メンバー・別端末で同時に反映する。
  pushChannelMessage(result, params.id);
  return NextResponse.json({
    ...result,
    _notif: {
      serverId: access.serverId,
      channelId: params.id,
      contextLabel,
      preview,
      recipients: mentionedTargets.map((u) => u.id),
    },
  });
}
