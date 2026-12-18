// フォートナイトのジャムトラック音源を /music から取得する API
// (2026-12-18 ユーザー指示「ジャムトラックはみゅーじっくからしゅとくして」)。
//
// GET  /api/games/fortnite-jamtrack?id=<jamTrackId>
//   → { available, audioUrl, title, artist, durationSec, coverUrl }
//   /music で取得済みの音源 (UserTrack、asin = musicAsin) があれば返す。
//   まだ無ければ available:false (取得はしない)。
// POST /api/games/fortnite-jamtrack { id }
//   → 音源が無ければ曲追加と同じ経路 (iTunes メタデータ + 公式音源の
//     長さ照合、musicDownloadServer) で取得し、取得したユーザーの
//     UserTrack として保存する。以降は全員がその音源を参照するので
//     二重保持にならない。取得した曲は本人の /music にも並ぶ。
//   対象はレジストリに musicAsin がある固定の曲だけなので、曲追加の
//   1日上限は消費しない (任意の曲を取得できる経路にはしない)。
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { getClientIp } from "@/lib/clientIp";
import { getImageKit, deleteImageKitFile } from "@/lib/imagekit-server";
import { logger } from "@/lib/logger";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import {
  MusicGatewayError,
  fetchGatewayAudio,
  getGatewayTrack,
} from "@/lib/musicDownloadServer";
import { getJamTrackById, type JamTrackDef } from "@/lib/fortniteJamTracks";

type JamAudio = {
  available: boolean;
  audioUrl: string | null;
  title: string;
  artist: string | null;
  durationSec: number | null;
  coverUrl: string | null;
};

async function findMusicAudio(track: JamTrackDef): Promise<JamAudio> {
  const base: JamAudio = {
    available: false,
    audioUrl: track.audioUrl,
    title: track.name,
    artist: track.artist,
    durationSec: null,
    coverUrl: null,
  };
  if (track.audioUrl) return { ...base, available: true };
  if (!track.musicAsin) return base;
  const row = await prisma.userTrack.findFirst({
    where: { asin: track.musicAsin },
    orderBy: { createdAt: "asc" },
    select: { audioUrl: true, title: true, artist: true, durationSec: true, coverUrl: true },
  });
  if (!row) return base;
  return {
    available: true,
    audioUrl: row.audioUrl,
    title: row.title,
    artist: row.artist,
    durationSec: row.durationSec,
    coverUrl: row.coverUrl,
  };
}

export async function GET(req: Request) {
  const ip = getClientIp(req.headers);
  if (isRateLimited(`fortnite-jamtrack-get:${ip}`, 120, 60_000)) {
    return NextResponse.json({ error: "リクエストが多すぎます" }, { status: 429 });
  }
  const id = new URL(req.url).searchParams.get("id") ?? "";
  const track = getJamTrackById(id);
  if (!track) return NextResponse.json({ error: "曲が見つかりません" }, { status: 404 });
  try {
    return NextResponse.json(await findMusicAudio(track));
  } catch (err) {
    logger.error("fortnite jamtrack lookup failed", {
      id,
      message: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json({ error: "音源の確認に失敗しました" }, { status: 500 });
  }
}

// 同じ曲の同時取得を 1 本にまとめる (二重アップロード防止)。
const acquireInFlight = new Map<string, Promise<JamAudio>>();

async function acquireFromMusic(userId: string, track: JamTrackDef): Promise<JamAudio> {
  const existing = await findMusicAudio(track);
  if (existing.available || !track.musicAsin) return existing;
  const asin = track.musicAsin;

  let meta = null;
  try {
    meta = await getGatewayTrack(asin);
  } catch (err) {
    if (err instanceof MusicGatewayError && (err.status === 404 || err.status === 503 || err.status === 429)) {
      throw err;
    }
    meta = null;
  }
  const audio = await fetchGatewayAudio(asin, meta);

  let uploadedFileId: string | null = null;
  try {
    const uploaded = await getImageKit().upload({
      file: audio.buffer,
      fileName: `${userId}-${asin}-${Date.now()}.${audio.ext}`,
      folder: "/music-downloads",
      useUniqueFileName: true,
    });
    uploadedFileId = uploaded.fileId ?? null;
    const row = await prisma.userTrack.create({
      data: {
        userId,
        asin,
        title: meta?.title ?? track.name,
        artist: meta?.artist ?? track.artist ?? "不明なアーティスト",
        album: meta?.album ?? null,
        durationSec: meta?.durationSec ?? null,
        coverUrl: meta?.coverUrl ?? null,
        audioUrl: uploaded.url,
        mime: audio.mime,
        sizeBytes: audio.buffer.length,
      },
    });
    return {
      available: true,
      audioUrl: row.audioUrl,
      title: row.title,
      artist: row.artist,
      durationSec: row.durationSec,
      coverUrl: row.coverUrl,
    };
  } catch (err) {
    // 同時取得で既に保存されていたらそちらを返す (自分のアップロードは消す)。
    const now = await findMusicAudio(track).catch(() => null);
    if (now?.available) {
      if (uploadedFileId) await deleteImageKitFile(uploadedFileId).catch(() => false);
      return now;
    }
    if (uploadedFileId) await deleteImageKitFile(uploadedFileId).catch(() => false);
    throw err;
  }
}

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const userId = session.user.id;

  let body: unknown;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) {
      return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    }
    throw e;
  }
  const id =
    body && typeof body === "object" && typeof (body as { id?: unknown }).id === "string"
      ? (body as { id: string }).id.trim()
      : "";
  const track = getJamTrackById(id);
  if (!track || !track.musicAsin) {
    return NextResponse.json({ error: "この曲はミュージックから取得できません" }, { status: 404 });
  }
  if (isRateLimited(`fortnite-jamtrack-post:${userId}`, 10, 10 * 60_000)) {
    return NextResponse.json(
      { error: "取得リクエストが多すぎます。しばらくしてから再度お試しください" },
      { status: 429 },
    );
  }

  try {
    let flight = acquireInFlight.get(track.id);
    if (!flight) {
      flight = acquireFromMusic(userId, track).finally(() => {
        acquireInFlight.delete(track.id);
      });
      acquireInFlight.set(track.id, flight);
    }
    const result = await flight;
    if (!result.available) {
      return NextResponse.json({ error: "音源を取得できませんでした" }, { status: 502 });
    }
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof MusicGatewayError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    logger.error("fortnite jamtrack acquire failed", {
      id,
      message: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json(
      { error: "音源の取得に失敗しました。しばらくしてから再度お試しください" },
      { status: 502 },
    );
  }
}
