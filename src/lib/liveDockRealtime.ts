// OBSドック (読み取り専用) 向け Socket.IO 配信。
// ドックソケットは server.js の io.use でドックトークンを検証され、
// `live-dock:<streamId>` 部屋にだけ入る。視聴者向け `live:<streamId>`
// とは分ける (フォロワーの実名表示など、配信者本人向けの内容を
// 視聴者部屋へ混ぜないため)。送信・モデレーションの入口は無い。
// global._io が無い環境 (next dev 単体) では何もしない。

export function liveDockRoom(streamId: string): string {
  return `live-dock:${streamId}`;
}

function dockIo(): any | null {
  return (global as any)._io ?? null;
}

export type LiveDockChatMessage = {
  id: string;
  content: string;
  createdAt: string | Date;
  user: {
    id: string;
    username: string;
    displayName: string | null;
    avatarUrl?: string | null;
    isVerified?: boolean;
  };
};

export function emitLiveDockMessage(streamId: string, message: LiveDockChatMessage): void {
  try {
    const io = dockIo();
    if (!io || !streamId || !message?.id) return;
    io.to(liveDockRoom(streamId)).emit("live:message", {
      streamId,
      message: {
        ...message,
        createdAt:
          message.createdAt instanceof Date
            ? message.createdAt.toISOString()
            : message.createdAt,
      },
    });
  } catch (err) {
    console.error("[live.dock.message] failed", err);
  }
}

export function emitLiveDockMessageDeleted(streamId: string, messageId: string): void {
  try {
    const io = dockIo();
    if (!io || !streamId || !messageId) return;
    io.to(liveDockRoom(streamId)).emit("live:message-deleted", { streamId, messageId });
  } catch (err) {
    console.error("[live.dock.message-deleted] failed", err);
  }
}

export function emitLiveDockFollow(streamId: string, event: unknown): void {
  try {
    const io = dockIo();
    if (!io || !streamId || !event) return;
    io.to(liveDockRoom(streamId)).emit("live:follow", event);
  } catch (err) {
    console.error("[live.dock.follow] failed", err);
  }
}

export function emitLiveDockLike(streamId: string, likeCount: number): void {
  try {
    const io = dockIo();
    if (!io || !streamId || !Number.isFinite(likeCount)) return;
    io.to(liveDockRoom(streamId)).emit("live:like", { streamId, likeCount });
  } catch (err) {
    console.error("[live.dock.like] failed", err);
  }
}

// ドックURL再発行 (dockTokenVersion 更新) 時、旧世代のドックソケットを
// その場で切る。REST はバージョン不一致で 401 になるが、接続済み
// ソケットは切らないとトークン期限 (最大12時間) まで受信し続けるため。
export async function disconnectStaleLiveDockSockets(
  streamId: string,
  currentVersion: number
): Promise<void> {
  try {
    const io = dockIo();
    if (!io || !streamId) return;
    const sockets = await io.in(liveDockRoom(streamId)).fetchSockets().catch(() => []);
    for (const fetched of sockets) {
      if (fetched.data?.isLiveDock && fetched.data?.dockTokenVersion !== currentVersion) {
        const live = io.sockets.sockets.get(fetched.id);
        if (live) {
          try { live.emit("live:dock-revoked", { streamId }); } catch { /* noop */ }
          live.disconnect(true);
        }
      }
    }
  } catch (err) {
    console.error("[live.dock.revoke] failed", err);
  }
}
