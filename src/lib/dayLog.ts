// 今ログ (2026-12-14 ユーザー指示「BDRとか。セットログみたいなの」)。
// BDR = BeReal (1日1回ランダムな時刻に通知、前後カメラ同時・加工なし、
// 投稿しないと友達の今日が見えない) と setlog (約2秒の動画を小さい
// ルームで1時間ごとに共有し、1日のVlogとして並ぶ) を xcord 内に統合する。
// ストーリーズ (24hで消える公開寄り) / 投稿 (タイムライン) / DM とは別:
// ルーム内だけ・時間枠ごと・残る記録、が差分。
//
// 時刻はすべて JST 基準 (ユーザーは Asia/Tokyo)。DB には UTC の DateTime を
// 保存し、枠 (slot) と日付キーだけ JST で切る。

export const LOG_ROOM_MAX_MEMBERS = 20;
export const LOG_CLIP_MAX_CAPTION = 60;
export const BDR_ON_TIME_WINDOW_MS = 2 * 60_000;

const JST_OFFSET_MS = 9 * 60 * 60_000;

/** JST の日付キー "YYYY-MM-DD" */
export function jstDayKey(date: Date): string {
  const j = new Date(date.getTime() + JST_OFFSET_MS);
  const y = j.getUTCFullYear();
  const m = String(j.getUTCMonth() + 1).padStart(2, "0");
  const d = String(j.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** JST のその日の 0:00 を UTC Date で返す */
export function jstDayStart(dayKey: string): Date {
  const [y, m, d] = dayKey.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d) - JST_OFFSET_MS);
}

export function isValidDayKey(v: unknown): v is string {
  return typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(jstDayStart(v).getTime());
}

/** その時刻が属する JST 1時間枠の開始 (UTC Date) */
export function jstHourSlot(date: Date): Date {
  const j = new Date(date.getTime() + JST_OFFSET_MS);
  j.setUTCMinutes(0, 0, 0);
  return new Date(j.getTime() - JST_OFFSET_MS);
}

/** JST の時 (0-23) */
export function jstHour(date: Date): number {
  return new Date(date.getTime() + JST_OFFSET_MS).getUTCHours();
}

// BDR の合図時刻: 日付キーから決定的に決まる (全員同じ時刻)。
// 9:00〜21:59 JST のどこか。サーバー再起動・複数インスタンスでも一致する。
export function bdrPromptAt(dayKey: string): Date {
  let h = 2166136261;
  const seed = `xcord-bdr:${dayKey}`;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const minutes = 9 * 60 + ((h >>> 0) % (13 * 60)); // 9:00-21:59
  return new Date(jstDayStart(dayKey).getTime() + minutes * 60_000);
}

export function bdrIsLate(promptAt: Date, postedAt: Date): boolean {
  return postedAt.getTime() - promptAt.getTime() > BDR_ON_TIME_WINDOW_MS;
}

/** 招待コード (紛らわしい文字を除く 8 文字) */
export function newInviteCode(rand: () => number = Math.random): string {
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  let out = "";
  for (let i = 0; i < 8; i++) out += alphabet[Math.floor(rand() * alphabet.length)];
  return out;
}

export const logMemberSelect = {
  id: true, username: true, displayName: true, avatarUrl: true, isVerified: true,
} as const;
