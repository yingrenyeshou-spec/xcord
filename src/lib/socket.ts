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
