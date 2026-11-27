import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { decrypt, encrypt } from "@/lib/dmCrypto";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { dmCreateSchema } from "@/lib/validation";
import { notExpiredWhere } from "@/lib/dmPrivacy";
import { pushGroupMessageDeleted, pushGroupMessageEdited } from "@/lib/realtimeNotify";
import { deleteImageKitAttachments } from "@/lib/imagekit-server";
import { isRateLimited } from "@/lib/rateLimit";

// D-P1-1: 送信・リアクション・既読と同じメンバー確認。キック／退出した
// 元メンバーが自分の過去メッセージを書き換え・削除できないようにする。
async function ensureMember(conversationId: string, userId: string) {
  const member = await prisma.groupMember.findUnique({ where: { conversationId_userId: { conversationId, userId } } });
  return !!member;
}

// 2026-11-22 1341 #14: 編集・削除が他のメンバーへライブ配信されるため、
// 送信者と他のメンバーの間にブロック関係があれば止める（DM の編集・削除と
// 同じ双方向確認。グループ送信 POST は通知・未読だけ抑制しているが、編集・
// 削除は部屋全体へ無条件 emit されるため、保存自体を 403 で止める方式）。
async function ensureNoBlockWithMembers(conversationId: string, userId: string) {
  const others = await prisma.groupMember.findMany({
    where: { conversationId, userId: { not: userId } },
    select: { userId: true },
  });
  if (others.length === 0) return false;
  const otherIds = others.map((m) => m.userId);
  const block = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: userId, blockedId: { in: otherIds } },
        { blockerId: { in: otherIds }, blockedId: userId },
      ],
    },
    select: { id: true },
  });
  return !!block;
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
  // 2026-11-22 1341 #14: 他のメンバーとのブロック関係があれば編集できない。
  if (await ensureNoBlockWithMembers(params.id, session.user.id)) return NextResponse.json({ error: "ブロック関係のため編集できません" }, { status: 403 });

  let raw;
  try {
    raw = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (raw === null) return NextResponse.json({ error: "JSONが不正です" }, { status: 400 });
  // DM の作成・編集と同じ dmCreateSchema で検証する (制御文字チェック付き)。
  // 編集経由で制御文字入りの本文を保存できないようにする。
  const parsed = dmCreateSchema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: "入力内容が不正です" }, { status: 400 });
  const content = parsed.data.content;
  // 2026-11-24 1341 #9: 本文だけ空にする編集は、元メッセージに画像が残る
  // 場合に許可する (POST は content 空＋images 可なのに PATCH は不可だった)。
  // 画像も本文も無い状態になる編集は引き続き 400。
  const hasImages = (msg.images?.length ?? 0) > 0;
  if (!content.trim() && !hasImages) return NextResponse.json({ error: "内容が空です" }, { status: 400 });
  const newContent = content.trim() ? content : "";

  const updated = await prisma.groupMessage.update({
    where: { id: params.msgId },
    data: { content: newContent ? encrypt(newContent) : newContent, editedAt: new Date() },
  });
  const view = { ...updated, content: decrypt(updated.content) };
  // メンバー全員の開いている画面にも編集を即時反映する。
  pushGroupMessageEdited(params.id, view);
  return NextResponse.json(view);
}

export async function DELETE(_: Request, context: { params: Promise<{ id: string; msgId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  // 2026-11-22 1341 #15: 期限切れメッセージは削除できない（PATCH と同じ方式）。
  const msg = await prisma.groupMessage.findFirst({ where: { id: params.msgId, ...notExpiredWhere() } });
  if (!msg || msg.conversationId !== params.id) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (!(await ensureMember(params.id, session.user.id))) return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });
  if (msg.senderId !== session.user.id) return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  // 2026-11-22 1341 #14: 他のメンバーとのブロック関係があれば削除できない。
  if (await ensureNoBlockWithMembers(params.id, session.user.id)) return NextResponse.json({ error: "ブロック関係のため削除できません" }, { status: 403 });

  await prisma.groupMessage.delete({ where: { id: params.msgId } });
  // 2026-11-26 1341 #1 (Team C): DM 削除と同じく ImageKit 側の添付も消す
  // (imageUrl + images[]、ボイスは #voice 付き URL)。helper は throw せず
  // 失敗をログに残すため、ここで失敗しても DB 削除・応答は止めない。
  await deleteImageKitAttachments([msg.imageUrl, ...(msg.images ?? [])]);
  // メンバー全員の開いている画面からも即時消す。
  pushGroupMessageDeleted(params.id, params.msgId);
  return NextResponse.json({ ok: true });
}
