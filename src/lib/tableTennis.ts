// 卓球 (対 CPU) の物理・ルール純粋ロジック。DOM・React に依存しない。
// 座標は Canvas の CSS ピクセルと同じ仮想コート (800x420)。
// 横から見たサイドビュー: 左がプレイヤー、右が CPU、中央にネット。

export type Side = "player" | "cpu";
export type TableTennisDifficulty = "easy" | "normal" | "hard";
export type Phase = "serve" | "rally" | "point" | "over";
export type Spin = number; // -1 (バックスピン) 〜 +1 (トップスピン)。0 が無回転。

export const VIEW_W = 800;
export const VIEW_H = 420;
export const TABLE_LEFT = 60;
export const TABLE_RIGHT = 740;
export const TABLE_Y = 300;
export const NET_X = 400;
export const NET_HEIGHT = 48;
export const NET_TOP_Y = TABLE_Y - NET_HEIGHT;
export const BALL_R = 7;
export const PADDLE_W = 14;
export const PADDLE_H = 64;
export const PLAYER_X = 92;
export const CPU_X = 708;
export const PLAYER_MIN_X = 70;
export const PLAYER_MAX_X = 200;
export const PADDLE_MIN_Y = 70;
export const PADDLE_MAX_Y = 390;
export const GRAVITY = 1500;
export const BOUNCE_RESTITUTION = 0.82;
export const WIN_POINTS = 11;
export const POINT_PAUSE = 0.9; // 得点後のインターバル (秒)
export const PLAYER_PADDLE_SPEED = 560;

export const DIFFICULTY_LABELS: Record<TableTennisDifficulty, string> = {
  easy: "かんたん",
  normal: "ふつう",
  hard: "つよい",
};

export type CpuParams = {
  /** 反応遅延 (秒)。ボールが打たれてから CPU が追い始めるまで。 */
  reaction: number;
  /** ラケットの移動速度 (px/秒)。 */
  speed: number;
  /** 返球時のミス率 (0〜1)。 */
  mistake: number;
  /** 返球の速さ倍率。 */
  returnSpeed: number;
};

export const CPU_PARAMS: Record<TableTennisDifficulty, CpuParams> = {
  easy: { reaction: 0.38, speed: 200, mistake: 0.3, returnSpeed: 0.85 },
  normal: { reaction: 0.24, speed: 300, mistake: 0.15, returnSpeed: 1.0 },
  hard: { reaction: 0.13, speed: 430, mistake: 0.05, returnSpeed: 1.12 },
};

export type BallState = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  spin: Spin;
  /** 最後に打った側。 */
  lastHitBy: Side | null;
  /** 最後の打球から台でバウンドした回数。 */
  bouncesSinceHit: number;
  /** 最後にバウンドした側。 */
  lastBounceSide: Side | null;
  /** サーブ中に自分のコートでバウンド済みか。 */
  serveBounceOwn: boolean;
  /** サーブ中に相手コートでバウンド済みか。 */
  serveBounceOpp: boolean;
};

export type GameState = {
  difficulty: TableTennisDifficulty;
  phase: Phase;
  server: Side;
  scores: Record<Side, number>;
  /** 現在のラリーの打球数。 */
  rally: number;
  maxRally: number;
  totalHits: number;
  ball: BallState;
  playerX: number;
  playerY: number;
  playerVy: number;
  cpuY: number;
  cpuVy: number;
  /** サーブのトス中か。 */
  serveToss: boolean;
  /** サーブを打ち終えたか (トス済み・打球済み)。phase が "serve" の間、
   * サーブ待機分岐が打ったボールを placeBallForServe で消さないための区別。
   * tossServe もこれがある間は拒否する (打ったサーブの再トス防止)。 */
  serveHit: boolean;
  /** CPU の反応待ち残り時間 (秒)。 */
  cpuReactT: number;
  /** CPU がこの打球をミスすると決めたか。 */
  cpuMissDecided: boolean;
  cpuWillMiss: boolean;
  /** CPU の今回の返球の狙い (相手コートの何割の地点に落とすか。0.45〜0.85)。
   * 打球ごとに決め、プレイヤーの位置から遠い側を狙うこともある。 */
  cpuTargetFrac: number;
  /** CPU サーブまでの待ち時間。 */
  cpuServeT: number;
  pointWinner: Side | null;
  pointReason: string | null;
  pointT: number;
  winner: Side | null;
  time: number;
};

