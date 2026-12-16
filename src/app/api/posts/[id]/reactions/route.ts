import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canInteractWithPost, getExcludedAuthorIds } from "@/lib/postAccess";
import { getFollowingIds } from "@/lib/visibility";
import { isRateLimited } from "@/lib/rateLimit";
import { isValidReactionEmoji } from "@/lib/validation";
import { requireAdminSession } from "@/lib/requireAdmin";

export async function GET(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // engagements と同じ 30回/分 (一覧取得の連打で DB を叩かせない)。
  if (isRateLimited(`post-reactions:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const { searchParams } = new URL(req.url);
  const emoji = String(searchParams.get("emoji") || "").trim();
  if (!emoji) return NextResponse.json({ error: "emoji必須" }, { status: 400 });
  // 作成側 (reaction POST) と同じ検証 (上限64文字。0341 #3)。
  // 無言に切り捨てると別絵文字の一覧が返りうるため、不正値は 400 にする。
  if (emoji.length > 64 || !isValidReactionEmoji(emoji)) {
    return NextResponse.json({ error: "絵文字が不正です" }, { status: 400 });
  }
  const offsetParam = Number(searchParams.get("offset"));
  const offset = Number.isFinite(offsetParam) ? Math.min(10_000, Math.max(0, Math.floor(offsetParam))) : 0;

  const post = await prisma.post.findUnique({
    where: { id: params.id },
    include: { author: { select: { isPrivate: true } } },
  });
  if (!post) return NextResponse.json({ error: "投稿が見つかりません" }, { status: 404 });

  // B3: 存在確認だけでなく、鍵アカ/visibility/ブロック/ミュートで閲覧可否を判定する。
  // 従来は誰でも最大 100 人のリアクター一覧が読めていた。
  const isAdmin = session.user.isAdmin ? !!(await requireAdminSession()) : false;
  const allowed = await canInteractWithPost({
    meId: session.user.id,
    // 2026-12-12 連続スイープ 1941 #4: JWT クレームは降格後も残るため DB 再確認。
    isAdmin,
    authorId: post.authorId,
    visibility: post.visibility,
    authorPrivate: post.author?.isPrivate,
  });
  if (!allowed) return NextResponse.json({ error: "この投稿は表示できません" }, { status: 403 });

  // 投稿自体が見られても、リアクター全員が見られるわけではない。
  // engagements の likes/reposts と同じ可視条件を DB where に落とす:
  // 鍵アカのリアクターはフォロー中 (と自分) のみ、ブロック/ミュート
  // 関係のリアクターは出さない (管理者は全件)。従来はここが無く、
  // 鍵アカ・ブロック相手のリアクション有無と時刻が一覧で漏れていた。
  const [followingIds, excludedAuthorIds] = isAdmin
    ? [new Set<string>(), new Set<string>()]
    : await Promise.all([getFollowingIds(session.user.id), getExcludedAuthorIds(session.user.id)]);
  const visibleUserWhere = isAdmin
    ? {}
    : {
        user: {
          AND: [
            { OR: [{ isPrivate: false }, { id: { in: [session.user.id, ...followingIds] } }] },
            { id: { notIn: [...excludedAuthorIds].filter((id) => id !== session.user.id) } },
          ],
        },
      };
  const rows = await prisma.postReaction.findMany({
    where: { postId: params.id, emoji, ...visibleUserWhere },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    skip: offset,
    take: 100,
    include: {
      user: { select: { id: true, username: true, displayName: true, avatarUrl: true, isPrivate: true, isVerified: true, isAdmin: true } },
    },
  });
  return NextResponse.json({ users: rows.map((r) => ({ ...r.user, reactedAt: r.createdAt })), offset });
}
