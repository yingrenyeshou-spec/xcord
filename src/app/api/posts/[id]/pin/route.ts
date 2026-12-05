import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";

// 自分の投稿のピン留め/解除(プロフィール上部に表示するため)
const MAX_PINNED = 5;

export async function POST(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const userId = session.user.id;
  const postId = params.id;
  // 2026-12-04 連続スイープ 1141 #19: ピン留め連打のレート制限
  // (リアクション／ブックマークと同じ 50回/30秒)。
  if (isRateLimited(`post-pin:${userId}`, 50, 30_000)) {
    return NextResponse.json({ error: "ピン留めが多すぎます。少し待ってください" }, { status: 429 });
  }

  const post = await prisma.post.findUnique({ where: { id: postId }, select: { authorId: true } });
  if (!post) return NextResponse.json({ error: "投稿が見つかりません" }, { status: 404 });
  if (post.authorId !== userId) return NextResponse.json({ error: "自分の投稿のみピン留めできます" }, { status: 403 });

  // 2026-11-20 07:41 #14: 上限チェック→更新のレースを防ぐため、読み取り時の
  // 配列と一致する場合だけ更新する CAS (compare-and-swap) で最大 5 回試す。
  // 並走したリクエストは 0 件更新になってリトライし、最新の配列で再判定する
  // (set による全置換のため、古い読み取りでの上書きでピンが消えるのも防ぐ)。
  for (let attempt = 0; attempt < 5; attempt++) {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { pinnedPostIds: true } });
    const current = user?.pinnedPostIds || [];

    let updated: string[];
    let pinned: boolean;
    if (current.includes(postId)) {
      updated = current.filter((id) => id !== postId);
      pinned = false;
    } else {
      if (current.length >= MAX_PINNED) {
        return NextResponse.json({ error: `ピン留めできる投稿は最大${MAX_PINNED}件です` }, { status: 400 });
      }
      updated = [postId, ...current];
      pinned = true;
    }

    const res = await prisma.user.updateMany({
      where: { id: userId, pinnedPostIds: { equals: current } },
      data: { pinnedPostIds: { set: updated } },
    });
    if (res.count > 0) {
      return NextResponse.json({ pinned, pinnedPostIds: updated });
    }
    // 0 件 = 並走リクエストが先に配列を変えた。再読込してやり直す。
  }
  return NextResponse.json({ error: "混雑しています。もう一度お試しください" }, { status: 409 });
}
