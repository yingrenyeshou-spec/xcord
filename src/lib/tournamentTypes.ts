// トーナメント機能（/tournaments）の共有型と純粋関数。
// 2026-12-07 C班（共有・保存・候補受付）。
// API 契約は A班実装に依存するため、ここは API の形だけを決める。
// 実行時依存なし。node --experimental-strip-types で直接読めるよう
// erasable な構文だけを使う（enum・parameter property 禁止）。

export type TournamentStatus = "collecting" | "ready" | "running" | "finished";

export type CandidateStatus = "pending" | "approved" | "rejected";

export interface TournamentCreator {
  id: string;
  username: string;
  displayName: string;
  avatarUrl?: string | null;
  isVerified?: boolean;
}

export interface Tournament {
  id: string;
  title: string;
  description?: string | null;
  status: TournamentStatus;
  creatorId: string;
  creator?: TournamentCreator | null;
  createdAt: string;
  updatedAt?: string;
}

export interface TournamentCandidate {
  id: string;
  tournamentId: string;
  name: string;
  className: string;
  grade: string;
  note?: string | null;
  imageUrl?: string | null;
  status: CandidateStatus;
  recommendedById?: string | null;
  recommendedByName?: string | null;
  createdAt: string;
}

export interface CandidateInput {
  name: string;
  className: string;
  grade: string;
  note?: string;
  imageUrl?: string;
}

export interface CandidateFilter {
  className?: string;
  grade?: string;
  status?: CandidateStatus | "all";
}

export const TOURNAMENT_EXPORT_VERSION = 1;
export const TOURNAMENT_EXPORT_KIND = "xcord-tournament";

export interface TournamentExport {
  version: number;
  kind: string;
  exportedAt: string;
  tournament: {
    title: string;
    description?: string | null;
    status: TournamentStatus;
  };
  candidates: Array<{
    name: string;
    className: string;
    grade: string;
    note?: string | null;
    imageUrl?: string | null;
    status: CandidateStatus;
  }>;
  // B班のブラケット（matches 等）が API の応答に含まれる場合、そのまま引き継ぐ。
  // C班は中身を解釈しない。
  matches?: unknown;
}

export const TOURNAMENT_STATUS_LABEL: Record<TournamentStatus, string> = {
  collecting: "候補受付中",
  ready: "開始待ち",
  running: "開催中",
  finished: "終了",
};

export const CANDIDATE_STATUS_LABEL: Record<CandidateStatus, string> = {
  pending: "承認待ち",
  approved: "承認済み",
  rejected: "却下",
};

export function tournamentPath(id: string): string {
  return `/tournaments/${id}`;
}

export function tournamentUrl(id: string, origin?: string): string {
  const path = tournamentPath(id);
  if (!origin) return path;
  return origin.replace(/\/$/, "") + path;
}

export function isTournamentCreator(tournament: Pick<Tournament, "creatorId"> | null | undefined, userId: string | null | undefined): boolean {
  if (!tournament || !userId) return false;
  return tournament.creatorId === userId;
}

/** エクスポート／インポートは作成者のみ。UI 側の表示制御用（API 側でも権限チェックする）。 */
export function canExportImport(tournament: Pick<Tournament, "creatorId"> | null | undefined, userId: string | null | undefined): boolean {
  return isTournamentCreator(tournament, userId);
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === "string" && v.trim().length > 0;
}

