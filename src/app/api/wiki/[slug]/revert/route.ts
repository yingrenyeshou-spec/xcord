// xcord Wiki: 版への差し戻し (2026-12-09 Team A、2026-12-11 改善第1波)。
// ログイン必須。指定版の content で新しい revision を作る。
// editSummary は自動で「{版の日時}の版へ差し戻し」。
// 権限は PATCH と同じ (draft は作成者本人・管理者のみ、
// published はログインユーザー全員可。isProtected は管理者のみ)。
// レート制限は PATCH とは別の wiki:revert バケット (20回/10分)。
// 削除済みページは 404。
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import { prismaErrorResponse } from "@/lib/apiErrors";
import { wikiRevertSchema } from "@/lib/validation";
import { canEditWikiPage, getWikiViewer, wikiAuthorSelect } from "@/lib/wiki";

const revertDateFormat = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

export async function POST(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const meId = session.user.id;

  if (isRateLimited(`wiki:revert:${meId}`, 20, 10 * 60_000)) {
    return NextResponse.json({ error: "編集回数が多すぎます。しばらくしてから再度お試しください" }, { status: 429 });
  }

  let body: unknown;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }

  const parsed = wikiRevertSchema.safeParse(body);
  if (!parsed.success) {
    const msg = parsed.error.issues[0]?.message;
    return NextResponse.json({ error: msg || "入力内容を確認してください" }, { status: 400 });
  }

  const { slug } = await params;
  const page = await prisma.wikiPage.findUnique({ where: { slug } });
  if (!page || page.deletedAt) return NextResponse.json({ error: "ページが見つかりません" }, { status: 404 });

  const viewer = await getWikiViewer();
  if (!canEditWikiPage(page, viewer)) {
    return NextResponse.json({ error: "このページを編集する権限がありません" }, { status: 403 });
  }

  const revision = await prisma.wikiRevision.findFirst({
    where: { id: parsed.data.revisionId, pageId: page.id },
  });
  if (!revision) return NextResponse.json({ error: "版が見つかりません" }, { status: 404 });

  if (revision.content === page.content) {
    return NextResponse.json({ error: "現在の内容と同じ版です" }, { status: 400 });
  }

  const charsAdded = revision.content.length - page.content.length;
  const editSummary = `${revertDateFormat.format(revision.createdAt)}の版へ差し戻し`;

  try {
    const updated = await prisma.$transaction(async (tx) => {
      await tx.wikiRevision.create({
        data: {
          pageId: page.id,
          content: revision.content,
          summary: revision.summary,
          editSummary,
          editorId: meId,
          charsAdded,
        },
      });
      // 同時に別の保存が入っていたら上書きせず 409 にする。
      const res = await tx.wikiPage.updateMany({
        where: { id: page.id, updatedAt: page.updatedAt },
        data: { content: revision.content, summary: revision.summary, updatedById: meId },
      });
      if (res.count === 0) throw new Error("WIKI_CONFLICT");
      return tx.wikiPage.update({
        where: { id: page.id },
        data: {
          content: revision.content,
          summary: revision.summary,
          updatedById: meId,
        },
        include: {
          author: { select: wikiAuthorSelect },
          lastEditor: { select: wikiAuthorSelect },
        },
      });
    });
    return NextResponse.json({
      slug: updated.slug,
      title: updated.title,
      content: updated.content,
      summary: updated.summary,
      status: updated.status,
      viewCount: updated.viewCount,
      updatedAt: updated.updatedAt,
      author: updated.author,
      lastEditor: updated.lastEditor,
    });
  } catch (err) {
    if (err instanceof Error && err.message === "WIKI_CONFLICT") {
      return NextResponse.json({ error: "他の人がこの記事を更新しました。最新の内容を確認してからやり直してください" }, { status: 409 });
    }
    return prismaErrorResponse(err, "POST /api/wiki/[slug]/revert");
  }
}
