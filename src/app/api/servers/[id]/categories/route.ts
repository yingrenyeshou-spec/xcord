import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { logAudit } from "@/lib/auditLog";
import { hasServerPermission } from "@/lib/permissions";
import { pushServerEvent } from "@/lib/realtimeNotify";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { safeText } from "@/lib/validation";
import { isRateLimited } from "@/lib/rateLimit";

const MAX_CATEGORIES_PER_SERVER = 50;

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
  // ロール一覧 GET と同じく、サーバーメンバーであることを確認する。
  const member = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId: session.user.id, serverId: params.id } },
  });
  if (!member) {
    return NextResponse.json({ error: "このサーバーのメンバーではありません" }, { status: 403 });
  }
  const categories = await prisma.category.findMany({ where: { serverId: params.id }, orderBy: { position: "asc" } });
  return NextResponse.json(categories);
}

export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-15 連続スイープ 0141 #11: RL を認証直後へ前倒し (従来は認可DB・
  // ボディ解析の後で、連打が重処理を無制限に叩けた。失敗試行も数える)。
  // カテゴリは1サーバー50件まで。作成の連打も1分に10回まで。
  if (isRateLimited(`category:create:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "カテゴリの作成回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  const check = await ensureCanManage(params.id, session.user.id);
  if (!check.ok) return NextResponse.json({ error: check.error }, { status: check.status });

  let body: any;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (!body) return NextResponse.json({ error: "リクエストの形式が不正です" }, { status: 400 });
  const name = String(body.name || "").slice(0, 40).trim();
  if (!name) return NextResponse.json({ error: "カテゴリ名は必須です" }, { status: 400 });
  if (!safeText(40).safeParse(name).success) {
    return NextResponse.json({ error: "カテゴリ名に制御文字は使用できません" }, { status: 400 });
  }
  // 2026-12-15 日次 低優先: 50件上限のチェック→作成と position 採番を
  // サーバー単位のアドバイザリロックで直列化する (同時作成で上限超過・
  // position 重複しないように。チャンネル作成と同じ方式)。
  const category = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`categories:${params.id}`}))`;
    const categoryCount = await tx.category.count({ where: { serverId: params.id } });
    if (categoryCount >= MAX_CATEGORIES_PER_SERVER) return null;
    const maxPos = await tx.category.aggregate({ where: { serverId: params.id }, _max: { position: true } });
    return tx.category.create({
      data: { serverId: params.id, name, position: (maxPos._max.position ?? 0) + 1 },
    });
  });
  if (!category) {
    return NextResponse.json({ error: `カテゴリは1サーバーにつき最大${MAX_CATEGORIES_PER_SERVER}個までです` }, { status: 400 });
  }
  pushServerEvent(params.id, "server:category-update", { action: "created", category });
  await logAudit({ serverId: params.id, actorId: session.user.id, action: "category.create", targetType: "category", targetId: category.id, targetName: category.name });
  return NextResponse.json(category);
}