function isSafeImageUrl(v: string): boolean {
  if (v.startsWith("/")) return true;
  try {
    const u = new URL(v);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

export interface CandidateValidation {
  ok: boolean;
  errors: string[];
  value: CandidateInput | null;
}

/** 推薦フォーム／作成者の直接追加の入力検証。名前・何組・学年は必須。 */
export function validateCandidateInput(input: {
  name?: unknown;
  className?: unknown;
  grade?: unknown;
  note?: unknown;
  imageUrl?: unknown;
}): CandidateValidation {
  const errors: string[] = [];
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const className = typeof input.className === "string" ? input.className.trim() : "";
  const grade = typeof input.grade === "string" ? input.grade.trim() : "";
  const note = typeof input.note === "string" ? input.note.trim() : "";
  const imageUrl = typeof input.imageUrl === "string" ? input.imageUrl.trim() : "";
  if (!name) errors.push("名前を入力してください");
  else if (name.length > 30) errors.push("名前は30文字以内で入力してください");
  if (!className) errors.push("何組か入力してください");
  else if (className.length > 10) errors.push("組は10文字以内で入力してください");
  if (!grade) errors.push("学年を入力してください");
  else if (grade.length > 10) errors.push("学年は10文字以内で入力してください");
  if (note.length > 200) errors.push("一言メモは200文字以内で入力してください");
  if (imageUrl && !isSafeImageUrl(imageUrl)) errors.push("画像のURLが正しくありません");
  if (errors.length > 0) return { ok: false, errors, value: null };
  return {
    ok: true,
    errors: [],
    value: {
      name,
      className,
      grade,
      note: note || undefined,
      imageUrl: imageUrl || undefined,
    },
  };
}

/** 候補一覧の絞り込み。className・grade は完全一致、status は承認状態。 */
export function filterCandidates(candidates: TournamentCandidate[], filter: CandidateFilter): TournamentCandidate[] {
  return candidates.filter((c) => {
    if (filter.className && c.className !== filter.className) return false;
    if (filter.grade && c.grade !== filter.grade) return false;
    if (filter.status && filter.status !== "all" && c.status !== filter.status) return false;
    return true;
  });
}

/** 絞り込み用の選択肢（何組・学年）を一覧から抽出する。 */
export function candidateFilterOptions(candidates: TournamentCandidate[]): { classNames: string[]; grades: string[] } {
  const classNames = Array.from(new Set(candidates.map((c) => c.className))).sort();
  const grades = Array.from(new Set(candidates.map((c) => c.grade))).sort();
  return { classNames, grades };
}

/** ブラケットに入るのは承認済みの候補だけ。 */
export function approvedCandidates(candidates: TournamentCandidate[]): TournamentCandidate[] {
  return candidates.filter((c) => c.status === "approved");
}

/** エクスポート用 JSON を組み立てる。 */
export function buildTournamentExport(
  tournament: Pick<Tournament, "title" | "description" | "status">,
  candidates: TournamentCandidate[],
  extra?: { matches?: unknown },
): TournamentExport {
  return {
    version: TOURNAMENT_EXPORT_VERSION,
    kind: TOURNAMENT_EXPORT_KIND,
    exportedAt: new Date().toISOString(),
    tournament: {
      title: tournament.title,
      description: tournament.description ?? null,
      status: tournament.status,
    },
    candidates: candidates.map((c) => ({
      name: c.name,
      className: c.className,
      grade: c.grade,
      note: c.note ?? null,
      imageUrl: c.imageUrl ?? null,
      status: c.status,
    })),
    ...(extra && "matches" in extra ? { matches: extra.matches } : {}),
  };
}

export interface ImportParseResult {
  ok: boolean;
  error: string | null;
  data: {
    title: string;
    description: string | null;
    status: TournamentStatus;
    candidates: CandidateInput[];
    matches?: unknown;
  } | null;
}

function isTournamentStatus(v: unknown): v is TournamentStatus {
  return v === "collecting" || v === "ready" || v === "running" || v === "finished";
}

function isCandidateStatus(v: unknown): v is CandidateStatus {
  return v === "pending" || v === "approved" || v === "rejected";
}

/**
 * インポート用 JSON の検証と正規化。
 * 不正な JSON・種別違い・必須項目なしは拒否する。
 * 候補の status は引き継がず、復元時はすべて承認待ちとして扱う
 * （復元先の作成者が改めて承認するため）。matches はそのまま引き継ぐ。
 */
export function parseTournamentImport(raw: unknown): ImportParseResult {
  const fail = (error: string): ImportParseResult => ({ ok: false, error, data: null });
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return fail("JSON の形式が正しくありません");
  }
  const obj = raw as Record<string, unknown>;
  if (obj.version !== TOURNAMENT_EXPORT_VERSION) {
    return fail("対応していないエクスポート形式です");
  }
  if (obj.kind !== TOURNAMENT_EXPORT_KIND) {
    return fail("トーナメントのエクスポートファイルではありません");
  }
  const t = obj.tournament;
  if (!t || typeof t !== "object" || Array.isArray(t)) {
    return fail("トーナメント情報がありません");
  }
  const title = (t as Record<string, unknown>).title;
  if (!isNonEmptyString(title) || title.trim().length > 100) {
    return fail("トーナメント名が正しくありません");
  }
  const statusRaw = (t as Record<string, unknown>).status;
  // 復元は常に候補受付中から始める（進行中のものを上書きしない）。
  const status: TournamentStatus = "collecting";
  if (statusRaw !== undefined && !isTournamentStatus(statusRaw)) {
    return fail("トーナメントの状態が正しくありません");
  }
  const descriptionRaw = (t as Record<string, unknown>).description;
  // 2026-12-07 連続スイープ 1741 #3: 説明は作成時と同じ 1000字上限で切り詰める
  // (カラムは無制限 TEXT のため、約1MBの説明が素通りで保存されていた)。
  const description =
    descriptionRaw === undefined || descriptionRaw === null
      ? null
      : typeof descriptionRaw === "string"
        ? descriptionRaw.slice(0, 1000)
        : null;
  if (descriptionRaw !== undefined && descriptionRaw !== null && typeof descriptionRaw !== "string") {
    return fail("トーナメントの説明が正しくありません");
  }
  const rawCandidates = obj.candidates;
  if (!Array.isArray(rawCandidates)) {
    return fail("候補の一覧がありません");
  }
  // 2026-12-07 連続スイープ 1741 #3: 候補は 500件まで。1MBボディで
  // 数千〜1万候補を1回で作れたのを塞ぐ。
  if (rawCandidates.length > 500) {
    return fail("候補は500人までです");
  }
  const candidates: CandidateInput[] = [];
  for (const rc of rawCandidates) {
    if (!rc || typeof rc !== "object" || Array.isArray(rc)) {
      return fail("候補の形式が正しくありません");
    }
    const r = rc as Record<string, unknown>;
    if (r.status !== undefined && !isCandidateStatus(r.status)) {
      return fail("候補の状態が正しくありません");
    }
    const v = validateCandidateInput({
      name: r.name,
      className: r.className,
      grade: r.grade,
      note: r.note,
      imageUrl: r.imageUrl,
    });
    if (!v.ok || !v.value) {
      return fail(`候補の入力が正しくありません: ${v.errors.join(" / ")}`);
    }
    candidates.push(v.value);
  }
  return {
    ok: true,
    error: null,
    data: {
      title: title.trim(),
      description,
      status,
      candidates,
      ...(obj.matches !== undefined ? { matches: obj.matches } : {}),
    },
  };
}

/** インポート先 URL（新規トーナメントとして復元する）。 */
export function tournamentImportUrl(): string {
  return "/api/tournaments/import";
}

export function tournamentExportUrl(id: string): string {
  return `/api/tournaments/${id}/export`;
}

export function tournamentShareUrl(id: string): string {
  return `/api/tournaments/${id}/share`;
}

export function tournamentCandidatesUrl(id: string): string {
  return `/api/tournaments/${id}/candidates`;
}

export function tournamentCandidateApproveUrl(id: string, candidateId: string): string {
  return `/api/tournaments/${id}/candidates/${candidateId}/approve`;
}

// ===========================================================================
// B班 (2026-12-07): ブラケット表示・投票。C班の型の上に載せる。
// A班の API 実装と並行して作るため、ここに載せる settings / matches の
// 形は「API 契約の仮定」である。A班の実装後に差分があればこの区画と
// tournamentApi.ts を合わせて直すこと。契約の全文はチームノート参照。
// 実行時依存なし。node の型除去で直接読めるよう erasable な構文だけを使う。
// ===========================================================================

export const MIN_TOURNAMENT_PARTICIPANTS = 2;
/** ラウンドごとの締切 (roundDeadlineMinutes) を持つ最大ラウンド数。
 * 参加人数 N の総ラウンド数は ceil(log2(N)) で、N<=64 なら 6 ラウンド以内に
 * 収まる。7ラウンド目以降 (N>=65) の締切は未設定 (=締切なし) 扱い。 */
export const MAX_TOURNAMENT_ROUNDS = 6;

// 2026-12-07 D班 (固定人数撤廃): 4/8/16/32 の固定サイズは廃止。
// 参加人数は承認済み候補の数 N で決まる。旧 UI (E班担当) が参照する間だけ
// 残す互換用の定数で、新規コードは使わないこと。
/** @deprecated 固定サイズは廃止。参加人数は承認済み候補数で決まる。 */
export const TOURNAMENT_SIZES = [4, 8, 16, 32] as const;
/** @deprecated 固定サイズは廃止。 */
export type TournamentSize = (typeof TOURNAMENT_SIZES)[number];

export type SeedMode = "random" | "manual" | "class" | "approval";
export type WinMode = "majority" | "firstTo";
export type MatchStatus = "upcoming" | "open" | "closed" | "decided";
export type MatchKind = "main" | "third-place";

/** ラウンドごとの日程 (2026-12-15 日程スキップ)。key は roundScheduleKey。
 * opensAt 前は投票できない (票は消えない)。deadlineAt は対戦の deadlineAt と同じ値。 */
export interface RoundSchedule {
  opensAt: string | null;
  deadlineAt: string | null;
  /** 手動でずらした累計日数 (+で後ろ倒し / -で前倒し) */
  shiftedDays: number;
  updatedAt: string;
}

export interface TournamentSettings {
  // 2026-12-07 D班: size は廃止。参加人数は承認済み候補数で決まる。
  // 既存行の settings JSON に size が残っていても settingsOf が無視する。
  seedMode: SeedMode;
  /** ラウンド番号 (1=初戦) ごとの投票締切 (ラウンド開始からの分数。null/0=締切なし) */
  roundDeadlineMinutes: Record<number, number | null>;
  allowVoteChange: boolean;
  showLiveCounts: boolean;
  winMode: WinMode;
  /** winMode=firstTo のときの到達票数 */
  firstToVotes: number;
  thirdPlace: boolean;
  losersBracket: boolean;
  /** 投票開始時刻 (ISO 8601)。null・未指定＝すぐ投票可。2026-12-07 F班 */
  voteStartAt: string | null;
  /** 土日・祝日を自動でスキップするか (2026-12-15)。休日はみんなサイトを
   * 見ないため、ラウンド開始が休日に当たったら次の平日へ、締切が休日に
   * 当たったら次の平日まで延ばす。既存大会は未設定=false、新規作成は既定ON。 */
  skipHolidays: boolean;
  /** ラウンドごとの日程上書き (1日スキップ・前倒し・日時指定) */
  roundSchedule: Record<string, RoundSchedule>;
  /** 直近の日程変更のお知らせ (参加者向け表示)。なければ null */
  scheduleNotice: { text: string; at: string } | null;
}

export interface TournamentMatch {
  id: string;
  kind: MatchKind;
  /** 1=初戦。3位決定戦は kind=third-place で round=0 */
  round: number;
  /** ラウンド内の位置 (1始まり) */
  position: number;
  candidateAId: string | null;
  candidateBId: string | null;
  votesA: number;
  votesB: number;
  /** 自分の投票先候補 id。未投票なら null */
  myVoteCandidateId: string | null;
  winnerId: string | null;
  status: MatchStatus;
  /** この対戦の投票締切 (ISO 8601)。null=締切なし */
  deadlineAt: string | null;
  /** このラウンドの投票開始 (ISO 8601)。未来ならまだ投票できない。
   * 日程スキップで後ろ倒しされた場合に入る。null/未指定=開始済み扱い */
  opensAt?: string | null;
  /** winMode=firstTo のときの到達票数 (設定の firstToVotes を写したもの) */
  firstToVotes: number | null;
}

/** 詳細 GET の応答形 (仮定)。settings / matches は A班の応答に含まれる想定。 */
export interface TournamentDetail extends Tournament {
  settings?: TournamentSettings | null;
  candidates: TournamentCandidate[];
  matches: TournamentMatch[];
  championId?: string | null;
  isOwner?: boolean;
  canCreate?: boolean;
  /** 投票開始時刻 (settings.voteStartAt と同じ値。2026-12-07 F班) */
  voteStartAt?: string | null;
  /** 今投票できるか (未指定または現在時刻 >= voteStartAt なら true。GET のたびに計算) */
  votingOpen?: boolean;
  /** 直近の日程変更のお知らせ (settings.scheduleNotice と同じ値) */
  scheduleNotice?: { text: string; at: string } | null;
}

export interface CreateTournamentInput {
  title: string;
  description: string;
  // 2026-12-07 D班: size は廃止 (参加人数は承認済み候補数で決まる)。
  seedMode: SeedMode;
  roundDeadlineMinutes: Record<number, number | null>;
  allowVoteChange: boolean;
  showLiveCounts: boolean;
  winMode: WinMode;
  firstToVotes: number;
  thirdPlace: boolean;
  losersBracket: boolean;
  /** 土日・祝日を自動でスキップするか (既定ON) */
  skipHolidays: boolean;
}

/** 作成 POST の送り形。A班がこの形で受け取る想定 (要結合確認)。 */
export function buildCreateTournamentPayload(input: CreateTournamentInput): Record<string, unknown> {
  return {
    title: input.title.trim(),
    description: input.description.trim(),
    seedMode: input.seedMode,
    roundDeadlineMinutes: input.roundDeadlineMinutes,
    allowVoteChange: input.allowVoteChange,
    showLiveCounts: input.showLiveCounts,
    winMode: input.winMode,
    firstToVotes: input.winMode === "firstTo" ? input.firstToVotes : null,
    thirdPlace: input.thirdPlace,
    losersBracket: input.losersBracket,
    skipHolidays: input.skipHolidays,
  };
}

// ---------------------------------------------------------------------------
// 2026-12-07 D班 (固定人数撤廃): 以下の関数は「参加人数 N」または
// 「総ラウンド数」から導く。固定サイズ (4/8/16/32) は使わない。
// 2の冪に足りない分は不戦勝 (bye) で吸収する。総ラウンド数 R に対して
// ブラケット枠は 2^R 人分で、不戦勝は 2^R - N 人分。
// ---------------------------------------------------------------------------

/** 参加人数 N の総ラウンド数。N>=2 で ceil(log2(N))。N<2 なら 0。 */
export function roundCount(participantCount: number): number {
  if (!Number.isFinite(participantCount) || participantCount < 2) return 0;
  return Math.ceil(Math.log2(participantCount));
}

/** 参加人数 N のブラケット枠 (2^総ラウンド数)。 */
export function bracketSize(participantCount: number): number {
  return 2 ** roundCount(participantCount);
}

/** 参加人数 N のときの不戦勝の数 (ブラケット枠 - N)。 */
export function byeCount(participantCount: number): number {
  return bracketSize(participantCount) - participantCount;
}

/**
 * 標準シード順 (ブラケット枠分のスロットに第何シードを置くか)。
 * bracketSize は 2 の冪。隣り合う2スロット (1回戦の対戦) は
 * シード番号の和が bracketSize+1 になる相補ペアなので、不戦勝枠
 * (存在しないシード) が1対戦に2つ入ることはない。
 * 例: 8枠 -> [1,8,5,4,3,6,7,2]、4枠 -> [1,4,3,2]。
 */
export function bracketSeedOrder(bracketSizeValue: number): number[] {
  if (bracketSizeValue <= 1) return [1];
  let order = [1, 2];
  let size = 2;
  while (size < bracketSizeValue) {
    const next = size * 2;
    const expanded: number[] = [];
    for (const s of order) expanded.push(s, next + 1 - s);
    order = expanded;
    size = next;
  }
  return order;
}

/** 参加人数 N・ラウンド round (1=初戦) の対戦数 (不戦勝マッチを含む枠数)。 */
export function matchesPerRound(participantCount: number, round: number): number {
  const total = roundCount(participantCount);
  if (round < 1 || round > total) return 0;
  return 2 ** (total - round);
}

/** ラウンド表示名。round は 1=初戦。 */
export function roundLabelForTotalRounds(totalRounds: number, round: number, kind: MatchKind = "main"): string {
  if (kind === "third-place") return "3位決定戦";
  if (round === totalRounds) return "決勝";
  if (round === totalRounds - 1) return "準決勝";
  if (round === totalRounds - 2) return "準々決勝";
  return `${round}回戦`;
}

/** ラウンド表示名。round は 1=初戦。第1引数は参加人数 N。 */
export function roundLabel(participantCount: number, round: number, kind: MatchKind = "main"): string {
  return roundLabelForTotalRounds(roundCount(participantCount), round, kind);
}

/** この対戦の勝者が進む先。決勝 (・3位決定戦) なら null。 */
export function feedTargetForTotalRounds(
  totalRounds: number,
  round: number,
  position: number,
  kind: MatchKind = "main",
): { round: number; position: number; slot: "A" | "B" } | null {
  if (kind !== "main") return null;
  if (round >= totalRounds) return null;
  return { round: round + 1, position: Math.ceil(position / 2), slot: position % 2 === 1 ? "A" : "B" };
}

/** この対戦の勝者が進む先。決勝 (・3位決定戦) なら null。第1引数は参加人数 N。 */
export function feedTarget(
  participantCount: number,
  round: number,
  position: number,
  kind: MatchKind = "main",
): { round: number; position: number; slot: "A" | "B" } | null {
  return feedTargetForTotalRounds(roundCount(participantCount), round, position, kind);
}

/**
 * 対戦一覧をラウンドごとに並べる。3位決定戦は最後の列として分離する。
 * 第1引数が参加人数 N のときはそこから総ラウンド数を導く。
 * 第1引数に対戦一覧だけを渡すと、main の最大ラウンドから総ラウンド数を導く。
 */
export function groupMatchesByRound(
  participantCountOrMatches: number | TournamentMatch[],
  matches?: TournamentMatch[],
): { round: number; kind: MatchKind; label: string; matches: TournamentMatch[] }[] {
  const list = Array.isArray(participantCountOrMatches) ? participantCountOrMatches : (matches ?? []);
  const total =
    typeof participantCountOrMatches === "number"
      ? roundCount(participantCountOrMatches)
      : Math.max(0, ...list.filter((m) => m.kind === "main").map((m) => m.round));
  const groups: { round: number; kind: MatchKind; label: string; matches: TournamentMatch[] }[] = [];
  for (let r = 1; r <= total; r++) {
    const ms = list
      .filter((m) => m.kind === "main" && m.round === r)
      .sort((a, b) => a.position - b.position);
    groups.push({ round: r, kind: "main", label: roundLabelForTotalRounds(total, r), matches: ms });
  }
  const third = list
    .filter((m) => m.kind === "third-place")
    .sort((a, b) => a.position - b.position);
  if (third.length > 0) {
    groups.push({ round: 0, kind: "third-place", label: "3位決定戦", matches: third });
  }
  return groups;
}

/** 優勝者 (決勝の勝者)。いなければ null。 */
export function championOf(matches: TournamentMatch[]): string | null {
  const maxRound = Math.max(0, ...matches.filter((m) => m.kind === "main").map((m) => m.round));
  const f = matches.find((m) => m.kind === "main" && m.round === maxRound && m.winnerId);
  return f?.winnerId ?? null;
}

/** 締切を過ぎているか。deadlineAt=null なら締切なし。 */
export function isPastDeadline(deadlineAt: string | null, now: number = Date.now()): boolean {
  if (!deadlineAt) return false;
  const t = Date.parse(deadlineAt);
  if (Number.isNaN(t)) return false;
  return now >= t;
}

/**
 * 投票開始時刻 (voteStartAt) の検証・正規化。2026-12-07 F班。
 * - 未指定 / null / 空文字 → { ok: true, value: null } (すぐ投票可)。
 * - ISO 8601 として読めない文字列 → { ok: false, error: "投票開始時刻の形式が正しくありません" }。
 * - 過去の時刻 → 既定では { ok: false, error: "投票開始時刻は今より後の時刻にしてください" }。
 *   import 時だけ allowPastVoteStartAt=true で受け入れる (復元のため。
 *   過去時刻は isVotingOpen が true を返すので、復元直後から投票可になる)。
 * - 有効な時刻 → ISO 文字列に正規化した value を返す。
 */
export function parseVoteStartAt(
  value: unknown,
  opts?: { allowPastVoteStartAt?: boolean; now?: number },
): { ok: boolean; value: string | null; error?: string } {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value !== "string" || value.trim() === "") return { ok: true, value: null };
  const t = Date.parse(value.trim());
  if (Number.isNaN(t)) return { ok: false, value: null, error: "投票開始時刻の形式が正しくありません" };
  const now = opts?.now ?? Date.now();
  if (!opts?.allowPastVoteStartAt && t < now) {
    return { ok: false, value: null, error: "投票開始時刻は今より後の時刻にしてください" };
  }
  return { ok: true, value: new Date(t).toISOString() };
}

