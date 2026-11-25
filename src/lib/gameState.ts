// 伝言ゲーム (Gartic Phone 風) の共有ルール。
// server.js (CommonJS) からは import できないため、server.js 側には同じ規則を
// JS で再実装してある。規則を変更する場合は両方を同時に変更すること。
// (このファイルは REST ルートとクライアントが使う。)
//
// # 進行ルール (監査 §8.3 の注記「stepIndex が偶数なら絵」は step 0 がお題=文である
// # ことと矛盾するため、ここで明確に定義し直す)
// - 開始時のプレイヤー順序 order (joinedAt 昇順。ホストが先頭) を固定する。N = 人数。
// - チェーンは N 本。チェーン c の起点 (origin) は order[c]。
// - 全ステップ数は N。ステップ s (0-based) の種類 (Normal / Secret / Score):
// s = 0 → お題 (文, kind="prompt")
// s が奇数 → 絵 (kind="drawing")
// s が偶数 (>=2) → 推測文 (kind="prompt" として保存)
// - Knock-Off モード (G-07): s=0 → 絵 (自由に描く。カスタムお題があればその1件が描くお題になる)、
// s=1 → 絵 (別チェーンの s=0 の絵を模写する。元ネタは1つ前のチェーン)、s>=2 は通常の交互進行。
// - ステップ s で order[p] のプレイヤーが担当するチェーンは (p - s + N) % N。
// 毎ステップ、担当チェーンが 1 つずつずれる。s=0 では自分のチェーンにお題を書く。
// - 担当する課題の元ネタは、同じチェーンの 1 つ前のステップ (s-1) の成果物。
// 絵を描く人には文だけ、推測文を書く人には絵だけを見せる (元のお題は見せない)。
// Knock-Off の s=1 だけ例外で、1つ前のチェーンの s=0 の絵が元ネタになる。
// - ステップは「在籍中 (leftAt なし) の担当者全員が提出」か、タイマー切れで閉じる。
// 未提出・離脱者の分は GameStep が無いまま次へ進む (チェーンは止めない)。
// - 最終ステップが閉じたら status=reveal。発表はチェーンごとに
// お題 → 絵 → 推測文 → 絵 … を並べる。欠けたステップは「(未提出)」「(離脱)」で表示する。
// - カスタムお題 (G-02): Normal / Secret / Score で customPrompts があれば、
// 開始時にチェーンごとに1件ずつ選び step 0 に入れておく (重複なし。足りなければ
// 固定リストで補う)。そのため開始直後の currentStep は 1 (絵) になる。
// Knock-Off では step 0 の描くお題としてチェーンごとに1件ずつ使う。
// - Secret モード (G-06): reveal の間は作者名・作者IDを隠し、チェーンの並び順も
// シャッフルする (決定的シャッフルで再送でも並びは変わらない)。終了 (finished)
// 後に REST で見る結果では作者を開示する。
// - Score モード (G-04): 最初のお題と最後の推測文の正規化レーベンシュタイン類似度
// (GameRevealModal の textSimilarity と同一) を 0〜100 点にし、順位を付ける。
// スコアは結果表示用で DB には保存しない。
// - フェーズ別タイマー (G-09): drawSeconds (絵)・guessSeconds (文) があれば
// その秒数を使い、なければ roundLength を使う。Speedrun は sanitize で
// 両方 15 秒に強制する (roundLength は 60 のまま)。
// - Sandwich (G-08): 総ステップ数 2N。開始時に 2N 本のチェーンを作り、
// position N〜2N-1 は空チェーンとして残る (表示時に除外する)。
// - Solo: 総ステップ数 6。開始時に 6 本のチェーンを作り、position 1〜5 は
// 空チェーンとして残る (表示時に除外する)。1 人が全ステップを担当する。
// - Crowd (G-12): Normal と同じ進行。開始には 9 人以上が必要。
// - Animation (G-05): 描画ステップで 3 フレーム描き、GameStep.text に
// JSON {"v":1,"frames":[...]} で保存する。発表でアニメーション再生する。
import { GARTIC_PROMPTS } from "./garticPrompts";

