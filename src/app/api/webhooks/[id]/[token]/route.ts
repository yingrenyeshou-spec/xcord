import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { createHash } from "crypto";
import { isRateLimited } from "@/lib/rateLimit";
import { getClientIp } from "@/lib/clientIp";
import { pushChannelMessage, pushUnreadChanged } from "@/lib/realtimeNotify";
import { getChannelAudience } from "@/lib/channelAudience";
import { secretsEqual } from "@/lib/internalAuth";
import { dmCreateSchema, safeText } from "@/lib/validation";
import { findBlockedWord } from "@/lib/serverSafety";
import { isAllowedPostImageUrl } from "@/lib/imagekitUrl";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { notifyChannelMentions, notifyPlainChannelMessage } from "@/lib/channelMentions";
import { canUseSpecialMention } from "@/lib/channelAudience";

// Webhook 実行エンドポイント（B-12、公開）。
// POST /api/webhooks/:id/:token  { content, username?, avatar_url? }
// 認証は token 自体。token は管理画面でのみ確認でき、URL を知っている
// 人だけが投稿できる（Discord の Webhook と同じ考え方）。
export async function POST(req: Request, context: { params: Promise<{ id: string; token: string }> }) {
  const params = await context.params;
  // 2026-12-12 連続スイープ 1741 #5: DB 照会前に長さ上限＋IP単位RL。
  // 実トークンは randomBytes(24).hex = 48字、id は cuid のため上限で正常系は壊れない。
  // 従来は認証成功後にしか RL が無く、トークン不一致の連打で DB 照会が無制限だった。
  // IP 上限 60回/分は認証後の webhook 単位 5回/10秒 (=30回/分) より上に置く。
  if (params.id.length > 128 || params.token.length > 256) {
    return NextResponse.json({ error: "Webhook が見つかりません" }, { status: 404 });
  }
  if (isRateLimited(`webhook:ip:${getClientIp(req.headers)}`, 60, 60_000)) {
    return NextResponse.json({ error: "送信が多すぎます。少し待ってください" }, { status: 429 });
  }
  const webhook = await prisma.webhook.findUnique({
    where: { id: params.id },
    include: { channel: { select: { id: true, serverId: true, name: true, type: true, server: { select: { blockedWords: true, ownerId: true } } } } },
  });
  // セキュリティ: トークン比較は定数時間で行う (タイミング攻撃の手がかりを与えない)。
  // DB には SHA-256 ハッシュだけ保存しているため、提示された平文をハッシュ化してから比較する。
  const tokenHash = createHash("sha256").update(params.token).digest("hex");
  if (!webhook || !secretsEqual(tokenHash, webhook.tokenHash)) {
    return NextResponse.json({ error: "Webhook が見つかりません" }, { status: 404 });
  }
  if (webhook.channel.type !== "text") {
    return NextResponse.json({ error: "テキストチャンネルではありません" }, { status: 400 });
  }
  if (await isRateLimited(`webhook:${webhook.id}`, 5, 10_000)) {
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
  // Webhook 実行は公開ルート (トークン制) なので、通常のチャンネル投稿と同じ
  // 入力バリデーションを通す (制御文字チェック + サーバーのブロックワード)。
  if (!dmCreateSchema.safeParse({ content, images: [] }).success) {
    return NextResponse.json({ error: "入力内容が不正です" }, { status: 400 });
  }
  // 2026-12-16 連続スイープ 0741 #7: Webhook 経由の @everyone/@here
  // にも通常送信と同じ全体メンション専用 RL (5回/10分、同じバケット)
  // を適用する。従来は Webhook 単位 5回/10秒のみで毎分最大30回の
  // 全体通知を撒けた。権限なしの @everyone は全体送信にならないため対象外。
  {
    const lower = content.toLowerCase();
    const usesSpecial =
      /(^|[^a-z0-9_])@everyone(?![a-z0-9_])/.test(lower) || /(^|[^a-z0-9_])@here(?![a-z0-9_])/.test(lower);
    if (
      usesSpecial &&
      webhook.channel.server &&
      (await canUseSpecialMention(webhook.channel.serverId, webhook.creatorId, webhook.channel.server.ownerId)) &&
      isRateLimited(`special-mention:${webhook.channel.serverId}:${webhook.creatorId}`, 5, 10 * 60_000)
    ) {
      return NextResponse.json({ error: "全体メンションは10分に5回までです。少し待ってください" }, { status: 429 });
    }
  }
  const blockedWord = findBlockedWord(content, webhook.channel.server?.blockedWords ?? []);
  if (blockedWord) {
    return NextResponse.json({ error: "このサーバーでは使用できない言葉が含まれています" }, { status: 403 });
  }
  const overrideName = typeof body.username === "string" ? body.username.trim().slice(0, 80) : "";
  if (overrideName && !safeText(80).safeParse(overrideName).success) {
    return NextResponse.json({ error: "表示名に制御文字は使用できません" }, { status: 400 });
  }
  // #10 (2026-11-29 1741): avatar_url も投稿画像と同じ allowlist で弾く。
  // 未指定・空文字の場合は従来通り ""（＝ webhook 本体の avatarUrl にフォールバック）。
  const rawOverrideAvatar = typeof body.avatar_url === "string" ? body.avatar_url.trim() : "";
  let overrideAvatar = "";
  if (rawOverrideAvatar) {
    if (!isAllowedPostImageUrl(rawOverrideAvatar)) {
      return NextResponse.json({ error: "アバターはアップロードした画像を指定してください" }, { status: 400 });
    }
    overrideAvatar = rawOverrideAvatar.slice(0, 500);
  }
  const msg = await prisma.channelMessage.create({
    data: {
      content,
      images: [],
      channelId: webhook.channelId,
      // userId は作成者（表示は webhookName／webhookAvatarUrl を使う）。
      userId: webhook.creatorId,
      webhookId: webhook.id,
      webhookName: overrideName || webhook.name,
      webhookAvatarUrl: overrideAvatar || webhook.avatarUrl,
    },
    include: {
      user: { select: { id: true, username: true, displayName: true, avatarUrl: true, avatarDecoration: true, badges: true, isAdmin: true, createdAt: true, bannerUrl: true, customStatus: true, accentColor: true, bio: true } },
      channel: { select: { name: true, server: { select: { id: true, name: true } } } },
    },
  });
  const audience = await getChannelAudience(webhook.channelId);
  const audienceIds = audience?.memberUserIds || [];
  if (audience) {
    pushUnreadChanged(audienceIds, { kind: "channel", channelId: webhook.channelId, serverId: audience.serverId });
  }
  const { channel, ...msgOut } = msg;
  pushChannelMessage({ ...msgOut, reactions: [] as any[] }, webhook.channelId);
  // 2026-11-23 設定班 0741 #5: Webhook メッセージの @メンションも通常送信と
  // 同じく通知する (従来はメンション抽出・通知が一切無かった)。
  // actor は Webhook の作成者 (webhook.creatorId)。
  const mentionedIds = await notifyChannelMentions({
    channelId: webhook.channelId,
    serverId: webhook.channel.serverId,
    actorId: webhook.creatorId,
    content,
    messageId: msg.id,
    // 2026-12-13 連続スイープ 2341 #23: 平文と同じく Webhook の
    // 表示名・アバターで出す (従来は作成者本人の名前だった)。
    actorOverride: { displayName: msg.webhookName, avatarUrl: msg.webhookAvatarUrl },
  }).catch(() => [] as string[]);
  // 2026-12-13 連続スイープ 1541 #8: Webhook 投稿も平文バナーを送る
  // (表示名・アバターは Webhook のものを使う)。
  await notifyPlainChannelMessage({
    channelId: webhook.channelId,
    serverId: webhook.channel.serverId,
    actorId: webhook.creatorId,
    content,
    messageId: msg.id,
    excludeIds: mentionedIds,
    actorOverride: { displayName: msg.webhookName, avatarUrl: msg.webhookAvatarUrl },
  }).catch(() => null);
  return NextResponse.json({ id: msg.id, channel_id: webhook.channelId, created_at: msg.createdAt });
}