/** 投票開始時刻を過ぎているか (投票可か)。未指定/null なら true。境界 (now == voteStartAt) は true。 */
export function isVotingOpen(voteStartAt: string | null | undefined, now: number = Date.now()): boolean {
  if (!voteStartAt) return true;
  const t = Date.parse(voteStartAt);
  if (Number.isNaN(t)) return true;
  return now >= t;
}

/** この対戦に今投票できるか */
export function isVoteOpen(match: TournamentMatch, now: number = Date.now()): boolean {
  if (match.status !== "open") return false;
  if (!match.candidateAId || !match.candidateBId) return false;
  if (match.opensAt && Date.parse(match.opensAt) > now) return false;
  if (isPastDeadline(match.deadlineAt, now)) return false;
  return true;
}

/** 締切までの残りミリ秒。締切なしなら null、過ぎていれば 0 以下。 */
export function remainingMs(deadlineAt: string | null, now: number = Date.now()): number | null {
  if (!deadlineAt) return null;
  const t = Date.parse(deadlineAt);
  if (Number.isNaN(t)) return null;
  return t - now;
}

/** 残り時間の表示。「残り2時間13分」「残り45秒」「締切」など。 */
export function formatRemaining(ms: number | null): string {
  if (ms === null) return "";
  if (ms <= 0) return "締切";
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return `残り${sec}秒`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `残り${min}分`;
  const h = Math.floor(min / 60);
  if (h < 48) return `残り${h}時間${min % 60}分`;
  const d = Math.floor(h / 24);
  return `残り${d}日${h % 24}時間`;
}

