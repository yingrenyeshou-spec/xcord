import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { hasServerPermission } from "@/lib/permissions";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { safeHref } from "@/lib/safeHref";
import { isAllowedPostImageUrl } from "@/lib/imagekitUrl";
import { isRateLimited } from "@/lib/rateLimit";
import { logAudit } from "@/lib/auditLog";

// Nitro相当の絵文字枠拡張を全員に無料開放(30→50)
const MAX_EMOJI_PER_SERVER = 50;
const NAME_RE = /^[a-zA-Z0-9_]{2,20}$/;

async function ensureMember(serverId: string, userId: string) {
  const member = await prisma.serverMember.findUnique({ where: { userId_serverId: { userId, serverId } } });
  return !!member;
}

// オーナー、またはMANAGE_EMOJIS権限を持つメンバーのみ許可
async function ensureCanManageEmojis(serverId: string, userId: string) {
  const server = await prisma.server.findUnique({ where: { id: serverId } });
  if (!server) return { ok: false as const, status: 404, error: "見つかりません" };
  if (server.ownerId === userId) return { ok: true as const };

  const member = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId, serverId } },
    include: { roles: { include: { role: true } } },
  });
  const roles = member?.roles.map((r) => r.role) || [];
  if (!hasServerPermission("MANAGE_EMOJIS", { isOwner: false, roles })) {
    return { ok: false as const, status: 403, error: "絵文字を管理する権限がありません" };
  }
  return { ok: true as const };
}

export async function GET(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  if (!(await ensureMember(params.id, session.user.id))) {
    return NextResponse.json({ error: "このサーバーのメンバーではありません" }, { status: 403 });
  }
  const emojis = await prisma.serverEmoji.findMany({ where: { serverId: params.id }, orderBy: { createdAt: "asc" } });
  // B1以前の任意ホスト絵文字はレスポンスから落とす (描画側でも弾く)。
  return NextResponse.json(emojis.filter((e) => isAllowedPostImageUrl(e.imageUrl)));
}

// 絵文字の追加(オーナー、またはMANAGE_EMOJIS権限を持つメンバー。1サーバー最大50個)
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-11 連続スイープ 0141 #3: 絵文字の追加は 10回/分まで (作成系の兄弟ルートと同じ)
  if (isRateLimited(`server-emoji-create:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }

  const check = await ensureCanManageEmojis(params.id, session.user.id);
  if (!check.ok) return NextResponse.json({ error: check.error }, { status: check.status });

  let body: any;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (!body) return NextResponse.json({ error: "リクエストの形式が不正です" }, { status: 400 });
  const name = String(body.name || "").trim().toLowerCase();
  // B1 (2026-11-21 01:41 #4): 絵文字画像も投稿画像と同じ allowlist で弾く。
  // safeHref + https だけだと任意ホストが通り、絵文字1つで全メッセージ
  // 閲覧者の IP が漏れる (トラッキングピクセル)。
  const imageUrl = safeHref(String(body.imageUrl || ""));
  if (!NAME_RE.test(name)) {
    return NextResponse.json({ error: "絵文字名は英数字とアンダースコアで2〜20文字にしてください" }, { status: 400 });
  }
  if (!imageUrl || !isAllowedPostImageUrl(imageUrl)) return NextResponse.json({ error: "画像は ImageKit または Giphy の画像 URL を指定してください" }, { status: 400 });

  const count = await prisma.serverEmoji.count({ where: { serverId: params.id } });
  if (count >= MAX_EMOJI_PER_SERVER) {
    return NextResponse.json({ error: `絵文字は1サーバーにつき最大${MAX_EMOJI_PER_SERVER}個までです` }, { status: 400 });
  }

  const existing = await prisma.serverEmoji.findUnique({ where: { serverId_name: { serverId: params.id, name } } });
  if (existing) return NextResponse.json({ error: "同名の絵文字が既にあります" }, { status: 400 });

  const animated = body.animated === true || /\.gif(\?|$)/i.test(imageUrl);
  const emoji = await prisma.serverEmoji.create({
    data: { name, imageUrl, serverId: params.id, creatorId: session.user.id, animated },
  });
  await logAudit({ serverId: params.id, actorId: session.user.id, action: "emoji.create", targetType: "emoji", targetId: emoji.id, targetName: `:${emoji.name}:` });
  return NextResponse.json(emoji);
}
