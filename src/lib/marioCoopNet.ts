// マリオ協力プレイのソケット通信層 (ネット・ロビー班)。
// ホスト権威方式:
// - P1 (ホスト) のブラウザがシミュレーションを回し、30Hz でスナップショットを送る。
// - P2 (ゲスト) は入力だけを送る。ゲストは描画のみ。
// - サーバーは中継のみ (シミュレーションはしない)。
// - CoopSnapshot は不透明な JSON として運ぶ (中身はここでは触らない)。
// - 入力のビットマスク encode/decode はエンジン班の src/lib/marioCoop.ts 側
//   が持つ (このファイルは送る bits をそのまま運ぶだけ)。
//   ビット割当て (marioCoop.ts との契約): left=1, right=2, jump=4, run=8,
//   down=16, jumpQueued=32。
// - src/lib/marioCoop.ts はエンジン班がまだ作っていないため、COOP_LEVELS と
//   MarioCoopSession の型は暫定でここに置く。エンジン班が marioCoop.ts を
//   作ったら、そちらへ移してこのファイルからは re-export するだけにする。
"use client";
import { getSocket } from "@/lib/socket";
import { COOP_LEVELS } from "./marioCoopLevels";

/** 協力プレイで選べるステージ (専用 6 ステージ。marioCoopLevels.ts が所有)。
 *  ロビーはここから import する。 */
export { COOP_LEVELS };

/** MarioBros の coop props の形 (エンジン班が実装する契約)。
 * roomId: 部屋コード (6文字)。slot: 自分のスロット (1=ホスト/P1, 2=ゲスト/P2)。
 * stageId: 遊ぶステージ。peerName: 相手の表示名。 */
export type MarioCoopSession = {
  roomId: string;
  slot: 1 | 2;
  stageId: string;
  peerName: string;
};

/** エンジン班の MarioCoopInput (marioCoop.ts 側の型と同形)。
 * ここでは型だけを置き、encode/decode は marioCoop.ts 側に任せる。 */
export type MarioCoopInput = {
  left: boolean;
  right: boolean;
  jump: boolean;
  run: boolean;
  down: boolean;
  jumpQueued: boolean;
};

/** サーバーを経由するゲーム内イベント (stage-start / pause / goal / death 等)。
 * 中身はホストとゲストの合意次第で、ネット層は type だけ確認して中継する。 */
export type MarioCoopEvent = {
  type: string;
  [key: string]: unknown;
};

export type MarioCoopAck = {
  ok: boolean;
  error?: string;
  roomId?: string;
  code?: string;
  url?: string;
  slot?: number;
  stageId?: string;
  hostName?: string;
  guestName?: string;
};

export type MarioCoopPeerInfo = {
  roomId: string;
  slot: number;
  name: string;
  stageId?: string;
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
let mySlot: 1 | 2 | null = null;
let stageId: string | null = null;
let peerName: string | null = null;
/** 切断中に送れなかった最新の入力ビット (500ms まで保持)。再接続時に送り直す。 */
let pendingInputBits: number | null = null;
let pendingInputAt = 0;
/** イベント購読は複数可 (Set)。ロビーと MarioBros が同じイベントを
 *  両方購読する (統合で onPeerLeft の上書き衝突を修正)。 */
const snapshotCbs = new Set<(snap: unknown) => void>();
const inputCbs = new Set<(bits: number) => void>();
const eventCbs = new Set<(evt: MarioCoopEvent) => void>();
const peerJoinedCbs = new Set<(info: MarioCoopPeerInfo) => void>();
const peerLeftCbs = new Set<(info: MarioCoopPeerInfo) => void>();
const errorCbs = new Set<(message: string) => void>();
let listenersBound = false;

function emitWithAck(event: string, payload: unknown, timeoutMs = 8000): Promise<MarioCoopAck> {
  const socket = getSocket();
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        resolve({ ok: false, error: "timeout" });
      }
    }, timeoutMs);
    socket.emit(event, payload, (res: MarioCoopAck) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(res && typeof res === "object" ? res : { ok: false, error: "failed" });
    });
  });
}

function reportAckError(res: MarioCoopAck) {
  if (res.ok) return;
  const msg = ERROR_TEXT[res.error || "failed"] || ERROR_TEXT.failed;
  for (const cb of errorCbs) cb(msg);
}

