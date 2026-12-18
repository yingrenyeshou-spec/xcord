import { NextResponse } from "next/server";
import { createHash } from "crypto";
import { prisma } from "@/lib/prisma";
import { getClientIp } from "@/lib/clientIp";
import { isRateLimited } from "@/lib/rateLimit";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import {
  corsPreflightResponse,
  resolveUserId,
  withCors,
} from "@/lib/tetrisStandaloneAuth";
import {
  decideTetrisGuestClaim,
  type TetrisGuestClaimDecision,
} from "@/lib/tetrisGuestClaim";

// テトリス・ゲスト戦闘力の引き継ぎ (2026-12-18)。
// POST { guestId } (要ログイン: セッション Cookie → Bearer)
//   → { ok:true, claimed:true, rating }            引き継ぎ成功
//   → { ok:true, claimed:false, reason:"no-guest-rating" }
//        ゲスト行なし / 戦績ゼロ。1回限り枠は消費しない
//   → 409 { ok:false, reason:"already-claimed" }   引き継ぎ済み
//   → 409 { ok:false, reason:"account-has-rating" }
//        アカウントに既に戦績あり (強いゲストの後付け防止)。枠は不消費
//   → 400 { ok:false, reason:"invalid-guest-id" }  形式不正
//   → 401 { ok:false, reason:"unauthorized" }      未認証
// 判定表は src/lib/tetrisGuestClaim.ts (純関数)。
// guestId は秘密なので生値は保存・ログ出力せず、sha256 ハッシュで
// TetrisGuestRating を引く (server.js の tetrisGuestKeyHash と同じ)。
// 成功時はゲスト行を削除するため、同じ guestId の再送は
// no-guest-rating (ok:true) になり実質冪等。

const CORS_METHODS = "POST, OPTIONS";
const GUEST_ID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;
// 同時 claim・同時の試合結果反映と競合したら読み直して再判定する。
const MAX_ATTEMPTS = 3;

export async function OPTIONS(req: Request) {
  return corsPreflightResponse(req, CORS_METHODS);
}

/** 競合でトランザクションを巻き戻して再試行させるための内部例外。 */
class ClaimConflictError extends Error {}

function isRetryableClaimError(err: unknown): boolean {
  if (err instanceof ClaimConflictError) return true;
  // P2002: アカウント行の同時作成で userId unique に当たった。
  // P2034: トランザクション競合 (書き込み競合・デッドロック)。
  const code = (err as { code?: unknown } | null)?.code;
  return code === "P2002" || code === "P2034";
}

type ClaimOutcome =
  | { decision: TetrisGuestClaimDecision }
  | { decision: { kind: "claimed"; rating: number } };

async function attemptClaim(
  userId: string,
  guestKeyHash: string,
): Promise<ClaimOutcome> {
  return prisma.$transaction(async (tx) => {
    const [guest, account] = await Promise.all([
      tx.tetrisGuestRating.findUnique({ where: { guestKeyHash } }),
      tx.tetrisRating.findUnique({ where: { userId } }),
    ]);
    const decision = decideTetrisGuestClaim(guest, account);
    if (decision.kind !== "claim" || !guest) return { decision };

    // ゲスト行を「読んだ戦績のまま」条件付きで消す。同時 claim の
    // 相手が先に消した / 試合結果で戦績が動いた場合は count 0 に
    // なり、巻き戻して読み直す (二重移行・古い戦績の移行を防ぐ)。
    const deleted = await tx.tetrisGuestRating.deleteMany({
      where: {
        guestKeyHash,
        rating: guest.rating,
        wins: guest.wins,
        losses: guest.losses,
        peak: guest.peak,
        streak: guest.streak,
        bestStreak: guest.bestStreak,
      },
    });
    if (deleted.count !== 1) throw new ClaimConflictError();

    const claimedAt = new Date();
    const transferred = {
      rating: guest.rating,
      wins: guest.wins,
      losses: guest.losses,
      peak: guest.peak,
      streak: guest.streak,
      bestStreak: guest.bestStreak,
      guestClaimedAt: claimedAt,
    };
    if (account) {
      // 未 claim かつ戦績ゼロのままであることを条件に更新する。
      // 同時 claim / 試合結果が先に入っていたら count 0 → 巻き戻し
      // (ゲスト行も復活する) して再判定する。
      const updated = await tx.tetrisRating.updateMany({
        where: { userId, guestClaimedAt: null, wins: 0, losses: 0 },
        data: transferred,
      });
      if (updated.count !== 1) throw new ClaimConflictError();
    } else {
      // 行が無い場合は作成。同時作成は userId unique (P2002) で
      // 巻き戻り、再試行で既存行として再判定される。
      await tx.tetrisRating.create({ data: { userId, ...transferred } });
    }
    return { decision: { kind: "claimed", rating: guest.rating } };
  });
}

