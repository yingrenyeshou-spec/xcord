import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { callOpenRouter } from "@/lib/ai";
import { isRateLimited } from "@/lib/rateLimit";
import { checkAiUserCap, AiCapExceededError } from "@/lib/aiProviderRouter";
import { getCloseFriendOwnerIds, getFollowingIds, canViewPost } from "@/lib/visibility";

// サイト内AI検索(簡易RAG)。
// 1) クエリからキーワードを抜き出し、投稿本文を全文検索(contains)で複数件取得
// 2) 閲覧可能な投稿だけに絞り込み
// 3) 取得した投稿をまとめてOpenRouterに渡し、要約・整理した回答を生成させる
const MAX_CANDIDATES = 20;
const MAX_CONTEXT_POSTS = 10;

function extractKeywords(query: string): string[] {
  return Array.from(
    new Set(
      query
        .split(/[\s　,、。]+/)
        .map((w) => w.trim())
        .filter((w) => w.length >= 2)
        .slice(0, 6)
    )
  );
}

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  const meId = session?.user?.id;
  const isAdmin = !!session?.user?.isAdmin;

  if (isRateLimited(`ai-search:${meId || "anon"}`, 10, 60_000)) {
    return NextResponse.json({ error: "検索回数が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }

  // P2-8: ログイン中のユーザーには利用上限を適用する (未ログインの検索は
  // ユーザー単位で数えられないため対象外。利用は userId=NULL で記録される)。
  if (meId) {
    const cap = await checkAiUserCap(meId);
    if (!cap.allowed) {
      return NextResponse.json({ error: new AiCapExceededError(cap).message }, { status: 429 });
    }
  }

  const body = await req.json().catch(() => ({}));
  const query = String(body.query || "").trim().slice(0, 200);
  if (!query) return NextResponse.json({ error: "検索キーワードを入力してください" }, { status: 400 });

  const keywords = extractKeywords(query);
  const searchTerms = keywords.length > 0 ? keywords : [query];

  const candidates = await prisma.post.findMany({
    where: {
      OR: searchTerms.map((term) => ({ content: { contains: term, mode: "insensitive" as const } })),
    },
    orderBy: { createdAt: "desc" },
    take: MAX_CANDIDATES,
    select: {
      id: true,
      content: true,
      authorId: true,
      visibility: true,
      createdAt: true,
      author: { select: { username: true, displayName: true, isPrivate: true } },
      _count: { select: { replies: true, reposts: true } },
    },
  });

  const [followingIds, closeFriendOwnerIds] = await Promise.all([
    getFollowingIds(meId),
    getCloseFriendOwnerIds(meId),
  ]);

  const visible = candidates.filter((p) => {
    if (p.author.isPrivate && !isAdmin && p.authorId !== meId && !followingIds.has(p.authorId)) return false;
    return isAdmin || canViewPost({ meId, isAdmin, authorId: p.authorId, visibility: p.visibility, followingIds, closeFriendOwnerIds });
  }).slice(0, MAX_CONTEXT_POSTS);

  if (visible.length === 0) {
    return NextResponse.json({ answer: "関連する投稿が見つかりませんでした。別のキーワードでお試しください。", posts: [] });
  }

  const contextBlock = visible
    .map((p, i) => `[${i + 1}] @${p.author.username}: ${p.content.slice(0, 300)}`)
    .join("\n");

  const prompt = [
    {
      role: "system" as const,
      content:
        "あなたはSNS「Xcord」のAI検索アシスタントです。与えられた投稿一覧をもとに、ユーザーの質問に日本語で簡潔に答えてください。" +
        "回答内で特定の投稿を参照する場合は [1] のように番号を付けてください。投稿にない情報は推測せず「投稿からは分かりません」と答えてください。",
    },
    {
      role: "user" as const,
      content: `質問: ${query}\n\n投稿一覧:\n${contextBlock}`,
    },
  ];

  try {
    const answer = await callOpenRouter(prompt, 500, undefined, "chat", meId ?? null);
    return NextResponse.json({
      answer,
      posts: visible.map((p) => ({
        id: p.id,
        content: p.content,
        author: p.author,
        createdAt: p.createdAt,
        replies: p._count.replies,
        reposts: p._count.reposts,
      })),
    });
  } catch (err) {
    if (err instanceof AiCapExceededError) {
      return NextResponse.json({ error: err.message }, { status: 429 });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "AI検索に失敗しました" },
      { status: 502 }
    );
  }
}
