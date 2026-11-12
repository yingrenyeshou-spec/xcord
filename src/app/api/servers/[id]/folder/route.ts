import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { prismaErrorResponse } from "@/lib/apiErrors";

// P2-4: サーバー 1 件のフォルダ割り当て (自分の membership だけ)。
// PATCH { folderId: string | null } — null で未分類に戻す。
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const { id: serverId } = await params;
  let body: any = null;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "リクエストの形式が不正です" }, { status: 400 });
  }
  const folderId = body?.folderId === null || body?.folderId === undefined ? null : String(body.folderId);
  const member = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId: session.user.id, serverId } },
    select: { id: true },
  });
  if (!member) return NextResponse.json({ error: "サーバーに参加していません" }, { status: 404 });
  if (folderId) {
    const folder = await prisma.serverFolder.findUnique({ where: { id: folderId }, select: { userId: true } });
    if (!folder || folder.userId !== session.user.id) {
      return NextResponse.json({ error: "フォルダが見つかりません" }, { status: 404 });
    }
  }
  try {
    await prisma.serverMember.update({ where: { id: member.id }, data: { folderId } });
  } catch (err) {
    return prismaErrorResponse(err, "PATCH /api/servers/[id]/folder");
  }
  return NextResponse.json({ ok: true, folderId });
}
