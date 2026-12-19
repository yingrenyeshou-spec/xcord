// ミニゲーム共通の戦績・経験値・実績・デイリーチャレンジ。
// 保存は localStorage (xcord.gamestats.v1)。ログイン時は accountSync の
// アカウントミラー同期がサーバー (GameProgress game="gamestats") と
// 「XP・戦績は減らさない」マージで双方向同期するため、サイト移行や
// 端末変更でもゲーマーレベルは引き継がれる (2026-12-19)。
// localStorage が使えない環境 (プライベートモード等) でもゲーム自体は遊べるよう、
// すべての読み書きを try/catch で包み、失敗時はメモリ上の値で動く。

export type GameKey = "tictactoe" | "connectfour" | "reversi" | "game2048" | "minesweeper" | "memory" | "fighter" | "clicker" | "solitaire" | "snake" | "mario" | "mario3" | "rhythm" | "rhythm-versus" | "fortnite" | "tabletennis" | "tetris" | "gomoku" | "sudoku" | "breakout";
export type GameResult = "win" | "lose" | "draw";

/** マインスイーパー画面からランキング画面へ「今の難易度タブで開く」ための
 * sessionStorage キー (Leaderboard.tsx / Minesweeper.tsx で共有)。 */
export const LEADERBOARD_JUMP_STORAGE_KEY = "xcord.leaderboard.jump.v1";

/** マインスイーパーの難易度 (Minesweeper.tsx の LEVELS と同じ 3 値)。 */
export type MinesweeperDifficulty = "easy" | "normal" | "hard";
export const MINESWEEPER_DIFFICULTIES: MinesweeperDifficulty[] = ["easy", "normal", "hard"];
export const MINESWEEPER_DIFFICULTY_LABELS: Record<MinesweeperDifficulty, string> = {
  easy: "かんたん",
  normal: "ふつう",
  hard: "むずかしい",
};

export function isMinesweeperDifficulty(v: unknown): v is MinesweeperDifficulty {
  return v === "easy" || v === "normal" || v === "hard";
}

/**
 * 難易度を GameResult.reason 列に保存するための値。
 * スキーマ変更なしで難易度別ランキングを実現する (2026-11-26)。
 * reason 列は現状 fighter の切断・放置ペナルティ ("disconnect" / "idle" 等)
 * でのみ使われており、minesweeper の行は常に null だったため、
 * "difficulty:<値>" 形式なら衝突しない。fighter 側の集計は
 * where: { game: "fighter" } で絞るため minesweeper の行は見ない。
 */
export function difficultyReason(d: MinesweeperDifficulty): string {
  return `difficulty:${d}`;
}

/** reason 列の値からマインスイーパーの難易度を取り出す。該当しなければ null。 */
export function parseDifficultyReason(reason: string | null | undefined): MinesweeperDifficulty | null {
  if (typeof reason !== "string") return null;
  const m = /^difficulty:(easy|normal|hard)$/.exec(reason);
  return m ? (m[1] as MinesweeperDifficulty) : null;
}

/** 卓球の難易度別 record キー (例: "tabletennis:easy")。
 * 本体チーム (TableTennis.tsx) は結果送信時に record キーとして
 * `tabletennis:<難易度>` を送る想定。難易度型そのものの正本は
 * 本体チームの `@/lib/tableTennis` の TableTennisDifficulty。
 * 注意: 難易度の区別はこの record キー (ローカル戦績) でのみ行い、
 * /api/games/results への `difficulty` フィールドは送らないこと
 * (results 側はマインスイーパー以外での difficulty 指定を 400 で弾く)。
 */
export type TableTennisRecordDifficulty = "easy" | "normal" | "hard";
export function tableTennisRecordKey(d: TableTennisRecordDifficulty): string {
  return `tabletennis:${d}`;
}

/** record キーから卓球の難易度を取り出す。該当しなければ null。 */
export function parseTableTennisRecordKey(key: string | null | undefined): TableTennisRecordDifficulty | null {
  if (typeof key !== "string") return null;
  const m = /^tabletennis:(easy|normal|hard)$/.exec(key);
  return m ? (m[1] as TableTennisRecordDifficulty) : null;
}

export type GameRecord = {
  played: number;
  wins: number;
  losses: number;
  draws: number;
  streak: number; // 現在の連勝
  bestStreak: number;
};

export type GameStats = {
  v: 1;
  xp: number;
  games: Record<GameKey, GameRecord>;
  /** 小さいほど良い記録 (タイム・手数) は lowerIsBetter、大きいほど良い記録 (スコア) はそのまま保存。 */
  records: Record<string, number>;
  achievements: Record<string, number>; // id -> 解除時刻 (epoch ms)
  daily: { date: string; done: boolean; streak: number; lastDoneDate: string | null };
};

export const GAME_KEYS: GameKey[] = ["tictactoe", "connectfour", "reversi", "game2048", "minesweeper", "memory", "fighter", "clicker", "solitaire", "snake", "mario", "mario3", "rhythm", "rhythm-versus", "fortnite", "tabletennis", "tetris", "gomoku", "sudoku", "breakout"];

/** 端末内の戦績・XP・実績だけに記録し、全体ランキング (サーバー) には載せないゲーム。
 * ランキングのゲーム選択からは外す。サーバー集計に対応したら、この一覧から外す。 */
export const LOCAL_ONLY_GAMES: GameKey[] = ["gomoku", "sudoku", "breakout"];

