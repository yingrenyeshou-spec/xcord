// 2026-12-12 連続スイープ 2341 #23: 改名で手放した旧 username を
// 30日間予約し、第三者が即時再利用してなりすますのを防ぐ。
// UsernameReservation テーブル (migration
// 20261212235900_username_reservation) を生 SQL で読み書きする。
// マイグレーション未適用の間はテーブルが無く例外になるため、その
// 場合は予約なしとして通す (progressMigratedAt と同じベストエフォート
// 方式。デプロイ時の migrate deploy 後は自動で有効になる)。
import { prisma } from "./prisma";

export const USERNAME_RESERVATION_DAYS = 30;
// 2026-12-14 連続スイープ 2341 #2: アカウント削除時の現在 username の
// 予約期間。削除直後の第三者による再登録 (なりすまし＋本人の復旧不能)
// を防ぎ、本人の復旧 (restore は本人の予約を通す) の猶予にする。
export const DELETED_USERNAME_RESERVATION_DAYS = 7;

/** username が他ユーザーに予約されているか (期限切れ・本人の予約は除く)。 */
export async function isUsernameReservedForOther(
  username: string,
  userId?: string | null
): Promise<boolean> {
  try {
    const rows = await prisma.$queryRaw<Array<{ userId: string }>>`
      SELECT "userId" FROM "UsernameReservation"
      WHERE username = ${username} AND "expiresAt" > NOW()`;
    if (rows.length === 0) return false;
    return !userId || rows[0].userId !== userId;
  } catch {
    return false;
  }
}

/**
 * username を指定日数予約する。トランザクションの外で呼ぶこと
 * (テーブル未着地時の SQL エラーが Tx 全体を abort させないため)。
 * 2026-12-14 連続スイープ 2341 #2: 他ユーザーの未期限切れ予約は
 * 上書きで奪わない (WHERE 条件)。本人の既存予約は期限を短くしない
 * (GREATEST)。実際に書けなかった場合は false を返す。
 */
export async function reserveUsername(username: string, userId: string, days: number): Promise<boolean> {
  const expiresAt = new Date(Date.now() + days * 24 * 60 * 60_000);
  try {
    const affected = await prisma.$executeRaw`
      INSERT INTO "UsernameReservation" (username, "userId", "expiresAt", "createdAt")
      VALUES (${username}, ${userId}, ${expiresAt}, NOW())
      ON CONFLICT (username) DO UPDATE
        SET "userId" = EXCLUDED."userId",
            "expiresAt" = GREATEST("UsernameReservation"."expiresAt", EXCLUDED."expiresAt")
        WHERE "UsernameReservation"."expiresAt" <= NOW()
           OR "UsernameReservation"."userId" = EXCLUDED."userId"`;
    return affected > 0;
  } catch {
    // テーブル未着地など。呼び出し側の操作自体は止めない。成否は
    // 呼び出し側が応答に含められるよう boolean で返す (1541 #34)。
    return false;
  }
}

/** 改名で手放した旧 username を 30 日予約する。 */
export async function reserveOldUsername(username: string, userId: string): Promise<boolean> {
  return reserveUsername(username, userId, USERNAME_RESERVATION_DAYS);
}

/** アカウント削除時の現在 username を本人 userId で 7 日予約する (#2)。 */
export async function reserveDeletedUsername(username: string, userId: string): Promise<boolean> {
  return reserveUsername(username, userId, DELETED_USERNAME_RESERVATION_DAYS);
}
