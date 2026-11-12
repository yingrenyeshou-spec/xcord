import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

// P2-3: 自分のストーリー一覧 (期限切れを含む)。ハイライト作成時の選択肢用。
// 公開ストーリー一覧 (GET /api/stories) とは別で、自分のものだけ・期限切れも返す。
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const stories = await prisma.story.findMany({
    where: { authorId: session.user.id },
    orderBy: { createdAt: "desc" },
    take: 50,
    select: {
      id: true, mediaUrl: true, mediaType: true, caption: true, bgColor: true,
      visibility: true, createdAt: true, expiresAt: true, meta: true,
    },
  });
  const now = new Date();
  return NextResponse.json(
    stories.map((s) => ({
      ...s,
      expired: new Date(s.expiresAt).getTime() <= now.getTime(),
      posterUrl: (s.meta as any)?.posterUrl ?? null,
    }))
  );
}
