import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdminSession } from "@/lib/requireAdmin";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import {
  GuestRecoveryConflictError,
  isRetryableGuestRecoveryError,
  lockGuestRecoveryKeys,
  mergeGuestRatingsInTx,
  withGuestRecoveryRetry,
} from "@/lib/tetrisGuestRecovery";

// 管理者用: テトリス・ゲスト戦闘力の救済申請 (2026-12-18)。
// GET  → { pending, recent } (審査待ち古い順50件 + 直近の処理済み20件。
//        判断材料として旧・新ゲスト行の現在値も付ける)
// POST { id, action:"approve"|"reject" }
//        approve は統合 (src/lib/tetrisGuestRecovery.ts) を実行して
//        status="done"、reject は status="rejected" にする。
// 管理者判定は他の admin API と同じ requireAdminSession (DB の
// isAdmin を毎回再確認)。

function guestSummary(
  row: {
    displayName: string;
    rating: number;
    wins: number;
    losses: number;
    peak: number;
    updatedAt: Date;
  } | null,
) {
  if (!row) return null;
  return {
    displayName: row.displayName,
    rating: row.rating,
    wins: row.wins,
    losses: row.losses,
    peak: row.peak,
    updatedAt: row.updatedAt,
  };
}

export async function GET() {
  if (!(await requireAdminSession())) {
    return NextResponse.json({ error: "管理者専用です" }, { status: 403 });
  }
  const [pending, recent] = await Promise.all([
    prisma.tetrisGuestRecoveryRequest.findMany({
      where: { status: "pending" },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: 50,
    }),
    prisma.tetrisGuestRecoveryRequest.findMany({
      where: { status: { not: "pending" } },
      orderBy: [{ resolvedAt: "desc" }, { createdAt: "desc" }],
      take: 20,
    }),
  ]);

  // 審査判断用に旧・新ゲスト行の現在値を引く (ハッシュ自体は返さない)。
  const hashes = Array.from(
    new Set(pending.flatMap((r) => [r.oldGuestKeyHash, r.newGuestKeyHash])),
  );
  const rows = hashes.length
    ? await prisma.tetrisGuestRating.findMany({
        where: { guestKeyHash: { in: hashes } },
      })
    : [];
  const byHash = new Map(rows.map((r) => [r.guestKeyHash, r]));

  return NextResponse.json({
    pending: pending.map((r) => ({
      id: r.id,
      oldDisplayName: r.oldDisplayName,
      createdAt: r.createdAt,
      oldGuest: guestSummary(byHash.get(r.oldGuestKeyHash) ?? null),
      newGuest: guestSummary(byHash.get(r.newGuestKeyHash) ?? null),
    })),
    recent: recent.map((r) => ({
      id: r.id,
      oldDisplayName: r.oldDisplayName,
      status: r.status,
      autoApproved: r.autoApproved,
      createdAt: r.createdAt,
      resolvedAt: r.resolvedAt,
    })),
  });
}

type ResolveOutcome =
  | { kind: "done"; rating: number; displayName: string }
  | { kind: "rejected" }
  | { kind: "not-found" }
  | { kind: "already-resolved" }
  | { kind: "old-not-found" };

async function attemptApprove(
  id: string,
  adminUserId: string,
): Promise<ResolveOutcome> {
  const preliminary = await prisma.tetrisGuestRecoveryRequest.findUnique({
    where: { id },
    select: { oldGuestKeyHash: true, newGuestKeyHash: true },
  });
  if (!preliminary) return { kind: "not-found" };

  return prisma.$transaction(async (tx) => {
    await lockGuestRecoveryKeys(tx, [
      preliminary.oldGuestKeyHash,
      preliminary.newGuestKeyHash,
    ]);
    const request = await tx.tetrisGuestRecoveryRequest.findUnique({
      where: { id },
    });
    if (!request) return { kind: "not-found" };
    if (request.status !== "pending") return { kind: "already-resolved" };

    const result = await mergeGuestRatingsInTx(
      tx,
      request.oldGuestKeyHash,
      request.newGuestKeyHash,
    );
    const resolvedAt = new Date();
    if (!result.ok) {
      // 旧行が既に無い (統合済み・削除済み) 申請は審査不能なので
      // 却下として閉じる。二重統合は起きない。
      await tx.tetrisGuestRecoveryRequest.update({
        where: { id },
        data: { status: "rejected", resolvedAt, resolvedBy: adminUserId },
      });
      return { kind: "old-not-found" };
    }
    const updated = await tx.tetrisGuestRecoveryRequest.updateMany({
      where: { id, status: "pending" },
      data: {
        status: "done",
        autoApproved: false,
        resolvedAt,
        resolvedBy: adminUserId,
      },
    });
    if (updated.count !== 1) throw new GuestRecoveryConflictError();
    return {
      kind: "done",
      rating: result.merged.rating,
      displayName: result.merged.displayName,
    };
  });
}

export async function POST(req: Request) {
  const session = await requireAdminSession();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "管理者専用です" }, { status: 403 });
  }
  let body: unknown;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) {
      return NextResponse.json({ error: "リクエストが大きすぎます" }, { status: 413 });
    }
    throw e;
  }
  const id =
    body && typeof body === "object" ? (body as { id?: unknown }).id : undefined;
  const action =
    body && typeof body === "object"
      ? (body as { action?: unknown }).action
      : undefined;
  if (typeof id !== "string" || !id || (action !== "approve" && action !== "reject")) {
    return NextResponse.json({ error: "申請IDと操作を指定してください" }, { status: 400 });
  }

  try {
    if (action === "reject") {
      const existing = await prisma.tetrisGuestRecoveryRequest.findUnique({
        where: { id },
        select: { status: true },
      });
      if (!existing) {
        return NextResponse.json({ error: "申請が見つかりません" }, { status: 404 });
      }
      const updated = await prisma.tetrisGuestRecoveryRequest.updateMany({
        where: { id, status: "pending" },
        data: {
          status: "rejected",
          resolvedAt: new Date(),
          resolvedBy: session.user.id,
        },
      });
      if (updated.count !== 1) {
        return NextResponse.json({ error: "処理済みの申請です" }, { status: 409 });
      }
      return NextResponse.json({ ok: true, status: "rejected" });
    }

    const outcome = await withGuestRecoveryRetry(() =>
      attemptApprove(id, session.user.id),
    );
    switch (outcome.kind) {
      case "done":
        return NextResponse.json({
          ok: true,
          status: "done",
          rating: outcome.rating,
          displayName: outcome.displayName,
        });
      case "not-found":
        return NextResponse.json({ error: "申請が見つかりません" }, { status: 404 });
      case "already-resolved":
        return NextResponse.json({ error: "処理済みの申請です" }, { status: 409 });
      case "old-not-found":
        return NextResponse.json(
          { error: "旧ゲストの戦績が見つからないため申請を閉じました" },
          { status: 409 },
        );
      case "rejected":
        return NextResponse.json({ ok: true, status: "rejected" });
    }
  } catch (err) {
    if (isRetryableGuestRecoveryError(err)) {
      return NextResponse.json(
        { error: "競合が発生しました。もう一度お試しください" },
        { status: 409 },
      );
    }
    console.error(
      "[admin/tetris-guest-recovery] resolve failed",
      err instanceof Error ? err.message : String(err),
    );
    return NextResponse.json({ error: "処理に失敗しました" }, { status: 503 });
  }
}
