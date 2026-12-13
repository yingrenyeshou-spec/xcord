import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { callGemini } from "@/lib/ai";
import { AiCapExceededError } from "@/lib/aiProviderRouter";
import { isRateLimited } from "@/lib/rateLimit";
import { canInteractWithPost } from "@/lib/postAccess";
import { requireAdminSession } from "@/lib/requireAdmin";

// ツイート詳細の「AI要約」ボタン。本文・返信数・添付有無をまとめてGeminiに投げて要約する。
// 同じ投稿への2回目以降のリクエストはDBキャッシュ(PostAiSummary)を返すだけにして、
// 無駄にGemini APIを呼ばないようにする。force=true で再生成できる。
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  const meId = session?.user?.id;
  // 2026-12-13 連続スイープ: レート制限は DB 照会より前に消費する。
  // 従来はキャッシュヒットで素通りし、制限が実質効いていなかった。
  if (isRateLimited(`ai-summary:${meId || "anon"}`, 10, 60_000)) {
    return NextResponse.json({ error: "リクエストが多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }
  // 2026-12-12 連続スイープ 1941 #4: JWT の isAdmin クレームは降格後も
  // 最大 30 日残るため、true のときだけ DB で再確認する (他ルートと同じ定型)。
  const isAdmin = session?.user?.isAdmin ? !!(await requireAdminSession()) : false;

  const post = await prisma.post.findUnique({
    where: { id: params.id },
    select: {
      id: true,
      content: true,
      images: true,
      imageUrl: true,
      visibility: true,
      authorId: true,
      createdAt: true,
      author: { select: { displayName: true, isPrivate: true } },
      _count: { select: { replies: true, reposts: true } },
    },
  });
  if (!post) return NextResponse.json({ error: "投稿が見つかりません" }, { status: 404 });

  // V-H5: canViewPost だけでは鍵アカウントの public 投稿が通るため、
  // preview / engagements と同じ canInteractWithPost でゲートする。
  const allowed = await canInteractWithPost({
    meId,
    isAdmin,
    authorId: post.authorId,
    visibility: post.visibility,
    authorPrivate: post.author?.isPrivate,
  });
  if (!allowed) return NextResponse.json({ error: "この投稿は閲覧できません" }, { status: 403 });

  const body = await req.json().catch(() => ({}));
  const force = !!body?.force;

  if (!force) {
    const cached = await prisma.postAiSummary.findUnique({ where: { postId: post.id } });
    if (cached) return NextResponse.json({ summary: cached.summary, cached: true });
  }

  const hasImages = post.images.length > 0 || !!post.imageUrl;
  const prompt = `以下はSNS「Xcord」の投稿です。内容を2〜3文の日本語で簡潔に要約してください。
要約だけを出力し、前置きや「要約:」のようなラベルは付けないでください。

投稿者: ${post.author.displayName}
本文: ${post.content || "(本文なし)"}
添付画像: ${hasImages ? "あり" : "なし"}
返信数: ${post._count.replies}
リポスト数: ${post._count.reposts}`;

  try {
    const summary = await callGemini(prompt, 300, "ai-summary", meId ?? null);
    await prisma.postAiSummary.upsert({
      where: { postId: post.id },
      create: { postId: post.id, summary },
      update: { summary },
    });
    return NextResponse.json({ summary, cached: false });
  } catch (err) {
    // 日次上限 (callGemini の userId チェック) は 429 で返す (ai/chat と同じ)。
    if (err instanceof AiCapExceededError) {
      return NextResponse.json({ error: err.message }, { status: 429 });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "AI要約の生成に失敗しました" },
      { status: 502 }
    );
  }
}
