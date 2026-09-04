import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getCloseFriendOwnerIds, getFollowingIds } from "@/lib/visibility";
import { prismaErrorResponse } from "@/lib/apiErrors";

// GET: ストーリー1件を取得し、閲覧権限があれば既読を記録する。
// 本人が見た場合は、既読者(視聴履歴)一覧もあわせて返す。
export async function GET(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  const meId = session?.user?.id;

  const story = await prisma.story.findUnique({
    where: { id: params.id },
    include: {
      author: { select: { id: true, username: true, displayName: true, avatarUrl: true, isVerified: true, isAdmin: true } },
    },
  });
  if (!story || story.expiresAt < new Date()) {
    return NextResponse.json({ error: "ストーリーが見つかりません" }, { status: 404 });
  }

  const isOwner = meId === story.authorId;
  if (!isOwner) {
    if (story.visibility !== "public") {
      const [followingIds, closeFriendOwnerIds] = await Promise.all([
        getFollowingIds(meId),
        getCloseFriendOwnerIds(meId),
      ]);
      const allowed =
        (story.visibility === "followers" && meId && followingIds.has(story.authorId)) ||
        (story.visibility === "close" && meId && closeFriendOwnerIds.has(story.authorId));
      if (!allowed) return NextResponse.json({ error: "閲覧権限がありません" }, { status: 403 });
    }

    if (meId) {
      await prisma.storyView.upsert({
        where: { storyId_viewerId: { storyId: story.id, viewerId: meId } },
        create: { storyId: story.id, viewerId: meId },
        update: {},
      });
    }
  }

  let viewers: any[] | undefined;
  if (isOwner) {
    const views = await prisma.storyView.findMany({
      where: { storyId: story.id },
      include: { viewer: { select: { id: true, username: true, displayName: true, avatarUrl: true } } },
      orderBy: { viewedAt: "desc" },
    });
    viewers = views.map((v) => ({ ...v.viewer, reaction: v.reaction, viewedAt: v.viewedAt }));
  }

  return NextResponse.json({ ...story, isMine: isOwner, viewers });
}

export async function DELETE(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const story = await prisma.story.findUnique({ where: { id: params.id } });
  if (!story) return NextResponse.json({ error: "ストーリーが見つかりません" }, { status: 404 });
  if (story.authorId !== session.user.id && !(session.user as any).isAdmin) {
    return NextResponse.json({ error: "削除権限がありません" }, { status: 403 });
  }

  try {
    await prisma.story.delete({ where: { id: params.id } });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return prismaErrorResponse(err, "DELETE /api/stories/[id]");
  }
}

// PATCH: 絵文字リアクションを付ける(自分自身の既読レコードに保存)
export async function PATCH(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "リクエストの形式が不正です" }, { status: 400 });
  }
  const reaction = typeof body?.reaction === "string" ? body.reaction.slice(0, 8) : null;

  const story = await prisma.story.findUnique({ where: { id: params.id } });
  if (!story || story.expiresAt < new Date()) {
    return NextResponse.json({ error: "ストーリーが見つかりません" }, { status: 404 });
  }

  try {
    const view = await prisma.storyView.upsert({
      where: { storyId_viewerId: { storyId: story.id, viewerId: session.user.id } },
      create: { storyId: story.id, viewerId: session.user.id, reaction },
      update: { reaction },
    });
    return NextResponse.json(view);
  } catch (err) {
    return prismaErrorResponse(err, "PATCH /api/stories/[id]");
  }
}
