import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { prismaErrorResponse } from "@/lib/apiErrors";

// P2-4: サーバーレールの並び替え。
// PATCH { order: string[] } — 参加中のサーバー id を希望の順番で渡す。
// 渡された順に ServerMember.position を 0, 1, 2, ... と振り直す。
// リストに無い参加中サーバーは後ろに詰める (position は既存値のまま残さず、
// 末尾に連続番号を振る)。他人の membership は触れない。
export async function PATCH(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const meId = session.user.id;
  let body: any = null;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "リクエストの形式が不正です" }, { status: 400 });
  }
  const order: string[] = Array.isArray(body?.order) ? body.order.filter((id: unknown): id is string => typeof id === "string") : [];
  if (order.length === 0) {
    return NextResponse.json({ error: "order が必要です" }, { status: 400 });
  }
  if (order.length > 500) {
    return NextResponse.json({ error: "order は 500 件までです" }, { status: 400 });
  }
  const memberships = await prisma.serverMember.findMany({
    where: { userId: meId },
    select: { serverId: true },
  });
  const myServerIds = new Set(memberships.map((m) => m.serverId));
  const deduped = Array.from(new Set(order)).filter((id) => myServerIds.has(id));
  const rest = memberships.map((m) => m.serverId).filter((id) => !deduped.includes(id));
  const finalOrder = [...deduped, ...rest];
  try {
    await prisma.$transaction(
      finalOrder.map((serverId, i) =>
        prisma.serverMember.update({
          where: { userId_serverId: { userId: meId, serverId } },
          data: { position: i },
        })
      )
    );
  } catch (err) {
    return prismaErrorResponse(err, "PATCH /api/servers/order");
  }
  return NextResponse.json({ ok: true, order: finalOrder });
}
