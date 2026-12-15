// バッジ用未読カウントの 30 秒インメモリキャッシュ
// (2026-11-19 軽量化 P1-2: トレンドと同じ方式)。
// バッジは 60 秒ポーリングのため、30 秒キャッシュでクエリ数を約半分にしつつ、
// 新着の反映遅れは最大 30 秒に収まる。ユーザーごとに保持する。
// 既読化時は即座に破棄して、バッジが残り続けないようにする。
// エントリが増えすぎないよう上限を設ける。
// 2026-12-12 日次 #3: Route ファイルから分離した。
// Next.js の Route は GET/POST/PATCH 等以外の export を許可しないため、
// `invalidateNotificationCountCache` を route.ts に置くとビルドが
// 「not a valid Route export field」で落ちる。個別既読 API
// ([id]/route.ts) からも破棄できるよう、ここに置く。
const COUNT_CACHE_TTL_MS = 30_000;
const COUNT_CACHE_MAX_ENTRIES = 5000;
const countCache = new Map<string, { at: number; count: number }>();
// 2026-12-12 連続スイープ 2341 #30: ユーザーごとの世代番号。
// loader 実行中に既読化 (invalidate) が走ると、loader 完了後の
// 無条件書込で古い件数が書き戻され、最大 30 秒バッジが復活していた。
// 世代が進んでいたら書き込まない (返り値自体は loader 時点の値のまま。
// 次回取得で再計算される)。世代番号は全体で単調増加させるため、
// 上限で古い世代エントリを捨てても、飛行中 loader の捕捉値と
// 一致することはない (捨てられたユーザーは undefined !== 捕捉値で
// 書込を止める)。
const generations = new Map<string, number>();
let generationSeq = 0;
// 2026-12-15 連続スイープ 0741 #16: ユーザー単位の飛行中 loader。
// 同時ミス (複数タブ・ポーリング重なり) で十数クエリの集計が並走
// していたため、同じユーザーの取得は 1 本の Promise を共有する。
const inFlightCounts = new Map<string, Promise<number>>();

export function invalidateNotificationCountCache(userId: string) {
  countCache.delete(userId);
  // 飛行中の集計は無効化前の状態を見ている可能性があるため、
  // 以後の取得はその Promise に合流させず新規に集計させる
  // (飛行中 Promise 自体の完了時書込は世代チェックで止まる)。
  inFlightCounts.delete(userId);
  generationSeq += 1;
  // Map は挿入順のため、既存キーは一度消して末尾へ移し、
  // 上限超過時の削除対象を「最後に無効化されたのが古い順」にする。
  generations.delete(userId);
  generations.set(userId, generationSeq);
  if (generations.size > COUNT_CACHE_MAX_ENTRIES) {
    const oldest = generations.keys().next().value;
    if (oldest !== undefined) generations.delete(oldest);
  }
}

export function getCachedNotificationCount(userId: string): number | null {
  const hit = countCache.get(userId);
  if (hit && Date.now() - hit.at < COUNT_CACHE_TTL_MS) return hit.count;
  return null;
}

export async function countUnreadNotificationsCached(
  me: string,
  loader: () => Promise<number>,
): Promise<number> {
  const cached = getCachedNotificationCount(me);
  if (cached !== null) return cached;
  // 2026-12-15 連続スイープ 0741 #16: 飛行中の集計があれば合流する。
  const inFlight = inFlightCounts.get(me);
  if (inFlight) return inFlight;
  const generationAtStart = generations.get(me);
  const promise = (async () => {
    const count = await loader();
    // 2026-12-12 連続スイープ 2341 #30: loader 中に無効化されていたら
    // 古い件数を書き戻さない。
    if (generations.get(me) !== generationAtStart) return count;
    if (countCache.size >= COUNT_CACHE_MAX_ENTRIES && !countCache.has(me)) {
      const oldest = countCache.keys().next().value;
      if (oldest !== undefined) countCache.delete(oldest);
    }
    countCache.set(me, { at: Date.now(), count });
    return count;
  })();
  inFlightCounts.set(me, promise);
  try {
    return await promise;
  } finally {
    // 自分が登録した Promise のときだけ消す (無効化後に始まった
    // 新しい飛行中 Promise を古い完了で消さない)。loader が
    // 例外を投げた場合もここで消え、次回取得で再試行できる。
    if (inFlightCounts.get(me) === promise) inFlightCounts.delete(me);
  }
}

// 2026-12-13 連続スイープ 0741 #23: server.js 直書きのグループ通話
// 通知 (作成・削除) からもキャッシュを捨てられるよう global に公開
// する (server.js からは TS モジュールを require できないため)。
// モジュール未読込の間はキャッシュ自体も空のため、フック不在でも
// 古い件数は残らない。
(global as any)._invalidateNotificationCountCache = invalidateNotificationCountCache;
