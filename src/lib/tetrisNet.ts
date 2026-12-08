// テトリス・オンライン対戦のクライアント側ネット層 (B班 2026-12-07)。
// A班がこれを使って UI (TetrisGame.tsx) から対戦する。
// 契約: ~/workspace/xcord-impl/tetris-online-contract.md (暫定 v1)。
// サーバーは server.js の tetris:* ハンドラ (インメモリ管理)。
// 対戦結果の保存は既存の reportGameResult("tetris", ...) 経由
// (/api/games/results・GameResult 流用。マイグレーションなし)。
"use client";
import { getSocket } from "@/lib/socket";
import { reportGameResult } from "@/lib/gameStats";
import type { Socket } from "socket.io-client";
import type { RotationState, TetrominoKind } from "@/lib/tetrisEngine";

/** 通信仕様のバージョン。サーバー側 TETRIS_PROTOCOL_VERSION と一致させること。 */
export const TETRIS_PROTOCOL_VERSION = 1;

/** ガベージが相手へ届くまでの遅延 (ms)。サーバー側 TETRIS_GARBAGE_DELAY_MS と同じ。 */
export const TETRIS_GARBAGE_DELAY_MS = 600;

export type TetrisPlayerInfo = { userId: string; name: string };

export type TetrisNetState = {
  matchId: string;
  seq: number;
  /** 可視 20 行 × 10 列。各行は 10 文字 ("." / "I" | "O" | "T" | "S" | "Z" | "J" | "L")。 */
  board: string[];
  score: number;
  lines: number;
  level: number;
  /** 連続消去回数 (LockEvent.combo と同じ。0 = 消去なしの直後)。 */
  combo: number;
  garbagePending: number;
  /** 落下中のピース (board は固定ブロックのみのため、これが無いと
   *  相手ボードは固定されるまで何も見えない)。board 座標系
   *  (x: 0〜9、y: 0〜21・上2行は隠し行)。null = ピースなし。 */
  active: { kind: TetrominoKind; rot: RotationState; x: number; y: number } | null;
  /** false = トップアウト済み (KO 検証に使う)。 */
  alive: boolean;
};

export type TetrisClearReport = {
  matchId: string;
  seq: number;
  /** LockEvent.linesCleared (0〜4)。 */
  lines: number;
  tspin: "none" | "mini" | "full";
  /** LockEvent.combo (消去後の連続回数。初回 = 1)。 */
  combo: number;
  b2b: boolean;
  perfectClear: boolean;
};

export type TetrisMatchStart = {
  matchId: string;
  /** 両者共通の 7-bag シード。new TetrisEngine(seed) に渡すこと。 */
  seed: number;
  /** 開始時刻 (epoch ms)。ここまでカウントダウン表示する。 */
  startsAt: number;
  youAre: 1 | 2;
  opponent: TetrisPlayerInfo;
};

/** A班の TetrisOnline.tsx が使う別名 (TetrisMatchStart と同じ型)。 */
export type TetrisStartInfo = TetrisMatchStart;

/** キューマッチ成立時の情報 (tetris:matched)。 */
export type TetrisMatchedInfo = {
  matchId: string;
  code: string;
  youAre: 1 | 2;
  opponent: TetrisPlayerInfo | null;
};

/** 部屋参加後のセッション情報 (tetris:join-room の ack から作る)。 */
export type TetrisRoomSession = TetrisMatchedInfo;

export type TetrisMatchResult = {
  matchId: string;
  winnerUserId: string;
  loserUserId: string;
  reason: "ko" | "leave" | "disconnect";
  winnerScore?: number;
  loserScore?: number;
};

/** A班の tetrisOnlineState.ts が使う別名 (TetrisMatchResult と同じ型)。 */
export type TetrisResultInfo = TetrisMatchResult;

export type TetrisAck = { ok: boolean; error?: string; [key: string]: unknown };

type TetrisEventMap = {
  "tetris:matched": { matchId: string; code: string; opponent: TetrisPlayerInfo; seed: number; youAre: 1 | 2 };
  "tetris:opponent-joined": { matchId: string; opponent: TetrisPlayerInfo };
  "tetris:start": TetrisMatchStart;
  "tetris:opponent-state": TetrisNetState;
  "tetris:garbage-incoming": { matchId: string; amount: number; at: number };
  "tetris:result": TetrisMatchResult;
  "tetris:rematch-request": { matchId: string; from: TetrisPlayerInfo };
  "tetris:rematch-declined": { matchId: string };
  "tetris:opponent-left": { matchId: string; reason: "leave" | "disconnect" };
  "tetris:opponent-rejoined": { matchId: string; opponent: TetrisPlayerInfo };
};

