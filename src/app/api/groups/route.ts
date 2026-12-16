import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { decryptMessage, notExpiredWhere } from "@/lib/dmPrivacy";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { groupNameSchema } from "@/lib/validation";
import { checkRateLimited, isRateLimited, recordRateLimitHit } from "@/lib/rateLimit";
import { countGroupUnread } from "@/lib/unreadCounts";
import { pushGroupMemberAdded, pushNotification } from "@/lib/realtimeNotify";
import { filterNotifiable, getNotifyExcludedRecipientIds } from "@/lib/notifyPrefs";
import { computeGroupMemberHash } from "@/lib/groupMemberHash";
import { getBidirectionalBlockedIds } from "@/lib/blockPairLock";
import { hasActiveTimeout } from "@/lib/timeout";

const userSelect = { id: true, username: true, displayName: true, avatarUrl: true } as const;

// 2026-12-11 連続スイープ 1341 #10: メンバー一覧はオーナー→管理人→参加順。
// creatorId は親 (GroupConversation) の列のため Prisma の orderBy だけでは
// 表現できず、取得後にサーバー側で並べ替える (API の返却順を正とし、
// クライアント側でのソートはしない)。
function sortGroupMembers<T extends { userId: string; isAdmin: boolean; joinedAt: Date | string }>(
  members: T[],
  creatorId: string
): T[] {
  return [...members].sort((a, b) => {
    const aOwner = a.userId === creatorId ? 0 : 1;
    const bOwner = b.userId === creatorId ? 0 : 1;
    if (aOwner !== bOwner) return aOwner - bOwner;
    if (a.isAdmin !== b.isAdmin) return a.isAdmin ? -1 : 1;
    return new Date(a.joinedAt).getTime() - new Date(b.joinedAt).getTime();
  });
}


