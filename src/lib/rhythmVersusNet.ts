// リズムゲーム対戦 (versus) のソケット通信層。
// マリオ協力 (marioCoopNet.ts) と同じ作り:
// - サーバーは中継のみ (判定・譜面は各クライアントがローカルで回す)。
// - 自分の進行は約 200ms 間隔で fire-and-forget で送る (判定は
//   ネットワークを一切待たない。自側の遅延 0 が最優先)。
// - 相手の進行はベストエフォートで受け取る (遅れてもよい)。
// - 妨害 (sabotage) はサーバー側で検証する (10 コンボ到達 + 5 秒
//   クールダウン)。クライアントのボタン制御はあくまで UX。
"use client";
import { getSocket } from "@/lib/socket";
import type { JudgeCounts, RhythmDifficulty } from "./rhythmCharts";

/** 対戦中の進行 (5Hz 程度で送る)。譜面データ自体は送らない
 * (両クライアントが同じ曲・同じ難易度の譜面を持っているため、
 * 時刻 + 判定数だけ送れば相手盤面をローカルで描ける)。 */
export interface RhythmVersusProgress {
  /** 判定時刻 (ms。nowMs() と同じ定義) */
  timeMs: number;
  score: number;
  combo: number;
  maxCombo: number;
  /** MISS 判定の数 (相手に「どれだけミスったか」を見せる主指標) */
  misses: number;
  bads: number;
  /** 精度 0..1 */
  accuracy: number;
  counts: JudgeCounts;
}

/** 対戦の結果 (曲が終わったときに送る)。 */
export interface RhythmVersusResult {
  score: number;
  maxCombo: number;
  misses: number;
  accuracy: number;
  rank: string;
}

/** 妨害の効果 (クライアント側で適用する)。サーバーはイベントだけ
 * 中継し、数値はここで決める (両クライアント共通)。 */
export interface RhythmVersusSabotage {
  /** ノーツ落下の速度倍率 (>1 で速くなる)。判定には影響しない
   * (判定は時刻ベースのため、見た目の速さだけ変わる)。 */
  speedMult: number;
  /** 速度アップが続く期限 (performance.now() 基準の epoch) */
  untilMs: number;
  /** レーンのゆれが続く期限 (同上。妨害された合図の演出) */
  shakeUntilMs: number;
}

/** 妨害の効果 (軽めにすること。ユーザー要望「すこし妨害」)。
 * 設計原則 (ユーザー 2026-11-20 18:18「指には限界がある」):
 * 譜面は人間の指で実際にさばける範囲に収めること。同時押し・密度・
 * 速度を無理なレベルにしないこと。妨害も同じ原則を守る: 相手の盤面を
 * 人間がさばけないほど難しくする妨害はダメ。だからこの妨害は
 * 「見た目の速さ」だけを少し変え、判定・同時押し・密度は一切変えない。
 * - 速度 1.3 倍・3 秒: ノーツが速く落ちるが、判定そのものは変わらない
 *   ため「叩けない」にはならない。見た目の速さに惑わされる程度。
 *   EXPERT の approach 1100ms が 846ms になるだけ (指の限界には遠い)。
 * - ゆれ 2 秒: 妨害されたことが一目でわかる合図。判定には無関係。
 * ノーツを隠す・消す・レーンを入れ替える・速度を 2 倍以上にする等の
 * 効果は採用しない (見えなくなる・さばけなくなる妨害は「すこし」を
 * 超えて不公平になるため)。 */
export const RHYTHM_VERSUS_SABOTAGE_SPEED = 1.3;
export const RHYTHM_VERSUS_SABOTAGE_MS = 3000;
export const RHYTHM_VERSUS_SABOTAGE_SHAKE_MS = 2000;
/** 妨害の間隔 (サーバー側でも同じ値で検証する)。 */
export const RHYTHM_VERSUS_SABOTAGE_COOLDOWN_MS = 5000;

export type RhythmVersusAck = {
  ok: boolean;
  error?: string;
  roomId?: string;
  code?: string;
  slot?: number;
  hostName?: string;
  guestName?: string;
};

export type RhythmVersusPeerInfo = {
  roomId: string;
  slot: number;
  name: string;
};

export type RhythmVersusOpponentProgress = RhythmVersusProgress & { slot: number };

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
let peerName: string | null = null;
let listenersBound = false;