export const GAME_LABELS: Record<GameKey, string> = {
  tictactoe: "三目並べ",
  connectfour: "四目並べ",
  reversi: "リバーシ",
  game2048: "2048",
  minesweeper: "マインスイーパー",
  memory: "神経衰弱",
  fighter: "スマッシュ対戦",
  clicker: "クリッカー",
  solitaire: "ソリティア",
  snake: "蛇ゲーム",
  mario: "マリオブラザーズ",
  mario3: "スーパーマリオブラザーズ3風",
  rhythm: "リズムゲーム",
  "rhythm-versus": "リズム対戦",
  fortnite: "フォートナイト",
  tabletennis: "卓球",
  tetris: "テトリス",
  gomoku: "五目並べ",
  sudoku: "数独",
  breakout: "ブロック崩し",
};

const STORAGE_KEY = "xcord.gamestats.v1";
const EVENT_NAME = "xcord:gamestats";

function emptyRecord(): GameRecord {
  return { played: 0, wins: 0, losses: 0, draws: 0, streak: 0, bestStreak: 0 };
}

/** 端末のローカル日付 (YYYY-MM-DD)。 */
export function todayKey(d: Date = new Date()): string {
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

function yesterdayKey(): string {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return todayKey(d);
}

export function defaultStats(): GameStats {
  const games = {} as Record<GameKey, GameRecord>;
  for (const k of GAME_KEYS) games[k] = emptyRecord();
  return {
    v: 1,
    xp: 0,
    games,
    records: {},
    achievements: {},
    daily: { date: todayKey(), done: false, streak: 0, lastDoneDate: null },
  };
}

let memoryFallback: GameStats | null = null;

function sanitizeNumber(n: unknown): number {
  return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : 0;
}

/** 壊れた保存データでも落ちないよう、1 項目ずつ検証して復元する。 */
function normalize(raw: unknown): GameStats {
  const base = defaultStats();
  if (!raw || typeof raw !== "object") return base;
  const r = raw as Partial<GameStats>;
  base.xp = sanitizeNumber(r.xp);
  if (r.games && typeof r.games === "object") {
    for (const k of GAME_KEYS) {
      const g = (r.games as Record<string, Partial<GameRecord>>)[k];
      if (g && typeof g === "object") {
        base.games[k] = {
          played: sanitizeNumber(g.played),
          wins: sanitizeNumber(g.wins),
          losses: sanitizeNumber(g.losses),
          draws: sanitizeNumber(g.draws),
          streak: sanitizeNumber(g.streak),
          bestStreak: sanitizeNumber(g.bestStreak),
        };
      }
    }
  }
  if (r.records && typeof r.records === "object") {
    for (const [k, v] of Object.entries(r.records)) {
      if (typeof v === "number" && Number.isFinite(v) && v >= 0) base.records[k] = v;
    }
  }
  if (r.achievements && typeof r.achievements === "object") {
    for (const [k, v] of Object.entries(r.achievements)) {
      if (typeof v === "number" && Number.isFinite(v)) base.achievements[k] = v;
    }
  }
  if (r.daily && typeof r.daily === "object") {
    const d = r.daily as Partial<GameStats["daily"]>;
    base.daily = {
      date: typeof d.date === "string" ? d.date : todayKey(),
      done: !!d.done,
      streak: sanitizeNumber(d.streak),
      lastDoneDate: typeof d.lastDoneDate === "string" ? d.lastDoneDate : null,
    };
  }
  // 日付が変わっていたらデイリーをリセット (連続日数は維持するか、途切れていれば 0)
  const today = todayKey();
  if (base.daily.date !== today) {
    const keep = base.daily.lastDoneDate === yesterdayKey();
    base.daily = { date: today, done: false, streak: keep ? base.daily.streak : 0, lastDoneDate: base.daily.lastDoneDate };
  }
  return base;
}

export function loadStats(): GameStats {
  if (typeof window === "undefined") return defaultStats();
  try {
    const text = window.localStorage.getItem(STORAGE_KEY);
    if (!text) return memoryFallback ?? defaultStats();
    return normalize(JSON.parse(text));
  } catch {
    return memoryFallback ?? defaultStats();
  }
}

function saveStats(stats: GameStats) {
  memoryFallback = stats;
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(stats));
  } catch {
    /* 保存できなくても遊べる */
  }
  try {
    window.dispatchEvent(new CustomEvent(EVENT_NAME));
  } catch {
    /* noop */
  }
}

export function resetStats() {
  // アカウントミラー同期へ明示リセットを伝えるマーカー。これが無いと
  // 「XPは減らさない」マージでリセット前の値が復活してしまう。
  try {
    window.localStorage.setItem("xcord.gamestats.resetAt", String(Date.now()));
  } catch {
    /* noop */
  }
  saveStats(defaultStats());
  // 未送信キューと送信済みスコアも消す。残すとリセット後に旧記録が
  // 再投稿されて復活したり、旧ベスト未満の新記録が二度と送られなくなる。
  clearResultQueueAndSynced();
}

// ---- レベル ----

/** 必要経験値: レベル L に到達するのに 50 * (L-1)^2 XP。 */
export function levelFromXp(xp: number): { level: number; current: number; next: number; progress: number } {
  const level = Math.floor(Math.sqrt(Math.max(0, xp) / 50)) + 1;
  const base = 50 * (level - 1) ** 2;
  const next = 50 * level ** 2;
  return { level, current: xp - base, next: next - base, progress: Math.min(1, (xp - base) / (next - base)) };
}

