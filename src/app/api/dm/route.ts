import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { hiddenDmPartnerIdSets, incomingDmHiddenBefore, pendingRequestSenderIds } from "@/lib/dmRequests";
import { decryptMessage, notExpiredWhere } from "@/lib/dmPrivacy";
import { isRateLimited } from "@/lib/rateLimit";

// 通話ログをDM一覧の「最新メッセージ」欄に表示するためのプレビュー文言
// (不在着信をDM欄で見逃さないようにするための表示。詳細なアイコンはDM画面側で描画する)
function callPreviewText(c: { status: string; fromId: string; video: boolean }, uid: string) {
  const isOutgoing = c.fromId === uid;
  const kind = c.video ? "ビデオ通話" : "音声通話";
  if (c.status === "ringing") return `📞 ${kind} (呼び出し中…)`;
  if (c.status === "missed") return isOutgoing ? `📞 ${kind}(相手に出られませんでした)` : `📞 不在着信(${kind})`;
  if (c.status === "declined") return isOutgoing ? `📞 ${kind}(拒否されました)` : `📞 ${kind}を拒否しました`;
  if (c.status === "cancelled") return `📞 ${kind}(キャンセル)`;
  if (c.status === "failed") return `📞 ${kind}に失敗しました`;
  return `📞 ${kind}`;
}

