import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { createLiveDockToken } from "@/lib/liveDockToken";
import { disconnectStaleLiveDockSockets } from "@/lib/liveDockRealtime";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";

type Ctx = { params: Promise<{ id: string }> };

// OBSカスタムブラウザドック用URLの発行。配信者本人だけが発行でき、
// regenerate=true で世代を進めて古いURLを無効化する。
// トークンは読み取り専用・最大12時間。値はログに出さない。
export async function POST(req: Request, context: Ctx) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  if (isRateLimited(`live-dock-link:${session.user.id}`, 20, 60_000)) {
    return NextResponse.json({ error: "発行が速すぎます。少し待ってください" }, { status: 429 });
  }
  const { id } = await context.params;
  // 2026-12-17 連続スイープ 1741 #8: 生 req.json() を
  // parseJsonBody (1MB 上限・413) に寄せる。空・不正ボディは
  // 従来どおり通常発行として扱う。
  let body: any = {};
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const regenerate = body?.regenerate === true;

  const stream = await prisma.liveStream.findUnique({
    where: { id },
    select: { id: true, creatorId: true, status: true, dockTokenVersion: true },
  });
  if (!stream) return NextResponse.json({ error: "配信が見つかりません" }, { status: 404 });
  if (stream.creatorId !== session.user.id) {
    return NextResponse.json({ error: "配信者のみ発行できます" }, { status: 403 });
  }
  if (stream.status === "ended") {
    return NextResponse.json({ error: "終了済みの配信では発行できません" }, { status: 409 });
  }

  const version = regenerate
    ? (await prisma.liveStream.update({
        where: { id },
        data: { dockTokenVersion: { increment: 1 } },
        select: { dockTokenVersion: true },
      })).dockTokenVersion
    : stream.dockTokenVersion;

  // 再発行で旧世代の接続済みドックソケットもその場で切る
  // (REST の 401 だけでは受信が止まらないため)。
  if (regenerate) void disconnectStaleLiveDockSockets(id, version);
  const issued = createLiveDockToken({ streamId: id, creatorId: stream.creatorId, version });
  if (!issued) {
    return NextResponse.json({ error: "ドックURLを発行できませんでした" }, { status: 500 });
  }
  return NextResponse.json(
    {
      path: `/live-dock/${encodeURIComponent(id)}?token=${encodeURIComponent(issued.token)}`,
      expiresAt: issued.expiresAt,
      readOnly: true,
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
