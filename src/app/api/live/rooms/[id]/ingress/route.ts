import { NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { createObsIngress, deleteObsIngress, getLiveKitConfig, liveKitMissingEnv } from "@/lib/liveKitServer";

type Ctx = { params: Promise<{ id: string }> };

// OBS (RTMP) ingress for the host only. The stream key is returned once at
// creation/regeneration; only its hash is stored, never the key itself.
export async function POST(req: Request, context: Ctx) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  if (isRateLimited(`live-ingress:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  if (!getLiveKitConfig()) {
    return NextResponse.json({ error: "ライブ配信サービスが未設定です", missingEnv: liveKitMissingEnv() }, { status: 503 });
  }
  const { id } = await context.params;
  const stream = await prisma.liveStream.findUnique({ where: { id }, select: { id: true, roomName: true, creatorId: true, status: true, ingressId: true, ingressUrl: true } });
  if (!stream) return NextResponse.json({ error: "配信が見つかりません" }, { status: 404 });
  if (stream.creatorId !== session.user.id) return NextResponse.json({ error: "配信者のみ操作できます" }, { status: 403 });
  if (stream.status === "ended") return NextResponse.json({ error: "終了済みの配信です" }, { status: 409 });
  let regenerate = false;
  try { const body = await req.json().catch(() => ({})); regenerate = body?.regenerate === true; } catch { /* empty body ok */ }
  if (stream.ingressId && !regenerate) {
    return NextResponse.json({ url: stream.ingressUrl, streamKey: null, keyShownOnce: true }, { headers: { "Cache-Control": "no-store" } });
  }
  try {
    if (stream.ingressId) await deleteObsIngress(stream.ingressId);
    const info = await createObsIngress(stream.roomName, session.user.id, session.user.name || session.user.id);
    await prisma.liveStream.update({
      where: { id },
      data: { ingressId: info.ingressId, ingressUrl: info.url, streamKeyHash: createHash("sha256").update(info.streamKey).digest("hex") },
    });
    return NextResponse.json({ url: info.url, streamKey: info.streamKey, keyShownOnce: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[live.ingress] create failed", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "OBS用配信キーを発行できませんでした。LiveKit側でIngressが有効か確認してください" }, { status: 503 });
  }
}
