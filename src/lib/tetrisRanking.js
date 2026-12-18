// テトリス戦闘力ランキングの並び順と「自分より上」の判定 (2026-12-18)。
// 一覧は rating 降順 → wins 降順 → updatedAt 昇順 の順だが、myRank は
// これまで rating が自分より大きい行しか数えておらず、同点の勝数・更新順に
// よって順位がずれていた。一覧と同じ比較規則を 1 か所にまとめる。

function compareTetrisRanking(a, b) {
  const ar = Number(a && a.rating) || 0;
  const br = Number(b && b.rating) || 0;
  if (ar !== br) return br - ar;
  const aw = Number(a && a.wins) || 0;
  const bw = Number(b && b.wins) || 0;
  if (aw !== bw) return bw - aw;
  const at = a && a.updatedAt ? new Date(a.updatedAt).getTime() : 0;
  const bt = b && b.updatedAt ? new Date(b.updatedAt).getTime() : 0;
  if (at !== bt) return at - bt;
  return String((a && a.userId) || "").localeCompare(String((b && b.userId) || ""));
}

/** 自分より上に並ぶ行を数えるための OR 条件 (Prisma where 用)。 */
function tetrisAheadWhere(rating, wins, updatedAt) {
  const or = [
    { rating: { gt: rating } },
    { rating, wins: { gt: wins } },
  ];
  if (updatedAt) {
    or.push({ rating, wins, updatedAt: { lt: new Date(updatedAt) } });
  }
  return or;
}

exports.compareTetrisRanking = compareTetrisRanking;
exports.tetrisAheadWhere = tetrisAheadWhere;
