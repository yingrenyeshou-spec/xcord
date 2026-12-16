import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { decrypt, encrypt } from "@/lib/dmCrypto";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { dmPrivateCreateSchema } from "@/lib/validation";
import { notExpiredWhere } from "@/lib/dmPrivacy";
import { hasActiveTimeout } from "@/lib/timeout";
import { notifyNotificationsRemoved, pushGroupMessageDeleted, pushGroupMessageEdited, pushNotification } from "@/lib/realtimeNotify";
import { extractMentions } from "@/lib/mentions";
import { deleteImageKitAttachments } from "@/lib/imagekit-server";
import { isRateLimited } from "@/lib/rateLimit";
import { filterNotifiable } from "@/lib/notifyPrefs";

// D-P1-1: 送信・リアクション・既読と同じメンバー確認。キック／退出した
// 元メンバーが自分の過去メッセージを書き換え・削除できないようにする。
async function ensureMember(conversationId: string, userId: string) {
  const member = await prisma.groupMember.findUnique({ where: { conversationId_userId: { conversationId, userId } } });
  return !!member;
}

// 2026-11-29 2141 #1: 編集・削除が他のメンバーへライブ配信されるため、
// 送信者と他のメンバーの間にブロック関係がある場合、編集内容がブロック
// 相手へ届かないよう配信対象から外す（2026-11-22 1341 #14 の意図「部屋
// 全体への無条件emitを防ぐ」を維持）。ただし保存自体を 403 で止めるのは
// 過剰だったため、ゲートとしては使わない。ブロック相手の id と他の
// メンバー全員の id を返す。
async function getBlockedMemberIds(conversationId: string, userId: string) {
  const others = await prisma.groupMember.findMany({
    where: { conversationId, userId: { not: userId } },
    select: { userId: true },
  });
  const otherIds = others.map((m) => m.userId);
  if (otherIds.length === 0) return { blockedIds: [] as string[], otherIds };
  const blocks = await prisma.block.findMany({
    where: {
      OR: [
        { blockerId: userId, blockedId: { in: otherIds } },
        { blockerId: { in: otherIds }, blockedId: userId },
      ],
    },
    select: { blockerId: true, blockedId: true },
  });
  const blocked = new Set<string>();
  for (const b of blocks) blocked.add(b.blockerId === userId ? b.blockedId : b.blockerId);
  return { blockedIds: [...blocked], otherIds };
}

