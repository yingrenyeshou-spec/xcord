import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";

const LEVELS = new Set(["all", "mentions", "none"]);

// POST /api/servers/[id]/mute  body: { notifyLevel?: "all"|"mentions"|"none", muted?: boolean }
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  // 2026-12-11 連続スイープ 0141 #7: サーバーのミュート変更は 30回/分まで
  if (isRateLimited(`server-mute:${me}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const member = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId: me, serverId: params.id } },
    select: { id: true },
  });
  if (!member) return NextResponse.json({ error: "このサーバーのメンバーではありません" }, { status: 403 });
  const body = await req.json().catch(() => ({}));
  const data: any = {};
  if (typeof body.notifyLevel === "string" && LEVELS.has(body.notifyLevel)) data.notifyLevel = body.notifyLevel;
  if (typeof body.muted === "boolean") data.muted = body.muted;
  // 「通知しない」はミュートと同じ扱いにする（レールのアイコン表示と集計で使う）。
  if (data.notifyLevel === "none") data.muted = true;
  if (data.notifyLevel && data.notifyLevel !== "none" && data.muted === undefined) data.muted = false;
  if (Object.keys(data).length === 0) return NextResponse.json({ error: "指定が不正です" }, { status: 400 });
  const updated = await prisma.serverMember.update({ where: { id: member.id }, data, select: { muted: true, notifyLevel: true } });
  return NextResponse.json({ serverId: params.id, ...updated });
}
