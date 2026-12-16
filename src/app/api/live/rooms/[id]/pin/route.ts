import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { broadcastLiveEvent } from "@/lib/liveKitServer";
import { isRateLimited } from "@/lib/rateLimit";

type Ctx = { params: Promise<{ id: string }> };

async function hostStream(context: Ctx) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return { error: NextResponse.json({ error: "未認証" }, { status: 401 }) };
  const { id } = await context.params;
  const stream = await prisma.liveStream.findUnique({ where: { id } });
  if (!stream) return { error: NextResponse.json({ error: "配信が見つかりません" }, { status: 404 }) };
  if (stream.creatorId !== session.user.id) return { error: NextResponse.json({ error: "配信者のみ操作できます" }, { status: 403 }) };
  if (isRateLimited(`live-pin:${session.user.id}`, 30, 60_000)) return { error: NextResponse.json({ error: "操作が速すぎます。少し待ってください" }, { status: 429 }) };
  return { stream };
}

export async function PUT(req: Request, context: Ctx) {
  const { stream, error } = await hostStream(context);
  if (!stream) return error;
  const body = await req.json().catch(() => null);
  const messageId = typeof body?.messageId === "string" ? body.messageId : null;
  const message = messageId ? await prisma.liveStreamMessage.findFirst({
    where: { id: messageId, streamId: stream.id },
    select: { id: true, content: true, user: { select: { username: true, displayName: true } } },
  }) : null;
  if (messageId && !message) return NextResponse.json({ error: "コメントが見つかりません" }, { status: 404 });
  await prisma.liveStream.update({ where: { id: stream.id }, data: { pinnedMessageId: message?.id ?? null } });
  void broadcastLiveEvent(stream.roomName, { type: "pin", message }).catch(() => undefined);
  return NextResponse.json({ message });
}
