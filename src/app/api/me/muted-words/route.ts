import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

// GET /api/me/muted-words → 自分のミュートワード一覧
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const words = await prisma.mutedWord.findMany({
    where: { userId: session.user.id },
    orderBy: { createdAt: "desc" },
    select: { id: true, word: true, createdAt: true },
  });
  return NextResponse.json({ words });
}

// POST /api/me/muted-words  body: { word }
export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const word = typeof body.word === "string" ? body.word.trim().slice(0, 100) : "";
  if (!word) return NextResponse.json({ error: "単語を入力してください" }, { status: 400 });
  const created = await prisma.mutedWord.upsert({
    where: { userId_word: { userId: session.user.id, word } },
    update: {},
    create: { userId: session.user.id, word },
    select: { id: true, word: true, createdAt: true },
  });
  return NextResponse.json({ word: created });
}

// DELETE /api/me/muted-words  body: { id }
export async function DELETE(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  if (typeof body.id !== "string") return NextResponse.json({ error: "指定が不正です" }, { status: 400 });
  await prisma.mutedWord.deleteMany({ where: { id: body.id, userId: session.user.id } });
  return NextResponse.json({ ok: true });
}
