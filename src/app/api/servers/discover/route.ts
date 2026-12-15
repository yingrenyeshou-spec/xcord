import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { escapeLikePattern } from "@/lib/likeEscape";

// まだ参加していない公開サーバーの一覧 (Discord の「サーバーを探す」相当)。
// P2-4: 検索・並べ替え・ページングを追加した。
// GET ?q= (名前・説明の部分一致) &sort=newest|members &page=1 &limit=20 (最大 50)
// レスポンス: { servers, page, pageSize, total, hasMore }。
// 旧形式 (配列そのまま) からの変更点: 呼び出し元は発見ページ 1 か所だけで、
// そちらも新しい形式に合わせてある。
export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-13: 検索付き一覧のため他の検索系と同じ 30回/分を付ける。
  if (isRateLimited(`servers-discover:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "検索が多すぎます。少し待ってください" }, { status: 429 });
  }
  const { searchParams } = new URL(req.url);
  const q = (searchParams.get("q") || "").trim().slice(0, 100);
  const sort = searchParams.get("sort") === "members" ? "members" : "newest";
  // 2026-12-13: 小数・無限大の page/limit が skip/take にそのまま渡り
  // Prisma の型エラーで 500 になっていた。整数化し、page にも上限を付ける。
  const pageRaw = Number(searchParams.get("page") || 1);
  const limitRaw = Number(searchParams.get("limit") || 20);
  const page = Math.min(1000, Math.max(1, Number.isFinite(pageRaw) ? Math.floor(pageRaw) : 1));
  const limit = Math.min(50, Math.max(1, Number.isFinite(limitRaw) ? Math.floor(limitRaw) : 20));

  const myMemberships = await prisma.serverMember.findMany({
    where: { userId: session.user.id },
    select: { serverId: true },
  });
  const joinedIds = myMemberships.map((m) => m.serverId);

  const where: any = {
    isPublic: true,
    id: { notIn: joinedIds.length ? joinedIds : undefined },
    ...(q
      ? { OR: [{ name: { contains: escapeLikePattern(q), mode: "insensitive" } }, { description: { contains: escapeLikePattern(q), mode: "insensitive" } }] }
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
    // 2026-12-15 日次 #3: 表示用フィールドだけに絞る。従来は select 無しで
    // inviteCode (恒久招待コード) と blockedWords が非メンバーにも丸ごと
    // 返っていた (後から非公開化しても漏れたコードで参加できた)。
    select: {
      id: true,
      name: true,
      description: true,
      iconUrl: true,
      bannerUrl: true,
      accentColor: true,
      isPublic: true,
      ownerId: true,
      createdAt: true,
      owner: { select: { username: true, displayName: true } },
      _count: { select: { members: true, channels: true } },
    },
  });
  return NextResponse.json({ servers, page, pageSize: limit, total, hasMore: page * limit < total });
}
