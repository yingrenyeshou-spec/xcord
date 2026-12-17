// YouTube 動画のダウンロード (ストリーム転送)。
// GET ?videoId=...&quality=360|720|1080|audio
// クライアントからは videoId + quality のみ受け取り、取得先 URL は
// サーバー側で再取得して検証する。サーバーには溜め込まず流す。
// ユーザー別に同時 1 件まで (プロセス内ロック)。
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { isRateLimited } from "@/lib/rateLimit";
import {
  parseYouTubeVideoId,
  isYouTubeQuality,
  resolveYouTubeDownload,
  sanitizeDownloadFilename,
  YouTubeDownloadError,
  YOUTUBE_MAX_SIZE_BYTES,
} from "@/lib/youtubeDownload";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

// ダウンロード中のユーザー (同時 1 件制限)。
const activeDownloads = new Set<string>();
// 全体同時数の上限。アカウントを増やしても転送を並行させすぎない。
const MAX_CONCURRENT_DOWNLOADS = 3;
let activeDownloadCount = 0;

const UPSTREAM_HEADER_TIMEOUT_MS = 20_000;
// contentLength が概算・不明な場合の転送上限 (200MB + 余裕)。
const STREAM_HARD_CAP_BYTES = YOUTUBE_MAX_SIZE_BYTES + 16 * 1024 * 1024;

function errorJson(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return errorJson("ログインが必要です", 401);
  const userId = session.user.id;

  if (isRateLimited(`youtube-download:${userId}`, 30, 60 * 60_000)) {
    return errorJson("ダウンロード回数が多すぎます。少し待ってください", 429);
  }

  const params = new URL(req.url).searchParams;
  const videoId = parseYouTubeVideoId(params.get("videoId") || "");
  const quality = params.get("quality");
  if (!videoId || !isYouTubeQuality(quality)) {
    return errorJson("ダウンロードの指定が不正です", 400);
  }

  if (activeDownloads.has(userId)) {
    return errorJson(
      "すでにダウンロード中です。終わってからもう一度試してください",
      429
    );
  }
  if (activeDownloadCount >= MAX_CONCURRENT_DOWNLOADS) {
    return errorJson(
      "混み合っています。少し待ってからもう一度試してください",
      429
    );
  }
  activeDownloads.add(userId);
  activeDownloadCount += 1;

  // クライアント切断で上流も止める。リスナーは転送終了まで外さない
  // (Response を返した後もストリームは続くため)。
  const upstreamController = new AbortController();
  const onClientAbort = () => upstreamController.abort();
  if (req.signal.aborted) upstreamController.abort();
  else req.signal.addEventListener("abort", onClientAbort, { once: true });

  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    activeDownloads.delete(userId);
    activeDownloadCount -= 1;
    req.signal.removeEventListener("abort", onClientAbort);
  };

  try {
    const resolved = await resolveYouTubeDownload(videoId, quality);
    if (resolved.sizeBytes !== null && resolved.sizeBytes > YOUTUBE_MAX_SIZE_BYTES) {
      finish();
      return errorJson("ファイルサイズが上限 (200MB) を超えています", 400);
    }

    // Range は形式を検証してからそのまま上流へ渡す (再開ダウンロード用)。
    const rangeHeader = req.headers.get("range");
    const range =
      rangeHeader && /^bytes=\d*-\d*$/.test(rangeHeader.trim())
        ? rangeHeader.trim()
        : null;

    const headerTimer = setTimeout(
      () => upstreamController.abort(),
      UPSTREAM_HEADER_TIMEOUT_MS
    );
    let upstream: Response;
    try {
      // 2026-12-17 連続スイープ 1741 #6: リダイレクト先もホップ毎に
      // 検証する (判定は lib の isAllowedStreamUrl と同じ https +
      // googlevideo.com)。redirect:"follow" だと allowlist 外の
      // ホストへ追従してそのままユーザーへ流してしまう。
      let currentUrl = resolved.url;
      for (let hop = 0; ; hop++) {
        upstream = await fetch(currentUrl, {
          headers: {
            "User-Agent": resolved.userAgent,
            ...(range ? { Range: range } : {}),
          },
          signal: upstreamController.signal,
          redirect: "manual",
        });
        if (![301, 302, 303, 307, 308].includes(upstream.status)) break;
        const location = upstream.headers.get("location");
        await upstream.body?.cancel().catch(() => undefined);
        if (!location || hop >= 3) {
          throw new Error("upstream redirect not allowed");
        }
        const next = new URL(location, currentUrl);
        if (
          next.protocol !== "https:" ||
          !(next.hostname === "googlevideo.com" || next.hostname.endsWith(".googlevideo.com"))
        ) {
          throw new Error("upstream redirect not allowed");
        }
        currentUrl = next.toString();
      }
    } finally {
      clearTimeout(headerTimer);
    }

    if (!upstream.ok || !upstream.body) {
      finish();
      return errorJson(
        "ダウンロードの開始に失敗しました。少し待ってからもう一度試してください",
        502
      );
    }
    const upstreamLength = Number(upstream.headers.get("content-length"));
    if (
      !range &&
      Number.isFinite(upstreamLength) &&
      upstreamLength > STREAM_HARD_CAP_BYTES
    ) {
      upstreamController.abort();
      finish();
      return errorJson("ファイルサイズが上限 (200MB) を超えています", 400);
    }

    // 転送量を数え、上限を超えたら止める。終了・中断・エラーで
    // 必ずロックを解放する。
    const reader = upstream.body.getReader();
    let transferred = 0;
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (done) {
            controller.close();
            finish();
            return;
          }
          transferred += value.byteLength;
          if (transferred > STREAM_HARD_CAP_BYTES) {
            upstreamController.abort();
            controller.error(new Error("size cap exceeded"));
            finish();
            return;
          }
          controller.enqueue(value);
        } catch (e) {
          controller.error(e);
          finish();
        }
      },
      cancel() {
        upstreamController.abort();
        finish();
      },
    });

    const filename = sanitizeDownloadFilename(resolved.title, resolved.ext);
    const asciiFallback = filename.replace(/[^\x20-\x7e]/g, "_");
    const headers = new Headers({
      "Content-Type": resolved.mimeType,
      "Content-Disposition":
        `attachment; filename="${asciiFallback}"; ` +
        `filename*=UTF-8''${encodeURIComponent(filename)}`,
      "Accept-Ranges": "bytes",
      "Cache-Control": "no-store",
    });
    const contentRange = upstream.headers.get("content-range");
    if (upstream.status === 206 && contentRange) {
      headers.set("Content-Range", contentRange);
    }
    if (Number.isFinite(upstreamLength) && upstreamLength > 0) {
      headers.set("Content-Length", String(upstreamLength));
    }

    return new Response(stream, { status: upstream.status, headers });
  } catch (e) {
    finish();
    if (req.signal.aborted) {
      // クライアントが既に切断している。返す相手はいない。
      return errorJson("ダウンロードが中断されました", 499);
    }
    if (e instanceof YouTubeDownloadError) {
      return errorJson(e.message, e.status);
    }
    return errorJson(
      "ダウンロードに失敗しました。少し待ってからもう一度試してください",
      502
    );
  }
}
