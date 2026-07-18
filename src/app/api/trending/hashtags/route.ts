import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { extractHashtags } from "@/lib/mentions";

// 直近の公開投稿からハッシュタグを集計し、投稿数の多い順にトレンドとして返す。
// ハッシュタグ専用のテーブルは持たず、本文を正規表現で走査する軽量な実装。
export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  const meId = session?.user?.id;
  const { searchParams } = new URL(req.url);
  const limit = Math.min(Number(searchParams.get("limit")) || 10, 30);

  // まず直近3日以内の投稿を対象にし、母数が少なければ直近500件まで遡る
  const since = new Date(Date.now() - 1000 * 60 * 60 * 24 * 3);
  let posts = await prisma.post.findMany({
    where: {
      createdAt: { gte: since },
      author: { isPrivate: false },
    },
    select: { content: true, authorId: true, createdAt: true },
    orderBy: { createdAt: "desc" },
    take: 1000,
  });

  if (posts.length < 30) {
    posts = await prisma.post.findMany({
      where: { author: { isPrivate: false } },
      select: { content: true, authorId: true, createdAt: true },
      orderBy: { createdAt: "desc" },
      take: 500,
    });
  }

  const counts = new Map<string, { count: number; authors: Set<string>; lastUsedAt: Date }>();
  for (const p of posts) {
    const tags = extractHashtags(p.content || "");
    for (const tag of tags) {
      const entry = counts.get(tag) || { count: 0, authors: new Set<string>(), lastUsedAt: p.createdAt };
      entry.count += 1;
      entry.authors.add(p.authorId);
      if (p.createdAt > entry.lastUsedAt) entry.lastUsedAt = p.createdAt;
      counts.set(tag, entry);
    }
  }

  const trending = Array.from(counts.entries())
    .map(([tag, v]) => ({ tag, postCount: v.count, authorCount: v.authors.size, lastUsedAt: v.lastUsedAt }))
    .sort((a, b) => b.postCount - a.postCount || b.authorCount - a.authorCount)
    .slice(0, limit);

  return NextResponse.json({ trending, meId: meId || null });
}
