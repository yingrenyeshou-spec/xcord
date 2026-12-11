// xcord Wiki: ページ詳細 + 編集 (2026-12-09 Team A)。
// 閲覧は未ログイン可。draft は作成者本人・管理者のみ。
// 編集はログイン必須。draft の編集は作成者本人・管理者のみ、
// published の編集はログインユーザー全員可。
// 荒らし対策は将来の版管理・差し戻しで対応する (全 revision を残すため、
// 悪意ある編集もいつでも差し戻せる)。現状は編集権限で絞らない。
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { getClientIp } from "@/lib/clientIp";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import { prismaErrorResponse } from "@/lib/apiErrors";
import { wikiPageUpdateSchema } from "@/lib/validation";
import {
  canEditWikiPage,
  canViewWikiPage,
  getWikiViewer,
  normalizeWikiSummary,
  wikiAuthorSelect,
} from "@/lib/wiki";

type PageWithUsers = {
  slug: string;
  title: string;
  content: string;
  summary: string | null;
  status: string;
  viewCount: number;
  updatedAt: Date;
  author: { id: string; username: string; displayName: string; avatarUrl: string | null };
  lastEditor: { id: string; username: string; displayName: string; avatarUrl: string | null } | null;
};

function toDetail(page: PageWithUsers) {
  return {
    slug: page.slug,
    title: page.title,
    content: page.content,
    summary: page.summary,
    status: page.status,
    viewCount: page.viewCount,
    updatedAt: page.updatedAt,
    author: page.author,
    lastEditor: page.lastEditor,
  };
}

// GET /api/wiki/[slug]
// 閲覧カウントは同一ユーザー・同一 slug で1時間に1回まで加算する
// (isRateLimited を流用。未ログインは IP ベースのキー)。
export async function GET(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const page = await prisma.wikiPage.findUnique({
    where: { slug },
    include: {
      author: { select: wikiAuthorSelect },
      lastEditor: { select: wikiAuthorSelect },
    },
  });
  if (!page) return NextResponse.json({ error: "ページが見つかりません" }, { status: 404 });

  const viewer = await getWikiViewer();
  if (!canViewWikiPage(page, viewer)) {
    // draft の存在自体を漏らさないため 404 にする。
    return NextResponse.json({ error: "ページが見つかりません" }, { status: 404 });
  }

  const viewKey = viewer.userId
    ? `wiki:view:${slug}:user:${viewer.userId}`
    : `wiki:view:${slug}:ip:${getClientIp(req.headers)}`;
  let viewCount = page.viewCount;
  if (!isRateLimited(viewKey, 1, 60 * 60_000)) {
    const updated = await prisma.wikiPage
      .update({ where: { id: page.id }, data: { viewCount: { increment: 1 } }, select: { viewCount: true } })
      .catch(() => null);
    if (updated) viewCount = updated.viewCount;
  }

  return NextResponse.json(toDetail({ ...page, viewCount }));
}

// PATCH /api/wiki/[slug] — revision を新規作成し、ページを更新する。
// body { content, summary?, editSummary? }。レート制限 20回/10分。
export async function PATCH(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const meId = session.user.id;

  if (isRateLimited(`wiki:edit:${meId}`, 20, 10 * 60_000)) {
    return NextResponse.json({ error: "編集回数が多すぎます。しばらくしてから再度お試しください" }, { status: 429 });
  }

  let body: unknown;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }

  const parsed = wikiPageUpdateSchema.safeParse(body);
  if (!parsed.success) {
    const msg = parsed.error.issues[0]?.message;
    return NextResponse.json({ error: msg || "入力内容を確認してください" }, { status: 400 });
  }

  const { slug } = await params;
  const page = await prisma.wikiPage.findUnique({ where: { slug } });
  if (!page) return NextResponse.json({ error: "ページが見つかりません" }, { status: 404 });

  const viewer = await getWikiViewer();
  if (!canEditWikiPage(page, viewer)) {
    return NextResponse.json({ error: "このページを編集する権限がありません" }, { status: 403 });
  }

  const { content } = parsed.data;
  // summary 未指定は現行維持、指定あり (null 含む) は置き換え。
  const summary =
    parsed.data.summary !== undefined ? normalizeWikiSummary(parsed.data.summary) : page.summary;
  const editSummary = normalizeWikiSummary(parsed.data.editSummary);
  const charsAdded = content.length - page.content.length;

  try {
    const updated = await prisma.$transaction(async (tx) => {
      await tx.wikiRevision.create({
        data: {
          pageId: page.id,
          content,
          summary,
          editSummary,
          editorId: meId,
          charsAdded,
        },
      });
      return tx.wikiPage.update({
        where: { id: page.id },
        data: {
          content,
          summary,
          updatedById: meId,
        },
        include: {
          author: { select: wikiAuthorSelect },
          lastEditor: { select: wikiAuthorSelect },
        },
      });
    });
    return NextResponse.json(toDetail(updated));
  } catch (err) {
    return prismaErrorResponse(err, "PATCH /api/wiki/[slug]");
  }
}
