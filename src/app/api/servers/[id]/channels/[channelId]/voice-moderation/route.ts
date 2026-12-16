import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { hasServerPermission, topRolePosition } from "@/lib/permissions";
import { isRateLimited } from "@/lib/rateLimit";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";

// 2026-12-16 日次 #21: モデレーターによるボイス参加者の切断・
// サーバーミュート。
// 2026-12-16 連続スイープ 2141 通話 #1: 協調方式 (本人へ emit するだけ)
// では即時再参加・即時解除・改変クライアント無視が可能で、不在でも
// ok:true だった。server.js の global._applyVoiceModeration で
// サーバー側状態 (切断クールダウン60秒・サーバーミュート10分) を持ち、
// 在室確認のうえで強制する。ミュート/解除は本人へも voice:moderation
// を送り、クライアントがマイクを閉じて音声方向を recvonly にする
// (切断は server.js の voice:join-denied reason=moderation で抜ける)。
export async function POST(
  req: Request,
  context: { params: Promise<{ id: string; channelId: string }> }
) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user) return NextResponse.json({ error: "未ログイン" }, { status: 401 });

  let body: any;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    return NextResponse.json({ error: "入力内容が不正です" }, { status: 400 });
  }
  const targetUserId = typeof body?.userId === "string" ? body.userId : "";
  const action =
    body?.action === "disconnect" || body?.action === "mute" || body?.action === "unmute"
      ? body.action
      : null;
  if (!targetUserId || !action) return NextResponse.json({ error: "入力内容が不正です" }, { status: 400 });
  if (targetUserId === session.user.id) {
    return NextResponse.json({ error: "自分自身は対象にできません" }, { status: 400 });
  }
  if (isRateLimited(`voice-moderation:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }

  const [server, channel, me, target] = await Promise.all([
    prisma.server.findUnique({ where: { id: params.id }, select: { ownerId: true } }),
    prisma.channel.findFirst({
      where: { id: params.channelId, serverId: params.id },
      select: { id: true, type: true },
    }),
    prisma.serverMember.findUnique({
      where: { userId_serverId: { userId: session.user.id, serverId: params.id } },
      include: { roles: { include: { role: true } } },
    }),
    prisma.serverMember.findUnique({
      where: { userId_serverId: { userId: targetUserId, serverId: params.id } },
      include: { roles: { include: { role: true } } },
    }),
  ]);
  if (!server || !channel || (channel.type !== "voice" && channel.type !== "stage")) {
    return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  }
  if (!target) return NextResponse.json({ error: "対象はこのサーバーのメンバーではありません" }, { status: 404 });
  if (targetUserId === server.ownerId) {
    return NextResponse.json({ error: "サーバーオーナーは対象にできません" }, { status: 403 });
  }

  const isOwner = server.ownerId === session.user.id;
  if (!isOwner) {
    if (!me) return NextResponse.json({ error: "権限がありません" }, { status: 403 });
    const roles = me.roles.map((r) => r.role);
    if (
      !hasServerPermission("KICK_MEMBERS", { isOwner: false, roles }) &&
      !hasServerPermission("MANAGE_CHANNELS", { isOwner: false, roles })
    ) {
      return NextResponse.json({ error: "権限がありません" }, { status: 403 });
    }
    // ロール階層: 自分と同等以上のロールを持つメンバーは対象にできない (キックと同じ)。
    const targetTop = topRolePosition(target.roles.map((r) => r.role));
    const myTop = topRolePosition(roles);
    if (targetTop >= 0 && targetTop >= myTop) {
      return NextResponse.json({ error: "自分と同等以上のロールを持つメンバーは対象にできません" }, { status: 403 });
    }
  }

  const applyVoiceModeration = (globalThis as any)._applyVoiceModeration as
    | ((userId: string, channelId: string, action: string) => Promise<{
        present: boolean;
        cleared?: boolean;
        mutedUntil?: number;
        cooldownUntil?: number;
      }>)
    | undefined;
  if (typeof applyVoiceModeration !== "function") {
    return NextResponse.json({ error: "ボイスサーバーが利用できません" }, { status: 503 });
  }
  const result = await applyVoiceModeration(targetUserId, params.channelId, action);
  if (!result.present && !(action === "unmute" && result.cleared)) {
    return NextResponse.json(
      { error: "対象はこのボイスチャンネルに参加していません" },
      { status: 404 },
    );
  }
  if (action === "mute" || action === "unmute") {
    const io = (globalThis as any)._io;
    io?.to(`user:${targetUserId}`).emit("voice:moderation", {
      channelId: params.channelId,
      action,
      ...(result.mutedUntil ? { mutedUntil: new Date(result.mutedUntil).toISOString() } : {}),
    });
  }
  return NextResponse.json({ ok: true });
}