export type VoteAction = "vote" | "unvote" | "blocked";

export interface VoteDecision {
  action: VoteAction;
  /** blocked のときの理由 (画面にそのまま出す文言) */
  reason?: string;
}

/**
 * クリック1回に対する投票挙動の判定 (UI とプローブで共有)。
 * - 未投票 → vote
 * - 投票済みの候補をもう一度 → 変更可なら unvote (取り消し)、不可なら blocked
 * - 別候補 → 変更可なら vote (移し替え)、不可なら blocked
 * - 締切後・対戦が開いていない・候補が未定 → blocked
 */
export function resolveVoteAction(args: {
  match: TournamentMatch;
  candidateId: string;
  allowVoteChange: boolean;
  /** トーナメントの投票開始時刻 (settings.voteStartAt)。未指定なら開始時刻なし。2026-12-07 F班 */
  voteStartAt?: string | null;
  now?: number;
}): VoteDecision {
  const { match, candidateId, allowVoteChange } = args;
  const now = args.now ?? Date.now();
  if (match.status === "decided" || match.status === "closed") {
    return { action: "blocked", reason: "この対戦は終了しました" };
  }
  if (match.status !== "open") return { action: "blocked", reason: "まだ投票できません" };
  if (match.opensAt && Date.parse(match.opensAt) > now) {
    return { action: "blocked", reason: `${formatScheduleDateTime(match.opensAt)}から投票できます` };
  }
  if (!isVotingOpen(args.voteStartAt, now)) {
    return { action: "blocked", reason: "投票はまだ始まっていません" };
  }
  if (match.candidateAId !== candidateId && match.candidateBId !== candidateId) {
    return { action: "blocked", reason: "この対戦の候補ではありません" };
  }
  if (isPastDeadline(match.deadlineAt, now)) {
    return { action: "blocked", reason: "投票は締め切られました" };
  }
  const mine = match.myVoteCandidateId;
  if (mine === candidateId) {
    if (!allowVoteChange) return { action: "blocked", reason: "投票は変更できません" };
    return { action: "unvote" };
  }
  if (mine !== null && !allowVoteChange) {
    return { action: "blocked", reason: "投票は変更できません" };
  }
  return { action: "vote" };
}

