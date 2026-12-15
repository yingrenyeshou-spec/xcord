import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { generateAvailableInviteCode } from "@/lib/server-invites";
import { isReservedTopLevelPath } from "@/lib/reserved-paths";
import { checkRateLimited } from "@/lib/rateLimitRedis";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { prismaErrorResponse } from "@/lib/apiErrors";
import { logAudit } from "@/lib/auditLog";

export async function GET(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: "未認証" }, { status: 401 });
  }

  const server = await prisma.server.findUnique({
    where: { id: params.id },
    select: {
      ownerId: true,
      inviteCode: true,
      isPublic: true,
      members: {
        where: { userId: session.user.id },
        select: { id: true },
      },
    },
  });

  if (!server) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (server.members.length === 0) {
    return NextResponse.json({ error: "このサーバーのメンバーではありません" }, { status: 403 });
  }

  return NextResponse.json({
    code: server.inviteCode,
    isPublic: server.isPublic,
    isOwner: server.ownerId === session.user.id,
  });
}

export async function POST(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: "未認証" }, { status: 401 });
  }

  const server = await prisma.server.findUnique({
    where: { id: params.id },
    select: { ownerId: true },
  });
  if (!server) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (server.ownerId !== session.user.id) {
    return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  }

  // C6: 招待リンクの再生成にも制限を付ける (オーナー単位 10 回/時)
  if (await checkRateLimited(`invite:regenerate:user:${session.user.id}`, 10, 60 * 60_000)) {
    return NextResponse.json({ error: "招待リンクの再生成回数が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }

  const inviteCode = await generateAvailableInviteCode();
  await prisma.server.update({
    where: { id: params.id },
    data: { inviteCode },
  });
  // 新しいコード自体は監査ログに残さない (再生成した事実だけ)。
  await logAudit({ serverId: params.id, actorId: session.user.id, action: "invite.regenerate", targetType: "server", targetId: params.id });

  return NextResponse.json({ code: inviteCode });
}

// カスタム招待リンク(いわゆるバニティURL)。本家Discordではサーバーブーストレベル3の
// 特典だが、このアプリではNitro相当の機能を全員に無料開放する方針のため、
// オーナーであれば誰でも設定できるようにしている。
const VANITY_CODE_RE = /^[a-zA-Z0-9-]{3,32}$/;

export async function PATCH(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: "未認証" }, { status: 401 });
  }

  const server = await prisma.server.findUnique({
    where: { id: params.id },
    select: { ownerId: true },
  });
  if (!server) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (server.ownerId !== session.user.id) {
    return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  }

  if (await checkRateLimited(`invite:vanity:user:${session.user.id}`, 10, 60 * 60_000)) {
    return NextResponse.json({ error: "招待リンクの変更回数が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }

  let body: any;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (!body) return NextResponse.json({ error: "リクエストの形式が不正です" }, { status: 400 });
  // code が present で文字列でない場合（code: 123 など）は String() で "123" に
  // 強制せず 400 にする。未指定・空文字は従来通り下の VANITY_CODE_RE の 400 になる。
  if (body.code !== undefined && typeof body.code !== "string") {
    return NextResponse.json({ error: "招待コードは文字列で指定してください" }, { status: 400 });
  }
  const code = String(body.code || "").trim();
  if (!VANITY_CODE_RE.test(code)) {
    return NextResponse.json({ error: "招待コードは英数字とハイフンで3〜32文字にしてください" }, { status: 400 });
  }
  if (isReservedTopLevelPath(code)) {
    return NextResponse.json({ error: "このコードは予約されているため使用できません" }, { status: 400 });
  }

  const existing = await prisma.server.findUnique({ where: { inviteCode: code }, select: { id: true } });
  if (existing && existing.id !== params.id) {
    return NextResponse.json({ error: "このコードは既に使われています" }, { status: 400 });
  }
  // 2026-12-15 日次 低優先: 期限付き招待コード (ServerInvite) との衝突も見る。
  // 解決側は ServerInvite を先に引くため、衝突するとバニティリンクが
  // 別サーバーの招待として解決されてしまう。
  const existingExtra = await prisma.serverInvite.findUnique({ where: { code }, select: { id: true } });
  if (existingExtra) {
    return NextResponse.json({ error: "このコードは既に使われています" }, { status: 400 });
  }

  // #42: 同時設定の競合で P2002 が 500 にならないよう 409 に変換する。
  try {
    await prisma.server.update({ where: { id: params.id }, data: { inviteCode: code } });
  } catch (err) {
    return prismaErrorResponse(err, "invite:vanity");
  }
  await logAudit({ serverId: params.id, actorId: session.user.id, action: "invite.vanity", targetType: "server", targetId: params.id, targetName: code });
  return NextResponse.json({ code });
}
