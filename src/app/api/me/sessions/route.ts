import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const sessions = await prisma.loginSession.findMany({
    where: { userId: session.user.id },
    orderBy: { createdAt: "desc" },
  });

  const currentSid = (session.user as any).sid;
  return NextResponse.json(sessions.map((s) => ({ ...s, isCurrent: s.id === currentSid })));
}
