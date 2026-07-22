import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.isAdmin) return NextResponse.json({ error: "権限なし" }, { status: 403 });

  const { searchParams } = new URL(req.url);
  const q = (searchParams.get("q") || "").trim();

  const users = await prisma.user.findMany({
    where: q
      ? {
          OR: [
            { username: { contains: q.toLowerCase() } },
            { displayName: { contains: q, mode: "insensitive" } },
          ],
        }
      : undefined,
    select: {
      id: true,
      username: true,
      displayName: true,
      avatarUrl: true,
      isAdmin: true,
      isVerified: true,
      isPrivate: true,
      createdAt: true,
      _count: { select: { posts: true, followers: true } },
    },
    orderBy: [{ isAdmin: "desc" }, { createdAt: "desc" }],
    take: 50,
  });

  return NextResponse.json(users);
}
