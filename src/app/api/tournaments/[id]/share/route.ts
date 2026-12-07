// 共有 (2026-12-07 A班)。
// POST /api/tournaments/[id]/share (作成者のみ)
// トーナメント紹介の投稿をタイムラインへ作成する。専用のカード形式は無いため、
// タイトル + /tournaments/[id] へのリンクの投稿とする。
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { pushPost } from "@/lib/realtimeNotify";

type Ctx = { params: Promise<{ id: string }> };

const authorSelect = { id: true, username: true, displayName: true, avatarUrl: true, isPrivate: true, isVerified: true, isAdmin: true } as const;

export async function POST(req: Request, context: Ctx) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const t = await prisma.tournament.findUnique({ where: { id: params.id } });
  if (!t) return NextResponse.json({ error: "トーナメントが見つかりません" }, { status: 404 });
  if (t.creatorId !== session.user.id) return NextResponse.json({ error: "作成者のみ共有できます" }, { status: 403 });
  if (isRateLimited(`tournament-share:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "共有回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  // 本番では NEXTAUTH_URL / RENDER_EXTERNAL_URL を優先する (req.url は
  // カスタムサーバーのバインド用ホスト 0.0.0.0 になる場合があるため)。
  const configuredOrigin = (process.env.NEXTAUTH_URL || process.env.RENDER_EXTERNAL_URL || "").replace(/\/$/, "");
  const origin = configuredOrigin || new URL(req.url).origin;
  const url = `${origin}/tournaments/${t.id}`;
  const content = `${t.title}\n${url}`;
  const post = await prisma.post.create({
    data: { content, authorId: session.user.id, visibility: "public" },
    include: { author: { select: authorSelect } },
  });
  try {
    await pushPost(post);
  } catch {
    // 配信の失敗は共有自体を失敗させない
  }
  return NextResponse.json({ ok: true, postId: post.id }, { status: 201 });
}
