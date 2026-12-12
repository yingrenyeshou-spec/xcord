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
  // 2026-12-12 連続スイープ 1941 #9: 親の返信通知カウントはゴミ箱化
  // (DELETE /api/posts/[id]) の時点で既に 1 減らしてある。ここはゴミ箱に
  // 入っている投稿にしか使えない (上の findFirst が deletedAt 必須) ため、
  // 完全削除で再度減らすと二重減算になり、他の未読返信があるのに
  // グループ行ごと消えていた。ゴミ箱を経由しない直接完全削除の経路は
  // 無い (期限切れパージもゴミ箱投稿のみ) ので、ここでは減らさない。
  // 自身への返信グループ行は Post の onDelete: Cascade で消える。
  return NextResponse.json({ ok: true, permanentlyDeleted: true });
}
