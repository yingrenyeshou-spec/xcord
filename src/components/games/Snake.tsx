"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { reportGameResult } from "@/lib/gameStats";
import { clearResume, loadResume } from "@/lib/gameResume";
import { useGameResume } from "@/lib/useGameResume";
import { Confetti, CountUp, NewBestBadge } from "./CraftBits";

// 蛇ゲーム (ソロ)。クラシックな壁あり・自己衝突ありのルール。
// 通常エサ +10、ボーナスエサ (約5秒限定) +50。ベストは localStorage に保存。

type Vec = { x: number; y: number };
type Speed = "slow" | "normal" | "fast";
type Phase = "idle" | "countdown" | "playing" | "paused" | "over";

const COLS = 20;
const ROWS = 20;
const SIZE = 480;
const CELL = SIZE / COLS;
const BEST_KEY = "xcord.snake.best";
const WRAP_KEY = "xcord.snake.wrap";
const BONUS_MS = 5000;
const BONUS_CHANCE = 0.3;
const COUNTDOWN_MS = 650; // 3・2・1 の 1 拍の長さ
// 勝利ライン: スコア 200 (通常エサ +10 なら 20 個分)。200 到達の瞬間には
// 報告しない。ゲームオーバー／盤面クリア時に 1 回だけ報告し、200 以上なら
// "win" にする (デイリーチャレンジの達成条件は result === "win")。
// 途中で報告すると、その後の死亡で最終スコアの "draw" 行がもう 1 行でき、
// 盤面クリア時は途中の約 200 のまま最終スコアが送られない (#19)。
const WIN_SCORE = 200;

const SPEEDS: Record<Speed, { label: string; ms: number; desc: string }> = {
  slow: { label: "ゆっくり", ms: 180, desc: "のんびり練習に" },
  normal: { label: "ふつう", ms: 130, desc: "ほどよい速さ" },
  fast: { label: "はやい", ms: 90, desc: "反射神経勝負" },
};

const DIRS: Record<string, Vec> = {
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
};

const KEY_TO_DIR: Record<string, keyof typeof DIRS> = {
  ArrowUp: "up",
  KeyW: "up",
  ArrowDown: "down",
  KeyS: "down",
  ArrowLeft: "left",
  KeyA: "left",
  ArrowRight: "right",
  KeyD: "right",
};

function initialSnake(): Vec[] {
  const cy = Math.floor(ROWS / 2);
  return [
    { x: 10, y: cy },
    { x: 9, y: cy },
    { x: 8, y: cy },
  ];
}

/** 空いているマスをランダムに 1 つ返す。空きが無い (盤面が埋まった) 場合は null。 */
function randomEmptyCell(snake: Vec[], food: Vec | null, bonus: Vec | null): Vec | null {
  const taken = new Set(snake.map((s) => `${s.x},${s.y}`));
  if (food) taken.add(`${food.x},${food.y}`);
  if (bonus) taken.add(`${bonus.x},${bonus.y}`);
  const free: Vec[] = [];
  for (let y = 0; y < ROWS; y++) {
    for (let x = 0; x < COLS; x++) {
      if (!taken.has(`${x},${y}`)) free.push({ x, y });
    }
  }
  if (free.length === 0) return null;
  return free[Math.floor(Math.random() * free.length)];
}

