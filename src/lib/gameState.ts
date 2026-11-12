// 伝言ゲーム (Gartic Phone 風・Normal モードのみ) の共有ルール。
// server.js (CommonJS) からは import できないため、server.js 側には同じ規則を
// JS で再実装してある。規則を変更する場合は両方を同時に変更すること。
// (このファイルは REST ルートとクライアントが使う。)
//
// # 進行ルール (監査 §8.3 の注記「stepIndex が偶数なら絵」は step 0 がお題=文である
// # ことと矛盾するため、ここで明確に定義し直す)
// - 開始時のプレイヤー順序 order (joinedAt 昇順。ホストが先頭) を固定する。N = 人数。
// - チェーンは N 本。チェーン c の起点 (origin) は order[c]。
// - 全ステップ数は N。ステップ s (0-based) の種類:
// s = 0 → お題 (文, kind="prompt")
// s が奇数 → 絵 (kind="drawing")
// s が偶数 (>=2) → 推測文 (kind="prompt" として保存)
// - ステップ s で order[p] のプレイヤーが担当するチェーンは (p - s + N) % N。
// 毎ステップ、担当チェーンが 1 つずつずれる。s=0 では自分のチェーンにお題を書く。
// - 担当する課題の元ネタは、同じチェーンの 1 つ前のステップ (s-1) の成果物。
// 絵を描く人には文だけ、推測文を書く人には絵だけを見せる (元のお題は見せない)。
// - ステップは「在籍中 (leftAt なし) の担当者全員が提出」か、タイマー切れで閉じる。
// 未提出・離脱者の分は GameStep が無いまま次へ進む (チェーンは止めない)。
// - 最終ステップが閉じたら status=reveal。発表はチェーンごとに
// お題 → 絵 → 推測文 → 絵 … を並べる。欠けたステップは「(未提出)」「(離脱)」で表示する。

export const GAME_DEFAULT_ROUND_LENGTH = 60;
export const GAME_DEFAULT_MAX_PLAYERS = 10;
export const GAME_MIN_PLAYERS = 2;
export const GAME_MAX_PLAYERS = 30;
export const GAME_ROUND_LENGTHS = [30, 60, 90] as const;
export const GAME_ACTIVE_STATUSES = ["prompt", "drawing", "guessing"] as const;
export const GAME_TEXT_MAX = 140;

export type GameStepKind = "prompt" | "drawing" | "guessing";

/** ステップ s の種類。status 文字列 ("prompt" | "drawing" | "guessing") と一致する。 */
export function gameStepKind(stepIndex: number): GameStepKind {
if (stepIndex === 0) return "prompt";
return stepIndex % 2 === 1? "drawing": "guessing";
}

/** GameStep.kind ("prompt" | "drawing")。推測文は prompt として保存する。 */
export function gameStepDbKind(stepIndex: number): "prompt" | "drawing" {
return gameStepKind(stepIndex) === "drawing"? "drawing": "prompt";
}

/**
* ステップ s で order[p] のプレイヤーが担当するチェーンの index。
* 逆に、チェーン c のステップ s の担当者は order[(c + s) % N]。
*/
export function gameChainIndexForPlayer(playerIndex: number, stepIndex: number, totalPlayers: number): number {
return (((playerIndex - stepIndex) % totalPlayers) + totalPlayers) % totalPlayers;
}

export function gameAssigneeIndexForChain(chainIndex: number, stepIndex: number, totalPlayers: number): number {
return (chainIndex + stepIndex) % totalPlayers;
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
* 発表 (reveal / finished) 用にチェーンとステップを組み立てる。
* 欠けたステップは missing として残し、担当者が離脱済みなら理由を「離脱」にする。
*/
export function buildGameChainViews(
chains: Array<{ id: string; position: number; originUserId: string; steps: Array<{ stepIndex: number; kind: string; authorId: string; text: string | null; imageUrl: string | null}>}>,
order: Array<{ userId: string; leftAt: Date | string | null}>,
authorNames: Map<string, string>,
totalSteps: number,
): GameChainView[] {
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
authorId: step.authorId,
authorName: authorNames.get(step.authorId)?? null,
text: step.text,
imageUrl: step.imageUrl,
missing: false,
missingReason: null,
});
} else {
const assignee = order[gameAssigneeIndexForChain(chain.position, s, order.length)];
const left =!!assignee?.leftAt;
steps.push({
stepIndex: s,
kind: gameStepDbKind(s),
authorId: assignee?.userId?? null,
authorName: assignee? authorNames.get(assignee.userId)?? null: null,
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
originUserId: chain.originUserId,
originName: authorNames.get(chain.originUserId)?? null,
steps,
};
});
}
