import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { prismaErrorResponse } from "@/lib/apiErrors";
import { isRateLimited } from "@/lib/rateLimit";

// P2-3: ハイライトへのストーリー追加・削除。すべて所有者のみ。
// POST { storyId } — 自分のストーリーだけ追加できる (期限切れでも可)。
// DELETE ?storyId= — ハイライトから外す (ストーリー本体は消えない)。
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-11 連続スイープ 0941 #7: 追加・削除の往復をまとめて 30回/分まで。
  if (isRateLimited(`highlight-items:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const { id } = await params;
  let body: any = null;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "リクエストの形式が不正です" }, { status: 400 });
  }
  const storyId = typeof body?.storyId === "string" ? body.storyId.trim() : "";
  if (!storyId) return NextResponse.json({ error: "storyId が必要です" }, { status: 400 });
  const highlight = await prisma.storyHighlight.findUnique({ where: { id }, select: { ownerId: true } });
  if (!highlight || highlight.ownerId !== session.user.id) {
    return NextResponse.json({ error: "ハイライトが見つかりません" }, { status: 404 });
  }
  const story = await prisma.story.findUnique({ where: { id: storyId }, select: { authorId: true } });
  if (!story || story.authorId !== session.user.id) {
    return NextResponse.json({ error: "自分のストーリーだけ追加できます" }, { status: 400 });
  }
  // 2026-11-27 連続スイープ #23: ハイライトのアイテム数に上限 100件を付ける。
  // 既存アイテムの再追加 (upsert の update 側) は件数が増えないため対象外。
  const existingItem = await prisma.storyHighlightItem.findUnique({
    where: { highlightId_storyId: { highlightId: id, storyId } },
    select: { id: true },
  });
  if (!existingItem) {
    const itemCount = await prisma.storyHighlightItem.count({ where: { highlightId: id } });
    if (itemCount >= 100) {
      return NextResponse.json({ error: "ハイライトのアイテムは100件までです" }, { status: 400 });
    }
  }
  try {
    await prisma.storyHighlightItem.upsert({
      where: { highlightId_storyId: { highlightId: id, storyId } },
      create: { highlightId: id, storyId },
      update: {},
    });
  } catch (err) {
    return prismaErrorResponse(err, "POST /api/highlights/[id]/items");
  }
  return NextResponse.json({ ok: true }, { status: 201 });
}

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-11 連続スイープ 0941 #7: 追加・削除の往復をまとめて 30回/分まで。
  if (isRateLimited(`highlight-items:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const { id } = await params;
  const { searchParams } = new URL(req.url);
  const storyId = (searchParams.get("storyId") || "").trim();
  if (!storyId) return NextResponse.json({ error: "storyId が必要です" }, { status: 400 });
  const highlight = await prisma.storyHighlight.findUnique({ where: { id }, select: { ownerId: true } });
  if (!highlight || highlight.ownerId !== session.user.id) {
    return NextResponse.json({ error: "ハイライトが見つかりません" }, { status: 404 });
  }
  await prisma.storyHighlightItem.deleteMany({ where: { highlightId: id, storyId } });
  return NextResponse.json({ ok: true });
}
