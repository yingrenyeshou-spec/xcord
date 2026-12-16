import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { canViewLiveStream } from "@/lib/liveStreamAccess";
import { isLiveCoHost } from "@/lib/liveCoHosts";
import { createLiveKitToken, getLiveKitConfig } from "@/lib/liveKitServer";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(_req: Request, context: Ctx) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  if (isRateLimited(`live-token:${session.user.id}`, 12, 60_000)) return NextResponse.json({ error: "接続回数が多すぎます" }, { status: 429 });
  const config = getLiveKitConfig();
  if (!config) return NextResponse.json({ error: "ライブ配信サービスが未設定です" }, { status: 503 });
  const { id } = await context.params;
  const stream = await prisma.liveStream.findUnique({ where: { id }, include: { creator: { select: { isPrivate: true } } } });
  if (!stream || stream.status === "ended") return NextResponse.json({ error: "配信が見つかりません" }, { status: 404 });
  const isHost = stream.creatorId === session.user.id;
  if (stream.status === "scheduled") return NextResponse.json({ error: "配信はまだ始まっていません" }, { status: 409 });
  // 共同配信者は配信開始前から入れる。ただしブロック/BAN等の視聴制限は通常どおり適用する。
  const isCoHost = !isHost && isLiveCoHost(stream.coHostIds, session.user.id) && (await canViewLiveStream(stream, session.user.id));
  if (!isHost && !isCoHost && (stream.status !== "live" || !(await canViewLiveStream(stream, session.user.id)))) {
    return NextResponse.json({ error: "この配信を視聴する権限がありません" }, { status: 404 });
  }
  try {
    const token = await createLiveKitToken({
      identity: session.user.id,
      name: session.user.name || session.user.id,
      roomName: stream.roomName,
      canPublish: isHost || isCoHost,
    });
    return NextResponse.json({ token, url: config.url, role: isHost ? "host" : isCoHost ? "cohost" : "viewer" }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "配信接続トークンを作成できませんでした" }, { status: 503 });
  }
}
