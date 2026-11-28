// ランキング共通ティア・シーズンライブラリ (Team A / Team C 共通契約)。
// ランキング工夫ラウンド (2026-11-26) で新設。集計ロジックはここには無い
// (集計は /api/games/leaderboard が行う)。このファイルは表示用の
// ティア判定・シーズン情報・順位差テキストだけの純粋関数群で、
// サーバー通信・localStorage・画像・外部ライブラリを一切使わない。
// Team C も同じ export 名・型で使うため、export 名・型を変更するときは
// 両チームで合意すること。

import type { GameKey } from "./gameStats";

export type TierId = "bronze" | "silver" | "gold" | "platinum" | "diamond" | "master";

export type TierInfo = { id: TierId; label: string; color: string; bg: string };

/** ティア一覧 (低い順)。label は日本語名。color はバッジの文字色、
 * bg はバッジの背景色 (CSS 色文字列)。
 * 2026-11-27 ランキング・プロフィール修正: 旧値は薄い文字＋薄い背景で
 * コントラスト比が 2.78〜4.43 (WCAG 4.5 未満) しかなく、ゴールドは
 * 白背景でほぼ読めなかった (プローブで確認)。全ティアを塗りつぶし型に
 * し、文字と背景のコントラスト比を 4.5 以上にした。ブロンズとゴールドは
 * どちらもオレンジ系だったため、ブロンズは濃い茶、ゴールドは明るい金＋
 * 濃い茶文字にして色相・明度とも分けた。ClickerGame・RhythmGame も
 * 同じ color/bg を使うため、そちらも同時に読みやすくなる。 */
export const TIERS: TierInfo[] = [
  { id: "bronze", label: "ブロンズ", color: "#ffffff", bg: "rgba(146,64,14,0.95)" },
  { id: "silver", label: "シルバー", color: "#1e293b", bg: "rgba(203,213,225,0.95)" },
  { id: "gold", label: "ゴールド", color: "#451a03", bg: "rgba(251,191,36,0.95)" },
  { id: "platinum", label: "プラチナ", color: "#082f49", bg: "rgba(125,211,252,0.95)" },
  { id: "diamond", label: "ダイヤモンド", color: "#ffffff", bg: "rgba(37,99,235,0.95)" },
  { id: "master", label: "マスター", color: "#ffffff", bg: "rgba(147,51,234,0.95)" },
];

export const TIER_MAP: Record<TierId, TierInfo> = Object.fromEntries(
  TIERS.map((t) => [t.id, t]),
) as Record<TierId, TierInfo>;

/** ティアのアイコン対応表。絵文字は使わず、呼び出し側で lucide の
 * コンポーネント (Medal / Crown / Gem / Trophy / Star) をこの名前から選ぶ。
 * ブロンズ・シルバーはどちらもメダル圏 (色で区別)、ゴールドは王冠、
 * プラチナは星、ダイヤモンドは宝石、マスターはトロフィー。 */
export const TIER_ICONS: Record<TierId, "Medal" | "Crown" | "Gem" | "Trophy" | "Star"> = {
  bronze: "Medal",
  silver: "Medal",
  gold: "Crown",
  platinum: "Star",
  diamond: "Gem",
  master: "Trophy",
};

// ---- しきい値テーブル ----
// 対戦ゲームは勝利数、ソロはベストスコアで判定する。input のうち
// 判定に使う値が無い (undefined / null) ときはブロンズになる。
// しきい値は「各ゲームのスコア分布の目安」からの推定で、集計ロジックや
// 順位そのものには影響しない (表示用の目安)。根拠は各テーブルに記載。

/** 対戦ゲーム (三目並べ・四目並べ・リバーシ・スマッシュ対戦・卓球・
 * リズム対戦) の勝利数しきい値 [silver, gold, platinum, diamond, master]。
 * 根拠: 1 試合 2〜3 分で、10 勝 = 1 時間弱の常連、25 勝 = 週に何度も遊ぶ
 * プレイヤー、50 勝 = 毎日遊ぶ上級者、100 勝 = 長期のやり込み層。
 * 3 戦未満はランキングに載らないため、実質ブロンズは 0〜4 勝。 */
const VERSUS_THRESHOLDS = [5, 10, 25, 50, 100];

/** フォートナイトの勝利 (ビクトリーロイヤル) 数しきい値。
 * 根拠: 1 試合に 1 人しか勝者がいないため勝利自体が稀で、1 勝でも
 * シルバー、3 勝でゴールド、20 勝でマスターと対戦ゲームより甘くする。 */
const FORTNITE_THRESHOLDS = [1, 3, 5, 10, 20];

