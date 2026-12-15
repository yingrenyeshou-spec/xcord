import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { logAudit } from "@/lib/auditLog";
import { hasServerPermission, topRolePosition } from "@/lib/permissions";
import { pushServerEvent, pushServerMemberRemoved, pushUserEvent } from "@/lib/realtimeNotify";
import { checkRateLimited, isRateLimited } from "@/lib/rateLimit";
import { removeStageSpeakerFromServer } from "@/lib/stage";

// メンバーをキック(サーバーから削除。再参加は可能)。自分自身を対象にした場合は「サーバーから退出」になる。
export async function DELETE(_: Request, context: { params: Promise<{ id: string; memberId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-15 連続スイープ 0141 #11: RL 前倒し。ただし「自分自身の退出は
  // 制限しない」設計を守るため、ここでは数えない確認 (checkRateLimited)
  // だけ行い、上限到達済みなら認可DBの前に 429 にする。カウント自体は
  // isSelf 判定後の従来位置で行う (退出では枠を消費しない。上限到達済みの
  // 間だけ退出も最大60秒止まる点は許容する)。
  if (checkRateLimited(`member:kick:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "キックの回数が多すぎます。少し待ってください" }, { status: 429 });
  }

  const server = await prisma.server.findUnique({ where: { id: params.id } });
  if (!server) return NextResponse.json({ error: "見つかりません" }, { status: 404 });

  const target = await prisma.serverMember.findUnique({ where: { id: params.memberId } });
  if (!target || target.serverId !== params.id) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (target.userId === server.ownerId) {
    return NextResponse.json({ error: "サーバーを作成した本人はキックできません" }, { status: 400 });
  }

  const isOwner = server.ownerId === session.user.id;
  const isSelf = target.userId === session.user.id;
  // 自分自身の退出には権限は不要(以前はKICK権限が無いと一般メンバーはサーバーから抜けられなかった)
  if (!isOwner && !isSelf) {
    const me = await prisma.serverMember.findUnique({
      where: { userId_serverId: { userId: session.user.id, serverId: params.id } },
      include: { roles: { include: { role: true } } },
    });
    const roles = me?.roles.map((r) => r.role) || [];
    if (!hasServerPermission("KICK_MEMBERS", { isOwner: false, roles })) {
      return NextResponse.json({ error: "権限がありません" }, { status: 403 });
    }
    // ロール階層: 自分と同じか上位のロールを持つメンバーはキックできない
    const targetRoles = await prisma.serverMemberRole.findMany({
      where: { serverMemberId: target.id },
      include: { role: { select: { position: true } } },
    });
    const targetTop = topRolePosition(targetRoles.map((r) => r.role));
    const myTop = topRolePosition(roles);
    if (targetTop >= 0 && targetTop >= myTop) {
      return NextResponse.json({ error: "自分と同等以上のロールを持つメンバーはキックできません" }, { status: 403 });
    }
  }

  // #31: キックの連打を防ぐ (ユーザー単位 10回/分)。自分自身の退出は制限しない。
  if (!isSelf && isRateLimited(`member:kick:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "キックの回数が多すぎます。少し待ってください" }, { status: 429 });
  }

  const targetUser = await prisma.user.findUnique({ where: { id: target.userId }, select: { username: true } });
  await prisma.serverMember.delete({ where: { id: params.memberId } });
  // 2026-11-21 B2 (daily #5): 退出/キックしたメンバーの、そのサーバーへの
  // チャンネルメンション通知は残さない (開けないチャンネルへ誘導するため)。
  await prisma.notification.deleteMany({
    where: { type: "mention", recipientId: target.userId, serverId: params.id },
  }).catch(() => null);
  // 2026-11-23 設定班 2341 #8: 同じく game_hosted 行も消す。従来は
  // mention 行だけ掃除され、ゲーム開催通知が一覧・バッジに残って
  // 開けないサーバーへ誘導していた (一覧・カウントの幽霊フィルタは
  // ゲームの存在・ステータスしか見ず、メンバーシップは確認しないため)。
  await prisma.notification.deleteMany({
    where: { type: "game_hosted", recipientId: target.userId, serverId: params.id },
  }).catch(() => null);
  // 2026-11-24 日次 #16: 退出/キックしたメンバーの、そのサーバー分の
  // 既読状態行も残さない（サーバー削除は mentionReadState まで掃除済み）。
  await prisma.mentionReadState.deleteMany({
    where: { userId: target.userId, serverId: params.id },
  }).catch(() => null);
  await prisma.channelReadState.deleteMany({
    where: { userId: target.userId, channel: { serverId: params.id } },
  }).catch(() => null);
  if (!isSelf) await logAudit({ serverId: params.id, actorId: session.user.id, action: "member.kick", targetType: "user", targetId: target.userId, targetName: targetUser ? `@${targetUser.username}` : null });
  // 2026-12-13 1341 #15: キック／退出した人の StageSpeaker 行・挙手を
  // 全ステージ分消す (残すと再参加で自動スピーカー復活する)。
  await removeStageSpeakerFromServer(params.id, target.userId, server.ownerId);
  // 2026-12-13 連続スイープ 0541 #1: キック／退出した人をボイス部屋と
  // voice-list: 購読から追い出す (従来は通話に残り続けた)。
  await pushServerMemberRemoved(params.id, target.userId);
  pushServerEvent(params.id, "server:member-update", { action: isSelf ? "left" : "removed", memberId: params.memberId, userId: target.userId });
  // 本人のサーバー一覧(サーバーレール)を更新し、そのサーバーを開いていれば画面から退出させる
  pushUserEvent(target.userId, "server:list-changed", { action: "removed", serverId: params.id });
  return NextResponse.json({ ok: true });
}
