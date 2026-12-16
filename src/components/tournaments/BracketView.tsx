// ブラケット表示 (2026-12-07 B班 / 2026-12-15 作り直し)。
// 本物のトーナメント表として描く:
// - 画面幅をフルに使う盤面パネル。列は minmax(260px,1fr) で広い画面では
//   伸び、狭い画面・ラウンドが多いときは横スクロール (次の列が少し見える)。
// - 試合カードは「勝ち上がり先の真横」に来るよう絶対配置で中心を合わせる
//   (justify-around の近似配置は廃止)。1回戦の試合数が盤面の高さを決める。
// - カード同士はエルボー線でつなぐ: 右へ出て、ペアの真ん中で縦に合流し、
//   次ラウンドのカードへ入る。決着して勝ち上がった線は金色に光る
//   (不戦勝も含む)。投票受付中の試合からの線はアクセント色。
// - 決勝の右に「優勝」列を置き、優勝者が決まれば大きく表示する。
// - 名前は2行まで折り返して省略しない。得票は塗りバー+票数+%で見せる。
// スタイルは globals.css の tn- クラス群。
"use client";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Check, Crown, Flame } from "lucide-react";
import type { TournamentCandidate, TournamentMatch, TournamentSettings } from "@/lib/tournamentTypes";
import {
  championOf,
  formatRemaining,
  formatScheduleDateTime,
  groupMatchesByRound,
  isVoteOpen,
  isWinnerSlot,
  remainingMs,
  voteCountText,
} from "@/lib/tournamentTypes";
import { isAllowedPostImageUrl } from "@/lib/imagekitUrl";

// 不戦勝マッチ: 1回戦の決着済みマッチで片方の候補が null。
export function isByeMatch(match: TournamentMatch): boolean {
  return (
    match.kind === "main" &&
    match.round === 1 &&
    match.status === "decided" &&
    (match.candidateAId === null || match.candidateBId === null)
  );
}

const HEADER_H = 48; // ラウンド見出しの高さ

