// ライブチャットの連投対策 (2026-12-16)。スローモードと同文連投の判定 (純関数)。

/** 配信者が選べるスローモード (秒)。0 = オフ。 */
export const LIVE_SLOW_MODE_OPTIONS = [0, 3, 5, 10, 30, 60] as const;

/** 不正値は 0 (オフ) に丸める。 */
export function normalizeSlowMode(value: unknown): number {
  const n = typeof value === "string" ? Number(value) : value;
  return typeof n === "number" && (LIVE_SLOW_MODE_OPTIONS as readonly number[]).includes(n) ? n : 0;
}

/** 次に送れるまでの残り秒 (切り上げ)。送れるなら 0。 */
export function slowModeWaitSeconds(lastAt: Date | number | null | undefined, now: Date | number, slowSec: number): number {
  if (!slowSec || slowSec <= 0 || lastAt == null) return 0;
  const elapsed = (+now) - (+lastAt);
  if (!Number.isFinite(elapsed)) return 0;
  const remainMs = slowSec * 1000 - elapsed;
  return remainMs > 0 ? Math.ceil(remainMs / 1000) : 0;
}

/** 空白と全半角の揺れをならして同文判定に使う。 */
export function normalizeChatForCompare(text: string): string {
  return text.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
}

/** 直前の自分のコメントと同じ内容を一定時間内に送っていないか (既定15秒)。 */
export function isDuplicateChat(
  last: { content: string; createdAt: Date | number } | null | undefined,
  content: string,
  now: Date | number,
  windowMs = 15_000,
): boolean {
  if (!last) return false;
  if ((+now) - (+last.createdAt) > windowMs) return false;
  return normalizeChatForCompare(last.content) === normalizeChatForCompare(content);
}
