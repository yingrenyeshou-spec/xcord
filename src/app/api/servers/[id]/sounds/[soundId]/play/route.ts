import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";

// サウンドボードの再生: サーバー全体で3秒に1回まで (連打スパム防止)。
const PLAY_COOLDOWN_MS = 3000;

// 効果音を鳴らす。呼び出し元がこのサーバーのボイスチャンネルに参加中であること
// を確認してから、そのチャンネルの参加者全員へ soundboard:played を送る。
// 在席情報は server.js のメモリ (voiceRooms) にしかないため、REST からは
// global._io のソケットルーム (voice:<channelId>) を直接見る
// (io.use で socket.data.userId が入っている)。
export async function POST(req: Request, context: { params: Promise<{ id: string; soundId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;

  const server = await prisma.server.findUnique({ where: { id: params.id } });
  if (!server) return NextResponse.json({ error: "見つかりません" }, { status: 404 });

  const member = await prisma.serverMember.findUnique({ where: { userId_serverId: { userId: me, serverId: params.id } } });
  if (!member) return NextResponse.json({ error: "このサーバーのメンバーではありません" }, { status: 403 });

  const sound = await prisma.serverSound.findUnique({ where: { id: params.soundId } });
  if (!sound || sound.serverId !== params.id) {
    return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  }

  const body = await req.json().catch(() => ({}));
  const hintChannelId = typeof body?.channelId === "string" ? body.channelId : null;

  const io = (global as any)._io;
  if (!io) return NextResponse.json({ error: "ボイスサーバーが利用できません" }, { status: 503 });

  // このサーバーのボイスチャンネル一覧 (hint があればそのチャンネルだけ調べる)。
  const voiceChannels = await prisma.channel.findMany({
    where: { serverId: params.id, type: "voice" },
    select: { id: true },
  });
  const channelsToCheck = hintChannelId
    ? voiceChannels.filter((c) => c.id === hintChannelId)
    : voiceChannels;

  let joinedChannelId: string | null = null;
  for (const ch of channelsToCheck) {
    const room: Set<string> | undefined = io.sockets?.adapter?.rooms?.get(`voice:${ch.id}`);
    if (!room) continue;
    for (const socketId of room) {
      const sock = io.sockets?.sockets?.get(socketId);
      if (sock?.data?.userId === me) {
        joinedChannelId = ch.id;
        break;
      }
    }
    if (joinedChannelId) break;
  }
  if (!joinedChannelId) {
    return NextResponse.json({ error: "ボイスチャンネルに参加していません" }, { status: 403 });
  }

  if (isRateLimited(`soundboard:${params.id}`, 1, PLAY_COOLDOWN_MS)) {
    return NextResponse.json({ error: "少し待ってからもう一度押してください" }, { status: 429 });
  }

  try {
    io.to(`voice:${joinedChannelId}`).emit("soundboard:played", {
      soundId: sound.id,
      audioUrl: sound.audioUrl,
      name: sound.name,
      userId: me,
      channelId: joinedChannelId,
    });
  } catch (err) {
    console.error("[soundboard:play] failed", err);
    return NextResponse.json({ error: "再生できませんでした" }, { status: 500 });
  }
  return NextResponse.json({ ok: true, channelId: joinedChannelId });
}