export async function PATCH(req: Request, context: { params: Promise<{ id: string; msgId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  // 2026-11-27 連続スイープ #22: 作成と同じスロットル (10回/10秒) を編集にも付ける。
  if (isRateLimited(`group-msg-edit:${session.user.id}`, 10, 10_000)) {
    return NextResponse.json({ error: "メッセージの編集間隔が短すぎます" }, { status: 429 });
  }

  // 2026-11-22 1341 #15: 期限切れメッセージは編集できない。findUnique は
  // where に一意キーしか取れないため findFirst に変え、notExpiredWhere()
  // を付ける（DM 版の編集と同じ方式。期限切れなら 404 になる）。
  const msg = await prisma.groupMessage.findFirst({ where: { id: params.msgId, ...notExpiredWhere() } });
  if (!msg || msg.conversationId !== params.id) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (!(await ensureMember(params.id, session.user.id))) return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });
  if (msg.senderId !== session.user.id) return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  // 2026-12-09 連続スイープ 2141 #3 [Low]: システムメッセージ（加入・退出・キック・
  // 名前変更・譲渡の履歴行）は編集できない。画面側はボタンを出さないが、API 直叩きで
  // 履歴を書き換えられないようサーバー側でも止める。
  if (msg.isSystem) return NextResponse.json({ error: "システムメッセージは編集できません" }, { status: 403 });
  // 2026-12-06 1341 #2: タイムアウト中は編集もできない (送信 POST と同じ
  // ゲート。従来は送信だけブロックされ、編集は素通りだった)。
  // 削除は自分の内容を消すだけなのでゲートを入れない。
  if (await hasActiveTimeout(session.user.id)) {
    return NextResponse.json({ error: "タイムアウト中はメッセージを編集できません" }, { status: 403 });
  }
  // 2026-11-29 2141 #1: ブロック関係があっても編集自体は許可する。
  // 配信だけブロック相手へ届けない（下の emit 分岐を参照）。

  let raw;
  try {
    raw = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (raw === null) return NextResponse.json({ error: "JSONが不正です" }, { status: 400 });
  // DM の作成・編集と同じ dmPrivateCreateSchema で検証する (制御文字チェック付き)。
  // 編集経由で制御文字入りの本文を保存できないようにする。
  const parsed = dmPrivateCreateSchema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: "入力内容が不正です" }, { status: 400 });
  const content = parsed.data.content;
  // 2026-11-24 1341 #9: 本文だけ空にする編集は、元メッセージに画像が残る
  // 場合に許可する (POST は content 空＋images 可なのに PATCH は不可だった)。
  // 画像も本文も無い状態になる編集は引き続き 400。
  // 2026-12-07 連続スイープ 0541 #9: imageUrl だけのメッセージも画像扱い
  // する。blitz #4 の送信・描画と同じ判定 (images が無ければ imageUrl を
  // 見る)。従来は msg.images しか見ず、imageUrl 単体の本文を空にすると
  // 400「内容が空です」になっていた。
  const hasImages = (msg.images?.length ?? 0) > 0 || !!msg.imageUrl;
  if (!content.trim() && !hasImages) return NextResponse.json({ error: "内容が空です" }, { status: 400 });
  const newContent = content.trim() ? content : "";
  // 2026-12-16 連続スイープ 2141 #12: 本文が変わらない編集は更新も
  // 配信もしない (editedAt だけ進んで全メンバーへ group:edited が
  // 飛んでいた)。権限・タイムアウト確認は上で済んでいる。
  if (newContent === decrypt(msg.content)) {
    return NextResponse.json({ ...msg, content: newContent });
  }

  // 2026-12-13 連続スイープ 2141 #27: 権限確認と書き込みが非原子で、
  // キック競合で権限喪失後の編集が成立した。権限条件 (メンバーかつ
  // 送信者本人・非システム・期限内) を updateMany の where に入れて
  // 単一文で判定する (任命・解任の updateMany 方式と同じ。確認と
  // 更新の間の削除も 0 件として扱え、P2025 500 も無くなる)。
  const editRes = await prisma.groupMessage.updateMany({
    where: {
      id: params.msgId,
      conversationId: params.id,
      senderId: session.user.id,
      isSystem: false,
      // 2026-12-13 連続スイープ 2341 #24: 旧本文 (暗号化済み文字列)
      // を条件にした CAS で並行編集を直列化する (チャンネル側と同じ)。
      // 従来は両方が同じ旧本文から追加メンションを計算し、通知が
      // 二重に出ていた (DB 行が無いため冪等化も効かない)。
      content: msg.content,
      AND: [notExpiredWhere()],
      conversation: { members: { some: { userId: session.user.id } } },
    },
    data: { content: newContent ? encrypt(newContent) : newContent, editedAt: new Date() },
  });
  if (editRes.count === 0) {
    const stillThere = await prisma.groupMessage.findFirst({
      where: { id: params.msgId, conversationId: params.id, AND: [notExpiredWhere()] },
      select: { id: true, content: true },
    });
    if (!stillThere) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
    if (stillThere.content !== msg.content) {
      return NextResponse.json({ error: "他の場所で編集されました。最新の内容を確認してから再度編集してください" }, { status: 409 });
    }
    return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });
  }
  const updated = await prisma.groupMessage.findUnique({ where: { id: params.msgId } });
  if (!updated) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  const view = { ...updated, content: decrypt(updated.content) };
  // 2026-12-13 連続スイープ 1541 #8: 編集で追加されたメンションだけ通知する
  // (通常送信と同じ判定: メンバー・ブロック/ミュート・notifyLevel "none" 除外、
  // 消える/スクショ防止は定型文)。失敗しても編集自体は成功させる。
  try {
    const oldMentioned = new Set(extractMentions(decrypt(msg.content), { specialMentionsEnabled: false }));
    const addedUsernames = extractMentions(newContent, { specialMentionsEnabled: false }).filter((u) => !oldMentioned.has(u));
    if (addedUsernames.length > 0) {
      const conversation = await prisma.groupConversation.findUnique({
        where: { id: params.id },
        select: { name: true, members: { select: { userId: true, notifyLevel: true, screenshotProtection: true, user: { select: { username: true } } } } },
      });
      const addedMembers = (conversation?.members || []).filter(
        (m) => m.userId !== session.user.id && m.notifyLevel !== "none" && addedUsernames.includes(m.user.username.toLowerCase())
      );
      if (addedMembers.length > 0) {
        const addedIds = addedMembers.map((m) => m.userId);
        const [blocks, mutes, actor] = await Promise.all([
          prisma.block.findMany({
            where: { OR: [{ blockerId: session.user.id, blockedId: { in: addedIds } }, { blockerId: { in: addedIds }, blockedId: session.user.id }] },
            select: { blockerId: true, blockedId: true },
          }),
          prisma.mute.findMany({ where: { muterId: { in: addedIds }, mutedId: session.user.id }, select: { muterId: true } }),
          prisma.user.findUnique({
            where: { id: session.user.id },
            select: { id: true, username: true, displayName: true, avatarUrl: true, isVerified: true, isAdmin: true },
          }),
        ]);
        const excluded = new Set<string>(mutes.map((m) => m.muterId));
        for (const b of blocks) excluded.add(b.blockerId === session.user.id ? b.blockedId : b.blockerId);
        // 2026-12-16 連続スイープ 0741 #10: 編集で追加されたメンションも
        // 全体の「@メンション」設定 (notifyMentions) OFF の相手には送らない。
        const mentionAllowedIds = new Set(await filterNotifiable(addedIds, "mention"));
        for (const id of addedIds) if (!mentionAllowedIds.has(id)) excluded.add(id);
        // 2026-12-14 連続スイープ 2141 #5: 誰か1人でもONなら定型文。
        const senderScreenshot = (conversation?.members || []).some((m) => m.screenshotProtection);
        const targets = addedMembers.filter((m) => !excluded.has(m.userId));
        // 2026-12-16 日次 #9: 編集で追加されたメンションも DB 通知行を作る。
        if (targets.length > 0) {
          await prisma.notification.createMany({
            data: targets.map((m) => ({
              type: "group_message",
              recipientId: m.userId,
              actorId: session.user.id,
              entityId: params.id,
              messageId: params.msgId,
              contextLabel: conversation?.name || "グループ",
              preview: msg.expiresAt || senderScreenshot ? "新しいメッセージが届きました" : newContent.slice(0, 140),
            })),
          }).catch(() => {});
        }
        for (let ci = 0; ci < targets.length; ci += 100) {
          const chunk = targets.slice(ci, ci + 100);
          await Promise.all(
            chunk.map((m) =>
              pushNotification({
                recipientId: m.userId,
                type: "group_message",
                actorId: session.user.id,
                actor,
                entityId: params.id,
                messageId: params.msgId,
                contextLabel: conversation?.name || "グループ",
                preview: msg.expiresAt || m.screenshotProtection || senderScreenshot
                  ? "新しいメッセージが届きました"
                  : newContent.slice(0, 140),
                forceWebPush: true,
              })
            )
          );
        }
      }
    }
  } catch {
    // メンション通知の失敗で編集を失敗させない。
  }
  // 2026-11-29 2141 #1: ブロック相手がいる場合、部屋全体への emit では
  // 編集内容がブロック相手へ届いてしまうため、送信者＋ブロック関係の無い
  // メンバー各人の user:<id> 部屋へ送る（グループ送信 POST の
  // pushGroupMessage と同じ方式）。ブロック相手がいなければ従来通り
  // 部屋全体へ emit する。
  const { blockedIds, otherIds } = await getBlockedMemberIds(params.id, session.user.id);
  if (blockedIds.length > 0) {
    const blocked = new Set(blockedIds);
    const audience = [session.user.id, ...otherIds.filter((id) => !blocked.has(id))];
    try {
      const io = (global as any)._io;
      if (io) {
        for (const uid of audience) io.to(`user:${uid}`).emit("group:edited", { conversationId: params.id, message: view });
      }
    } catch (err) {
      console.error("[pushGroupMessageEdited] failed", err);
    }
  } else {
    // メンバー全員の開いている画面にも編集を即時反映する。
    pushGroupMessageEdited(params.id, view);
  }
  return NextResponse.json(view);
}

