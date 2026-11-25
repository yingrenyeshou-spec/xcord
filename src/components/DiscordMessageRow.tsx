"use client";
// Discord のメッセージ行コンポーネント（DiscordMessageRow）は、チャンネル画面が
// 独自の行レンダリングを持つため未使用になった（2026-11-12 に削除）。
// ここには他の画面でも使う日付・時刻ヘルパーだけを残す。

/** 「今日 14:32」「昨日 14:32」「2026/11/10 14:32」形式の絶対時刻 */
export function formatFullTime(d: Date): string {
  const now = new Date();
  const isToday =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate();

  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  if (isToday) return `今日 ${hm}`;
  if (isYesterday) return `昨日 ${hm}`;
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

/** N-12 (C班 2026-11-24): グループ化行のホバー時刻用。「14:32」のように HH:MM だけを出す。
    本家は日付を付けず時刻だけを表示する。ツールチップ用の formatFullTime は残す。 */
export function formatShortTime(d: Date): string {
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** 「─── 2026年7月22日 ───」形式の日付区切りバー */
export function DiscordDateDivider({ date }: { date: Date | string | number }) {
  const d = new Date(date);
  const label = `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
  return (
    <div className="discord-date-divider" role="separator" aria-label={label}>
      <span>{label}</span>
    </div>
  );
}

/** 2つのメッセージが同じ日付か */
export function isSameDay(a: Date | string | number, b: Date | string | number): boolean {
  const da = new Date(a);
  const db = new Date(b);
  return (
    da.getFullYear() === db.getFullYear() &&
    da.getMonth() === db.getMonth() &&
    da.getDate() === db.getDate()
  );
}
