// 2026-12-09 日次 #7: メッセージ転送の送信先共通処理（DM・グループDM宛て）。
// 転送元は DM／グループ／チャンネルの各 forward ルートで読み、復号済みの
// 本文・添付をここへ渡す。チャンネル宛ては既存の
// /api/channels/[id]/messages/[msgId]/forward が通常送信と同じゲート
// （認証レベル・ブロックワード・スローモード等）を通すため、ここでは扱わない。
// DM・グループ宛ては通常送信と同じゲート（ブロック・タイムアウト・送信間隔・
// 2000字・画像4枚）を通す。DirectMessage／GroupMessage に forwardedFromId
// が無いため、転送元へのリンクは残さず本文・添付の複写だけを行う
// （リンクを残すにはスキーマ変更＋マイグレーションが要るため別途）。
import { prisma } from "@/lib/prisma";
import { dmPrivateCreateSchema } from "@/lib/validation";
import { encrypt } from "@/lib/dmCrypto";
import { decryptMessages, getDmExpiresAt, getGroupExpiresAt } from "@/lib/dmPrivacy";
import { advanceCooldownHiddenBefore, ensureDMRequest } from "@/lib/dmRequests";
import { isRateLimited } from "@/lib/rateLimit";
import { hasActiveTimeout } from "@/lib/timeout";
import { pushDmMessage, pushGroupMessage, pushNotification, pushUnreadChanged } from "@/lib/realtimeNotify";
import { extractMentions } from "@/lib/mentions";
import { isBlockedPair, lockBlockPair } from "@/lib/blockPairLock";
import { filterNotifiable } from "@/lib/notifyPrefs";

// 転送前に制御文字を除去する（チャンネル転送 2026-11-17 #22 と同じ文字種）。
export function stripForwardControlChars(content: string): string {
  return content.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
}

export type ForwardResult = { ok: true; message: any } | { ok: false; status: number; error: string };

// 検証結果だけの型（ForwardResult とは別型にする。validateForwardBody の
// 成功形は content/images を持ち、ForwardResult の成功形は message を持つ
// ため、1つの合併型に混ぜると絞り込みが効かない）。
type ValidatedForwardBody =
  | { ok: true; content: string; images: string[]; imageUrl: string | null }
  | { ok: false; status: number; error: string };

function validateForwardBody(content: string, images: string[], imageUrl?: string | null): ValidatedForwardBody {
  const parsed = dmPrivateCreateSchema.safeParse({ content, images, imageUrl: imageUrl ?? null });
  if (!parsed.success) return { ok: false, status: 400, error: "転送元のメッセージが長すぎます（2000字まで）" };
  if (!parsed.data.content.trim() && parsed.data.images.length === 0 && !parsed.data.imageUrl) {
    return { ok: false, status: 400, error: "内容が空です" };
  }
  return { ok: true, content: parsed.data.content, images: parsed.data.images, imageUrl: parsed.data.imageUrl ?? null };
}

// DM宛てに転送する（通常の DM 送信と同じゲート）。
// 2026-12-11 連続スイープ 1341 #3: 転送先の期限は min(元の残り時間,
// 転送者の設定)。元の期限が既に切れている (残り時間 <= 0) 場合は
// 転送を断る。元のメッセージに期限がない (sourceExpiresAt が null)
// 場合は従来通り転送者の設定のみを用いる。
function resolveForwardExpiresAt(
  ownExpiresAt: Date | null,
  sourceExpiresAt?: Date | null
): { ok: true; expiresAt: Date | null } | { ok: false; status: number; error: string } {
  if (!sourceExpiresAt) return { ok: true, expiresAt: ownExpiresAt };
  const remainingMs = sourceExpiresAt.getTime() - Date.now();
  if (remainingMs <= 0) return { ok: false, status: 400, error: "元のメッセージの期限が切れているため転送できません" };
  const sourceCap = new Date(Date.now() + remainingMs);
  return { ok: true, expiresAt: !ownExpiresAt || sourceCap < ownExpiresAt ? sourceCap : ownExpiresAt };
}