// 自分が参加しているグループDMの一覧
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  // 2026-12-11 連続スイープ 2141 グループ #5: DM一覧 (dm-list 30回/分) と同型。
  // 1回あたりメンバー＋最新メッセージ include＋未読集計の生 SQL を伴う重い一覧 GET
  // (通常利用は /dm の 60秒ポーリングで 1回/分程度)。
  if (isRateLimited(`group-list:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }

  // 2026-12-09 日次 #1: 一覧の最新メッセージ取得にも履歴GETと同じ
  // ブロック送信者の除外を付ける。無いとブロックした相手のメッセージ本文が
  // 一覧プレビューで読めてしまった (履歴・未読集計は除外済み)。
  // memberships の include 内で使うため、ブロック一覧を先に取る。
  // 2026-12-14 連続スイープ 2141 #3: 除外は双方向。従来は自分が
  // ブロックした送信者だけ除外し、被ブロック側はブロックした側の
  // 本文を一覧プレビューで読めた (ライブ配信・検索と統一)。
  const blockedIds = await getBidirectionalBlockedIds(prisma, session.user.id);
  const notBlockedSender = blockedIds.length > 0 ? { senderId: { notIn: blockedIds } } : {};

  const [memberships, me] = await Promise.all([
    prisma.groupMember.findMany({
      where: { userId: session.user.id },
      include: {
        conversation: {
          include: {
            // 2026-12-06 1341 #3: メンバー行は user・isAdmin・joinedAt だけ返す。
            // 従来は include で GroupMember の全スカラー (notifyLevel・
            // disappearSeconds・screenshotProtection・lastReadAt) が全員分
            // 返っていた。画面は自分の設定を別エンドポイントから取るため不要。
            members: { select: { userId: true, isAdmin: true, joinedAt: true, user: { select: userSelect } } },
            // 消えるメッセージ: 期限切れのものは最新メッセージとして表示しない
            messages: { where: { ...notExpiredWhere(), ...notBlockedSender }, orderBy: { createdAt: "desc" }, take: 1, include: { sender: { select: userSelect } } },
          },
        },
      },
    }),
    prisma.user.findUnique({ where: { id: session.user.id }, select: { pinnedGroupIds: true } }),
  ]);
  const pinnedGroupIds = me?.pinnedGroupIds || [];

  // グループごとの未読数(自分の発言は除く)。DM一覧の赤バッジ用。
  // 期限切れのメッセージは未読に数えない。
  // P0-2 (2026-11-19 軽量化): 従来はグループごとに count を 1 回ずつ発行する
  // N+1 だった。/api/unread と同じ countGroupUnread（しきい値一覧を unnest
  // して JOIN する生 SQL 1 回）に集計化し、グループ数に依存しなくする。
  const unreadByGroup = await countGroupUnread(
    session.user.id,
    memberships.map((m) => ({ conversationId: m.conversationId, since: m.lastReadAt }))
  );
  const notifyByGroup = new Map(memberships.map((m) => [m.conversationId, m.notifyLevel]));
  // 2026-12-14 連続スイープ 2141 #5: スクショ防止は「誰か1人でもON」で
  // 全員に効かせる (DM一覧のどちらかONと同じ線引き)。メンバー個人の
  // 設定値は返さず、グループ単位の有効/無効だけを返す。ON の
  // グループと消えるメッセージは一覧プレビューに本文・添付を出さない。
  const screenshotRows = memberships.length > 0
    ? await prisma.groupMember.findMany({
        where: {
          conversationId: { in: memberships.map((m) => m.conversationId) },
          screenshotProtection: true,
        },
        select: { conversationId: true },
      })
    : [];
  const screenshotGroupIds = new Set(screenshotRows.map((r) => r.conversationId));

  const groups = memberships
    .map((m) => ({
      ...m.conversation,
      members: sortGroupMembers(m.conversation.members, m.conversation.creatorId),
      screenshotProtection: screenshotGroupIds.has(m.conversation.id),
      // 最新メッセージの本文は復号して返す (暗号文をクライアントに返さない)。
      // #5: スクショ防止ON (誰か1人でも) / 消えるメッセージは
      // DM一覧と同じく定型文に差し替え、添付も出さない。
      messages: m.conversation.messages.map((msg: any) => {
        const decrypted = decryptMessage(msg);
        const hidePreview = !!msg.expiresAt || screenshotGroupIds.has(m.conversation.id);
        return hidePreview
          ? { ...decrypted, content: "メッセージ", images: [], imageUrl: null, replyTo: null, hidePreview: true }
          : decrypted;
      }),
      isPinned: pinnedGroupIds.includes(m.conversation.id),
      unreadCount: unreadByGroup.get(m.conversation.id) || 0,
      notifyLevel: notifyByGroup.get(m.conversation.id) || "all",
    }))
    .sort((a, b) => {
      const at = a.messages[0]?.createdAt ?? a.createdAt;
      const bt = b.messages[0]?.createdAt ?? b.createdAt;
      return new Date(bt).getTime() - new Date(at).getTime();
    });

  return NextResponse.json(groups);
}

// グループDMを作成(自分 + 指定したユーザーたちで開始)
export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-11-22 05:41 #8 (作成側): グループ作成はユーザー単位で 5回/時間に制限する。
  // 制限なしだと認証済みユーザーがグループを量産できる (兄弟エンドポイントは
  // 制限あり: メッセージ 10/10秒、リアクション 40/30秒)。
  // 招待側 (members/route.ts) は 07:41班が担当するためここでは触らない。
  // 2026-12-15 連続スイープ 0541 #11: チェックのみにし、記録は作成成功時
  // だけにする (検証失敗・既存返却・ブロック等で枠を消費しない)。
  if (checkRateLimited(`group-create:${session.user.id}`, 5, 60 * 60 * 1000)) {
    return NextResponse.json({ error: "グループの作成が多すぎます。しばらく待ってください" }, { status: 429 });
  }
  // 2026-12-16 連続スイープ 2141 #13: タイムアウト中は新規作成も不可
  // (招待・設定変更等と同じくサイト全体の書き込み停止)。
  if (await hasActiveTimeout(session.user.id)) {
    return NextResponse.json({ error: "タイムアウト中はグループを作成できません" }, { status: 403 });
  }

  let body;
  try {
    body = (await parseJsonBody(req)) as Record<string, any> | null;
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (!body || typeof body !== "object") return NextResponse.json({ error: "JSONが不正です" }, { status: 400 });
  const nameRaw = typeof body.name === "string" ? body.name.slice(0, 50).trim() : "";
  if (nameRaw && !groupNameSchema.safeParse(nameRaw).success) {
    return NextResponse.json({ error: "グループ名に制御文字は使用できません" }, { status: 400 });
  }
  const name = nameRaw || null;
  const memberIds: string[] = Array.isArray(body.memberIds)
    ? Array.from(new Set(body.memberIds as string[])).filter((id): id is string => typeof id === "string" && id.length > 0)
    : [];
  // 2026-11-24 0541 #9: 自分の ID を除外してから人数を判定する。
  // 除外しないと [自分, A] (実質1:1) が length 2 で通り、グループDMとして
  // 作れてしまった。UI は自分を除外して送るため、API 直叩きでのみ到達する。
  const otherMemberIds = memberIds.filter((id) => id !== session.user.id);
  if (otherMemberIds.length < 2) {
    return NextResponse.json({ error: "グループDMには自分以外に2人以上必要です" }, { status: 400 });
  }
  // 2026-11-22 05:41 #9: 作成時のメンバー数上限（自分含め100人まで）。
  // 招待側 (members/route.ts) の上限と同じ値。
  if (otherMemberIds.length > 99) {
    return NextResponse.json({ error: "グループは100人までです" }, { status: 400 });
  }

  const allIds = Array.from(new Set([session.user.id, ...otherMemberIds]));
  // 2026-11-22 1341 #12: 作成時も招待と同じ双方向ブロック確認を入れる。
  // 無いと招待経路では 403 になるブロック相手を、作成時に直接メンバーに入れられた。
  // 2026-12-14 連続スイープ 1341 #4: 作成者↔招待者だけでなく
  // 全ペアを確認する。従来は第三者がブロック関係の2人を同じ
  // グループへ強制同席させ、ブロックを無効化できた。
  const blocks = await prisma.block.findMany({
    where: { blockerId: { in: allIds }, blockedId: { in: allIds } },
    select: { id: true },
  });
  if (blocks.length > 0) {
    return NextResponse.json({ error: "ブロック関係のためグループを作成できません" }, { status: 403 });
  }
  // 2026-11-22 1341 #13: 存在しない memberId は nested create が FK 違反
  // (P2003) で 500 になるため、事前に存在確認して 404 を返す（招待側と同じ方式）。
  const existingUsers = await prisma.user.findMany({ where: { id: { in: otherMemberIds } }, select: { id: true, isBot: true } });
  if (existingUsers.length !== otherMemberIds.length) {
    return NextResponse.json({ error: "存在しないユーザーが含まれています" }, { status: 404 });
  }
  // 2026-12-16 日次 #6: Bot はグループメンバーにできない (譲渡先になると
  // 誰も管理できない凍結グループになる。サーバー譲渡の Bot 拒否と揃える)。
  if (existingUsers.some((u) => u.isBot)) {
    return NextResponse.json({ error: "Botはグループに追加できません" }, { status: 400 });
  }
  // 2026-11-23 2141 #9: メンバー集合が完全一致するグループが既にあれば、
  // 新規作成せず既存のものを返す。無いと同じ人たちで区別の付かない同一
  // グループが 2 つ並ぶ (Discord は既存のグループ DM を再利用する)。
  // 名前は一致条件に入れない (名前違いの再作成も既存グループを開く)。
  async function findExistingGroup() {
    const myMemberships = await prisma.groupMember.findMany({
      where: { userId: session.user.id },
      select: { conversationId: true },
    });
    if (myMemberships.length === 0) return null;
    const memberRows = await prisma.groupMember.findMany({
      where: { conversationId: { in: myMemberships.map((m) => m.conversationId) } },
      select: { conversationId: true, userId: true },
    });
    const membersByConv = new Map<string, Set<string>>();
    for (const row of memberRows) {
      const set = membersByConv.get(row.conversationId) ?? new Set<string>();
      set.add(row.userId);
      membersByConv.set(row.conversationId, set);
    }
    const targetSet = new Set(allIds);
    const existingId = Array.from(membersByConv.entries()).find(
      ([, set]) => set.size === targetSet.size && Array.from(targetSet).every((id) => set.has(id))
    )?.[0];
    if (!existingId) return null;
    return prisma.groupConversation.findUnique({
      where: { id: existingId },
      // 2026-12-06 1341 #3: 一覧 GET と同じく個人設定系フィールドを返さない。
      include: { members: { select: { userId: true, isAdmin: true, joinedAt: true, user: { select: userSelect } } } },
    });
  }
  const existingGroup = await findExistingGroup();
  if (existingGroup) return NextResponse.json({ ...existingGroup, members: sortGroupMembers(existingGroup.members, existingGroup.creatorId), existing: true });
  // 2026-11-24 0541 #8: 同時 POST のレース対策。上の検索と create の間が
  // 空いているため、同時リクエストは両方とも「既存なし」を読んで両方作成
  // できた。memberHash (メンバー集合の SHA-256) に一意制約を付け、
  // 2件目の INSERT を P2002 で弾いて既存返却に読み替える (逐次向けの
  // 集合比較はそのまま維持)。トランザクションだけではデフォルトの
  // 分離レベルでこのレースは防げないため、一意制約が最後の砦になる。
  // 2026-12-14 連続スイープ 1341 #23: 被招待者単位の頻度上限と
  // 所属上限。従来は作成で99人を一括強制追加でき、受信者側の
  // 上限が無かった。頻度は全員分を先にチェックし、通った場合だけ
  // 全員分を記録する (一部だけ消費しない)。
  if (otherMemberIds.some((id) => checkRateLimited(`group-invite-target:${id}`, 20, 60 * 60_000))) {
    return NextResponse.json({ error: "招待を受けすぎているユーザーが含まれています。しばらく待ってください" }, { status: 429 });
  }
  const memberHash = computeGroupMemberHash(allIds);
  let group;
  try {
    group = await prisma.$transaction(async (tx) => {
      // 所属上限の確認と作成を直列化する (招待側と同じロックキー。
      // デッドロック回避のため ID 昇順に取る)。
      for (const id of [...allIds].sort()) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"group-member-cap:" + id}))`;
      }
      // #4: ブロック確認と作成の競合対策に Tx 内でも全ペアを見る。
      const blocksNow = await tx.block.findMany({
        where: { blockerId: { in: allIds }, blockedId: { in: allIds } },
        select: { id: true },
      });
      if (blocksNow.length > 0) throw new Error("GROUP_CREATE_BLOCKED");
      const membershipCounts = await tx.groupMember.groupBy({
        by: ["userId"],
        where: { userId: { in: allIds } },
        _count: { _all: true },
      });
      if (membershipCounts.some((c) => c._count._all >= 100)) throw new Error("GROUP_MEMBER_CAP");
      return tx.groupConversation.create({
        data: {
          name,
          creatorId: session.user.id,
          memberHash,
          members: { create: allIds.map((userId) => ({ userId, isAdmin: userId === session.user.id })) },
        },
        // 2026-12-06 1341 #3: 一覧 GET と同じく個人設定系フィールドを返さない。
        include: { members: { select: { userId: true, isAdmin: true, joinedAt: true, user: { select: userSelect } } } },
      });
    }, { maxWait: 10_000, timeout: 30_000 });
    recordRateLimitHit(`group-create:${session.user.id}`);
    for (const id of otherMemberIds) recordRateLimitHit(`group-invite-target:${id}`);
  } catch (e: any) {
    if (e?.message === "GROUP_CREATE_BLOCKED") {
      return NextResponse.json({ error: "ブロック関係のためグループを作成できません" }, { status: 403 });
    }
    if (e?.message === "GROUP_MEMBER_CAP") {
      return NextResponse.json({ error: "参加できるグループ数の上限（100）に達しているユーザーが含まれています" }, { status: 403 });
    }
    if (e?.code === "P2002") {
      const raced = await findExistingGroup();
      if (raced) return NextResponse.json({ ...raced, members: sortGroupMembers(raced.members, raced.creatorId), existing: true });
      return NextResponse.json({ error: "同じメンバーのグループが既に作成されています" }, { status: 409 });
    }
    throw e;
  }
  // 2026-12-13 連続スイープ 0541 #26: 作成時も招待 (members/route.ts) と
  // 同じく、他のメンバーへ通知 (DB行＋プッシュ) とリアルタイムイベントを
  // 送る。従来はどちらも無く、相手は 60 秒ポーリングか再読込まで新しい
  // グループに気づけなかった。ミュート・通知OFFの相手には通知を送らない
  // (招待と同じ除外)。イベントは pushGroupMemberAdded がメンバー全員の
  // user:<id> 部屋へ送るため 1 回で全員に届く (人数分呼ぶと人数×人数の
  // ファンアウトになる)。通知の失敗で作成自体は失敗させない。
  try {
    const excluded = await getNotifyExcludedRecipientIds(session.user.id, otherMemberIds);
    const candidates = otherMemberIds.filter((id) => !excluded.has(id));
    const notifiable = await filterNotifiable(candidates, "group_invite");
    if (notifiable.length > 0) {
      const actor = await prisma.user.findUnique({
        where: { id: session.user.id },
        select: { id: true, username: true, displayName: true, avatarUrl: true, isVerified: true, isAdmin: true },
      });
      await prisma.notification.createMany({
        data: notifiable.map((recipientId) => ({
          type: "group_invite",
          recipientId,
          actorId: session.user.id,
          entityId: group.id,
          contextLabel: group.name || "グループ",
        })),
      });
      await Promise.all(
        notifiable.map((recipientId) =>
          pushNotification({
            recipientId,
            type: "group_invite",
            actorId: session.user.id,
            entityId: group.id,
            contextLabel: group.name || "グループ",
            actor: actor ?? undefined,
          }).catch(() => {})
        )
      );
    }
  } catch (e) {
    console.error("[group create] notify failed", e);
  }
  // 2026-12-13 1341 #24: 先頭の1人だけでなく全員分を送る。作成前に
  // 非メンバー状態で開いていた2人目以降も復旧できるようにする。
  pushGroupMemberAdded(group.id, otherMemberIds);
  return NextResponse.json({ ...group, members: sortGroupMembers(group.members, group.creatorId) });
}
