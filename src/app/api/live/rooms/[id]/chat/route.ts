import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { canViewLiveStream } from "@/lib/liveStreamAccess";
import { broadcastLiveChat } from "@/lib/liveKitServer";

type Ctx = { params: Promise<{ id: string }> };
const authorSelect = { id: true, username: true, displayName: true, avatarUrl: true, isVerified: true } as const;

async function accessibleStream(id: string, userId: string) {
  const stream = await prisma.liveStream.findUnique({ where: { id }, include: { creator: { select: { isPrivate: true } } } });
  if (!stream || stream.status !== "live" || !(await canViewLiveStream(stream, userId))) return null;
  return stream;
}

export async function GET(req: Request, context: Ctx) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  if (isRateLimited(`live-chat-read:${session.user.id}`, 30, 60_000)) return NextResponse.json({ error: "チャットの取得回数が多すぎます" }, { status: 429 });
  const { id } = await context.params;
  const stream = await accessibleStream(id, session.user.id);
  if (!stream) return NextResponse.json({ error: "配信が見つかりません" }, { status: 404 });
  const beforeText = new URL(req.url).searchParams.get("before");
  const before = beforeText ? new Date(beforeText) : null;
  if (beforeText && Number.isNaN(before?.getTime())) return NextResponse.json({ error: "カーソルが不正です" }, { status: 400 });
  const items = await prisma.liveStreamMessage.findMany({
    where: { streamId: id, ...(before ? { createdAt: { lt: before } } : {}) },
    orderBy: { createdAt: "desc" }, take: 50, include: { user: { select: authorSelect } },
  });
  return NextResponse.json({ messages: items.reverse() }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request, context: Ctx) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  if (isRateLimited(`live-chat-send:${session.user.id}`, 12, 60_000)) return NextResponse.json({ error: "送信が速すぎます。少し待ってください" }, { status: 429 });
  const { id } = await context.params;
  const stream = await accessibleStream(id, session.user.id);
  if (!stream) return NextResponse.json({ error: "配信が見つかりません" }, { status: 404 });
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "入力が不正です" }, { status: 400 }); }
  if (!stream.chatEnabled && stream.creatorId !== session.user.id) {
    return NextResponse.json({ error: "この配信はコメントがオフになっています" }, { status: 403 });
  }
  const content = typeof body?.content === "string" ? body.content.trim() : "";
  if (!content || content.length > 500) return NextResponse.json({ error: "コメントは1〜500文字で入力してください" }, { status: 400 });
  const message = await prisma.liveStreamMessage.create({ data: { streamId: id, userId: session.user.id, content }, include: { user: { select: authorSelect } } });
  const shaped = { id: message.id, content: message.content, createdAt: message.createdAt, user: message.user };
  void broadcastLiveChat(stream.roomName, shaped).catch((err) => console.error("[live.chat.broadcast] failed", err));
  return NextResponse.json({ message: shaped }, { status: 201 });
}

export async function DELETE(req: Request, context: Ctx) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-16 連続スイープ 0941 #5: コメント削除にも RL を付ける。
  if (isRateLimited(`live-chat-delete:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が速すぎます。少し待ってください" }, { status: 429 });
  }
  const { id } = await context.params;
  const stream = await accessibleStream(id, session.user.id);
  if (!stream) return NextResponse.json({ error: "配信が見つかりません" }, { status: 404 });
  const messageId = new URL(req.url).searchParams.get("messageId");
  if (!messageId || messageId.length > 128) return NextResponse.json({ error: "コメントが指定されていません" }, { status: 400 });
  const message = await prisma.liveStreamMessage.findUnique({ where: { id: messageId }, select: { id: true, streamId: true, userId: true } });
  if (!message || message.streamId !== id) return NextResponse.json({ error: "コメントが見つかりません" }, { status: 404 });
  if (message.userId !== session.user.id && stream.creatorId !== session.user.id) return NextResponse.json({ error: "削除する権限がありません" }, { status: 403 });
  await prisma.liveStreamMessage.delete({ where: { id: messageId } });
  void broadcastLiveChat(stream.roomName, { id: messageId, deleted: true }).catch((err) => console.error("[live.chat.delete.broadcast] failed", err));
  return NextResponse.json({ ok: true });
}
