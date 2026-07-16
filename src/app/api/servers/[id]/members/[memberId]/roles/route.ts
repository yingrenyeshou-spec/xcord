import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

async function ensureOwner(serverId: string, userId: string) {
  const server = await prisma.server.findUnique({ where: { id: serverId } });
  if (!server) return { ok: false as const, status: 404, error: "見つかりません" };
  if (server.ownerId !== userId) {
    return { ok: false as const, status: 403, error: "ロールを割り当てられるのはサーバーを作成した本人のみです" };
  }
  return { ok: true as const };
}

// メンバーにロールを付与
export async function POST(req: Request, { params }: { params: { id: string; memberId: string } }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const check = await ensureOwner(params.id, session.user.id);
  if (!check.ok) return NextResponse.json({ error: check.error }, { status: check.status });

  const body = await req.json();
  const roleId = String(body.roleId || "");
  if (!roleId) return NextResponse.json({ error: "roleIdが必要です" }, { status: 400 });

  const [role, member] = await Promise.all([
    prisma.role.findUnique({ where: { id: roleId } }),
    prisma.serverMember.findUnique({ where: { id: params.memberId } }),
  ]);
  if (!role || role.serverId !== params.id) return NextResponse.json({ error: "ロールが見つかりません" }, { status: 404 });
  if (!member || member.serverId !== params.id) return NextResponse.json({ error: "メンバーが見つかりません" }, { status: 404 });

  await prisma.serverMemberRole.upsert({
    where: { serverMemberId_roleId: { serverMemberId: params.memberId, roleId } },
    update: {},
    create: { serverMemberId: params.memberId, roleId },
  });
  return NextResponse.json({ ok: true });
}

// メンバーからロールを外す
export async function DELETE(req: Request, { params }: { params: { id: string; memberId: string } }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const check = await ensureOwner(params.id, session.user.id);
  if (!check.ok) return NextResponse.json({ error: check.error }, { status: check.status });

  const { searchParams } = new URL(req.url);
  const roleId = searchParams.get("roleId") || "";
  if (!roleId) return NextResponse.json({ error: "roleIdが必要です" }, { status: 400 });

  await prisma.serverMemberRole.deleteMany({ where: { serverMemberId: params.memberId, roleId } });
  return NextResponse.json({ ok: true });
}
