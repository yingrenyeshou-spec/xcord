import { getClientIp } from "@/lib/clientIp";
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { generateAvailableInviteCode } from "@/lib/server-invites";
import { checkRateLimited } from "@/lib/rateLimitRedis";
import { isRateLimited } from "@/lib/rateLimit";
import { canViewChannel, canSendInChannel, hasServerPermission } from "@/lib/permissions";
import { pushServerEvent, pushUserEvent } from "@/lib/realtimeNotify";
import { nextServerPosition } from "@/lib/serverPosition";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { safeText } from "@/lib/validation";
import { isAllowedPostImageUrl } from "@/lib/imagekitUrl";

// 参加中のサーバー一覧
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-14 連続スイープ 0941 #14: 全参加サーバー×全チャンネルを
  // 返す重い一覧に RL が無かった (30回/分。レールは /servers/rail)。
  if (isRateLimited(`servers-list:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得が多すぎます" }, { status: 429 });
  }
  const memberships = await prisma.serverMember.findMany({
    where: { userId: session.user.id },
    // P2-4: ユーザーの並び替え順 (position 昇順、未設定は joinedAt 昇順)。
    orderBy: [{ position: "asc" }, { joinedAt: "asc" }],
    include: {
      roles: { include: { role: true } },
      server: {
        include: {
          channels: { include: { allowedRoles: true, allowedMembers: true } },
          _count: { select: { members: true } },
        },
      },
    },
  });
  return NextResponse.json(
    memberships.map((m) => {
      const isOwner = m.server.ownerId === session.user.id;
      const roles = m.roles.map((r) => r.role);
      // 2026-12-12 連続スイープ 0341 #5: 送信モーダルが送信できないチャンネル
      // (お知らせ／SEND_MESSAGES 拒否) を出さないための canSend フラグ。
      // 判定は src/app/api/channels/[id]/messages/route.ts の POST の 403 条件
      // と同型 (SEND_MESSAGES 上書き拒否＋お知らせは MANAGE_MESSAGES 保持者のみ)。
      // タイムアウト／スローモード／認証レベルは一時的な条件のため含めない。
      const channels = m.server.channels
        .filter((c) => canViewChannel(c, { isOwner, roles, serverMemberId: m.id }))
        .map((c) => ({
          ...c,
          canSend:
            canSendInChannel(
              { allowedRoles: c.allowedRoles, allowedMembers: c.allowedMembers },
              { isOwner, roles, serverMemberId: m.id }
            ) && (!c.isAnnouncement || hasServerPermission("MANAGE_MESSAGES", { isOwner, roles })),
        }));
      // 2026-12-15 日次 #3: inviteCode / blockedWords はオーナーまたは
      // MANAGE_SERVER 保持者にだけ返す (一般メンバーへの恒久コード・
      // ブロックワード一覧の漏れを止める。設定モーダルは MANAGE_SERVER
      // 前提のため影響なし。招待リンク自体は /invite エンドポイント経由)。
      const { inviteCode, blockedWords, ...serverPublic } = m.server;
      const canSeeSettings = isOwner || hasServerPermission("MANAGE_SERVER", { isOwner: false, roles });
      // P2-4: レールの並び替え・フォルダ表示用に membership の情報も返す。
      return {
        ...serverPublic,
        ...(canSeeSettings ? { inviteCode, blockedWords } : {}),
        channels, role: m.role, folderId: m.folderId, position: m.position,
      };
    })
  );
}

// サーバー作成 (テキストチャット1 + ボイスチャット1を自動生成)
export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // C6: サーバー作成に制限がなかった。ユーザー単位 5 件/時 + IP 単位 20 件/時。
  const ip = getClientIp(req.headers);
  if (
    (await checkRateLimited(`server:create:user:${session.user.id}`, 5, 60 * 60_000)) ||
    (await checkRateLimited(`server:create:ip:${ip}`, 20, 60 * 60_000))
  ) {
    return NextResponse.json({ error: "サーバーの作成回数が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }
  let body: any;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (!body) return NextResponse.json({ error: "リクエストの形式が不正です" }, { status: 400 });
  const name = String(body.name || "").slice(0, 50).trim();
  if (!name) return NextResponse.json({ error: "名前は必須です" }, { status: 400 });
  if (!safeText(50).safeParse(name).success) {
    return NextResponse.json({ error: "サーバー名に制御文字は使用できません" }, { status: 400 });
  }
  // #26: 作成時も PATCH と同じ上限・検証を付ける。
  const description = typeof body.description === "string" ? body.description.slice(0, 200) : "";
  if (description.trim() && !safeText(200).safeParse(description).success) {
    return NextResponse.json({ error: "説明に制御文字は使用できません" }, { status: 400 });
  }
  const iconUrl = typeof body.iconUrl === "string" ? body.iconUrl.trim() : "";
  // B1 (2026-11-21 01:41 #3): アイコンも投稿画像と同じ allowlist で弾く。
  // safeHref だけだと任意 https ホストが通り、サーバーアイコンが
  // トラッキングピクセルになる。
  if (iconUrl && !isAllowedPostImageUrl(iconUrl)) {
    return NextResponse.json({ error: "アイコンはアップロードした画像を指定してください" }, { status: 400 });
  }

  // #33: 所有＋参加サーバーの合計に上限を設ける (Discord と同じ 100 件)。
  const joinedCount = await prisma.serverMember.count({ where: { userId: session.user.id } });
  if (joinedCount >= 100) {
    return NextResponse.json({ error: "参加できるサーバーは最大100件までです" }, { status: 403 });
  }

  const inviteCode = await generateAvailableInviteCode();
  // 作成したサーバーは未分類の末尾に追加する (既定値 0 だと
  // 並び替え済みのレールで先頭に割り込んでしまう)。
  const position = await nextServerPosition(session.user.id, null);
  const server = await prisma.server.create({
    data: {
      name,
      description: description.trim() || null,
      iconUrl: iconUrl || null,
      isPublic: body.isPublic !== false,
      inviteCode,
      ownerId: session.user.id,
      members: { create: { userId: session.user.id, role: "owner", position } },
      // B-50: サーバー作成時に @everyone ロールを作る（全員の基本ロール）。
      roles: { create: { name: "@everyone", position: 0, isEveryone: true } },
      channels: {
        create: [
          { name: "テキストチャット", type: "text" },
          { name: "ボイスチャット", type: "voice" },
        ],
      },
    },
    include: { channels: true },
  });
  // #3: オーナーにも @everyone ロールを付与する (権限判定は割当ロールしか見ないため)。
  const ownerMember = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId: session.user.id, serverId: server.id } },
    select: { id: true },
  });
  const everyoneRole = await prisma.role.findFirst({
    where: { serverId: server.id, isEveryone: true },
    select: { id: true },
  });
  if (ownerMember && everyoneRole) {
    await prisma.serverMemberRole.upsert({
      where: { serverMemberId_roleId: { serverMemberId: ownerMember.id, roleId: everyoneRole.id } },
      update: {},
      create: { serverMemberId: ownerMember.id, roleId: everyoneRole.id },
    });
  }
  pushServerEvent(server.id, "server:created", { server });
  pushUserEvent(session.user.id, "server:list-changed", { action: "created", server });
  return NextResponse.json(server);
}
