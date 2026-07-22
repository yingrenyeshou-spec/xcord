// 投票 (Poll) 関連の共有型と、投稿レスポンスに含める整形ヘルパ。
// - X風の投票 (匿名投票、選択肢2〜4、期間指定、単一/複数選択)
// - 期限を過ぎると新規投票を受け付けない (フロントでも同じ判定を行う)
export type PollOptionShape = {
  id: string;
  label: string;
  position: number;
  count: number;
};

export type PollShape = {
  id: string;
  question: string;
  multiSelect: boolean;
  closesAt: string;
  createdAt: string;
  closed: boolean;
  totalVotes: number;
  options: PollOptionShape[];
  myVotes: string[]; // 自分が入れた optionId 一覧
};

export function shapePoll(poll: any, meId?: string): PollShape | null {
  if (!poll) return null;
  const options = (poll.options || []).map((o: any) => ({
    id: o.id,
    label: o.label,
    position: o.position ?? 0,
    count: (poll.votes || []).filter((v: any) => v.optionId === o.id).length,
  }));
  options.sort((a: any, b: any) => a.position - b.position);
  const totalVotes = (poll.votes || []).length;
  const myVotes = meId ? (poll.votes || []).filter((v: any) => v.userId === meId).map((v: any) => v.optionId) : [];
  const closedByTime = new Date(poll.closesAt).getTime() <= Date.now();
  return {
    id: poll.id,
    question: poll.question || "",
    multiSelect: !!poll.multiSelect,
    closesAt: new Date(poll.closesAt).toISOString(),
    createdAt: new Date(poll.createdAt).toISOString(),
    closed: closedByTime,
    totalVotes,
    options,
    myVotes,
  };
}

// UI で「あと X 時間 Y 分」表記を作る簡易ヘルパ
export function formatPollRemaining(closesAt: string | Date): string {
  const end = typeof closesAt === "string" ? new Date(closesAt) : closesAt;
  const diff = end.getTime() - Date.now();
  if (diff <= 0) return "終了";
  const min = Math.floor(diff / 60_000);
  if (min < 60) return `残り ${Math.max(1, min)}分`;
  const h = Math.floor(min / 60);
  if (h < 24) return `残り ${h}時間`;
  const d = Math.floor(h / 24);
  return `残り ${d}日`;
}