export const GAME_DEFAULT_ROUND_LENGTH = 60;
export const GAME_DEFAULT_MAX_PLAYERS = 10;
export const GAME_MIN_PLAYERS = 2;
export const GAME_MAX_PLAYERS = 30;
export const GAME_ROUND_LENGTHS = [30, 60, 90] as const;
export const GAME_ACTIVE_STATUSES = ["prompt", "drawing", "guessing"] as const;
export const GAME_TEXT_MAX = 140;

export type GameStepKind = "prompt" | "drawing" | "guessing";

// ---- モード (G-01) ----
export type GarticMode = "normal" | "secret" | "knockoff" | "score" | "sandwich" | "animation" | "speedrun" | "crowd" | "solo";
export const GARTIC_MODES: readonly GarticMode[] = ["normal", "secret", "knockoff", "score", "sandwich", "animation", "speedrun", "crowd", "solo"] as const;

/** Animation の描画ステップで描くフレーム数 (G-05)。 */
export const ANIMATION_FRAMES = 3;
/** Speedrun の固定秒数 (G-09)。描画・推測とも 15 秒。 */
export const SPEEDRUN_DRAW_SECONDS = 15;
export const SPEEDRUN_GUESS_SECONDS = 15;
/** Crowd の開始に必要な最少人数 (G-12)。 */
export const CROWD_MIN_PLAYERS = 9;
/** Solo の総ステップ数。 */
export const SOLO_STEPS = 6;

/** 未知・欠損値は "normal" に寄せる (旧クライアント・旧データの互換用)。 */
export function normalizeGarticMode(mode: unknown): GarticMode {
  return mode === "secret" || mode === "knockoff" || mode === "score" || mode === "sandwich" || mode === "animation" || mode === "speedrun" || mode === "crowd" || mode === "solo" ? mode : "normal";
}

/**
 * モードと人数から総ステップ数を決める。総ステップ数 = chains.length
 * (server.js の gameTotalStepsOf・gameApi.ts の gameTotalSteps はどちらも
 * chains.length を見る) のため、Sandwich / Solo は開始時に余分なチェーンを
 * 作ることで server.js の進行ループをそのまま動かす。
 */
export function gameTotalStepsFor(mode: GarticMode | string, playerCount: number): number {
  const m = normalizeGarticMode(mode);
  if (m === "sandwich") return 2 * playerCount;
  if (m === "solo") return SOLO_STEPS;
  return playerCount;
}

/** ステップ s の種類。status 文字列 ("prompt" | "drawing" | "guessing") と一致する。 */
export function gameStepKind(stepIndex: number, mode: GarticMode | string = "normal"): GameStepKind {
  if (normalizeGarticMode(mode) === "knockoff") {
    // G-07: s=0 は絵 (自由に描く)、s=1 は絵 (模写)。s>=2 は通常の交互進行。
    if (stepIndex === 0 || stepIndex === 1) return "drawing";
  }
  if (stepIndex === 0) return "prompt";
  return stepIndex % 2 === 1 ? "drawing" : "guessing";
}

/** GameStep.kind ("prompt" | "drawing")。推測文は prompt として保存する。 */
export function gameStepDbKind(stepIndex: number, mode: GarticMode | string = "normal"): "prompt" | "drawing" {
  return gameStepKind(stepIndex, mode) === "drawing" ? "drawing" : "prompt";
}

/**
 * ステップ s で order[p] のプレイヤーが担当するチェーンの index。
 * 逆に、チェーン c のステップ s の担当者は order[(c + s) % N]。
 * 回転の規則は全モード共通 (Knock-Off で変わるのは種類と元ネタのチェーンだけ)。
 */
export function gameChainIndexForPlayer(playerIndex: number, stepIndex: number, totalPlayers: number, _mode: GarticMode | string = "normal"): number {
  return (((playerIndex - stepIndex) % totalPlayers) + totalPlayers) % totalPlayers;
}

export function gameAssigneeIndexForChain(chainIndex: number, stepIndex: number, totalPlayers: number, _mode: GarticMode | string = "normal"): number {
  return (chainIndex + stepIndex) % totalPlayers;
}

/**
 * ステップ s の課題の元ネタがあるチェーンの index。
 * 通常は自分のチェーン。Knock-Off の s=1 だけ 1 つ前のチェーン
 * ((c - 1 + N) % N) の s=0 の絵を模写する (自分の絵の模写にならないよう)。
 */
