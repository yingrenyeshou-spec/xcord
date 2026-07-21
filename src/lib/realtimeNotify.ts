import { prisma } from "./prisma";

/**
 * これまで like / reaction / repost / follow / comment(返信) / mention(投稿本文でのメンション)
 * の各通知は Prisma で DB に保存されるだけで、リアルタイムには一切プッシュされていなかった。
 * (通知一覧を開いた時 or ポーリングでしか気づけず、DiscordやXに比べて反映が遅い原因になっていた)
 *
 * このプロジェクトは Next.js と Socket.IO を同一プロセス・同一ポートで動かすカスタムサーバー
 * (server.js) 構成のため、API Route からも `global._io` 経由で直接ソケットへプッシュできる。
 * DB保存と同じ場所で呼び出すことで、通知の種類を問わず確実に即時反映されるようにする。
 */
export async function pushNotification(params: {
  recipientId: string;
  type: string;
  actorId?: string | null;
  entityId?: string | null;
  preview?: string | null;
  serverId?: string | null;
  contextLabel?: string | null;
  actor?: { id: string; username: string; displayName: string; avatarUrl: string | null } | null;
}) {
  try {
    const io = (global as any)._io;
    if (!io) return; // ローカルの `next dev` 単体起動時など、Socket.IOが無い環境では何もしない

    // actor をあらかじめ持っている場合(例: 一斉配信で同じ送信者を何百人にも送る場合)は
    // 呼び出し側から渡してもらい、受信者ごとにDB問い合わせが走らないようにする
    let actor = params.actor ?? null;
    if (actor === null && params.actorId) {
      actor = await prisma.user.findUnique({
        where: { id: params.actorId },
        select: { id: true, username: true, displayName: true, avatarUrl: true },
      });
    }

    io.to(`user:${params.recipientId}`).emit("notification:new", {
      type: params.type,
      actorId: params.actorId || null,
      actor,
      entityId: params.entityId || null,
      preview: params.preview || null,
      serverId: params.serverId || null,
      contextLabel: params.contextLabel || null,
      createdAt: new Date().toISOString(),
      read: false,
    });
  } catch (err) {
    // 通知プッシュの失敗は本来のAPI処理(いいね自体など)を失敗させてはいけないため握りつぶす
    console.error("[pushNotification] failed", err);
  }
}