export type GameEvent =
  | { type: "bounce"; side: Side }
  | { type: "net" }
  | { type: "hit"; side: Side; rally: number }
  | { type: "serve"; side: Side }
  | { type: "point"; winner: Side; reason: string; scores: Record<Side, number> }
  | { type: "gameover"; winner: Side; scores: Record<Side, number> };

export type PlayerInput = {
  /** ラケットの目標位置 (未指定なら現状維持)。 */
  targetX?: number;
  targetY?: number;
};

export function other(side: Side): Side {
  return side === "player" ? "cpu" : "player";
}

/** その x がどちらのコートか。ネット上は直前の側扱い (呼び出し側で調整)。 */
export function bounceSide(x: number): Side {
  return x < NET_X ? "player" : "cpu";
}

/** 11点先取・2点差。勝者がいれば返す。 */
export function gameWinner(scores: Record<Side, number>): Side | null {
  if (scores.player >= WIN_POINTS && scores.player - scores.cpu >= 2) return "player";
  if (scores.cpu >= WIN_POINTS && scores.cpu - scores.player >= 2) return "cpu";
  return null;
}

/**
 * 現在のスコアから次のサーバーを決める。
 * 2点ごとの交代。10-10 のデュース以降は 1 点ごと交代。
 * 最初のサーバーは player。
 */
export function serverFor(scores: Record<Side, number>): Side {
  const total = scores.player + scores.cpu;
  const deuce = scores.player >= 10 && scores.cpu >= 10;
  const block = deuce ? 1 : 2;
  const switches = Math.floor(total / block);
  return switches % 2 === 0 ? "player" : "cpu";
}

function emptyBall(): BallState {
  return {
    x: PLAYER_X,
    y: 200,
    vx: 0,
    vy: 0,
    spin: 0,
    lastHitBy: null,
    bouncesSinceHit: 0,
    lastBounceSide: null,
    serveBounceOwn: false,
    serveBounceOpp: false,
  };
}

export function createGame(
  difficulty: TableTennisDifficulty = "normal",
  rng: () => number = Math.random,
  firstServer: Side = "player",
): GameState {
  const s: GameState = {
    difficulty,
    phase: "serve",
    server: firstServer,
    scores: { player: 0, cpu: 0 },
    rally: 0,
    maxRally: 0,
    totalHits: 0,
    ball: emptyBall(),
    playerX: PLAYER_X,
    playerY: 220,
    playerVy: 0,
    cpuY: 220,
    cpuVy: 0,
    serveToss: false,
    serveHit: false,
    cpuReactT: 0,
    cpuMissDecided: false,
    cpuWillMiss: false,
    cpuTargetFrac: 0.65,
    cpuServeT: 0.7,
    pointWinner: null,
    pointReason: null,
    pointT: 0,
    winner: null,
    time: 0,
  };
  // rng は CPU の挙動で使うため state に直接持たせず、step の引数で渡す。
  // (createGame の rng 引数は将来のシード対応のための予約。現状は Math.random 相当)
  void rng;
  placeBallForServe(s);
  return s;
}

/** サーブ待ちのボールをサーバーのラケット横に置く。 */
export function placeBallForServe(s: GameState): void {
  const serverX = s.server === "player" ? s.playerX : CPU_X;
  const serverY = s.server === "player" ? s.playerY : s.cpuY;
  s.ball = emptyBall();
  // ラケットのすぐ横 (接触判定内) に置く。トス後にそのまま落ちてきても当たる。
  s.ball.x = s.server === "player" ? serverX + 12 : serverX - 12;
  s.ball.y = serverY - 34;
  s.serveToss = false;
  s.serveHit = false;
  s.cpuMissDecided = false;
  s.cpuWillMiss = false;
  // cpuServeT はここでは触らない (毎フレーム呼ばれると CPU が永遠にトスしない)。
}

