// トーナメント詳細画面（C班担当分）。
// A班の API（GET /api/tournaments/[id]、GET /api/tournaments/[id]/candidates）
// を SWR で読む。B班のブラケット表示は下のスロットに配置する。
"use client";
import { useSession } from "next-auth/react";
import { useParams, useRouter } from "next/navigation";
import useSWR from "swr";
import { ArrowLeft, Trophy } from "lucide-react";
import TournamentShareButton from "@/components/tournaments/TournamentShareButton";
import TournamentBracketSection from "@/components/tournaments/TournamentBracketSection";
import TournamentExportImport from "@/components/tournaments/TournamentExportImport";
import CandidateForm from "@/components/tournaments/CandidateForm";
import CandidateList from "@/components/tournaments/CandidateList";
import TournamentSettingsEditor from "@/components/tournaments/TournamentSettingsEditor";
import {
  TOURNAMENT_STATUS_LABEL,
  approvedCandidates,
  isTournamentCreator,
  type Tournament,
  type TournamentCandidate,
  type TournamentSettings,
} from "@/lib/tournamentTypes";

const fetcher = async (url: string) => {
  const r = await fetch(url);
  if (!r.ok) {
    const err: any = new Error(`読み込みに失敗しました (${r.status})`);
    err.status = r.status;
    throw err;
  }
  return r.json();
};

export default function TournamentDetail() {
  const params = useParams();
  const router = useRouter();
  const id = params?.id as string;
  const { data: session, status: sessionStatus } = useSession();
  const myId = (session?.user as any)?.id as string | undefined;
  // ゲスト (未ログイン確定) のときだけ推薦フォームの画像欄を隠す。
  // 読込中 (loading) は表示したままにし、ログイン中の見た目を変えない。
  const isGuest = sessionStatus === "unauthenticated";

  const { data: tournamentData, error: tError, mutate: mutateTournament } = useSWR<Tournament | { tournament: Tournament }>(
    id ? `/api/tournaments/${id}` : null,
    fetcher,
  );
  const { data: candidatesData, mutate: mutateCandidates } = useSWR(
    id ? `/api/tournaments/${id}/candidates` : null,
    fetcher,
  );

  const tournament: Tournament | undefined = (tournamentData as any)?.tournament ?? (tournamentData as Tournament | undefined);
  // settings / votingOpen は詳細応答のトップレベル（tournament 内にある形も吸収する）
  const settings: TournamentSettings | null =
    (tournamentData as any)?.settings ?? (tournament as any)?.settings ?? null;
  const votingOpen: boolean | undefined =
    (tournamentData as any)?.votingOpen ?? (tournament as any)?.votingOpen;
  const candidates: TournamentCandidate[] = Array.isArray(candidatesData)
    ? candidatesData
    : Array.isArray((candidatesData as any)?.candidates)
      ? (candidatesData as any).candidates
      : [];

  if (tError) {
    return (
      <div className="mx-auto w-full max-w-[1920px] px-4 py-6 sm:px-6 xl:px-10">
        <p className="text-sm text-muted">読み込みに失敗しました</p>
      </div>
    );
  }
  if (!tournament) {
    return (
      <div className="mx-auto w-full max-w-[1920px] px-4 py-6 sm:px-6 xl:px-10">
        <p className="text-sm text-muted">読み込み中…</p>
      </div>
    );
  }

  const isCreator = isTournamentCreator(tournament, myId);
  const approvedCount = approvedCandidates(candidates).length;

  return (
    <div className="mx-auto w-full max-w-[1920px] px-4 py-4 sm:px-6 xl:px-10">
      <button
        type="button"
        onClick={() => {
          // 履歴長だけでは外部サイトへ戻る可能性があるため、
          // 同一オリジンから来た場合だけ履歴を戻し、それ以外は一覧へ戻す。
          const cameFromApp =
            typeof window !== "undefined" &&
            window.history.length > 1 &&
            !!document.referrer &&
            new URL(document.referrer).origin === window.location.origin;
          if (cameFromApp) router.back();
          else router.push("/tournaments");
        }}
        className="inline-flex items-center gap-1 text-sm text-muted hover:text-primary"
      >
        <ArrowLeft size={16} />
        戻る
      </button>

      <div className="mt-3">
        <div className="flex flex-wrap items-center gap-2">
          <Trophy size={20} className="shrink-0 text-[var(--accent)]" />
          <h1 className="text-xl font-bold">{tournament.title}</h1>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-xs font-semibold text-[var(--accent)]">
            {tournament.status === "running" && (
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-red-500" aria-hidden />
            )}
            {TOURNAMENT_STATUS_LABEL[tournament.status] ?? tournament.status}
          </span>
        </div>
        {tournament.status === "collecting" && (
          <p className="mt-1 text-sm text-muted">承認済み {approvedCount}人・募集中</p>
        )}
        {tournament.description && <p className="mt-2 whitespace-pre-wrap text-sm">{tournament.description}</p>}
        {tournament.creator && (
          <p className="mt-2 text-xs text-muted">
            作成: {tournament.creator.displayName}（@{tournament.creator.username}）
          </p>
        )}
      </div>

      <div className="mt-4 flex flex-wrap gap-3">
        <TournamentShareButton tournamentId={tournament.id} title={tournament.title} />
        <TournamentExportImport
          tournamentId={tournament.id}
          tournamentTitle={tournament.title}
          isCreator={isCreator}
          onImported={(newId) => router.push(`/tournaments/${newId}`)}
        />
        {isCreator && settings && (
          <TournamentSettingsEditor
            tournamentId={tournament.id}
            status={tournament.status}
            settings={settings}
            title={tournament.title}
            description={tournament.description}
            votingOpen={votingOpen}
            onSaved={() => {
              mutateTournament();
              mutateCandidates();
            }}
          />
        )}
      </div>

      {/* B班: ブラケット表示（投票・進行） */}
      <TournamentBracketSection
        tournamentId={tournament.id}
        tournament={tournament}
        candidates={candidates}
        isCreator={isCreator}
      />

      <section className="mt-6">
        <h2 className="text-base font-semibold">候補</h2>
        <div className="mt-3">
          <CandidateList
            tournamentId={tournament.id}
            candidates={candidates}
            isCreator={isCreator}
            tournamentStatus={tournament.status}
            onChanged={() => mutateCandidates()}
          />
        </div>
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          <CandidateForm tournamentId={tournament.id} mode="recommend" hideImage={isGuest} onSubmitted={() => mutateCandidates()} />
          {isCreator && (
            <CandidateForm tournamentId={tournament.id} mode="direct" onSubmitted={() => mutateCandidates()} />
          )}
        </div>
      </section>
    </div>
  );
}
