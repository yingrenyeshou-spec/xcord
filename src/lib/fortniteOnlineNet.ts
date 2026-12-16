// フォートナイト Plan B：サーバー権威 1v1 オンライン対戦のソケット通信層。
// 2026-11-25・オンライン神改善ラウンド C班（Plan B 土台）。
// リズム対戦（rhythmVersusNet.ts）・マリオ協力（marioCoopNet.ts）と同じ作り：
// emitWithAck（8秒タイムアウト）＋ socket.on の購読集合。部屋コードは 6文字。
// サーバー権威のため、クライアント→サーバーは入力（FortniteOnlineInput）だけを
// 20Hz で送る。位置・体力・武器・スコアは送らない（送ってもサーバーは読まない）。
// スナップショット（FortniteOnlineSnapshot）は 20Hz でサーバーから届く。
// 大人数・ボイス・観戦は対象外（次ラウンド）。
"use client";
import { getSocket } from "@/lib/socket";
import type {
  FortniteOnlineInput,
  FortniteOnlinePeerEvent,
  FortniteOnlineSession,
  FortniteOnlineSnapshot,
} from "./fortniteTypes";

export type FortniteOnlineAck = {
  ok: boolean;
  error?: string;
  roomId?: string;
  code?: string;
  /** 自分のスロット（0=ホスト／1=ゲスト）。 */
  slot?: number;
  hostName?: string;
  guestName?: string;
  peerName?: string;
  firstTo?: number;
  /** 再参加時の現在のフェーズ（waiting / countdown / fighting / respawn / ended）。 */
  phase?: string;
};

const ERROR_TEXT: Record<string, string> = {
  unauthorized: "ログインが必要です。ログインし直してください。",
  "rate-limited": "部屋の作成回数が多すぎます。しばらく待ってください。",
  "not-found": "部屋が見つかりませんでした。コードを確認してください。",
  full: "部屋は満員です。",
  "creator-gone": "部屋の作成者がいなくなったため、参加できませんでした。",
  denied: "部屋に参加できません。",
  timeout: "サーバーからの応答がありませんでした。接続を確認してください。",
  failed: "通信に失敗しました。もう一度お試しください。",
};

let roomId: string | null = null;
let mySlot: 0 | 1 | null = null;
let peerName: string | null = null;
let firstTo = 5;
let listenersBound = false;

const peerJoinedCbs = new Set<(info: FortniteOnlinePeerEvent) => void>();
const peerLeftCbs = new Set<(info: FortniteOnlinePeerEvent) => void>();
const snapshotCbs = new Set<(snap: FortniteOnlineSnapshot) => void>();
const forfeitCbs = new Set<(info: FortniteOnlinePeerEvent) => void>();
const errorCbs = new Set<(message: string) => void>();

function emitWithAck(event: string, payload: unknown, timeoutMs = 8000): Promise<FortniteOnlineAck> {
  const socket = getSocket();
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        resolve({ ok: false, error: "timeout" });
      }
    }, timeoutMs);
    socket.emit(event, payload, (res: FortniteOnlineAck) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(res && typeof res === "object" ? res : { ok: false, error: "failed" });
    });
  });
}

function reportAckError(res: FortniteOnlineAck) {
  if (res.ok) return;
  const msg = ERROR_TEXT[res.error || "failed"] || ERROR_TEXT.failed;
  for (const cb of errorCbs) cb(msg);
}

function applySession(res: FortniteOnlineAck) {
  if (!res.roomId) return;
  roomId = res.roomId;
  mySlot = res.slot === 1 ? 1 : 0;
  if (typeof res.firstTo === "number" && (res.firstTo === 5 || res.firstTo === 7 || res.firstTo === 10)) {
    firstTo = res.firstTo;
  }
  const other = mySlot === 0 ? res.guestName : res.hostName;
  if (typeof other === "string" && other) peerName = other;
  else if (typeof res.peerName === "string" && res.peerName) peerName = res.peerName;
}

function bindListeners() {
  if (listenersBound) return;
  listenersBound = true;
  const socket = getSocket();
  socket.on("fortnite:peer-joined", (info: FortniteOnlinePeerEvent) => {
    if (!info || info.roomId !== roomId) return;
    if (typeof info.slot === "number" && info.slot !== mySlot && typeof info.name === "string") {
      peerName = info.name;
    }
    for (const cb of peerJoinedCbs) cb(info);
  });
  socket.on("fortnite:peer-left", (info: FortniteOnlinePeerEvent) => {
    if (!info || info.roomId !== roomId) return;
    if (typeof info.slot === "number" && info.slot !== mySlot) peerName = null;
    for (const cb of peerLeftCbs) cb(info);
  });
  socket.on("fortnite:snapshot", (snap: FortniteOnlineSnapshot) => {
    if (!snap || snap.roomId !== roomId || typeof snap.seq !== "number") return;
    for (const cb of snapshotCbs) cb(snap);
  });
  socket.on("fortnite:forfeit", (info: FortniteOnlinePeerEvent) => {
    if (!info || info.roomId !== roomId) return;
    for (const cb of forfeitCbs) cb(info);
  });
  // 切断から復帰したら同じコードで再参加する（サーバー側が同一ユーザー
  // として復帰させ、相手へ fortnite:peer-joined を再送する。30秒の猶予内
  // なら試合は残っている）。再参加に失敗したらセッションを捨てる。
  socket.on("connect", () => {
    if (!roomId) return;
    const rid = roomId;
    socket.emit("fortnite:join", { code: rid }, (res: FortniteOnlineAck) => {
      if (res && res.ok && res.roomId === rid) {
        applySession(res);
      } else if (res && !res.ok) {
        roomId = null;
        mySlot = null;
        peerName = null;
        reportAckError(res);
      }
    });
  });
}

