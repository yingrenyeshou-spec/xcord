import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { requireAdminSession } from "@/lib/requireAdmin";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";

// 管理者: パスワードリセット実行
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  // C5: JWT クレームではなく DB の isAdmin を再確認する
  if (!(await requireAdminSession())) return NextResponse.json({ error: "権限なし" }, { status: 403 });
  let body: any;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (!body) return NextResponse.json({ error: "リクエストの形式が不正です" }, { status: 400 });
  const newPassword = String(body.newPassword || "");
  if (newPassword.length < 6) return NextResponse.json({ error: "6文字以上" }, { status: 400 });
  // 2026-11-27 連続スイープ #19: bcrypt は 72バイトで黙って切り捨てるため、
  // それを超える一時パスワードは末尾が実質無意味になる。72バイト以内に制限する。
  if (Buffer.byteLength(newPassword, "utf8") > 72) return NextResponse.json({ error: "パスワードは72バイト以内で入力してください" }, { status: 400 });

  const ticket = await prisma.supportTicket.findUnique({ where: { id: params.id } });
  if (!ticket) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  // 2026-11-26 日次 #5: パスワード復旧チケット以外ではパスワードを書き換えない
  // (バグ報告・要望・問い合わせチケット経由の API 直叩きによる書き換えを防ぐ)。
  if (ticket.kind !== "password") {
    return NextResponse.json({ error: "パスワード復旧チケットではありません" }, { status: 400 });
  }

  const user = ticket.userId
    ? await prisma.user.findUnique({ where: { id: ticket.userId } })
    : await prisma.user.findUnique({ where: { username: ticket.username } });
  if (!user) return NextResponse.json({ error: "ユーザーが存在しません" }, { status: 404 });

  const hash = await bcrypt.hash(newPassword, 10);
  // 2026-11-26 日次 #1: リセット時にそのユーザーのログインセッションと
  // アカウント切替トークンをすべて無効化する (11-19 #11 の自分のパスワード
  // 変更時と同じ処理。管理者による復旧では残す「現セッション」が無いため全削除。
  // JWT は 30 日有効だが session コールバックが LoginSession の存在を確認する
  // ため、削除されたセッションの JWT は API で 401 になる)。
  // C1: 平文パスワードは DB に保存しない・レスポンスでも返さない。
  // ハッシュのみをユーザー行に書き、チケットは解決済みにする。
  // 入力した一時パスワードは管理者の画面にしか存在しないため、管理者が
  // ユーザーへ別経路 (連絡先情報に記載の手段) で伝える。
  await prisma.$transaction([
    prisma.user.update({ where: { id: user.id }, data: { passwordHash: hash } }),
    prisma.loginSession.deleteMany({ where: { userId: user.id } }),
    prisma.accountSwitchToken.deleteMany({ where: { userId: user.id } }),
    prisma.supportTicket.update({
      where: { id: params.id },
      data: { status: "resolved", resolvedAt: new Date() },
    }),
  ]);
  return NextResponse.json({ ok: true });
}
