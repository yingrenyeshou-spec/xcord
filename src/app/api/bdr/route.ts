import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { imageUrlSchema } from "@/lib/validation";
import { jstDayKey, bdrPromptAt, bdrIsLate, LOG_CLIP_MAX_CAPTION, logMemberSelect } from "@/lib/dayLog";

async function friendIds(meId: string): Promise<string[]> {
  const rows = await prisma.friendship.findMany({
    where: { OR: [{ userAId: meId }, { userBId: meId }] },
    select: { userAId: true, userBId: true },
    take: 500,
  });
  return rows.map((r) => (r.userAId === meId ? r.userBId : r.userAId));
}

// GET: 今日の合図時刻・自分の投稿・(投稿済みなら) 友達の今日
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const meId = session.user.id;
  const now = new Date();
  const dayKey = jstDayKey(now);
  const promptAt = bdrPromptAt(dayKey);
  const mine = await prisma.bdrPost.findUnique({
    where: { authorId_dayKey: { authorId: meId, dayKey } },
    include: { author: { select: logMemberSelect } },
  });
  let friends: any[] = [];
  if (mine) {
    const ids = await friendIds(meId);
    if (ids.length) {
      // ブロック関係は除外
      const blocks = await prisma.block.findMany({
        where: { OR: [{ blockerId: meId }, { blockedId: meId }] },
        select: { blockerId: true, blockedId: true },
      });
      const excluded = new Set(blocks.map((b) => (b.blockerId === meId ? b.blockedId : b.blockerId)));
      friends = await prisma.bdrPost.findMany({
        where: { dayKey, authorId: { in: ids.filter((id) => !excluded.has(id)) } },
        include: { author: { select: logMemberSelect } },
        orderBy: { createdAt: "asc" },
        take: 200,
      });
    }
  }
  const shape = (p: any) => ({
    id: p.id, frontUrl: p.frontUrl, backUrl: p.backUrl, caption: p.caption,
    isLate: p.isLate, createdAt: p.createdAt, author: p.author, isMine: p.authorId === meId,
  });
  return NextResponse.json({
    dayKey, promptAt, prompted: now >= promptAt,
    mine: mine ? shape(mine) : null,
    friends: friends.map(shape),
  });
}

// POST: 今日のBDRを投稿 {frontUrl, backUrl, caption}。合図前は投稿できない。
export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const meId = session.user.id;
  if (isRateLimited(`bdr:create:${meId}`, 10, 60 * 60_000)) {
    return NextResponse.json({ error: "多すぎます" }, { status: 429 });
  }
  let body: any;
  try { body = await parseJsonBody(req); }
  catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "大きすぎます" }, { status: 413 });
    throw e;
  }
  const front = imageUrlSchema.safeParse(body?.frontUrl);
  const back = imageUrlSchema.safeParse(body?.backUrl);
  if (!front.success || !back.success) return NextResponse.json({ error: "写真を確認してください" }, { status: 400 });
  const now = new Date();
  const dayKey = jstDayKey(now);
  const promptAt = bdrPromptAt(dayKey);
  if (now < promptAt) return NextResponse.json({ error: "まだ合図が来ていません" }, { status: 400 });
  const caption = typeof body?.caption === "string" ? body.caption.trim().slice(0, LOG_CLIP_MAX_CAPTION) || null : null;
  try {
    const post = await prisma.bdrPost.create({
      data: { authorId: meId, frontUrl: front.data, backUrl: back.data, caption, dayKey, isLate: bdrIsLate(promptAt, now) },
    });
    return NextResponse.json({ post: { id: post.id, isLate: post.isLate } });
  } catch (e: any) {
    if (e?.code === "P2002") return NextResponse.json({ error: "今日はもう投稿済みです" }, { status: 409 });
    throw e;
  }
}

// DELETE: 今日の自分のBDRを取り消す (友達の今日も見えなくなる)
export async function DELETE() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  await prisma.bdrPost.deleteMany({
    where: { authorId: session.user.id, dayKey: jstDayKey(new Date()) },
  });
  return NextResponse.json({ ok: true });
}
