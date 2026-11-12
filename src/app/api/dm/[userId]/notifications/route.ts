import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

// GET /api/dm/[userId]/notifications — この相手との DM の通知レベル。
// POST /api/dm/[userId]/notifications { level: "all" | "none" } — 変更。
// グループ DM の notifyLevel と同じ考え方（1:1 DM には会話レコードが無いため
// DMNotifySetting にペアごと持つ）。
export async function GET(_req: Request, context: { params: Promise<{ userId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  const partner = await prisma.user.findUnique({ where: { id: params.userId }, select: { id: true } });
  if (!partner) return NextResponse.json({ error: "ユーザーが見つかりません" }, { status: 404 });
  const setting = await prisma.dMNotifySetting.findUnique({
    where: { userId_partnerId: { userId: me, partnerId: params.userId } },
  });
  return NextResponse.json({ level: setting?.level ?? "all" });
}

export async function POST(req: Request, context: { params: Promise<{ userId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  if (params.userId === me) return NextResponse.json({ error: "自分自身には設定できません" }, { status: 400 });
  const body = await req.json().catch(() => ({}));
  const level = body.level;
  if (level !== "all" && level !== "none") {
    return NextResponse.json({ error: "level は all か none です" }, { status: 400 });
  }
  const partner = await prisma.user.findUnique({ where: { id: params.userId }, select: { id: true } });
  if (!partner) return NextResponse.json({ error: "ユーザーが見つかりません" }, { status: 404 });
  const blocked = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: me, blockedId: params.userId },
        { blockerId: params.userId, blockedId: me },
      ],
    },
  });
  if (blocked) return NextResponse.json({ error: "このユーザーとの DM は利用できません" }, { status: 403 });
  const setting = await prisma.dMNotifySetting.upsert({
    where: { userId_partnerId: { userId: me, partnerId: params.userId } },
    update: { level },
    create: { userId: me, partnerId: params.userId, level },
  });
  return NextResponse.json({ level: setting.level });
}
