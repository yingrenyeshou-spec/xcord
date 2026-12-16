import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { jstDayKey } from "@/lib/dayLog";
import { BDR_REACTION_EMOJIS } from "@/lib/bdrReactions";

// POST {emoji: "🔥" | null}: BeReal 投稿にリアクションする (1人1つ、同じ絵文字で外す)。
// 見られる条件は GET /api/bdr と同じ: 自分が今日投稿済みで、相手がフレンド
// (ブロックなし)。自分の投稿にも付けられる (友達からの反応への返し用ではなく
// 気分用)。
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const meId = session.user.id;
  if (isRateLimited(`bdr:react:${meId}`, 120, 10 * 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  let body: any;
  try { body = await parseJsonBody(req); }
  catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "大きすぎます" }, { status: 413 });
    throw e;
  }
  const emoji = body?.emoji;
  if (emoji !== null && !(typeof emoji === "string" && (BDR_REACTION_EMOJIS as readonly string[]).includes(emoji))) {
    return NextResponse.json({ error: "リアクションが不正です" }, { status: 400 });
  }
  const { id } = await params;
  const post = await prisma.bdrPost.findUnique({ where: { id }, select: { id: true, authorId: true, dayKey: true } });
  if (!post) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  // 過去日の投稿は固定 (今日の分だけ反応できる)。
  if (post.dayKey !== jstDayKey(new Date())) return NextResponse.json({ error: "今日の投稿だけ反応できます" }, { status: 400 });

  if (post.authorId !== meId) {
    const [mineToday, friend, blocked] = await Promise.all([
      prisma.bdrPost.findUnique({ where: { authorId_dayKey: { authorId: meId, dayKey: post.dayKey } }, select: { id: true } }),
      prisma.friendship.findFirst({
        where: { OR: [{ userAId: meId, userBId: post.authorId }, { userAId: post.authorId, userBId: meId }] },
        select: { id: true },
      }),
      prisma.block.findFirst({
        where: { OR: [{ blockerId: meId, blockedId: post.authorId }, { blockerId: post.authorId, blockedId: meId }] },
        select: { id: true },
      }),
    ]);
    if (!mineToday || !friend || blocked) return NextResponse.json({ error: "反応できません" }, { status: 403 });
  }

  if (emoji === null) {
    await prisma.bdrReaction.deleteMany({ where: { postId: id, userId: meId } });
  } else {
    // 自分の自作絵文字 (RealMoji) があれば、その写真を反応に付ける。
    const mojis = await prisma.bdrRealmoji.findUnique({
      where: { userId_emoji: { userId: meId, emoji } },
      select: { imageUrl: true },
    });
    const imageUrl = mojis?.imageUrl ?? null;
    await prisma.bdrReaction.upsert({
      where: { postId_userId: { postId: id, userId: meId } },
      create: { postId: id, userId: meId, emoji, imageUrl },
      update: { emoji, imageUrl },
    });
  }
  const rows = await prisma.bdrReaction.findMany({
    where: { postId: id },
    select: { userId: true, emoji: true, imageUrl: true, user: { select: { displayName: true } } },
    orderBy: { createdAt: "asc" },
    take: 200,
  });
  const counts: Record<string, number> = {};
  for (const r of rows) counts[r.emoji] = (counts[r.emoji] ?? 0) + 1;
  const reactors = rows.slice(0, 30).map((r) => ({ emoji: r.emoji, imageUrl: r.imageUrl, name: r.user.displayName }));
  return NextResponse.json({ reactions: counts, myReaction: emoji, reactors });
}
