"use strict";
// 卓球オンライン 1v1：サーバー権威シミュレーション。
// 2026-11-26・卓球オンラインチーム。
//
// 位置づけ：
// - server.js から require する純粋 JS（依存なし・TS 不要・Node 直実行可）。
//   fortniteOnlineServer.js と同じ置き方。server.js はこのファイルを
//   require するだけで、試合の進行はすべてここが決める。
// - クライアントはラケットの目標位置＋サーブ指示だけ送る。ラケット位置・
//   ボールの位置／速度／スピン・スコア・サーブ権はすべてサーバーが決める。
//   クライアントから送られた位置・スコアは一切信用しない（そもそも
//   受け取らない）。
// - 対象は 1v1（先取 11 点・2 点差・デュースあり）だけ。ランダム
//   マッチング・観戦・ボイスは対象外（マッチメイキング設計書の
//   フェーズ 2 以降で別途検討）。
//
// 座標系（単位 cm。卓球台の実寸 274 x 152.5cm をそのまま使う）：
// - x: 台の長手方向。ホスト側エンドライン x=-137、ゲスト側 x=+137、
//   ネットは x=0 の線。y: 台の幅方向（-76.25〜+76.25）。
// - ラケットは円（半径 13cm）。ボールは円（半径 2cm）。
// - ボールは上から見た 2D で動く（高さ方向は持たない）。そのため
//   「ネットを越える高さ」「台でのバウンド回数」の判定は v1 には無い。
//   得点は「相手エンドラインを越えたら」で判定する（ダブルバウンド／
//   ネットフォルトの細則は v1 では省略。報告書に明記）。
//
// 方式の選択（比較は報告書 §2）：フォートナイト Plan B と同じ
// サーバー権威・20Hz ティック・入力のみ送信。マリオ協力のホスト権威
// （ホストのブラウザがシミュレーション）は、ホストの回線・端末に
// 対戦の正しさが依存し、ゲストがカクつく既知の問題があるため不採用。
// スマブラのロールバック予測は重すぎる（卓球は状態がラケット2個＋
// ボール1個だけなので、サーバー権威＋軽い外挿で十分）。
// 20Hz ティックの中で物理は 12 サブステップ（約 4.17ms）に刻む。
// ボール最速 1400cm/s でも 1 サブステップで約 5.8cm しか進まず、
// ラケット（半径 13cm）をすり抜けない。

const TICK_MS = 50;
const TICK_RATE = 20;
/** 1ティックあたりの物理サブステップ数。 */
const SUBSTEPS_PER_TICK = 12;
/** 切断からの再参加猶予（マリオ協力・リズム対戦・フォートナイトと同じ 30秒）。 */
const DISCONNECT_GRACE_MS = 30 * 1000;
/** 終了した試合をメモリに残す時間（遅れて届くスナップショット用）。 */
const ENDED_KEEP_MS = 60 * 1000;
/** 待機中の部屋の放置タイムアウト（マリオ協力と同じ 30分）。 */
const IDLE_MS = 30 * 60 * 1000;
/** 勝ち点（2点差が必要。デュースあり・上限なし＝本家ルール）。 */
const WIN_SCORE = 11;
/** ラウンド開始のカウントダウン（秒。フォートナイトと同じ 3秒）。 */
const COUNTDOWN_SEC = 3;
/** 得点後の次のサーブまでの待ち時間（秒）。 */
const POINT_PAUSE_SEC = 1.2;
/** サーブ待ちの上限（秒）。過ぎたら自動でサーブする（放置で詰まらないため）。 */
const SERVE_TIMEOUT_SEC = 10;
/** 台の半長・半幅（cm。実寸 274 x 152.5）。 */
const TABLE_HALF_LEN = 137;
const TABLE_HALF_W = 76.25;
/** 得点ライン：エンドラインの外側 28cm を越えたら失点。 */
const POINT_LINE = 165;
/** ラケット・ボールの半径（cm）。 */
const PADDLE_RADIUS = 13;
const BALL_RADIUS = 2;
/** ラケットの移動速度上限（cm/s。目標位置へのテレポートを防ぐ）。 */
const PADDLE_MAX_SPEED = 700;
/** ラケットの x 可動域（自分のエンド付近のみ）。 */
const PADDLE_X_RANGE = [
  { min: -170, max: -118 },
  { min: 118, max: 170 },
];
/** ラケットの y 可動域。 */
const PADDLE_Y_MIN = -90;
const PADDLE_Y_MAX = 90;
/** 返球の初速：620 + 入射速度の 35%（上限 1400cm/s）。 */
const RETURN_BASE_SPEED = 620;
const RETURN_KEEP_RATIO = 0.35;
const BALL_MAX_SPEED = 1400;
/** サーブの初速（cm/s）。 */
const SERVE_SPEED = 650;
/** スピン：横方向の加速度 spin * SPIN_ACCEL（cm/s^2）。|spin| <= 6。 */
const SPIN_ACCEL = 60;
const SPIN_MAX = 6;
const SPIN_DECAY_PER_SEC = 0.8;
/** 壁（サイドライン）での反発係数。 */
const WALL_BOUNCE = 0.92;
/** 1ティックで処理する最大ステップ数（ラグ時の暴走防止）。 */
const MAX_STEPS_PER_TICK = 5;

