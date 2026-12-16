// サイトの工夫ラウンド 2026-11-26 Team A（ホーム＋プロフィール）
// CSS アニメーション中心の軽い遊び心だけを集めた共通部品。
// 重いライブラリ・画像・常駐ループは使わない。
import type { ReactNode } from "react";
import { Ban, Flame, HeartCrack, ImageOff, Lock, MessageCircle, Search, Sprout, Users, VolumeX, Waves, type LucideIcon } from "lucide-react";

/** 読み込み中はスケルトンのみ（ジョーク文は出さない）。
 * 呼び出し側（home / profile）は他班の担当のため、export は残し空文字を返す。 */
export function pickLoadingQuip(_seed?: number): string {
  return "";
}

/**
 * 投稿日から連続投稿日数を数える（今日または昨日から遡って途切れない日数）。
 * 取得済みの投稿だけが材料のため、読み込めた範囲での値になる。
 * 未来の日付は無視し、時刻ではなく日付単位で判定する。
 */
export function computeStreakDayCount(
  posts: Array<{ createdAt: string | Date; _sortAt?: string | Date }> | undefined | null,
  now: Date = new Date()
): number {
  if (!posts || posts.length === 0) return 0;
  const dayKey = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const days = new Set<string>();
  for (const p of posts) {
    // 2026-12-10 連続スイープ 0741 #6: リポスト行は _sortAt（リポスト日時）
    // で数える。従来は createdAt（元投稿の日付）だけで、今日のリポストが
    // 今日分として数えられなかった。_sortAt が無い行は createdAt を使う。
    const raw = p._sortAt ?? p.createdAt;
    const d = raw instanceof Date ? raw : new Date(raw);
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

// デザイン基準 (DESIGN.md): 空状態は絵文字でなく Lucide 線画。
// art は従来の絵文字文字列を受け取り、対応するアイコンに変換する
// （呼び出し側を変えずに一括で線画化するため）。
const EMPTY_ART_ICONS: Record<string, LucideIcon> = {
  "🐳": Waves,
  "🔍": Search,
  "🚫": Ban,
  "🔇": VolumeX,
  "🔒": Lock,
  "🖼️": ImageOff,
  "💔": HeartCrack,
  "💬": MessageCircle,
  "🌱": Sprout,
  "🫂": Users,
};

/** 空状態の表示。Lucide線画＋文字（画像ファイルなし）。
 *  size="sm" はサイドバー内の検索0件など、狭い場所向けのコンパクト版。 */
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
        {(() => { const Icon = EMPTY_ART_ICONS[art] ?? Search; return <Icon size={size === "sm" ? 32 : 48} strokeWidth={1.5} />; })()}
      </div>
      <p className={size === "sm" ? "text-sm font-semibold text-primary mt-2" : "text-base font-semibold text-primary mt-3"}>{title}</p>
      <p className="text-sm text-muted mt-2">{sub}</p>
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}

/**
 * 連続投稿日数バッジ。
 * 注意: 従来は渡された投稿一覧（プロフィールは最大50件＋追加分）から
 * 計算していたため、50件を超える古い投稿は材料に入らなかった。
 * 2026-12-10 日次 #10: days（サーバー計算・/api/users/[username]/streak）
 * が渡されたらそれを優先する。posts は days が無いときのフォールバック。
 */
export function StreakBadge({ posts, days: daysProp }: { posts: Array<{ createdAt: string | Date; _sortAt?: string | Date }> | undefined | null; days?: number }) {
  const days = daysProp ?? computeStreakDayCount(posts);
  if (days <= 0) {
    return null;
  }
  return (
    <span className="craft-streak-badge" title={`${days}日連続`}>
      <span className="craft-streak-flame" aria-hidden="true">
        <Flame size={13} />
      </span>
      {days}日連続
    </span>
  );
}
