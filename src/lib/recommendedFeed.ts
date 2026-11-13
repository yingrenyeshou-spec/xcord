// P2-1: おすすめフィードの軽いアルゴリズムランキング (機械学習なし)。
//
// 注意: 2026-11-13 からおすすめは時系列 (最新順・カーソルページング) になり、
// このランキングは /api/posts では使われていない。スコアが刻々と変わるため
// offset ページネーションと組み合わせると投稿が欠落・重複していたため。
// 残しているのは将来の参考用。
//
// 仕組み: 直近 7 日の「見られる投稿」だけを候補にし (可視性ルールは
// 呼び出し側で buildVisibilityWhere / ミュート・ブロック除外・FeedHide 除外を
// 適用済みのものを渡すこと)、重み付きスコアで並べ替える。
// スコア = (フォロー +30 / 親しい友達 +20 / いいね×2 / リポスト×3 / 返信×2 /
//          管理者アナウンス +15) × 新しさの減衰 (1 / (1 + 経過時間/12h))。
// 減衰は 12 時間で半減する形。同点は新しい順。
// さらに「日替わりシャッフル」をかける: スコアに日付シードの小さな
// ジッター (±最大 12%) を掛けるので、同じ日の中では順序が安定しつつ
// 日が変わると並びが入れ替わる。開くたびに全く同じ顔ぶれ、にはならない。
// 自分の投稿は候補から外す (おすすめは発見のためのタブで、自分の投稿は
// プロフィールで見られるため)。フォローしていない人の投稿もエンゲージメントが
// 高ければ上がってくる (フォロー外への発見が目的)。
// 偏り防止: 1 人の作者は 1 ページに 3 件まで (それ以上は後ろに回す)。
// ページネーション: offset で切り出す。並びは日中は安定する (日付シードの
// ジッターだけなので) ので、offset による追加読み込みが大きく崩れない。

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
/** 1 ページに入る同じ作者の投稿の上限 (偏り防止)。 */
export const RECOMMEND_AUTHOR_CAP = 3;
/** 日替わりジッターの振れ幅 (±)。 */
const DAY_JITTER = 0.12;
/** 減衰の半減期 (時間)。 */
const DECAY_HALF_LIFE_HOURS = 12;

// 文字列 → [0, 1) の決定的な擬似乱数 (djb2 ハッシュ)。
function hash01(str: string): number {
  let h = 5381;
  for (let i = 0; i < str.length; i++) {
    h = ((h << 5) + h + str.charCodeAt(i)) | 0;
  }
  return ((h >>> 0) % 10000) / 10000;
}

/** その日の日付シード (UTC の YYYY-MM-DD。日替わりで並びが変わる)。 */
function daySeed(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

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
  const decay = 1 / (1 + ageHours / DECAY_HALF_LIFE_HOURS);
  // 日替わりジッター: 同じ日は同じ順序、日が変わると少し入れ替わる。
  const jitter = 1 + (hash01(`${p.id}|${daySeed(now)}`) - 0.5) * 2 * DAY_JITTER;
  return base * decay * jitter;
}

/** 1 人の作者が偏らないよう、上限を超えた分は後ろに回す。元配列の順序は保つ。 */
function applyAuthorCap<T extends RecommendablePost>(sorted: T[], cap: number): T[] {
  const counts = new Map<string, number>();
  const kept: T[] = [];
  const deferred: T[] = [];
  for (const p of sorted) {
    const n = counts.get(p.authorId) ?? 0;
    if (n < cap) {
      counts.set(p.authorId, n + 1);
      kept.push(p);
    } else {
      deferred.push(p);
    }
  }
  // 2 パス目: 偏りで後ろに回した分も、ページを埋めるために後ろに足す。
  return [...kept, ...deferred];
}

/**
 * スコア順 (同点は新しい順) に並べ替え、作者キャップを適用して
 * [offset, offset + limit) を返す。元の配列は変更しない。
 */
export function rankRecommendedPosts<T extends RecommendablePost>(
  posts: T[],
  ctx: RecommendContext,
  limit = RECOMMEND_PAGE_SIZE,
  offset = 0
): T[] {
  const scored = posts.map((p) => ({ p, score: scoreRecommendedPost(p, ctx) }));
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return new Date(b.p.createdAt).getTime() - new Date(a.p.createdAt).getTime();
  });
  const ranked = applyAuthorCap(
    scored.map((s) => s.p),
    RECOMMEND_AUTHOR_CAP
  );
  return ranked.slice(Math.max(0, offset), Math.max(0, offset) + limit);
}

/** 「なぜおすすめに出たか」の短い理由文 (ホーム画面に小さく表示する用)。 */
export function recommendReasonFor(p: RecommendablePost, ctx: RecommendContext): string {
  const now = ctx.now ? ctx.now.getTime() : Date.now();
  const ageHours = Math.max(0, (now - new Date(p.createdAt).getTime()) / (1000 * 60 * 60));
  if (ctx.closeFriendOwnerIds.has(p.authorId)) return "親しい友達の投稿";
  if (ctx.followingIds.has(p.authorId)) return "フォロー中の投稿";
  if (p.isAnnouncement) return "お知らせ";
  const engagement =
    (ctx.likeCounts.get(p.id) || 0) +
    (p._count?.reposts || 0) +
    (p._count?.replies || 0);
  if (engagement >= 5) return "話題の投稿";
  if (ageHours < 3) return "新しい投稿";
  return "おすすめ";
}
