// テトリス・オンライン対戦の純粋ロジック (A班)。
// React に依存しないため、~/workspace/xcord-impl/tetris-online-team-a/ の
// プローブから直接 import して全分岐を検証できる。
// 通信の型は B班の src/lib/tetrisNet.ts (暫定契約
// ~/workspace/xcord-impl/tetris-online-contract.md §3・§12) に従う。
// ガベージ量の計算はサーバー側 (B班) が行うため、クライアントは
// LockEvent を TetrisClearReport に写すだけ (量は送らない)。
"use client";

import { COLS, HIDDEN_ROWS, TOTAL_ROWS } from "@/lib/tetrisEngine";
import type { LockEvent, TetrisSnapshot } from "@/lib/tetrisEngine";
import type {
  TetrisClearReport,
  TetrisNetState,
  TetrisResultInfo,
} from "@/lib/tetrisNet";

export type TetrisOnlineStage =
  | "menu"
  | "waiting-queue"
  | "waiting-room"
  | "countdown"
  | "playing"
  | "result";

export type TetrisOnlineReason = "ko" | "leave" | "disconnect";

export type TetrisOnlineResult = {
  win: boolean;
  reason: TetrisOnlineReason;
  myScore: number;
  oppScore: number;
};

/** リマッチの状態。waiting = 自分が希望済みで相手待ち、requested = 相手が希望中。 */
export type TetrisRematchState = "none" | "waiting" | "requested";

export type TetrisOnlineState = {
  stage: TetrisOnlineStage;
  matchId: string | null;
  code: string | null;
  /** tetris:start / matched の youAre (1 | 2)。 */
  slot: 1 | 2 | null;
  peerName: string | null;
  opponentId: string | null;
  seed: number | null;
  startsAt: number | null;
  /** カウントダウン表示 (3 | 2 | 1 | 0=GO!)。countdown ステージ以外は null。 */
  countdown: 3 | 2 | 1 | 0 | null;
  result: TetrisOnlineResult | null;
  rematch: TetrisRematchState;
  /** 相手がリマッチを断った (結果画面に一度だけ出す)。 */
  rematchDeclined: boolean;
  error: string | null;
  busy: boolean;
  /** 受け予定ガベージ (予告表示用)。at = せり上がり可能時刻。
   *  相殺・せり上がりで減るまで残る (at を過ぎても消えない)。 */
  garbageIncoming: { amount: number; at: number }[];
  /** 相手の最新スナップショット (サーバー経由)。 */
  opponent: TetrisNetState | null;
  /** 相手が抜けた (再接続猶予中)。 */
  opponentLeft: boolean;
  /** 自分のスコア (結果画面用。エンジン側の最終値を保持)。 */
  myScore: number;
  /** 試合の通し番号。リマッチで増え、TetrisGame の key にして作り直す。 */
  matchKey: number;
};

export function initialOnlineState(): TetrisOnlineState {
  return {
    stage: "menu",
    matchId: null,
    code: null,
    slot: null,
    peerName: null,
    opponentId: null,
    seed: null,
    startsAt: null,
    countdown: null,
    result: null,
    rematch: "none",
    rematchDeclined: false,
    error: null,
    busy: false,
    garbageIncoming: [],
    opponent: null,
    opponentLeft: false,
    myScore: 0,
    matchKey: 0,
  };
}

/** サーバー応答が無かったときのフォールバックまでの待ち時間 (ms)。 */
export const ONLINE_RESULT_FALLBACK_MS = 3000;
/** 自分のスナップショット送信間隔 (ms)。契約 §10 の 10Hz 上限に合わせる。 */
export const ONLINE_STATE_SEND_MS = 100;

export type TetrisOnlineAction =
  | { type: "setBusy"; busy: boolean }
  | { type: "error"; message: string }
  | { type: "clearError" }
  | { type: "queueStart" }
  | { type: "queueCancelled" }
  | {
      type: "matched";
      matchId: string;
      code: string;
      youAre: 1 | 2;
      opponent: { userId: string; name: string } | null;
    }
  | { type: "roomCreated"; matchId: string; code: string }
  | {
      type: "roomJoined";
      matchId: string;
      code: string;
      youAre: 1 | 2;
      opponent: { userId: string; name: string } | null;
    }
  | { type: "opponentJoined"; opponent: { userId: string; name: string } }
  | {
      type: "start";
      seed: number;
      startsAt: number;
      youAre: 1 | 2;
      opponent: { userId: string; name: string } | null;
    }
  | { type: "countdown"; n: 3 | 2 | 1 | 0 }
  | { type: "go" }
  | { type: "opponentState"; state: TetrisNetState }
  | { type: "garbageIncoming"; amount: number; at: number }
  | { type: "garbageApplied"; amount: number }
  /** 自分の固定で受け予定が減った分。cancelled = 相殺、risen = せり上がり。 */
  | { type: "garbageResolve"; cancelled: number; risen: number }
  | { type: "myScore"; score: number }
  | { type: "localKoLose"; myScore: number; oppScore: number }
  | { type: "localKoWin"; myScore: number; oppScore: number }
  | { type: "serverResult"; info: TetrisResultInfo }
  | { type: "opponentLeft"; reason: "leave" | "disconnect" }
  | { type: "opponentLeftTimeout" }
  | { type: "opponentRejoined"; opponent: { userId: string; name: string } }
  | { type: "rematchSent" }
  | { type: "rematchRequested" }
  | { type: "rematchDeclined" }
  | { type: "rematchDeclinedByPeer" }
  | { type: "toMenu" };

