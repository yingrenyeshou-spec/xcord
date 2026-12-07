// トーナメントのサーバー側共通処理 (2026-12-07 A班)。
// 共有の型・純粋関数 (seedCandidates / feedTarget / roundCount /
// validateCandidateInput / parseTournamentImport / buildTournamentExport)
// は src/lib/tournamentTypes.ts (B班/C班) を使う。ここは DB と勝敗判定だけ。
import { prisma } from "./prisma";
import {
  TOURNAMENT_SIZES,
  buildTournamentExport,
  feedTarget,
  roundCount,
  seedCandidates,
} from "./tournamentTypes";
import type {
  MatchKind,
  MatchStatus,
  SeedMode,
  TournamentCandidate as SharedCandidate,
  TournamentMatch as SharedMatch,
  TournamentSettings,
  TournamentSize,
  WinMode,
} from "./tournamentTypes";

export type TournamentRow = {
  id: string;
  title: string;
  description: string | null;
  status: string;
  size: number;
  settings: unknown;
  creatorId: string;
  createdAt: Date;
  updatedAt: Date;
};

export type CandidateRow = {
  id: string;
  tournamentId: string;
  name: string;
  className: string;
  grade: string;
  note: string | null;
  imageUrl: string | null;
  status: string;
  nominatorId: string | null;
  createdAt: Date;
};