export type TetrisEventName = keyof TetrisEventMap;

/** 招待リンクを作る。DM・サーバーに貼るだけ (専用 API なし)。 */
export function buildTetrisInviteLink(code: string): string {
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  return `${origin}/games?tetrisRoom=${encodeURIComponent(code.trim().toUpperCase())}#tetris`;
}

/** URL (?tetrisRoom=CODE) から招待コードを読む。GamesHub 経由でなくても使える。 */
export function getTetrisInviteCodeFromUrl(): string | null {
  if (typeof window === "undefined") return null;
  const code = new URLSearchParams(window.location.search).get("tetrisRoom");
  if (!code) return null;
  const normalized = code.trim().toUpperCase();
  return /^[A-Z0-9]{6}$/.test(normalized) ? normalized : null;
}

function emitAck(socket: Socket, event: string, payload: Record<string, unknown>): Promise<TetrisAck> {
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        resolve({ ok: false, error: "timeout" });
      }
    }, 10000);
    try {
      socket.emit(event, { protocolVersion: TETRIS_PROTOCOL_VERSION, ...payload }, (res: unknown) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (res && typeof res === "object") resolve(res as TetrisAck);
        else resolve({ ok: false, error: "bad-ack" });
      });
    } catch {
      if (!done) {
        done = true;
        clearTimeout(timer);
        resolve({ ok: false, error: "emit-failed" });
      }
    }
  });
}

/**
 * テトリス対戦のネットクライアント。A班の使い方:
 * ```
 * const net = new TetrisNetClient();
 * net.on("tetris:start", (s) => startMatch(s.seed, s.startsAt));
 * net.on("tetris:opponent-state", (s) => renderOpponent(s));
 * net.on("tetris:garbage-incoming", (g) => queueGarbage(g.amount, g.at));
 * net.on("tetris:result", (r) => showResult(r));
 * await net.queue(); // または await net.createRoom() / await net.joinRoom(code)
 * ```
 * 試合中は `sendState(snapshot)` を 10Hz 程度で、`reportClear(lockEvent)` を
 * 消去のたびに呼ぶこと。ガベージ量は送らない (サーバーが再計算する)。
 */
export class TetrisNetClient {
  private socket: Socket;
  private listeners = new Map<string, Set<(payload: never) => void>>();
  private boundHandlers = new Map<string, (payload: never) => void>();
  private matchId: string | null = null;
  private myUserId: string | null = null;
  private stateSeq = 0;
  private garbageSeq = 0;
  private resultReported = false;
  /** 直近の tetris:matched (queueTetris の戻り値用)。 */
  private lastMatched: TetrisMatchedInfo | null = null;
  private errorListeners = new Set<(message: string) => void>();

  constructor(socket?: Socket) {
    this.socket = socket ?? getSocket();
    // キューマッチ成立を内部でも覚える (関数型 API の queueTetris が返すため)。
    this.on("tetris:matched", (info) => {
      this.lastMatched = {
        matchId: info.matchId,
        code: info.code,
        youAre: info.youAre,
        opponent: info.opponent ?? null,
      };
      this.matchId = info.matchId;
      this.resultReported = false;
    });
    // 再接続時の復帰: 試合中なら tetris:recover で同じ試合に戻る。
    this.socket.on("connect", () => {
      if (this.matchId) {
        void this.recover(this.matchId);
      }
    });
  }

  /** 現在の試合 ID (なければ null)。 */
  get currentMatchId(): string | null {
    return this.matchId;
  }

  /** 直近のマッチ成立情報 (なければ null)。 */
  get matchedInfo(): TetrisMatchedInfo | null {
    return this.lastMatched;
  }

  /** 現在の試合 ({ matchId } / なければ null)。関数型 API の getTetrisMatch 用。 */
  getMatch(): { matchId: string } | null {
    return this.matchId ? { matchId: this.matchId } : null;
  }

