"use client";
import { io, Socket } from "socket.io-client";

let socket: Socket | null = null;

export function getSocket(): Socket {
  if (!socket) {
    const url = process.env.NEXT_PUBLIC_SOCKET_URL || "";
    socket = io(url || undefined, {
      // ゲームは1手ごとに往復するため、WebSocketを先に使う (polling優先だと
      // 1メッセージごとにHTTP往復が入り、無料プランの遅いサーバーでは体感で
      // 秒単位の遅れになる)。WebSocketがブロックされる回線では、接続が
      // 失敗すれば自動で polling にフォールバックする。timeout を短めにし、
      // 握手が宙ぶらりんのまま固まらないようにする。
      transports: ["websocket", "polling"],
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
