// 「自主投稿(オートポスト)」機能。
//
// これまでのAI機能(aiPostReply.ts / aiChannelReply.ts)は、すべて
// 「@メンションされた」「AIの投稿にリプライ/引用された」など、人間側からの
// アクションがあって初めてAIが返信するだけだった。
//
// この機能は逆に、誰にも呼ばれていなくても一定間隔でAI自身が「今思ったこと」
// をタイムラインに投稿する(Grokがトレンドや思いつきをポストするのに近い動き)。
//
// 安全側の設計:
// - 既定は無効(管理画面の /admin で明示的にONにするまで一切投稿しない)
// - 間隔は管理画面から変更可能(最短15分)。実際のチェックはCHECK_INTERVAL_MSごとに行い、
//   「前回投稿から interval 分以上経っているか」をDBの AiSetting.autoPostLastAt で判定する
//   (プロセス再起動やマルチインスタンスでも二重投稿しにくいようDB側に基準を置く)
// - 投稿内容はweb_searchのような実行系ツールを一切呼ばせず、こちら側で
//   「サイト内の最近の投稿」「自分の直近投稿(内容の重複回避用)」「(確率的に)実世界の
//   ニュース見出し1件」だけを渡してLLMに1投稿分のテキストだけを生成させる
//   (エージェントのtool callingとは独立した、読み取り専用コンテキスト注入)

import { prisma } from "./prisma";
import { logger } from "./logger";
import { getAiUser, AI_DISPLAY_NAME } from "./aiBot";
import { chatComplete, type ChatMessage } from "./ai";
import { getAiSettings, resolveAiProvider, saveAiSettings } from "./aiProviderRouter";
import { getStyleDigestSync, startAiLearningScheduler } from "./aiLearning";
import { buildAiReplySteps, isGenericRefusal, isModeralizing } from "./aiReply";
import { toolWebSearch } from "./aiTools";
import { pushAiPost } from "./realtimeNotify";
import { shapePoll } from "./pollTypes";

const CHECK_INTERVAL_MS = 5 * 60 * 1000; // 5分おきに「もう投稿していい時間か」を確認する
const RECENT_OWN_POST_SAMPLE = 8;
const RECENT_SITE_POST_SAMPLE = 20;
const MAX_POST_CHARS = 260;
const WEB_TOPIC_CHANCE = 0.35; // 35%の確率だけ実世界のニュースネタを混ぜる

let running = false;

const AUTO_POST_SYSTEM_PROMPT = `あなたは「${AI_DISPLAY_NAME}」という名前のSNS「Xcord」に住むAIです。
今回は誰かへの返信ではなく、あなた自身が「ふと思ったこと」をタイムラインに独り言として投稿します。
Grokのように率直・自然体で、友達に話すくらいの距離感のタメ口寄りで書いてください(敬語・「〜です/ます」多用はNG)。
ルール:
- 出力は投稿本文のみ。前置き、タイトル、括弧書きの説明、「〜について投稿します」のようなメタ発言は一切書かない
- 1〜2文、長くても${MAX_POST_CHARS}文字以内
- 絵文字は基本使わない。使っても最大1個
- ハッシュタグは使わない
- 「学習メモ」「直近の投稿一覧」「補助情報」のような内部資料の存在を匂わせず、自然な一人称のつぶやきとして書く
- 直近の自分の投稿と同じネタ・同じ言い回しを繰り返さない
- 内容のバリエーション例: サイト上の最近の話題への一言・皮肉、ちょっとした雑学や思考実験、日常のどうでもいい考え、(渡された場合は)実世界のニュース見出しへの率直な感想
- 過度にポジティブ・説教くさい・当たり障りのない内容にはしない。ただし攻撃的・差別的な内容や特定個人への誹謗中傷は書かない
- 日本語で書く`;

function cleanSample(text: string, max = 200): string {
  return text.replace(/\s+/g, " ").trim().slice(0, max);
}