export type MatchRow = {
  id: string;
  tournamentId: string;
  kind: string;
  round: number;
  position: number;
  candidateAId: string | null;
  candidateBId: string | null;
  status: string;
  deadlineAt: Date | null;
  winnerId: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export type VoteRow = { userId: string; candidateId: string; createdAt: Date };

// ---------------------------------------------------------------------------
// settings の正規化。B班の buildCreateTournamentPayload が送るフラットな
// 形と、task 指定の settings 入れ子の両方を受け付ける。
// seeding は seedMode の別名 ("class-spread" は "class" に寄せる)。
// ---------------------------------------------------------------------------
export function normalizeTournamentSettings(body: any, size: number): { settings: TournamentSettings; errors: string[] } {
  const errors: string[] = [];
  const nested = body && typeof body === "object" && body.settings && typeof body.settings === "object" ? body.settings : {};
  const flat = body && typeof body === "object" ? body : {};
  const pick = (key: string) => (nested[key] !== undefined ? nested[key] : flat[key]);

  const totalRounds = Math.log2(size);
  const rawDeadlines = pick("roundDeadlineMinutes");
  const roundDeadlineMinutes: Record<number, number | null> = {};
  for (let r = 1; r <= totalRounds; r++) {
    const v = rawDeadlines && typeof rawDeadlines === "object" ? rawDeadlines[r] ?? rawDeadlines[String(r)] : undefined;
    if (v === null || v === undefined) roundDeadlineMinutes[r] = 1440;
    else if (Number.isInteger(v) && v >= 0) roundDeadlineMinutes[r] = v;
    else errors.push(`${r}回戦の締切は0以上の分数で入力してください`);
  }

  let seedMode = pick("seedMode") ?? pick("seeding") ?? "random";
  if (seedMode === "class-spread") seedMode = "class";
  if (seedMode !== "random" && seedMode !== "manual" && seedMode !== "class") {
    errors.push("シード順は random / manual / class-spread から選んでください");
    seedMode = "random";
  }
  const winMode = pick("winMode") ?? "majority";
  if (winMode !== "majority" && winMode !== "firstTo") {
    errors.push("勝敗の決め方は majority / firstTo から選んでください");
  }
  const firstToRaw = pick("firstToVotes");
  const firstToVotes =
    firstToRaw === null || firstToRaw === undefined ? 10 : firstToRaw;
  if (winMode === "firstTo" && (!Number.isInteger(firstToVotes) || firstToVotes < 1 || firstToVotes > 10000)) {
    errors.push("先に取る票数は1〜10000の整数にしてください");
  }
  const boolField = (key: string, def: boolean) => {
    const v = pick(key);
    return v === undefined || v === null ? def : !!v;
  };
  const settings: TournamentSettings = {
    size: size as TournamentSize,
    seedMode: seedMode as SeedMode,
    roundDeadlineMinutes,
    allowVoteChange: boolField("allowVoteChange", true),
    showLiveCounts: boolField("showLiveCounts", true),
    winMode: (winMode === "firstTo" ? "firstTo" : "majority") as WinMode,
    firstToVotes: Number.isInteger(firstToVotes) ? firstToVotes : 10,
    thirdPlace: boolField("thirdPlace", false),
    losersBracket: boolField("losersBracket", false),
  };
  return { settings, errors };
}

export function parseTournamentSize(body: any): { size: number; errors: string[] } {
  const size = body?.size ?? body?.settings?.size ?? 8;
  if (!TOURNAMENT_SIZES.includes(size)) {
    return { size: 8, errors: ["参加人数は 4 / 8 / 16 / 32 から選んでください"] };
  }
  return { size, errors: [] };
}

export function settingsOf(t: TournamentRow): TournamentSettings {
  const s = (t.settings ?? {}) as Partial<TournamentSettings>;
  const size = (TOURNAMENT_SIZES.includes(t.size as TournamentSize) ? t.size : 8) as TournamentSize;
  const totalRounds = roundCount(size);
  const roundDeadlineMinutes: Record<number, number | null> = {};
  for (let r = 1; r <= totalRounds; r++) {
    const v = (s.roundDeadlineMinutes as any)?.[r] ?? (s.roundDeadlineMinutes as any)?.[String(r)];
    roundDeadlineMinutes[r] = v === null || v === undefined ? 1440 : v;
  }
  return {
    size,
    seedMode: s.seedMode === "manual" || s.seedMode === "class" ? s.seedMode : "random",
    roundDeadlineMinutes,
    allowVoteChange: s.allowVoteChange !== false,
    showLiveCounts: s.showLiveCounts !== false,
    winMode: s.winMode === "firstTo" ? "firstTo" : "majority",
    firstToVotes: Number.isInteger(s.firstToVotes) && (s.firstToVotes as number) >= 1 ? (s.firstToVotes as number) : 10,
    thirdPlace: !!s.thirdPlace,
    losersBracket: !!s.losersBracket,
  };
}

// ---------------------------------------------------------------------------
// 形の整形 (B班の Tournament / TournamentCandidate / TournamentMatch 形)。
// 票数は常に TournamentVote を数えたもの。showLiveCounts=false のとき
// 作成者以外には票数を 0 で返す (自分の投票先だけは返す)。
// ---------------------------------------------------------------------------
const creatorSelect = { id: true, username: true, displayName: true, avatarUrl: true, isVerified: true } as const;

export function shapeCandidate(c: CandidateRow, nominator?: { id: string; username: string; displayName: string } | null): SharedCandidate {
  return {
    id: c.id,
    tournamentId: c.tournamentId,
    name: c.name,
    className: c.className,
    grade: c.grade,
    note: c.note ?? null,
    imageUrl: c.imageUrl ?? null,
    status: (c.status === "approved" || c.status === "rejected" ? c.status : "pending") as SharedCandidate["status"],
    recommendedById: c.nominatorId ?? null,
    recommendedByName: nominator ? nominator.displayName || nominator.username : null,
    createdAt: c.createdAt.toISOString(),
  };
}

export function shapeMatch(
  m: MatchRow,
  votes: VoteRow[],
  opts: { myUserId?: string | null; showLiveCounts?: boolean; isCreator?: boolean; firstToVotes?: number | null } = {},
): SharedMatch {
  const votesA = votes.filter((v) => v.candidateId === m.candidateAId).length;
  const votesB = votes.filter((v) => v.candidateId === m.candidateBId).length;
  const mine = opts.myUserId ? votes.find((v) => v.userId === opts.myUserId) : undefined;
  const hide = opts.showLiveCounts === false && !opts.isCreator;
  return {
    id: m.id,
    kind: (m.kind === "third-place" ? "third-place" : "main") as MatchKind,
    round: m.round,
    position: m.position,
    candidateAId: m.candidateAId,
    candidateBId: m.candidateBId,
    votesA: hide ? 0 : votesA,
    votesB: hide ? 0 : votesB,
    myVoteCandidateId: mine ? mine.candidateId : null,
    winnerId: m.winnerId,
    status: (m.status === "open" || m.status === "closed" || m.status === "decided" ? m.status : "upcoming") as MatchStatus,
    deadlineAt: m.deadlineAt ? m.deadlineAt.toISOString() : null,
    firstToVotes: opts.firstToVotes ?? null,
  };
}

export async function shapeTournamentDetail(
  t: TournamentRow & { creator?: { id: string; username: string; displayName: string; avatarUrl: string | null; isVerified: boolean } | null },
  meId?: string | null,
) {
  const settings = settingsOf(t);
  const [candidates, matches, votes] = await Promise.all([
    prisma.tournamentCandidate.findMany({ where: { tournamentId: t.id }, orderBy: { createdAt: "asc" } }),
    prisma.tournamentMatch.findMany({ where: { tournamentId: t.id }, orderBy: [{ round: "asc" }, { position: "asc" }] }),
    prisma.tournamentVote.findMany({ where: { match: { tournamentId: t.id } }, select: { userId: true, candidateId: true, createdAt: true, matchId: true } }),
  ]);
  const nominators = new Map<string, { id: string; username: string; displayName: string }>();
  const nominatorIds = [...new Set(candidates.map((c) => c.nominatorId).filter((x): x is string => !!x))];
  if (nominatorIds.length > 0) {
    const users = await prisma.user.findMany({ where: { id: { in: nominatorIds } }, select: { id: true, username: true, displayName: true } });
    for (const u of users) nominators.set(u.id, u);
  }
  const votesByMatch = new Map<string, VoteRow[]>();
  for (const v of votes) {
    const arr = votesByMatch.get((v as any).matchId) ?? [];
    arr.push(v);
    votesByMatch.set((v as any).matchId, arr);
  }
  const isCreator = !!meId && meId === t.creatorId;
  const shapedMatches = matches.map((m) =>
    shapeMatch(m, votesByMatch.get(m.id) ?? [], {
      myUserId: meId,
      showLiveCounts: settings.showLiveCounts,
      isCreator,
      firstToVotes: settings.winMode === "firstTo" ? settings.firstToVotes : null,
    }),
  );
  const final = matches.find((m) => m.kind === "main" && m.round === roundCount(settings.size));
  return {
    id: t.id,
    title: t.title,
    description: t.description ?? null,
    status: t.status,
    creatorId: t.creatorId,
    creator: t.creator
      ? { id: t.creator.id, username: t.creator.username, displayName: t.creator.displayName, avatarUrl: t.creator.avatarUrl, isVerified: t.creator.isVerified }
      : null,
    createdAt: t.createdAt.toISOString(),
    updatedAt: t.updatedAt.toISOString(),
    settings,
    candidates: candidates.map((c) => shapeCandidate(c, c.nominatorId ? nominators.get(c.nominatorId) ?? null : null)),
    matches: shapedMatches,
    championId: final?.winnerId ?? null,
    isOwner: isCreator,
    canCreate: undefined as boolean | undefined,
  };
}

// ---------------------------------------------------------------------------
// Socket 配信 (server.js と同一プロセスの global._io 経由。realtimeNotify
// と同じ流儀。io が無い環境では何もしない)。
// ---------------------------------------------------------------------------
export function emitTournament(tournamentId: string, event: "tournament:vote" | "tournament:update", payload: Record<string, unknown>) {
  try {
    const io = (global as any)._io;
    if (!io) return;
    io.to(`tournament:${tournamentId}`).emit(event, { tournamentId, ...payload });
  } catch {
    // 配信の失敗は API の処理を失敗させない
  }
}

// ---------------------------------------------------------------------------
// 勝敗の決定 (サーバー側で票数を数える。クライアント申告は使わない)。
// 同点のときは「その票数に先に到達した方」が勝つ (N票目の投票時刻で比べる)。
// 両方0票の同点だけはシード上位 (candidateA) が勝つ。
// ---------------------------------------------------------------------------
export function decideWinnerId(match: MatchRow, votes: VoteRow[]): string | null {
  if (!match.candidateAId || !match.candidateBId) return null;
  const aVotes = votes.filter((v) => v.candidateId === match.candidateAId).sort((x, y) => x.createdAt.getTime() - y.createdAt.getTime());
  const bVotes = votes.filter((v) => v.candidateId === match.candidateBId).sort((x, y) => x.createdAt.getTime() - y.createdAt.getTime());
  if (aVotes.length > bVotes.length) return match.candidateAId;
  if (bVotes.length > aVotes.length) return match.candidateBId;
  if (aVotes.length === 0) return match.candidateAId;
  const aNth = aVotes[aVotes.length - 1].createdAt.getTime();
  const bNth = bVotes[bVotes.length - 1].createdAt.getTime();
  return aNth <= bNth ? match.candidateAId : match.candidateBId;
}

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

async function openNextRoundSlot(tx: Tx, tournament: TournamentRow, match: MatchRow, winnerId: string, now: Date) {
  const settings = settingsOf(tournament);
  const target = feedTarget(settings.size, match.round, match.position, "main");
  if (!target) return;
  const next = await tx.tournamentMatch.findFirst({
    where: { tournamentId: tournament.id, kind: "main", round: target.round, position: target.position },
  });
  if (!next) return;
  const data: Record<string, unknown> = target.slot === "A" ? { candidateAId: winnerId } : { candidateBId: winnerId };
  const otherFilled = target.slot === "A" ? next.candidateBId : next.candidateAId;
  if (otherFilled) {
    data.status = "open";
    const mins = settings.roundDeadlineMinutes[target.round];
    data.deadlineAt = mins === null || mins === undefined ? null : new Date(now.getTime() + mins * 60_000);
  }
  await tx.tournamentMatch.update({ where: { id: next.id }, data: data as any });
}

/**
 * 1対戦を確定させる (決着 + 勝者の次ラウンド送り + 3位決定戦の生成 +
 * 優勝時のトーナメント終了)。tx 内で呼ぶこと。戻り値は確定した対戦。
 * 決勝が決まり、3位決定戦が無い (または決着済み) ならトーナメントを finished にする。
 */
export async function decideMatchInTx(tx: Tx, tournament: TournamentRow, match: MatchRow, now: Date): Promise<MatchRow> {
  const settings = settingsOf(tournament);
  const votes = await tx.tournamentVote.findMany({ where: { matchId: match.id }, orderBy: { createdAt: "asc" } });
  const winnerId = decideWinnerId(match, votes);
  const updated = await tx.tournamentMatch.update({
    where: { id: match.id },
    data: { status: "decided", winnerId },
  });
  if (winnerId && match.kind === "main") {
    await openNextRoundSlot(tx, tournament, match, winnerId, now);
  }
  const totalRounds = roundCount(settings.size);
  if (match.kind === "main" && match.round === totalRounds - 1 && settings.thirdPlace && winnerId) {
    // 準決勝が両方決まったら、敗者同士の3位決定戦を作る。
    const semis = await tx.tournamentMatch.findMany({
      where: { tournamentId: tournament.id, kind: "main", round: totalRounds - 1 },
      orderBy: { position: "asc" },
    });
    if (semis.length === 2 && semis.every((s) => s.status === "decided" && s.winnerId)) {
      const losers = semis.map((s) => (s.candidateAId === s.winnerId ? s.candidateBId : s.candidateAId));
      if (losers[0] && losers[1]) {
        const existing = await tx.tournamentMatch.findFirst({
          where: { tournamentId: tournament.id, kind: "third-place" },
        });
        if (!existing) {
          const mins = settings.roundDeadlineMinutes[totalRounds];
          await tx.tournamentMatch.create({
            data: {
              tournamentId: tournament.id,
              kind: "third-place",
              round: 0,
              position: 1,
              candidateAId: losers[0],
              candidateBId: losers[1],
              status: "open",
              deadlineAt: mins === null || mins === undefined ? null : new Date(now.getTime() + mins * 60_000),
            },
          });
        }
      }
    }
  }
  // 終了判定: 決勝が決まっていて、3位決定戦が無いか決着済みなら finished。
  const final = await tx.tournamentMatch.findFirst({
    where: { tournamentId: tournament.id, kind: "main", round: totalRounds },
  });
  if (final?.status === "decided") {
    const third = await tx.tournamentMatch.findFirst({ where: { tournamentId: tournament.id, kind: "third-place" } });
    if (!third || third.status === "decided") {
      await tx.tournament.update({ where: { id: tournament.id }, data: { status: "finished" } });
    }
  }
  return updated as MatchRow;
}

/** 締切を過ぎた open の対戦をすべて確定させる。戻り値は確定した対戦 id。 */
export async function settleDueMatches(tournamentId?: string): Promise<string[]> {
  const now = new Date();
  const due = await prisma.tournamentMatch.findMany({
    where: {
      status: "open",
      deadlineAt: { lte: now },
      ...(tournamentId ? { tournamentId } : {}),
    },
    orderBy: { deadlineAt: "asc" },
    take: 100,
  });
  const settled: string[] = [];
  for (const m of due) {
    try {
      const tournament = await prisma.tournament.findUnique({ where: { id: m.tournamentId } });
      if (!tournament) continue;
      await prisma.$transaction(async (tx) => {
        const fresh = await tx.tournamentMatch.findUnique({ where: { id: m.id } });
        if (!fresh || fresh.status !== "open") return;
        await decideMatchInTx(tx, tournament as TournamentRow, fresh as MatchRow, now);
      });
      settled.push(m.id);
      emitTournament(m.tournamentId, "tournament:update", { matchId: m.id, reason: "deadline" });
    } catch {
      // 1件の失敗で他を止めない
    }
  }
  return settled;
}

/** firstTo 到達チェック。投票後に呼び、到達していれば即確定させる。 */
export async function maybeDecideByFirstTo(tournament: TournamentRow, matchId: string): Promise<MatchRow | null> {
  const settings = settingsOf(tournament);
  if (settings.winMode !== "firstTo") return null;
  const match = await prisma.tournamentMatch.findUnique({ where: { id: matchId } });
  if (!match || match.status !== "open" || !match.candidateAId || !match.candidateBId) return null;
  const counts = await prisma.tournamentVote.groupBy({
    by: ["candidateId"],
    where: { matchId },
    _count: { _all: true },
  });
  const reached = counts.some((c) => c._count._all >= settings.firstToVotes);
  if (!reached) return null;
  const now = new Date();
  const decided = await prisma.$transaction(async (tx) => {
    const fresh = await tx.tournamentMatch.findUnique({ where: { id: matchId } });
    if (!fresh || fresh.status !== "open") return null;
    return decideMatchInTx(tx, tournament, fresh as MatchRow, now);
  });
  if (decided) emitTournament(tournament.id, "tournament:update", { matchId, reason: "firstTo" });
  return decided as MatchRow | null;
}

/** ブラケット生成 (start 用)。承認済み候補をシード順に並べて初戦を作り、後のラウンド分も先に作る。 */
export async function createBracketInTx(
  tx: Tx,
  tournament: TournamentRow,
  approved: CandidateRow[],
  manualOrder: string[] | undefined,
  now: Date,
) {
  const settings = settingsOf(tournament);
  const seeded = seedCandidates(
    approved.map((c) => ({
      id: c.id,
      tournamentId: c.tournamentId,
      name: c.name,
      className: c.className,
      grade: c.grade,
      note: c.note ?? null,
      imageUrl: c.imageUrl ?? null,
      status: "approved" as const,
      recommendedById: c.nominatorId ?? null,
      recommendedByName: null,
      createdAt: c.createdAt.toISOString(),
    })),
    settings.seedMode,
    manualOrder,
  );
  const totalRounds = roundCount(settings.size);
  const firstMins = settings.roundDeadlineMinutes[1];
  const firstDeadline = firstMins === null || firstMins === undefined ? null : new Date(now.getTime() + firstMins * 60_000);
  for (let r = 1; r <= totalRounds; r++) {
    const count = settings.size / 2 ** r;
    for (let pos = 1; pos <= count; pos++) {
      const isFirst = r === 1;
      const a = isFirst ? seeded[(pos - 1) * 2] : undefined;
      const b = isFirst ? seeded[(pos - 1) * 2 + 1] : undefined;
      await tx.tournamentMatch.create({
        data: {
          tournamentId: tournament.id,
          kind: "main",
          round: r,
          position: pos,
          candidateAId: a?.id ?? null,
          candidateBId: b?.id ?? null,
          status: isFirst ? "open" : "upcoming",
          deadlineAt: isFirst ? firstDeadline : null,
        },
      });
    }
  }
  await tx.tournament.update({ where: { id: tournament.id }, data: { status: "running" } });
  return seeded;
}

export function buildExport(tournament: TournamentRow, candidates: CandidateRow[], matches: { match: MatchRow; votes: VoteRow[] }[], settings: TournamentSettings) {
  const exp = buildTournamentExport(
    { title: tournament.title, description: tournament.description ?? null, status: tournament.status as any },
    candidates.map((c) => ({
      id: c.id,
      tournamentId: c.tournamentId,
      name: c.name,
      className: c.className,
      grade: c.grade,
      note: c.note ?? null,
      imageUrl: c.imageUrl ?? null,
      status: (c.status === "approved" || c.status === "rejected" ? c.status : "pending") as SharedCandidate["status"],
      recommendedById: c.nominatorId ?? null,
      recommendedByName: null,
      createdAt: c.createdAt.toISOString(),
    })),
    {
      matches: matches.map(({ match, votes }) => ({
        kind: match.kind,
        round: match.round,
        position: match.position,
        candidateAId: match.candidateAId,
        candidateBId: match.candidateBId,
        status: match.status,
        winnerId: match.winnerId,
        deadlineAt: match.deadlineAt ? match.deadlineAt.toISOString() : null,
        votesA: votes.filter((v) => v.candidateId === match.candidateAId).length,
        votesB: votes.filter((v) => v.candidateId === match.candidateBId).length,
      })),
    },
  );
  // C班の型には無いが、復元時に設定 (size / 締切 / 勝敗方式) を引き継ぐため
  // tournament.settings に入れておく。parseTournamentImport は未知の項目を無視する。
  return { ...exp, tournament: { ...exp.tournament, settings } };
}

export { creatorSelect };