  /** ソケットが接続中かどうか。 */
  isConnected(): boolean {
    return this.socket.connected;
  }

  /** クライアント側エラー (通信タイムアウト等) の購読。戻り値は解除関数。 */
  onError(cb: (message: string) => void): () => void {
    this.errorListeners.add(cb);
    return () => this.offError(cb);
  }

  offError(cb: (message: string) => void): void {
    this.errorListeners.delete(cb);
  }

  /** クライアント側エラーを購読者へ送る。 */
  emitError(message: string): void {
    for (const fn of this.errorListeners) {
      try {
        fn(message);
      } catch {
        /* 1つの購読者の例外で他を止めない */
      }
    }
  }

  /** socket.io-client の on/off はイベント名の型が厳しいため、文字列イベント用の
   *  loose な受け口に cast して使う (実行時の挙動は同じ)。 */
  private onSocket(event: string, handler: (payload: never) => void): void {
    (this.socket as unknown as { on(e: string, fn: (p: never) => void): void }).on(event, handler);
  }

  private offSocket(event: string, handler: (payload: never) => void): void {
    (this.socket as unknown as { off(e: string, fn: (p: never) => void): void }).off(event, handler);
  }

  on<K extends TetrisEventName>(event: K, cb: (payload: TetrisEventMap[K]) => void): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
      const handler = (payload: never) => {
        for (const fn of set) {
          try {
            (fn as (p: never) => void)(payload);
          } catch {
            /* 1つの購読者の例外で他を止めない */
          }
        }
        // tetris:result は対戦結果の保存もここで行う (既存 GameResult 流用)。
        if (event === "tetris:result") this.handleResult(payload as unknown as TetrisMatchResult);
      };
      this.boundHandlers.set(event, handler);
      this.onSocket(event, handler);
    }
    set.add(cb as (payload: never) => void);
    return () => this.off(event, cb);
  }

  off<K extends TetrisEventName>(event: K, cb: (payload: TetrisEventMap[K]) => void): void {
    const set = this.listeners.get(event);
    if (!set) return;
    set.delete(cb as (payload: never) => void);
    if (set.size === 0) {
      const handler = this.boundHandlers.get(event);
      if (handler) this.offSocket(event, handler);
      this.boundHandlers.delete(event);
      this.listeners.delete(event);
    }
  }

  /** 購読をすべて外す (画面を閉じるときに呼ぶこと)。 */
  dispose(): void {
    for (const [event, handler] of this.boundHandlers) {
      this.offSocket(event, handler);
    }
    this.listeners.clear();
    this.boundHandlers.clear();
  }

  /** クイックマッチ待機に入る。2 人揃うと tetris:matched が来る。 */
  async queue(): Promise<TetrisAck> {
    const res = await emitAck(this.socket, "tetris:queue", {});
    return res;
  }

  async queueCancel(): Promise<TetrisAck> {
    return emitAck(this.socket, "tetris:queue-cancel", {});
  }

  /** 部屋を作る。ack の code を DM・サーバーで共有する。 */
  async createRoom(): Promise<TetrisAck> {
    const res = await emitAck(this.socket, "tetris:create-room", {});
    if (res.ok && typeof res.matchId === "string") {
      this.matchId = res.matchId;
      this.resultReported = false;
    }
    return res;
  }

  /** 部屋コードで参加する。試合中の再参加 (切断からの復帰) もこれで行う。 */
  async joinRoom(code: string): Promise<TetrisAck> {
    const res = await emitAck(this.socket, "tetris:join-room", { code: code.trim().toUpperCase() });
    if (res.ok && typeof res.matchId === "string") {
      this.matchId = res.matchId;
      this.resultReported = false;
    }
    return res;
  }

  /** 両者 ready で試合開始 (tetris:start)。 */
  async ready(): Promise<TetrisAck> {
    if (!this.matchId) return { ok: false, error: "no-match" };
    return emitAck(this.socket, "tetris:ready", { matchId: this.matchId });
  }

  /** 自分のボードスナップショットを送る (10Hz 程度で呼ぶ。サーバーが 10Hz で間引く)。 */
  sendState(state: Omit<TetrisNetState, "matchId" | "seq">): void {
    if (!this.matchId) return;
    this.stateSeq += 1;
    this.socket.emit("tetris:state", { ...state, matchId: this.matchId, seq: this.stateSeq });
  }

  /** A班用: matchId・seq を含む完成した TetrisNetState をそのまま送る。 */
  sendStateRaw(state: TetrisNetState): void {
    this.socket.emit("tetris:state", state);
  }

  /** 消去を報告する。LockEvent からそのまま作る (量はサーバーが再計算する)。 */
  async reportClear(clear: Omit<TetrisClearReport, "matchId" | "seq">): Promise<TetrisAck> {
    if (!this.matchId) return { ok: false, error: "no-match" };
    this.garbageSeq += 1;
    return emitAck(this.socket, "tetris:garbage", { ...clear, matchId: this.matchId, seq: this.garbageSeq });
  }

  /** A班用: matchId・seq を含む完成した TetrisClearReport をそのまま送る。 */
  reportClearRaw(report: TetrisClearReport): void {
    this.socket.emit("tetris:garbage", report);
  }

  /** KO を申告する。自分のトップアウトは "self-topout"、相手のトップアウトを見たときは "opponent-topout"。 */
  async reportKo(kind: "self-topout" | "opponent-topout"): Promise<TetrisAck> {
    if (!this.matchId) return { ok: false, error: "no-match" };
    return emitAck(this.socket, "tetris:ko", { matchId: this.matchId, kind });
  }

  /** 再戦を要求する (accept 省略)。相手が承諾したら tetris:start が来る。 */
  async requestRematch(): Promise<TetrisAck> {
    if (!this.matchId) return { ok: false, error: "no-match" };
    return emitAck(this.socket, "tetris:rematch", { matchId: this.matchId });
  }

  /** 相手の再戦要求に答える。 */
  async answerRematch(accept: boolean): Promise<TetrisAck> {
    if (!this.matchId) return { ok: false, error: "no-match" };
    const res = await emitAck(this.socket, "tetris:rematch", { matchId: this.matchId, accept });
    if (res.ok && accept) this.resultReported = false;
    return res;
  }

  /** 試合から抜ける。試合中なら相手の勝ちになる。 */
  async leave(): Promise<TetrisAck> {
    if (!this.matchId) return { ok: true, left: false };
    const res = await emitAck(this.socket, "tetris:leave", { matchId: this.matchId });
    if (res.ok) {
      this.matchId = null;
      this.stateSeq = 0;
      this.garbageSeq = 0;
    }
    return res;
  }

  /** 切断後の再接続で試合へ復帰する。 */
  async recover(matchId?: string): Promise<TetrisAck> {
    const id = matchId ?? this.matchId;
    if (!id) return { ok: false, error: "no-match" };
    const res = await emitAck(this.socket, "tetris:recover", { matchId: id });
    if (res.ok) {
      this.matchId = id;
      this.resultReported = false;
    }
    return res;
  }

  /** 試合開始時に呼ぶ (A班が tetris:start / tetris:matched で設定してもよい)。 */
  setMatch(matchId: string, myUserId?: string): void {
    this.matchId = matchId;
    this.stateSeq = 0;
    this.garbageSeq = 0;
    this.resultReported = false;
    if (myUserId) this.myUserId = myUserId;
  }

  /** tetris:result を受けたときの結果保存 (既存 GameResult 流用)。 */
  private handleResult(result: TetrisMatchResult): void {
    if (this.resultReported) return;
    this.resultReported = true;
    try {
      if (!this.myUserId) return;
      const won = result.winnerUserId === this.myUserId;
      const opponentId = won ? result.loserUserId : result.winnerUserId;
      reportGameResult("tetris", won ? "win" : "lose", { opponentId });
    } catch {
      /* 保存失敗は対戦結果の表示に影響させない */
    }
  }

  /** 自分の userId を教える (tetris:result の勝敗判定に使う。任意)。 */
  setMyUserId(userId: string): void {
    this.myUserId = userId;
  }
}

