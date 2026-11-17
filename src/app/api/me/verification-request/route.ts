import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { forbiddenControlChars } from "@/lib/validation";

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
  // 却下された直後の再申請は 7 日間できない (審査キューを埋める連打を防ぐ)。
  const latestRejected = await prisma.verificationRequest.findFirst({
    where: { userId: session.user.id, status: "rejected" },
    orderBy: { createdAt: "desc" },
  });
  const rejectedAt = latestRejected?.reviewedAt ?? latestRejected?.createdAt;
  if (rejectedAt && Date.now() - new Date(rejectedAt).getTime() < 7 * 24 * 60 * 60_000) {
    return NextResponse.json({ error: "却下された申請の再申請は7日後から可能です" }, { status: 400 });
  }
  // 申請は 1 日 3 回まで。
  if (isRateLimited(`verification-request:${session.user.id}`, 3, 24 * 60 * 60_000)) {
    return NextResponse.json({ error: "申請回数が多すぎます。明日以降にお試しください" }, { status: 429 });
  }
  const body = await req.json().catch(() => ({}));
  const reason = String(body.reason || "").trim().slice(0, 500);
  if (!reason) return NextResponse.json({ error: "申請理由を書いてください" }, { status: 400 });
  if (!forbiddenControlChars.test(reason)) return NextResponse.json({ error: "申請理由に制御文字は使用できません" }, { status: 400 });
  const created = await prisma.verificationRequest.create({
    data: { userId: session.user.id, reason },
  });
  return NextResponse.json(created, { status: 201 });
}
