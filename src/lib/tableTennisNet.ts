// 卓球オンライン 1v1 のソケット通信層。
// 2026-11-26・卓球オンラインチーム。
// フォートナイト Plan B（fortniteOnlineNet.ts）・マリオ協力
// （marioCoopNet.ts）と同じ作り：emitWithAck（8秒タイムアウト）＋
// socket.on の購読集合。部屋コードは 6文字。
// サーバー権威のため、クライアント→サーバーはラケットの目標位置＋
// サーブ指示（TableTennisInput）だけを 20Hz で送る。ラケット位置・
// ボール・スコア・サーブ権は送らない（送ってもサーバーは読まない）。
// スナップショット（TableTennisSnapshot）は 20Hz でサーバーから届く。
// 予測・補間は tableTennisPredict.ts（既定 ON・?predict=0 で無効化）。
// 招待リンクは /games?tableTennis=<コード>（マリオ協力の
// /games?marioCoop=<コード> と同じ型）。
"use client";
import { getSocket } from "@/lib/socket";
import {
  displayTableTennisBall,
  interpolateTableTennisPaddle,
  isTableTennisPredictionEnabled,
  predictTableTennisBall,
} from "./tableTennisPredict";

export { displayTableTennisBall, interpolateTableTennisPaddle, isTableTennisPredictionEnabled, predictTableTennisBall };

/** クライアント→サーバー：ラケットの目標位置（cm）＋サーブ指示。 */
export type TableTennisInput = {
  /** 目標 x（-170〜170。自分の可動域はサーバーが絞る）。 */
  px: number;
  /** 目標 y（-90〜90）。 */
  py: number;
  /** サーブする（false→true の立ち上がりで 1 回だけ有効）。 */
  serve: boolean;
  /** サーブの狙い（-1〜1。横方向）。 */
  aimY: number;
};

export type TableTennisBall = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  spin: number;
  heldBy: number;
};

export type TableTennisPaddle = { slot: number; x: number; y: number } | null;

export type TableTennisEvent = {
  type: string;
  scorerSlot?: number;
  winnerSlot?: number;
  winnerId?: string | null;
  loserSlot?: number;
  by?: number;
  scores?: number[];
  at?: number;
};

/** サーバー→クライアント：20Hz のスナップショット。 */
export type TableTennisSnapshot = {
  roomId: string;
  seq: number;
  time: number;
  phase: "waiting" | "countdown" | "serve" | "rally" | "point" | "ended";
  countdownLeft: number;
  pointLeft: number;
  round: number;
  scores: number[];
  serveBy: number;
  winnerId: string | null;
  winnerSlot: number;
  ball: TableTennisBall;
  paddles: [TableTennisPaddle, TableTennisPaddle];
  events: TableTennisEvent[];
};

export type TableTennisSession = {
  roomId: string;
  code: string;
  slot: 0 | 1;
  peerName: string | null;
};

export type TableTennisAck = {
  ok: boolean;
  error?: string;
  roomId?: string;
  code?: string;
  slot?: number;
  hostName?: string;
  guestName?: string;
  peerName?: string;
  /** 再参加時の現在のフェーズ。 */
  phase?: string;
  scores?: number[];
  serveBy?: number;
};

export type TableTennisPeerEvent = {
  roomId: string;
  slot: number;
  name?: string;
  winnerSlot?: number;
  reason?: string;
  graceMs?: number;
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
/** 最新スナップショットとその直前（相手ラケットの補間用）。 */
let lastSnapshot: TableTennisSnapshot | null = null;
let prevSnapshot: TableTennisSnapshot | null = null;
let lastSnapshotAt = 0;
/** 直近の RTT 推定（ms。socket.io の engine round-trip を使う）。 */
let lastRttMs = 0;
let listenersBound = false;

const peerJoinedCbs = new Set<(info: TableTennisPeerEvent) => void>();
const peerLeftCbs = new Set<(info: TableTennisPeerEvent) => void>();
const snapshotCbs = new Set<(snap: TableTennisSnapshot) => void>();
const forfeitCbs = new Set<(info: TableTennisPeerEvent) => void>();
const errorCbs = new Set<(message: string) => void>();

function emitWithAck(event: string, payload: unknown, timeoutMs = 8000): Promise<TableTennisAck> {
  const socket = getSocket();
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        resolve({ ok: false, error: "timeout" });
      }
    }, timeoutMs);
    socket.emit(event, payload, (res: TableTennisAck) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(res && typeof res === "object" ? res : { ok: false, error: "failed" });
    });
  });
}

function reportAckError(res: TableTennisAck) {
  if (res.ok) return;
  const msg = ERROR_TEXT[res.error || "failed"] || ERROR_TEXT.failed;
  for (const cb of errorCbs) cb(msg);
}

function applySession(res: TableTennisAck) {
  if (!res.roomId) return;
  roomId = res.roomId;
  mySlot = res.slot === 1 ? 1 : 0;
  const other = mySlot === 0 ? res.guestName : res.hostName;
  if (typeof other === "string" && other) peerName = other;
  else if (typeof res.peerName === "string" && res.peerName) peerName = res.peerName;
}

