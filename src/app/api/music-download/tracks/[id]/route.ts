// DELETE /api/music-download/tracks/{id}: 自分の曲を削除する。
// MusicDownloadLog は残るため、その日のダウンロード枠は戻らない。
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { deleteImageKitAttachments } from "@/lib/imagekit-server";
import { prismaErrorResponse } from "@/lib/apiErrors";
import { isRateLimited } from "@/lib/rateLimit";

export async function DELETE(_req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-17 連続スイープ 1741 #9: DB削除＋ImageKit外部削除にRLが無かった。
  if (isRateLimited(`music-download-track-delete:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  try {
    const track = await prisma.userTrack.findFirst({
      where: { id: params.id, userId: session.user.id },
      select: { id: true, audioUrl: true },
    });
    if (!track) return NextResponse.json({ error: "曲が見つかりません" }, { status: 404 });
    await prisma.userTrack.delete({ where: { id: track.id } });
    // 音声ファイルも消す (他から参照されていれば残す判定込み・best-effort)。
    await deleteImageKitAttachments([track.audioUrl]).catch(() => {});
    return NextResponse.json({ ok: true });
  } catch (err) {
    return prismaErrorResponse(err, "music-download track delete");
  }
}
