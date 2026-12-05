// 視聴数の重複排除 (2026-11-20 11:41 #13。詳細 GET と POST /api/posts/[id]/view で共有)。
// 同一閲覧者・同一投稿・同一日は 1 回まで。閲覧者の特定情報は保存しない
// (「誰が見たか」ではなく件数だけを数える)。判定はこのプロセス内の Map
// だけで行う (Render 無料プランの単一インスタンス前提。再起動で Map は消え、
// その後の最初の閲覧で再度 +1 される — わずかな過大計上は許容する)。
// ログイン中はユーザー ID、未ログインは IP を鍵にする。日付は JST ではなく UTC 日付で区切る
// (日付の境界が多少ずれても件数の大勢に影響しないため、サーバー時刻に依存しない UTC を使う)。
const viewDedup = new Map<string, number>();

// 2026-11-29 連続スイープ1941 #16: 上限超過時の間引き方式は FIFO。
// Map は挿入順を保つため、先頭 = 最も古くに数えたキーになる。
// 上限 (20000件) に達したら古い方から 1000 件 (上限の 5%) まとめて落とす。
// 1件ずつの削除だと上限付近で毎回削除が走るため、まとめて落として償却する。
// 落とされたキー (古い日・早い時間の閲覧) だけが再加算の対象になり、
// 従来の clear() のような全件の再加算は起きない。キーは日単位のため、
// 古いエントリはほぼ前日以前のもので、同日の再加算は稀。
// 値は挿入時刻 (Date.now()) で、間引きの順序には使わない (挿入順を使う)。
const VIEW_DEDUP_MAX = 20000;
const VIEW_DEDUP_EVICT = 1000;

export function shouldCountView(viewerKey: string, postId: string): boolean {
  const day = new Date().toISOString().slice(0, 10);
  const key = `${viewerKey}:${postId}:${day}`;
  if (viewDedup.has(key)) return false;
  if (viewDedup.size >= VIEW_DEDUP_MAX) {
    let evicted = 0;
    for (const oldestKey of viewDedup.keys()) {
      viewDedup.delete(oldestKey);
      if (++evicted >= VIEW_DEDUP_EVICT) break;
    }
  }
  viewDedup.set(key, Date.now());
  return true;
}
