import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { logAudit } from "@/lib/auditLog";
import { hasServerPermission, topRolePosition } from "@/lib/permissions";
import { pushServerEvent, pushServerMemberRemoved, pushUserEvent } from "@/lib/realtimeNotify";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { isRateLimited } from "@/lib/rateLimit";
import { safeText } from "@/lib/validation";
import { removeStageSpeakerFromServer } from "@/lib/stage";

async function ensureCanBan(serverId: string, userId: string) {
  const server = await prisma.server.findUnique({ where: { id: serverId } });
  if (!server) return { ok: false as const, status: 404, error: "見つかりません" };
  if (server.ownerId === userId) return { ok: true as const, server };
  const me = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId, serverId } },
    include: { roles: { include: { role: true } } },
  });
  const roles = me?.roles.map((r) => r.role) || [];
  if (!hasServerPermission("BAN_MEMBERS", { isOwner: false, roles })) {
    return { ok: false as const, status: 403, error: "権限がありません" };
  }
  return { ok: true as const, server };
}

export async function GET(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-14 連続スイープ 0941 #14: RL なし・take なしだった。
  // 権限確認 (DB) より前に試行枠を消費し、新しい順 500 件までに絞る
  // (カーソル化は応答形を壊すため take のみ)。
  if (isRateLimited(`server-bans:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得が多すぎます" }, { status: 429 });
  }
  const check = await ensureCanBan(params.id, session.user.id);
  if (!check.ok) return NextResponse.json({ error: check.error }, { status: check.status });

  const bans = await prisma.serverBan.findMany({
    where: { serverId: params.id },
    orderBy: { createdAt: "desc" },
    take: 500,
    include: {
      user: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
      issuedBy: { select: { id: true, username: true, displayName: true } },
    },
  });
  return NextResponse.json(bans);
}

// メンバーをBAN(サーバーから削除し、再参加・招待リンクの利用を拒否する)
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-15 連続スイープ 0141 #11: RL を認証直後へ前倒し (従来は認可DB・
  // ボディ解析の後で、連打が重処理を無制限に叩けた。失敗試行も数える)。
  // #31: BAN の連打を防ぐ (ユーザー単位 10回/分)。
  if (isRateLimited(`member:ban:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "BANの回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  const check = await ensureCanBan(params.id, session.user.id);
  if (!check.ok) return NextResponse.json({ error: check.error }, { status: check.status });

  let body: any;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (!body) return NextResponse.json({ error: "リクエストの形式が不正です" }, { status: 400 });
  // memberId (従来の呼び出し元) と userId (非メンバーへのBAN) の両方を受け付ける。
  const memberId = String(body.memberId || "");
  const userIdInput = String(body.userId || "");
  if (!memberId && !userIdInput) return NextResponse.json({ error: "memberIdまたはuserIdが必要です" }, { status: 400 });

  let target: { id: string; userId: string; serverId: string } | null = null;
  if (memberId) {
    target = await prisma.serverMember.findUnique({ where: { id: memberId } });
    if (!target || target.serverId !== params.id) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  } else if (userIdInput) {
    // 2026-12-15 日次 #2: userId 指定でも既存メンバーならメンバーシップを引く。
    // 従来は target=null のまま階層チェックとメンバー削除を両方迂回でき、
    // 下位モデレーターが上位ロール保持者を「BAN済み表示のまま残す」ことが
    // できた。引ければ以降の階層チェック・削除・掃除が memberId 指定と共通になる。
    target = await prisma.serverMember.findUnique({
      where: { userId_serverId: { userId: userIdInput, serverId: params.id } },
    });
  }
  const targetUserId = target ? target.userId : userIdInput;
  // userId 指定時は対象ユーザーの存在を確認する (ServerBan.userId は User への外部キー)。
  if (!target) {
    const targetUser = await prisma.user.findUnique({ where: { id: targetUserId }, select: { id: true } });
    if (!targetUser) return NextResponse.json({ error: "ユーザーが見つかりません" }, { status: 404 });
  }
  if (targetUserId === check.server.ownerId) {
    return NextResponse.json({ error: "サーバーを作成した本人はBANできません" }, { status: 400 });
  }

  if (targetUserId === session.user.id) {
    return NextResponse.json({ error: "自分自身はBANできません" }, { status: 400 });
  }
  // ロール階層: オーナー以外は、自分と同じか上位のロールを持つメンバーをBANできない
  // (非メンバーにはロールが無いため階層チェックは不要)。
  if (target && check.server.ownerId !== session.user.id) {
    const [mine, theirs] = await Promise.all([
      prisma.serverMemberRole.findMany({
        where: { member: { userId: session.user.id, serverId: params.id } },
        include: { role: { select: { position: true } } },
      }),
      prisma.serverMemberRole.findMany({ where: { serverMemberId: target.id }, include: { role: { select: { position: true } } } }),
    ]);
    const targetTop = topRolePosition(theirs.map((r) => r.role));
    if (targetTop >= 0 && targetTop >= topRolePosition(mine.map((r) => r.role))) {
      return NextResponse.json({ error: "自分と同等以上のロールを持つメンバーはBANできません" }, { status: 403 });
    }
  }

  const reason = typeof body.reason === "string" ? body.reason.slice(0, 200) : null;
  // 2026-11-27 連続スイープ #31: reason に safeText(200) を適用する (既存の長さ上限 200 に合わせる)。
  if (reason && reason.trim() && !safeText(200).safeParse(reason).success) {
    return NextResponse.json({ error: "BAN理由に制御文字は使用できません" }, { status: 400 });
  }

  await prisma.$transaction([
    ...(target ? [prisma.serverMember.delete({ where: { id: target.id } })] : []),
    prisma.serverBan.upsert({
      where: { serverId_userId: { serverId: params.id, userId: targetUserId } },
      update: { reason, issuedById: session.user.id },
      create: { serverId: params.id, userId: targetUserId, reason, issuedById: session.user.id },
    }),
  ]);
  // 2026-12-15 日次 #2: キックと同じ掃除 (メンション／ゲーム開催通知・既読状態)。
  // 従来 BAN 経路には無く、開けないサーバーへの通知・未読が残っていた。
  if (target) {
    await prisma.notification.deleteMany({
      where: { type: { in: ["mention", "game_hosted"] }, recipientId: targetUserId, serverId: params.id },
    }).catch(() => null);
    await prisma.mentionReadState.deleteMany({
      where: { userId: targetUserId, serverId: params.id },
    }).catch(() => null);
    await prisma.channelReadState.deleteMany({
      where: { userId: targetUserId, channel: { serverId: params.id } },
    }).catch(() => null);
  }

  // 2026-12-13 1341 #15: BANした人の StageSpeaker 行・挙手を全ステージ分
  // 消す (非メンバーへのBANでも過去の行が残っていれば掃除する)。
  await removeStageSpeakerFromServer(params.id, targetUserId, check.server.ownerId);
  // 2026-12-13 連続スイープ 0541 #1: BANした人をボイス部屋と
  // voice-list: 購読から追い出す (キック／退出と同じ)。
  await pushServerMemberRemoved(params.id, targetUserId);
  // メンバー一覧と、BANされた本人のサーバーレール/画面に反映する
  pushServerEvent(params.id, "server:member-update", { action: "banned", memberId: target?.id ?? null, userId: targetUserId });
  pushUserEvent(targetUserId, "server:list-changed", { action: "removed", serverId: params.id });

  const banTargetUser = await prisma.user.findUnique({ where: { id: targetUserId }, select: { username: true } });
  await logAudit({ serverId: params.id, actorId: session.user.id, action: "member.ban", targetType: "user", targetId: targetUserId, targetName: banTargetUser ? `@${banTargetUser.username}` : null, details: reason ? { reason } : null });

  return NextResponse.json({ ok: true });
}
