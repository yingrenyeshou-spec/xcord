import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export async function DELETE(_: Request, { params }: { params: { id: string; emojiId: string } }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const server = await prisma.server.findUnique({ where: { id: params.id } });
  if (!server) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (server.ownerId !== session.user.id) {
    return NextResponse.json({ error: "絵文字を削除できるのはサーバーを作成した本人のみです" }, { status: 403 });
  }

  await prisma.serverEmoji.delete({ where: { id: params.emojiId } });
  return NextResponse.json({ ok: true });
}
