import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";

// P2-3: 自分のストーリー一覧 (期限切れを含む)。ハイライト作成時の選択肢用。
// 公開ストーリー一覧 (GET /api/stories) とは別で、自分のものだけ・期限切れも返す。
export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-09 連続スイープ 0741 #9: 兄弟ルートと同じユーザー単位
  // 30回/分のバケットを付ける (ハイライト作成画面を開くたびに走る軽量 GET)。
  if (isRateLimited(`stories-mine:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  // 2026-12-09 連続スイープ 1541 #7: カーソルページングを付ける。
  // 従来は take: 50 固定で、51件目以降のストーリーをハイライトに入れられなかった。
  const { searchParams } = new URL(req.url);
  const cursorParam = searchParams.get("cursor");
  const cursorIdParam = searchParams.get("cursorId") || "";
  const cursorDate = cursorParam && !Number.isNaN(Date.parse(cursorParam)) ? new Date(cursorParam) : null;
  if (cursorParam && Number.isNaN(Date.parse(cursorParam))) {
    return NextResponse.json({ error: "カーソルが不正です" }, { status: 400 });
  }
  const cursorWhere = cursorDate
    ? cursorIdParam
      ? { OR: [{ createdAt: { lt: cursorDate } }, { createdAt: cursorDate, id: { lt: cursorIdParam } }] }
      : { createdAt: { lt: cursorDate } }
    : {};
  const stories = await prisma.story.findMany({
    where: { authorId: session.user.id, ...cursorWhere },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 51,
    select: {
      id: true, mediaUrl: true, mediaType: true, caption: true, bgColor: true,
      visibility: true, createdAt: true, expiresAt: true, meta: true,
    },
  });
  const now = new Date();
  const hasMore = stories.length > 50;
  const page = stories.slice(0, 50);
  const last = hasMore ? page[page.length - 1] : null;
  return NextResponse.json({
    items: page.map((s) => ({
      ...s,
      expired: new Date(s.expiresAt).getTime() <= now.getTime(),
      posterUrl: (s.meta as any)?.posterUrl ?? null,
    })),
    hasMore,
    nextCursor: hasMore ? new Date(last!.createdAt).toISOString() : null,
    nextCursorId: hasMore ? last!.id : null,
  });
}
