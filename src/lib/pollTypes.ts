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
  // P0-9: API は全投票行ではなく「選択肢ごとの件数（_count）＋自分の投票」
  // だけを返すようになった。旧形式（votes 全件）もフォールバックで読める。
  const options = (poll.options || []).map((o: any) => ({
    id: o.id,
    label: o.label,
    position: o.position ?? 0,
    count:
      typeof o._count?.votes === "number"
        ? o._count.votes
        : (poll.votes || []).filter((v: any) => v.optionId === o.id).length,
  }));
  options.sort((a: any, b: any) => a.position - b.position);
  const totalVotes =
    poll.options?.some((o: any) => typeof o._count?.votes === "number")
      ? options.reduce((sum: number, o: any) => sum + o.count, 0)
      : (poll.votes || []).length;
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

// 最大剰余法で各選択肢のパーセント (整数) を求め、合計がちょうど 100 になるようにする。
// 各選択肢を独立に Math.round すると合計が 99% / 101% になる
// (2026-11-28 0341 #19)。小数部の大きい順に余りを 1 ずつ配る。
export function largestRemainderPercentages(counts: number[], total: number): number[] {
  if (counts.length === 0) return [];
  const sum = counts.reduce((a, b) => a + b, 0);
  if (total <= 0 || sum <= 0) return counts.map(() => 0);
  const raw = counts.map((c) => (c / total) * 100);
  const floors = raw.map((r) => Math.floor(r));
  let remainder = 100 - floors.reduce((a, b) => a + b, 0);
  const order = raw
    .map((r, i) => ({ i, frac: r - Math.floor(r) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const { i } of order) {
    if (remainder <= 0) break;
    floors[i] += 1;
    remainder -= 1;
  }
  return floors;
}
