import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { countGroupUnread } from "@/lib/unreadCounts";
import { notExpiredWhere } from "@/lib/dmPrivacy";
import { cancelledHiddenPartnerIds, declinedHiddenPartnerIds, incomingDmHiddenBefore, pendingRequestSenderIds } from "@/lib/dmRequests";
import { isRateLimited } from "@/lib/rateLimit";

// GET /api/unread
// サイドバー/サーバーレール/モバイルナビの「メッセージ」赤バッジ用の未読集計。
// DM(相手ごと)+ 不在着信 + グループDM(グループごと)をまとめて返す。
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;

  // 2026-12-11 連続スイープ 1741 #3: バッジ用集計 GET にレート制限を付ける
  // (全ページで共有される SWR キーで、連打で集計クエリを走らせられた)。
  if (isRateLimited(`unread:${me}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }

  // 消えるメッセージ: 期限切れの未読はバッジに出さない。既読化側が期限切れを
  // 除外しているのと同じ条件 (notExpiredWhere) を使う。付けないと 10 秒で
  // 消える DM が未読のまま期限切れになったとき、赤バッジが永遠に残る。
  const [dmGroups, missedCalls, memberships] = await Promise.all([
    prisma.directMessage.groupBy({
      by: ["senderId"],
      where: { receiverId: me, read: false, ...notExpiredWhere() },
      _count: { _all: true },
    }),
    prisma.dMCallLog.groupBy({
      by: ["fromId"],
      where: { toId: me, status: "missed", calleeSeenAt: null, endedAt: { not: null } },
      _count: { _all: true },
    }),
    prisma.groupMember.findMany({
      where: { userId: me },
      select: { conversationId: true, lastReadAt: true, notifyLevel: true },
    }),
  ]);

  // メッセージ申請中（自分宛て・未承認）の相手からの未読・不在着信はバッジに出さない。
  // 通知を切った相手（DMNotifySetting level "none"）の未読・不在着信も出さない。
  const pendingSenders = await pendingRequestSenderIds(me);
  // 2026-12-06 日次スイープ #2: 却下済みの相手からの未読・不在着信も
  // バッジに出さない（DM一覧から隠すのと整合させる）。
  const declinedHiddenSet = new Set(await declinedHiddenPartnerIds(me));
  // 2026-12-13 1341 #3: 取り消された側はフォロー中でもバッジに出さない。
  const cancelledHiddenSet = new Set(await cancelledHiddenPartnerIds(me));
  // 2026-12-13 1341 #3: 取消・却下前の相手の未読は数えない。
  const hiddenBeforeByPartner = await incomingDmHiddenBefore(me);
  // 2026-12-11 連続スイープ 1341 #2: フォロー中の送信者は履歴 GET と
  // 同じく申請中・却下済みの除外から外す (DM一覧と揃える)。
  const followedPartnerIds = new Set(
    (await prisma.follow.findMany({ where: { followerId: me }, select: { followingId: true } })).map((f) => f.followingId)
  );
  const mutedSettings = await prisma.dMNotifySetting.findMany({ where: { userId: me, level: "none" }, select: { partnerId: true } });
  const mutedPartnerIds = new Set(mutedSettings.map((r) => r.partnerId));
  // 2026-11-29 連続スイープ 1541 #37: 自分がミュートした送信者も未読・
  // 不在着信の集計から除外する。従来は DMNotifySetting (level "none")
  // しか見ず、ミュート相手のバッジが残り続けた。realtimeNotify.ts の
  // pushDmMessage はミュートでバナーを抑止していたが、バッジ側が
  // 除外していなかったため主張と実装が食い違っていた。
  const mutes = await prisma.mute.findMany({ where: { muterId: me }, select: { mutedId: true } });
  for (const m of mutes) mutedPartnerIds.add(m.mutedId);
  // 2026-12-13 連続スイープ 1541 #5: ブロック相手 (双方向) の未読・
  // 不在着信もバッジに出さない。一覧では消えるのにバッジだけ残り、
  // 開く手段も無かった。
  const blocks = await prisma.block.findMany({
    where: { OR: [{ blockerId: me }, { blockedId: me }] },
    select: { blockerId: true, blockedId: true },
  });
  for (const b of blocks) mutedPartnerIds.add(b.blockerId === me ? b.blockedId : b.blockerId);
  const dmByUser: Record<string, number> = {};
  for (const g of dmGroups) {
    if (mutedPartnerIds.has(g.senderId) || cancelledHiddenSet.has(g.senderId)) continue;
    if ((pendingSenders.includes(g.senderId) || declinedHiddenSet.has(g.senderId)) && !followedPartnerIds.has(g.senderId)) continue;
    let count = g._count._all;
    const hiddenBefore = hiddenBeforeByPartner.get(g.senderId);
    if (hiddenBefore) {
      count -= await prisma.directMessage.count({
        where: { senderId: g.senderId, receiverId: me, read: false, createdAt: { lte: hiddenBefore }, AND: [notExpiredWhere()] },
      });
    }
    if (count > 0) dmByUser[g.senderId] = (dmByUser[g.senderId] || 0) + count;
  }
  for (const c of missedCalls) {
    if (mutedPartnerIds.has(c.fromId) || cancelledHiddenSet.has(c.fromId)) continue;
    if ((pendingSenders.includes(c.fromId) || declinedHiddenSet.has(c.fromId)) && !followedPartnerIds.has(c.fromId)) continue;
    let count = c._count._all;
    // 2026-12-13 連続スイープ 2341 #25: DM 未読と同じく、取消・却下前
    // (hiddenBefore 以前) の不在着信は数えない。従来は境界が無く、
    // 開く手段の無いバッジが残っていた。
    const hiddenBefore = hiddenBeforeByPartner.get(c.fromId);
    if (hiddenBefore) {
      count -= await prisma.dMCallLog.count({
        // 2026-12-16 日次 #19: DM一覧・通話ログと同じ startedAt 基準に揃える。
        where: { fromId: c.fromId, toId: me, status: "missed", calleeSeenAt: null, startedAt: { lte: hiddenBefore } },
      });
    }
    if (count > 0) dmByUser[c.fromId] = (dmByUser[c.fromId] || 0) + count;
  }

  // P0-10: 従来はグループごとに count を 1 回ずつ発行していた（N+1）。
  // しきい値（グループごとの既読位置）付きの集計クエリ 1 回に置き換える。
  const groupCountsById = await countGroupUnread(
    me,
    memberships.map((m) => ({ conversationId: m.conversationId, since: new Date(m.lastReadAt as Date) }))
  );
  const groupById: Record<string, number> = {};
  for (const m of memberships) {
    // 通知OFFのグループは数字バッジに含めない(Discordのミュートと同じ扱い。一覧側では太字表示される)
    // 2026-12-13 連続スイープ 1541 #20: 「メンションのみ」も全件数えていた。
    // チャンネル側 (read-states) と同じく未読数字は出さない
    // (メンション時はバナー・Web Push が別経路で届く)。
    const count = groupCountsById.get(m.conversationId) ?? 0;
    if (count > 0 && m.notifyLevel !== "none" && m.notifyLevel !== "mentions") groupById[m.conversationId] = count;
  }

  const dmTotal = Object.values(dmByUser).reduce((a, b) => a + b, 0);
  const groupTotal = Object.values(groupById).reduce((a, b) => a + b, 0);
  return NextResponse.json({ dmByUser, dmTotal, groupById, groupTotal, messageTotal: dmTotal + groupTotal });
}
