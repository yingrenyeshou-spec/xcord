// チャンネル通知の無音判定 (サーバー設定をフォールバックで見る)。
// GET /api/read-states のバッジ集計と同じ effectiveLevel の考え方。
// - チャンネルの muted / notifyLevel が優先、無ければサーバーの muted / notifyLevel。
// - メンション通知: muted または notifyLevel === "none" の人には送らない。
//   赤バッジ自体は残す (Discord と同じ意図のため、弾くのはプッシュ側のみ)。
// - 平文 (channel_message) 通知: 上記に加え notifyLevel === "mentions" の
//   人にも送らない (「メンションのみ」の人はメンション経路だけ受け取る)。
// 通常送信・Bot/Webhook・編集/削除・転送の全経路で同じ判定を使うこと。
import { prisma } from "./prisma";

export type ChannelNotifyLevel = { muted: boolean; level: string };

export async function getChannelNotifyLevels(
  userIds: string[],
  channelId: string,
  serverId: string
): Promise<Map<string, ChannelNotifyLevel>> {
  const [readStates, members] = await Promise.all([
    prisma.channelReadState.findMany({
      where: { userId: { in: userIds }, channelId },
      select: { userId: true, muted: true, notifyLevel: true },
    }),
    prisma.serverMember.findMany({
      where: { userId: { in: userIds }, serverId },
      select: { userId: true, muted: true, notifyLevel: true },
    }),
  ]);
  const channelByUser = new Map(readStates.map((s) => [s.userId, s]));
  const serverByUser = new Map(members.map((m) => [m.userId, m]));
  const out = new Map<string, ChannelNotifyLevel>();
  for (const id of userIds) {
    const ch = channelByUser.get(id);
    const sv = serverByUser.get(id);
    out.set(id, {
      muted: !!ch?.muted || !!sv?.muted,
      level: ch?.notifyLevel ?? sv?.notifyLevel ?? "all",
    });
  }
  return out;
}

// メンション通知を送ってよいか (無音なら false)。
export function canPushMention(level: ChannelNotifyLevel): boolean {
  return !level.muted && level.level !== "none";
}

// 平文通知を送ってよいか (無音・「メンションのみ」なら false)。
export function canPushPlain(level: ChannelNotifyLevel): boolean {
  return !level.muted && level.level !== "none" && level.level !== "mentions";
}
