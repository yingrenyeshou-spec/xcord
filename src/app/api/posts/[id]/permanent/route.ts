import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { requireAdminSession } from "@/lib/requireAdmin";

// ゴミ箱からの完全削除 (2026-11-21)。投稿者本人または管理者のみ。
// ゴミ箱に入っていない投稿には使えない (まず DELETE でゴミ箱へ)。
// 完全削除は元に戻せない。Post の onDelete: Cascade により
// 返信・いいね・リポスト・ブックマーク等も一緒に消える。
export async function DELETE(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-04 連続スイープ 1141 #19: 完全削除の連打防止 (リアクション／
  // ブックマークと同じ 50回/30秒)。
  if (isRateLimited(`post-permanent:${session.user.id}`, 50, 30_000)) {
    return NextResponse.json({ error: "完全削除が多すぎます。少し待ってください" }, { status: 429 });
  }

  // ゴミ箱の投稿は通常の取得では見えないため、deletedAt を明示して探す
  // (src/lib/prisma.ts の拡張は deletedAt を明示したクエリは素通しする)。
  const post = await prisma.post.findFirst({
    where: { id: params.id, deletedAt: { not: null } },
    select: { id: true, authorId: true, parentId: true },
  });
  if (!post) return NextResponse.json({ error: "ゴミ箱にこの投稿がありません" }, { status: 404 });
  // 管理者かどうかは DB で再確認する (JWT クレームは降格後も最大 30 日残る)。
  if (post.authorId !== session.user.id && !(await requireAdminSession())) {
    return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  }

  await prisma.post.delete({ where: { id: params.id } });
  // 2026-12-10 日次 #3: 完全削除時も作者の pinnedPostIds から外す。
  // ゴミ箱化時点で既に外れているはずだが、本修正より前にゴミ箱へ
  // 入ったピン留め投稿が残っている場合に備えてここでも外す。
  await prisma.$executeRaw`UPDATE "User" SET "pinnedPostIds" = array_remove("pinnedPostIds", ${params.id}) WHERE id = ${post.authorId}`.catch(() => {});
  await prisma.notification.deleteMany({ where: { entityId: params.id } });
  // 2026-11-22 1541 #3: 削除した投稿が返信なら、親投稿の返信グループの
  // 件数も 1 減らす (ゴミ箱化と同じ)。0 件になったグループ行は消す。
  // 自身への返信グループ行は Post の onDelete: Cascade で消える。
  if (post.parentId) {
    const parent = await prisma.post.findUnique({ where: { id: post.parentId }, select: { authorId: true } });
    if (parent) {
      await prisma.postReplyNotifState.updateMany({
        where: { userId: parent.authorId, postId: post.parentId, count: { gt: 0 } },
        data: { count: { decrement: 1 } },
      });
      await prisma.postReplyNotifState.deleteMany({
        where: { userId: parent.authorId, postId: post.parentId, count: { lte: 0 } },
      });
    }
  }
  return NextResponse.json({ ok: true, permanentlyDeleted: true });
}
