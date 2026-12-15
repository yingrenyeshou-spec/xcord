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
import { requireAdminSession } from "@/lib/requireAdmin";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";

// P2-3: ストーリーハイライト (Instagram のハイライト相当)。
// 期限切れのストーリーを名前付きコレクションに残す。
// GET ?userId= — その人のハイライト一覧。閲覧者に見られるストーリーだけを
// 各ハイライトに含め、見られるものが 1 件も無いハイライトは返さない
// (本人の閲覧時は全件返す)。アイテムが空のハイライトは本人以外には見えない。
// POST { title, storyIds } — 作成。自分のストーリーだけを入れられる。
export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  const meId = session?.user?.id;
  // 2026-12-13 連続スイープ 0741 #1: JWT の isAdmin クレームは降格後も
  // 最大30日残るため、限定ストーリーの閲覧迂回に使う管理者判定は
  // DB で再確認する (stories/[id] と同じ。クレームが管理者のときだけ照会)。
  const isAdmin = session?.user?.isAdmin ? !!(await requireAdminSession()) : false;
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

  // 2026-12-13 連続スイープ 0741 #12: 作成上限 (ハイライト50個・
  // アイテム100件) と同じ take を付ける。従来は無制限で、旧データや
  // 上限導入前の行があると最大約5,000件のストーリーを返していた。
  const highlights = await prisma.storyHighlight.findMany({
    where: { ownerId: userId },
    orderBy: { createdAt: "asc" },
    take: 50,
    include: {
      items: {
        // 2026-12-15 連続スイープ 0741 #18: addedAt 同値 (旧データ) の
        // 順序不定を防ぐためストーリー作成時刻を第2キーにする。
        orderBy: [{ addedAt: "asc" }, { story: { createdAt: "asc" } }],
        take: 100,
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
        // 2026-12-13 連続スイープ 0741 #12: カバーが閲覧者に見えない
        // ストーリーのときはその ID を返さず、見える先頭アイテムに寄せる
        // (不可視ストーリーの存在・ID を漏らさない。本人は全件見える)。
        coverStoryId: items.some((it) => it.id === h.coverStoryId) ? h.coverStoryId : (items[0]?.id ?? null),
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
  // 2026-12-13 連続スイープ 2341 #57: 試行制限は 1MB ボディのパース前に
  // 置く。従来は制限超過でも毎回パースしていた。
  if (isRateLimited(`highlight-create:${session.user.id}`, 30, 60_000)) {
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
  const parsed = highlightCreateSchema.safeParse(rawBody);
  if (!parsed.success) return NextResponse.json({ error: "入力内容が不正です" }, { status: 400 });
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
      // 2026-12-15 連続スイープ 0741 #18: 順序は入力 (選択) 順に明示
      // 整列する。従来は orderBy 無しの取得順がそのまま表示順・カバー
      // になっていた。重複 id は先勝ちで除く。addedAt も 1ms ずつ
      // ずらして付け、表示側の addedAt 順が選択順と一致することを
      // 保証する (全件同値だと順序不定になる)。
      const ownStories = await tx.story.findMany({
        where: { id: { in: parsed.data.storyIds }, authorId: session.user.id },
        select: { id: true },
      });
      const ownIds = new Set(ownStories.map((s) => s.id));
      const orderedIds = [...new Set(parsed.data.storyIds)].filter((id) => ownIds.has(id));
      if (orderedIds.length === 0) throw new Error("HIGHLIGHT_NO_STORY");
      const baseAddedAt = Date.now();
      return tx.storyHighlight.create({
        data: {
          ownerId: session.user.id,
          title: parsed.data.title,
          // カバーは選択順の先頭で保証する。
          coverStoryId: orderedIds[0],
          items: {
            create: orderedIds.map((storyId, i) => ({
              storyId,
              addedAt: new Date(baseAddedAt + i),
            })),
          },
        },
        include: {
          items: {
            orderBy: [{ addedAt: "asc" }, { story: { createdAt: "asc" } }],
            include: { story: true },
          },
        },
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
