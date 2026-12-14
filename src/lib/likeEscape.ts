// 2026-12-14 連続スイープ 2341 #17: Prisma の contains / startsWith は
// PostgreSQL の LIKE / ILIKE に展開されるため、検索語中の % / _ / \
// がそのままワイルドカードとして効いてしまう (q=% で全件一致、
// from:% で作者絞り込み無効、_ で任意の1文字に一致)。
// ユーザー入力を LIKE パターンへ渡す前に必ずこのヘルパーで
// エスケープし、リテラルとして一致させること。
// PostgreSQL の LIKE は既定でバックスラッシュがエスケープ文字のため、
// \% / \_ / \\ と書けばそれぞれ % / _ / \ そのものに一致する。
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}
