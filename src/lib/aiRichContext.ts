import { prisma } from "./prisma";
import { callGeminiParts, callGroqTranscription, safeAiCall } from "./ai";
import { extractMentions } from "./mentions";
import { toolXcordTrending } from "./aiTools";

const URL_RE = /https?:\/\/[^\s<>"']+/gi;
const MAX_URLS = 2;
const MAX_IMAGE_DESCRIPTIONS = 2;
const MAX_PROFILE_LOOKUPS = 3;
const MAX_PROFILE_POSTS_LIGHT = 4;
const MAX_PROFILE_POSTS_FULL = 20;

function unique<T>(items: T[]): T[] {
  return Array.from(new Set(items));
}

function truncate(text: string, max = 500): string {
  const s = String(text || "").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ")
    .trim();
}

export function extractUrls(text: string): string[] {
  return unique((text.match(URL_RE) || []).map((url) => url.replace(/[.,;:!?)\]}'"]+$/, "")));
}

async function fetchUrlContext(url: string): Promise<string | null> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(url, {
      method: "GET",
      redirect: "follow",
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; XcordAI/1.0)",
        Accept: "text/html, text/plain;q=0.9, application/xhtml+xml;q=0.8",
      },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return `- ${url}: 読み込み失敗 (${res.status})`;

    const type = (res.headers.get("content-type") || "").toLowerCase();
    if (!(type.includes("text/html") || type.includes("text/plain") || type.includes("application/xhtml+xml"))) {
      return `- ${url}: テキストとして読めない形式 (${type || "unknown"})`;
    }

    const raw = await res.text();
    const titleMatch = raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const title = truncate(stripHtml(titleMatch?.[1] || ""), 120);
    const body = truncate(stripHtml(raw), 1200);
    return `- ${url}\n  title: ${title || "(なし)"}\n  excerpt: ${body || "(本文なし)"}`;
  } catch (err) {
    return `- ${url}: 読み込み失敗 (${err instanceof Error ? err.message : String(err)})`;
  }
}

// 画像は従来通りGeminiで内容を説明し、音声(ボイスメッセージ添付)はGroq Whisperで文字起こしする。
// 1回のfetchでcontent-typeを見てから振り分けるので、動画/ドキュメント等の非対応形式では単に null を返す。
async function describeMediaUrl(url: string): Promise<string | null> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    const res = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; XcordAI/1.0)" },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return null;

    const mime = (res.headers.get("content-type") || "").toLowerCase();

    if (mime.startsWith("image/")) {
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > 4_000_000) return `- ${url}: 画像サイズが大きすぎるため解析を省略`;
      const answer = await safeAiCall("describeImageUrl", () =>
        callGeminiParts(
          [
            { text: "この画像に書かれている文字、誰が写っているか、何を示している画像かを日本語で2〜4行で要約して。読める文字はできるだけ拾い、読めない部分は推測しないこと。" },
            { inline_data: { mime_type: mime || "image/jpeg", data: buf.toString("base64") } },
          ],
          300
        )
      );
      if (!answer) return `- ${url}: 画像解析に失敗`;
      return `- ${url}\n  ${truncate(answer, 500)}`;
    }

    if (mime.startsWith("audio/")) {
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > 15_000_000) return `- ${url}: 音声サイズが大きすぎるため文字起こしを省略`;
      const filename = url.split("/").pop()?.split("?")[0] || "audio.webm";
      const transcript = await safeAiCall("describeAudioUrl(groqWhisper)", () => callGroqTranscription(buf, filename));
      if (!transcript) return `- ${url}: 音声の文字起こしに失敗(GROQ_API_KEY未設定の可能性)`;
      return `- ${url} (音声メッセージの文字起こし・Groq Whisper)\n  ${truncate(transcript, 500)}`;
    }

    return null;
  } catch (err) {
    return `- ${url}: メディア解析失敗 (${err instanceof Error ? err.message : String(err)})`;
  }
}