/** スコア系 (大きいほど良い) のしきい値 [silver, gold, platinum, diamond, master]。
 * 根拠:
 * - 2048: 1024 タイル到達で約 5000 点、2048 タイル到達で約 20000 点。
 *   1000 点 = 序盤を抜けた目安、10000 点 = 1024 タイル圏。
 * - snake: 1 餌 ~10 点で、100 点 = 10 個、1000 点 = 100 個の長蛇。
 * - mario / mario3: 1 面クリアで数千点、10000 点 = 数面クリア圏、
 *   50000 点 = 全面クリアに近いやり込み層。
 * - clicker: 累計コインは指数的に増える (1 万 = 初期、100 万 = 中盤、
 *   1 兆 = 長期やり込み)。しきい値も 100 倍刻みに近い対数刻み。 */
const SCORE_THRESHOLDS: Partial<Record<GameKey, number[]>> = {
  game2048: [1000, 3000, 6000, 10000, 20000],
  snake: [100, 300, 600, 1000, 2000],
  mario: [1000, 5000, 10000, 20000, 50000],
  mario3: [1000, 5000, 10000, 20000, 50000],
  clicker: [10_000, 1_000_000, 100_000_000, 10_000_000_000, 1_000_000_000_000],
};

/** タイム系 (bestScore は負の秒数で保存。小さい秒数ほど上) の
 * 秒数しきい値 [master, diamond, platinum, gold, silver] (速い順)。
 * 根拠:
 * - minesweeper (全難易度混合): 初級クリア 60〜120 秒、中級 120〜300 秒。
 *   60 秒切り = マスター、300 秒超 = ブロンズ。
 * - memory (神経衰弱): ふつう 40 秒以内クリアで実績「記憶の鬼」。
 *   30 秒切り = マスター、150 秒超 = ブロンズ。
 * - solitaire: 1 ゲーム 2〜6 分が普通。120 秒切り = マスター、
 *   600 秒超 = ブロンズ。 */
const TIME_THRESHOLDS_SEC: Partial<Record<GameKey, number[]>> = {
  minesweeper: [60, 90, 120, 180, 300],
  memory: [30, 40, 60, 90, 150],
  solitaire: [120, 180, 240, 360, 600],
};

/** リズムの精度しきい値 [silver, gold, platinum, diamond, master]
 * (0〜10000 = 0.00〜100.00%)。
 * 根拠: 80% = フルコンボに届かない初級、90% = 安定クリア圏、
 * 95% = 上級、98% = ほぼパーフェクト、99.50% = ほぼ全 PERFECT。 */
const RHYTHM_THRESHOLDS = [8000, 9000, 9500, 9800, 9950];

/** 対戦ゲームかどうか (勝利数でティアを決める)。 */
const VERSUS_GAMES: GameKey[] = ["tictactoe", "connectfour", "reversi", "fighter", "tabletennis", "rhythm-versus"];
/** タイム系かどうか (bestScore は負の秒数)。 */
const TIME_GAMES: GameKey[] = ["minesweeper", "memory", "solitaire"];

function tierByThresholds(value: number, thresholds: number[]): TierInfo {
  // thresholds は [silver, gold, platinum, diamond, master] の昇順。
  let idx = 0;
  for (let i = 0; i < thresholds.length; i++) {
    if (value >= thresholds[i]) idx = i + 1;
  }
  return TIERS[idx];
}

export function tierForGame(
  game: GameKey,
  input: { wins?: number; winRate?: number; bestScore?: number | null },
): TierInfo {
  // winRate は現状ティア判定に使わない (勝利数・スコアが主)。
  // ただし同勝利数での目安として将来使う余地を残すため引数にはある。
  void input.winRate;
  if (game === "fortnite") {
    const wins = input.wins ?? 0;
    return tierByThresholds(Number.isFinite(wins) ? wins : 0, FORTNITE_THRESHOLDS);
  }
  if (VERSUS_GAMES.includes(game)) {
    const wins = input.wins ?? 0;
    return tierByThresholds(Number.isFinite(wins) ? wins : 0, VERSUS_THRESHOLDS);
  }
  if (game === "rhythm") {
    const acc = input.bestScore;
    if (acc === null || acc === undefined || !Number.isFinite(acc)) return TIER_MAP.bronze;
    return tierByThresholds(acc, RHYTHM_THRESHOLDS);
  }
  if (TIME_GAMES.includes(game)) {
    const best = input.bestScore;
    if (best === null || best === undefined || !Number.isFinite(best)) return TIER_MAP.bronze;
    // bestScore は負の秒数。秒数 = -bestScore が小さいほど上。
    const sec = -best;
    const t = TIME_THRESHOLDS_SEC[game] ?? [60, 90, 120, 180, 300];
    // t は [master, diamond, platinum, gold, silver] (速い順)。
    if (sec <= t[0]) return TIER_MAP.master;
    if (sec <= t[1]) return TIER_MAP.diamond;
    if (sec <= t[2]) return TIER_MAP.platinum;
    if (sec <= t[3]) return TIER_MAP.gold;
    if (sec <= t[4]) return TIER_MAP.silver;
    return TIER_MAP.bronze;
  }
  const thresholds = SCORE_THRESHOLDS[game];
  if (!thresholds) return TIER_MAP.bronze;
  const best = input.bestScore;
  if (best === null || best === undefined || !Number.isFinite(best)) return TIER_MAP.bronze;
  return tierByThresholds(best, thresholds);
}

