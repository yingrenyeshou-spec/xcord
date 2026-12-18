import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import {
  deleteLiveArchiveObject,
  headLiveArchiveObject,
  listLiveArchiveEgresses,
  liveArchiveStorageReady,
  startLiveArchiveEgress,
  stopLiveArchiveEgress,
} from "@/lib/liveKitServer";

const ACTIVE_ARCHIVE_STATUSES = ["starting", "recording", "processing", "ready"];
export const LIVE_ARCHIVE_STORAGE_NOT_CONFIGURED_MESSAGE = "アーカイブ保存先が未設定です。管理者がアーカイブ専用ストレージを設定してください。";

/** Egress の状態を判定する（webhook の数値/文字列どちらの形式にも対応）。 */
export function classifyLiveArchiveEgress(egressInfo: any): {
  active: boolean;
  complete: boolean;
  failed: boolean;
  failureReason: string | null;
  fileResult: any;
} {
  const rawStatus = egressInfo?.status;
  const status = String(rawStatus ?? "").toUpperCase();
  // LiveKit's EgressStatus protobuf enum is numeric:
  // STARTING=0, ACTIVE=1, ENDING=2, COMPLETE=3, FAILED=4, ABORTED=5, LIMIT_REACHED=6.
  // SDK webhook payloads can expose the numeric enum, so string-only matching is unsafe.
  const numericStatus = Number(rawStatus);
  const hasStatus = rawStatus !== undefined && rawStatus !== null && rawStatus !== "";
  const active = hasStatus && ([0, 1, 2].includes(numericStatus) || status.includes("START") || status.includes("ACTIVE") || status.includes("ENDING"));
  const complete = numericStatus === 3 || status.includes("COMPLETE");
  const terminalFailure =
    [4, 5, 6].includes(numericStatus) ||
    status.includes("FAIL") ||
    status.includes("ABORT") ||
    status.includes("LIMIT");
  const fileResult = Array.isArray(egressInfo?.fileResults)
    ? egressInfo.fileResults.find((file: any) => typeof file?.filename === "string" && file.filename.length > 0)
    : egressInfo?.file && typeof egressInfo.file.filename === "string"
      ? egressInfo.file
      : null;
  const failed = terminalFailure || !!egressInfo?.error || !!fileResult?.error;
  const failureReason = failed
    ? (egressInfo?.error || fileResult?.error || `Egress ended with status ${status || "unknown"}`)
    : null;
  return { active, complete: complete && !failed, failed, failureReason, fileResult };
}

function archiveErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.replace(/[\r\n\t]+/g, " ").slice(0, 480) || "アーカイブ録画に失敗しました";
}

/**
 * Start a room-composite MP4 egress once the room is live.
 * The DB advisory lock prevents duplicate Egress jobs when an OBS webhook and a
 * room-list reconciliation happen at the same time.
 */
