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
import { findRoleMentionMatches, orderMentionCandidateIds } from "@/lib/channelMentions";
import { hasServerPermission } from "@/lib/permissions";
import { dmCreateSchema } from "@/lib/validation";
import { checkVerificationLevel, findBlockedWord } from "@/lib/serverSafety";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { getAttachmentKind } from "@/lib/attachments";
import { parseQuery } from "@/lib/messageSearchQuery";
import { getExcludedAuthorIds } from "@/lib/postAccess";
import { createWithSlowmode, lastOwnMessageAt, slowmodeRemainSeconds } from "@/lib/channelSlowmode";
import { escapeLikePattern } from "@/lib/likeEscape";
import { getClientIp } from "@/lib/clientIp";

const forwardedFromInclude = {
  forwardedFrom: {
    select: {
      id: true,
      content: true,
      channelId: true,
      user: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
      // 2026-12-13 連続スイープ 2341 #29: 転送元チャンネルを閲覧者が
      // 見られるか判定するため、判定用フィールドも取る (返却前に
      // sanitizeForwardedFrom が id/name だけに削る)。
      channel: {
        select: {
          id: true,
          name: true,
          serverId: true,
          isPrivate: true,
          allowedRoles: { select: { roleId: true, canView: true } },
          allowedMembers: { select: { serverMemberId: true, canView: true } },
          server: { select: { ownerId: true } },
        },
      },
    },
  },
} as const;

