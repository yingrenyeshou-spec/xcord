import { getClientIp } from "@/lib/clientIp";
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { checkRateLimited } from "@/lib/rateLimitRedis";
import { isRateLimited } from "@/lib/rateLimit";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { safeText } from "@/lib/validation";
import { isSupportFormKind } from "@/lib/supportReport";

// パスワード復旧問い合わせ送信(未ログインでもOK)
// + バグ報告・要望・問い合わせフォーム送信 (設定の「サポート」タブから)。
// kind が bug/feature/inquiry のときはタイトル必須・再現手順は任意。
// パスワード類の項目は受け取らないし保存しない (SupportTicket.newPassword 問題の再発防止)。
export async function POST(req: Request) {
  const ip = getClientIp(req.headers);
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
  // 2026-11-27 0941 #7: 4項目は未認証でも投稿でき管理者画面に表示されるため、
  // 各項目の既存の長さ上限に合わせた safeText(N) で制御文字を弾く
  // (空文字は任意項目のため素通りさせ、入っている場合だけ検証する)。
  const isCleanText = (v: string, max: number) => v === "" || safeText(max).safeParse(v).success;
  if (
    !isCleanText(title, 100) ||
    !isCleanText(steps, 2000) ||
    !isCleanText(reason, kind === "password" ? 1000 : 3000) ||
    !isCleanText(contactInfo, 200)
  ) {
    return NextResponse.json({ error: "制御文字は使用できません" }, { status: 400 });
  }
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
export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "権限なし" }, { status: 403 });
  // C5: JWT クレームではなく DB の isAdmin を再確認する。C1: 平文パスワードは
  // DB にも返さない (カラムは NULL 化済みで Prisma からは読めない)。
  const admin = await prisma.user.findUnique({ where: { id: session.user.id }, select: { isAdmin: true } });
  if (!admin?.isAdmin) return NextResponse.json({ error: "権限なし" }, { status: 403 });
  // 2026-12-07 blitz 1741 #3: 件数上限も回数制限も無かった。admin/reports
  // と同じく take: 50 と 30回/分にする。
  if (isRateLimited(`support:list:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  // 2026-12-10 日次 #6: take: 50 の無言打ち切りをやめ、更新ノートと同じ
  // カーソル式ページングにする (管理画面の「もっと見る」で辿る)。
  const cursor = new URL(req.url).searchParams.get("cursor") || undefined;
  // 2026-11-27 連続スイープ #18 と同じく、存在しない cursor は P2025 を
  // 400 に変換する (更新ノート GET と同型)。
  let tickets;
  try {
    tickets = await prisma.supportTicket.findMany({
      orderBy: { createdAt: "desc" },
      take: 50,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
  } catch (e: any) {
    if (e?.code === "P2025") return NextResponse.json({ error: "指定されたカーソルが見つかりません" }, { status: 400 });
    throw e;
  }
  const nextCursor = tickets.length === 50 ? tickets[tickets.length - 1].id : null;
  return NextResponse.json({ tickets, nextCursor });
}
