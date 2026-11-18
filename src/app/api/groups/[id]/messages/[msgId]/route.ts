import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { decrypt, encrypt } from "@/lib/dmCrypto";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { dmCreateSchema } from "@/lib/validation";
import { pushGroupMessageDeleted, pushGroupMessageEdited } from "@/lib/realtimeNotify";

// D-P1-1: 送信・リアクション・既読と同じメンバー確認。キック／退出した
// 元メンバーが自分の過去メッセージを書き換え・削除できないようにする。
async function ensureMember(conversationId: string, userId: string) {
  const member = await prisma.groupMember.findUnique({ where: { conversationId_userId: { conversationId, userId } } });
  return !!member;
}

export async function PATCH(req: Request, context: { params: Promise<{ id: string; msgId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const msg = await prisma.groupMessage.findUnique({ where: { id: params.msgId } });
  if (!msg || msg.conversationId !== params.id) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (!(await ensureMember(params.id, session.user.id))) return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });
  if (msg.senderId !== session.user.id) return NextResponse.json({ error: "権限がありません" }, { status: 403 });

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
  if (!content.trim()) return NextResponse.json({ error: "内容が空です" }, { status: 400 });

  const updated = await prisma.groupMessage.update({
    where: { id: params.msgId },
    data: { content: encrypt(content), editedAt: new Date() },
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

  const msg = await prisma.groupMessage.findUnique({ where: { id: params.msgId } });
  if (!msg || msg.conversationId !== params.id) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (!(await ensureMember(params.id, session.user.id))) return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });
  if (msg.senderId !== session.user.id) return NextResponse.json({ error: "権限がありません" }, { status: 403 });

  await prisma.groupMessage.delete({ where: { id: params.msgId } });
  // メンバー全員の開いている画面からも即時消す。
  pushGroupMessageDeleted(params.id, params.msgId);
  return NextResponse.json({ ok: true });
}
