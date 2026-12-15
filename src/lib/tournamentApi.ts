// トーナメント API クライアント (2026-12-07 B班)。
// A班の実装を前提とする契約:
//   GET/POST /api/tournaments
//   GET/PATCH/DELETE /api/tournaments/[id]
//   POST /api/tournaments/[id]/candidates
//   GET /api/tournaments/[id]/candidates?class=
//   POST .../candidates/[cid]/approve
//   POST .../start
//   POST .../matches/[mid]/vote {candidateId}
//   DELETE .../matches/[mid]/vote
//   POST .../matches/[mid]/advance
//   GET .../export
//   POST .../import (C班: POST /api/tournaments/import)
//   POST .../share
// 応答形は A班の実装後に合わせる。ここでは配列直返しと {items} /
// {tournament} / {matches} の包み方の両方を吸収する。
import type {
  CreateTournamentInput,
  Tournament,
  TournamentDetail,
  TournamentCandidate,
  TournamentMatch,
} from "./tournamentTypes";
import { buildCreateTournamentPayload } from "./tournamentTypes";

export interface ApiError {
  message: string;
  status: number;
}

async function readJson(res: Response): Promise<any> {
  return res.json().catch(() => null);
}

function errFrom(data: any, status: number): ApiError {
  const message =
    typeof data?.error === "string"
      ? data.error
      : typeof data?.message === "string"
        ? data.message
        : `読み込みに失敗しました (${status})`;
  return { message, status };
}

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = await readJson(res);
  if (!res.ok) throw errFrom(data, res.status);
  return data as T;
}

function asArray<T>(data: any): T[] {
  if (Array.isArray(data)) return data as T[];
  if (Array.isArray(data?.items)) return data.items as T[];
  if (Array.isArray(data?.tournaments)) return data.tournaments as T[];
  return [];
}

/** 一覧。A班の応答が配列でも {items} でも吸収する。 */
export async function fetchTournaments(): Promise<Tournament[]> {
  const data = await api<any>("/api/tournaments");
  return asArray<Tournament>(data);
}

/** 詳細。A班の応答が {tournament, candidates, matches} でも
 *  フラットな1オブジェクトでも吸収する。 */
export async function fetchTournamentDetail(id: string): Promise<TournamentDetail> {
  const data = await api<any>(`/api/tournaments/${encodeURIComponent(id)}`);
  const t = data?.tournament ?? data;
  const detail: TournamentDetail = {
    ...t,
    candidates: Array.isArray(data?.candidates) ? data.candidates : (Array.isArray(t?.candidates) ? t.candidates : []),
    matches: Array.isArray(data?.matches) ? data.matches : (Array.isArray(t?.matches) ? t.matches : []),
    settings: data?.settings ?? t?.settings ?? null,
    championId: data?.championId ?? t?.championId ?? null,
    isOwner: data?.isOwner ?? t?.isOwner,
    canCreate: data?.canCreate ?? t?.canCreate,
  };
  return detail;
}

