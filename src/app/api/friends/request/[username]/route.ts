import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

// POST /api/friends/request/[username] → 自分→相手へのフレンド申請を作成
// 既に Friendship がある場合は 200 + 既存状態を返す(冪等)
export async function POST(req: Request, context: { params: Promise<{ username: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;

  const target = await prisma.user.findUnique({
    where: { username: params.username.toLowerCase() },
    select: { id: true },
  });
  if (!target) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (target.id === me) return NextResponse.json({ error: "自分自身には申請できません" }, { status: 400 });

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

  const created = await prisma.friendRequest.create({
    data: { senderId: me, receiverId: target.id, status: "pending", message: greet || null },
  });
  return NextResponse.json({ ok: true, state: "request-sent", requestId: created.id });
}