export function gameSourceChainIndex(chainPosition: number, stepIndex: number, totalPlayers: number, mode: GarticMode | string = "normal"): number {
  if (normalizeGarticMode(mode) === "knockoff" && stepIndex === 1) {
    return (((chainPosition - 1) % totalPlayers) + totalPlayers) % totalPlayers;
  }
  return chainPosition;
}

// ---- カスタムお題 (G-02) ----

/** カスタムお題の生文字列 (改行区切り) を正規化: 空行除去・重複除去 (順序保持)・最大200件・1件140字まで。 */
export function parseCustomPrompts(raw: string | string[] | null | undefined): string[] {
  const lines = Array.isArray(raw)
    ? raw.flatMap((s) => String(s ?? "").split("\n"))
    : String(raw ?? "").split("\n");
  const seen = new Set<string>();
  const out: string[] = [];
  for (const line of lines) {
    const t = line.trim();
    if (!t || seen.has(t)) continue;
    seen.add(t);
    out.push(t.slice(0, GAME_TEXT_MAX));
    if (out.length >= 200) break;
  }
  return out;
}

/**
 * 1 ゲーム分のお題を count 件選ぶ。カスタムを入力順のまま先に使い、
 * 足りなければ固定リスト (シャッフル) で補う。重複なし。
 * rng を差し替えると決定的にできる (プローブ用。既定は Math.random)。
 */
export function pickGamePrompts(
  customRaw: string | string[] | null | undefined,
  count: number,
  rng: () => number = Math.random,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (p: string): boolean => {
    if (seen.has(p)) return false;
    seen.add(p);
    out.push(p);
    return true;
  };
  for (const p of parseCustomPrompts(customRaw)) {
    if (out.length >= count) return out;
    push(p);
  }
  if (out.length >= count) return out;
  const fixed = [...GARTIC_PROMPTS];
  for (let i = fixed.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = fixed[i];
    fixed[i] = fixed[j];
    fixed[j] = tmp;
  }
  for (const p of fixed) {
    if (out.length >= count) break;
    push(p);
  }
  return out;
}

// djb2 ハッシュ (server.js の JS 版と同一の値になること)。
function djb2Hash(key: string): number {
  let h = 5381;
  for (let i = 0; i < key.length; i++) h = ((h << 5) + h + key.charCodeAt(i)) >>> 0;
  return h;
}

/**
 * Knock-Off の s=0 で描くお題 (描く人への元ネタ文)。チェーンごとに決定的に決まる
 * (再接続・REST/ソケットで同一になる)。カスタムがあればカスタムから、なければ固定リストから。
 * チェーン間で重複しないよう、0〜chainPosition まで順に割り当てて決める。
 */
export function knockoffSubjectForChain(
  gameId: string,
  chainPosition: number,
  totalChains: number,
  customRaw: string | string[] | null | undefined,
): string {
  const custom = parseCustomPrompts(customRaw);
  const pool = custom.length > 0 ? custom : GARTIC_PROMPTS;
  const used = new Set<number>();
  let picked = pool[0];
  for (let c = 0; c <= chainPosition; c++) {
    let idx = djb2Hash(`${gameId}:${c}`) % pool.length;
    // プールよりチェーンが多い場合は重複を許す (無限ループ防止)。
    if (used.size < pool.length) {
      while (used.has(idx)) idx = (idx + 1) % pool.length;
    }
    used.add(idx);
    if (c === chainPosition) picked = pool[idx];
  }
  return picked;
}

// ---- フェーズ別タイマー (G-09) ----

export type GamePhaseSeconds = {
  roundLength: number;
  drawSeconds?: number | null;
  guessSeconds?: number | null;
};

/** ステップ s の秒数。絵なら drawSeconds、文 (お題・推測) なら guessSeconds。未指定なら roundLength。 */
export function gameStepSeconds(game: GamePhaseSeconds, stepIndex: number, mode: GarticMode | string = "normal"): number {
  const kind = gameStepKind(stepIndex, mode);
  const raw = kind === "drawing" ? (game.drawSeconds ?? game.roundLength) : (game.guessSeconds ?? game.roundLength);
  const n = Number(raw);
  if (!Number.isFinite(n)) return game.roundLength;
  return Math.min(300, Math.max(10, Math.floor(n)));
}