/**
 * 楽観更新: 投票アクションを対戦一覧へ即座に反映する。サーバー応答が
 * 失敗したら、呼び出し元が更新前の配列に戻す (ロールバック)。
 */
export function applyVoteOptimistic(
  matches: TournamentMatch[],
  matchId: string,
  action: "vote" | "unvote",
  candidateId: string,
): TournamentMatch[] {
  return matches.map((m) => {
    if (m.id !== matchId) return m;
    const prev = m.myVoteCandidateId;
    const next: TournamentMatch = {
      ...m,
      votesA: m.votesA - (prev === m.candidateAId ? 1 : 0) + (action === "vote" && candidateId === m.candidateAId ? 1 : 0),
      votesB: m.votesB - (prev === m.candidateBId ? 1 : 0) + (action === "vote" && candidateId === m.candidateBId ? 1 : 0),
      myVoteCandidateId: action === "vote" ? candidateId : null,
    };
    next.votesA = Math.max(0, next.votesA);
    next.votesB = Math.max(0, next.votesB);
    return next;
  });
}

/** 票数の表示。showLiveCounts=false なら票数は出さない。 */
export function voteCountText(votes: number, showLiveCounts: boolean): string {
  return showLiveCounts ? `${votes}票` : "";
}

/** 対戦カードの勝敗表示用: 勝者側かどうか */
export function isWinnerSlot(match: TournamentMatch, candidateId: string | null): boolean {
  return !!match.winnerId && !!candidateId && match.winnerId === candidateId;
}

