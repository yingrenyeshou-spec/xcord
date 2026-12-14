import { prisma } from "@/lib/prisma";
import { hasServerPermission, canViewChannel } from "@/lib/permissions";
import { getRaisedHands, lowerHand } from "@/lib/stageHands";
import { isUserInVoiceChannel } from "@/lib/voiceRooms";

export type StageUser = {
  id: string;
  username: string | null;
  displayName: string | null;
  avatarUrl: string | null;
};

export type StageSpeakerUser = StageUser & {
  promotedById: string | null;
  createdAt: string | null;
  /** オーナー／MANAGE_CHANNELS 持ちは行が無くてもスピーカー。 */
  implicit: boolean;
  role: "owner" | "moderator" | "speaker";
};

const userSelect = { id: true, username: true, displayName: true, avatarUrl: true } as const;

/** ステージ用ルート共通の前提確認。サーバー＋チャンネル（stage 型のみ）
 * ＋メンバー＋閲覧権限を確認し、モデレーターかどうかも返す。 */
export async function getStageContext(serverId: string, channelId: string, userId: string) {
  const server = await prisma.server.findUnique({ where: { id: serverId } });
  if (!server) return { error: "見つかりません", status: 404 } as const;
  const channel = await prisma.channel.findUnique({
    where: { id: channelId },
    include: { allowedRoles: true, allowedMembers: true },
  });
  if (!channel || channel.serverId !== serverId) return { error: "見つかりません", status: 404 } as const;
  if (channel.type !== "stage") return { error: "ステージチャンネルではありません", status: 400 } as const;
  const isOwner = server.ownerId === userId;
  const member = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId, serverId } },
    include: { roles: { include: { role: true } } },
  });
  if (!member) return { error: "このサーバーのメンバーではありません", status: 403 } as const;
  const myRoles = member.roles.map((r) => r.role);
  if (!canViewChannel(channel, { isOwner, roles: myRoles, serverMemberId: member.id })) {
    return { error: "権限がありません", status: 403 } as const;
  }
  const isModerator = isOwner || hasServerPermission("MANAGE_CHANNELS", { isOwner, roles: myRoles });
  return { server, channel, member, myRoles, isOwner, isModerator } as const;
}

/** ステージのスピーカー全員。並び順はオーナー → モデレーター → 昇格した順。
 * StageSpeaker にはリレーションが無いため、ユーザー情報は別途まとめて取得する。 */
export async function getStageSpeakers(
  serverId: string,
  channelId: string,
  ownerId: string,
): Promise<StageSpeakerUser[]> {
  // 2026-12-08 日次 #15: モデレーター判定のためだけに全メンバー＋全ロールを
  // 読まない。MANAGE_CHANNELS を持つロールだけを絞り、そのロールのメンバーだけを取る。
  const [rows, moderatorRoleIds] = await Promise.all([
    prisma.stageSpeaker.findMany({ where: { channelId }, orderBy: { createdAt: "asc" } }),
    prisma.role.findMany({
      where: { serverId, permissions: { has: "MANAGE_CHANNELS" } },
      select: { id: true },
    }).then((roles) => roles.map((r) => r.id)),
  ]);
  const moderatorIds = new Set<string>();
  if (moderatorRoleIds.length > 0) {
    const moderatorMembers = await prisma.serverMemberRole.findMany({
      where: { roleId: { in: moderatorRoleIds } },
      select: { member: { select: { userId: true } } },
    });
    for (const m of moderatorMembers) moderatorIds.add(m.member.userId);
  }
  const ids = new Set<string>([ownerId, ...moderatorIds]);
  for (const r of rows) ids.add(r.userId);
  const users = await prisma.user.findMany({ where: { id: { in: [...ids] } }, select: userSelect });
  const byId = new Map(users.map((u) => [u.id, u]));
  const out: StageSpeakerUser[] = [];
  const pushUser = (
    id: string,
    promotedById: string | null,
    createdAt: Date | null,
    implicit: boolean,
    role: "owner" | "moderator" | "speaker",
  ) => {
    const u = byId.get(id);
    if (!u) return;
    out.push({
      id: u.id,
      username: u.username,
      displayName: u.displayName,
      avatarUrl: u.avatarUrl,
      promotedById,
      createdAt: createdAt ? createdAt.toISOString() : null,
      implicit,
      role,
    });
  };
  pushUser(ownerId, null, null, true, "owner");
  for (const id of [...moderatorIds].sort()) {
    if (id !== ownerId) pushUser(id, null, null, true, "moderator");
  }
  for (const r of rows) {
    if (r.userId === ownerId || moderatorIds.has(r.userId)) continue;
    pushUser(r.userId, r.promotedById, r.createdAt, false, "speaker");
  }
  return out;
}