function toResult(
  win: boolean,
  reason: TetrisOnlineReason,
  myScore: number,
  oppScore: number,
): TetrisOnlineResult {
  return { win, reason, myScore, oppScore };
}

/** tetris:result から勝敗を決める。winnerUserId が相手なら負け、それ以外は勝ち。
 *  opponentId が無ければ reason で決める (leave / disconnect は勝ち)。 */
export function winFromServerResult(
  info: TetrisResultInfo,
  opponentId: string | null,
): boolean {
  if (opponentId) return info.winnerUserId !== opponentId;
  return info.reason !== "ko";
}

export function onlineReducer(
  s: TetrisOnlineState,
  a: TetrisOnlineAction,
): TetrisOnlineState {
  switch (a.type) {
    case "setBusy":
      return { ...s, busy: a.busy };
    case "error":
      return { ...s, error: a.message, busy: false };
    case "clearError":
      return { ...s, error: null };
    case "queueStart":
      return { ...s, stage: "waiting-queue", error: null, busy: true };
    case "queueCancelled":
      return { ...s, stage: "menu", busy: false, matchId: null, code: null };
    case "matched":
      return {
        ...s,
        stage: "waiting-room",
        busy: false,
        matchId: a.matchId,
        code: a.code,
        slot: a.youAre,
        peerName: a.opponent?.name ?? null,
        opponentId: a.opponent?.userId ?? null,
      };
    case "roomCreated":
      return {
        ...s,
        stage: "waiting-room",
        busy: false,
        matchId: a.matchId,
        code: a.code,
        peerName: null,
        opponentId: null,
      };
    case "roomJoined":
      return {
        ...s,
        stage: "waiting-room",
        busy: false,
        matchId: a.matchId,
        code: a.code,
        slot: a.youAre,
        peerName: a.opponent?.name ?? null,
        opponentId: a.opponent?.userId ?? null,
      };
    case "opponentJoined":
      // 相手が入った (waiting-room のまま。両者 ready で start が来る)。
      return {
        ...s,
        peerName: a.opponent.name,
        opponentId: a.opponent.userId,
        opponentLeft: false,
      };
    case "start":
      return {
        ...s,
        stage: "countdown",
        seed: a.seed,
        startsAt: a.startsAt,
        slot: a.youAre,
        peerName: a.opponent?.name ?? s.peerName,
        opponentId: a.opponent?.userId ?? s.opponentId,
        countdown: 3,
        result: null,
        rematch: "none",
        rematchDeclined: false,
        error: null,
        garbageIncoming: [],
        opponent: null,
        opponentLeft: false,
        myScore: 0,
        matchKey: s.matchKey + 1,
      };
    case "countdown":
      if (s.stage !== "countdown") return s;
      return { ...s, countdown: a.n };
    case "go":
      if (s.stage !== "countdown") return s;
      return { ...s, stage: "playing", countdown: 0 };
    case "opponentState":
      return { ...s, opponent: a.state };
    case "garbageIncoming":
      if (a.amount <= 0) return s;
      return {
        ...s,
        garbageIncoming: [...s.garbageIncoming, { amount: a.amount, at: a.at }],
      };
    case "garbageApplied": {
      if (a.amount <= 0) return s;
      return {
        ...s,
        garbageIncoming: s.garbageIncoming.slice(1),
      };
    }
    case "garbageResolve": {
      // 相殺・せり上がりの合計分を古い順に減らす (エンジンと同じ順序)。
      let rest = Math.max(0, a.cancelled) + Math.max(0, a.risen);
      if (rest <= 0 || s.garbageIncoming.length === 0) return s;
      const next: { amount: number; at: number }[] = [];
      for (const g of s.garbageIncoming) {
        if (rest >= g.amount) {
          rest -= g.amount;
        } else if (rest > 0) {
          next.push({ amount: g.amount - rest, at: g.at });
          rest = 0;
        } else {
          next.push(g);
        }
      }
      return { ...s, garbageIncoming: next };
    }
    case "myScore":
      return { ...s, myScore: a.score };
    case "localKoLose":
      if (s.result) return s;
      if (s.stage !== "playing" && s.stage !== "countdown") return s;
      return {
        ...s,
        stage: "result",
        result: toResult(false, "ko", a.myScore, a.oppScore),
      };
    case "localKoWin":
      if (s.result) return s;
      if (s.stage !== "playing" && s.stage !== "countdown") return s;
      return {
        ...s,
        stage: "result",
        result: toResult(true, "ko", a.myScore, a.oppScore),
      };
    case "serverResult": {
      // #17 (2026-12-11 日次スイープ): 報告済みのローカル・フォールバック結果を
      // 遅れて届いたサーバー結果で上書きしない (localKoWin / localKoLose /
      // opponentLeftTimeout と同じガード)。
      if (s.result) return s;
      if (s.stage !== "playing" && s.stage !== "countdown") return s;
      const win = winFromServerResult(a.info, s.opponentId);
      const myScore =
        a.info.winnerScore !== undefined
          ? (win ? a.info.winnerScore : (a.info.loserScore ?? s.myScore))
          : s.myScore;
      const oppScore =
        a.info.winnerScore !== undefined
          ? (win ? (a.info.loserScore ?? s.opponent?.score ?? 0) : a.info.winnerScore)
          : (s.opponent?.score ?? 0);
      return {
        ...s,
        stage: "result",
        result: toResult(win, a.info.reason, myScore, oppScore),
      };
    }
    case "opponentLeft":
      // 試合中・カウントダウン中なら result 待ち。メニュー系では何もしない。
      if (s.stage !== "playing" && s.stage !== "countdown") return s;
      return { ...s, opponentLeft: true };
    case "opponentLeftTimeout":
      // サーバーからの tetris:result が来なかった場合のフォールバック: 勝ち。
      if (s.result) return s;
      if (s.stage !== "playing" && s.stage !== "countdown") return s;
      if (!s.opponentLeft) return s;
      return {
        ...s,
        stage: "result",
        result: toResult(true, "disconnect", s.myScore, s.opponent?.score ?? 0),
      };
    case "opponentRejoined":
      return {
        ...s,
        opponentLeft: false,
        peerName: a.opponent.name,
        opponentId: a.opponent.userId,
      };
    case "rematchSent":
      if (s.stage !== "result") return s;
      return { ...s, rematch: "waiting", rematchDeclined: false };
    case "rematchRequested":
      if (s.stage !== "result") return s;
      return { ...s, rematch: "requested" };
    case "rematchDeclined":
      if (s.stage !== "result") return s;
      return { ...s, rematch: "none" };
    case "rematchDeclinedByPeer":
      if (s.stage !== "result") return s;
      return { ...s, rematch: "none", rematchDeclined: true };
    case "toMenu":
      return { ...initialOnlineState(), matchKey: s.matchKey };
    default:
      return s;
  }
}