export async function createTournament(
  input: CreateTournamentInput,
  extra?: { voteStartAt?: string | null },
): Promise<Tournament> {
  const payload = buildCreateTournamentPayload(input) as Record<string, unknown>;
  // 固定人数は廃止 (2026-12-07 E班/D班): size は送らない。
  // D班が buildCreateTournamentPayload から size を消したため、現在この
  // delete は no-op (念のためのガードとして残す)。
  delete payload.size;
  // 投票開始日時 (F班契約: settings.voteStartAt)。未指定 (null) なら送らない。
  if (extra?.voteStartAt) payload.voteStartAt = extra.voteStartAt;
  const data = await api<any>("/api/tournaments", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return (data?.tournament ?? data) as Tournament;
}

export async function deleteTournament(id: string): Promise<void> {
  await api(`/api/tournaments/${encodeURIComponent(id)}`, { method: "DELETE" });
}

/**
 * 設定の後変更 (2026-12-14)。payload は title / description と設定キー
 * (seedMode / roundDeadlineMinutes / voteStartAt / winMode / firstToVotes /
 * allowVoteChange / showLiveCounts / thirdPlace / losersBracket) を
 * トップレベルでも settings 入れ子でも送れる。ロック対象を現在値と異なる
 * 値で送ると 400 (ApiError)。応答は更新後の detail をそのまま返す。
 */
export async function updateTournament(id: string, payload: Record<string, unknown>): Promise<any> {
  return api<any>(`/api/tournaments/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

/** 候補の編集 (作成者のみ。全 status で可)。重複は 409 (ApiError)。 */
export async function updateCandidate(
  tournamentId: string,
  candidateId: string,
  input: { name: string; className: string; grade: string; note?: string; imageUrl?: string },
): Promise<TournamentCandidate> {
  const data = await api<any>(
    `/api/tournaments/${encodeURIComponent(tournamentId)}/candidates/${encodeURIComponent(candidateId)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    },
  );
  return (data?.candidate ?? data) as TournamentCandidate;
}

/** 候補の削除 (作成者のみ。collecting / ready のみ、開始後は 400)。 */
export async function deleteCandidate(tournamentId: string, candidateId: string): Promise<void> {
  await api(
    `/api/tournaments/${encodeURIComponent(tournamentId)}/candidates/${encodeURIComponent(candidateId)}`,
    { method: "DELETE" },
  );
}

export async function fetchCandidates(
  id: string,
  className?: string,
): Promise<TournamentCandidate[]> {
  const q = className ? `?class=${encodeURIComponent(className)}` : "";
  const data = await api<any>(`/api/tournaments/${encodeURIComponent(id)}/candidates${q}`);
  return asArray<TournamentCandidate>(data);
}

export async function recommendCandidate(
  id: string,
  input: { name: string; className: string; grade: string; note?: string },
): Promise<TournamentCandidate> {
  const data = await api<any>(`/api/tournaments/${encodeURIComponent(id)}/candidates`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return (data?.candidate ?? data) as TournamentCandidate;
}

export async function approveCandidate(id: string, candidateId: string): Promise<TournamentCandidate> {
  const data = await api<any>(
    `/api/tournaments/${encodeURIComponent(id)}/candidates/${encodeURIComponent(candidateId)}/approve`,
    { method: "POST" },
  );
  return (data?.candidate ?? data) as TournamentCandidate;
}

/** 開始。手動シードのときは並び順 (候補 id 配列) を一緒に送る。 */
export async function startTournament(id: string, seedOrder?: string[]): Promise<TournamentDetail> {
  const data = await api<any>(`/api/tournaments/${encodeURIComponent(id)}/start`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(seedOrder ? { seedOrder } : {}),
  });
  const t = data?.tournament ?? data;
  return {
    ...t,
    candidates: Array.isArray(data?.candidates) ? data.candidates : (Array.isArray(t?.candidates) ? t.candidates : []),
    matches: Array.isArray(data?.matches) ? data.matches : (Array.isArray(t?.matches) ? t.matches : []),
    settings: data?.settings ?? t?.settings ?? null,
  };
}

export interface VoteResponse {
  match?: TournamentMatch;
  matches?: TournamentMatch[];
}

/** 投票。応答に match / matches があればそれを返す (なければ null)。 */
export async function voteMatch(
  tournamentId: string,
  matchId: string,
  candidateId: string,
): Promise<VoteResponse | null> {
  const data = await api<any>(
    `/api/tournaments/${encodeURIComponent(tournamentId)}/matches/${encodeURIComponent(matchId)}/vote`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ candidateId }),
    },
  );
  if (!data || typeof data !== "object") return null;
  return {
    match: data.match ?? data.tournamentMatch ?? undefined,
    matches: Array.isArray(data.matches) ? data.matches : undefined,
  };
}

/** 投票の取り消し。 */
export async function unvoteMatch(
  tournamentId: string,
  matchId: string,
): Promise<VoteResponse | null> {
  const data = await api<any>(
    `/api/tournaments/${encodeURIComponent(tournamentId)}/matches/${encodeURIComponent(matchId)}/vote`,
    { method: "DELETE" },
  );
  if (!data || typeof data !== "object") return null;
  return {
    match: data.match ?? data.tournamentMatch ?? undefined,
    matches: Array.isArray(data.matches) ? data.matches : undefined,
  };
}

/** 勝敗確定 (作成者用)。応答に matches があればそれを返す。 */
export async function advanceMatch(
  tournamentId: string,
  matchId: string,
): Promise<TournamentMatch[] | null> {
  const data = await api<any>(
    `/api/tournaments/${encodeURIComponent(tournamentId)}/matches/${encodeURIComponent(matchId)}/advance`,
    { method: "POST" },
  );
  if (Array.isArray(data?.matches)) return data.matches as TournamentMatch[];
  if (data?.match) return null;
  return null;
}

/** ラウンド日程の変更 (作成者のみ)。shiftDays=+1 で1日スキップ、-1 で前倒し。
 * opensAt/deadlineAt を渡すと日時を直接指定する。応答は更新後の detail。 */
export async function updateTournamentSchedule(
  id: string,
  payload: {
    kind?: "main" | "third-place";
    round: number;
    shiftDays?: number;
    opensAt?: string | null;
    deadlineAt?: string | null;
  },
): Promise<any> {
  return api<any>(`/api/tournaments/${encodeURIComponent(id)}/schedule`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}
