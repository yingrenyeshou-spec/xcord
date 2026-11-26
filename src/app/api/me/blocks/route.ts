import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-11-26 日次 #19: 上限 200 件を付ける（全件返却でペイロードが肥大化）。
  const [blocks, mutes] = await Promise.all([
    prisma.block.findMany({ where: { blockerId: session.user.id }, orderBy: { createdAt: "desc" }, take: 200, include: { blocked: { select: { id: true, username: true, displayName: true, avatarUrl: true } } } }),
    prisma.mute.findMany({ where: { muterId: session.user.id }, orderBy: { createdAt: "desc" }, take: 200, include: { muted: { select: { id: true, username: true, displayName: true, avatarUrl: true } } } }),
  ]);
  return NextResponse.json({
    blocked: blocks.map((b) => b.blocked),
    muted: mutes.map((m) => m.muted),
  });
}
