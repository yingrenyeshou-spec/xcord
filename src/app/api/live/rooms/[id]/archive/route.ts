import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canViewLiveArchive } from "@/lib/liveStreamAccess";
import { createLiveArchiveDownloadUrl } from "@/lib/liveKitServer";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string }> };

// The object bucket is private. Proxy byte-range requests through this authenticated
// endpoint instead of returning a permanent/public storage URL.
export async function GET(req: Request, context: Ctx) {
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
    const url = createLiveArchiveDownloadUrl(stream.archiveObjectKey, 300);
    const range = req.headers.get("range");
    const upstream = await fetch(url, {
      method: "GET",
      headers: range ? { Range: range } : undefined,
      cache: "no-store",
      redirect: "error",
    });
    if (!upstream.ok && upstream.status !== 206) {
      await upstream.body?.cancel().catch(() => undefined);
      return NextResponse.json({ error: "動画ファイルを取得できませんでした" }, { status: upstream.status === 404 ? 404 : 502 });
    }
    const headers = new Headers({
      "Content-Type": upstream.headers.get("content-type") || "video/mp4",
      "Accept-Ranges": upstream.headers.get("accept-ranges") || "bytes",
      "Cache-Control": "private, no-store, max-age=0",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": "inline",
      "Cross-Origin-Resource-Policy": "same-origin",
    });
    for (const header of ["content-length", "content-range", "last-modified", "etag"]) {
      const value = upstream.headers.get(header);
      if (value) headers.set(header, value);
    }
    return new Response(upstream.body, { status: upstream.status, headers });
  } catch (error) {
    console.error("[live.archive.playback] failed", error instanceof Error ? error.message : error);
    return NextResponse.json({ error: "アーカイブを再生できませんでした。保存先の設定を確認してください" }, { status: 502 });
  }
}
