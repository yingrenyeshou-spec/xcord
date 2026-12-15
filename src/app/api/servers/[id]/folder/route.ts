import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { prismaErrorResponse } from "@/lib/apiErrors";
import { nextServerPosition } from "@/lib/serverPosition";
import { isRateLimited } from "@/lib/rateLimit";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";

// P2-4: サーバー 1 件のフォルダ割り当て (自分の membership だけ)。
// PATCH { folderId: string | null } — null で未分類に戻す。
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-11 連続スイープ 0141 #7: サーバーのフォルダ割り当ては 30回/分まで
  if (isRateLimited(`server-folder-assign:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const { id: serverId } = await params;
  let body: any = null;
  // 2026-12-15 連続スイープ 0141 #1: 生 req.json() を parseJsonBody に寄せる (1MB 上限・413)。
  // 不正 JSON・空ボディ (null) は従来通り 400。
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (!body) return NextResponse.json({ error: "リクエストの形式が不正です" }, { status: 400 });
  const folderId = body?.folderId === null || body?.folderId === undefined ? null : String(body.folderId);
  const member = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId: session.user.id, serverId } },
    select: { id: true, folderId: true },
  });
  if (!member) return NextResponse.json({ error: "サーバーに参加していません" }, { status: 404 });
  if (folderId) {
    const folder = await prisma.serverFolder.findUnique({ where: { id: folderId }, select: { userId: true } });
    if (!folder || folder.userId !== session.user.id) {
      return NextResponse.json({ error: "フォルダが見つかりません" }, { status: 404 });
    }
  }
  try {
    // フォルダが変わる場合は、移動先フォルダの末尾に追加する。
    // 従来の全体通し position のままにすると、移動先フォルダ内の
    // 思わぬ位置 (先頭など) に差し込まれてしまう。
    const data: { folderId: string | null; position?: number } = { folderId };
    if (member.folderId !== folderId) {
      data.position = await nextServerPosition(session.user.id, folderId);
    }
    await prisma.serverMember.update({ where: { id: member.id }, data });
  } catch (err) {
    return prismaErrorResponse(err, "PATCH /api/servers/[id]/folder");
  }
  return NextResponse.json({ ok: true, folderId });
}
