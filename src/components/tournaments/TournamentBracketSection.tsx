// ブラケットセクション (2026-12-07 B班)。
// C班の TournamentDetail のブラケットスロットに配置する。
// 対戦表・投票・開始・勝敗確定・優勝者表示を担う。
// 対戦データは TournamentDetail と同じ SWR キー (/api/tournaments/[id])
// から読む (キャッシュ共有)。Socket は tournament:{id} ルームを購読し、
// tournament:vote / tournament:update で即座に反映する。
"use client";
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import useSWR from "swr";
import { ArrowDown, ArrowUp, Crown, Play } from "lucide-react";
import BracketView from "@/components/tournaments/BracketView";
import TournamentVoteRules from "@/components/tournaments/TournamentVoteRules";
import { getSocket } from "@/lib/socket";
import {
  advanceMatch,
  startTournament,
  unvoteMatch,
  voteMatch,
} from "@/lib/tournamentApi";
import type {
  Tournament,
  TournamentCandidate,
  TournamentMatch,
  TournamentSettings,
} from "@/lib/tournamentTypes";
import {
  applyVoteOptimistic,
  approvedCandidates,
  championOf,
  isVotingOpen,
  resolveVoteAction,
} from "@/lib/tournamentTypes";


// 優勝バナーの紙吹雪 (CSSのみ・表示時1回)。位置等は決定的に散らす。
const CONFETTI = Array.from({ length: 24 }, (_, i) => ({
  left: (i * 37 + 3) % 100,
  size: 6 + (i % 3) * 2,
  drift: ((i * 29) % 61) - 30,
  rot: 240 + ((i * 47) % 360),
  delay: (i * 137) % 900,
  duration: 2200 + ((i * 53) % 900),
}));

function toast(text: string) {
  window.dispatchEvent(new CustomEvent("app:toast", { detail: { text, kind: "discord" } }));
}

const fetcher = async (url: string) => {
  const r = await fetch(url);
  if (!r.ok) {
    const err: any = new Error(`読み込みに失敗しました (${r.status})`);
    err.status = r.status;
    throw err;
  }
  return r.json();
};

function normalizeDetail(data: any): {
  settings: TournamentSettings | null;
  matches: TournamentMatch[];
  championId: string | null;
  voteStartAt: string | null;
} {
  const t = data?.tournament ?? data ?? {};
  const settings = (data?.settings ?? t?.settings ?? null) as TournamentSettings | null;
  const matches = (Array.isArray(data?.matches) ? data.matches : (Array.isArray(t?.matches) ? t.matches : [])) as TournamentMatch[];
  const championId = (data?.championId ?? t?.championId ?? championOf(matches)) as string | null;
  const voteStartAt = (data?.voteStartAt ?? t?.voteStartAt ?? settings?.voteStartAt ?? null) as string | null;
  return { settings, matches, championId, voteStartAt };
}

