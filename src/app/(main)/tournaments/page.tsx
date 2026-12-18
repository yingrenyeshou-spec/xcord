// トーナメント一覧（C班）。GET /api/tournaments を読む。
// 作成は認証マーク（verified）持ち限定（A班の API 側で制限）。
// 検索・状態タブ・並び替えは読み込んだ一覧 (新しい順に最大100件) に対して行う。
"use client";
import { useState } from "react";
import Link from "next/link";
import useSWR from "swr";
import { Plus, Search, Trophy, Users, X } from "lucide-react";
import ExperiencePageHeader from "@/components/ExperiencePageHeader";
import { TOURNAMENT_STATUS_LABEL, type Tournament, type TournamentStatus } from "@/lib/tournamentTypes";
import { selectTournaments, type TournamentListSort } from "@/lib/tournamentList";
import { useMe } from "@/hooks/useSharedData";

const fetcher = async (url: string) => {
  const r = await fetch(url);
  if (!r.ok) {
    const err: any = new Error(`読み込みに失敗しました (${r.status})`);
    err.status = r.status;
    throw err;
  }
  return r.json();
};

type Row = Tournament & { candidateCount?: number };

const STATUS_TABS: { id: TournamentStatus | "all"; label: string }[] = [
  { id: "all", label: "すべて" },
  { id: "running", label: TOURNAMENT_STATUS_LABEL.running },
  { id: "collecting", label: TOURNAMENT_STATUS_LABEL.collecting },
  { id: "ready", label: TOURNAMENT_STATUS_LABEL.ready },
  { id: "finished", label: TOURNAMENT_STATUS_LABEL.finished },
];

const STATUS_ACTION: Record<TournamentStatus, string> = {
  running: "投票する",
  collecting: "候補を推薦する",
  ready: "候補を見る",
  finished: "結果を見る",
};

export default function TournamentListPage() {
  const { data, error, mutate } = useSWR("/api/tournaments?limit=100", fetcher);
  // B班: 作成は認証マーク持ち限定のため、作成入口も verified のときだけ出す。
  const { data: me } = useMe();
  const canCreate = me?.isVerified === true;
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<TournamentStatus | "all">("all");
  const [sort, setSort] = useState<TournamentListSort>("active");
  const tournaments: Row[] = Array.isArray(data)
    ? data
    : Array.isArray((data as any)?.tournaments)
      ? (data as any).tournaments
      : [];
  const shown = selectTournaments(tournaments, { query, status, sort });

  return (
    <div className="mx-auto w-full max-w-6xl flex-1 min-h-0 overflow-y-auto px-4 py-4 sm:px-6">
      <ExperiencePageHeader
        eyebrow="COMPETE TOGETHER"
        title="トーナメント"
        description="仲間と競い、結果を残す。開催中の大会や参加募集をチェック。"
        icon={<Trophy size={21} />}
      >
        {canCreate && (
          <Link href="/tournaments/new" className="xc-experience-hero__action inline-flex items-center gap-2">
            <Plus size={15} />新規作成
          </Link>
        )}
      </ExperiencePageHeader>

      <div className="mt-3 flex flex-wrap gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2 rounded-full border border-app bg-secondary px-3">
          <Search size={16} className="shrink-0 text-muted" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="タイトル・作成者で検索"
            aria-label="トーナメントを検索"
            className="w-full min-w-0 bg-transparent py-2.5 text-sm outline-none"
          />
          {query && (
            <button type="button" onClick={() => setQuery("")} aria-label="検索をクリア" className="shrink-0 p-1 text-muted">
              <X size={15} />
            </button>
          )}
        </div>
        <select
          value={sort}
          onChange={(e) => setSort(e.target.value as TournamentListSort)}
          aria-label="並び替え"
          className="shrink-0 rounded-full border border-app bg-secondary px-3 py-2.5 text-sm outline-none"
        >
          <option value="active">開催中を先に</option>
          <option value="new">新しい順</option>
          <option value="candidates">候補が多い順</option>
        </select>
      </div>

      <div className="mt-3 flex gap-1.5 overflow-x-auto pb-1">
        {STATUS_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setStatus(tab.id)}
            aria-pressed={status === tab.id}
            className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-bold ${status === tab.id ? "btn-accent" : "border border-app hover:bg-tertiary"}`}
          >
            {tab.label}
            <span className="ml-1 opacity-70">
              {tab.id === "all" ? tournaments.length : tournaments.filter((t) => t.status === tab.id).length}
            </span>
          </button>
        ))}
      </div>

      {error ? (
        <div className="mt-4">
          <p className="text-sm text-muted">読み込みに失敗しました</p>
          <button type="button" onClick={() => void mutate()} className="mt-2 rounded-full border border-app px-4 py-2 text-sm font-bold hover:bg-tertiary">
            もう一度試す
          </button>
        </div>
      ) : !data ? (
        <p className="mt-4 text-sm text-muted">読み込み中…</p>
      ) : shown.length === 0 ? (
        <p className="mt-4 text-sm text-muted">
          {tournaments.length === 0 ? "トーナメントがありません" : "条件に合うトーナメントがありません"}
        </p>
      ) : (
        <ul className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {shown.map((t) => (
            <li key={t.id}>
              <Link
                href={`/tournaments/${t.id}`}
                className="flex h-full flex-col rounded-xl border border-app bg-secondary p-4 hover:bg-tertiary transition-colors"
              >
                <span
                  className={`inline-flex w-fit items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-black tracking-wide shadow-sm ${
                    t.status === "running"
                      ? "bg-rose-600 text-white shadow-rose-600/25"
                      : t.status === "collecting"
                        ? "border border-emerald-500/25 bg-emerald-500/10 text-emerald-600"
                        : t.status === "ready"
                          ? "border border-indigo-500/25 bg-indigo-500/10 text-indigo-500"
                          : "border border-app bg-tertiary text-muted"
                  }`}
                >
                  {t.status === "running" && (
                    <span className="relative flex h-2 w-2" aria-hidden="true">
                      <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-white opacity-75" />
                      <span className="relative inline-flex h-2 w-2 rounded-full bg-white" />
                    </span>
                  )}
                  {TOURNAMENT_STATUS_LABEL[t.status] ?? t.status}
                </span>
                <span className="mt-1 block text-base font-bold break-words">{t.title}</span>
                {t.description && <span className="mt-1 block text-xs text-muted line-clamp-2">{t.description}</span>}
                <span className="mt-auto flex flex-wrap items-center gap-x-3 pt-3 text-xs text-muted">
                  <span className="inline-flex items-center gap-1">
                    <Users size={13} />
                    候補 {t.candidateCount ?? 0}
                  </span>
                  {t.creator && <span className="truncate">{t.creator.displayName}</span>}
                  <span className="ml-auto font-bold text-[var(--accent)]">{STATUS_ACTION[t.status] ?? "見る"} →</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
