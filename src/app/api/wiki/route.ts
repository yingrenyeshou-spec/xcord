// xcord Wiki: 公開ページ一覧 + ページ作成 (2026-12-09 Team A)。
// 閲覧は未ログイン可、作成はログイン必須 (投稿と同じ流儀)。
// draft は作成者本人・管理者のみに見せる。
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { Prisma } from "@prisma/client";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { getClientIp } from "@/lib/clientIp";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import { prismaErrorResponse } from "@/lib/apiErrors";
import { wikiPageCreateSchema } from "@/lib/validation";
import {
  decodeWikiCursor,
  encodeWikiCursor,
  ensureUniqueWikiSlug,
  extractWikiCategories,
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

// 一覧の各記事に categories を付ける (2026-12-14 Wiki品質改善)。
// 本文はクライアントへ送らない。表示する pageRows 分 (最大50件) の
// content だけを別クエリで取り、サーバー側で抽出する。本文全文を
// 一覧クエリに混ぜるとカーソル用の余分な1件まで転送するため分ける。
async function fetchCategoriesById(ids: string[]): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  if (ids.length === 0) return map;
  const rows = await prisma.wikiPage.findMany({
    where: { id: { in: ids } },
    select: { id: true, content: true },
  });
  for (const r of rows) map.set(r.id, extractWikiCategories(r.content));
  return map;
}