/** tetris:start の startsAt (epoch ms) からカウントダウン表示を求める。
 *  3・2・1・0 (0 = GO!)。startsAt が過去なら即 0。 */
export function countdownNumber(startsAt: number, nowMs: number): 3 | 2 | 1 | 0 {
  const remain = startsAt - nowMs;
  if (remain <= 0) return 0;
  return Math.min(3, Math.ceil(remain / 1000)) as 3 | 2 | 1;
}

/** 自分のスナップショットを契約 §3 の TetrisNetState に変換する。
 *  board は可視 20 行のみ (上 2 行の隠し行は送らない)。各行は 10 文字。
 *  ガベージ行のセルは "G" (C班の CellValue)。
 *  active (落下中のピース) も送る。board は固定ブロックのみのため、
 *  active が無いと相手ボードは固定されるまで何も見えない。
 *  matchId / seq は TetrisNetClient が付けるためここでは含めない。
 *  garbagePending は A班が持つ pending 行数 (到着待ちの合計)。 */
export function netStateFromSnapshot(
  snap: TetrisSnapshot,
  garbagePending: number,
): Omit<TetrisNetState, "matchId" | "seq"> {
  const board: string[] = [];
  for (let r = HIDDEN_ROWS; r < TOTAL_ROWS; r++) {
    const row = snap.board[r];
    let line = "";
    for (let x = 0; x < COLS; x++) {
      const c = row ? row[x] : null;
      line += c ? c : ".";
    }
    board.push(line);
  }
  return {
    board,
    active: snap.active
      ? { kind: snap.active.kind, rot: snap.active.rot, x: snap.active.x, y: snap.active.y }
      : null,
    score: snap.score,
    lines: snap.lines,
    level: snap.level,
    combo: snap.combo,
    garbagePending,
    alive: snap.phase !== "over",
  };
}

/** LockEvent を契約 §3 の TetrisClearReport に写す。
 *  ガベージ量はクライアントが送らない (サーバーが再計算する)。
 *  matchId / seq は TetrisNetClient が付けるためここでは含めない。 */
export function clearReportFromLock(
  ev: LockEvent,
): Omit<TetrisClearReport, "matchId" | "seq"> {
  return {
    lines: ev.linesCleared,
    tspin: ev.tspin,
    combo: ev.combo,
    b2b: ev.backToBack,
    perfectClear: ev.perfectClear,
  };
}

/** 相手ボード (TetrisNetState.board の 20 行文字列) を描画用の
 *  (TetrominoKind | null)[][] に戻す。 */
export function opponentBoardCells(
  state: TetrisNetState | null,
): (string | null)[][] {
  if (!state) return [];
  return state.board.map((line) =>
    line.split("").map((ch) => (ch === "." ? null : ch)),
  );
}
