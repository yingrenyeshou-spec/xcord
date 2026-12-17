import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { requireAdminSession } from "@/lib/requireAdmin";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { pushNotification } from "@/lib/realtimeNotify";
import { logAudit } from "@/lib/auditLog";
import { isRateLimited } from "@/lib/rateLimit";
import { isSameOriginRequest } from "@/lib/sameOrigin";

// 管理者: パスワードリセット実行
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  // 2026-12-15 連続スイープ 0141 #2: /api/support は公開プレフィックスで
  // middleware の CSRF チェックを素通りするため、account-switch 系と同じく
  // 自前で同オリジン確認する (他人のパスワードリセット＋全セッション失効)。
  if (!isSameOriginRequest(req)) {
    return NextResponse.json({ error: "オリジンが一致しません" }, { status: 403 });
  }
  const params = await context.params;
  // C5: JWT クレームではなく DB の isAdmin を再確認する
  const session = await requireAdminSession();
  if (!session) return NextResponse.json({ error: "権限なし" }, { status: 403 });
  // 2026-12-11 連続スイープ 0141 #1: パスワードリセット＋全セッション失効は 5回/時まで (管理者セッション奪取時の締め出し連打を防ぐ)
  if (isRateLimited(`support-resolve:${session.user.id}`, 5, 60 * 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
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
  // 2026-12-17 日次 #2: 解決済みチケットで再リセットできないようにする。
  // ここは早期リターン用で、競合時の最終判定は下の原子的 claim が行う。
  if (ticket.status !== "open") {
    return NextResponse.json({ error: "このチケットは既に対応済みです" }, { status: 400 });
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
  // 2026-12-17 日次 #2: status="open" の原子的 claim を先に行い、claim に
  // 勝ったリクエストだけがパスワード変更・セッション失効を実行する
  // (同時 POST や解決済みチケットへの再 POST で二重リセットしない)。
  try {
    await prisma.$transaction(async (tx) => {
      const claimed = await tx.supportTicket.updateMany({
        where: { id: params.id, status: "open", kind: "password" },
        data: { status: "resolved", resolvedAt: new Date() },
      });
      if (claimed.count === 0) throw new Error("SUPPORT_TICKET_ALREADY_RESOLVED");
      await tx.user.update({ where: { id: user.id }, data: { passwordHash: hash } });
      await tx.loginSession.deleteMany({ where: { userId: user.id } });
      await tx.accountSwitchToken.deleteMany({ where: { userId: user.id } });
    });
  } catch (e: any) {
    if (e?.message === "SUPPORT_TICKET_ALREADY_RESOLVED") {
      return NextResponse.json({ error: "このチケットは既に対応済みです" }, { status: 400 });
    }
    throw e;
  }
  // 2026-12-10 日次 #1: サイト管理者の操作を監査ログに残す (serverId は NULL)。
  await logAudit({
    actorId: session.user.id,
    action: "admin.support.password_reset",
    targetType: "user",
    targetId: user.id,
    targetName: `@${user.username}`,
    details: { ticketId: ticket.id },
  });
  // 2026-12-10 日次 #7: 対象ユーザーへリセット実施をアプリ内通知する
  // (report_resolved と同型の通知行＋プッシュ。対象者が管理者をミュート／
  // ブロックしている場合は送らない。一時パスワード自体は通知に含めない
  // (C1: 平文パスワードは DB に保存しない)。通知の作成に失敗しても
  // リセット自体は成功しているため握りつぶして 500 にしない)。
  try {
    const preview = "管理者によりパスワードがリセットされました。一時パスワードはサポートの連絡先へお伝えします。";
    // 2026-12-16 連続スイープ 0741 #8: セキュリティ通知のため
    // 管理者ミュート/ブロック・全体通知トグルで消さない (常時通知)。
    {
      await prisma.notification.create({
        data: {
          type: "password_reset",
          recipientId: user.id,
          actorId: session.user.id,
          entityId: ticket.id,
          preview,
        },
      });
      await pushNotification({
        recipientId: user.id,
        type: "password_reset",
        actorId: session.user.id,
        entityId: ticket.id,
        preview,
      });
    }
  } catch (e) {
    console.error("[support/resolve] failed to notify user", e);
  }
  return NextResponse.json({ ok: true });
}
