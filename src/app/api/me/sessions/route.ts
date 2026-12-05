import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

// 2026-11-29 連続スイープ 1541 #4: 端末一覧にカーソルページングを付ける。
// 従来は take: 50 固定でカーソルがなく、50 件を超えるユーザーは最古の
// セッションを二度と見られず取り消せなかった。
const PAGE_SIZE = 50;
// 2026-11-29 連続スイープ 1541 #4: stale 掃除は GET のたびに走らせない。
// ユーザー単位で 5 分に 1 回までに抑える（ジョブへの移行まではこの場しのぎ）。
const lastSweepAt = new Map<string, number>();

export async function GET(request: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const url = new URL(request.url);
  const cursorParam = url.searchParams.get("cursor");
  const cursorIdParam = url.searchParams.get("cursorId") || "";
  // 2026-11-29 連続スイープ 1541 #29 と同じ方針：cursor 付きで解析不能なら 400。
  if (cursorParam && Number.isNaN(Date.parse(cursorParam))) {
    return NextResponse.json({ error: "カーソルが不正です" }, { status: 400 });
  }
  const cursorDate = cursorParam ? new Date(cursorParam) : null;
  const cursorWhere = cursorDate
    ? {
        OR: cursorIdParam
          ? [{ createdAt: { lt: cursorDate } }, { createdAt: cursorDate, id: { lt: cursorIdParam } }]
          : [{ createdAt: { lt: cursorDate } }],
      }
    : {};

  const currentSid = (session.user as any).sid as string | undefined;
  // 2026-11-26 日次 #18: 30日以上 lastSeenAt が更新されていない行を
  // 掃除する（JWT は 30 日で切れるため、残っても使えない
  // 行）。現在のセッション行は対象外にする。失敗しても一覧は返す。
  const now = Date.now();
  const lastSweep = lastSweepAt.get(session.user.id) || 0;
  if (now - lastSweep > 5 * 60 * 1000) {
    lastSweepAt.set(session.user.id, now);
    const staleBefore = new Date(now - 30 * 24 * 60 * 60 * 1000);
    await prisma.loginSession
      .deleteMany({
        where: {
          userId: session.user.id,
          lastSeenAt: { lt: staleBefore },
          ...(currentSid ? { id: { not: currentSid } } : {}),
        },
      })
      .catch(() => {});
  }

  // 2026-11-26 日次 #18: 上限 50 件を付ける（Cookie を消してログインし
  // 直すたびに増える行を全件返していた）。
  const rows = await prisma.loginSession.findMany({
    where: { userId: session.user.id, ...cursorWhere },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: PAGE_SIZE + 1,
  });
  const hasMore = rows.length > PAGE_SIZE;
  const pageRows = rows.slice(0, PAGE_SIZE);
  const last = pageRows[pageRows.length - 1];

  return NextResponse.json({
    sessions: pageRows.map((s) => ({ ...s, isCurrent: s.id === currentSid })),
    hasMore,
    nextCursor: hasMore && last ? last.createdAt.toISOString() : null,
    nextCursorId: hasMore && last ? last.id : null,
  });
}