/** 作成 payload (REST / ソケット共通) のモード系フィールドを消毒する。
 * Speedrun は描画・推測とも 15 秒に強制する (ホスト指定値は無視)。 */
export function sanitizeGameCreateOptions(body: any): {
  mode: GarticMode;
  customPrompts: string;
  drawSeconds: number | null;
  guessSeconds: number | null;
} {
  const sec = (v: unknown): number | null => {
    if (typeof v !== "number" || !Number.isFinite(v)) return null;
    return Math.min(300, Math.max(10, Math.floor(v)));
  };
  const mode = normalizeGarticMode(body?.mode);
  if (mode === "speedrun") {
    return {
      mode,
      customPrompts: parseCustomPrompts(typeof body?.customPrompts === "string" ? body.customPrompts : "").join("\n"),
      drawSeconds: SPEEDRUN_DRAW_SECONDS,
      guessSeconds: SPEEDRUN_GUESS_SECONDS,
    };
  }
  return {
    mode,
    customPrompts: parseCustomPrompts(typeof body?.customPrompts === "string" ? body.customPrompts : "").join("\n"),
    drawSeconds: sec(body?.drawSeconds),
    guessSeconds: sec(body?.guessSeconds),
  };
}

// ---- 開始プラン (ソケット開始・REST 開始で共通) ----

export type GameStartPlan = {
  status: string;
  currentStep: number;
  stepEndsAt: Date;
  /** 開始時に作るチェーン数。sandwich → 2*playerCount、solo → 6、それ以外 → playerCount。 */
  chainCount: number;
  /** Normal / Secret / Score + カスタムお題のときだけ: 各チェーンの step 0 に入れるお題 (position 順)。 */
  prefillPrompts: string[] | null;
};

/**
 * 開始時の status・currentStep・締め切りと、カスタムお題の事前配布を決める。
 * カスタムお題がある Normal / Secret / Score は step 0 を埋めて currentStep=1 (絵) から始める。
 * Knock-Off は step 0 (絵) から始める (描くお題は knockoffSubjectForChain で決まる)。
 * prefillPrompts の件数は playerCount のまま (Sandwich でも N 件。Solo は 1 件)。
 */
export function buildGameStartPlan(
  game: { mode?: string | null; customPrompts?: string | null; roundLength: number; drawSeconds?: number | null; guessSeconds?: number | null },
  playerCount: number,
  now: number = Date.now(),
): GameStartPlan {
  const mode = normalizeGarticMode(game.mode);
  const custom = parseCustomPrompts(game.customPrompts);
  const chainCount = gameTotalStepsFor(mode, playerCount);
  // Solo は 1 人でもカスタムお題の事前配布をする (prefill 1 件)。
  if (mode !== "knockoff" && custom.length > 0 && (playerCount >= 2 || mode === "solo")) {
    const step = 1;
    return {
      status: gameStepKind(step, mode),
      currentStep: step,
      stepEndsAt: new Date(now + gameStepSeconds(game, step, mode) * 1000),
      chainCount,
      prefillPrompts: pickGamePrompts(custom, playerCount),
    };
  }
  const step = 0;
  return {
    status: gameStepKind(step, mode),
    currentStep: step,
    stepEndsAt: new Date(now + gameStepSeconds(game, step, mode) * 1000),
    chainCount,
    prefillPrompts: null,
  };
}

// ---- アニメーション (G-05) ----

/**
 * Animation の描画フレーム (画像 URL の配列) を GameStep.text 用の JSON にする。
 * 描画ステップの text は通常 null (Knock-Off s=0 だけ描くお題が入る) なので衝突しない。
 */
export function encodeAnimationFrames(urls: string[]): string {
  return JSON.stringify({ v: 1, frames: urls });
}

/**
 * GameStep.text から Animation のフレーム URL 配列を取り出す。
 * JSON でない・形式が違う場合は null (通常の描画ステップの text は null なので null になる)。
 */
