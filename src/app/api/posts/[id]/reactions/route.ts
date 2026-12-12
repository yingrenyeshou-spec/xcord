import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canInteractWithPost } from "@/lib/postAccess";
import { requireAdminSession } from "@/lib/requireAdmin";

export async function GET(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const { searchParams } = new URL(req.url);
  const emoji = String(searchParams.get("emoji") || "").slice(0, 16);
  if (!emoji) return NextResponse.json({ error: "emoji必須" }, { status: 400 });

  const post = await prisma.post.findUnique({
    where: { id: params.id },
    include: { author: { select: { isPrivate: true } } },
  });
  if (!post) return NextResponse.json({ error: "投稿が見つかりません" }, { status: 404 });

  // B3: 存在確認だけでなく、鍵アカ/visibility/ブロック/ミュートで閲覧可否を判定する。
  // 従来は誰でも最大 100 人のリアクター一覧が読めていた。
  const allowed = await canInteractWithPost({
    meId: session.user.id,
    // 2026-12-12 連続スイープ 1941 #4: JWT クレームは降格後も残るため DB 再確認。
    isAdmin: session.user.isAdmin ? !!(await requireAdminSession()) : false,
    authorId: post.authorId,
    visibility: post.visibility,
    authorPrivate: post.author?.isPrivate,
  });
  if (!allowed) return NextResponse.json({ error: "この投稿は表示できません" }, { status: 403 });

  const rows = await prisma.postReaction.findMany({
    where: { postId: params.id, emoji },
    orderBy: { createdAt: "asc" },
    take: 100,
    include: {
      user: { select: { id: true, username: true, displayName: true, avatarUrl: true, isPrivate: true, isVerified: true, isAdmin: true } },
    },
  });
  return NextResponse.json({ users: rows.map((r) => ({ ...r.user, reactedAt: r.createdAt })) });
}
