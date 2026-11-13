import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";

// POST /api/friends/request/[username] → 自分→相手へのフレンド申請を作成
// 既に Friendship がある場合は 200 + 既存状態を返す(冪等)
export async function POST(req: Request, context: { params: Promise<{ username: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;

  // フレンド申請のばらまき防止 (1時間に10件まで)。
  if (isRateLimited(`friend-request:${me}`, 10, 60 * 60_000)) {
    return NextResponse.json({ error: "申請の回数が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }

  const target = await prisma.user.findUnique({
    where: { username: params.username.toLowerCase() },
    select: { id: true },
  });
  if (!target) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (target.id === me) return NextResponse.json({ error: "自分自身には申請できません" }, { status: 400 });

  // どちらか一方がブロックしている相手には申請できない。
  const blocked = await prisma.block.findFirst({
    where: { OR: [{ blockerId: me, blockedId: target.id }, { blockerId: target.id, blockedId: me }] },
  });
  if (blocked) return NextResponse.json({ error: "ブロック関係のため申請できません" }, { status: 403 });

  const { message } = await req.json().catch(() => ({ message: "" as string }));
  const greet = typeof message === "string" ? message.slice(0, 200) : "";

  // 既にフレンド成立済みなら 200 を返す
  const [a, b] = me < target.id ? [me, target.id] : [target.id, me];
  const existing = await prisma.friendship.findUnique({ where: { userAId_userBId: { userAId: a, userBId: b } } });
  if (existing) return NextResponse.json({ ok: true, state: "friend" });

  // 既に保留中の申請があれば再利用
  const existingReq = await prisma.friendRequest.findFirst({
    where: { senderId: me, receiverId: target.id, status: "pending" },
  });
  if (existingReq) return NextResponse.json({ ok: true, state: "request-sent", requestId: existingReq.id });

  // 拒否された直後の再送は 24 時間クールダウン (拒否時に resolvedAt が記録される)。
  const recentRejected = await prisma.friendRequest.findFirst({
    where: { senderId: me, receiverId: target.id, status: "rejected", resolvedAt: { gt: new Date(Date.now() - 24 * 60 * 60_000) } },
    orderBy: { resolvedAt: "desc" },
  });
  if (recentRejected) {
    return NextResponse.json({ error: "拒否されたばかりの相手には24時間経たないと再度申請できません" }, { status: 429 });
  }

  const created = await prisma.friendRequest.create({
    data: { senderId: me, receiverId: target.id, status: "pending", message: greet || null },
  });
  return NextResponse.json({ ok: true, state: "request-sent", requestId: created.id });
}
