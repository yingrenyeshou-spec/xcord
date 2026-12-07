// トーナメント一覧・作成 (2026-12-07 A班)。
// GET  /api/tournaments (公開)
// POST /api/tournaments (認証マーク持ち限定)
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import { normalizeTournamentSettings, parseTournamentSize, settingsOf } from "@/lib/tournamentServer";

const creatorSelect = { id: true, username: true, displayName: true, avatarUrl: true, isVerified: true } as const;

function shapeListItem(t: any) {
  return {
    id: t.id,
    title: t.title,
    description: t.description ?? null,
    status: t.status,
    creatorId: t.creatorId,
    creator: t.creator
      ? { id: t.creator.id, username: t.creator.username, displayName: t.creator.displayName, avatarUrl: t.creator.avatarUrl, isVerified: t.creator.isVerified }
      : null,
    createdAt: t.createdAt.toISOString(),
    updatedAt: t.updatedAt.toISOString(),
    size: t.size,
    settings: settingsOf(t),
    candidateCount: t._count?.candidates ?? 0,
    matchCount: t._count?.matches ?? 0,
  };
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const status = url.searchParams.get("status");
  const creatorId = url.searchParams.get("creatorId");
  const limit = Math.min(Math.max(parseInt(url.searchParams.get("limit") || "20", 10) || 20, 1), 100);
  const offset = Math.max(parseInt(url.searchParams.get("offset") || "0", 10) || 0, 0);
  const where: Record<string, unknown> = {};
  if (status && ["collecting", "ready", "running", "finished"].includes(status)) where.status = status;
  if (creatorId) where.creatorId = creatorId;
  const [items, total] = await Promise.all([
    prisma.tournament.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: limit,
      skip: offset,
      include: { creator: { select: creatorSelect }, _count: { select: { candidates: true, matches: true } } },
    }),
    prisma.tournament.count({ where }),
  ]);
  return NextResponse.json({ tournaments: items.map(shapeListItem), total });
}

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // JWT の isVerified は降格・付与後に最大 30 日残るため、作成可否は DB で判定する。
  const me = await prisma.user.findUnique({ where: { id: session.user.id }, select: { isVerified: true } });
  if (!me?.isVerified) return NextResponse.json({ error: "トーナメントを作成できるのは認証マークを持っているアカウントのみです" }, { status: 403 });
  if (isRateLimited(`tournament-create:${session.user.id}`, 10, 60 * 60_000)) {
    return NextResponse.json({ error: "作成回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const title = typeof body.title === "string" ? body.title.trim() : "";
  const description = typeof body.description === "string" ? body.description.trim() : "";
  const errors: string[] = [];
  if (!title) errors.push("タイトルを入力してください");
  if (title.length > 100) errors.push("タイトルは100文字以内にしてください");
  if (description.length > 1000) errors.push("説明は1000文字以内にしてください");
  const { size, errors: sizeErrors } = parseTournamentSize(body);
  errors.push(...sizeErrors);
  const { settings, errors: settingsErrors } = normalizeTournamentSettings(body, size);
  errors.push(...settingsErrors);
  if (errors.length > 0) return NextResponse.json({ error: errors.join(" / ") }, { status: 400 });

  const created = await prisma.tournament.create({
    data: { title, description: description || null, status: "collecting", size, settings: settings as any, creatorId: session.user.id },
    include: { creator: { select: creatorSelect }, _count: { select: { candidates: true, matches: true } } },
  });
  return NextResponse.json(shapeListItem(created), { status: 201 });
}
