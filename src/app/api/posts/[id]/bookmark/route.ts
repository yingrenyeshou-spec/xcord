import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canInteractWithPost } from "@/lib/postAccess";
import { isRateLimited } from "@/lib/rateLimit";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import { safeText } from "@/lib/validation";
import { hasActiveTimeout } from "@/lib/timeout";
import { requireAdminSession } from "@/lib/requireAdmin";

// ブックマークの追加/解除(Xと同様、通知は発生しない非公開の保存操作)
// P1-13: { folder } を付けると、既存ブックマークのフォルダ移動だけを行う
// (解除はしない)。新規作成時はそのフォルダに入れる。フォルダ名は最大 30 文字。
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const userId = session.user.id;
  const postId = params.id;
  // 2026-11-24 19:41 #9: ブックマーク連打のレート制限 (リアクション／
  // リポストと同じ 50回/30秒)。認証直後・処理前に置く (解除・フォルダ移動も
  // 含めて数えるのは reaction／repost と同じ)。
  if (isRateLimited(`post-bookmark:${userId}`, 50, 30_000)) {
    return NextResponse.json({ error: "ブックマークが多すぎます。少し待ってください" }, { status: 429 });
  }
  // 2026-12-04 連続スイープ 1141 #20: 生 req.json() を parseJsonBody に寄せる
  // (1MB 上限・413)。不正 JSON・空ボディは従来通り null 扱い。
  let body: any;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  // 2026-12-13 連続スイープ 0741 #37: folder が非文字列 (数値・null 等)
  // のとき、従来はフォルダ未指定扱いになり既存ブックマークが解除されて
  // いた。キーが存在して文字列でない場合は 400。30文字超も無言で
  // 切り捨てず 400。
  if (body && typeof body === "object" && "folder" in body && typeof body.folder !== "string") {
    return NextResponse.json({ error: "フォルダ名は文字列で入力してください" }, { status: 400 });
  }
  // 2026-12-15 連続スイープ 0741 #17: desired-state 化。{ bookmarked }
  // を送ると「その状態にする」冪等操作になり、並行トグルで意図と応答が
  // ずれない。folder 指定は bookmarked:true を含意する。未指定は従来の
  // トグル (ロック内で再確認するため並行でも直列に反転する)。
  if (body && typeof body === "object" && "bookmarked" in body && typeof body.bookmarked !== "boolean") {
    return NextResponse.json({ error: "bookmarked は真偽値で入力してください" }, { status: 400 });
  }
  if (typeof body?.folder === "string" && body?.bookmarked === false) {
    return NextResponse.json({ error: "フォルダ指定とブックマーク解除は同時に指定できません" }, { status: 400 });
  }
  const hasFolder = typeof body?.folder === "string";
  const desired: boolean | undefined = hasFolder
    ? true
    : typeof body?.bookmarked === "boolean"
      ? body.bookmarked
      : undefined;
  const folderRaw = typeof body?.folder === "string" ? body.folder.trim() : "";
  if (folderRaw.length > 30) {
    return NextResponse.json({ error: "フォルダ名は30文字までです" }, { status: 400 });
  }
  // 2026-12-12 連続スイープ 1541 #9: "all" は一覧側で「全フォルダ」の
  // 予約名 (folder=all) のため、同名フォルダを作るとそのフォルダだけ
  // 表示できない。大小違い・前後空白 (trim 済み) 含めて拒否する。
  // 2026-12-13 連続スイープ 0741 #37: "default" は「未分類」の実体名
  // のため予約する。正確に "default" の指定は未分類そのもの (UI の
  // フォルダ移動セレクトが送る) として許可し、大小違い ("Default" 等)
  // の別フォルダ化だけ拒否する。フォルダ作成 UI 側でも "default" を弾く。
  if (folderRaw.toLowerCase() === "all") {
    return NextResponse.json({ error: "「all」というフォルダ名は使用できません" }, { status: 400 });
  }
  if (folderRaw.toLowerCase() === "default" && folderRaw !== "default") {
    return NextResponse.json({ error: "「default」というフォルダ名は使用できません" }, { status: 400 });
  }
  // 17:41 11-16 #4: フォルダ名にも制御文字チェックを通す（空なら default）。
  let folder = "default";
  if (folderRaw) {
    const parsed = safeText(30).safeParse(folderRaw);
    if (!parsed.success) return NextResponse.json({ error: "フォルダ名に制御文字は使用できません" }, { status: 400 });
    folder = parsed.data;
  }
  // 2026-12-15 連続スイープ 0741 #17: 既存確認・解除・フォルダ移動・
  // 作成をすべてユーザー単位アドバイザリロック内の単一 Tx で行う。
  // 従来は既存確認がロック外で、同時トグルが両方作成側に倒れて両方
  // bookmarked:true を返したり、フォルダ並行指定で後発応答が指定
  // フォルダでも実フォルダは先発のままだった。応答の folder は常に
  // DB 上の実フォルダを返す。
  // 2026-12-12 連続スイープ 2341 #36: ブックマーク総数上限 (10,000件)
  // の件数確認も同じロック内で数え直す。解除・フォルダ移動・
  // desired:true で既存の場合は上限・タイムアウト・可視性の対象外
  // (自分の既存データの操作。従来の分岐と同じ)。
  const BOOKMARK_LIMIT = 10000;
  let result: { bookmarked: boolean; folder?: string };
  try {
    result = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"bookmark-create:" + userId}))`;
      const existing = await tx.bookmark.findUnique({
        where: { userId_postId: { userId, postId } },
        select: { id: true, folder: true },
      });
      if (existing) {
        if (hasFolder) {
          if (existing.folder !== folder) {
            const updated = await tx.bookmark.update({
              where: { id: existing.id },
              data: { folder },
              select: { folder: true },
            });
            return { bookmarked: true, folder: updated.folder };
          }
          return { bookmarked: true, folder: existing.folder };
        }
        if (desired === true) return { bookmarked: true, folder: existing.folder };
        // desired:false、または従来トグル (既存あり = 解除)。
        await tx.bookmark.deleteMany({ where: { id: existing.id } });
        return { bookmarked: false };
      }
      if (desired === false) return { bookmarked: false };
      // ここから新規作成。タイムアウト・可視性はロック内で判定する
      // (判定と作成の間に並行操作が割り込まない。読み取りは通常の
      // prisma 経由で、ロック対象の行には触れない)。
      // 2026-11-20 19:41 #6: タイムアウト中はブックマークできない。
      if (await hasActiveTimeout(userId)) throw new Error("BOOKMARK_TIMEOUT");
      // P0-2: 作成前に投稿の存在・可視性を確認する。
      const post = await prisma.post.findUnique({
        where: { id: postId },
        include: { author: { select: { isPrivate: true } } },
      });
      if (!post) throw new Error("POST_NOT_FOUND");
      // 2026-11-20 19:41 #16: 管理者判定は DB で再確認する。
      const isAdmin = session.user.isAdmin ? !!(await requireAdminSession()) : false;
      const allowed = await canInteractWithPost({
        meId: userId,
        isAdmin,
        authorId: post.authorId,
        visibility: post.visibility,
        authorPrivate: post.author?.isPrivate,
      });
      if (!allowed) throw new Error("POST_GONE");
      // 可視性チェック後に削除・限定化された投稿を保存しないよう
      // 投稿行をロックして判定時の状態と一致するか確認する。
      const lockedPost = await tx.$queryRaw<{ deletedAt: Date | null; visibility: string; authorId: string }[]>`
        SELECT "deletedAt", visibility, "authorId" FROM "Post" WHERE id = ${postId} FOR UPDATE
      `;
      if (lockedPost.length === 0 || lockedPost[0].deletedAt || lockedPost[0].visibility !== post.visibility || lockedPost[0].authorId !== post.authorId) {
        throw new Error("POST_GONE");
      }
      const count = await tx.bookmark.count({ where: { userId } });
      if (count >= BOOKMARK_LIMIT) throw new Error("BOOKMARK_LIMIT");
      // 17:41 11-16 #1: 並行 POST でも P2002 で 500 にならないよう upsert。
      // folder 指定時は update 側でも指定フォルダへ寄せ、実フォルダを返す。
      const created = await tx.bookmark.upsert({
        where: { userId_postId: { userId, postId } },
        update: hasFolder ? { folder } : {},
        create: { userId, postId, folder },
        select: { folder: true },
      });
      return { bookmarked: true, folder: created.folder };
    });
  } catch (err: any) {
    if (err?.message === "BOOKMARK_TIMEOUT") {
      return NextResponse.json({ error: "タイムアウト中はブックマークできません" }, { status: 403 });
    }
    if (err?.message === "POST_NOT_FOUND") {
      return NextResponse.json({ error: "投稿が見つかりません" }, { status: 404 });
    }
    if (err?.message === "POST_GONE") {
      return NextResponse.json({ error: "この投稿は表示できません" }, { status: 403 });
    }
    if (err?.message === "BOOKMARK_LIMIT") {
      return NextResponse.json({ error: "ブックマークは 10,000 件までです" }, { status: 400 });
    }
    throw err;
  }
  return NextResponse.json(result);
}
