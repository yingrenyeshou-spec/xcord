import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canViewLiveArchive } from "@/lib/liveStreamAccess";
import { createLiveArchiveDownloadUrl } from "@/lib/liveKitServer";
import { deleteLiveArchive, LiveArchiveActionError, retryLiveArchiveFromList } from "@/lib/liveArchive";
import { isRateLimited } from "@/lib/rateLimit";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string }> };

// The object bucket is private. Proxy byte-range requests through this authenticated
// endpoint instead of returning a permanent/public storage URL.
export async function GET(req: Request, context: Ctx) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-17 連続スイープ 1741 #7: GET にも RL を付ける
  // (DELETE/POST にはあった)。再生・シークの Range リクエストを
  // 妨げないよう 120回/分と緩めにし、接続占有だけを抑える。
  if (isRateLimited(`live-archive-playback:${session.user.id}`, 120, 60_000)) {
    return NextResponse.json({ error: "再生リクエストが多すぎます。少し待ってください" }, { status: 429 });
  }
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
    // 2026-12-17 連続スイープ 1741 #7: Range は形式を検証してから
    // 上流へ渡す (youtube/download と同じ形式。マルチレンジ等は
    // 無視して全量取得に落とす)。
    const rangeHeader = req.headers.get("range");
    const range =
      rangeHeader && /^bytes=\d*-\d*$/.test(rangeHeader.trim())
        ? rangeHeader.trim()
        : null;
    // ヘッダー受信までのタイムアウト (本文のストリーミング自体は
    // 長時間続くため、fetch が返ったらタイマーは外す)。
    // クライアント切断時は上流も止める。
    const upstreamController = new AbortController();
    const onClientAbort = () => upstreamController.abort();
    if (req.signal.aborted) upstreamController.abort();
    else req.signal.addEventListener("abort", onClientAbort, { once: true });
    const headerTimer = setTimeout(() => upstreamController.abort(), 20_000);
    let upstream: Response;
    try {
      upstream = await fetch(url, {
        method: "GET",
        headers: range ? { Range: range } : undefined,
        cache: "no-store",
        redirect: "error",
        signal: upstreamController.signal,
      });
    } finally {
      clearTimeout(headerTimer);
    }
    if (!upstream.ok && upstream.status !== 206) {
      await upstream.body?.cancel().catch(() => undefined);
      return NextResponse.json({ error: "動画ファイルを取得できませんでした" }, { status: upstream.status === 404 ? 404 : 502 });
    }
    // ?download=1 で保存ダイアログを出す。通常再生は inline のまま。
    const wantsDownload = new URL(req.url).searchParams.get("download") === "1";
    const headers = new Headers({
      "Content-Type": upstream.headers.get("content-type") || "video/mp4",
      "Accept-Ranges": upstream.headers.get("accept-ranges") || "bytes",
      "Cache-Control": "private, no-store, max-age=0",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": wantsDownload
        ? `attachment; filename="live-${stream.id}.mp4"`
        : "inline",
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

function actionErrorResponse(error: unknown, fallback: string) {
  if (error instanceof LiveArchiveActionError) {
    return NextResponse.json({ error: error.message }, { status: error.status });
  }
  console.error("[live.archive.action] failed", error instanceof Error ? error.message : error);
  return NextResponse.json({ error: error instanceof Error ? error.message : fallback }, { status: 400 });
}

// Owner-only: delete the stored archive video (S3 object + DB fields).
export async function DELETE(_req: Request, context: Ctx) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  if (isRateLimited(`live-archive-delete:${session.user.id}`, 20, 60_000)) {
    return NextResponse.json({ error: "操作回数が多すぎます" }, { status: 429 });
  }
  const { id } = await context.params;
  try {
    await deleteLiveArchive(id, session.user.id);
    return NextResponse.json({ ok: true, archiveStatus: "deleted" });
  } catch (error) {
    return actionErrorResponse(error, "アーカイブを削除できませんでした");
  }
}

// Owner-only retry: POST { action: "retry" }.
export async function POST(req: Request, context: Ctx) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  if (isRateLimited(`live-archive-retry:${session.user.id}`, 20, 60_000)) {
    return NextResponse.json({ error: "操作回数が多すぎます" }, { status: 429 });
  }
  // 2026-12-17 連続スイープ 1741 #8: 生 req.json() を
  // parseJsonBody (1MB 上限・413) に寄せる。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (body?.action !== "retry") return NextResponse.json({ error: "不明な操作です" }, { status: 400 });
  const { id } = await context.params;
  try {
    const result = await retryLiveArchiveFromList(id, session.user.id);
    return NextResponse.json({ ok: true, archiveStatus: result.archiveStatus });
  } catch (error) {
    return actionErrorResponse(error, "アーカイブを再試行できませんでした");
  }
}