const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}
function isFiniteNumber(v) {
  return typeof v === "number" && Number.isFinite(v);
}

function makeCode() {
  let code = "";
  for (let i = 0; i < 6; i++) {
    code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  }
  return code;
}

/** サーブ権：合計得点が 2 点ごとに交代。デュース（両者 10 点以上）は 1 点ごと。 */
function serveByFor(scores) {
  const total = scores[0] + scores[1];
  if (scores[0] >= WIN_SCORE - 1 && scores[1] >= WIN_SCORE - 1) {
    return total % 2 === 0 ? 0 : 1;
  }
  return Math.floor(total / 2) % 2 === 0 ? 0 : 1;
}

function makePaddle(slot) {
  const range = PADDLE_X_RANGE[slot];
  return {
    slot,
    x: (range.min + range.max) / 2,
    y: 0,
    // 目標位置（クライアント入力）。実位置はここへ速度上限付きで近づく。
    targetX: (range.min + range.max) / 2,
    targetY: 0,
    // 直近の移動速度（返球時のスピン・横速度に使う）。
    vx: 0,
    vy: 0,
  };
}

/**
 * 試合を作る。phase: "waiting"（相手待ち）→ "countdown" → "serve"
 * （サーブ待ち）→ "rally"（ラリー中）→ "point"（得点後の待ち）→
 * "serve" … → "ended"。
 */
function createMatch(roomId, hostUserId, hostName) {
  const now = Date.now();
  return {
    roomId,
    code: roomId,
    createdAt: now,
    lastActive: now,
    host: { userId: hostUserId, name: hostName, socketId: null, ready: false, connected: false },
    guest: null,
    phase: "waiting",
    countdownLeft: 0,
    pointLeft: 0,
    round: 1,
    scores: [0, 0],
    serveBy: 0,
    winnerId: null,
    winnerSlot: -1,
    startTime: 0,
    endTime: null,
    endedAt: null,
    paddles: [makePaddle(0), null],
    ball: { x: 0, y: 0, vx: 0, vy: 0, spin: 0, heldBy: 0 },
    inputs: [null, null],
    serveConsumed: false,
    servePrev: false,
    serveSince: 0,
    lastHitter: -1,
    seq: 0,
    time: 0,
    events: [],
    lastTickAt: now,
    tickAccMs: 0,
    disconnectTimers: { host: null, guest: null },
  };
}

/** ゲスト枠を作る（join 時に呼ぶ）。 */
function addGuest(match, guestUserId, guestName) {
  match.guest = { userId: guestUserId, name: guestName, socketId: null, ready: false, connected: false };
  match.paddles[1] = makePaddle(1);
  match.lastActive = Date.now();
}

/** スロット 0=ホスト / 1=ゲストの参加者情報を返す。 */
function slotOf(match, userId) {
  if (match.host.userId === userId) return 0;
  if (match.guest && match.guest.userId === userId) return 1;
  return -1;
}

