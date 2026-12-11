import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canViewChannel } from "@/lib/permissions";
import { pushUnreadChanged } from "@/lib/realtimeNotify";
import { countChannelUnread } from "@/lib/unreadCounts";
import { isRateLimited } from "@/lib/rateLimit";

// GET /api/read-states → 現在のサーバー/チャンネル/メンション/返信通知の未読集約を返す
// SidebarNav / ServerRail / チャンネルリストで使う「新着あり」「赤丸数字」のソース
//
// 未読の数え方:
// - 自分が送ったメッセージは数えない
// - 閲覧権限のない非公開チャンネルは数えない(存在の漏えい防止)
// - チャンネルの既読位置が未記録なら、サーバー既読位置(なければ参加日時)を起点にする
//   (以前は起点が 1970 年になり、一度も開いていないチャンネルが全履歴ぶん未読になっていた)
// - サーバーの未読数 = 閲覧可能なチャンネルの未読数の合計
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;

  // 2026-12-11 連続スイープ 1741 #4: GET にも 30回/分のレート制限を付ける
  // (兄弟 POST は 0141 #1 で 30回/分済み)。POST とは別バケットにする:
  // チャンネルを開くたびに POST が走るため、同じバケットを共有すると
  // 正規利用でバッジ更新 (GET) が 429 になる。
  if (isRateLimited(`read-states-get:${me}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }

  const [serverStates, channelStates, mentionStates, replyStates, memberships] = await Promise.all([
    prisma.serverReadState.findMany({ where: { userId: me }, select: { serverId: true, lastReadAt: true } }),
    prisma.channelReadState.findMany({ where: { userId: me }, select: { channelId: true, lastReadAt: true, muted: true, notifyLevel: true } }),
    prisma.mentionReadState.findMany({ where: { userId: me }, select: { channelId: true, serverId: true, count: true, read: true, lastSeenAt: true } }),
    prisma.postReplyNotifState.findMany({
      where: { userId: me, read: false },
      orderBy: { lastSeenAt: "desc" },
      select: { postId: true, count: true, lastActorName: true, lastSeenAt: true, read: true },
    }),
    prisma.serverMember.findMany({
      where: { userId: me },
      select: {
        id: true,
        serverId: true,
        joinedAt: true,
        muted: true,
        notifyLevel: true,
        server: { select: { ownerId: true } },
        roles: { select: { role: { select: { id: true, permissions: true } } } },
      },
    }),
  ]);

  const memberByServer = new Map(memberships.map((m) => [m.serverId, m]));
  const serverIds = memberships.map((m) => m.serverId);
  const channels = serverIds.length
    ? await prisma.channel.findMany({
        where: { serverId: { in: serverIds } },
        select: {
          id: true,
          serverId: true,
          type: true,
          isPrivate: true,
          allowedRoles: { select: { roleId: true } },
          allowedMembers: { select: { serverMemberId: true } },
        },
      })
    : [];

  const channelLastRead = new Map<string, number>(
    channelStates.map((c) => [c.channelId, new Date(c.lastReadAt as Date).getTime()]),
  );
  const serverLastRead = new Map<string, number>(
    serverStates.map((s) => [s.serverId, new Date(s.lastReadAt as Date).getTime()]),
  );

  const viewable = channels.filter((ch) => {
    if (ch.type === "voice") return false; // ボイスチャンネルにはテキストの未読がない
    const m = memberByServer.get(ch.serverId);
    if (!m) return false;
    return canViewChannel(ch, {
      isOwner: m.server.ownerId === me,
      roles: m.roles.map((r) => r.role),
      serverMemberId: m.id,
    });
  });
  const viewableIds = new Set(viewable.map((c) => c.id));

  // P0-10: 従来は閲覧可能チャンネルごとに count を 1 回ずつ発行していた（N+1）。
  // しきい値（チャンネルごとの既読位置）付きの集計クエリ 1 回に置き換える。
  const unreadByChannel = await countChannelUnread(
    me,
    viewable.map((ch) => {
      const m = memberByServer.get(ch.serverId)!;
      const since =
        channelLastRead.get(ch.id) ?? serverLastRead.get(ch.serverId) ?? new Date(m.joinedAt as Date).getTime();
      return { channelId: ch.id, since: new Date(since) };
    })
  );

  // ミュート/通知レベル：チャンネル設定が優先、無ければサーバー設定。
  // ミュート中・「通知しない」のチャンネルは未読数もメンションも出さない。
  // サーバーをミュートしてもメンションの赤バッジは残す（Discord と同じ）。
  const channelMute = new Map(channelStates.map((c: any) => [c.channelId, { muted: c.muted, level: c.notifyLevel as string | null }]));
  const serverMute = new Map(memberships.map((m: any) => [m.serverId, { muted: m.muted, level: m.notifyLevel as string }]));
  const effectiveLevel = (channelId: string, serverId: string) => channelMute.get(channelId)?.level ?? serverMute.get(serverId)?.level ?? "all";
  const isChannelSilenced = (channelId: string, serverId: string) => channelMute.get(channelId)?.muted || serverMute.get(serverId)?.muted || effectiveLevel(channelId, serverId) === "none";
  const isChannelMentionHidden = (channelId: string, serverId: string) => channelMute.get(channelId)?.muted || effectiveLevel(channelId, serverId) === "none";

  const unreadPerServer = new Map<string, number>(serverIds.map((id) => [id, 0]));
  const unreadPerChannel = new Map<string, number>();
  for (const ch of viewable) {
    // ミュート中は未読を数えない。「メンションのみ」はメンションだけが残る。
    const count = isChannelSilenced(ch.id, ch.serverId) || effectiveLevel(ch.id, ch.serverId) === "mentions" ? 0 : (unreadByChannel.get(ch.id) ?? 0);
    unreadPerChannel.set(ch.id, count);
    unreadPerServer.set(ch.serverId, (unreadPerServer.get(ch.serverId) ?? 0) + count);
  }

  // サーバーごとの未読メンション件数(閲覧できるチャンネル宛のみ)
  const visibleMentions = mentionStates.filter((m) => !m.read && viewableIds.has(m.channelId) && !isChannelMentionHidden(m.channelId, m.serverId));
  const mentionByServer = new Map<string, number>();
  for (const m of visibleMentions) {
    mentionByServer.set(m.serverId, (mentionByServer.get(m.serverId) ?? 0) + m.count);
  }

  return NextResponse.json({
    servers: Array.from(unreadPerServer.entries()).map(([serverId, count]) => ({
      serverId,
      count,
      mentions: mentionByServer.get(serverId) ?? 0,
    })),
    channels: Array.from(unreadPerChannel.entries()).map(([channelId, count]) => ({ channelId, count })),
    mentions: mentionStates.filter((m) => viewableIds.has(m.channelId)),
    replyStates,
    // ミュート状態（レールのアイコン表示と通知メニューの初期値に使う）。
    mutes: {
      servers: Array.from(serverMute.entries()).map(([serverId, v]) => ({ serverId, muted: v.muted, notifyLevel: v.level })),
      channels: Array.from(channelMute.entries()).map(([channelId, v]) => ({ channelId, muted: v.muted, notifyLevel: v.level })),
    },
  });
}

// POST /api/read-states  body: { serverId?, channelId?, postIds?[], lastReadAt? }
// それぞれの最終既読位置を now() に進める → 「新着あり」「赤丸」が消える
// lastReadAt（ISO 時刻）を付けると、その時刻へ既読位置を巻き戻す
// （メッセージの右クリックメニュー「未読にする」用）。自分自身の既読位置だけを
// 動かすため権限上の問題はない。
export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  // 2026-12-10 連続スイープ 1741 #1: POST に 30回/分のレート制限を付ける
  // (チャンネルを開くたびに走る多段書き込みのため。GET には付けない)。
  if (isRateLimited(`read-states:${me}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const body = await req.json().catch(() => ({}));
  const now = new Date();
  const requestedAt = typeof body.lastReadAt === "string" && !Number.isNaN(Date.parse(body.lastReadAt)) ? new Date(body.lastReadAt) : null;
  const channelReadAt = requestedAt ?? now;

  const ops: any[] = [];
  // サーバーだけが指定された場合は「サーバー全体を既読にする」。配下のチャンネルの既読位置も進める
  // (チャンネルごとの既読位置が残っていると、サーバーを既読にしても赤バッジが消えないため)
  if (body.serverId && !body.channelId) {
    const member = await prisma.serverMember.findUnique({
      where: { userId_serverId: { userId: me, serverId: String(body.serverId) } },
      select: { id: true },
    });
    if (!member) return NextResponse.json({ error: "このサーバーのメンバーではありません" }, { status: 403 });
    const chs = await prisma.channel.findMany({ where: { serverId: String(body.serverId) }, select: { id: true } });
    const ids = chs.map((c) => c.id);
    if (ids.length) {
      ops.push(prisma.channelReadState.updateMany({ where: { userId: me, channelId: { in: ids } }, data: { lastReadAt: now } }));
      ops.push(prisma.channelReadState.createMany({
        data: ids.map((channelId) => ({ userId: me, channelId, lastReadAt: now })),
        skipDuplicates: true,
      }));
      ops.push(prisma.mentionReadState.updateMany({
        where: { userId: me, channelId: { in: ids }, read: false },
        // 2026-11-29 連続スイープ 1541 #38: read と一緒に count も 0 にする。
        // 従来は read だけ立て、count が残ったまま次のメンションで increment
        // され、既読済み分まで水増し表示された。
        data: { read: true, count: 0 },
      }));
      // 2026-11-28 日次 #1: サーバー全体を既読にするとき、そのサーバーの
      // チャンネル宛 mention の Notification 行も既読化する（ベル側）。
      ops.push(prisma.notification.updateMany({
        where: { recipientId: me, type: "mention", serverId: String(body.serverId), entityId: { in: ids } },
        data: { read: true },
      }));
    }
  }
  // 2026-11-24 日次 #8: channelId 経路でもチャンネル取得＋メンバー／閲覧確認を行う。
  // 従来は無条件で既読行を作れた（存在しない・抜けたサーバー・見られない非公開
  // チャンネルでも）。serverId のみの分岐（上記）と同じく非メンバーは 403。
  let readChannel: { serverId: string } | null = null;
  if (body.channelId) {
    const ch = await prisma.channel.findUnique({
      where: { id: String(body.channelId) },
      select: {
        serverId: true,
        isPrivate: true,
        allowedRoles: { select: { roleId: true } },
        allowedMembers: { select: { serverMemberId: true } },
        server: { select: { ownerId: true } },
      },
    });
    if (!ch) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
    const member = await prisma.serverMember.findUnique({
      where: { userId_serverId: { userId: me, serverId: ch.serverId } },
      include: { roles: { include: { role: true } } },
    });
    if (!member) return NextResponse.json({ error: "このサーバーのメンバーではありません" }, { status: 403 });
    if (!canViewChannel(ch, { isOwner: ch.server.ownerId === me, roles: member.roles.map((r) => r.role), serverMemberId: member.id })) {
      return NextResponse.json({ error: "権限がありません" }, { status: 403 });
    }
    readChannel = ch;
  }
  if (body.serverId && (!readChannel || body.serverId === readChannel.serverId)) {
    ops.push(prisma.serverReadState.upsert({
      where: { userId_serverId: { userId: me, serverId: body.serverId } },
      update: { lastReadAt: now },
      create: { userId: me, serverId: body.serverId, lastReadAt: now },
    }));
  }
  if (body.channelId) {
    ops.push(prisma.channelReadState.upsert({
      where: { userId_channelId: { userId: me, channelId: body.channelId } },
      update: { lastReadAt: channelReadAt },
      create: { userId: me, channelId: body.channelId, lastReadAt: channelReadAt },
    }));
    // 既読位置を進める場合だけ、メンション既読化・サーバー既読の前進も行う。
    // 巻き戻し（未読にする）時はチャンネル既読位置だけを動かす。
    if (!requestedAt) {
      // チャンネルを見たとき、そのチャンネル宛の自分宛メンションは既読化
      ops.push(prisma.mentionReadState.updateMany({
        where: { userId: me, channelId: body.channelId, read: false },
        // 2026-11-29 連続スイープ 1541 #38: read と一緒に count も 0 にする。
        // 従来は read だけ立て、count が残ったまま次のメンションで increment
        // され、既読済み分まで水増し表示された。
        data: { read: true, count: 0 },
      }));
      // サーバー既読も一緒に進める（上記で検証済みのチャンネルのサーバー）。
      const ch = readChannel;
      if (ch) {
        ops.push(prisma.serverReadState.upsert({
          where: { userId_serverId: { userId: me, serverId: ch.serverId } },
          update: { lastReadAt: now },
          create: { userId: me, serverId: ch.serverId, lastReadAt: now },
        }));
        // 2026-11-28 日次 #1: チャンネルを開くとき、そのチャンネル宛 mention の
        // Notification 行も既読化する（ベル側）。
        ops.push(prisma.notification.updateMany({
          where: { recipientId: me, type: "mention", serverId: ch.serverId, entityId: body.channelId },
          data: { read: true },
        }));
      }
    }
  }
  // 2026-12-10 連続スイープ 0941 #5: postIds は最大 100 件に切る。
  // 従来は長さ上限なしで `in:` に渡し、巨大配列で PG のパラメータ上限
  // (約65k) に当たって 500 になっていた。
  if (Array.isArray(body.postIds) && body.postIds.length > 0) {
    ops.push(prisma.postReplyNotifState.updateMany({
      where: { userId: me, postId: { in: body.postIds.slice(0, 100) }, read: false },
      // 2026-11-29 連続スイープ 2341 N1: read と一緒に count も 0 にする
      // （1541 #38 の MentionReadState 側と同じ形）。
      data: { read: true, count: 0 },
    }));
  }

  if (ops.length === 0) return NextResponse.json({ ok: true, applied: 0 });
  await Promise.all(ops);
  // 自分の他の端末・他のタブのバッジも即座に消す
  pushUnreadChanged([me], { kind: "channel" });
  return NextResponse.json({ ok: true, applied: ops.length });
}
