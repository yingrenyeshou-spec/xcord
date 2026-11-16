import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { parseJsonBody } from "@/lib/safeJson";

const userSelect = { id: true, username: true, displayName: true, avatarUrl: true } as const;

async function ensureMember(conversationId: string, userId: string) {
  const member = await prisma.groupMember.findUnique({ where: { conversationId_userId: { conversationId, userId } } });
  return !!member;
}

export async function GET(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  if (!(await ensureMember(params.id, session.user.id))) {
    return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });
  }
  const group = await prisma.groupConversation.findUnique({
    where: { id: params.id },
    include: { members: { include: { user: { select: userSelect } } } },
  });
  if (!group) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  return NextResponse.json(group);
}

// onlyAdminsInvite の変更はオーナーのみ
export async function PATCH(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  if (!(await ensureMember(params.id, session.user.id))) {
    return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });
  }
  const body = (await parseJsonBody(req)) as Record<string, any> | null;
  if (!body || typeof body !== "object") return NextResponse.json({ error: "JSONが不正です" }, { status: 400 });
  const data: any = {};
  if (typeof body.name === "string") data.name = body.name.slice(0, 50).trim() || null;
  if (typeof body.iconUrl === "string") data.iconUrl = body.iconUrl || null;
  if (typeof body.onlyAdminsInvite === "boolean") {
    const conversation = await prisma.groupConversation.findUnique({
      where: { id: params.id },
      select: { creatorId: true },
    });
    if (conversation?.creatorId !== session.user.id) {
      return NextResponse.json({ error: "この設定の変更はオーナーのみ行えます" }, { status: 403 });
    }
    data.onlyAdminsInvite = body.onlyAdminsInvite;
  }
  const group = await prisma.groupConversation.update({ where: { id: params.id }, data });
  return NextResponse.json(group);
}

// グループを退出する
export async function DELETE(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  await prisma.groupMember.deleteMany({ where: { conversationId: params.id, userId: session.user.id } });
  const remaining = await prisma.groupMember.count({ where: { conversationId: params.id } });
  if (remaining === 0) {
    await prisma.groupConversation.delete({ where: { id: params.id } }).catch(() => {});
  }
  return NextResponse.json({ ok: true });
}
