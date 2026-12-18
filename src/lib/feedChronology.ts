// おすすめ欄を含むホームフィードの時系列順序を一箇所で定義する。
// 反応数などのスコアでは並べ替えず、投稿／リポスト時刻の降順だけを使う。
// 同一ミリ秒では行IDの降順にし、ページ境界で表示済み集合が各種別の
// 高いID側から連続するようにする（分離カーソルで未表示行を飛ばさないため）。

export type FeedChronologyRow = {
  id: string;
  createdAt: Date | string;
  _sortAt?: Date | string | null;
  repostId?: string | null;
  repostedBy?: unknown;
  isAnnouncement?: boolean | null;
  authorId?: string | null;
};

export function feedRowTime(row: FeedChronologyRow): number {
  return new Date(row._sortAt || row.createdAt).getTime();
}

export function feedRowKey(row: FeedChronologyRow): string {
  return row.repostId || row.id;
}

export function compareFeedRowsDesc(a: FeedChronologyRow, b: FeedChronologyRow): number {
  const byTime = feedRowTime(b) - feedRowTime(a);
  if (byTime !== 0) return byTime;
  const ak = feedRowKey(a);
  const bk = feedRowKey(b);
  return bk > ak ? 1 : bk < ak ? -1 : 0;
}

export function sortFeedRowsChronologically<T extends FeedChronologyRow>(list: readonly T[]): T[] {
  // 先頭にある管理者アナウンスのブースト分（最大5件）は時系列位置へ落とさない。
  // 6件目以降や先頭でないアナウンスは通常の新着順で並べる。
  let head = 0;
  while (
    head < list.length &&
    head < 5 &&
    list[head].isAnnouncement &&
    !list[head].repostedBy
  ) {
    head++;
  }
  return [...list.slice(0, head), ...list.slice(head).sort(compareFeedRowsDesc)];
}

export function parseFeedCursorIds(s: string | null): {
  postId: string;
  repostId: string;
  encoded: boolean;
} {
  const m = (s || "").match(/^p:([^|]*)\|r:(.*)$/);
  if (m) return { postId: m[1], repostId: m[2], encoded: true };
  return { postId: s || "", repostId: s || "", encoded: false };
}

export function encodeFeedCursorId(ids: { postId: string; repostId: string }): string {
  return `p:${ids.postId}|r:${ids.repostId}`;
}

export function feedCursorIdsAt(
  items: readonly FeedChronologyRow[],
  at: Date | string,
): { postId: string; repostId: string } {
  const atMs = new Date(at).getTime();
  let postId = "";
  let repostId = "";
  for (const x of items) {
    if (feedRowTime(x) !== atMs) continue;
    if (x.repostId) {
      if (!repostId || x.repostId < repostId) repostId = x.repostId;
    } else if (!postId || x.id < postId) {
      postId = x.id;
    }
  }
  return { postId, repostId };
}

// 分離カーソルの次ページに含まれる行か。DB側の cursorWhereFor と同じ意味論で、
// その種別の境界IDが空なら境界時刻を丸ごと含める。
export function isAfterSplitFeedCursor(
  row: FeedChronologyRow,
  cursorAt: Date | string,
  ids: { postId: string; repostId: string },
): boolean {
  const rowMs = feedRowTime(row);
  const cursorMs = new Date(cursorAt).getTime();
  if (rowMs !== cursorMs) return rowMs < cursorMs;
  const boundaryId = row.repostId ? ids.repostId : ids.postId;
  if (!boundaryId) return true;
  return feedRowKey(row) < boundaryId;
}

export type AnnouncementBoostFilters = {
  excludedAuthorIds?: ReadonlySet<string>;
  hiddenAuthorIds?: ReadonlySet<string>;
  hiddenPostIds?: ReadonlySet<string>;
  canView?: (row: FeedChronologyRow) => boolean;
};

// 管理者アナウンスは1時間以内・最大5件だけ初回ページ先頭へ出す。
// ミュート／ブロック／興味なし／可視性で見えないものは候補から外す。
export function selectAnnouncementBoost<T extends FeedChronologyRow>(
  rows: readonly T[],
  nowMs: number,
  filters: AnnouncementBoostFilters = {},
): T[] {
  const cutoff = nowMs - 60 * 60 * 1000;
  return rows
    .filter((row) => row.isAnnouncement && !row.repostedBy)
    .filter((row) => new Date(row.createdAt).getTime() >= cutoff)
    .filter((row) => !row.authorId || !filters.excludedAuthorIds?.has(row.authorId))
    .filter((row) => !row.authorId || !filters.hiddenAuthorIds?.has(row.authorId))
    .filter((row) => !filters.hiddenPostIds?.has(row.id))
    .filter((row) => !filters.canView || filters.canView(row))
    .sort(compareFeedRowsDesc)
    .slice(0, 5);
}