function isValidStageId(id: string): boolean {
  // 協力専用ステージ + 1-1 (エンジン班のテスト用 coop 配置があるため)。
  return id === "1-1" || COOP_LEVELS.some((lv) => lv.id === id);
}

function applySession(res: MarioCoopAck) {
  if (!res.roomId) return;
  roomId = res.roomId;
  mySlot = res.slot === 2 ? 2 : 1;
  stageId = typeof res.stageId === "string" ? res.stageId : stageId;
  // 相手の名前: 自分がホストならゲスト名、ゲストならホスト名。
  const other = mySlot === 1 ? res.guestName : res.hostName;
  if (typeof other === "string" && other) peerName = other;
}

function bindListeners() {
  if (listenersBound) return;
  listenersBound = true;
  const socket = getSocket();
  socket.on("mario:snapshot", (payload: { roomId: string; snap: unknown }) => {
    if (!payload || payload.roomId !== roomId) return;
    for (const cb of snapshotCbs) cb(payload.snap);
  });
  socket.on("mario:input", (payload: { roomId: string; bits: number }) => {
    if (!payload || payload.roomId !== roomId) return;
    if (typeof payload.bits !== "number") return;
    for (const cb of inputCbs) cb(payload.bits);
  });
  socket.on("mario:event", (payload: { roomId: string; evt: MarioCoopEvent }) => {
    if (!payload || payload.roomId !== roomId) return;
    if (!payload.evt || typeof payload.evt.type !== "string") return;
    for (const cb of eventCbs) cb(payload.evt);
  });
  socket.on("mario:peer-joined", (info: MarioCoopPeerInfo) => {
    if (!info || info.roomId !== roomId) return;
    if (typeof info.slot === "number" && info.slot !== mySlot && typeof info.name === "string") {
      peerName = info.name;
    }
    for (const cb of peerJoinedCbs) cb(info);
  });
  socket.on("mario:peer-left", (info: MarioCoopPeerInfo) => {
    if (!info || info.roomId !== roomId) return;
    if (typeof info.slot === "number" && info.slot !== mySlot) peerName = null;
    for (const cb of peerLeftCbs) cb(info);
  });
  // 切断から復帰したら同じ roomId で再参加する (サーバー側が同一ユーザー
  // として復帰させ、相手へ mario:peer-joined を再送する。30秒の猶予内なら
  // 部屋は残っている)。
  socket.on("connect", () => {
    if (!roomId) return;
    const rid = roomId;
    socket.emit("mario:join", { code: rid }, (res: MarioCoopAck) => {
      if (res && res.ok && res.roomId === rid) {
        applySession(res);
        // 切断中に保持していた入力が 500ms 以内なら送り直す。
        if (pendingInputBits !== null && Date.now() - pendingInputAt <= 500) {
          socket.emit("mario:input", { roomId: rid, bits: pendingInputBits });
        }
        pendingInputBits = null;
      } else if (res && !res.ok) {
        // 猶予切れなどで部屋が無くなっていたら、古いセッションを捨てる
        // (ロビーに戻すのは呼び出し側の onPeerLeft / エラー表示に任せる)。
        roomId = null;
        mySlot = null;
        stageId = null;
        peerName = null;
        reportAckError(res);
      }
    });
  });
}

/** 部屋を作る (ホスト = P1)。成功時は { roomId, code } が返る。
 * stageId が不正なら 1-1 に寄せる。 */
export async function createRoom(stageIdArg?: string): Promise<{ roomId: string; code: string } | null> {
  bindListeners();
  const sid = typeof stageIdArg === "string" && isValidStageId(stageIdArg) ? stageIdArg : "1-1";
  const res = await emitWithAck("mario:create", { stageId: sid });
  if (res.ok && res.roomId) {
    roomId = res.roomId;
    mySlot = 1;
    stageId = sid;
    peerName = null;
    return { roomId: res.roomId, code: res.code || res.roomId };
  }
  reportAckError(res);
  return null;
}

/** コード (または roomId) で部屋に参加する (ゲスト = P2)。
 * 成功時は { roomId, stageId, hostName } が返る。 */
export async function joinRoom(code: string): Promise<{ roomId: string; stageId: string; hostName: string } | null> {
  bindListeners();
  const c = code.trim().toUpperCase();
  if (!c) return null;
  const res = await emitWithAck("mario:join", { code: c });
  if (res.ok && res.roomId) {
    applySession(res);
    return {
      roomId: res.roomId,
      stageId: typeof res.stageId === "string" ? res.stageId : "1-1",
      hostName: typeof res.hostName === "string" ? res.hostName : "プレイヤー1",
    };
  }
  reportAckError(res);
  return null;
}