// DM会話リスト取得
// 2026-12-14 連続スイープ 1341 #16: ?limit= (既定200・最大200) と
// ?offset= でページングできる。従来は相手数無制限で巨大JSON＋
// 補完クエリ無制限並列だった。ピン留め相手は上限外でも含める。
export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const uid = session.user.id;

  // 2026-12-11 連続スイープ 1741 #2: 1回あたり約15クエリ (最大2000行)
  // の重い一覧 GET にレート制限を付ける (通常利用は 1〜2回/分)。
  if (isRateLimited(`dm-list:${uid}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const { searchParams } = new URL(req.url);
  const limitParam = Number.parseInt(searchParams.get("limit") || "", 10);
  const offsetParam = Number.parseInt(searchParams.get("offset") || "", 10);
  const listLimit = Number.isFinite(limitParam) ? Math.min(200, Math.max(1, limitParam)) : 200;
  // 2026-12-15 連続スイープ 0941 A #4-4: offset にも上限を付ける
  // (reactions/engagements の 10000 と同型)。従来は offset=999999999
  // 級の skip がそのまま DB に渡っていた。
  const listOffset = Number.isFinite(offsetParam) ? Math.min(10_000, Math.max(0, offsetParam)) : 0;
  // 2026-12-16 連続スイープ 2141 #21: ?q= で相手の表示名・ユーザー名
  // によるサーバー検索。従来は一覧検索が読み込み済みページ分
  // (200件＋追加分) しか対象にせず、201人目以降の相手を探せなかった。
  // 全ページ自動取得は重いため、ランキング確定後に名前一致で絞る
  // (本文プレビュー検索は従来どおり読み込み済み分のクライアント側)。
  const searchQuery = (searchParams.get("q") || "").trim().slice(0, 100);

  // P0-7 (F2): 従来は DM 全履歴を無制限に取得して JS で相手ごとに重複除去していた。
  // 会話相手を groupBy で列挙し、相手ごとに最新 1 件だけを取る（履歴の件数に比例しない）。
  // 未読件数も groupBy 集計で取る。レスポンスの形は従来通り
  // [{ partner, lastMessage, unreadCount, isPinned }]。
  const [sentPartners, receivedPartners, unreadGroups, callFrom, callTo, me, mutedSettings, mutes, blocks, follows] = await Promise.all([
    // 2026-12-15 連続スイープ 0541 DM #3: 相手列挙・ランキングにも
    // 期限切れ除外を入れる。従来は期限切れだけの会話が第1ページを
    // 埋め、表示行が200件未満になって古い会話へ辿れなかった。
    prisma.directMessage.groupBy({
      by: ["receiverId"],
      where: { senderId: uid, AND: [notExpiredWhere()] },
      _max: { createdAt: true },
    }),
    prisma.directMessage.groupBy({
      by: ["senderId"],
      where: { receiverId: uid, AND: [notExpiredWhere()] },
      _max: { createdAt: true },
    }),
    prisma.directMessage.groupBy({
      by: ["senderId"],
      where: { receiverId: uid, read: false, AND: [notExpiredWhere()] },
      _count: { _all: true },
    }),
    // 2026-11-23 2141 #7: 通話のみの相手も、相手ごとに最新 1 件だけ取る。
    // 従来の take: 100 は直近 100 件の通話ログしか見ず、通話回数が多いと
    // 古い通話だけの相手が一覧から消えた。メッセージ側と同じ groupBy 方式。
    prisma.dMCallLog.groupBy({
      by: ["fromId"],
      where: { toId: uid },
      _max: { startedAt: true },
    }),
    prisma.dMCallLog.groupBy({
      by: ["toId"],
      where: { fromId: uid },
      _max: { startedAt: true },
    }),
    prisma.user.findUnique({ where: { id: uid }, select: { pinnedDmIds: true } }),
    prisma.dMNotifySetting.findMany({ where: { userId: uid, level: "none" }, select: { partnerId: true } }),
    // 2026-11-29 連続スイープ 1541 #37: 自分がミュートした相手の未読・
    // 不在着信も集計から除外する (下の mutedPartnerIds へ統合)。
    prisma.mute.findMany({ where: { muterId: uid }, select: { mutedId: true } }),
    // 2026-11-22 1341 #7: 通話ログループでもブロック相手を除外するための一覧。
    prisma.block.findMany({
      where: { OR: [{ blockerId: uid }, { blockedId: uid }] },
      select: { blockerId: true, blockedId: true },
    }),
    // 2026-12-11 連続スイープ 1341 #2: フォロー中の送信者は履歴 GET
    // (dm/[userId]/route.ts) と同じく申請中・却下済みの除外から外す。
    prisma.follow.findMany({ where: { followerId: uid }, select: { followingId: true } }),
  ]);
  // 2026-11-23 2141 #7: groupBy で得た相手ごとの最新通話時刻から、その
  // 通話行だけを取る (同ミリ秒の並走が 2 行返る場合があるが、下のループが
  // __callSeen で相手ごとに最新 1 件へ絞るため問題ない)。
  const latestCallAtByPartner = new Map<string, Date>();
  for (const g of callFrom) {
    const d = g._max.startedAt;
    if (d) latestCallAtByPartner.set(g.fromId, d);
  }
  for (const g of callTo) {
    const d = g._max.startedAt;
    if (!d) continue;
    const prev = latestCallAtByPartner.get(g.toId);
    if (!prev || d > prev) latestCallAtByPartner.set(g.toId, d);
  }
  // 2026-12-14 連続スイープ 2141 #17: 通話相手の取得は下の統一窓
  // (メッセージ相手＋通話相手を同じランキングで offset/limit) が
  // 決まってから行う。従来は通話相手だけ先頭 limit+offset 件を
  // 取り直していたため、offset ページでも通話相手が重複し、
  // メッセージ相手が押し出された。
  const pinnedDmIds = me?.pinnedDmIds || [];
  // 通知を切った相手の未読は 0 として返す（バッジ・太字表示を出さない）。
  // 2026-11-29 連続スイープ 1541 #37: ミュートした相手も同じ扱いにする。
  const mutedPartnerIds = new Set(mutedSettings.map((r: any) => r.partnerId));
  for (const m of (mutes as any[])) mutedPartnerIds.add(m.mutedId);
  // ブロック関係にある相手の ID 一覧（どちら向きでも相手側の ID を取る）。
  const blockedPartnerIds = new Set(blocks.map((b: any) => (b.blockerId === uid ? b.blockedId : b.blockerId)));
  const unreadByPartner = new Map(unreadGroups.map((g) => [g.senderId, g._count._all]));
  // 2026-11-27 1341 #3 (Team A): ブロックした相手の未読は DM 一覧に出さない
  // (通話ループと同じ blockedPartnerIds 除外。未読集計クエリは blocks と
  // 同じ Promise.all で走るため、ここで map から除く)。
  for (const blockedId of blockedPartnerIds) unreadByPartner.delete(blockedId);
  // 2026-11-29 連続スイープ 1541 #37: ミュートした相手の未読も同じく
  // 集計から除く (最終段の mutedPartnerIds による 0 化と二重の安全策)。
  for (const mutedId of mutedPartnerIds) unreadByPartner.delete(mutedId);

  const partnerIds = Array.from(
    new Set([...sentPartners.map((g) => g.receiverId), ...receivedPartners.map((g) => g.senderId)])
  );
  // 申請状態・非表示境界は互いに独立した取得なので並列化する。
  // declined/cancelled は同じ DMRequest 行を別関数で2回読んでいたため、
  // 1回の読取結果から両方の集合を組み立てる。
  const [pendingSenders, hiddenPartnerIds, hiddenBeforeByPartner] = await Promise.all([
    pendingRequestSenderIds(uid),
    hiddenDmPartnerIdSets(uid),
    incomingDmHiddenBefore(uid),
  ]);
  const declinedHiddenSet = new Set(hiddenPartnerIds.declinedHidden);
  const cancelledHiddenSet = new Set(hiddenPartnerIds.cancelledHidden);
  const followedPartnerIds = new Set((follows as any[]).map((f: any) => f.followingId));
  const allVisiblePartnerIds = partnerIds.filter(
    (id) => !blockedPartnerIds.has(id) && !cancelledHiddenSet.has(id) && (followedPartnerIds.has(id) || (!pendingSenders.includes(id) && !declinedHiddenSet.has(id)))
  );
  // #16: 最新活動順に limit 件だけを対象にする (補完クエリ・
  // レスポンスサイズを相手総数から切り離す)。ピン留めは常に対象。
  const lastActivityByPartner = new Map<string, number>();
  for (const g of sentPartners) {
    if (g._max.createdAt) lastActivityByPartner.set(g.receiverId, g._max.createdAt.getTime());
  }
  // 0541 DM #3: 境界 (hiddenBeforeAt) 以前の相手分・通話は活動として
  // 数えない。境界以前しか無い相手は表示行が作られないため、
  // ランキングに残るとページを埋めて古い会話へ辿れなくなる。
  for (const g of receivedPartners) {
    if (!g._max.createdAt) continue;
    const hiddenBefore = hiddenBeforeByPartner.get(g.senderId);
    if (hiddenBefore && g._max.createdAt <= hiddenBefore) continue;
    const prev = lastActivityByPartner.get(g.senderId) || 0;
    if (g._max.createdAt.getTime() > prev) lastActivityByPartner.set(g.senderId, g._max.createdAt.getTime());
  }
  for (const [partnerId, at] of latestCallAtByPartner) {
    const hiddenBefore = hiddenBeforeByPartner.get(partnerId);
    if (hiddenBefore && at <= hiddenBefore) continue;
    const prev = lastActivityByPartner.get(partnerId) || 0;
    if (at.getTime() > prev) lastActivityByPartner.set(partnerId, at.getTime());
  }
  // #17: メッセージ相手と通話のみの相手を同じ最終活動ランキングに
  // 載せ、同じ offset 窓を切る。ピン留めは窓の外でも常に含める
  // (クライアントは partner.id で重複除去し、offset はピン留めを
  // 除く読み込み済み件数で進めるため、窓は非ピン列で切る)。
  const pendingSenderSetForCalls = new Set(pendingSenders);
  const callPartnerIds = Array.from(latestCallAtByPartner.keys()).filter(
    (id) => !blockedPartnerIds.has(id) && !cancelledHiddenSet.has(id)
      && (followedPartnerIds.has(id) || (!pendingSenderSetForCalls.has(id) && !declinedHiddenSet.has(id)))
  );
  let rankedPartnerIds = Array.from(new Set([...allVisiblePartnerIds, ...callPartnerIds]))
    // 0541 DM #3: 期限切れ・境界以前しか無い相手 (表示行なし) は除く。
    .filter((id) => lastActivityByPartner.has(id))
    .sort(
    (a, b) => (lastActivityByPartner.get(b) || 0) - (lastActivityByPartner.get(a) || 0)
  );
  if (searchQuery && rankedPartnerIds.length > 0) {
    const matched = await prisma.user.findMany({
      where: {
        id: { in: rankedPartnerIds },
        OR: [
          { displayName: { contains: searchQuery, mode: "insensitive" } },
          { username: { contains: searchQuery, mode: "insensitive" } },
        ],
      },
      select: { id: true },
    });
    const matchedIds = new Set(matched.map((u) => u.id));
    rankedPartnerIds = rankedPartnerIds.filter((id) => matchedIds.has(id));
  }
  const pinnedSet = new Set(pinnedDmIds);
  const rankedUnpinned = rankedPartnerIds.filter((id) => !pinnedSet.has(id));
  const windowPartnerIds = [
    ...rankedUnpinned.slice(listOffset, listOffset + listLimit),
    ...rankedPartnerIds.filter((id) => pinnedSet.has(id)),
  ];
  const allVisibleSet = new Set(allVisiblePartnerIds);
  const visiblePartnerIds = windowPartnerIds.filter((id) => allVisibleSet.has(id));
  const callPairs = windowPartnerIds
    .filter((id) => latestCallAtByPartner.has(id))
    .map((id) => [id, latestCallAtByPartner.get(id)!] as const);
  const calls = callPairs.length > 0
    ? await prisma.dMCallLog.findMany({
        where: {
          OR: callPairs.map(([partnerId, startedAt]) => ({
            startedAt,
            OR: [
              { fromId: partnerId, toId: uid },
              { fromId: uid, toId: partnerId },
            ],
          })),
        },
        orderBy: { startedAt: "desc" },
        select: { id: true, fromId: true, toId: true, video: true, status: true, startedAt: true, endedAt: true },
      })
    : [];
  // 境界以前の未読は数から引く (相手が境界を持つ場合だけ追加集計)。
  // #16: 同時実行は10件まで。
  const hiddenUnreadTargets = Array.from(hiddenBeforeByPartner.entries()).filter(([partnerId]) => unreadByPartner.has(partnerId));
  for (let ci = 0; ci < hiddenUnreadTargets.length; ci += 10) {
    await Promise.all(hiddenUnreadTargets.slice(ci, ci + 10).map(async ([partnerId, before]) => {
      const hiddenUnread = await prisma.directMessage.count({
        where: { senderId: partnerId, receiverId: uid, read: false, createdAt: { lte: before }, AND: [notExpiredWhere()] },
      });
      const rest = (unreadByPartner.get(partnerId) || 0) - hiddenUnread;
      if (rest > 0) unreadByPartner.set(partnerId, rest);
      else unreadByPartner.delete(partnerId);
    }));
  }
  // P0-1 (2026-11-19 軽量化): 従来は相手ごとに findFirst を 1 回ずつ発行する
  // N+1 だった。1 回の findMany（新しい順・相手数×20件の窓）で全相手分を
  // 取得し、JS で相手ごとに最新 1 件へ振り分ける。DM一覧は 30 秒ポーリング
  // ＋ソケット再取得のたびに走るため、相手 20 人なら 20 クエリ→1 クエリになる。
  // 窓に収まらなかった相手（1相手に大量の履歴があり、他相手の最新が窓外に
  // 出た場合）だけ従来の findFirst で補完し、表示漏れが出ないようにする。
  const visiblePartnerSet = new Set(visiblePartnerIds);
  const latestByPartner = new Map<string, any>();
  const userSelect = {
    sender: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
    receiver: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
  };
  const windowRows = await prisma.directMessage.findMany({
    where: {
      OR: [{ senderId: uid }, { receiverId: uid }],
      // 消えるメッセージ: 期限切れのものは最新メッセージとして表示しない
      AND: [notExpiredWhere()],
    },
    orderBy: { createdAt: "desc" },
    take: Math.min(Math.max(visiblePartnerIds.length * 20, 200), 2000),
    include: userSelect,
  });
  for (const m of windowRows) {
    const partnerId = m.senderId === uid ? m.receiverId : m.senderId;
    // 2026-12-13 1341 #3: 境界以前の相手の分をプレビューにしない。
    const hiddenBefore = m.senderId === partnerId ? hiddenBeforeByPartner.get(partnerId) : undefined;
    if (hiddenBefore && m.createdAt <= hiddenBefore) continue;
    if (visiblePartnerSet.has(partnerId) && !latestByPartner.has(partnerId)) latestByPartner.set(partnerId, m);
  }
  const missingPartnerIds = visiblePartnerIds.filter((id) => !latestByPartner.has(id));
  if (missingPartnerIds.length > 0) {
    // 2026-12-13 連続スイープ 2141 #25: 補完取得の条件自体に境界を
    // 入れる。従来は最新1件を取ってから境界以前の相手分を continue
    // していたため、表示可能な自分の送信分があるのに会話自体が
    // 一覧から消えた。
    // #16: 補完クエリの同時実行は10件まで (従来は窓外全員分を
    // 一斉に発行していた)。
    const extra: any[] = [];
    for (let ci = 0; ci < missingPartnerIds.length; ci += 10) {
      const chunkExtra = await Promise.all(
        missingPartnerIds.slice(ci, ci + 10).map((partnerId) => {
        const hiddenBefore = hiddenBeforeByPartner.get(partnerId);
        return prisma.directMessage.findFirst({
          where: {
            OR: [
              { senderId: uid, receiverId: partnerId },
              {
                senderId: partnerId,
                receiverId: uid,
                ...(hiddenBefore ? { createdAt: { gt: hiddenBefore } } : {}),
              },
            ],
            AND: [notExpiredWhere()],
          },
          orderBy: { createdAt: "desc" },
          include: userSelect,
        });
        })
      );
      extra.push(...chunkExtra);
    }
    for (const m of extra) {
      if (!m) continue;
      const partnerId = m.senderId === uid ? m.receiverId : m.senderId;
      // 2026-12-13 1341 #3: 補完取得でも境界以前の相手の分は出さない。
      const hiddenBefore = m.senderId === partnerId ? hiddenBeforeByPartner.get(partnerId) : undefined;
      if (hiddenBefore && m.createdAt <= hiddenBefore) continue;
      latestByPartner.set(partnerId, m);
    }
  }
  const latestMessages = visiblePartnerIds
    .map((id) => latestByPartner.get(id))
    .filter((m): m is NonNullable<typeof m> => !!m);

  // 未確認の不在着信も未読件数に含める(/api/unread の集計と揃える)
  const missedUnseen = await prisma.dMCallLog.groupBy({
    by: ["fromId"],
    where: { toId: uid, status: "missed", calleeSeenAt: null, endedAt: { not: null } },
    _count: { _all: true },
  });
  const missedByPartner = new Map(missedUnseen.map((g) => [g.fromId, g._count._all]));
  // 2026-11-27 1341 #3 (Team A): ブロックした相手の不在着信も未読に加算しない。
  for (const blockedId of blockedPartnerIds) missedByPartner.delete(blockedId);
  // 2026-11-29 連続スイープ 1541 #37: ミュートした相手の不在着信も
  // 未読に加算しない (最終段の mutedPartnerIds による 0 化と二重の安全策)。
  for (const mutedId of mutedPartnerIds) missedByPartner.delete(mutedId);
  // 2026-12-14 連続スイープ 1341 #21: 承認待ち・却下・取消相手の
  // 不在着信は未読に加算しない。hiddenBeforeAt 以前の不在着信も
  // 数から引く (通話ログ GET の境界と同じ)。
  for (const partnerId of Array.from(missedByPartner.keys())) {
    if (
      cancelledHiddenSet.has(partnerId) ||
      (!followedPartnerIds.has(partnerId) && (pendingSenders.includes(partnerId) || declinedHiddenSet.has(partnerId)))
    ) {
      missedByPartner.delete(partnerId);
    }
  }
  const missedHiddenTargets = Array.from(hiddenBeforeByPartner.entries()).filter(([partnerId]) => missedByPartner.has(partnerId));
  for (let ci = 0; ci < missedHiddenTargets.length; ci += 10) {
    await Promise.all(missedHiddenTargets.slice(ci, ci + 10).map(async ([partnerId, before]) => {
      const hiddenMissed = await prisma.dMCallLog.count({
        where: { fromId: partnerId, toId: uid, status: "missed", calleeSeenAt: null, endedAt: { not: null }, startedAt: { lte: before } },
      });
      const rest = (missedByPartner.get(partnerId) || 0) - hiddenMissed;
      if (rest > 0) missedByPartner.set(partnerId, rest);
      else missedByPartner.delete(partnerId);
    }));
  }

  // 2026-12-13 連続スイープ 2141 #20: スクショ防止 ON (自分・相手
  // どちらか) の会話と消えるメッセージ (expiresAt 付き) は、一覧
  // プレビューに本文・添付を出さない (バナー/Push の hidePreview と
  // 同じ線引き。従来は全文返却で一覧表示・検索対象になっていた)。
  const screenshotRows = visiblePartnerIds.length > 0
    ? await prisma.dMNotifySetting.findMany({
        where: {
          screenshotProtection: true,
          OR: [
            { userId: uid, partnerId: { in: visiblePartnerIds } },
            { userId: { in: visiblePartnerIds }, partnerId: uid },
          ],
        },
        select: { userId: true, partnerId: true },
      })
    : [];
  const screenshotPartnerIds = new Set(
    screenshotRows.map((r) => (r.userId === uid ? r.partnerId : r.userId))
  );
  const map = new Map<string, any>();
  for (const m of latestMessages) {
    if (!m) continue;
    const partner = m.senderId === uid ? m.receiver : m.sender;
    // 2026-11-27 1341 #3 (Team A): ブロックした相手の最新メッセージ本文
    // (復号済み)・未読数は一覧に出さない。通話ループと同じ除外で、
    // ブロック相手の行自体を作らない (会話画面は履歴 GET が 403 のため)。
    if (blockedPartnerIds.has(partner.id)) continue;
    const decrypted = decryptMessage(m);
    const hidePreview = !!m.expiresAt || screenshotPartnerIds.has(partner.id);
    map.set(partner.id, {
      partner,
      lastMessage: hidePreview
        ? { ...decrypted, content: "メッセージ", images: [], imageUrl: null, replyTo: null, hidePreview: true }
        : decrypted,
      unreadCount: unreadByPartner.get(partner.id) || 0,
      isPinned: pinnedDmIds.includes(partner.id),
    });
  }

  // 通話ログは新しい順に並んでいるので、各相手について最初に出てきたものだけが
  // 「その相手との最新の通話」になる。それがテキストメッセージより新しければ上書きする。
  // 通話ログだけで一覧に現れる相手のプロフィールを一括取得する。
  // 以前は for ループ内で相手ごとに findUnique を await しており、
  // 通話相手が複数いるほどDB往復が直列に増えていた。
  const pendingSenderSet = new Set(pendingSenders);
  const callOnlyPartnerIds = Array.from(new Set(calls
    .map((c) => c.fromId === uid ? c.toId : c.fromId)
    .filter((partnerId) => {
      if (map.has(partnerId)) return false;
      if (cancelledHiddenSet.has(partnerId) || blockedPartnerIds.has(partnerId)) return false;
      if (!followedPartnerIds.has(partnerId) && (pendingSenderSet.has(partnerId) || declinedHiddenSet.has(partnerId))) return false;
      return true;
    })));
  const callOnlyUsers = callOnlyPartnerIds.length > 0
    ? await prisma.user.findMany({
        where: { id: { in: callOnlyPartnerIds } },
        select: { id: true, username: true, displayName: true, avatarUrl: true },
      })
    : [];
  const partnerCache = new Map<string, any>(callOnlyUsers.map((user) => [user.id, user]));
  for (const c of calls) {
    const partnerId = c.fromId === uid ? c.toId : c.fromId;
    // フォロー外フレンドからの不在着信だけで、未承認・ブロック中の相手が
    // DM一覧に出てしまうのを防ぐ（却下後に通話しても再表示されない）。
    // 2026-12-06 日次スイープ #2: 却下済みの相手の通話も同じく弾く。
    if (cancelledHiddenSet.has(partnerId) || (!followedPartnerIds.has(partnerId) && (pendingSenderSet.has(partnerId) || declinedHiddenSet.has(partnerId))) || blockedPartnerIds.has(partnerId)) continue;
    // 2026-12-16 連続スイープ 2141 #19: 境界 (hiddenBeforeAt) 以前に
    // 相手が発信した通話はプレビューに出さない。従来はメッセージ・
    // 未読・不在着信数には境界があったのに通話プレビューだけ素通り
    // し、却下前の不在着信が一覧に漏れた (自分の発信分は対象外)。
    if (c.fromId === partnerId) {
      const hiddenBefore = hiddenBeforeByPartner.get(partnerId);
      if (hiddenBefore && c.startedAt <= hiddenBefore) continue;
    }
    const activityAt = c.endedAt || c.startedAt;
    const existing = map.get(partnerId);
    if (existing && new Date(existing.lastMessage.createdAt) >= new Date(activityAt)) continue;
    if (existing?.__callSeen) continue; // この相手について、より新しい通話ログを既に採用済み

    const partner = existing?.partner || partnerCache.get(partnerId);
    if (!partner) continue; // 相手ユーザーが削除済みなど

    map.set(partnerId, {
      partner,
      lastMessage: {
        id: `call-${c.id}`,
        content: callPreviewText(c, uid),
        images: [],
        createdAt: activityAt,
        isCall: true,
        callStatus: c.status,
      },
      unreadCount: existing?.unreadCount || 0,
      isPinned: pinnedDmIds.includes(partnerId),
      __callSeen: true,
    });
  }
  const result = Array.from(map.values())
    .map(({ __callSeen, ...rest }) => ({
      ...rest,
      unreadCount: mutedPartnerIds.has(rest.partner.id)
        ? 0
        : (rest.unreadCount || 0) + (missedByPartner.get(rest.partner.id) || 0),
    }))
    // 従来は最新メッセージ順に並んでいたため、その並びを保つ
    .sort((a, b) => new Date(b.lastMessage.createdAt).getTime() - new Date(a.lastMessage.createdAt).getTime());
  // #16: 通話のみの相手が加わっても上限を超えない (ピン留めは残す)。
  const pinnedResult = result.filter((r) => r.isPinned);
  const unpinnedResult = result.filter((r) => !r.isPinned).slice(0, listLimit);
  const cappedResult = [...pinnedResult, ...unpinnedResult].sort(
    (a, b) => new Date(b.lastMessage.createdAt).getTime() - new Date(a.lastMessage.createdAt).getTime()
  );
  // 0541 DM #3: 続きの有無をヘッダで返す (配列形は互換維持)。
  // クライアントは「200件未満＝続きなし」判定だけに頼らない。
  const hasMore = rankedUnpinned.length > listOffset + listLimit;
  return NextResponse.json(cappedResult, {
    headers: { "X-Dm-Has-More": hasMore ? "1" : "0" },
  });
}
