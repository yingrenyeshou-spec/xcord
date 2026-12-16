import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { decrypt, encrypt } from "@/lib/dmCrypto";
import { notExpiredWhere } from "@/lib/dmPrivacy";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { dmPrivateCreateSchema } from "@/lib/validation";
import { pushDmMessageDeleted, pushDmMessageEdited } from "@/lib/realtimeNotify";
import { deleteImageKitAttachments } from "@/lib/imagekit-server";
import { isRateLimited } from "@/lib/rateLimit";
import { hasActiveTimeout } from "@/lib/timeout";
import { cancelledHiddenPartnerIds, declinedHiddenPartnerIds, dmInteractionAllowed } from "@/lib/dmRequests";

// 2026-12-07 連続スイープ 0541 #3: 却下済み（declined-hidden）の会話では
// 編集・削除できない。履歴 GET と同じく、自分が相手をフォロー中なら申請
// 不要のため除外する（dm/[userId]/route.ts の followsSender と同じ判定）。
// declinedHiddenPartnerIds は両方向の却下行を見る。却下状態が漏れないよう
// 404 で返す。メッセージの相手は sender（自分）側から見た receiverId。
async function assertNotDeclinedHidden(me: string, partnerId: string) {
  // 2026-12-14 連続スイープ 1341 #29: 取消はフォロー例外なしで
  // 先に判定する (履歴403でも編集・削除が成功していた)。
  const cancelledHidden = await cancelledHiddenPartnerIds(me);
  if (cancelledHidden.includes(partnerId)) return true;
  const [declinedHidden, followsSender] = await Promise.all([
    declinedHiddenPartnerIds(me),
    prisma.follow.findUnique({
      where: { followerId_followingId: { followerId: me, followingId: partnerId } },
      select: { followerId: true },
    }),
  ]);
  return declinedHidden.includes(partnerId) && !followsSender;
}

export async function PATCH(req: Request, context: { params: Promise<{ msgId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  // 2026-11-27 連続スイープ #22: 作成と同じスロットル (10回/10秒) を編集にも付ける。
  if (isRateLimited(`dm-msg-edit:${session.user.id}`, 10, 10_000)) {
    return NextResponse.json({ error: "メッセージの編集間隔が短すぎます" }, { status: 429 });
  }

  // 2026-11-22 05:41 #2: 期限切れメッセージは編集できない。findUnique は
  // where に一意キーしか取れないため findFirst に変え、notExpiredWhere()
  // を付ける (送信 POST の返信先チェック・around 取得と同じ方式)。
  // 期限切れなら 404 になり、相手の開いた画面に残っている期限切れ文言を
  // 新しい内容へ差し替えるすり抜けを防ぐ。
  const msg = await prisma.directMessage.findFirst({ where: { id: params.msgId, ...notExpiredWhere() } });
  if (!msg) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (msg.senderId !== session.user.id) return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  // 2026-12-07 連続スイープ 0541 #2: タイムアウト中は編集もできない
  // (グループ編集・DM送信と同じゲート。従来は送信だけブロックされ、編集は
  // 素通りだった)。削除は自分の内容の整理なのでゲートを入れない。
  if (await hasActiveTimeout(session.user.id)) {
    return NextResponse.json({ error: "タイムアウト中はメッセージを編集できません" }, { status: 403 });
  }
  // 2026-11-21 21:41 #1: ブロック関係がある相手のDMは編集できない。
  // DM送信 POST・リアクションと同じ双方向ブロック確認。編集を保存前に
  // 403 で止める方式を選んだ (pushDmMessageEdited 側のゲート追加では、
  // 編集内容がDBに残りブロック解除後に見えてしまうため。保存させない方が
  // 送信・リアクションと挙動が一致し、ライブ配信経路のすり抜けも起きない)。
  const block = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: session.user.id, blockedId: msg.receiverId },
        { blockerId: msg.receiverId, blockedId: session.user.id },
      ],
    },
    select: { id: true },
  });
  if (block) return NextResponse.json({ error: "ブロック関係のため編集できません" }, { status: 403 });
  // 2026-12-07 連続スイープ 0541 #3: 却下済みの会話では編集できない。
  if (await assertNotDeclinedHidden(session.user.id, msg.receiverId)) {
    return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  }
  // 2026-12-16 日次 #7: フォロー解除後は旧メッセージの編集で新規本文を
  // 読ませられない (ライブ配信ゲートと同条件で保存前に止める)。
  if (!(await dmInteractionAllowed(session.user.id, msg.receiverId))) {
    return NextResponse.json({ error: "メッセージ申請の承認が必要です" }, { status: 403 });
  }

  let raw;
  try {
    raw = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (raw === null) return NextResponse.json({ error: "JSONが不正です" }, { status: 400 });
  // 作成時と同じ dmPrivateCreateSchema で検証する (制御文字チェック付き)。
  // 編集経由で制御文字入りの本文を保存できないようにする。
  const parsed = dmPrivateCreateSchema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: "入力内容が不正です" }, { status: 400 });
  const content = parsed.data.content;
  if (!content.trim()) return NextResponse.json({ error: "内容が空です" }, { status: 400 });

  let updated;
  try {
    updated = await prisma.directMessage.update({
      where: { id: params.msgId },
      data: { content: encrypt(content), editedAt: new Date() },
    });
  } catch (e: any) {
    // 2026-12-13 連続スイープ 0541 #29: 確認後に削除・期限切れ削除
    // された行への update は P2025 になる。未処理 500 にせず 404。
    if (e?.code === "P2025") return NextResponse.json({ error: "見つかりません" }, { status: 404 });
    throw e;
  }
  const view = { ...updated, content: decrypt(updated.content) };
  // 相手の開いている画面にも編集を即時反映する。
  pushDmMessageEdited(view);
  return NextResponse.json(view);
}