function lerpColor(a: [number, number, number], b: [number, number, number], t: number): string {
  const c = a.map((v, i) => Math.round(v + (b[i] - v) * t));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

/** 途中再開用の保存内容。ボーナスエサは残さない (期限切れのため)。 */
type SnakeSave = {
  snake: Vec[];
  dir: Vec;
  food: Vec;
  score: number;
  speed: Speed;
  wrap: boolean;
};

function isVec(v: unknown): v is Vec {
  return (
    typeof v === "object" &&
    v !== null &&
    Number.isInteger((v as Vec).x) &&
    Number.isInteger((v as Vec).y)
  );
}

/** 保存されたヘビの状態を検証する。壊れていたら null (新規開始になる)。 */
function loadSavedSnake(): SnakeSave | null {
  const session = loadResume<SnakeSave>("snake");
  if (!session) return null;
  const s = session.state;
  if (typeof s !== "object" || s === null) return null;
  const snake = (s as SnakeSave).snake;
  if (!Array.isArray(snake) || snake.length < 3 || snake.length > COLS * ROWS) return null;
  const seen = new Set<string>();
  for (const c of snake) {
    if (!isVec(c) || c.x < 0 || c.x >= COLS || c.y < 0 || c.y >= ROWS) return null;
    const k = `${c.x},${c.y}`;
    if (seen.has(k)) return null;
    seen.add(k);
  }
  const dir = (s as SnakeSave).dir;
  if (!isVec(dir) || Math.abs(dir.x) + Math.abs(dir.y) !== 1) return null;
  const food = (s as SnakeSave).food;
  if (!isVec(food) || food.x < 0 || food.x >= COLS || food.y < 0 || food.y >= ROWS) return null;
  if (seen.has(`${food.x},${food.y}`)) return null;
  const score = (s as SnakeSave).score;
  if (!Number.isFinite(score) || score < 0) return null;
  const speed = (s as SnakeSave).speed;
  if (speed !== "slow" && speed !== "normal" && speed !== "fast") return null;
  return {
    snake: snake.map((c) => ({ ...c })),
    dir: { ...dir },
    food: { ...food },
    score,
    speed,
    wrap: (s as SnakeSave).wrap === true,
  };
}

export default function Snake({ resumeFromSave = false }: { resumeFromSave?: boolean } = {}) {
  // 途中再開: 初回マウント時に一度だけ保存を読む (resumeFromSave のときだけ)。
  // 復元したゲームは「一時停止」状態で始める (いきなり動き出さないように)。
  const [saved] = useState<SnakeSave | null>(() => (resumeFromSave ? loadSavedSnake() : null));
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [phase, setPhase] = useState<Phase>(saved ? "paused" : "idle");
  const [count, setCount] = useState(3); // カウントダウンの残り
  const [score, setScore] = useState(saved?.score ?? 0);
  const [best, setBest] = useState(0);
  const [speed, setSpeed] = useState<Speed>(saved?.speed ?? "normal");
  const [newBest, setNewBest] = useState(false);
  const [dailyWin, setDailyWin] = useState(false); // 勝利ライン到達で終了した (デイリー達成)
  const [cleared, setCleared] = useState(false); // 盤面を埋め尽くしてクリア
  const [bonusLeft, setBonusLeft] = useState(0); // ボーナスエサの残り秒 (表示用)
  const [finalLength, setFinalLength] = useState(3); // ゲームオーバー時の長さ
  const [wrap, setWrap] = useState<boolean>(() => {
    if (saved) return saved.wrap;
    try {
      return localStorage.getItem(WRAP_KEY) === "1";
    } catch {
      return false;
    }
  });

  const phaseRef = useRef<Phase>(saved ? "paused" : "idle");
  const snakeRef = useRef<Vec[]>(saved?.snake ?? initialSnake());
  const dirRef = useRef<Vec>(saved?.dir ?? DIRS.right);
  const queueRef = useRef<Vec[]>([]);
  const foodRef = useRef<Vec>(saved?.food ?? { x: 14, y: Math.floor(ROWS / 2) });
  const bonusRef = useRef<{ pos: Vec; expiresAt: number } | null>(null);
  const scoreRef = useRef(saved?.score ?? 0);
  const bestRef = useRef(0);
  // このゲームの結果はまだ 1 回も報告していない (途中セーブからの再開でも
  // 終了報告はまだなので false から始める。#19)。
  const reportedRef = useRef(false);
  // 壁抜けモードか低速をこのゲーム中に一度でも使ったか (#50)。
  // 使ったゲームのスコアはランキング対象外にする (下の reportSnakeEnd 参照)。
  // 再開したゲームはセーブ時点のモードを引き継ぐ。
  const easyModeUsedRef = useRef(saved ? saved.wrap || saved.speed === "slow" : false);
  const bonusPausedAtRef = useRef<number | null>(null); // ポーズ開始時刻 (ボーナス期限の凍結用)
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);

  phaseRef.current = phase;

  const wrapRef = useRef(wrap);
  wrapRef.current = wrap;

  const speedRef = useRef(speed);
  speedRef.current = speed;

  // 途中再開の自動保存: プレイ中・一時停止中のときだけヘビ・向き・エサ・スコアを残す。
  // まだ始めていない・ゲームオーバー後は保存しない (null で保存を消す)。
  const snapRef = useRef({ speed, wrap });
  snapRef.current = { speed, wrap };
  useGameResume<SnakeSave>("snake", () => {
    const p = phaseRef.current;
    if (p !== "playing" && p !== "paused") return null;
    const snake = snakeRef.current;
    if (scoreRef.current === 0 && snake.length <= 3) return null;
    return {
      snake,
      dir: dirRef.current,
      food: foodRef.current,
      score: scoreRef.current,
      speed: snapRef.current.speed,
      wrap: snapRef.current.wrap,
    };
  });

  useEffect(() => {
    try {
      const v = Number(localStorage.getItem(BEST_KEY));
      if (Number.isFinite(v) && v > 0) {
        bestRef.current = v;
        setBest(v);
      }
    } catch {
      // localStorage が使えなくても遊べる
    }
  }, []);

  // 壁モードを保存
  useEffect(() => {
    try {
      localStorage.setItem(WRAP_KEY, wrap ? "1" : "0");
    } catch {
      /* noop */
    }
  }, [wrap]);

  // カウントダウン (3・2・1 のあとスタート)
  useEffect(() => {
    if (phase !== "countdown") return;
    const id = setTimeout(() => {
      if (count <= 1) setPhase("playing");
      else setCount(count - 1);
    }, COUNTDOWN_MS);
    return () => clearTimeout(id);
  }, [phase, count]);

  const reset = useCallback(() => {
    // 最初からやり直したら途中保存は破棄する (古いヘビに戻らないように)。
    clearResume("snake");
    snakeRef.current = initialSnake();
    dirRef.current = DIRS.right;
    queueRef.current = [];
    foodRef.current = randomEmptyCell(snakeRef.current, null, null) ?? { x: 14, y: Math.floor(ROWS / 2) };
    bonusRef.current = null;
    bonusPausedAtRef.current = null;
    scoreRef.current = 0;
    reportedRef.current = false;
    // 新しいゲームの開始時点のモードで対象外かどうかを初期化する
    // (途中で壁抜け／低速に切り替えたら changeSpeed / toggleWrap が立てる)。
    easyModeUsedRef.current = wrapRef.current || speedRef.current === "slow";
    setScore(0);
    setNewBest(false);
    setDailyWin(false);
    setCleared(false);
    setBonusLeft(0);
    setCount(3);
    setPhase("countdown");
  }, []);

  /** ベストスコアの更新 (gameOver / winGame 共通)。 */
  const saveBest = useCallback((s: number) => {
    if (s > bestRef.current) {
      bestRef.current = s;
      setBest(s);
      setNewBest(true);
      try {
        localStorage.setItem(BEST_KEY, String(s));
      } catch {
        // 保存できなくても続行
      }
    }
  }, []);

  /** ゲーム終了時の報告 (1 ゲーム 1 回だけ。#19)。
   * スコアの記録は標準モード (壁あり・ふつう/はやい) のゲームだけに付ける
   * (#50)。壁抜けモードは壁死がなく、低速 (180ms/マス) は反応が楽で、
   * どちらも高スコアが出やすいのに同じ snake:score ランキングに混ざって
   * いた。キーで分けてもサーバーへの POST には記録キーそのものが載らず
   * (gameStats.ts の syncResultToServer は game と score だけ送る)、
   * サーバー側のランキングは分離できないため、かわりに壁抜け／低速の
   * ゲームは勝敗だけ送ってスコアをランキング対象外にした。ローカルの
   * ベスト (localStorage) はモードに関係なく残る。 */
  const reportSnakeEnd = useCallback((result: "win" | "lose", s: number) => {
    if (easyModeUsedRef.current) {
      reportGameResult("snake", result);
      return;
    }
    reportGameResult("snake", result, {
      record: { key: "snake:score", value: s, lowerIsBetter: false },
    });
  }, []);

  const gameOver = useCallback(() => {
    const s = scoreRef.current;
    setFinalLength(snakeRef.current.length);
    setPhase("over");
    saveBest(s);
    if (s > 0 && !reportedRef.current) {
      reportedRef.current = true;
      // 勝利ライン到達で終わった場合は "win" で報告 (デイリー達成)。
      if (s >= WIN_SCORE) setDailyWin(true);
      reportSnakeEnd(s >= WIN_SCORE ? "win" : "lose", s);
    }
  }, [saveBest, reportSnakeEnd]);

  /** 盤面を埋め尽くしたときの勝利 (クリア)。 */
  const winGame = useCallback(() => {
    const s = scoreRef.current;
    setFinalLength(snakeRef.current.length);
    setCleared(true);
    setDailyWin(true);
    setPhase("over");
    saveBest(s);
    if (!reportedRef.current) {
      reportedRef.current = true;
      reportSnakeEnd("win", s);
    }
  }, [saveBest, reportSnakeEnd]);

  /** プレイ中・一時停止中の「最初から」(#22)。開始済み・未完了のゲームを
   * 途中でやめるので、ソリティアの放棄と同じく "lose" として 1 回だけ
   * 報告する。放棄したスコアはランキングに入れない (record なし)。
   * まだ何もしていないゲーム (スコア 0・長さ 3) は未報告のままリセットする。 */
  const restartMidGame = useCallback(() => {
    const p = phaseRef.current;
    if (p !== "playing" && p !== "paused") return;
    if (!reportedRef.current && (scoreRef.current > 0 || snakeRef.current.length > 3)) {
      reportedRef.current = true;
      reportGameResult("snake", "lose");
    }
    reset();
  }, [reset]);

  const tick = useCallback(() => {
    if (phaseRef.current !== "playing") return;
    // キューから次の向きを1つ取り出す (180度反転は steer 側で弾いている)
    const next = queueRef.current.shift();
    if (next) dirRef.current = next;
    const dir = dirRef.current;
    const head = snakeRef.current[0];
    let nx = head.x + dir.x;
    let ny = head.y + dir.y;
    if (wrapRef.current) {
      // 壁すり抜けモード: 反対側の端から出てくる
      nx = (nx + COLS) % COLS;
      ny = (ny + ROWS) % ROWS;
    } else if (nx < 0 || nx >= COLS || ny < 0 || ny >= ROWS) {
      // 壁に当たったら終了
      gameOver();
      return;
    }
    const eatingFood = foodRef.current.x === nx && foodRef.current.y === ny;
    const bonus = bonusRef.current;
    const eatingBonus = bonus !== null && bonus.pos.x === nx && bonus.pos.y === ny;
    // 自分の体に当たったら終了 (尻尾は動くので、エサを食べないときは尻尾を除く)
    const body = eatingFood || eatingBonus ? snakeRef.current : snakeRef.current.slice(0, -1);
    if (body.some((s) => s.x === nx && s.y === ny)) {
      gameOver();
      return;
    }
    const nextSnake = [{ x: nx, y: ny }, ...snakeRef.current];
    if (!eatingFood && !eatingBonus) nextSnake.pop();
    snakeRef.current = nextSnake;
    if (eatingFood) {
      scoreRef.current += 10;
      setScore(scoreRef.current);
      // 空きが無ければ盤面が埋まった = クリア (勝利)
      const nextFood = randomEmptyCell(snakeRef.current, null, bonusRef.current?.pos ?? null);
      if (nextFood === null) {
        winGame();
        return;
      }
      foodRef.current = nextFood;
      // たまにボーナスエサを出す
      if (!bonusRef.current && Math.random() < BONUS_CHANCE) {
        const bonusPos = randomEmptyCell(snakeRef.current, foodRef.current, null);
        if (bonusPos) {
          bonusRef.current = {
            pos: bonusPos,
            expiresAt: Date.now() + BONUS_MS,
          };
        }
      }
    }
    if (eatingBonus) {
      scoreRef.current += 50;
      setScore(scoreRef.current);
      bonusRef.current = null;
      setBonusLeft(0);
    }
    // 勝利ライン (200) に到達してもここでは報告しない。ゲームオーバー／
    // 盤面クリア時に 1 回だけ報告する (#19)。
  }, [gameOver, winGame]);

  // ゲームループ (速度はプレイ中でも変えられる)
  useEffect(() => {
    if (phase !== "playing") return;
    const id = setInterval(tick, SPEEDS[speed].ms);
    return () => clearInterval(id);
  }, [phase, speed, tick]);

  // ボーナスエサの期限切れ + 残り秒表示
  useEffect(() => {
    if (phase !== "playing") return;
    const id = setInterval(() => {
      const b = bonusRef.current;
      if (!b) return;
      const left = b.expiresAt - Date.now();
      if (left <= 0) {
        bonusRef.current = null;
        setBonusLeft(0);
      } else {
        setBonusLeft(Math.ceil(left / 1000));
      }
    }, 200);
    return () => clearInterval(id);
  }, [phase]);

  // 方向キー入力。待機中なら方向指定でそのままスタートする。
  // カウントダウン中はキューに積むだけ (スタートを遅らせない)。
  const steer = useCallback((d: keyof typeof DIRS) => {
    // 待機中なら方向指定でそのままスタートする。reset() は setPhase するだけで
    // phaseRef はレンダー時まで "idle" のままなので、直後の判定では reset 前の
    // phase を使ってはいけない (入力が捨てられる原因)。wasIdle を覚えておく。
    const wasIdle = phaseRef.current === "idle";
    if (wasIdle) reset();
    if (!wasIdle && phaseRef.current !== "playing" && phaseRef.current !== "countdown") return;
    const next = DIRS[d];
    const last = queueRef.current.length > 0 ? queueRef.current[queueRef.current.length - 1] : dirRef.current;
    // 同じ向き・180度反転は無視
    if ((next.x === last.x && next.y === last.y) || (next.x === -last.x && next.y === -last.y)) return;
    if (queueRef.current.length < 3) queueRef.current.push(next);
  }, [reset]);

  const togglePause = useCallback(() => {
    if (phaseRef.current === "playing") {
      // ボーナスエサの期限を凍結する (ポーズ中に 5 秒制限が進まないように)。
      if (bonusRef.current) bonusPausedAtRef.current = Date.now();
      setPhase("paused");
    } else if (phaseRef.current === "paused") {
      // 再開時にポーズしていた時間だけ期限を延長する。
      if (bonusRef.current && bonusPausedAtRef.current !== null) {
        bonusRef.current.expiresAt += Date.now() - bonusPausedAtRef.current;
      }
      bonusPausedAtRef.current = null;
      setPhase("playing");
    }
  }, []);

  // #16 (2026-12-11 日次スイープ): タブを隠す・ウィンドウからフォーカスが外れたら
  // プレイ中なら自動ポーズする (見ていない間に死なないように。リズムは対応済み)。
  useEffect(() => {
    const autoPause = () => {
      if (phaseRef.current === "playing") togglePause();
    };
    const onVisibility = () => {
      if (document.hidden) autoPause();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("blur", autoPause);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("blur", autoPause);
    };
  }, [togglePause]);

  // キーボード操作
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT")) return;
      if (e.code === "Space" || e.code.startsWith("Arrow")) e.preventDefault();
      if (e.code === "Enter") {
        if (phaseRef.current === "idle" || phaseRef.current === "over") reset();
        return;
      }
      if (e.code === "KeyP" || e.code === "Space") {
        if (phaseRef.current === "playing" || phaseRef.current === "paused") togglePause();
        return;
      }
      const d = KEY_TO_DIR[e.code];
      if (d) steer(d);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [reset, steer, togglePause]);

  // 描画ループ (エサの脈動・ボーナスのカウントダウンリングをなめらかにする)
  useEffect(() => {
    let raf = 0;
    const draw = () => {
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext("2d");
      if (canvas && ctx) {
        const t = Date.now() / 1000;
        ctx.clearRect(0, 0, SIZE, SIZE);
        // 背景
        ctx.fillStyle = "#0f172a";
        ctx.fillRect(0, 0, SIZE, SIZE);
        // グリッド
        ctx.strokeStyle = "rgba(255,255,255,0.045)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let i = 1; i < COLS; i++) {
          ctx.moveTo(i * CELL, 0);
          ctx.lineTo(i * CELL, SIZE);
        }
        for (let j = 1; j < ROWS; j++) {
          ctx.moveTo(0, j * CELL);
          ctx.lineTo(SIZE, j * CELL);
        }
        ctx.stroke();

        // 通常エサ (脈動する赤い実)
        const f = foodRef.current;
        const pulse = 1 + Math.sin(t * 4) * 0.12;
        const fx = f.x * CELL + CELL / 2;
        const fy = f.y * CELL + CELL / 2;
        ctx.save();
        ctx.shadowColor = "rgba(244,63,94,0.8)";
        ctx.shadowBlur = 14;
        ctx.fillStyle = "#f43f5e";
        ctx.beginPath();
        ctx.arc(fx, fy, (CELL / 2 - 4) * pulse, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
        ctx.fillStyle = "rgba(255,255,255,0.85)";
        ctx.beginPath();
        ctx.arc(fx - 3, fy - 3, 2.5, 0, Math.PI * 2);
        ctx.fill();

        // ボーナスエサ (金の星 + 残り時間リング)
        const b = bonusRef.current;
        if (b) {
          // ポーズ中は期限を凍結して表示する (expiresAt は再開時に延長される)。
          const pausedAt = bonusPausedAtRef.current;
          const effExpiresAt =
            phaseRef.current === "paused" && pausedAt !== null ? b.expiresAt + (Date.now() - pausedAt) : b.expiresAt;
          const left = Math.max(0, (effExpiresAt - Date.now()) / BONUS_MS);
          const bx = b.pos.x * CELL + CELL / 2;
          const by = b.pos.y * CELL + CELL / 2;
          ctx.save();
          ctx.shadowColor = "rgba(250,204,21,0.9)";
          ctx.shadowBlur = 16;
          ctx.fillStyle = "#facc15";
          ctx.beginPath();
          ctx.arc(bx, by, CELL / 2 - 3, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
          ctx.fillStyle = "#78350f";
          ctx.font = `bold ${CELL - 8}px sans-serif`;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText("★", bx, by + 1);
          // カウントダウンリング
          ctx.strokeStyle = "rgba(250,204,21,0.9)";
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.arc(bx, by, CELL / 2 + 2, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * left);
          ctx.stroke();
        }

        // ヘビ (頭から尻尾へグラデーション、角丸)
        const snake = snakeRef.current;
        const dir = dirRef.current;
        for (let i = snake.length - 1; i >= 0; i--) {
          const s = snake[i];
          const frac = snake.length <= 1 ? 0 : i / (snake.length - 1);
          ctx.fillStyle = lerpColor([74, 222, 128], [21, 101, 52], frac);
          const px = s.x * CELL + 2;
          const py = s.y * CELL + 2;
          const sz = CELL - 4;
          ctx.beginPath();
          if (typeof ctx.roundRect === "function") ctx.roundRect(px, py, sz, sz, i === 0 ? 9 : 7);
          else ctx.rect(px, py, sz, sz);
          ctx.fill();
        }
        // 頭の目 (向きに合わせる)
        const head = snake[0];
        const hx = head.x * CELL + CELL / 2;
        const hy = head.y * CELL + CELL / 2;
        const ex = dir.x;
        const ey = dir.y;
        // 進行方向に垂直な軸
        const px = -ey;
        const py = ex;
        for (const side of [-1, 1]) {
          const cx = hx + ex * 4 + px * 6 * side;
          const cy = hy + ey * 4 + py * 6 * side;
          ctx.fillStyle = "#ffffff";
          ctx.beginPath();
          ctx.arc(cx, cy, 4.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = "#111827";
          ctx.beginPath();
          ctx.arc(cx + ex * 2, cy + ey * 2, 2.2, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, []);

  const changeSpeed = (s: Speed) => {
    // 低速に切り替えたゲームはランキング対象外にする (#50)。
    // 開始時に低速だった場合は reset() で既に立ててある。
    if (s === "slow") easyModeUsedRef.current = true;
    setSpeed(s);
  };

  const toggleWrap = () => {
    // 壁抜けに切り替えたゲームはランキング対象外にする (#50)。
    if (!wrap) easyModeUsedRef.current = true;
    setWrap(!wrap);
  };
  const isNewBestLive = score > 0 && score > best;

  return (
    <div className="mx-auto w-full max-w-[560px] rounded-2xl bg-slate-900/80 p-4 text-white shadow-xl sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-black">🐍 蛇ゲーム</h2>
          <p className="mt-0.5 text-xs text-white/75">
            矢印キー / WASD で操作・P で一時停止・
            {wrap ? "壁はすり抜ける・" : "壁に当たると終了・"}自分の体に当たると終了
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {dailyWin && (
            <span className="rounded-full bg-emerald-400 px-2.5 py-1 text-xs font-black text-emerald-950">
              🎉 デイリー達成！
            </span>
          )}
          {isNewBestLive && (
            <span className="rounded-full bg-amber-400 px-2.5 py-1 text-xs font-black text-amber-950">
              NEW BEST!
            </span>
          )}
          <button
            type="button"
            onClick={togglePause}
            disabled={phase !== "playing" && phase !== "paused"}
            aria-label={phase === "paused" ? "つづける" : "一時停止"}
            className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-white/80 hover:bg-white/20 disabled:opacity-40"
          >
            {phase === "paused" ? "▶ つづける" : "⏸ 一時停止"}
          </button>
          {(phase === "playing" || phase === "paused") && (
            <button
              type="button"
              onClick={restartMidGame}
              aria-label="最初からやり直す"
              title="進行中のゲームをやめて最初から (放棄として1敗になります)"
              className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-white/80 hover:bg-white/20"
            >
              ↺ 最初から
            </button>
          )}
        </div>
      </div>

      {/* スコア */}
      <div className="mt-3 grid grid-cols-4 gap-2 text-center">
        <div className="rounded-xl bg-white/5 px-2 py-2">
          <div className="text-xs text-white/70">スコア</div>
          <div className="text-2xl font-black tabular-nums">{score}</div>
        </div>
        <div className="rounded-xl bg-white/5 px-2 py-2">
          <div className="text-xs text-white/70">ベスト</div>
          <div className="text-2xl font-black tabular-nums">{best}</div>
        </div>
        <div className="rounded-xl bg-white/5 px-2 py-2">
          <div className="text-xs text-white/70">ボーナス</div>
          <div className="text-2xl font-black tabular-nums text-amber-300">
            {bonusRef.current ? `${bonusLeft}秒` : "—"}
          </div>
        </div>
        <div className="rounded-xl bg-white/5 px-2 py-2">
          <div className="text-xs text-white/70">速さ</div>
          <div className="text-2xl font-black tabular-nums text-emerald-300">
            {SPEEDS[speed].ms}
            <span className="text-xs font-bold text-white/70">ms</span>
          </div>
        </div>
      </div>

      {/* 速度 */}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <span className="text-xs text-white/75">速さ</span>
        {(Object.keys(SPEEDS) as Speed[]).map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => changeSpeed(s)}
            title={SPEEDS[s].desc}
            className={`rounded-full px-3 py-1 text-xs font-bold transition ${
              speed === s ? "bg-emerald-500 text-white" : "bg-white/10 text-white/70 hover:bg-white/20"
            }`}
          >
            {SPEEDS[s].label}
          </button>
        ))}
        <span className="text-xs text-white/75">
          {SPEEDS[speed].desc}・{SPEEDS[speed].ms}ms/マス
        </span>
        <span className="ml-auto text-xs text-white/75">壁</span>
        <button
          type="button"
          onClick={toggleWrap}
          aria-pressed={wrap}
          title={wrap ? "壁に当たると反対側から出てくる" : "壁に当たると終了する"}
          className={`rounded-full px-3 py-1 text-xs font-bold transition ${
            wrap ? "bg-emerald-500 text-white" : "bg-white/10 text-white/70 hover:bg-white/20"
          }`}
        >
          {wrap ? "すり抜ける" : "当たると終了"}
        </button>
      </div>

      {/* キャンバス */}
      <div
        className="relative mx-auto mt-3 w-full max-w-[480px]"
        onTouchStart={(e) => {
          const t = e.touches[0];
          touchStartRef.current = { x: t.clientX, y: t.clientY };
        }}
        onTouchEnd={(e) => {
          const start = touchStartRef.current;
          touchStartRef.current = null;
          if (!start) return;
          const t = e.changedTouches[0];
          const dx = t.clientX - start.x;
          const dy = t.clientY - start.y;
          if (Math.max(Math.abs(dx), Math.abs(dy)) < 24) return;
          if (Math.abs(dx) > Math.abs(dy)) steer(dx > 0 ? "right" : "left");
          else steer(dy > 0 ? "down" : "up");
        }}
      >
        <canvas
          ref={canvasRef}
          width={SIZE}
          height={SIZE}
          className="block h-auto w-full touch-none rounded-xl border border-white/10"
          aria-label="蛇ゲームの画面"
        />
        {phase === "countdown" && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 rounded-xl bg-black/60">
            <div key={count} className="text-7xl font-black text-emerald-300 tabular-nums">
              {count}
            </div>
            <p className="text-sm font-bold text-white/80">まもなくスタート</p>
          </div>
        )}
        {phase === "idle" && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 rounded-xl bg-black/60">
            <div className="text-4xl">🐍</div>
            <p className="text-sm font-bold">エサを食べてどんどん長くなろう！</p>
            <p className="text-xs text-white/75">金の星は +50・5秒限定</p>
            <p className="text-xs font-bold text-emerald-300">スコア200で勝利！デイリー達成になるよ</p>
            <button
              type="button"
              onClick={reset}
              className="rounded-full bg-emerald-500 px-6 py-2 text-sm font-black text-white hover:bg-emerald-400"
            >
              スタート
            </button>
          </div>
        )}
        {phase === "paused" && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 rounded-xl bg-black/60">
            <p className="text-lg font-black">一時停止中</p>
            <button
              type="button"
              onClick={togglePause}
              className="rounded-full bg-emerald-500 px-6 py-2 text-sm font-black text-white hover:bg-emerald-400"
            >
              つづける
            </button>
          </div>
        )}
        {phase === "over" && (
          <div className="absolute inset-0 flex flex-col items-center gap-2 overflow-y-auto overscroll-contain rounded-xl bg-black/70 p-3 [justify-content:safe_center]">
            {cleared && <Confetti />}
            <p className="text-lg font-black">{cleared ? "🎉 クリア！" : "ゲームオーバー"}</p>
            {cleared && <p className="text-sm font-bold text-emerald-300">盤面を埋め尽くしたよ！</p>}
            {dailyWin && (
              <p className="rounded-full bg-emerald-400 px-3 py-1 text-xs font-black text-emerald-950">🎉 デイリー達成！</p>
            )}
            <p className="text-sm text-white/80">
              スコア <span className="text-xl font-black text-white"><CountUp value={score} /></span>
              {newBest && <span className="ml-2"><NewBestBadge>NEW BEST!</NewBestBadge></span>}
            </p>
            <p className="text-xs text-white/75">ベスト: {best}</p>
            <p className="text-xs text-white/75">
              長さ: <span className="font-bold text-white">{finalLength}マス</span>
              （エサ {Math.max(0, finalLength - 3)}個分）
            </p>
            <button
              type="button"
              onClick={reset}
              className="mt-2 rounded-full bg-emerald-500 px-6 py-2 text-sm font-black text-white hover:bg-emerald-400"
            >
              もう一度 (Enter)
            </button>
          </div>
        )}
      </div>

      {/* 操作ボタン */}
      <div className="mt-3 flex items-center justify-center gap-2">
        {phase === "playing" ? (
          <>
            <button
              type="button"
              onClick={togglePause}
              className="rounded-full bg-white/10 px-5 py-2 text-sm font-bold hover:bg-white/20"
            >
              ⏸ 一時停止 (P)
            </button>
            <button
              type="button"
              onClick={restartMidGame}
              aria-label="最初からやり直す"
              title="進行中のゲームをやめて最初から (放棄として1敗になります)"
              className="rounded-full bg-white/10 px-5 py-2 text-sm font-bold hover:bg-white/20"
            >
              ↺ 最初から
            </button>
          </>
        ) : phase === "paused" ? (
          <>
            <button
              type="button"
              onClick={togglePause}
              className="rounded-full bg-emerald-500 px-5 py-2 text-sm font-black text-white hover:bg-emerald-400"
            >
              ▶ つづける (P)
            </button>
            <button
              type="button"
              onClick={restartMidGame}
              aria-label="最初からやり直す"
              title="進行中のゲームをやめて最初から (放棄として1敗になります)"
              className="rounded-full bg-white/10 px-5 py-2 text-sm font-bold hover:bg-white/20"
            >
              ↺ 最初から
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={reset}
            className="rounded-full bg-emerald-500 px-5 py-2 text-sm font-black text-white hover:bg-emerald-400"
          >
            ▶ スタート
          </button>
        )}
      </div>

      {/* スマホ用 Dパッド */}
      <div className="mx-auto mt-4 grid w-40 grid-cols-3 gap-1.5 sm:hidden" aria-label="方向パッド">
        <span />
        <button
          type="button"
          aria-label="上"
          onClick={() => steer("up")}
          className="flex h-12 items-center justify-center rounded-xl bg-white/10 text-lg font-black active:bg-emerald-500"
        >
          ▲
        </button>
        <span />
        <button
          type="button"
          aria-label="左"
          onClick={() => steer("left")}
          className="flex h-12 items-center justify-center rounded-xl bg-white/10 text-lg font-black active:bg-emerald-500"
        >
          ◀
        </button>
        <button
          type="button"
          aria-label="下"
          onClick={() => steer("down")}
          className="flex h-12 items-center justify-center rounded-xl bg-white/10 text-lg font-black active:bg-emerald-500"
        >
          ▼
        </button>
        <button
          type="button"
          aria-label="右"
          onClick={() => steer("right")}
          className="flex h-12 items-center justify-center rounded-xl bg-white/10 text-lg font-black active:bg-emerald-500"
        >
          ▶
        </button>
      </div>

      <p className="mt-3 text-center text-xs leading-relaxed text-white/75">
        通常エサは +10・金の星は +50 (5秒で消える)。速さはプレイ中でも変えられるよ。
        スタート前に 3・2・1 のカウントダウンがあるよ。「壁: すり抜ける」にすると反対側から出てくるよ。
      </p>
    </div>
  );
}