// アイコン/バナーは「どんな人間か」の質問では中身(雰囲気・色使い・写っているもの)まで
// 見て初めて意味のある材料になるので、投稿画像と同じくGeminiに実際に見てもらう。
// full=falseの軽量パスでは呼ばない(通常の@メンション返信のたびにVision APIを叩くと
// レイテンシ・コストが増えるため、「解析して」系のリクエスト時だけ使う)。
async function describeProfileImage(url: string | null, kind: "アイコン画像" | "プロフィール背景画像"): Promise<string | null> {
  if (!url) return null;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return null;
    const mime = (res.headers.get("content-type") || "image/jpeg").toLowerCase();
    if (!mime.startsWith("image/")) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > 4_000_000) return null;
    const answer = await safeAiCall(`describeProfileImage(${kind})`, () =>
      callGeminiParts(
        [
          {
            text: `これはSNSユーザーの${kind}です。人物・モチーフ・色使い・雰囲気を、その人の性格や好みを推測する材料になるように日本語で1〜2文で説明して。過度な深読みはしない。`,
          },
          { inline_data: { mime_type: mime, data: buf.toString("base64") } },
        ],
        200
      )
    );
    return answer ? truncate(answer, 300) : null;
  } catch {
    return null;
  }
}

async function buildUserProfileSummary(userId: string, full = false): Promise<string | null> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      username: true,
      displayName: true,
      bio: true,
      avatarUrl: true,
      bannerUrl: true,
      avatarDecoration: true,
      badges: true,
      isVerified: true,
      isAdmin: true,
      isPrivate: true,
      aiPersonaNotes: true,
      // 2026-11-21: 投稿数はゴミ箱を除く。
      _count: { select: { posts: { where: { deletedAt: null } }, followers: true, following: true } },
      posts: {
        // 2026-11-21: ゴミ箱の投稿は AI の要約・文脈に入れない。
        where: { deletedAt: null },
        orderBy: { createdAt: "desc" },
        take: full ? MAX_PROFILE_POSTS_FULL : MAX_PROFILE_POSTS_LIGHT,
        select: { id: true, content: true, createdAt: true, images: true, visibility: true },
      },
    },
  });
  if (!user) return null;

  const posts = user.posts.map((post, idx) => {
    const imageNote = post.images?.length ? ` / 画像${post.images.length}枚` : "";
    return `${idx + 1}. [${post.visibility}] ${truncate(post.content, full ? 220 : 120)}${imageNote}`;
  });

  const [avatarDescription, bannerDescription] = full
    ? await Promise.all([
        describeProfileImage(user.avatarUrl, "アイコン画像"),
        describeProfileImage(user.bannerUrl, "プロフィール背景画像"),
      ])
    : [null, null];

  // 「なんとなく活発そう」ではなく具体的な数字で言えるように、直近の投稿間隔から
  // ざっくりの投稿頻度を出す(取得件数が少ない軽量パスでは参考程度に留まる)。
  let activityNote = "(参考データ不足)";
  if (user.posts.length >= 2) {
    const newest = user.posts[0].createdAt.getTime();
    const oldest = user.posts[user.posts.length - 1].createdAt.getTime();
    const spanDays = Math.max((newest - oldest) / 86_400_000, 0.05);
    const perDay = user.posts.length / spanDays;
    const pace = perDay >= 1 ? `1日あたり約${perDay.toFixed(1)}件` : `約${(1 / perDay).toFixed(1)}日に1件`;
    activityNote = `直近${user.posts.length}件は約${spanDays.toFixed(1)}日間に分散(${pace}ペース)`;
  }

  return [
    `- ${user.displayName} (@${user.username})`,
    `  uid: ${user.id}`,
    `  bio: ${truncate(user.bio || "", 220) || "(なし)"}`,
    `  counts: 投稿${user._count.posts} / フォロー${user._count.following} / フォロワー${user._count.followers}`,
    `  activity: ${activityNote}`,
    `  avatar: ${user.avatarUrl || "(なし)"}${avatarDescription ? `\n    見た目: ${avatarDescription}` : ""}`,
    `  banner: ${user.bannerUrl || "(なし)"}${bannerDescription ? `\n    見た目: ${bannerDescription}` : ""}`,
    `  avatarDecoration: ${user.avatarDecoration || "(なし)"}`,
    `  badges: ${user.badges?.length ? user.badges.join(", ") : "(なし)"}`,
    `  flags: ${[user.isPrivate ? "private" : null, user.isVerified ? "verified" : null, user.isAdmin ? "admin" : null].filter(Boolean).join(", ") || "(なし)"}`,
    `  aiMemo: ${truncate(user.aiPersonaNotes || "", full ? 2400 : 180) || "(なし)"}`,
    `  recentPosts: ${posts.length ? "\n    " + posts.join("\n    ") : "(なし)"}(※この人がどんな人かを掴むための参考情報。今回のスレッド本文と話題が違う場合、この中身を自分から持ち出したり蒸し返したりしないこと)`,
  ].join("\n");
}

