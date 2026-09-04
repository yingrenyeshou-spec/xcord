// 個別下書き: 取得 / 更新 / 削除
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { normalizeVisibility } from "@/lib/visibility";

export async function GET(_req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const draft = await prisma.postDraft.findUnique({ where: { id: params.id } });
  if (!draft || draft.userId !== session.user.id) {
    return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  }
  return NextResponse.json(draft);
}

export async function PATCH(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const draft = await prisma.postDraft.findUnique({ where: { id: params.id } });
  if (!draft || draft.userId !== session.user.id) {
    return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  }
  const body = await req.json().catch(() => ({}));
  const data: any = {};
  if (typeof body.content === "string") data.content = body.content.slice(0, 500);
  if (Array.isArray(body.images)) data.images = body.images.slice(0, 4);
  if (typeof body.visibility === "string") data.visibility = normalizeVisibility(body.visibility);
  if (typeof body.quotePostId === "string" || body.quotePostId === null) data.quotePostId = body.quotePostId;
  if (["normal", "image-only", "none"].includes(body.quoteMode)) data.quoteMode = body.quoteMode;
  if (typeof body.replyToId === "string" || body.replyToId === null) data.replyToId = body.replyToId;
  if (body.pollDraft === null || (body.pollDraft && typeof body.pollDraft === "object")) {
    data.pollDraft = body.pollDraft as any;
  }
  const updated = await prisma.postDraft.update({ where: { id: params.id }, data });
  return NextResponse.json(updated);
}

export async function DELETE(_req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const draft = await prisma.postDraft.findUnique({ where: { id: params.id } });
  if (!draft || draft.userId !== session.user.id) {
    return NextResponse.json({ ok: true });
  }
  await prisma.postDraft.delete({ where: { id: params.id } });
  return NextResponse.json({ ok: true });
}
