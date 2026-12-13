// 2026-12-12 連続スイープ 2341 #23: 改名で手放した旧 username を
// 30日間予約し、第三者が即時再利用してなりすますのを防ぐ。
// UsernameReservation テーブル (migration
// 20261212235900_username_reservation) を生 SQL で読み書きする。
// マイグレーション未適用の間はテーブルが無く例外になるため、その
// 場合は予約なしとして通す (progressMigratedAt と同じベストエフォート
// 方式。デプロイ時の migrate deploy 後は自動で有効になる)。
import { prisma } from "./prisma";

export const USERNAME_RESERVATION_DAYS = 30;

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
 * 旧 username を予約する。改名トランザクションの外で呼ぶこと
 * (テーブル未着地時の SQL エラーが Tx 全体を abort させないため)。
 */
export async function reserveOldUsername(username: string, userId: string): Promise<boolean> {
  const expiresAt = new Date(Date.now() + USERNAME_RESERVATION_DAYS * 24 * 60 * 60_000);
  try {
    await prisma.$executeRaw`
      INSERT INTO "UsernameReservation" (username, "userId", "expiresAt", "createdAt")
      VALUES (${username}, ${userId}, ${expiresAt}, NOW())
      ON CONFLICT (username) DO UPDATE
        SET "userId" = EXCLUDED."userId", "expiresAt" = EXCLUDED."expiresAt"`;
    return true;
  } catch {
    // テーブル未着地など。改名自体は止めない。成否は呼び出し側が
    // 応答に含められるよう boolean で返す (1541 #34)。
    return false;
  }
}
