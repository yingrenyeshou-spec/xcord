// POST /api/music-download { asin }: 曲を取得して ImageKit に保存する。
// 上限 (通常 5 曲/日・青バッチ 50 曲/日、JST) は枠予約 → 取得 → 保存の順で、
// 取得・保存のどこで失敗しても予約した枠を戻す (上限を消費しない)。
// 既に持っている曲は枠を消費せず既存の曲を返す。
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { getImageKit, deleteImageKitFile } from "@/lib/imagekit-server";
import { logger } from "@/lib/logger";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import {
  MusicGatewayError,
  fetchGatewayAudio,
  getGatewayTrack,
  getMusicQuota,
  refundMusicDownload,
  reserveMusicDownload,
  type GatewayTrack,
} from "@/lib/musicDownloadServer";

// 同時実行制限: 1 件で最大 80MB をメモリに抱えるため、ユーザー別同時
// 1 件 + 全体 2 件まで。超過は待たせず 429 (枠・レート制限は消費しない)。
const MAX_CONCURRENT_DOWNLOADS = 2;
const activeDownloadUsers = new Set<string>();
let activeDownloadCount = 0;

function concurrencyError(userId: string): NextResponse | null {
  if (activeDownloadUsers.has(userId)) {
    return NextResponse.json(
      { error: "すでに曲を取得中です。終わってからもう一度お試しください" },
      { status: 429 }
    );
  }
  if (activeDownloadCount >= MAX_CONCURRENT_DOWNLOADS) {
    return NextResponse.json(
      { error: "混み合っています。しばらくしてから再度お試しください" },
      { status: 429 }
    );
  }
  return null;
}

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const userId = session.user.id;

  // 同時実行の超過はレート制限を消費する前に弾く。
  const busy = concurrencyError(userId);
  if (busy) return busy;

  let body: unknown;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) {
      return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    }
    throw e;
  }
  const asin =
    body && typeof body === "object" && typeof (body as { asin?: unknown }).asin === "string"
      ? (body as { asin: string }).asin.trim()
      : "";
  if (!/^[A-Za-z0-9_-]{4,32}$/.test(asin)) {
    return NextResponse.json({ error: "曲が指定されていません" }, { status: 400 });
  }

  // 本文解析の間に他リクエストが入りうるため、取得直前に再判定して確保する
  // (判定から確保までは await を挟まないので競合しない)。
  const busyAgain = concurrencyError(userId);
  if (busyAgain) return busyAgain;
  activeDownloadUsers.add(userId);
  activeDownloadCount += 1;
  try {
    return await processMusicDownload(userId, asin);
  } finally {
    activeDownloadUsers.delete(userId);
    activeDownloadCount -= 1;
  }
}

async function processMusicDownload(userId: string, asin: string) {
  // 失敗時は枠が戻るため、ゲートウェイへの連打だけ別途抑える。
  if (isRateLimited(`music-download:${userId}`, 20, 10 * 60_000)) {
    return NextResponse.json(
      { error: "ダウンロードが多すぎます。しばらくしてから再度お試しください" },
      { status: 429 }
    );
  }

  // 枠予約 (既存曲・上限超過はここで確定し、ゲートウェイは叩かない)。
  let reserved;
  try {
    reserved = await reserveMusicDownload(userId, asin);
  } catch (err) {
    logger.error("music download reserve failed", {
      message: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json(
      { error: "処理に失敗しました。時間をおいて再度お試しください" },
      { status: 500 }
    );
  }
  if (reserved.kind === "alreadyOwned") {
    const track = await prisma.userTrack.findUnique({ where: { id: reserved.trackId } });
    return NextResponse.json({ track, quota: reserved.quota, alreadyOwned: true });
  }
  if (reserved.kind === "overLimit") {
    return NextResponse.json(
      { error: "今日のダウンロード上限に達しています", quota: reserved.quota },
      { status: 429 }
    );
  }

  const logId = reserved.logId;
  let uploadedFileId: string | null = null;
  try {
    // 曲情報 (取れなくても音声取得は試す。404 = 曲なしだけ即失敗)。
    let meta: GatewayTrack | null = null;
    try {
      meta = await getGatewayTrack(asin);
    } catch (err) {
      if (err instanceof MusicGatewayError && err.status === 404) throw err;
      if (err instanceof MusicGatewayError && err.status === 503) throw err;
      if (err instanceof MusicGatewayError && err.status === 429) throw err;
      meta = null;
    }

    const audio = await fetchGatewayAudio(asin, meta);

    const uploaded = await getImageKit().upload({
      file: audio.buffer,
      fileName: `${userId}-${asin}-${Date.now()}.${audio.ext}`,
      folder: "/music-downloads",
      useUniqueFileName: true,
    });
    uploadedFileId = uploaded.fileId ?? null;

    const track = await prisma.userTrack.create({
      data: {
        userId,
        asin,
        title: meta?.title ?? asin,
        artist: meta?.artist ?? "不明なアーティスト",
        album: meta?.album ?? null,
        durationSec: meta?.durationSec ?? null,
        coverUrl: meta?.coverUrl ?? null,
        audioUrl: uploaded.url,
        mime: audio.mime,
        sizeBytes: audio.buffer.length,
      },
    });
    return NextResponse.json({ track, quota: reserved.quota, alreadyOwned: false });
  } catch (err) {
    // どの失敗でも枠を戻す。保存済みファイルが残ったら消す (best-effort)。
    await refundMusicDownload(logId);
    if (uploadedFileId) await deleteImageKitFile(uploadedFileId).catch(() => false);
    if (err instanceof MusicGatewayError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    // 同時取得で既に保存されていた場合は既存を返す (枠は戻し済み)。
    const existing = await prisma.userTrack
      .findUnique({ where: { userId_asin: { userId, asin } } })
      .catch(() => null);
    if (existing) {
      const quota = await getMusicQuota(userId).catch(() => reserved.quota);
      return NextResponse.json({ track: existing, quota, alreadyOwned: true });
    }
    logger.error("music download failed", {
      asin,
      message: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json(
      { error: "曲の取得に失敗しました。しばらくしてから再度お試しください" },
      { status: 502 }
    );
  }
}