// 投票開始時刻の短い表示 (例: 12/7 21:00)。
function formatVoteStart(voteStartAt: string): string {
  const d = new Date(voteStartAt);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export default function TournamentBracketSection({
  tournamentId,
  tournament,
  candidates,
  isCreator,
}: {
  tournamentId: string;
  tournament: Tournament;
  candidates: TournamentCandidate[];
  isCreator: boolean;
}) {
  const { data, mutate } = useSWR(tournamentId ? `/api/tournaments/${tournamentId}` : null, fetcher);
  const { settings, matches, championId, voteStartAt } = useMemo(() => normalizeDetail(data), [data]);
  const candidatesById = useMemo(() => new Map(candidates.map((c) => [c.id, c])), [candidates]);
  const [now, setNow] = useState(() => Date.now());
  // 投票開始時刻 (F班契約: settings.voteStartAt / 詳細 voteStartAt。未指定=すぐ投票可)。
  // now (1秒刻み) で判定するので、開始時刻を過ぎれば再取得なしで投票可になる。
  const votingOpen = isVotingOpen(voteStartAt, now);
  const voteStartInMin = voteStartAt && !votingOpen ? Math.ceil((Date.parse(voteStartAt) - now) / 60_000) : null;
  const [votingMatchId, setVotingMatchId] = useState<string | null>(null);
  const [advancingId, setAdvancingId] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [manualOrder, setManualOrder] = useState<string[]>(() =>
    approvedCandidates(candidates).map((c) => c.id),
  );

  // 締切カウントダウン (1秒刻み)
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);

  // Socket: tournament:{id} ルームを購読する。
  // サーバー側の join:tournament ハンドラは A班/C班が server.js に追加する
  // 想定 (B班は server.js に触れない)。ハンドラが無い間は下の
  // フォールバック (30秒おきの再取得) で票が反映される。
  useEffect(() => {
    if (!tournamentId) return;
    const s = getSocket();
    const join = () => {
      try {
        s.emit("join:tournament", tournamentId);
      } catch {
        /* 送信失敗はフォールバックに任せる */
      }
    };
    const onVote = (payload: any) => {
      const incoming = payload?.match ?? payload;
      if (incoming && typeof incoming === "object" && typeof incoming.id === "string") {
        mutate((prev: any) => {
          if (!prev) return prev;
          const apply = (arr: any[]) =>
            Array.isArray(arr) ? arr.map((m: any) => (m.id === incoming.id ? { ...m, ...incoming } : m)) : arr;
          if (Array.isArray(prev?.matches)) return { ...prev, matches: apply(prev.matches) };
          if (prev?.tournament && Array.isArray(prev.tournament.matches)) {
            return { ...prev, tournament: { ...prev.tournament, matches: apply(prev.tournament.matches) } };
          }
          return prev;
        }, false);
      } else {
        void mutate();
      }
    };
    const onUpdate = () => {
      void mutate();
    };
    join();
    s.on("connect", join);
    s.on("tournament:vote", onVote);
    s.on("tournament:update", onUpdate);
    // ソケット未接続時のフォールバック: 30秒おきに再取得する。
    const fallback = window.setInterval(() => {
      if (!s.connected) void mutate();
    }, 30_000);
    return () => {
      window.clearInterval(fallback);
      s.off("connect", join);
      s.off("tournament:vote", onVote);
      s.off("tournament:update", onUpdate);
    };
  }, [tournamentId, mutate]);

  const allowVoteChange = settings?.allowVoteChange !== false;

  async function handleVote(match: TournamentMatch, candidateId: string) {
    if (votingMatchId) return;
    if (!votingOpen) {
      toast("投票はまだ始まっていません");
      return;
    }
    const decision = resolveVoteAction({ match, candidateId, allowVoteChange, now });
    if (decision.action === "blocked") {
      toast(decision.reason || "投票できません");
      return;
    }
    const prevData = data;
    // 楽観更新
    mutate(
      (prev: any) => {
        if (!prev) return prev;
        const nextMatches = applyVoteOptimistic(matches, match.id, decision.action === "unvote" ? "unvote" : "vote", candidateId);
        if (Array.isArray(prev?.matches)) return { ...prev, matches: nextMatches };
        if (prev?.tournament) return { ...prev, tournament: { ...prev.tournament, matches: nextMatches } };
        return { ...prev, matches: nextMatches };
      },
      false,
    );
    setVotingMatchId(match.id);
    try {
      const res =
        decision.action === "unvote"
          ? await unvoteMatch(tournamentId, match.id)
          : await voteMatch(tournamentId, match.id, candidateId);
      if (res?.matches) {
        mutate(
          (prev: any) => {
            if (!prev) return prev;
            if (Array.isArray(prev?.matches)) return { ...prev, matches: res.matches };
            if (prev?.tournament) return { ...prev, tournament: { ...prev.tournament, matches: res.matches } };
            return { ...prev, matches: res.matches };
          },
          false,
        );
      } else if (res?.match) {
        mutate(
          (prev: any) => {
            if (!prev) return prev;
            const apply = (arr: any[]) =>
              Array.isArray(arr) ? arr.map((m: any) => (m.id === res.match!.id ? { ...m, ...res.match } : m)) : arr;
            if (Array.isArray(prev?.matches)) return { ...prev, matches: apply(prev.matches) };
            if (prev?.tournament) return { ...prev, tournament: { ...prev.tournament, matches: apply(prev.tournament.matches) } };
            return prev;
          },
          false,
        );
      } else {
        await mutate();
      }
    } catch (err: any) {
      // 失敗時は楽観更新を戻す
      mutate(prevData, false);
      toast(err?.message || "投票できませんでした");
    } finally {
      setVotingMatchId(null);
    }
  }

  async function handleStart() {
    if (starting) return;
    setStarting(true);
    try {
      const seedOrder = settings?.seedMode === "manual" ? manualOrder : undefined;
      await startTournament(tournamentId, seedOrder);
      toast("トーナメントを開始しました");
      await mutate();
    } catch (err: any) {
      toast(err?.message || "開始できませんでした");
    } finally {
      setStarting(false);
    }
  }

  async function handleAdvance(match: TournamentMatch) {
    if (advancingId) return;
    setAdvancingId(match.id);
    try {
      const next = await advanceMatch(tournamentId, match.id);
      if (next) {
        mutate(
          (prev: any) => {
            if (!prev) return prev;
            if (Array.isArray(prev?.matches)) return { ...prev, matches: next };
            if (prev?.tournament) return { ...prev, tournament: { ...prev.tournament, matches: next } };
            return { ...prev, matches: next };
          },
          false,
        );
      } else {
        await mutate();
      }
      toast("勝敗を確定しました");
    } catch (err: any) {
      toast(err?.message || "確定できませんでした");
    } finally {
      setAdvancingId(null);
    }
  }

  const champion = championId ? candidatesById.get(championId) : undefined;
  const openMatches = matches.filter((m) => m.status === "open" && m.candidateAId && m.candidateBId);
  const approved = approvedCandidates(candidates);
  const orderedManual = useMemo(() => {
    const byId = new Map(approved.map((c) => [c.id, c]));
    const out: TournamentCandidate[] = [];
    for (const id of manualOrder) {
      const c = byId.get(id);
      if (c) {
        out.push(c);
        byId.delete(id);
      }
    }
    for (const c of approved) if (byId.has(c.id)) out.push(c);
    return out;
  }, [approved, manualOrder]);

  function moveManual(id: string, dir: -1 | 1) {
    const base = orderedManual.map((c) => c.id);
    const i = base.indexOf(id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= base.length) return;
    [base[i], base[j]] = [base[j], base[i]];
    setManualOrder(base);
  }

  return (
    <section className="mt-6">
      {voteStartAt && !votingOpen && voteStartInMin !== null && (
        <p className="mb-3 text-sm text-secondary">
          投票開始 {formatVoteStart(voteStartAt)}・あと{voteStartInMin}分
        </p>
      )}
      {/* 投票ルールの説明 (2026-12-08)。設定が読めたら表示する。 */}
      {settings && <TournamentVoteRules settings={settings} voteStartAt={voteStartAt} />}
      {champion && (
        <div className="tn-champion mb-5 rounded-3xl border border-app bg-secondary px-4 py-8 text-center">
          {CONFETTI.map((p, i) => (
            <span
              key={i}
              aria-hidden
              className={`tn-confetti tn-confetti-c${i % 5}`}
              style={
                {
                  left: `${p.left}%`,
                  width: p.size,
                  height: p.size * 0.55,
                  "--tn-drift": `${p.drift}px`,
                  "--tn-rot": `${p.rot}deg`,
                  animationDelay: `${p.delay}ms`,
                  animationDuration: `${p.duration}ms`,
                } as CSSProperties
              }
            />
          ))}
          <Crown size={52} className="tn-champion-crown mx-auto" aria-hidden />
          <p className="tn-champion-label mt-1 text-xs font-black">優勝</p>
          <p className="tn-champion-name mt-0.5 text-3xl sm:text-5xl font-black break-words">{champion.name}</p>
          {[champion.grade, champion.className].filter(Boolean).join(" ") && (
            <p className="mt-1 text-sm text-secondary">
              {[champion.grade, champion.className].filter(Boolean).join(" ")}
            </p>
          )}
        </div>
      )}

      {matches.length > 0 && (
        <>
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-xl font-black tracking-wide">トーナメント表</h2>
            {openMatches.length > 0 && (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-red-500/15 px-2.5 py-1 text-xs font-black text-red-400">
                <span className="tn-live-dot" aria-hidden />
                投票受付中 {openMatches.length}試合
              </span>
            )}
            <span className="text-xs font-bold text-secondary">
              決定 {matches.filter((m) => m.status === "decided" || m.status === "closed").length}
              /{matches.length}試合
            </span>
          </div>
          <div className="mt-3">
            <BracketView
              matches={matches}
              candidatesById={candidatesById}
              settings={settings}
              now={now}
              votingMatchId={votingMatchId}
              votingOpen={votingOpen}
              onVote={handleVote}
            />
          </div>
          {isCreator && tournament.status === "running" && openMatches.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-2">
              {openMatches.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  disabled={advancingId === m.id}
                  onClick={() => handleAdvance(m)}
                  className="rounded-full border border-app px-3 py-1.5 text-xs font-bold hover:bg-tertiary disabled:opacity-50"
                >
                  {advancingId === m.id
                    ? "確定中…"
                    : `${candidatesById.get(m.candidateAId ?? "")?.name ?? "?"} vs ${candidatesById.get(m.candidateBId ?? "")?.name ?? "?"} を確定`}
                </button>
              ))}
            </div>
          )}
        </>
      )}

      {matches.length === 0 && isCreator && tournament.status === "ready" && (
        <div className="rounded-2xl border border-app bg-secondary p-4">
          <h2 className="text-base font-semibold">開始</h2>
          <p className="mt-1 text-sm text-secondary">承認済み候補: {approved.length}人</p>
          {settings?.seedMode === "manual" && (
            <ul className="mt-3 divide-y divide-app">
              {orderedManual.map((c, i) => (
                <li key={c.id} className="flex items-center gap-2 py-2">
                  <span className="flex flex-col shrink-0">
                    <button type="button" aria-label="上へ" disabled={i === 0} onClick={() => moveManual(c.id, -1)} className="p-0.5 text-secondary disabled:opacity-30">
                      <ArrowUp size={14} />
                    </button>
                    <button type="button" aria-label="下へ" disabled={i === orderedManual.length - 1} onClick={() => moveManual(c.id, 1)} className="p-0.5 text-secondary disabled:opacity-30">
                      <ArrowDown size={14} />
                    </button>
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-bold text-[15px]">{c.name}</span>
                    <span className="block truncate text-xs text-secondary">
                      {[c.grade, c.className].filter(Boolean).join(" ")}
                    </span>
                  </span>
                  <span className="text-xs text-secondary">#{i + 1}</span>
                </li>
              ))}
            </ul>
          )}
          <button
            type="button"
            disabled={starting || approved.length < 2}
            onClick={handleStart}
            className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-accent text-white font-bold px-4 py-2 text-sm disabled:opacity-50"
          >
            <Play size={15} />
            {starting ? "開始中…" : "トーナメントを開始する"}
          </button>
        </div>
      )}
    </section>
  );
}