export function rankTitle(level: number): string {
  if (level >= 20) return "伝説";
  if (level >= 15) return "マスター";
  if (level >= 10) return "エキスパート";
  if (level >= 6) return "ベテラン";
  if (level >= 3) return "プレイヤー";
  return "ルーキー";
}

// ---- 実績 ----

export type Achievement = {
  id: string;
  title: string;
  desc: string;
  icon: string;
  check: (s: GameStats) => boolean;
};

const totalWins = (s: GameStats) => GAME_KEYS.reduce((a, k) => a + s.games[k].wins, 0);
const totalPlayed = (s: GameStats) => GAME_KEYS.reduce((a, k) => a + s.games[k].played, 0);

export const ACHIEVEMENTS: Achievement[] = [
  { id: "first_play", title: "はじめの一歩", desc: "ゲームを 1 回遊ぶ", icon: "🎮", check: (s) => totalPlayed(s) >= 1 },
  { id: "first_win", title: "初勝利", desc: "ゲームで初めて勝つ", icon: "🏆", check: (s) => totalWins(s) >= 1 },
  { id: "play_25", title: "やみつき", desc: "合計 25 回遊ぶ", icon: "🔥", check: (s) => totalPlayed(s) >= 25 },
  { id: "play_100", title: "ゲーマー", desc: "合計 100 回遊ぶ", icon: "👾", check: (s) => totalPlayed(s) >= 100 },
  { id: "win_25", title: "常勝", desc: "合計 25 勝する", icon: "⚔️", check: (s) => totalWins(s) >= 25 },
  { id: "streak_3", title: "3 連勝", desc: "どれかのゲームで 3 連勝", icon: "✨", check: (s) => GAME_KEYS.some((k) => s.games[k].bestStreak >= 3) },
  { id: "streak_7", title: "7 連勝", desc: "どれかのゲームで 7 連勝", icon: "🌟", check: (s) => GAME_KEYS.some((k) => s.games[k].bestStreak >= 7) },
  { id: "all_games", title: "コンプリート", desc: "すべてのゲームを遊ぶ", icon: "🎯", check: (s) => GAME_KEYS.filter((k) => k !== "clicker").every((k) => s.games[k].played >= 1) },
  { id: "fighter_first", title: "はじめてのKO", desc: "スマッシュ対戦で 1 勝する", icon: "🥊", check: (s) => s.games.fighter.wins >= 1 },
  { id: "fortnite_first", title: "ビクトリーロイヤル", desc: "フォートナイトで 1 勝する", icon: "👑", check: (s) => s.games.fortnite.wins >= 1 },
  { id: "fighter_hard", title: "最強の挑戦者", desc: "スマッシュ対戦の「つよい」CPU に勝つ", icon: "🔥", check: (s) => (s.records["cpu_hard_wins"] ?? 0) >= 1 },
  { id: "clicker_1k", title: "小金持ち", desc: "クリッカーで累計 10,000 コイン稼ぐ", icon: "💰", check: (s) => (s.records["clicker:total"] ?? 0) >= 10_000 },
  { id: "clicker_1m", title: "成金", desc: "クリッカーで累計 1,000,000 コイン稼ぐ", icon: "🤑", check: (s) => (s.records["clicker:total"] ?? 0) >= 1_000_000 },
  { id: "g2048_512", title: "高得点", desc: "2048 でスコア 5000 以上", icon: "🔢", check: (s) => (s.records["game2048:score"] ?? 0) >= 5000 },
  { id: "g2048_20k", title: "数字の達人", desc: "2048 でスコア 20000 以上", icon: "🧮", check: (s) => (s.records["game2048:score"] ?? 0) >= 20000 },
  { id: "mine_hard", title: "地雷処理班", desc: "マインスイーパーの難しいをクリア", icon: "💣", check: (s) => (s.records["minesweeper:hard"] ?? 0) > 0 },
  { id: "memory_fast", title: "記憶の鬼", desc: "神経衰弱 (ふつう) を 40 秒以内でクリア", icon: "🧠", check: (s) => (s.records["memory:normal:time"] ?? Infinity) <= 40 && "memory:normal:time" in s.records },
  { id: "hard_cpu", title: "CPU 撃破", desc: "四目並べ・リバーシの「つよい」CPU に勝つ", icon: "🤖", check: (s) => (s.records["cpu_hard_wins"] ?? 0) >= 1 },
  { id: "daily_3", title: "習慣化", desc: "デイリーチャレンジを 3 日連続でクリア", icon: "📅", check: (s) => s.daily.streak >= 3 },
  { id: "level_5", title: "レベル 5", desc: "プレイヤーレベル 5 に到達", icon: "⭐", check: (s) => levelFromXp(s.xp).level >= 5 },
  { id: "level_10", title: "レベル 10", desc: "プレイヤーレベル 10 に到達", icon: "👑", check: (s) => levelFromXp(s.xp).level >= 10 },
];

// ---- デイリーチャレンジ ----

/** デイリーチャレンジの対象。勝敗 (またはクリア) を記録できるゲームのみ。
 * クリッカーは「勝ち」が無いため対象から外す (達成不能な日を作らない)。
 * fortnite は勝敗報告が無かったため対象外 (#12 2026-11-27。#3 で報告が
 * 付いた後に再検討する)。rhythm-versus は CPU／ソロモードが無く2人必須の
 * ため対象外 (#12)。 */
export const DAILY_GAMES: GameKey[] = GAME_KEYS.filter((k) => k !== "clicker" && k !== "fortnite" && k !== "rhythm-versus");