function bindListeners() {
  if (listenersBound) return;
  listenersBound = true;
  const socket = getSocket();
  socket.on("tabletennis:peer-joined", (info: TableTennisPeerEvent) => {
    if (!info || info.roomId !== roomId) return;
    if (typeof info.slot === "number" && info.slot !== mySlot && typeof info.name === "string") {
      peerName = info.name;
    }
    for (const cb of peerJoinedCbs) cb(info);
  });
  socket.on("tabletennis:peer-left", (info: TableTennisPeerEvent) => {
    if (!info || info.roomId !== roomId) return;
    if (typeof info.slot === "number" && info.slot !== mySlot) peerName = null;
    for (const cb of peerLeftCbs) cb(info);
  });
  socket.on("tabletennis:snapshot", (snap: TableTennisSnapshot) => {
    if (!snap || snap.roomId !== roomId || typeof snap.seq !== "number") return;
    // 古いスナップショットは捨てる（seq 単調増加）。
    if (lastSnapshot && snap.seq <= lastSnapshot.seq) return;
    prevSnapshot = lastSnapshot;
    lastSnapshot = snap;
    lastSnapshotAt = Date.now();
    for (const cb of snapshotCbs) cb(snap);
  });
  socket.on("tabletennis:forfeit", (info: TableTennisPeerEvent) => {
    if (!info || info.roomId !== roomId) return;
    for (const cb of forfeitCbs) cb(info);
  });
  // 切断から復帰したら同じコードで再参加する（サーバー側が同一ユーザー
  // として復帰させ、相手へ tabletennis:peer-joined を再送する。30秒の
  // 猶予内なら試合は残っている）。再参加に失敗したらセッションを捨てる。
  socket.on("connect", () => {
    if (!roomId) return;
    const rid = roomId;
    socket.emit("tabletennis:join", { code: rid }, (res: TableTennisAck) => {
      if (res && res.ok && res.roomId === rid) {
        applySession(res);
      } else if (res && !res.ok) {
        roomId = null;
        mySlot = null;
        peerName = null;
        lastSnapshot = null;
        prevSnapshot = null;
        reportAckError(res);
      }
    });
  });
}

/** 部屋を作る（ホスト = スロット0）。成功時は { roomId, code } が返る。 */
export async function createTableTennisRoom(): Promise<{ roomId: string; code: string } | null> {
  bindListeners();
  const res = await emitWithAck("tabletennis:create", {});
  if (res.ok && res.roomId) {
    roomId = res.roomId;
    mySlot = 0;
    peerName = null;
    lastSnapshot = null;
    prevSnapshot = null;
    return { roomId: res.roomId, code: res.code || res.roomId };
  }
  reportAckError(res);
  return null;
}

/** コードで部屋に参加する（ゲスト = スロット1）。 */
export async function joinTableTennisRoom(code: string): Promise<TableTennisSession | null> {
  bindListeners();
  const c = code.trim().toUpperCase();
  if (!c) return null;
  const res = await emitWithAck("tabletennis:join", { code: c });
  if (res.ok && res.roomId) {
    applySession(res);
    return {
      roomId: res.roomId,
      code: res.roomId,
      slot: mySlot ?? 1,
      peerName: mySlot === 1 ? (typeof res.hostName === "string" ? res.hostName : null) : null,
    };
  }
  reportAckError(res);
  return null;
}

/** 招待リンク（マリオ協力の /games?marioCoop=<コード> と同じ型）。 */
export function tableTennisInviteLink(code: string): string {
  const c = code.trim().toUpperCase();
  const origin = typeof location !== "undefined" ? location.origin : "";
  return `${origin}/games?tableTennis=${encodeURIComponent(c)}`;
}

/** 招待リンクからコードを取り出す（/games?tableTennis=<コード> 用）。 */
export function tableTennisCodeFromSearch(search?: string): string | null {
  const s =
    typeof search === "string"
      ? search
      : typeof location !== "undefined"
        ? location.search
        : "";
  if (!s) return null;
  try {
    const code = new URLSearchParams(s).get("tableTennis");
    return code ? code.trim().toUpperCase() : null;
  } catch {
    return null;
  }
}

/** 現在のセッション情報（ロビー→ゲームへの受け渡し用）。 */
export function getTableTennisSession(): TableTennisSession | null {
  if (!roomId || mySlot === null) return null;
  return { roomId, code: roomId, slot: mySlot, peerName };
}

/** 準備完了（両者揃ったらサーバーがカウントダウンを開始する）。 */
export function sendTableTennisReady() {
  if (!roomId) return;
  const socket = getSocket();
  if (!socket.connected) return;
  socket.emit("tabletennis:ready", { roomId });
}

/** 自分の入力を送る（20Hz で呼ぶ。fire-and-forget）。 */
export function sendTableTennisInput(input: TableTennisInput) {
  if (!roomId) return;
  const socket = getSocket();
  if (!socket.connected) return;
  socket.emit("tabletennis:input", { roomId, input });
}