/** GET / POST の共通レスポンス。スピーカー＋挙手＋自分の立場。 */
export async function buildStageState(
  serverId: string,
  channelId: string,
  ownerId: string,
  me: string,
  opts: { isOwner: boolean; isModerator: boolean },
) {
  const speakers = await getStageSpeakers(serverId, channelId, ownerId);
  const speakerIds = new Set(speakers.map((s) => s.id));
  const hands = getRaisedHands(channelId);
  // 2026-11-24 1341 #15: 退出・切断・キック後に挙手だけ最大 10 分残る
  // 幽霊を出さない。挙手はボイス参加者のみ可能 (raise ルートで在籍を
  // 403 チェック) ため、在籍者以外は表示から外すと同時に Map からも
  // 下げておく (次回以降の取得にも残らない)。leave／切断／グループ
  // キックはいずれも voiceRooms から外す経路のため、在籍フィルタ1か所で
  // 3経路をまとめて覆える。isUserInVoiceChannel は global._voiceRooms が
  // 無い環境では false を返す (fail-closed。2026-12-08 日次 #27) ため、
  // その場合は挙手が表示から外れる（次回以降の取得にも残らない）。
  // なお server.js (素の node 起動・ts-node 無し) から TS の lowerHand を
  // require できないため、server.js 側への呼び出し追加は行わない。
  const presentHands: typeof hands = [];
  for (const h of hands) {
    if (isUserInVoiceChannel(channelId, h.userId)) presentHands.push(h);
    else lowerHand(channelId, h.userId);
  }
  const handUserIds = presentHands.map((h) => h.userId);
  const handUsers = handUserIds.length
    ? await prisma.user.findMany({ where: { id: { in: handUserIds } }, select: userSelect })
    : [];
  const handById = new Map(handUsers.map((u) => [u.id, u]));
  const raisedHands = presentHands
    .filter((h) => handById.has(h.userId) && !speakerIds.has(h.userId))
    .map((h) => {
      const u = handById.get(h.userId)!;
      return {
        id: u.id,
        username: u.username,
        displayName: u.displayName,
        avatarUrl: u.avatarUrl,
        raisedAt: new Date(h.raisedAt).toISOString(),
      };
    });
  return {
    channelId,
    speakers,
    raisedHands,
    isSpeaker: speakerIds.has(me),
    isModerator: opts.isModerator,
    isOwner: opts.isOwner,
    handRaised: presentHands.some((h) => h.userId === me),
  };
}

/**
 * 2026-12-13 1341 #15: キック／BAN／退出（Bot削除含む）時に、その
 * サーバーの全ステージチャンネル分の StageSpeaker 行と挙手を消し、
 * スピーカー一覧を配信し直す。従来は行が残り、非メンバーが一覧に
 * 表示され続け、再参加すると昇格なしに即スピーカーへ復活した
 * (StageSpeaker にリレーションが無く、メンバー削除でカスケードしない)。
 */
export async function removeStageSpeakerFromServer(serverId: string, userId: string, ownerId: string) {
  const stageChannels = await prisma.channel.findMany({
    where: { serverId, type: "stage" },
    select: { id: true },
  });
  if (stageChannels.length === 0) return;
  const channelIds = stageChannels.map((c) => c.id);
  await prisma.stageSpeaker.deleteMany({
    where: { userId, channelId: { in: channelIds } },
  }).catch(() => null);
  for (const channelId of channelIds) {
    lowerHand(channelId, userId);
    await broadcastStageSpeakers(serverId, channelId, ownerId);
  }
}

/** スピーカー変更を voice:<channelId> ルームへ送る。
 * pushGameState（src/lib/gameApi.ts）と同じ形。REST から呼ぶ。 */
