import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { checkRateLimited } from "@/lib/rateLimitRedis";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { isSupportFormKind } from "@/lib/supportReport";

// パスワード復旧問い合わせ送信(未ログインでもOK)
// + バグ報告・要望・問い合わせフォーム送信 (設定の「サポート」タブから)。
// kind が bug/feature/inquiry のときはタイトル必須・再現手順は任意。
// パスワード類の項目は受け取らないし保存しない (SupportTicket.newPassword 問題の再発防止)。
export async function POST(req: Request) {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  // C6: 未認証で投稿できるスパム経路だったため制限を追加する。
  // ユーザー名は任意の文字列なので IP 単位で制限する。
  if (await checkRateLimited(`support:create:ip:${ip}`, 5, 60 * 60_000)) {
    return NextResponse.json({ error: "問い合わせの送信回数が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }
  let body: any;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (!body) return NextResponse.json({ error: "リクエストの形式が不正です" }, { status: 400 });
  const kind = isSupportFormKind(body.kind) ? body.kind : "password";
  const title = String(body.title || "").trim().slice(0, 100);
  const steps = String(body.steps || "").slice(0, 2000);
  // 新種別は内容を長めに (3000字)。パスワード復旧は従来通り 1000字。
  const reason = String(body.reason || "").slice(0, kind === "password" ? 1000 : 3000);
  const contactInfo = String(body.contactInfo || "").slice(0, 200);
  if (kind !== "password" && (!title || !reason)) {
    return NextResponse.json({ error: "タイトルと内容は必須です" }, { status: 400 });
  }
  // ログイン中はセッションのユーザー名を優先する (他人名義の投稿を防ぐ)。
  // 未ログインのパスワード復旧は従来通り、入力されたユーザー名を使う。
  const session = await getServerSession(authOptions);
  let username = "";
  let sessionUserId: string | null = null;
  if (session?.user?.id) {
    const me = await prisma.user.findUnique({ where: { id: session.user.id }, select: { id: true, username: true } });
    if (me) { username = me.username; sessionUserId = me.id; }
  }
  if (!username) username = String(body.username || "").toLowerCase().trim().slice(0, 30);
  if (!username || !reason) return NextResponse.json({ error: "必須項目が不足" }, { status: 400 });

  const user = sessionUserId
    ? { id: sessionUserId }
    : await prisma.user.findUnique({ where: { username } });
  const ticket = await prisma.supportTicket.create({
    data: { username, contactInfo, reason, userId: user?.id || null, status: "open", kind, title, steps },
  });
  return NextResponse.json({ ok: true, ticketId: ticket.id });
}

// 管理者用: チケット一覧
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "権限なし" }, { status: 403 });
  // C5: JWT クレームではなく DB の isAdmin を再確認する。C1: 平文パスワードは
  // DB にも返さない (カラムは NULL 化済みで Prisma からは読めない)。
  const admin = await prisma.user.findUnique({ where: { id: session.user.id }, select: { isAdmin: true } });
  if (!admin?.isAdmin) return NextResponse.json({ error: "権限なし" }, { status: 403 });
  const tickets = await prisma.supportTicket.findMany({ orderBy: { createdAt: "desc" } });
  return NextResponse.json(tickets);
}