/** ゲストの入力をホストへ送る (bits は marioCoop.ts 側で pack したもの)。
 * ホスト側は自分の入力を直接シミュレーションに入れるため送らない。
 * 未参加なら何もしない。 */
export function sendInput(bits: number) {
  if (!roomId || mySlot !== 2) return;
  const socket = getSocket();
  if (!socket.connected) {
    // 切断中は最新の入力を 500ms まで保持し、再接続時に送り直す。
    // 古いジャンプの誤爆を避けるため 500ms を超えたものは捨てる。
    pendingInputBits = Math.floor(bits) & 0x3f;
    pendingInputAt = Date.now();
    return;
  }
  socket.emit("mario:input", { roomId, bits: Math.floor(bits) & 0x3f });
}

/** ホストのスナップショットをゲストへ送る (30Hz。snap は不透明な JSON)。
 * ゲスト側は送らない。未参加なら何もしない。 */
export function sendSnapshot(snap: unknown) {
  if (!roomId || mySlot !== 1) return;
  const socket = getSocket();
  if (!socket.connected) return;
  socket.emit("mario:snapshot", { roomId, snap });
}

/** ゲーム内イベントを相手へ送る (両方向。stage-start / pause / goal / death 等)。
 * 未参加なら何もしない。1パケットの欠損でファイア等が消えないよう2回送る。
 * 受け取り側は冪等 (fire はフラグ立て、pause は状態セット、stage-start は
 * ガード付き) なので重複しても2回実行にはならない。サーバーが mario:event
 * に ack を返すか未確認のため emitWithAck は使わない (2026-11-25)。 */
export function sendEvent(evt: MarioCoopEvent) {
  if (!roomId || !evt || typeof evt.type !== "string") return;
  const socket = getSocket();
  if (!socket.connected) return;
  socket.emit("mario:event", { roomId, evt });
  socket.emit("mario:event", { roomId, evt });
}

/** 部屋から抜ける。ホストが抜けると部屋は消える。 */
export function leaveRoom() {
  if (roomId) {
    const socket = getSocket();
    if (socket.connected) socket.emit("mario:leave", { roomId });
  }
  roomId = null;
  mySlot = null;
  stageId = null;
  peerName = null;
}

export function getRoomId() {
  return roomId;
}
export function getSlot() {
  return mySlot;
}
export function getStageId() {
  return stageId;
}
export function getPeerName() {
  return peerName;
}
/** 今のセッションを MarioBros の coop props の形で返す (未参加なら null)。 */
export function getSession(): MarioCoopSession | null {
  if (!roomId || !mySlot || !stageId) return null;
  return { roomId, slot: mySlot, stageId, peerName: peerName || "相手" };
}
export function isSocketConnected() {
  return getSocket().connected;
}

export function onSnapshot(cb: (snap: unknown) => void) {
  snapshotCbs.add(cb);
}
export function offSnapshot(cb: (snap: unknown) => void) {
  snapshotCbs.delete(cb);
}
export function onInput(cb: (bits: number) => void) {
  inputCbs.add(cb);
}
export function offInput(cb: (bits: number) => void) {
  inputCbs.delete(cb);
}
export function onEvent(cb: (evt: MarioCoopEvent) => void) {
  eventCbs.add(cb);
}
export function offEvent(cb: (evt: MarioCoopEvent) => void) {
  eventCbs.delete(cb);
}
export function onPeerJoined(cb: (info: MarioCoopPeerInfo) => void) {
  peerJoinedCbs.add(cb);
}
export function offPeerJoined(cb: (info: MarioCoopPeerInfo) => void) {
  peerJoinedCbs.delete(cb);
}
export function onPeerLeft(cb: (info: MarioCoopPeerInfo) => void) {
  peerLeftCbs.add(cb);
}
export function offPeerLeft(cb: (info: MarioCoopPeerInfo) => void) {
  peerLeftCbs.delete(cb);
}
export function onError(cb: (message: string) => void) {
  errorCbs.add(cb);
}
export function offError(cb: (message: string) => void) {
  errorCbs.delete(cb);
}
