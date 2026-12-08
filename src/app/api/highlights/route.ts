import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { getClientIp } from "@/lib/clientIp";
import { getCloseFriendOwnerIds, getFollowingIds } from "@/lib/visibility";
import { getExcludedAuthorIds } from "@/lib/postAccess";
import { canViewStoryItem } from "@/lib/storyVisibility";
import { highlightCreateSchema } from "@/lib/validation";
import { prismaErrorResponse } from "@/lib/apiErrors";

// P2-3: ストーリーハイライト (Instagram のハイライト相当)。
// 期限切れのストーリーを名前付きコレクションに残す。
// GET ?userId= — その人のハイライト一覧。閲覧者に見られるストーリーだけを
// 各ハイライトに含め、見られるものが 1 件も無いハイライトは返さない
// (本人の閲覧時は全件返す)。アイテムが空のハイライトは本人以外には見えない。
// POST { title, storyIds } — 作成。自分のストーリーだけを入れられる。
export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  const meId = session?.user?.id;
  const isAdmin = !!session?.user?.isAdmin;
  const { searchParams } = new URL(req.url);
  const userId = (searchParams.get("userId") || "").trim() || meId;
  if (!userId) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-07 連続スイープ 1541 #10: 兄弟と同じ 30回/分に制限する。
  // 未ログイン時は IP 単位バケット。
  if (isRateLimited(`highlights:${meId ?? `ip:${getClientIp(req.headers)}`}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  const isOwner = meId === userId;

  const [followingIds, closeFriendOwnerIds, excludedAuthorIds] = await Promise.all([
    getFollowingIds(meId),
    getCloseFriendOwnerIds(meId),
    getExcludedAuthorIds(meId),
  ]);

  const highlights = await prisma.storyHighlight.findMany({
    where: { ownerId: userId },
    orderBy: { createdAt: "asc" },
    include: {
      items: {
        orderBy: { addedAt: "asc" },
        include: {
          story: {
            include: { author: { select: { isPrivate: true } } },
          },
        },
      },
    },
  });

  const shaped = highlights
    .map((h) => {
      const items = h.items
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
      return {
        id: h.id,
        ownerId: h.ownerId,
        title: h.title,
        coverStoryId: h.coverStoryId,
        createdAt: h.createdAt,
        items,
        visibleCount: items.length,
      };
    })
    .filter((h) => isOwner || h.visibleCount > 0);
  return NextResponse.json(shaped);
}

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const parsed = highlightCreateSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "入力内容が不正です" }, { status: 400 });
  // 2026-12-07 連続スイープ 2341 #7: POST に 30回/分のレート制限を付ける。
  if (isRateLimited(`highlight-create:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  // 2026-12-07 連続スイープ 2341 #7: 件数確認→作成のレースで 50個上限を
  // 超えられないよう、ユーザー単位のアドバイザリロックで直列化してから
  // 件数を数え直す（muted-words / saved-searches と同じ方式）。
  let highlight;
  try {
    highlight = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"highlights:" + session.user.id}))`;
      const count = await tx.storyHighlight.count({ where: { ownerId: session.user.id } });
      if (count >= 50) throw new Error("HIGHLIGHT_LIMIT");
      // 自分のストーリーだけを入れられる (他人のストーリー id を混ぜても無視される)。
      const ownStories = await tx.story.findMany({
        where: { id: { in: parsed.data.storyIds }, authorId: session.user.id },
        select: { id: true },
      });
      if (ownStories.length === 0) throw new Error("HIGHLIGHT_NO_STORY");
      return tx.storyHighlight.create({
        data: {
          ownerId: session.user.id,
          title: parsed.data.title,
          coverStoryId: ownStories[0].id,
          items: { create: ownStories.map((s) => ({ storyId: s.id })) },
        },
        include: { items: { include: { story: true } } },
      });
    });
  } catch (err: any) {
    if (err?.message === "HIGHLIGHT_LIMIT") {
      return NextResponse.json({ error: "ハイライトは 50 個までです" }, { status: 400 });
    }
    if (err?.message === "HIGHLIGHT_NO_STORY") {
      return NextResponse.json({ error: "追加できる自分のストーリーがありません" }, { status: 400 });
    }
    return prismaErrorResponse(err, "POST /api/highlights");
  }
  return NextResponse.json(highlight, { status: 201 });
}
