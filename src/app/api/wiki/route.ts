// xcord Wiki: 公開ページ一覧 + ページ作成 (2026-12-09 Team A)。
// 閲覧は未ログイン可、作成はログイン必須 (投稿と同じ流儀)。
// draft は作成者本人・管理者のみに見せる。
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { Prisma } from "@prisma/client";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import { prismaErrorResponse } from "@/lib/apiErrors";
import { wikiPageCreateSchema } from "@/lib/validation";
import {
  decodeWikiCursor,
  encodeWikiCursor,
  ensureUniqueWikiSlug,
  getWikiViewer,
  normalizeWikiSummary,
  slugifyWikiTitle,
  wikiAuthorSelect,
} from "@/lib/wiki";

function parseLimit(raw: string | null, fallback: number, max: number): number {
  const n = Number.parseInt(raw ?? "", 10);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(n, max);
}

// ILIKE 用に % / _ / \ をエスケープする (Prisma の contains と同じく
// ユーザー入力のワイルドカードを検索条件にしない)。
function escapeLike(q: string): string {
  return q.replace(/[\\%_]/g, (c) => `\\${c}`);
}

// GET /api/wiki?q=&sort=updated|views|chars&limit=&cursor=
// { pages: [{ slug, title, summary, viewCount, charCount, updatedAt, author }], nextCursor }
export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const q = (searchParams.get("q") ?? "").trim();
  const sort = searchParams.get("sort") ?? "updated";
  if (sort !== "updated" && sort !== "views" && sort !== "chars") {
    return NextResponse.json({ error: "sort は updated / views / chars のいずれかです" }, { status: 400 });
  }
  const limit = parseLimit(searchParams.get("limit"), 20, 50);
  const cursorParam = searchParams.get("cursor");
  const cursor = cursorParam ? decodeWikiCursor(cursorParam) : null;
  if (cursorParam && !cursor) {
    return NextResponse.json({ error: "カーソルが不正です" }, { status: 400 });
  }
  // 2026-12-09 1741 #2: sort=updated のカーソルは日付文字列のはずだが、
  // decodeWikiCursor は文字列なら何でも通すため、Invalid Date が
  // Prisma に渡って 500 になっていた。日付として読めない k は 400。
  if (cursor && sort === "updated" && typeof cursor.k === "string" && Number.isNaN(Date.parse(cursor.k))) {
    return NextResponse.json({ error: "カーソルが不正です" }, { status: 400 });
  }

  const viewer = await getWikiViewer();

  // draft の可視性: 管理者は全件、ログイン中は自分の draft も含む、それ以外は published のみ。
  // (visibilityWhere と searchWhere は両方 OR を持つため、スプレッドで
  // マージすると片方が消える。AND 配列で組み合わせること)
  const visibilityWhere = viewer.isAdmin
    ? {}
    : viewer.userId
      ? { OR: [{ status: "published" }, { createdById: viewer.userId }] }
      : { status: "published" };
  const searchWhere = q
    ? {
        OR: [
          { title: { contains: q, mode: "insensitive" as const } },
          { slug: { contains: q, mode: "insensitive" as const } },
          { content: { contains: q, mode: "insensitive" as const } },
        ],
      }
    : {};
  const where = { AND: [visibilityWhere, searchWhere, { deletedAt: null }] };

  const take = limit + 1;

  // sort=chars だけは LENGTH(content) での並び替えが必要なため生 SQL。
  // (Prisma の orderBy では文字列長のソートができない)
  if (sort === "chars") {
    const key = typeof cursor?.k === "number" ? cursor.k : null;
    const rows = await prisma.$queryRaw<
      {
        slug: string;
        title: string;
        summary: string | null;
        viewCount: number;
        charCount: number;
        updatedAt: Date;
        id: string;
        authorId: string;
        authorUsername: string;
        authorDisplayName: string;
        authorAvatarUrl: string | null;
      }[]
    >(Prisma.sql`
      SELECT p."id", p."slug", p."title", p."summary", p."viewCount",
        LENGTH(p."content") AS "charCount", p."updatedAt",
        u."id" AS "authorId", u."username" AS "authorUsername",
        u."displayName" AS "authorDisplayName", u."avatarUrl" AS "authorAvatarUrl"
      FROM "WikiPage" p
      JOIN "User" u ON u."id" = p."createdById"
      WHERE ${
        viewer.isAdmin
          ? Prisma.sql`TRUE`
          : viewer.userId
            ? Prisma.sql`(p."status" = 'published' OR p."createdById" = ${viewer.userId})`
            : Prisma.sql`p."status" = 'published'`
      }
      AND p."deletedAt" IS NULL
      ${
        q
          ? Prisma.sql`AND (p."title" ILIKE ${`%${escapeLike(q)}%`} ESCAPE '\' OR p."slug" ILIKE ${`%${escapeLike(q)}%`} ESCAPE '\' OR p."content" ILIKE ${`%${escapeLike(q)}%`} ESCAPE '\')`
          : Prisma.empty
      }
      ${
        cursor && key !== null
          ? Prisma.sql`AND (LENGTH(p."content") < ${key} OR (LENGTH(p."content") = ${key} AND p."id" < ${cursor.id}))`
          : Prisma.empty
      }
      ORDER BY LENGTH(p."content") DESC, p."id" DESC
      LIMIT ${take}
    `);
    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const last = pageRows[pageRows.length - 1];
    return NextResponse.json({
      pages: pageRows.map((r) => ({
        slug: r.slug,
        title: r.title,
        summary: r.summary,
        viewCount: r.viewCount,
        charCount: Number(r.charCount),
        updatedAt: r.updatedAt,
        author: {
          id: r.authorId,
          username: r.authorUsername,
          displayName: r.authorDisplayName,
          avatarUrl: r.authorAvatarUrl,
        },
      })),
      nextCursor: hasMore && last ? encodeWikiCursor(Number(last.charCount), last.id) : null,
    });
  }

  // sort=updated / views は findMany + カーソル where (me/blocks と同じ形)。
  const cursorWhere =
    cursor && sort === "updated" && typeof cursor.k === "string"
      ? {
          OR: [{ updatedAt: { lt: new Date(cursor.k) } }, { updatedAt: new Date(cursor.k), id: { lt: cursor.id } }],
        }
      : cursor && sort === "views" && typeof cursor.k === "number"
        ? {
            OR: [{ viewCount: { lt: cursor.k } }, { viewCount: cursor.k, id: { lt: cursor.id } }],
          }
        : {};
  const pages = await prisma.wikiPage.findMany({
    where: { ...where, ...cursorWhere },
    orderBy:
      sort === "views"
        ? [{ viewCount: "desc" }, { id: "desc" }]
        : [{ updatedAt: "desc" }, { id: "desc" }],
    take,
    include: { author: { select: wikiAuthorSelect } },
  });
  const hasMore = pages.length > limit;
  const pageRows = hasMore ? pages.slice(0, limit) : pages;
  const last = pageRows[pageRows.length - 1];
  const nextCursor =
    hasMore && last
      ? encodeWikiCursor(
          sort === "views" ? last.viewCount : last.updatedAt.toISOString(),
          last.id,
        )
      : null;
  return NextResponse.json({
    pages: pageRows.map((p) => ({
      slug: p.slug,
      title: p.title,
      summary: p.summary,
      viewCount: p.viewCount,
      charCount: p.content.length,
      updatedAt: p.updatedAt,
      author: p.author,
    })),
    nextCursor,
  });
}

// POST /api/wiki — ページ作成。作成と同時に revision 1 を作る。
// body { title, slug?, content, summary? }。slug 重複は 409。
// レート制限 10回/10分。status は常に published で作る
// (AI 下書きの draft 作成は Team C の /api/wiki/ai-draft が担う)。
export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const meId = session.user.id;

  if (isRateLimited(`wiki:create:${meId}`, 10, 10 * 60_000)) {
    return NextResponse.json({ error: "作成回数が多すぎます。しばらくしてから再度お試しください" }, { status: 429 });
  }

  let body: unknown;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }

  const parsed = wikiPageCreateSchema.safeParse(body);
  if (!parsed.success) {
    const msg = parsed.error.issues[0]?.message;
    return NextResponse.json({ error: msg || "入力内容を確認してください" }, { status: 400 });
  }
  const { title, content } = parsed.data;
  const summary = normalizeWikiSummary(parsed.data.summary);

  // slug 指定時は重複を 409 で返す。未指定時は title から生成し、
  // 重複時は -2, -3… を付ける (ensureUniqueWikiSlug)。
  let slug: string;
  if (parsed.data.slug) {
    slug = parsed.data.slug;
    const existing = await prisma.wikiPage.findUnique({ where: { slug }, select: { id: true } });
    if (existing) return NextResponse.json({ error: "その slug は既に使われています" }, { status: 409 });
  } else {
    slug = await ensureUniqueWikiSlug(slugifyWikiTitle(title));
  }

  try {
    const page = await prisma.$transaction(async (tx) => {
      const created = await tx.wikiPage.create({
        data: {
          slug,
          title,
          content,
          summary,
          status: "published",
          createdById: meId,
          updatedById: meId,
        },
        include: { author: { select: wikiAuthorSelect } },
      });
      await tx.wikiRevision.create({
        data: {
          pageId: created.id,
          content,
          summary,
          editSummary: "新規作成",
          editorId: meId,
          charsAdded: content.length,
        },
      });
      return created;
    });
    return NextResponse.json(
      {
        slug: page.slug,
        title: page.title,
        content: page.content,
        summary: page.summary,
        status: page.status,
        viewCount: page.viewCount,
        updatedAt: page.updatedAt,
        author: page.author,
        lastEditor: page.author,
      },
      { status: 201 },
    );
  } catch (err) {
    return prismaErrorResponse(err, "POST /api/wiki");
  }
}