// DM宛てに転送する（通常の DM 送信と同じゲート）。
export async function forwardToDm(
  me: string,
  targetUserId: string,
  content: string,
  images: string[],
  imageUrl?: string | null,
  sourceExpiresAt?: Date | null
): Promise<ForwardResult> {
  if (targetUserId === me) return { ok: false, status: 400, error: "自分自身にはDMを送信できません" };
  const recipient = await prisma.user.findUnique({ where: { id: targetUserId }, select: { id: true } });
  if (!recipient) return { ok: false, status: 404, error: "送信先ユーザーが見つかりません" };
  const block = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: me, blockedId: targetUserId },
        { blockerId: targetUserId, blockedId: me },
      ],
    },
    select: { id: true },
  });
  if (block) return { ok: false, status: 403, error: "ブロック関係のためDMを送信できません" };
  if (await hasActiveTimeout(me)) {
    return { ok: false, status: 403, error: "タイムアウト中はメッセージを送信できません" };
  }
  if (isRateLimited(`dm:user:${me}`, 10, 10_000)) {
    return { ok: false, status: 429, error: "メッセージの送信間隔が短すぎます" };
  }
  const validated = validateForwardBody(content, images, imageUrl);
  if (validated.ok === false) return validated;
  const forwardExpires = resolveForwardExpiresAt(await getDmExpiresAt(me, targetUserId), sourceExpiresAt);
  if (forwardExpires.ok === false) return forwardExpires;
  const expiresAt = forwardExpires.expiresAt;
  // 2026-12-13 連続スイープ 2141 #18: ブロック確認と作成が非原子で、
  // 確認後にブロックされても転送が保存・配信された。ブロック作成側と
  // 同じペア単位ロックの Tx 内で再確認してから作る (配信側の
  // pushDmMessage ブロックゲートと二重)。ブロック時は保存もしない。
  // 2026-12-14 連続スイープ 2141 #4/#19: 通常送信 (1341 #19) と同じく
  // 申請行を保存前に・block-pair ロック内 Tx で作る。従来は保存→
  // ensure の順で失敗を握りつぶして成功返却していたため、承認前
  // 本文が一瞬読め、申請行作成失敗で恒常公開されていた。ensure が
  // 失敗したら Tx ごとロールバックし保存しない (成功も返さない)。
  const deferredNotify: Array<() => Promise<void>> = [];
  let dm;
  try {
    dm = await prisma.$transaction(async (tx) => {
      await lockBlockPair(tx, me, targetUserId);
      if (await isBlockedPair(tx, me, targetUserId)) return null;
      const requestRow = await ensureDMRequest(me, targetUserId, {
        client: tx,
        deferNotify: (fn) => deferredNotify.push(fn),
      });
      const created = await tx.directMessage.create({
        data: {
          senderId: me,
          receiverId: targetUserId,
          content: validated.content ? encrypt(validated.content) : validated.content,
          expiresAt,
          imageUrl: validated.images[0] || validated.imageUrl || null,
          images: validated.images,
        },
        include: {
          sender: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
        },
      });
      // 2026-12-15 連続スイープ 0541 DM #1: 通常送信と同じく
      // クールダウン中は境界を作成時刻まで進める (同一 Tx)。
      await advanceCooldownHiddenBefore(tx, requestRow, created.createdAt);
      return created;
    });
  } catch (e: any) {
    if (e?.message === "DM_REQUEST_RATE_LIMITED") {
      return { ok: false, status: 429, error: "メッセージ申請が多すぎます。しばらくしてからお試しください" };
    }
    console.error("[forwardToDm] ensure/create failed, message not saved", e);
    return { ok: false, status: 500, error: "転送に失敗しました" };
  }
  if (!dm) return { ok: false, status: 403, error: "ブロック関係のためDMを送信できません" };
  for (const fn of deferredNotify) await fn();
  const view = decryptMessages([{ ...dm, reactions: [] }])[0];
  try {
    await pushDmMessage(view);
  } catch (deliveryError) {
    console.error("[forwardToDm] delivery failed, message already saved", deliveryError);
  }
  return { ok: true, message: view };
}

