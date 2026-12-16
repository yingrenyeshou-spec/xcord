import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { secretsEqual } from "@/lib/internalAuth";
import { isRateLimited } from "@/lib/rateLimit";
import { jstDayKey, bdrPromptAt } from "@/lib/dayLog";
import { isWebPushConfigured, sendWebPushToUser } from "@/lib/webPush";
import { filterNotifiable } from "@/lib/notifyPrefs";

// BeReal 合図通知: server.js が60秒ごとに叩く。今日の合図時刻を過ぎて
// 30分以内なら、まだ今日投稿していない購読者へ1回だけ Web Push する。
// 通知許可は設定画面で本人が有効化した人だけが購読している
// (ここでは許可を求めない)。BdrPromptLog で二重送信を防ぐ。
// 2026-12-15 連続スイープ 0741 #9:
// - オンライン中でも届くよう webPush 側で bdr_prompt を抑制対象外にした
//   (合図にはソケット/バナー経路が無い)。
// - 送信済み印は送信完了後に書く。従来は送信前に確定していたため、
//   途中で失敗するとその日は再送されなかった。失敗時は印が無いので
//   次の分チェック (窓内) で再試行される (tag 同一のため再送分は置換)。
// - 購読者は userId 順にページングし全員へ送る (従来は無順序 take:1000
//   で 1000 人超が漏れた)。
const PAGE_SIZE = 500;
const SEND_CHUNK_SIZE = 20;

export async function POST(req: Request) {
  if (!secretsEqual(req.headers.get("x-internal-secret"), process.env.INTERNAL_API_SECRET)) {
    return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  }
  if (isRateLimited("internal:bdr-prompt", 60, 60_000)) {
    return NextResponse.json({ error: "リクエストが多すぎます" }, { status: 429 });
  }
  const now = new Date();
  const dayKey = jstDayKey(now);
  const promptAt = bdrPromptAt(dayKey);
  const since = now.getTime() - promptAt.getTime();
  if (since < 0 || since > 30 * 60_000) {
    return NextResponse.json({ sent: 0, reason: "outside-window" });
  }
  // 送信済みなら静かにスキップする (印の書込は送信後。並行実行が
  // 重なった場合の二重送信は同一 tag の置換で吸収される)。
  const already = await prisma.bdrPromptLog.findUnique({
    where: { dayKey },
    select: { id: true },
  });
  if (already) {
    return NextResponse.json({ sent: 0, reason: "already-sent" });
  }
  // VAPID 未設定の間は印を書かず、設定され次第 (窓内なら) 送れるようにする。
  if (!isWebPushConfigured()) {
    return NextResponse.json({ sent: 0, reason: "not-configured" });
  }
  let sent = 0;
  let lastUserId: string | null = null;
  for (;;) {
    const subs: { userId: string }[] = await prisma.pushSubscription.findMany({
      where: lastUserId ? { userId: { gt: lastUserId } } : undefined,
      select: { userId: true },
      distinct: ["userId"],
      orderBy: { userId: "asc" },
      take: PAGE_SIZE,
    });
    if (subs.length === 0) break;
    lastUserId = subs[subs.length - 1].userId;
    const pageUserIds = subs.map((s) => s.userId);
    // 投稿済み判定はページ分だけに絞る (全投稿者の一括取得を避ける)。
    const posted = new Set(
      (
        await prisma.bdrPost.findMany({
          where: { dayKey, authorId: { in: pageUserIds } },
          select: { authorId: true },
        })
      ).map((p) => p.authorId),
    );
    // 2026-12-16 連続スイープ 0741 #12: 投稿通知 OFF の人へ合図
    // Push を送らない (bdr_post は notifyPosts 束ね)。
    const targets = await filterNotifiable(
      pageUserIds.filter((userId) => !posted.has(userId)),
      "bdr_post",
    );
    for (let i = 0; i < targets.length; i += SEND_CHUNK_SIZE) {
      const chunk = targets.slice(i, i + SEND_CHUNK_SIZE);
      const results = await Promise.all(
        chunk.map((userId) =>
          sendWebPushToUser(userId, {
            title: "BeRealタイム",
            body: "今の前と後ろを撮ろう",
            url: "/log",
            tag: `bdr-${dayKey}`,
            type: "bdr_prompt",
          }).catch(() => ({ sent: 0 })),
        ),
      );
      for (const r of results) sent += r.sent;
    }
    if (subs.length < PAGE_SIZE) break;
  }
  // 送信完了後に印を書く。create + P2002捕捉だと Prisma が
  // prisma:error をログに出すため、ON CONFLICT DO NOTHING 相当の
  // createMany(skipDuplicates) で書く (並行実行で先に書かれていれば
  // count 0 のまま。送信自体は同一 tag で置換される)。
  await prisma.bdrPromptLog.createMany({
    data: [{ dayKey, sentCount: sent }],
    skipDuplicates: true,
  });
  return NextResponse.json({ sent, dayKey });
}