/** 日付から決まる「今日のゲーム」。端末が違っても同じ日なら同じゲームになる。 */
export function dailyGame(date: string = todayKey()): GameKey {
  let h = 0;
  for (let i = 0; i < date.length; i++) h = (h * 31 + date.charCodeAt(i)) >>> 0;
  return DAILY_GAMES[h % DAILY_GAMES.length];
}

const XP_BY_RESULT: Record<GameResult, number> = { win: 30, draw: 10, lose: 5 };
const DAILY_BONUS_XP = 50;

export type RecordOutcome = {
  xpGained: number;
  levelUp: number | null;
  newAchievements: Achievement[];
  dailyCompleted: boolean;
  /** options.record が更新された場合 true */
  newRecord: boolean;
};

export type RecordOptions = {
  /** 記録名と値。例: { key: "minesweeper:easy", value: 83, lowerIsBetter: true } */
  record?: { key: string; value: number; lowerIsBetter?: boolean };
  /** 追加で更新したい記録 (例: タイムと手数の両方)。 */
  extraRecords?: { key: string; value: number; lowerIsBetter?: boolean }[];
  /** CPU の「つよい」に勝った場合 true (実績用)。 */
  cpuHard?: boolean;
  /**
   * マインスイーパーの難易度。指定すると /api/games/results へ送られ、
   * GameResult.reason 列に "difficulty:<値>" として保存される
   * (スキーマ変更なしの難易度別ランキング用)。minesweeper 以外では送らないこと。
   */
  difficulty?: MinesweeperDifficulty;
  /** P0-2: 対戦相手のユーザーID (分かる場合のみ。サーバーは /api/games/results で
   * 検証し、GameResult.opponentId に保存する。未指定でも記録される)。 */
  opponentId?: string;
  /** サーバーへ送るスコアを直接指定する (リズムの精度 0〜10000 等)。
   * 指定時は record.value からの変換・譜面取得を行わない。 */
  serverScore?: number;
  /** 2026-12-18: クリッカーの到達した世界 (0=第一の世界..9=第十の世界)。
   * クリッカー以外では送らない。ランキングは世界→対数→累計の順で並べる。 */
  tier?: number;
};

/** 1 ゲームの結果を記録する。XP 加算・実績解除・デイリー達成までまとめて行う。 */
export function recordGameResult(game: GameKey, result: GameResult, options: RecordOptions = {}): RecordOutcome {
  const stats = loadStats();
  const beforeLevel = levelFromXp(stats.xp).level;
  const g = stats.games[game];
  g.played += 1;
  if (result === "win") {
    g.wins += 1;
    g.streak += 1;
    g.bestStreak = Math.max(g.bestStreak, g.streak);
  } else if (result === "lose") {
    g.losses += 1;
    g.streak = 0;
  } else {
    g.draws += 1;
  }

  let xpGained = XP_BY_RESULT[result];
  let newRecord = false;
  const recordList = [...(options.record ? [options.record] : []), ...(options.extraRecords ?? [])];
  for (const rec of recordList) {
    if (!Number.isFinite(rec.value) || rec.value < 0) continue;
    const prev = stats.records[rec.key];
    const better = prev === undefined || (rec.lowerIsBetter ? rec.value < prev : rec.value > prev);
    if (better) {
      stats.records[rec.key] = rec.value;
      if (prev !== undefined) newRecord = true; // 初回は「新記録」演出にしない
    }
  }
  if (options.cpuHard && result === "win") {
    stats.records["cpu_hard_wins"] = (stats.records["cpu_hard_wins"] ?? 0) + 1;
  }

  // デイリー: 今日のゲームで勝利 (または 2048 / 神経衰弱 / マインのクリア) したら達成
  let dailyCompleted = false;
  const today = todayKey();
  if (stats.daily.date !== today) stats.daily = { date: today, done: false, streak: stats.daily.streak, lastDoneDate: stats.daily.lastDoneDate };
  if (!stats.daily.done && game === dailyGame(today) && result === "win") {
    stats.daily.done = true;
    stats.daily.streak = stats.daily.lastDoneDate === yesterdayKey() ? stats.daily.streak + 1 : 1;
    stats.daily.lastDoneDate = today;
    xpGained += DAILY_BONUS_XP;
    dailyCompleted = true;
  }

  stats.xp += xpGained;

  const newAchievements: Achievement[] = [];
  for (const a of ACHIEVEMENTS) {
    if (stats.achievements[a.id]) continue;
    let ok = false;
    try {
      ok = a.check(stats);
    } catch {
      ok = false;
    }
    if (ok) {
      stats.achievements[a.id] = Date.now();
      newAchievements.push(a);
    }
  }
  const afterLevel = levelFromXp(stats.xp).level;
  saveStats(stats);
  return {
    xpGained,
    levelUp: afterLevel > beforeLevel ? afterLevel : null,
    newAchievements,
    dailyCompleted,
    newRecord,
  };
}

/** 旧版のゲーム別ローカル集計をハブの戦績へ 1 回だけ移行するための合算
 * (ソリティアの xcord.solitaire.stats 用)。勝敗数だけを足し、
 * 連勝は過去の並びを再現できないので触らない。 */
export function mergeGameRecord(
  game: GameKey,
  counts: { played: number; wins: number; losses: number; draws?: number },
) {
  const stats = loadStats();
  const g = stats.games[game];
  g.played += Math.max(0, counts.played);
  g.wins += Math.max(0, counts.wins);
  g.losses += Math.max(0, counts.losses);
  g.draws += Math.max(0, counts.draws ?? 0);
  saveStats(stats);
}

