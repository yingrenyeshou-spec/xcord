import { pushServerEvent, recheckServerVoiceAccess } from "@/lib/realtimeNotify";
import { channelNameSchema, titleSchema } from "@/lib/validation";
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { logAudit } from "@/lib/auditLog";
import { hasServerPermission, isChannelOverridablePermission } from "@/lib/permissions";
import { clearHands } from "@/lib/stageHands";
import { isRateLimited } from "@/lib/rateLimit";

// 2026-12-10 連続スイープ 0941 #6: 許可リストの上限 (作成ルート
// servers/[id]/channels/route.ts の MAX_ALLOWED_IDS と同じ 100 件)。
const MAX_ALLOWED_IDS = 100;

async function ensureCanManage(serverId: string, userId: string) {
  const server = await prisma.server.findUnique({ where: { id: serverId } });
  if (!server) return { ok: false as const, status: 404, error: "見つかりません" };
  if (server.ownerId === userId) return { ok: true as const };
  const member = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId, serverId } },
    include: { roles: { include: { role: true } } },
  });
  const roles = member?.roles.map((r) => r.role) || [];
  if (!hasServerPermission("MANAGE_CHANNELS", { isOwner: false, roles })) {
    return { ok: false as const, status: 403, error: "権限がありません" };
  }
  return { ok: true as const };
}

