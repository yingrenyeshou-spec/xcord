import { NextResponse } from "next/server";
import { createHash } from "crypto";
import { prisma } from "@/lib/prisma";
import { getClientIp } from "@/lib/clientIp";
import { isRateLimited } from "@/lib/rateLimit";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import {
  normalizeGuestNameKey,
  sanitizeGuestName,
} from "@/lib/guestName";
import {
  corsPreflightResponse,
  withCors,
} from "@/lib/tetrisStandaloneAuth";
import {
  GuestRecoveryConflictError,
  isRetryableGuestRecoveryError,
  lockGuestRecoveryKeys,
  mergeGuestRatingsInTx,
  shouldAutoApproveGuestRecovery,
  withGuestRecoveryRetry,
} from "@/lib/tetrisGuestRecovery";

// テトリス・ゲスト戦闘力の救済申請 (2026-12-18)。
// POST { oldName, guestId } (認証不要。guestId は現在のゲストの秘密ID)
//   → { ok:true, status:"done", autoApproved:true, rating, displayName }
//        旧行が14日以上未使用 かつ rating < 1900 なら即統合
//   → { ok:true, status:"pending", requestId }
//        それ以外は管理者審査待ちとして保存 (同一ゲストの pending は
//        1件まで。重複申請は既存の申請を返す)
//   → { ok:false, reason:"not-found" }   旧名のゲスト行が無い
//   → { ok:false, reason:"same-guest" }  旧行が現在の guestId 自身
//   → 400 { ok:false, reason:"invalid-guest-id" | "invalid-name" }
// 統合ルール・悪用防止は src/lib/tetrisGuestRecovery.ts 参照。
// guestId の生値は保存・ログ出力せず sha256 ハッシュだけを使う。

const CORS_METHODS = "POST, OPTIONS";
const GUEST_ID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;

export async function OPTIONS(req: Request) {
  return corsPreflightResponse(req, CORS_METHODS);
}

type RecoverOutcome =
  | { kind: "not-found" }
  | { kind: "same-guest" }
  | { kind: "pending"; requestId: string }
  | { kind: "done"; requestId: string; rating: number; displayName: string };

async function attemptRecover(
  nameKey: string,
  newGuestKeyHash: string,
): Promise<RecoverOutcome> {
  // 旧行のハッシュを先に引いて、トランザクションのロック対象を決める。
  const preliminary = await prisma.tetrisGuestRating.findUnique({
    where: { nameKey },
    select: { guestKeyHash: true },
  });
  if (!preliminary) return { kind: "not-found" };
  const oldGuestKeyHash = preliminary.guestKeyHash;
  if (oldGuestKeyHash === newGuestKeyHash) return { kind: "same-guest" };

  return prisma.$transaction(async (tx) => {
    await lockGuestRecoveryKeys(tx, [oldGuestKeyHash, newGuestKeyHash]);
    // ロック後に読み直す (同時統合で旧行が消えた / 名前が移った場合は
    // not-found として扱い、別人の行を掴まない)。
    const oldRow = await tx.tetrisGuestRating.findUnique({
      where: { guestKeyHash: oldGuestKeyHash },
    });
    if (!oldRow || oldRow.nameKey !== nameKey) return { kind: "not-found" };

    const existingPending = await tx.tetrisGuestRecoveryRequest.findFirst({
      where: { newGuestKeyHash, status: "pending" },
      orderBy: { createdAt: "asc" },
    });
    const autoApprove = shouldAutoApproveGuestRecovery(oldRow, new Date());

    if (existingPending && existingPending.oldGuestKeyHash !== oldGuestKeyHash) {
      // 同一ゲストの pending は1件まで。別の旧名の申請は既存を返す。
      return { kind: "pending", requestId: existingPending.id };
    }
    if (!autoApprove) {
      if (existingPending) {
        return { kind: "pending", requestId: existingPending.id };
      }
      const created = await tx.tetrisGuestRecoveryRequest.create({
        data: {
          oldGuestKeyHash,
          newGuestKeyHash,
          oldDisplayName: oldRow.displayName,
          status: "pending",
        },
      });
      return { kind: "pending", requestId: created.id };
    }

    // 自動承認: 統合と申請記録を同じトランザクションで行う。
    const result = await mergeGuestRatingsInTx(tx, oldGuestKeyHash, newGuestKeyHash);
    if (!result.ok) {
      // ロック下で読み直した直後なので通常起きない。競合として再試行。
      throw new GuestRecoveryConflictError();
    }
    const resolvedAt = new Date();
    const request = existingPending
      ? await tx.tetrisGuestRecoveryRequest.update({
          where: { id: existingPending.id },
          data: { status: "done", autoApproved: true, resolvedAt, resolvedBy: null },
        })
      : await tx.tetrisGuestRecoveryRequest.create({
          data: {
            oldGuestKeyHash,
            newGuestKeyHash,
            oldDisplayName: oldRow.displayName,
            status: "done",
            autoApproved: true,
            resolvedAt,
          },
        });
    return {
      kind: "done",
      requestId: request.id,
      rating: result.merged.rating,
      displayName: result.merged.displayName,
    };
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

  // 未認証で名前の存在を引けるため、guest-name より厳しめに間引く。
  if (isRateLimited(`tetris-recover-guest:ip:${getClientIp(req.headers)}`, 20, 60_000)) {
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
  const rawOldName =
    body && typeof body === "object"
      ? (body as { oldName?: unknown }).oldName
      : undefined;
  const rawGuestId =
    body && typeof body === "object"
      ? (body as { guestId?: unknown }).guestId
      : undefined;
  if (typeof rawGuestId !== "string" || !GUEST_ID_PATTERN.test(rawGuestId)) {
    return respond({ ok: false, reason: "invalid-guest-id" }, 400);
  }
  // 名前正規化は guestName.ts (server.js と同じ) に合わせる。
  // 巨大文字列は正規化前に弾く (checkGuestName と同じ上限)。
  if (typeof rawOldName !== "string" || rawOldName.length > 64) {
    return respond({ ok: false, reason: "invalid-name" }, 400);
  }
  const nameKey = normalizeGuestNameKey(sanitizeGuestName(rawOldName));
  if (!nameKey) {
    return respond({ ok: false, reason: "invalid-name" }, 400);
  }
  const newGuestKeyHash = createHash("sha256").update(rawGuestId).digest("hex");
  if (
    isRateLimited(`tetris-recover-guest:guest:${newGuestKeyHash.slice(0, 16)}`, 5, 60_000)
  ) {
    return respond({ ok: false, reason: "rate-limited" }, 429);
  }

  try {
    const outcome = await withGuestRecoveryRetry(() =>
      attemptRecover(nameKey, newGuestKeyHash),
    );
    switch (outcome.kind) {
      case "not-found":
        return respond({ ok: false, reason: "not-found" }, 200);
      case "same-guest":
        return respond({ ok: false, reason: "same-guest" }, 200);
      case "pending":
        return respond(
          { ok: true, status: "pending", requestId: outcome.requestId },
          200,
        );
      case "done":
        return respond(
          {
            ok: true,
            status: "done",
            autoApproved: true,
            requestId: outcome.requestId,
            rating: outcome.rating,
            displayName: outcome.displayName,
          },
          200,
        );
    }
  } catch (err) {
    if (isRetryableGuestRecoveryError(err)) {
      return respond({ ok: false, reason: "conflict" }, 409);
    }
    console.error(
      "[tetris-standalone/recover-guest] recovery failed",
      err instanceof Error ? err.message : String(err),
    );
    return respond({ ok: false, reason: "recovery-failed" }, 503);
  }
}