export async function ensureLiveArchiveStarted(streamId: string): Promise<void> {
  const initial = await prisma.liveStream.findUnique({
    where: { id: streamId },
    select: {
      id: true, roomName: true, creatorId: true, status: true,
      archiveEnabled: true, archiveStatus: true,
    },
  });
  if (!initial || initial.status !== "live" || !initial.archiveEnabled) return;
  if (ACTIVE_ARCHIVE_STATUSES.includes(initial.archiveStatus)) return;

  if (!liveArchiveStorageReady()) {
    await prisma.liveStream.updateMany({
      where: { id: streamId, status: "live", archiveEnabled: true, archiveStatus: { in: ["waiting", "unavailable"] } },
      data: { archiveStatus: "unavailable", archiveError: LIVE_ARCHIVE_STORAGE_NOT_CONFIGURED_MESSAGE },
    });
    return;
  }

  const claim = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"live-archive:" + streamId}))`;
    const current = await tx.liveStream.findUnique({
      where: { id: streamId },
      select: { id: true, roomName: true, creatorId: true, status: true, archiveEnabled: true, archiveStatus: true },
    });
    if (!current || current.status !== "live" || !current.archiveEnabled) return null;
    if (ACTIVE_ARCHIVE_STATUSES.includes(current.archiveStatus)) return null;
    const objectKey = `live-archives/${current.creatorId}/${current.id}/${Date.now()}.mp4`;
    await tx.liveStream.update({
      where: { id: streamId },
      data: {
        archiveStatus: "starting",
        archiveObjectKey: objectKey,
        archiveEgressId: null,
        archiveFileSizeBytes: null,
        archiveDurationSec: null,
        archiveStartedAt: new Date(),
        archiveReadyAt: null,
        archiveError: null,
      },
    });
    return { roomName: current.roomName, objectKey };
  }, { maxWait: 5_000, timeout: 10_000 });

  if (!claim) return;
  try {
    const egress = await startLiveArchiveEgress(claim.roomName, claim.objectKey);
    await prisma.liveStream.update({
      where: { id: streamId },
      data: { archiveEgressId: egress.egressId, archiveStatus: "recording", archiveError: null },
    });

    // 終了操作と Egress の起動が競合した場合は、作成直後に録画を停止する。
    const latest = await prisma.liveStream.findUnique({
      where: { id: streamId },
      select: { status: true },
    });
    if (latest?.status === "ended") {
      await prisma.liveStream.update({
        where: { id: streamId },
        data: { archiveStatus: "processing" },
      }).catch(() => undefined);
      await stopLiveArchiveEgress(egress.egressId).catch(() => undefined);
    }
  } catch (error) {
    const message = archiveErrorMessage(error);
    logger.error("Live archive start failed", { streamId, message });
    await prisma.liveStream.update({
      where: { id: streamId },
      data: { archiveStatus: "failed", archiveError: message },
    }).catch(() => undefined);
  }
}

export async function stopLiveArchiveForStream(streamId: string): Promise<void> {
  const stream = await prisma.liveStream.findUnique({
    where: { id: streamId },
    select: { archiveEgressId: true, archiveStatus: true },
  });
  if (!stream?.archiveEgressId || !["starting", "recording"].includes(stream.archiveStatus)) return;
  await prisma.liveStream.update({
    where: { id: streamId },
    data: { archiveStatus: "processing" },
  }).catch(() => undefined);
  try {
    await stopLiveArchiveEgress(stream.archiveEgressId);
  } catch (error) {
    // A room_finished webhook may have stopped the egress first; the webhook
    // completion event remains authoritative for finalizing the archive.
    logger.warn("Live archive stop request failed", {
      streamId,
      message: archiveErrorMessage(error),
    });
  }
}

export async function retryLiveArchive(streamId: string, creatorId: string): Promise<void> {
  const stream = await prisma.liveStream.findUnique({
    where: { id: streamId },
    select: { creatorId: true, status: true, archiveEnabled: true, archiveStatus: true },
  });
  if (!stream) throw new Error("配信が見つかりません");
  if (stream.creatorId !== creatorId) throw new Error("配信者のみ操作できます");
  if (stream.status !== "live") throw new Error("配信中のみアーカイブ録画を再試行できます");
  if (!stream.archiveEnabled) throw new Error("この配信ではアーカイブが無効です");
  if (["starting", "recording", "processing", "ready"].includes(stream.archiveStatus)) return;
  if (!liveArchiveStorageReady()) throw new Error("アーカイブ保存先が未設定です");
  await prisma.liveStream.update({
    where: { id: streamId },
    data: { archiveStatus: "waiting", archiveError: null },
  });
  await ensureLiveArchiveStarted(streamId);
}

export async function finalizeLiveArchiveEgress(egressInfo: any): Promise<void> {
  const egressId = typeof egressInfo?.egressId === "string" ? egressInfo.egressId : "";
  const roomName = typeof egressInfo?.roomName === "string" ? egressInfo.roomName : "";
  if (!egressId && !roomName) return;
  const stream = await prisma.liveStream.findFirst({
    where: egressId ? { archiveEgressId: egressId } : { roomName, archiveStatus: { in: ["starting", "recording", "processing"] } },
    select: { id: true },
  });
  if (!stream) return;

  const classified = classifyLiveArchiveEgress(egressInfo);
  const result = classified.fileResult;
  const isComplete = classified.complete;
  const failed = classified.failed;
  const sizeRaw = result?.size ?? result?.fileSize ?? egressInfo?.fileSize;
  const durationRaw = result?.duration ?? result?.durationSec ?? egressInfo?.duration;
  let size: bigint | undefined;
  try {
    if (sizeRaw !== undefined && sizeRaw !== null && /^\d+$/.test(String(sizeRaw))) size = BigInt(String(sizeRaw));
  } catch { /* invalid size metadata is ignored */ }
  const durationNumber = Number(durationRaw);
  const durationSec = Number.isFinite(durationNumber) && durationNumber > 0
    ? Math.min(2_147_483_647, Math.floor(durationNumber))
    : undefined;

  // A file result alone is not proof of success: failed Egress jobs can report
  // partial output. Only mark the archive ready for an explicit COMPLETE status.
  if (isComplete && !failed && result?.filename) {
    await prisma.liveStream.update({
      where: { id: stream.id },
      data: {
        archiveStatus: "ready",
        archiveReadyAt: new Date(),
        archiveFileSizeBytes: size,
        archiveDurationSec: durationSec,
        archiveError: null,
      },
    });
  } else {
    await prisma.liveStream.update({
      where: { id: stream.id },
      data: {
        archiveStatus: "failed",
        archiveError: archiveErrorMessage(classified.failureReason || "Egress ended with status unknown"),
      },
    });
  }
}

export class LiveArchiveActionError extends Error {
  status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}

/** Free-tier archive storage quota shown in the UI (10 GB). */
export const LIVE_ARCHIVE_QUOTA_BYTES = BigInt(10) * BigInt(1024) ** BigInt(3);

export async function getLiveArchiveUsage(creatorId: string) {
  const [own, total] = await Promise.all([
    prisma.liveStream.aggregate({
      where: { creatorId, archiveStatus: "ready" },
      _sum: { archiveFileSizeBytes: true }, _count: { _all: true },
    }),
    prisma.liveStream.aggregate({
      where: { archiveStatus: "ready" },
      _sum: { archiveFileSizeBytes: true }, _count: { _all: true },
    }),
  ]);
  return {
    ownBytes: (own._sum.archiveFileSizeBytes ?? BigInt(0)).toString(),
    ownCount: own._count._all,
    totalBytes: (total._sum.archiveFileSizeBytes ?? BigInt(0)).toString(),
    totalCount: total._count._all,
    quotaBytes: LIVE_ARCHIVE_QUOTA_BYTES.toString(),
    storageConfigured: liveArchiveStorageReady(),
  };
}

/**
 * Owner-only archive deletion: remove the S3 object first, then clear the DB
 * archive fields (archiveStatus="deleted" hides it from the archive list).
 * If an object exists but storage keys are unset, refuse (503) instead of
 * orphaning the object; archives with no object can always be cleared.
 */
export async function deleteLiveArchive(streamId: string, creatorId: string): Promise<void> {
  const stream = await prisma.liveStream.findUnique({
    where: { id: streamId },
    select: { creatorId: true, status: true, archiveStatus: true, archiveObjectKey: true },
  });
  if (!stream || stream.creatorId !== creatorId) throw new LiveArchiveActionError("アーカイブが見つかりません", 404);
  if (stream.archiveStatus === "deleted") return;
  if (stream.status === "live" || ["starting", "recording", "processing"].includes(stream.archiveStatus)) {
    throw new LiveArchiveActionError("録画・処理中のアーカイブは削除できません。配信終了後に削除してください", 409);
  }
  if (stream.archiveObjectKey) {
    let result: "deleted" | "skipped";
    try {
      result = await deleteLiveArchiveObject(stream.archiveObjectKey);
    } catch (error) {
      logger.error("Live archive object delete failed", { streamId, message: archiveErrorMessage(error) });
      throw new LiveArchiveActionError("保存先の動画を削除できませんでした。時間をおいて再試行してください", 502);
    }
    if (result === "skipped") {
      throw new LiveArchiveActionError("アーカイブ保存先が未設定のため動画を削除できません。管理者が保存先を設定した後に再試行してください", 503);
    }
  }
  await prisma.liveStream.updateMany({
    where: { id: streamId, creatorId },
    data: {
      archiveEnabled: false, archiveStatus: "deleted", archiveEgressId: null,
      archiveObjectKey: null, archiveFileSizeBytes: null, archiveDurationSec: null,
      archiveReadyAt: null, archiveError: null,
    },
  });
}

/**
 * Retry from the archive list. While live this restarts Egress recording.
 * After the stream ended the recording cannot be redone, so retry re-checks
 * the storage object: a file that actually landed (e.g. the completion
 * webhook was lost) is promoted back to "ready".
 */
export async function retryLiveArchiveFromList(streamId: string, creatorId: string): Promise<{ archiveStatus: string }> {
  const stream = await prisma.liveStream.findUnique({
    where: { id: streamId },
    select: { creatorId: true, status: true, archiveStatus: true, archiveObjectKey: true },
  });
  if (!stream || stream.creatorId !== creatorId) throw new LiveArchiveActionError("アーカイブが見つかりません", 404);
  if (stream.status === "live") {
    await retryLiveArchive(streamId, creatorId);
    const after = await prisma.liveStream.findUnique({ where: { id: streamId }, select: { archiveStatus: true } });
    return { archiveStatus: after?.archiveStatus ?? stream.archiveStatus };
  }
  if (stream.archiveStatus === "ready") throw new LiveArchiveActionError("このアーカイブはすでに再生できます", 409);
  if (!["failed", "unavailable", "processing", "waiting"].includes(stream.archiveStatus)) {
    throw new LiveArchiveActionError("このアーカイブは再試行できません", 409);
  }
  if (!stream.archiveObjectKey) {
    throw new LiveArchiveActionError("録画ファイルが作成されていないため復旧できません。次回の配信から録画されます", 409);
  }
  if (!liveArchiveStorageReady()) {
    throw new LiveArchiveActionError("アーカイブ保存先が未設定です。管理者が保存先を設定した後に再試行してください", 503);
  }
  let head;
  try {
    head = await headLiveArchiveObject(stream.archiveObjectKey);
  } catch (error) {
    logger.error("Live archive retry head failed", { streamId, message: archiveErrorMessage(error) });
    throw new LiveArchiveActionError("保存先を確認できませんでした。時間をおいて再試行してください", 502);
  }
  if (!head?.exists) {
    await prisma.liveStream.updateMany({
      where: { id: streamId, creatorId },
      data: { archiveStatus: "failed", archiveError: "保存先に録画ファイルが見つかりませんでした" },
    });
    throw new LiveArchiveActionError("保存先に録画ファイルが見つかりませんでした", 409);
  }
  await prisma.liveStream.updateMany({
    where: { id: streamId, creatorId },
    data: {
      archiveStatus: "ready", archiveReadyAt: new Date(), archiveError: null,
      ...(head.sizeBytes !== null ? { archiveFileSizeBytes: head.sizeBytes } : {}),
    },
  });
  return { archiveStatus: "ready" };
}

// ---------------------------------------------------------------------------
// 照合 (reconciliation) — webhook 取りこぼし・起動漏れ・失敗を自動で回収する。
// server.js が 60 秒ごとに POST /api/internal/live-archives-reconcile を呼ぶ。
// 外部 cron から同じエンドポイントを叩いてもよい (冪等)。
// ---------------------------------------------------------------------------

/** 録画開始のクレーム後、Egress が作られるまでの猶予。これを過ぎたら詰まりとみなす。 */
const RECONCILE_CLAIM_STUCK_MS = 2 * 60_000;
/** 配信終了後、Egress 完了 webhook を待つ猶予。 */
const RECONCILE_ENDED_GRACE_MS = 60_000;
/** 配信終了後に Egress がまだ動いていたら停止要求を出すまでの猶予。 */
const RECONCILE_ORPHAN_STOP_MS = 60_000;
/** 終了済みで保存先にもファイルが無いと確定させるまでの猶予。 */
const RECONCILE_MISSING_FAIL_MS = 15 * 60_000;
/** 配信中の失敗を自動再試行する間隔。 */
const RECONCILE_RETRY_FAILED_MS = 60_000;

export type LiveArchiveReconcileSummary = {
  storageConfigured: boolean;
  liveChecked: number;
  started: number;
  stopped: number;
  finalized: number;
  recovered: number;
  failed: number;
  scheduledCancelled: number;
  errors: number;
};

function msOf(value: Date | null | undefined): number {
  return value ? new Date(value).getTime() : 0;
}

export async function reconcileLiveArchives(): Promise<LiveArchiveReconcileSummary> {
  const now = Date.now();
  const storageConfigured = liveArchiveStorageReady();
  const summary: LiveArchiveReconcileSummary = {
    storageConfigured, liveChecked: 0, started: 0, stopped: 0, finalized: 0,
    recovered: 0, failed: 0, scheduledCancelled: 0, errors: 0,
  };

  // 1) 配信中のルーム: 録画が始まっていなければ開始し、失敗は間隔をあけて再試行する。
  const liveStreams = await prisma.liveStream.findMany({
    where: {
      status: "live", archiveEnabled: true,
      archiveStatus: { in: ["waiting", "unavailable", "failed", "starting", "recording"] },
    },
    orderBy: { startedAt: "desc" },
    take: 100,
    select: {
      id: true, archiveStatus: true, archiveEgressId: true, archiveObjectKey: true,
      archiveStartedAt: true,
    },
  });
  summary.liveChecked = liveStreams.length;

  for (const stream of liveStreams) {
    try {
      if (stream.archiveStatus === "waiting" || stream.archiveStatus === "unavailable") {
        if (!storageConfigured) {
          if (stream.archiveStatus === "waiting") {
            await prisma.liveStream.updateMany({
              where: { id: stream.id, status: "live", archiveStatus: "waiting" },
              data: { archiveStatus: "unavailable", archiveError: LIVE_ARCHIVE_STORAGE_NOT_CONFIGURED_MESSAGE },
            });
          }
          continue;
        }
        await ensureLiveArchiveStarted(stream.id);
        summary.started += 1;
        continue;
      }

      if (stream.archiveStatus === "failed") {
        if (!storageConfigured) continue;
        // ensureLiveArchiveStarted が archiveStartedAt を更新するので、その間は再試行しない。
        if (now - msOf(stream.archiveStartedAt) < RECONCILE_RETRY_FAILED_MS) continue;
        const moved = await prisma.liveStream.updateMany({
          where: { id: stream.id, status: "live", archiveStatus: "failed" },
          data: { archiveStatus: "waiting", archiveError: null },
        });
        if (moved.count === 0) continue;
        await ensureLiveArchiveStarted(stream.id);
        summary.started += 1;
        continue;
      }

      // starting / recording: Egress の実態と突き合わせる。
      if (!stream.archiveEgressId) {
        if (now - msOf(stream.archiveStartedAt) < RECONCILE_CLAIM_STUCK_MS) continue;
        const moved = await prisma.liveStream.updateMany({
          where: { id: stream.id, status: "live", archiveStatus: "starting", archiveEgressId: null },
          data: { archiveStatus: "waiting", archiveError: null },
        });
        if (moved.count && storageConfigured) {
          await ensureLiveArchiveStarted(stream.id);
          summary.started += 1;
        }
        continue;
      }

      const infos = await listLiveArchiveEgresses({ egressId: stream.archiveEgressId }).catch(() => null);
      if (infos === null) { summary.errors += 1; continue; }
      const info = infos[0];
      if (info) {
        const classified = classifyLiveArchiveEgress(info);
        if (classified.complete || classified.failed) {
          await finalizeLiveArchiveEgress(info);
          summary.finalized += 1;
        } else if (stream.archiveStatus === "starting" && classified.active) {
          await prisma.liveStream.updateMany({
            where: { id: stream.id, archiveStatus: "starting" },
            data: { archiveStatus: "recording" },
          });
        }
        continue;
      }

      // Egress が LiveKit に見つからない (完了済みで掃除された / 消失)。
      if (now - msOf(stream.archiveStartedAt) < RECONCILE_CLAIM_STUCK_MS) continue;
      if (storageConfigured && stream.archiveObjectKey) {
        let head = null;
        try { head = await headLiveArchiveObject(stream.archiveObjectKey); } catch { head = null; }
        if (head?.exists && (head.sizeBytes === null || head.sizeBytes > BigInt(0))) {
          await prisma.liveStream.updateMany({
            where: { id: stream.id, archiveStatus: { in: ["starting", "recording"] } },
            data: {
              archiveStatus: "ready", archiveReadyAt: new Date(), archiveError: null,
              ...(head.sizeBytes !== null ? { archiveFileSizeBytes: head.sizeBytes } : {}),
            },
          });
          summary.recovered += 1;
          continue;
        }
      }
      // 録画が失われたので、配信中なら新しいキーで録り直す。
      if (storageConfigured) {
        const reset = await prisma.liveStream.updateMany({
          where: { id: stream.id, status: "live", archiveStatus: stream.archiveStatus },
          data: { archiveStatus: "waiting", archiveEgressId: null, archiveObjectKey: null, archiveError: null },
        });
        if (reset.count) {
          await ensureLiveArchiveStarted(stream.id);
          summary.started += 1;
        }
      }
    } catch (error) {
      summary.errors += 1;
      logger.warn("Live archive reconcile (live) failed", { streamId: stream.id, message: archiveErrorMessage(error) });
    }
  }

  // 2) 終了済みのルーム: 未開始・処理中のアーカイブを確定させる。
  const endedStreams = await prisma.liveStream.findMany({
    where: {
      status: "ended",
      archiveStatus: { in: ["waiting", "starting", "recording", "processing"] },
    },
    orderBy: { endedAt: "desc" },
    take: 50,
    select: {
      id: true, archiveEnabled: true, archiveStatus: true, archiveEgressId: true,
      archiveObjectKey: true, archiveStartedAt: true, startedAt: true, endedAt: true,
    },
  });

  for (const stream of endedStreams) {
    try {
      if (stream.archiveStatus === "waiting") {
        // 予約をキャンセルしただけの配信 (一度も開始していない) は録画対象外。
        if (!stream.startedAt) {
          await prisma.liveStream.updateMany({
            where: { id: stream.id, archiveStatus: "waiting" },
            data: { archiveStatus: "disabled", archiveError: null },
          });
          summary.scheduledCancelled += 1;
          continue;
        }
        const endedMs = msOf(stream.endedAt);
        if (endedMs && now - endedMs < RECONCILE_CLAIM_STUCK_MS) continue;
        await prisma.liveStream.updateMany({
          where: { id: stream.id, archiveStatus: "waiting" },
          data: {
            archiveStatus: "failed",
            archiveError: stream.archiveEnabled
              ? "録画が開始されないまま配信が終了しました"
              : "この配信ではアーカイブが無効です",
          },
        });
        summary.failed += 1;
        continue;
      }

      // starting / recording / processing
      if (stream.archiveStatus === "starting" && !stream.archiveEgressId) {
        const endedMs = msOf(stream.endedAt);
        if (endedMs && now - endedMs < RECONCILE_CLAIM_STUCK_MS) continue;
        await prisma.liveStream.updateMany({
          where: { id: stream.id, archiveStatus: "starting", archiveEgressId: null },
          data: { archiveStatus: "failed", archiveError: "録画が開始されないまま配信が終了しました" },
        });
        summary.failed += 1;
        continue;
      }

      if (stream.archiveEgressId) {
        const infos = await listLiveArchiveEgresses({ egressId: stream.archiveEgressId }).catch(() => null);
        if (infos === null) { summary.errors += 1; continue; }
        const info = infos[0];
        if (info) {
          const classified = classifyLiveArchiveEgress(info);
          if (classified.complete || classified.failed) {
            await finalizeLiveArchiveEgress(info);
            summary.finalized += 1;
            continue;
          }
          if (classified.active) {
            // 配信終了後に Egress が動き続けている: 停止要求を出し、次回の照合で確定する。
            const endedMs = msOf(stream.endedAt);
            if (endedMs && now - endedMs >= RECONCILE_ORPHAN_STOP_MS) {
              await prisma.liveStream.updateMany({
                where: { id: stream.id, archiveStatus: { in: ["starting", "recording"] } },
                data: { archiveStatus: "processing" },
              });
              await stopLiveArchiveEgress(stream.archiveEgressId).catch(() => undefined);
              summary.stopped += 1;
            }
            continue;
          }
        }
      }

      // Egress の完了情報が得られない: 保存先の実物で判定する。
      const endedMs = msOf(stream.endedAt);
      if (endedMs && now - endedMs < RECONCILE_ENDED_GRACE_MS) continue;
      if (!storageConfigured) continue; // 設定後に再試行 (一覧の「再試行」) で復旧できる
      if (!stream.archiveObjectKey) {
        if (endedMs && now - endedMs < RECONCILE_MISSING_FAIL_MS) continue;
        await prisma.liveStream.updateMany({
          where: { id: stream.id, archiveStatus: { in: ["starting", "recording", "processing"] } },
          data: { archiveStatus: "failed", archiveError: "録画ファイルが作成されませんでした" },
        });
        summary.failed += 1;
        continue;
      }
      let head = null;
      try { head = await headLiveArchiveObject(stream.archiveObjectKey); } catch { head = null; }
      if (head?.exists && (head.sizeBytes === null || head.sizeBytes > BigInt(0))) {
        await prisma.liveStream.updateMany({
          where: { id: stream.id, archiveStatus: { in: ["starting", "recording", "processing"] } },
          data: {
            archiveStatus: "ready", archiveReadyAt: new Date(), archiveError: null,
            ...(head.sizeBytes !== null ? { archiveFileSizeBytes: head.sizeBytes } : {}),
          },
        });
        summary.recovered += 1;
        continue;
      }
      if (endedMs && now - endedMs >= RECONCILE_MISSING_FAIL_MS) {
        await prisma.liveStream.updateMany({
          where: { id: stream.id, archiveStatus: { in: ["starting", "recording", "processing"] } },
          data: { archiveStatus: "failed", archiveError: "保存先に録画ファイルが見つかりませんでした" },
        });
        summary.failed += 1;
      }
    } catch (error) {
      summary.errors += 1;
      logger.warn("Live archive reconcile (ended) failed", { streamId: stream.id, message: archiveErrorMessage(error) });
    }
  }

  return summary;
}
