import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { requireAdminSession } from "@/lib/requireAdmin";
import { pushPost, pushPostReply } from "@/lib/realtimeNotify";

// ゴミ箱からの復元 (2026-11-21)。投稿者本人または管理者のみ。
// deletedAt を null に戻すだけなので、公開範囲・返信・引用・投票は
// 削除前のまま完全に戻る。通知は戻らない (ゴミ箱行きのときに消している)。
export async function POST(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  // ゴミ箱の投稿は通常の取得では見えないため、deletedAt を明示して探す
  // (src/lib/prisma.ts の拡張は deletedAt を明示したクエリは素通しする)。
  const post = await prisma.post.findFirst({
    where: { id: params.id, deletedAt: { not: null } },
    include: { author: { select: { id: true, username: true, displayName: true, avatarUrl: true, isPrivate: true, isVerified: true, isAdmin: true } } },
  });
  if (!post) return NextResponse.json({ error: "ゴミ箱にこの投稿がありません" }, { status: 404 });
  // 管理者かどうかは DB で再確認する (JWT クレームは降格後も最大 30 日残る)。
  if (post.authorId !== session.user.id && !(await requireAdminSession())) {
    return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  }

  const restored = await prisma.post.update({
    where: { id: params.id },
    data: { deletedAt: null },
    include: {
      author: { select: { id: true, username: true, displayName: true, avatarUrl: true, isPrivate: true, isVerified: true, isAdmin: true } },
      _count: { select: { reposts: true, replies: true } },
    },
  });

  // 復元をタイムラインへ即時反映する。公開投稿のみ送る
  // (pushPost / pushPostReply は鍵アカしかガードせず、限定投稿を
  // そのまま送ると timeline ルーム全員に漏れるため、ここで絞る。
  // 限定投稿は次回の取得で見られる人だけに見える)。
  // 返信の復元は詳細ページの購読に合わせ post:reply を送る。
  if (restored.visibility === "public") {
    if (restored.parentId) {
      await pushPostReply(restored);
    } else {
      await pushPost(restored);
    }
  }
  return NextResponse.json({ ok: true, post: restored });
}
