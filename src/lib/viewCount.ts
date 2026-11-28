// 視聴数の重複排除 (2026-11-20 11:41 #13。詳細 GET と POST /api/posts/[id]/view で共有)。
// 同一閲覧者・同一投稿・同一日は 1 回まで。閲覧者の特定情報は保存しない
// (「誰が見たか」ではなく件数だけを数える)。判定はこのプロセス内の Map
// だけで行う (Render 無料プランの単一インスタンス前提。再起動で Map は消え、
// その後の最初の閲覧で再度 +1 される — わずかな過大計上は許容する)。
// ログイン中はユーザー ID、未ログインは IP を鍵にする。日付は JST ではなく UTC 日付で区切る
// (日付の境界が多少ずれても件数の大勢に影響しないため、サーバー時刻に依存しない UTC を使う)。
const viewDedup = new Map<string, number>();

export function shouldCountView(viewerKey: string, postId: string): boolean {
  const day = new Date().toISOString().slice(0, 10);
  const key = `${viewerKey}:${postId}:${day}`;
  if (viewDedup.has(key)) return false;
  if (viewDedup.size > 20000) viewDedup.clear();
  viewDedup.set(key, Date.now());
  return true;
}
