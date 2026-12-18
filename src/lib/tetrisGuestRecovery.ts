// テトリス・ゲスト戦闘力の救済 (旧ゲスト → 現在のゲスト統合) (2026-12-18)。
//
// 旧 guestId を失って新規ゲストになった人が、旧ゲスト名を申告して
// 旧戦績を現在のゲスト行へ統合してもらうための判定・統合計算・
// トランザクション実行をまとめる。入口は
// POST /api/tetris-standalone/recover-guest (自動承認 or 審査申請) と
// 管理者の POST /api/admin/tetris-guest-recovery (手動承認)。
//
// 悪用防止の考え方:
// - 名前だけが申告材料なので、最近使われた旧行・高戦闘力の旧行は
//   自動では渡さず管理者審査 (pending) に回す。自動承認は
//   「14日以上未使用 かつ rating < 1900」の旧行だけ。
// - 統合は複製ではなく移動: 旧行は削除され、残るのは現在の
//   guestId の行だけ。rating/peak は合算せず max (稼ぎ防止)、
//   wins/losses のみ合算、streak は 0 に戻す。
// - 表示名・nameKey は旧ゲストのものを移すため、旧名の重複で
//   弾かれていた本人はそのまま旧名を使えるようになる。

import { prisma } from "./prisma";

/** 自動承認: 旧行がこの期間以上使われていないこと。 */
export const GUEST_RECOVERY_AUTO_IDLE_MS = 14 * 24 * 60 * 60 * 1000;
/** 自動承認: 旧 rating がこの値未満であること (以上は管理者審査)。 */
export const GUEST_RECOVERY_AUTO_RATING_LIMIT = 1900;

export interface TetrisGuestRatingLike {
  guestKeyHash: string;
  displayName: string;
  nameKey: string;
  rating: number;
  wins: number;
  losses: number;
  peak: number;
  streak: number;
  bestStreak: number;
  dailyGainDate: string | null;
  dailyGainToday: number;
  lastIpHash: string | null;
  updatedAt: Date;
}

/** 自動承認してよい旧行か (14日以上未使用 かつ rating < 1900)。 */
export function shouldAutoApproveGuestRecovery(
  oldRow: Pick<TetrisGuestRatingLike, "rating" | "updatedAt">,
  now: Date,
): boolean {
  if (oldRow.rating >= GUEST_RECOVERY_AUTO_RATING_LIMIT) return false;
  return now.getTime() - oldRow.updatedAt.getTime() >= GUEST_RECOVERY_AUTO_IDLE_MS;
}

export interface MergedTetrisGuestRating {
  displayName: string;
  nameKey: string;
  rating: number;
  wins: number;
  losses: number;
  peak: number;
  streak: number;
  bestStreak: number;
  dailyGainDate: string | null;
  dailyGainToday: number;
  lastIpHash: string | null;
}

/**
 * 統合後の戦績を計算する (純関数)。
 * rating/peak/bestStreak は max、wins/losses は合算、streak は 0、
 * 表示名・nameKey は旧ゲストのもの。dailyGain は新しい日付側を採用し
 * 同日なら大きい方 (統合で1日ゲイン上限をリセットさせない)。
 * 新行が無ければ旧行の値がそのまま移る。
 */
export function mergeTetrisGuestRatings(
  oldRow: TetrisGuestRatingLike,
  newRow: TetrisGuestRatingLike | null,
): MergedTetrisGuestRating {
  if (!newRow) {
    return {
      displayName: oldRow.displayName,
      nameKey: oldRow.nameKey,
      rating: oldRow.rating,
      wins: oldRow.wins,
      losses: oldRow.losses,
      peak: oldRow.peak,
      streak: 0,
      bestStreak: oldRow.bestStreak,
      dailyGainDate: oldRow.dailyGainDate,
      dailyGainToday: oldRow.dailyGainToday,
      lastIpHash: oldRow.lastIpHash,
    };
  }
  let dailyGainDate: string | null;
  let dailyGainToday: number;
  if (oldRow.dailyGainDate && newRow.dailyGainDate) {
    if (oldRow.dailyGainDate === newRow.dailyGainDate) {
      dailyGainDate = oldRow.dailyGainDate;
      dailyGainToday = Math.max(oldRow.dailyGainToday, newRow.dailyGainToday);
    } else if (oldRow.dailyGainDate > newRow.dailyGainDate) {
      dailyGainDate = oldRow.dailyGainDate;
      dailyGainToday = oldRow.dailyGainToday;
    } else {
      dailyGainDate = newRow.dailyGainDate;
      dailyGainToday = newRow.dailyGainToday;
    }
  } else if (oldRow.dailyGainDate) {
    dailyGainDate = oldRow.dailyGainDate;
    dailyGainToday = oldRow.dailyGainToday;
  } else {
    dailyGainDate = newRow.dailyGainDate;
    dailyGainToday = newRow.dailyGainToday;
  }
  return {
    displayName: oldRow.displayName,
    nameKey: oldRow.nameKey,
    rating: Math.max(oldRow.rating, newRow.rating),
    wins: oldRow.wins + newRow.wins,
    losses: oldRow.losses + newRow.losses,
    peak: Math.max(oldRow.peak, newRow.peak),
    streak: 0,
    bestStreak: Math.max(oldRow.bestStreak, newRow.bestStreak),
    dailyGainDate,
    dailyGainToday,
    lastIpHash: newRow.lastIpHash ?? oldRow.lastIpHash,
  };
}

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

