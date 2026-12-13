import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";

// P2-1: おすすめフィードの「興味なし」シグナル。
// Mute の再利用はしなかった: Mute は全表面から相手を消す強い操作だが、
// ここで欲しいのは「おすすめに出さない」だけの弱いシグナルだからである。
// POST { postId } — その投稿をおすすめに出さない
// POST { authorId } — その人の投稿をおすすめに出さない
// DELETE ?postId= / ?authorId= — 解除
// GET — 現在の「興味なし」一覧 (投稿 id / ユーザー id)。

// 2026-12-13: ユーザーあたりの総数上限。超過分は最古から削除する。
// GET はこの上限まで全件返すため、ライブ判定は従来通り全件で効く。
const FEED_HIDE_MAX = 1000;

// 2026-12-13 連続スイープ 1541 #74: ID の長さ・文字種を検証する
// (従来は無制限の文字列をそのまま DB 照会に渡していた)。
const isValidHideId = (v: string) => v.length >= 1 && v.length <= 128 && !/\s/.test(v);
// 2026-12-13 連続スイープ 1541 #67: 一括解除の上限 (リストメンバー上限と同じ)。
const FEED_HIDE_BULK_MAX = 500;

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const meId = session.user.id;
  if (isRateLimited(`feed-hide:${meId}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }
  // 2026-12-13 連続スイープ 1541 #74: 生 req.json() を parseJsonBody に
  // 寄せ (1MB 上限)、型違い・長すぎる ID は 400 にする。
  let body: any = null;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "リクエストの形式が不正です" }, { status: 400 });
  }
  if ((body.postId !== undefined && typeof body.postId !== "string") || (body.authorId !== undefined && typeof body.authorId !== "string")) {
    return NextResponse.json({ error: "postId / authorId は文字列で指定してください" }, { status: 400 });
  }
  const postId = typeof body.postId === "string" ? body.postId.trim() : "";
  const authorId = typeof body.authorId === "string" ? body.authorId.trim() : "";
  if (!postId && !authorId) {
    return NextResponse.json({ error: "postId か authorId のどちらかが必要です" }, { status: 400 });
  }
  if (postId && authorId) {
    return NextResponse.json({ error: "postId と authorId は同時に指定できません" }, { status: 400 });
  }
  if (!isValidHideId(postId || authorId)) {
    return NextResponse.json({ error: "ID が不正です" }, { status: 400 });
  }
  // 2026-12-13 連続スイープ 1541 #74: 投稿・ユーザーの存在確認はしない。
  // 404 の有無が非公開投稿・ユーザーの存在オラクルになっていた。
  // FeedHide の postId / authorId には FK が無く、存在しない ID の行は
  // 判定に当たらないだけ (総数上限で掃除される)。
  if (authorId && authorId === meId) {
    return NextResponse.json({ error: "自分自身を「興味なし」にできません" }, { status: 400 });
  }
  try {
    await prisma.feedHide.create({
      data: { userId: meId, postId: postId || null, authorId: authorId || null },
    });
  } catch {
    // 既に登録済み (@@unique) の場合は冪等に成功扱いにする。
  }
  // 2026-12-13: 総数が上限を超えたら最古から削除して 1,000 件に収める
  // (従来は 30回/分の制限だけで総数は無制限に増えていた)。
  const hideCount = await prisma.feedHide.count({ where: { userId: meId } });
  if (hideCount > FEED_HIDE_MAX) {
    const excess = await prisma.feedHide.findMany({
      where: { userId: meId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: hideCount - FEED_HIDE_MAX,
      select: { id: true },
    });
    if (excess.length > 0) {
      await prisma.feedHide.deleteMany({ where: { id: { in: excess.map((h) => h.id) } } });
    }
  }
  return NextResponse.json({ ok: true, postId: postId || null, authorId: authorId || null });
}

export async function DELETE(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const meId = session.user.id;
  // 2026-12-11 連続スイープ 0941 #11: POST と同じ 30回/分のバケット (非表示・解除の往復をまとめて制限)。
  if (isRateLimited(`feed-hide:${meId}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const { searchParams } = new URL(req.url);
  const postId = (searchParams.get("postId") || "").trim();
  const authorId = (searchParams.get("authorId") || "").trim();
  // 2026-12-13 連続スイープ 1541 #74: 同時指定は POST と同じく 400
  // (従来は両条件 AND で何も消えず ok:true になっていた)。
  if (postId && authorId) {
    return NextResponse.json({ error: "postId と authorId は同時に指定できません" }, { status: 400 });
  }
  if ((postId && !isValidHideId(postId)) || (authorId && !isValidHideId(authorId))) {
    return NextResponse.json({ error: "ID が不正です" }, { status: 400 });
  }
  // 2026-12-13 連続スイープ 1541 #67: 一括解除。ボディ { authorIds: [...] }
  // / { postIds: [...] } でまとめて消す (リストTLの「興味なし一括解除」が
  // 最大500件の並行 DELETE で 30回/分制限に当たり無言で部分解除になっていた)。
  let body: any = null;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const bulkAuthorIds = Array.isArray(body?.authorIds) ? body.authorIds : null;
  const bulkPostIds = Array.isArray(body?.postIds) ? body.postIds : null;
  if (bulkAuthorIds || bulkPostIds) {
    if (postId || authorId) {
      return NextResponse.json({ error: "単体指定と一括指定は同時に使えません" }, { status: 400 });
    }
    const rawIds: unknown[] = [...(bulkAuthorIds ?? []), ...(bulkPostIds ?? [])];
    if (bulkAuthorIds?.length && bulkPostIds?.length) {
      return NextResponse.json({ error: "postIds と authorIds は同時に指定できません" }, { status: 400 });
    }
    if (rawIds.length === 0 || rawIds.length > FEED_HIDE_BULK_MAX) {
      return NextResponse.json({ error: `一括解除は1〜${FEED_HIDE_BULK_MAX}件で指定してください` }, { status: 400 });
    }
    const ids = [...new Set(rawIds.map((v) => (typeof v === "string" ? v.trim() : "")))];
    if (ids.some((v) => !isValidHideId(v))) {
      return NextResponse.json({ error: "ID が不正です" }, { status: 400 });
    }
    const deleted = await prisma.feedHide.deleteMany({
      where: bulkAuthorIds?.length ? { userId: meId, authorId: { in: ids } } : { userId: meId, postId: { in: ids } },
    });
    return NextResponse.json({ ok: true, deleted: deleted.count });
  }
  if (!postId && !authorId) {
    return NextResponse.json({ error: "postId か authorId のどちらかが必要です" }, { status: 400 });
  }
  await prisma.feedHide.deleteMany({
    where: {
      userId: meId,
      ...(postId ? { postId } : {}),
      ...(authorId ? { authorId } : {}),
    },
  });
  return NextResponse.json({ ok: true });
}

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-13 連続スイープ 1541 #74: GET にも 30回/分 (最大1,000件返却)。
  // POST/DELETE の操作バケットとは分ける (ライブ判定の取得で操作枠を食わない)。
  if (isRateLimited(`feed-hide-get:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  // 2026-11-23 19:41 #4: ライブ判定用に全件返す。200 件上限があると
  // 古い「興味なし」がホーム・詳細のライブ判定だけ素通りしていた
  // (サーバー側のフィード分岐は上限なしで全件見ている)。
  // 2026-12-13: 総数上限 (1,000 件) と同じ take を付け、返却を有界にする。
  // 上限導入前からの超過分は新しい順に 1,000 件まで返る。
  const hides = await prisma.feedHide.findMany({
    where: { userId: session.user.id },
    orderBy: { createdAt: "desc" },
    take: FEED_HIDE_MAX,
    select: { id: true, postId: true, authorId: true, createdAt: true },
  });
  return NextResponse.json(hides);
}
