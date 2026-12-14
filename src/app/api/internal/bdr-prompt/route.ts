import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { secretsEqual } from "@/lib/internalAuth";
import { isRateLimited } from "@/lib/rateLimit";
import { jstDayKey, bdrPromptAt } from "@/lib/dayLog";
import { sendWebPushToUser } from "@/lib/webPush";

// BeReal 合図通知: server.js が60秒ごとに叩く。今日の合図時刻を過ぎて
// 30分以内なら、まだ今日投稿していない購読者へ1回だけ Web Push する。
// 通知許可は設定画面で本人が有効化した人だけが購読している
// (ここでは許可を求めない)。BdrPromptLog で二重送信を防ぐ。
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
  // 既存なら静かにスキップする。create + P2002捕捉だと Prisma が
  // prisma:error を毎分ログに出すため、ON CONFLICT DO NOTHING 相当の
  // createMany(skipDuplicates) で件数判定する。
  const claimed = await prisma.bdrPromptLog.createMany({
    data: [{ dayKey }],
    skipDuplicates: true,
  });
  if (claimed.count === 0) {
    return NextResponse.json({ sent: 0, reason: "already-sent" });
  }
  const subs = await prisma.pushSubscription.findMany({
    select: { userId: true },
    distinct: ["userId"],
    take: 1000,
  });
  const posted = new Set(
    (await prisma.bdrPost.findMany({ where: { dayKey }, select: { authorId: true } })).map((p) => p.authorId),
  );
  let sent = 0;
  for (const { userId } of subs) {
    if (posted.has(userId)) continue;
    const r = await sendWebPushToUser(userId, {
      title: "BeRealタイム",
      body: "今の前と後ろを撮ろう",
      url: "/log",
      tag: `bdr-${dayKey}`,
      type: "bdr_prompt",
    }).catch(() => ({ sent: 0 }));
    sent += r.sent;
  }
  await prisma.bdrPromptLog.update({ where: { dayKey }, data: { sentCount: sent } }).catch(() => {});
  return NextResponse.json({ sent, dayKey });
}
