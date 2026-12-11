import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { callGemini, safeAiCall } from "@/lib/ai";
import { extractHashtags } from "@/lib/mentions";
import { isRateLimited } from "@/lib/rateLimit";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";

// POST /api/wiki/ai-draft — Wiki記事の下書きをAIで生成する (Team C)。
// body: { topic?: string }。topic が空ならトレンド上位の話題から1つ選ぶ。
// トレンド集計 (/api/trending/hashtags 相当) と関連する最近の投稿を文脈にし、
// callGemini を safeAiCall 経由で呼んで Markdown 本文を生成し、
// WikiPage を status="draft" で作成して { slug, title } を返す。
// 生成は下書きのみ (自動公開しない)。AI が使えない場合は 503 を返し、
// 偽の内容は作らない。ログイン必須・5回/1時間のレート制限。
//
// 注意 (Team A との統合前提): WikiPage モデルは Team A が prisma に追加する。
// このファイルはモデル到着後にそのまま動くよう、最小限の delegate 型で
// prisma.wikiPage を参照している。想定する作成フィールドは
// slug / title / content / status("draft") / createdById。

const MAX_TOPIC_LENGTH = 100;
const MAX_BODY_CHARS = 12000;
const MIN_BODY_CHARS = 100;

// Team A の WikiPage モデル到着を待たずに型を通すための最小 delegate 型。
// 実行時は Team A の Prisma モデル (同名フィールド) が使われる。
type WikiPageDelegate = {
  findUnique: (args: { where: { slug: string }; select: { slug: true } }) => Promise<{ slug: string } | null>;
  create: (args: {
    data: { slug: string; title: string; content: string; status: string; createdById: string };
  }) => Promise<{ id: string; slug: string; title: string }>;
};
const wikiPage = (prisma as unknown as { wikiPage: WikiPageDelegate }).wikiPage;

// AI下書きにも初版を作る（履歴が空にならない・編集ランキングに載るため）。
type WikiRevisionDelegate = {
  create: (args: {
    data: { pageId: string; content: string; editorId: string; charsAdded: number; editSummary: string };
  }) => Promise<{ id: string }>;
};
const wikiRevision = (prisma as unknown as { wikiRevision: WikiRevisionDelegate }).wikiRevision;

/** タイトル/話題から URL 用 slug を作る。日本語だけの場合は空になるため、
 * 呼び出し側でフォールバック slug を付ける。 */
