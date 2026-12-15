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
import { requireAdminSession } from "@/lib/requireAdmin";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";

// P2-3: ハイライト 1 件の詳細・タイトル変更・削除。
// GET は閲覧者に見られるアイテムだけを返す。PATCH/DELETE は所有者のみ。
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  const meId = session?.user?.id;
  // 2026-12-13 連続スイープ 0741 #1: 一覧と同じく、管理者判定は
  // JWT クレームではなく DB で再確認する (降格後も残るクレーム対策)。
  const isAdmin = session?.user?.isAdmin ? !!(await requireAdminSession()) : false;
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
        // 2026-12-15 連続スイープ 0741 #18: addedAt 同値時の順序不定
        // 防止にストーリー作成時刻を第2キーにする (一覧と同じ)。
        orderBy: [{ addedAt: "asc" }, { story: { createdAt: "asc" } }],
        // 2026-12-13 連続スイープ 0741 #12: アイテム上限100件と同じ take。
        take: 100,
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
  // 2026-12-13 連続スイープ 0741 #12: 一覧と同じく、不可視ストーリーの
  // coverStoryId は返さず見える先頭アイテムに寄せる。
  const coverStoryId = items.some((it) => it.id === highlight.coverStoryId)
    ? highlight.coverStoryId
    : (items[0]?.id ?? null);
  return NextResponse.json({ ...highlight, coverStoryId, items });
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const { id } = await params;
  // 2026-12-13 連続スイープ 2341 #57: 試行制限は 1MB ボディのパース前に置く。
  if (isRateLimited(`highlight-patch:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  // 2026-12-13 連続スイープ 1541 K1: 生 req.json() を parseJsonBody
  // (1MB 上限・413) に寄せる。
  let rawBody: unknown;
  try {
    rawBody = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const parsed = highlightPatchSchema.safeParse(rawBody);
  if (!parsed.success) return NextResponse.json({ error: "入力内容が不正です" }, { status: 400 });
  try {
    // 2026-12-13 連続スイープ 2341 #59: カバー指定チェックと更新を
    // アイテム追加・削除と同じハイライト単位ロックの Tx 内で行う。
    // 従来はチェック後にアイテム削除が割り込むと、存在しない
    // coverStoryId が宙吊りで残った。
    const result = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"highlight-items:" + id}))`;
      const highlight = await tx.storyHighlight.findUnique({ where: { id }, select: { ownerId: true } });
      if (!highlight || highlight.ownerId !== session.user.id) return { status: 404 as const };
      if (parsed.data.coverStoryId) {
        const item = await tx.storyHighlightItem.findUnique({
          where: { highlightId_storyId: { highlightId: id, storyId: parsed.data.coverStoryId } },
          select: { id: true },
        });
        if (!item) return { status: 400 as const };
      }
      const updated = await tx.storyHighlight.update({
        where: { id },
        data: {
          ...(parsed.data.title !== undefined ? { title: parsed.data.title } : {}),
          ...(parsed.data.coverStoryId !== undefined ? { coverStoryId: parsed.data.coverStoryId } : {}),
        },
      });
      return { status: 200 as const, updated };
    });
    if (result.status === 404) return NextResponse.json({ error: "ハイライトが見つかりません" }, { status: 404 });
    if (result.status === 400) return NextResponse.json({ error: "カバーに指定できるのはハイライト内のストーリーだけです" }, { status: 400 });
    return NextResponse.json(result.updated);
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
  // 2026-12-13 連続スイープ 2341 #45: 二重実行・並行削除で P2025 の
  // 500 にしない (deleteMany で冪等化。所有者確認は上で済ませてある)。
  await prisma.storyHighlight.deleteMany({ where: { id, ownerId: session.user.id } });
  return NextResponse.json({ ok: true });
}
