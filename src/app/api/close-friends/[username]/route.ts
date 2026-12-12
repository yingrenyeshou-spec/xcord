// 個別ユーザーを親しい友達から解除 / 状態確認
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";

export async function GET(_req: Request, context: { params: Promise<{ username: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ isClose: false });
  // 2026-12-12 連続スイープ 2341 #13: 状態確認にも 30回/分の制限
  // (解除側と同じ値、別バケット)。
  if (isRateLimited(`close-friend-get:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  const target = await prisma.user.findUnique({ where: { username: params.username.toLowerCase() }, select: { id: true } });
  if (!target) return NextResponse.json({ isClose: false });
  const rel = await prisma.closeFriend.findUnique({
    where: { ownerId_targetId: { ownerId: session.user.id, targetId: target.id } },
    select: { id: true },
  });
  return NextResponse.json({ isClose: !!rel });
}

export async function DELETE(_req: Request, context: { params: Promise<{ username: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-11 連続スイープ 0141 #6: 親しい友達の解除は 30回/分まで
  if (isRateLimited(`close-friend-remove:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const target = await prisma.user.findUnique({ where: { username: params.username.toLowerCase() }, select: { id: true } });
  if (!target) return NextResponse.json({ ok: true });
  await prisma.closeFriend.deleteMany({
    where: { ownerId: session.user.id, targetId: target.id },
  });
  return NextResponse.json({ ok: true });
}
