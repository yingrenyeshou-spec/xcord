// xcord Wiki: ページ詳細 + 編集 + 削除 (2026-12-09 Team A、2026-12-11 改善第1波)。
// 閲覧は未ログイン可。draft は作成者本人・管理者のみ。
// 編集はログイン必須。draft の編集は作成者本人・管理者のみ、
// published の編集はログインユーザー全員可。ただし isProtected の
// ページは管理者のみ編集可。削除済み (deletedAt あり) は全 API で 404 扱い。
// PATCH は content 未指定でも可 (status / title / isProtected だけの変更は
// revision を作らない)。baseUpdatedAt 指定時は競合検出 (409)。
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { getClientIp } from "@/lib/clientIp";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import { prismaErrorResponse } from "@/lib/apiErrors";
import { logAudit } from "@/lib/auditLog";
import { wikiPageUpdateSchema } from "@/lib/validation";
import {
  canEditWikiPage,
  canViewWikiPage,
  getWikiViewer,
  normalizeWikiSummary,
  wikiAuthorSelect,
  type WikiViewer,
} from "@/lib/wiki";

type PageWithUsers = {
  slug: string;
  title: string;
  content: string;
  summary: string | null;
  status: string;
  isProtected: boolean;
  viewCount: number;
  updatedAt: Date;
  author: { id: string; username: string; displayName: string; avatarUrl: string | null };
  lastEditor: { id: string; username: string; displayName: string; avatarUrl: string | null } | null;
};

function toDetail(page: PageWithUsers, viewer: WikiViewer) {
  return {
    slug: page.slug,
    title: page.title,
    content: page.content,
    summary: page.summary,
    status: page.status,
    isProtected: page.isProtected,
    canProtect: viewer.isAdmin,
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
  if (!page || page.deletedAt) return NextResponse.json({ error: "ページが見つかりません" }, { status: 404 });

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
    // 2026-12-14 競合誤検出修正: prisma.wikiPage.update は @updatedAt を
    // 進めるため、閲覧しただけで updatedAt が変わり、編集保存時の
    // baseUpdatedAt 照合が必ず不一致 (409) になっていた。
    // 生 SQL で viewCount だけを増やし、updatedAt は触らない。
    const rows = await prisma
      .$queryRaw<Array<{ viewCount: number }>>`
        UPDATE "WikiPage" SET "viewCount" = "viewCount" + 1
        WHERE "id" = ${page.id}
        RETURNING "viewCount" AS "viewCount"
      `
      .catch(() => null);
    if (rows?.[0]) viewCount = rows[0].viewCount;
  }

  return NextResponse.json(toDetail({ ...page, viewCount }, viewer));
}

