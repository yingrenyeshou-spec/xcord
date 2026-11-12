import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

// GET /api/me/saved-searches → 保存した検索一覧（新しい順）
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const saved = await prisma.savedSearch.findMany({
    where: { userId: session.user.id },
    orderBy: { createdAt: "desc" },
    select: { id: true, query: true, createdAt: true },
  });
  return NextResponse.json({ saved });
}

// POST /api/me/saved-searches  body: { query } （最大25件、重複は既存のものを返す）
export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const query = typeof body.query === "string" ? body.query.trim().slice(0, 200) : "";
  if (!query) return NextResponse.json({ error: "検索語が必要です" }, { status: 400 });

  const existing = await prisma.savedSearch.findUnique({
    where: { userId_query: { userId: session.user.id, query } },
    select: { id: true, query: true, createdAt: true },
  });
  if (existing) return NextResponse.json({ saved: existing, alreadySaved: true });

  const count = await prisma.savedSearch.count({ where: { userId: session.user.id } });
  if (count >= 25) return NextResponse.json({ error: "保存できる検索は25件までです" }, { status: 400 });

  const saved = await prisma.savedSearch.create({
    data: { userId: session.user.id, query },
    select: { id: true, query: true, createdAt: true },
  });
  return NextResponse.json({ saved });
}
