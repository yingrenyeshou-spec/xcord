// トーナメントのサーバー側共通処理 (2026-12-07 A班)。
// 共有の型・純粋関数 (seedCandidates / feedTargetForTotalRounds / roundCount /
// validateCandidateInput / parseTournamentImport / buildTournamentExport)
// は src/lib/tournamentTypes.ts (B班/C班) を使う。ここは DB と勝敗判定だけ。
import { prisma } from "./prisma";
import {
  MAX_TOURNAMENT_ROUNDS,
  MIN_TOURNAMENT_PARTICIPANTS,
  bracketSeedOrder,
  buildTournamentExport,
  computeRoundWindow,
  feedTargetForTotalRounds,
  formatScheduleDateTime,
  isJstWeekendOrHoliday,
  isVotingOpen,
  normalizeRoundSchedule,
  normalizeScheduleNotice,
  parseVoteStartAt,
  roundCount,
  roundLabelForTotalRounds,
  roundScheduleKey,
  seedCandidates,
  skipHolidaysForward,
} from "./tournamentTypes";
import type {
  MatchKind,
  MatchStatus,
  SeedMode,
  TournamentCandidate as SharedCandidate,
  TournamentMatch as SharedMatch,
  TournamentSettings,
  WinMode,
} from "./tournamentTypes";

