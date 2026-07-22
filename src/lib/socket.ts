"use client";
import { io, Socket } from "socket.io-client";

let socket: Socket | null = null;

export function getSocket(): Socket {
  if (!socket) {
    const url = process.env.NEXT_PUBLIC_SOCKET_URL || "";
    socket = io(url || undefined, {
      // "websocket" を先頭にすると、WebSocketがブロックされる回線(社内プロキシ・一部モバイル回線・
      // 一部のアプリ内ブラウザなど)で初回接続がそのまま失敗し、pollingへのフォールバックが
      // うまく働かないことがある。端末によってオンライン表示(presence)が出ない不具合の原因だったため、
      // 互換性の高い「pollingで確立 → websocketへアップグレード」の順に変更。
      transports: ["polling", "websocket"],
      autoConnect: true,
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 500,
      reconnectionDelayMax: 5000,
      timeout: 20000,
    });
  }
  return socket;
}
