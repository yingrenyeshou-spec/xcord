import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

const MAX_EMOJI_PER_SERVER = 30;
const NAME_RE = /^[a-zA-Z0-9_]{2,20}$/;

async function ensureMember(serverId: string, userId: string) {
  const member = await prisma.serverMember.findUnique({ where: { userId_serverId: { userId, serverId } } });
  return !!member;
}

export async function GET(_: Request, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  if (!(await ensureMember(params.id, session.user.id))) {
    return NextResponse.json({ error: "このサーバーのメンバーではありません" }, { status: 403 });
  }
  const emojis = await prisma.serverEmoji.findMany({ where: { serverId: params.id }, orderBy: { createdAt: "asc" } });
  return NextResponse.json(emojis);
}

// 絵文字の追加(サーバーを作成した本人のみ、1サーバー最大30個)
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const server = await prisma.server.findUnique({ where: { id: params.id } });
  if (!server) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (server.ownerId !== session.user.id) {
    return NextResponse.json({ error: "絵文字を追加できるのはサーバーを作成した本人のみです" }, { status: 403 });
  }

  const body = await req.json();
  const name = String(body.name || "").trim().toLowerCase();
  const imageUrl = String(body.imageUrl || "");
  if (!NAME_RE.test(name)) {
    return NextResponse.json({ error: "絵文字名は英数字とアンダースコアで2〜20文字にしてください" }, { status: 400 });
  }
  if (!imageUrl) return NextResponse.json({ error: "画像が必要です" }, { status: 400 });

  const count = await prisma.serverEmoji.count({ where: { serverId: params.id } });
  if (count >= MAX_EMOJI_PER_SERVER) {
    return NextResponse.json({ error: `絵文字は1サーバーにつき最大${MAX_EMOJI_PER_SERVER}個までです` }, { status: 400 });
  }

  const existing = await prisma.serverEmoji.findUnique({ where: { serverId_name: { serverId: params.id, name } } });
  if (existing) return NextResponse.json({ error: "同名の絵文字が既にあります" }, { status: 400 });

  const emoji = await prisma.serverEmoji.create({
    data: { name, imageUrl, serverId: params.id, creatorId: session.user.id },
  });
  return NextResponse.json(emoji);
}
