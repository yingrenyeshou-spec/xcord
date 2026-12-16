import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { pushNotification, pushGroupMessage, pushUnreadChanged } from "@/lib/realtimeNotify";
import { extractMentions } from "@/lib/mentions";
import { dmPrivateCreateSchema, dmAttachmentsOwnedBy } from "@/lib/validation";
import { hasActiveTimeout } from "@/lib/timeout";
import { encrypt } from "@/lib/dmCrypto";
import { decryptMessages, notExpiredWhere } from "@/lib/dmPrivacy";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { getBidirectionalBlockedIds } from "@/lib/blockPairLock";
import { getClientIp } from "@/lib/clientIp";
import { attachAggregatedGroupReactions } from "@/lib/groupReactionAggregate";
import { filterNotifiable } from "@/lib/notifyPrefs";

const userSelect = { id: true, username: true, displayName: true, avatarUrl: true } as const;
// 引用元 (replyTo) にも期限切れフィルタを付ける (1:1 DM の V-M5 と同じ)。
// notExpiredWhere() は呼び出し時の時刻で評価する必要があるため、include は関数化する。
// 期限切れの引用元は replyTo: null として返る (親の全文が引用で蘇らない)。
// 2026-12-14 連続スイープ 1341 #5: 閲覧者がブロックした送信者の
// 引用は返さない (replyTo: null → 墓石)。従来は期限切れだけ除外し、
// ブロック相手の全文・画像が返信引用から漏れた。expiresAt も返し、
// 画面側で期限到達時に墓石化できるようにする (#15/#22)。
function replyInclude(blockedIds: string[] = []) {
  return {
    replyTo: {
      where: {
        AND: [
          notExpiredWhere(),
          ...(blockedIds.length > 0 ? [{ senderId: { notIn: blockedIds } }] : []),
        ],
      },
      select: {
        id: true,
        content: true,
        images: true,
        expiresAt: true,
        senderId: true,
        sender: { select: userSelect },
      },
    },
  };
}

// 2026-12-07 連続スイープ 0541 #10: 返信の墓石。replyToId が残っているのに
// replyTo が解決できないメッセージへ { deleted: true } / { expired: true }
// の墓石を付ける。replyTo 自己参照 FK は外してあるため（migration
// 20261207060000_reply_tombstone_drop_reply_fk）、親のハードデリート後も
// replyToId が残り、ここで検出できる。期限切れの返信先も notExpiredWhere()
// で replyTo: null になるため墓石の対象に含め、文言で削除と区別する。
// 判定は未解決の replyToId を1回の findMany でまとめて行う（行が無ければ
// 削除済み、行があり expiresAt 切れなら期限切れ）。復号後に呼ぶこと。
async function withReplyTombstones(messages: any[]): Promise<any[]> {
  const unresolved = [...new Set(messages.filter((m) => m.replyToId && !m.replyTo).map((m) => m.replyToId as string))];
  if (unresolved.length === 0) return messages;
  const targets = await prisma.groupMessage.findMany({ where: { id: { in: unresolved } }, select: { id: true, expiresAt: true } });
  const byId = new Map(targets.map((t) => [t.id, t]));
  const now = new Date();
  return messages.map((m) => {
    if (!m.replyToId || m.replyTo) return m;
    const target = byId.get(m.replyToId);
    const expired = !!target && !!target.expiresAt && target.expiresAt <= now;
    return { ...m, replyTo: { id: m.replyToId, ...(expired ? { expired: true } : { deleted: true }) } };
  });
}

async function ensureMember(conversationId: string, userId: string) {
  const member = await prisma.groupMember.findUnique({ where: { conversationId_userId: { conversationId, userId } } });
  return !!member;
}

// 2026-12-10 連続スイープ 0541 #8: 各メッセージに自分の既読状態を付ける。
// グループの未読は GroupMember.lastReadAt からの派生 (DM の DirectMessage.read
// 列のような行単位の既読は無い) のため、senderId === 自分 or createdAt <=
// lastReadAt を既読とする。未読集計 (countGroupUnread) と同じ定義で、画面の
// 「新着メッセージ」区切り (firstUnreadId) の判定に使う。
function withRead(messages: any[], meId: string, lastReadAt: Date | null): any[] {
  if (!lastReadAt) return messages.map((m) => ({ ...m, read: m.senderId === meId }));
  const t = lastReadAt.getTime();
  return messages.map((m) => ({ ...m, read: m.senderId === meId || new Date(m.createdAt).getTime() <= t }));
}