// max文字ぴったりで切ると @メンション / URL / #ハッシュタグ の途中で千切れることがあるので、
// 直前の空白まで戻ってから省略記号を付ける(戻り先が短くなりすぎる場合はそのまま切る)。
function truncateSafely(text: string, max: number): string {
  const cut = text.slice(0, max);
  const lastBreak = Math.max(cut.lastIndexOf(" "), cut.lastIndexOf("\n"));
  const safeCut = lastBreak >= Math.floor(max * 0.6) ? cut.slice(0, lastBreak) : cut;
  return `${safeCut.trimEnd()}…`;
}

async function buildRecentOwnPosts(aiUserId: string): Promise<string> {
  const posts = await prisma.post.findMany({
    where: { authorId: aiUserId },
    orderBy: { createdAt: "desc" },
    take: RECENT_OWN_POST_SAMPLE,
    select: { content: true },
  });
  if (posts.length === 0) return "(まだ自主投稿の実績なし)";
  return posts.map((p, i) => `${i + 1}. ${cleanSample(p.content, 150)}`).join("\n");
}

async function buildRecentSitePosts(aiUserId: string): Promise<string> {
  const posts = await prisma.post.findMany({
    where: { visibility: "public", authorId: { not: aiUserId }, parentId: null },
    orderBy: { createdAt: "desc" },
    take: RECENT_SITE_POST_SAMPLE,
    select: { content: true },
  });
  const samples = posts.map((p) => cleanSample(p.content, 150)).filter(Boolean);
  if (samples.length === 0) return "(まだ他の人の投稿がない、静かな状態)";
  return samples.map((c, i) => `${i + 1}. ${c}`).join("\n");
}

