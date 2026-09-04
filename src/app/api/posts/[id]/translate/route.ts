import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { callGemini } from "@/lib/ai";
import { isRateLimited } from "@/lib/rateLimit";
import {
  canViewPost,
  getCloseFriendOwnerIds,
  getFollowingIds,
} from "@/lib/visibility";

// 外国語投稿の自動翻訳。
// GET /api/posts/[id]/translate?lang=ja
// 「翻訳表示 / 原文表示」切替のため、原文は常にクライアント側(post.content)を使い、
// ここでは訳文とオリジナルの言語判定結果だけを返す。同じ(投稿,言語)への再翻訳は
// PostTranslation テーブルにキャッシュして節約する。
export async function GET(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  const meId = session?.user?.id;
  const isAdmin = !!session?.user?.isAdmin;

  const { searchParams } = new URL(req.url);
  const targetLang = (searchParams.get("lang") || "ja").slice(0, 10);

  const post = await prisma.post.findUnique({
    where: { id: params.id },
    select: { id: true, content: true, visibility: true, authorId: true, detectedLang: true },
  });
  if (!post) return NextResponse.json({ error: "投稿が見つかりません" }, { status: 404 });
  if (!post.content?.trim()) return NextResponse.json({ error: "翻訳できるテキストがありません" }, { status: 400 });

  const [followingIds, closeFriendOwnerIds] = await Promise.all([
    getFollowingIds(meId),
    getCloseFriendOwnerIds(meId),
  ]);
  const canView =
    isAdmin ||
    canViewPost({ meId, isAdmin, authorId: post.authorId, visibility: post.visibility, followingIds, closeFriendOwnerIds });
  if (!canView) return NextResponse.json({ error: "この投稿は閲覧できません" }, { status: 403 });

  const cached = await prisma.postTranslation.findUnique({
    where: { postId_lang: { postId: post.id, lang: targetLang } },
  });
  if (cached) {
    return NextResponse.json({ translation: cached.content, detectedLang: post.detectedLang, cached: true });
  }

  if (isRateLimited(`ai-translate:${meId || "anon"}`, 20, 60_000)) {
    return NextResponse.json({ error: "リクエストが多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }

  const prompt = `次のSNS投稿の原文の言語を判定し、${targetLang} に翻訳してください。
出力は次のJSON形式のみで、他の文章やコードブロック記号は一切付けないでください。
{"lang":"原文の言語のISO639-1コード(例: en, ko, zh, ja)","translation":"翻訳後の本文"}

原文:
${post.content}`;

  try {
    const raw = await callGemini(prompt, 500);
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (!jsonMatch) throw new Error("翻訳結果の形式が不正です");
    const parsed = JSON.parse(jsonMatch[0]);
    const translation = String(parsed.translation || "").trim();
    const detectedLang = String(parsed.lang || "").slice(0, 10) || null;
    if (!translation) throw new Error("翻訳結果が空です");

    await prisma.$transaction([
      prisma.postTranslation.upsert({
        where: { postId_lang: { postId: post.id, lang: targetLang } },
        create: { postId: post.id, lang: targetLang, content: translation },
        update: { content: translation },
      }),
      prisma.post.update({ where: { id: post.id }, data: { detectedLang } }),
    ]);

    return NextResponse.json({ translation, detectedLang, cached: false });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "翻訳に失敗しました" },
      { status: 502 }
    );
  }
}
