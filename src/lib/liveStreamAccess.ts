import { prisma } from "@/lib/prisma";

export async function canViewLiveStream(
  stream: { creatorId: string; status: string; visibility: string; creator?: { isPrivate?: boolean } | null },
  viewerId: string
): Promise<boolean> {
  if (stream.creatorId === viewerId) return true;
  if (stream.status !== "live") return false;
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
  if (stream.visibility === "followers" || stream.creator?.isPrivate) {
    const follow = await prisma.follow.findUnique({
      where: { followerId_followingId: { followerId: viewerId, followingId: stream.creatorId } },
      select: { id: true },
    });
    return !!follow;
  }
  return true;
}