/** 部屋を作る（ホスト = スロット0）。成功時は { roomId, code } が返る。 */
export async function createOnlineRoom(firstToValue: number): Promise<{ roomId: string; code: string } | null> {
  bindListeners();
  const ft = firstToValue === 7 || firstToValue === 10 ? firstToValue : 5;
  const res = await emitWithAck("fortnite:create", { firstTo: ft });
  if (res.ok && res.roomId) {
    roomId = res.roomId;
    mySlot = 0;
    peerName = null;
    firstTo = ft;
    return { roomId: res.roomId, code: res.code || res.roomId };
  }
  reportAckError(res);
  return null;
}

/** コードで部屋に参加する（ゲスト = スロット1）。 */
export async function joinOnlineRoom(code: string): Promise<FortniteOnlineSession | null> {
  bindListeners();
  const c = code.trim().toUpperCase();
  if (!c) return null;
  const res = await emitWithAck("fortnite:join", { code: c });
  if (res.ok && res.roomId) {
    applySession(res);
    return {
      roomId: res.roomId,
      code: res.roomId,
      slot: mySlot ?? 1,
      peerName: mySlot === 1 ? (typeof res.hostName === "string" ? res.hostName : null) : null,
      firstTo,
    };
  }
  reportAckError(res);
  return null;
}

/** 現在のセッション情報（ロビー→ゲームへの受け渡し用）。 */
export function getOnlineSession(): FortniteOnlineSession | null {
  if (!roomId || mySlot === null) return null;
  return { roomId, code: roomId, slot: mySlot, peerName, firstTo };
}

/** 準備完了（両者揃ったらサーバーがカウントダウンを開始する）。 */
export function sendOnlineReady() {
  if (!roomId) return;
  const socket = getSocket();
  if (!socket.connected) return;
  socket.emit("fortnite:ready", { roomId });
}

/** 自分の入力を送る（20Hz で呼ぶ。fire-and-forget）。 */
export function sendOnlineInput(input: FortniteOnlineInput): boolean {
  if (!roomId) return false;
  const socket = getSocket();
  if (!socket.connected) return false;
  socket.emit("fortnite:input", { roomId, input });
  return true;
}

/** 部屋から抜ける（明示的な退出。切断とは別）。 */
export function leaveOnlineRoom() {
  if (roomId) {
    const socket = getSocket();
    if (socket.connected) socket.emit("fortnite:leave", { roomId });
  }
  roomId = null;
  mySlot = null;
  peerName = null;
}

export function getOnlineRoomId() {
  return roomId;
}
export function getOnlineSlot() {
  return mySlot;
}
export function getOnlinePeerName() {
  return peerName;
}
export function isOnlineSocketConnected() {
  return getSocket().connected;
}

export function onOnlinePeerJoined(cb: (info: FortniteOnlinePeerEvent) => void) {
  peerJoinedCbs.add(cb);
}
export function offOnlinePeerJoined(cb: (info: FortniteOnlinePeerEvent) => void) {
  peerJoinedCbs.delete(cb);
}
export function onOnlinePeerLeft(cb: (info: FortniteOnlinePeerEvent) => void) {
  peerLeftCbs.add(cb);
}
export function offOnlinePeerLeft(cb: (info: FortniteOnlinePeerEvent) => void) {
  peerLeftCbs.delete(cb);
}
export function onOnlineSnapshot(cb: (snap: FortniteOnlineSnapshot) => void) {
  snapshotCbs.add(cb);
}
export function offOnlineSnapshot(cb: (snap: FortniteOnlineSnapshot) => void) {
  snapshotCbs.delete(cb);
}
export function onOnlineForfeit(cb: (info: FortniteOnlinePeerEvent) => void) {
  forfeitCbs.add(cb);
}
export function offOnlineForfeit(cb: (info: FortniteOnlinePeerEvent) => void) {
  forfeitCbs.delete(cb);
}
export function onOnlineError(cb: (message: string) => void) {
  errorCbs.add(cb);
}
export function offOnlineError(cb: (message: string) => void) {
  errorCbs.delete(cb);
}
