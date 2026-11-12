// サーバーの安全設定 (B-14): 認証レベルとブロックワード。
// Discord と同じ考え方だが、メール認証機能がないため「低」はアカウント作成からの
// 経過時間で代用する（各レベルの条件は下の VERIFICATION_LEVELS を参照）。
export type VerificationLevel = "none" | "low" | "medium" | "high" | "very_high";

export const VERIFICATION_LEVELS: { value: VerificationLevel; label: string; desc: string }[] = [
  { value: "none", label: "制限なし", desc: "誰でもメッセージを送信できます。" },
  { value: "low", label: "低", desc: "アカウント作成から5分以上経ったメンバーのみ送信できます。" },
  { value: "medium", label: "中", desc: "アカウント作成から1日以上経ったメンバーのみ送信できます。" },
  { value: "high", label: "高", desc: "アカウント作成から1日以上、かつサーバー参加から10分以上経ったメンバーのみ送信できます。" },
  { value: "very_high", label: "最高", desc: "アカウント作成から7日以上、かつサーバー参加から1日以上経ったメンバーのみ送信できます。" },
];

const DAY = 24 * 60 * 60 * 1000;
const MINUTE = 60 * 1000;

export function verificationRequirement(level: string): { accountAgeMs: number; memberAgeMs: number } {
  switch (level) {
    case "low": return { accountAgeMs: 5 * MINUTE, memberAgeMs: 0 };
    case "medium": return { accountAgeMs: DAY, memberAgeMs: 0 };
    case "high": return { accountAgeMs: DAY, memberAgeMs: 10 * MINUTE };
    case "very_high": return { accountAgeMs: 7 * DAY, memberAgeMs: DAY };
    default: return { accountAgeMs: 0, memberAgeMs: 0 };
  }
}

function formatDuration(ms: number): string {
  if (ms % DAY === 0) return `${ms / DAY}日`;
  if (ms % (60 * MINUTE) === 0) return `${ms / (60 * MINUTE)}時間`;
  return `${ms / MINUTE}分`;
}

export function checkVerificationLevel(
  level: string,
  accountCreatedAt: Date | string,
  memberJoinedAt: Date | string
): { ok: boolean; reason?: string } {
  const req = verificationRequirement(level);
  const now = Date.now();
  if (now - new Date(accountCreatedAt).getTime() < req.accountAgeMs) {
    return { ok: false, reason: `このサーバーでは、アカウント作成から${formatDuration(req.accountAgeMs)}以上経っていないとメッセージを送信できません` };
  }
  if (now - new Date(memberJoinedAt).getTime() < req.memberAgeMs) {
    return { ok: false, reason: `このサーバーでは、参加から${formatDuration(req.memberAgeMs)}以上経っていないとメッセージを送信できません` };
  }
  return { ok: true };
}

// ブロックワードに一致する語があればそれを返す（一致した語は画面に出さない）。
export function findBlockedWord(content: string, blockedWords: string[] | null | undefined): string | null {
  if (!blockedWords?.length || !content) return null;
  const lower = content.toLowerCase();
  for (const w of blockedWords) {
    const word = w.trim().toLowerCase();
    if (word && lower.includes(word)) return w;
  }
  return null;
}