type Column =
  | { type: "round"; key: string; label: string; kind: "main" | "third-place"; round: number; matches: TournamentMatch[] }
  | { type: "champion"; key: string; label: string };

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
  const scrollRef = useRef<HTMLDivElement>(null);
  const colRefs = useRef<(HTMLElement | null)[]>([]);
  const [activeCol, setActiveCol] = useState(0);
  // 表示方法: list=ラウンドごとの一覧 / board=トーナメント表全体。
  // 未選択ならスマホ幅は一覧、それ以外は表。
  const [view, setView] = useState<"list" | "board">("board");
  const [listCol, setListCol] = useState<number | null>(null);
  useEffect(() => {
    let saved: string | null = null;
    try { saved = localStorage.getItem("tn-view"); } catch {}
    if (saved === "list" || saved === "board") setView(saved);
    else if (window.innerWidth < 768) setView("list");
  }, []);
  const chooseView = (v: "list" | "board") => {
    setView(v);
    setActiveCol(0);
    try { localStorage.setItem("tn-view", v); } catch {}
  };

  const showLiveCounts = settings?.showLiveCounts !== false;
  const groups = groupMatchesByRound(matches);
  const mainGroups = groups.filter((g) => g.kind === "main");
  const thirdGroup = groups.find((g) => g.kind === "third-place");
  if (matches.length === 0 || mainGroups.length === 0) return null;

  const totalRounds = mainGroups.length;
  const championId = championOf(matches);
  const champion = championId ? candidatesById.get(championId) : undefined;

  // 盤面の縦スロット数 = 1回戦の試合数 (各ラウンドから逆算した最大値)。
  const slots = Math.max(
    1,
    ...mainGroups.map((g) => Math.max(1, g.matches.length) * 2 ** (g.round - 1)),
  );
  const slotH = slots >= 16 ? 156 : slots >= 8 ? 172 : 188;
  const boardH = HEADER_H + slots * slotH + 4;

  const columns: Column[] = [
    ...mainGroups.map(
      (g): Column => ({
        type: "round",
        key: `main-${g.round}`,
        label: g.label,
        kind: "main",
        round: g.round,
        matches: g.matches,
      }),
    ),
    { type: "champion", key: "champion", label: "優勝" },
    ...(thirdGroup
      ? [
          {
            type: "round" as const,
            key: "third-place",
            label: thirdGroup.label,
            kind: "third-place" as const,
            round: 0,
            matches: thirdGroup.matches,
          },
        ]
      : []),
  ];

  // 試合カード中心の Y (盤面座標)。勝ち上がり先と真横で揃う。
  const centerY = (round: number, position: number) =>
    HEADER_H + (position - 0.5) * 2 ** (round - 1) * slotH;
  const middleY = HEADER_H + (slots * slotH) / 2;

  // 一覧の初期表示: 投票受付中 → 未決着 → 優勝 の順に選ぶ。
  const openIdx = columns.findIndex((c) => c.type === "round" && votingOpen && c.matches.some((m) => isVoteOpen(m, now)));
  const pendingIdx = columns.findIndex((c) => c.type === "round" && c.matches.some((m) => m.status !== "decided"));
  const fallbackIdx = openIdx >= 0 ? openIdx : pendingIdx >= 0 ? pendingIdx : columns.findIndex((c) => c.type === "champion");
  const shownCol = listCol !== null && listCol < columns.length ? listCol : fallbackIdx;
  const selectedCol = view === "list" ? shownCol : activeCol;

  const scrollToCol = (i: number) => {
    if (view === "list") {
      setListCol(i);
      return;
    }
    const scroller = scrollRef.current;
    const col = colRefs.current[i];
    if (!scroller || !col) return;
    scroller.scrollTo({ left: Math.max(0, col.offsetLeft - 20), behavior: "smooth" });
    setActiveCol(i);
  };
  const onScroll = () => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    let best = 0;
    let bestDist = Infinity;
    colRefs.current.forEach((col, i) => {
      if (!col) return;
      const d = Math.abs(col.offsetLeft - 20 - scroller.scrollLeft);
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    });
    setActiveCol(best);
  };

  return (
    <div>
      {/* ラウンド移動チップ (モバイルで横スクロールの現在地が分かる) */}
      <div className="tn-view-toggle" role="group" aria-label="表示方法">
        <button type="button" aria-pressed={view === "list"} onClick={() => chooseView("list")}>ラウンド別</button>
        <button type="button" aria-pressed={view === "board"} onClick={() => chooseView("board")}>トーナメント表</button>
      </div>
      <div className="tn-chips" role="tablist" aria-label="ラウンド">
        {columns.map((c, i) => {
          const hasOpen =
            c.type === "round" && votingOpen && c.matches.some((m) => isVoteOpen(m, now));
          return (
            <button
              key={c.key}
              type="button"
              role="tab"
              aria-selected={selectedCol === i}
              onClick={() => scrollToCol(i)}
              className={`tn-chip ${selectedCol === i ? "tn-chip-active" : ""} ${
                c.type === "champion" ? "tn-chip-champion" : ""
              }`}
            >
              {c.type === "champion" && <Crown size={13} aria-hidden />}
              {c.label}
              {hasOpen && <span className="tn-live-dot" aria-label="投票受付中" />}
            </button>
          );
        })}
      </div>

      <div
        ref={scrollRef}
        onScroll={onScroll}
        className={`tn-scroll ${view === "list" ? "tn-list" : ""} -mx-4 px-4 sm:-mx-6 sm:px-6 xl:-mx-10 xl:px-10`}
      >
        <div
          className="tn-panel"
          style={{ "--tn-cols": columns.length } as CSSProperties}
        >
          <div className="tn-board" style={{ height: view === "list" ? undefined : boardH }}>
            {columns.map((c, gi) => {
              const isFinal = c.type === "round" && c.kind === "main" && c.round === totalRounds;
              const isSemi = c.type === "round" && c.label === "準決勝";
              const hasOpen =
                c.type === "round" && votingOpen && c.matches.some((m) => isVoteOpen(m, now));
              return (
                <section
                  hidden={view === "list" && gi !== shownCol}
                  key={c.key}
                  ref={(el) => {
                    colRefs.current[gi] = el;
                  }}
                  className="tn-col"
                  style={{ "--tn-delay": `${gi * 80}ms` } as CSSProperties}
                  aria-label={c.label}
                >
                  <h3
                    className={`tn-round-head ${
                      c.type === "champion"
                        ? "tn-round-champion"
                        : isFinal
                          ? "tn-round-final"
                          : isSemi
                            ? "tn-round-semi"
                            : ""
                    }`}
                  >
                    {(isFinal || c.type === "champion") && (
                      <Crown size={15} className="tn-round-crown" aria-hidden />
                    )}
                    {c.label}
                    {c.type === "round" && c.matches.length > 1 && (
                      <span className="tn-round-count">{c.matches.length}試合</span>
                    )}
                    {hasOpen && <span className="tn-live-dot" aria-label="投票受付中" />}
                  </h3>

                  {c.type === "champion" ? (
                    <ChampionCard champion={champion} centerY={middleY} />
                  ) : c.matches.length === 0 ? (
                    <div className="tn-empty" style={{ top: middleY }}>
                      未定
                    </div>
                  ) : (
                    c.matches.map((m) => (
                      <MatchCard
                        key={m.id}
                        match={m}
                        centerY={
                          c.kind === "third-place"
                            ? middleY + (m.position - (c.matches.length + 1) / 2) * slotH
                            : centerY(m.round, m.position)
                        }
                        halfPair={(2 ** Math.max(0, m.round - 1) * slotH) / 2}
                        isFinal={isFinal}
                        candidatesById={candidatesById}
                        showLiveCounts={showLiveCounts}
                        now={now}
                        voting={votingMatchId === m.id}
                        votingOpen={votingOpen}
                        onVote={onVote}
                      />
                    ))
                  )}
                </section>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

function ChampionCard({
  champion,
  centerY,
}: {
  champion: TournamentCandidate | undefined;
  centerY: number;
}) {
  const sub = champion ? [champion.grade, champion.className].filter(Boolean).join(" ") : "";
  return (
    <div className="tn-slot" style={{ top: centerY }}>
      <span className={`tn-link tn-link-in ${champion ? "tn-link-gold" : ""}`} aria-hidden />
      <div className={`tn-champion-card ${champion ? "tn-champion-card-won" : ""}`}>
        <Crown size={42} className="tn-champion-card-crown" aria-hidden />
        <p className="tn-champion-card-label">優勝</p>
        {champion ? (
          <>
            <p className="tn-champion-card-name" title={champion.name}>
              {champion.name}
            </p>
            {sub && <p className="text-sm text-secondary">{sub}</p>}
          </>
        ) : (
          <p className="text-lg font-bold text-secondary">未定</p>
        )}
      </div>
    </div>
  );
}

function MatchCard({
  match,
  centerY,
  halfPair,
  isFinal,
  candidatesById,
  showLiveCounts,
  now,
  voting,
  votingOpen,
  onVote,
}: {
  match: TournamentMatch;
  centerY: number;
  halfPair: number;
  isFinal: boolean;
  candidatesById: Map<string, TournamentCandidate>;
  showLiveCounts: boolean;
  now: number;
  voting: boolean;
  votingOpen: boolean;
  onVote: (match: TournamentMatch, candidateId: string) => void;
}) {
  const open = isVoteOpen(match, now) && votingOpen;
  const decided = match.status === "decided" || match.status === "closed";
  const remain = remainingMs(match.deadlineAt, now);
  const opensInFuture = !!match.opensAt && Date.parse(match.opensAt) > now;
  const remainText = match.status === "open" && !opensInFuture ? formatRemaining(remain) : "";
  const urgent = remain !== null && remain > 0 && remain <= 60_000;
  const bye = isByeMatch(match);
  const a = match.candidateAId ? candidatesById.get(match.candidateAId) : undefined;
  const b = match.candidateBId ? candidatesById.get(match.candidateBId) : undefined;
  const totalVotes = match.votesA + match.votesB;
  const close =
    showLiveCounts &&
    open &&
    !!match.candidateAId &&
    !!match.candidateBId &&
    totalVotes >= 2 &&
    Math.abs(match.votesA - match.votesB) <= 1;

  const isMain = match.kind === "main";
  const advanced = decided && !!match.winnerId; // 不戦勝も勝ち上がり
  const linkClass = advanced ? "tn-link-gold" : open ? "tn-link-live" : "";
  const statusText = bye
    ? "不戦勝"
    : match.status === "decided"
      ? "決定"
      : match.status === "closed"
        ? "終了"
        : match.status === "open"
          ? opensInFuture
            ? `${formatScheduleDateTime(match.opensAt)}開始`
            : votingOpen
              ? "投票受付中"
              : "投票開始前"
          : "開始前";
  const matchLabel =
    match.kind === "third-place" ? "3位決定戦" : isFinal ? "決勝" : `第${match.position}試合`;

  return (
    <div className="tn-slot" style={{ top: centerY }}>
      {isMain && match.round > 1 && (
        <span
          className={`tn-link tn-link-in ${match.candidateAId || match.candidateBId ? "tn-link-gold" : ""}`}
          aria-hidden
        />
      )}
      {isMain && (
        <>
          <span className={`tn-link tn-link-out ${linkClass}`} aria-hidden />
          {!isFinal && (
            <span
              className={`tn-link-v ${linkClass} ${match.position % 2 === 1 ? "tn-link-v-down" : "tn-link-v-up"}`}
              style={{ height: halfPair }}
              aria-hidden
            />
          )}
        </>
      )}

      <div
        className={`tn-card-inner ${decided ? "tn-card-decided" : ""} ${open ? "tn-card-open" : ""} ${
          close ? "tn-card-close" : ""
        } ${!decided && !open ? "tn-card-idle" : ""}`}
      >
        <div className="tn-card-head">
          <span className="tn-match-label">{matchLabel}</span>
          <span className={`tn-status ${open ? "tn-status-open" : decided ? "tn-status-decided" : ""}`}>
            {open && <span className="tn-live-dot" aria-hidden />}
            {statusText}
            {match.firstToVotes ? `・先に${match.firstToVotes}票` : ""}
          </span>
          {close && (
            <span className="tn-close-badge">
              <Flame size={11} aria-hidden />
              接戦
            </span>
          )}
          <span className="ml-auto inline-flex items-center gap-2">
            {showLiveCounts && totalVotes > 0 && <span className="tn-total-votes">計{totalVotes}票</span>}
            {remainText && <span className={urgent ? "tn-urgent" : "tn-remain"}>{remainText}</span>}
          </span>
        </div>

        <div className="tn-rows">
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
          <span className="tn-vs" aria-hidden>
            VS
          </span>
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
  const pct = totalVotes > 0 ? Math.round((votes / totalVotes) * 100) : 0;

  return (
    <button
      type="button"
      disabled={!clickable || voting}
      onClick={() => candidateId && onVote(match, candidateId)}
      aria-pressed={isMine}
      title={candidate ? name : undefined}
      className={`tn-row ${clickable ? "tn-row-clickable" : ""} ${isMine ? "tn-row-mine" : ""} ${
        isWinner ? "tn-row-winner" : ""
      } ${isLoser ? "tn-row-loser" : ""} ${!candidateId ? "tn-row-empty" : ""}`}
    >
      {showLiveCounts && candidateId && totalVotes > 0 && (
        <span
          className={`tn-row-fill ${isWinner || leading ? "tn-row-fill-lead" : ""}`}
          style={{ width: `${pct}%` }}
          aria-hidden
        />
      )}
      {candidate?.imageUrl && isAllowedPostImageUrl(candidate.imageUrl) ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={candidate.imageUrl} alt="" className="tn-avatar" />
      ) : (
        <span className={`tn-avatar tn-avatar-initial ${isWinner ? "tn-avatar-winner" : ""}`} aria-hidden>
          {candidate ? candidate.name.slice(0, 1) : "?"}
        </span>
      )}
      <span className="tn-row-main">
        <span className="tn-row-name-line">
          {isWinner && <Crown size={15} className="tn-winner-crown" aria-label="勝者" />}
          <span className={`tn-row-name ${isWinner ? "font-black" : "font-bold"}`}>{name}</span>
          {isMine && (
            <span className="tn-check-pop">
              <Check size={11} aria-hidden />
              投票済
            </span>
          )}
        </span>
        {sub && <span className="tn-row-sub">{sub}</span>}
      </span>
      {showLiveCounts && candidateId && (
        <span className="tn-vote-box">
          <span key={votes} className={`tn-vote-num ${leading || isWinner ? "tn-vote-num-lead" : ""}`}>
            {voteCountText(votes, true)}
          </span>
          {totalVotes > 0 && <span className="tn-vote-pct">{pct}%</span>}
        </span>
      )}
    </button>
  );
}
