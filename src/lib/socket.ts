"use client";
import { io, Socket } from "socket.io-client";

let socket: Socket | null = null;

export function getSocket(): Socket {
  if (!socket) {
    const url = process.env.NEXT_PUBLIC_SOCKET_URL || "";
    socket = io(url || undefined, {
      // websocket 優先は一部の回線で初回接続がそのまま失敗し、polling への
      // フォールバックが働かず「再接続中…」のまま固まることがあったため、
      // 互換性の高い polling 優先に戻す。接続後に engine.io が自動で
      // websocket へアップグレードするため、定常時の速さは変わらない。
      transports: ["polling", "websocket"],
      autoConnect: true,
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 500,
      reconnectionDelayMax: 5000,
      timeout: 10000,
    });
  }
  return socket;
}

/** P0-1: 手動で切断された共有ソケットを繋ぎ直す。
 * socket.io-client では手動の disconnect() が自動再接続を止めるため、
 * connect() を呼ばない限り二度と繋がらない (JWT期限切れ後のキルチェーン)。
 * disconnect() → connect() で自動再接続も復活する。
 * JWT がまだ期限切れの間はサーバーが拒否するだけ (無害) で、再ログイン後に
 * 成功する。GamePanel の手動「再接続する」と同じ手順。 */
export function reconnectSocket(): void {
  const s = getSocket();
  try {
    if (s.connected) return;
    s.disconnect();
  } catch {
    /* 切断に失敗しても接続を試みる */
  }
  try {
    s.connect();
  } catch {
    /* 接続失敗は次の試行 (フォーカス復帰・手動ボタン) に任せる */
  }
}
