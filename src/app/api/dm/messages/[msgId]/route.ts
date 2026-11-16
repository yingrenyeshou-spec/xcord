import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { decrypt, encrypt } from "@/lib/dmCrypto";
import { parseJsonBody } from "@/lib/safeJson";
import { dmCreateSchema } from "@/lib/validation";
import { pushDmMessageDeleted, pushDmMessageEdited } from "@/lib/realtimeNotify";

export async function PATCH(req: Request, context: { params: Promise<{ msgId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const msg = await prisma.directMessage.findUnique({ where: { id: params.msgId } });
  if (!msg) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (msg.senderId !== session.user.id) return NextResponse.json({ error: "権限がありません" }, { status: 403 });

  const raw = await parseJsonBody(req);
  if (raw === null) return NextResponse.json({ error: "JSONが不正です" }, { status: 400 });
  // 作成時と同じ dmCreateSchema で検証する (制御文字チェック付き)。
  // 編集経由で制御文字入りの本文を保存できないようにする。
  const parsed = dmCreateSchema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: "入力内容が不正です" }, { status: 400 });
  const content = parsed.data.content;
  if (!content.trim()) return NextResponse.json({ error: "内容が空です" }, { status: 400 });

  const updated = await prisma.directMessage.update({
    where: { id: params.msgId },
    data: { content: encrypt(content), editedAt: new Date() },
  });
  const view = { ...updated, content: decrypt(updated.content) };
  // 相手の開いている画面にも編集を即時反映する。
  pushDmMessageEdited(view);
  return NextResponse.json(view);
}

export async function DELETE(_: Request, context: { params: Promise<{ msgId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const msg = await prisma.directMessage.findUnique({ where: { id: params.msgId } });
  if (!msg) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (msg.senderId !== session.user.id) return NextResponse.json({ error: "権限がありません" }, { status: 403 });

  await prisma.directMessage.delete({ where: { id: params.msgId } });
  // 相手の開いている画面からも即時消す。
  pushDmMessageDeleted(msg.senderId, msg.receiverId, params.msgId);
  return NextResponse.json({ ok: true });
}