export async function DELETE(_: Request, context: { params: Promise<{ id: string; msgId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-11 連続スイープ 0941 #4: PATCH と同じ 10回/10秒のバケット (編集・削除の往復をまとめて制限)。
  if (isRateLimited(`group-msg-edit:${session.user.id}`, 10, 10_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }

  // 2026-11-22 1341 #15: 期限切れメッセージは削除できない（PATCH と同じ方式）。
  const msg = await prisma.groupMessage.findFirst({ where: { id: params.msgId, ...notExpiredWhere() } });
  if (!msg || msg.conversationId !== params.id) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  const member = await prisma.groupMember.findUnique({
    where: { conversationId_userId: { conversationId: params.id, userId: session.user.id } },
    select: { isAdmin: true },
  });
  if (!member) return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });
  // 2026-12-09 連続スイープ 2141 #3 [Low]: システムメッセージ（加入・退出・キック・
  // 名前変更・譲渡の履歴行）は削除できない。画面側はボタンを出さないが、API 直叩きで
  // 履歴を消せないようサーバー側でも止める。
  if (msg.isSystem) return NextResponse.json({ error: "システムメッセージは削除できません" }, { status: 403 });
  // 2026-12-12 連続スイープ 0541 グループ #1 [Med]: 削除できるのは送信者本人、
  // または管理人・オーナー (モデレーション) のみ。従来はメンバー確認だけで
  // senderId 照合が無く、一般メンバーが API 直叩きで他人のメッセージを消せた
  // (画面の削除ボタンは自分のメッセージのみ)。チャンネル削除 (投稿者・
  // MANAGE_MESSAGES・オーナー) やピン留め canPin (送信者・管理人・オーナー)
  // と同じ線引きにする。オーナーは譲渡直後 isAdmin でない場合があるため
  // creatorId も見る (ピン留めと同じ)。
  if (msg.senderId !== session.user.id && !member.isAdmin) {
    const conversation = await prisma.groupConversation.findUnique({
      where: { id: params.id },
      select: { creatorId: true },
    });
    if (conversation?.creatorId !== session.user.id) {
      return NextResponse.json({ error: "権限がありません" }, { status: 403 });
    }
  }
  // 2026-11-29 2141 #1: ブロック関係があっても削除は許可する。削除の
  // socket emit は msgId のみで内容を含まないため、ブロック相手へ編集
  // 内容が漏れる心配はない。

  // 2026-12-13 連続スイープ 0541 #29: 並走する削除で先に消えていると
  // delete が P2025 で 500 になっていた。deleteMany の件数で判定し、
  // 既に無い場合は添付削除・配信を重ねず 404 を返す (画面側は成功扱い)。
  // 2026-12-13 連続スイープ 2141 #27: 削除も権限条件付き deleteMany
  // にする (メンバーかつ送信者本人／管理人／オーナー・非システム・
  // 期限内)。キック・解任競合で権限を失った後の削除を単一文で弾く。
  const deleted = await prisma.groupMessage.deleteMany({
    where: {
      id: params.msgId,
      conversationId: params.id,
      isSystem: false,
      AND: [notExpiredWhere()],
      conversation: { members: { some: { userId: session.user.id } } },
      OR: [
        { senderId: session.user.id },
        { conversation: { creatorId: session.user.id } },
        { conversation: { members: { some: { userId: session.user.id, isAdmin: true } } } },
      ],
    },
  });
  if (deleted.count === 0) {
    const stillThere = await prisma.groupMessage.findFirst({
      where: { id: params.msgId, conversationId: params.id, AND: [notExpiredWhere()] },
      select: { id: true },
    });
    if (!stillThere) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
    return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  }
  // 2026-11-26 1341 #1 (Team C): DM 削除と同じく ImageKit 側の添付も消す
  // (imageUrl + images[]、ボイスは #voice 付き URL)。helper は throw せず
  // 失敗をログに残すため、ここで失敗しても DB 削除・応答は止めない。
  // 2026-12-16 連続スイープ 2141 #9: このメッセージへのメンション通知行
  // (group_message) も消す。残すと本文プレビューと死リンクが通知一覧に
  // 残り続ける。失敗しても削除自体は成立しているため握りつぶす
  // (通知一覧側の stale 掃除でも回収される)。
  try {
    const mentionNotifs = await prisma.notification.findMany({
      where: { type: "group_message", messageId: params.msgId },
      select: { recipientId: true },
    });
    if (mentionNotifs.length > 0) {
      await prisma.notification.deleteMany({ where: { type: "group_message", messageId: params.msgId } });
      notifyNotificationsRemoved(mentionNotifs.map((n) => n.recipientId));
    }
  } catch (e) {
    console.error("[group message delete] mention notification cleanup failed", e);
  }
  await deleteImageKitAttachments([msg.imageUrl, ...(msg.images ?? [])]);
  // メンバー全員の開いている画面からも即時消す。
  pushGroupMessageDeleted(params.id, params.msgId);
  return NextResponse.json({ ok: true });
}
