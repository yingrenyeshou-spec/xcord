import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";

// P2-1: おすすめフィードの「興味なし」シグナル。
// Mute の再利用はしなかった: Mute は全表面から相手を消す強い操作だが、
// ここで欲しいのは「おすすめに出さない」だけの弱いシグナルだからである。
// POST { postId } — その投稿をおすすめに出さない
// POST { authorId } — その人の投稿をおすすめに出さない
// DELETE ?postId= / ?authorId= — 解除
// GET — 現在の「興味なし」一覧 (投稿 id / ユーザー id)。

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const meId = session.user.id;
  if (isRateLimited(`feed-hide:${meId}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }
  let body: any = null;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "リクエストの形式が不正です" }, { status: 400 });
  }
  const postId = typeof body?.postId === "string" ? body.postId.trim() : "";
  const authorId = typeof body?.authorId === "string" ? body.authorId.trim() : "";
  if (!postId && !authorId) {
    return NextResponse.json({ error: "postId か authorId のどちらかが必要です" }, { status: 400 });
  }
  if (postId && authorId) {
    return NextResponse.json({ error: "postId と authorId は同時に指定できません" }, { status: 400 });
  }
  if (postId) {
    const post = await prisma.post.findUnique({ where: { id: postId }, select: { id: true } });
    if (!post) return NextResponse.json({ error: "投稿が見つかりません" }, { status: 404 });
  } else {
    const user = await prisma.user.findUnique({ where: { id: authorId }, select: { id: true } });
    if (!user) return NextResponse.json({ error: "ユーザーが見つかりません" }, { status: 404 });
    if (authorId === meId) {
      return NextResponse.json({ error: "自分自身を「興味なし」にできません" }, { status: 400 });
    }
  }
  try {
    await prisma.feedHide.create({
      data: { userId: meId, postId: postId || null, authorId: authorId || null },
    });
  } catch {
    // 既に登録済み (@@unique) の場合は冪等に成功扱いにする。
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
  // 2026-11-23 19:41 #4: ライブ判定用に全件返す。200 件上限があると
  // 古い「興味なし」がホーム・詳細のライブ判定だけ素通りしていた
  // (サーバー側のフィード分岐は上限なしで全件見ている)。
  const hides = await prisma.feedHide.findMany({
    where: { userId: session.user.id },
    orderBy: { createdAt: "desc" },
    select: { id: true, postId: true, authorId: true, createdAt: true },
  });
  return NextResponse.json(hides);
}