/** Fisher-Yates。rand を差し替えると決定的にできる (プローブ用)。 */
export function shuffle<T>(arr: T[], rand: () => number = Math.random): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * シード順の決定 (承認済み候補だけが対象)。
 * - approval: 承認された順 (渡された配列の順番のまま。start 時は
 *   createdAt 昇順で渡されるため、早く承認された候補が上位シード)。
 *   不戦勝の公平性のため 2026-12-07 D班から既定のシード順とする。
 * - random: シャッフル
 * - manual: manualOrder (候補 id の配列) の順。漏れた候補は末尾に受付順で足す
 * - class: クラス (className) が偏らないようラウンドロビンで分散する
 */
export function seedCandidates(
  candidates: TournamentCandidate[],
  seedMode: SeedMode,
  manualOrder?: string[],
  rand: () => number = Math.random,
): TournamentCandidate[] {
  const approved = candidates.filter((c) => c.status === "approved");
  if (seedMode === "approval") return approved;
  if (seedMode === "manual" && manualOrder) {
    const byId = new Map(approved.map((c) => [c.id, c]));
    const ordered: TournamentCandidate[] = [];
    for (const id of manualOrder) {
      const c = byId.get(id);
      if (c) {
        ordered.push(c);
        byId.delete(id);
      }
    }
    for (const c of approved) if (byId.has(c.id)) ordered.push(c);
    return ordered;
  }
  if (seedMode === "class") {
    const groups = new Map<string, TournamentCandidate[]>();
    for (const c of approved) {
      const key = c.className || "";
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(c);
    }
    const queues = [...groups.values()];
    const out: TournamentCandidate[] = [];
    let i = 0;
    let added = true;
    while (added) {
      added = false;
      for (const q of queues) {
        if (i < q.length) {
          out.push(q[i]);
          added = true;
        }
      }
      i++;
    }
    return out;
  }
  return shuffle(approved, rand);
}

/** 作成フォームの検証 (参加人数は不要。締切は最大 MAX_TOURNAMENT_ROUNDS ラウンド分まで)。 */
export function validateCreateForm(input: CreateTournamentInput): string[] {
  const errors: string[] = [];
  const title = input.title.trim();
  if (!title) errors.push("タイトルを入力してください");
  if (title.length > 100) errors.push("タイトルは100文字以内にしてください");
  if (input.description.trim().length > 1000) errors.push("説明は1000文字以内にしてください");
  if (input.winMode === "firstTo") {
    if (!Number.isInteger(input.firstToVotes) || input.firstToVotes < 1) {
      errors.push("先に取る票数は1以上の整数にしてください");
    }
    if (input.firstToVotes > 10000) errors.push("先に取る票数は10000以下にしてください");
  }
  for (let r = 1; r <= MAX_TOURNAMENT_ROUNDS; r++) {
    const v = input.roundDeadlineMinutes[r];
    // 2026-12-07 連続スイープ 1741 #5: 作成フォーム側も同じ上限 (525600分=365日)。
    if (v !== null && v !== undefined && (!Number.isInteger(v) || v < 0 || v > 60 * 24 * 365)) {
      errors.push(`${roundLabelForTotalRounds(MAX_TOURNAMENT_ROUNDS, r)}の締切は0〜${60 * 24 * 365}分の範囲で入力してください`);
    }
  }
  return errors;
}

/** 作成フォームの初期値 */
export function defaultCreateForm(): CreateTournamentInput {
  return {
    title: "",
    description: "",
    seedMode: "approval",
    roundDeadlineMinutes: { 1: 1440, 2: 1440, 3: 1440 },
    allowVoteChange: true,
    showLiveCounts: true,
    winMode: "majority",
    firstToVotes: 10,
    thirdPlace: false,
    losersBracket: false,
    skipHolidays: true,
  };
}

/** ラウンドごとの締切の枠を作り直す (既存の入力は残す)。
 * totalRounds は作る枠のラウンド数。既定は MAX_TOURNAMENT_ROUNDS (6)。
 * 開始時に実際の総ラウンド数に合わせて読み、足りない分は締切なし扱い。 */
export function resizeRoundDeadlines(
  prev: Record<number, number | null>,
  totalRounds: number = MAX_TOURNAMENT_ROUNDS,
): Record<number, number | null> {
  const next: Record<number, number | null> = {};
  for (let r = 1; r <= totalRounds; r++) {
    next[r] = prev[r] ?? 1440;
  }
  return next;
}

// ---------------------------------------------------------------------------
// 設定の後からの変更 (2026-12-14): どの設定がいつまで変えられるかの純粋判定。
// UI (編集フォームの無効化・理由表示) とサーバー (PATCH の 400 判定) で共有する。
// ---------------------------------------------------------------------------

/**
 * ロックされている設定フィールド名 → ロック理由 (短い日本語) のマップ。
 * マップに無いフィールドは変更可。
 * - seedMode / winMode / firstToVotes / thirdPlace / losersBracket:
 *   ブラケット生成・勝敗判定に焼き込まれるため running / finished でロック。
 * - voteStartAt: 投票が始まってしまったら (votingStarted) ロック。
 *   開始前 (collecting / ready、running でも開始時刻前で票なし) は変更可。
 * - allowVoteChange: finished でロック (running 中は変更可)。
 * - title / description / showLiveCounts / roundDeadlineMinutes: 常時変更可
 *   (マップに含めない)。
 * votingStarted の判定は呼び出し側が行う (サーバーは status=running かつ
 * voteStartAt が過去/なし、または票が1票以上あるときに true とする)。
 */
