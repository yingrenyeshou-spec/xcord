// ブラケット表示 (2026-12-07 B班)。
// シングルエリミネーションのトーナメント表。固定サイズは廃止 (2026-12-07 D班)。
// 対戦一覧から総ラウンド数を導く。対戦カードの候補をクリックするだけで投票できる (アンケート式)。
// 横スクロールでスマホでも見られるレイアウト。
"use client";
import { Check, Crown } from "lucide-react";
import type { TournamentCandidate, TournamentMatch, TournamentSettings } from "@/lib/tournamentTypes";
import {
  formatRemaining,
  groupMatchesByRound,
  isVoteOpen,
  isWinnerSlot,
  remainingMs,
  voteCountText,
} from "@/lib/tournamentTypes";

// 不戦勝マッチ (2026-12-07 D班の表現): 1回戦の決着済みマッチで片方の候補が null。
export function isByeMatch(match: TournamentMatch): boolean {
  return (
    match.kind === "main" &&
    match.round === 1 &&
    match.status === "decided" &&
    (match.candidateAId === null || match.candidateBId === null)
  );
}

export default function BracketView({
  matches,
  candidatesById,
  settings,
  now,
  votingMatchId,
  votingOpen = true,
  onVote,
}: {
  matches: TournamentMatch[];
  candidatesById: Map<string, TournamentCandidate>;
  settings: TournamentSettings | null | undefined;
  now: number;
  votingMatchId: string | null;
  votingOpen?: boolean;
  onVote: (match: TournamentMatch, candidateId: string) => void;
}) {
  const showLiveCounts = settings?.showLiveCounts !== false;
  const groups = groupMatchesByRound(matches);
  if (matches.length === 0) return null;

  return (
    <div className="overflow-x-auto -mx-4 px-4 sm:mx-0 sm:px-0">
      <div className="flex gap-3 sm:gap-4 min-w-max sm:min-w-0">
        {groups.map((g) => (
          <section key={`${g.kind}-${g.round}`} className="flex-1 min-w-[232px] sm:min-w-[220px]">
            <h3 className="text-center text-sm font-bold text-secondary py-2 sticky top-0 bg-primary z-[1]">
              {g.label}
            </h3>
            <div className="flex flex-col justify-around gap-3 py-1" style={{ minHeight: "100%" }}>
              {g.matches.length === 0 ? (
                <div className="rounded-xl border border-app bg-secondary px-3 py-4 text-center text-sm text-secondary">
                  未定
                </div>
              ) : (
                g.matches.map((m) => (
                  <MatchCard
                    key={m.id}
                    match={m}
                    candidatesById={candidatesById}
                    showLiveCounts={showLiveCounts}
                    firstToVotes={m.firstToVotes}
                    now={now}
                    voting={votingMatchId === m.id}
                    votingOpen={votingOpen}
                    onVote={onVote}
                  />
                ))
              )}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

function MatchCard({
  match,
  candidatesById,
  showLiveCounts,
  firstToVotes,
  now,
  voting,
  votingOpen,
  onVote,
}: {
  match: TournamentMatch;
  candidatesById: Map<string, TournamentCandidate>;
  showLiveCounts: boolean;
  firstToVotes: number | null;
  now: number;
  voting: boolean;
  votingOpen: boolean;
  onVote: (match: TournamentMatch, candidateId: string) => void;
}) {
  const open = isVoteOpen(match, now) && votingOpen;
  const decided = match.status === "decided" || match.status === "closed";
  const remain = remainingMs(match.deadlineAt, now);
  const remainText = match.status === "open" ? formatRemaining(remain) : "";
  const bye = isByeMatch(match);
  const a = match.candidateAId ? candidatesById.get(match.candidateAId) : undefined;
  const b = match.candidateBId ? candidatesById.get(match.candidateBId) : undefined;

  return (
    <div
      className={`rounded-xl border bg-secondary overflow-hidden ${
        decided ? "border-app" : open ? "border-app" : "border-app opacity-80"
      }`}
    >
      <CandidateRow
        match={match}
        candidateId={match.candidateAId}
        candidate={a}
        votes={match.votesA}
        showLiveCounts={showLiveCounts}
        open={open}
        voting={voting}
        isBye={bye}
        onVote={onVote}
      />
      <div className="h-px bg-app" />
      <CandidateRow
        match={match}
        candidateId={match.candidateBId}
        candidate={b}
        votes={match.votesB}
        showLiveCounts={showLiveCounts}
        open={open}
        voting={voting}
        isBye={bye}
        onVote={onVote}
      />
      <div className="flex items-center justify-between px-3 py-1.5 text-xs text-secondary border-t border-app">
        <span>
          {bye
            ? "不戦勝で勝ち上がり"
            : match.status === "decided"
              ? "決定"
              : match.status === "closed"
                ? "終了"
                : match.status === "open"
                  ? votingOpen
                    ? "投票受付中"
                    : "投票開始前"
                  : "開始前"}
          {firstToVotes ? `・先に${firstToVotes}票` : ""}
        </span>
        {remainText && <span className={remain !== null && remain <= 60_000 ? "text-red-400 font-bold" : ""}>{remainText}</span>}
      </div>
    </div>
  );
}

function CandidateRow({
  match,
  candidateId,
  candidate,
  votes,
  showLiveCounts,
  open,
  voting,
  isBye,
  onVote,
}: {
  match: TournamentMatch;
  candidateId: string | null;
  candidate: TournamentCandidate | undefined;
  votes: number;
  showLiveCounts: boolean;
  open: boolean;
  voting: boolean;
  isBye: boolean;
  onVote: (match: TournamentMatch, candidateId: string) => void;
}) {
  const isMine = !!candidateId && match.myVoteCandidateId === candidateId;
  const isWinner = isWinnerSlot(match, candidateId);
  const decided = match.status === "decided" || match.status === "closed";
  const isLoser = decided && !!match.winnerId && candidateId !== match.winnerId;
  const name = candidate?.name ?? (candidateId ? "候補" : isBye ? "—" : "未定");
  const sub = candidate ? [candidate.grade, candidate.className].filter(Boolean).join(" ") : "";
  const clickable = open && !!candidateId;

  return (
    <button
      type="button"
      disabled={!clickable || voting}
      onClick={() => candidateId && onVote(match, candidateId)}
      aria-pressed={isMine}
      className={`w-full flex items-center gap-2 px-3 py-2.5 text-left transition-colors ${
        clickable ? "hover:bg-tertiary cursor-pointer" : "cursor-default"
      } ${isMine ? "bg-tertiary/60" : ""} ${isLoser ? "opacity-45" : ""}`}
    >
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          {isWinner && <Crown size={14} className="shrink-0 text-yellow-400" aria-label="勝者" />}
          <span className={`truncate text-[15px] ${isWinner ? "font-bold" : ""}`}>{name}</span>
          {isMine && (
            <span className="shrink-0 inline-flex items-center gap-0.5 rounded-full bg-accent text-white text-[11px] font-bold px-1.5 py-0.5">
              <Check size={11} />
              投票済み
            </span>
          )}
        </span>
        {sub && <span className="block truncate text-xs text-secondary">{sub}</span>}
      </span>
      {showLiveCounts && candidateId && (
        <span className={`shrink-0 text-sm font-bold tabular-nums ${isWinner ? "" : "text-secondary"}`}>
          {voteCountText(votes, true)}
        </span>
      )}
    </button>
  );
}
