// トーナメント一覧（C班）。GET /api/tournaments を読む。
// 作成は認証マーク（verified）持ち限定（A班の API 側で制限）。
"use client";
import Link from "next/link";
import useSWR from "swr";
import { Plus } from "lucide-react";
import { TOURNAMENT_STATUS_LABEL, type Tournament } from "@/lib/tournamentTypes";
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

export default function TournamentListPage() {
  const { data, error } = useSWR("/api/tournaments", fetcher);
  // B班: 作成は認証マーク持ち限定のため、作成入口も verified のときだけ出す。
  const { data: me } = useMe();
  const canCreate = me?.isVerified === true;
  const tournaments: Tournament[] = Array.isArray(data)
    ? data
    : Array.isArray((data as any)?.tournaments)
      ? (data as any).tournaments
      : [];

  return (
    <div className="mx-auto w-full max-w-6xl flex-1 min-h-0 overflow-y-auto px-4 py-4 sm:px-6">
      <div className="flex items-center gap-2">
        <h1 className="text-xl font-bold">トーナメント</h1>
        <span className="flex-1" />
        {canCreate && (
          <Link
            href="/tournaments/new"
            className="inline-flex items-center gap-1 rounded-full bg-accent text-white text-sm font-bold px-3 py-1.5"
          >
            <Plus size={15} />
            新規作成
          </Link>
        )}
      </div>
      {error ? (
        <p className="mt-4 text-sm text-muted">読み込みに失敗しました</p>
      ) : !data ? (
        <p className="mt-4 text-sm text-muted">読み込み中…</p>
      ) : tournaments.length === 0 ? (
        <p className="mt-4 text-sm text-muted">トーナメントがありません</p>
      ) : (
        <ul className="mt-4 space-y-2">
          {tournaments.map((t) => (
            <li key={t.id}>
              <Link
                href={`/tournaments/${t.id}`}
                className="block rounded-xl border border-app bg-secondary px-4 py-3 hover:bg-tertiary transition-colors"
              >
                <span className="block text-sm font-semibold">{t.title}</span>
                <span className="mt-0.5 block text-xs text-muted">
                  {TOURNAMENT_STATUS_LABEL[t.status] ?? t.status}
                  {t.creator ? ` / ${t.creator.displayName}` : ""}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
