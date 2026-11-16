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

// 日次 11-16 #2: 手動保存の連打で同一内容の下書きが増えないよう、
// 直近の手動下書きと内容が同一なら新規作成せず既存行を更新する。
function isSameDraft(
  a: any,
  b: { content: string; images: string[]; visibility: string; quotePostId: string | null; quoteMode: string; replyToId: string | null; pollDraft: any; attachmentMeta: any; altByUrl: any; replyPolicy: string; isSensitive: boolean }
): boolean {
  return (
    a.content === b.content &&
    JSON.stringify(a.images || []) === JSON.stringify(b.images || []) &&
    a.visibility === b.visibility &&
    (a.quotePostId || null) === (b.quotePostId || null) &&
    a.quoteMode === b.quoteMode &&
    (a.replyToId || null) === (b.replyToId || null) &&
    JSON.stringify(a.pollDraft ?? null) === JSON.stringify(b.pollDraft ?? null) &&
    JSON.stringify(a.attachmentMeta ?? null) === JSON.stringify(b.attachmentMeta ?? null) &&
    JSON.stringify(a.altByUrl ?? null) === JSON.stringify(b.altByUrl ?? null) &&
    // 19:41 #4: 返信ポリシー・センシティブも同一判定に入れる
    // (違う設定の下書きが「同じ内容」と見なされて上書きされないように)。
    (a.replyPolicy ?? "everyone") === b.replyPolicy &&
    !!(a.isSensitive ?? false) === b.isSensitive
  );
}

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
  // 日次 11-16 #1: 動画メタデータ (ポスター等) と画像の alt テキストも下書きに残す。
  // 復元時に動画メタ・alt が失われていた問題の対応。添付 URL のものだけに絞る。
  const attachmentMeta = Array.isArray(body.attachmentMeta)
    ? body.attachmentMeta.filter((m: any) => m && typeof m.url === "string" && images.includes(m.url)).slice(0, 4)
    : null;
  const altByUrl: Record<string, string> | null =
    body.altByUrl && typeof body.altByUrl === "object" && !Array.isArray(body.altByUrl)
      ? Object.fromEntries(
          Object.entries(body.altByUrl)
            .filter(([k, v]) => typeof k === "string" && typeof v === "string" && images.includes(k))
            .map(([k, v]) => [k, (v as string).slice(0, 200)])
        )
      : null;
  // 19:41 #4: 返信ポリシーとセンシティブ設定も下書きに残す。
  const replyPolicy = ["everyone", "following", "mentioned"].includes(body.replyPolicy) ? body.replyPolicy : "everyone";
  const isSensitive = !!body.isSensitive;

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
        data: { content, images, visibility, quotePostId, quoteMode, replyToId, pollDraft: pollDraft as any, attachmentMeta: attachmentMeta as any, altByUrl: altByUrl as any, replyPolicy, isSensitive },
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
    // 日次 11-16 #2: 連打で同じ内容の下書きが増えないよう、直近の手動下書きと
    // 内容が同一なら新規作成せず既存行を更新する。
    const latest = await prisma.postDraft.findFirst({
      where: { userId: session.user.id, isAuto: false },
      orderBy: { updatedAt: "desc" },
    });
    if (latest && isSameDraft(latest, { content, images, visibility, quotePostId, quoteMode, replyToId, pollDraft, attachmentMeta, altByUrl, replyPolicy, isSensitive })) {
      const updated = await prisma.postDraft.update({
        where: { id: latest.id },
        data: { content, images, visibility, quotePostId, quoteMode, replyToId, pollDraft: pollDraft as any, attachmentMeta: attachmentMeta as any, altByUrl: altByUrl as any, replyPolicy, isSensitive },
      });
      return NextResponse.json(updated);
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
      attachmentMeta: attachmentMeta as any,
      altByUrl: altByUrl as any,
      replyPolicy,
      isSensitive,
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