export async function buildAiStudioSelfContext(userId: string, userMessages: string[]): Promise<string> {
  const shouldAnalyze = userMessages.some((t) => shouldFullAnalyze(t) || /覚えて|remember|プロフィール/i.test(t));

  if (shouldAnalyze) {
    const summary = await buildUserProfileSummary(userId, true);
    if (!summary) return "";

    return [
      "現在ログイン中ユーザーの自己分析用コンテキスト:",
      summary,
      "重要: 人物像を語るときは、アイコンや背景の見た目だけで決めず、最近の投稿・bio・AIメモを優先して論理的に統合すること。見た目は補助材料に留める。",
    ].join("\n\n");
  }

  // 「どんな人間?」系の明示トリガーが無くても、設定画面に登録された補足メモがあれば
  // 投稿・アイコン解析などの重い処理はせず、メモ本文だけ軽量に前提情報として渡す。
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { aiPersonaNotes: true } });
  const memo = truncate(user?.aiPersonaNotes || "", 400);
  if (!memo) return "";

  return [
    "現在ログイン中ユーザーが事前に登録した自己紹介メモ(参考程度に。無理にこの話題を持ち出さないこと):",
    memo,
  ].join("\n\n");
}

// 「俺ってどんな人間?」のような素朴な聞き方でもプロフィール精読モードに入れるように、
// 元々の「〜を解析して」系に加えて「どんな人間/性格/キャラ」系の質問文言も拾う。
export function shouldFullAnalyze(text: string): boolean {
  return /自分を解析|私を解析|俺を解析|ぼくを解析|僕を解析|プロフ見て|プロフィール見て|analyze me|(俺|私|わたし|僕|ぼく|自分)って.{0,6}(どんな人|どういう人|何者)|俺(の)?(性格|キャラ)|私(の)?(性格|キャラ)|どんな人間|どんなやつ/i.test(text);
}