// 2026-12-13 連続スイープ 2341 #29: 転送元プレビューは現在の原本を
// そのまま返すため、閲覧できないチャンネル (非公開・別サーバーで
// 未参加等) から転送されたメッセージは、原本の編集後の本文・転送元
// チャンネル名・作者まで漏れていた。閲覧者が転送元チャンネルを
// canViewChannel できない場合は forwardedFrom を null 化する
// (転送先の本文自体は複写済みのため従来どおり表示される)。
// 現在のチャンネルからの転送は ensureMember 済みのため判定を省く。
async function sanitizeForwardedFrom(messages: any[], viewerId: string, currentChannelId: string) {
  const sourceChannels = new Map<string, any>();
  for (const m of messages) {
    const src = m?.forwardedFrom;
    if (src?.channel && src.channelId !== currentChannelId) {
      sourceChannels.set(src.channel.id, src.channel);
    }
  }
  const viewableChannelIds = new Set<string>();
  if (sourceChannels.size > 0) {
    const serverIds = Array.from(new Set(Array.from(sourceChannels.values()).map((c) => c.serverId)));
    const memberships = await prisma.serverMember.findMany({
      where: { userId: viewerId, serverId: { in: serverIds } },
      include: { roles: { include: { role: true } } },
    });
    const memberByServerId = new Map(memberships.map((mb) => [mb.serverId, mb]));
    for (const channel of sourceChannels.values()) {
      const member = memberByServerId.get(channel.serverId);
      if (!member) continue;
      const canView = canViewChannel(channel, {
        isOwner: channel.server?.ownerId === viewerId,
        roles: member.roles.map((r: any) => r.role),
        serverMemberId: member.id,
      });
      if (canView) viewableChannelIds.add(channel.id);
    }
  }
  for (const m of messages) {
    const src = m?.forwardedFrom;
    if (!src) continue;
    if (src.channelId !== currentChannelId && !viewableChannelIds.has(src.channel?.id)) {
      m.forwardedFrom = null;
    } else if (src.channel) {
      // 判定用フィールド (許可リスト等) をクライアントへ返さない。
      src.channel = { id: src.channel.id, name: src.channel.name };
    }
  }
}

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
  // 2026-12-13: 検索分岐だけにあった 30回/分を GET 全体に広げる。
  // 通常履歴・around も include 付きの重い取得のため、メンバー確認の
  // DB 照会より前に弾く。検索分岐の専用バケットはそのまま残す。
  if (isRateLimited(`channel-msg-get:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const access = await ensureMember(params.id, session.user.id);
  if (!access.ok) return NextResponse.json({ error: "このチャンネルへのアクセス権がありません" }, { status: 403 });

  const { searchParams } = new URL(req.url);
  // 2026-12-13 連続スイープ 2341 #53: 200 字超過は無言で切り捨てず 400
  // （他の検索経路と統一。巨大な LIKE パターンを DB に投げない）。
  const qRaw = searchParams.get("q")?.trim();
  if (qRaw && qRaw.length > 200) {
    return NextResponse.json({ error: "検索クエリが長すぎます（200字以内）" }, { status: 400 });
  }
  const q = qRaw;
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
    // 2026-12-13 連続スイープ 0741 #36: 除外は双方向ブロック＋ミュート
    // (getExcludedAuthorIds。サーバー横断検索・投稿検索と同じ)。従来は
    // 自分がブロックした相手だけで、被ブロック／ミュート相手が残っていた。
    const blockedIds = Array.from(await getExcludedAuthorIds(session.user.id));
    // 2026-12-12 日次 検索 #5: DM・グループと同じ共通 parseQuery に寄せる。
    // 従来のローカルパーサーは from:/has:image|video|file|link と
    // 「画像／動画／ファイル」語しか扱わず、since:/until:/before:/after:/
    // has:voice/「ボイス」語は本文の部分一致検索に落ちて実質 0 件だった。
    // parseQuery は重複 has:/from:・未知の has:・不正日付・逆転した日付範囲も
    // 400 で知らせる（DM・グループと同型）。「画像」等の日本語の添付語は
    // parseQuery の text に残るため、ここで has: と同じ扱いに寄せる。
    const parsed = parseQuery(q);
    if (parsed.error) return NextResponse.json({ error: parsed.error }, { status: 400 });
    let searchTerms: string[] = parsed.text;
    const fromName: string | null = parsed.from;
    let hasKind: string | null = parsed.has ?? null;
    const since: Date | null = parsed.since;
    const until: Date | null = parsed.until;
    if (searchTerms.length === 0 && !fromName && !hasKind && !since && !until) {
      return NextResponse.json({ results: [], hasMore: false, nextCursorCreatedAt: null, nextCursorId: null });
    }
    // 2026-12-08 日次 #20: 「画像」「動画」「ファイル」だけの検索語も
    // has: 演算子と同じ扱いにし、本文のない添付だけのメッセージに届くようにする。
    // 2026-12-12 日次 検索 #5: 「ボイス」「音声」語も has:voice と同じ扱いにする
    // （DM・グループと同型。ボイスは #voice 付き URL で保存される）。
    // 2026-12-13 連続スイープ 2341 #50: 添付語が複数種ある場合は
    // 無言で最後の種に上書きせず 400 にする (has: 演算子と食い違う
    // 場合も同じ)。引用符で囲んだ "画像" 等はリテラル検索の意図
    // なので変換対象から外す (parseQuery の quotedText で判別)。
    {
      const quotedCounts = new Map<string, number>();
      for (const qt of parsed.quotedText ?? []) {
        quotedCounts.set(qt, (quotedCounts.get(qt) ?? 0) + 1);
      }
      const wordKind = (t: string): string | null => {
        if (/^(画像|写真|添付|イメージ|images?|photos?|pics?)$/i.test(t)) return "image";
        if (/^(動画|ビデオ|videos?)$/i.test(t)) return "video";
        if (/^(ファイル|files?)$/i.test(t)) return "file";
        if (/^(ボイス|音声|voice|audio)$/i.test(t)) return "voice";
        return null;
      };
      const textParts: string[] = [];
      const kinds = new Set<string>();
      for (const t of searchTerms) {
        const quotedLeft = quotedCounts.get(t) ?? 0;
        if (quotedLeft > 0) {
          quotedCounts.set(t, quotedLeft - 1);
          textParts.push(t);
          continue;
        }
        const kind = wordKind(t);
        if (kind) {
          kinds.add(kind);
          continue;
        }
        textParts.push(t);
      }
      if (kinds.size > 1 || (hasKind && kinds.size === 1 && !kinds.has(hasKind))) {
        return NextResponse.json(
          { error: "添付の種類は1つまで指定できます（画像・動画・ファイル・ボイスのいずれか）" },
          { status: 400 }
        );
      }
      if (!hasKind && kinds.size === 1) hasKind = Array.from(kinds)[0];
      searchTerms = textParts;
    }
    // DM・グループ・サーバー検索と同型: from: のユーザーが存在しない
    // ときは 400 で知らせる（従来は無言で 0 件になっていた）。
    if (fromName) {
      const fromExists = await prisma.user.findFirst({
        where: {
          // 2026-12-13 連続スイープ 0741 #36: 存在確認にも除外集合を
          // 当てる。除外相手だけに当たる場合は不存在と同じ 400 にし、
          // 存在確認のオラクルにしない (投稿検索 2341 #39 と同じ)。
          ...(blockedIds.length > 0 ? { id: { notIn: blockedIds } } : {}),
          OR: [
            { username: { contains: escapeLikePattern(fromName), mode: "insensitive" } },
            { displayName: { contains: escapeLikePattern(fromName), mode: "insensitive" } },
          ],
        },
        select: { id: true },
      });
      if (!fromExists) return NextResponse.json({ error: `from: に指定したユーザーが見つかりません: ${fromName}` }, { status: 400 });
    }
    const URL_RE = /https?:\/\/\S+/;
    const hasFilter = (m: any) => {
      if (!hasKind) return true;
      const urls = [...(m.images || []), ...(m.imageUrl ? [m.imageUrl] : [])];
      if (hasKind === "image") return urls.some((u) => getAttachmentKind(u) === "image");
      if (hasKind === "video") return urls.some((u) => getAttachmentKind(u) === "video");
      if (hasKind === "file") return urls.some((u) => getAttachmentKind(u) === "file");
      if (hasKind === "link") return URL_RE.test(m.content || "");
      if (hasKind === "voice") return urls.some((u) => typeof u === "string" && u.includes("#voice"));
      return true;
    };
    // has: は添付の種類で判定するため JS で後処理する。その分だけ広めに取る。
    const messages = await prisma.channelMessage.findMany({
      where: {
        channelId: params.id,
        // 2026-12-13 連続スイープ 1541 #66: 各キーワードを AND で判定
        // (従来は空白結合のフレーズ一致)。
        ...(searchTerms.length > 0
          ? { AND: searchTerms.map((t) => ({ content: { contains: escapeLikePattern(t), mode: "insensitive" as const } })) }
          : {}),
        ...(fromName
          ? { user: { OR: [{ username: { contains: escapeLikePattern(fromName), mode: "insensitive" } }, { displayName: { contains: escapeLikePattern(fromName), mode: "insensitive" } }] } }
          : {}),
        userId: { notIn: blockedIds },
        // 2026-12-12 日次 検索 #5: since:/until:（before:/after: は別名）は
        // DB 側で日付絞り込みする（サーバー横断検索と同型）。
        ...(since || until ? { createdAt: { ...(since ? { gte: since } : {}), ...(until ? { lte: until } : {}) } } : {}),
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
    // 2026-12-13 連続スイープ 1541 #63: 返信先・転送元プレビューは作者
    // 除外を通っていなかった。検索結果本体から除外した相手の本文が
    // プレビュー経由で漏れるため、返却前に作者が除外集合なら null 化する。
    const excludedIdSet = new Set(blockedIds);
    for (const m of filtered as any[]) {
      if (m.replyTo?.user?.id && excludedIdSet.has(m.replyTo.user.id)) m.replyTo = null;
      if (m.forwardedFrom?.user?.id && excludedIdSet.has(m.forwardedFrom.user.id)) m.forwardedFrom = null;
    }
    // 2026-12-13 連続スイープ 2341 #29: 閲覧不可チャンネルの転送元を隠す。
    await sanitizeForwardedFrom(filtered as any[], session.user.id, params.id);
    // 2026-12-13 連続スイープ 0741 #31: 窓200件が満杯なら一致が50件未満
    // (0件含む) でも hasMore=true とし、次窓のカーソル (窓末尾) を返す
    // (グループ／DM／サーバー横断検索と同じ)。従来は一致50件未満だと
    // 窓より古い一致へ辿れなかった。has: 無し時は take: 51 のため
    // messages.length >= 200 は常に false で従来式と等価。一致が50件を
    // 超える場合は取りこぼし防止に最後に返した一致をカーソルにする。
    const results = filtered.slice(0, 50);
    const nextCursorRow = filtered.length > 50 ? results[results.length - 1] : messages[messages.length - 1];
    return NextResponse.json({
      results,
      hasMore: filtered.length > 50 || messages.length >= 200,
      nextCursorCreatedAt: nextCursorRow ? new Date(nextCursorRow.createdAt).toISOString() : null,
      nextCursorId: nextCursorRow ? nextCursorRow.id : null,
    });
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
    const aroundMessages = [...older.reverse(), ...newer];
    // 2026-12-13 連続スイープ 2341 #29: around でも転送元を判定する。
    await sanitizeForwardedFrom(aroundMessages as any[], session.user.id, params.id);
    return NextResponse.json(aroundMessages);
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
  // 2026-12-13 連続スイープ 2341 #29: 通常履歴でも転送元を判定する。
  await sanitizeForwardedFrom(messages as any[], session.user.id, params.id);
  return NextResponse.json(messages.reverse());
}

export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-15 連続スイープ 0941 A #3: 試行 RL を認証直後・DB 照会前に
  // 置く (DM 送信の dm:attempt と同型)。従来は ensureMember 等の照会を
  // 通った後で初めて送信間隔 RL に当たり、不存在・非メンバーへの
  // 連打は枠を消費せず DB を叩き続けられた。既存の送信間隔 RL
  // (channel-msg 8回/10秒) はそのまま維持する。
  if (
    isRateLimited(`channel-msg:attempt:user:${session.user.id}`, 30, 10_000) ||
    isRateLimited(`channel-msg:attempt:ip:${getClientIp(req.headers)}`, 90, 10_000)
  ) {
    return NextResponse.json({ error: "メッセージの送信間隔が短すぎます" }, { status: 429 });
  }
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
  // 2026-12-15 日次スイープ低優先: ここは fast-path の事前判定。
  // 並行送信が全てここを通過できないよう、作成直前に advisory lock
  // 内で再判定する (channelSlowmode.createWithSlowmode)。
  const ch = await prisma.channel.findUnique({ where: { id: params.id }, select: { slowmodeSeconds: true, server: { select: { ownerId: true } } } });
  const slowmodeSeconds = ch?.slowmodeSeconds ?? 0;
  const slowmodeBypass =
    !ch || ch.server.ownerId === session.user.id ||
    hasServerPermission("MANAGE_MESSAGES", { isOwner: false, roles: (access.member?.roles || []).map((r: any) => r.role) });
  if (slowmodeSeconds > 0 && !slowmodeBypass) {
    const lastAt = await lastOwnMessageAt(prisma, params.id, session.user.id);
    if (lastAt) {
      const remain = slowmodeRemainSeconds(slowmodeSeconds, lastAt);
      if (remain > 0) return NextResponse.json({ error: `スローモード中です。あと${remain}秒待ってください` }, { status: 429 });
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

  // 2026-12-12 日次 #2 (通知班): @everyone/@here の連打による
  // メンション爆撃を防ぐ。権限チェック済みの全体送信だけを対象にし、
  // サーバー・送信者ごとに 10 分に 5 回まで。メッセージ作成前に弾く
  // (作った後で弾くと本文だけ残る不整合になる)。権限なしの @everyone
  // はそもそも全体送信にならないため対象外。
  {
    const rlLower = content.toLowerCase();
    const rlUsesSpecial =
      /(^|[^a-z0-9_])@everyone(?![a-z0-9_])/.test(rlLower) || /(^|[^a-z0-9_])@here(?![a-z0-9_])/.test(rlLower);
    if (
      rlUsesSpecial &&
      safetyServer &&
      (await canUseSpecialMention(access.serverId, session.user.id, safetyServer.ownerId)) &&
      isRateLimited(`special-mention:${access.serverId}:${session.user.id}`, 5, 10 * 60_000)
    ) {
      return NextResponse.json({ error: "全体メンションは10分に5回までです。少し待ってください" }, { status: 429 });
    }
  }

  let safeReplyToId: string | null = null;
  if (replyToId) {
    const replyTarget = await prisma.channelMessage.findFirst({ where: { id: replyToId, channelId: params.id } });
    if (!replyTarget) return NextResponse.json({ error: "返信先メッセージが見つかりません" }, { status: 400 });
    safeReplyToId = replyTarget.id;
  }

  const createMsg = (client: any) =>
    client.channelMessage.create({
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
  // 2026-12-15 日次スイープ低優先: スローモード対象時は判定と作成を
  // advisory lock 内で原子化する (並行送信の素通り防止)。
  let msg: Awaited<ReturnType<typeof createMsg>>;
  if (slowmodeSeconds > 0 && !slowmodeBypass) {
    const outcome = await createWithSlowmode({
      channelId: params.id,
      userId: session.user.id,
      slowmodeSeconds,
      findLastAt: (tx) => lastOwnMessageAt(tx, params.id, session.user.id),
      create: createMsg,
    });
    if (outcome.ok === false) {
      return NextResponse.json({ error: `スローモード中です。あと${outcome.remain}秒待ってください` }, { status: 429 });
    }
    msg = outcome.value;
  } else {
    msg = await createMsg(prisma);
  }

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

  // 2026-12-13 連続スイープ 2341 #20: 候補順は返信先優先＋本文出現順で
  // 決定的にする (channelMentions.orderMentionCandidateIds と共有)。
  // 従来は orderBy なし照会の順で 20 人上限が切られていた。
  const userIdByUsername = new Map<string, string>();
  if (mentionedRaw.length > 0) {
    const users = await prisma.user.findMany({
      where: { username: { in: mentionedRaw } },
      select: { id: true, username: true },
    });
    for (const u of users) userIdByUsername.set(u.username.toLowerCase(), u.id);
  }
  // B-50: @ロール名のメンション（mentionable なロールのみ）。@everyone は
  // 下の usesEveryone 経路で扱うためここでは除外する。
  const roleMembersByName = new Map<string, { id: string; username: string }[]>();
  {
    // 2026-12-15 連続スイープ 0741 #10: 直前境界判定＋空白・ハイフン
    // 入りロール名対応のリテラル照合 (channelMentions と共有)。
    if (content.includes("@")) {
      const mentionableRoles = await prisma.role.findMany({
        where: { serverId: access.serverId, mentionable: true, isEveryone: false },
        select: { id: true, name: true },
      });
      const matchedNames = new Set(
        findRoleMentionMatches(content, mentionableRoles.map((r) => r.name)).map((h) => h.name),
      );
      const matchedRoles = mentionableRoles.filter((r) => matchedNames.has(r.name.toLowerCase()));
      if (matchedRoles.length > 0) {
        const roleMembers = await prisma.serverMemberRole.findMany({
          where: { roleId: { in: matchedRoles.map((r) => r.id) } },
          include: { member: { select: { userId: true, user: { select: { username: true } } } } },
        });
        const nameByRoleId = new Map(matchedRoles.map((r) => [r.id, r.name.toLowerCase()]));
        for (const rm of roleMembers) {
          const name = nameByRoleId.get(rm.roleId);
          if (!name) continue;
          const list = roleMembersByName.get(name) ?? [];
          list.push({ id: rm.member.userId, username: rm.member.user.username });
          roleMembersByName.set(name, list);
        }
      }
    }
  }
  // 返信された相手にも通知する(Discordと同じ)。上限では落とさないよう先頭に置く。
  const candidateIds = new Set<string>(
    orderMentionCandidateIds({
      content,
      userIdByUsername,
      roleMembersByName,
      replyToUserId: msg.replyTo?.user?.id ?? null,
    })
  );
  // @everyone / @here は権限のある人のみ。@here はオンライン中のメンバーだけが対象
  // 2026-12-12 日次 #2 (通知班): 権限チェック済みの全体送信は後段の
  // 20 人上限を外す (isSpecialMention)。ロール・個別メンションは 20 人のまま。
  let isSpecialMention = false;
  if ((usesEveryone || usesHere) && audience && (await canUseSpecialMention(access.serverId, session.user.id, audience.ownerId))) {
    isSpecialMention = true;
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
  // 2026-12-13 連続スイープ 0741 #17: サーバー／チャンネルミュート・
  // notifyLevel "none" の人も宛先から外さない。Notification 行と
  // MentionReadState (赤バッジ) は作り、バナー・Web Push だけ
  // silent で止める (read-states の「ミュートしても赤バッジは残す」
  // と整合。従来は行自体が無く解除後も過去メンションが出なかった)。
  let mentionedTargets = notifiableIds.map((id) => ({ id, silent: false }));
  if (notifiableIds.length > 0) {
    const levels = await getChannelNotifyLevels(notifiableIds, params.id, access.serverId);
    mentionedTargets = notifiableIds.map((id) => ({
      id,
      silent: !canPushMention(levels.get(id) ?? { muted: false, level: "all" }),
    }));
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
    // （投稿と同じ。ロール経由の大量ファンアウトを抑える）。
    // 2026-12-12 日次 #2 (通知班): @everyone/@here だけ上限を外す
    // (全員に Notification 行 + MentionReadState を作る)。
    if (!isSpecialMention) mentionedTargets = mentionedTargets.slice(0, 20);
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
    // 2026-12-12 日次 #2 (通知班): @everyone の 500 件ファンアウトを
    // 100 件ずつチャンク化 (一斉発行の瞬間負荷を抑える)。
    for (let ci = 0; ci < mentionedTargets.length; ci += 100) {
      const chunk = mentionedTargets.slice(ci, ci + 100);
      await Promise.all(
        chunk.map((u) =>
          prisma.mentionReadState.upsert({
            where: { userId_channelId: { userId: u.id, channelId: params.id } },
            update: { count: { increment: 1 }, read: false, lastSeenAt: new Date(), serverId: access.serverId },
            create: { userId: u.id, channelId: params.id, serverId: access.serverId, count: 1, read: false, lastSeenAt: new Date() },
          })
        )
      );
    }
    // DBに保存するだけでなく、リアルタイムにもプッシュする(以前はここが抜けていて、
    // メンションされても通知トーストも赤バッジも出なかった)
    // 2026-12-12 日次 #2 (通知班): 100 件ずつチャンク化。
    for (let ci = 0; ci < mentionedTargets.length; ci += 100) {
      const chunk = mentionedTargets.slice(ci, ci + 100);
      await Promise.all(
        chunk.map((u) =>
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
            silent: u.silent,
          })
        )
      );
    }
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
  // 2026-12-12 連続スイープ 2341 #25: 平文ファンアウトは上限なし
  // Promise.all だったため、500 人サーバーで 1 メッセージが約 500 件の
  // 同時処理になっていた。メンション側と同じく 100 件ずつチャンク化
  // する (宛先自体は削らない)。Web Push は realtimeNotify 側で
  // channel_message を対象外にしている (バナーは従来通り)。
  for (let ci = 0; ci < plainTargets.length; ci += 100) {
    const chunk = plainTargets.slice(ci, ci + 100);
    await Promise.all(
      chunk.map((id) =>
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
  // 2026-12-15 日次スイープ #11: 通知メタ (メンション通知の受信者ID一覧)
  // をレスポンスに含めない。ブロック／ミュート・通知設定フィルタ通過後の
  // 一覧のため、@everyone のたびに「自分をブロック／ミュートしていない人」
  // が送信者に分かっていた (投稿側 0341 #2 と同じ修正)。
  return NextResponse.json(result);
}
