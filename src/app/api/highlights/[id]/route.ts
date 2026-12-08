import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { getClientIp } from "@/lib/clientIp";
import { getCloseFriendOwnerIds, getFollowingIds } from "@/lib/visibility";
import { getExcludedAuthorIds } from "@/lib/postAccess";
import { canViewStoryItem } from "@/lib/storyVisibility";
import { highlightPatchSchema } from "@/lib/validation";
import { prismaErrorResponse } from "@/lib/apiErrors";

// P2-3: ハイライト 1 件の詳細・タイトル変更・削除。
// GET は閲覧者に見られるアイテムだけを返す。PATCH/DELETE は所有者のみ。
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  const meId = session?.user?.id;
  const isAdmin = !!session?.user?.isAdmin;
  const { id } = await params;
  // 2026-12-07 連続スイープ 1541 #10: 兄弟と同じ 30回/分に制限する。
  // 未ログイン時は IP 単位バケット。
  if (isRateLimited(`highlight-detail:${meId ?? `ip:${getClientIp(req.headers)}`}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  const highlight = await prisma.storyHighlight.findUnique({
    where: { id },
    include: {
      items: {
        orderBy: { addedAt: "asc" },
        include: { story: { include: { author: { select: { isPrivate: true } } } } },
      },
    },
  });
  if (!highlight) return NextResponse.json({ error: "ハイライトが見つかりません" }, { status: 404 });
  const isOwner = meId === highlight.ownerId;
  const [followingIds, closeFriendOwnerIds, excludedAuthorIds] = await Promise.all([
    getFollowingIds(meId),
    getCloseFriendOwnerIds(meId),
    getExcludedAuthorIds(meId),
  ]);
  const items = highlight.items
    .filter((it) =>
      isOwner
        ? true
        : canViewStoryItem({
            viewerId: meId,
            isAdmin,
            story: it.story,
            followingIds,
            closeFriendOwnerIds,
            excludedAuthorIds,
          })
    )
    .map((it) => ({
      id: it.story.id,
      mediaUrl: it.story.mediaUrl,
      mediaType: it.story.mediaType,
      caption: it.story.caption,
      bgColor: it.story.bgColor,
      visibility: it.story.visibility,
      createdAt: it.story.createdAt,
      expiresAt: it.story.expiresAt,
      isMine: it.story.authorId === meId,
      posterUrl: (it.story.meta as any)?.posterUrl ?? null,
    }));
  if (!isOwner && items.length === 0) {
    return NextResponse.json({ error: "ハイライトが見つかりません" }, { status: 404 });
  }
  return NextResponse.json({ ...highlight, items });
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const { id } = await params;
  const parsed = highlightPatchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "入力内容が不正です" }, { status: 400 });
  // 2026-12-07 連続スイープ 2341 #7: PATCH に 30回/分のレート制限を付ける。
  if (isRateLimited(`highlight-patch:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const highlight = await prisma.storyHighlight.findUnique({ where: { id }, select: { ownerId: true } });
  if (!highlight || highlight.ownerId !== session.user.id) {
    return NextResponse.json({ error: "ハイライトが見つかりません" }, { status: 404 });
  }
  if (parsed.data.coverStoryId) {
    const item = await prisma.storyHighlightItem.findUnique({
      where: { highlightId_storyId: { highlightId: id, storyId: parsed.data.coverStoryId } },
      select: { id: true },
    });
    if (!item) return NextResponse.json({ error: "カバーに指定できるのはハイライト内のストーリーだけです" }, { status: 400 });
  }
  try {
    const updated = await prisma.storyHighlight.update({
      where: { id },
      data: {
        ...(parsed.data.title !== undefined ? { title: parsed.data.title } : {}),
        ...(parsed.data.coverStoryId !== undefined ? { coverStoryId: parsed.data.coverStoryId } : {}),
      },
    });
    return NextResponse.json(updated);
  } catch (err) {
    return prismaErrorResponse(err, "PATCH /api/highlights/[id]");
  }
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const { id } = await params;
  // 2026-12-07 連続スイープ 2341 #7: DELETE に 30回/分のレート制限を付ける。
  if (isRateLimited(`highlight-delete:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const highlight = await prisma.storyHighlight.findUnique({ where: { id }, select: { ownerId: true } });
  if (!highlight || highlight.ownerId !== session.user.id) {
    return NextResponse.json({ error: "ハイライトが見つかりません" }, { status: 404 });
  }
  await prisma.storyHighlight.delete({ where: { id } });
  return NextResponse.json({ ok: true });
}
