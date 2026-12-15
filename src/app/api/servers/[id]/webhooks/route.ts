import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { randomBytes, createHash } from "crypto";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { hasServerPermission } from "@/lib/permissions";
import { isAllowedPostImageUrl } from "@/lib/imagekitUrl";
import { isRateLimited } from "@/lib/rateLimit";
import { safeText } from "@/lib/validation";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { logAudit } from "@/lib/auditLog";

// Webhook の管理（B-12）。作成・一覧・削除はサーバーオーナーまたは
// MANAGE_CHANNELS 権限のメンバーだけ。1サーバー最大10個。
const MAX_WEBHOOKS_PER_SERVER = 10;

async function ensureCanManage(serverId: string, userId: string) {
  const server = await prisma.server.findUnique({ where: { id: serverId } });
  if (!server) return { ok: false as const, status: 404, error: "見つかりません" };
  if (server.ownerId === userId) return { ok: true as const };
  const member = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId, serverId } },
    include: { roles: { include: { role: true } } },
  });
  const roles = member?.roles.map((r) => r.role) || [];
  if (!hasServerPermission("MANAGE_CHANNELS", { isOwner: false, roles })) {
    return { ok: false as const, status: 403, error: "権限がありません" };
  }
  return { ok: true as const };
}

export async function GET(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const check = await ensureCanManage(params.id, session.user.id);
  if (!check.ok) return NextResponse.json({ error: check.error }, { status: check.status });
  const webhooks = await prisma.webhook.findMany({
    where: { serverId: params.id },
    orderBy: { createdAt: "asc" },
    include: {
      channel: { select: { id: true, name: true, type: true } },
      creator: { select: { id: true, username: true, displayName: true } },
    },
  });
  // 注意: token は一覧では返さない。平文は作成時のレスポンスでのみ返す
  // (tokenHash も返さない)。URL は作成直後に表示されたものを使うこと。
  return NextResponse.json(webhooks.map((w) => ({
    id: w.id,
    name: w.name,
    avatarUrl: w.avatarUrl,
    channelId: w.channelId,
    channel: w.channel,
    creator: w.creator,
    createdAt: w.createdAt,
  })));
}

export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const check = await ensureCanManage(params.id, session.user.id);
  if (!check.ok) return NextResponse.json({ error: check.error }, { status: check.status });
  // 2026-12-08 連続スイープ 0141 #11: 作成→削除→作成のループで DB 行の
  // 作成・削除を回せた。カテゴリ作成と同じユーザー単位 10回/分で制限する。
  if (isRateLimited(`webhook:create:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "Webhook の作成回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  // 2026-12-15 連続スイープ 0141 #1: 生 req.json() を parseJsonBody に寄せる (1MB 上限・413。
  // チャンク転送でも上限が効く)。不正 JSON・空ボディは従来通り {} 扱い。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const name = String(body.name || "").trim().slice(0, 80);
  const channelId = String(body.channelId || "");
  if (!name) return NextResponse.json({ error: "名前は必須です" }, { status: 400 });
  if (!safeText(80).safeParse(name).success) {
    return NextResponse.json({ error: "Webhook名に制御文字は使用できません" }, { status: 400 });
  }
  const channel = await prisma.channel.findUnique({ where: { id: channelId }, select: { id: true, serverId: true, type: true } });
  if (!channel || channel.serverId !== params.id) {
    return NextResponse.json({ error: "チャンネルが見つかりません" }, { status: 404 });
  }
  if (channel.type !== "text") {
    return NextResponse.json({ error: "テキストチャンネルにのみ作成できます" }, { status: 400 });
  }
  const count = await prisma.webhook.count({ where: { serverId: params.id } });
  if (count >= MAX_WEBHOOKS_PER_SERVER) {
    return NextResponse.json({ error: "Webhook は1サーバー10個までです" }, { status: 400 });
  }
  const rawToken = randomBytes(24).toString("hex");
  const tokenHash = createHash("sha256").update(rawToken).digest("hex");
  // #10 (2026-11-29 1741): avatarUrl も投稿画像と同じ allowlist で弾く。
  // 未指定・空文字の場合は従来通り null。
  const rawAvatarUrl = typeof body.avatarUrl === "string" ? body.avatarUrl.trim() : "";
  let avatarUrl: string | null = null;
  if (rawAvatarUrl) {
    if (!isAllowedPostImageUrl(rawAvatarUrl)) {
      return NextResponse.json({ error: "アバターはアップロードした画像を指定してください" }, { status: 400 });
    }
    avatarUrl = rawAvatarUrl.slice(0, 500);
  }
  const webhook = await prisma.webhook.create({
    data: {
      serverId: params.id,
      channelId,
      name,
      avatarUrl,
      tokenHash,
      creatorId: session.user.id,
    },
  });
  // トークンは監査ログにも残さない (名前とチャンネルだけ)。
  await logAudit({ serverId: params.id, actorId: session.user.id, action: "webhook.create", targetType: "webhook", targetId: webhook.id, targetName: webhook.name, details: { channelId } });
  return NextResponse.json({
    id: webhook.id,
    name: webhook.name,
    avatarUrl: webhook.avatarUrl,
    token: rawToken,
    channelId: webhook.channelId,
    createdAt: webhook.createdAt,
  }, { status: 201 });
}