export function lockedTournamentSettings(
  status: TournamentStatus,
  votingStarted: boolean,
): Record<string, string> {
  const locked: Record<string, string> = {};
  if (status === "running" || status === "finished") {
    locked.seedMode = "開始後は変更できません";
    locked.winMode = "開始後は変更できません";
    locked.firstToVotes = "開始後は変更できません";
    locked.thirdPlace = "開始後は変更できません";
    locked.losersBracket = "開始後は変更できません";
  }
  if (votingStarted) {
    locked.voteStartAt = "投票開始後は変更できません";
  }
  if (status === "finished") {
    locked.allowVoteChange = "終了後は変更できません";
  }
  return locked;
}

/** 候補を削除できるか。開始前 (collecting / ready) のみ true。 */
export function canDeleteCandidate(status: TournamentStatus): boolean {
  return status === "collecting" || status === "ready";
}

// ---------------------------------------------------------------------------
// ラウンド日程スキップ・休日自動スキップ (2026-12-15)
// 「決勝1日スキップとかできるようにして。休日はみんなこのサイト見ないから」
// 日時はすべて JST (Asia/Tokyo) の暦で判定する。JST に夏時間はないため
// 1日 = 86400000ms の加算で時刻はそのまま保たれる。
// ---------------------------------------------------------------------------

export const DAY_MS = 86_400_000;

/** roundSchedule のキー。main はラウンド番号、3位決定戦は専用キー。 */
export function roundScheduleKey(kind: MatchKind, round: number): string {
  return kind === "third-place" ? "third-place" : `main:${round}`;
}

/** JST の年月日・曜日 (0=日)。 */
export function jstDateParts(ms: number): { year: number; month: number; day: number; weekday: number } {
  const d = new Date(ms + 9 * 3_600_000);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), weekday: d.getUTCDay() };
}

function nthWeekdayOfMonth(year: number, month: number, weekday: number, n: number): number {
  const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  return 1 + ((weekday - first + 7) % 7) + (n - 1) * 7;
}

/** その年の祝日 (振替・国民の休日を除く基本分)。key="M-D"。 */
function jpBaseHolidays(year: number): Map<string, string> {
  const h = new Map<string, string>();
  const put = (m: number, d: number, name: string) => h.set(`${m}-${d}`, name);
  put(1, 1, "元日");
  put(1, nthWeekdayOfMonth(year, 1, 1, 2), "成人の日");
  put(2, 11, "建国記念の日");
  put(2, 23, "天皇誕生日");
  // 春分・秋分 (1980-2099 の近似式)
  put(3, Math.floor(20.8431 + 0.242194 * (year - 1980) - Math.floor((year - 1980) / 4)), "春分の日");
  put(4, 29, "昭和の日");
  put(5, 3, "憲法記念日");
  put(5, 4, "みどりの日");
  put(5, 5, "こどもの日");
  put(7, nthWeekdayOfMonth(year, 7, 1, 3), "海の日");
  put(8, 11, "山の日");
  put(9, nthWeekdayOfMonth(year, 9, 1, 3), "敬老の日");
  put(9, Math.floor(23.2488 + 0.242194 * (year - 1980) - Math.floor((year - 1980) / 4)), "秋分の日");
  put(10, nthWeekdayOfMonth(year, 10, 1, 2), "スポーツの日");
  put(11, 3, "文化の日");
  put(11, 23, "勤労感謝の日");
  return h;
}

/** JST のその日が祝日なら名前、違えば null。振替休日・国民の休日も含む。 */
export function jpHolidayName(year: number, month: number, day: number): string | null {
  const base = jpBaseHolidays(year);
  const direct = base.get(`${month}-${day}`);
  if (direct) return direct;
  const dateMs = Date.UTC(year, month - 1, day);
  const weekday = new Date(dateMs).getUTCDay();
  // 振替休日: 祝日が日曜なら、その後の最初の平日 (祝日でない日) が休み。
  for (let back = 1; back <= 3; back++) {
    const prev = new Date(dateMs - back * DAY_MS);
    if (prev.getUTCDay() !== 0) continue;
    const prevName = jpBaseHolidays(prev.getUTCFullYear()).get(`${prev.getUTCMonth() + 1}-${prev.getUTCDate()}`);
    if (!prevName) continue;
    // 間の日に祝日でない平日があれば、振替はその日で消化済み。
    let blocked = false;
    for (let i = 1; i < back; i++) {
      const mid = new Date(dateMs - i * DAY_MS);
      if (!jpBaseHolidays(mid.getUTCFullYear()).has(`${mid.getUTCMonth() + 1}-${mid.getUTCDate()}`)) blocked = true;
    }
    if (!blocked && weekday !== 0) return "振替休日";
  }
  // 国民の休日: 前後が祝日の平日。
  if (weekday >= 1 && weekday <= 5) {
    const prev = new Date(dateMs - DAY_MS);
    const next = new Date(dateMs + DAY_MS);
    const prevH = jpBaseHolidays(prev.getUTCFullYear()).has(`${prev.getUTCMonth() + 1}-${prev.getUTCDate()}`);
    const nextH = jpBaseHolidays(next.getUTCFullYear()).has(`${next.getUTCMonth() + 1}-${next.getUTCDate()}`);
    if (prevH && nextH) return "国民の休日";
  }
  return null;
}

/** JST で土日または祝日か。 */
export function isJstWeekendOrHoliday(ms: number): boolean {
  const { year, month, day, weekday } = jstDateParts(ms);
  if (weekday === 0 || weekday === 6) return true;
  return jpHolidayName(year, month, day) !== null;
}

/** 休日に当たっていたら次の平日の同じ時刻へ送る (平日ならそのまま)。 */
export function skipHolidaysForward(ms: number): number {
  let t = ms;
  for (let i = 0; i < 14 && isJstWeekendOrHoliday(t); i++) t += DAY_MS;
  return t;
}

/** 休日に当たっていたら前の平日の同じ時刻へ戻す (平日ならそのまま)。 */
export function skipHolidaysBackward(ms: number): number {
  let t = ms;
  for (let i = 0; i < 14 && isJstWeekendOrHoliday(t); i++) t -= DAY_MS;
  return t;
}

