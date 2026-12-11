import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { hasServerPermission } from "@/lib/permissions";
import { safeHref } from "@/lib/safeHref";
import { isAllowedPostImageUrl } from "@/lib/imagekitUrl";
import { safeText } from "@/lib/validation";
import { isRateLimited } from "@/lib/rateLimit";

// サウンドボード: 1サーバー最大8個の短い効果音 (Discord のサウンドボード相当)。
// 音声ファイルは既存の /api/upload へ送る (audio/* は許可済み)。
const MAX_SOUNDS_PER_SERVER = 8;
const MAX_NAME_LENGTH = 32;

async function ensureMember(serverId: string, userId: string) {
  const member = await prisma.serverMember.findUnique({ where: { userId_serverId: { userId, serverId } } });
  return !!member;
}

// サウンドを管理できるか (オーナー、または MANAGE_EMOJIS 権限。絵文字管理と同じ権限)。
async function canManageSounds(serverId: string, userId: string): Promise<boolean> {
  const server = await prisma.server.findUnique({ where: { id: serverId } });
  if (!server) return false;
  if (server.ownerId === userId) return true;
  const member = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId, serverId } },
    include: { roles: { include: { role: true } } },
  });
  const roles = member?.roles.map((r) => r.role) || [];
  return hasServerPermission("MANAGE_EMOJIS", { isOwner: false, roles });
}

export async function GET(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  if (!(await ensureMember(params.id, session.user.id))) {
    return NextResponse.json({ error: "このサーバーのメンバーではありません" }, { status: 403 });
  }
  const sounds = await prisma.serverSound.findMany({ where: { serverId: params.id }, orderBy: { createdAt: "asc" } });
  const canManage = await canManageSounds(params.id, session.user.id);
  return NextResponse.json({ sounds, canManage });
}

// 効果音の追加 (オーナー、または MANAGE_EMOJIS 権限。1サーバー最大8個)
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-11 連続スイープ 0141 #3: サウンドの追加は 10回/分まで (作成系の兄弟ルートと同じ)
  if (isRateLimited(`server-sound-create:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }

  const server = await prisma.server.findUnique({ where: { id: params.id } });
  if (!server) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (!(await canManageSounds(params.id, session.user.id))) {
    return NextResponse.json({ error: "サウンドを管理する権限がありません" }, { status: 403 });
  }

  const body = await req.json().catch(() => ({}));
  const name = String(body.name || "").trim();
  const audioUrl = safeHref(body.audioUrl);
  const emoji = String(body.emoji || "").trim();
  if (!name || name.length > MAX_NAME_LENGTH) {
    return NextResponse.json({ error: `サウンド名は1〜${MAX_NAME_LENGTH}文字にしてください` }, { status: 400 });
  }
  if (!safeText(MAX_NAME_LENGTH).safeParse(name).success) {
    return NextResponse.json({ error: "サウンド名に制御文字は使用できません" }, { status: 400 });
  }
  if (!audioUrl) return NextResponse.json({ error: "音声ファイルが必要です" }, { status: 400 });
  // 1741 #1: 任意ホストの URL を登録できると、再生のたびにボイス参加者全員の
  // ブラウザが攻撃者サーバーへ GET する (IP・UA 漏れ + 任意の音声の自動再生)。
  // 絵文字と同じく ImageKit (+Giphy) のみに限定する。正規フローは /api/upload
  // (ImageKit) 経由のため通る。
  if (!isAllowedPostImageUrl(audioUrl)) {
    return NextResponse.json({ error: "音声はアップロードしたファイルの URL を指定してください" }, { status: 400 });
  }
  if (emoji.length > 8) {
    return NextResponse.json({ error: "絵文字は1つだけ指定できます" }, { status: 400 });
  }
  if (emoji && !safeText(8).safeParse(emoji).success) {
    return NextResponse.json({ error: "絵文字に制御文字は使用できません" }, { status: 400 });
  }

  const count = await prisma.serverSound.count({ where: { serverId: params.id } });
  if (count >= MAX_SOUNDS_PER_SERVER) {
    return NextResponse.json({ error: `サウンドは1サーバーにつき最大${MAX_SOUNDS_PER_SERVER}個までです` }, { status: 400 });
  }

  const existing = await prisma.serverSound.findFirst({ where: { serverId: params.id, name } });
  if (existing) return NextResponse.json({ error: "同名のサウンドが既にあります" }, { status: 400 });

  const sound = await prisma.serverSound.create({
    data: { name, audioUrl, emoji: emoji || null, serverId: params.id, createdById: session.user.id },
  });
  return NextResponse.json(sound);
}