// ============================================================================
// 関数型 API (A班 TetrisOnline.tsx 用。共有シングルトン)。
// TetrisNetClient クラスと同じ通信を使う。結果保存 (reportGameResult) は
// こちらでは行わない (TetrisOnline.tsx 側で行うため。二重計上を防ぐ)。
// ============================================================================

let sharedTetrisNet: TetrisNetClient | null = null;

function getSharedTetrisNet(): TetrisNetClient {
  if (!sharedTetrisNet) sharedTetrisNet = new TetrisNetClient();
  return sharedTetrisNet;
}

/** URL (?tetrisRoom=CODE) から招待コードを読む。 */
export function tetrisRoomCodeFromSearch(): string | null {
  return getTetrisInviteCodeFromUrl();
}

/** ソケットが接続中かどうか。 */
export function isTetrisSocketConnected(): boolean {
  return getSharedTetrisNet().isConnected();
}

/** 現在の試合 ({ matchId } / なければ null)。 */
export function getTetrisMatch(): { matchId: string } | null {
  return getSharedTetrisNet().getMatch();
}

/**
 * クイックマッチ待機に入る。
 * - null: 通信失敗 (ack が返らない等)。
 * - "queued": 待機中。マッチ成立は tetris:matched (onTetrisMatched) で届く。
 * - マッチ情報: 呼び出し時点で既に 2 人揃ってマッチが成立していた場合。
 */
