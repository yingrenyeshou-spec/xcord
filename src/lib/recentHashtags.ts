// 2026-12-07 日次 #7: ハッシュタグ補完の候補元 (ローカルの最近使ったタグ)。
// 投稿成功時に PostComposer が記録し、MentionInput が # 入力時に読む。
// サーバーへの問い合わせはしないため、未ログイン・オフラインでも無害。
// 候補が無ければ MentionInput は何も出さない。
import { extractHashtags } from "./mentions";

const STORAGE_KEY = "xcord:recentHashtags";
const MAX_RECENT = 20;

/** 最近使ったハッシュタグ (新しい順・# なし・小文字化済み)。読めなければ []。 */
export function getRecentHashtags(): string[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((t): t is string => typeof t === "string").slice(0, MAX_RECENT);
  } catch {
    return [];
  }
}

/** 投稿内容に含まれるハッシュタグを最近使ったタグとして記録する (新しい順・最大20件)。 */
export function recordRecentHashtags(content: string): void {
  const tags = extractHashtags(content || "");
  if (tags.length === 0) return;
  try {
    const prev = getRecentHashtags();
    const next = [...tags, ...prev.filter((t) => !tags.includes(t))].slice(0, MAX_RECENT);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // 保存できなくても投稿自体には影響しないので無視する。
  }
}

/** 候補タグをクエリで絞る (部分一致・小文字化)。空クエリは先頭からそのまま返す。 */
export function filterHashtagCandidates(tags: string[], query: string, limit = 8): string[] {
  const q = (query || "").toLowerCase();
  const filtered = q ? tags.filter((t) => t.toLowerCase().includes(q)) : [...tags];
  return filtered.slice(0, limit);
}