// PATCH /api/wiki/[slug] — revision を新規作成し、ページを更新する。
// body { content?, summary?, editSummary?, status?, title?, baseUpdatedAt?, isProtected? }。
// content 未指定時は revision を作らずページフィールドだけ更新する。
// baseUpdatedAt 指定時は DB の updatedAt とミリ秒単位で照合し、不一致なら 409。
// isProtected の変更は管理者のみ。レート制限 20回/10分。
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
  if (!page || page.deletedAt) return NextResponse.json({ error: "ページが見つかりません" }, { status: 404 });

  const viewer = await getWikiViewer();
  if (!canEditWikiPage(page, viewer)) {
    return NextResponse.json({ error: "このページを編集する権限がありません" }, { status: 403 });
  }

  // isProtected の変更は管理者のみ。
  if (parsed.data.isProtected !== undefined && !viewer.isAdmin) {
    return NextResponse.json({ error: "保護設定を変更する権限がありません" }, { status: 403 });
  }

  // 公開状態の変更 (下書きへの戻し・公開) は作成者本人・管理者のみ。
  // 従来は編集できる人なら誰でも published → draft にでき、他人の記事を
  // 非公開にできてしまっていた。
  if (
    parsed.data.status !== undefined &&
    parsed.data.status !== page.status &&
    !viewer.isAdmin &&
    page.createdById !== meId
  ) {
    return NextResponse.json({ error: "公開状態を変更する権限がありません" }, { status: 403 });
  }

  // 同時編集の競合検出 (content の有無にかかわらず判定する)。
  // 409 には最新の内容を添え、クライアントが3-wayマージできるようにする。
  const conflictResponse = (latest: { title: string; content: string; summary: string | null; updatedAt: Date }) =>
    NextResponse.json(
      {
        error: "他の人がこの記事を更新しました。最新の内容を確認してから保存してください",
        latest: {
          title: latest.title,
          content: latest.content,
          summary: latest.summary,
          updatedAt: latest.updatedAt,
        },
      },
      { status: 409 },
    );
  if (parsed.data.baseUpdatedAt !== undefined) {
    const baseMs = new Date(parsed.data.baseUpdatedAt).getTime();
    if (Number.isNaN(baseMs)) {
      return NextResponse.json({ error: "baseUpdatedAt が不正です" }, { status: 400 });
    }
    if (baseMs !== page.updatedAt.getTime()) return conflictResponse(page);
  }

  // 変更のない content は revision を作らない (空編集で履歴が汚れるのを防ぐ)。
  const content =
    parsed.data.content !== undefined && parsed.data.content !== page.content
      ? parsed.data.content
      : undefined;
  // summary 未指定は現行維持、指定あり (null 含む) は置き換え。
  const summary =
    parsed.data.summary !== undefined ? normalizeWikiSummary(parsed.data.summary) : page.summary;
  const editSummary = normalizeWikiSummary(parsed.data.editSummary);
  const pageData: {
    summary?: string | null;
    title?: string;
    status?: string;
    isProtected?: boolean;
    updatedById: string;
    content?: string;
  } = { updatedById: meId };
  if (parsed.data.summary !== undefined) pageData.summary = summary;
  if (parsed.data.title !== undefined) pageData.title = parsed.data.title;
  if (parsed.data.status !== undefined) pageData.status = parsed.data.status;
  if (parsed.data.isProtected !== undefined) pageData.isProtected = parsed.data.isProtected;

  try {
    const include = {
      author: { select: wikiAuthorSelect },
      lastEditor: { select: wikiAuthorSelect },
    };
    // 比較して書き込む (compare-and-set)。上の baseUpdatedAt 照合と実際の更新の
    // 間に別の保存が入っても、updatedAt が変わっていれば 0 件更新で検出できる。
    const updated = await prisma.$transaction(async (tx) => {
      const res = await tx.wikiPage.updateMany({
        where: { id: page.id, updatedAt: page.updatedAt },
        data: content === undefined ? pageData : { ...pageData, content, summary },
      });
      if (res.count === 0) return null;
      if (content !== undefined) {
        await tx.wikiRevision.create({
          data: {
            pageId: page.id,
            content,
            summary,
            editSummary,
            editorId: meId,
            charsAdded: content.length - page.content.length,
          },
        });
      }
      return tx.wikiPage.findUnique({ where: { id: page.id }, include });
    });
    if (!updated) {
      const latest = await prisma.wikiPage.findUnique({ where: { id: page.id } });
      if (!latest || latest.deletedAt) return NextResponse.json({ error: "ページが見つかりません" }, { status: 404 });
      return conflictResponse(latest);
    }
    return NextResponse.json(toDetail(updated, viewer));
  } catch (err) {
    return prismaErrorResponse(err, "PATCH /api/wiki/[slug]");
  }
}

// DELETE /api/wiki/[slug] — 論理削除 (2026-12-11 Wiki 改善第1波)。
// ログイン必須。作成者本人または管理者のみ。deletedAt を入れ、revision は残す。
// 成功時は監査ログに残し、{ ok: true } を返す。
export async function DELETE(_req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const meId = session.user.id;

  // 2026-12-12 連続スイープ 0941 #2: 兄弟 PATCH (wiki:edit 20回/10分) と
  // 同じく削除にもレート制限を付ける (10回/時)。
  if (isRateLimited(`wiki:delete:${meId}`, 10, 60 * 60_000)) {
    return NextResponse.json({ error: "削除回数が多すぎます。しばらくしてから再度お試しください" }, { status: 429 });
  }

  const { slug } = await params;
  const page = await prisma.wikiPage.findUnique({ where: { slug } });
  if (!page || page.deletedAt) return NextResponse.json({ error: "ページが見つかりません" }, { status: 404 });

  const viewer = await getWikiViewer();
  if (!viewer.isAdmin && page.createdById !== meId) {
    return NextResponse.json({ error: "このページを削除する権限がありません" }, { status: 403 });
  }

  try {
    await prisma.wikiPage.update({
      where: { id: page.id },
      data: { deletedAt: new Date() },
    });
    await logAudit({
      actorId: meId,
      action: "wiki.delete",
      targetType: "wikiPage",
      targetId: page.id,
      targetName: page.title,
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return prismaErrorResponse(err, "DELETE /api/wiki/[slug]");
  }
}