export async function queueTetris(): Promise<null | "queued" | TetrisMatchedInfo> {
  const net = getSharedTetrisNet();
  const res = await net.queue();
  if (!res.ok) {
    if (res.error === "timeout") net.emitError("通信がタイムアウトしました。もう一度お試しください。");
    return null;
  }
  if (res.matched === true && net.matchedInfo) return net.matchedInfo;
  return "queued";
}

/** クイックマッチ待機をやめる (fire-and-forget)。 */
export function cancelTetrisQueue(): void {
  void getSharedTetrisNet().queueCancel();
}

/** 部屋を作る。null = 失敗。成功時は { matchId, code }。 */
export async function createTetrisRoom(): Promise<null | { matchId: string; code: string }> {
  const net = getSharedTetrisNet();
  const res = await net.createRoom();
  if (!res.ok) {
    if (res.error === "timeout") net.emitError("通信がタイムアウトしました。もう一度お試しください。");
    return null;
  }
  if (typeof res.matchId !== "string" || typeof res.code !== "string") return null;
  return { matchId: res.matchId, code: res.code };
}

/** 部屋コードで参加する。null = 失敗 (部屋なし・満員等)。 */
export async function joinTetrisRoom(code: string): Promise<null | TetrisRoomSession> {
  const net = getSharedTetrisNet();
  const normalized = code.trim().toUpperCase();
  const res = await net.joinRoom(normalized);
  if (!res.ok) {
    if (res.error === "timeout") net.emitError("通信がタイムアウトしました。もう一度お試しください。");
    return null;
  }
  if (typeof res.matchId !== "string") return null;
  return {
    matchId: res.matchId,
    code: normalized,
    youAre: res.youAre === 2 ? 2 : 1,
    opponent: (res.opponent as TetrisPlayerInfo | null) ?? null,
  };
}

/** 試合から抜ける (fire-and-forget)。試合中なら相手の勝ちになる。 */
export function leaveTetrisMatch(matchId: string): void {
  const net = getSharedTetrisNet();
  if (net.currentMatchId !== matchId) return;
  void net.leave();
}

/** ready を送る (fire-and-forget)。両者 ready で tetris:start が来る。 */
export function sendTetrisReady(matchId: string): void {
  const net = getSharedTetrisNet();
  if (net.currentMatchId !== matchId) return;
  void net.ready();
}

/** 自分のボードスナップショットを送る (tetrisOnlineState.netStateFromSnapshot の戻り値)。 */
export function sendTetrisState(state: TetrisNetState): void {
  getSharedTetrisNet().sendStateRaw(state);
}

/** 消去を報告する (tetrisOnlineState.clearReportFromLock の戻り値)。量はサーバーが再計算する。 */
export function sendTetrisClear(report: TetrisClearReport): void {
  getSharedTetrisNet().reportClearRaw(report);
}

/** KO を申告する。 */
export function sendTetrisKo(matchId: string, kind: "self-topout" | "opponent-topout"): void {
  const net = getSharedTetrisNet();
  if (net.currentMatchId !== matchId) return;
  void net.reportKo(kind);
}