// ---- ランクの決まり方 (文字で分かるように) ----

/** このゲームでランクが上がる目安を短い日本語で返す。
 * 例: 対戦「勝利数 5・10・25・50・100勝でランクアップ」、
 * 2048「スコア 1000・3000・6000・10000・20000点でランクアップ」、
 * リズム「精度 80・90・95・98・99.5%でランクアップ」、
 * タイム系「タイム 300・180・120・90・60秒切りでランクアップ」
 * (速い順のしきい値を遅い順に並べ直している)。
 * しきい値テーブルが無いゲームは "" を返す (凡例を出さない)。 */
export function tierScaleText(game: GameKey): string {
  if (game === "fortnite") {
    return `勝利数 ${FORTNITE_THRESHOLDS.join("・")}勝でランクアップ`;
  }
  if (VERSUS_GAMES.includes(game)) {
    return `勝利数 ${VERSUS_THRESHOLDS.join("・")}勝でランクアップ`;
  }
  if (game === "rhythm") {
    const pct = RHYTHM_THRESHOLDS.map((v) => (v / 100).toFixed(v % 100 === 0 ? 0 : 1));
    return `精度 ${pct.join("・")}%でランクアップ`;
  }
  if (TIME_GAMES.includes(game)) {
    const t = TIME_THRESHOLDS_SEC[game] ?? [60, 90, 120, 180, 300];
    return `タイム ${[...t].reverse().join("・")}秒切りでランクアップ`;
  }
  if (game === "clicker") {
    const t = SCORE_THRESHOLDS.clicker ?? [];
    return `コイン ${t.map((v) => compactCoins(v)).join("・")}でランクアップ`;
  }
  const thresholds = SCORE_THRESHOLDS[game];
  if (!thresholds) return "";
  return `スコア ${thresholds.map((v) => v.toLocaleString()).join("・")}点でランクアップ`;
}

// ---- シーズン (週) ----

/** サーバー側 startOfWeek / rankWatch.mondayKeyJST と同じ定義:
 * JST での月曜 0:00 を YYYY-MM-DD で返す。 */
export function mondayKeyJST(d: Date = new Date()): string {
  const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
  const jst = new Date(d.getTime() + JST_OFFSET_MS);
  const day = (jst.getUTCDay() + 6) % 7; // 月曜始まり
  const monday = new Date(Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth(), jst.getUTCDate() - day, 0, 0, 0, 0));
  const m = String(monday.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(monday.getUTCDate()).padStart(2, "0");
  return `${monday.getUTCFullYear()}-${m}-${dd}`;
}

/** ISO 8601 の週番号 (その週の木曜日の属する年で数える)。
 * monday は UTC 0:00 の月曜日の日付 (時刻部分は使わないこと)。
 * JST 月曜 0:00 の瞬間 (= UTC 前日 15:00) を渡すと、firstMonday
 * (UTC 0:00) との差が 9 時間分ずれて floor で 1 週少なくなるため、
 * 呼び出し側で必ず UTC 0:00 の日付に直してから渡すこと。 */
function isoWeekNumber(monday: Date): { year: number; week: number } {
  const thursday = new Date(monday.getTime() + 3 * 24 * 60 * 60 * 1000);
  const year = thursday.getUTCFullYear();
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const jan4Day = (jan4.getUTCDay() + 6) % 7; // 月曜始まり
  const firstMonday = new Date(jan4.getTime() - jan4Day * 24 * 60 * 60 * 1000);
  const week = Math.floor((monday.getTime() - firstMonday.getTime()) / (7 * 24 * 60 * 60 * 1000)) + 1;
  return { year, week };
}

/** 今週のシーズン情報。週シーズンは月曜 0:00 JST 始まり。
 * id は月曜日の YYYY-MM-DD (mondayKeyJST と同じ)。
 * label は例「2026年 第48週」。endsAt は翌週月曜 0:00 JST の瞬間。 */
