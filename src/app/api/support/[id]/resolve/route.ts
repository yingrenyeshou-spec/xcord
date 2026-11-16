import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { requireAdminSession } from "@/lib/requireAdmin";
import { parseJsonBody } from "@/lib/safeJson";

// 管理者: パスワードリセット実行
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  // C5: JWT クレームではなく DB の isAdmin を再確認する
  if (!(await requireAdminSession())) return NextResponse.json({ error: "権限なし" }, { status: 403 });
  const body: any = await parseJsonBody(req);
  if (!body) return NextResponse.json({ error: "リクエストの形式が不正です" }, { status: 400 });
  const newPassword = String(body.newPassword || "");
  if (newPassword.length < 6) return NextResponse.json({ error: "6文字以上" }, { status: 400 });

  const ticket = await prisma.supportTicket.findUnique({ where: { id: params.id } });
  if (!ticket) return NextResponse.json({ error: "見つかりません" }, { status: 404 });

  const user = ticket.userId
    ? await prisma.user.findUnique({ where: { id: ticket.userId } })
    : await prisma.user.findUnique({ where: { username: ticket.username } });
  if (!user) return NextResponse.json({ error: "ユーザーが存在しません" }, { status: 404 });

  const hash = await bcrypt.hash(newPassword, 10);
  await prisma.user.update({ where: { id: user.id }, data: { passwordHash: hash } });
  // C1: 平文パスワードは DB に保存しない・レスポンスでも返さない。
  // ハッシュのみをユーザー行に書き、チケットは解決済みにする。
  // 入力した一時パスワードは管理者の画面にしか存在しないため、管理者が
  // ユーザーへ別経路 (連絡先情報に記載の手段) で伝える。
  await prisma.supportTicket.update({
    where: { id: params.id },
    data: { status: "resolved", resolvedAt: new Date() },
  });
  return NextResponse.json({ ok: true });
}
