import { NextResponse } from "next/server";
import { WebhookReceiver } from "livekit-server-sdk";
import { prisma } from "@/lib/prisma";
import { getLiveKitConfig } from "@/lib/liveKitServer";
import { ensureLiveArchiveStarted, finalizeLiveArchiveEgress, stopLiveArchiveForStream } from "@/lib/liveArchive";

export async function POST(req: Request) {
  const config = getLiveKitConfig();
  if (!config) return NextResponse.json({ error: "Webhook is not configured" }, { status: 503 });
  const authorization = req.headers.get("authorization");
  if (!authorization) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const rawBody = await req.text();
    const event = await new WebhookReceiver(config.apiKey, config.apiSecret).receive(rawBody, authorization);
    if (event.event === "ingress_started" && event.ingressInfo?.roomName) {
      await prisma.liveStream.updateMany({
        where: { roomName: event.ingressInfo.roomName, status: "starting" },
        data: { status: "live", startedAt: new Date() },
      });
      const stream = await prisma.liveStream.findFirst({
        where: { roomName: event.ingressInfo.roomName, status: "live" },
        select: { id: true },
      });
      if (stream) await ensureLiveArchiveStarted(stream.id);
    }

    if (event.event === "egress_ended" && event.egressInfo) {
      await finalizeLiveArchiveEgress(event.egressInfo);
    }
    if (event.event === "room_finished" && event.room?.name) {
      const activeStreams = await prisma.liveStream.findMany({
        where: { roomName: event.room.name, status: { in: ["starting", "live"] } },
        select: { id: true },
      });
      await Promise.all(activeStreams.map((stream) => stopLiveArchiveForStream(stream.id)));
      await prisma.liveStream.updateMany({
        where: { roomName: event.room.name, status: { in: ["starting", "live"] } },
        data: { status: "ended", endedAt: new Date() },
      });
    }
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "Invalid webhook" }, { status: 401 });
  }
}
