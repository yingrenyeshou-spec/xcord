// 投票ルールの表示 (2026-12-08)。
// ユーザー指摘「トーナメントに何人まで投票できるかとかのこととか書いてない」
// への対応。詳細ページのブラケットの上に置く。設定値に応じて文言を変える。
// 投票ロジック自体は変えない。表示だけ。
"use client";
import type { TournamentSettings } from "@/lib/tournamentTypes";

// 投票開始時刻の短い表示 (例: 12/7 21:00)。
function formatVoteStart(voteStartAt: string): string {
  const d = new Date(voteStartAt);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export default function TournamentVoteRules({
  settings,
  voteStartAt,
}: {
  settings: TournamentSettings | null | undefined;
  voteStartAt?: string | null;
}) {
  const allowVoteChange = settings?.allowVoteChange !== false;
  const showLiveCounts = settings?.showLiveCounts !== false;
  const winMode = settings?.winMode ?? "majority";
  const firstToVotes = settings?.firstToVotes ?? 10;
  const start = voteStartAt ?? settings?.voteStartAt ?? null;

  const items: string[] = [
    "投票はログイン必須。人数の上限なし",
    "1人1対戦1票",
    allowVoteChange
      ? "投票の変更可（同じ候補をもう一度タップで取り消し）"
      : "投票の変更不可（1回決めたら変えられない）",
    winMode === "firstTo"
      ? `先に${firstToVotes}票取った方が勝ち（到達で即確定）`
      : "締切時に多い方が勝ち（同票は先にその票数に達した方）",
    showLiveCounts ? "票数はリアルタイムで表示" : "票数は表示されない",
  ];
  if (start) items.push(`投票開始: ${formatVoteStart(start)}〜`);
  if (settings?.skipHolidays) items.push("土日・祝日は自動でスキップ（次の平日にずれる）");
  if (settings?.scheduleNotice?.text) items.push(`日程変更: ${settings.scheduleNotice.text}`);

  return (
    <div className="mb-4 rounded-2xl border border-app bg-secondary px-4 py-3">
      <h3 className="text-sm font-bold">投票のルール</h3>
      <ul className="mt-1.5 list-disc space-y-0.5 pl-5 text-sm text-secondary">
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </div>
  );
}
