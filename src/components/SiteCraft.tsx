// サイトの工夫ラウンド 2026-11-26 Team A（ホーム＋プロフィール）
// CSS アニメーション中心の軽い遊び心だけを集めた共通部品。
// 重いライブラリ・画像・常駐ループは使わない。
import type { ReactNode } from "react";

/** 読み込み中に表示する一言ネタ。日替わりで1つを決定的に選ぶ。 */
export const LOADING_QUIPS: string[] = [
  "タイムラインをかき集めています…🐾",
  "いいねの在庫を確認中…❤️",
  "投稿たちが起きるのを待っています…💤",
  "フォロワーの声を拾っています…📡",
  "今日のトレンドを煮込んでいます…🍲",
  "クジラも泳いでやってきました…🐳",
  "通知のホコリを払っています…✨",
  "あと少しで到着します…🚀",
];

/** seed 未指定時は「その日の通し日数」で決める（1日1回変わる・描画ごとに変わらない）。 */
export function pickLoadingQuip(seed?: number): string {
  const n = seed ?? Math.floor(Date.now() / 86_400_000);
  return LOADING_QUIPS[((n % LOADING_QUIPS.length) + LOADING_QUIPS.length) % LOADING_QUIPS.length];
}

/**
 * 投稿日から連続投稿日数を数える（今日または昨日から遡って途切れない日数）。
 * 取得済みの投稿だけが材料のため、読み込めた範囲での値になる。
 * 未来の日付は無視し、時刻ではなく日付単位で判定する。
 */
export function computeStreakDayCount(
  posts: Array<{ createdAt: string | Date }> | undefined | null,
  now: Date = new Date()
): number {
  if (!posts || posts.length === 0) return 0;
  const dayKey = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const days = new Set<string>();
  for (const p of posts) {
    const d = p.createdAt instanceof Date ? p.createdAt : new Date(p.createdAt);
    if (Number.isNaN(d.getTime())) continue;
    if (d.getTime() > now.getTime() + 86_400_000) continue;
    days.add(dayKey(d));
  }
  if (days.size === 0) return 0;
  // 今日に投稿が無ければ昨日から数え始める（今日まだ投稿していないだけの
  // 場合に 0 日と表示しないため）。昨日も無ければ連続は切れている。
  const cursor = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (!days.has(dayKey(cursor))) cursor.setDate(cursor.getDate() - 1);
  if (!days.has(dayKey(cursor))) return 0;
  let count = 0;
  while (days.has(dayKey(cursor))) {
    count++;
    cursor.setDate(cursor.getDate() - 1);
  }
  return count;
}

/** 空状態のイラスト付き表示。絵文字＋CSS のみ（画像ファイルなし）。
 *  size="sm" はサイドバー内の検索0件など、狭い場所向けのコンパクト版
 *  （余白とイラストを小さくするだけ。既定 md は従来どおり）。 */
export function EmptyState({
  art,
  title,
  sub,
  action,
  size = "md",
}: {
  art: string;
  title: string;
  sub: string;
  action?: ReactNode;
  size?: "md" | "sm";
}) {
  return (
    <div className={size === "sm" ? "px-3 py-6 text-center animate-fade-in" : "px-6 py-12 text-center animate-fade-in"} role="status">
      <div className={size === "sm" ? "craft-empty-art-sm" : "craft-empty-art"} aria-hidden="true">
        {art}
      </div>
      <p className={size === "sm" ? "text-sm font-semibold text-primary mt-2" : "text-base font-semibold text-primary mt-3"}>{title}</p>
      <p className="text-sm text-muted mt-2">{sub}</p>
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}

/**
 * 連続投稿日数バッジ。
 * 注意: 渡された投稿一覧（プロフィールは最大50件＋追加分）から計算するため、
 * 50件を超える古い投稿は材料に入らない。表示はあくまで「読み込めた範囲」。
 */
export function StreakBadge({ posts }: { posts: Array<{ createdAt: string | Date }> | undefined | null }) {
  const days = computeStreakDayCount(posts);
  if (days <= 0) {
    return (
      <span className="craft-streak-badge" title="今日投稿すると連続記録がはじまります">
        <span className="craft-streak-flame" aria-hidden="true">
          🔥
        </span>
        連続投稿記録なし — 今日が1日目！
      </span>
    );
  }
  return (
    <span className="craft-streak-badge" title={`読み込めた投稿から数えた連続日数です（${days}日）`}>
      <span className="craft-streak-flame" aria-hidden="true">
        🔥
      </span>
      {days}日連続投稿中！
    </span>
  );
}
