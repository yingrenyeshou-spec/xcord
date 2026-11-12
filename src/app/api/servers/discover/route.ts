import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

// まだ参加していない公開サーバーの一覧 (Discord の「サーバーを探す」相当)。
// P2-4: 検索・並べ替え・ページングを追加した。
// GET ?q= (名前・説明の部分一致) &sort=newest|members &page=1 &limit=20 (最大 50)
// レスポンス: { servers, page, pageSize, total, hasMore }。
// 旧形式 (配列そのまま) からの変更点: 呼び出し元は発見ページ 1 か所だけで、
// そちらも新しい形式に合わせてある。
export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const { searchParams } = new URL(req.url);
  const q = (searchParams.get("q") || "").trim().slice(0, 100);
  const sort = searchParams.get("sort") === "members" ? "members" : "newest";
  const page = Math.max(1, Number(searchParams.get("page") || 1) || 1);
  const limit = Math.min(50, Math.max(1, Number(searchParams.get("limit") || 20) || 20));

  const myMemberships = await prisma.serverMember.findMany({
    where: { userId: session.user.id },
    select: { serverId: true },
  });
  const joinedIds = myMemberships.map((m) => m.serverId);

  const where: any = {
    isPublic: true,
    id: { notIn: joinedIds.length ? joinedIds : undefined },
    ...(q
      ? { OR: [{ name: { contains: q, mode: "insensitive" } }, { description: { contains: q, mode: "insensitive" } }] }
      : {}),
  };

  const total = await prisma.server.count({ where });
  const servers = await prisma.server.findMany({
    where,
    orderBy:
      sort === "members"
        ? [{ members: { _count: "desc" } }, { createdAt: "desc" }]
        : { createdAt: "desc" },
    skip: (page - 1) * limit,
    take: limit,
    include: {
      owner: { select: { username: true, displayName: true } },
      _count: { select: { members: true, channels: true } },
    },
  });
  return NextResponse.json({ servers, page, pageSize: limit, total, hasMore: page * limit < total });
}