export function parseAnimationFrames(text: string | null): string[] | null {
  if (typeof text !== "string" || !text) return null;
  try {
    const parsed = JSON.parse(text) as unknown;
    if (typeof parsed !== "object" || parsed === null) return null;
    const obj = parsed as { v?: unknown; frames?: unknown };
    if (obj.v !== 1 || !Array.isArray(obj.frames)) return null;
    if (!obj.frames.every((f) => typeof f === "string")) return null;
    return [...(obj.frames as string[])];
  } catch {
    return null;
  }
}

// ---- スコア (G-04) ----

/** 空白を除いた正規化レーベンシュタイン類似度 (GameRevealModal の textSimilarity と同一)。 */
export function textSimilarity(a: string, b: string): number {
  const s = a.replace(/\s+/g, "");
  const t = b.replace(/\s+/g, "");
  if (s === t) return 1;
  if (s.length === 0 || t.length === 0) return 0;
  const dp: number[] = Array.from({ length: t.length + 1 }, (_, j) => j);
  for (let i = 1; i <= s.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= t.length; j++) {
      const cur = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (s[i - 1] === t[j - 1] ? 0 : 1));
      prev = cur;
    }
  }
  return 1 - dp[t.length] / Math.max(s.length, t.length);
}

export type GarticChainScore = {
  chainId: string;
  position: number;
  /** 0〜100。最初のお題か最後の推測文が無いチェーン (2人の場合の絵終わり等) は null。 */
  score: number | null;
  /** 同点は同順位 (1,2,2,4 の競技順位)。score が null なら null。 */
  rank: number | null;
  firstPrompt: string | null;
  lastGuess: string | null;
};

/**
 * 各チェーンのスコアと順位を計算する (結果表示用。DB には保存しない)。
 * 最初のお題 (step 0 の文。Knock-Off では描くお題) と最後の推測文
 * (step>=2 の prompt で最後のもの) の類似度を 0〜100 点にする。
 */
export function computeGarticScores(
  chains: Array<{ chainId: string; position: number; steps: Array<{ stepIndex: number; kind: string; text: string | null }> }>,
): GarticChainScore[] {
  const rows: GarticChainScore[] = chains.map((chain) => {
    const first = chain.steps.find((s) => s.stepIndex === 0)?.text ?? null;
    const textSteps = chain.steps.filter((s) => s.kind === "prompt" && s.stepIndex >= 2 && s.text);
    const last = textSteps.length > 0 ? textSteps[textSteps.length - 1].text : null;
    const score = first && last ? Math.round(textSimilarity(first, last) * 100) : null;
    return { chainId: chain.chainId, position: chain.position, score, rank: null, firstPrompt: first, lastGuess: last };
  });
  const scored = rows.filter((r) => r.score !== null).sort((a, b) => (b.score as number) - (a.score as number));
  let prevScore: number | null = null;
  let prevRank = 0;
  scored.forEach((r, i) => {
    if (prevScore !== null && r.score === prevScore) {
      r.rank = prevRank;
    } else {
      r.rank = i + 1;
      prevRank = i + 1;
      prevScore = r.score;
    }
  });
  return rows.sort((a, b) => a.position - b.position);
}

// ---- シークレット (G-06) ----