/**
 * クライアント入力の検証・正規化。ラケットの目標位置＋サーブ指示＋
 * サーブの狙いだけを受け取る。位置・速度・スコアなどの状態値は
 * 受け取らない。不正な値はクランプ／既定値に寄せる。
 */
function validateInput(raw) {
  if (!raw || typeof raw !== "object") return null;
  const num = (v, dflt, lo, hi) => (isFiniteNumber(v) ? clamp(v, lo, hi) : dflt);
  return {
    // 目標位置（cm）。x は全体でクランプし、スロット別の可動域は
    // 物理ステップ側でさらに絞る。
    px: num(raw.px, 0, -170, 170),
    py: num(raw.py, 0, PADDLE_Y_MIN, PADDLE_Y_MAX),
    serve: raw.serve === true,
    aimY: num(raw.aimY, 0, -1, 1),
  };
}

/** 最新の入力を保持する（ティックが読む。古い入力は上書きされる）。 */
function applyInput(match, slotIndex, rawInput) {
  const input = validateInput(rawInput);
  if (!input) return false;
  match.inputs[slotIndex] = input;
  match.lastActive = Date.now();
  return true;
}

/** 両者が ready ならカウントダウンを開始する。 */
function startMatch(match, nowMs) {
  if (match.phase !== "waiting") return false;
  if (!match.host.ready || !match.guest || !match.guest.ready) return false;
  match.phase = "countdown";
  match.countdownLeft = COUNTDOWN_SEC;
  match.startTime = nowMs / 1000;
  match.lastTickAt = Date.now();
  match.tickAccMs = 0;
  return true;
}

/** サーブ待ちに入る（ボールはサーブ権を持つ側のラケットに付く）。 */
function enterServe(match) {
  match.phase = "serve";
  match.serveBy = serveByFor(match.scores);
  match.serveConsumed = false;
  match.servePrev = false;
  match.serveSince = match.time ?? 0;
  match.lastHitter = -1;
  const server = match.paddles[match.serveBy];
  match.ball.heldBy = match.serveBy;
  match.ball.vx = 0;
  match.ball.vy = 0;
  match.ball.spin = 0;
  if (server) {
    // ボールはサーバー側ラケットの台中央寄りに付く。
    match.ball.x = server.x + (match.serveBy === 0 ? PADDLE_RADIUS + BALL_RADIUS + 2 : -(PADDLE_RADIUS + BALL_RADIUS + 2));
    match.ball.y = server.y;
  }
}

/** 得点処理。勝敗が決まれば ended、決まらなければ point 待ちへ。 */
function awardPoint(match, scorerSlot) {
  match.scores[scorerSlot] += 1;
  match.round += 1;
  match.events.push({ type: "point", scorerSlot, scores: [...match.scores], at: match.time });
  const other = scorerSlot === 0 ? 1 : 0;
  const won =
    match.scores[scorerSlot] >= WIN_SCORE &&
    match.scores[scorerSlot] - match.scores[other] >= 2;
  if (won) {
    match.phase = "ended";
    match.winnerSlot = scorerSlot;
    match.winnerId = scorerSlot === 0 ? match.host.userId : match.guest ? match.guest.userId : null;
    match.endTime = match.time;
    match.endedAt = Date.now();
    match.events.push({ type: "ended", winnerSlot: scorerSlot, winnerId: match.winnerId, scores: [...match.scores] });
    return;
  }
  match.phase = "point";
  match.pointLeft = POINT_PAUSE_SEC;
}

/** 猶予切れ・明示退出による不戦勝（試合中のみ。待機中は wiring 側で処理）。 */
function forfeitMatch(match, goneSlot) {
  if (!match || match.phase === "ended") return false;
  if (match.phase === "waiting") return false;
  const winnerSlot = goneSlot === 0 ? 1 : 0;
  const winner = winnerSlot === 0 ? match.host : match.guest;
  match.phase = "ended";
  match.winnerSlot = winnerSlot;
  match.winnerId = winner ? winner.userId : null;
  match.endTime = match.time ?? 0;
  match.endedAt = Date.now();
  match.events.push({ type: "forfeit", winnerSlot, loserSlot: goneSlot, scores: [...match.scores] });
  match.events.push({ type: "ended", winnerSlot, winnerId: match.winnerId, scores: [...match.scores] });
  return true;
}

