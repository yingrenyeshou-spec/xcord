// xcord Wiki の共有ヘルパー (2026-12-09 Team A)。
// Team B (Wiki 画面)・Team C (ホーム表示・ランキング・AI 下書き) も
// 同じスコア定義・可視性ルールを使うための共通置き場。
import { getServerSession } from "next-auth";
import { authOptions } from "./auth";
import { prisma } from "./prisma";

export const wikiAuthorSelect = {
  id: true,
  username: true,
  displayName: true,
  avatarUrl: true,
} as const;

export type WikiViewer = {
  userId: string | null;
  isAdmin: boolean;
};

/**
 * 閲覧者を取得する。管理者かどうかは JWT クレームではなく DB の
 * User.isAdmin を読み直す (requireAdmin.ts と同じ C5 の方針。
 * 降格したら即座に draft の閲覧権限を失う)。
 */
export async function getWikiViewer(): Promise<WikiViewer> {
  const session = await getServerSession(authOptions);
  const userId = session?.user?.id ?? null;
  if (!userId) return { userId: null, isAdmin: false };
  const user = await prisma.user
    .findUnique({ where: { id: userId }, select: { isAdmin: true } })
    .catch(() => null);
  return { userId, isAdmin: user?.isAdmin === true };
}

/** draft ページを見られるのは作成者本人と管理者のみ。published は全員可。 */
export function canViewWikiPage(
  page: { status: string; createdById: string },
  viewer: WikiViewer,
): boolean {
  if (page.status !== "draft") return true;
  if (!viewer.userId) return false;
  return viewer.isAdmin || page.createdById === viewer.userId;
}

/**
 * ページを編集できるかどうか。draft は作成者本人・管理者のみ、
 * published はログインユーザー全員可。ただし 2026-12-11 Wiki 改善
 * 第1波から、published かつ isProtected のページは管理者のみ編集可。
 * 荒らし対策は将来の版管理・差し戻しで対応する (現状は全 revision を
 * 残すため、悪意ある編集もいつでも差し戻せる)。
 */
export function canEditWikiPage(
  page: { status: string; createdById: string; isProtected?: boolean },
  viewer: WikiViewer,
): boolean {
  if (!viewer.userId) return false;
  if (page.status === "draft") {
    return viewer.isAdmin || page.createdById === viewer.userId;
  }
  if (page.isProtected) {
    return viewer.isAdmin;
  }
  return true;
}

/** タイトルから URL 用 slug を作る (英数・ハイフン小文字)。日本語だけの
 *  title など英数を含まない場合は wiki-xxxxxx のフォールバック。 */
export function slugifyWikiTitle(title: string): string {
  const base = title
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-")
    .slice(0, 80);
  if (base) return base;
  return `wiki-${Math.random().toString(36).slice(2, 8)}`;
}

/** slug の重複時は末尾に -2, -3… を付けて空きを探す。 */
export async function ensureUniqueWikiSlug(base: string): Promise<string> {
  let slug = base;
  let n = 2;
  for (;;) {
    const existing = await prisma.wikiPage.findUnique({
      where: { slug },
      select: { id: true },
    });
    if (!existing) return slug;
    slug = `${base}-${n}`;
    n += 1;
  }
}

/** 編集者スコア = 正の charsAdded 合計 + 50 × 編集回数 (Team C と同定義)。 */
export function wikiEditorScore(positiveCharsAdded: number, edits: number): number {
  return positiveCharsAdded + 50 * edits;
}

/** 記事スコア = viewCount + charCount/100 (Team C と同定義)。 */
export function wikiArticleScore(viewCount: number, charCount: number): number {
  return viewCount + charCount / 100;
}

/** 一覧・トップ記事用のカーソル (opaque。{ k: ソートキー, id } を base64url 化)。 */
export function encodeWikiCursor(key: string | number, id: string): string {
  return Buffer.from(JSON.stringify({ k: key, id }), "utf8").toString("base64url");
}

export function decodeWikiCursor(cursor: string): { k: string | number; id: string } | null {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (typeof parsed !== "object" || parsed === null) return null;
    const { k, id } = parsed as { k?: unknown; id?: unknown };
    if ((typeof k !== "string" && typeof k !== "number") || typeof id !== "string" || !id) return null;
    return { k, id };
  } catch {
    return null;
  }
}

/**
 * 本文中のカテゴリ指定 [[カテゴリ:名前]] / [[Category:名前]] を
 * 出現順・重複なしで抽出する (2026-12-14 Wiki品質改善)。
 * MediaWiki 互換のソートキー付き [[カテゴリ:名前|キー]] も名前だけ取る。
 * 名前は前後の空白を落とし、1〜50字で [ ] | 改行・制御文字を含まない
 * ものだけ有効 (51字以上は切り詰めず無効として捨てる。切り詰めると
 * 本文に無いカテゴリ名が生まれ、カテゴリ絞り込みと食い違うため)。
 * 最大10件。描画側 (aiMarkdown.tsx) も同じ規則で本文から隠すが、
 * あちらはクライアント用でこのファイル (next-auth/prisma) を
 * import できないため、判定は両所に置いてある。規則を変えるときは
 * 両方と /api/wiki のカテゴリ絞り込みを揃えること。
 * 正規表現は内側に [ ] を含めないため、[[ の繰り返しでも線形に近い。
 */
export function extractWikiCategories(content: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const re = /\[\[(?:カテゴリ|Category):([^\[\]\n]{1,200})\]\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    const name = m[1].split("|")[0].trim();
    if (!name || name.length > 50) continue;
    if (/[\[\]|\u0000-\u001f\u007f]/.test(name)) continue;
    if (seen.has(name)) continue;
    seen.add(name);
    out.push(name);
    if (out.length >= 10) break;
  }
  return out;
}

/** 空文字の summary は null 扱いにする ("" を保存しない)。 */
export function normalizeWikiSummary(summary: string | null | undefined): string | null {
  if (summary == null) return null;
  const trimmed = summary.trim();
  return trimmed === "" ? null : trimmed;
}