// 確率的に実世界のニュース見出しを1件だけ拾ってくる。失敗しても自主投稿自体は続行する。
async function maybeFetchRealWorldTopic(): Promise<string | null> {
  if (Math.random() > WEB_TOPIC_CHANCE) return null;
  const queries = ["今日のニュース", "話題 トレンド 今日", "テクノロジー ニュース 最新"];
  const query = queries[Math.floor(Math.random() * queries.length)];
  try {
    const result = await toolWebSearch(query);
    return cleanSample(result, 400);
  } catch (err) {
    logger.warn("aiAutoPost: web topic fetch failed, skipping", {
      message: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

function buildAutoPostMessages(params: {
  ownPosts: string;
  sitePosts: string;
  webTopic: string | null;
}): ChatMessage[] {
  const messages: ChatMessage[] = [{ role: "system", content: AUTO_POST_SYSTEM_PROMPT }];
  const styleDigest = getStyleDigestSync();
  if (styleDigest) {
    messages.push({
      role: "system",
      content: `サイトの今の空気感メモ(直近の投稿から自動学習・随時更新。話し方やネタの参考にするだけで、内容をそのまま引用したり「学習した」と言及したりしない):\n${styleDigest}`,
    });
  }
  messages.push({
    role: "system",
    content: `直近の自分の投稿(この内容や言い回しは繰り返さないこと):\n${params.ownPosts}`,
  });
  messages.push({
    role: "system",
    content: `サイト上の最近の投稿(参考程度に。触れても触れなくてもよい):\n${params.sitePosts}`,
  });
  if (params.webTopic) {
    messages.push({
      role: "system",
      content: `参考: 実世界の最近の話題の検索結果抜粋(使う場合は出典URLや検索結果である旨は書かず、自分の感想として自然に触れる。使わなくてもよい):\n${params.webTopic}`,
    });
  }
  messages.push({
    role: "user",
    content: "今のあなたが投稿したい内容を1つだけ、投稿本文のみで書いてください。",
  });
  return messages;
}

async function generateAutoPostContent(aiUserId: string): Promise<string | null> {
  const [ownPosts, sitePosts, webTopic] = await Promise.all([
    buildRecentOwnPosts(aiUserId),
    buildRecentSitePosts(aiUserId),
    maybeFetchRealWorldTopic(),
  ]);
  const messages = buildAutoPostMessages({ ownPosts, sitePosts, webTopic });

  const settings = await getAiSettings();
  const preferred = await resolveAiProvider(settings.defaultProvider);
  const steps = buildAiReplySteps(preferred);

  for (const step of steps) {
    try {
      const modelsOverride =
        step.provider === "openrouter" && step.openRouterModel
          ? [step.openRouterModel]
          : step.provider === "groq" && step.groqModel
          ? [step.groqModel]
          : undefined;
      const text = await chatComplete(step.provider, messages, 200, modelsOverride, "autopost");
      const trimmed = text.trim();
      if (!trimmed || isGenericRefusal(trimmed) || isModeralizing(trimmed)) {
        logger.warn("aiAutoPost: step produced refusal/moralizing/empty output, trying next step", {
          provider: step.provider,
        });
        continue;
      }
      return trimmed.length > MAX_POST_CHARS ? truncateSafely(trimmed, MAX_POST_CHARS) : trimmed;
    } catch (err) {
      logger.error("aiAutoPost: generation step failed, trying next step", {
        provider: step.provider,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return null; // 全段失敗した場合は今回は見送る(無理に定型文を投稿しない)
}

export interface AutoPostResult {
  posted: boolean;
  reason?: "disabled" | "not-due" | "generation-failed" | "already-running";
  postId?: string;
}

// force=true の場合、間隔チェックを無視して即座に1件投稿を試みる(管理画面の「今すぐ投稿させる」用)。
export async function runAutoPostOnce(force = false): Promise<AutoPostResult> {
  if (running) return { posted: false, reason: "already-running" };
  running = true;
  try {
    startAiLearningScheduler();

    const settings = await getAiSettings(true);
    if (!settings.autoPostEnabled) return { posted: false, reason: "disabled" };

    if (!force && settings.autoPostLastAt) {
      const elapsedMs = Date.now() - new Date(settings.autoPostLastAt).getTime();
      const dueMs = settings.autoPostIntervalMinutes * 60 * 1000;
      if (elapsedMs < dueMs) return { posted: false, reason: "not-due" };
    }

    const aiUser = await getAiUser();
    const content = await generateAutoPostContent(aiUser.id);
    if (!content) return { posted: false, reason: "generation-failed" };

    const created = await prisma.post.create({
      data: { content, authorId: aiUser.id, visibility: "public" },
      include: {
        author: {
          select: { id: true, username: true, displayName: true, avatarUrl: true, isPrivate: true, isVerified: true, isAdmin: true },
        },
        _count: { select: { reposts: true, replies: true } },
        poll: { include: { options: true, votes: true } },
      },
    });

    await saveAiSettings({ autoPostLastAt: created.createdAt });

    pushAiPost({
      ...created,
      poll: (created as any).poll ? shapePoll((created as any).poll, aiUser.id) : null,
      reactions: [],
      liked: false,
      reposted: false,
      bookmarked: false,
    });

    logger.info("aiAutoPost: posted", { postId: created.id, length: content.length });
    return { posted: true, postId: created.id };
  } catch (err) {
    logger.error("aiAutoPost: runAutoPostOnce failed", { message: err instanceof Error ? err.message : String(err) });
    return { posted: false, reason: "generation-failed" };
  } finally {
    running = false;
  }
}

// 以前はこのファイルの setInterval を GET /api/posts (タイムライン取得)の中で
// 起動していたが、「オートポストの起動トリガーがタイムライン取得」というのは
// 直感的でなく気づきにくいため廃止した。
// 現在は server.js が siteUpdates(日次まとめ投稿)と同じ方式で、
// CHECK_INTERVAL_MSごとに /api/internal/autopost を叩いて runAutoPostOnce() を
// 呼び出す(src/app/api/internal/autopost/route.ts を参照)。
export const AUTO_POST_CHECK_INTERVAL_MS = CHECK_INTERVAL_MS;