function stepPaddle(paddle, slot, input, dt) {
  if (!paddle) return;
  const range = PADDLE_X_RANGE[slot];
  const tx = input ? clamp(input.px, range.min, range.max) : paddle.targetX;
  const ty = input ? clamp(input.py, PADDLE_Y_MIN, PADDLE_Y_MAX) : paddle.targetY;
  paddle.targetX = tx;
  paddle.targetY = ty;
  const dx = tx - paddle.x;
  const dy = ty - paddle.y;
  const dist = Math.hypot(dx, dy);
  const maxStep = PADDLE_MAX_SPEED * dt;
  let nx = paddle.x;
  let ny = paddle.y;
  if (dist > 1e-9) {
    const step = Math.min(dist, maxStep);
    nx = paddle.x + (dx / dist) * step;
    ny = paddle.y + (dy / dist) * step;
  }
  paddle.vx = dt > 0 ? (nx - paddle.x) / dt : 0;
  paddle.vy = dt > 0 ? (ny - paddle.y) / dt : 0;
  paddle.x = nx;
  paddle.y = ny;
}

/** 返球：ラケットに当たったボールを相手側へ打ち返す。 */
function returnBall(match, ball, paddle, slot) {
  const dir = slot === 0 ? 1 : -1;
  const incoming = Math.abs(ball.vx);
  const speed = Math.min(BALL_MAX_SPEED, RETURN_BASE_SPEED + incoming * RETURN_KEEP_RATIO);
  const offset = clamp((ball.y - paddle.y) / PADDLE_RADIUS, -1, 1);
  ball.vx = dir * speed;
  // 横速度は抑えめにする（offset 220＋ラケット速度の 30%・上限 450）。
  // 大きすぎると受け手が追いつけずラリーにならない。
  ball.vy = clamp(offset * 220 + paddle.vy * 0.3, -450, 450);
  ball.spin = clamp(paddle.vy * 0.02 + offset * 2.5, -SPIN_MAX, SPIN_MAX);
  // ラケットから少し離してめり込み連打を防ぐ。
  ball.x = paddle.x + dir * (PADDLE_RADIUS + BALL_RADIUS + 0.5);
  match.lastHitter = slot;
  match.events.push({ type: "hit", by: slot, at: match.time });
}

function stepPhysics(match, dt) {
  const h = dt / SUBSTEPS_PER_TICK;
  for (let s = 0; s < SUBSTEPS_PER_TICK; s++) {
    const ball = match.ball;
    for (let i = 0; i < 2; i++) {
      stepPaddle(match.paddles[i], i, match.inputs[i], h);
    }
    if (match.phase === "serve") {
      // ボールはサーバーのラケットに付いたまま動く。
      const server = match.paddles[match.serveBy];
      if (server) {
        ball.x = server.x + (match.serveBy === 0 ? PADDLE_RADIUS + BALL_RADIUS + 2 : -(PADDLE_RADIUS + BALL_RADIUS + 2));
        ball.y = server.y;
      }
      ball.vx = 0;
      ball.vy = 0;
      continue;
    }
    if (match.phase !== "rally") continue;
    // スピンによる横カーブ＋減衰。
    ball.vy += ball.spin * SPIN_ACCEL * h;
    ball.spin *= Math.max(0, 1 - SPIN_DECAY_PER_SEC * h);
    ball.x += ball.vx * h;
    ball.y += ball.vy * h;
    // サイドラインで反射。
    if (ball.y > TABLE_HALF_W) {
      ball.y = TABLE_HALF_W - (ball.y - TABLE_HALF_W);
      ball.vy = -ball.vy * WALL_BOUNCE;
      ball.spin *= 0.9;
    } else if (ball.y < -TABLE_HALF_W) {
      ball.y = -TABLE_HALF_W - (ball.y + TABLE_HALF_W);
      ball.vy = -ball.vy * WALL_BOUNCE;
      ball.spin *= 0.9;
    }
    // ネット通過で「最後に打った人」をリセット（同じラケットの連打防止）。
    if (match.lastHitter === 0 && ball.x > 0) match.lastHitter = -1;
    if (match.lastHitter === 1 && ball.x < 0) match.lastHitter = -1;
    // ラケットとの衝突（ボールがそのラケットへ向かっているときだけ）。
    for (let i = 0; i < 2; i++) {
      if (match.lastHitter === i) continue;
      const p = match.paddles[i];
      if (!p) continue;
      const toward = i === 0 ? ball.vx < 0 : ball.vx > 0;
      if (!toward) continue;
      const dx = ball.x - p.x;
      const dy = ball.y - p.y;
      if (Math.hypot(dx, dy) <= PADDLE_RADIUS + BALL_RADIUS) {
        returnBall(match, ball, p, i);
      }
    }
    // 得点：エンドラインの外側へ出たら、反対側の得点。
    if (ball.x < -POINT_LINE) {
      awardPoint(match, 1);
      return;
    }
    if (ball.x > POINT_LINE) {
      awardPoint(match, 0);
      return;
    }
  }
}

