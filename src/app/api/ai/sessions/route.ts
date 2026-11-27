import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { forbiddenControlChars, safeText } from "@/lib/validation";

export const runtime = "nodejs";

const MAX_SESSIONS = 30;
const MAX_MESSAGES = 120;
// 1メッセージあたりの本文は 8000 文字まで、ペイロード全体は 200KB まで。
const MAX_MESSAGE_CONTENT = 8000;
const MAX_PAYLOAD_BYTES = 200_000;

function normalizeIso(input: unknown, fallback: string): string {
  if (typeof input !== "string") return fallback;
  const d = new Date(input);
  return Number.isNaN(+d) ? fallback : d.toISOString();
}

function sanitizeSession(raw: any) {
  const now = new Date().toISOString();
  const id = typeof raw?.id === "string" && raw.id.trim() ? raw.id.trim().slice(0, 100) : null;
  if (!id) return null;
  // 2026-11-27 連続スイープ #32: title に safeText(120) を適用する (既存の長さ上限 120 に合わせる)。
  const rawTitle = typeof raw?.title === "string" ? raw.title.trim().slice(0, 120) : "";
  if (rawTitle && !safeText(120).safeParse(rawTitle).success) return null;
  const title = rawTitle || "新しい会話";
  const model = typeof raw?.model === "string" && raw.model.trim() ? raw.model.trim().slice(0, 40) : "auto";
  const rawMessages = Array.isArray(raw?.messages) ? raw.messages.slice(0, MAX_MESSAGES) : [];
  // 2026-11-27 連続スイープ #32: メッセージ本文 (文字列 content) に制御文字チェックを付ける。
  for (const m of rawMessages) {
    if (m && typeof m === "object" && typeof m.content === "string" && !forbiddenControlChars.test(m.content)) return null;
  }
  const messages = rawMessages.map((m: any) => {
    if (m && typeof m === "object" && typeof m.content === "string" && m.content.length > MAX_MESSAGE_CONTENT) {
      return { ...m, content: m.content.slice(0, MAX_MESSAGE_CONTENT) };
    }
    return m;
  });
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

  // セッション保存の連打で DB の JSON カラムを肥大化させないため、1分に30回まで。
  if (isRateLimited(`ai-sessions:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "保存回数が多すぎます。少し待ってください" }, { status: 429 });
  }

  const body = await req.json().catch(() => ({}));
  const payload = sanitizeSession(body?.session);
  if (!payload) return NextResponse.json({ error: "不正な会話データです" }, { status: 400 });
  if (JSON.stringify(payload).length > MAX_PAYLOAD_BYTES) {
    return NextResponse.json({ error: "会話データが大きすぎます" }, { status: 400 });
  }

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
