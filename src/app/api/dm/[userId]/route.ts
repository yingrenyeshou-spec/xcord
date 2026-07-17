import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";

// 特定ユーザーとのDM履歴取得
export async function GET(_: Request, { params }: { params: { userId: string } }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  const other = params.userId;

  const messages = await prisma.directMessage.findMany({
    where: {
      OR: [
        { senderId: me, receiverId: other },
        { senderId: other, receiverId: me },
      ],
    },
    orderBy: { createdAt: "asc" },
    take: 200,
    include: {
      sender: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
      reactions: { select: { userId: true, emoji: true } },
    },
  });

  await prisma.directMessage.updateMany({
    where: { senderId: other, receiverId: me, read: false },
    data: { read: true },
  });

  return NextResponse.json(messages);
}

// DM送信
export async function POST(req: Request, { params }: { params: { userId: string } }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  // ブロック関係チェック(どちらかがブロックしていたら送信不可)
  const block = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: session.user.id, blockedId: params.userId },
        { blockerId: params.userId, blockedId: session.user.id },
      ],
    },
  });
  if (block) return NextResponse.json({ error: "ブロック関係のためDMを送信できません" }, { status: 403 });

  // スパム対策: 10秒間に10件まで
  if (isRateLimited(`dm:${session.user.id}`, 10, 10_000)) {
    return NextResponse.json({ error: "メッセージの送信間隔が短すぎます" }, { status: 429 });
  }

  const body = await req.json();
  const content = String(body.content || "").slice(0, 2000);
  const images: string[] = Array.isArray(body.images) ? body.images.slice(0, 4) : [];
  if (!content.trim() && images.length === 0) return NextResponse.json({ error: "内容が空です" }, { status: 400 });

  const dm = await prisma.directMessage.create({
    data: {
      senderId: session.user.id,
      receiverId: params.userId,
      content,
      imageUrl: images[0] || body.imageUrl || null,
      images,
    },
    include: {
      sender: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
    },
  });

  // DMは通知一覧に残さない(DM受信箱の未読表示で十分なため)。
  // リアルタイムのポップアップ通知は socket.js の dm:send ハンドラ側で別途処理する。

  return NextResponse.json({ ...dm, reactions: [] });
}