export async function PATCH(req: Request, context: { params: Promise<{ id: string; channelId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const check = await ensureCanManage(params.id, session.user.id);
  if (!check.ok) return NextResponse.json({ error: check.error }, { status: check.status });
  // 2026-12-10 連続スイープ 1741 #3: PATCH に 30回/分のレート制限を付ける
  // (tournaments/[id] PATCH と同じ。作成 POST は 10回/分済み)。
  if (isRateLimited(`channel-patch:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return NextResponse.json({ error: "入力内容が不正です" }, { status: 400 });
  const data: any = {};
  if (typeof body.name === "string") {
    const name = body.name.slice(0, 40).trim();
    if (!name) return NextResponse.json({ error: "チャンネル名は必須です" }, { status: 400 });
    if (!channelNameSchema.safeParse(name).success) return NextResponse.json({ error: "名前が不正です" }, { status: 400 });
    data.name = name;
  }
  if (body.categoryId === null || typeof body.categoryId === "string") data.categoryId = body.categoryId || null;
  if (typeof body.position === "number") {
    // 非有限値（position: 1e999 → JSON パースで Infinity）は Prisma の Int 更新で 500 になるため 400 にする。
    // 1.5 のような有限値は従来通り floor される。
    if (!Number.isFinite(body.position)) return NextResponse.json({ error: "位置が不正です" }, { status: 400 });
    data.position = body.position;
  }
  if (typeof body.isPrivate === "boolean") data.isPrivate = body.isPrivate;
  if (typeof body.topic === "string") {
    const topic = body.topic.slice(0, 120).trim();
    if (topic && !titleSchema.safeParse(topic).success) return NextResponse.json({ error: "入力内容が不正です" }, { status: 400 });
    data.topic = topic || null;
  }
  if (typeof body.slowmodeSeconds === "number") data.slowmodeSeconds = Math.max(0, Math.min(21600, Math.floor(body.slowmodeSeconds)));
  if (typeof body.isNsfw === "boolean") data.isNsfw = body.isNsfw;
  if (typeof body.isAnnouncement === "boolean") data.isAnnouncement = body.isAnnouncement;
  if (typeof body.userLimit === "number") data.userLimit = Math.max(0, Math.min(99, Math.floor(body.userLimit)));

  const hasRoleList = Array.isArray(body.allowedRoleIds);
  const hasMemberList = Array.isArray(body.allowedMemberIds);
  const allowedRoleIds: string[] = hasRoleList ? body.allowedRoleIds.filter((x: unknown) => typeof x === "string") : [];
  const allowedMemberIds: string[] = hasMemberList ? body.allowedMemberIds.filter((x: unknown) => typeof x === "string") : [];
  // B-52: 権限の上書き（[{ roleId, allow: [], deny: [] }]）。許可される権限は
  // SEND_MESSAGES / MANAGE_MESSAGES のみ。
  const parseOverrides = (list: unknown) => {
    const out = new Map<string, { allow: string[]; deny: string[] }>();
    if (!Array.isArray(list)) return out;
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const id = (item as any).roleId || (item as any).serverMemberId;
      if (typeof id !== "string") continue;
      const clean = (v: unknown) =>
        Array.isArray(v) ? Array.from(new Set(v.filter((x) => typeof x === "string" && isChannelOverridablePermission(x)))) : [];
      out.set(id, { allow: clean((item as any).allow), deny: clean((item as any).deny) });
    }
    return out;
  };
  const hasRoleOverrides = Array.isArray(body.roleOverrides);
  const hasMemberOverrides = Array.isArray(body.memberOverrides);
  const roleOverrides = parseOverrides(body.roleOverrides);
  const memberOverrides = parseOverrides(body.memberOverrides);
  // 2026-12-10 連続スイープ 0941 #6: 許可リストにも作成ルートと同じ 100 件上限を付ける
  // (無制限だと巨大な in: クエリになる)。上書きは配列 [{ roleId/serverMemberId, allow, deny }]
  // 形式のため、重複を除いた件数 (parseOverrides が返す Map のサイズ) で数える。
  // エラーメッセージは作成ルートと同じ。
  if (
    allowedRoleIds.length > MAX_ALLOWED_IDS ||
    allowedMemberIds.length > MAX_ALLOWED_IDS ||
    roleOverrides.size > MAX_ALLOWED_IDS ||
    memberOverrides.size > MAX_ALLOWED_IDS
  ) {
    return NextResponse.json({ error: "許可するロール・メンバーはそれぞれ 100 件までです" }, { status: 400 });
  }

  // #17: カテゴリ・ロール・メンバーが同一サーバー所属か確認する。
  // （上書きのキーに指定されたロール／メンバーも同じく確認する）
  if (typeof data.categoryId === "string" && data.categoryId) {
    const category = await prisma.category.findUnique({ where: { id: data.categoryId }, select: { serverId: true } });
    if (!category || category.serverId !== params.id) return NextResponse.json({ error: "カテゴリが見つかりません" }, { status: 400 });
  }
  const roleIdsToCheck = new Set<string>([...allowedRoleIds, ...roleOverrides.keys()]);
  if (roleIdsToCheck.size > 0) {
    const roles = await prisma.role.findMany({ where: { id: { in: [...roleIdsToCheck] } }, select: { serverId: true } });
    if (roles.length !== roleIdsToCheck.size || roles.some((r) => r.serverId !== params.id)) {
      return NextResponse.json({ error: "このサーバーのロールではありません" }, { status: 400 });
    }
  }
  const memberIdsToCheck = new Set<string>([...allowedMemberIds, ...memberOverrides.keys()]);
  if (memberIdsToCheck.size > 0) {
    const members = await prisma.serverMember.findMany({ where: { id: { in: [...memberIdsToCheck] }, serverId: params.id }, select: { id: true } });
    if (members.length !== memberIdsToCheck.size) {
      return NextResponse.json({ error: "このサーバーのメンバーではありません" }, { status: 400 });
    }
  }

  const current = await prisma.channel.findUnique({ where: { id: params.channelId }, select: { id: true, categoryId: true, position: true, serverId: true } });
  if (!current || current.serverId !== params.id) return NextResponse.json({ error: "見つかりません" }, { status: 404 });

  const channel = await prisma.$transaction(async (tx) => {
    const nextCategoryId = Object.prototype.hasOwnProperty.call(data, "categoryId") ? data.categoryId : current.categoryId;
    const nextPosition = typeof data.position === "number" ? Math.max(0, Math.floor(data.position)) : current.position;
    data.position = nextPosition;
    const updated = await tx.channel.update({ where: { id: params.channelId }, data });
    const siblings = await tx.channel.findMany({ where: { serverId: params.id, categoryId: nextCategoryId, id: { not: params.channelId } }, orderBy: [{ position: "asc" }, { createdAt: "asc" }], select: { id: true } });
    const clamped = Math.min(nextPosition, siblings.length);
    const ordered = [...siblings]; ordered.splice(clamped, 0, { id: params.channelId });
    await Promise.all(ordered.map((item, idx) => tx.channel.update({ where: { id: item.id }, data: { position: idx } })));
    // 許可ロール・許可メンバーのリストが渡された場合は丸ごと入れ替える(差分計算はせずシンプルに)。
    // B-52: 上書きも同じ行に載る。行は「閲覧許可」または「上書きあり」の
    // どちらかがあれば残し、どちらも無ければ作らない。
    if (hasRoleList || hasRoleOverrides) {
      // 上書きだけ送られた場合は、既存の閲覧許可ロールを温存する。
      const existingRoleRows = await tx.channelRoleAccess.findMany({ where: { channelId: params.channelId }, select: { roleId: true } });
      const viewRoleIds = hasRoleList ? allowedRoleIds : existingRoleRows.map((r) => r.roleId);
      await tx.channelRoleAccess.deleteMany({ where: { channelId: params.channelId } });
      const roleRows = new Map<string, { allow: string[]; deny: string[] }>();
      for (const roleId of viewRoleIds) roleRows.set(roleId, { allow: [], deny: [] });
      for (const [roleId, ov] of roleOverrides) {
        const cur = roleRows.get(roleId) || { allow: [], deny: [] };
        cur.allow = ov.allow; cur.deny = ov.deny;
        roleRows.set(roleId, cur);
      }
      const createData = [...roleRows.entries()]
        .filter(([roleId, ov]) => ov.allow.length > 0 || ov.deny.length > 0 || viewRoleIds.includes(roleId))
        .map(([roleId, ov]) => ({ channelId: params.channelId, roleId, allow: ov.allow, deny: ov.deny }));
      if (createData.length) {
        await tx.channelRoleAccess.createMany({ data: createData, skipDuplicates: true });
      }
    }
    if (hasMemberList || hasMemberOverrides) {
      const existingMemberRows = await tx.channelMemberAccess.findMany({ where: { channelId: params.channelId }, select: { serverMemberId: true } });
      const viewMemberIds = hasMemberList ? allowedMemberIds : existingMemberRows.map((r) => r.serverMemberId);
      await tx.channelMemberAccess.deleteMany({ where: { channelId: params.channelId } });
      const memberRows = new Map<string, { allow: string[]; deny: string[] }>();
      for (const serverMemberId of viewMemberIds) memberRows.set(serverMemberId, { allow: [], deny: [] });
      for (const [serverMemberId, ov] of memberOverrides) {
        const cur = memberRows.get(serverMemberId) || { allow: [], deny: [] };
        cur.allow = ov.allow; cur.deny = ov.deny;
        memberRows.set(serverMemberId, cur);
      }
      const createData = [...memberRows.entries()]
        .filter(([serverMemberId, ov]) => ov.allow.length > 0 || ov.deny.length > 0 || viewMemberIds.includes(serverMemberId))
        .map(([serverMemberId, ov]) => ({ channelId: params.channelId, serverMemberId, allow: ov.allow, deny: ov.deny }));
      if (createData.length) {
        await tx.channelMemberAccess.createMany({ data: createData, skipDuplicates: true });
      }
    }
    // 2026-11-24 日次 #1: 非公開設定・許可リストの変更は配下スレッドへ伝播させる。
    // スレッド作成時に親の設定を複写しても、後から親を非公開化しただけでは
    // 既存スレッドが公開のまま残る。親の最終状態（isPrivate・許可行）を
    // そのまま全スレッドへ揃えることで、既存の公開スレッドもここで直る。
    if (typeof body.isPrivate === "boolean" || hasRoleList || hasMemberList || hasRoleOverrides || hasMemberOverrides) {
      const parentState = await tx.channel.findUnique({
        where: { id: params.channelId },
        select: { isPrivate: true, allowedRoles: true, allowedMembers: true },
      });
      if (parentState) {
        const threadIds = (await tx.channel.findMany({
          where: { serverId: params.id, threadOfId: params.channelId },
          select: { id: true },
        })).map((t) => t.id);
        for (const threadId of threadIds) {
          await tx.channel.update({ where: { id: threadId }, data: { isPrivate: parentState.isPrivate } });
          await tx.channelRoleAccess.deleteMany({ where: { channelId: threadId } });
          if (parentState.allowedRoles.length) {
            await tx.channelRoleAccess.createMany({
              data: parentState.allowedRoles.map((r) => ({ channelId: threadId, roleId: r.roleId, allow: r.allow, deny: r.deny })),
            });
          }
          await tx.channelMemberAccess.deleteMany({ where: { channelId: threadId } });
          if (parentState.allowedMembers.length) {
            await tx.channelMemberAccess.createMany({
              data: parentState.allowedMembers.map((m) => ({ channelId: threadId, serverMemberId: m.serverMemberId, allow: m.allow, deny: m.deny })),
            });
          }
        }
      }
    }
    return tx.channel.findUnique({ where: { id: params.channelId }, include: { allowedRoles: true, allowedMembers: true } });
  });

  pushServerEvent(params.id, "server:channel-update", { action: "updated", channel });
  // 2026-12-13 連続スイープ 0541 #1: 非公開化・許可リスト変更で閲覧権を
  // 失った人をボイス部屋・voice-list: 購読・channel: 部屋から追い出す。
  if (typeof body.isPrivate === "boolean" || hasRoleList || hasMemberList || hasRoleOverrides || hasMemberOverrides) {
    recheckServerVoiceAccess(params.id);
  }
  await logAudit({ serverId: params.id, actorId: session.user.id, action: "channel.update", targetType: "channel", targetId: channel.id, targetName: channel.name });
  return NextResponse.json(channel);
}

export async function DELETE(_: Request, context: { params: Promise<{ id: string; channelId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const check = await ensureCanManage(params.id, session.user.id);
  if (!check.ok) return NextResponse.json({ error: check.error }, { status: check.status });
  // 2026-12-10 連続スイープ 1741 #3: DELETE に 10回/分のレート制限を付ける
  // (tournaments/[id] DELETE と同じ)。
  if (isRateLimited(`channel-delete:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }

  const deletedChannel = await prisma.channel.findUnique({ where: { id: params.channelId }, select: { name: true, serverId: true, threadOfId: true } });
  if (!deletedChannel || deletedChannel.serverId !== params.id) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  // #21: 最後の1件は削除不可。ただし削除対象がスレッドの場合は件数チェックを
  // スキップする（スレッドはチャンネル数に含めない）。
  if (!deletedChannel.threadOfId) {
    const remaining = await prisma.channel.count({ where: { serverId: params.id, threadOfId: null } });
    if (remaining <= 1) return NextResponse.json({ error: "最後の1つのチャンネルは削除できません" }, { status: 400 });
  }
  await prisma.channel.delete({ where: { id: params.channelId } });
  // 2026-12-08 日次 #2: 削除したボイス／ステージチャンネルで通話中の参加者を
  // 追い出し、ステージのスピーカー行・挙手を掃除する（残すと存在しない部屋で
  // 通話が続くゴースト通話になる。StageSpeaker にリレーションが無くカスケード
  // しないため明示的に消す）。
  (global as any)._evictVoiceChannel?.(params.channelId);
  await prisma.stageSpeaker.deleteMany({ where: { channelId: params.channelId } }).catch(() => null);
  clearHands(params.channelId);
  // 2026-11-21 B2 (daily #5): 削除したチャンネルへのメンション通知は残さない。
  await prisma.notification.deleteMany({
    where: { type: "mention", entityId: params.channelId },
  }).catch(() => null);
  // 2026-11-24 日次 #16: 削除したチャンネル分の既読状態行も残さない
  // （mentionReadState はチャンネルへのリレーションが無くカスケードしないため
  // 明示的に消す。channelReadState はカスケード対象だが同じ形で明示する）。
  await prisma.mentionReadState.deleteMany({
    where: { channelId: params.channelId },
  }).catch(() => null);
  await prisma.channelReadState.deleteMany({
    where: { channelId: params.channelId },
  }).catch(() => null);
  await logAudit({ serverId: params.id, actorId: session.user.id, action: "channel.delete", targetType: "channel", targetId: params.channelId, targetName: deletedChannel?.name || null });
  pushServerEvent(params.id, "server:channel-update", { action: "deleted", channelId: params.channelId });
  return NextResponse.json({ ok: true });
}