export async function buildAiChannelExtraContext(params: {
  serverId: string;
  channelId: string;
  messageId: string;
  requesterUserId: string;
}): Promise<string> {
  const current = await prisma.channelMessage.findUnique({
    where: { id: params.messageId },
    select: {
      id: true,
      content: true,
      images: true,
      createdAt: true,
      userId: true,
      user: {
        select: {
          id: true,
          username: true,
          displayName: true,
          bio: true,
          avatarUrl: true,
          avatarDecoration: true,
          badges: true,
          isVerified: true,
          isAdmin: true,
          isPrivate: true,
        },
      },
      channel: { select: { name: true, server: { select: { name: true } } } },
      replyTo: {
        select: {
          id: true,
          content: true,
          images: true,
          userId: true,
          user: { select: { id: true, username: true, displayName: true, bio: true, avatarUrl: true } },
        },
      },
    },
  });
  if (!current) return "";

  const history = await prisma.channelMessage.findMany({
    where: { channelId: params.channelId },
    orderBy: { createdAt: "desc" },
    take: 12,
    select: {
      id: true,
      content: true,
      images: true,
      createdAt: true,
      userId: true,
      user: { select: { id: true, username: true, displayName: true } },
    },
  });

  const fullAnalyze = shouldFullAnalyze(current.content);
  const asksExternalContext = /(検索|ニュース|トレンド|画像|写真|動画|音声|URL|リンク|プロフィール|どんな人|解析|調べて)/i.test(current.content);

  // 通常の会話では「他人のプロフィール・参加者一覧・サイト全体トレンド」を注入しない。
  // これらがあるとAIがユーザーの一言ではなく、周囲の人の投稿へ話題を横滑りさせやすい。
  const profileIds = fullAnalyze ? [current.userId, current.replyTo?.userId].filter(Boolean) as string[] : [];
  const [profileBlocks, urlBlocks, imageBlocks, trendingBlock] = await Promise.all([
    Promise.all(unique(profileIds).map((id) => buildUserProfileSummary(id, true))).then((items) => items.filter(Boolean) as string[]),
    asksExternalContext ? Promise.all(extractUrls(`${current.content}\n${current.replyTo?.content || ""}`).slice(0, MAX_URLS).map(fetchUrlContext)) : Promise.resolve([]),
    asksExternalContext
      ? Promise.all(unique([...(current.images || []), ...((current.replyTo?.images as string[]) || [])]).slice(0, MAX_IMAGE_DESCRIPTIONS).map(describeMediaUrl))
      : Promise.resolve([]),
    /(今何が話題|ニュース|トレンド)/i.test(current.content)
      ? safeAiCall("channelTrendingSummary", () => toolXcordTrending({ userId: params.requesterUserId, isAdmin: false }))
      : Promise.resolve(null),
  ]);

  return [
    `会話場所: ${current.channel.server.name} / #${current.channel.name}`,
    `今回の呼び出し対象: ${current.user.displayName} (@${current.user.username}) uid=${current.user.id}`,
    `現在の投稿本文(最重要): ${truncate(current.content, 800) || "(本文なし)"}`,
    current.replyTo
      ? `返信先(補助情報): ${current.replyTo.user.displayName} (@${current.replyTo.user.username}) uid=${current.replyTo.user.id}\n本文: ${truncate(current.replyTo.content, 300) || "(本文なし)"}`
      : "返信先: なし",
    profileBlocks.length ? `プロフィール解析要求のための情報:\n${profileBlocks.join("\n")}` : "",
    urlBlocks.filter(Boolean).length ? `要求されたURL情報:\n${urlBlocks.filter(Boolean).join("\n")}` : "",
    imageBlocks.filter(Boolean).length ? `要求された画像/音声情報:\n${imageBlocks.filter(Boolean).join("\n")}` : "",
    trendingBlock ? `要求されたトレンド情報:\n${trendingBlock}` : "",
  ].filter(Boolean).join("\n\n");
}

