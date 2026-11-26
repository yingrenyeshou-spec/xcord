// 卓球オンライン：クライアント予測・補間（純粋関数・import なし）。
// 2026-11-26・卓球オンラインチーム。
//
// スマブラのオンライン改善（fighterPredict.ts）と同じ方針：
// - 既定で予測 ON。`?predict=0` で無効化できる。
// - サーバー権威はそのまま。判定（得点・勝敗）は常にサーバー側。
//   ここで作るのは表示用の予測だけで、スコア・フェーズ・勝者は
//   スナップショットの値をそのまま使う。
// - 予測するのは自分のラケット（ローカルの目標位置を即表示）と
//   ボール（速度＋スピンカーブ＋壁反射で外挿）。相手ラケットは
//   直近 2 件のスナップショット間で線形補間する。
// - ボールの外挿式はサーバー（tableTennisServer.js の predictBall）
//   と同じ。食い違ったらサーバーの次スナップショットで上書きされる。
// - 予測ホライズンは最大 200ms（スマブラと同じ）。それ以上古い
//   スナップショットしか無ければ予測せず、最新スナップショット表示。
"use client";

/** 卓球台の半幅（cm。サーバーと同値）。 */
export const TT_TABLE_HALF_W = 76.25;
/** スピンの横加速度（cm/s^2・サーバーと同値）。 */
export const TT_SPIN_ACCEL = 60;
/** スピンの減衰（/s・サーバーと同値）。 */
export const TT_SPIN_DECAY_PER_SEC = 0.8;
/** 壁での反発係数（サーバーと同値）。 */
export const TT_WALL_BOUNCE = 0.92;
/** 予測ホライズンの上限（ms。スマブラの 24ティック≒200ms と同じ）。 */
export const TT_PREDICT_MAX_MS = 200;

export type TableTennisBallState = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  spin: number;
  heldBy?: number;
};

export type TableTennisPaddleState = { x: number; y: number } | null;

/** 予測の ON/OFF。既定 ON。`?predict=0` だけが無効化する。 */
export function isTableTennisPredictionEnabled(search?: string): boolean {
  const s =
    typeof search === "string"
      ? search
      : typeof location !== "undefined"
        ? location.search
        : "";
  if (!s) return true;
  try {
    return new URLSearchParams(s).get("predict") !== "0";
  } catch {
    return true;
  }
}

/**
 * ボールの外挿（サーバーの predictBall と同式）。dtMs 先のボールを返す。
 * 壁反射・スピンカーブを含む。ラケット衝突は含まない（予測の範囲外）。
 */
export function predictTableTennisBall(
  ball: TableTennisBallState,
  dtMs: number,
): TableTennisBallState {
  const p: TableTennisBallState = {
    x: ball.x,
    y: ball.y,
    vx: ball.vx,
    vy: ball.vy,
    spin: ball.spin,
    heldBy: ball.heldBy,
  };
  if (!ball || dtMs <= 0 || (p.vx === 0 && p.vy === 0)) return p;
  const h = 1 / 240;
  let remain = dtMs / 1000;
  let guard = 0;
  while (remain > 0 && guard < 240) {
    const step = Math.min(h, remain);
    remain -= step;
    guard += 1;
    p.vy += p.spin * TT_SPIN_ACCEL * step;
    p.spin *= Math.max(0, 1 - TT_SPIN_DECAY_PER_SEC * step);
    p.x += p.vx * step;
    p.y += p.vy * step;
    if (p.y > TT_TABLE_HALF_W) {
      p.y = TT_TABLE_HALF_W - (p.y - TT_TABLE_HALF_W);
      p.vy = -p.vy * TT_WALL_BOUNCE;
      p.spin *= 0.9;
    } else if (p.y < -TT_TABLE_HALF_W) {
      p.y = -TT_TABLE_HALF_W - (p.y + TT_TABLE_HALF_W);
      p.vy = -p.vy * TT_WALL_BOUNCE;
      p.spin *= 0.9;
    }
  }
  return p;
}

/** 2 点のラケット位置を線形補間する（alpha 0〜1）。 */
export function interpolateTableTennisPaddle(
  prev: TableTennisPaddleState,
  next: TableTennisPaddleState,
  alpha: number,
): TableTennisPaddleState {
  if (!prev) return next;
  if (!next) return prev;
  const a = Math.max(0, Math.min(1, alpha));
  return { x: prev.x + (next.x - prev.x) * a, y: prev.y + (next.y - prev.y) * a };
}

/**
 * 表示用ボールの計算。スナップショット到着からの経過時間＋片道遅延
 * （RTT/2）だけ先へ外挿する。予測 OFF またはホライズン超過なら
 * スナップショットの値をそのまま返す。
 */
export function displayTableTennisBall(
  ball: TableTennisBallState,
  snapReceivedAtMs: number,
  nowMs: number,
  rttMs: number,
  predictEnabled: boolean,
): TableTennisBallState {
  if (!predictEnabled) return { ...ball };
  const ahead = nowMs - snapReceivedAtMs + Math.max(0, rttMs) / 2;
  if (ahead <= 0) return { ...ball };
  if (ahead > TT_PREDICT_MAX_MS) return { ...ball };
  return predictTableTennisBall(ball, ahead);
}