/** 部屋から抜ける（明示的な退出。切断とは別）。 */
export function leaveTableTennisRoom() {
  if (roomId) {
    const socket = getSocket();
    if (socket.connected) socket.emit("tabletennis:leave", { roomId });
  }
  roomId = null;
  mySlot = null;
  peerName = null;
  lastSnapshot = null;
  prevSnapshot = null;
}

/**
 * 表示用スナップショット。最新スナップショットを土台に、
 * - 自分のラケット：ローカルの目標位置を即表示（予測）
 * - ボール：経過時間＋RTT/2 だけ外挿（予測）
 * - 相手ラケット：直近 2 件の間で補間
 * スコア・フェーズ・サーブ権・勝者はスナップショット準拠（予測しない）。
 * 予測 OFF（?predict=0）のときは最新スナップショットをそのまま返す。
 */
export function getTableTennisDisplaySnapshot(
  myTarget: { px: number; py: number } | null,
  nowMs = Date.now(),
): TableTennisSnapshot | null {
  if (!lastSnapshot) return null;
  if (!isTableTennisPredictionEnabled()) return lastSnapshot;
  const snap = lastSnapshot;
  const myIdx = mySlot ?? 0;
  const oppIdx = myIdx === 0 ? 1 : 0;
  // displayTableTennisBall の戻り値は heldBy が任意（TableTennisBallState）
  // だが、入力は snap.ball（heldBy 必須）で予測は heldBy を変えないため、
  // snap の値をそのまま使う。型上も TableTennisBall（heldBy 必須）にする。
  const ball: TableTennisBall = {
    ...displayTableTennisBall(snap.ball, lastSnapshotAt, nowMs, lastRttMs, true),
    heldBy: snap.ball.heldBy,
  };
  const paddles: [TableTennisPaddle, TableTennisPaddle] = [snap.paddles[0], snap.paddles[1]];
  if (myTarget && snap.paddles[myIdx]) {
    paddles[myIdx] = { slot: myIdx, x: myTarget.px, y: myTarget.py };
  }
  if (prevSnapshot && prevSnapshot.paddles[oppIdx] && snap.paddles[oppIdx]) {
    // 補間率：最新スナップショット到着からの経過を 50ms（1ティック）
    // で割る。alpha は 0〜1 に丸める（次スナップショットで上書きされる）。
    const alpha = Math.max(0, Math.min(1, (nowMs - lastSnapshotAt) / 50));
    const interp = interpolateTableTennisPaddle(
      prevSnapshot.paddles[oppIdx] ? { x: prevSnapshot.paddles[oppIdx]!.x, y: prevSnapshot.paddles[oppIdx]!.y } : null,
      snap.paddles[oppIdx] ? { x: snap.paddles[oppIdx]!.x, y: snap.paddles[oppIdx]!.y } : null,
      alpha,
    );
    if (interp && snap.paddles[oppIdx]) {
      paddles[oppIdx] = { slot: oppIdx, x: interp.x, y: interp.y };
    }
  }
  return { ...snap, ball, paddles };
}

/** RTT 推定を更新する（描画側が socket.io の RTT を入れる。任意）。 */
export function setTableTennisRttMs(rttMs: number) {
  if (typeof rttMs === "number" && Number.isFinite(rttMs) && rttMs >= 0) {
    lastRttMs = rttMs;
  }
}

export function getTableTennisRoomId() {
  return roomId;
}
export function getTableTennisSlot() {
  return mySlot;
}
export function getTableTennisPeerName() {
  return peerName;
}
export function getTableTennisLastSnapshot() {
  return lastSnapshot;
}
export function isTableTennisSocketConnected() {
  return getSocket().connected;
}

export function onTableTennisPeerJoined(cb: (info: TableTennisPeerEvent) => void) {
  peerJoinedCbs.add(cb);
}
export function offTableTennisPeerJoined(cb: (info: TableTennisPeerEvent) => void) {
  peerJoinedCbs.delete(cb);
}
export function onTableTennisPeerLeft(cb: (info: TableTennisPeerEvent) => void) {
  peerLeftCbs.add(cb);
}
export function offTableTennisPeerLeft(cb: (info: TableTennisPeerEvent) => void) {
  peerLeftCbs.delete(cb);
}
export function onTableTennisSnapshot(cb: (snap: TableTennisSnapshot) => void) {
  snapshotCbs.add(cb);
}
export function offTableTennisSnapshot(cb: (snap: TableTennisSnapshot) => void) {
  snapshotCbs.delete(cb);
}
export function onTableTennisForfeit(cb: (info: TableTennisPeerEvent) => void) {
  forfeitCbs.add(cb);
}
export function offTableTennisForfeit(cb: (info: TableTennisPeerEvent) => void) {
  forfeitCbs.delete(cb);
}
export function onTableTennisError(cb: (message: string) => void) {
  errorCbs.add(cb);
}
export function offTableTennisError(cb: (message: string) => void) {
  errorCbs.delete(cb);
}
