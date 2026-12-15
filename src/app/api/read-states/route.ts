import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canViewChannel } from "@/lib/permissions";
import { pushUnreadChanged } from "@/lib/realtimeNotify";
import { countChannelUnread } from "@/lib/unreadCounts";
import { isRateLimited } from "@/lib/rateLimit";
import { invalidateNotificationCountCache } from "@/lib/notificationCountCache";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";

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

  // 2026-12-14 連続スイープ 2341 #16: 所属を先に取り、既読状態は
  // 所属サーバー分だけに限定する。従来は脱退済みサーバー・チャンネルの
  // 行や既読メンションまで毎回全件返していた (60秒ポーリングで増え続ける)。
  const memberships = await prisma.serverMember.findMany({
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
  });
  const memberByServer = new Map(memberships.map((m) => [m.serverId, m]));
  const serverIds = memberships.map((m) => m.serverId);
  // 2026-12-15 連続スイープ 0741 #15: 上限 (take) で切り捨てる照会には
  // 全て決定的な orderBy を付ける。従来は server/channel 状態が無順序で、
  // 上限超過時に欠ける行が不定 (未読復活・ミュート無効化) だった。
  // 優先度: ミュート行 (表示・抑制に必須) → 最近既読した行 → ID 順。
  const [serverStates, channelStates, mentionStates, replyStates] = await Promise.all([
    prisma.serverReadState.findMany({
      where: { userId: me, serverId: { in: serverIds } },
      select: { serverId: true, lastReadAt: true },
      orderBy: [{ lastReadAt: "desc" }, { serverId: "asc" }],
      take: 1000,
    }),
    prisma.channelReadState.findMany({
      where: { userId: me, channel: { serverId: { in: serverIds } } },
      select: { channelId: true, lastReadAt: true, muted: true, notifyLevel: true },
      orderBy: [{ muted: "desc" }, { lastReadAt: "desc" }, { channelId: "asc" }],
      take: 10000,
    }),
    // メンションは未読のみ (既読行はバッジにも一覧にも使わない)。
    prisma.mentionReadState.findMany({
      where: { userId: me, read: false, serverId: { in: serverIds } },
      select: { channelId: true, serverId: true, count: true, read: true, lastSeenAt: true },
      orderBy: [{ lastSeenAt: "desc" }, { channelId: "asc" }],
      take: 5000,
    }),
    prisma.postReplyNotifState.findMany({
      where: { userId: me, read: false },
      orderBy: [{ lastSeenAt: "desc" }, { postId: "asc" }],
      // 2026-12-13 連続スイープ 1541 #14: 未使用に近い配列が無制限だったため上限を付ける。
      take: 50,
      select: { postId: true, count: true, lastActorName: true, lastSeenAt: true, read: true },
    }),
  ]);
  const channels = serverIds.length
    ? await prisma.channel.findMany({
        where: { serverId: { in: serverIds } },
        select: {
          id: true,
          serverId: true,
          type: true,
          isPrivate: true,
          allowedRoles: { select: { roleId: true, canView: true } },
          allowedMembers: { select: { serverMemberId: true, canView: true } },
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
  // 2026-12-15 日次スイープ #6: 未読集計の起点 (実効既読位置) を
  // channels[].lastReadAt として返す。従来は {channelId, count} だけで、
  // クライアントの「新着」区切り・未読先頭ジャンプ (initialReadAt) が
  // 常に null になり死んでいた。起点は集計と同じ定義 (チャンネル行 →
  // サーバー行 → 参加日時) にし、件数と区切り位置を一致させる。
  const sinceByChannel = new Map<string, number>();
  const unreadByChannel = await countChannelUnread(
    me,
    viewable.map((ch) => {
      const m = memberByServer.get(ch.serverId)!;
      // 2026-12-13 連続スイープ 2341 #19: 旧ミュート初回行の
      // lastReadAt=エポックは「未記録」と同じ扱いにし、参加日時
      // フォールバックへ戻す (既存行の救済)。
      const channelSince = channelLastRead.get(ch.id);
      const since =
        channelSince && channelSince > 0
          ? channelSince
          : serverLastRead.get(ch.serverId) ?? new Date(m.joinedAt as Date).getTime();
      sinceByChannel.set(ch.id, since);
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
    channels: Array.from(unreadPerChannel.entries()).map(([channelId, count]) => ({
      channelId,
      count,
      lastReadAt: sinceByChannel.has(channelId) ? new Date(sinceByChannel.get(channelId)!).toISOString() : null,
    })),
    // 2026-12-13 連続スイープ 1541 #14: mentions 配列にもミュート判定を
    // 付ける (mentionByServer と同じ isChannelMentionHidden)。
    mentions: mentionStates.filter((m) => viewableIds.has(m.channelId) && !isChannelMentionHidden(m.channelId, m.serverId)),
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
  // 2026-12-13 連続スイープ 2341 #27: 生 req.json() は上限なしで
  // 巨大ボディを全量バッファしていた。parseJsonBody (1MB・413) に寄せる。
  let rawBody: unknown;
  try {
    rawBody = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const body: any =
    rawBody && typeof rawBody === "object" && !Array.isArray(rawBody) ? rawBody : {};
  // 2026-12-13: serverId/channelId は文字列型を必須にする。従来は照会だけ
  // String() 化し upsert には生値を渡していたため、channelId: ["<実在ID>"]
  // のような配列で照会を通り、upsert の Prisma 型エラーで 500 になっていた。
  if (body.serverId !== undefined && body.serverId !== null && typeof body.serverId !== "string") {
    return NextResponse.json({ error: "serverId が不正です" }, { status: 400 });
  }
  if (body.channelId !== undefined && body.channelId !== null && typeof body.channelId !== "string") {
    return NextResponse.json({ error: "channelId が不正です" }, { status: 400 });
  }
  const serverId: string | null = typeof body.serverId === "string" && body.serverId ? body.serverId : null;
  const channelId: string | null = typeof body.channelId === "string" && body.channelId ? body.channelId : null;
  const now = new Date();
  // 2026-12-13 連続スイープ 2341 #27: 未来の lastReadAt を通すと、
  // その時刻まで新着が未読にならなくなっていた。現在時刻へクランプし、
  // 通常の既読化 (メンション既読化込み) として扱う。
  // 2026-12-14 連続スイープ 2341 #14: 解析不能な lastReadAt (非文字列・
  // 不正な日時文字列) は 400。従来は null に化けて「現在時刻で既読化」
  // として処理され、巻き戻しのつもりが全既読になっていた。
  if (
    body.lastReadAt !== undefined &&
    body.lastReadAt !== null &&
    (typeof body.lastReadAt !== "string" || Number.isNaN(Date.parse(body.lastReadAt)))
  ) {
    return NextResponse.json({ error: "lastReadAt が不正です" }, { status: 400 });
  }
  const requestedRaw = typeof body.lastReadAt === "string" ? new Date(body.lastReadAt) : null;
  const requestedAt = requestedRaw && requestedRaw.getTime() < now.getTime() ? requestedRaw : null;
  const channelReadAt = requestedAt ?? now;

  const ops: any[] = [];
  // 2026-12-15 連続スイープ 0741 #11: サーバー全体既読でサーバー既読
  // 位置 (ServerReadState) は進めない。GET のフォールバック起点に
  // 使われるため、進めると閲覧不可チャンネル (行を作らない) の
  // 未読まで、ロール再付与後に消えたままになる。閲覧可能な
  // テキスト系チャンネルには全て個別行を作るのでバッジは消える。
  let serverMarkAllDone = false;
  // サーバーだけが指定された場合は「サーバー全体を既読にする」。配下のチャンネルの既読位置も進める
  // (チャンネルごとの既読位置が残っていると、サーバーを既読にしても赤バッジが消えないため)
  if (serverId && !channelId) {
    const member = await prisma.serverMember.findUnique({
      where: { userId_serverId: { userId: me, serverId: serverId } },
      select: {
        id: true,
        server: { select: { ownerId: true } },
        roles: { select: { role: { select: { id: true, permissions: true } } } },
      },
    });
    if (!member) return NextResponse.json({ error: "このサーバーのメンバーではありません" }, { status: 403 });
    serverMarkAllDone = true;
    // 2026-12-15 連続スイープ 0741 #11: 既読化は canViewChannel を
    // 通過するテキスト系チャンネルのみ (GET 側の絞り込みと対称)。
    // 従来は閲覧不可の非公開チャンネルまで既読行＋メンション既読化
    // していたため、ロール剥奪中の全体既読で再付与後も未読が消えた。
    // ボイス/ステージはテキスト未読が無いため対象外。
    const chs = await prisma.channel.findMany({
      where: { serverId: serverId },
      select: {
        id: true,
        type: true,
        isPrivate: true,
        allowedRoles: { select: { roleId: true, canView: true } },
        allowedMembers: { select: { serverMemberId: true, canView: true } },
      },
    });
    const ids = chs
      .filter(
        (ch) =>
          ch.type !== "voice" &&
          ch.type !== "stage" &&
          canViewChannel(ch, {
            isOwner: member.server.ownerId === me,
            roles: member.roles.map((r) => r.role),
            serverMemberId: member.id,
          }),
      )
      .map((c) => c.id);
    if (ids.length) {
      ops.push(prisma.channelReadState.updateMany({ where: { userId: me, channelId: { in: ids } }, data: { lastReadAt: now } }));
      ops.push(prisma.channelReadState.createMany({
        data: ids.map((cid) => ({ userId: me, channelId: cid, lastReadAt: now })),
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
        where: { recipientId: me, type: "mention", serverId: serverId, entityId: { in: ids } },
        data: { read: true },
      }));
    }
  }
  // 2026-11-24 日次 #8: channelId 経路でもチャンネル取得＋メンバー／閲覧確認を行う。
  // 従来は無条件で既読行を作れた（存在しない・抜けたサーバー・見られない非公開
  // チャンネルでも）。serverId のみの分岐（上記）と同じく非メンバーは 403。
  let readChannel: { serverId: string } | null = null;
  if (channelId) {
    const ch = await prisma.channel.findUnique({
      where: { id: channelId },
      select: {
        serverId: true,
        isPrivate: true,
        allowedRoles: { select: { roleId: true, canView: true } },
        allowedMembers: { select: { serverMemberId: true, canView: true } },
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
  if (serverId && !serverMarkAllDone && (!readChannel || serverId === readChannel.serverId)) {
    ops.push(prisma.serverReadState.upsert({
      where: { userId_serverId: { userId: me, serverId: serverId } },
      update: { lastReadAt: now },
      create: { userId: me, serverId: serverId, lastReadAt: now },
    }));
  }
  if (channelId) {
    ops.push(prisma.channelReadState.upsert({
      where: { userId_channelId: { userId: me, channelId: channelId } },
      update: { lastReadAt: channelReadAt },
      create: { userId: me, channelId: channelId, lastReadAt: channelReadAt },
    }));
    // 既読位置を進める場合だけ、メンション既読化・サーバー既読の前進も行う。
    // 巻き戻し（未読にする）時はチャンネル既読位置だけを動かす。
    if (!requestedAt) {
      // チャンネルを見たとき、そのチャンネル宛の自分宛メンションは既読化
      ops.push(prisma.mentionReadState.updateMany({
        where: { userId: me, channelId: channelId, read: false },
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
          where: { recipientId: me, type: "mention", serverId: ch.serverId, entityId: channelId },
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
      // 2026-12-13: 文字列要素だけを残す (非文字列要素で Prisma 型エラー 500 になっていた)。
      where: {
        userId: me,
        postId: { in: body.postIds.filter((id: unknown): id is string => typeof id === "string" && id.length > 0).slice(0, 100) },
        read: false,
      },
      // 2026-11-29 連続スイープ 2341 N1: read と一緒に count も 0 にする
      // （1541 #38 の MentionReadState 側と同じ形）。
      data: { read: true, count: 0 },
    }));
  }

  if (ops.length === 0) return NextResponse.json({ ok: true, applied: 0 });
  await Promise.all(ops);
  // 2026-12-13 日次 #21: チャンネル/サーバー既読で mention の
  // Notification 行、投稿既読で PostReplyNotifState を既読化しても
  // ベル件数キャッシュ (30秒) が残り、ポーリング周期と合わせて
  // 最大約60秒ベル件数が残っていた。書き込み後に即座に破棄する。
  invalidateNotificationCountCache(me);
  // 自分の他の端末・他のタブのバッジも即座に消す
  pushUnreadChanged([me], { kind: "channel" });
  return NextResponse.json({ ok: true, applied: ops.length });
}
