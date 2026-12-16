import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { bdrSceneLabel, bdrStreak, jstDayKey, shiftDayKey } from "@/lib/dayLog";

// GET ?month=YYYY-MM : 自分の BeReal の思い出 (月ごとのカレンダー用)。
// 自分の投稿だけ返す (友達の過去日は返さない)。
export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const meId = session.user.id;
  if (isRateLimited(`bdr:history:${meId}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const todayKey = jstDayKey(new Date());
  const raw = new URL(req.url).searchParams.get("month") ?? "";
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(raw) ? raw : todayKey.slice(0, 7);
  // 文字列比較で月の範囲を取る (dayKey は YYYY-MM-DD)。
  const posts = await prisma.bdrPost.findMany({
    where: { authorId: meId, dayKey: { gte: `${month}-01`, lte: `${month}-31` } },
    select: { id: true, dayKey: true, frontUrl: true, backUrl: true, caption: true, createdAt: true },
    orderBy: { dayKey: "asc" },
    take: 31,
  });
  const recent = await prisma.bdrPost.findMany({
    where: { authorId: meId, dayKey: { gte: shiftDayKey(todayKey, -400) } },
    select: { dayKey: true },
    take: 500,
  });
  const total = await prisma.bdrPost.count({ where: { authorId: meId } });
  return NextResponse.json({
    month,
    posts: posts.map((p) => ({ ...p, scene: bdrSceneLabel(p.createdAt) })),
    streak: bdrStreak(recent.map((r) => r.dayKey), todayKey),
    total,
  });
}
