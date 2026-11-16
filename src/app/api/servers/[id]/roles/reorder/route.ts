import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { pushServerEvent } from "@/lib/realtimeNotify";
import { parseJsonBody } from "@/lib/safeJson";

// ロールの並び替え(サーバーを作成した本人のみ)。
// roleIds は上位から下位への順で渡し、position を降順(先頭が最大)で振り直す。
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const server = await prisma.server.findUnique({ where: { id: params.id } });
  if (!server) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (server.ownerId !== session.user.id) {
    return NextResponse.json({ error: "並び替えができるのはサーバーを作成した本人のみです" }, { status: 403 });
  }

  const body: any = await parseJsonBody(req);
  if (!body) return NextResponse.json({ error: "リクエストの形式が不正です" }, { status: 400 });
  const roleIds: string[] = Array.isArray(body.roleIds) ? body.roleIds : [];
  if (roleIds.length === 0) return NextResponse.json({ error: "roleIdsが必要です" }, { status: 400 });

  const roles = await prisma.role.findMany({ where: { serverId: params.id, id: { in: roleIds } } });
  if (roles.length !== roleIds.length) return NextResponse.json({ error: "ロールが見つかりません" }, { status: 404 });

  const total = roleIds.length;
  await prisma.$transaction(
    roleIds.map((id, idx) => prisma.role.update({ where: { id }, data: { position: total - idx } }))
  );
  pushServerEvent(params.id, "server:role-update", { action: "reordered", roleIds });
  return NextResponse.json({ ok: true });
}
