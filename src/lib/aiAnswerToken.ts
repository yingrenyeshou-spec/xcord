// AI Studio の回答カード (aiAnswer) の出所確認。
// /api/posts はクライアント申告の aiAnswer をそのまま保存していたため、
// API を直接叩くだけで誰でも「AI Studio の回答」カードを偽装できた
// (2026-11-17 11:41 #2)。
// 対策: AI の回答はサーバー (/api/ai/chat) が生成した時点で、
// 回答文のハッシュ + ユーザーID + 有効期限に NEXTAUTH_SECRET の HMAC を
// 付けたトークンを発行する。/api/posts はトークンが無い・不一致の
// aiAnswer を拒否する (fail-closed)。回答文は投稿モーダルで編集できない
// ため、文面そのものへの紐付けで十分 (タイトルは編集可だが署名対象外)。
import crypto from "node:crypto";
import { secretsEqual } from "./internalAuth";

/** トークンの有効期間 (24時間。回答を後から投稿する余裕を持たせる)。 */
export const AI_ANSWER_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
/** 投稿時にクライアントが送る aiAnswer と同じ正規化 (trim + 8000字切り)。 */
export const AI_ANSWER_MAX = 8000;

export function normalizeAiAnswer(answer: string): string {
  return answer.trim().slice(0, AI_ANSWER_MAX);
}

/**
 * AI Studio で生成された回答に対する投稿用トークンを発行する。
 * NEXTAUTH_SECRET が無ければ null (その場合は /api/posts 側で拒否される)。
 */
export function signAiAnswer(userId: string, answer: string): string | null {
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret) return null;
  const exp = Date.now() + AI_ANSWER_TOKEN_TTL_MS;
  const hash = crypto.createHash("sha256").update(normalizeAiAnswer(answer)).digest("hex");
  const sig = crypto.createHmac("sha256", secret).update(`ai-answer\n${userId}\n${exp}\n${hash}`).digest("hex");
  return `${exp}.${sig}`;
}

/** 投稿時に送られた aiAnswer が、そのユーザー向けにサーバー発行されたものか検証する。 */
export function verifyAiAnswerToken(userId: string, answer: string, token: string | null | undefined): boolean {
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret || !token || typeof token !== "string") return false;
  const [expStr, sig] = token.split(".");
  const exp = Number(expStr);
  if (!expStr || !sig || !Number.isFinite(exp) || exp < Date.now()) return false;
  const hash = crypto.createHash("sha256").update(normalizeAiAnswer(answer)).digest("hex");
  const expected = crypto.createHmac("sha256", secret).update(`ai-answer\n${userId}\n${exp}\n${hash}`).digest("hex");
  return secretsEqual(sig, expected);
}
