// 投稿リアクションの集計（P0-9: フィードの過剰取得対策）。
// feed は従来 `reactions` を全件（制限なし）取得していたが、
// 画面が要るのは絵文字ごとの件数と「自分が付けたか」だけ。
// groupBy で件数を集計し、自分のリアクションだけ別途取得する。
import { prisma } from "./prisma";

export type ReactionSummaryItem = { emoji: string; count: number; reacted: boolean };

export async function getReactionSummaries(
  postIds: string[],
  meId?: string
): Promise<Map<string, ReactionSummaryItem[]>> {
  const byPost = new Map<string, ReactionSummaryItem[]>();
  if (postIds.length === 0) return byPost;
  const [groups, mine] = await Promise.all([
    prisma.postReaction.groupBy({
      by: ["postId", "emoji"],
      where: { postId: { in: postIds } },
      _count: { _all: true },
    }),
    meId
      ? prisma.postReaction.findMany({
          where: { userId: meId, postId: { in: postIds } },
          select: { postId: true, emoji: true },
        })
      : [],
  ]);
  const mineSet = new Set(mine.map((m) => `${m.postId}:${m.emoji}`));
  for (const g of groups) {
    const arr = byPost.get(g.postId) ?? [];
    arr.push({
      emoji: g.emoji,
      count: g._count._all,
      reacted: mineSet.has(`${g.postId}:${g.emoji}`),
    });
    byPost.set(g.postId, arr);
  }
  return byPost;
}

// 取得済み投稿の `reactions` を集計済み配列に置き換える（in place）。
// shape 側は `r.reacted` を見れば liked が判定できる。
export async function applyReactionSummaries(posts: any[], meId?: string): Promise<any[]> {
  if (posts.length === 0) return posts;
  const summaries = await getReactionSummaries(
    posts.map((p) => p.id).filter(Boolean),
    meId
  );
  for (const p of posts) {
    p.reactions = summaries.get(p.id) ?? [];
  }
  return posts;
}