export function seasonInfo(now: Date = new Date()): { id: string; label: string; endsAt: Date } {
  const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
  const id = mondayKeyJST(now);
  const [y, m, d] = id.split("-").map(Number);
  const mondayUtcMs = Date.UTC(y, m - 1, d, 0, 0, 0, 0) - JST_OFFSET_MS;
  // 週番号は日付だけで計算する。JST 月曜 0:00 の瞬間 (= UTC 前日 15:00)
  // をそのまま isoWeekNumber に渡すと、firstMonday (UTC 0:00) との
  // 週差が 9 時間分ずれて floor で 1 週少なくなり、年明けは第 0 週に
  // なる (2026-11-26 発覚のバグ)。UTC 0:00 の月曜日を渡すこと。
  // endsAt は従来通り JST 月曜 0:00 の瞬間 (翌週分)。
  const { year, week } = isoWeekNumber(new Date(Date.UTC(y, m - 1, d, 0, 0, 0, 0)));
  return {
    id,
    label: `${year}年 第${week}週`,
    endsAt: new Date(mondayUtcMs + 7 * 24 * 60 * 60 * 1000),
  };
}

/** 残り時間の短い日本語表示。「あと2日3時間」「あと5時間20分」
 * 「あと45分」「あと30秒」。0 以下のときは「まもなく終了」。 */
export function formatCountdown(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "まもなく終了";
  const totalSec = Math.floor(ms / 1000);
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  if (days >= 1) return `あと${days}日${hours}時間`;
  if (hours >= 1) return `あと${hours}時間${minutes}分`;
  if (minutes >= 1) return `あと${minutes}分`;
  return `あと${seconds}秒`;
}

// ---- 順位差テキスト ----

/** クリッカーのコイン数の短い表記 (Leaderboard の formatBestScore と同じ単位)。 */
function compactCoins(n: number): string {
  const units = ["", "K", "M", "B", "T", "Qa", "Qi", "Sx", "Sp", "Oc", "No", "Dc", "Ud", "Dd", "Td"];
  if (n < 1000) return `${Math.floor(n).toLocaleString()}`;
  const idx = Math.floor(Math.log10(n) / 3);
  if (idx >= units.length) return n.toExponential(2);
  return `${(n / Math.pow(10, idx * 3)).toFixed(2)}${units[idx]}`;
}

function formatSecondsGap(sec: number): string {
  if (sec >= 60) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return s === 0 ? `あと${m}分` : `あと${m}分${s}秒`;
  }
  return `あと${sec}秒`;
}

/**
 * 1 つ上の順位の人との差。「あと3勝」「あと120点」「あと10秒」
 * 「あと0.50%」のように返す。
 * - 対戦ゲーム (fortnite 含む): 引数は勝利数。
 * - タイム系: 引数は bestScore (負の秒数)。差は秒数で返す。
 * - リズム: 引数は精度 0〜10000。差は % で返す。
 * - クリッカー: 引数はコイン数。差は短い単位付きで返す。
 * - その他ソロ: 引数はベストスコア。差は点で返す。
 * どちらかが null / 計算できない (差が 0 以下 = 既に上) ときは null。
 */
export function scoreGapText(game: GameKey, myBest: number | null, aboveBest: number | null): string | null {
  if (myBest === null || myBest === undefined || aboveBest === null || aboveBest === undefined) return null;
  if (!Number.isFinite(myBest) || !Number.isFinite(aboveBest)) return null;
  // 保存値が大きいほど良いゲーム (タイム系は負の秒数なので -90 > -120 で
  // 速い方が大きい) はすべて above - my が差になる。対戦の勝利数も同じ。
  const diff = aboveBest - myBest;
  if (diff <= 0) return null;
  if (VERSUS_GAMES.includes(game) || game === "fortnite") return `あと${diff}勝`;
  if (TIME_GAMES.includes(game)) return formatSecondsGap(diff);
  if (game === "rhythm") return `あと${(diff / 100).toFixed(2)}%`;
  if (game === "clicker") return `あと${compactCoins(diff)}コイン`;
  return `あと${diff.toLocaleString()}点`;
}

// ---- 前週比 ----

/**
 * 前週の順位と今週の順位の差。「前週比 ▲2」(上がった)、「前週比 ▽1」
 * (下がった)、変わらなければ「前週比 ±0」。up は上がったとき true。
 * どちらかが null / 圏外 (0 以下) のときは null (初登場・圏外は表示しない)。
 */
export function prevWeekDelta(
  prevRank: number | null,
  curRank: number | null,
): { text: string; up: boolean } | null {
  if (prevRank === null || prevRank === undefined || curRank === null || curRank === undefined) return null;
  if (!Number.isFinite(prevRank) || !Number.isFinite(curRank)) return null;
  if (prevRank <= 0 || curRank <= 0) return null;
  const diff = prevRank - curRank; // 正 = 順位が上がった (数字が減った)
  if (diff > 0) return { text: `前週比 ▲${diff}`, up: true };
  if (diff < 0) return { text: `前週比 ▽${-diff}`, up: false };
  return { text: "前週比 ±0", up: false };
}
