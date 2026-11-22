import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { notExpiredWhere } from "@/lib/dmPrivacy";

export async function GET(req: Request, context: { params: Promise<{ msgId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const { searchParams } = new URL(req.url);
  const emoji = String(searchParams.get("emoji") || "").slice(0, 16);
  if (!emoji) return NextResponse.json({ error: "emoji必須" }, { status: 400 });

  // 2026-11-22 05:41 #3: 期限切れメッセージのリアクション一覧は読めない。
  // 期限切れなら 404 になり、#1 で相手画面に残っている期限切れメッセージの
  // リアクションが読めるすり抜けを防ぐ (POST 側と同じ notExpiredWhere)。
  const message = await prisma.directMessage.findFirst({ where: { id: params.msgId, ...notExpiredWhere() }, select: { senderId: true, receiverId: true } });
  if (!message) return NextResponse.json({ error: "メッセージが見つかりません" }, { status: 404 });
  if (message.senderId !== session.user.id && message.receiverId !== session.user.id) {
    return NextResponse.json({ error: "アクセス権がありません" }, { status: 403 });
  }
  // ブロック関係がある相手のリアクション一覧は読めない (DM履歴 GET と同じ確認)。
  const partnerId = message.senderId === session.user.id ? message.receiverId : message.senderId;
  const block = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: session.user.id, blockedId: partnerId },
        { blockerId: partnerId, blockedId: session.user.id },
      ],
    },
    select: { id: true },
  });
  if (block) return NextResponse.json({ error: "ブロック関係のため表示できません" }, { status: 403 });

  const rows = await prisma.dMReaction.findMany({
    where: { messageId: params.msgId, emoji },
    orderBy: { createdAt: "asc" },
    take: 100,
    include: {
      user: { select: { id: true, username: true, displayName: true, avatarUrl: true, isPrivate: true, isVerified: true, isAdmin: true } },
    },
  });
  return NextResponse.json({ users: rows.map((r) => ({ ...r.user, reactedAt: r.createdAt })) });
}