/** 競合でトランザクションを巻き戻して再試行させるための内部例外。 */
export class GuestRecoveryConflictError extends Error {}

export function isRetryableGuestRecoveryError(err: unknown): boolean {
  if (err instanceof GuestRecoveryConflictError) return true;
  const code = (err as { code?: unknown } | null)?.code;
  return code === "P2002" || code === "P2034";
}

/** 競合 (同時申請・同時承認・試合結果の同時反映) を読み直して再試行する。 */
export async function withGuestRecoveryRetry<T>(
  attempt: () => Promise<T>,
  maxAttempts = 3,
): Promise<T> {
  let lastError: unknown;
  for (let i = 0; i < maxAttempts; i++) {
    try {
      return await attempt();
    } catch (err) {
      if (!isRetryableGuestRecoveryError(err)) throw err;
      lastError = err;
    }
  }
  throw lastError;
}

/**
 * 旧・新ゲスト行に対する救済処理を直列化する advisory lock。
 * 同じ旧行を複数の新規ゲストが同時に取り合う / 同じ新規ゲストが
 * 複数申請する競合を防ぐ。ロック順序はハッシュ文字列順で固定し、
 * デッドロックを避ける。トランザクション終了で自動解放される。
 */
export async function lockGuestRecoveryKeys(
  tx: Tx,
  guestKeyHashes: string[],
): Promise<void> {
  const keys = Array.from(new Set(guestKeyHashes)).sort();
  for (const key of keys) {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${"tetris-guest-recovery:" + key})::bigint)`;
  }
}

export type GuestRecoveryMergeResult =
  | { ok: true; merged: MergedTetrisGuestRating }
  | { ok: false; reason: "old-not-found" | "same-guest" };

/**
 * 旧ゲスト行を現在のゲスト行へ統合する (呼び出し側のトランザクション内)。
 * 旧行は条件付き削除 (読んだ戦績のままであること) で消し、新行は
 * 条件付き更新 / 作成する。試合結果が同時に反映されて戦績が動いて
 * いたら GuestRecoveryConflictError で巻き戻し、再試行で読み直す。
 * 申請行 (TetrisGuestRecoveryRequest) の記録は呼び出し側が行う。
 */
export async function mergeGuestRatingsInTx(
  tx: Tx,
  oldGuestKeyHash: string,
  newGuestKeyHash: string,
): Promise<GuestRecoveryMergeResult> {
  if (oldGuestKeyHash === newGuestKeyHash) {
    return { ok: false, reason: "same-guest" };
  }
  await lockGuestRecoveryKeys(tx, [oldGuestKeyHash, newGuestKeyHash]);
  const [oldRow, newRow] = await Promise.all([
    tx.tetrisGuestRating.findUnique({ where: { guestKeyHash: oldGuestKeyHash } }),
    tx.tetrisGuestRating.findUnique({ where: { guestKeyHash: newGuestKeyHash } }),
  ]);
  if (!oldRow) return { ok: false, reason: "old-not-found" };
  const merged = mergeTetrisGuestRatings(oldRow, newRow);

  // 旧行を先に消す (nameKey の unique を空けてから新行へ移すため)。
  const deleted = await tx.tetrisGuestRating.deleteMany({
    where: {
      guestKeyHash: oldGuestKeyHash,
      nameKey: oldRow.nameKey,
      rating: oldRow.rating,
      wins: oldRow.wins,
      losses: oldRow.losses,
      peak: oldRow.peak,
      streak: oldRow.streak,
      bestStreak: oldRow.bestStreak,
    },
  });
  if (deleted.count !== 1) throw new GuestRecoveryConflictError();

  if (newRow) {
    const updated = await tx.tetrisGuestRating.updateMany({
      where: {
        guestKeyHash: newGuestKeyHash,
        rating: newRow.rating,
        wins: newRow.wins,
        losses: newRow.losses,
      },
      data: merged,
    });
    if (updated.count !== 1) throw new GuestRecoveryConflictError();
  } else {
    await tx.tetrisGuestRating.create({
      data: { guestKeyHash: newGuestKeyHash, ...merged },
    });
  }
  return { ok: true, merged };
}