const peerJoinedCbs = new Set<(info: RhythmVersusPeerInfo) => void>();
const peerLeftCbs = new Set<(info: RhythmVersusPeerInfo) => void>();
const songProposedCbs = new Set<(info: { slot: number; songId: string }) => void>();
const songDecidedCbs = new Set<(info: { songId: string }) => void>();
const difficultyPickedCbs = new Set<(info: { slot: number; difficulty: RhythmDifficulty }) => void>();
const difficultyDecidedCbs = new Set<(info: { difficulty: RhythmDifficulty }) => void>();
const beginCbs = new Set<(info: { songId: string; difficulty: RhythmDifficulty; startAt: number }) => void>();
const opponentProgressCbs = new Set<(p: RhythmVersusOpponentProgress) => void>();
const sabotagedCbs = new Set<(info: { from: number }) => void>();
const opponentFinishedCbs = new Set<(r: RhythmVersusResult & { slot: number }) => void>();
const resultCbs = new Set<(r: { host: RhythmVersusResult | null; guest: RhythmVersusResult | null }) => void>();
const rematchCbs = new Set<() => void>();
const rematchWantedCbs = new Set<(info: { slot: number }) => void>();
const errorCbs = new Set<(message: string) => void>();

function emitWithAck(event: string, payload: unknown, timeoutMs = 8000): Promise<RhythmVersusAck> {
  const socket = getSocket();
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        resolve({ ok: false, error: "timeout" });
      }
    }, timeoutMs);
    socket.emit(event, payload, (res: RhythmVersusAck) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(res && typeof res === "object" ? res : { ok: false, error: "failed" });
    });
  });
}

function reportAckError(res: RhythmVersusAck) {
  if (res.ok) return;
  const msg = ERROR_TEXT[res.error || "failed"] || ERROR_TEXT.failed;
  for (const cb of errorCbs) cb(msg);
}

function applySession(res: RhythmVersusAck) {
  if (!res.roomId) return;
  roomId = res.roomId;
  mySlot = res.slot === 2 ? 2 : 1;
  const other = mySlot === 1 ? res.guestName : res.hostName;
  if (typeof other === "string" && other) peerName = other;
}