/** クリッカーの累計記録だけを消す (v6 リニューアル時の旧記録破棄用・ローカルのみ。サーバー DB は触らない)。 */
export function resetClickerRecord() {
  if (typeof window === "undefined") return;
  const stats = loadStats();
  delete stats.records["clicker:total"];
  delete stats.achievements["clicker_1k"];
  delete stats.achievements["clicker_1m"];
  saveStats(stats);
}

/** スコア系の記録キーから、サーバーへ送るゲームへの対応表。
 * updateScoreRecord は「大きいほど良い」記録専用のため、タイム系
 * (lowerIsBetter) のキーはここには含めない。タイム系は reportGameResult
 * 経由で送る (syncResultToServer が -秒数に変換する)。 */
const SCORE_SYNC_GAMES: Record<string, GameKey> = {
  "clicker:total": "clicker",
  "game2048:score": "game2048",
  "snake:score": "snake",
  "mario:score": "mario",
  "mario3:score": "mario3",
  "tetris:score": "tetris",
};

/** 2048 のようにスコアを競うゲームの最高記録だけを更新する (勝敗は付けない)。
 * opts.tier (クリッカーの世界) を渡すと、累計が伸びていなくても世界が
 * 上がったときにランキングへ送り直す。 */
export function updateScoreRecord(key: string, value: number, opts?: { tier?: number }) {
  const stats = loadStats();
  const isNewBest = value > (stats.records[key] ?? 0);
  if (isNewBest) {
    stats.records[key] = value;
    for (const a of ACHIEVEMENTS) {
      if (!stats.achievements[a.id] && a.check(stats)) stats.achievements[a.id] = Date.now();
    }
    saveStats(stats);
  }
  {
    // 2026-12-15 ユーザー報告「ベストスコア更新してもランキング更新されない」:
    // 従来はローカルベスト更新時しか送らなかったため、送信失敗・DB復旧等で
    // サーバー側に無いベストは二度と送られなかった。「最後に送信成功した値」
    // と比べて未送信なら、ベスト更新でなくても送り直す (成功時に記録)。
    // ベスト更新時のみサーバーへも送る (全体ランキング用。reportGameResult
    // を通らない記録でも、途中でリセットしたときのスコアが反映される)。
    // 記録が伸びたときだけ POST するため、呼び出しが頻繁でも
    // /api/games/results のレート制限 (30 回/分) には当たらない。
    // DB の score は BigInt のため、1e300 で丸める (2026-11-19: 旧 INT_MAX 丸めを撤廃。
    // クリッカーの累計は 2.1B をすぐに超え、ランキングが上限に張り付いていた)。
    const syncGame = SCORE_SYNC_GAMES[key];
    const effective = Math.max(value, stats.records[key] ?? 0);
    // synced スコアはアカウント別。現在のユーザーが分からない/未ログイン
    // なら送らない (別アカウントの記録にしない)。
    void (async () => {
      const userId = await resolveCurrentUserId();
      if (!userId) return;
      const tier = syncGame === "clicker" && typeof opts?.tier === "number" ? opts.tier : undefined;
      const tierUp = tier !== undefined && tier > loadSyncedTiers(userId)[key];
      if (syncGame && (effective > loadSyncedScores(userId)[key] || tierUp)) {
      // 2026-12-11 日次スイープ #2/#19: ベストスコアの同期は「score」行で送る。
      // 以前の "draw" 行は reportGameResult の win/loss 行と別行になり、
      // played が 2 回数えられていた。score 行は集計で played に数えず、
      // _max.score にだけ寄与する (leaderboard / my-ranks 側で対応済み)。
        syncResultToServer(syncGame, "score", {
          record: { key, value: Math.min(effective, 1e300) },
          ...(tier !== undefined ? { tier } : {}),
        }, userId);
      }
    })();
  }
}

/** サーバー側の全体ランキング用記録 (GameResult) をすべて消す。戦績リセット用。
 * 失敗してもローカルのリセットは止めない (呼び出し側で void で呼ぶこと)。 */
export async function resetServerResults(): Promise<boolean> {
  if (typeof window === "undefined" || typeof fetch !== "function") return false;
  clearResultQueueAndSynced();
  try {
    const res = await fetch("/api/games/results", { method: "DELETE" });
    return res.ok;
  } catch {
    return false;
  }
}

// ---- React 用: 変更購読 ----

export function subscribeGameStats(cb: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(EVENT_NAME, cb);
  window.addEventListener("storage", cb); // 別タブでの更新も反映
  return () => {
    window.removeEventListener(EVENT_NAME, cb);
    window.removeEventListener("storage", cb);
  };
}

// ---- 結果の通知 (トースト用) ----
// 各ゲームは reportGameResult を呼ぶだけ。ハブ側が購読して「+30 XP」「実績解除」を表示する。

const RESULT_EVENT = "xcord:gameresult";

