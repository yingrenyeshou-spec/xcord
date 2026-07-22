// 下書き (PostDraft) API
// - GET  : 自分の下書き一覧 (自動保存分と手動保存分の両方)
// - POST : 新しい手動下書きを作成 (もしくは自動下書きを更新)
//   body: { content, images, visibility, quotePostId, quoteMode, replyToId, pollDraft, isAuto }
//   isAuto=true の場合、自動下書きは1ユーザー1件に集約(upsert相当)
// - DELETE?ids=... : 複数IDを一括削除

import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { normalizeVisibility } from "@/lib/visibility";

const DRAFT_MAX_PER_USER = 30;

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const drafts = await prisma.postDraft.findMany({
    where: { userId: session.user.id },
    orderBy: { updatedAt: "desc" },
    take: DRAFT_MAX_PER_USER,
  });
  return NextResponse.json(drafts);
}

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  const content = String(body.content || "").slice(0, 500);
  const images: string[] = Array.isArray(body.images) ? body.images.slice(0, 4) : [];
  const visibility = normalizeVisibility(body.visibility);
  const quotePostId = typeof body.quotePostId === "string" ? body.quotePostId : null;
  const quoteMode = ["normal", "image-only", "none"].includes(body.quoteMode) ? body.quoteMode : "normal";
  const replyToId = typeof body.replyToId === "string" ? body.replyToId : null;
  const pollDraft = body.pollDraft && typeof body.pollDraft === "object" ? body.pollDraft : null;
  const isAuto = !!body.isAuto;

  // 何も入っていない下書きは保存しない
  if (!content.trim() && images.length === 0 && !quotePostId && !replyToId && !pollDraft) {
    return NextResponse.json({ error: "下書きが空です" }, { status: 400 });
  }

  // 自動保存は1ユーザー1件だけ持たせる
  if (isAuto) {
    const existing = await prisma.postDraft.findFirst({
      where: { userId: session.user.id, isAuto: true },
      select: { id: true },
    });
    if (existing) {
      const updated = await prisma.postDraft.update({
        where: { id: existing.id },
        data: { content, images, visibility, quotePostId, quoteMode, replyToId, pollDraft: pollDraft as any },
      });
      return NextResponse.json(updated);
    }
  } else {
    // 手動保存は上限を超えたら古い順に削除
    const count = await prisma.postDraft.count({ where: { userId: session.user.id, isAuto: false } });
    if (count >= DRAFT_MAX_PER_USER) {
      const oldest = await prisma.postDraft.findFirst({
        where: { userId: session.user.id, isAuto: false },
        orderBy: { updatedAt: "asc" },
        select: { id: true },
      });
      if (oldest) await prisma.postDraft.delete({ where: { id: oldest.id } });
    }
  }

  const created = await prisma.postDraft.create({
    data: {
      userId: session.user.id,
      content,
      images,
      visibility,
      quotePostId,
      quoteMode,
      replyToId,
      pollDraft: pollDraft as any,
      isAuto,
    },
  });
  return NextResponse.json(created);
}

export async function DELETE(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const { searchParams } = new URL(req.url);
  const idsParam = searchParams.get("ids") || "";
  const ids = idsParam.split(",").map((s) => s.trim()).filter(Boolean);
  if (ids.length === 0) return NextResponse.json({ ok: true, deleted: 0 });
  const res = await prisma.postDraft.deleteMany({
    where: { id: { in: ids }, userId: session.user.id },
  });
  return NextResponse.json({ ok: true, deleted: res.count });
}