function slugify(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

/** slug の重複を避けて一意な slug を返す。 */
async function uniqueSlug(base: string): Promise<string> {
  let candidate = base || `draft-${Date.now().toString(36)}`;
  let n = 2;
  while (await wikiPage.findUnique({ where: { slug: candidate }, select: { slug: true } })) {
    candidate = `${base}-${n++}`;
    if (n > 100) {
      candidate = `${base}-${Date.now().toString(36)}`;
      break;
    }
  }
  return candidate;
}

/** 直近 72 時間の公開投稿からハッシュタグを集計し、件数順の話題を返す
 * (/api/trending/hashtags の軽量版。重み付けなしの単純カウント)。 */
async function topTrendingTopics(limit = 5): Promise<string[]> {
  const since = new Date(Date.now() - 72 * 60 * 60 * 1000);
  const posts = await prisma.post.findMany({
    where: { createdAt: { gte: since }, visibility: "public", author: { isPrivate: false } },
    select: { content: true },
    orderBy: { createdAt: "desc" },
    take: 1000,
  });
  const counts = new Map<string, number>();
  for (const p of posts) {
    for (const tag of extractHashtags(p.content || "")) {
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([tag]) => tag);
}

/** 話題に関連する最近の公開投稿を文脈用に集める。 */
async function relatedPosts(topic: string, limit = 10): Promise<string[]> {
  const posts = await prisma.post.findMany({
    where: {
      visibility: "public",
      author: { isPrivate: false },
      content: { contains: topic, mode: "insensitive" },
    },
    select: { content: true },
    orderBy: { createdAt: "desc" },
    take: limit,
  });
  return posts.map((p) => (p.content || "").replace(/\s+/g, " ").trim().slice(0, 200)).filter(Boolean);
}

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const userId = session.user.id;

  if (isRateLimited(`wiki-ai-draft:${userId}`, 5, 60 * 60 * 1000)) {
    return NextResponse.json({ error: "作成回数が多すぎます。1時間後にまたお試しください" }, { status: 429 });
  }

  // 2026-12-09 1741 #6: 他の wiki ルートと同じ parseJsonBody 経由にする。
  // 従来は生の req.json() で、1MB 上限・413 がなく、不正 JSON が {}
  // に化けて空 topic のまま AI 生成まで進んでいた。
  let body: unknown;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (body === null) {
    // parseJsonBody は空ボディと不正 JSON の両方で null を返す。
    // Content-Length があれば不正 JSON、無ければ空ボディ (topic 省略) とみなす。
    const len = Number(req.headers.get("content-length") ?? "0");
    if (Number.isFinite(len) && len > 0) {
      return NextResponse.json({ error: "JSON が不正です" }, { status: 400 });
    }
    body = {};
  }
  const topicRaw = (body as { topic?: unknown }).topic;
  let topic = typeof topicRaw === "string" ? topicRaw.trim() : "";
  if (topic.length > MAX_TOPIC_LENGTH) topic = topic.slice(0, MAX_TOPIC_LENGTH);

  // topic が空の場合はトレンド上位の話題から1つ選ぶ。
  let topicFromTrend = false;
  if (!topic) {
    const trends = await topTrendingTopics(5);
    if (trends.length === 0) {
      return NextResponse.json({ error: "話題が見つかりませんでした。話題を入力してください" }, { status: 400 });
    }
    topic = trends[0];
    topicFromTrend = true;
  }

  // 文脈: トレンド上位と、話題に関連する最近の投稿。
  const [trends, related] = await Promise.all([topTrendingTopics(5), relatedPosts(topic)]);
  const contextLines: string[] = [];
  if (trends.length > 0) contextLines.push(`今 xcord で話題のタグ: ${trends.map((t) => `#${t}`).join(" ")}`);
  if (related.length > 0) {
    contextLines.push("関連する最近の投稿:");
    for (const r of related) contextLines.push(`- ${r}`);
  } else {
    contextLines.push("関連する最近の投稿はありません。");
  }

  const prompt =
    `あなたは xcord Wiki の記事を書く編集者です。次の話題について、Wiki の記事本文を日本語の Markdown で書いてください。\n` +
    `話題: ${topic}${topicFromTrend ? " (xcord のトレンド上位から選びました)" : ""}\n\n` +
    `${contextLines.join("\n")}\n\n` +
    `書き方のルール:\n` +
    `- 1行目に「# タイトル」の形で記事タイトルを書いてください。\n` +
    `- 冒頭に話題の概要を 2〜3 文でまとめてください。\n` +
    `- その後に見出し (##) を使って、背景・内容・関連する話題を整理してください。\n` +
    `- 上の「関連する最近の投稿」にある内容だけを根拠にしてください。投稿にない事実・数字・日付・固有名詞を作らないでください。根拠がないことは「確認できていません」と書いてください。\n` +
    `- 他人の投稿本文を長々と引用しないでください。\n` +
    `- 400〜1500 文字程度でまとめてください。`;

  const generated = await safeAiCall("wiki-ai-draft", () =>
    callGemini(prompt, 2500, "wiki-ai-draft", userId)
  );
  if (!generated || generated.trim().length < MIN_BODY_CHARS) {
    // AI が使えない・応答が短すぎる場合は 503。偽の内容は作らない。
    return NextResponse.json({ error: "AIが利用できません。しばらくしてからお試しください" }, { status: 503 });
  }

  const lines = generated.trim().split("\n");
  let title = topic;
  let content = generated.trim();
  const firstHeading = lines[0]?.match(/^#\s+(.+)$/);
  if (firstHeading?.[1]?.trim()) {
    title = firstHeading[1].trim().slice(0, MAX_TOPIC_LENGTH);
    content = lines.slice(1).join("\n").trim();
  }
  if (content.length < MIN_BODY_CHARS) {
    return NextResponse.json({ error: "AIが利用できません。しばらくしてからお試しください" }, { status: 503 });
  }
  if (content.length > MAX_BODY_CHARS) content = content.slice(0, MAX_BODY_CHARS);

  const slugBase = slugify(title) || slugify(topic);
  const slug = await uniqueSlug(slugBase);

  try {
    const page = await wikiPage.create({
      data: { slug, title, content, status: "draft", createdById: userId },
    });
    await wikiRevision.create({
      data: { pageId: page.id, content, editorId: userId, charsAdded: content.length, editSummary: "AI下書きを作成" },
    });
    return NextResponse.json({ slug: page.slug, title: page.title });
  } catch (err) {
    logger.error("wiki ai-draft create failed", {
      message: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json({ error: "下書きの保存に失敗しました" }, { status: 500 });
  }
}
