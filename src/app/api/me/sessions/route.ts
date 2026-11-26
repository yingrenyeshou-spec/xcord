import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const currentSid = (session.user as any).sid as string | undefined;
  // 2026-11-26 日次 #18: 30日以上 lastSeenAt が更新されていない行を
  // GET のついでに掃除する（JWT は 30 日で切れるため、残っても使えない
  // 行）。現在のセッション行は対象外にする。失敗しても一覧は返す。
  const staleBefore = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  await prisma.loginSession
    .deleteMany({
      where: {
        userId: session.user.id,
        lastSeenAt: { lt: staleBefore },
        ...(currentSid ? { id: { not: currentSid } } : {}),
      },
    })
    .catch(() => {});

  // 2026-11-26 日次 #18: 上限 50 件を付ける（Cookie を消してログインし
  // 直すたびに増える行を全件返していた）。
  const sessions = await prisma.loginSession.findMany({
    where: { userId: session.user.id },
    orderBy: { createdAt: "desc" },
    take: 50,
  });

  return NextResponse.json(sessions.map((s) => ({ ...s, isCurrent: s.id === currentSid })));
}
