import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { requireAdminSession } from "@/lib/requireAdmin";

// 自分のゴミ箱一覧 (2026-11-21)。削除した投稿を新しい順に返す。
// 復元期限 (削除から30日後) までの残り日数も付ける。
// 管理者は ?userId=<id> で他人のゴミ箱も見られる (復元・完全削除の代行用)。
export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const { searchParams } = new URL(req.url);
  const requestedUserId = (searchParams.get("userId") || "").trim();
  let ownerId = session.user.id;
  if (requestedUserId && requestedUserId !== session.user.id) {
    // 管理者かどうかは DB で再確認する (JWT クレームは降格後も最大 30 日残る)。
    if (!(await requireAdminSession())) {
      return NextResponse.json({ error: "権限がありません" }, { status: 403 });
    }
    ownerId = requestedUserId;
  }

  // deletedAt を明示するため、拡張の deletedAt: null 注入は素通しされる。
  const trashed = await prisma.post.findMany({
    where: { authorId: ownerId, deletedAt: { not: null } },
    orderBy: { deletedAt: "desc" },
    take: 100,
    select: {
      id: true,
      content: true,
      images: true,
      imageUrl: true,
      createdAt: true,
      deletedAt: true,
      visibility: true,
      parentId: true,
      quotePostId: true,
      author: { select: { id: true, username: true, displayName: true, avatarUrl: true, isPrivate: true, isVerified: true, isAdmin: true } },
      _count: { select: { reposts: true, replies: true } },
    },
  });

  const now = Date.now();
  const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
  return NextResponse.json(
    trashed.map((p) => {
      const deletedAtMs = p.deletedAt ? new Date(p.deletedAt).getTime() : now;
      const daysLeft = Math.max(0, Math.ceil((deletedAtMs + RETENTION_MS - now) / (24 * 60 * 60 * 1000)));
      return { ...p, daysLeft };
    })
  );
}