export async function POST(req: Request) {
  const respond = (body: unknown, status: number) =>
    withCors(
      NextResponse.json(body, {
        status,
        headers: { "Cache-Control": "no-store" },
      }),
      req,
      CORS_METHODS,
    );

  // guestId の総当たり・連打を IP とアカウントの両方で間引く。
  if (isRateLimited(`tetris-claim-guest:ip:${getClientIp(req.headers)}`, 60, 60_000)) {
    return respond({ ok: false, reason: "rate-limited" }, 429);
  }

  const userId = await resolveUserId(req);
  if (!userId) {
    return respond({ ok: false, reason: "unauthorized" }, 401);
  }
  if (isRateLimited(`tetris-claim-guest:user:${userId}`, 10, 60_000)) {
    return respond({ ok: false, reason: "rate-limited" }, 429);
  }

  let body: unknown;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) {
      return respond({ ok: false, reason: "payload-too-large" }, 413);
    }
    throw e;
  }
  const rawGuestId =
    body && typeof body === "object"
      ? (body as { guestId?: unknown }).guestId
      : undefined;
  if (typeof rawGuestId !== "string" || !GUEST_ID_PATTERN.test(rawGuestId)) {
    return respond({ ok: false, reason: "invalid-guest-id" }, 400);
  }
  const guestKeyHash = createHash("sha256").update(rawGuestId).digest("hex");

  try {
    let outcome: ClaimOutcome | null = null;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      try {
        outcome = await attemptClaim(userId, guestKeyHash);
        break;
      } catch (err) {
        if (!isRetryableClaimError(err) || attempt === MAX_ATTEMPTS - 1) {
          throw err;
        }
      }
    }
    if (!outcome) throw new ClaimConflictError();

    switch (outcome.decision.kind) {
      case "claimed":
        return respond(
          { ok: true, claimed: true, rating: outcome.decision.rating },
          200,
        );
      case "no-guest-rating":
        return respond({ ok: true, claimed: false, reason: "no-guest-rating" }, 200);
      case "already-claimed":
        return respond({ ok: false, reason: "already-claimed" }, 409);
      case "account-has-rating":
        return respond({ ok: false, reason: "account-has-rating" }, 409);
      case "claim":
        // attemptClaim は claim 判定のまま返らない (移行するか競合で
        // 例外になる)。ここに来たら競合として扱う。
        return respond({ ok: false, reason: "conflict" }, 409);
    }
  } catch (err) {
    if (isRetryableClaimError(err)) {
      // 再試行しても競合が解けない場合。状態は巻き戻し済みで
      // どちらにも移行していないので、クライアント再送でよい。
      return respond({ ok: false, reason: "conflict" }, 409);
    }
    console.error(
      "[tetris-standalone/claim-guest] claim failed",
      err instanceof Error ? err.message : String(err),
    );
    return respond({ ok: false, reason: "claim-failed" }, 503);
  }
}