export type TournamentRow = {
  id: string;
  title: string;
  description: string | null;
  status: string;
  // 2026-12-07 D班: size カラム廃止。参加人数は承認済み候補数で決まる。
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
// 2026-12-07 D班: 固定サイズは廃止。body / settings 内の size が来ても
// 無視する (旧クライアント・旧エクスポートとの互換のためエラーにしない)。
// roundDeadlineMinutes は人数に依存しない最大 MAX_TOURNAMENT_ROUNDS
// ラウンド分まで受け付け、開始時に実際の総ラウンド数に合わせて読む。
// 足りない分は null (=締切なし) 扱い。
// ---------------------------------------------------------------------------
export function normalizeTournamentSettings(
  body: any,
  opts?: { allowPastVoteStartAt?: boolean },
): { settings: TournamentSettings; errors: string[] } {
  const errors: string[] = [];
  const nested = body && typeof body === "object" && body.settings && typeof body.settings === "object" ? body.settings : {};
  const flat = body && typeof body === "object" ? body : {};
  const pick = (key: string) => (nested[key] !== undefined ? nested[key] : flat[key]);

  const rawDeadlines = pick("roundDeadlineMinutes");
  const roundDeadlineMinutes: Record<number, number | null> = {};
  // 2026-12-07 連続スイープ 1741 #5: 締切分数に上限 525600分 (365日) を付ける。
  // 上限なしだと 1e12 分で new Date() が Invalid Date になり、開始時に
  // tournamentMatch.create が例外を投げて POST /start が 500 になる。
  const MAX_DEADLINE_MINUTES = 60 * 24 * 365;
  for (let r = 1; r <= MAX_TOURNAMENT_ROUNDS; r++) {
    const v = rawDeadlines && typeof rawDeadlines === "object" ? rawDeadlines[r] ?? rawDeadlines[String(r)] : undefined;
    if (v === null || v === undefined) roundDeadlineMinutes[r] = 1440;
    else if (Number.isInteger(v) && v >= 0 && v <= MAX_DEADLINE_MINUTES) roundDeadlineMinutes[r] = v;
    else errors.push(`${r}回戦の締切は0〜${MAX_DEADLINE_MINUTES}分の範囲で入力してください`);
  }

  let seedMode = pick("seedMode") ?? pick("seeding") ?? "approval";
  if (seedMode === "class-spread") seedMode = "class";
  if (seedMode !== "random" && seedMode !== "manual" && seedMode !== "class" && seedMode !== "approval") {
    errors.push("シード順は approval / random / manual / class-spread から選んでください");
    seedMode = "approval";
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
  // 2026-12-07 F班: 投票開始時刻。未指定/null＝すぐ投票可。過去時刻は
  // 作成・PATCH では 400 (errors に入れる)。import 時だけ
  // allowPastVoteStartAt=true で受け入れる (復元のため)。
  const parsedVoteStart = parseVoteStartAt(pick("voteStartAt"), {
    allowPastVoteStartAt: opts?.allowPastVoteStartAt,
  });
  if (!parsedVoteStart.ok && parsedVoteStart.error) errors.push(parsedVoteStart.error);
  const settings: TournamentSettings = {
    seedMode: seedMode as SeedMode,
    roundDeadlineMinutes,
    allowVoteChange: boolField("allowVoteChange", true),
    showLiveCounts: boolField("showLiveCounts", true),
    winMode: (winMode === "firstTo" ? "firstTo" : "majority") as WinMode,
    firstToVotes: Number.isInteger(firstToVotes) ? firstToVotes : 10,
    thirdPlace: boolField("thirdPlace", false),
    losersBracket: boolField("losersBracket", false),
    voteStartAt: parsedVoteStart.ok ? parsedVoteStart.value : null,
    // 2026-12-15 日程スキップ: 休日自動スキップは新規作成の既定ON。
    // PATCH は既存 settings を下敷きに送るため、既存大会の OFF は保たれる。
    skipHolidays: boolField("skipHolidays", true),
    roundSchedule: normalizeRoundSchedule(pick("roundSchedule")),
    scheduleNotice: normalizeScheduleNotice(pick("scheduleNotice")),
  };
  return { settings, errors };
}

export function settingsOf(t: TournamentRow): TournamentSettings {
  const s = (t.settings ?? {}) as Partial<TournamentSettings>;
  const roundDeadlineMinutes: Record<number, number | null> = {};
  for (let r = 1; r <= MAX_TOURNAMENT_ROUNDS; r++) {
    const v = (s.roundDeadlineMinutes as any)?.[r] ?? (s.roundDeadlineMinutes as any)?.[String(r)];
    roundDeadlineMinutes[r] = v === null || v === undefined ? 1440 : v;
  }
  const seedModeRaw = (s as any).seedMode;
  // 2026-12-07 F班: 投票開始時刻。無効な文字列・未指定は null (すぐ投票可)。
  // 既存トーナメント (voteStartAt なし) は null になり従来通り。
  const voteStartRaw = (s as any).voteStartAt;
  let voteStartAt: string | null = null;
  if (typeof voteStartRaw === "string" && voteStartRaw.trim() !== "") {
    const t = Date.parse(voteStartRaw);
    if (!Number.isNaN(t)) voteStartAt = new Date(t).toISOString();
  }
  return {
    seedMode:
      seedModeRaw === "manual" || seedModeRaw === "class" || seedModeRaw === "random" || seedModeRaw === "approval"
        ? seedModeRaw
        : "approval",
    roundDeadlineMinutes,
    allowVoteChange: s.allowVoteChange !== false,
    showLiveCounts: s.showLiveCounts !== false,
    winMode: s.winMode === "firstTo" ? "firstTo" : "majority",
    firstToVotes: Number.isInteger(s.firstToVotes) && (s.firstToVotes as number) >= 1 ? (s.firstToVotes as number) : 10,
    thirdPlace: !!s.thirdPlace,
    losersBracket: !!s.losersBracket,
    voteStartAt,
    // 既存大会 (未設定) は従来通り OFF。勝手に日程を変えない。
    skipHolidays: (s as any).skipHolidays === true,
    roundSchedule: normalizeRoundSchedule((s as any).roundSchedule),
    scheduleNotice: normalizeScheduleNotice((s as any).scheduleNotice),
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
  opts: { myUserId?: string | null; showLiveCounts?: boolean; isCreator?: boolean; firstToVotes?: number | null; opensAt?: string | null } = {},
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
    opensAt: opts.opensAt ?? null,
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
      opensAt: settings.roundSchedule[roundScheduleKey(m.kind === "third-place" ? "third-place" : "main", m.round)]?.opensAt ?? null,
    }),
  );
  const final = matches
    .filter((m) => m.kind === "main")
    .sort((a, b) => b.round - a.round)[0];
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
    // 2026-12-07 F班: 投票開始時刻と投票可否をトップレベルにも載せる
    // (E班との契約)。votingOpen は GET のたびに現在時刻で計算する
    // (cron 不要。開始時刻を過ぎれば次の GET から true になる)。
    voteStartAt: settings.voteStartAt,
    votingOpen: isVotingOpen(settings.voteStartAt),
    scheduleNotice: settings.scheduleNotice,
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

/** tx 内の main 対戦の最大ラウンド = 総ラウンド数 (ブラケットは開始時に全ラウンド分作る)。 */
async function totalRoundsInTx(tx: Tx, tournamentId: string): Promise<number> {
  const rows = await tx.tournamentMatch.findMany({
    where: { tournamentId, kind: "main" },
    select: { round: true },
  });
  return Math.max(0, ...rows.map((r) => r.round));
}

/** 休日自動スキップで開始が後ろへずれたラウンドの日程を settings に残す。
 * 参加者表示 (opensAt・お知らせ) のため。tx 内で呼ぶこと。 */
async function recordAutoScheduleInTx(
  tx: Tx,
  tournament: TournamentRow,
  kind: MatchKind,
  round: number,
  totalRounds: number,
  win: { opensAtMs: number; deadlineAtMs: number | null },
  now: Date,
) {
  const fresh = await tx.tournament.findUnique({ where: { id: tournament.id } });
  if (!fresh) return;
  const settings = settingsOf(fresh as TournamentRow);
  const key = roundScheduleKey(kind, round);
  if (settings.roundSchedule[key]) return;
  const label = roundLabelForTotalRounds(totalRounds, round, kind);
  const opensAt = new Date(win.opensAtMs).toISOString();
  settings.roundSchedule[key] = {
    opensAt,
    deadlineAt: win.deadlineAtMs ? new Date(win.deadlineAtMs).toISOString() : null,
    shiftedDays: 0,
    updatedAt: now.toISOString(),
  };
  settings.scheduleNotice = {
    text: `${label}は土日・祝日を避けて${formatScheduleDateTime(opensAt)}から投票開始にしました`,
    at: now.toISOString(),
  };
  await tx.tournament.update({ where: { id: tournament.id }, data: { settings: settings as any } });
}

/**
 * 休日自動スキップを ON にしたとき、進行中・開始前のラウンドへ即反映する。
 * 開始前で開始日が休日なら開始・締切を次の平日へ、投票中で締切が休日なら
 * 締切だけ次の平日まで延ばす。票には触らない。tx 内で呼ぶこと。
 * 戻り値はお知らせ文 (変更なしなら null)。
 */
export async function applyHolidaySkipInTx(tx: Tx, tournamentId: string, now: Date): Promise<string | null> {
  const t = await tx.tournament.findUnique({ where: { id: tournamentId } });
  if (!t) return null;
  const settings = settingsOf(t as TournamentRow);
  if (!settings.skipHolidays) return null;
  const matches = await tx.tournamentMatch.findMany({ where: { tournamentId } });
  const totalRounds = Math.max(0, ...matches.filter((m) => m.kind === "main").map((m) => m.round));
  const groups = new Map<string, { kind: MatchKind; round: number; rows: typeof matches }>();
  for (const m of matches) {
    if (m.status === "decided" || m.status === "closed") continue;
    const kind = (m.kind === "third-place" ? "third-place" : "main") as MatchKind;
    const key = roundScheduleKey(kind, m.round);
    const g = groups.get(key) ?? { kind, round: m.round, rows: [] as typeof matches };
    g.rows.push(m);
    groups.set(key, g);
  }
  const notes: string[] = [];
  for (const [key, g] of groups) {
    const sched = settings.roundSchedule[key];
    const opensMs = sched?.opensAt ? Date.parse(sched.opensAt) : null;
    const deadlineMs = Math.max(
      0,
      ...g.rows.map((m) => m.deadlineAt?.getTime() ?? 0),
      sched?.deadlineAt ? Date.parse(sched.deadlineAt) : 0,
    ) || null;
    let nextOpensMs = opensMs;
    let nextDeadlineMs = deadlineMs;
    if (opensMs !== null && opensMs > now.getTime() && isJstWeekendOrHoliday(opensMs)) {
      nextOpensMs = skipHolidaysForward(opensMs);
      if (nextDeadlineMs !== null) nextDeadlineMs += nextOpensMs - opensMs;
    } else if (deadlineMs !== null && deadlineMs > now.getTime() && isJstWeekendOrHoliday(deadlineMs)) {
      nextDeadlineMs = skipHolidaysForward(deadlineMs);
    }
    if (nextOpensMs === opensMs && nextDeadlineMs === deadlineMs) continue;
    const shifted =
      nextOpensMs !== null && opensMs !== null
        ? Math.round((nextOpensMs - opensMs) / 86_400_000)
        : nextDeadlineMs !== null && deadlineMs !== null
          ? Math.round((nextDeadlineMs - deadlineMs) / 86_400_000)
          : 0;
    settings.roundSchedule[key] = {
      opensAt: nextOpensMs !== null ? new Date(nextOpensMs).toISOString() : null,
      deadlineAt: nextDeadlineMs !== null ? new Date(nextDeadlineMs).toISOString() : null,
      shiftedDays: (sched?.shiftedDays ?? 0) + shifted,
      updatedAt: now.toISOString(),
    };
    for (const m of g.rows) {
      await tx.tournamentMatch.update({
        where: { id: m.id },
        data: { deadlineAt: nextDeadlineMs !== null ? new Date(nextDeadlineMs) : null },
      });
    }
    const label = roundLabelForTotalRounds(totalRounds, g.round, g.kind);
    notes.push(
      nextOpensMs !== null && nextOpensMs !== opensMs
        ? `${label}は${formatScheduleDateTime(new Date(nextOpensMs).toISOString())}から投票開始`
        : `${label}の締切は${formatScheduleDateTime(new Date(nextDeadlineMs as number).toISOString())}まで延長`,
    );
  }
  if (notes.length === 0) return null;
  const text = `土日・祝日を避けて日程をずらしました（${notes.join("・")}）`;
  settings.scheduleNotice = { text, at: now.toISOString() };
  await tx.tournament.update({ where: { id: tournamentId }, data: { settings: settings as any } });
  return text;
}

async function openNextRoundSlot(tx: Tx, tournament: TournamentRow, match: MatchRow, winnerId: string, now: Date, totalRounds: number) {
  const settings = settingsOf(tournament);
  const target = feedTargetForTotalRounds(totalRounds, match.round, match.position, "main");
  if (!target) return;
  const next = await tx.tournamentMatch.findFirst({
    where: { tournamentId: tournament.id, kind: "main", round: target.round, position: target.position },
  });
  if (!next) return;
  const data: Record<string, unknown> = target.slot === "A" ? { candidateAId: winnerId } : { candidateBId: winnerId };
  const otherFilled = target.slot === "A" ? next.candidateBId : next.candidateAId;
  if (otherFilled) {
    data.status = "open";
    // 2026-12-15 日程スキップ: 主催者の日程上書き・休日自動スキップを反映。
    // opensAt が未来でも status は open のまま、投票だけ開始時刻で止める
    // (票は消えず、締切も一緒に後ろへずれる)。
    const win = computeRoundWindow({
      nowMs: now.getTime(),
      durationMinutes: settings.roundDeadlineMinutes[target.round],
      skipHolidays: settings.skipHolidays,
      schedule: settings.roundSchedule[roundScheduleKey("main", target.round)] ?? null,
    });
    data.deadlineAt = win.deadlineAtMs ? new Date(win.deadlineAtMs) : null;
    // 自動で休日を飛ばした場合は日程として残し、参加者に見えるようにする。
    if (!settings.roundSchedule[roundScheduleKey("main", target.round)] && win.opensAtMs > now.getTime()) {
      await recordAutoScheduleInTx(tx, tournament, "main", target.round, totalRounds, win, now);
    }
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
  const totalRounds = await totalRoundsInTx(tx, tournament.id);
  const votes = await tx.tournamentVote.findMany({ where: { matchId: match.id }, orderBy: { createdAt: "asc" } });
  const winnerId = decideWinnerId(match, votes);
  const updated = await tx.tournamentMatch.update({
    where: { id: match.id },
    data: { status: "decided", winnerId },
  });
  if (winnerId && match.kind === "main") {
    await openNextRoundSlot(tx, tournament, match, winnerId, now, totalRounds);
  }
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
          const win = computeRoundWindow({
            nowMs: now.getTime(),
            durationMinutes: settings.roundDeadlineMinutes[totalRounds],
            skipHolidays: settings.skipHolidays,
            schedule: settings.roundSchedule[roundScheduleKey("third-place", 0)] ?? null,
          });
          await tx.tournamentMatch.create({
            data: {
              tournamentId: tournament.id,
              kind: "third-place",
              round: 0,
              position: 1,
              candidateAId: losers[0],
              candidateBId: losers[1],
              status: "open",
              deadlineAt: win.deadlineAtMs ? new Date(win.deadlineAtMs) : null,
            },
          });
          if (!settings.roundSchedule[roundScheduleKey("third-place", 0)] && win.opensAtMs > now.getTime()) {
            await recordAutoScheduleInTx(tx, tournament, "third-place", 0, totalRounds, win, now);
          }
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

/**
 * ブラケット生成 (start 用)。承認済み候補をシード順に並べて初戦を作り、後のラウンド分も先に作る。
 *
 * 2026-12-07 D班 (固定人数撤廃): 承認済み N 人 (N>=2) で開始可。
 * 総ラウンド数 R = ceil(log2(N))、ブラケット枠 P = 2^R。
 * 2の冪に足りない B = P - N 人分は不戦勝 (bye) で吸収する。
 *
 * 不戦勝の付与: 標準シード順 (bracketSeedOrder) で上位シードに与える。
 * 標準シード順は隣り合う2スロットが相補ペア (和が P+1) のため、
 * 不戦勝が1対戦に2つ入ることはなく、上位 B シードがちょうど1回ずつ
 * 不戦勝を得る。既定の seedMode は "approval" (早く承認された候補が
 * 上位シード) のため、不戦勝は承認の早い候補へ行く。
 *
 * 不戦勝マッチの表現 (E班向け):
 * - 1回戦の不戦勝マッチは candidateAId=不戦勝の候補、candidateBId=null、
 *   status="decided"、winnerId=candidateAId、deadlineAt=null で作る。
 *   (既存の MatchRow の status/winner の語彙そのまま。votesA/votesB は 0。
 *   isVoteOpen は candidateBId が無いため false になる。)
 * - 作成直後に既存の feedTarget (次ラウンドへの送り) で勝者を次ラウンドへ
 *   送る (openNextRoundSlot を流用)。送り先のもう片方の枠が空なら
 *   次ラウンドは upcoming のまま、両枠が埋まれば open になり、
 *   そのラウンドの roundDeadlineMinutes から締切を付ける。
 * - 不戦勝マッチ自体は「決着済み」として表示する。UI では candidateBId が
 *   null かつ status="decided" の 1回戦マッチを「不戦勝」と表示すること。
 */
export async function createBracketInTx(
  tx: Tx,
  tournament: TournamentRow,
  approved: CandidateRow[],
  manualOrder: string[] | undefined,
  now: Date,
) {
  const settings = settingsOf(tournament);
  const n = approved.length;
  if (n < MIN_TOURNAMENT_PARTICIPANTS) {
    throw new Error(`承認済みの候補が足りません（${n}人。2人以上必要です）`);
  }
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
  const totalRounds = roundCount(n);
  const bracketSizeValue = 2 ** totalRounds;
  const seedOrder = bracketSeedOrder(bracketSizeValue);
  // seedOrder[i] はスロット i (0始まり) に入るシード番号 (1始まり)。
  // シード s の候補は seeded[s-1]。存在しないシード (>N) のスロットは空き。
  const slotCandidate = (slotIndex: number): CandidateRow | undefined => {
    const seed = seedOrder[slotIndex];
    return seed <= n ? (seeded[seed - 1] as unknown as CandidateRow | undefined) : undefined;
  };
  const firstWin = computeRoundWindow({
    nowMs: now.getTime(),
    durationMinutes: settings.roundDeadlineMinutes[1],
    skipHolidays: settings.skipHolidays,
    schedule: settings.roundSchedule[roundScheduleKey("main", 1)] ?? null,
  });
  const firstDeadline = firstWin.deadlineAtMs ? new Date(firstWin.deadlineAtMs) : null;
  // 全ラウンド分の枠を先に作る。1回戦以外は候補未定の upcoming。
  for (let r = 1; r <= totalRounds; r++) {
    const count = 2 ** (totalRounds - r);
    for (let pos = 1; pos <= count; pos++) {
      const isFirst = r === 1;
      let a: CandidateRow | undefined;
      let b: CandidateRow | undefined;
      let status: string = "upcoming";
      let deadline: Date | null = null;
      if (isFirst) {
        a = slotCandidate((pos - 1) * 2);
        b = slotCandidate((pos - 1) * 2 + 1);
        if (a && b) {
          status = "open";
          deadline = firstDeadline;
        } else if (a || b) {
          // 不戦勝: 片方だけいる対戦は作成時に決着済みにする。
          status = "decided";
        } else {
          // 標準シード順では起こらない (相補ペアのため)。保険として upcoming。
          status = "upcoming";
        }
      }
      const winner = status === "decided" ? (a ?? b) : undefined;
      await tx.tournamentMatch.create({
        data: {
          tournamentId: tournament.id,
          kind: "main",
          round: r,
          position: pos,
          candidateAId: a?.id ?? null,
          candidateBId: b?.id ?? null,
          status,
          deadlineAt: deadline,
          winnerId: winner?.id ?? null,
        },
      });
    }
  }
  // 不戦勝の勝者を次ラウンドへ送る (通常の勝者の送りと同じ経路)。
  const byeMatches = await tx.tournamentMatch.findMany({
    where: { tournamentId: tournament.id, kind: "main", round: 1, status: "decided" },
    orderBy: { position: "asc" },
  });
  for (const m of byeMatches) {
    if (!m.winnerId) continue;
    await openNextRoundSlot(tx, tournament, m as MatchRow, m.winnerId, now, totalRounds);
  }
  if (!settings.roundSchedule[roundScheduleKey("main", 1)] && firstWin.opensAtMs > now.getTime()) {
    await recordAutoScheduleInTx(tx, tournament, "main", 1, totalRounds, firstWin, now);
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
  // C班の型には無いが、復元時に設定 (締切 / 勝敗方式) を引き継ぐため
  // tournament.settings に入れておく。parseTournamentImport は未知の項目を無視する。
  // 2026-12-07 D班: settings に size はもう含まれない (export に size を含めない)。
  return { ...exp, tournament: { ...exp.tournament, settings } };
}

export { creatorSelect };
