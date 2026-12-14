import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { imageUrlSchema } from "@/lib/validation";
import { pushNotification } from "@/lib/realtimeNotify";
import {
  jstDayKey, bdrPromptAt, bdrOnTime, bdrSceneLabel, bdrStreak, shiftDayKey,
  LOG_CLIP_MAX_CAPTION, logMemberSelect,
} from "@/lib/dayLog";

// 2026-12-14 作り直し (ユーザー指示):
// - 合図の時刻に縛られない。学校中は撮れない子も、家にいる子も、
//   自分のタイミングで「今日」を投稿できる (いつでも投稿可・撮り直し可)。
// - 未投稿でも友達が投稿したことは分かる (名前・時刻だけのチラ見せ)。
//   写真そのものは自分が投稿するまでサーバーから渡さない。
// - 投稿したら友達に通知が届く (見たくなる導線)。許可は求めない。

async function friendIds(meId: string): Promise<string[]> {
  const rows = await prisma.friendship.findMany({
    where: { OR: [{ userAId: meId }, { userBId: meId }] },
    select: { userAId: true, userBId: true },
    take: 500,
  });
  return rows.map((r) => (r.userAId === meId ? r.userBId : r.userAId));
}

async function blockedIds(meId: string): Promise<Set<string>> {
  const blocks = await prisma.block.findMany({
    where: { OR: [{ blockerId: meId }, { blockedId: meId }] },
    select: { blockerId: true, blockedId: true },
  });
  return new Set(blocks.map((b) => (b.blockerId === meId ? b.blockedId : b.blockerId)));
}

function shape(p: any, meId: string, promptAt: Date) {
  return {
    id: p.id, frontUrl: p.frontUrl, backUrl: p.backUrl, caption: p.caption,
    isLate: p.isLate, onTime: bdrOnTime(promptAt, new Date(p.createdAt)),
    scene: bdrSceneLabel(new Date(p.createdAt)),
    createdAt: p.createdAt, author: p.author, isMine: p.authorId === meId,
  };
}

// GET: 今日の合図・自分の投稿・友達の今日 (未投稿ならチラ見せだけ)・連続記録
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const meId = session.user.id;
  const now = new Date();
  const dayKey = jstDayKey(now);
  const promptAt = bdrPromptAt(dayKey);

  const [mine, ids, excluded, myDays] = await Promise.all([
    prisma.bdrPost.findUnique({
      where: { authorId_dayKey: { authorId: meId, dayKey } },
      include: { author: { select: logMemberSelect } },
    }),
    friendIds(meId),
    blockedIds(meId),
    prisma.bdrPost.findMany({
      where: { authorId: meId, dayKey: { gte: shiftDayKey(dayKey, -90) } },
      select: { dayKey: true },
      take: 100,
    }),
  ]);
  const visibleIds = ids.filter((id) => !excluded.has(id));
  const friendPosts = visibleIds.length
    ? await prisma.bdrPost.findMany({
        where: { dayKey, authorId: { in: visibleIds } },
        include: { author: { select: logMemberSelect } },
        orderBy: { createdAt: "asc" },
        take: 200,
      })
    : [];

  return NextResponse.json({
    dayKey,
    promptAt,
    prompted: now >= promptAt,
    // 合図はきっかけ。過ぎていても、まだでも、いつでも撮れる。
    canPost: true,
    mine: mine ? shape(mine, meId, promptAt) : null,
    // 投稿済みなら写真まで。未投稿なら名前・時刻・シーンだけ (写真URLは渡さない)。
    friends: mine ? friendPosts.map((p) => shape(p, meId, promptAt)) : [],
    teasers: mine
      ? []
      : friendPosts.map((p) => ({
          id: p.id,
          author: p.author,
          scene: bdrSceneLabel(new Date(p.createdAt)),
          createdAt: p.createdAt,
        })),
    friendPostedCount: friendPosts.length,
    friendCount: visibleIds.length,
    streak: bdrStreak(myDays.map((d) => d.dayKey), dayKey),
  });
}

// POST: 今日のBeRealを投稿/撮り直し {frontUrl, backUrl, caption}。いつでも可。
export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const meId = session.user.id;
  if (isRateLimited(`bdr:create:${meId}`, 30, 60 * 60_000)) {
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
  const caption = typeof body?.caption === "string" ? body.caption.trim().slice(0, LOG_CLIP_MAX_CAPTION) || null : null;
  const existing = await prisma.bdrPost.findUnique({
    where: { authorId_dayKey: { authorId: meId, dayKey } },
    select: { id: true },
  });
  const post = await prisma.bdrPost.upsert({
    where: { authorId_dayKey: { authorId: meId, dayKey } },
    create: {
      authorId: meId, frontUrl: front.data, backUrl: back.data, caption, dayKey,
      isLate: !bdrOnTime(promptAt, now),
    },
    // 撮り直しは差し替え。時刻も今に更新して「今の自分」にする。
    update: { frontUrl: front.data, backUrl: back.data, caption, createdAt: now, isLate: !bdrOnTime(promptAt, now) },
  });

  // その日の初投稿だけ友達に知らせる (撮り直しでは鳴らさない)。
  if (!existing) {
    try {
      const [ids, excluded, me] = await Promise.all([
        friendIds(meId),
        blockedIds(meId),
        prisma.user.findUnique({ where: { id: meId }, select: { id: true, username: true, displayName: true, avatarUrl: true, isVerified: true, isAdmin: true } }),
      ]);
      const targets = ids.filter((id) => !excluded.has(id)).slice(0, 200);
      if (targets.length) {
        await prisma.notification.createMany({
          data: targets.map((recipientId) => ({
            type: "bdr_post", recipientId, actorId: meId, entityId: post.id,
            preview: "今日のBeRealを投稿しました",
          })),
        }).catch(() => {});
        await Promise.all(targets.map((recipientId) =>
          pushNotification({
            recipientId, type: "bdr_post", actorId: meId, entityId: post.id,
            preview: "今日のBeRealを投稿しました",
            actor: me ?? undefined,
          }).catch(() => {}),
        ));
      }
    } catch { /* 通知失敗で投稿を失敗にしない */ }
  }
  return NextResponse.json({ post: { id: post.id, onTime: bdrOnTime(promptAt, now), retake: !!existing } });
}

// DELETE: 今日の自分のBeRealを取り消す (友達の今日も見えなくなる)
export async function DELETE() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  await prisma.bdrPost.deleteMany({
    where: { authorId: session.user.id, dayKey: jstDayKey(new Date()) },
  });
  return NextResponse.json({ ok: true });
}
