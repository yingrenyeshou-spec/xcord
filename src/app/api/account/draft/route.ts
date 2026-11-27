// GET /api/account/draft → { ok, content } (無ければ "")
// PUT /api/account/draft { content } → { ok }
// content は最大 5000文字。投稿の500字制限はユーザー決定で撤廃方針のため
// API 側で500字制限はかけない。
// 下書きは既存 PostDraft の自動下書き行 (isAuto=true) を1ユーザー1件として使う。
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  err,
  findAccountDraft,
  MAX_DRAFT_CHARS,
  readJsonBody,
  requireUserId,
  unauth,
} from "@/lib/accountSyncServer";

export async function GET() {
  const userId = await requireUserId();
  if (!userId) return unauth();

  const draft = await findAccountDraft(userId);
  return NextResponse.json({ ok: true, content: draft?.content ?? "" });
}

export async function PUT(req: Request) {
  const userId = await requireUserId();
  if (!userId) return unauth();

  const parsed = await readJsonBody(req);
  if (parsed.ok === false) return parsed.res; // tsconfig は strict:false のため !parsed.ok では絞り込めない (Team C 修正)
  const body = (parsed.body ?? {}) as Record<string, unknown>;

  if (typeof body.content !== "string") {
    return err(400, "content は文字列が必要です");
  }
  if (body.content.length > MAX_DRAFT_CHARS) {
    return err(400, "content が長すぎます (上限 5000文字)");
  }

  const existing = await findAccountDraft(userId);
  if (existing) {
    await prisma.postDraft.update({
      where: { id: existing.id },
      data: { content: body.content },
    });
  } else {
    await prisma.postDraft.create({
      data: { userId, content: body.content, isAuto: true },
    });
  }
  return NextResponse.json({ ok: true });
}
