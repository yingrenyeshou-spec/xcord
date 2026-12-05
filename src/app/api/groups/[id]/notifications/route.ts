import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";

const VALID_LEVELS = new Set(["all", "mentions", "none"]);

// 自分のこのグループでの通知レベルを取得
export async function GET(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const member = await prisma.groupMember.findUnique({
    where: { conversationId_userId: { conversationId: params.id, userId: session.user.id } },
    select: { notifyLevel: true },
  });
  if (!member) return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });
  return NextResponse.json({ level: member.notifyLevel });
}

// 自分のこのグループでの通知レベルを変更(all: すべて通知 / mentions: メンションのみ / none: 通知しない)
export async function PATCH(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  // 2026-11-29 連続スイープ 2141 #10: 生 req.json() を parseJsonBody に寄せる (1MB 上限・413)。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const level = typeof body.level === "string" ? body.level : "";
  if (!VALID_LEVELS.has(level)) {
    return NextResponse.json({ error: "levelは all / mentions / none のいずれかである必要があります" }, { status: 400 });
  }

  const member = await prisma.groupMember.findUnique({
    where: { conversationId_userId: { conversationId: params.id, userId: session.user.id } },
  });
  if (!member) return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });

  const updated = await prisma.groupMember.update({
    where: { conversationId_userId: { conversationId: params.id, userId: session.user.id } },
    data: { notifyLevel: level },
  });
  return NextResponse.json({ level: updated.notifyLevel });
}