/** FNV-1a ハッシュ (決定的シャッフル・server.js の JS 版と同一)。 */
export function hashStringSeed(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** 決定的シャッフル (mulberry32)。同じ seed 文字列ならいつも同じ並びになる (再送でも変わらない)。 */
export function shuffleWithSeed<T>(arr: readonly T[], seedStr: string): T[] {
  const out = [...arr];
  let seed = hashStringSeed(seedStr);
  const rnd = (): number => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

export type GamePlayerInfo = {
userId: string;
displayName: string;
username: string;
avatarUrl: string | null;
isHost: boolean;
joinedAt: string;
leftAt: string | null;
};

export type GameAssignment = {
chainId: string;
chainPosition: number;
stepIndex: number;
kind: GameStepKind;
/** 絵を描く人への元ネタ (文)。推測文を書く人・お題ステップでは null。 */
sourceText: string | null;
/** 推測文を書く人への元ネタ (絵の URL)。それ以外では null。 */
sourceImageUrl: string | null;
/** 元ネタがあるチェーンの position (Knock-Off の模写では自分のチェーンと違う)。 */
sourceChainPosition: number | null;
/** Knock-Off の s=1 の模写ステップかどうか。 */
isCopyStep: boolean;
/** Animation の推測文ステップで、元ネタの絵の全フレーム (GameStep.text の JSON から復元)。それ以外では null。 */
frames?: string[] | null;
submitted: boolean;
};

// 注意: 目印の文字は全角の 【 】 である。目印の形は「【game:<id>】」。
// (初版の write 時にこのリテラルが除去される問題があった。編集時は除去されていない
// ことを確認すること。)
export function gameInviteMarker(gameId: string): string {
  return "【game:" + gameId + "】";
}

const GAME_MARKER_RE = /【game:([A-Za-z0-9]+)】/;

/** システムメッセージの content からゲーム ID を抜く。なければ null。 */
export function extractGameIdFromContent(content: string | null | undefined): string | null {
if (!content) return null;
const m = content.match(GAME_MARKER_RE);
return m? m[1]: null;
}

/** 表示用に content から目印を取り除く。 */
export function stripGameMarker(content: string): string {
return content.replace(GAME_MARKER_RE, "").trim();
}

// ---- REST / ソケット共通の state 整形 ----

export type GameStepView = {
stepIndex: number;
kind: "prompt" | "drawing";
authorId: string | null;
authorName: string | null;
text: string | null;
imageUrl: string | null;
/** GameStep が無い (未提出・離脱でスキップされた) 場合に立つ。 */
missing: boolean;
/** missing の場合の表示 ("未提出" | "離脱")。 */
missingReason: "未提出" | "離脱" | null;
};

export type GameChainView = {
chainId: string;
position: number;
originUserId: string;
originName: string | null;
steps: GameStepView[];
};

/**
 * Sandwich / Solo の「空チェーン」かどうか。全ステップが missing
 * (未提出・離脱で GameStep が無い) なら true。表示時に除外するための判定。
 * 1 つでも提出済みステップがあれば false。
 */
export function gameChainViewIsEmpty(view: GameChainView): boolean {
  return view.steps.length > 0 && view.steps.every((s) => s.missing);
};

/**
* 発表 (reveal / finished) 用にチェーンとステップを組み立てる。
* 欠けたステップは missing として残し、担当者が離脱済みなら理由を「離脱」にする。
* opts.hideAuthors が真 (Secret モードの発表中) なら作者ID・作者名・起点名を null にする。
*/
export function buildGameChainViews(
chains: Array<{ id: string; position: number; originUserId: string; steps: Array<{ stepIndex: number; kind: string; authorId: string; text: string | null; imageUrl: string | null}>}>,
order: Array<{ userId: string; leftAt: Date | string | null}>,
authorNames: Map<string, string>,
totalSteps: number,
opts?: { hideAuthors?: boolean; mode?: GarticMode | string },
): GameChainView[] {
const hideAuthors = !!opts?.hideAuthors;
const mode = normalizeGarticMode(opts?.mode);
const sorted = [...chains].sort((a, b) => a.position - b.position);
return sorted.map((chain) => {
const byIndex = new Map(chain.steps.map((s) => [s.stepIndex, s]));
const steps: GameStepView[] = [];
for (let s = 0; s < totalSteps; s++) {
const step = byIndex.get(s);
if (step) {
steps.push({
stepIndex: s,
kind: step.kind === "drawing"? "drawing": "prompt",
authorId: hideAuthors ? null : step.authorId,
authorName: hideAuthors ? null : (authorNames.get(step.authorId)?? null),
text: step.text,
imageUrl: step.imageUrl,
missing: false,
missingReason: null,
});
} else {
const assignee = order[gameAssigneeIndexForChain(chain.position, s, order.length, mode)];
const left =!!assignee?.leftAt;
steps.push({
stepIndex: s,
kind: gameStepDbKind(s, mode),
authorId: hideAuthors ? null : (assignee?.userId?? null),
authorName: hideAuthors ? null : (assignee? authorNames.get(assignee.userId)?? null: null),
text: null,
imageUrl: null,
missing: true,
missingReason: left? "離脱": "未提出",
});
}
}
return {
chainId: chain.id,
position: chain.position,
originUserId: hideAuthors ? "" : chain.originUserId,
originName: hideAuthors ? null : (authorNames.get(chain.originUserId)?? null),
steps,
};
});
}