export async function buildAiPostExtraContext(params: {
  postId: string;
  requesterUserId?: string | null;
}): Promise<string> {
  const current = await prisma.post.findUnique({
    where: { id: params.postId },
    select: {
      id: true,
      content: true,
      images: true,
      createdAt: true,
      authorId: true,
      author: {
        select: {
          id: true,
          username: true,
          displayName: true,
          bio: true,
          avatarUrl: true,
          avatarDecoration: true,
          badges: true,
          isVerified: true,
          isAdmin: true,
          isPrivate: true,
        },
      },
      parent: {
        select: {
          id: true,
          content: true,
          images: true,
          authorId: true,
          // 2026-11-21: ゴミ箱の親・引用先の本文は AI 文脈に入れない。
          deletedAt: true,
          author: { select: { id: true, username: true, displayName: true, bio: true, avatarUrl: true } },
        },
      },
      quotePost: {
        select: {
          id: true,
          content: true,
          images: true,
          authorId: true,
          // 2026-11-21: ゴミ箱の親・引用先の本文は AI 文脈に入れない。
          deletedAt: true,
          author: { select: { id: true, username: true, displayName: true, bio: true, avatarUrl: true } },
        },
      },
    },
  });
  if (!current) return "";
  // 2026-11-21: ゴミ箱の親・引用先は無かったことにする。
  if ((current as any).parent?.deletedAt) (current as any).parent = null;
  if ((current as any).quotePost?.deletedAt) (current as any).quotePost = null;

  const fullAnalyze = shouldFullAnalyze(current.content);

  const chain = await prisma.post.findMany({
    where: {
      OR: [
        { id: current.id },
        { parentId: current.id },
        ...(current.parent ? [{ id: current.parent.id }] : []),
        ...(current.quotePost ? [{ id: current.quotePost.id }] : []),
      ],
    },
    orderBy: { createdAt: "asc" },
    take: 12,
    select: {
      id: true,
      content: true,
      authorId: true,
      images: true,
      createdAt: true,
      author: { select: { id: true, username: true, displayName: true } },
    },
  });

  const relatedUserIds = unique([
    current.authorId,
    current.parent?.authorId,
    current.quotePost?.authorId,
    ...((await prisma.user.findMany({
      where: {
        username: {
          in: extractMentions(current.content, { specialMentionsEnabled: true }).slice(0, MAX_PROFILE_LOOKUPS),
        },
      },
      select: { id: true },
    })).map((u) => u.id)),
  ].filter(Boolean) as string[]).slice(0, MAX_PROFILE_LOOKUPS);

  const [profileBlocks, urlBlocks, imageBlocks, trendingBlock] = await Promise.all([
    Promise.all(relatedUserIds.map((id) => buildUserProfileSummary(id, fullAnalyze))).then((items) => items.filter(Boolean) as string[]),
    Promise.all(
      extractUrls(`${current.content}\n${current.parent?.content || ""}\n${current.quotePost?.content || ""}`)
        .slice(0, MAX_URLS)
        .map(fetchUrlContext)
    ),
    Promise.all(
      unique([
        ...(current.images || []),
        ...((current.parent?.images as string[]) || []),
        ...((current.quotePost?.images as string[]) || []),
      ])
        .slice(0, MAX_IMAGE_DESCRIPTIONS)
        .map(describeMediaUrl)
    ),
    safeAiCall("postTrendingSummary", () => toolXcordTrending({ userId: params.requesterUserId || undefined, isAdmin: false })),
  ]);

  const participantLines = unique(chain.map((p) => `${p.author.displayName} (@${p.author.username}) uid=${p.authorId}`));

  return [
    `スレッド呼び出し元: ${current.author.displayName} (@${current.author.username}) uid=${current.author.id}`,
    current.parent
      ? `親投稿:\n  投稿者: ${current.parent.author.displayName} (@${current.parent.author.username}) uid=${current.parent.author.id}\n  本文: ${truncate(current.parent.content, 220) || "(本文なし)"}`
      : "親投稿: なし",
    current.quotePost
      ? `引用元投稿(引用リポストされている元ネタ):\n  投稿者: ${current.quotePost.author.displayName} (@${current.quotePost.author.username}) uid=${current.quotePost.author.id}\n  本文: ${truncate(current.quotePost.content, 220) || "(本文なし)"}${current.quotePost.images?.length ? ` (画像${current.quotePost.images.length}枚。詳細は下の「関連画像の読み取り」を参照)` : ""}`
      : "",
    participantLines.length ? `関係ユーザー:\n- ${participantLines.join("\n- ")}` : "",
    profileBlocks.length ? `関連プロフィール:\n${profileBlocks.join("\n")}` : "",
    urlBlocks.filter(Boolean).length ? `関連URL抜粋:\n${urlBlocks.filter(Boolean).join("\n")}` : "",
    imageBlocks.filter(Boolean).length ? `関連画像/音声の読み取り:\n${imageBlocks.filter(Boolean).join("\n")}` : "",
    trendingBlock ? `サイト全体のトレンド(参考情報。聞かれた時・話の流れで自然な時だけ使う。無理に毎回触れない):\n${trendingBlock}` : "",
  ].filter(Boolean).join("\n\n");
}
