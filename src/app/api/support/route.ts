import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { checkRateLimited } from "@/lib/rateLimitRedis";
import { parseJsonBody } from "@/lib/safeJson";

// パスワード復旧問い合わせ送信(未ログインでもOK)
export async function POST(req: Request) {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  // C6: 未認証で投稿できるスパム経路だったため制限を追加する。
  // ユーザー名は任意の文字列なので IP 単位で制限する。
  if (await checkRateLimited(`support:create:ip:${ip}`, 5, 60 * 60_000)) {
    return NextResponse.json({ error: "問い合わせの送信回数が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }
  const body: any = await parseJsonBody(req);
  if (!body) return NextResponse.json({ error: "リクエストの形式が不正です" }, { status: 400 });
  // ユーザー名は 3〜24 文字の慣例に合わせ、30 文字で切る。
  const username = String(body.username || "").toLowerCase().trim().slice(0, 30);
  const contactInfo = String(body.contactInfo || "").slice(0, 200);
  const reason = String(body.reason || "").slice(0, 1000);
  if (!username || !reason) return NextResponse.json({ error: "必須項目が不足" }, { status: 400 });

  const user = await prisma.user.findUnique({ where: { username } });
  const ticket = await prisma.supportTicket.create({
    data: { username, contactInfo, reason, userId: user?.id || null, status: "open" },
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
