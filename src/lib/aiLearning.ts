// 「学習」機能: サイト上の最近の投稿・返信をAIに読ませて、
// 言い回し・ノリ・今話題になっていそうなことを短くまとめた「学習メモ」を
// 定期的に更新し、AIメンション/AIチャンネルの返信に自然に混ぜられるようにする。
//
// 学習(要約生成)には必ず無料枠のgemma-4-31bだけを使う(コストをかけない)。
// 返信生成自体のモデル選択(aiReply.ts側のフォールバック順)には影響しない。

import { prisma } from "./prisma";
import { callOpenRouter } from "./ai";
import { logger } from "./logger";
import { getAiUser } from "./aiBot";

const LEARN_MODEL = "google/gemma-4-31b-it:free";
const KNOWLEDGE_ID = "site-style";
const REFRESH_INTERVAL_MS = 3 * 60 * 60 * 1000; // 3時間おき
const SAMPLE_POST_COUNT = 50;
const SAMPLE_CHANNEL_COUNT = 20;
const MAX_DIGEST_CHARS = 1200;

let cachedDigest: string | null = null;
let refreshing = false;
let schedulerStarted = false;

// 返信生成のホットパスから同期的に読めるよう、DBを引かずメモリキャッシュだけ返す。
// (起動直後などまだ何も学習していない場合はnullを返し、呼び出し側は無視すればよい)
export function getStyleDigestSync(): string | null {
  return cachedDigest;
}

async function loadCachedDigestFromDb(): Promise<void> {
  try {
    const row = await prisma.aiKnowledge.findUnique({ where: { id: KNOWLEDGE_ID } });
    if (row?.content) cachedDigest = row.content;
  } catch (err) {
    logger.error("aiLearning: failed to load cached digest", {
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

function cleanSample(text: string, max = 200): string {
  return text.replace(/\s+/g, " ").trim().slice(0, max);
}

async function collectSamples(): Promise<string[]> {
  const aiUser = await getAiUser().catch(() => null);

  const posts = await prisma.post.findMany({
    where: {
      visibility: "public",
      ...(aiUser ? { authorId: { not: aiUser.id } } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: SAMPLE_POST_COUNT,
    select: { content: true },
  });

  const channelMessages = await prisma.channelMessage.findMany({
    orderBy: { createdAt: "desc" },
    take: SAMPLE_CHANNEL_COUNT,
    select: { content: true, userId: true },
  });

  const samples = [
    ...posts.map((p) => p.content),
    ...channelMessages.filter((m) => !aiUser || m.userId !== aiUser.id).map((m) => m.content),
  ]
    .map((c) => cleanSample(c || ""))
    .filter((c) => c.length > 0);

  return samples;
}

// 収集したサンプルをgemma-4-31bに読ませ、サイトの空気感を短い箇条書きに要約させる。
// 失敗してもキャッシュ済みの前回の学習メモはそのまま残す(古いメモが消えて丸裸になるより良い)。
export async function refreshStyleDigest(): Promise<void> {
  if (refreshing) return;
  refreshing = true;
  try {
    const samples = await collectSamples();
    if (samples.length < 8) return; // サンプルが少なすぎる段階では学習を見送る

    const prompt = [
      "以下はSNS「Xcord」上の最近の投稿・チャットの本文サンプルです。",
      "このサイトに今どんな空気感があるかを、あとで会話に自然に混ぜられるように短くまとめてください。",
      "含めてほしい観点: よく使われる言い回し・スラング・ノリ、最近話題になっていそうな出来事やネタ、絵文字/記号の使い方の傾向。",
      "特定の個人が誰かわかるような書き方(実名・具体的な連絡先など)はしないこと。",
      "出力は日本語の箇条書き5〜8行、各行は短く。前置きや締めの一言は不要、箇条書きだけ出力する。",
      "",
      "投稿サンプル:",
      samples.map((c, i) => `${i + 1}. ${c}`).join("\n"),
    ].join("\n");

    const digest = await callOpenRouter(
      [
        { role: "system", content: "あなたはSNSの投稿データから、その場の空気感を簡潔に要約するアナリストです。" },
        { role: "user", content: prompt },
      ],
      500,
      [LEARN_MODEL]
    );

    const trimmed = digest.trim().slice(0, MAX_DIGEST_CHARS);
    if (!trimmed) return;

    cachedDigest = trimmed;
    await prisma.aiKnowledge.upsert({
      where: { id: KNOWLEDGE_ID },
      create: { id: KNOWLEDGE_ID, content: trimmed },
      update: { content: trimmed },
    });
    logger.info("aiLearning: style digest refreshed", { samples: samples.length, length: trimmed.length });
  } catch (err) {
    logger.error("aiLearning: refresh failed", { message: err instanceof Error ? err.message : String(err) });
  } finally {
    refreshing = false;
  }
}

// サーバー起動時に1度だけ呼ぶ。DB上の前回の学習メモをまず読み込み、
// 以降は一定間隔でgemma-4-31bによる再学習を回す。
export function startAiLearningScheduler(): void {
  if (schedulerStarted) return;
  schedulerStarted = true;

  loadCachedDigestFromDb()
    .then(() => {
      if (!cachedDigest) return refreshStyleDigest();
    })
    .catch(() => {});

  const timer = setInterval(() => {
    refreshStyleDigest().catch(() => {});
  }, REFRESH_INTERVAL_MS);
  if (typeof (timer as unknown as { unref?: () => void }).unref === "function") {
    (timer as unknown as { unref: () => void }).unref();
  }
}