function bindListeners() {
  if (listenersBound) return;
  listenersBound = true;
  const socket = getSocket();
  socket.on("rhythm:peer-joined", (info: RhythmVersusPeerInfo) => {
    if (!info || info.roomId !== roomId) return;
    if (typeof info.slot === "number" && info.slot !== mySlot && typeof info.name === "string") {
      peerName = info.name;
    }
    for (const cb of peerJoinedCbs) cb(info);
  });
  socket.on("rhythm:peer-left", (info: RhythmVersusPeerInfo) => {
    if (!info || info.roomId !== roomId) return;
    if (typeof info.slot === "number" && info.slot !== mySlot) peerName = null;
    for (const cb of peerLeftCbs) cb(info);
  });
  socket.on("rhythm:song-proposed", (info: { roomId: string; slot: number; songId: string }) => {
    if (!info || info.roomId !== roomId || typeof info.songId !== "string") return;
    for (const cb of songProposedCbs) cb({ slot: info.slot, songId: info.songId });
  });
  socket.on("rhythm:song-decided", (info: { roomId: string; songId: string }) => {
    if (!info || info.roomId !== roomId || typeof info.songId !== "string") return;
    for (const cb of songDecidedCbs) cb({ songId: info.songId });
  });
  socket.on("rhythm:difficulty-picked", (info: { roomId: string; slot: number; difficulty: RhythmDifficulty }) => {
    if (!info || info.roomId !== roomId || typeof info.difficulty !== "string") return;
    for (const cb of difficultyPickedCbs) cb({ slot: info.slot, difficulty: info.difficulty });
  });
  socket.on("rhythm:difficulty-decided", (info: { roomId: string; difficulty: RhythmDifficulty }) => {
    if (!info || info.roomId !== roomId || typeof info.difficulty !== "string") return;
    for (const cb of difficultyDecidedCbs) cb({ difficulty: info.difficulty });
  });
  socket.on("rhythm:begin", (info: { roomId: string; songId: string; difficulty: RhythmDifficulty; startAt: number }) => {
    if (!info || info.roomId !== roomId || typeof info.songId !== "string") return;
    for (const cb of beginCbs) cb({ songId: info.songId, difficulty: info.difficulty, startAt: info.startAt });
  });
  socket.on("rhythm:opponent-progress", (p: RhythmVersusOpponentProgress & { roomId: string }) => {
    if (!p || p.roomId !== roomId || typeof p.timeMs !== "number") return;
    for (const cb of opponentProgressCbs) cb(p);
  });
  socket.on("rhythm:sabotaged", (info: { roomId: string; from: number }) => {
    if (!info || info.roomId !== roomId) return;
    for (const cb of sabotagedCbs) cb({ from: info.from });
  });
  socket.on("rhythm:opponent-finished", (r: RhythmVersusResult & { roomId: string; slot: number }) => {
    if (!r || r.roomId !== roomId || typeof r.score !== "number") return;
    for (const cb of opponentFinishedCbs) cb(r);
  });
  socket.on("rhythm:result", (r: { roomId: string; host: RhythmVersusResult | null; guest: RhythmVersusResult | null }) => {
    if (!r || r.roomId !== roomId) return;
    for (const cb of resultCbs) cb({ host: r.host, guest: r.guest });
  });
  socket.on("rhythm:rematch", (info: { roomId: string }) => {
    if (!info || info.roomId !== roomId) return;
    for (const cb of rematchCbs) cb();
  });
  socket.on("rhythm:rematch-wanted", (info: { roomId: string; slot: number }) => {
    if (!info || info.roomId !== roomId || typeof info.slot !== "number") return;
    if (info.slot === mySlot) return;
    for (const cb of rematchWantedCbs) cb({ slot: info.slot });
  });
  // 切断から復帰したら同じコードで再参加する (サーバー側が同一ユーザー
  // として復帰させ、相手へ rhythm:peer-joined を再送する。30秒の猶予内
  // なら部屋は残っている)。
  socket.on("connect", () => {
    if (!roomId) return;
    const rid = roomId;
    socket.emit("rhythm:join", { code: rid }, (res: RhythmVersusAck) => {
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

/** 部屋を作る (ホスト = スロット1)。成功時は { roomId, code } が返る。 */
export async function createRoom(): Promise<{ roomId: string; code: string } | null> {
  bindListeners();
  const res = await emitWithAck("rhythm:create", {});
  if (res.ok && res.roomId) {
    roomId = res.roomId;
    mySlot = 1;
    peerName = null;
    return { roomId: res.roomId, code: res.code || res.roomId };
  }
  reportAckError(res);
  return null;
}

/** コードで部屋に参加する (ゲスト = スロット2)。 */
export async function joinRoom(code: string): Promise<{ roomId: string; hostName: string } | null> {
  bindListeners();
  const c = code.trim().toUpperCase();
  if (!c) return null;
  const res = await emitWithAck("rhythm:join", { code: c });
  if (res.ok && res.roomId) {
    applySession(res);
    return {
      roomId: res.roomId,
      hostName: typeof res.hostName === "string" ? res.hostName : "プレイヤー1",
    };
  }
  reportAckError(res);
  return null;
}

/** 遊びたい曲を提案する (自分の OK も同時に付く)。 */
export function proposeSong(songId: string) {
  if (!roomId || typeof songId !== "string" || !songId) return;
  const socket = getSocket();
  if (!socket.connected) return;
  socket.emit("rhythm:propose-song", { songId });
}

/** 相手の提案した曲に OK する (両者の OK が揃った曲が決定する)。 */
export function agreeSong(songId: string) {
  if (!roomId || typeof songId !== "string" || !songId) return;
  const socket = getSocket();
  if (!socket.connected) return;
  socket.emit("rhythm:agree-song", { songId });
}

/** 難易度を選ぶ (両者が同じ難易度を選んだら決定する)。 */
export function pickDifficulty(difficulty: RhythmDifficulty) {
  if (!roomId) return;
  const socket = getSocket();
  if (!socket.connected) return;
  socket.emit("rhythm:pick-difficulty", { difficulty });
}

/** 準備完了 (曲・難易度が決まった後。両者揃ったら対戦開始)。 */
export function sendReady() {
  if (!roomId) return;
  const socket = getSocket();
  if (!socket.connected) return;
  socket.emit("rhythm:ready", {});
}

/** 自分の進行を送る (約200ms間隔で呼ぶ。fire-and-forget)。 */
export function sendProgress(p: RhythmVersusProgress) {
  if (!roomId) return;
  const socket = getSocket();
  if (!socket.connected) return;
  socket.emit("rhythm:progress", { ...p });
}

/** 妨害を送る (サーバーが 10 コンボ到達 + クールダウンを検証する)。 */
export function sendSabotage() {
  if (!roomId) return;
  const socket = getSocket();
  if (!socket.connected) return;
  socket.emit("rhythm:sabotage", {});
}

/** 自分の結果を送る (曲が終わったとき)。 */
export function sendFinish(r: RhythmVersusResult) {
  if (!roomId) return;
  const socket = getSocket();
  if (!socket.connected) return;
  socket.emit("rhythm:finish", { ...r });
}

/** もう一度対戦したい (両者が希望したら曲・難易度の合意に戻る)。 */
export function sendRematch() {
  if (!roomId) return;
  const socket = getSocket();
  if (!socket.connected) return;
  socket.emit("rhythm:rematch", {});
}

/** 部屋から抜ける。 */
export function leaveRoom() {
  if (roomId) {
    const socket = getSocket();
    if (socket.connected) socket.emit("rhythm:leave", { roomId });
  }
  roomId = null;
  mySlot = null;
  peerName = null;
}

export function getRoomId() {
  return roomId;
}
export function getSlot() {
  return mySlot;
}
export function getPeerName() {
  return peerName;
}
export function isSocketConnected() {
  return getSocket().connected;
}

export function onPeerJoined(cb: (info: RhythmVersusPeerInfo) => void) {
  peerJoinedCbs.add(cb);
}
export function offPeerJoined(cb: (info: RhythmVersusPeerInfo) => void) {
  peerJoinedCbs.delete(cb);
}
export function onPeerLeft(cb: (info: RhythmVersusPeerInfo) => void) {
  peerLeftCbs.add(cb);
}
export function offPeerLeft(cb: (info: RhythmVersusPeerInfo) => void) {
  peerLeftCbs.delete(cb);
}
export function onSongProposed(cb: (info: { slot: number; songId: string }) => void) {
  songProposedCbs.add(cb);
}
export function offSongProposed(cb: (info: { slot: number; songId: string }) => void) {
  songProposedCbs.delete(cb);
}
export function onSongDecided(cb: (info: { songId: string }) => void) {
  songDecidedCbs.add(cb);
}
export function offSongDecided(cb: (info: { songId: string }) => void) {
  songDecidedCbs.delete(cb);
}
export function onDifficultyPicked(cb: (info: { slot: number; difficulty: RhythmDifficulty }) => void) {
  difficultyPickedCbs.add(cb);
}
export function offDifficultyPicked(cb: (info: { slot: number; difficulty: RhythmDifficulty }) => void) {
  difficultyPickedCbs.delete(cb);
}
export function onDifficultyDecided(cb: (info: { difficulty: RhythmDifficulty }) => void) {
  difficultyDecidedCbs.add(cb);
}
export function offDifficultyDecided(cb: (info: { difficulty: RhythmDifficulty }) => void) {
  difficultyDecidedCbs.delete(cb);
}
export function onBegin(cb: (info: { songId: string; difficulty: RhythmDifficulty; startAt: number }) => void) {
  beginCbs.add(cb);
}
export function offBegin(cb: (info: { songId: string; difficulty: RhythmDifficulty; startAt: number }) => void) {
  beginCbs.delete(cb);
}
export function onOpponentProgress(cb: (p: RhythmVersusOpponentProgress) => void) {
  opponentProgressCbs.add(cb);
}
export function offOpponentProgress(cb: (p: RhythmVersusOpponentProgress) => void) {
  opponentProgressCbs.delete(cb);
}
export function onSabotaged(cb: (info: { from: number }) => void) {
  sabotagedCbs.add(cb);
}
export function offSabotaged(cb: (info: { from: number }) => void) {
  sabotagedCbs.delete(cb);
}
export function onOpponentFinished(cb: (r: RhythmVersusResult & { slot: number }) => void) {
  opponentFinishedCbs.add(cb);
}
export function offOpponentFinished(cb: (r: RhythmVersusResult & { slot: number }) => void) {
  opponentFinishedCbs.delete(cb);
}
export function onResult(cb: (r: { host: RhythmVersusResult | null; guest: RhythmVersusResult | null }) => void) {
  resultCbs.add(cb);
}
export function offResult(cb: (r: { host: RhythmVersusResult | null; guest: RhythmVersusResult | null }) => void) {
  resultCbs.delete(cb);
}
export function onRematch(cb: () => void) {
  rematchCbs.add(cb);
}
export function offRematch(cb: () => void) {
  rematchCbs.delete(cb);
}
export function onRematchWanted(cb: (info: { slot: number }) => void) {
  rematchWantedCbs.add(cb);
}
export function offRematchWanted(cb: (info: { slot: number }) => void) {
  rematchWantedCbs.delete(cb);
}
export function onError(cb: (message: string) => void) {
  errorCbs.add(cb);
}
export function offError(cb: (message: string) => void) {
  errorCbs.delete(cb);
}
