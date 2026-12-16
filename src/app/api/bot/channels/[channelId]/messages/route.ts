import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { createHash } from "crypto";
import { isRateLimited } from "@/lib/rateLimit";
import { getClientIp } from "@/lib/clientIp";
import { pushChannelMessage, pushUnreadChanged } from "@/lib/realtimeNotify";
import { getChannelAudience } from "@/lib/channelAudience";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { dmCreateSchema } from "@/lib/validation";
import { notifyChannelMentions, notifyPlainChannelMessage } from "@/lib/channelMentions";
import { canUseSpecialMention } from "@/lib/channelAudience";

// Bot 実行エンドポイント（B-53、公開）。
// POST /api/bot/channels/:channelId/messages
//   Authorization: Bearer <bot token>
//   { content }
// Bot のトークンで、その Bot が所属するサーバーのテキストチャンネルに投稿する。
export async function POST(req: Request, context: { params: Promise<{ channelId: string }> }) {
  const params = await context.params;
  const auth = req.headers.get("authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!token) return NextResponse.json({ error: "トークンが必要です" }, { status: 401 });
  // 2026-12-12 連続スイープ 1741 #5: DB 照会前に長さ上限＋IP単位RL。
  // 実トークンは randomBytes(24).hex = 48字、channelId は cuid のため上限で正常系は壊れない。
  // 従来は認証成功後にしか RL が無く、トークン不一致の連打で DB 照会が無制限だった。
  // IP 上限 60回/分は認証後の bot 単位 5回/10秒 (=30回/分) より上に置く。
  if (params.channelId.length > 128 || token.length > 256) {
    return NextResponse.json({ error: "Bot が見つかりません" }, { status: 404 });
  }
  if (isRateLimited(`bot:ip:${getClientIp(req.headers)}`, 60, 60_000)) {
    return NextResponse.json({ error: "送信が多すぎます。少し待ってください" }, { status: 429 });
  }
  // トークンは SHA-256 ハッシュで照合する (DB にはハッシュだけ保存)。
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const bot = await prisma.botToken.findUnique({
    where: { tokenHash },
    include: {
      botUser: { select: { id: true, displayName: true } },
      server: { select: { id: true, ownerId: true } },
    },
  });
  if (!bot) return NextResponse.json({ error: "Bot が見つかりません" }, { status: 404 });
  const channel = await prisma.channel.findUnique({
    where: { id: params.channelId },
    select: { id: true, serverId: true, name: true, type: true, archivedAt: true },
  });
  if (!channel || channel.serverId !== bot.serverId) {
    return NextResponse.json({ error: "チャンネルが見つかりません" }, { status: 404 });
  }
  if (channel.type !== "text") {
    return NextResponse.json({ error: "テキストチャンネルではありません" }, { status: 400 });
  }
  if (channel.archivedAt) {
    return NextResponse.json({ error: "このスレッドはアーカイブされています" }, { status: 403 });
  }
  if (await isRateLimited(`bot:${bot.id}`, 5, 10_000)) {
    return NextResponse.json({ error: "送信が多すぎます。少し待ってください" }, { status: 429 });
  }
  let body: any;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (!body) body = {};
  const content = String(body.content || "").trim().slice(0, 2000);
  if (!content) return NextResponse.json({ error: "content は必須です" }, { status: 400 });
  // 1741 #2: Webhook ルートと同じく dmCreateSchema で制御文字を弾く。
  // 通さないと NUL 等を含む投稿ができ、\u0000 は Postgres の text 列が拒否して 500 になる。
  if (!dmCreateSchema.safeParse({ content, images: [] }).success) {
    return NextResponse.json({ error: "入力内容が不正です" }, { status: 400 });
  }
  // 2026-12-16 連続スイープ 0741 #7: Bot 経由の @everyone/@here にも
  // 通常送信と同じ全体メンション専用 RL (5回/10分、同じバケット)。
  {
    const lower = content.toLowerCase();
    const usesSpecial =
      /(^|[^a-z0-9_])@everyone(?![a-z0-9_])/.test(lower) || /(^|[^a-z0-9_])@here(?![a-z0-9_])/.test(lower);
    if (
      usesSpecial &&
      (await canUseSpecialMention(channel.serverId, bot.botUserId, bot.server.ownerId)) &&
      isRateLimited(`special-mention:${channel.serverId}:${bot.botUserId}`, 5, 10 * 60_000)
    ) {
      return NextResponse.json({ error: "全体メンションは10分に5回までです。少し待ってください" }, { status: 429 });
    }
  }
  const msg = await prisma.channelMessage.create({
    data: {
      content,
      images: [],
      channelId: channel.id,
      userId: bot.botUserId,
    },
    include: {
      user: { select: { id: true, username: true, displayName: true, avatarUrl: true, avatarDecoration: true, badges: true, isAdmin: true, isBot: true, createdAt: true, bannerUrl: true, customStatus: true, accentColor: true, bio: true } },
      channel: { select: { name: true, server: { select: { id: true, name: true } } } },
    },
  });
  const audience = await getChannelAudience(channel.id);
  const audienceIds = audience?.memberUserIds || [];
  if (audience) {
    pushUnreadChanged(audienceIds, { kind: "channel", channelId: channel.id, serverId: audience.serverId });
  }
  const { channel: _ch, ...msgOut } = msg;
  pushChannelMessage({ ...msgOut, reactions: [] as any[] }, channel.id);
  // 2026-11-23 設定班 0741 #5: Bot メッセージの @メンションも通常送信と
  // 同じく通知する (従来はメンション抽出・通知が一切無かった)。
  // actor は Bot ユーザー (bot.botUserId)。
  const mentionedIds = await notifyChannelMentions({ channelId: channel.id, serverId: channel.serverId, actorId: bot.botUserId, content, messageId: msg.id }).catch(() => [] as string[]);
  // 2026-12-13 連続スイープ 1541 #8: Bot 投稿も通常送信と同じ平文バナーを送る。
  await notifyPlainChannelMessage({ channelId: channel.id, serverId: channel.serverId, actorId: bot.botUserId, content, messageId: msg.id, excludeIds: mentionedIds }).catch(() => null);
  return NextResponse.json({ id: msg.id, channel_id: channel.id, created_at: msg.createdAt });
}
