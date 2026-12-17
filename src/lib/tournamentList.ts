// トーナメント一覧の検索・絞り込み・並び替え (画面に依存しない部分)。

export type TournamentListSort = "active" | "new" | "candidates";

export interface TournamentListRow {
  id: string;
  title: string;
  description?: string | null;
  status: string;
  createdAt: string;
  candidateCount?: number;
  creator?: { displayName: string; username: string } | null;
}

const ACTIVE_ORDER: Record<string, number> = { running: 0, collecting: 1, ready: 2, finished: 3 };

export function selectTournaments<T extends TournamentListRow>(
  list: readonly T[],
  opts: { query: string; status: string; sort: TournamentListSort },
): T[] {
  const q = opts.query.trim().normalize("NFKC").toLowerCase();
  const byNew = (a: T, b: T) => b.createdAt.localeCompare(a.createdAt);
  return list
    .filter((t) => opts.status === "all" || t.status === opts.status)
    .filter((t) => {
      if (!q) return true;
      return [t.title, t.description, t.creator?.displayName, t.creator?.username]
        .some((v) => (v ?? "").normalize("NFKC").toLowerCase().includes(q));
    })
    .sort((a, b) => {
      if (opts.sort === "candidates") return (b.candidateCount ?? 0) - (a.candidateCount ?? 0) || byNew(a, b);
      if (opts.sort === "active") return (ACTIVE_ORDER[a.status] ?? 9) - (ACTIVE_ORDER[b.status] ?? 9) || byNew(a, b);
      return byNew(a, b);
    });
}