export async function broadcastStageSpeakers(serverId: string, channelId: string, ownerId: string) {
  try {
    const io = (global as any)._io;
    if (!io) return;
    const speakers = await getStageSpeakers(serverId, channelId, ownerId);
    io.to(`voice:${channelId}`).emit("stage:speakers", {
      channelId,
      speakers: speakers.map((s) => s.id),
    });
    // 2026-12-07 連続スイープ 2141 #10: ボイス未参加のチャンネル閲覧者にも
    // 届ける。broadcastVoiceState と同じく voice-list:<channelId> 購読者へも
    // 送る (StagePanel は voice-list 経由で購読しているため、無いと 30秒の
    // SWR ポーリング頼みで挙手・昇格が最大30秒遅れる)。
    io.to(`voice-list:${channelId}`).emit("stage:speakers", {
      channelId,
      speakers: speakers.map((s) => s.id),
    });
    // E4 (196S P1 C-P1-4) 根本修正：昇格・降格時にサーバー側の発言可否キャッシュ
    // (socket.data.voiceCanSpeak) も同期する。join 時と toggle-audio 時にしか
    // 更新されないため、降格した聴衆が voice:audio-level を送り続けられた。
    // getStageSpeakers の返す集合 (オーナー＋MANAGE_CHANNELS＋StageSpeaker 行) は
    // server.js の canSpeakInVoiceChannel と同じ定義のため、そのまま使える。
    // 降格した人の voiceRooms 側 audio も false にし、voice:audio-changed を
    // 送って全クライアントの表示も揃える。昇格した人はキャッシュだけ更新し、
    // マイクのオン／オフは本人の操作に任せる (勝手にオンにしない)。
    const speakerIds = new Set(speakers.map((s) => s.id));
    const room = io.sockets?.adapter?.rooms?.get(`voice:${channelId}`) as Set<string> | undefined;
    if (room) {
      const voiceRooms = (global as any)._voiceRooms as
        | Map<string, Map<string, { userId: string; audio: boolean; video?: boolean; screenSharing?: boolean; canSpeak?: boolean }>>
        | undefined;
      const voiceRoom = voiceRooms?.get(channelId);
      for (const socketId of room) {
        const sock = io.sockets?.sockets?.get(socketId);
        if (!sock || typeof sock.data?.userId !== "string") continue;
        const canSpeak = speakerIds.has(sock.data.userId);
        sock.data.voiceCanSpeak = canSpeak;
        const participant = voiceRoom?.get(socketId);
        // 2026-12-14 連続スイープ 2141 #2: 受信側が非スピーカーの
        // トラックを破棄できるよう participant.canSpeak も同期し、
        // 降格時は映像・画面共有の申告も落とす。
        if (participant) participant.canSpeak = canSpeak;
        if (!canSpeak && participant) {
          if (participant.audio) {
            participant.audio = false;
            io.to(`voice:${channelId}`).emit("voice:audio-changed", {
              socketId,
              userId: participant.userId,
              audio: false,
            });
          }
          participant.video = false;
          participant.screenSharing = false;
        }
      }
      // 2141 #2: canSpeak の変化を voice:state で即配信する (受信側の
      // トラック破棄・復帰が次の状態配信まで遅れないように)。
      if (voiceRoom) {
        const participants = Array.from(voiceRoom.values()).map((participant) => {
          const out: Record<string, unknown> = {};
          for (const [key, value] of Object.entries(participant || {})) {
            if (!key.startsWith("_")) out[key] = value;
          }
          return out;
        });
        io.to(`voice:${channelId}`).emit("voice:state", { channelId, participants });
        io.to(`voice-list:${channelId}`).emit("voice:state", { channelId, participants });
      }
    }
  } catch (err) {
    console.error("[broadcastStageSpeakers] failed", err);
  }
}

/** 2026-12-13 1341 #6: サーバー内の全ステージチャンネルへスピーカー状態を
 * 再配信する。ロール編集／削除・ロール外し・オーナー譲渡で
 * MANAGE_CHANNELS 持ち／オーナーの顔ぶれが変わっても、従来は
 * broadcastStageSpeakers が呼ばれず、発言権を失った人が話し続けられた
 * (server.js の recheckServerVoiceAccess の canSpeak 再計算と併用する)。 */
export async function broadcastAllStageSpeakers(serverId: string) {
  try {
    const [server, channels] = await Promise.all([
      prisma.server.findUnique({ where: { id: serverId }, select: { ownerId: true } }),
      prisma.channel.findMany({ where: { serverId, type: "stage" }, select: { id: true } }),
    ]);
    if (!server || channels.length === 0) return;
    await Promise.all(
      channels.map((channel) => broadcastStageSpeakers(serverId, channel.id, server.ownerId)),
    );
  } catch (err) {
    console.error("[broadcastAllStageSpeakers] failed", err);
  }
}
