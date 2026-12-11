import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getClientIp } from "@/lib/clientIp";
import { isRateLimited } from "@/lib/rateLimit";
import { shouldCountView } from "@/lib/viewCount";
import { canViewPost, getCloseFriendOwnerIds, getFollowingIds } from "@/lib/visibility";
import { getExcludedAuthorIds } from "@/lib/postAccess";
import { requireAdminSession } from "@/lib/requireAdmin";

// 2026-11-28 0341 #12: /videos の視聴を viewCount に加算する軽量エンドポイント。
// 詳細 GET (api/posts/[id]) は返信 BFS まで行うため、視聴カウントだけのために
// 呼ぶには重い。こちらは存在確認 + 可視性チェック + dedup 付き加算だけを行う。
// 判定は詳細 GET と同じ (鍵アカ・公開範囲・ブロック/ミュートを見る)。
// ログイン中はユーザー ID、未ログインは IP を鍵に、同一日 1 回まで数える
// (詳細 GET と同じ shouldCountView を共有するため、詳細→/videos の
// はしごでも二重加算しない)。
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  const meId = session?.user?.id;
  // 2026-12-11 連続スイープ 0341 #10: view POST にもレート制限を付ける
  // (同一ユーザー／IP で 60回/分)。従来は未ログインでも呼べるのに制限が無く、
  // 連打で投稿取得＋3系統の DB 問い合わせが走った。件数の水増し自体は
  // shouldCountView の日次 dedup で防がれているため影響はクエリ負荷のみ。
  const rateKey = meId ? `post-view:user:${meId}` : `post-view:ip:${getClientIp(req.headers)}`;
  if (isRateLimited(rateKey, 60, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const post = await prisma.post.findUnique({
    where: { id: params.id },
    select: {
      id: true,
      authorId: true,
      visibility: true,
      deletedAt: true,
      viewCount: true,
      author: { select: { isPrivate: true } },
    },
  });
  if (!post || post.deletedAt) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  // JWT の isAdmin クレームは降格後も最大 30 日残るため、閲覧の迂回に使う
  // 管理者判定は DB で再確認する (クレームが管理者のときだけ照会)。
  const isAdmin = session?.user?.isAdmin ? !!(await requireAdminSession()) : false;
  const [allowedAuthorIds, closeFriendOwnerIds, excludedAuthorIds] = await Promise.all([
    getFollowingIds(meId),
    getCloseFriendOwnerIds(meId),
    getExcludedAuthorIds(meId),
  ]);
  const canViewPrivate =
    isAdmin ||
    !post.author?.isPrivate ||
    (meId !== undefined && meId === post.authorId) ||
    allowedAuthorIds.has(post.authorId);
  const canView =
    canViewPrivate &&
    canViewPost({
      meId,
      isAdmin,
      authorId: post.authorId,
      visibility: post.visibility,
      followingIds: allowedAuthorIds,
      closeFriendOwnerIds,
    }) &&
    !excludedAuthorIds.has(post.authorId);
  if (!canView) return NextResponse.json({ error: "表示できません" }, { status: 403 });
  // 詳細 GET と同じ鍵の形 (meId そのまま、未ログインは ip:...) にする
  // (鍵が違うと共有 Map での重複排除が働かない)。
  const viewerKey = meId || `ip:${getClientIp(req.headers)}`;
  let counted = false;
  // 2026-11-29 日次 #18: 自分の投稿の閲覧は数えない (X と同じ)。
  if (meId !== post.authorId && shouldCountView(viewerKey, post.id)) {
    counted = true;
    await prisma.post.update({ where: { id: post.id }, data: { viewCount: { increment: 1 } } }).catch(() => {});
  }
  return NextResponse.json({ ok: true, counted, viewCount: post.viewCount + (counted ? 1 : 0) });
}
