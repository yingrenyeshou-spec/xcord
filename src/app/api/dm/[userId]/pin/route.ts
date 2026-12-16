import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { cancelledHiddenPartnerIds, declinedHiddenPartnerIds, pendingRequestSenderIds } from "@/lib/dmRequests";
import { notExpiredWhere } from "@/lib/dmPrivacy";

// DMピンの上限。グループピン (groups/[id]/pin) と同じ 20 件。
const MAX_PINNED_DMS = 20;

// DM欄でこの相手とのDMをピン留め/解除する
export async function POST(_: Request, context: { params: Promise<{ userId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-11-29 連続スイープ 2141 #20: ピン留め／解除の連打で user 行の
  // 書き込みを繰り返せないよう、ユーザー単位 10回/分まで。
  // DMリアクションは 40回/30秒だが、ピン切替は頻度が低い操作のため
  // 他の DM 設定系（通知・プライバシー）と同じ 10回/分にした。
  if (isRateLimited(`dm-pin:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "ピン留めの変更が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }
  // 2026-12-13 連続スイープ 0541 #29: 異常に長い ID をそのまま
  // pinnedDmIds に積ませない。
  if (typeof params.userId !== "string" || params.userId.length > 128) {
    return NextResponse.json({ error: "ユーザーが見つかりません" }, { status: 404 });
  }

  const me = await prisma.user.findUnique({ where: { id: session.user.id }, select: { pinnedDmIds: true } });
  if (!me) return NextResponse.json({ error: "ユーザーが見つかりません" }, { status: 404 });

  // 2026-12-12 連続スイープ 0541 DM #8 [Low]: ピン留めの read-modify-write を
  // Serializable トランザクション＋P2034 リトライ (最大3回) で直列化する。
  // 従来は pinnedDmIds を読んで配列を組み立てて update するだけで、別タブで
  // 同時に別々の相手をピン留めすると後勝ちの書き込みで先のピンが消えた。
  // クライアントの pinBusy ガードはタブ単位のため別タブの同時切替を防げない。
  // グループメッセージのピン留め (groups/[id]/messages/[msgId]/pin/route.ts)
  // と同じ方式。同じ相手への同時トグルは直列化の結果あと勝ちの1回分になる
  // (トグル自体の意味は変わらない)。
  let pinned = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      pinned = await prisma.$transaction(async (tx) => {
        const current = await tx.user.findUnique({ where: { id: session.user.id }, select: { pinnedDmIds: true } });
        if (!current) throw new Error("USER_NOT_FOUND");
        const isPinned = current.pinnedDmIds.includes(params.userId);
        // 2026-12-13 連続スイープ 0541 #29: 従来は相手の存在確認・
        // 自分自身・上限が無く、任意 ID を無制限に積めた。実在する
        // ユーザーだけを数え (削除済み・任意 ID・自分自身・重複は
        // この書き戻しで落とす)、追加時のみ存在・自分・上限を見る。
        // 解除はいつでもできる (死んだ ID の解除も含む)。
        const liveUsers = await tx.user.findMany({
          where: { id: { in: [...current.pinnedDmIds, params.userId] } },
          select: { id: true },
        });
        const liveIds = new Set(liveUsers.map((u) => u.id));
        const livePinnedIds = Array.from(new Set(current.pinnedDmIds.filter((id) => liveIds.has(id) && id !== session.user.id)));
        if (!isPinned) {
          if (params.userId === session.user.id) throw new Error("SELF_PIN");
          if (!liveIds.has(params.userId)) throw new Error("PARTNER_NOT_FOUND");
          // 2026-12-16 連続スイープ 0541 #22: 一覧に出ない相手
          // (ブロック・却下/取消中・申請中未フォロー・期限切れのみ・
          // 会話なし) のピンは上限に数えない。数えると解除UIの無い
          // ピンが枠を占有し新規ピンが永久にできなくなった。
          const [blocks, declinedHidden, cancelledHidden, pendingSenders, follows, msgPartners, callPartners] = await Promise.all([
            tx.block.findMany({ where: { OR: [{ blockerId: session.user.id }, { blockedId: session.user.id }] }, select: { blockerId: true, blockedId: true } }),
            declinedHiddenPartnerIds(session.user.id),
            cancelledHiddenPartnerIds(session.user.id),
            pendingRequestSenderIds(session.user.id),
            tx.follow.findMany({ where: { followerId: session.user.id }, select: { followingId: true } }),
            tx.directMessage.findMany({
              where: { AND: [notExpiredWhere()], OR: [{ senderId: session.user.id, receiverId: { in: livePinnedIds } }, { receiverId: session.user.id, senderId: { in: livePinnedIds } }] },
              select: { senderId: true, receiverId: true },
            }),
            tx.dMCallLog.findMany({
              where: { OR: [{ fromId: session.user.id, toId: { in: livePinnedIds } }, { toId: session.user.id, fromId: { in: livePinnedIds } }] },
              select: { fromId: true, toId: true },
            }),
          ]);
          const blockedIds = new Set(blocks.map((b: any) => (b.blockerId === session.user.id ? b.blockedId : b.blockerId)));
          const hiddenIds = new Set([...declinedHidden, ...cancelledHidden]);
          const followedIds = new Set(follows.map((f: any) => f.followingId));
          const pendingSet = new Set(pendingSenders);
          const hasConversation = new Set<string>();
          for (const m of msgPartners) hasConversation.add(m.senderId === session.user.id ? m.receiverId : m.senderId);
          for (const c of callPartners) hasConversation.add(c.fromId === session.user.id ? c.toId : c.fromId);
          const countablePinned = livePinnedIds.filter((id) =>
            hasConversation.has(id) && !blockedIds.has(id) && !hiddenIds.has(id) &&
            (followedIds.has(id) || !pendingSet.has(id))
          );
          if (countablePinned.length >= MAX_PINNED_DMS) throw new Error("PIN_LIMIT");
        }
        const pinnedDmIds = isPinned
          ? livePinnedIds.filter((id) => id !== params.userId)
          : [...livePinnedIds, params.userId];
        await tx.user.update({ where: { id: session.user.id }, data: { pinnedDmIds } });
        return !isPinned;
      }, { isolationLevel: "Serializable" });
      break;
    } catch (e: any) {
      if (e?.message === "USER_NOT_FOUND" || e?.message === "PARTNER_NOT_FOUND") return NextResponse.json({ error: "ユーザーが見つかりません" }, { status: 404 });
      if (e?.message === "SELF_PIN") return NextResponse.json({ error: "自分自身はピン留めできません" }, { status: 400 });
      if (e?.message === "PIN_LIMIT") return NextResponse.json({ error: `ピン留めは${MAX_PINNED_DMS}件までです` }, { status: 400 });
      if (e?.code === "P2034" && attempt < 2) continue;
      throw e;
    }
  }

  return NextResponse.json({ pinned });
}
