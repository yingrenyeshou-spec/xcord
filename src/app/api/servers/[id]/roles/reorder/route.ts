import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { pushServerEvent } from "@/lib/realtimeNotify";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { isRateLimited } from "@/lib/rateLimit";

// ロールの並び替え(サーバーを作成した本人のみ)。
// roleIds は上位から下位への順で渡し、position を降順(先頭が最大)で振り直す。
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-15 連続スイープ 0141 #6: RL を認証直後へ前倒し (従来は認可DB・
  // ボディ解析・全ロール取得の後で、連打が重処理を無制限に叩けた)。
  // ロール並び替えの連打も作成と同じくユーザー単位1分に10回まで。
  if (isRateLimited(`role:reorder:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "ロールの並び替え回数が多すぎます。少し待ってください" }, { status: 429 });
  }

  const server = await prisma.server.findUnique({ where: { id: params.id } });
  if (!server) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (server.ownerId !== session.user.id) {
    return NextResponse.json({ error: "並び替えができるのはサーバーを作成した本人のみです" }, { status: 403 });
  }

  let body: any;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (!body) return NextResponse.json({ error: "リクエストの形式が不正です" }, { status: 400 });
  // 2026-12-15 連続スイープ 0141 #6: roleIds に上限 (servers/order と同じ
  // 500件。ロール自体も1サーバー250件まで)。重複除去前の件数で判定する。
  if (Array.isArray(body.roleIds) && body.roleIds.length > 500) {
    return NextResponse.json({ error: "roleIdsは500件までです" }, { status: 400 });
  }
  const roleIds: string[] = Array.isArray(body.roleIds) ? [...new Set((body.roleIds as unknown[]).map((v) => String(v)))] : [];
  if (roleIds.length === 0) return NextResponse.json({ error: "roleIdsが必要です" }, { status: 400 });

  const allRoles = await prisma.role.findMany({ where: { serverId: params.id }, orderBy: { position: "desc" } });
  const byId = new Map(allRoles.map((r) => [r.id, r]));
  for (const id of roleIds) {
    if (!byId.has(id)) return NextResponse.json({ error: "ロールが見つかりません" }, { status: 404 });
  }

  // @everyone は常に position 0 に固定し、並び替え対象から外す。
  const everyone = allRoles.find((r) => r.isEveryone);
  const given = roleIds.filter((id) => id !== everyone?.id);
  // 渡されなかったロールも含めて全ロールを対象にし、従来の相対順序を保ったまま末尾に並べる。
  const givenSet = new Set(given);
  const rest = allRoles.filter((r) => !r.isEveryone && !givenSet.has(r.id)).map((r) => r.id);
  const ordered = [...given, ...rest];
  const total = ordered.length;
  await prisma.$transaction([
    ...(everyone ? [prisma.role.update({ where: { id: everyone.id }, data: { position: 0 } })] : []),
    ...ordered.map((id, idx) => prisma.role.update({ where: { id }, data: { position: total - idx } })),
  ]);
  pushServerEvent(params.id, "server:role-update", { action: "reordered", roleIds: ordered });
  return NextResponse.json({ ok: true });
}
