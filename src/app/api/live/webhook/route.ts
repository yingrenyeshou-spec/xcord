import { NextResponse } from "next/server";
import { WebhookReceiver } from "livekit-server-sdk";
import { prisma } from "@/lib/prisma";
import { getLiveKitConfig } from "@/lib/liveKitServer";
import { isRateLimited } from "@/lib/rateLimit";
import { getClientIp } from "@/lib/clientIp";
import { ensureLiveArchiveStarted, finalizeLiveArchiveEgress, stopLiveArchiveForStream } from "@/lib/liveArchive";

// 2026-12-16 連続スイープ 0941 #1: middleware の公開例外で到達可能に
// したため、未認証の巨大ボディ受付にならないよう署名検証の前に
// IP 単位 RL と 64KB 上限のストリーム読みを行う (LiveKit の webhook
// 本文は通常数 KB)。
const MAX_WEBHOOK_BODY_BYTES = 64 * 1024;

async function readBodyWithLimit(req: Request): Promise<string | null> {
  const declared = Number(req.headers.get("content-length") || 0);
  if (Number.isFinite(declared) && declared > MAX_WEBHOOK_BODY_BYTES) return null;
  if (!req.body) {
    const text = await req.text();
    return text.length > MAX_WEBHOOK_BODY_BYTES ? null : text;
  }
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_WEBHOOK_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const buf = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    buf.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder().decode(buf);
}

export async function POST(req: Request) {
  if (isRateLimited(`live-webhook:ip:${getClientIp(req.headers)}`, 120, 60_000)) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }
  const config = getLiveKitConfig();
  if (!config) return NextResponse.json({ error: "Webhook is not configured" }, { status: 503 });
  const authorization = req.headers.get("authorization");
  if (!authorization) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const rawBody = await readBodyWithLimit(req);
    if (rawBody === null) {
      return NextResponse.json({ error: "Payload too large" }, { status: 413 });
    }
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
