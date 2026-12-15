import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { prismaErrorResponse } from "@/lib/apiErrors";
import { isRateLimited } from "@/lib/rateLimit";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";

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
  // 2026-12-13 連続スイープ 1541 K1: 生 req.json() を parseJsonBody
  // (1MB 上限・413) に寄せる。
  let body: any = null;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (!body) return NextResponse.json({ error: "リクエストの形式が不正です" }, { status: 400 });
  const storyId = typeof body?.storyId === "string" ? body.storyId.trim() : "";
  if (!storyId) return NextResponse.json({ error: "storyId が必要です" }, { status: 400 });
  // 2026-12-13 連続スイープ 2341 #58: cuid は25文字。超過した ID を
  // そのまま DB 照合へ投げず 400 にする。
  if (storyId.length > 25) return NextResponse.json({ error: "storyId が不正です" }, { status: 400 });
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
  // 2026-12-13 連続スイープ 1541 #50: 件数確認→追加の競合で上限を
  // 超えられないよう、ハイライト単位のアドバイザリロックで直列化した
  // Tx 内で既存確認・件数確認をやり直す (muted-words と同じ方式)。
  try {
    const added = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"highlight-items:" + id}))`;
      const existingItem = await tx.storyHighlightItem.findUnique({
        where: { highlightId_storyId: { highlightId: id, storyId } },
        select: { id: true },
      });
      if (!existingItem) {
        const itemCount = await tx.storyHighlightItem.count({ where: { highlightId: id } });
        if (itemCount >= 100) return false;
      }
      await tx.storyHighlightItem.upsert({
        where: { highlightId_storyId: { highlightId: id, storyId } },
        create: { highlightId: id, storyId },
        update: {},
      });
      return true;
    });
    if (!added) {
      return NextResponse.json({ error: "ハイライトのアイテムは100件までです" }, { status: 400 });
    }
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
  // 2026-12-13 連続スイープ 2341 #58: cuid 長 (25文字) 超過は 400。
  if (storyId.length > 25) return NextResponse.json({ error: "storyId が不正です" }, { status: 400 });
  const highlight = await prisma.storyHighlight.findUnique({ where: { id }, select: { ownerId: true } });
  if (!highlight || highlight.ownerId !== session.user.id) {
    return NextResponse.json({ error: "ハイライトが見つかりません" }, { status: 404 });
  }
  // 2026-12-13 連続スイープ 2341 #45/#59: カバーに指定中のアイテムを
  // 外したら coverStoryId を残りの先頭 (無ければ null) へ付け替える。
  // 従来は存在しない storyId が宙吊りで残った。カバー指定 PATCH と
  // 同じハイライト単位ロックで直列化する。
  try {
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"highlight-items:" + id}))`;
    await tx.storyHighlightItem.deleteMany({ where: { highlightId: id, storyId } });
    const current = await tx.storyHighlight.findUnique({ where: { id }, select: { coverStoryId: true } });
    if (current?.coverStoryId === storyId) {
      const next = await tx.storyHighlightItem.findFirst({
        where: { highlightId: id },
        // 2026-12-15 連続スイープ 0741 #18: カバー付け替え先も
        // 表示順 (addedAt → ストーリー作成時刻) の先頭に揃える。
        orderBy: [{ addedAt: "asc" }, { story: { createdAt: "asc" } }],
        select: { storyId: true },
      });
      await tx.storyHighlight.update({ where: { id }, data: { coverStoryId: next?.storyId ?? null } });
    }
  });
  } catch (err) {
    return prismaErrorResponse(err, "DELETE /api/highlights/[id]/items");
  }
  return NextResponse.json({ ok: true });
}
