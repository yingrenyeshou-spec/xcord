import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { logAudit } from "@/lib/auditLog";
import { hasServerPermission } from "@/lib/permissions";
import { pushServerEvent } from "@/lib/realtimeNotify";
import { channelNameSchema } from "@/lib/validation";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";

// 2026-11-27 0941 #4: サーバーあたりのチャンネル上限 (Discord は 500 件)。
// リストメンバー追加 (10回/分＋500人上限) と同じ書き方。
const MAX_CHANNELS_PER_SERVER = 500;
const MAX_ALLOWED_IDS = 100;

export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-11-27 0941 #4: チャンネル作成は 10回/分までに制限する。
  if (isRateLimited(`channel:create:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "チャンネルの作成回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  const server = await prisma.server.findUnique({ where: { id: params.id } });
  if (!server) return NextResponse.json({ error: "見つかりません" }, { status: 404 });

  const isOwner = server.ownerId === session.user.id;
  if (!isOwner) {
    const member = await prisma.serverMember.findUnique({
      where: { userId_serverId: { userId: session.user.id, serverId: params.id } },
      include: { roles: { include: { role: true } } },
    });
    const roles = member?.roles.map((r) => r.role) || [];
    if (!hasServerPermission("MANAGE_CHANNELS", { isOwner: false, roles })) {
      return NextResponse.json({ error: "権限がありません" }, { status: 403 });
    }
  }

  // 2026-12-15 連続スイープ 0141 #1: 生 req.json() を parseJsonBody に寄せる (1MB 上限・413)。
  // 不正 JSON・空ボディは従来通り null 扱い。
  let body: any;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (!body || typeof body !== "object") return NextResponse.json({ error: "入力内容が不正です" }, { status: 400 });
  const name = String(body.name || "").slice(0, 40).trim();
  if (name && !channelNameSchema.safeParse(name).success) return NextResponse.json({ error: "名前が不正です" }, { status: 400 });
  // B-51: フォーラムチャンネルも作れる（type: "forum"）。ステージも同様。
  // 未知の type は黙って "text" にせず 400 にする。未指定の場合は従来通り "text"。
  // "text" の明示指定は有効（サーバー画面の作成 UI が type: "text" を送る）。
  if (body.type !== undefined && body.type !== "text" && body.type !== "voice" && body.type !== "forum" && body.type !== "stage") {
    return NextResponse.json({ error: "チャンネルの種類が不正です" }, { status: 400 });
  }
  const type = body.type === "voice" ? "voice" : body.type === "forum" ? "forum" : body.type === "stage" ? "stage" : "text";
  if (!name) return NextResponse.json({ error: "名前が必要" }, { status: 400 });
  const categoryId = typeof body.categoryId === "string" ? body.categoryId : null;
  const isPrivate = body.isPrivate === true;
  // 2026-12-15 日次 低優先: 重複IDは検証側だけ unique 化され作成には元配列が
  // 渡っていたため、非公開チャンネル作成で unique 制約違反の未捕捉 500 になった。
  // 最初から重複を除く。
  const allowedRoleIds: string[] = Array.isArray(body.allowedRoleIds) ? [...new Set(body.allowedRoleIds.filter((x: unknown): x is string => typeof x === "string") as string[])] : [];
  const allowedMemberIds: string[] = Array.isArray(body.allowedMemberIds) ? [...new Set(body.allowedMemberIds.filter((x: unknown): x is string => typeof x === "string") as string[])] : [];
  // 2026-11-27 0941 #4: 許可リストの配列にも上限を付ける (無制限だと巨大な in: クエリになる)。
  if (allowedRoleIds.length > MAX_ALLOWED_IDS || allowedMemberIds.length > MAX_ALLOWED_IDS) {
    return NextResponse.json({ error: "許可するロール・メンバーはそれぞれ 100 件までです" }, { status: 400 });
  }

  // #17: カテゴリ・ロール・メンバーが同一サーバー所属か確認する。
  if (categoryId) {
    const category = await prisma.category.findUnique({ where: { id: categoryId }, select: { serverId: true } });
    if (!category || category.serverId !== params.id) return NextResponse.json({ error: "カテゴリが見つかりません" }, { status: 400 });
  }
  if (allowedRoleIds.length > 0) {
    const uniqueRoleIds = [...new Set(allowedRoleIds)];
    const roles = await prisma.role.findMany({ where: { id: { in: uniqueRoleIds } }, select: { serverId: true } });
    if (roles.length !== uniqueRoleIds.length || roles.some((r) => r.serverId !== params.id)) {
      return NextResponse.json({ error: "このサーバーのロールではありません" }, { status: 400 });
    }
  }
  if (allowedMemberIds.length > 0) {
    const uniqueMemberIds = [...new Set(allowedMemberIds)];
    const members = await prisma.serverMember.findMany({ where: { id: { in: uniqueMemberIds }, serverId: params.id }, select: { id: true } });
    if (members.length !== uniqueMemberIds.length) {
      return NextResponse.json({ error: "このサーバーのメンバーではありません" }, { status: 400 });
    }
  }

  // 新規チャンネルはカテゴリの末尾へ。position を付けないと @default(0) になり
  // 先頭に割り込む（サーバーの並びでは同じ問題を修正済み）。
  // 同時作成で同じ position を採番しないよう、サーバー＋カテゴリ単位の
  // アドバイザリロックで採番から作成までを1トランザクションで直列化する。
  const channel = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`channel:${params.id}:${categoryId ?? "root"}`}))`;
    // 2026-11-27 0941 #4: サーバーあたり 500 件上限。件数チェック→作成のレースを
    // 防ぐため、既存のアドバイザリロックの中で数え直す (リストメンバー追加と同じ方式)。
    const channelCount = await tx.channel.count({ where: { serverId: params.id } });
    if (channelCount >= MAX_CHANNELS_PER_SERVER) return null;
    const maxChannelPos = await tx.channel.aggregate({
      where: { serverId: params.id, categoryId },
      _max: { position: true },
    });
    return tx.channel.create({
      data: {
        name,
        serverId: params.id,
        type,
        categoryId,
        isPrivate,
        position: (maxChannelPos._max.position ?? -1) + 1,
        // 作成時の許可リストは閲覧許可 (canView=true) を明示する (日次 #1)。
        allowedRoles: isPrivate && allowedRoleIds.length ? { create: allowedRoleIds.map((roleId) => ({ roleId, canView: true })) } : undefined,
        allowedMembers: isPrivate && allowedMemberIds.length ? { create: allowedMemberIds.map((serverMemberId) => ({ serverMemberId, canView: true })) } : undefined,
      },
      include: { allowedRoles: true, allowedMembers: true },
    });
  });
  if (!channel) {
    return NextResponse.json({ error: "チャンネルは 500 件までです" }, { status: 400 });
  }
  pushServerEvent(params.id, "server:channel-update", { action: "created", channel });
  await logAudit({ serverId: params.id, actorId: session.user.id, action: "channel.create", targetType: "channel", targetId: channel.id, targetName: channel.name });
  return NextResponse.json(channel);
}