export async function DELETE(_: Request, context: { params: Promise<{ msgId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  // 2026-12-07 連続スイープ 0541 #5: PATCH と同じ 10回/10秒を削除にも付ける。
  // 従来は制限が無く、自分の DM 履歴をスクリプトで全速力で消せた（削除は
  // 相手の履歴も消すハードデリートのため）。
  if (isRateLimited(`dm-msg-delete:${session.user.id}`, 10, 10_000)) {
    return NextResponse.json({ error: "メッセージの削除間隔が短すぎます" }, { status: 429 });
  }

  // 2026-11-23 1341 #7: DELETE にも PATCH と同じ期限フィルタを付ける。
  // 従来は素の findUnique だったため、API 直叩きで期限切れ (画面上は既に
  // 消えている) メッセージを削除でき、dm:deleted が相手画面へ配信された。
  const msg = await prisma.directMessage.findFirst({ where: { id: params.msgId, ...notExpiredWhere() } });
  if (!msg) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (msg.senderId !== session.user.id) return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  // 2026-11-22 05:41 #4: DELETE にも PATCH と同じ双方向ブロック確認を入れる。
  // 無いとブロックされた側が自分のメッセージを消す操作が、ブロックした側の
  // 開いている画面へ dm:deleted でライブ配信されてしまう (編集が 403 で
  // 止まるのと挙動が不一致だった)。削除自体は自分のメッセージの整理だが、
  // 配信を伴う操作のため PATCH・リアクション・送信と揃える。
  const block = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: session.user.id, blockedId: msg.receiverId },
        { blockerId: msg.receiverId, blockedId: session.user.id },
      ],
    },
    select: { id: true },
  });
  if (block) return NextResponse.json({ error: "ブロック関係のため削除できません" }, { status: 403 });
  // 2026-12-07 連続スイープ 0541 #3: 却下済みの会話では削除できない。
  if (await assertNotDeclinedHidden(session.user.id, msg.receiverId)) {
    return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  }

  try {
    await prisma.directMessage.delete({ where: { id: params.msgId } });
  } catch (e: any) {
    // 2026-12-13 連続スイープ 0541 #29: 確認後に他端末・期限切れ
    // 削除で消えた行への delete は P2025。既に無いものとして 404
    // (クライアントは削除の 404 を成功扱いにする)。
    if (e?.code === "P2025") return NextResponse.json({ error: "見つかりません" }, { status: 404 });
    throw e;
  }
  // 2026-11-26 1341 #1 (Team C): DB 行だけでなく ImageKit 側の添付
  // (imageUrl + images[]、ボイスは #voice 付き URL) も消す。消える
  // メッセージの約束が添付にも及ぶようにする。削除 helper は throw せず
  // 失敗をログに残すため、ここで失敗しても DB 削除・応答は止めない。
  await deleteImageKitAttachments([msg.imageUrl, ...(msg.images ?? [])]);
  // 相手の開いている画面からも即時消す。
  // 2026-12-13 1341 #3: 取消・却下前の分の削除通知を相手へ出さない
  // ため、メッセージの作成時刻も渡す。
  pushDmMessageDeleted(msg.senderId, msg.receiverId, params.msgId, msg.createdAt);
  return NextResponse.json({ ok: true });
}