// グループDM宛てに転送する（通常のグループ送信と同じゲート）。
export async function forwardToGroup(
  me: string,
  conversationId: string,
  content: string,
  images: string[],
  imageUrl?: string | null,
  sourceExpiresAt?: Date | null
): Promise<ForwardResult> {
  const member = await prisma.groupMember.findUnique({
    where: { conversationId_userId: { conversationId, userId: me } },
    select: { userId: true },
  });
  if (!member) return { ok: false, status: 403, error: "このグループのメンバーではありません" };
  if (await hasActiveTimeout(me)) {
    return { ok: false, status: 403, error: "タイムアウト中はメッセージを送信できません" };
  }
  if (isRateLimited(`group-msg:${me}`, 10, 10_000)) {
    return { ok: false, status: 429, error: "メッセージの送信間隔が短すぎます" };
  }
  const validated = validateForwardBody(content, images, imageUrl);
  if (validated.ok === false) return validated;
  const forwardExpires = resolveForwardExpiresAt(await getGroupExpiresAt(me, conversationId), sourceExpiresAt);
  if (forwardExpires.ok === false) return forwardExpires;
  const expiresAt = forwardExpires.expiresAt;
  // 2026-12-13 連続スイープ 2141 #27: メンバー確認と作成が非原子で、
  // キック競合で権限喪失後の転送が成立した。キック・退出と同じ
  // advisory lock の Tx 内でメンバーを再確認してから作る
  // (通常送信 groups/[id]/messages POST と同型)。
  const msg = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"group-creator:" + conversationId}))`;
    const memberNow = await tx.groupMember.findUnique({
      where: { conversationId_userId: { conversationId, userId: me } },
      select: { userId: true },
    });
    if (!memberNow) return null;
    return tx.groupMessage.create({
      data: {
        conversationId,
        senderId: me,
        content: validated.content ? encrypt(validated.content) : validated.content,
        expiresAt,
        imageUrl: validated.images[0] || validated.imageUrl || null,
        images: validated.images,
      },
      include: { sender: { select: { id: true, username: true, displayName: true, avatarUrl: true } } },
    });
  });
  if (!msg) return { ok: false, status: 403, error: "このグループのメンバーではありません" };
  const view = decryptMessages([msg])[0];

  // グループ通常送信と同じ通知・未読処理（簡易版：メンション抽出で
  // notifyLevel "mentions" の対象を絞る）。
  const conversation = await prisma.groupConversation.findUnique({
    where: { id: conversationId },
    select: {
      name: true,
      members: { select: { userId: true, notifyLevel: true, screenshotProtection: true, user: { select: { username: true } } } },
    },
  });
  const recipients = (conversation?.members || []).filter((m) => m.userId !== me);
  const recipientIds = recipients.map((m) => m.userId);
  const blockedUserIds = new Set<string>();
  const mutedUserIds = new Set<string>();
  if (recipientIds.length > 0) {
    const blocks = await prisma.block.findMany({
      where: {
        OR: [
          { blockerId: me, blockedId: { in: recipientIds } },
          { blockerId: { in: recipientIds }, blockedId: me },
        ],
      },
      select: { blockerId: true, blockedId: true },
    });
    for (const b of blocks) blockedUserIds.add(b.blockerId === me ? b.blockedId : b.blockerId);
    const mutes = await prisma.mute.findMany({
      where: { muterId: { in: recipientIds }, mutedId: me },
      select: { muterId: true },
    });
    for (const m of mutes) mutedUserIds.add(m.muterId);
  }
  const mentionedUsernames = new Set(extractMentions(validated.content, { specialMentionsEnabled: false }) /* 0541 #13: グループ転送も通常メンション扱い */);
  // 2026-12-16 連続スイープ 0741 #10: 全体の「@メンション」設定
  // (notifyMentions) を転送のメンションにも効かせる (通常送信と同じ。
  // notifyLevel "all" の通常通知は止めず、メンション分だけ絞る)。
  const mentionedIds = recipients
    .filter((m) => mentionedUsernames.has(m.user.username.toLowerCase()))
    .map((m) => m.userId);
  const mentionAllowedIds = new Set(await filterNotifiable(mentionedIds, "mention"));
  const notifyTargets = recipients.filter((m) => {
    if (blockedUserIds.has(m.userId) || mutedUserIds.has(m.userId)) return false;
    if (m.notifyLevel === "none") return false;
    if (m.notifyLevel === "mentions") return mentionAllowedIds.has(m.userId);
    return true;
  });
  const unreadTargets = recipients.filter((m) => !blockedUserIds.has(m.userId));
  // 2026-12-13 連続スイープ 0741 #21: 通常送信と同じくメンション
  // されたメンバーだけ forceWebPush で Web Push まで届ける。
  // ファンアウトも通常送信と同じ100件チャンクにする。
  // #16: 消えるメッセージはプレビューに本文を入れない。
  // 2026-12-16 連続スイープ 2141 #14: 通常送信と同じく、メンション宛は
  // DB 通知行 (messageId 付き) も作る。従来は転送だけ push のみで、
  // オフラインだと通知一覧に残らなかった。
  const notifyPreview =
    expiresAt || (conversation?.members || []).some((sm) => sm.screenshotProtection)
      ? "新しいメッセージが届きました"
      : validated.content
        ? validated.content.slice(0, 140)
        : null;
  const mentionedTargets = notifyTargets.filter((m) =>
    mentionedUsernames.has(m.user.username.toLowerCase())
  );
  if (mentionedTargets.length > 0) {
    await prisma.notification.createMany({
      data: mentionedTargets.map((m) => ({
        type: "group_message",
        recipientId: m.userId,
        actorId: me,
        entityId: conversationId,
        messageId: msg.id,
        contextLabel: conversation?.name || "グループ",
        preview: notifyPreview,
      })),
    }).catch((err) => console.error("[group forward mention notification] failed", err));
  }
  for (let ci = 0; ci < notifyTargets.length; ci += 100) {
    const chunk = notifyTargets.slice(ci, ci + 100);
    await Promise.all(
      chunk.map((m) =>
        pushNotification({
          recipientId: m.userId,
          type: "group_message",
          actorId: me,
          // #14: 通常送信と同じくメンション宛は messageId 付きで直行可能に。
          messageId: mentionedUsernames.has(m.user.username.toLowerCase()) ? msg.id : null,
          actor: msg.sender,
          entityId: conversationId,
          contextLabel: conversation?.name || "グループ",
          // 2026-12-13 日次 低優先f: 通常送信と同じくスクショ防止ON
          // (送信者・受信者どちらか) では Push 本文を定型文にする。
          preview: notifyPreview,
          forceWebPush: mentionAllowedIds.has(m.userId),
        })
      )
    );
  }
  pushGroupMessage(conversationId, view, [me, ...unreadTargets.map((m) => m.userId)]);
  pushUnreadChanged(unreadTargets.map((m) => m.userId), { kind: "group", conversationId });
  return { ok: true, message: view };
}
