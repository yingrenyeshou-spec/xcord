// P2-1: おすすめフィードの軽いアルゴリズムランキング (機械学習なし)。
//
// 仕組み: 直近 7 日の「見られる投稿」だけを候補にし (可視性ルールは
// 呼び出し側で buildVisibilityWhere / ミュート・ブロック除外・FeedHide 除外を
// 適用済みのものを渡すこと)、重み付きスコアで並べ替える。
// スコア = (フォロー +30 / 親しい友達 +20 / いいね×2 / リポスト×3 / 返信×2 /
//          管理者アナウンス +15) × 新しさの減衰 (1 / (1 + 経過時間/24h))。
// 減衰は 24 時間で半減する形。同点は新しい順。
// 自分の投稿は候補から外す (おすすめは発見のためのタブで、自分の投稿は
// プロフィールで見られるため)。フォローしていない人の投稿もエンゲージメントが
// 高ければ上がってくる (フォロー外への発見が目的)。
// ページネーションは初回 50 件のみ (スコア順のカーソルは createdAt だけでは
// 表せず、2 ページ目以降の安定した順序を保証できないため。ホーム画面では
// おすすめタブの hasMore を false にして追加読み込みを出さない)。

export interface RecommendablePost {
  id: string;
  authorId: string;
  createdAt: Date | string;
  isAnnouncement?: boolean | null;
  _count?: { reposts?: number; replies?: number } | null;
}

export interface RecommendContext {
  meId: string;
  followingIds: Set<string>;
  closeFriendOwnerIds: Set<string>;
  likeCounts: Map<string, number>; // postId -> ❤️件数
  now?: Date;
}

export const RECOMMEND_CANDIDATE_DAYS = 7;
export const RECOMMEND_PAGE_SIZE = 50;

export function scoreRecommendedPost(p: RecommendablePost, ctx: RecommendContext): number {
  const now = ctx.now ? ctx.now.getTime() : Date.now();
  const created = new Date(p.createdAt).getTime();
  const ageHours = Math.max(0, (now - created) / (1000 * 60 * 60));
  let base = 0;
  if (ctx.followingIds.has(p.authorId)) base += 30;
  if (ctx.closeFriendOwnerIds.has(p.authorId)) base += 20;
  base += (ctx.likeCounts.get(p.id) || 0) * 2;
  base += (p._count?.reposts || 0) * 3;
  base += (p._count?.replies || 0) * 2;
  if (p.isAnnouncement) base += 15;
  const decay = 1 / (1 + ageHours / 24);
  return base * decay;
}

/** スコア順 (同点は新しい順) に並べ替え、上位 n 件を返す。元の配列は変更しない。 */
export function rankRecommendedPosts<T extends RecommendablePost>(
  posts: T[],
  ctx: RecommendContext,
  limit = RECOMMEND_PAGE_SIZE
): T[] {
  const scored = posts.map((p) => ({ p, score: scoreRecommendedPost(p, ctx) }));
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return new Date(b.p.createdAt).getTime() - new Date(a.p.createdAt).getTime();
  });
  return scored.slice(0, limit).map((s) => s.p);
}
