"use client";
import { io, Socket } from "socket.io-client";

let socket: Socket | null = null;

export function getSocket(): Socket {
  if (!socket) {
    const url = process.env.NEXT_PUBLIC_SOCKET_URL || "";
    socket = io(url || undefined, {
      // LAT-WS (2026-11-20): websocket 優先に戻す。定常時は websocket の
      // 方がポーリングより速く (余計な HTTP ラウンドトリップが無い)、
      // 対戦・マリオ協力の入力遅延に直結する。
      // tryAllTransports: true が必須: engine.io-client の既定 (false)
      // では、最初のトランスポート (websocket) のハンドシェイク失敗が
      // 即 connect_error になり、polling へのフォールバックは働かない
      // (これが過去の「websocket 優先で初回接続が失敗し再接続中のまま
      // 固まる」の原因。probe で再現・確認済み:
      // round-latency-2026-11-20-report.md)。
      // tryAllTransports: true なら、websocket 失敗時に polling へ
      // 自動で切り替わる (probe B2 で確認: polling-only サーバーへ
      // 1秒以内に polling で接続)。
      transports: ["websocket", "polling"],
      tryAllTransports: true,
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
