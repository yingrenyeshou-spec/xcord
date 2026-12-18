import { NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import {
  createObsIngress,
  getLiveKitConfig,
  getObsIngress,
  liveKitIngressClient,
  liveKitMissingEnv,
  obsIngressAudioNeedsUpdate,
  updateObsIngress,
  parseObsQualityPreset,
  DEFAULT_OBS_QUALITY_PRESET,
} from "@/lib/liveKitServer";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";

type Ctx = { params: Promise<{ id: string }> };

// OBS (RTMP) ingress for the host only. Reuse one RTMP ingress across broadcasts
// by updating its destination room; LiveKit keeps the stream key for reusable RTMP inputs.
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
  let regenerate = false;
  let preset: ReturnType<typeof parseObsQualityPreset> = null;
  // 2026-12-17 連続スイープ 1741 #8: 生 req.json() を
  // parseJsonBody (1MB 上限・413) に寄せる。空・不正ボディは
  // 従来どおり既定値で進める。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  regenerate = body?.regenerate === true;
  preset = parseObsQualityPreset(body?.preset);

  const client = liveKitIngressClient();
  if (!client) return NextResponse.json({ error: "ライブ配信サービスが設定されていません" }, { status: 503 });

  try {
    // Serialize provisioning across app instances. Without this lock, two rapid clicks
    // could both observe "no ingress" and allocate two persistent LiveKit ingress slots.
    return await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"live-ingress:" + session.user.id}))`;

      const stream = await tx.liveStream.findUnique({
        where: { id },
        select: { id: true, roomName: true, creatorId: true, status: true, ingressId: true },
      });
      if (!stream) return NextResponse.json({ error: "配信が見つかりません" }, { status: 404 });
      if (stream.creatorId !== session.user.id) return NextResponse.json({ error: "配信者のみ操作できます" }, { status: 403 });
      if (stream.status === "scheduled") return NextResponse.json({ error: "先に配信準備を始めてください" }, { status: 409 });
      if (stream.status === "ended") return NextResponse.json({ error: "終了済みの配信です" }, { status: 409 });

      const latestIngressStream = stream.ingressId
        ? null
        : await tx.liveStream.findFirst({
            where: { creatorId: stream.creatorId, ingressId: { not: null } },
            orderBy: { createdAt: "desc" },
            select: { ingressId: true },
          });
      let reusableIngressId = stream.ingressId || latestIngressStream?.ingressId || null;

      // Explicit rotation only: delete the old reusable endpoint and issue a new key.
      if (regenerate && reusableIngressId) {
        const existing = await getObsIngress(reusableIngressId);
        if (existing) await client.deleteIngress(reusableIngressId);
        reusableIngressId = null;
      }

      if (reusableIngressId) {
        let info = await getObsIngress(reusableIngressId);
        if (info) {
          if (!info.streamKey || !info.url) {
            return NextResponse.json({ error: "LiveKitからOBS接続情報を取得できませんでした。管理者に確認してください。" }, { status: 503 });
          }

          // Only move an inactive RTMP ingress. LiveKit rejects UpdateIngress while OBS
          // is still publishing, so ask the streamer to stop OBS instead of minting a new key.
          // 画質プリセットが指定されたときは、同じルームでも設定を更新する。
          // OBS配信中は更新できないので、その場合は設定だけ反映せず接続情報を返す。
          const roomChanged = info.roomName !== stream.roomName;
          // 既存キーにも高音質の音声設定（Opusステレオ256kbps・DTX無効）を反映する。
          // 同じルーム・プリセット未指定でも、音声設定が古ければ更新する。
          const audioNeedsUpdate = obsIngressAudioNeedsUpdate(info);
          let presetApplied = !preset && !audioNeedsUpdate;
          if (roomChanged || preset || audioNeedsUpdate) {
            try {
              await updateObsIngress(
                reusableIngressId,
                stream.roomName,
                session.user.id,
                session.user.name || session.user.id,
                preset,
                info.video,
              );
              presetApplied = true;
            } catch (err) {
              console.warn("[live.ingress] reusable ingress update failed", err instanceof Error ? err.message : err);
              if (roomChanged) {
                return NextResponse.json({
                  error: "前回のOBS接続がまだ切断されていません。OBSで「配信終了」を押してから、もう一度取得してください。",
                }, { status: 409 });
              }
            }
            info = await getObsIngress(reusableIngressId);
          }

          if (!info?.streamKey || !info.url) {
            return NextResponse.json({ error: "LiveKitからOBS接続情報を取得できませんでした。少し待って再試行してください。" }, { status: 503 });
          }

          await tx.liveStream.update({
            where: { id },
            data: {
              ingressId: info.ingressId,
              ingressUrl: info.url,
              streamKeyHash: createHash("sha256").update(info.streamKey).digest("hex"),
            },
          });
          return NextResponse.json({
            url: info.url,
            streamKey: info.streamKey,
            keyShownOnce: true,
            reused: true,
            presetApplied,
          }, { headers: { "Cache-Control": "no-store" } });
        }
      }

      // First use, or LiveKit no longer has the previously saved endpoint.
      const info = await createObsIngress(stream.roomName, session.user.id, session.user.name || session.user.id, preset ?? DEFAULT_OBS_QUALITY_PRESET);
      await tx.liveStream.update({
        where: { id },
        data: {
          ingressId: info.ingressId,
          ingressUrl: info.url,
          streamKeyHash: createHash("sha256").update(info.streamKey).digest("hex"),
        },
      });
      return NextResponse.json({
        url: info.url,
        streamKey: info.streamKey,
        keyShownOnce: true,
        reused: false,
      }, { headers: { "Cache-Control": "no-store" } });
    }, { maxWait: 5_000, timeout: 20_000 });
  } catch (err) {
    console.error("[live.ingress] create/reuse failed", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "OBS用配信キーを取得できませんでした。LiveKitのIngress設定と接続状態を確認してください。" }, { status: 503 });
  }
}
