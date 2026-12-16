import { prisma } from "@/lib/prisma";

async function canViewLiveStreamByVisibility(
  stream: { creatorId: string; status: string; visibility: string; creator?: { isPrivate?: boolean } | null },
  viewerId: string,
  allowEnded: boolean
): Promise<boolean> {
  if (stream.creatorId === viewerId) return true;
  // ライブ視聴は終了後不可。アーカイブだけは同じ公開範囲・ブロック条件で許可する。
  if (stream.status === "ended" && !allowEnded) return false;
  const blocked = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: viewerId, blockedId: stream.creatorId },
        { blockerId: stream.creatorId, blockedId: viewerId },
      ],
    },
    select: { id: true },
  });
  if (blocked) return false;
  const banned = await prisma.liveStreamBan.findFirst({
    where: { creatorId: stream.creatorId, userId: viewerId, until: null },
    select: { id: true },
  });
  if (banned) return false;
  if (stream.visibility === "followers" || stream.creator?.isPrivate) {
    const follow = await prisma.follow.findUnique({
      where: { followerId_followingId: { followerId: viewerId, followingId: stream.creatorId } },
      select: { id: true },
    });
    return !!follow;
  }
  return true;
}

export function canViewLiveStream(
  stream: { creatorId: string; status: string; visibility: string; creator?: { isPrivate?: boolean } | null },
  viewerId: string
): Promise<boolean> {
  return canViewLiveStreamByVisibility(stream, viewerId, false);
}

export function canViewLiveArchive(
  stream: { creatorId: string; status: string; visibility: string; creator?: { isPrivate?: boolean } | null },
  viewerId: string
): Promise<boolean> {
  return canViewLiveStreamByVisibility(stream, viewerId, true);
}