// GET /api/wiki?q=&category=&sort=updated|views|chars&limit=&cursor=
// { pages: [{ slug, title, summary, viewCount, charCount, updatedAt, author, categories }], nextCursor }
// category は本文中の [[カテゴリ:名前]] / [[Category:名前]] (ソートキー
// 付き [[カテゴリ:名前|キー]] も含む) での絞り込み。q は title / slug /
// summary / content を対象にする。
export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  // 2026-12-13 連続スイープ 0141 #3: 検索語に長さ上限 (他検索と同じ
  // 200字)。従来は無制限で、未認証のまま本文全文への部分一致スキャンに
  // 巨大な検索語を渡せた。
  const q = (searchParams.get("q") ?? "").trim().slice(0, 200);
  // カテゴリ名は extractWikiCategories と同じ規則 (1〜50字、[ ] | と
  // 制御文字なし)。空は絞り込みなし。不正な指定は黙って全件にせず 400。
  const category = (searchParams.get("category") ?? "").trim();
  if (category && (category.length > 50 || /[\[\]|\u0000-\u001f\u007f]/.test(category))) {
    return NextResponse.json({ error: "カテゴリが不正です" }, { status: 400 });
  }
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
  // 2026-12-13 連続スイープ 0141 #3: 一覧も wiki/top・editors と同じ
  // 30回/分 (ゲストはIP基準)。従来は未認証・制限なしで本文全文検索を
  // 連打できた。
  if (isRateLimited(`wiki-list:${viewer.userId ?? `ip:${getClientIp(req.headers)}`}`, 30, 60_000)) {
    return NextResponse.json({ error: "リクエストが多すぎます。しばらくしてから再度お試しください" }, { status: 429 });
  }

  // draft の可視性: 管理者は全件、ログイン中は自分の draft も含む、それ以外は published のみ。
  // (visibilityWhere と searchWhere は両方 OR を持つため、スプレッドで
  // マージすると片方が消える。AND 配列で組み合わせること)
  const visibilityWhere = viewer.isAdmin
    ? {}
    : viewer.userId
      ? { OR: [{ status: "published" }, { createdById: viewer.userId }] }
      : { status: "published" };
  // 空白 (全角含む) 区切りの複数語は AND 検索。各語は title / slug /
  // summary / content のどれかに部分一致すればよい (最大5語)。
  const terms = [...new Set(q.split(/[\s\u3000]+/).filter(Boolean))].slice(0, 5);
  const searchWhere =
    terms.length > 0
      ? {
          AND: terms.map((t) => ({
            OR: [
              { title: { contains: t, mode: "insensitive" as const } },
              { slug: { contains: t, mode: "insensitive" as const } },
              { summary: { contains: t, mode: "insensitive" as const } },
              { content: { contains: t, mode: "insensitive" as const } },
            ],
          })),
        }
      : {};
  // カテゴリ絞り込みは本文中の指定そのものへの部分一致 (大文字小文字は
  // 区別する。抽出側も Category: の綴りと名前をそのまま扱うため)。
  const categoryWhere = category
    ? {
        OR: [
          { content: { contains: `[[カテゴリ:${category}]]` } },
          { content: { contains: `[[カテゴリ:${category}|` } },
          { content: { contains: `[[Category:${category}]]` } },
          { content: { contains: `[[Category:${category}|` } },
        ],
      }
    : {};
  const where = { AND: [visibilityWhere, searchWhere, categoryWhere, { deletedAt: null }] };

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
        terms.length > 0
          ? Prisma.sql`AND ${Prisma.join(
              terms.map((t) => {
                const pat = `%${escapeLike(t)}%`;
                return Prisma.sql`(p."title" ILIKE ${pat} ESCAPE '\' OR p."slug" ILIKE ${pat} ESCAPE '\' OR p."summary" ILIKE ${pat} ESCAPE '\' OR p."content" ILIKE ${pat} ESCAPE '\')`;
              }),
              " AND ",
            )}`
          : Prisma.empty
      }
      ${
        category
          ? Prisma.sql`AND (p."content" LIKE ${`%[[カテゴリ:${escapeLike(category)}]]%`} ESCAPE '\' OR p."content" LIKE ${`%[[カテゴリ:${escapeLike(category)}|%`} ESCAPE '\' OR p."content" LIKE ${`%[[Category:${escapeLike(category)}]]%`} ESCAPE '\' OR p."content" LIKE ${`%[[Category:${escapeLike(category)}|%`} ESCAPE '\')`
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
    const categoriesById = await fetchCategoriesById(pageRows.map((r) => r.id));
    return NextResponse.json({
      pages: pageRows.map((r) => ({
        slug: r.slug,
        title: r.title,
        summary: r.summary,
        viewCount: r.viewCount,
        charCount: Number(r.charCount),
        updatedAt: r.updatedAt,
        categories: categoriesById.get(r.id) ?? [],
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
  // 2026-12-13 連続スイープ 0141 #3: 本文 (最大5万字) は一覧に不要
  // なので select で除外する。従来は select なしで最大51件分の行丸ごと
  // (本文込み) を取得し、charCount のためだけに転送していた。文字数は
  // LENGTH(content) だけを別クエリで取る (sort=chars の生SQLと同じ形)。
  const pages = await prisma.wikiPage.findMany({
    where: { ...where, ...cursorWhere },
    orderBy:
      sort === "views"
        ? [{ viewCount: "desc" }, { id: "desc" }]
        : [{ updatedAt: "desc" }, { id: "desc" }],
    take,
    select: {
      id: true,
      slug: true,
      title: true,
      summary: true,
      viewCount: true,
      updatedAt: true,
      author: { select: wikiAuthorSelect },
    },
  });
  const charCounts = new Map<string, number>();
  if (pages.length > 0) {
    const rows = await prisma.$queryRaw<{ id: string; charCount: number }[]>(
      Prisma.sql`SELECT "id", LENGTH("content") AS "charCount" FROM "WikiPage" WHERE "id" IN (${Prisma.join(pages.map((p) => p.id))})`,
    );
    for (const r of rows) charCounts.set(r.id, Number(r.charCount));
  }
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
  const categoriesById = await fetchCategoriesById(pageRows.map((p) => p.id));
  return NextResponse.json({
    pages: pageRows.map((p) => ({
      slug: p.slug,
      title: p.title,
      summary: p.summary,
      viewCount: p.viewCount,
      charCount: charCounts.get(p.id) ?? 0,
      updatedAt: p.updatedAt,
      categories: categoriesById.get(p.id) ?? [],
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
