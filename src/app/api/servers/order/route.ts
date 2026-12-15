import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { prismaErrorResponse } from "@/lib/apiErrors";
import { isRateLimited } from "@/lib/rateLimit";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";

// P2-4: サーバーレールの並び替え。
// PATCH { order: string[] } — 参加中のサーバー id を希望の順番で渡す。
// position はフォルダごとの番号 (未分類も1グループ) で、渡された順に
// 各フォルダ内で 0, 1, 2, ... と振り直す。全体通し番号にしないこと:
// レールはフォルダごとに表示するため、全体通しだとフォルダをまたいだ
// 入れ替えが表示に反映されず「↑↓が効かない」ように見える。
// リストに無い参加中サーバーは各フォルダの末尾に詰める。
// 他人の membership は触れない。
export async function PATCH(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-11 連続スイープ 0141 #7: サーバーレールの並び替えは 30回/分まで
  if (isRateLimited(`server-order:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const meId = session.user.id;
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
  const order: string[] = Array.isArray(body?.order) ? body.order.filter((id: unknown): id is string => typeof id === "string") : [];
  if (order.length === 0) {
    return NextResponse.json({ error: "order が必要です" }, { status: 400 });
  }
  if (order.length > 500) {
    return NextResponse.json({ error: "order は 500 件までです" }, { status: 400 });
  }
  const memberships = await prisma.serverMember.findMany({
    where: { userId: meId },
    orderBy: [{ position: "asc" }, { joinedAt: "asc" }],
    select: { serverId: true, folderId: true },
  });
  const folderById = new Map(memberships.map((m) => [m.serverId, m.folderId as string | null]));
  const deduped = Array.from(new Set(order)).filter((id) => folderById.has(id));
  const rest = memberships.map((m) => m.serverId).filter((id) => !deduped.includes(id));
  const finalOrder = [...deduped, ...rest];
  try {
    const counters = new Map<string | null, number>();
    await prisma.$transaction(
      finalOrder.map((serverId) => {
        const folderId = folderById.get(serverId) ?? null;
        const pos = counters.get(folderId) ?? 0;
        counters.set(folderId, pos + 1);
        return prisma.serverMember.update({
          where: { userId_serverId: { userId: meId, serverId } },
          data: { position: pos },
        });
      })
    );
  } catch (err) {
    return prismaErrorResponse(err, "PATCH /api/servers/order");
  }
  return NextResponse.json({ ok: true, order: finalOrder });
}
