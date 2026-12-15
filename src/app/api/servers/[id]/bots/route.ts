import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { randomBytes, createHash } from "crypto";
import bcrypt from "bcryptjs";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { hasServerPermission } from "@/lib/permissions";
import { isRateLimited } from "@/lib/rateLimit";
import { safeText } from "@/lib/validation";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { logAudit } from "@/lib/auditLog";

// Bot 管理 API（B-53）。サーバーごとに Bot を作る。Bot は専用の User 行
// （isBot=true、ログイン不可のランダムパスワード）を持ち、サーバーの
// メンバーとして自動追加される。トークンで /api/bot/... から投稿する。
async function ensureCanManage(serverId: string, userId: string) {
  const server = await prisma.server.findUnique({ where: { id: serverId } });
  if (!server) return { ok: false as const, status: 404, error: "見つかりません" };
  if (server.ownerId === userId) return { ok: true as const };
  const member = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId, serverId } },
    include: { roles: { include: { role: true } } },
  });
  const roles = member?.roles.map((r) => r.role) || [];
  if (!hasServerPermission("MANAGE_CHANNELS", { isOwner: false, roles })) {
    return { ok: false as const, status: 403, error: "権限がありません" };
  }
  return { ok: true as const };
}

export async function GET(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const check = await ensureCanManage(params.id, session.user.id);
  if (!check.ok) return NextResponse.json({ error: check.error }, { status: check.status });
  const bots = await prisma.botToken.findMany({
    where: { serverId: params.id },
    orderBy: { createdAt: "desc" },
    include: {
      botUser: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
      creator: { select: { id: true, username: true, displayName: true } },
    },
  });
  // tokenHash は返さない (ハッシュが漏れてもオフライン総当たりの手がかりになるため)。
  // 平文トークンは作成時のレスポンスでのみ返す。
  return NextResponse.json(bots.map(({ tokenHash: _tokenHash, ...bot }) => bot));
}

export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const check = await ensureCanManage(params.id, session.user.id);
  if (!check.ok) return NextResponse.json({ error: check.error }, { status: check.status });
  // 2026-12-08 連続スイープ 0141 #11: Bot 作成は毎回 bcrypt.hash を走らせる
  // ため、作成→削除→作成のループで CPU を燃やせた。カテゴリ作成と同じ
  // ユーザー単位 10回/分で制限する (bcrypt の前に弾く)。
  if (isRateLimited(`bot:create:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "Bot の作成回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  // 2026-12-15 連続スイープ 0141 #1: 生 req.json() を parseJsonBody に寄せる (1MB 上限・413。
  // チャンク転送でも上限が効く)。不正 JSON・空ボディは従来通り {} 扱い。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const name = String(body.name || "").trim().slice(0, 80);
  if (!name) return NextResponse.json({ error: "Bot の名前は必須です" }, { status: 400 });
  if (!safeText(80).safeParse(name).success) {
    return NextResponse.json({ error: "Bot の名前に制御文字は使用できません" }, { status: 400 });
  }
  const count = await prisma.botToken.count({ where: { serverId: params.id } });
  if (count >= 5) {
    return NextResponse.json({ error: "Bot は1サーバーにつき5つまでです" }, { status: 400 });
  }
  const username = `bot_${randomBytes(6).toString("hex")}`;
  const botUser = await prisma.user.create({
    data: {
      username,
      displayName: name,
      passwordHash: await bcrypt.hash(randomBytes(32).toString("hex"), 10),
      isBot: true,
    },
  });
  const member = await prisma.serverMember.create({
    data: { serverId: params.id, userId: botUser.id, role: "member" },
  });
  // 日次 2026-11-17 #3: Bot にも @everyone ロールを付与する（通常の加入経路と同じ）。
  const everyoneRole = await prisma.role.findFirst({
    where: { serverId: params.id, isEveryone: true },
    select: { id: true },
  });
  if (everyoneRole) {
    await prisma.serverMemberRole.upsert({
      where: { serverMemberId_roleId: { serverMemberId: member.id, roleId: everyoneRole.id } },
      update: {},
      create: { serverMemberId: member.id, roleId: everyoneRole.id },
    });
  }
  const rawToken = randomBytes(24).toString("hex");
  const tokenHash = createHash("sha256").update(rawToken).digest("hex");
  const bot = await prisma.botToken.create({
    data: {
      serverId: params.id,
      botUserId: botUser.id,
      name,
      tokenHash,
      creatorId: session.user.id,
    },
    include: {
      botUser: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
      creator: { select: { id: true, username: true, displayName: true } },
    },
  });
  // トークンは監査ログにも残さない。
  await logAudit({ serverId: params.id, actorId: session.user.id, action: "bot.create", targetType: "bot", targetId: bot.id, targetName: bot.name, details: { botUserId: botUser.id } });
  // 平文トークンはこのレスポンスでのみ返す (一覧では二度と表示されない)。
  const { tokenHash: _tokenHash, ...botPublic } = bot;
  return NextResponse.json({ ...botPublic, token: rawToken }, { status: 201 });
}