// ---- サーバー同期 (全体ランキング用) ----
// 結果を /api/games/results へ fire-and-forget で送る。失敗してもローカルの
// 戦績・XP・実績には一切影響しない (通信エラーは握りつぶす)。
// - 対戦ゲーム: 勝敗だけ送る (score は付けない。ランキングは勝利数順)
// - ソロゲーム: ベスト値も送る。タイム系 (lowerIsBetter) は負の秒数に変換する。
//   サーバーは「最大値 = ベスト」で並べるため、負の秒数にしておくと最速が最大値になる。
// - リズムゲーム (#18 2026-11-20): 曲・難易度でノーツ数が違うため生スコアでは
//   比較できない。精度 (0〜10000 = 0.00〜100.00%) に正規化して送る。
//   サーバーはリズムの旧 raw スコア行 (>10000) を集計から除く。
// - クライアント側の "lose" はサーバー側の "loss" に読み替える。
// ---- スコア専用行と送信キュー (2026-12-11 日次スイープ #2/#19/#23) ----
// "score" はベストスコアだけを運ぶ行。GameResult の win/lose/draw とは別で、
// ローカルの XP・実績には一切関わらない (recordGameResult を通らない)。
// 集計側は win/loss/draw だけを played に数え、_max.score は全行から取る。
type ServerResult = GameResult | "score";

const RESULT_QUEUE_KEY = "xcord:game-result-queue-v1";
const SYNCED_SCORES_KEY = "xcord:game-score-synced-v1";
/** サーバー送信成功時に発火。ランキング画面が再取得する。 */
export const RESULT_SYNCED_EVENT = "xcord:gameresult-synced";

type QueuedResult = {
  game: GameKey;
  result: string;
  score?: number;
  /** 2026-12-18: クリッカーの世界 (0..9)。送信・再試行でも保持する。 */
  tier?: number;
  opponentId?: string;
  difficulty?: string;
  /** updateScoreRecord の記録キー (送信成功時に synced へ記録。サーバーへは送らない)。 */
  syncKey?: string;
  queuedAt?: number;
  /** 記録したアカウント。送信時に現在のユーザーと不一致なら捨てる。 */
  userId?: string;
};

// 現在のユーザー ID の解決 (NextAuth セッション)。null = 未ログイン、
// undefined = 判定できない (通信失敗)。短時間キャッシュするが、
// キュー送信 (flush) では強制的に取り直す (アカウント切替対策)。
let cachedUserId: { id: string | null; at: number } | null = null;
async function resolveCurrentUserId(force = false): Promise<string | null | undefined> {
  if (typeof window === "undefined" || typeof fetch !== "function") return undefined;
  if (!force && cachedUserId && Date.now() - cachedUserId.at < 30_000) return cachedUserId.id;
  try {
    const res = await fetch("/api/auth/session");
    if (!res.ok) return undefined;
    const data = await res.json().catch(() => null);
    const id = typeof data?.user?.id === "string" && data.user.id ? data.user.id : null;
    cachedUserId = { id, at: Date.now() };
    return id;
  } catch {
    return undefined;
  }
}

/** 戦績リセット用: 送信キューと送信済みスコアを両方消す。 */
function clearResultQueueAndSynced() {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(RESULT_QUEUE_KEY);
    window.localStorage.removeItem(SYNCED_SCORES_KEY);
  } catch {
    /* noop */
  }
}

/** 記録キーごとに「最後にサーバー送信成功した値」。未送信は -Infinity 扱い。
 * 保存形式は { userId, scores } で、別アカウント (旧形式含む) の値は使わない。 */
function loadSyncedScores(userId: string): Record<string, number> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(SYNCED_SCORES_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    const out: Record<string, number> = {};
    if (parsed && typeof parsed === "object" && parsed.userId === userId && parsed.scores && typeof parsed.scores === "object") {
      for (const [k, v] of Object.entries(parsed.scores)) {
        if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
      }
    }
    return new Proxy(out, { get: (t, k) => (typeof k === "string" && k in t ? t[k] : -Infinity) });
  } catch {
    return new Proxy({}, { get: () => -Infinity });
  }
}

/** 記録キーごとに「最後にサーバー送信成功した世界ティア」。未送信は -Infinity 扱い。 */
function loadSyncedTiers(userId: string): Record<string, number> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(SYNCED_SCORES_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    const out: Record<string, number> = {};
    if (parsed && typeof parsed === "object" && parsed.userId === userId && parsed.tiers && typeof parsed.tiers === "object") {
      for (const [k, v] of Object.entries(parsed.tiers)) {
        if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
      }
    }
    return new Proxy(out, { get: (t, k) => (typeof k === "string" && k in t ? t[k] : -Infinity) });
  } catch {
    return new Proxy({}, { get: () => -Infinity });
  }
}

function markScoreSynced(key: string, value: number, userId: string | undefined, tier?: number) {
  if (typeof window === "undefined" || !userId) return;
  try {
    const cur: Record<string, number> = {};
    const curTiers: Record<string, number> = {};
    const raw = window.localStorage.getItem(SYNCED_SCORES_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === "object" && parsed.userId === userId) {
      if (parsed.scores && typeof parsed.scores === "object") {
        for (const [k, v] of Object.entries(parsed.scores)) {
          if (typeof v === "number" && Number.isFinite(v)) cur[k] = v;
        }
      }
      if (parsed.tiers && typeof parsed.tiers === "object") {
        for (const [k, v] of Object.entries(parsed.tiers)) {
          if (typeof v === "number" && Number.isFinite(v)) curTiers[k] = v;
        }
      }
    }
    let changed = false;
    if (value > (cur[key] ?? -Infinity)) { cur[key] = value; changed = true; }
    if (typeof tier === "number" && tier > (curTiers[key] ?? -Infinity)) { curTiers[key] = tier; changed = true; }
    if (changed) {
      window.localStorage.setItem(SYNCED_SCORES_KEY, JSON.stringify({ userId, scores: cur, tiers: curTiers }));
    }
  } catch {
    /* noop */
  }
}

