// スマッシュ対戦 オンラインのソケット通信層。
// サーバー権威の設計:
// - クライアントは自分の入力だけを送る (60Hz)。
// - サーバーが 120Hz でエンジンを回し、30Hz でスナップショットを送る。
// - クライアントは受け取った最新のスナップショットをそのまま描画する。
//   (ロールバックネットコード無し。遅延があると表示が少し遅れるが、
//   判定は常にサーバー側なので両者のズレは生じない)
"use client";
import { getSocket } from "@/lib/socket";
import type { FighterInput, MatchState } from "@/lib/fighterEngine";
import type { CharacterId } from "@/lib/fighterCharacters";

export type FighterStartInfo = {
  matchId: string;
  stageId: string;
  /** 自分のスロット (1 or 2) */
  you: number;
  opponentName: string;
};

export type FighterEndInfo = {
  matchId: string;
  /** 勝ったスロット (1 or 2) */
  winner: number;
  /** "ko" | "opponent-left" | "disconnect" */
  reason: string;
};

export type FighterAck = {
  ok: boolean;
  error?: string;
  matchId?: string;
  url?: string;
  you?: number;
  started?: boolean;
  stageId?: string;
};

const ERROR_TEXT: Record<string, string> = {
  unauthorized: "ログインが必要です。ログインし直してください。",
  "rate-limited": "作成回数が多すぎます。しばらく待ってください。",
  "not-found": "対戦が見つかりませんでした。コードを確認してください。",
  full: "対戦は満員です。",
  "already-started": "対戦はすでに始まっています。",
  denied: "対戦に参加できません。",
  timeout: "サーバーからの応答がありませんでした。接続を確認してください。",
  failed: "通信に失敗しました。もう一度お試しください。",
};

let matchId: string | null = null;
let mySlot: number | null = null;
let latestState: MatchState | null = null;
let inputTimer: ReturnType<typeof setInterval> | null = null;
let seq = 0;
let currentInput: FighterInput = { left: false, right: false, jump: false, attack: false, down: false, shield: false, up: false, special: false, grab: false, taunt: false };
let stateCb: ((state: MatchState) => void) | null = null;
let startCb: ((info: FighterStartInfo) => void) | null = null;
let endCb: ((info: FighterEndInfo) => void) | null = null;
let errorCb: ((message: string) => void) | null = null;
let listenersBound = false;

function emitWithAck(event: string, payload: unknown, timeoutMs = 8000): Promise<FighterAck> {
  const socket = getSocket();
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (!done) { done = true; resolve({ ok: false, error: "timeout" }); }
    }, timeoutMs);
    socket.emit(event, payload, (res: FighterAck) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(res && typeof res === "object" ? res : { ok: false, error: "failed" });
    });
  });
}

function reportAckError(res: FighterAck) {
  if (res.ok || !errorCb) return;
  errorCb(ERROR_TEXT[res.error || "failed"] || ERROR_TEXT.failed);
}

function startInputLoop() {
  stopInputLoop();
  seq = 0;
  inputTimer = setInterval(() => {
    if (!matchId) { stopInputLoop(); return; }
    const socket = getSocket();
    if (!socket.connected) return;
    seq += 1;
    socket.emit("fighter:input", { matchId, seq, input: currentInput });
  }, 1000 / 60);
}

function stopInputLoop() {
  if (inputTimer) { clearInterval(inputTimer); inputTimer = null; }
}

function bindListeners() {
  if (listenersBound) return;
  listenersBound = true;
  const socket = getSocket();
  socket.on("fighter:state", (payload: { matchId: string; state: MatchState }) => {
    if (!payload || payload.matchId !== matchId) return;
    latestState = payload.state;
    if (stateCb) stateCb(payload.state);
  });
  socket.on("fighter:start", (info: FighterStartInfo) => {
    if (!info || info.matchId !== matchId) return;
    mySlot = info.you;
    startInputLoop();
    if (startCb) startCb(info);
  });
  socket.on("fighter:end", (info: FighterEndInfo) => {
    if (!info || info.matchId !== matchId) return;
    stopInputLoop();
    if (endCb) endCb(info);
  });
  // 切断から復帰したら同じ対戦に自動で戻る (サーバー側が同一ユーザーとして復帰させる)。
  socket.on("connect", () => {
    if (!matchId) return;
    socket.emit("fighter:join", { matchId }, (res: FighterAck) => {
      if (res && res.ok) {
        if (typeof res.you === "number") mySlot = res.you;
        if (res.started) startInputLoop();
      }
    });
  });
}

/** 対戦を作る。成功時は { matchId, url: "/games?fighter=<code>" } が返る。 */
export async function createMatch(stageId?: string, charId?: CharacterId): Promise<FighterAck> {
  bindListeners();
  const payload: { stageId?: string; charId?: CharacterId } = {};
  if (stageId) payload.stageId = stageId;
  if (charId) payload.charId = charId;
  const res = await emitWithAck("fighter:create", payload);
  if (res.ok && res.matchId) {
    matchId = res.matchId;
    mySlot = 1;
    latestState = null;
  } else {
    reportAckError(res);
  }
  return res;
}

/** コードで対戦に参加する。始まっていれば入力ループも開始する。 */
export async function joinMatch(code: string, charId?: CharacterId): Promise<FighterAck> {
  bindListeners();
  const payload: { matchId: string; charId?: CharacterId } = { matchId: code.trim().toUpperCase() };
  if (charId) payload.charId = charId;
  const res = await emitWithAck("fighter:join", payload);
  if (res.ok && res.matchId) {
    matchId = res.matchId;
    mySlot = typeof res.you === "number" ? res.you : null;
    latestState = null;
    if (res.started) startInputLoop();
  } else {
    reportAckError(res);
  }
  return res;
}

/** 対戦から抜ける (途中なら不戦敗になる)。 */
export function leaveMatch() {
  if (matchId) {
    const socket = getSocket();
    if (socket.connected) socket.emit("fighter:leave", { matchId });
  }
  stopInputLoop();
  matchId = null;
  mySlot = null;
  latestState = null;
}

/** 自分の入力を送る。60Hz のループが最新入力を繰り返し送るため、ここでは
 *  即時送信 + 最新入力の保持だけを行う。対戦中でなければ何もしない。
 *  常に 10 項目そろった入力を送る (6 項目だけのオブジェクトが来ても
 *  残りは false で補う)。 */
export function sendInput(input: FighterInput) {
  const full: FighterInput = {
    left: !!input.left, right: !!input.right, jump: !!input.jump,
    attack: !!input.attack, down: !!input.down, shield: !!input.shield,
    up: !!input.up, special: !!input.special, grab: !!input.grab, taunt: !!input.taunt,
  };
  currentInput = full;
  if (!matchId) return;
  const socket = getSocket();
  if (!socket.connected) return;
  seq += 1;
  socket.emit("fighter:input", { matchId, seq, input: currentInput });
}

export function getMatchId() { return matchId; }
export function getMySlot() { return mySlot; }
export function getLatestState() { return latestState; }
export function isSocketConnected() { return getSocket().connected; }

export function onState(cb: (state: MatchState) => void) { stateCb = cb; }
export function onStart(cb: (info: FighterStartInfo) => void) { startCb = cb; }
export function onEnd(cb: (info: FighterEndInfo) => void) { endCb = cb; }
export function onError(cb: (message: string) => void) { errorCb = cb; }
