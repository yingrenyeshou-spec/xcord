import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getCloseFriendOwnerIds, getFollowingIds } from "@/lib/visibility";
import { getExcludedAuthorIds } from "@/lib/postAccess";
import { canViewStoryItem } from "@/lib/storyVisibility";
import { prismaErrorResponse } from "@/lib/apiErrors";
import { pushStoryUpdate } from "@/lib/realtimeNotify";
import { requireAdminSession } from "@/lib/requireAdmin";
import { isValidReactionEmoji } from "@/lib/validation";
import { isRateLimited } from "@/lib/rateLimit";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";

// GET: ストーリー1件を取得する。既読の記録は ?markViewed=1 付きの明示的な
// 読み込みのときだけ行う (2026-12-08 連続スイープ 0141 #4。従来は GET の
// たびに無条件で storyView.upsert しており、他サイトからのトップレベル
// 遷移で見ていないストーリーを「見た」ことにできた)。
// 本人が見た場合は、既読者(視聴履歴)一覧もあわせて返す。
export async function GET(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  const meId = session?.user?.id;
  const markViewed = new URL(req.url).searchParams.get("markViewed") === "1";

  const story = await prisma.story.findUnique({
    where: { id: params.id },
    include: {
      author: { select: { id: true, username: true, displayName: true, avatarUrl: true, isPrivate: true, isVerified: true, isAdmin: true } },
    },
  });
  if (!story || story.expiresAt < new Date()) {
    return NextResponse.json({ error: "ストーリーが見つかりません" }, { status: 404 });
  }

  const isOwner = meId === story.authorId;
  // JWT の isAdmin クレームは降格後も最大 30 日残るため、閲覧の迂回に使う
  // 管理者判定は DB で再確認する (クレームが管理者のときだけ照会)。
  const isAdmin = session?.user?.isAdmin ? !!(await requireAdminSession()) : false;
  if (!isOwner && !isAdmin) {
    // 一覧と同じ可視性ルール (鍵アカウント・followers/close 限定)に加え、
    // ミュート/ブロックした相手のストーリーは ID 直打ちでも見られない。
    // (canViewStoryItem が excludedAuthorIds も見る。ハイライトと同じ判定)
    const [followingIds, closeFriendOwnerIds, excludedAuthorIds] = await Promise.all([
      getFollowingIds(meId),
      getCloseFriendOwnerIds(meId),
      getExcludedAuthorIds(meId),
    ]);
    if (!canViewStoryItem({ viewerId: meId, isAdmin, story, followingIds, closeFriendOwnerIds, excludedAuthorIds })) {
      return NextResponse.json({ error: "閲覧権限がありません" }, { status: 403 });
    }

    if (meId && markViewed) {
      await prisma.storyView.upsert({
        where: { storyId_viewerId: { storyId: story.id, viewerId: meId } },
        create: { storyId: story.id, viewerId: meId },
        update: {},
      });
    }
  }

  let viewers: any[] | undefined;
  if (isOwner) {
    // 2026-12-11 連続スイープ 1741 #9: 視聴者一覧に take を付ける
    // (従来は無制限で、バズったストーリーだと数千行＋ユーザー join を返した)。
    const views = await prisma.storyView.findMany({
      where: { storyId: story.id },
      include: { viewer: { select: { id: true, username: true, displayName: true, avatarUrl: true } } },
      orderBy: { viewedAt: "desc" },
      take: 100,
    });
    viewers = views.map((v) => ({ ...v.viewer, reaction: v.reaction, viewedAt: v.viewedAt }));
  }

  return NextResponse.json({ ...story, isMine: isOwner, viewers });
}

export async function DELETE(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-11 連続スイープ 0941 #8: ストーリー削除は 10回/分まで (作成 POST には 20回/10分あり)。
  if (isRateLimited(`story:delete:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }

  const story = await prisma.story.findUnique({ where: { id: params.id } });
  if (!story) return NextResponse.json({ error: "ストーリーが見つかりません" }, { status: 404 });
  // 管理者かどうかは DB で再確認する (JWT クレームは降格後も最大 30 日残る)。
  if (story.authorId !== session.user.id && !(await requireAdminSession())) {
    return NextResponse.json({ error: "削除権限がありません" }, { status: 403 });
  }

  try {
    await prisma.story.delete({ where: { id: params.id } });
    // 他の端末でも削除済みストーリーを一覧から即時に取り除く。
    pushStoryUpdate(story.authorId, null);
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
  // 2026-12-11 連続スイープ 0941 #8: リアクション往復は 30回/分まで。
  if (isRateLimited(`story:react:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }

  let body: any;
  // 2026-12-15 連続スイープ 0141 #1: 生 req.json() を parseJsonBody に寄せる (1MB 上限・413)。
  // 不正 JSON・空ボディ (null) は従来通り 400。
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (!body) return NextResponse.json({ error: "リクエストの形式が不正です" }, { status: 400 });
  const reaction = typeof body?.reaction === "string" ? body.reaction.slice(0, 8) : null;
  // DM・グループ・投稿・チャンネルと同じく、絵文字1文字か :name: 形式だけ受け付ける (null は解除)。
  if (reaction !== null && !isValidReactionEmoji(reaction)) {
    return NextResponse.json({ error: "絵文字が不正です" }, { status: 400 });
  }

  const story = await prisma.story.findUnique({
    where: { id: params.id },
    include: { author: { select: { isPrivate: true } } },
  });
  if (!story || story.expiresAt < new Date()) {
    return NextResponse.json({ error: "ストーリーが見つかりません" }, { status: 404 });
  }
  if (story.authorId === session.user.id) {
    return NextResponse.json({ error: "自分のストーリーにはリアクションできません" }, { status: 400 });
  }
  // GET と同じ可視性ルール (ミュート/ブロックした相手にはリアクションもできない)。
  // JWT の isAdmin クレームは降格後も残るため、管理者迂回は DB で再確認する。
  const isAdmin = session.user.isAdmin ? !!(await requireAdminSession()) : false;
  const [followingIds, closeFriendOwnerIds, excludedAuthorIds] = await Promise.all([
    getFollowingIds(session.user.id),
    getCloseFriendOwnerIds(session.user.id),
    getExcludedAuthorIds(session.user.id),
  ]);
  if (!canViewStoryItem({ viewerId: session.user.id, isAdmin, story, followingIds, closeFriendOwnerIds, excludedAuthorIds })) {
    return NextResponse.json({ error: "閲覧権限がありません" }, { status: 403 });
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
