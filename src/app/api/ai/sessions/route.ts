import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

const MAX_SESSIONS = 30;
const MAX_MESSAGES = 120;

function normalizeIso(input: unknown, fallback: string): string {
  if (typeof input !== "string") return fallback;
  const d = new Date(input);
  return Number.isNaN(+d) ? fallback : d.toISOString();
}

function sanitizeSession(raw: any) {
  const now = new Date().toISOString();
  const id = typeof raw?.id === "string" && raw.id.trim() ? raw.id.trim().slice(0, 100) : null;
  if (!id) return null;
  const title = typeof raw?.title === "string" && raw.title.trim() ? raw.title.trim().slice(0, 120) : "新しい会話";
  const model = typeof raw?.model === "string" && raw.model.trim() ? raw.model.trim().slice(0, 40) : "auto";
  const messages = Array.isArray(raw?.messages) ? raw.messages.slice(0, MAX_MESSAGES) : [];
  return {
    id,
    title,
    titleGenerated: !!raw?.titleGenerated,
    model,
    messages,
    createdAt: normalizeIso(raw?.createdAt, now),
    updatedAt: normalizeIso(raw?.updatedAt, now),
  };
}

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const sessions = await prisma.aiStudioSession.findMany({
    where: { userId: session.user.id },
    orderBy: { updatedAt: "desc" },
    take: MAX_SESSIONS,
  });

  return NextResponse.json(
    sessions.map((s) => ({
      id: s.id,
      title: s.title,
      titleGenerated: s.titleGenerated,
      model: s.model,
      messages: Array.isArray(s.messages) ? s.messages : [],
      createdAt: s.createdAt.toISOString(),
      updatedAt: s.updatedAt.toISOString(),
    }))
  );
}

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  const payload = sanitizeSession(body?.session);
  if (!payload) return NextResponse.json({ error: "不正な会話データです" }, { status: 400 });

  const existing = await prisma.aiStudioSession.findUnique({ where: { id: payload.id }, select: { userId: true } });
  if (existing && existing.userId !== session.user.id) {
    return NextResponse.json({ error: "この会話は保存できません" }, { status: 403 });
  }

  await prisma.aiStudioSession.upsert({
    where: { id: payload.id },
    create: {
      id: payload.id,
      userId: session.user.id,
      title: payload.title,
      titleGenerated: payload.titleGenerated,
      model: payload.model,
      messages: payload.messages,
      createdAt: new Date(payload.createdAt),
      updatedAt: new Date(payload.updatedAt),
    },
    update: {
      title: payload.title,
      titleGenerated: payload.titleGenerated,
      model: payload.model,
      messages: payload.messages,
      updatedAt: new Date(payload.updatedAt),
    },
  });

  const overflow = await prisma.aiStudioSession.findMany({
    where: { userId: session.user.id },
    orderBy: { updatedAt: "desc" },
    skip: MAX_SESSIONS,
    select: { id: true },
  });
  if (overflow.length) {
    await prisma.aiStudioSession.deleteMany({ where: { id: { in: overflow.map((s) => s.id) }, userId: session.user.id } });
  }

  return NextResponse.json({ ok: true });
}
