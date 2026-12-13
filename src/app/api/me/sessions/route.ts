import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";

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
  // 2026-12-06 連続スイープ 0741 #11: 他の読み取り系と同じユーザー単位
  // 30回/分のバケットを付ける (設定画面を開くたびに走る軽量 GET)。
  if (isRateLimited(`me-sessions:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }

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
  // 2026-12-13 連続スイープ 0741 #7: UI が使うフィールドだけ返す。
  // 従来は {...s} で全カラムを返し、切替トークンの端末束縛識別子
  // deviceId や userId までクライアントへ渡っていた。
  const rows = await prisma.loginSession.findMany({
    where: { userId: session.user.id, ...cursorWhere },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: PAGE_SIZE + 1,
    select: { id: true, userAgent: true, createdAt: true },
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

// 2026-12-10 日次 #16: 他のすべての端末をログアウトする一括 DELETE。
// 現セッションは残す（単一 DELETE の「現在のセッションは削除できない」
// ガードと同型）。乗っ取り疑いのときに1台ずつ落とす手間をなくす。
export async function DELETE() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 単一ログアウトと同じ 1分10回ではなく、一括操作は 1分5回までにする。
  if (isRateLimited(`session-logout-all:${session.user.id}`, 5, 60_000)) {
    return NextResponse.json({ error: "ログアウトの回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  const currentSid = (session.user as any).sid as string | undefined;
  // 2026-12-13 連続スイープ 1541 #53: sid の無い旧 JWT では現端末を
  // 特定できず、一括ログアウトで現在の端末まで落としてしまう。
  // 再ログインを促して 400 にする。
  if (!currentSid) {
    return NextResponse.json(
      { error: "現在の端末を特定できません。再ログインしてからお試しください" },
      { status: 400 }
    );
  }
  // 2026-12-10 連続スイープ 1541 #3: 削除対象の deviceId を先に読む
  // (deleteMany は行を返さない)。ログアウトした全端末の切替トークンも
  // 一緒に削除する (auth/logout と同形)。現セッションは残すため、
  // 現端末の deviceId は対象外にする。deviceId が無い行は端末を
  // 特定できないためトークンは残す (切替トークンの発行・有効期間は変えない)。
  const doomed = await prisma.loginSession.findMany({
    where: currentSid ? { userId: session.user.id, id: { not: currentSid } } : { userId: session.user.id },
    select: { deviceId: true },
  });
  let currentDeviceId: string | null = null;
  if (currentSid) {
    const cur = await prisma.loginSession.findUnique({ where: { id: currentSid }, select: { deviceId: true } }).catch(() => null);
    currentDeviceId = cur?.deviceId ?? null;
  }
  const deviceIds = [...new Set(doomed.map((d) => d.deviceId).filter((d): d is string => !!d && d !== currentDeviceId))];
  const res = await prisma.loginSession.deleteMany({
    where: currentSid ? { userId: session.user.id, id: { not: currentSid } } : { userId: session.user.id },
  });
  let tokensRevoked = 0;
  if (deviceIds.length > 0) {
    const r = await prisma.accountSwitchToken
      .deleteMany({ where: { userId: session.user.id, deviceId: { in: deviceIds } } })
      .catch(() => ({ count: 0 }));
    tokensRevoked = r.count;
  }
  return NextResponse.json({ ok: true, loggedOut: res.count, tokensRevoked });
}
