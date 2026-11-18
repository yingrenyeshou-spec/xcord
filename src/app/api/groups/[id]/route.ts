import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { parseJsonBody } from "@/lib/safeJson";
import { pushGroupMemberRemoved } from "@/lib/realtimeNotify";
import { groupNameSchema } from "@/lib/validation";
import { safeHref } from "@/lib/safeHref";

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
  if (typeof body.name === "string") {
    // 作成時と同じ groupNameSchema を通す (制御文字チェック)。
    const nameRaw = body.name.slice(0, 50).trim();
    if (nameRaw && !groupNameSchema.safeParse(nameRaw).success) {
      return NextResponse.json({ error: "グループ名に制御文字は使用できません" }, { status: 400 });
    }
    data.name = nameRaw || null;
  }
  // iconUrl は safeHref + http(s) 限定 (カスタム絵文字の imageUrl と同じ)。
  if (typeof body.iconUrl === "string") data.iconUrl = safeHref(body.iconUrl.trim().slice(0, 1000)) || null;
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
  const conversation = await prisma.groupConversation.findUnique({
    where: { id: params.id },
    select: { id: true, creatorId: true },
  });
  if (!conversation) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  const deleted = await prisma.groupMember.deleteMany({ where: { conversationId: params.id, userId: session.user.id } });
  // 非メンバー(既に退出済み含む)の退出は 403。count を見ずに ok:true を返すと
  // 誤操作が成功に見え、pushGroupMemberRemoved まで発火してしまう。
  if (deleted.count === 0) {
    return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });
  }
  const remaining = await prisma.groupMember.count({ where: { conversationId: params.id } });
  if (remaining === 0) {
    await prisma.groupConversation.delete({ where: { id: params.id } }).catch(() => {});
  } else if (conversation.creatorId === session.user.id) {
    // オーナー退出時: 管理人を優先し、次に最古参の残りメンバーへ creatorId を自動譲渡する。
    // 譲渡しないと管理人の任命・招待制限の変更が誰にもできなくなりグループが管理不能になる。
    const successor = await prisma.groupMember.findFirst({
      where: { conversationId: params.id },
      orderBy: [{ isAdmin: "desc" }, { joinedAt: "asc" }],
      select: { userId: true },
    });
    if (successor) {
      await prisma.groupConversation.update({ where: { id: params.id }, data: { creatorId: successor.userId } });
    }
  }
  // 退出した本人のソケットを group 部屋から外し、退出を通知する (キックと同じ経路)。
  // (内部で失敗しても退出自体は成功しているため、レスポンスは待たない)
  pushGroupMemberRemoved(params.id, session.user.id);
  return NextResponse.json({ ok: true });
}
