import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { isRateLimited } from "@/lib/rateLimit";
import { getUserActivities, sanitizeActivities, setUserActivities } from "@/lib/activityStore";
import { pushActivityUpdate } from "@/lib/realtimeNotify";

// Discord風アクティビティ表示 (A): メモリ保持の共有ストア。
// server.js の presence:{online,status} には activity 欄がないため (server.js は
// 別班が編集中で触れない)、この API 経由でアクティビティを共有する。DBは使わない。
// 在席情報と同じく揮発性でよく、TTL 90秒で自然に消える。

export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const idsParam = new URL(req.url).searchParams.get("ids") || "";
  const ids = idsParam
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 200);
  return NextResponse.json({ activities: getUserActivities(ids) });
}

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const userId = session.user.id as string;
  // 連打防止: 1ユーザー 10秒に5回まで (通常は変化時のみ + 45秒ハートビート)。
  if (isRateLimited(`activity-post:${userId}`, 5, 10_000)) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  }
  let body: unknown;
  try {
    body = await parseJsonBody(req, 4096);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "too_large" }, { status: 413 });
    return NextResponse.json({ error: "bad_json" }, { status: 400 });
  }
  const items = sanitizeActivities((body as { activities?: unknown } | null)?.activities);
  if (items === null) return NextResponse.json({ error: "bad_activities" }, { status: 400 });
  setUserActivities(userId, items);
  // 2026-11-23 RT-P1-1: メモリ保持だけでなくソケットでも即配信する。
  // 受信側 (useActivity) は activity:update を購読して即時更新する。
  // 失敗しても POST 自体は成功させる (push 側で握りつぶされる)。
  pushActivityUpdate(userId, items);
  return NextResponse.json({ ok: true });
}
