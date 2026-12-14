// ブラケット表示 (2026-12-07 B班)。
// シングルエリミネーションのトーナメント表。固定サイズは廃止 (2026-12-07 D班)。
// 対戦一覧から総ラウンド数を導く。対戦カードの候補をクリックするだけで投票できる (アンケート式)。
// 横スクロールでスマホでも見られるレイアウト。
// 演出 (2026-12-14): 登場アニメ・勝ち上がりコネクタ・得票率バー・接戦グロー等。
// スタイルは globals.css 末尾の tn- クラス群 (transform/opacity 中心)。
"use client";
import type { CSSProperties } from "react";
import { Check, Crown, Flame } from "lucide-react";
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
        {groups.map((g, gi) => {
          const isFinal = g.label === "決勝";
          const isSemi = g.label === "準決勝";
          const hasOpen = votingOpen && g.matches.some((m) => isVoteOpen(m, now));
          return (
            <section
              key={`${g.kind}-${g.round}`}
              className="tn-col flex-1 min-w-[232px] sm:min-w-[220px]"
              style={{ "--tn-delay": `${gi * 90}ms` } as CSSProperties}
            >
              <h3
                className={`tn-round-head text-center text-sm font-bold py-2 sticky top-0 bg-primary z-[1] ${
                  isFinal ? "tn-round-final" : isSemi ? "tn-round-semi" : "text-secondary"
                }`}
              >
                <span className="inline-flex items-center gap-1.5">
                  {isFinal && <Crown size={15} className="tn-round-crown" aria-hidden />}
                  {g.label}
                  {hasOpen && <span className="tn-live-dot" aria-label="開催中" />}
                </span>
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
                      hasNext={g.kind === "main" && !isFinal}
                      onVote={onVote}
                    />
                  ))
                )}
              </div>
            </section>
          );
        })}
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
  hasNext,
  onVote,
}: {
  match: TournamentMatch;
  candidatesById: Map<string, TournamentCandidate>;
  showLiveCounts: boolean;
  firstToVotes: number | null;
  now: number;
  voting: boolean;
  votingOpen: boolean;
  hasNext: boolean;
  onVote: (match: TournamentMatch, candidateId: string) => void;
}) {
  const open = isVoteOpen(match, now) && votingOpen;
  const decided = match.status === "decided" || match.status === "closed";
  const remain = remainingMs(match.deadlineAt, now);
  const remainText = match.status === "open" ? formatRemaining(remain) : "";
  const urgent = remain !== null && remain > 0 && remain <= 60_000;
  const bye = isByeMatch(match);
  const a = match.candidateAId ? candidatesById.get(match.candidateAId) : undefined;
  const b = match.candidateBId ? candidatesById.get(match.candidateBId) : undefined;
  const totalVotes = match.votesA + match.votesB;
  // 接戦: 投票受付中・票差1以内・合計2票以上。票数由来なので非表示設定では出さない。
  const close =
    showLiveCounts &&
    open &&
    !!match.candidateAId &&
    !!match.candidateBId &&
    totalVotes >= 2 &&
    Math.abs(match.votesA - match.votesB) <= 1;
  const showConnector = hasNext && decided && !!match.winnerId && !bye;

  return (
    <div className={`tn-card relative ${showConnector ? "tn-card-advance" : ""}`}>
      <div
        className={`tn-card-inner rounded-xl border bg-secondary overflow-hidden ${
          decided ? "border-app tn-card-decided" : open ? "border-app" : "border-app opacity-80"
        } ${close ? "tn-card-close" : ""}`}
      >
        <CandidateRow
          match={match}
          candidateId={match.candidateAId}
          candidate={a}
          votes={match.votesA}
          totalVotes={totalVotes}
          leading={match.votesA > match.votesB}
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
          totalVotes={totalVotes}
          leading={match.votesB > match.votesA}
          showLiveCounts={showLiveCounts}
          open={open}
          voting={voting}
          isBye={bye}
          onVote={onVote}
        />
        <div className="flex items-center justify-between gap-2 px-3 py-1.5 text-xs text-secondary border-t border-app">
          <span className="inline-flex items-center gap-1.5 min-w-0">
            <span className="truncate">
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
            {close && (
              <span className="tn-close-badge">
                <Flame size={11} aria-hidden />
                接戦
              </span>
            )}
          </span>
          {remainText && (
            <span className={urgent ? "tn-urgent" : remain !== null && remain <= 60_000 ? "text-red-400 font-bold" : ""}>
              {remainText}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

function CandidateRow({
  match,
  candidateId,
  candidate,
  votes,
  totalVotes,
  leading,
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
  totalVotes: number;
  leading: boolean;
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
  const pct = totalVotes > 0 ? (votes / totalVotes) * 100 : 0;

  return (
    <button
      type="button"
      disabled={!clickable || voting}
      onClick={() => candidateId && onVote(match, candidateId)}
      aria-pressed={isMine}
      className={`tn-row relative w-full flex items-center gap-2 px-3 py-2.5 text-left transition-colors ${
        clickable ? "tn-row-clickable hover:bg-tertiary cursor-pointer" : "cursor-default"
      } ${isMine ? "bg-tertiary/60 tn-row-mine" : ""} ${isWinner ? "tn-row-winner" : ""} ${
        isLoser ? "tn-row-loser" : ""
      }`}
    >
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          {isWinner && <Crown size={14} className="tn-winner-crown shrink-0" aria-label="勝者" />}
          <span className={`truncate text-[15px] ${isWinner ? "font-bold" : ""}`}>{name}</span>
          {isMine && (
            <span className="tn-check-pop shrink-0 inline-flex items-center gap-0.5 rounded-full bg-accent text-white text-[11px] font-bold px-1.5 py-0.5">
              <Check size={11} />
              投票済み
            </span>
          )}
        </span>
        {sub && <span className="block truncate text-xs text-secondary">{sub}</span>}
      </span>
      {showLiveCounts && candidateId && (
        <span
          key={votes}
          className={`tn-vote-num shrink-0 text-sm font-bold tabular-nums ${isWinner ? "" : "text-secondary"}`}
        >
          {voteCountText(votes, true)}
        </span>
      )}
      {showLiveCounts && candidateId && (
        <span className="tn-vote-bar" aria-hidden>
          <span
            className={`tn-vote-bar-fill ${isWinner || leading ? "tn-vote-bar-lead" : ""}`}
            style={{ width: `${pct}%` }}
          />
        </span>
      )}
    </button>
  );
}
