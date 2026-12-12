import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";

// GET /api/dm/[userId]/notifications — この相手との DM の通知レベル。
// POST /api/dm/[userId]/notifications { level: "all" | "none" } — 変更。
// グループ DM の notifyLevel と同じ考え方（1:1 DM には会話レコードが無いため
// DMNotifySetting にペアごと持つ）。
export async function GET(_req: Request, context: { params: Promise<{ userId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  // 2026-12-12 連続スイープ 2141 DM #13: グループ版 GET と同じく
  // ユーザー単位 30回/分。従来は無制限だった。キーは POST の
  // dm-notifications (10回/分) と分け、取得で変更枠を食わないようにする。
  if (isRateLimited(`dm-notifications-get:${me}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  const partner = await prisma.user.findUnique({ where: { id: params.userId }, select: { id: true } });
  if (!partner) return NextResponse.json({ error: "ユーザーが見つかりません" }, { status: 404 });
  const setting = await prisma.dMNotifySetting.findUnique({
    where: { userId_partnerId: { userId: me, partnerId: params.userId } },
  });
  return NextResponse.json({ level: setting?.level ?? "all" });
}

export async function POST(req: Request, context: { params: Promise<{ userId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  if (params.userId === me) return NextResponse.json({ error: "自分自身には設定できません" }, { status: 400 });
  // 2026-11-29 連続スイープ 2141 #18: グループ通知 PATCH には制限値が無いため、
  // 兄弟の設定系（グループプライバシー POST）と同じユーザー単位 10回/分で揃える。
  if (isRateLimited(`dm-notifications:${me}`, 10, 60_000)) {
    return NextResponse.json({ error: "通知設定の変更が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }
  // 2026-11-29 連続スイープ 2141 #18: 生 req.json() を parseJsonBody に寄せる (1MB 上限・413)。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const level = body.level;
  if (level !== "all" && level !== "none") {
    return NextResponse.json({ error: "level は all か none です" }, { status: 400 });
  }
  const partner = await prisma.user.findUnique({ where: { id: params.userId }, select: { id: true } });
  if (!partner) return NextResponse.json({ error: "ユーザーが見つかりません" }, { status: 404 });
  const blocked = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: me, blockedId: params.userId },
        { blockerId: params.userId, blockedId: me },
      ],
    },
  });
  if (blocked) return NextResponse.json({ error: "このユーザーとの DM は利用できません" }, { status: 403 });
  const setting = await prisma.dMNotifySetting.upsert({
    where: { userId_partnerId: { userId: me, partnerId: params.userId } },
    update: { level },
    create: { userId: me, partnerId: params.userId, level },
  });
  return NextResponse.json({ level: setting.level });
}