/** サーブのトス。ボールに小さな上向きの速度を与える。 */
export function tossServe(s: GameState): boolean {
  if (s.phase !== "serve" || s.serveToss || s.serveHit) return false;
  s.serveToss = true;
  s.ball.vx = 0;
  s.ball.vy = -260;
  s.ball.spin = 0;
  return true;
}

/** サーブの持ち上げ (px/秒)。放物線の解だけだとネットを 2px 程度しか
 * 越えず、スピンや打点のばらつきでネットに当たってサーブミスになるため、
 * 上向きに少し足して余裕を持たせる。 */
const SERVE_LOFT = 120;

/**
 * サーブの打球速度を計算する (自分のコートで 1 回バウンド → 相手コートへ)。
 * 自分のコート中央付近でバウンドする放物線を解く。
 * 戻り値は { vx, vy }。打った直後の速度。
 * spin を渡すとスピン込みの実効重力で解く (解かないとトップスピンの
 * サーブが想定より沈んでネットに当たる)。
 */
export function computeServeVelocity(fromX: number, fromY: number, server: Side, spin: Spin = 0): { vx: number; vy: number } {
  const bounceX = server === "player" ? 260 : 540;
  const t1 = 0.42; // バウンドまでの時間 (秒)
  const vx = (bounceX - fromX) / t1;
  const g = GRAVITY * (1 + clamp(spin, -1, 1) * 0.25);
  // y(t1) = TABLE_Y になる vy を解く: fromY + vy*t1 + 0.5*g*t1^2 = TABLE_Y
  const vy = (TABLE_Y - fromY - 0.5 * g * t1 * t1) / t1 - SERVE_LOFT;
  return { vx, vy };
}