function loadResultQueue(): QueuedResult[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(RESULT_QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
    return Array.isArray(parsed)
      ? parsed.filter(
          (e) =>
            e &&
            typeof e.game === "string" &&
            typeof e.result === "string" &&
            // 2026-12-15: opponentId 付きの旧キューはサーバーの相補記録チェックで
            // 永久に 400 になる毒キュー (卓球の敗北・テトリス先行送信)。捨てる。
            !e.opponentId &&
            (typeof e.queuedAt !== "number" || e.queuedAt >= weekAgo),
        )
      : [];
  } catch {
    return [];
  }
}

function saveResultQueue(queue: QueuedResult[]) {
  if (typeof window === "undefined") return;
  try {
    if (queue.length === 0) window.localStorage.removeItem(RESULT_QUEUE_KEY);
    else window.localStorage.setItem(RESULT_QUEUE_KEY, JSON.stringify(queue.slice(-50)));
  } catch {
    /* キュー保存に失敗してもローカル戦績には影響しない */
  }
}

/** 失敗分をキューへ。score 行は同一ゲームで最大値だけ残す (古い小さい値で
 * レート制限を食わない)。 */
function enqueueResult(body: QueuedResult) {
  // アカウント不明の記録はキューに入れない (次にログインした別人の
  // 記録になってしまうため)。
  if (!body.userId) return;
  let queue = loadResultQueue();
  if (body.result === "score" && typeof body.score === "number") {
    const rankOf = (e: QueuedResult) => [(e.tier ?? -1), (e.score ?? -Infinity)] as const;
    // ゲート用の型修正 (2本目): rankOf は as const の readonly タプルを返すため
    // 引数型を readonly にする (実行時の挙動は変わらない)。
    const newer = (a: readonly [number, number], b: readonly [number, number]) =>
      a[0] !== b[0] ? a[0] > b[0] : a[1] > b[1];
    const mine = rankOf(body);
    queue = queue.filter(
      (e) => !(e.result === "score" && e.game === body.game && e.userId === body.userId && !newer(rankOf(e), mine)),
    );
    if (queue.some((e) => e.result === "score" && e.game === body.game && e.userId === body.userId && newer(rankOf(e), mine))) {
      saveResultQueue(queue);
      return;
    }
  }
  saveResultQueue([...queue, { ...body, queuedAt: Date.now() }]);
}

