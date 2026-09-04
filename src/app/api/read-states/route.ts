import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

// GET /api/read-states → 現在のサーバー/チャンネル/メンション/返信通知の未読集約を返す
// SidebarNav / ServerRail / チャンネルリストで使う「新着あり」「赤丸数字」のソース
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;

  const [serverStates, channelStates, mentionStates, replyStates, memberships] = await Promise.all([
    prisma.serverReadState.findMany({ where: { userId: me }, select: { serverId: true, lastReadAt: true } }),
    prisma.channelReadState.findMany({ where: { userId: me }, select: { channelId: true, lastReadAt: true } }),
    prisma.mentionReadState.findMany({ where: { userId: me }, select: { channelId: true, serverId: true, count: true, read: true, lastSeenAt: true } }),
    prisma.postReplyNotifState.findMany({
      where: { userId: me, read: false },
      orderBy: { lastSeenAt: "desc" },
      select: { postId: true, count: true, lastActorName: true, lastSeenAt: true, read: true },
    }),
    // 自分がメンバーになっているサーバー一覧(サーバーアイコンの未読判定対象を絞る)
    prisma.serverMember.findMany({ where: { userId: me }, select: { serverId: true } }),
  ]);

  // サーバーごとの未読集計(全チャンネルの ChannelMessage の最終既読以降の件数)
  const serverIds = memberships.map((m) => m.serverId);
  const channelsByServer = await prisma.channel.findMany({
    where: { serverId: { in: serverIds } },
    select: { id: true, serverId: true, createdAt: true },
  });

  const channelLastRead = new Map<string, number>(
    channelStates.map((c) => [c.channelId, new Date(c.lastReadAt as Date).getTime()]),
  );
  const serverLastRead = new Map<string, number>(
    serverStates.map((s) => [s.serverId, new Date(s.lastReadAt as Date).getTime()]),
  );

  // サーバー×最終既読以降のメッセージ件数を 1 クエリで集計(severity計算)
  const unreadPerServer = new Map<string, number>();
  const unreadPerChannel = new Map<string, number>();
  if (channelsByServer.length > 0) {
    const counts = await prisma.channelMessage.groupBy({
      by: ["channelId"],
      _count: { _all: true },
      where: { channelId: { in: channelsByServer.map((c) => c.id) } },
    });
    for (const c of counts) {
      const channelId = c.channelId as string;
      const channelMeta = channelsByServer.find((x) => x.id === channelId);
      if (!channelMeta) continue;
      const lastRead = channelLastRead.get(channelId) ?? 0;
      // 既読以降の件数を取りたいので、最終既読以降の createdAt を別途集計
      const afterLast = await prisma.channelMessage.count({
        where: { channelId, createdAt: { gt: new Date(lastRead) } },
      });
      unreadPerChannel.set(channelId, afterLast);
      const serverLast = serverLastRead.get(channelMeta.serverId) ?? 0;
      // 既読以降のメッセージだけサーバーレベルで合算(チャンネル既読は含めない)
      const sinceServerLast = await prisma.channelMessage.count({
        where: { channelId, createdAt: { gt: new Date(serverLast) } },
      });
      unreadPerServer.set(channelMeta.serverId, (unreadPerServer.get(channelMeta.serverId) ?? 0) + sinceServerLast);
    }
  }

  // サーバーごとの未読メンション件数(自分の宛先のみ)
  const mentionByServer = new Map<string, number>();
  for (const m of mentionStates) {
    if (m.read) continue;
    // 個別チャンネルの通知をサーバーレベルに合算
    mentionByServer.set(m.serverId, (mentionByServer.get(m.serverId) ?? 0) + m.count);
  }

  return NextResponse.json({
    servers: Array.from(unreadPerServer.entries()).map(([serverId, count]) => ({
      serverId,
      count,
      mentions: mentionByServer.get(serverId) ?? 0,
    })),
    channels: Array.from(unreadPerChannel.entries()).map(([channelId, count]) => ({ channelId, count })),
    mentions: mentionStates,
    replyStates,
  });
}

// POST /api/read-states  body: { serverId?, channelId?, postIds?[] }
// それぞれの最終既読位置を now() に進める → 「新着あり」「赤丸」が消える
export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  const body = await req.json().catch(() => ({}));
  const now = new Date();

  const ops: any[] = [];
  if (body.serverId) {
    ops.push(prisma.serverReadState.upsert({
      where: { userId_serverId: { userId: me, serverId: body.serverId } },
      update: { lastReadAt: now },
      create: { userId: me, serverId: body.serverId, lastReadAt: now },
    }));
  }
  if (body.channelId) {
    ops.push(prisma.channelReadState.upsert({
      where: { userId_channelId: { userId: me, channelId: body.channelId } },
      update: { lastReadAt: now },
      create: { userId: me, channelId: body.channelId, lastReadAt: now },
    }));
    // チャンネルを見たとき、そのチャンネル宛の自分宛メンションは既読化
    ops.push(prisma.mentionReadState.updateMany({
      where: { userId: me, channelId: body.channelId, read: false },
      data: { read: true },
    }));
    // サーバー既読も一緒に進める
    const ch = await prisma.channel.findUnique({ where: { id: body.channelId }, select: { serverId: true } });
    if (ch) {
      ops.push(prisma.serverReadState.upsert({
        where: { userId_serverId: { userId: me, serverId: ch.serverId } },
        update: { lastReadAt: now },
        create: { userId: me, serverId: ch.serverId, lastReadAt: now },
      }));
    }
  }
  if (Array.isArray(body.postIds) && body.postIds.length > 0) {
    ops.push(prisma.postReplyNotifState.updateMany({
      where: { userId: me, postId: { in: body.postIds }, read: false },
      data: { read: true },
    }));
  }

  if (ops.length === 0) return NextResponse.json({ ok: true, applied: 0 });
  await Promise.all(ops);
  return NextResponse.json({ ok: true, applied: ops.length });
}
