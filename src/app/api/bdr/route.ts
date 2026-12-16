import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { logImageUrlSchema } from "@/lib/validation";
import { hasImageExtension } from "@/lib/imagekitUrl";
import { pushNotification, notifyNotificationsRemoved } from "@/lib/realtimeNotify";
import { filterNotifiable, getNotifyExcludedRecipientIds } from "@/lib/notifyPrefs";
import {
  jstDayKey, jstDayStart, bdrPromptAt, bdrOnTime, bdrSceneLabel, bdrStreak, shiftDayKey,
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
    // 2026-12-15 連続スイープ 0141 #7: 無上限取得を止める (friendIds の
    // 500件より緩い 1000件。ブロック関係がこれを超える通常利用はない)。
    take: 1000,
  });
  return new Set(blocks.map((b) => (b.blockerId === meId ? b.blockedId : b.blockerId)));
}

type ReactionInfo = {
  counts: Record<string, number>;
  mine: string | null;
  reactors: { emoji: string; imageUrl: string | null; name: string }[];
};

async function loadReactions(postIds: string[], meId: string): Promise<Map<string, ReactionInfo>> {
  const out = new Map<string, ReactionInfo>();
  if (!postIds.length) return out;
  const rows = await prisma.bdrReaction.findMany({
    where: { postId: { in: postIds } },
    select: { postId: true, userId: true, emoji: true, imageUrl: true, user: { select: { displayName: true } } },
    orderBy: { createdAt: "asc" },
    take: 3000,
  });
  for (const r of rows) {
    const info = out.get(r.postId) ?? { counts: {}, mine: null, reactors: [] };
    info.counts[r.emoji] = (info.counts[r.emoji] ?? 0) + 1;
    if (info.reactors.length < 30) info.reactors.push({ emoji: r.emoji, imageUrl: r.imageUrl, name: r.user.displayName });
    if (r.userId === meId) info.mine = r.emoji;
    out.set(r.postId, info);
  }
  return out;
}

function shape(p: any, meId: string, promptAt: Date, reactions?: Map<string, ReactionInfo>) {
  const rx = reactions?.get(p.id);
  return {
    reactions: rx?.counts ?? {}, myReaction: rx?.mine ?? null, reactors: rx?.reactors ?? [],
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
  // 2026-12-15 連続スイープ 0141 #7: 5クエリを叩く GET に 30回/分の RL。
  if (isRateLimited(`bdr:get:${meId}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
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

  // リアクションは自分が投稿済みで写真が見える投稿にだけ付ける。
  const reactionMap = mine
    ? await loadReactions([mine.id, ...friendPosts.map((p) => p.id)], meId).catch(() => new Map<string, ReactionInfo>())
    : undefined;

  return NextResponse.json({
    dayKey,
    promptAt,
    prompted: now >= promptAt,
    // 合図はきっかけ。過ぎていても、まだでも、いつでも撮れる。
    canPost: true,
    mine: mine ? shape(mine, meId, promptAt, reactionMap) : null,
    // 投稿済みなら写真まで。未投稿なら名前・時刻・シーンだけ (写真URLは渡さない)。
    friends: mine ? friendPosts.map((p) => shape(p, meId, promptAt, reactionMap)) : [],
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
  const front = logImageUrlSchema.safeParse(body?.frontUrl);
  const back = logImageUrlSchema.safeParse(body?.backUrl);
  // BeReal は写真のみ (動画拡張子を弾く。0941 #7)。
  if (!front.success || !back.success || !hasImageExtension(front.data) || !hasImageExtension(back.data)) return NextResponse.json({ error: "写真を確認してください" }, { status: 400 });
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
  // 2026-12-14 連続スイープ 2341 #10: 削除→再投稿でも当日1回まで。
  // 従来は existing が消えれば何度でも再通知でき、削除と再投稿の
  // 繰り返しで通知スパムになった。当日キー付きの1回制限 (プロセス内)
  // と、当日既に bdr_post 行がある受信者の除外 (再起動後も効く分) を
  // 併用する。DELETE は未読行を消すため、既読行だけでは印にならない。
  if (!existing) {
    try {
      const [ids, me] = await Promise.all([
        friendIds(meId),
        prisma.user.findUnique({ where: { id: meId }, select: { id: true, username: true, displayName: true, avatarUrl: true, isVerified: true, isAdmin: true } }),
      ]);
      // 2026-12-14 連続スイープ 2341 #10: 双方向ブロック＋受信者が
      // 投稿者をミュートしている場合は送らない (従来はブロックのみ)。
      // 通知設定 (notifyPosts) OFF の受信者も filterNotifiable で外す。
      const excluded = await getNotifyExcludedRecipientIds(meId, ids);
      let targets = ids.filter((id) => !excluded.has(id)).slice(0, 200);
      targets = await filterNotifiable(targets, "bdr_post");
      if (targets.length) {
        const already = await prisma.notification.findMany({
          where: {
            type: "bdr_post",
            actorId: meId,
            recipientId: { in: targets },
            createdAt: { gte: jstDayStart(dayKey) },
          },
          select: { recipientId: true },
        });
        const alreadyIds = new Set(already.map((r) => r.recipientId));
        targets = targets.filter((id) => !alreadyIds.has(id));
      }
      // 宛先が確定してから同期的に当日1回分を消費する (await を挟まない
      // ため並行 POST でも片方だけが通る)。宛先ゼロの日は消費しない。
      if (targets.length && isRateLimited(`bdr:notify:${meId}:${dayKey}`, 1, 24 * 60 * 60_000)) {
        targets = [];
      }
      if (targets.length) {
        // 2026-12-16 連続スイープ 0741 #11: 通知行の作成に成功した
        // ときだけバナー/Push を送る (従来は行作成失敗でも Push だけ届いた)。
        const created = await prisma.notification.createMany({
          data: targets.map((recipientId) => ({
            type: "bdr_post", recipientId, actorId: meId, entityId: post.id,
            preview: "今日のBeRealを投稿しました",
          })),
        }).then(() => true).catch(() => false);
        if (created) await Promise.all(targets.map((recipientId) =>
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
  const meId = session.user.id;
  // 2026-12-15 連続スイープ 0941 A #4-2: 取り消し DELETE に RL が無く、
  // deleteMany + 通知掃除 (最大500件) を無制限に連打できた。
  // 作成側 (30回/時) より緩い 30回/10分で通常の取り消しは壊れない。
  if (isRateLimited(`bdr:delete:${meId}`, 30, 10 * 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const dayKey = jstDayKey(new Date());
  await prisma.bdrPost.deleteMany({
    where: { authorId: meId, dayKey },
  });
  // 2026-12-14 連続スイープ 2341 #10: 取り消した投稿の未読 bdr_post
  // 通知行も消す。従来は行が残り、消したはずの投稿への通知が未読に
  // 残り続けた。既読行は当日再通知の印として残す (POST 側参照)。
  try {
    const unread = await prisma.notification.findMany({
      where: {
        type: "bdr_post",
        actorId: meId,
        read: false,
        createdAt: { gte: jstDayStart(dayKey) },
      },
      select: { id: true, recipientId: true },
      take: 500,
    });
    if (unread.length) {
      await prisma.notification.deleteMany({ where: { id: { in: unread.map((r) => r.id) } } });
      notifyNotificationsRemoved(Array.from(new Set(unread.map((r) => r.recipientId))));
    }
  } catch { /* 通知掃除の失敗で取り消しを失敗にしない */ }
  return NextResponse.json({ ok: true });
}
