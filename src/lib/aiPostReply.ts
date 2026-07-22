// 「AIメンション(@Xcord)」機能: 投稿(ポスト)側のフック。
// posts/route.ts の POST から呼ばれ、親投稿チェーンをまとめてLLMに渡し、
// AIユーザーとして返信ポストを自動生成する。

import { prisma } from "./prisma";
import { getAiUser, isAiMentioned, stripAiMention, AI_USERNAME } from "./aiBot";
import { generateAiReply, type ContextTurn } from "./aiReply";
import { safeAiCall } from "./ai";
import { pushAiPost } from "./realtimeNotify";
import { shapePoll } from "./pollTypes";

const MAX_THREAD_DEPTH = 6;

async function buildThreadTurns(postId: string, aiUserId: string): Promise<ContextTurn[]> {
  const turns: ContextTurn[] = [];
  let currentId: string | null = postId;
  let depth = 0;

  while (currentId && depth < MAX_THREAD_DEPTH) {
    const post: { id: string; content: string; authorId: string; parentId: string | null; author: { displayName: string } } | null =
      await prisma.post.findUnique({
        where: { id: currentId },
        select: { id: true, content: true, authorId: true, parentId: true, author: { select: { displayName: true } } },
      });
    if (!post) break;
    turns.unshift({
      authorName: post.author.displayName,
      content: stripAiMention(post.content),
      isAi: post.authorId === aiUserId,
    });
    currentId = post.parentId;
    depth++;
  }
  return turns;
}

// 新規投稿 `post` に @Xcord へのメンションが含まれていた場合、AIの返信投稿を非同期で作成する。
// 呼び出し側(posts/route.ts)はレスポンスを待たせたくないため、await せず fire-and-forget で使う。
export async function maybeGenerateAiPostReply(post: { id: string; content: string; parentId: string | null }) {
  if (!isAiMentioned(post.content)) return;

  const aiUser = await safeAiCall("getAiUser", () => getAiUser());
  if (!aiUser) return;

  const target = await prisma.post.findUnique({ where: { id: post.id }, select: { visibility: true, authorId: true } });
  if (post.parentId) {
    const parent = await prisma.post.findUnique({ where: { id: post.parentId }, select: { authorId: true } });
    if (parent?.authorId === aiUser.id) return; // AI自身の投稿への連鎖は無視
  }

  const turns = await buildThreadTurns(post.id, aiUser.id);
  const replyText = await safeAiCall("generateAiReply(post)", () => generateAiReply(turns, "openrouter"));
  if (!replyText) return;

  const created = await prisma.post.create({
    data: {
      content: replyText,
      authorId: aiUser.id,
      parentId: post.id,
      // 元の投稿と同じ公開範囲を引き継ぎ、限定公開スレッドの内容が公開に漏れないようにする
      visibility: target?.visibility || "public",
    },
    include: {
      author: {
        select: { id: true, username: true, displayName: true, avatarUrl: true, isPrivate: true, isVerified: true, isAdmin: true },
      },
      _count: { select: { reposts: true, replies: true } },
      poll: { include: { options: true, votes: true } },
    },
  });

  pushAiPost({
    ...created,
    poll: (created as any).poll ? shapePoll((created as any).poll, aiUser.id) : null,
    reactions: [],
    liked: false,
    reposted: false,
    bookmarked: false,
  });
}

export { AI_USERNAME };