export async function GET(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-12 連続スイープ 0541 グループ #5: 履歴 GET にも他の GET と
  // 同じ 30回/分を付ける (DM履歴 2141 #6・グループ一覧・グループ検索と
  // 同型。従来は POST にだけ制限があり、履歴 GET は無制限だった)。
  if (isRateLimited(`group-history:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "履歴の取得が多すぎます。少し待ってください" }, { status: 429 });
  }
  if (!(await ensureMember(params.id, session.user.id))) {
    return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });
  }
  // 2026-12-10 連続スイープ 0541 #8: 自分の既読位置 (lastReadAt) を取る。
  // メッセージごとの read 判定に使う。
  const meMember = await prisma.groupMember.findUnique({
    where: { conversationId_userId: { conversationId: params.id, userId: session.user.id } },
    select: { lastReadAt: true },
  });
  const myLastReadAt = meMember?.lastReadAt ?? null;
  // 2026-11-24 1341 #6: ブロック関係のある送信者のメッセージは一覧に出さない
  // (around の対象・前後・引用・リアクションも同じ条件)。
  // 2026-12-14 連続スイープ 2141 #3: 除外は双方向。従来は自分が
  // ブロックした送信者だけ除外し、被ブロック側はポーリング/再読込で
  // ブロックした側の全文を読めた (ライブ配信・検索は双方向除外済み)。
  const blockedIds = await getBidirectionalBlockedIds(prisma, session.user.id);
  const notBlockedSender = blockedIds.length > 0 ? { senderId: { notIn: blockedIds } } : {};
  // P0-7: カーソルページング（チャンネルと同じ契約）。
  // `before=<ISO時刻>` でそれより前の 50 件を新しい順に取り、時系列に反転して返す。
  // 従来の `asc + take: 200` は最古の 200 件しか返さなかった。
  const { searchParams } = new URL(req.url);
  const beforeParam = searchParams.get("before");
  const beforeDate =
    beforeParam && !Number.isNaN(Date.parse(beforeParam)) ? new Date(beforeParam) : null;
  const beforeIdParam = searchParams.get("beforeId");
  // 2026-12-08 連続スイープ 0941 #1: 解析不能な before / before なしの孤立した
  // beforeId は 400 にする (従来は黙って 1 ページ目を返し直していた)。
  if (beforeParam && Number.isNaN(Date.parse(beforeParam))) {
    return NextResponse.json({ error: "カーソルが不正です" }, { status: 400 });
  }
  if (!beforeParam && beforeIdParam) {
    return NextResponse.json({ error: "カーソルが不正です" }, { status: 400 });
  }

  // 2026-11-17 13:41 #2: around — 指定メッセージを含む前後 12 件＋対象（計 25 件）。
  // 返信ジャンプで、最新 50 件に無い古いメッセージへ飛ぶため (チャンネルと同じ仕組み)。
  const aroundParam = searchParams.get("around");
  if (aroundParam) {
    // 2026-11-21 21:41 #8: 対象取得にも期限切れフィルタを付ける。
    // findUnique は where に一意キーしか取れないため findFirst に変え、
    // notExpiredWhere() を AND する。期限切れなら target が null になり
    // 下の [] 返却に流れる (前後 12/13 件のクエリと同じ条件)。
    const target = await prisma.groupMessage.findFirst({
      where: { id: aroundParam, ...notBlockedSender, AND: [notExpiredWhere()] },
      select: { id: true, conversationId: true, createdAt: true },
    });
    if (!target || target.conversationId !== params.id) return NextResponse.json([]);
    const aroundInclude = {
      sender: { select: userSelect },
      ...replyInclude(blockedIds),
    };
    const older = await prisma.groupMessage.findMany({
      where: {
        conversationId: params.id,
        ...notBlockedSender,
        OR: [{ createdAt: { lt: target.createdAt } }, { createdAt: target.createdAt, id: { lte: target.id } }],
        AND: [notExpiredWhere()],
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 13,
      include: aroundInclude,
    });
    const newer = await prisma.groupMessage.findMany({
      where: {
        conversationId: params.id,
        ...notBlockedSender,
        OR: [{ createdAt: { gt: target.createdAt } }, { createdAt: target.createdAt, id: { gt: target.id } }],
        AND: [notExpiredWhere()],
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: 12,
      include: aroundInclude,
    });
    return NextResponse.json(withRead(await attachAggregatedGroupReactions(await withReplyTombstones(decryptMessages([...older.reverse(), ...newer])), session.user.id, blockedIds), session.user.id, myLastReadAt));
  }

  const messages = await prisma.groupMessage.findMany({
    where: {
      conversationId: params.id,
      ...notBlockedSender,
      // 複合カーソル (createdAt, id)。同一ミリ秒のメッセージが複数あると
      // createdAt だけでは境界が欠落するため、beforeId があれば第2キーにする。
      ...(beforeDate
        ? beforeIdParam
          ? { OR: [{ createdAt: { lt: beforeDate } }, { createdAt: beforeDate, id: { lt: beforeIdParam } }] }
          : { createdAt: { lt: beforeDate } }
        : {}),
      AND: [notExpiredWhere()],
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 50,
    include: { sender: { select: userSelect }, ...replyInclude(blockedIds) },
  });
  return NextResponse.json(withRead(await attachAggregatedGroupReactions(await withReplyTombstones(decryptMessages(messages.reverse())), session.user.id, blockedIds), session.user.id, myLastReadAt));
}

export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-15 連続スイープ 0941 A #3: チャンネル送信と同じく試行 RL を
  // 認証直後・DB 照会前に置く (失敗試行でも枠を消費する)。既存の
  // 送信間隔 RL (group-msg 10回/10秒) は維持する。
  if (
    isRateLimited(`group-msg:attempt:user:${session.user.id}`, 30, 10_000) ||
    isRateLimited(`group-msg:attempt:ip:${getClientIp(req.headers)}`, 90, 10_000)
  ) {
    return NextResponse.json({ error: "メッセージの送信間隔が短すぎます" }, { status: 429 });
  }
  if (!(await ensureMember(params.id, session.user.id))) {
    return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });
  }

  // F3: タイムアウト中はグループメッセージを送信できない
  if (await hasActiveTimeout(session.user.id)) {
    return NextResponse.json({ error: "タイムアウト中はメッセージを送信できません" }, { status: 403 });
  }

  if (isRateLimited(`group-msg:${session.user.id}`, 10, 10_000)) {
    return NextResponse.json({ error: "メッセージの送信間隔が短すぎます" }, { status: 429 });
  }

  let body;
  try {
    body = (await parseJsonBody(req)) as Record<string, any> | null;
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (!body || typeof body !== "object") return NextResponse.json({ error: "JSONが不正です" }, { status: 400 });
  // 編集・1:1 DM と同じ dmPrivateCreateSchema で検証する (制御文字チェック付き)。
  // 従来は slice(0, 2000) のみで、制御文字入りの本文が保存できてしまった。
  // images は同スキーマ内の imageUrlsSchema で検証される (B7: http(s)・最大 4 件)。
  const parsed = dmPrivateCreateSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "入力内容が不正です" }, { status: 400 });
  const content = parsed.data.content;
  const images: string[] = parsed.data.images;
  const replyToId = parsed.data.replyToId ?? null;
  // 2026-12-07 blitz #4: DM送信と同じく imageUrl 単体も内容として認める。
  // 従来は imageUrl を読まず、{ content: "", imageUrl } が 400 になり、
  // { content, imageUrl } は画像だけ黙って捨てていた。
  if (!content && images.length === 0 && !parsed.data.imageUrl) return NextResponse.json({ error: "内容が空です" }, { status: 400 });
  // 2026-12-16 日次 #8: 他人の dm/ 添付 URL の再投稿 (消える添付の恒久化) を拒否する。
  if (!dmAttachmentsOwnedBy([...images, parsed.data.imageUrl], session.user.id)) {
    return NextResponse.json({ error: "この添付ファイルは送信できません" }, { status: 403 });
  }

  let safeReplyToId: string | null = null;
  // 2026-12-13 連続スイープ 0541 #15: 返信先の送信者は下の通知判定で
  // メンション扱いにするため、送信者 ID を保持する。
  let replySenderId: string | null = null;
  if (replyToId) {
    // 期限切れメッセージへの返信は通さない (引用で全文が蘇るのを防ぐ)。
    const replyTarget = await prisma.groupMessage.findFirst({
      where: { id: replyToId, conversationId: params.id, AND: [notExpiredWhere()] },
    });
    if (!replyTarget) return NextResponse.json({ error: "返信先メッセージが見つかりません" }, { status: 400 });
    // 2026-12-13 1341 #25: システムメッセージ (加入・退出等の履歴行) へは
    // 返信できない。編集・削除・ピン・転送・リアクションは 403 なのに
    // 返信だけ API 直叩きで素通りし、履歴行を引用できていた。
    if (replyTarget.isSystem) return NextResponse.json({ error: "システムメッセージには返信できません" }, { status: 403 });
    // 2026-11-29 2141 #6: 返信先の送信者との間にブロック関係（双方向
    // どちらか）があれば返信できない（グループリアクションと同じ確認）。
    // 無いとブロックした相手のメッセージへ返信でき、引用がブロックした
    // 本人を含む全員に内容を埋め込んでしまう。
    const replyBlock = await prisma.block.findFirst({
      where: {
        OR: [
          { blockerId: session.user.id, blockedId: replyTarget.senderId },
          { blockerId: replyTarget.senderId, blockedId: session.user.id },
        ],
      },
      select: { id: true },
    });
    if (replyBlock) return NextResponse.json({ error: "ブロック関係のため返信できません" }, { status: 403 });
    safeReplyToId = replyTarget.id;
    replySenderId = replyTarget.senderId;
  }

  // 消えるメッセージ: 送信者のこのグループでの設定が > 0 なら expiresAt を付ける。
  // 本文は保存時に暗号化する (空文字は画像のみメッセージのため暗号化しない)。
  // メンション抽出と通知プレビューは暗号化前の平文で行う。
  const storedContent = content ? encrypt(content) : content;
  // 2026-12-13 連続スイープ 2141 #27: メンバー確認 (冒頭) と作成が
  // 非原子で、キック競合で権限喪失後の送信が成立した。キック・退出・
  // 譲渡と同じ advisory lock の Tx 内でメンバー・返信先 (実在・
  // 非システム・期限・ブロック) を再確認してから作る。expiresAt の
  // 設定読み取りも同じ Tx 内で行う (getGroupExpiresAt と同じ計算)。
  let msg: any;
  let expiresAt: Date | null = null;
  try {
    msg = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"group-creator:" + params.id}))`;
      const memberNow = await tx.groupMember.findUnique({
        where: { conversationId_userId: { conversationId: params.id, userId: session.user.id } },
        select: { disappearSeconds: true },
      });
      if (!memberNow) throw new Error("GROUP_SEND_FORBIDDEN");
      if (safeReplyToId) {
        const replyNow = await tx.groupMessage.findFirst({
          where: { id: safeReplyToId, conversationId: params.id, AND: [notExpiredWhere()] },
          select: { senderId: true, isSystem: true },
        });
        if (!replyNow) throw new Error("GROUP_SEND_REPLY_GONE");
        if (replyNow.isSystem) throw new Error("GROUP_SEND_REPLY_SYSTEM");
        const replyBlockNow = await tx.block.findFirst({
          where: {
            OR: [
              { blockerId: session.user.id, blockedId: replyNow.senderId },
              { blockerId: replyNow.senderId, blockedId: session.user.id },
            ],
          },
          select: { id: true },
        });
        if (replyBlockNow) throw new Error("GROUP_SEND_REPLY_BLOCKED");
      }
      const seconds = memberNow.disappearSeconds ?? 0;
      expiresAt = seconds > 0 ? new Date(Date.now() + seconds * 1000) : null;
      return tx.groupMessage.create({
        // 2026-12-07 blitz #4: DM送信と同じく imageUrl を保存する。
        // images[0] があればそちらを優先し、無ければ単体の imageUrl を使う。
        data: { conversationId: params.id, senderId: session.user.id, content: storedContent, expiresAt, imageUrl: images[0] || parsed.data.imageUrl || null, images, replyToId: safeReplyToId },
        include: { sender: { select: userSelect }, ...replyInclude() },
      });
    });
  } catch (e: any) {
    if (e?.message === "GROUP_SEND_FORBIDDEN") return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });
    if (e?.message === "GROUP_SEND_REPLY_GONE") return NextResponse.json({ error: "返信先メッセージが見つかりません" }, { status: 400 });
    if (e?.message === "GROUP_SEND_REPLY_SYSTEM") return NextResponse.json({ error: "システムメッセージには返信できません" }, { status: 403 });
    if (e?.message === "GROUP_SEND_REPLY_BLOCKED") return NextResponse.json({ error: "ブロック関係のため返信できません" }, { status: 403 });
    throw e;
  }

  // グループのメンバー全員(送信者以外)へプッシュ。ただし各メンバーの通知設定(すべて/メンションのみ/オフ)に従う。
  // 以前は Socket.IO の `group:send` がそのグループ画面を開いている人にしか届かず、
  // 開いていないメンバーは新着メッセージに一切気づけなかった。
  const conversation = await prisma.groupConversation.findUnique({
    where: { id: params.id },
    select: { name: true, members: { select: { userId: true, notifyLevel: true, screenshotProtection: true, user: { select: { username: true } } } } },
  });
  // 2026-12-15 連続スイープ 0541 #13: グループDMには「全員へ通知」の
  // 特別な仕組みがないため、@everyone/@here は通常の @username として
  // 扱う (username が everyone/here のメンバーへもメンション通知できる。
  // mentions.ts の設計意図どおり。チャンネル/投稿の特殊扱いは不変)。
  const mentionedUsernames = new Set(extractMentions(content, { specialMentionsEnabled: false }));
  // 2026-12-13 連続スイープ 0541 #15: 返信先の送信者はメンション扱いにする
  // (チャンネル側 channelMentions.ts と同じ)。従来は本文中の @username
  // しか見ず、「メンションのみ」設定の相手へ返信しても通知されなかった。
  if (replySenderId && replySenderId !== session.user.id) {
    const replySender = (conversation?.members || []).find((m) => m.userId === replySenderId);
    if (replySender) mentionedUsernames.add(replySender.user.username.toLowerCase());
  }
  const recipients = (conversation?.members || []).filter((m) => m.userId !== session.user.id);
  // ブロック関係のあるメンバーには通知を送らない（送信者をブロックしている／送信者にブロックされている）。
  // メンション通知も同じ除外。
  // 2026-11-22 0741 #22: 送信者をミュートしたメンバーにもプッシュ通知が届いて
  // いたため、ミュートは通知 (pushNotification) の除外に入れる。
  // 2026-11-24 1341 #8: ただしミュートは通知の抑制だけで、未読バッジの
  // ライブ更新 (pushUnreadChanged) とソケット配信 (pushGroupMessage) からは
  // 外さない。「通知のON/OFFと未読数は別物」のため、未読・配信の対象は
  // ブロック除外だけにする。ミュートも blockedUserIds に混ぜていた従来の
  // 書き方はやめ、2つの集合に分ける。
  const blockedUserIds = new Set<string>();
  const mutedUserIds = new Set<string>();
  if (recipients.length > 0) {
    const recipientIds = recipients.map((m) => m.userId);
    const blocks = await prisma.block.findMany({
      where: {
        OR: [
          { blockerId: session.user.id, blockedId: { in: recipientIds } },
          { blockerId: { in: recipientIds }, blockedId: session.user.id },
        ],
      },
      select: { blockerId: true, blockedId: true },
    });
    for (const b of blocks) {
      blockedUserIds.add(b.blockerId === session.user.id ? b.blockedId : b.blockerId);
    }
    const mutes = await prisma.mute.findMany({
      where: { muterId: { in: recipientIds }, mutedId: session.user.id },
      select: { muterId: true },
    });
    for (const m of mutes) mutedUserIds.add(m.muterId);
  }
  // 通知 push の対象: ブロック＋ミュートを除外。
  const notifyTargets = recipients.filter((m) => !blockedUserIds.has(m.userId) && !mutedUserIds.has(m.userId));
  // 未読バッジ更新・ソケット配信の対象: ブロックだけ除外 (ミュートは含める)。
  const unreadTargets = recipients.filter((m) => !blockedUserIds.has(m.userId));
  // 2026-12-12 連続スイープ 2341 #25: 平文ファンアウトを 100 件ずつ
  // チャンク化する (上限なし Promise.all の瞬間負荷を抑える。宛先
  // 自体は削らない)。Web Push は realtimeNotify 側で group_message
  // を対象外にするが、本文でメンションされたメンバーだけは
  // forceWebPush で従来通り届ける (メンション通知の維持)。
  // 2026-12-16 連続スイープ 0741 #10: 全体の「@メンション」設定
  // (notifyMentions) をグループDMのメンション/返信にも効かせる。
  // メンションで通知される分 (notifyLevel "mentions" の宛先と
  // forceWebPush) だけを絞り、notifyLevel "all" の通常通知は止めない。
  const mentionedIds = notifyTargets
    .filter((m) => mentionedUsernames.has(m.user.username.toLowerCase()))
    .map((m) => m.userId);
  const mentionAllowedIds = new Set(await filterNotifiable(mentionedIds, "mention"));
  const groupNotifyList = notifyTargets.filter((m) => {
    if (m.notifyLevel === "none") return false;
    if (m.notifyLevel === "mentions") return mentionAllowedIds.has(m.userId);
    return true; // "all"(デフォルト)
  });
  // 2026-12-16 日次 #9: メンション宛だけ DB 通知行を作る (オフライン時に
  // 通知一覧へ残し、messageId で該当メッセージへ直行できるようにする)。
  const mentionedTargets = groupNotifyList.filter((m) =>
    mentionedUsernames.has(m.user.username.toLowerCase())
  );
  const notifyPreview =
    expiresAt || (conversation?.members || []).some((sm) => sm.screenshotProtection)
      ? "新しいメッセージが届きました"
      : content
        ? content.slice(0, 140)
        : null;
  if (mentionedTargets.length > 0) {
    await prisma.notification.createMany({
      data: mentionedTargets.map((m) => ({
        type: "group_message",
        recipientId: m.userId,
        actorId: session.user.id,
        entityId: params.id,
        messageId: msg.id,
        contextLabel: conversation?.name || "グループ",
        preview: notifyPreview,
      })),
    }).catch((err) => console.error("[group mention notification] failed", err));
  }
  for (let ci = 0; ci < groupNotifyList.length; ci += 100) {
    const chunk = groupNotifyList.slice(ci, ci + 100);
    await Promise.all(
      chunk.map((m) =>
        pushNotification({
          recipientId: m.userId,
          type: "group_message",
          actorId: session.user.id,
          messageId: mentionedUsernames.has(m.user.username.toLowerCase()) ? msg.id : null,
          // 2026-12-13 連続スイープ 1541 #17: actor を渡し受信者ごとのDB照会を無くす。
          actor: msg.sender,
          entityId: params.id,
          contextLabel: conversation?.name || "グループ",
          // 2026-12-13 連続スイープ 0741 #16: 消えるメッセージは
          // プレビューに本文を入れない (期限後もバナー・Web Push に
          // 残るため。1:1 DM の pushDmMessage と同じ定型文)。
          // 2026-12-13 日次 低優先f: スクショ防止ON (送信者・受信者
          // どちらか) でも DM と同じく Push 本文を定型文に差し替える。
          preview:
            expiresAt ||
            // 2026-12-14 連続スイープ 2141 #5: 誰か1人でもONなら定型文。
            (conversation?.members || []).some((sm) => sm.screenshotProtection)
              ? "新しいメッセージが届きました"
              : content
                ? content.slice(0, 140)
                : null,
          forceWebPush: mentionAllowedIds.has(m.userId),
        })
      )
    );
  }

  // レスポンスとソケット配信は復号したものを使う (暗号文をクライアントに返さない)。
  const view = decryptMessages([msg])[0];
  // 2026-11-24 1341 #6: ソケット配信はブロック関係のあるメンバーへ届けない。
  // 部屋全体への emit だと除外できないため、送信者＋ブロック関係の無い
  // メンバー各人の user:<id> 部屋へ送る (全ソケットが接続時に参加済み。
  // 画面側の onNew は id で重複除去するため、送信者本人の他タブも安全)。
  pushGroupMessage(params.id, view, [session.user.id, ...unreadTargets.map((m) => m.userId)]);
  // 通知設定に関わらず、メンバー全員の未読バッジを更新させる(通知のON/OFFと未読数は別物)。
  // ただしブロック関係のあるメンバーには送らない (ミュートは送る。#8 参照)。
  pushUnreadChanged(unreadTargets.map((m) => m.userId), { kind: "group", conversationId: params.id });
  return NextResponse.json(view);
}