function stepMatch(match, dt) {
  match.time = (match.time ?? 0) + dt;
  if (match.phase === "countdown") {
    match.countdownLeft -= dt;
    if (match.countdownLeft <= 0) {
      match.countdownLeft = 0;
      enterServe(match);
    }
    return;
  }
  if (match.phase === "point") {
    match.pointLeft -= dt;
    if (match.pointLeft <= 0) {
      match.pointLeft = 0;
      enterServe(match);
    }
    return;
  }
  if (match.phase === "serve") {
    stepPhysics(match, dt);
    // サーブ指示：サーブ権を持つ側の入力だけが有効。false→true の
    // 立ち上がりで1回だけ（押しっぱなしで次のサーブが勝手に出ない）。
    // 10 秒過ぎたら自動でサーブする（放置で試合が詰まらないため）。
    const serverInput = match.inputs[match.serveBy];
    const pressed = !!serverInput && serverInput.serve && !match.servePrev;
    match.servePrev = !!serverInput && serverInput.serve;
    const timedOut = (match.time ?? 0) - (match.serveSince ?? 0) >= SERVE_TIMEOUT_SEC;
    if (!match.serveConsumed && (pressed || timedOut)) {
      const aimY = pressed ? serverInput.aimY : 0;
      match.serveConsumed = true;
      const dir = match.serveBy === 0 ? 1 : -1;
      const server = match.paddles[match.serveBy];
      match.ball.vx = dir * SERVE_SPEED;
      match.ball.vy = clamp(aimY * 250 + (server ? server.vy * 0.3 : 0), -300, 300);
      match.ball.spin = 0;
      match.ball.heldBy = -1;
      match.lastHitter = match.serveBy;
      match.phase = "rally";
      match.events.push({ type: "serve", by: match.serveBy, at: match.time });
    }
    return;
  }
  if (match.phase === "rally") {
    stepPhysics(match, dt);
    return;
  }
}

/** 固定 50ms ステップで試合を進める。起きたイベントの配列を返す。 */
function tickMatch(match, nowMs) {
  const now = nowMs || Date.now();
  if (match.phase === "waiting" || match.phase === "ended") {
    match.lastTickAt = now;
    return [];
  }
  let elapsed = now - (match.lastTickAt || now);
  match.lastTickAt = now;
  if (elapsed < 0) elapsed = 0;
  if (elapsed > 1000) elapsed = 1000; // 長時間の停止は 1秒分だけ進める
  match.tickAccMs += elapsed;
  let steps = 0;
  while (match.tickAccMs >= TICK_MS && steps < MAX_STEPS_PER_TICK) {
    match.tickAccMs -= TICK_MS;
    steps += 1;
    stepMatch(match, TICK_MS / 1000);
    if (match.phase === "ended") break;
  }
  if (steps >= MAX_STEPS_PER_TICK) match.tickAccMs = 0;
  const events = match.events;
  match.events = [];
  return events;
}