/** ラリー中の返球速度。ラリーが続くほど速くなる (上限あり)。 */
export function returnSpeed(rally: number): number {
  return Math.min(520 + rally * 16, 820);
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/** ラケット接触時の返球。aim は -1 (上) 〜 +1 (下) の狙い。
 * targetFrac は相手コートの何割の地点に落とすか (0.35〜0.9。既定 0.65)。 */
function applyHit(s: GameState, side: Side, contactOffset: number, paddleVy: number, spin: Spin, targetFrac = 0.65): void {
  const dir = side === "player" ? 1 : -1;
  const speed = returnSpeed(s.rally);
  const b = s.ball;
  b.vx = dir * speed;
  // 狙い: 相手コートの奥め (相手コートの 65% 地点) に落とす放物線を解く。
  // 旧式 vy = offset*340 + paddleVy*0.35 ではほぼ水平に飛び、重力で自分の
  // コートに落ちて即失点していた (ラリーが 0〜1 打で終わる原因)。
  // 接触位置 (contactOffset) とラケットの振り (paddleVy) は狙いの上下調整に使う。
  const newSpin = clamp(spin, -1, 1);
  const frac = Math.max(0.35, Math.min(0.9, targetFrac));
  const targetX =
    side === "player"
      ? NET_X + (TABLE_RIGHT - NET_X) * frac
      : NET_X - (NET_X - TABLE_LEFT) * frac;
  const g = GRAVITY * (1 + newSpin * 0.25);
  const t = Math.max(Math.abs(targetX - b.x) / speed, 0.15);
  const vy = (TABLE_Y - b.y - 0.5 * g * t * t) / t + contactOffset * 120 + paddleVy * 0.1;
  b.vy = clamp(vy, -700, 300);
  b.spin = newSpin;
  b.lastHitBy = side;
  b.bouncesSinceHit = 0;
  b.lastBounceSide = null;
  b.serveBounceOwn = false;
  b.serveBounceOpp = false;
  s.rally += 1;
  s.totalHits += 1;
  s.maxRally = Math.max(s.maxRally, s.rally);
  s.cpuMissDecided = false;
  s.cpuWillMiss = false;
  if (s.phase === "serve") s.phase = "rally";
}

function awardPoint(s: GameState, winner: Side, reason: string, events: GameEvent[]): void {
  s.scores[winner] += 1;
  s.rally = 0;
  s.pointWinner = winner;
  s.pointReason = reason;
  s.pointT = POINT_PAUSE;
  const over = gameWinner(s.scores);
  if (over) {
    s.winner = over;
    s.phase = "over";
    events.push({ type: "point", winner, reason, scores: { ...s.scores } });
    events.push({ type: "gameover", winner: over, scores: { ...s.scores } });
    return;
  }
  s.phase = "point";
  s.server = serverFor(s.scores);
  events.push({ type: "point", winner, reason, scores: { ...s.scores } });
}

/** ボールがコート外・床に落ちたときの得点判定。 */
function resolveOut(s: GameState, events: GameEvent[]): void {
  const b = s.ball;
  const side: Side = b.x < NET_X ? "player" : "cpu";
  const hitter = b.lastHitBy;
  // サーブ中は相手コートへのバウンドがまだならサーバーのミス。
  if (s.phase === "serve") {
    const receiver = other(s.server);
    awardPoint(s, receiver, "サーブミス", events);
    return;
  }
  if (!hitter) {
    awardPoint(s, other(side), "ボールがコート外へ", events);
    return;
  }
  // 相手コートで 1 回だけバウンドしてから出た = 受けた側が返せなかった。
  if (b.lastBounceSide === side && b.bouncesSinceHit === 1) {
    awardPoint(s, hitter, "返球できず", events);
    return;
  }
  // バウンドなしで出た / 自分のコート側で出た = 打った側のミス。
  awardPoint(s, other(hitter), hitter === "player" ? "打ちミス (アウト)" : "相手の打ちミス", events);
}

/** 台でのバウンド処理。得点が決まれば true。 */
function onTableBounce(s: GameState, side: Side, events: GameEvent[]): boolean {
  const b = s.ball;
  b.bouncesSinceHit += 1;
  const prevBounceSide = b.lastBounceSide;
  b.lastBounceSide = side;
  events.push({ type: "bounce", side });

  // サーブ: 1 回目は自分のコート、2 回目は相手コートでなければならない。
  if (s.phase === "serve") {
    if (!b.serveBounceOwn) {
      if (side === s.server) {
        b.serveBounceOwn = true;
        return false;
      }
      // 自分のコートを経由せず相手コートに直接 = サーブミス。
      awardPoint(s, other(s.server), "サーブが自分のコートにバウンドしなかった", events);
      return true;
    }
    if (side === s.server) {
      // 自分のコートで 2 回目 = サーブミス。
      awardPoint(s, other(s.server), "サーブが自分のコートで 2 回バウンド", events);
      return true;
    }
    b.serveBounceOpp = true;
    s.phase = "rally";
    return false;
  }

  // 同じ側で 2 回バウンド = その側の失点。
  if (prevBounceSide === side) {
    awardPoint(s, other(side), "2 回バウンド", events);
    return true;
  }
  // 打った直後に自分のコートでバウンド = 打った側のミス (ネット落ち等)。
  if (b.lastHitBy && side === b.lastHitBy) {
    awardPoint(s, other(b.lastHitBy), "自分のコートにバウンド", events);
    return true;
  }
  return false;
}

/** ボールが CPU 側のラケット位置 (CPU_X) に到達したときの y を予測する。
 * 台でのバウンドを 1 回まで考慮する (バウンド後の放物線で予測)。
 * バウンドを無視すると、バウンド後の軌道が読めずラケットが届かない。 */
export function predictBallYAtX(b: BallState, targetX: number): number {
  if (b.vx === 0) return b.y;
  const t = (targetX - b.x) / b.vx;
  if (t <= 0) return b.y;
  const g = GRAVITY * (1 + b.spin * 0.25);
  // ボールが台より上にある場合のみ、台へのバウンドを考慮する。
  if (b.y < TABLE_Y) {
    const a = 0.5 * g;
    const c = b.y - TABLE_Y;
    const disc = b.vy * b.vy - 4 * a * c;
    if (disc >= 0) {
      const sq = Math.sqrt(disc);
      const r1 = (-b.vy - sq) / (2 * a);
      const r2 = (-b.vy + sq) / (2 * a);
      let tBounce = Infinity;
      if (r1 > 0.001 && r1 < tBounce) tBounce = r1;
      if (r2 > 0.001 && r2 < tBounce) tBounce = r2;
      if (tBounce < t) {
        const xBounce = b.x + b.vx * tBounce;
        // 台の範囲内でのバウンドだけを考慮する (範囲外はただ落ちるだけ)。
        if (xBounce >= TABLE_LEFT && xBounce <= TABLE_RIGHT) {
          const vyAtBounce = b.vy + g * tBounce;
          // バウンド後の vy (step 関数と同じ反発＋スピン補正)。
          const spin = b.spin;
          const rest = spin > 0 ? 1 - 0.15 * spin : spin < 0 ? 1 - 0.25 * spin : 1;
          const vyAfter = -vyAtBounce * BOUNCE_RESTITUTION * rest;
          // バウンド後の vx (スピンで前進が変わる)。
          const vxAfter = b.vx * (spin > 0 ? 1 + 0.25 * spin : spin < 0 ? 1 + 0.15 * spin : 1);
          const t2 = (targetX - xBounce) / vxAfter;
          if (t2 > 0) {
            return TABLE_Y + vyAfter * t2 + 0.5 * g * t2 * t2;
          }
          return TABLE_Y;
        }
      }
    }
  }
  return b.y + b.vy * t + 0.5 * g * t * t;
}

function circleHitsPaddle(bx: number, by: number, px: number, py: number): boolean {
  const nearestX = clamp(bx, px - PADDLE_W / 2, px + PADDLE_W / 2);
  const nearestY = clamp(by, py - PADDLE_H / 2, py + PADDLE_H / 2);
  const dx = bx - nearestX;
  const dy = by - nearestY;
  return dx * dx + dy * dy <= (BALL_R + 2) * (BALL_R + 2);
}

/**
 * 1 フレーム進める。dt は秒 (1/30 以上はクランプ)。
 * rng は CPU のミス判定用 (既定は Math.random)。
 * 返り値はそのフレームに起きたイベント。
 */
export function step(s: GameState, dt: number, input: PlayerInput = {}, rng: () => number = Math.random): GameEvent[] {
  const events: GameEvent[] = [];
  const h = Math.min(Math.max(dt, 0), 1 / 30);
  s.time += h;

  // 得点後のインターバル。
  if (s.phase === "point") {
    s.pointT -= h;
    if (s.pointT <= 0) {
      s.phase = "serve";
      placeBallForServe(s);
      s.cpuServeT = 0.7;
    }
    return events;
  }
  if (s.phase === "over") return events;

  const params = CPU_PARAMS[s.difficulty];

  // ---- プレイヤーラケット ----
  const prevPlayerY = s.playerY;
  const targetX = input.targetX !== undefined ? clamp(input.targetX, PLAYER_MIN_X, PLAYER_MAX_X) : s.playerX;
  const targetY = input.targetY !== undefined ? clamp(input.targetY, PADDLE_MIN_Y, PADDLE_MAX_Y) : s.playerY;
  const dx = targetX - s.playerX;
  const dy = targetY - s.playerY;
  const dist = Math.hypot(dx, dy);
  const maxMove = PLAYER_PADDLE_SPEED * h;
  if (dist > 0.001) {
    const m = Math.min(maxMove, dist);
    s.playerX += (dx / dist) * m;
    s.playerY += (dy / dist) * m;
  }
  s.playerVy = h > 0 ? (s.playerY - prevPlayerY) / h : 0;

  // サーブ待ちはボールをラケットに追従させる。
  // serveHit がある間 (サーブを打ってバウンド待ち) はここに入らないこと。
  // 入ると placeBallForServe が打ったばかりのサーブを消してしまう。
  if (s.phase === "serve" && !s.serveToss && !s.serveHit) {
    placeBallForServe(s);
    // CPU サーブは自動でトスする。
    if (s.server === "cpu") {
      s.cpuServeT -= h;
      if (s.cpuServeT <= 0) {
        tossServe(s);
        // このサーブをミスするかどうかをトス時に決める。
        s.cpuMissDecided = true;
        s.cpuWillMiss = rng() < params.mistake;
        events.push({ type: "serve", side: "cpu" });
      }
    }
    // CPU ラケットは中央で待機。
    moveCpuToward(s, 220, params.speed, h);
    return events;
  }

  // ---- CPU の動き ----
  // 反応・ミス判定と追跡は、ラリー中と、プレイヤーのサーブが打たれた後
  // (serveHit) が対象。サーブの返球は、ラリー開始 (相手コートへのバウンド)
  // を待ってからでは遅すぎて、かんたん CPU (反応 0.38 秒・速度 200) が
  // 間に合わないため。CPU 自身のサーブ中は対象外 (トス時に決めたサーブミス
  // 判定と混ざるため)。
  const b = s.ball;
  const ballToCpu = b.vx > 0;
  const serveReturnIncoming = s.phase === "serve" && s.serveHit && s.server === "player" && ballToCpu;
  const tracking = (s.phase === "rally" || serveReturnIncoming) && ballToCpu;
  if (tracking && !s.cpuMissDecided) {
    // 打球が CPU へ向かい始めたら反応タイマーを仕掛ける。
    s.cpuReactT = params.reaction;
    s.cpuMissDecided = true;
    s.cpuWillMiss = rng() < params.mistake;
    // 今回の返球の狙い (落下点) を決める。0.45 (ネット寄り・高く弾む) 〜
    // 0.85 (奥深く・早く届く) の範囲で変え、相手の予測を外す。
    s.cpuTargetFrac = 0.45 + rng() * 0.4;
  }
  // ボールが離れたら判定をリセットする。ただし CPU サーブのトス中は
  // トス時に決めたサーブミス判定 (cpuWillMiss) を消してはならない。
  if (!ballToCpu && !(s.phase === "serve" && s.server === "cpu" && s.serveToss)) {
    s.cpuMissDecided = false;
    s.cpuWillMiss = false;
  }
  if (s.cpuReactT > 0) s.cpuReactT -= h;
  if (tracking && s.cpuReactT <= 0) {
    const target = clamp(predictBallYAtX(b, CPU_X), PADDLE_MIN_Y, PADDLE_MAX_Y);
    moveCpuToward(s, target, params.speed, h);
  } else if (!tracking) {
    moveCpuToward(s, 220, params.speed * 0.6, h);
  }
  // それ以外 (ボールが CPU へ向かっているが反応待ち) は動かない。

  // ---- CPU のサーブ打球 (トスしたボールが落ちてきたら振る) ----
  // ラケット接触では拾えない (トス直後の vx=0 のため) ので、落下時に直接打つ。
  // ミスすると決まっているときは振らず、ボールは床に落ちてサーブミスになる。
  if (s.phase === "serve" && s.serveToss && s.server === "cpu" && !s.cpuWillMiss && b.vy > 0 && b.y >= s.cpuY - 10) {
    const serveSpin = s.difficulty === "hard" ? 0.3 : 0;
    const v = computeServeVelocity(b.x, b.y, "cpu", serveSpin);
    b.vx = v.vx;
    b.vy = v.vy;
    b.spin = serveSpin;
    b.lastHitBy = "cpu";
    b.bouncesSinceHit = 0;
    b.lastBounceSide = null;
    b.serveBounceOwn = false;
    b.serveBounceOpp = false;
    s.rally = 0;
    s.totalHits += 1;
    s.serveToss = false; // 打ったのでトス状態を終える (落下時の再打球を防ぐ)。
    s.serveHit = true; // サーブ待機分岐がこの打球を消さないようにする。
    // phase は "serve" のまま。相手コートへのバウンドで初めて "rally" になる
    // (サーブ合法性チェックを素通りさせないため)。
    events.push({ type: "hit", side: "cpu", rally: 0 });
    events.push({ type: "serve", side: "cpu" });
  }

  // ---- ボール物理 (トンネル防止のため分割ステップ) ----
  const sub = 4;
  const sh = h / sub;
  for (let i = 0; i < sub; i++) {
    // 得点が決まると awardPoint が phase を point/over に変えるので、そこで中断する。
    if (s.phase !== "serve" && s.phase !== "rally") break;
    const prevX = b.x;
    const prevY = b.y;
    // スピンで実効重力が変わる: トップスピンは沈み、バックスピンは浮く。
    const g = GRAVITY * (1 + b.spin * 0.25);
    b.vy += g * sh;
    b.x += b.vx * sh;
    b.y += b.vy * sh;

    // ネット: ネット面を横切り、かつネットの高さの範囲にいれば跳ね返る。
    // ちょうどネット面に着地しても見逃さないよう、等号を含めて判定する。
    const d0 = prevX - NET_X;
    const d1 = b.x - NET_X;
    const crossedNet = (d0 < 0 && d1 >= 0) || (d0 > 0 && d1 <= 0);
    if (crossedNet && b.y > NET_TOP_Y && b.y < TABLE_Y) {
      b.x = NET_X + (prevX < NET_X ? -BALL_R : BALL_R);
      b.vx = -b.vx * 0.35;
      events.push({ type: "net" });
    }

    // 台でのバウンド。
    if (b.vy > 0 && prevY < TABLE_Y && b.y >= TABLE_Y && b.x >= TABLE_LEFT && b.x <= TABLE_RIGHT) {
      b.y = TABLE_Y;
      // スピンでバウンド後の軌道・速度が変わる。
      const spin = b.spin;
      let newVx = b.vx;
      let newVy = -b.vy * BOUNCE_RESTITUTION;
      if (spin > 0) {
        // トップスピン: 前に加速し、バウンドは低くなる。
        newVx = b.vx * (1 + 0.25 * spin);
        newVy = -b.vy * BOUNCE_RESTITUTION * (1 - 0.15 * spin);
      } else if (spin < 0) {
        // バックスピン: 前進が鈍り、バウンドは高くなる。
        newVx = b.vx * (1 + 0.15 * spin);
        newVy = -b.vy * BOUNCE_RESTITUTION * (1 - 0.25 * spin);
      }
      b.vx = newVx;
      b.vy = newVy;
      const decided = onTableBounce(s, bounceSide(b.x), events);
      if (decided) break;
    }

    // ラケット接触 (プレイヤー)。
    // トス中のサーブは vx=0 でも当たる (トス直後のボールは横に動いていないため)。
    // ただしトス直後の上昇中は当たらない (ボールが落ちてきたら打つ)。
    const playerServeContact =
      s.phase === "serve" && s.serveToss && s.server === "player" && b.vy > 0;
    const movingToPlayer = b.vx < 0 || playerServeContact;
    if (movingToPlayer && circleHitsPaddle(b.x, b.y, s.playerX, s.playerY)) {
      // サーブを相手コートでバウンドする前に打つ (ボレー) は反則でサーバーの得点。
      if (s.phase === "serve" && s.server === "cpu" && !b.serveBounceOpp) {
        awardPoint(s, "cpu", "サーブをバウンド前に打った", events);
      } else {
        const offset = clamp((b.y - s.playerY) / (PADDLE_H / 2), -1, 1);
        // ラケットを上へ振ればトップスピン、下へ振ればバックスピン。
        const spin = clamp(s.playerVy / 600, -1, 1);
        if (playerServeContact) {
          const v = computeServeVelocity(b.x, b.y, "player", spin);
          b.vx = v.vx;
          b.vy = v.vy;
          b.spin = spin;
          b.lastHitBy = "player";
          b.bouncesSinceHit = 0;
          b.lastBounceSide = null;
          b.serveBounceOwn = false;
          b.serveBounceOpp = false;
          s.rally = 0;
          s.totalHits += 1;
          s.serveToss = false; // 打ったのでトス状態を終える (再打球を防ぐ)。
          s.serveHit = true; // サーブ待機分岐がこの打球を消さないようにする。
          // phase は "serve" のまま。相手コートへのバウンドで初めて "rally" になる。
          events.push({ type: "hit", side: "player", rally: 0 });
          events.push({ type: "serve", side: "player" });
          // ボールを打球方向へ逃がして多重接触を防ぐ (接触判定の外まで出す)。
          b.x = s.playerX + (PADDLE_W / 2 + BALL_R + 3);
        } else if (s.phase === "rally") {
          applyHit(s, "player", offset, s.playerVy, spin);
          events.push({ type: "hit", side: "player", rally: s.rally });
          // ボールを打球方向へ逃がして多重接触を防ぐ (接触判定の外まで出す)。
          b.x = s.playerX + (b.vx >= 0 ? PADDLE_W / 2 + BALL_R + 3 : -(PADDLE_W / 2 + BALL_R + 3));
        }
        // どちらでもない接触 (例: サーブ中に自分の打球に触れた) は打球にせず、
        // ボールも動かさない (逃がし処理は打球が成立したときだけ行う)。
      }
    }

    // ラケット接触 (CPU)。サーブはトス後の自動打球で処理するため、ここはラリーのみ。
    // ただしサーブを相手コートでバウンドする前に打つ (ボレー) は反則でサーバーの得点。
    const movingToCpu = b.vx > 0;
    if (movingToCpu && !s.cpuWillMiss && circleHitsPaddle(b.x, b.y, CPU_X, s.cpuY)) {
      if (s.phase === "serve" && s.server === "player" && !b.serveBounceOpp) {
        awardPoint(s, "player", "相手がサーブをバウンド前に打った", events);
      } else if (s.phase === "rally") {
        const offset = clamp((b.y - s.cpuY) / (PADDLE_H / 2), -1, 1);
        // CPU の返球は難易度で速さが変わる (applyHit の速度に倍率をかける)。
        const before = s.rally;
        applyHit(s, "cpu", offset, s.cpuVy, (rng() - 0.5) * 0.6, s.cpuTargetFrac);
        // returnSpeed の難易度倍率を vx に反映する。
        b.vx *= params.returnSpeed;
        void before;
        events.push({ type: "hit", side: "cpu", rally: s.rally });
        // ボールを打球方向 (CPU の左側) へ逃がして多重接触を防ぐ。
        b.x = CPU_X - (PADDLE_W / 2 + BALL_R + 3);
      }
      // ラリー外の接触 (サーブ中のボレー以外) は打球にせず、ボールも動かさない。
    }

    // コート外・床に落ちた。
    if (b.y > VIEW_H + 40 || b.x < -30 || b.x > VIEW_W + 30) {
      resolveOut(s, events);
      break;
    }
    // トスしたサーブを打ち損ねてボールが床まで落ちた場合も resolveOut で処理する
    // (y が VIEW_H+40 を超えた時点で上の判定に入る)。
  }

  return events;
}

function moveCpuToward(s: GameState, targetY: number, speed: number, dt: number): void {
  const prev = s.cpuY;
  const dy = targetY - s.cpuY;
  const maxMove = speed * dt;
  s.cpuY += clamp(dy, -maxMove, maxMove);
  s.cpuY = clamp(s.cpuY, PADDLE_MIN_Y, PADDLE_MAX_Y);
  s.cpuVy = dt > 0 ? (s.cpuY - prev) / dt : 0;
}

/** 表示用の日本語ラベル。 */
export function difficultyLabel(d: TableTennisDifficulty): string {
  return DIFFICULTY_LABELS[d];
}