/**
 * ラウンドが開くときの開始・締切を決める。
 * - 日程上書き (schedule) があればそれを使う (主催者の明示指定なので
 *   休日自動スキップは重ねない)。
 * - なければ今から開始。skipHolidays なら開始が休日なら次の平日へ送り、
 *   締切が休日に当たったら次の平日まで延ばす (投票できる日を減らさない)。
 * - durationMinutes が null/0 以下なら締切なし。
 */
export function computeRoundWindow(args: {
  nowMs: number;
  durationMinutes: number | null | undefined;
  skipHolidays: boolean;
  schedule?: RoundSchedule | null;
}): { opensAtMs: number; deadlineAtMs: number | null } {
  const durationMs =
    args.durationMinutes !== null && args.durationMinutes !== undefined && args.durationMinutes > 0
      ? args.durationMinutes * 60_000
      : null;
  const schedOpens = args.schedule?.opensAt ? Date.parse(args.schedule.opensAt) : NaN;
  if (!Number.isNaN(schedOpens)) {
    const schedDeadline = args.schedule?.deadlineAt ? Date.parse(args.schedule.deadlineAt) : NaN;
    return {
      opensAtMs: schedOpens,
      deadlineAtMs: !Number.isNaN(schedDeadline) ? schedDeadline : durationMs ? schedOpens + durationMs : null,
    };
  }
  const opensAtMs = args.skipHolidays ? skipHolidaysForward(args.nowMs) : args.nowMs;
  let deadlineAtMs = durationMs ? opensAtMs + durationMs : null;
  if (deadlineAtMs !== null && args.skipHolidays) deadlineAtMs = skipHolidaysForward(deadlineAtMs);
  return { opensAtMs, deadlineAtMs };
}

/**
 * 既存の日程を shiftDays 日ずらす (正=スキップ / 負=前倒し)。
 * 開始と締切を同じだけ動かして投票期間の長さを保つ。skipHolidays なら
 * ずらした先が休日でもさらに平日へ寄せる (後ろ倒しは次、前倒しは前)。
 * 前倒しで開始が過去になる場合は今すぐ開始に丸める (締切も同じだけ戻す)。
 * 票には触らない (呼び出し側は deadlineAt と schedule だけ更新する)。
 */
export function shiftRoundWindow(args: {
  opensAtMs: number | null;
  deadlineAtMs: number | null;
  shiftDays: number;
  skipHolidays: boolean;
  nowMs: number;
  durationMinutes?: number | null;
}): { opensAtMs: number; deadlineAtMs: number | null; deltaMs: number } {
  const durationMs =
    args.durationMinutes !== null && args.durationMinutes !== undefined && args.durationMinutes > 0
      ? args.durationMinutes * 60_000
      : null;
  const baseOpens =
    args.opensAtMs ?? (args.deadlineAtMs !== null && durationMs ? args.deadlineAtMs - durationMs : args.nowMs);
  let nextOpens = baseOpens + args.shiftDays * DAY_MS;
  if (args.skipHolidays) {
    nextOpens = args.shiftDays > 0 ? skipHolidaysForward(nextOpens) : skipHolidaysBackward(nextOpens);
  }
  if (nextOpens < args.nowMs) nextOpens = args.nowMs;
  const deltaMs = nextOpens - baseOpens;
  let deadlineAtMs: number | null;
  if (args.deadlineAtMs !== null) {
    deadlineAtMs = args.deadlineAtMs + deltaMs;
    // 前倒しで締切が休日に落ちたら、次の平日まで延ばす。
    if (args.skipHolidays) deadlineAtMs = skipHolidaysForward(deadlineAtMs);
  } else if (durationMs) {
    deadlineAtMs = nextOpens + durationMs;
    if (args.skipHolidays) deadlineAtMs = skipHolidaysForward(deadlineAtMs);
  } else {
    deadlineAtMs = null;
  }
  return { opensAtMs: nextOpens, deadlineAtMs, deltaMs };
}

/** 日程上書き JSON の検証・正規化 (サーバー保存用。不正な項目は落とす)。 */
export function normalizeRoundSchedule(raw: unknown): Record<string, RoundSchedule> {
  const out: Record<string, RoundSchedule> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const isMain = /^main:[1-9]$/.test(key);
    if (!isMain && key !== "third-place") continue;
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const v = value as Record<string, unknown>;
    const isoOrNull = (x: unknown): string | null => {
      if (typeof x !== "string" || x.trim() === "") return null;
      const t = Date.parse(x);
      return Number.isNaN(t) ? null : new Date(t).toISOString();
    };
    const opensAt = isoOrNull(v.opensAt);
    const deadlineAt = isoOrNull(v.deadlineAt);
    if (!opensAt && !deadlineAt) continue;
    if (opensAt && deadlineAt && Date.parse(deadlineAt) <= Date.parse(opensAt)) continue;
    out[key] = {
      opensAt,
      deadlineAt,
      shiftedDays: Number.isInteger(v.shiftedDays) ? Math.max(-60, Math.min(60, v.shiftedDays as number)) : 0,
      updatedAt: isoOrNull(v.updatedAt) ?? new Date(0).toISOString(),
    };
  }
  return out;
}

export function normalizeScheduleNotice(raw: unknown): { text: string; at: string } | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const v = raw as Record<string, unknown>;
  if (typeof v.text !== "string" || v.text.trim() === "") return null;
  const at = typeof v.at === "string" && !Number.isNaN(Date.parse(v.at)) ? new Date(v.at).toISOString() : null;
  if (!at) return null;
  return { text: v.text.trim().slice(0, 200), at };
}

/** 「12/22(月) 9:00」形式 (JST)。 */
export function formatScheduleDateTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const { month, day, weekday } = jstDateParts(t);
  const d = new Date(t + 9 * 3_600_000);
  const hh = d.getUTCHours();
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${month}/${day}(${"日月火水木金土"[weekday]}) ${hh}:${mm}`;
}