/** 再戦を要求 (accept 省略) / 承諾 (true) / 拒否 (false) する。 */
export function sendTetrisRematch(matchId: string, accept?: boolean): void {
  const net = getSharedTetrisNet();
  if (net.currentMatchId !== matchId) return;
  if (accept === true) void net.answerRematch(true);
  else if (accept === false) void net.answerRematch(false);
  else void net.requestRematch();
}

// ---- イベント購読 (A班 TetrisOnline.tsx 用) ----

export function onTetrisMatched(cb: (info: TetrisMatchedInfo) => void): void {
  getSharedTetrisNet().on("tetris:matched", cb as (info: TetrisEventMap["tetris:matched"]) => void);
}
export function offTetrisMatched(cb: (info: TetrisMatchedInfo) => void): void {
  getSharedTetrisNet().off("tetris:matched", cb as (info: TetrisEventMap["tetris:matched"]) => void);
}
export function onTetrisOpponentJoined(cb: (info: { matchId: string; opponent: TetrisPlayerInfo }) => void): void {
  getSharedTetrisNet().on("tetris:opponent-joined", cb);
}
export function offTetrisOpponentJoined(cb: (info: { matchId: string; opponent: TetrisPlayerInfo }) => void): void {
  getSharedTetrisNet().off("tetris:opponent-joined", cb);
}
export function onTetrisStart(cb: (info: TetrisStartInfo) => void): void {
  getSharedTetrisNet().on("tetris:start", cb);
}
export function offTetrisStart(cb: (info: TetrisStartInfo) => void): void {
  getSharedTetrisNet().off("tetris:start", cb);
}
export function onTetrisOpponentState(cb: (state: TetrisNetState) => void): void {
  getSharedTetrisNet().on("tetris:opponent-state", cb);
}
export function offTetrisOpponentState(cb: (state: TetrisNetState) => void): void {
  getSharedTetrisNet().off("tetris:opponent-state", cb);
}
export function onTetrisGarbageIncoming(cb: (info: { matchId: string; amount: number; at: number }) => void): void {
  getSharedTetrisNet().on("tetris:garbage-incoming", cb);
}
export function offTetrisGarbageIncoming(cb: (info: { matchId: string; amount: number; at: number }) => void): void {
  getSharedTetrisNet().off("tetris:garbage-incoming", cb);
}
export function onTetrisResult(cb: (info: TetrisResultInfo) => void): void {
  getSharedTetrisNet().on("tetris:result", cb);
}
export function offTetrisResult(cb: (info: TetrisResultInfo) => void): void {
  getSharedTetrisNet().off("tetris:result", cb);
}
export function onTetrisRematchRequest(cb: (info: { matchId: string; from: TetrisPlayerInfo }) => void): void {
  getSharedTetrisNet().on("tetris:rematch-request", cb);
}
export function offTetrisRematchRequest(cb: (info: { matchId: string; from: TetrisPlayerInfo }) => void): void {
  getSharedTetrisNet().off("tetris:rematch-request", cb);
}
export function onTetrisRematchDeclined(cb: (info: { matchId: string }) => void): void {
  getSharedTetrisNet().on("tetris:rematch-declined", cb);
}
export function offTetrisRematchDeclined(cb: (info: { matchId: string }) => void): void {
  getSharedTetrisNet().off("tetris:rematch-declined", cb);
}
export function onTetrisOpponentLeft(cb: (info: { matchId: string; reason: "leave" | "disconnect" }) => void): void {
  getSharedTetrisNet().on("tetris:opponent-left", cb);
}
export function offTetrisOpponentLeft(cb: (info: { matchId: string; reason: "leave" | "disconnect" }) => void): void {
  getSharedTetrisNet().off("tetris:opponent-left", cb);
}
export function onTetrisOpponentRejoined(cb: (info: { matchId: string; opponent: TetrisPlayerInfo }) => void): void {
  getSharedTetrisNet().on("tetris:opponent-rejoined", cb);
}
export function offTetrisOpponentRejoined(cb: (info: { matchId: string; opponent: TetrisPlayerInfo }) => void): void {
  getSharedTetrisNet().off("tetris:opponent-rejoined", cb);
}
/** クライアント側エラー (通信タイムアウト等) の購読。 */
export function onTetrisError(cb: (message: string) => void): void {
  getSharedTetrisNet().onError(cb);
}
export function offTetrisError(cb: (message: string) => void): void {
  getSharedTetrisNet().offError(cb);
}
