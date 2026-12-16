import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canViewLiveArchive } from "@/lib/liveStreamAccess";
import { createLiveArchiveDownloadUrl } from "@/lib/liveKitServer";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string }> };

function matchesEdgeSecret(expected: string, supplied: string): boolean {
  if (!expected || !supplied) return false;
  const expectedBytes = Buffer.from(expected);
  const suppliedBytes = Buffer.from(supplied);
  return expectedBytes.length === suppliedBytes.length && timingSafeEqual(expectedBytes, suppliedBytes);
}

/**
 * Internal source-URL endpoint for the Cloudflare Worker.
 * The browser must use /archive; the Worker calls this route, then streams
 * the object from storage so the video bytes never pass through Render.
 */
export async function GET(req: Request, context: Ctx) {
  const expectedSecret = process.env.LIVE_ARCHIVE_EDGE_SECRET || "";
  const suppliedSecret = req.headers.get("x-xcord-archive-edge-secret") || "";
  if (!matchesEdgeSecret(expectedSecret, suppliedSecret)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const { id } = await context.params;
  const stream = await prisma.liveStream.findUnique({
    where: { id },
    include: { creator: { select: { isPrivate: true } } },
  });
  if (!stream || !(await canViewLiveArchive(stream, session.user.id))) {
    return NextResponse.json({ error: "アーカイブが見つかりません" }, { status: 404 });
  }
  if (stream.archiveStatus !== "ready" || !stream.archiveObjectKey) {
    return NextResponse.json({ error: "アーカイブはまだ再生できません" }, { status: 409 });
  }

  try {
    // Every byte-range request gets a fresh, short-lived URL. The signed URL
    // never reaches the browser; the Worker consumes it server-side.
    const url = createLiveArchiveDownloadUrl(stream.archiveObjectKey, 60);
    return NextResponse.json(
      { url },
      {
        headers: {
          "Cache-Control": "private, no-store, max-age=0",
          Pragma: "no-cache",
          "X-Content-Type-Options": "nosniff",
        },
      },
    );
  } catch (error) {
    console.error("[live.archive.sign] failed", error instanceof Error ? error.message : error);
    return NextResponse.json(
      { error: "アーカイブURLを発行できませんでした" },
      { status: 502, headers: { "Cache-Control": "private, no-store, max-age=0" } },
    );
  }
}
