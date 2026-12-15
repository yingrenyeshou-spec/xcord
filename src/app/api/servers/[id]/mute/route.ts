import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";

const LEVELS = new Set(["all", "mentions", "none"]);

// POST /api/servers/[id]/mute  body: { notifyLevel?: "all"|"mentions"|"none", muted?: boolean }
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  // 2026-12-11 連続スイープ 0141 #7: サーバーのミュート変更は 30回/分まで
  if (isRateLimited(`server-mute:${me}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const member = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId: me, serverId: params.id } },
    select: { id: true, notifyLevel: true },
  });
  if (!member) return NextResponse.json({ error: "このサーバーのメンバーではありません" }, { status: 403 });
  // 2026-12-15 連続スイープ 0141 #1: 生 req.json() を parseJsonBody に寄せる (1MB 上限・413。
  // チャンク転送でも上限が効く)。不正 JSON・空ボディは従来通り {} 扱い。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const data: any = {};
  if (typeof body.notifyLevel === "string" && LEVELS.has(body.notifyLevel)) data.notifyLevel = body.notifyLevel;
  if (typeof body.muted === "boolean") data.muted = body.muted;
  // 「通知しない」はミュートと同じ扱いにする（レールのアイコン表示と集計で使う）。
  if (data.notifyLevel === "none") data.muted = true;
  if (data.notifyLevel && data.notifyLevel !== "none" && data.muted === undefined) data.muted = false;
  // 2026-12-13 連続スイープ 0741 #22: 「通知しない (none)」後の
  // ミュート解除トグルは {muted:false} のみ送るため、level が none の
  // まま残って解除が効かなかった。muted:false 単独時は none を
  // all に戻す (level 明示時はそちらを優先)。
  if (data.muted === false && data.notifyLevel === undefined && member.notifyLevel === "none") {
    data.notifyLevel = "all";
  }
  if (Object.keys(data).length === 0) return NextResponse.json({ error: "指定が不正です" }, { status: 400 });
  const updated = await prisma.serverMember.update({ where: { id: member.id }, data, select: { muted: true, notifyLevel: true } });
  return NextResponse.json({ serverId: params.id, ...updated });
}
