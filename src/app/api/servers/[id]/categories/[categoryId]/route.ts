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

export async function PATCH(req: Request, context: { params: Promise<{ id: string; categoryId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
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
  const data: any = {};
  if (typeof body.name === "string") {
    const name = body.name.slice(0, 40).trim();
    if (!name) return NextResponse.json({ error: "カテゴリ名は必須です" }, { status: 400 });
    if (!safeText(40).safeParse(name).success) {
      return NextResponse.json({ error: "カテゴリ名に制御文字は使用できません" }, { status: 400 });
    }
    data.name = name;
  }
  if (typeof body.position === "number") {
    // 非有限値（position: 1e999 → JSON パースで Infinity）は Prisma の Int 更新で 500 になるため 400 にする。
    // 1.5 のような有限値は従来通り floor される。
    if (!Number.isFinite(body.position)) return NextResponse.json({ error: "位置が不正です" }, { status: 400 });
    // 2026-12-15 連続スイープ 0141 #5: 有限でも 3000000000 級は Prisma の
    // Int (32bit) を溢れて未捕捉 500 になる。0〜10000 にクランプする
    // (後段で兄弟件数に合わせて再採番されるため実害なし)。
    data.position = Math.max(0, Math.min(10000, Math.floor(body.position)));
  }

  // カテゴリ編集の連打も作成と同じくユーザー単位1分に10回まで。
  if (isRateLimited(`category:edit:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "カテゴリの編集回数が多すぎます。少し待ってください" }, { status: 429 });
  }

  const current = await prisma.category.findUnique({ where: { id: params.categoryId }, select: { id: true, serverId: true, position: true } });
  if (!current || current.serverId !== params.id) return NextResponse.json({ error: "見つかりません" }, { status: 404 });

  const category = await prisma.$transaction(async (tx) => {
    const nextPosition = typeof data.position === "number" ? Math.max(0, Math.floor(data.position)) : current.position;
    const updated = await tx.category.update({ where: { id: params.categoryId }, data: { ...data, position: nextPosition } });
    const siblings = await tx.category.findMany({ where: { serverId: params.id, id: { not: params.categoryId } }, orderBy: [{ position: "asc" }, { createdAt: "asc" }], select: { id: true } });
    const clamped = Math.min(nextPosition, siblings.length);
    const ordered = [...siblings]; ordered.splice(clamped, 0, { id: params.categoryId });
    await Promise.all(ordered.map((item, idx) => tx.category.update({ where: { id: item.id }, data: { position: idx } })));
    return tx.category.findUnique({ where: { id: params.categoryId } });
  });
  pushServerEvent(params.id, "server:category-update", { action: "updated", category });
  await logAudit({ serverId: params.id, actorId: session.user.id, action: "category.update", targetType: "category", targetId: category.id, targetName: category.name });
  return NextResponse.json(category);
}

export async function DELETE(_: Request, context: { params: Promise<{ id: string; categoryId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-11 連続スイープ 0941 #5: PATCH と同じ 10回/分のバケット (編集・削除の往復をまとめて制限)。
  if (isRateLimited(`category:edit:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const check = await ensureCanManage(params.id, session.user.id);
  if (!check.ok) return NextResponse.json({ error: check.error }, { status: check.status });

  const deletedCategory = await prisma.category.findUnique({ where: { id: params.categoryId }, select: { name: true, serverId: true } });
  if (!deletedCategory || deletedCategory.serverId !== params.id) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  // カテゴリ削除時、所属チャンネルは未分類に戻す(チャンネル自体は削除しない)
  await prisma.channel.updateMany({ where: { categoryId: params.categoryId }, data: { categoryId: null } });
  await prisma.category.delete({ where: { id: params.categoryId } });
  await logAudit({ serverId: params.id, actorId: session.user.id, action: "category.delete", targetType: "category", targetId: params.categoryId, targetName: deletedCategory?.name || null });
  pushServerEvent(params.id, "server:category-update", { action: "deleted", categoryId: params.categoryId });
  return NextResponse.json({ ok: true });
}
