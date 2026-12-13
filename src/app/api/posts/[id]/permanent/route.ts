import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { requireAdminSession } from "@/lib/requireAdmin";
import { pushPostCounts } from "@/lib/realtimeNotify";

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
    select: { id: true, authorId: true, parentId: true, quotePostId: true },
  });
  if (!post) return NextResponse.json({ error: "ゴミ箱にこの投稿がありません" }, { status: 404 });
  // 管理者かどうかは DB で再確認する (JWT クレームは降格後も最大 30 日残る)。
  if (post.authorId !== session.user.id && !(await requireAdminSession())) {
    return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  }

  // 2026-12-13 連続スイープ 1941 #19/#30: 完全削除の CAS＋生存返信の救済。
  // 投稿行を FOR UPDATE でロックし、ゴミ箱状態のままであることを確認して
  // から消す (確認と削除の間に復元が挟まると復元済み投稿まで消えていた)。
  // 直接の返信は onDelete: Cascade で他人の未削除返信まで復元不能に
  // 消えていたため、削除前に親の親 (無ければトップレベル) へ付け替える。
  // 返信の visibility は作成時に親以下へクランプ済みのため、付け替えで
  // 公開範囲が広がることはない。スレッド内ピンは付け替え先では無効なので外す。
  const deleted = await prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ deletedAt: Date | null; parentId: string | null }[]>`
      SELECT "deletedAt", "parentId" FROM "Post" WHERE id = ${params.id} FOR UPDATE
    `;
    if (rows.length === 0 || !rows[0].deletedAt) return false;
    // 付け替え先はロック後に読み直した parentId を使う (祖父の完全削除で
    // 付け替え済みの場合、事前に読んだ値だと消えた投稿を指して FK 違反になる)。
    await tx.post.updateMany({
      where: { parentId: params.id },
      data: { parentId: rows[0].parentId, pinnedReplyAt: null },
    });
    const res = await tx.post.deleteMany({
      where: { id: params.id, deletedAt: { not: null } },
    });
    return res.count > 0;
  });
  if (!deleted) return NextResponse.json({ error: "ゴミ箱にこの投稿がありません" }, { status: 404 });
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
  // 2026-12-13 連続スイープ 1941 #30: 引用だった場合は引用先へ最新の
  // 件数を配信する (従来は引用件数がライブで1多いままだった。数え方は
  // ゴミ箱化 DELETE と同じく削除済み引用も含める _count.quotedBy 基準)。
  if (post.quotePostId) {
    try {
      const targetId = post.quotePostId;
      const [likes, reposts, liveQuotes, deletedQuotes] = await Promise.all([
        prisma.postReaction.count({ where: { postId: targetId, emoji: "\u2764\ufe0f" } }),
        prisma.repost.count({ where: { postId: targetId } }),
        prisma.post.count({ where: { quotePostId: targetId } }),
        prisma.post.count({ where: { quotePostId: targetId, deletedAt: { not: null } } }),
      ]);
      pushPostCounts(targetId, likes, reposts, liveQuotes + deletedQuotes);
    } catch (err) {
      console.error("[post.permanent quote counts] failed", err);
    }
  }
  return NextResponse.json({ ok: true, permanentlyDeleted: true });
}