// #23 + 2026-12-15 修正: 400 等の恒久エラーはキューに入れない。従来は
// opponentId の相補チェック 400 等が永久にキューに残り、送信のたびに
// 再送されて 30回/分のレート制限を食い、新しいベストまで 429 で
// 弾かれてランキングが更新されなかった。429/5xx/通信失敗だけ再試行する。
async function postGameResultOnce(body: QueuedResult): Promise<"ok" | "drop" | "retry"> {
  const { syncKey, queuedAt: _q, userId: _u, ...payload } = body;
  try {
    const res = await fetch("/api/games/results", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (res.ok) {
      if (syncKey && typeof body.score === "number") markScoreSynced(syncKey, body.score, body.userId, body.tier);
      try {
        window.dispatchEvent(new CustomEvent(RESULT_SYNCED_EVENT, { detail: { game: body.game } }));
      } catch {
        /* noop */
      }
      return "ok";
    }
    // 401 (未ログイン) はログイン後に送れるので保持。それ以外の 4xx は恒久エラー。
    if (res.status >= 400 && res.status < 500 && res.status !== 401 && res.status !== 429) return "drop";
    return "retry";
  } catch {
    return "retry";
  }
}

function postGameResult(body: QueuedResult, attempt = 0): void {
  if (typeof window === "undefined" || typeof fetch !== "function") return;
  void (async () => {
    // 記録したアカウントと現在のログインが一致するときだけ送る。
    // 未ログイン (null) の記録は捨てる。判定不能 (undefined) でも
    // 既に userId が刻まれていれば送る (サーバー側セッションが正)。
    const current = await resolveCurrentUserId();
    if (current === null) return;
    if (current && body.userId && body.userId !== current) return;
    const stamped: QueuedResult = body.userId ? body : current ? { ...body, userId: current } : body;
    const r = await postGameResultOnce(stamped);
    if (r !== "retry") return;
    if (attempt === 0) setTimeout(() => postGameResult(stamped, 1), 3000);
    else enqueueResult(stamped);
  })();
}

let flushingQueue = false;
/** キューに溜まった失敗分を順番に送り直す。ランキング画面を開いたときにも
 * 呼ぶ (次回プレイまでベストが反映されない問題の解消)。429 で止まったら
 * 残りはキューに戻す。 */
export async function flushGameResultQueue(): Promise<void> {
  if (typeof window === "undefined" || typeof fetch !== "function" || flushingQueue) return;
  const all = loadResultQueue();
  if (all.length === 0) return;
  // 現在のアカウントの記録だけ送る。別アカウント・旧形式 (userId 無し) は
  // 捨てる。判定不能ならキューを残して次回に回す。
  const current = await resolveCurrentUserId(true);
  if (current === undefined) return;
  const queue = current ? all.filter((e) => e.userId === current) : [];
  if (queue.length === 0) {
    saveResultQueue([]);
    return;
  }
  flushingQueue = true;
  saveResultQueue([]);
  const remain: QueuedResult[] = [];
  try {
    for (const body of queue) {
      if (remain.length > 0) {
        remain.push(body);
        continue;
      }
      const r = await postGameResultOnce(body);
      if (r === "retry") remain.push(body);
    }
  } finally {
    flushingQueue = false;
    if (remain.length > 0) saveResultQueue([...remain, ...loadResultQueue()]);
  }
}

function flushResultQueue(): void {
  void flushGameResultQueue();
}

function syncResultToServer(game: GameKey, result: ServerResult, options: RecordOptions, userId?: string) {
  if (typeof window === "undefined" || typeof fetch !== "function") return;
  const resultForServer = result === "lose" ? "loss" : result;
  const post = (score: number | undefined) => {
    // 溜まっている失敗分を先に送り直す。
    flushResultQueue();
    postGameResult({
      game,
      result: resultForServer,
      ...(score !== undefined ? { score } : {}),
      // 2026-12-18: クリッカーの世界はクリッカーのときだけ送る。
      ...(game === "clicker" && typeof options.tier === "number" ? { tier: options.tier } : {}),
      // 難易度は minesweeper のときだけ送る (他ゲームの行に reason を付けない)。
      ...(game === "minesweeper" && options.difficulty ? { difficulty: options.difficulty } : {}),
      ...(options.opponentId ? { opponentId: options.opponentId } : {}),
      ...(resultForServer === "score" && rec?.key ? { syncKey: rec.key } : {}),
      ...(userId ? { userId } : {}),
    });
  };
  let score: number | undefined;
  const rec = options.record;
  if (typeof options.serverScore === "number" && Number.isFinite(options.serverScore)) {
    post(Math.round(options.serverScore));
    return;
  }
  if (rec && Number.isFinite(rec.value) && rec.value >= 0) {
    score = rec.lowerIsBetter ? -Math.round(rec.value) : Math.round(rec.value);
  }
  // リズムは record キーに曲・難易度が入っている
  // (rhythm:score:<songId>:<difficulty>)。譜面の総判定数で割って精度にする。
  // プレイ側 (RhythmGame.tsx) と同じく applyKeyPoints を適用してから
  // totalJudgments を読むこと。適用しないと注入ノーツ分だけ分母が小さくなり
  // 精度が水増しされる (#4 2026-11-27。695/1276組み合わせで注入あり)。
  // 譜面データは対象曲の分だけ API から取得する (P-01。プレイ直後なら
  // RhythmGame 側のキャッシュに当たる)。
  // 取得・計算に失敗した場合は送らない (生スコアは集計除外され無意味なため)。
  if (game === "rhythm" && rec && typeof rec.key === "string" && score !== undefined && score > 0) {
    const m = /^rhythm:score:([^:]+):(easy|normal|hard|expert)$/.exec(rec.key);
    if (m) {
      const [, songId, difficulty] = m;
      Promise.all([
        import("@/lib/rhythmCharts"),
        import("@/lib/rhythmKeyPointLogic"),
        import("@/lib/rhythmChartData"),
      ])
        .then(async ([{ rhythmSongById, generateChart }, { applyKeyPoints }, { loadRhythmChartData }]) => {
          try {
            const song = rhythmSongById(songId);
            if (!song) return;
            const data = await loadRhythmChartData(song.id);
            const chart = applyKeyPoints(
              generateChart(song, difficulty as "easy" | "normal" | "hard" | "expert", data.onsets),
              song,
              data.keyPoints,
            ).chart;
            const total = chart.totalJudgments;
            if (!total || total <= 0) return;
            const acc = Math.min(1, Math.max(0, score / (total * 1000)));
            post(Math.round(acc * 10000));
          } catch {
            // 生スコア (>10000) を送ってもランキング集計から除外されるため送らない。
            // 次回プレイの報告 (serverScore 付き) で反映される。
          }
        })
        .catch(() => {});
      return;
    }
  }
  post(score);
}

export function reportGameResult(game: GameKey, result: GameResult, options: RecordOptions = {}): RecordOutcome {
  const outcome = recordGameResult(game, result, options);
  syncResultToServer(game, result, options);
  if (typeof window !== "undefined") {
    try {
      window.dispatchEvent(new CustomEvent<RecordOutcome & { game: GameKey; result: GameResult }>(RESULT_EVENT, { detail: { ...outcome, game, result } }));
    } catch {
      /* noop */
    }
  }
  return outcome;
}

/** reportGameResult の「サーバーへ送らない版」。端末内の戦績・XP・実績だけを更新し、
 * ハブの結果トースト用イベントも送る。全体ランキングに載せないゲーム (LOCAL_ONLY_GAMES) 用。 */
export function reportLocalGameResult(game: GameKey, result: GameResult, options: RecordOptions = {}): RecordOutcome {
  const outcome = recordGameResult(game, result, options);
  if (typeof window !== "undefined") {
    try {
      window.dispatchEvent(new CustomEvent<RecordOutcome & { game: GameKey; result: GameResult }>(RESULT_EVENT, { detail: { ...outcome, game, result } }));
    } catch {
      /* noop */
    }
  }
  return outcome;
}

export function subscribeGameResult(cb: (o: RecordOutcome & { game: GameKey; result: GameResult }) => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = (e: Event) => {
    const detail = (e as CustomEvent<RecordOutcome & { game: GameKey; result: GameResult }>).detail;
    if (detail) cb(detail);
  };
  window.addEventListener(RESULT_EVENT, handler);
  return () => window.removeEventListener(RESULT_EVENT, handler);
}
