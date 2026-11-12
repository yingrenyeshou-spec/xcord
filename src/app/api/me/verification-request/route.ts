import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

// 認証バッジの申請（B-48）。自分の申請状態の確認と新規申請。
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = await prisma.user.findUnique({ where: { id: session.user.id }, select: { isVerified: true } });
  const latest = await prisma.verificationRequest.findFirst({
    where: { userId: session.user.id },
    orderBy: { createdAt: "desc" },
  });
  return NextResponse.json({ isVerified: !!me?.isVerified, request: latest });
}

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = await prisma.user.findUnique({ where: { id: session.user.id }, select: { isVerified: true } });
  if (me?.isVerified) return NextResponse.json({ error: "すでに認証済みです" }, { status: 400 });
  const pending = await prisma.verificationRequest.findFirst({
    where: { userId: session.user.id, status: "pending" },
  });
  if (pending) return NextResponse.json({ error: "審査中の申請があります" }, { status: 400 });
  const body = await req.json().catch(() => ({}));
  const reason = String(body.reason || "").trim().slice(0, 500);
  if (!reason) return NextResponse.json({ error: "申請理由を書いてください" }, { status: 400 });
  const created = await prisma.verificationRequest.create({
    data: { userId: session.user.id, reason },
  });
  return NextResponse.json(created, { status: 201 });
}