/**
 * クライアント予測（tableTennisPredict.ts）と同式のボール外挿。
 * 描画専用で、判定には使わない。dtMs 先のボールを返す。
 * （壁反射・スピンカーブを含む。ラケット衝突は含まない。）
 */
function predictBall(ball, dtMs) {
  const p = { x: ball.x, y: ball.y, vx: ball.vx, vy: ball.vy, spin: ball.spin };
  if (!ball || dtMs <= 0 || (p.vx === 0 && p.vy === 0)) return p;
  const h = 1 / 240;
  let remain = dtMs / 1000;
  let guard = 0;
  while (remain > 0 && guard < 240) {
    const step = Math.min(h, remain);
    remain -= step;
    guard += 1;
    p.vy += p.spin * SPIN_ACCEL * step;
    p.spin *= Math.max(0, 1 - SPIN_DECAY_PER_SEC * step);
    p.x += p.vx * step;
    p.y += p.vy * step;
    if (p.y > TABLE_HALF_W) {
      p.y = TABLE_HALF_W - (p.y - TABLE_HALF_W);
      p.vy = -p.vy * WALL_BOUNCE;
      p.spin *= 0.9;
    } else if (p.y < -TABLE_HALF_W) {
      p.y = -TABLE_HALF_W - (p.y + TABLE_HALF_W);
      p.vy = -p.vy * WALL_BOUNCE;
      p.spin *= 0.9;
    }
  }
  return p;
}

function paddleSnapshot(p) {
  if (!p) return null;
  return { slot: p.slot, x: p.x, y: p.y };
}

/**
 * スナップショット（20Hz で両者へ送る）。events は前回スナップショット
 * 以降の出来事（hit / point / serve / ended / forfeit）。クライアントは
 * seq で古いスナップショットを捨てられる。両クライアントは同じ
 * スナップショットを受け取るため、スコアが食い違うことはない。
 */
function matchSnapshot(match, events) {
  match.seq += 1;
  return {
    roomId: match.roomId,
    seq: match.seq,
    time: match.time ?? 0,
    phase: match.phase,
    countdownLeft: Math.max(0, match.countdownLeft),
    pointLeft: Math.max(0, match.pointLeft),
    round: match.round,
    scores: [...match.scores],
    serveBy: match.serveBy,
    winnerId: match.winnerId,
    winnerSlot: match.winnerSlot,
    ball: { x: match.ball.x, y: match.ball.y, vx: match.ball.vx, vy: match.ball.vy, spin: match.ball.spin, heldBy: match.ball.heldBy },
    paddles: [paddleSnapshot(match.paddles[0]), paddleSnapshot(match.paddles[1])],
    events: events || [],
  };
}

module.exports = {
  TICK_MS,
  TICK_RATE,
  SUBSTEPS_PER_TICK,
  DISCONNECT_GRACE_MS,
  ENDED_KEEP_MS,
  IDLE_MS,
  WIN_SCORE,
  COUNTDOWN_SEC,
  POINT_PAUSE_SEC,
  SERVE_TIMEOUT_SEC,
  TABLE_HALF_LEN,
  TABLE_HALF_W,
  POINT_LINE,
  PADDLE_RADIUS,
  BALL_RADIUS,
  PADDLE_MAX_SPEED,
  PADDLE_X_RANGE,
  PADDLE_Y_MIN,
  PADDLE_Y_MAX,
  RETURN_BASE_SPEED,
  BALL_MAX_SPEED,
  SERVE_SPEED,
  SPIN_MAX,
  makeCode,
  createMatch,
  addGuest,
  slotOf,
  validateInput,
  applyInput,
  startMatch,
  enterServe,
  awardPoint,
  forfeitMatch,
  tickMatch,
  stepMatch,
  predictBall,
  serveByFor,
  matchSnapshot,
};
