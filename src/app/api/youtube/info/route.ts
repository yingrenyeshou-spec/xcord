// YouTube 動画の情報取得 (タイトル・長さ・サムネイル・画質の選択肢)。
// POST { url } → YouTubeInfo。ダウンロード URL は含めない。
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { isRateLimited } from "@/lib/rateLimit";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import {
  parseYouTubeVideoId,
  getYouTubeInfo,
  YouTubeDownloadError,
} from "@/lib/youtubeDownload";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 全体予算: info は失敗時に Innertube へ最大 3 回増幅するため、
// ユーザー別制限に加えて全体 60 回/分 + 同時 5 件まで。
const GLOBAL_INFO_LIMIT_PER_MIN = 60;
const MAX_CONCURRENT_INFO = 5;
const globalInfoHits: number[] = [];
let activeInfoCount = 0;

function takeGlobalInfoBudget(): boolean {
  const now = Date.now();
  while (globalInfoHits.length > 0 && now - globalInfoHits[0] >= 60_000) {
    globalInfoHits.shift();
  }
  if (globalInfoHits.length >= GLOBAL_INFO_LIMIT_PER_MIN) return false;
  globalInfoHits.push(now);
  return true;
}

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: "ログインが必要です" }, { status: 401 });
  }
  if (isRateLimited(`youtube-info:${session.user.id}`, 20, 60_000)) {
    return NextResponse.json(
      { error: "取得回数が多すぎます。少し待ってください" },
      { status: 429 }
    );
  }

  let body: unknown;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) {
      return NextResponse.json({ error: "リクエストが大きすぎます" }, { status: 413 });
    }
    return NextResponse.json({ error: "リクエストが不正です" }, { status: 400 });
  }

  const videoId = parseYouTubeVideoId(
    (body as { url?: unknown } | null)?.url
  );
  if (!videoId) {
    return NextResponse.json(
      { error: "YouTube の動画 URL を入力してください" },
      { status: 400 }
    );
  }

  // 全体予算・同時数は上流を叩く直前に確保し、終了で必ず戻す。
  if (activeInfoCount >= MAX_CONCURRENT_INFO || !takeGlobalInfoBudget()) {
    return NextResponse.json(
      { error: "混み合っています。少し待ってからもう一度試してください" },
      { status: 429 }
    );
  }
  activeInfoCount += 1;
  try {
    const info = await getYouTubeInfo(videoId);
    return NextResponse.json(info);
  } catch (e) {
    if (e instanceof YouTubeDownloadError) {
      return NextResponse.json({ error: e.message }, { status: e.status });
    }
    return NextResponse.json(
      { error: "動画情報の取得に失敗しました。少し待ってからもう一度試してください" },
      { status: 502 }
    );
  } finally {
    activeInfoCount -= 1;
  }
}
