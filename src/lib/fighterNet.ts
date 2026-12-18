// スマッシュ対戦 オンラインのソケット通信層。
// サーバー権威の設計:
// - クライアントは自分の入力だけを送る (60Hz)。
// - サーバーが 120Hz でエンジンを回し、30Hz でスナップショットを送る。
// - クライアントは受け取った最新のスナップショットをそのまま描画する。
//   (ロールバックネットコード無し。遅延があると表示が少し遅れるが、
//   判定は常にサーバー側なので両者のズレは生じない)
"use client";
import { getSocket } from "@/lib/socket";
import { getIceServers } from "@/lib/iceServers";
import { callAudioConstraints, getUserMediaWithSavedMicFallback } from "@/lib/callDevices";
import type { CustomSmashOptions, FighterInput, MatchState } from "@/lib/fighterEngine";
import type { CharacterId } from "@/lib/fighterCharacters";
import { restoreSparseState } from "@/lib/fighterSparse";
// オンライン軽量化 (2026-12-15): 補間バッファ + 回線計測 (fighterPredict/fighterPerf)。
import { SnapshotBuffer, advanceOneWayCorrectionMs, estimateInputTick, oneWayCorrectionTargetMs, type SnapshotSample } from "@/lib/fighterPredict";
import {
  getFighterPerf, perfRecordInputSend, perfRecordInputSkip, perfRecordNetStats,
  perfRecordSnapshot, perfRecordSnapshotDrop, resetFighterPerf,
  type FighterPerfSnapshot,
} from "@/lib/fighterPerf";

/** ONL-NEW-18: オンライン対戦のプロトコルバージョン。サーバーはこれを見て
    古いクライアントを弾く・警告する (サーバー側の対応が必要)。上げるのは
    通信仕様が変わるときだけ。 */
export const FIGHTER_PROTOCOL_VERSION = 1;

/** V-2417-NEW1: オンラインのポーズ (本家スマブラSP「Rules」Ultimate・Advanced の
 * Pausing。バトルアリーナ型の部屋主ルールとして実装する)。
 * - ポーズ要求は入力フラグとして送る (fighter:input の bits のビット12/13)。
 *   サーバーは入力を適用するティック境界で試合を止め、両クライアントへ
 *   fighter:paused { tick } を送る。両者が同じティックで止まる。
 * - ビット12/13 を使う理由: ビット10/11 は N-2207-TAUNTDIR (挑発の方向
 *   「上」/「下」) が既に使っているため、ポーズに流用すると上アピールの
 *   たびに試合がポーズしてしまう。サーバーは生の bits (マスク前) から
 *   読む設計のため、0xfff マスクの外のビットでも届く。旧サーバーは
 *   0xfff で落とすため無視される (安全なフォールバック。要求は
 *   2.5 秒でタイムアウトする)。
 * - サーバー側の対応 (状態機械・自動再開・ルール保存・拒否通知) が必要。
 *   正確な差分は親への申し送り (pause-probe-2026-11-24/HANDOFF-server.md) を参照。
 * - ポーズ中のメニュー操作 (カメラ・技表) はローカルUIのみ。再開と Quit
 *   だけが共有状態を変える。Quit は既存の fighter:leave (放棄) と同じ。 */
export const FIGHTER_PAUSE_BIT = 4096; // bits のビット12 (pause 要求)
export const FIGHTER_RESUME_BIT = 8192; // bits のビット13 (resume 要求)

/** V-2417-NEW1: サーバーからのポーズ確定通知。tick = 両クライアント共通の
 * 停止境界 (サーバーの simTick)。untilMs = 自動再開の期限 (epoch ms)。 */
export type FighterPauseInfo = {
  matchId: string;
  /** ポーズしたスロット (1 or 2) */
  by: number;
  /** ポーズが確定したサーバーティック */
  tick: number;
  /** 自動再開の期限 (epoch ms)。サーバーが送らない場合は undefined */
  untilMs?: number;
  /** ポーズした側のこの試合の残りポーズ回数 (サーバーが送る場合のみ) */
  pausesLeft?: number;
};

/** V-2417-NEW1: サーバーからの再開通知。tick = 再開するティック
 * (ポーズした時点と同じ)。auto = 自動再開 (上限到達) のとき true。 */
export type FighterResumeInfo = {
  matchId: string;
  tick: number;
  /** 再開を要求したスロット (自動再開のときは undefined) */
  by?: number;
  auto?: boolean;
  /** O-NEW216: ユーザーポーズは解けたが切断ポーズで試合は止まったまま */
  stillPaused?: boolean;
};

/** V-2417-NEW1: サーバーからのポーズ拒否通知。 */
export type FighterPauseRejectedInfo = {
  matchId: string;
  /** "final-smash" (切り札発動中) | "no-stocks" (全ストック喪失) |
   *  "pausing-off" (部屋のルールで禁止) | "countdown" (カウントダウン中) |
   *  "limit" (回数・時間の上限) | "not-fighting" (対戦中ではない) */
  reason: string;
};

/** N-STAGEFORM: クイックプレイのステージ形式の希望。
 * "random" = 希望なし / "nogimmick" = ギミックなし (動く足場を静止) /
 * "omega" = 終点化 / "battlefield" = 戦場化 /
 * "smallbattle" = 小戦場 (N-STAGEFORM-SB: ステージ自体があるため対応)。
 * サーバーの fighterSanitizeStageForm と同じ値域。 */
export type FighterStageForm = "random" | "nogimmick" | "omega" | "battlefield" | "smallbattle";

/** N-HOSTSTAGE: アリーナのステージ種別 (本家: ホストはステージそのものではなく
 * 種別だけを選ぶ)。サーバーの fighterSanitizeStageMode と同じ値域。
 * "choice" = 各参加者が自分のステージを選ぶ / "random" = ランダム /
 * "random-bf" = 戦場化ランダム / "random-omega" = 終点化ランダム /
 * "random-bf-omega" = 戦場化・終点化のどちらかでランダム
 * (本家「Battlefield & Ω」に相当。既存のため新設しない)。
 * R-1906-NEW6: "in-order" = 決まった順番で回す / "take-turns" = P1 から
 * 交代で選ぶ (参加者の希望を参加順に交代で使う)。
 * S-2911-NEW284: "loser" = 敗者が選ぶ (ローカル連戦のみ。オンラインの
 * 選択肢には出さず、サーバーも未知値としてランダムへ丸める)。 */
export type FighterStageMode = "choice" | "random" | "random-bf" | "random-omega" | "random-bf-omega" | "in-order" | "take-turns" | "loser";

/** O-NEW109: プレイヤー別の操作設定 (タップジャンプ・スティック感度・
 * A+Bスマッシュ)。参加・クイックプレイ・待機列の全経路で各自の設定を送る。 */
export type FighterCtlSettings = { tapJump?: boolean; stickSensitivity?: number; abSmash?: boolean };

/** O-NEW109: 操作設定を payload へ載せる共通処理 (許可値だけ送る)。 */
function applyCtlToPayload(payload: Record<string, unknown>, ctl?: FighterCtlSettings) {
  if (!ctl) return;
  if (typeof ctl.tapJump === "boolean") payload.tapJump = ctl.tapJump;
  if (ctl.stickSensitivity === 0.5 || ctl.stickSensitivity === 1 || ctl.stickSensitivity === 1.5) payload.stickSensitivity = ctl.stickSensitivity;
  if (typeof ctl.abSmash === "boolean") payload.abSmash = ctl.abSmash;
}

/** N-FFA-UI: ロビーの参加者一覧 (サーバーが fighter:lobby で送る)。
 * players はスロット順 (空きは null)。maxPlayers は最大人数
 * (アリーナ総人数の上限。O-NEW105)。
 * stageMode / teamMode は部屋のルール (待機中の表示用)。 */
export type FighterLobbyInfo = {
  matchId: string;
  /** O-NEW111: team はチーム色 (0=赤/1=青、-1=なし。ロビーのバッジ用)。 */
  players: ({ slot: number; name: string; userId?: string; team?: number } | null)[];
  maxPlayers: number;
  stageMode?: FighterStageMode;
  teamMode?: boolean;
  /** N-TEAM-ATK: 味方攻撃が ON か (サーバーが fighter:lobby に載せる)。 */
  teamAttack?: boolean;
  /** S-2911-NEW219 段階B: 体力制・FSメーター (fighter:lobby に載る)。 */
  staminaHp?: number;
  fsMeterOn?: boolean;
  launchRate?: number;
  hazardsOn?: boolean;
  /** N-ARENA: 観戦者数 (サーバーが fighter:lobby に任意で載せる)。 */
  spectatorCount?: number;
  /** O-NEW121: 観戦者一覧 (サーバーが fighter:lobby に {userId, name} で載せる。
   * 旧サーバーの名前文字列も受ける。キックには userId が要るため捨てない)。 */
  spectators?: (string | FighterSpectatorEntry)[];
  /** O-NEW121: 観戦待ち (次試合から観戦) の一覧。 */
  pendingSpectators?: FighterSpectatorEntry[];
};

/** N-ARENA: 専用部屋 (バトルアリーナ) のルール。fighter:create の拡張
 * (arena: true) と fighter:spectate / fighter:arena-info の ack で使う。
 * stocks 1〜99・timeLimit 0〜5940秒 (0 = 時間なし。R-1906-NEW9)・stageMode・
 * maxPlayers 2〜8 (総人数の上限。O-NEW105)・maxSpectators 0〜8
 * (観戦者の部分上限)・
 * arenaPassword 数字のみ最大8桁。bgm は部屋BGM (N-0706-NEW6:
 * ARENA_BGM_OPTIONS の id・"default" = 既定曲)・voiceEnabled は
 * ボイスチャット可否 (N-0706-NEW7)。
 * stageId はサーバーが決めたステージ (Choice の解決後など。無ければ未定)。
 * R-1906-NEW7: firstTo = 先に○勝 (0 = なし、2/3/5)。
 * R-1906-NEW3: handicaps = スロット順の開始時ダメージ (0〜300%)。
 * R-1906-NEW4: underdogBoost = アンダードッグブーストの ON/OFF。 */
export type FighterArenaRules = {
  stocks: number;
  timeLimit: number;
  /** S-2911-NEW154: タイム戦 (本家 Time)。true のとき無限ストック・ポイント制。
   * ローカルと同じ既定 (制限時間の指定がなければ 2:30)。サーバーは
   * fighter:create / fighter:arena-rules で読む。 */
  timeBattle?: boolean;
  stageMode: FighterStageMode;
  firstTo?: number;
  handicaps?: number[];
  underdogBoost?: boolean;
  maxPlayers: number;
  maxSpectators: number;
  arenaPassword?: string;
  stageId?: string;
  /** N-2306-NEW1: ローテーション (試合後の入れ替えルール)。 */
  rotation?: FighterArenaRotation;
  /** N-2306-NEW5: アリーナのタイプ (open / veteran / glory / casual /
   * playground / beginners / elite。N-0706-NEW5 で 7種に拡張)。 */
  arenaType?: FighterArenaType;
  /** N-0706-NEW6: 部屋BGM (ロビー曲)。ARENA_BGM_OPTIONS の id。
   * "default" または未設定 = 既定曲。サーバーは bgm フィールド
   * (短い文字列・最大64文字・[a-z0-9-]) で保存・配信する (A班契約)。 */
  bgm?: string;
  /** N-0706-NEW7: アリーナ内のボイスチャットが有効か (既定 false)。 */
  voiceEnabled?: boolean;
  /** S-2911-NEW219 段階B: 体力制 (0 = %制、100/150/200/250/300。
   * サーバーの fighter:create / fighter:arena-rules が検証する)。 */
  staminaHp?: number;
  /** S-2911-NEW219 段階B: FSメーターの ON/OFF (既定 false)。 */
  fsMeterOn?: boolean;
  /** S-2911-NEW219 段階B: ふっとび率 (0.5〜2.0、0.1刻み。既定 1.0)。 */
  launchRate?: number;
  /** S-2911-NEW219 段階B: ステージハザードの ON/OFF (既定 true)。 */
  hazardsOn?: boolean;
  /** O-NEW111: チーム戦 (2v2)。4人アリーナのときだけ有効で、サーバーは
   * maxPlayers === 4 のときだけ有効化する (それ以外は無視される)。 */
  teamMode?: boolean;
  /** O-NEW107: 味方攻撃 (チーム戦のときだけ。既定オフ)。 */
  teamAttack?: boolean;
};

/** R-1906-NEW6: ステージ種別の表示名 (ローカル・オンラインで共用)。 */
export const FIGHTER_STAGE_MODE_LABELS: Record<FighterStageMode, string> = {
  choice: "各自で選ぶ", random: "ランダム", "random-bf": "戦場化ランダム",
  "random-omega": "終点化ランダム", "random-bf-omega": "戦場化・終点化ランダム",
  "in-order": "順番に", "take-turns": "交代で選ぶ", loser: "敗者が選ぶ",
};

/** R-1906-NEW10: 保存できるルールセット (本家: ルール選択画面でルールセットを
 * 保存できる。ローカル・オンラインで同じ localStorage を共用する)。
 * FighterGame.tsx の旧定義を fighterNet.ts へ移管し、オンライン用の項目
 * (stageMode / firstTo / handicaps / underdogBoost) を追加した。 */
export type FighterRuleset = {
  name: string;
  mode?: string;
  stocks: number;
  timeLimit: number;
  /** S-2911-NEW125: タイム戦 (本家 Time)。true のとき無限ストック・ポイント制。 */
  timeBattle?: boolean;
  staminaHp: number;
  fsMeterOn: boolean;
  itemsOn?: boolean;
  launchRate: number;
  hazardsOn: boolean;
  cpuLevelNum?: number;
  playerCount?: number;
  stageMode?: FighterStageMode;
  firstTo?: number;
  handicaps?: number[];
  underdogBoost?: boolean;
  superSudden?: boolean;
  /** S-2911-NEW217: スーパーサドンデスの縮小／ボム兵トグル (既定 true。
   * 旧保存データは未定義のため、読込側は未定義なら現行状態を壊さない)。 */
  superSuddenShrink?: boolean;
  superSuddenBobombs?: boolean;
  /** S-2911-NEW212: いろいろ乱闘の設定 (ローカル専用。オンライン適用では
   * 読まない。旧保存データは未定義 = 全 off)。 */
  customSmash?: CustomSmashOptions;
  /** S-2911-NEW211: カスタムバランスの有効化 (ローカル専用。キャラ別の
   * 値は永続値のためルールセットには含めず別保存。旧データは未定義=off)。 */
  customBalanceOn?: boolean;
  /** S-2911-NEW218: チーム戦一式 (本家: ルールセットは味方攻撃まで保存)。
   * teamOf はスロット順のチーム色 (0〜3)。 */
  teamMode?: boolean;
  teamAttack?: boolean;
  teamOf?: number[];
  teammateTranslucent?: boolean;
  /** S-2911-NEW218: ステージフォーム (ローカルの値集合 normal/omega/
   * battlefield。オンライン QP の FighterStageForm (random/nogimmick/omega/
   * battlefield/smallbattle) とは値集合が違うため、適用側で変換する:
   * normal→nogimmick、omega→omega、battlefield→battlefield)。 */
  stageForm?: "normal" | "omega" | "battlefield";
  /** S-2911-NEW218: 練習設定7項目 (trainingP1Damage は NEW221 の自分の
   * ダメージ)。trainingBehavior はエンジンの TrainingCpuBehavior の文字列
   * (fighterNet から型を引くと循環 import になるため string で保存し、
   * 読込側で値集合を検証する)。オンラインには練習モードが無いため
   * オンライン適用では読まない。 */
  trainingBehavior?: string;
  trainingCpuLevel?: number;
  trainingDamage?: number;
  trainingP1Damage?: number;
  trainingFixed?: boolean;
  trainingSpeed?: number;
  showGrid?: boolean;
  /** S-2911-NEW281: スロット別 CPU レベル (スロット順、null = 共通
   * cpuLevelNum を使う。旧保存データは未定義 = 全スロット共通)。 */
  cpuLevelBySlot?: (number | null)[];
  /** S-2911-NEW282: 詳細ルール (ローカル専用。旧保存データは未定義 =
   * 全てオンで現行挙動)。 */
  pauseEnabled?: boolean;
  scoreDisplay?: boolean;
  damageDisplay?: boolean;
  /** S-2911-NEW285: ランダムステージの対象 (ステージ id の一覧。
   * 旧保存データは未定義 = 全ステージ対象)。 */
  randomStageIds?: string[];
};
export const FIGHTER_RULESETS_KEY = "xcord-fighter-rulesets";
export function loadFighterRulesets(): FighterRuleset[] {
  try {
    const raw = localStorage.getItem(FIGHTER_RULESETS_KEY);
    const parsed = raw ? (JSON.parse(raw) as FighterRuleset[]) : [];
    return Array.isArray(parsed) ? parsed.filter((r) => r && typeof r.name === "string") : [];
  } catch {
    return [];
  }
}
export function saveFighterRulesets(list: FighterRuleset[]): void {
  try { localStorage.setItem(FIGHTER_RULESETS_KEY, JSON.stringify(list)); } catch { /* 保存失敗は無視 */ }
}

/** N-2306-NEW1: アリーナのローテーション (本家「Battle Arena」の6択)。
 * top-two-leave = 上位2人が抜ける / top-one-leaves = 上位1人が抜ける /
 * bottom-two-leave = 下位2人が抜ける / bottom-one-leaves = 下位1人が抜ける
 * (既定。勝者が残る) / winner-leaves・loser-leaves = チーム戦のみ
 * (勝ちチーム・負けチームが抜ける)。 */
export type FighterArenaRotation =
  | "top-two-leave"
  | "top-one-leaves"
  | "bottom-two-leave"
  | "bottom-one-leaves"
  | "winner-leaves"
  | "loser-leaves";

/** N-2306-NEW1: ローテーションの表示名 (作成フォーム・ロビー用)。 */
export const ARENA_ROTATION_LABELS: Record<FighterArenaRotation, string> = {
  "bottom-one-leaves": "下位1人が抜ける (勝者が残る)",
  "bottom-two-leave": "下位2人が抜ける",
  "top-one-leaves": "上位1人が抜ける",
  "top-two-leave": "上位2人が抜ける",
  "winner-leaves": "勝ちチームが抜ける (チーム戦のみ)",
  "loser-leaves": "負けチームが抜ける (チーム戦のみ)",
};

/** N-2306-NEW1: ローテーションの選択肢 (フォームの並び順)。 */
export const ARENA_ROTATION_OPTIONS: FighterArenaRotation[] = [
  "bottom-one-leaves",
  "bottom-two-leave",
  "top-one-leaves",
  "top-two-leave",
  "winner-leaves",
  "loser-leaves",
];

/** O-NEW111: チーム戦アリーナのローテーション選択肢 (この2択のみ)。
 * フォームはチーム戦の有無で出し分け、選んだ値がサーバー正規化で
 * 無言に別物へ寄る状態をなくす。 */
export const ARENA_ROTATION_OPTIONS_TEAM: FighterArenaRotation[] = [
  "winner-leaves",
  "loser-leaves",
];

/** O-NEW111: 非チーム戦アリーナのローテーション選択肢 (この4択のみ)。 */
export const ARENA_ROTATION_OPTIONS_SOLO: FighterArenaRotation[] = [
  "bottom-one-leaves",
  "bottom-two-leave",
  "top-one-leaves",
  "top-two-leave",
];

/** N-2306-NEW5: アリーナのタイプ (本家「Battle Arena」の8種のうち
 * amiiboバトルを除く7種。N-0706-NEW5)。open = 全スキル (既定) /
 * veteran = ベテラン / glory = 栄光のスマブラー / casual = 何でもあり /
 * playground = 遊び場 / beginners = 初心者のみ / elite = エリートのみ。
 * 入場ゲートがあるのは beginners / elite のみで、他の5種はラベル
 * (サーバーへ送るだけ。サーバーもそれ以外をゲートに使わない)。 */
export type FighterArenaType = "open" | "veteran" | "glory" | "casual" | "playground" | "beginners" | "elite";

/** N-2306-NEW5: アリーナのタイプの表示名 (N-0706-NEW5 で 7種に拡張)。 */
export const ARENA_TYPE_LABELS: Record<FighterArenaType, string> = {
  open: "全スキル (だれでもOK)",
  veteran: "ベテラン",
  glory: "栄光のスマブラー",
  casual: "何でもあり",
  playground: "遊び場",
  beginners: "初心者のみ (エリートなし)",
  elite: "エリートのみ",
};

/** N-0706-NEW5: アリーナのタイプの選択肢 (フォームの並び順。本家の8種
 * から amiiboバトルを除いた7種)。 */
export const ARENA_TYPE_OPTIONS: FighterArenaType[] = [
  "open", "veteran", "glory", "casual", "playground", "beginners", "elite",
];

/** N-0706-NEW5: そのタイプに入場ゲート (制限) があるかどうか。
 * 本家通り beginners / elite だけが制限ありで、他の5種はラベル。 */
export function arenaTypeHasGate(type: FighterArenaType | undefined | null): boolean {
  return type === "beginners" || type === "elite";
}

/** N-0706-NEW6: 部屋BGM (ロビー曲) の選択肢。id はサイト共通 BGM
 * (src/lib/illitBgm.ts の ALL_BGM_SONGS) に実在する曲IDだけを使う
 * (存在しない曲IDは作らない)。"default" = 既定曲 (サーバー未設定時も同じ)。
 * サーバーへ送る bgm はこの id をそのまま送る (最大64文字・[a-z0-9-] を満たす)。 */
export type FighterArenaBgmOption = { id: string; title: string; artist: string };
export const ARENA_BGM_OPTIONS: FighterArenaBgmOption[] = [
  { id: "default", title: "おまかせ (既定のロビー曲)", artist: "" },
  { id: "magnetic", title: "Magnetic", artist: "ILLIT" },
  { id: "lucky-girl-syndrome", title: "Lucky Girl Syndrome", artist: "ILLIT" },
  { id: "cherish", title: "Cherish (My Love)", artist: "ILLIT" },
  { id: "tick-tack", title: "Tick-Tack", artist: "ILLIT" },
  { id: "midnight-fiction", title: "Midnight Fiction", artist: "ILLIT" },
  { id: "my-world", title: "My World", artist: "ILLIT" },
  { id: "iykyk", title: "IYKYK (If You Know You Know)", artist: "ILLIT" },
  { id: "ill-like-you", title: "I'll Like You", artist: "ILLIT" },
];

/** N-0706-NEW6: 部屋BGM の値を正規化する。選択肢に無い・形式が違う
 * ものは "default" に寄せる (サーバーからの bgm が "default" や
 * 未設定の場合も同じく既定曲で再生する)。 */
export function sanitizeArenaBgm(bgm: unknown): string {
  if (typeof bgm !== "string") return "default";
  if (bgm === "default") return "default";
  if (!/^[a-z0-9-]{1,64}$/.test(bgm)) return "default";
  return ARENA_BGM_OPTIONS.some((o) => o.id === bgm) ? bgm : "default";
}

/** O-NEW106: 部屋BGMを実際に再生する曲IDに解決する。"default" (おまかせ・
 *  未設定・不正値) はサイトの既定曲 "magnetic" (getIllitBgmSong の
 *  フォールバックと同じ) に解決する。 */
export function resolveArenaBgm(bgm: unknown): string {
  const id = sanitizeArenaBgm(bgm);
  return id === "default" ? "magnetic" : id;
}

/** N-0706-NEW6: 部屋BGM の表示名 (ロビー表示用)。 */
export function arenaBgmLabel(bgm: unknown): string {
  const id = sanitizeArenaBgm(bgm);
  const opt = ARENA_BGM_OPTIONS.find((o) => o.id === id);
  return opt ? (opt.artist ? `${opt.title} (${opt.artist})` : opt.title) : "おまかせ";
}

/** N-2306-NEW3: アリーナログの1行。kind = message (定型文) / rules
 * (ルール変更) / battle (試合結果) / rotation (ローテーション) /
 * join・leave (入退室)。at はサーバー時刻 (ms)。 */
export type FighterArenaLogEntry = {
  at: number;
  kind: "message" | "rules" | "battle" | "rotation" | "join" | "leave";
  text: string;
  name?: string;
};

/** N-2306-NEW1: 待機列の1人分。position は 1 始まりの順番。 */
export type FighterArenaQueueEntry = {
  userId: string;
  name: string;
  position: number;
};

/** N-2306-NEW3: アリーナの定型文。id はサーバーと共通。
 * 注意: 定型文の本家文言一覧は SmashWiki に載っていないため、
 * 実機で確認できる一般的な文言の日本語訳で実装している
 * (本家と文言が違う可能性がある。レポート参照)。 */
export type FighterArenaCannedMessage = { id: string; text: string };
export const ARENA_CANNED_MESSAGES: FighterArenaCannedMessage[] = [
  { id: "hello", text: "よろしくお願いします！" },
  { id: "gg", text: "おつかれさまでした！" },
  { id: "one-more", text: "もう1試合いきます！" },
  { id: "break", text: "休憩します" },
  { id: "thanks", text: "ありがとうございました！" },
  { id: "wait", text: "ちょっと待ってください" },
  { id: "nice", text: "ナイスファイト！" },
  { id: "goodbye", text: "抜けます、ありがとうございました" },
];

/** O-NEW133: 試合前/試合後のアピール定型文カタログ (id はサーバー
 * FIGHTER_TAUNT_MESSAGES_START/END と共通。本家全文未取得のため
 * xcord 独自文言。方向順は 上/右/下/左 の割当で使う)。 */
export type FighterTauntPhase = "start" | "end";
export type FighterTauntScope = "all" | "friends";
export type FighterTauntMessage = { id: string; text: string };
export const TAUNT_MESSAGES_START: FighterTauntMessage[] = [
  { id: "start-hello", text: "よろしくお願いします!" },
  { id: "start-ikuzo", text: "いくぞ!" },
  { id: "start-makenai", text: "負けないぞ!" },
  { id: "start-tanoshimou", text: "楽しもう!" },
  { id: "start-honki", text: "本気でいきます!" },
  { id: "start-otenki", text: "いい試合にしましょう!" },
  { id: "start-makenaide", text: "お手柔らかに!" },
  { id: "start-zenryoku", text: "全力でぶつかります!" },
  { id: "start-wakuwaku", text: "ワクワクしてきた!" },
  { id: "start-junbi", text: "準備はいい?" },
  { id: "start-ganbaru", text: "がんばるぞ!" },
  { id: "start-nice", text: "ナイスファイトを!" },
];
export const TAUNT_MESSAGES_END: FighterTauntMessage[] = [
  { id: "end-gg", text: "おつかれさまでした!" },
  { id: "end-arigato", text: "ありがとうございました!" },
  { id: "end-nice", text: "ナイスファイト!" },
  { id: "end-tsuyoi", text: "強かった!" },
  { id: "end-onemore", text: "もう1試合いきます!" },
  { id: "end-kuyashii", text: "くやしい!" },
  { id: "end-yatta", text: "やった!" },
  { id: "end-tanoshikatta", text: "楽しかった!" },
  { id: "end-mata", text: "また対戦しましょう!" },
  { id: "end-goodgame", text: "いい試合でした!" },
  { id: "end-tsugi", text: "次は負けない!" },
  { id: "end-otsukare", text: "おつかれさま!" },
];
export type FighterTauntSettings = {
  start: [string, string, string, string];
  end: [string, string, string, string];
  scope: FighterTauntScope;
};
export const DEFAULT_TAUNT_SETTINGS: FighterTauntSettings = {
  start: ["start-hello", "start-ikuzo", "start-makenai", "start-tanoshimou"],
  end: ["end-gg", "end-arigato", "end-nice", "end-tsuyoi"],
  scope: "all",
};
/** O-NEW133: 保存値・申告値を割当設定へ正規化する (不正 id は既定へ)。 */
export function sanitizeTauntSettings(raw: unknown): FighterTauntSettings {
  const pick = (arr: unknown, catalog: FighterTauntMessage[], fallback: [string, string, string, string]): [string, string, string, string] => {
    const out = [...fallback] as [string, string, string, string];
    if (Array.isArray(arr)) {
      for (let i = 0; i < 4; i++) {
        if (typeof arr[i] === "string" && catalog.some((m) => m.id === arr[i])) out[i] = arr[i] as string;
      }
    }
    return out;
  };
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const tm = obj.tauntMessages && typeof obj.tauntMessages === "object"
    ? (obj.tauntMessages as Record<string, unknown>) : obj;
  return {
    start: pick(tm.start, TAUNT_MESSAGES_START, DEFAULT_TAUNT_SETTINGS.start),
    end: pick(tm.end, TAUNT_MESSAGES_END, DEFAULT_TAUNT_SETTINGS.end),
    scope: tm.scope === "friends" ? "friends" : "all",
  };
}
export function tauntMessageText(phase: FighterTauntPhase, presetId: string): string {
  const catalog = phase === "start" ? TAUNT_MESSAGES_START : TAUNT_MESSAGES_END;
  return catalog.find((m) => m.id === presetId)?.text ?? "";
}
/** O-NEW133: 定型文の受信 (fighter:taunt-message)。 */
export type FighterTauntMessageInfo = {
  matchId: string;
  userId: string;
  name: string;
  slot: number;
  phase: FighterTauntPhase;
  presetId: string;
  text: string;
  at: number;
};

/** N-ARENA: fighter:spec-state のファイター1人分 (軽量スナップショット)。
 * x/y はエンジンと同じ座標 (左上原点)。pct = 蓄積%・state は
 * サーバーが送る状態文字列 (例: "idle" / "attack" など。描画は位置・
 * %・ストックだけを使い、姿勢は再現しない)。 */
export type FighterSpectatorFighter = {
  slot: number;
  name: string;
  charId: CharacterId;
  pct: number;
  stocks: number;
  x: number;
  y: number;
  facing: 1 | -1;
  state: string;
};

/** N-ARENA: fighter:spec-state のペイロード (約12.5Hz)。state 全体では
 * なく軽量スナップショット。over/winner で試合終了が分かる。 */
export type FighterSpectatorSnapshot = {
  matchId: string;
  tick: number;
  at: number;
  timeLeft: number;
  fighters: FighterSpectatorFighter[];
  over: boolean;
  winner: number;
};

/** N-ARENA: fighter:arena-info の ack (参加せずに部屋を確認する)。 */
export type FighterArenaInfo = {
  ok: boolean;
  error?: string;
  /** O-NEW111: 部屋コード (参加前確認が今の入力コードのものか照合する)。 */
  matchId?: string;
  exists?: boolean;
  status?: string;
  rules?: FighterArenaRules;
  /** O-NEW111: team はチーム色 (0=赤/1=青、-1=なし)。 */
  players?: { slot: number; name: string; charId?: string; userId?: string; team?: number }[];
  /** N-ARENA-MISMATCH: サーバーは players と同じ配列を arenaPlayers
   * でも送る (旧クライアントが res.arenaPlayers を読むため)。 */
  arenaPlayers?: { slot: number; name: string; charId?: string; userId?: string; team?: number }[];
  spectatorCount?: number;
  maxSpectators?: number;
  hostName?: string;
  /** N-2306-NEW1/3/5: ローテーション・タイプ・待機列・ログ・
   * 試合数・連勝数 (サーバーが送る場合のみ)。 */
  rotation?: FighterArenaRotation;
  arenaType?: FighterArenaType;
  /** N-0706-NEW6/NEW7: 部屋BGM・ボイス可否 (rules の外に直接送ら
   * れる場合用。rules.bgm / rules.voiceEnabled と同じ値)。 */
  bgm?: string;
  voiceEnabled?: boolean;
  waitingQueue?: FighterArenaQueueEntry[];
  arenaLog?: FighterArenaLogEntry[];
  arenaBattles?: number;
  arenaStreaks?: { userId: string; name: string; streak: number; wins?: number; losses?: number; games?: number }[]; // O-NEW77
  /** O-NEW121: 観戦者・観戦待ち (fighter:arena-info の応答)。 */
  spectators?: FighterSpectatorEntry[];
  pendingSpectators?: FighterSpectatorEntry[];
  /** O-NEW171: 保留中ルール (次の試合から適用)。 */
  pendingRules?: { teamMode?: boolean; firstTo?: number; rotation?: string; maxSpectators?: number } | null;
};

/** O-NEW121: 観戦者・観戦待ちの1人分。userId はホストのキック送信に使う。 */
export type FighterSpectatorEntry = { userId?: string; name?: string };

/** N-ARENA: fighter:arena-update (観戦者の出入り時に送られる)。
 * spectators はサーバーが {userId, name} のオブジェクト配列で送る
 * (O-NEW121: fighter:lobby 経由も同型。旧サーバーの名前文字列も受ける)。
 * userId を捨てるとホストが観戦者をキックできないため、
 * fighterSpectatorEntries でオブジェクトのまま正規化すること。 */
export type FighterArenaUpdate = {
  matchId: string;
  /** O-NEW111: team はチーム色 (0=赤/1=青、-1=なし)。 */
  players: ({ slot: number; name: string; userId?: string; team?: number } | null)[];
  /** O-NEW111: チーム戦かどうか (サーバーが送る場合のみ)。 */
  teamMode?: boolean;
  /** O-NEW107: 味方攻撃かどうか (サーバーが送る場合のみ)。 */
  teamAttack?: boolean;
  spectators: (string | { userId?: string; name?: string })[];
  spectatorCount: number;
  status: string;
  /** N-2306-NEW1/3/5: 待機列・ログ・ローテーション・タイプ
   * (サーバーが送る場合のみ。送られない場合は前の値を保持する)。 */
  waitingQueue?: FighterArenaQueueEntry[];
  arenaLog?: FighterArenaLogEntry[];
  rotation?: FighterArenaRotation;
  arenaType?: FighterArenaType;
  /** N-0706-NEW6/NEW7: 部屋BGM・ボイス可否 (サーバーが送る場合のみ)。 */
  bgm?: string;
  voiceEnabled?: boolean;
  /** O-NEW121: 観戦待ち (次試合から観戦) の一覧。 */
  pendingSpectators?: FighterSpectatorEntry[];
  /** O-NEW171: 保留中ルール (次の試合から適用)。 */
  pendingRules?: { teamMode?: boolean; firstTo?: number; rotation?: string; maxSpectators?: number } | null;
};

/** N-2306-NEW3: アリーナの定型文メッセージ (fighter:arena-message)。 */
export type FighterArenaMessageInfo = {
  matchId: string;
  userId: string;
  name: string;
  presetId: string;
  text: string;
  at: number;
};

/** N-2306-NEW1: ローテーションの結果 (fighter:arena-rotation)。
 * leavers = リングを抜けた人の名前 / joiners = リングに入った人の名前 /
 * queue = 残りの待機列。 */
export type FighterArenaRotationInfo = {
  matchId: string;
  leavers: string[];
  joiners: string[];
  queue: FighterArenaQueueEntry[];
  rotation: FighterArenaRotation;
};

/** N-2306-NEW2: アリーナのルール変更 (fighter:arena-rules-changed)。 */
export type FighterArenaRulesChangedInfo = {
  matchId: string;
  rules: FighterArenaRules;
  byName: string;
  text: string;
  /** O-NEW171: 保留中ルール (次の試合から適用)。deferred のとき text に内訳が入る。 */
  pendingRules?: { teamMode?: boolean; firstTo?: number; rotation?: string; maxSpectators?: number } | null;
  deferred?: boolean;
};

/** N-2306-NEW8: 切断者の CPU 交代 (fighter:cpu-takeover) /
 * 復帰 (fighter:cpu-return)。 */
export type FighterCpuTakeoverInfo = {
  matchId: string;
  slot: number;
  name: string;
};

/** N-2306-NEW1/4: ローテーションでリングに入った本人への直接通知
 * (fighter:arena-joined-ring)。slot は新しいリングでの自分のスロット。 */
export type FighterArenaJoinedRingInfo = {
  matchId: string;
  slot: number;
};

/** N-2306-NEW1: ローテーションで待機列に移動した本人への直接通知
 * (fighter:arena-left-ring)。position は待機列での順番 (1 始まり)。 */
export type FighterArenaLeftRingInfo = {
  matchId: string;
  position?: number;
};

/** N-ARENA-MISMATCH: 観戦者一覧を名前文字列の配列へ正規化する。
 * 文字列はそのまま、オブジェクトは name ?? userId の順で読む。
 * fighter:arena-update (オブジェクト配列) と fighter:lobby
 * (文字列配列) の両方に対応する。 */
export function fighterSpectatorNames(
  spectators: (string | { userId?: string; name?: string })[] | null | undefined,
): string[] {
  if (!Array.isArray(spectators)) return [];
  return spectators
    .map((s) => (typeof s === "string" ? s : (s?.name ?? s?.userId ?? "")))
    .filter((name) => name.length > 0);
}

/** O-NEW121: 観戦者一覧を {userId, name} の配列へ正規化する (userId を保持)。
 * 旧サーバーの名前文字列は { name } になり、キックボタンは出ない。 */
export function fighterSpectatorEntries(
  spectators: (string | FighterSpectatorEntry)[] | null | undefined,
): FighterSpectatorEntry[] {
  if (!Array.isArray(spectators)) return [];
  return spectators
    .map((s) => (typeof s === "string" ? { name: s } : { userId: s?.userId, name: s?.name ?? s?.userId }))
    .filter((e) => (e.name ?? "").length > 0 || (e.userId ?? "").length > 0);
}

/** N-ARENA: fighter:kicked (ホストに退出させられたとき)。 */
export type FighterKickedInfo = {
  matchId: string;
  reason: string;
};

/** N-2515-NEW-A (0706): fighter:arena-queue-blocked (利用停止中のプレイヤーが
 * アリーナ待機列から外されたときの本人宛て通知。error は "suspended" または
 * "suspended-grief"。suspendedUntil は利用停止の期限 (ms epoch。無い場合あり))。 */
export type FighterArenaQueueBlockedInfo = {
  matchId?: string;
  error?: string;
  suspendedUntil?: number | null;
};

/** N-0706-NEW4: fighter:arena-match-voided (試合中のキックで試合が無効化されたとき)。 */
export type FighterArenaMatchVoidedInfo = {
  matchId: string;
  kickedUserId: string;
  kickedName: string;
};

/** N-ARENA: fighter:spectate の ack。 */
export type FighterSpectateResult = {
  ok: boolean;
  error?: string;
  matchId?: string;
  rules?: FighterArenaRules;
  players?: { slot: number; name: string; charId?: string; userId?: string }[];
  spectatorCount?: number;
  /** N-2306-NEW7: 試合中の入室で次試合まで待たされている場合は true
   * (spec-state はまだ届かない。次の試合開始時に観戦が始まる)。 */
  pendingSpectate?: boolean;
};

/** N-ARENA: fighter:debug-stats の ack (計測用)。 */
export type FighterDebugStats = {
  ok: boolean;
  error?: string;
  tickTimeMs?: number;
  specEmitMs?: number;
  specEmits?: number;
  tickCount?: number;
  simTick?: number;
  spectatorCount?: number;
};

export type FighterStartInfo = {
  matchId: string;
  stageId: string;
  /** N-STAGEFORM: 解決したステージ形式 (サーバーが fighter:start に載せる)。 */
  stageForm?: FighterStageForm;
  /** 自分のスロット (1〜4。1v1 では 1 or 2) */
  you: number;
  opponentName: string;
  /** 相手のユーザーID (サーバーが送る場合のみ。結果の opponentId 送信用) */
  opponentId?: string;
  /** N-FFA-ONLINE: 自分以外の参加者一覧 (3〜4人乱闘。1v1 では 1 人)。 */
  opponents?: { name: string; userId?: string; slot: number; charId?: string }[];
  /** N-FFA-ONLINE: 参加人数 (2〜8)。サーバーが fighter:start に載せる。
   * N-FFA-58-2: 5〜8人もサーバー対応済み (実機での 5〜8人プレイは未確認)。 */
  playerCount?: number;
  /** P1-1: クイックプレイで組んだ試合かどうか。 */
  quickplay?: boolean;
  /** 196F: 各スロットのカラー番号 (0-7)。サーバーが fighter:start に載せる。 */
  colors?: number[];
  /** N-QP-FSITEM: FSメーターが ON か (サーバーが fighter:start に載せる)。 */
  fsMeterOn?: boolean;
  /** N-QP-FSITEM: アイテムが ON か (サーバーが fighter:start に載せる。アイテム本体は未実装のため現状は表示のみ)。 */
  itemsOn?: boolean;
  /** N-QP-TEAM: チーム戦か (サーバーが fighter:start に載せる)。 */
  teamMode?: boolean;
  /** N-TEAM-ATK: 味方攻撃が ON か (サーバーが fighter:start に載せる。
      クイックプレイでは常にオフ)。 */
  teamAttack?: boolean;
  /** N-QP-TEAM: スロットごとのチーム (0=赤 / 1=青 / -1=なし)。サーバーが fighter:start に載せる。 */
  teams?: number[];
  /** N-HOSTSTAGE: 選ばれたステージ種別 (サーバーが fighter:start に載せる)。 */
  stageMode?: FighterStageMode;
  /** O-COOP: 協力プレイの試合かどうか (サーバーが fighter:start に載せる。
   * サーバー対応前は送られてこない。true のとき coopSlot が自分の
   * 相方 (同じ端末の2人目) のスロット)。 */
  coop?: boolean;
  /** O-COOP: 相方 (同じ端末の2人目) のスロット番号 (1〜4)。 */
  coopSlot?: number;
  /** V-2417-NEW1: この試合のポーズルール (部屋主の設定。サーバーが fighter:start に載せる)。
   * 旧サーバーは載せない (undefined = 不明。クライアントは要求してサーバーの可否で判断する)。 */
  pausing?: boolean;
};

/** P1-1: 戦闘力 (Elo レート) の増減。サーバーが fighter:end に載せる。 */
export type FighterRatingDelta = {
  /** スロット (1 or 2) */
  slot: number;
  /** O-NEW128: 他人の分はサーバーが {slot, charId} のみに絞るため任意項目。 */
  userId?: string;
  charId: string;
  before?: number;
  after?: number;
  delta?: number;
  /** O-ELITE-UI: この試合の前後でそのキャラがエリートかどうか (サーバーが fighter:end に載せる)。 */
  eliteBefore?: boolean;
  eliteAfter?: boolean;
  /** O-RGSP: 試合後のロースターGSP (サーバーが fighter:end に載せる)。 */
  rosterGsp?: number;
  /** O-NEW134: 相手の途中切断・退出で戦闘力が凍結された場合の理由。 */
  frozenReason?: "opponent-disconnect";
  /** ランク表示用 (サーバーが載せる場合のみ。無ければクライアントが
   * before/after から fighterRank.ts で算出する)。rankBefore/rankAfter は
   * ランク id ("gold" 等) か日本語名。winStreak は試合後の連勝数。 */
  rankBefore?: string;
  rankAfter?: string;
  rank?: string;
  rosterRank?: string;
  winStreak?: number;
  streak?: number;
};

/** P1-1: 自分のキャラ別レート一覧 (fighter:ratings の応答)。 */
export type FighterRatingEntry = {
  charId: string;
  rating: number;
  wins: number;
  losses: number;
  /** O-ELITE-UI: そのキャラがエリート解放かどうか (サーバーが fighter:ratings に載せる)。 */
  elite?: boolean;
  /** ランク表示用 (サーバーが載せる場合のみ。無ければ rating から算出)。 */
  rank?: string;
  winStreak?: number;
  streak?: number;
};

/** P1-1: キュー待機中の状態通知 (5秒ごと)。 */
export type FighterQuickplayStatus = {
  waitSec: number;
  allowedDiff: number;
  /** O-ELITE-UI: 待機中のキャラがエリートかどうか (サーバーが fighter:quickplay-status に載せる)。 */
  elite?: boolean;
  /** 196O: キュー待機中の人数 (自分を含む。サーバーが fighter:quickplay-status に載せる)。1人なら相手がいない。 */
  queueSize?: number;
  /** O-NEW127: 今の条件で組める相手の人数 (自分を除く)。null = サーバーが
   * 計算を省略 (キューが大きい)。旧サーバーは送らない。 */
  matchableCount?: number | null;
  /** ランク表示用 (サーバーが載せる場合のみ。無ければクライアント側の
   * 自分の戦闘力 + allowedDiff から表示する)。rating は待機中キャラの
   * 戦闘力、searchMin/searchMax は探している相手の戦闘力範囲。 */
  rating?: number;
  rank?: string;
  rosterGsp?: number;
  rosterRank?: string;
  searchMin?: number;
  searchMax?: number;
};

/** P1-1: キューから外された通知。reason: "unstable" (回線が悪化)。 */
export type FighterQuickplayRemovedInfo = {
  reason: string;
};

/** P1-3: ステージ希望 (本家クイックプレイの「ステージ希望」と同じルール)。
 * 各プレイヤーは第1〜第3希望のステージを出す (第1希望が先頭)。
 * - 両者の希望が重なれば、その重なりの中からランダム。
 * - 重ならなければ、両者の希望の和集合からランダム。
 * - 希望が無い側は全ステージが対象 (重なり＝相手の希望)。
 * - 両者とも希望が無ければ全ステージからランダム (現行と同じ)。
 * 解決はサーバー側が試合開始時に行う (部屋作成時には参加者がまだいないため、
 * 作成者の希望だけでは決められない)。以下の純粋関数はその仕様で、
 * サーバー側は同じロジックを持つこと。クライアントはプレビュー・検証用。
 * O-NEW94: クイックプレイでは特定ステージの希望は使わない (本家は形式希望
 * のみ)。以下の関数はコード対戦の作成・参加 (buildStageWishes 経由) 用に残す。 */
export type FighterStageWishes = string[];

/** P1-3: ステージ希望を正規化する (最大3件・重複除去・不正IDを落とす)。
 * isValid はステージIDの判定 (例: STAGES にあるかどうか)。 */
export function sanitizeStageWishes(wishes: unknown, isValid: (id: string) => boolean): string[] {
  if (!Array.isArray(wishes)) return [];
  const out: string[] = [];
  for (const w of wishes) {
    if (typeof w !== "string" || !isValid(w)) continue;
    if (out.includes(w)) continue;
    out.push(w);
    if (out.length >= 3) break;
  }
  return out;
}

/** P1-3: 第1希望 + 追加の希望 (第2・第3) から希望リストを作る。 */
export function buildStageWishes(first: string, extra: string[]): string[] {
  return sanitizeStageWishes([first, ...extra], () => true);
}

/** P1-3: 両者のステージ希望から使うステージを決める (純粋関数)。
 * 両方空なら null を返す (全ステージからランダムにする合図)。
 * O-NEW94: クイックプレイでは使わない (本家は形式希望のみ)。サーバー側の
 * 対応関数も廃止済み。コード対戦の作成・参加では buildStageWishes を使う。 */
export function resolveStageWishes(creatorWishes: string[], joinerWishes: string[]): string | null {
  const c = [...new Set(creatorWishes)];
  const j = [...new Set(joinerWishes)];
  if (c.length === 0 && j.length === 0) return null;
  const overlap = c.filter((id) => j.includes(id));
  const pool = overlap.length > 0 ? overlap : [...new Set([...c, ...j])];
  return pool[Math.floor(Math.random() * pool.length)];
}

/** P1-3: リマッチの追加条件 (敗者のカウンターピック・キャラ変更)。
 * - stageId: 敗者が指名した次のステージ (無ければ同じステージ)。
 *   勝者が送っても無視される (サーバーは敗者の指名だけを採用する)。
 * - changeChar: キャラを変えて再戦する (true のとき charId が新しいキャラ)。
 * - charId: changeChar のときの自分の新しいキャラ。承諾側は自分の
 *   新しいキャラ (変えない場合は今のキャラ) を送る。
 * - color: 196F。自分のカラー番号 (0-7)。リマッチでも送る (同じキャラ
 *   でも色は維持される)。 */
export type FighterRematchOptions = {
  stageId?: string;
  changeChar?: boolean;
  charId?: CharacterId;
  color?: number;
};

/** P0-3 本物のリマッチ (サーバー側 `fighter:rematch` と対になる設計):
 * - 申し込み: `fighter:rematch { matchId }` を送る。
 * - 相手には `fighter:rematch-request { matchId, fromName }` が届く。
 * - 相手が承諾: `fighter:rematch { matchId, accept: true }` を送る。
 * - サーバーは同じ部屋 (同じ matchId・コード)・同じステージ・同じキャラで
 *   試合を作り直し、既存の `fighter:start` を両者に送る (本家はリマッチで
 *   キャラ変更不可)。`fighter:start` の既存ハンドラが入力ループを再開する
 *   ため、開始の追加イベントは不要。
 * - 相手が断る: `fighter:rematch { matchId, accept: false }` を送り、
 *   サーバーは申込者に `fighter:rematch-declined { matchId, fromName }` を送る。
 * サーバー側のイベントはまだ存在しない (親が次に追加する)。サーバーが
 * 未対応の場合、emitWithAck は 8 秒でタイムアウトする。
 * P1-3: 申し込み・承諾に FighterRematchOptions を載せられる。
 * 敗者の stageId (カウンターピック) と、changeChar + charId (キャラ変え再戦)
 * を送る。サーバーは敗者の stageId だけを採用し、changeChar の場合は
 * 両者の charId で試合を作り直す。`fighter:rematch-request` にも同じ
 * 3項目を載せて相手に伝える (サーバー側の実装が必要)。 */
export type FighterRematchRequestInfo = {
  matchId: string;
  fromName: string;
  /** P1-3: 敗者のカウンターピック (申込者が敗者で指名した場合)。 */
  stageId?: string;
  /** P1-3: 申込者がキャラを変えて再戦を希望している。 */
  changeChar?: boolean;
  /** P1-3: changeChar のときの申込者の新しいキャラ。 */
  charId?: CharacterId;
};

export type FighterRematchDeclinedInfo = {
  matchId: string;
  fromName: string;
};

/** P0-4: 相手の切断グレース中の通知 (サーバー側が emit する前提)。
 * `fighter:opponent-disconnected` はグレース開始時、
 * `fighter:opponent-reconnected` は相手の復帰時に送られる。 */
export type FighterOpponentConnInfo = {
  matchId: string;
};

/** RT-P1-2: 待機中の部屋が閉じられた通知 (サーバーが emit する前提)。
 * reason: "creator-left" (作成者の離脱) | "idle-timeout" (5分掃除で消滅)。
 * "creator-disconnected" は予約値: 待機中の切断は即スロット空け＋
 * fighter:lobby で扱う (C班パッチ) ため現行サーバーは送らない。
 * 将来、待機中切断に猶予を付ける場合はここを使う。 */
export type FighterRoomClosedInfo = {
  matchId: string;
  reason: string;
};

/** N-DESYNC: サーバーからのデシンク通知 (検出時に fighter:end より先に届く)。 */
export type FighterDesyncInfo = {
  matchId: string;
  slot?: number;
  detail?: string;
};

/** N-DESYNC-RESYNC: サーバーからの再同期通知 (デシンク検出時に、即ノー
 * コンテストにせず権威ある最新スナップショットを送り直す)。state/tick
 * はそのまま適用する。同じスロットで 30 秒以内に 3 回失敗すると
 * fighter:desync + ノーコンテストになる。 */
export type FighterResyncInfo = {
  matchId: string;
  slot?: number;
  detail?: string;
  state?: MatchState;
  tick?: number;
  /** 1 = state は疎化済み (fighterSparse.ts で復元してから適用する) */
  sparse?: number;
};

export type FighterEndInfo = {
  matchId: string;
  /** 勝ったスロット (1 or 2)。引き分けのときは 0。 */
  winner: number;
  /** "ko" | "opponent-left" | "disconnect" | "disconnect-both" | "timeout" */
  reason: string;
  /** P1-1: 両者の戦闘力の増減 (サーバー計算)。無い場合はレート更新なし。 */
  ratings?: FighterRatingDelta[];
  /** P1-1: クイックプレイの試合かどうか。 */
  quickplay?: boolean;
  /** O-ELITE-UI: エリート対戦だったかどうか (サーバーが fighter:end に載せる)。 */
  elite?: boolean;
  /** O-ELITE-UI: リマッチ可否 (エリート対戦・出入りでは false。サーバーが決める)。 */
  rematchAllowed?: boolean;
  /** R-P1-7: 引き分けかどうか (winner === 0 と同じ意味。サーバーが fighter:end に載せる)。 */
  draw?: boolean;
  /** R-P1-6: リマッチの受付期限 (終了から180秒。サーバーが fighter:end に載せる epoch ms)。 */
  rematchExpiresAt?: number;
  /** N-QP-TEAM: チーム戦の勝ちチーム (0=赤 / 1=青 / -1=なし・引き分け)。サーバーが fighter:end に載せる。 */
  winningTeam?: number;
  /** R-1906-NEW7: セット戦 (先に○勝) の設定・途中経過・決着。サーバーが fighter:end に載せる。
   * firstTo = 先に○勝 (0 = セット戦なし) / setWins = スロット順の勝利数 /
   * setWinner = セット勝者のスロット (0 = 未決着)。 */
  firstTo?: number;
  setWins?: number[];
  setWinner?: number;
  /** V-2911-NEW196: ジョーカーの切りふだで結果画面へ直行したかどうか。サーバーが fighter:end に載せる。 */
  jokerFsDirect?: boolean;
};

export type FighterAck = {
  ok: boolean;
  error?: string;
  matchId?: string;
  url?: string;
  you?: number;
  started?: boolean;
  stageId?: string;
  /** P0-H: 切断ペナルティの警告文 (ok でも付く場合がある)。 */
  warning?: string;
  /** O-GRIEF: 放置・自滅ペナルティの警告 (ok でも付く場合がある)。 */
  griefWarning?: boolean;
  /** O-GRIEF: 直近30試合の放置・自滅の違反回数。 */
  griefs?: number;
  /** O-GRIEF: 利用停止の理由が放置・自滅 (error: "suspended-grief" のとき true)。 */
  grief?: boolean;
  /** P0-H: オンライン対戦の利用停止期限 (Date.now() 基準の epoch ms)。 */
  suspendedUntil?: number;
  /** P1-1: クイックプレイのキューに入ったかどうか。 */
  queued?: boolean;
  /** P1-1: キューに入った瞬間にマッチしたかどうか。 */
  matched?: boolean;
  /** P1-1: キューに入ったときの自分の戦闘力 (そのキャラ)。 */
  rating?: number;
  /** O-ELITE-UI: キューに入ったときのキャラがエリートかどうか。 */
  elite?: boolean;
  /** P1-1: キューに入ったときのレート差の許容幅 (±200)。 */
  allowedDiff?: number;
  /** P1-1: キューから抜けたかどうか (cancel の応答)。 */
  removed?: boolean;
  /** N-WARN-TIMING2: 利用停止ゲートの照会結果 (fighter:penalty-gate の応答)。
   * blocked = 利用停止中、warningText = 警告文、suspendReason =
   * "disconnect" | "grief" | "both"、disconnects/griefs = 直近の違反回数。 */
  blocked?: boolean;
  warningText?: string | null;
  suspendReason?: string | null;
  disconnects?: number;
  /** N-BGM: クイックプレイ待機中の確認 ping の応答 (待機秒数)。 */
  waitSec?: number;
  /** P1-1: 自分のキャラ別レート一覧 (fighter:ratings の応答)。 */
  ratings?: FighterRatingEntry[];
  /** O-RGSP: ロースターGSP (fighter:ratings の応答)。 */
  rosterGsp?: number;
  /** ランク表示用 (サーバーが載せる場合のみ。無ければ rating/rosterGsp から算出)。 */
  rank?: string;
  rosterRank?: string;
  winStreak?: number;
  /** R-P1-2: 終了済みの試合への再参加 (fighter:join / fighter:recover の応答)。 */
  over?: boolean;
  /** R-P1-2: 終了済みの試合の結果情報 (over のときに付く)。 */
  endInfo?: FighterEndInfo;
  /** N-ARENA: アリーナのルール (fighter:spectate / fighter:arena-info の応答)。 */
  rules?: FighterArenaRules;
  /** N-ARENA: アリーナの参加者一覧 (fighter:spectate / fighter:arena-info の応答)。 */
  arenaPlayers?: { slot: number; name: string; charId?: string; userId?: string }[];
  /** N-ARENA-MISMATCH: サーバーは players と arenaPlayers の両方を送る
   * (fighter:spectate / fighter:arena-info の応答)。players を優先して読む。 */
  players?: { slot: number; name: string; charId?: string; userId?: string }[];
  /** N-ARENA: 観戦者数 (fighter:spectate / fighter:arena-info / fighter:debug-stats の応答)。 */
  spectatorCount?: number;
  /** N-ARENA: 観戦上限 (fighter:arena-info の応答)。 */
  maxSpectators?: number;
  /** N-ARENA: ホスト名 (fighter:arena-info の応答)。 */
  hostName?: string;
  /** N-ARENA: 部屋の状態 (fighter:arena-info の応答。例: "waiting" / "fighting")。 */
  status?: string;
  /** O-NEW121: fighter:arena-info の待機列・ログ等の素通し項目
   * (getArenaInfo が FighterArenaInfo へ渡す)。 */
  waitingQueue?: FighterArenaQueueEntry[];
  arenaLog?: FighterArenaLogEntry[];
  arenaBattles?: number;
  arenaStreaks?: { userId: string; name: string; streak: number; wins?: number; losses?: number; games?: number }[]; // O-NEW77
  rotation?: FighterArenaRotation;
  arenaType?: FighterArenaType;
  bgm?: string;
  voiceEnabled?: boolean;
  spectators?: FighterSpectatorEntry[];
  pendingSpectators?: FighterSpectatorEntry[];
  /** N-ARENA: 部屋が存在するか (fighter:arena-info の応答)。 */
  exists?: boolean;
  /** O-NEW85: 公開アリーナ一覧 (fighter:list-arenas の応答)。 */
  public?: FighterArenaListEntry[];
  /** O-NEW85: フレンドのアリーナ一覧 (fighter:list-arenas の応答)。 */
  friends?: FighterArenaListEntry[];
  /** N-ARENA: 計測値 (fighter:debug-stats の応答)。 */
  tickTimeMs?: number;
  specEmitMs?: number;
  specEmits?: number;
  tickCount?: number;
  simTick?: number;
};

/** P0-C: サーバーからのスナップショット。tick = サーバーの simTick。
 * at はクライアント側の受信時刻 (performance.now())。サーバーが送る
 * Date.now() は時計が違うため補間には使わない。 */
export type FighterSnapshot = { state: MatchState; tick: number; at: number };

/** P0-B: サーバーから2秒ごとに送られる回線統計。
 * N-FFA-ONLINE: rtt/drops は参加人数分の配列 (1v1 では 2 要素)。 */
export type FighterNetStats = {
  /** O-NEW124: スロットごとの RTT 代表値 (直近10サンプルの p90。
   * 遅延D決定と同じ値)。未計測のスロットは null。 */
  rtt: (number | null)[];
  delayFrames: number;
  displayMs: number;
  drops: number[];
};

/** RT-P1-8: スナップショット途絶 (同期切れ) の検出条件。
 * estimateTick と同じ 1000ms をしきい値にする (スナップショットは
 * 30Hz で届くため、正常時は最大でも約33ms + ネットの揺れしか空かない。
 * 1秒の空白はサーバー停止・回線断・ソケットは生存だが状態が来ない異常)。
 * 1000ms を超えたら「同期が切れている」とみなす。 */
export const FIGHTER_SYNC_STALL_MS = 1000;

/** RT-P1-8: 同期切れの通知。stalled=true が途絶の開始、false が復帰。
 * stallMs は途絶していた時間 (復帰時は 0)。 */
export type FighterSyncStallInfo = {
  stalled: boolean;
  stallMs: number;
};

/** P0-E/P0-F: 遅延フレーム D と表示遅延 K の変更通知。 */
export type FighterDelayInfo = { delayFrames: number; displayMs: number };

const ERROR_TEXT: Record<string, string> = {
  unauthorized: "ログインが必要です。ログインし直してください。",
  "rate-limited": "作成回数が多すぎます。しばらく待ってください。",
  "not-found": "対戦が見つかりませんでした。コードを確認してください。",
  full: "対戦は満員です。",
  "already-started": "対戦はすでに始まっています。",
  // O-GHOST1: 作成者が待機中に切断して部屋が死んでいる。
  "creator-gone": "対戦の作成者がいなくなったため、参加できませんでした。",
  denied: "対戦に参加できません。",
  // O-BLK: ブロック関係のある相手の部屋には入れない。
  blocked: "ブロックした相手のため、参加できません。",
  // P0-H: 切断ペナルティによる一時利用停止。
  suspended: "切断が多いため、オンライン対戦が一時的にできません。しばらく待ってください。",
  // O-GRIEF: 放置・自滅ペナルティによる一時利用停止。
  "suspended-grief": "放置や自滅が多いため、オンライン対戦が一時的にできません。しばらく待ってください。",
  // P1-1: クイックプレイの入場ブロック (RTT 300ms超・計測不能)。
  unstable: "接続が不安定です。回線を確認してからもう一度お試しください。",
  // N-ARENA: 専用部屋・観戦のエラー。
  "wrong-password": "パスワードが違います。確認してもう一度お試しください。",
  "arena-full": "部屋は満員です。",
  "spectators-full": "観戦者は満員です。",
  // O-NEW89: キックされたアリーナへの再入場禁止 (B班のサーバー側が "kicked" を返す)。
  kicked: "キックされたためこのアリーナには再入場できません。",
  // N-2306-NEW5: アリーナのタイプによる入場ブロック。
  "not-elite": "エリート限定の部屋です。エリートスマッシュのファイターが必要です。",
  "is-elite": "初心者限定の部屋です。エリートスマッシュのファイターがある方は入れません。",
  // N-2306-NEW1/4: 待機列・ローテーションのエラー。
  "already-queued": "すでに待機列に入っています。",
  "not-in-queue": "待機列に入っていません。",
  "queue-full": "待機列が満員です。",
  "rotated-out": "ローテーションで待機列に移動しました。次の試合をお待ちください。",
  // N-2306-NEW2/3: アリーナのルール変更・定型文のエラー。
  "not-arena": "この部屋はアリーナではありません。",
  "cannot-change-players": "最大人数は変更できません。変えたい場合は部屋を作り直してください。",
  "not-in-arena": "アリーナの参加者・観戦者・待機列の人だけが使えます。",
  // O-NEW114: 部外者入室のエラー分岐 (「コードを確認してください」への誤落ち防止)。
  "is-player": "すでに対戦者として参加しています。",
  "invalid-message": "その定型文は使えません。",
  "not-host": "ホストだけが使えます。",
  "not-in-ring": "リングにいる人だけが試合を開始できます。",
  "not-enough-players": "開始には2人以上の参加者が必要です。",
  // O-ELITE-UI: エリートの出入りでリマッチ不可 (サーバーが elite-no-rematch を返す)。
  "elite-no-rematch": "エリートの出入りがあったため、この試合ではリマッチできません。ロビーに戻ってください。",
  // ONL-NEW-18: サーバーが古いクライアントを弾いたとき (サーバー側の対応が必要)。
  "version-outdated": "対戦のバージョンが古いため、参加できません。ページを更新してからもう一度お試しください。",
  "in-match": "すでに対戦に参加しています。",
  timeout: "サーバーからの応答がありませんでした。接続を確認してください。",
  failed: "通信に失敗しました。もう一度お試しください。",
};

let matchId: string | null = null;
let mySlot: number | null = null;
// O-TAUNT2: 今の試合がクイックプレイかどうか。アピール禁止はクイックプレイ
// 限定のため、sendInput で taunt を落とすかどうかの判定に使う。
// fighter:start が quickplay を載せる場合のみ更新する（リマッチ時の
// fighter:start には quickplay が載らないため、載っていない場合は保持する）。
let matchQuickplay = false;
// P1-1: クイックプレイのキュー待機中かどうか + 入り直し用の希望条件。
// 再接続時にキューから外れている (サーバーが古い socketId の項目を掃除する)
// ため、connect 時に同じ条件で入り直す。
let qpQueued = false;
// O-NEW207: 参加操作 (joinQuickplay / createMatch / joinMatch /
// createArena / joinArenaByCode) の世代カウンタ。操作開始で世代を進めて
// その世代を捕捉し、cancelQuickplay / leaveMatch でも世代を進める。
// ack 到着時に世代が一致する場合だけ所属状態 (qpQueued / matchId /
// mySlot / 入力ループ) を設定する。送信中にキャンセル・退出・別の参加
// 操作が挟まると古い ack は無効になり、所属が復活しない。
// pendingJoinGeneration は送信中の参加操作の世代 (fighter:start が
// ack より先に届く即マッチ・開始済み参加を正規の開始として受けるため)。
let joinGeneration = 0;
let pendingJoinGeneration: number | null = null;
// O-NEW207: 即マッチの ack (matched) が fighter:start より先に届いた
// 場合に、その開始だけを受けるための旗 (開始受信・キャンセル・退出・
// 次の参加操作で消える)。
let qpAwaitingStart = false;
let qpLastOpts: { charId?: CharacterId; stocks?: number; timeLimit?: number; qpMode?: "stock" | "time"; stageWishes?: string[]; ruleAny?: boolean; staminaHp?: number; stageForm?: FighterStageForm; playerCount?: number; fsMeterOn?: boolean; itemsOn?: boolean; teamMode?: boolean; coopCharId?: CharacterId } = {};
let latestState: MatchState | null = null;
let inputTimer: ReturnType<typeof setTimeout> | null = null;
// オンライン軽量化: ハートビート送信ループが有効かどうか (start/stopInputLoop)。
let inputLoopActive = false;
let seq = 0;
let currentInput: FighterInput = { left: false, right: false, jump: false, attack: false, down: false, shield: false, up: false, special: false, grab: false, taunt: false };
let stateCb: ((snap: FighterSnapshot) => void) | null = null;
// P0-D: 直近スナップショットのサーバーティック + 受信時刻 (estTick の基準)。
let snapTick = -1;
let snapAtLocal = 0;
// O-NEW198: 入力刻みの片道遅延補正。target = 自分の測定済み RTT (netstats
// の p90) から求めた片道推定、applied = 実際に刻みへ足している量。
// applied は estimateTick のたびにスルーレート制限付きで target へ寄せる
// (fighterPredict.ts)。未計測の間はどちらも 0 で従来動作になる。
// 自分の RTT だけを使う (遅延均等はサーバーの D が担う。D は遅い方基準
// なので、速い側が D から逆算すると刻みが未来へ行き過ぎる)。
let oneWayTargetMs = 0;
let oneWayAppliedMs = 0;
let oneWaySampleAtMs = 0; // 最後に有効な自分の RTT を受けた時刻 (performance.now)
let oneWayAdvancedAtMs = 0; // applied を最後に寄せた時刻
// RT-P1-8: スナップショット途絶 (同期切れ) しているかどうか。
// estimateTick が 60Hz の入力ループから呼ばれるたびに判定する
// (専用タイマーは持たない。入力ループが止まれば判定も止まる)。
let syncStalled = false;
// RT-P1-8 (C班追補): 入力ループ開始時刻。最初のスナップショットが
// 1 秒以上来ない場合も同期切れとみなす (開始直後にサーバーが死んだ場合)。
// resetTickEstimate で 0 に戻す (ロビー待機中はループが回らないため誤検出しない)。
let inputLoopStartedAt = 0;
// P0-D: 送信済みティックの単調増加の下限 (後戻り防止)。
let lastSentTick = 0;
let netStatsCb: ((stats: FighterNetStats) => void) | null = null;
let delayCb: ((info: FighterDelayInfo) => void) | null = null;
let startCb: ((info: FighterStartInfo) => void) | null = null;
let endCb: ((info: FighterEndInfo) => void) | null = null;
// N-FFA-UI: ロビーの参加者一覧を受け取るコールバック。
let lobbyCb: ((info: FighterLobbyInfo) => void) | null = null;
let errorCb: ((message: string) => void) | null = null;
let rematchRequestCb: ((info: FighterRematchRequestInfo) => void) | null = null;
let rematchDeclinedCb: ((info: FighterRematchDeclinedInfo) => void) | null = null;
let opponentDisconnectedCb: ((info: FighterOpponentConnInfo) => void) | null = null;
let desyncCb: ((info: FighterDesyncInfo) => void) | null = null;
// N-DESYNC-RESYNC: サーバーからの再同期通知を受け取るコールバック。
let resyncCb: ((info: FighterResyncInfo) => void) | null = null;
// N-DESYNC: 直近で適用したスナップショットの tick + チェックサム
// (次の fighter:input に載せてサーバーへ返す)。-1 = 未受信。
let opponentReconnectedCb: ((info: FighterOpponentConnInfo) => void) | null = null;
// O-REM1: 試合終了後に相手が抜けた (リマッチ待ちの解除用)。
let opponentLeftCb: ((info: FighterOpponentConnInfo) => void) | null = null;
// RT-P1-2: 部屋が閉じられた通知 (作成者の離脱・切断・5分掃除で部屋が消えたとき)。
let roomClosedCb: ((info: FighterRoomClosedInfo) => void) | null = null;
// RT-P1-8: スナップショット途絶 (同期切れ) の通知を受け取るコールバック。
let syncStallCb: ((info: FighterSyncStallInfo) => void) | null = null;
// P1-1: クイックプレイの待機中通知・キュー外れ通知。
let quickplayStatusCb: ((info: FighterQuickplayStatus) => void) | null = null;
let quickplayRemovedCb: ((info: FighterQuickplayRemovedInfo) => void) | null = null;
// V-2417-NEW1: ポーズ確定 / 再開 / 拒否の通知。
let pauseCb: ((info: FighterPauseInfo) => void) | null = null;
let resumeCb: ((info: FighterResumeInfo) => void) | null = null;
let pauseRejectedCb: ((info: FighterPauseRejectedInfo) => void) | null = null;
// V-2417-NEW1: ポーズ/再開のワンショットフラグ。次の fighter:input に
// 1回だけ載せる (60Hz ループの繰り返し送信には載せない)。
let pauseFlag = false;
let resumeFlag = false;
// N-BGM2-2: アリーナ式レディアップの開始 / 終了を受け取るコールバック。
let readyWaitCb: ((info: FighterReadyWaitInfo) => void) | null = null;
let readyDoneCb: ((info: FighterReadyDoneInfo) => void) | null = null;
// N-ARENA: 観戦モードの状態。観戦中は module の matchId (対戦者用) は
// 使わず、spectateMatchId で照合する。入力は送らない (sendInput と
// startInputLoop の両方でガードする)。
let spectating = false;
let spectateMatchId: string | null = null;
let spectateCode: string | null = null;
let spectatePassword: string | null = null;
let spectatorCount = 0;
let specStateCb: ((snap: FighterSpectatorSnapshot) => void) | null = null;
let arenaUpdateCb: ((info: FighterArenaUpdate) => void) | null = null;
let kickedCb: ((info: FighterKickedInfo) => void) | null = null;
// N-2515-NEW-A (0706): 待機列からの除外通知 (fighter:arena-queue-blocked) を
// 受け取るコールバック。
let arenaQueueBlockedCb: ((info: FighterArenaQueueBlockedInfo) => void) | null = null;
let arenaMatchVoidedCb: ((info: FighterArenaMatchVoidedInfo) => void) | null = null;
// N-2306-NEW1/2/3/8: ローテーション・ルール変更・定型文・CPU交代の
// 通知を受け取るコールバック。
let arenaMessageCb: ((info: FighterArenaMessageInfo) => void) | null = null;
let tauntMessageCb: ((info: FighterTauntMessageInfo) => void) | null = null; // O-NEW133
let arenaRotationCb: ((info: FighterArenaRotationInfo) => void) | null = null;
let arenaRulesChangedCb: ((info: FighterArenaRulesChangedInfo) => void) | null = null;
let cpuTakeoverCb: ((info: FighterCpuTakeoverInfo) => void) | null = null;
let cpuReturnCb: ((info: FighterCpuTakeoverInfo) => void) | null = null;
// N-2306-NEW1/4: ローテーションでリングに入った・抜けた本人への直接通知。
let arenaJoinedRingCb: ((info: FighterArenaJoinedRingInfo) => void) | null = null;
let arenaLeftRingCb: ((info: FighterArenaLeftRingInfo) => void) | null = null;
// O-NEW172: 待機列在籍の記録。再接続時に fighter:arena-join-queue を
// 再送して順番を継続し (サーバーは切断猶予中なら同じ順番を返す)、
// 位置を画面へ通知する。従来は再接続で順番だけ消え表示が残っていた。
let arenaQueuePayload: Record<string, unknown> | null = null;
let arenaQueuePositionCb: ((position: number | null) => void) | null = null;

// O-NEW207: 参加操作を開始し、その世代を返す (前の未完了操作は無効化)。
function beginJoinOperation(): number {
  joinGeneration += 1;
  qpAwaitingStart = false;
  pendingJoinGeneration = joinGeneration;
  return joinGeneration;
}
// O-NEW207: キャンセル・退出で送信中の参加操作を無効化する。
function invalidateJoinOperations(): void {
  joinGeneration += 1;
  qpAwaitingStart = false;
  pendingJoinGeneration = null;
}
// O-NEW207: ack 到着時に呼ぶ。世代が現行なら true (状態を設定してよい)。
function finishJoinOperation(gen: number): boolean {
  if (pendingJoinGeneration === gen) pendingJoinGeneration = null;
  return gen === joinGeneration;
}
// O-NEW207: 世代不一致の ack は状態を設定せず cancelled として返す
// (呼び出し側の画面も古い成功で復活させない)。サーバー側では参加が
// 成立してしまっている場合があるため、新しい所属・送信中操作が何も
// 無いときだけ後片付け (キュー取消・退出) を送る。新しい所属がある
// ときは送らない (fighter:leave は現在の所属を抜けてしまうため)。
function discardStaleJoinAck(res: FighterAck, kind: "quickplay" | "match"): FighterAck {
  if (res.ok && pendingJoinGeneration === null && !qpQueued && !matchId && !spectating && !arenaQueuePayload) {
    const socket = getSocket();
    if (socket.connected) {
      if (kind === "quickplay" && res.queued) socket.emit("fighter:quickplay-cancel", {});
      else if (kind === "quickplay" && res.matched) socket.emit("fighter:leave", {});
      else if (kind === "match" && res.matchId) socket.emit("fighter:leave", { matchId: res.matchId });
    }
  }
  return { ok: false, error: "cancelled" };
}
let listenersBound = false;
// オンライン軽量化: 補間用スナップショットバッファ (fighterPredict.ts)。
// fighter:state 受信時に積み、描画側が sampleOnlineDisplay で引く。
// 試合の開始・作成・参加・退出 (resetTickEstimate) で捨てる。
const snapshotBuffer = new SnapshotBuffer<MatchState>();
const displaySample: SnapshotSample<MatchState> = {
  prev: null as unknown as MatchState, curr: null as unknown as MatchState,
  alpha: 1, extrapolateTicks: 0, displayMs: 74,
};

// LOAD-C (2026-12-14 オンライン安定性班): 画面側コールバックの例外で
// ソケット受信処理ごと落ちないようにする。従来は onState (約500行の
// スナップショット処理) 等が例外を投げると socket.io の受信ループへ
// 伝播し、以降のスナップショット処理・入力送信の前提状態が壊れたまま
// 試合が固まる経路があった。コールバックは必ずここ経由で呼ぶ。
function safeCall<T>(cb: ((arg: T) => void) | null, arg: T): void {
  if (!cb) return;
  try { cb(arg); } catch { /* 画面側の例外で通信層を落とさない */ }
}

// N-BGM2: クイックプレイ待機中の維持 ping (30秒ごと)。サーバー側の
// fighter:quickplay-ping は「ファイター画面外でも30秒ごとに ping を
// 送る想定」で作られているが、クライアントはどこからも送っていなかった。
// キューに入っている間だけ送る (qpQueued が false になったら止める)。
// 5秒のレート制限に当たらないよう 30秒間隔・送信中は重ねない。
let qpPingTimer: ReturnType<typeof setInterval> | null = null;
let qpPingInFlight = false;
function startQuickplayPingLoop() {
  if (qpPingTimer) return;
  qpPingTimer = setInterval(() => {
    if (!qpQueued || qpPingInFlight) return;
    const socket = getSocket();
    if (!socket.connected) return;
    qpPingInFlight = true;
    // ack が返らなくても次の周期で送れるよう、保険でフラグを戻す。
    // LOAD-C: ack が返ったら保険タイマーは消す (30秒周期で溜めない)。
    const guard = setTimeout(() => { qpPingInFlight = false; }, 8000);
    socket.emit("fighter:quickplay-ping", {}, () => { qpPingInFlight = false; clearTimeout(guard); });
  }, 30000);
}
function stopQuickplayPingLoop() {
  if (qpPingTimer) { clearInterval(qpPingTimer); qpPingTimer = null; }
  qpPingInFlight = false;
}

// N-BGM2: ファイター画面 (FighterOnline) がマウントされているかどうか。
// RealtimeConnector のグローバルな fighter:start 通知が、画面内にいるときは
// 黙る (FighterOnline 自身が試合開始を処理するため) ための旗。
let fighterScreenActive = false;
/** N-BGM2: ファイター画面の表示状態を登録する (FighterOnline のマウント時に呼ぶ)。 */
export function setFighterScreenActive(active: boolean) {
  fighterScreenActive = active;
}
/** N-BGM2: ファイター画面が表示中かどうか (グローバル通知の抑止判定用)。 */
export function isFighterScreenActive(): boolean {
  return fighterScreenActive;
}

// O-COOP: 協力プレイ (同じ端末の2人目) の入力。サーバーが fighter:start に
// coop + coopSlot を載せた試合でのみ有効になる (サーバー対応前は常に無効)。
// 有効な間は 60Hz の入力送信に bits2 (相方の入力の12ビットパック) を載せる。
// サーバーは未知のフィールドを無視するため、対応前でも送って害はない。
let coopActive = false;
let coopSlot: number | null = null;
let coopInput: FighterInput | null = null;
/** O-COOP: 協力プレイの有効/無効と相方のスロットを設定する (fighter:start の coop 応答用)。 */
export function setCoopActive(active: boolean, slot?: number) {
  coopActive = active;
  coopSlot = active && typeof slot === "number" ? slot : null;
  if (!active) coopInput = null;
}
/** O-COOP: 協力プレイ中かどうか。 */
export function isCoopActive(): boolean {
  return coopActive;
}
/** O-COOP: 相方 (同じ端末の2人目) の最新入力を保持する (60Hz ループが読む)。 */
export function setCoopInput(input: FighterInput | null) {
  coopInput = input;
}

/** N-BGM2: キュー維持 ping を1回送る (待機秒数の確認用。qpQueued のときだけ有効)。 */
export async function sendQuickplayPing(): Promise<{ ok: boolean; waitSec?: number; error?: string }> {
  bindListeners();
  const res = await emitWithAck("fighter:quickplay-ping", {});
  if (!res.ok) return { ok: false, error: res.error };
  return { ok: true, waitSec: typeof res.waitSec === "number" ? res.waitSec : undefined };
}

/** N-WARN-TIMING2: 利用停止ゲートの照会結果。 */
export type FighterPenaltyGateResult = {
  ok: boolean;
  error?: string;
  blocked?: boolean;
  warning?: boolean;
  warningText?: string | null;
  suspendedUntil?: number | null;
  suspendReason?: string | null;
  disconnects?: number;
  griefs?: number;
};
/** N-WARN-TIMING2: 切断・放置/自滅ペナルティのゲート状態をサーバーへ照会する
 * (ロビー表示・モード選択時用。サーバーは 1ソケットあたり 6秒に1回まで)。
 * 失敗時 (rate-limited / timeout) は ok: false を返し、呼び出し側は
 * 保存済みのペナルティ表示を残すこと。 */
export async function queryPenaltyGate(): Promise<FighterPenaltyGateResult> {
  bindListeners();
  const res = await emitWithAck("fighter:penalty-gate", {}, 8000);
  if (!res.ok) return { ok: false, error: res.error };
  // 注意: FighterAck.warning は文字列 (警告文) のため、サーバーが返す
  // warning 真偽値 (boolean) は warningText の有無から導出する
  // (warning のとき warningText は必ず非空になる)。
  const warningText = res.warningText ?? null;
  return {
    ok: true,
    blocked: res.blocked === true,
    warning: typeof warningText === "string" && warningText.length > 0,
    warningText,
    suspendedUntil: res.suspendedUntil ?? null,
    suspendReason: res.suspendReason ?? null,
    disconnects: res.disconnects ?? 0,
    griefs: res.griefs ?? 0,
  };
}

/** N-BGM2-2: アリーナ式レディアップ (本家 Battle Arena: 開始時に全員へ
 * 15秒の準備時間)。サーバーが fighter:ready-wait で送る。ready は
 * スロットごとの準備完了 (自分の到着も含む)。 */
export type FighterReadyWaitInfo = {
  matchId: string;
  deadline: number;
  ready: boolean[];
  /** O-NEW131: アリーナ試合かどうか (期限切れ時の扱いがコード対戦と違うため
   * 待機文言を分岐する。旧サーバーでは undefined = コード対戦扱い)。 */
  arena?: boolean;
};
/** N-BGM2-2: レディアップの終了 (全員準備完了 or 15秒経過)。 */
export type FighterReadyDoneInfo = { matchId: string };

/** N-REPLAY-ONL2-2: 入力リプレイ (v2) の再生に必要な試合設定。サーバーが
 * fighter:replay の応答に載せる (対応前は無いので、その場合は保存済み
 * メタ + 既定値で補う。matchSeed は設定から決定的に導出されるため、
 * 設定が同じなら無くても同じ値になる)。 */
export type FighterReplayConfig = {
  stageId: string;
  stageForm?: string;
  players: { name: string; charId: CharacterId; team?: number; isCpu?: boolean; cpuLevel?: number; ctl?: FighterCtlSettings }[];
  stocks: number;
  timeLimit: number;
  /** S-2911-NEW125: タイム戦 (本家 Time)。true のとき無限ストック・ポイント制。
   * S-2911-NEW154: オンラインも fighter:create 経由で送れるようになった
   * (createMatch / createArena / updateArenaRules)。 */
  timeBattle?: boolean;
  /** O-NEW201: スロット順の開始時ダメージ (0〜300%)。旧サーバーの
   * config には無い (無し = ハンデなしで再生する後方互換)。 */
  handicaps?: number[];
  /** O-NEW201: アンダードッグブースト。旧サーバーでは無し = オフ。 */
  underdogBoost?: boolean;
  staminaHp: number;
  fsMeterOn: boolean;
  itemsOn: boolean;
  teamMode: boolean;
  teamAttack: boolean;
  launchRate: number;
  hazardsOn: boolean;
  tapJump: boolean;
  stickSensitivity: number;
  /** O-NEW109: 部屋全体の A+Bスマッシュ (旧リプレイは無し = オフ。
   * プレイヤー別は players[].ctl)。 */
  abSmash?: boolean;
  matchSeed: number;
  colors?: number[];
};
/** N-REPLAY-ONL2-2: 1 フレーム分の入力記録。2人対戦は {a, b, n}
 * (後方互換)、3人以上は {inputs, n}。 */
export type FighterReplayFrame =
  | { a: FighterInput; b: FighterInput; n: number }
  | { inputs: FighterInput[]; n: number };

/** N-REPLAY-ONL2: サーバー記録の入力ペア (リプレイ用) の取得結果。 */
export type FighterReplayFetchResult = {
  ok: boolean;
  error?: string;
  frames?: FighterReplayFrame[];
  total?: number;
  truncated?: boolean;
  /** N-REPLAY-ONL2-2: 再生用の試合設定 (サーバー対応後に載る)。 */
  config?: FighterReplayConfig;
};
/** N-REPLAY-ONL2: 今の対戦の入力ペアをサーバーから取る (2〜8人対戦を記録)。
 * 試合終了直後 (結果画面) に呼ぶこと。match.state が破棄された後は
 * no-replay になる。5000件超は末尾だけ返る (truncated)。 */
export async function fetchMatchReplayInputs(): Promise<FighterReplayFetchResult> {
  bindListeners();
  if (!matchId) return { ok: false, error: "no-match" };
  const res = await emitWithAck("fighter:replay", {}, 15000);
  if (!res.ok) return { ok: false, error: res.error };
  const raw = res as unknown as { frames?: unknown; total?: number; truncated?: boolean; config?: FighterReplayConfig };
  if (!Array.isArray(raw.frames)) return { ok: false, error: "failed" };
  return { ok: true, frames: raw.frames as FighterReplayFrame[], total: raw.total, truncated: raw.truncated === true, config: raw.config };
}

/** N-REPLAY-ONL2-2: 共有リプレイの1件 (一覧用。data は含まない)。 */
export type FighterSharedReplayEntry = {
  id: string;
  title?: string | null;
  stageId?: string | null;
  playerCount?: number;
  createdAt: number;
  owner?: boolean;
  /** O-NEW102: Yeah! 数と自分の Yeah! 有無 (旧サーバー応答では undefined)。 */
  yeahCount?: number;
  yeahed?: boolean;
};
/** O-NEW102: 共有リプレイ一覧の検索・並べ替えパラメータ (すべて任意)。 */
export type FighterSharedReplayListParams = {
  q?: string;
  sort?: "date" | "popular" | "recommended";
  stageId?: string;
  playerCount?: number;
  hot?: boolean;
  // O-NEW223: 並べ替え順ごとのキー (サーバーの nextCursor をそのまま返す)。
  cursor?: { createdAt: number; id: string; yeahCount?: number; recentYeah?: number };
};
export type FighterSharedReplayCursor = NonNullable<FighterSharedReplayListParams["cursor"]>;
/** N-REPLAY-ONL2-2: 入力リプレイ JSON をサーバーへアップロードして共有する
 * (共有リプレイとして保存。自分のアップロードは一覧から再生・削除できる)。
 * data は download 済みの v2 JSON (version/config/frames を含むもの)。
 * サイズはサーバー側で 2MB まで。 */
export async function uploadFighterReplay(data: unknown, title?: string): Promise<{ ok: boolean; id?: string; error?: string }> {
  bindListeners();
  // O-NEW212: タイトルは data 外で送る (data はホワイトリストで title が落ちる)。
  const res = await emitWithAck("fighter:replay-upload", { data, ...(title && title.trim() ? { title: title.trim().slice(0, 100) } : {}) }, 20000);
  if (!res.ok) return { ok: false, error: res.error };
  const raw = res as unknown as { id?: string };
  if (typeof raw.id !== "string" || !raw.id) return { ok: false, error: "failed" };
  return { ok: true, id: raw.id };
}
/** N-REPLAY-ONL2-2: 共有リプレイの一覧を取る (自分が上げたもの + 最近のもの)。
 * O-NEW102: 検索・並べ替え・Hot! の任意パラメータ付き (無引数は従来通り)。 */
export async function fetchSharedReplayList(params?: FighterSharedReplayListParams): Promise<{ ok: boolean; entries?: FighterSharedReplayEntry[]; nextCursor?: FighterSharedReplayCursor | null; error?: string }> {
  bindListeners();
  const res = await emitWithAck("fighter:replay-list", params ?? {}, 10000);
  if (!res.ok) return { ok: false, error: res.error };
  const raw = res as unknown as { entries?: unknown; nextCursor?: unknown };
  if (!Array.isArray(raw.entries)) return { ok: false, error: "failed" };
  const nc = raw.nextCursor && typeof raw.nextCursor === "object"
    ? raw.nextCursor as FighterSharedReplayCursor : null;
  return { ok: true, entries: raw.entries as FighterSharedReplayEntry[], nextCursor: nc };
}
/** N-REPLAY-ONL2-2: 共有リプレイを ID で取る (再生用の JSON 全体が返る)。 */
export async function fetchSharedReplayById(id: string): Promise<{ ok: boolean; data?: unknown; error?: string }> {
  bindListeners();
  if (!id) return { ok: false, error: "failed" };
  const res = await emitWithAck("fighter:replay-get", { id }, 15000);
  if (!res.ok) return { ok: false, error: res.error };
  const raw = res as unknown as { data?: unknown };
  if (!raw.data || typeof raw.data !== "object") return { ok: false, error: "failed" };
  return { ok: true, data: raw.data };
}
/** O-NEW102: 共有リプレイへの Yeah! を付け外しする (トグル)。 */
export async function toggleSharedReplayYeah(id: string): Promise<{ ok: boolean; yeahed?: boolean; yeahCount?: number; error?: string }> {
  bindListeners();
  if (!id) return { ok: false, error: "failed" };
  const res = await emitWithAck("fighter:replay-yeah", { id }, 10000);
  if (!res.ok) return { ok: false, error: res.error };
  const raw = res as unknown as { yeahed?: boolean; yeahCount?: number };
  return { ok: true, yeahed: raw.yeahed === true, yeahCount: typeof raw.yeahCount === "number" ? raw.yeahCount : undefined };
}
/** O-NEW102: 共有リプレイを通報する (理由は暫定3択。詳細は任意500字まで)。 */
export type FighterReplayReportReason = "不適切な内容" | "チート" | "その他";
export async function reportSharedReplay(id: string, reason: FighterReplayReportReason, details?: string): Promise<{ ok: boolean; error?: string }> {
  bindListeners();
  if (!id) return { ok: false, error: "failed" };
  const res = await emitWithAck("fighter:replay-report", { id, reason, details }, 10000);
  if (!res.ok) return { ok: false, error: res.error };
  return { ok: true };
}
/** N-REPLAY-ONL2-2: 自分が上げた共有リプレイを削除する。 */
export async function deleteSharedReplay(id: string): Promise<{ ok: boolean; error?: string }> {
  bindListeners();
  if (!id) return { ok: false, error: "failed" };
  const res = await emitWithAck("fighter:replay-delete", { id });
  if (!res.ok) return { ok: false, error: res.error };
  return { ok: true };
}

// O-NEW227: 部屋作成・キュー入り・リマッチ申込は操作IDを付け、ack
// タイムアウト後の同じ内容の再試行では同じIDを使い回す。サーバーは
// 同じIDの再送に前回の結果を返すため、幽霊の部屋・キューが二重化
// しない。ack が返った (成功・失敗とも) 操作はIDを捨て、次は新規。
const FIGHTER_OP_ID_EVENTS = new Set(["fighter:create", "fighter:quickplay", "fighter:rematch"]);
const fighterOpIdCache = new Map<string, { opId: string; at: number; timedOut: boolean }>();
function fighterPayloadWithOpId(event: string, payload: unknown): { payload: unknown; settle: (timedOut: boolean) => void } {
  if (!FIGHTER_OP_ID_EVENTS.has(event) || !payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { payload, settle: () => {} };
  }
  let key = event;
  try { key = event + "\n" + JSON.stringify(payload); } catch { return { payload, settle: () => {} }; }
  const now = Date.now();
  const prev = fighterOpIdCache.get(key);
  const opId = prev && prev.timedOut && now - prev.at < 60000
    ? prev.opId
    : Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  fighterOpIdCache.set(key, { opId, at: now, timedOut: false });
  return {
    payload: { ...(payload as Record<string, unknown>), __opId: opId },
    settle: (timedOut: boolean) => {
      if (timedOut) {
        const cur = fighterOpIdCache.get(key);
        if (cur && cur.opId === opId) fighterOpIdCache.set(key, { opId, at: Date.now(), timedOut: true });
      } else {
        const cur = fighterOpIdCache.get(key);
        if (cur && cur.opId === opId) fighterOpIdCache.delete(key);
      }
    },
  };
}

function emitWithAck(event: string, payload: unknown, timeoutMs = 8000): Promise<FighterAck> {
  const socket = getSocket();
  const op = fighterPayloadWithOpId(event, payload);
  payload = op.payload;
  return new Promise((resolve) => {
    let done = false;
    // LOAD-C (2026-12-14): 未接続のまま socket.emit すると socket.io が
    // パケットをバッファし、タイムアウトで失敗を返した後でも再接続時に
    // 古い fighter:create / join / quickplay 等が遅れて送られる (幽霊の
    // 部屋・キュー入りが後から発生する)。接続できるまで送信を保留し、
    // 期限内に接続できなければ送らずに timeout を返す。初回接続待ち
    // (マウント直後の recover 等) は従来通り接続後に送られる。
    const deadline = Date.now() + timeoutMs;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (res: FighterAck) => {
      if (done) return;
      done = true;
      op.settle(res.error === "timeout"); // O-NEW227
      if (timer) clearTimeout(timer);
      socket.off("connect", onConnect);
      resolve(res);
    };
    const send = () => {
      const remain = deadline - Date.now();
      if (remain <= 0) { finish({ ok: false, error: "timeout" }); return; }
      timer = setTimeout(() => finish({ ok: false, error: "timeout" }), remain);
      socket.emit(event, payload, (res: FighterAck) => {
        finish(res && typeof res === "object" ? res : { ok: false, error: "failed" });
      });
    };
    const onConnect = () => { if (!done) send(); };
    if (socket.connected) {
      send();
    } else {
      timer = setTimeout(() => finish({ ok: false, error: "timeout" }), timeoutMs);
      socket.once("connect", onConnect);
    }
  });
}

function reportAckError(res: FighterAck) {
  if (res.ok || !errorCb) return;
  safeCall(errorCb, ERROR_TEXT[res.error || "failed"] || ERROR_TEXT.failed);
}

/** P1-2: 入力のビットパック (帯域の削減)。10項目の真偽値を1数値に詰める。
 * left=1, right=2, jump=4, attack=8, down=16, shield=32, up=64,
 * special=128, grab=256, taunt=512。送信は約150B → 約40B になる。
 * サーバーは bits を受け取ったら10項目に戻す (旧形式の input オブジェクトも
 * 受け付ける)。seq と tick は残す (順序・遅延計算に要る)。
 * N-2207-TAUNTDIR: 挑発の方向 (tauntDir) をビット 10-11 に追加する
 * (0=横/未指定、1=上、2=下。12ビットパック)。古いクライアントは 10 ビット
 * しか送らないため、サーバーは上位ビットが無ければ side 扱いにする
 * (エンジン側も input.tauntDir ?? "side" でフォールバックする)。サーバー側の
 * 展開も 12 ビット対応が必要 (報告のパッチ案参照)。 */
export function packFighterInput(input: FighterInput): number {
  let bits = 0;
  if (input.left) bits |= 1;
  if (input.right) bits |= 2;
  if (input.jump) bits |= 4;
  if (input.attack) bits |= 8;
  if (input.down) bits |= 16;
  if (input.shield) bits |= 32;
  if (input.up) bits |= 64;
  if (input.special) bits |= 128;
  if (input.grab) bits |= 256;
  if (input.taunt) bits |= 512;
  // N-2207-TAUNTDIR: 挑発の方向 (tauntDir) をビット 10-11 に載せる。
  if (input.tauntDir === "up") bits |= 1024;
  else if (input.tauntDir === "down") bits |= 2048;
  // DI/LSI のアナログ倒し量 (stickX/stickY) を 15 段階量子化で載せる
  // (stickX=ビット14-18、stickY=ビット19-23。先頭ビットが有無。
  // ビット12/13 はポーズ/再開要求のため空ける)。旧サーバーは 0xfff
  // マスクで上位ビットを落とすため二値入力として安全に動く。サーバー側
  // 展開 (server.js の bits 展開) が対応して初めてアナログが効く。
  const quantizeStick = (v: number) => Math.round(Math.max(-1, Math.min(1, v)) * 7) + 7;
  if (input.stickX != null) bits |= (1 << 14) | (quantizeStick(input.stickX) << 15);
  if (input.stickY != null) bits |= (1 << 19) | (quantizeStick(input.stickY) << 20);
  return bits;
}

/** P1-2: ビットパックされた入力を10項目の真偽値に戻す (検証・互換用)。
 * N-2207-TAUNTDIR: ビット 10-11 から tauntDir も戻す (無ければ "side")。 */
export function unpackFighterInput(bits: number): FighterInput {
  // ビット12/13 (ポーズ/再開) を除き、アナログ分 (ビット14-23) まで読む。
  const b = Math.floor(bits) & 0xffcfff;
  const tauntDirBits = (b >> 10) & 3;
  return {
    left: !!(b & 1), right: !!(b & 2), jump: !!(b & 4), attack: !!(b & 8),
    down: !!(b & 16), shield: !!(b & 32), up: !!(b & 64), special: !!(b & 128),
    grab: !!(b & 256), taunt: !!(b & 512),
    tauntDir: tauntDirBits === 1 ? "up" : tauntDirBits === 2 ? "down" : "side",
    ...(b & (1 << 14) ? { stickX: (((b >> 15) & 15) - 7) / 7 } : {}),
    ...(b & (1 << 19) ? { stickY: (((b >> 20) & 15) - 7) / 7 } : {}),
  };
}

// N-DESYNC: スナップショットの簡易チェックサム (状態ハッシュ)。
// サーバー (server.js) の fighterStateChecksum と同一の式を使うこと。
export function fighterStateChecksum(state: MatchState, tick: number): number {
  let h: number = (tick | 0) >>> 0;
  const fs = state?.fighters ?? [];
  for (const f of fs) {
    // LOAD-C: 壊れたスナップショット (null 要素・NaN) で例外を出さない。
    // 正常な状態では従来と同一の値になる (サーバー側の式と一致)。
    h = (Math.imul(h, 31) + (Math.round(f?.x || 0) | 0)) >>> 0;
    h = (Math.imul(h, 31) + (Math.round(f?.y || 0) | 0)) >>> 0;
    h = (Math.imul(h, 31) + Math.round((f?.damage || 0) * 10)) >>> 0;
    h = (Math.imul(h, 31) + ((f?.stocks || 0) | 0)) >>> 0;
    h = (Math.imul(h, 31) + ((f?.respawn || 0) > 0 ? 1 : 0)) >>> 0;
  }
  return h >>> 0;
}

// N-DESYNC: 直近で適用したスナップショットの tick + チェックサム。
let lastAckTick = -1;
let lastAckHash = 0;

/** V-2417-NEW1: 現在の入力を1回送る (ポーズ/再開のワンショットフラグ付き)。
 * フラグは送信した直後に消す (繰り返し送信には載せない)。未接続のときは
 * フラグを残したまま返る (次の送信で載る。requestPause/requestResume は
 * 呼び出し時に接続を確認するため、通常は起きない)。 */
// LOAD-C (2026-12-14): 直近に送った入力ビットと送信時刻 (重複送信の間引き用)。
let lastEmitBits = -1;
let lastEmitBits2 = -1;
let lastEmitAtMs = 0;
// オンライン軽量化: ackTick/ackHash は変化したときだけ載せる (スナップショットは
// 30Hz・入力は60Hzのため、毎回載せると半分が同じ値の繰り返しになる)。
let lastSentAckTick = -1;

/** 数値の十進桁数 (ワイヤバイト概算用。JSON.stringify を呼ばない)。 */
function inputDigits(n: number): number {
  let d = 1;
  let v = Math.abs(Math.floor(n));
  while (v >= 10) { v = Math.floor(v / 10); d += 1; }
  return d;
}

function emitInputNow() {
  if (!matchId) return;
  const socket = getSocket();
  if (!socket.connected) {
    // 切断中もハートビートの期限は回し続ける (再接続した瞬間に供給が戻る)。
    scheduleInputHeartbeat();
    return;
  }
  // LOAD-C + オンライン軽量化 (2026-12-15): 画面側の入力ループ (60Hz) の
  // 即時送信とここの 60Hz ループが重なり、同一入力が約120回/秒送られていた
  // (サーバーのレート制限も120回/秒のため、タイマーの揺れで束になると
  // 正規の入力まで捨てられる)。bits/bits2 が変わったら即時送信し
  // (入力遅延を増やさない)、無変化の間は15ms間隔のハートビートだけ送る。
  // サーバーはティック付き入力キューが空になるとドロップとして数え、
  // ドロップ率が上がると遅延フレーム D を上げるため、無変化でも60Hz相当の
  // 供給は止められない (15ms間引きでも供給間隔は最大約16.7msのまま)。
  // ポーズ/再開フラグはワンショットのため必ず即送る。
  const bitsNow = packFighterInput(currentInput);
  const bits2Now = coopActive && coopInput ? packFighterInput(coopInput) : -1;
  const nowMs = performance.now();
  const changed = bitsNow !== lastEmitBits || bits2Now !== lastEmitBits2;
  if (!changed && !pauseFlag && !resumeFlag && nowMs - lastEmitAtMs < 15) {
    perfRecordInputSkip();
    return;
  }
  lastEmitBits = bitsNow;
  lastEmitBits2 = bits2Now;
  lastEmitAtMs = nowMs;
  seq += 1;
  // P0-D: 入力にティック刻みを付ける。
  // P1-2: 入力はビットパックして送る (約150B → 約40B)。
  // N-DESYNC: 直近スナップショットの ack (tick + チェックサム) を載せる。
  //   ただし変化したときだけ (上記)。サーバーは最新 ack を保持するだけ
  //   なので、同じ値の再送はデシンク検出に何も足さない。
  // O-COOP: 協力プレイ中は相方の入力も bits2 に載せる (サーバーは
  // coopSlot の入力として適用する。未対応サーバーは無視する)。
  // V-2417-NEW1: ポーズ/再開の要求フラグを bits に OR する (ビット12/13。
  // 旧サーバーは 0xfff でマスクするため無視される)。
  // オンライン軽量化: matchId は送らない (サーバーの fighter:input は
  // 読まず、ソケットから試合を引く。server.js で確認済み)。
  // protocolVersion は入場系ハンドラで検査済みのため、入力では初回と
  // 600seqごと (約10秒) だけ載せて定期検査を残す (未送信は旧クライアント
  // として通るサーバー仕様のため、間引きで入力が捨てられることはない)。
  const tick = estimateTick();
  const bits = bitsNow | (pauseFlag ? FIGHTER_PAUSE_BIT : 0) | (resumeFlag ? FIGHTER_RESUME_BIT : 0);
  const withAck = lastAckTick >= 0 && lastAckTick !== lastSentAckTick;
  if (withAck) lastSentAckTick = lastAckTick;
  const withVersion = seq % 600 === 1;
  socket.emit("fighter:input", {
    seq, tick, bits,
    ...(withVersion ? { protocolVersion: FIGHTER_PROTOCOL_VERSION } : {}),
    ...(withAck ? { ackTick: lastAckTick, ackHash: lastAckHash } : {}),
    ...(bits2Now >= 0 ? { bits2: bits2Now } : {}),
  });
  pauseFlag = false;
  resumeFlag = false;
  // ワイヤ概算: 42["fighter:input",{...}] のフレーム込み (桁数から算出)。
  let bytes = 42 + inputDigits(seq) + inputDigits(tick) + inputDigits(bits);
  if (withVersion) bytes += 22;
  if (withAck) bytes += 22 + inputDigits(lastAckTick) + inputDigits(lastAckHash);
  if (bits2Now >= 0) bytes += 9 + inputDigits(bits2Now);
  perfRecordInputSend(nowMs, bytes);
  // 送信したら次のハートビート期限をここから16.7ms後に置き直す。
  scheduleInputHeartbeat();
}

/** オンライン軽量化: 無変化時の60Hzハートビート供給。
 * 従来の固定位相 setInterval(60Hz) + 間引き窓だと、タイマーの揺れで
 * 送信間隔が最大約30msまで開き、サーバーの入力キューが空になって
 * ドロップ計数→遅延D上昇を招く恐れがあった。期限を「直近の送信から
 * 16.7ms後」に置くことで、変化時即時送信が期限を後ろへずらし、
 * 送信間隔は常に約16.7ms以内に保たれる (供給は60Hzを割らない)。
 * 間引かれた送信試行では期限を動かさない。 */
function scheduleInputHeartbeat() {
  if (!inputLoopActive) return;
  if (inputTimer) clearTimeout(inputTimer);
  inputTimer = setTimeout(() => {
    inputTimer = null;
    if (!matchId) { stopInputLoop(); return; }
    // V-2417-NEW1: emitInputNow 経由 (ポーズ/再開フラグが立っていれば
    // 次の1回だけ同じパケットに載り、送信直後に消える)。
    emitInputNow();
  }, 1000 / 60);
}

function startInputLoop() {
  // N-ARENA: 観戦中は入力ループを回さない (観戦者は入力を送らない)。
  if (spectating) return;
  stopInputLoop();
  seq = 0;
  // RT-P1-8 (C班追補): ループ開始時刻を覚える (最初のスナップショット途絶の判定用)。
  inputLoopStartedAt = performance.now();
  inputLoopActive = true;
  scheduleInputHeartbeat();
}

/** RT-P1-8: 同期切れ状態の遷移を通知する (遷移時のみ1回だけ送る)。
 * コールバック (onSyncStall) と window カスタムイベント
 * `fighter:sync-stall` (detail: FighterSyncStallInfo) の両方へ送る。
 * window が無い環境 (SSR・単体テスト) ではコールバックだけになる。 */
function setSyncStall(stalled: boolean, stallMs: number) {
  if (syncStalled === stalled) return;
  syncStalled = stalled;
  const info: FighterSyncStallInfo = { stalled, stallMs: stalled ? Math.floor(stallMs) : 0 };
  safeCall(syncStallCb, info);
  try {
    if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
      window.dispatchEvent(new CustomEvent("fighter:sync-stall", { detail: info }));
    }
  } catch { /* noop */ }
}

/** P0-D: 直近スナップショットから現在のサーバーティックを推定する (§3.2.2)。
 * estTick = T0 + floor((now - w0 + 片道補正) / 8.333)。単調増加を保証する。
 * O-NEW198: スナップショットは生成から片道遅延分だけ遅れて届くため、
 * 受信後の経過時間だけでは刻みが送信時点で既に片道分古くなり、サーバー
 * 側の遅延バッファ余裕 (D = 遅い方の片道 + 16ms の 16ms 分) が消えて
 * 到着即適用になる。自分の測定済み RTT から求めた片道推定を足して
 * 送信時点のサーバー現在 tick に合わせ、実効遅延を表示 D と一致させる。
 * 補正量は上限100ms・スルーレート制限付き (fighterPredict.ts)。
 * スナップショットが1秒以上途絶えたら刻みを進めない (復帰時の暴走防止)。
 * スナップショット未受信の間は 0 を送る (サーバーは tick なし扱いと同等に
 * 最新入力として扱う前提。tick=0 は古すぎて捨てられるため実害はない)。 */
function estimateTick(): number {
  if (snapTick < 0) {
    // RT-P1-8 (C班追補): スナップショットが 1 枚も来ていないまま 1 秒以上
    // 経ったら同期切れとみなす (開始直後にサーバーが死んだ場合)。
    // 入力ループが回っていない (ロビー待機中など) ときは判定しない。
    if (inputLoopStartedAt > 0 && performance.now() - inputLoopStartedAt > FIGHTER_SYNC_STALL_MS) {
      setSyncStall(true, performance.now() - inputLoopStartedAt);
    }
    return lastSentTick;
  }
  const nowMs = performance.now();
  const ageMs = nowMs - snapAtLocal;
  if (ageMs > FIGHTER_SYNC_STALL_MS) {
    // RT-P1-8: スナップショットが1秒以上途絶えたら同期切れを通知する
    // (刻みを進めない従来の挙動はそのまま。復帰は次のスナップショット受信時)。
    setSyncStall(true, ageMs);
    // O-NEW198: 途絶中は補正も進めない (復帰時に dt が跳ねないよう
    // 基準時刻だけ更新する)。
    oneWayAdvancedAtMs = nowMs;
    return lastSentTick;
  }
  // O-NEW198: 補正量を目標へ滑らかに寄せる。dt は 250ms で頭打ちにし、
  // タブ停止・ポーズ明けに補正が一気に跳んで刻みが飛ぶのを防ぐ。
  if (oneWayAdvancedAtMs > 0) {
    const dtMs = Math.min(250, Math.max(0, nowMs - oneWayAdvancedAtMs));
    oneWayAppliedMs = advanceOneWayCorrectionMs(oneWayAppliedMs, oneWayTargetMs, dtMs);
  }
  oneWayAdvancedAtMs = nowMs;
  const est = estimateInputTick(snapTick, snapAtLocal, nowMs, oneWayAppliedMs);
  const tick = Math.max(lastSentTick, est);
  lastSentTick = tick;
  return tick;
}

/** 試合の開始・作成・参加・退出時にティック推定を初期化する。
 * リマッチで simTick が 0 に戻るため、古い lastSentTick を残すと
 * 未来すぎる刻みを送り続けてしまう。 */
function resetTickEstimate() {
  // LOAD-C: 新しい試合では重複間引きの状態も捨てる (最初の入力を落とさない)。
  lastEmitBits = -1;
  lastEmitBits2 = -1;
  lastEmitAtMs = 0;
  lastSentAckTick = -1;
  snapshotBuffer.reset();
  resetFighterPerf();
  snapTick = -1;
  snapAtLocal = 0;
  // O-NEW198: 片道補正は直近10秒以内に自分の RTT を測れている場合だけ
  // 引き継ぐ (ロビー待機中に測れた分・すぐのリマッチでは最初から補正が
  // 効く)。古い計測は回線が変わっている可能性があるため捨てる
  // (捨てても最初の netstats で測り直し、スルー制限で滑らかに入る)。
  if (!(oneWaySampleAtMs > 0 && performance.now() - oneWaySampleAtMs <= 10000)) {
    oneWayTargetMs = 0;
    oneWayAppliedMs = 0;
    oneWaySampleAtMs = 0;
  }
  oneWayAdvancedAtMs = 0;
  lastSentTick = 0;
  lastAckTick = -1;
  lastAckHash = 0;
  // RT-P1-8: 新しい試合・退出時は同期切れ状態も捨てる。
  // (C班追補: 前任者は無言で false に戻していたが、画面側が onSyncStall
  // 購読中に遷移を見逃して「同期中…」が残り続けるため、setSyncStall 経由で
  // 通知する。途絶中でなければ setSyncStall は無言の no-op。)
  inputLoopStartedAt = 0;
  setSyncStall(false, 0);
}

function stopInputLoop() {
  inputLoopActive = false;
  if (inputTimer) { clearTimeout(inputTimer); inputTimer = null; }
}

// 疎化スナップショット (2026-12-17): サーバーは fighter:sparse-capable を
// 送ったソケットにだけ、初期値と等しいファイターフィールドを省いた状態を
// 送る (sparse: 1)。復元には createFighter が要るが、fighterEngine を
// 静的 import すると RealtimeConnector 経由で全ページのバンドルに入るため
// 動的 import する (対戦画面では既に読み込み済みのため実質即時)。
// 読み込み前に届いた疎化スナップショットは最新1枚だけ保持して後で適用する。
type SparseCreateFighter = Parameters<typeof restoreSparseState>[1];
let sparseCreateFighter: SparseCreateFighter | null = null;
let sparseRestoreLoading = false;
let pendingSparseApply: (() => void) | null = null;

function ensureSparseRestore(apply: () => void) {
  if (sparseCreateFighter) { apply(); return; }
  pendingSparseApply = apply;
  if (sparseRestoreLoading) return;
  sparseRestoreLoading = true;
  import("@/lib/fighterEngine")
    .then((mod) => {
      sparseCreateFighter = mod.createFighter as SparseCreateFighter;
      const pending = pendingSparseApply;
      pendingSparseApply = null;
      if (pending) pending();
    })
    .catch(() => {
      // 読み込み失敗時は疎化状態を適用できない。次回スナップショットで再試行する。
      sparseRestoreLoading = false;
      pendingSparseApply = null;
    });
}

/** 疎化されていれば復元してから、そうでなければそのまま apply(state) する。 */
function withRestoredState(state: MatchState, sparse: unknown, apply: (state: MatchState) => void) {
  if (!sparse) { apply(state); return; }
  if (sparseCreateFighter) { apply(restoreSparseState(state, sparseCreateFighter)); return; }
  ensureSparseRestore(() => {
    if (sparseCreateFighter) apply(restoreSparseState(state, sparseCreateFighter));
  });
}

function bindListeners() {
  if (listenersBound) return;
  listenersBound = true;
  const socket = getSocket();
  // 疎化スナップショット対応を宣言する (再接続のたびに送り直す)。
  const declareSparseCapable = () => { try { socket.emit("fighter:sparse-capable"); } catch { /* noop */ } };
  socket.on("connect", declareSparseCapable);
  if (socket.connected) declareSparseCapable();
  // P0-C: スナップショットは { state, tick, at } で届く (tick/at が無い
  // 古いサーバーとも動く。その場合は tick=-1 で estTick は 0 のまま)。
  socket.on("fighter:state", (payload: { matchId: string; state: MatchState; tick?: number; at?: number; sparse?: number }) => {
    if (!payload || payload.matchId !== matchId) return;
    withRestoredState(payload.state, payload.sparse, (restored) => {
      applyFighterStatePayload(payload.matchId, restored, payload.tick);
    });
  });
  function applyFighterStatePayload(payloadMatchId: string, state: MatchState, tick?: number) {
    const payload = { matchId: payloadMatchId, state, tick };
    if (payload.matchId !== matchId) return;
    // LOAD-C: 壊れたスナップショット (state 無し・fighters が配列でない) は
    // 捨てて直前の正常な状態を保つ。従来はそのまま画面へ渡り、描画・HUD
    // 処理が毎スナップショット例外を投げて試合が固まる経路があった。
    if (!payload.state || typeof payload.state !== "object" || !Array.isArray(payload.state.fighters)) return;
    // LOAD-C: tick は有限数のときだけ採用する (NaN を入れると推定ティックが
    // NaN のまま二度と戻らず、以降の入力が全て捨てられる)。古い/重複 tick の
    // スナップショット (再接続直後のバースト・順序逆転) も捨てる
    // (同じ tick は同じ sim 状態のため、表示・HUD の巻き戻し防止になる)。
    const tickOk = typeof payload.tick === "number" && Number.isFinite(payload.tick);
    if (tickOk && snapTick >= 0 && (payload.tick as number) <= snapTick) {
      perfRecordSnapshotDrop();
      return;
    }
    const nowMs = performance.now();
    latestState = payload.state;
    if (tickOk) {
      snapTick = payload.tick as number;
      snapAtLocal = nowMs;
      snapshotBuffer.push(payload.tick as number, nowMs, payload.state);
      // N-DESYNC: 適用したスナップショットの tick + チェックサムを覚える
      // (次の fighter:input に載せてサーバーへ返す)。
      lastAckTick = payload.tick as number;
      lastAckHash = fighterStateChecksum(payload.state, payload.tick as number);
      // RT-P1-8: tick 付きスナップショットが届いたので同期切れは解消する。
      // (C班追補: tick 無しの旧サーバーではここに入らない。無条件に解消すると
      // estimateTick の初回途絶判定と往復して true/false が乱発するため)。
      if (syncStalled) setSyncStall(false, 0);
    }
    perfRecordSnapshot(nowMs);
    safeCall(stateCb, { state: payload.state, tick: snapTick, at: nowMs });
  }
  // P0-B: サーバー主導の RTT 計測。サーバーが 2 秒ごとに fighter:ping を送り、
  // ack が返るまでの時間を RTT とする。ここでは即 ack を返すだけ。
  socket.on("fighter:ping", (_payload: { t: number }, ack: (res: Record<string, never>) => void) => {
    if (typeof ack === "function") ack({});
  });
  // P0-B: サーバーから 2 秒ごとに送られる回線統計。
  socket.on("fighter:netstats", (stats: FighterNetStats) => {
    if (!stats || !Array.isArray(stats.rtt) || typeof stats.delayFrames !== "number") return;
    // O-NEW198: 自分のスロットの RTT (p90) から入力刻みの片道補正目標を
    // 更新する。相手の RTT は使わない (遅延均等はサーバーの D が担い、
    // 刻みは各自の送信時点のサーバー現在 tick に合わせるのが正しい)。
    // 目標は EMA (α=0.5、2秒周期) でならし、適用量のスルー制限と
    // 合わせてジッタで刻みが跳ねないようにする。未計測 (null) の回は
    // 直前の目標を保持する。観戦中 (mySlot なし) は入力を送らないため
    // 更新しない。
    if (mySlot != null) {
      const target = oneWayCorrectionTargetMs(stats.rtt[mySlot - 1]);
      if (target != null) {
        oneWayTargetMs = oneWaySampleAtMs > 0 ? oneWayTargetMs + (target - oneWayTargetMs) * 0.5 : target;
        oneWaySampleAtMs = performance.now();
      }
    }
    if (typeof stats.displayMs === "number") snapshotBuffer.setServerDisplayMs(stats.displayMs);
    perfRecordNetStats(mySlot != null ? stats.rtt[mySlot - 1] ?? -1 : -1, stats.delayFrames, stats.displayMs);
    safeCall(netStatsCb, stats);
  });
  // P0-E/P0-F: 遅延フレーム D と表示遅延 K の変更通知。
  socket.on("fighter:delay", (info: FighterDelayInfo) => {
    if (!info || typeof info.delayFrames !== "number" || typeof info.displayMs !== "number") return;
    snapshotBuffer.setServerDisplayMs(info.displayMs);
    perfRecordNetStats(-1, info.delayFrames, info.displayMs);
    safeCall(delayCb, info);
  });
  socket.on("fighter:start", (info: FighterStartInfo) => {
    // P1-1: クイックプレイは matchId がまだ無い状態で fighter:start が
    // 届くため、matchId が未設定ならここで採用する。設定済みで違う
    // matchId のものは古い試合のものとして無視する (従来通り)。
    if (!info || (matchId && info.matchId !== matchId)) return;
    // O-NEW207: matchId 未設定で届く開始は、キュー待機中・参加操作の
    // 送信中・アリーナ待機列在籍中のいずれかでのみ受ける。キャンセル・
    // 退出後に遅れて届いた開始で所属・入力ループを復活させない
    // (即マッチ時は fighter:start が ack より先に届くため送信中を含む)。
    if (!matchId && !qpQueued && !qpAwaitingStart && pendingJoinGeneration === null && !arenaQueuePayload) return;
    qpAwaitingStart = false;
    matchId = info.matchId;
    // O-TAUNT2: quickplay が載っている場合のみ更新（リマッチ時の start には
    // 載らないため、載っていない場合は今の値を保持する）。
    if (typeof info.quickplay === "boolean") matchQuickplay = info.quickplay;
    // P1-1: マッチしたのでキュー待機は終わり (再接続時の入り直し不要)。
    qpQueued = false;
    arenaQueuePayload = null; // O-NEW172
    stopQuickplayPingLoop();
    mySlot = info.you;
    // P0-D: 新しい試合は simTick が 0 から始まるため推定を初期化する。
    resetTickEstimate();
    startInputLoop();
    safeCall(startCb, info);
  });
  // N-2506-NEW-A (0706): 観戦者も fighter:end を受け取る。サーバーは決着を
  // 観戦ルームにも送る (server.js:26356) が、旧照合は対戦者用の matchId
  // だけを見ていたため観戦者には届かず、結果画面は spec-state の over
  // (80ms ゲート次第で約1割しか届かない) 任せになっていた。観戦中は
  // spectateMatchId で照合する (arena-update 等と同じパターン)。
  // spec-state の over による結果表示も残し、どちらか一方でも結果が出る
  // 冗長な形にする (サーバー班は決着時の最終 spec-state 送信も実装中)。
  socket.on("fighter:end", (info: FighterEndInfo) => {
    if (!info || (info.matchId !== matchId && info.matchId !== spectateMatchId)) return;
    stopInputLoop();
    safeCall(endCb, info);
  });
  // N-FFA-UI: ロビーの参加者一覧 (誰かが参加したときにサーバーが全員へ送る)。
  // matchId が未設定 (作成直後の応答待ち) のものは無視する。
  socket.on("fighter:lobby", (info: FighterLobbyInfo) => {
    if (!info || info.matchId !== matchId) return;
    // O-NEW121: 観戦者は userId 付きのまま渡す (旧サーバーの文字列も正規化)。
    safeCall(lobbyCb, { ...info, spectators: fighterSpectatorEntries(info.spectators), pendingSpectators: fighterSpectatorEntries(info.pendingSpectators) });
  });
  // P0-3: 相手からのリマッチ申し込み / 断り。
  socket.on("fighter:rematch-request", (info: FighterRematchRequestInfo) => {
    if (!info || info.matchId !== matchId) return;
    safeCall(rematchRequestCb, info);
  });
  socket.on("fighter:rematch-declined", (info: FighterRematchDeclinedInfo) => {
    if (!info || info.matchId !== matchId) return;
    safeCall(rematchDeclinedCb, info);
  });
  // P0-4: 相手の切断グレース開始 / 復帰。
  socket.on("fighter:opponent-disconnected", (info: FighterOpponentConnInfo) => {
    if (!info || info.matchId !== matchId) return;
    safeCall(opponentDisconnectedCb, info);
  });
  socket.on("fighter:opponent-reconnected", (info: FighterOpponentConnInfo) => {
    if (!info || info.matchId !== matchId) return;
    safeCall(opponentReconnectedCb, info);
  });
  // N-DESYNC: サーバーからのデシンク通知 (fighter:end の直前に届く)。
  socket.on("fighter:desync", (info: FighterDesyncInfo) => {
    if (!info || info.matchId !== matchId) return;
    safeCall(desyncCb, info);
  });
  // N-DESYNC-RESYNC: サーバーからの再同期通知。権威ある最新スナップ
  // ショットをそのまま適用し、ティック推定もそこからやり直す。
  // (次の fighter:input の ack が新しい tick になるため、サーバー側の
  // 陳腐化カウンタも進まない。)
  socket.on("fighter:resync", (info: FighterResyncInfo) => {
    if (!info || info.matchId !== matchId) return;
    if (info.state && Array.isArray(info.state.fighters) && typeof info.tick === "number" && Number.isFinite(info.tick)) {
      withRestoredState(info.state, info.sparse, (restored) => {
        if (info.matchId !== matchId) return;
        latestState = restored;
        snapTick = info.tick as number;
        snapAtLocal = performance.now();
        lastSentTick = info.tick as number;
        lastAckTick = info.tick as number;
        lastAckHash = fighterStateChecksum(restored, info.tick as number);
        safeCall(stateCb, { state: restored, tick: info.tick as number, at: performance.now() });
      });
      // RT-P1-8: 再同期のスナップショットも届いた扱いにし、同期切れを解消する。
      // (C班追補: fighter:state と同じく tick 付きのときだけ。tick 無しで
      // 解消すると estimateTick の初回途絶判定と往復して乱発するため)。
      if (syncStalled) setSyncStall(false, 0);
    }
    safeCall(resyncCb, info);
  });
  // O-REM1: 試合終了後に相手が抜けた (リマッチ待ちの解除用)。
  socket.on("fighter:opponent-left", (info: FighterOpponentConnInfo) => {
    if (!info || info.matchId !== matchId) return;
    safeCall(opponentLeftCb, info);
  });
  // V-2417-NEW1: サーバーからのポーズ確定 / 再開 / 拒否 (両クライアント共通の
  // 停止境界・再開ティックを伝える。ロビーで届くことはないため matchId を照合する)。
  socket.on("fighter:paused", (info: FighterPauseInfo) => {
    if (!info || info.matchId !== matchId) return;
    safeCall(pauseCb, info);
  });
  socket.on("fighter:resumed", (info: FighterResumeInfo) => {
    if (!info || info.matchId !== matchId) return;
    safeCall(resumeCb, info);
  });
  socket.on("fighter:pause-rejected", (info: FighterPauseRejectedInfo) => {
    if (!info || info.matchId !== matchId) return;
    safeCall(pauseRejectedCb, info);
  });
  // RT-P1-2: 部屋が閉じられた (待機中に作成者が抜けた・切断した、または
  // 5分掃除で部屋が消えた)。残りメンバーへ部屋が消えたことを知らせる。
  socket.on("fighter:room-closed", (info: FighterRoomClosedInfo) => {
    if (!info || info.matchId !== matchId) return;
    safeCall(roomClosedCb, info);
  });
  // P1-1: クイックプレイの待機中通知 (5秒ごと。matchId が無いロビーで届く
  // ため、ここでは matchId の照合をしない)。
  socket.on("fighter:quickplay-status", (info: FighterQuickplayStatus) => {
    if (!info || typeof info.waitSec !== "number" || typeof info.allowedDiff !== "number") return;
    safeCall(quickplayStatusCb, info);
  });
  // P1-1: キューから外された通知 (回線の悪化など。ロビーで届く)。
  socket.on("fighter:quickplay-removed", (info: FighterQuickplayRemovedInfo) => {
    if (!info || typeof info.reason !== "string") return;
    qpQueued = false;
    stopQuickplayPingLoop();
    safeCall(quickplayRemovedCb, info);
  });
  // N-BGM2-2: アリーナ式レディアップの開始 / 終了 (コード対戦のみ)。
  // ready-wait は fighter:start の直後に届く。サーバーが未対応の場合は
  // 届かず、そのまま即開始 (旧動作)。
  socket.on("fighter:ready-wait", (info: FighterReadyWaitInfo) => {
    if (!info || info.matchId !== matchId) return;
    safeCall(readyWaitCb, info);
  });
  socket.on("fighter:ready-done", (info: FighterReadyDoneInfo) => {
    if (!info || info.matchId !== matchId) return;
    safeCall(readyDoneCb, info);
  });
  // N-ARENA: 観戦スナップショット (約12.5Hz)。観戦中の試合のものだけ
  // 受け取る (対戦者用の matchId とは別に spectateMatchId で照合する)。
  socket.on("fighter:spec-state", (snap: FighterSpectatorSnapshot) => {
    if (!snap || !spectating || snap.matchId !== spectateMatchId) return;
    // LOAD-C: fighters が配列でない壊れた観戦スナップショットは捨てる。
    if (!Array.isArray(snap.fighters)) return;
    safeCall(specStateCb, snap);
  });
  // N-ARENA: 観戦者の出入り (ロビー表示・観戦者数バッジの更新用)。
  // 対戦者・観戦者のどちらの部屋でも届くため、両方の matchId で照合する。
  // O-NEW121: spectators は {userId, name} のまま渡す (userId を捨てると
  // ホストが観戦者をキックできない)。旧サーバーの名前文字列も
  // fighterSpectatorEntries で { name } に寄せる。
  socket.on("fighter:arena-update", (info: FighterArenaUpdate) => {
    if (!info || (info.matchId !== matchId && info.matchId !== spectateMatchId)) return;
    if (typeof info.spectatorCount === "number") spectatorCount = info.spectatorCount;
    safeCall(arenaUpdateCb, { ...info, spectators: fighterSpectatorEntries(info.spectators), pendingSpectators: fighterSpectatorEntries(info.pendingSpectators) });
  });
  // N-ARENA: ホストからのキック。画面側がロビーへ戻す。
  socket.on("fighter:kicked", (info: FighterKickedInfo) => {
    if (!info || (info.matchId !== matchId && info.matchId !== spectateMatchId)) return;
    safeCall(kickedCb, info);
  });
  // N-2515-NEW-A (0706): 利用停止中のプレイヤーがアリーナ待機列から外された
  // ときの通知。サーバーが昇格時にゲートを再確認し、停止中の候補を待機列から
  // 外して本人へだけ送る (suspendedUntil 付き)。照合は不要 (本人宛てのため
  // matchId の一致だけ見る。matchId が無ければ本人宛てとして受理する)。
  socket.on("fighter:arena-queue-blocked", (info: FighterArenaQueueBlockedInfo) => {
    if (!info) return;
    if (info.matchId && info.matchId !== matchId && info.matchId !== spectateMatchId) return;
    safeCall(arenaQueueBlockedCb, info);
  });
  // N-0706-NEW4: 試合中のキックで試合が無効化された。画面側がアリーナ待機へ戻す。
  socket.on("fighter:arena-match-voided", (info: FighterArenaMatchVoidedInfo) => {
    if (!info || (info.matchId !== matchId && info.matchId !== spectateMatchId)) return;
    safeCall(arenaMatchVoidedCb, info);
  });
  // N-2306-NEW3: アリーナの定型文メッセージ (参加者全員に届く)。
  socket.on("fighter:arena-message", (info: FighterArenaMessageInfo) => {
    if (!info || (info.matchId !== matchId && info.matchId !== spectateMatchId)) return;
    safeCall(arenaMessageCb, info);
  });
  // O-NEW133: 試合前/試合後のアピール定型文 (対戦者だけに届く)。
  socket.on("fighter:taunt-message", (info: FighterTauntMessageInfo) => {
    if (!info || info.matchId !== matchId) return;
    safeCall(tauntMessageCb, info);
  });
  // N-2306-NEW1: ローテーションの結果 (参加者・観戦者・待機列に届く)。
  socket.on("fighter:arena-rotation", (info: FighterArenaRotationInfo) => {
    if (!info || (info.matchId !== matchId && info.matchId !== spectateMatchId)) return;
    safeCall(arenaRotationCb, info);
  });
  // N-2306-NEW2: アリーナのルール変更 (参加者・観戦者・待機列に届く)。
  socket.on("fighter:arena-rules-changed", (info: FighterArenaRulesChangedInfo) => {
    if (!info || (info.matchId !== matchId && info.matchId !== spectateMatchId)) return;
    safeCall(arenaRulesChangedCb, info);
  });
  // N-2306-NEW8: 切断者の CPU 交代 / 復帰 (対戦者・観戦者に届く)。
  socket.on("fighter:cpu-takeover", (info: FighterCpuTakeoverInfo) => {
    if (!info || (info.matchId !== matchId && info.matchId !== spectateMatchId)) return;
    safeCall(cpuTakeoverCb, info);
  });
  socket.on("fighter:cpu-return", (info: FighterCpuTakeoverInfo) => {
    if (!info || (info.matchId !== matchId && info.matchId !== spectateMatchId)) return;
    safeCall(cpuReturnCb, info);
  });
  // N-2306-NEW1/4: ローテーションでリングに入った本人への直接通知。
  // サーバーがその人のソケットへだけ送るため、matchId の照合は要らない。
  socket.on("fighter:arena-joined-ring", (info: FighterArenaJoinedRingInfo) => {
    if (!info || typeof info.slot !== "number") return;
    arenaQueuePayload = null; // O-NEW172: リング入りで待機列は終わり
    safeCall(arenaJoinedRingCb, info);
  });
  // N-2306-NEW1: ローテーションで待機列に移動した本人への直接通知
  // (サーバーがその人のソケットへだけ送るため、照合は要らない)。
  socket.on("fighter:arena-left-ring", (info: FighterArenaLeftRingInfo) => {
    if (!info) return;
    // O-NEW172: ローテーションで待機列へ移った分も再接続再送の対象にする。
    if (info.matchId) arenaQueuePayload = { matchId: info.matchId };
    safeCall(arenaLeftRingCb, info);
  });
  // N-0706-NEW7: アリーナのボイスチャット (A班契約)。
  // fighter:arena-voice-peers {peers:[{socketId,userId,name,muted}]} は
  // 参加時・出入り時にサーバーが送る。fighter:arena-voice-signal は
  // SDP/ICE の中継 (送信は {arenaId, to, data}、受信は {from, data})。
  // fighter:arena-voice-state はミュート状態の配信 (送信は {arenaId, muted}、
  // 受信は {socketId, muted} / {from, muted} のどちらも受ける)。
  socket.on("fighter:arena-voice-peers", (info: { arenaId?: string; peers?: FighterArenaVoicePeer[]; dissolved?: boolean }) => {
    if (!info || !Array.isArray(info.peers)) return;
    if (typeof info.arenaId === "string" && voiceArenaId && info.arenaId !== voiceArenaId) return;
    void handleArenaVoicePeers(info.peers, info.dissolved === true);
  });
  socket.on("fighter:arena-voice-signal", (info: { from?: string; fromSocketId?: string; data?: FighterArenaVoiceSignalData }) => {
    if (!info || !info.data) return;
    const from = info.from ?? info.fromSocketId;
    if (!from) return;
    void handleArenaVoiceSignal(from, info.data);
  });
  socket.on("fighter:arena-voice-state", (info: { socketId?: string; from?: string; fromSocketId?: string; muted?: boolean }) => {
    if (!info || typeof info.muted !== "boolean") return;
    const from = info.socketId ?? info.from ?? info.fromSocketId;
    if (!from) return;
    voicePeers = voicePeers.map((p) => (p.socketId === from ? { ...p, muted: info.muted as boolean } : p));
    safeCall(voicePeersCb, [...voicePeers]);
  });
  // LOAD-C (2026-12-14): 切断時は保持中の入力を中立に戻す。切断中に
  // キーを離しても currentInput には押したままが残り、再接続直後の
  // 送信で「離したはずの方向・シールド」が刺さる経路があった
  // (画面側の入力ループが回っていれば次周期で上書きされるが、
  // phase 遷移等で止まっていると残り続ける)。
  socket.on("disconnect", () => {
    currentInput = { left: false, right: false, jump: false, attack: false, down: false, shield: false, up: false, special: false, grab: false, taunt: false };
    coopInput = null;
    lastEmitBits = -1;
    lastEmitBits2 = -1;
  });
  // 切断から復帰したら同じ対戦に自動で戻る (サーバー側が同一ユーザーとして復帰させる)。
  socket.on("connect", () => {
    // O-NEW215: 再接続時はボイスへ入り直す (サーバーは切断時に在籍を外す)。
    void rejoinArenaVoiceAfterReconnect();
    // O-NEW207: 再接続時の自動復帰 ack も世代で照合する (復帰送信中に
    // キャンセル・退出・別の参加操作が挟まったら古い ack を捨てる)。
    const gen = joinGeneration;
    // O-NEW172: 待機列在籍中なら再送して順番を継続する。サーバーは
    // 切断猶予 (30秒) 中なら同じ順番、猶予切れなら最後尾で受け付け、
    // どちらでも位置を返すため表示と実態が食い違わない。失敗したら
    // 位置表示を消す (rate-limited 等の一時失敗では記録を残す)。
    const resendArenaQueue = () => {
      if (!arenaQueuePayload) return;
      const payload = arenaQueuePayload;
      socket.emit("fighter:arena-join-queue", payload, (res: FighterAck & { action?: string; position?: number }) => {
        if (gen !== joinGeneration) return;
        if (res && res.ok && (res.action === "queued" || res.action === "already-queued")) {
          safeCall(arenaQueuePositionCb, typeof res.position === "number" ? res.position : null);
        } else if (res && res.ok && res.action === "join-ring") {
          arenaQueuePayload = null;
          safeCall(arenaQueuePositionCb, null);
        } else if (res && !res.ok && res.error !== "rate-limited" && res.error !== "timeout") {
          arenaQueuePayload = null;
          safeCall(arenaQueuePositionCb, null);
        }
      });
    };
    // N-ARENA: 観戦中の切断復帰は観戦を送り直す (サーバーが観戦ルームへ
    // 戻し、spec-state が再開する。対戦者用の fighter:join は送らない)。
    if (spectating && spectateCode) {
      socket.emit("fighter:spectate", { code: spectateCode, ...(spectatePassword ? { password: spectatePassword } : {}) }, (res: FighterAck) => {
        if (gen !== joinGeneration) return;
        if (res && res.ok && res.matchId) {
          spectateMatchId = res.matchId;
          if (typeof res.spectatorCount === "number") spectatorCount = res.spectatorCount;
          resendArenaQueue();
        } else if (res) {
          // LOAD-C: 観戦復帰に失敗したら無言で固まらせず知らせる
          // (従来は ack を捨て、spec-state が来ないまま画面が止まっていた)。
          reportAckError(res);
          if (res.error === "not-found" || res.error === "kicked") {
            arenaQueuePayload = null;
            safeCall(arenaQueuePositionCb, null);
          }
        }
      });
      return;
    }
    // O-NEW172: 観戦でない待機列在籍 (ローテーションで待機列へ移った等)
    // は fighter:join ではなく待機列再送で復帰する。
    if (arenaQueuePayload && (!matchId || arenaQueuePayload.matchId === matchId)) {
      resendArenaQueue();
      return;
    }
    if (!matchId) {
      // P1-1: キュー待機中に切れた場合は同じ条件で入り直す
      // (サーバー側が古い socketId の項目を掃除するため)。
      if (qpQueued) {
        socket.emit("fighter:quickplay", qpLastOpts, (res: FighterAck) => {
          // O-NEW207: 古い再キュー ack は捨て、必要なら後片付けだけ送る。
          if (gen !== joinGeneration) { if (res) discardStaleJoinAck(res, "quickplay"); return; }
          if (!res || !res.ok) {
            qpQueued = false;
            stopQuickplayPingLoop();
            if (res) reportAckError(res);
            safeCall(quickplayRemovedCb, { reason: (res && res.error) || "failed" });
          } else {
            // N-BGM2: 入り直せたので維持 ping も再開する。
            startQuickplayPingLoop();
          }
        });
      }
      return;
    }
    const reconnectMatchId = matchId;
    socket.emit("fighter:join", { matchId, protocolVersion: FIGHTER_PROTOCOL_VERSION }, (res: FighterAck) => {
      // O-NEW207: 古い再参加 ack は捨て、必要なら後片付けだけ送る。
      if (gen !== joinGeneration) { if (res) discardStaleJoinAck({ ok: res.ok, matchId: reconnectMatchId }, "match"); return; }
      if (res && res.ok) {
        if (typeof res.you === "number") mySlot = res.you;
        if (res.over) {
          // LOAD-C: 切断中に試合が終わっていた場合は入力ループを止め、
          // 結果を画面へ渡す (従来は ack を捨て、終わった試合へ 60Hz で
          // 入力を送り続け、結果画面も出なかった)。
          stopInputLoop();
          if (res.endInfo) safeCall(endCb, res.endInfo);
        } else if (res.started) startInputLoop();
      } else if (res && (res.error === "not-found" || res.error === "creator-gone")) {
        // LOAD-C: 部屋が消えている場合は死んだ試合への入力送信を止める
        // (画面側の再参加リトライが成功すれば joinMatch が再開する)。
        stopInputLoop();
      }
    });
  });
}

/** 対戦を作る。成功時は { matchId, url: "/games?fighter=<code>" } が返る。
 * 138: ストック・制限時間も送る (サーバー側の fighter:create ハンドラが
 * 読むようになったら有効になる。それまではサーバー既定の 3ストック・時間なし)。
 * P1-3: stageWishes (第1〜第3希望) も送る。サーバーが未対応なら無視され、
 * stageId がそのまま使われる (旧動作)。第1希望は stageId と同じものを
 * 送ること (希望が無ければ [stageId] だけ送る)。
 * N-FFA-ONLINE: maxPlayers (2/3/4) も送る。サーバーが未対応なら無視される (1v1)。
 * N-HOSTSTAGE / N-QP-FSITEM / N-QP-TEAM: opts でステージ種別・FSメーター・
 * アイテム・チーム戦・作成者のチームも送る (チーム戦は 4 人部屋のときだけ有効)。
 * S-2211-02/03-B: opts でふっとび率 (launchRate 0.5〜2.0・既定 1.0) とハザード
 * (hazardsOn 既定 true) も送る。サーバーが未対応なら無視される。 */
export async function createMatch(stageId?: string, charId?: CharacterId, stocks?: number, timeLimit?: number, stageWishes?: string[], color?: number, staminaHp?: number, ctl?: FighterCtlSettings, maxPlayers?: number, opts?: { stageMode?: FighterStageMode; fsMeterOn?: boolean; itemsOn?: boolean; teamMode?: boolean; team?: number; teamAttack?: boolean; launchRate?: number; hazardsOn?: boolean; coopCharId?: CharacterId; pausing?: boolean; handicaps?: number[]; underdogBoost?: boolean; firstTo?: number; timeBattle?: boolean }): Promise<FighterAck> {
  bindListeners();
  const payload: { stageId?: string; charId?: CharacterId; stocks?: number; timeLimit?: number; stageWishes?: string[]; color?: number; staminaHp?: number; tapJump?: boolean; stickSensitivity?: number; abSmash?: boolean; maxPlayers?: number; stageMode?: FighterStageMode; fsMeterOn?: boolean; itemsOn?: boolean; teamMode?: boolean; team?: number; teamAttack?: boolean; launchRate?: number; hazardsOn?: boolean; coopCharId?: CharacterId; pausing?: boolean; handicaps?: number[]; underdogBoost?: boolean; firstTo?: number; timeBattle?: boolean; protocolVersion?: number } = {};
  if (stageId) payload.stageId = stageId;
  if (charId) payload.charId = charId;
  if (typeof color === "number") payload.color = Math.max(0, Math.min(7, Math.floor(color)));
  if (typeof stocks === "number") payload.stocks = stocks;
  if (typeof timeLimit === "number") payload.timeLimit = timeLimit;
  // S-2911-NEW154: タイム戦 (本家 Time)。true のときだけ送る (送らなければ
  // サーバー既定のストック戦。ローカルの既定 2:30 はサーバー側で付ける)。
  // O-HP: 体力制 (100/150/200/250/300)。0 = % 制 (送らない)。それ以外は送らない
  // (サーバーが 0 に寄せるが、無効な値はクライアント側で落とす)。
  if (typeof staminaHp === "number" && [100, 150, 200, 250, 300].includes(Math.floor(staminaHp))) payload.staminaHp = Math.floor(staminaHp);
  // O-NEW109: 操作設定はプレイヤー別 (作成者自身の分を送る)。
  applyCtlToPayload(payload as Record<string, unknown>, ctl);
  if (Array.isArray(stageWishes) && stageWishes.length > 0) payload.stageWishes = stageWishes.slice(0, 3);
  // N-FFA-ONLINE: 乱闘の人数 (2/3/4。2 = 1v1・既定)。範囲外は送らない
  // (サーバーが 2 に寄せる)。
  // N-FFA-58-2: 5〜8人も送れる (サーバー対応済み)。
  if (typeof maxPlayers === "number" && [2, 3, 4, 5, 6, 7, 8].includes(Math.floor(maxPlayers))) payload.maxPlayers = Math.floor(maxPlayers);
  // N-HOSTSTAGE / N-QP-FSITEM / N-QP-TEAM: ステージ種別・FSメーター・
  // アイテム・チーム戦・作成者のチーム。サーバーが未対応なら無視される。
  if (opts?.stageMode) payload.stageMode = opts.stageMode;
  if (opts?.fsMeterOn === true) payload.fsMeterOn = true;
  if (opts?.itemsOn === true) payload.itemsOn = true;
  if (opts?.teamMode === true) payload.teamMode = true;
  if (opts?.team === 0 || opts?.team === 1) payload.team = opts.team;
  // O-NEW107: 味方攻撃 (既定オフ。オンのときだけ送る。サーバーが
  // fighter:create で読み、チーム戦のときだけ有効化する)。
  if (opts?.teamAttack === true) payload.teamAttack = true;
  // O-COOP-2: 協力プレイ (同じ端末の2人目) のキャラ。クイックプレイと同じく
  // チーム戦 (4人) のときだけ送る。サーバーが未対応なら無視される。
  if (opts?.coopCharId && opts?.teamMode === true) payload.coopCharId = opts.coopCharId;
  // S-2211-02/03-B: ふっとび率・ハザード。既定値 (1.0倍・オン) のときは送らない
  // (サーバー既定と同じ)。範囲外は 0.5〜2.0・0.1 刻みに寄せる。
  if (typeof opts?.launchRate === "number" && Number.isFinite(opts.launchRate)) {
    const lr = Math.round(Math.max(0.5, Math.min(2, opts.launchRate)) * 10) / 10;
    if (lr !== 1) payload.launchRate = lr;
  }
  if (opts?.hazardsOn === false) payload.hazardsOn = false;
  // V-2417-NEW1: 部屋主のポーズルール (boolean のときだけ送る。送らなければ
  // サーバー既定 ON)。クイックプレイは送らない (サーバー既定に任せる)。
  if (typeof opts?.pausing === "boolean") payload.pausing = opts.pausing;
  // R-1906-NEW3/NEW4/NEW7: ダメージハンデ (スロット順 0〜300%)・
  // アンダードッグブースト・先に○勝 (0 = なし、2/3/5)。
  if (Array.isArray(opts?.handicaps) && opts.handicaps.length > 0) payload.handicaps = opts.handicaps.slice(0, 8).map((h) => Math.max(0, Math.min(300, Math.floor(h || 0))));
  if (opts?.underdogBoost === true) payload.underdogBoost = true;
  if (opts?.firstTo === 2 || opts?.firstTo === 3 || opts?.firstTo === 5) payload.firstTo = opts.firstTo;
  // S-2911-NEW154: タイム戦 (true のときだけ送る。サーバー既定はストック戦)。
  if (opts?.timeBattle === true) payload.timeBattle = true;
  payload.protocolVersion = FIGHTER_PROTOCOL_VERSION;
  const gen = beginJoinOperation(); // O-NEW207
  const res = await emitWithAck("fighter:create", payload);
  if (!finishJoinOperation(gen)) return discardStaleJoinAck(res, "match"); // O-NEW207
  if (res.ok && res.matchId) {
    matchId = res.matchId;
    mySlot = 1;
    // O-TAUNT2: コード対戦の作成のため、クイックプレイではない。
    matchQuickplay = false;
    latestState = null;
    resetTickEstimate();
  } else {
    reportAckError(res);
  }
  return res;
}

/** コードで対戦に参加する。始まっていれば入力ループも開始する。
 * P1-3: stageWishes (第1〜第3希望) も送る。サーバーが参加時に両者の
 * 希望を解決し、決まったステージで試合を始める (未対応なら作成者の
 * ステージのまま)。第1希望は自分が選んだステージにすること。
 * N-HOSTSTAGE: stageId は「Choice」のときの自分のステージ希望として送る
 * (サーバーが開始時に希望の中からランダムで決める)。team はチーム戦の
 * ときの自分のチーム (0=赤 / 1=青)。 */
export async function joinMatch(code: string, charId?: CharacterId, stageWishes?: string[], color?: number, stageId?: string, team?: number, coopCharId?: CharacterId, password?: string, ctl?: FighterCtlSettings): Promise<FighterAck> {
  bindListeners();
  const payload: { matchId: string; charId?: CharacterId; stageWishes?: string[]; color?: number; stageId?: string; team?: number; coopCharId?: CharacterId; password?: string; tapJump?: boolean; stickSensitivity?: number; abSmash?: boolean; protocolVersion?: number } = { matchId: code.trim().toUpperCase(), protocolVersion: FIGHTER_PROTOCOL_VERSION };
  // O-NEW109: 自分の操作設定を送る (再参加時の更新も含む)。
  applyCtlToPayload(payload as Record<string, unknown>, ctl);
  // O-NEW126: パスワード付きアリーナへの招待リンク参加用 (指定時のみ載せる)。
  if (password) payload.password = password;
  if (charId) payload.charId = charId;
  if (typeof color === "number") payload.color = Math.max(0, Math.min(7, Math.floor(color)));
  if (Array.isArray(stageWishes) && stageWishes.length > 0) payload.stageWishes = stageWishes.slice(0, 3);
  if (typeof stageId === "string" && stageId) payload.stageId = stageId;
  if (team === 0 || team === 1) payload.team = team;
  // O-COOP-2: 協力プレイ (同じ端末の2人目) のキャラ。4人チーム戦のときだけ送る。
  // サーバーが未対応なら無視される。
  if (coopCharId) payload.coopCharId = coopCharId;
  const gen = beginJoinOperation(); // O-NEW207
  const res = await emitWithAck("fighter:join", payload);
  if (!finishJoinOperation(gen)) return discardStaleJoinAck(res, "match"); // O-NEW207
  if (res.ok && res.matchId) {
    matchId = res.matchId;
    mySlot = typeof res.you === "number" ? res.you : null;
    // O-TAUNT2: コード対戦への参加のため、クイックプレイではない。
    matchQuickplay = false;
    latestState = null;
    resetTickEstimate();
    // R-P1-2: 終了済みの試合への再参加 (over) では入力ループを回さない
    // (試合は終わっているため。入力を送ってもサーバーが無視するだけだが、
    // 60Hz の無駄な送信をしない)。
    if (res.started && !res.over) startInputLoop();
  } else {
    reportAckError(res);
  }
  return res;
}

/** R-P1-3: 自分が参加中の対戦を探す (リロード後の復帰用)。
 * クイックプレイはコードがないため、fighter:join だけでは戻れない。
 * 見つかれば { matchId, you, stageId, quickplay, started, over, endInfo? }。
 * 終了済みの試合でも over + endInfo を返す (結果画面の再表示用)。
 * 見つからなければ { ok: false, error: "no-match" }。
 * 呼び出し側は返ってきた matchId で fighter:join (joinMatch) して再参加する。 */
export async function recoverMatch(): Promise<FighterAck> {
  bindListeners();
  return emitWithAck("fighter:recover", { protocolVersion: FIGHTER_PROTOCOL_VERSION });
}

/** P1-1: クイックプレイのキューに入る。サーバーが RTT を測り、300ms超なら
 * 入れない (error: "unstable")。入れたら { ok: true, queued: true }、
 * 入った瞬間にマッチしたら { ok: true, matched: true } が返る。
 * 切断ペナルティの警告は FighterAck の warning に載る。
 * O-NEW94: クイックプレイは特定ステージの希望を送らない (本家は形式希望
 * のみ。stageForm で送る)。stageWishes 引数は互換のため残すが、送っても
 * サーバーが無視する (クライアントは [] を渡すこと)。
 * O-QOFF: ruleAny が true のときはストック・制限時間を送らない
 * (サーバーは既定値で受け、相手のルールを採用する)。
 * N-FFA-ONLINE: playerCount (3/4) で乱闘を希望できる。サーバーが
 * 未対応なら無視される (1v1)。
 * N-QP-FSITEM / N-QP-TEAM: fsMeterOn / itemsOn / teamMode で FSメーター・
 * アイテム・チーム戦を希望できる (チーム戦は 4 人のときだけ有効)。
 * S-2211-02/03-B: launchRate / hazardsOn でふっとび率・ハザードも希望できる。
 * ruleAny のときは送らない (相手のルールを採用する)。 */
export async function joinQuickplay(charId?: CharacterId, stocks?: number, timeLimit?: number, stageWishes?: string[], ruleAny?: boolean, color?: number, staminaHp?: number, stageForm?: FighterStageForm, playerCount?: number, fsMeterOn?: boolean, itemsOn?: boolean, teamMode?: boolean, coopCharId?: CharacterId, launchRate?: number, hazardsOn?: boolean, handicaps?: number[], underdogBoost?: boolean, qpMode?: "stock" | "time", ctl?: FighterCtlSettings): Promise<FighterAck> {
  bindListeners();
  const payload: { charId?: CharacterId; stocks?: number; timeLimit?: number; qpMode?: "stock" | "time"; stageWishes?: string[]; ruleAny?: boolean; timeZone?: string; color?: number; staminaHp?: number; stageForm?: FighterStageForm; playerCount?: number; fsMeterOn?: boolean; itemsOn?: boolean; teamMode?: boolean; coopCharId?: CharacterId; launchRate?: number; hazardsOn?: boolean; handicaps?: number[]; underdogBoost?: boolean; tapJump?: boolean; stickSensitivity?: number; abSmash?: boolean; protocolVersion?: number } = {};
  // O-NEW109: 操作設定はルールではなく自分の設定のため、ruleAny
  // (おまかせ) のときも送る (ruleAny 分岐の外で載せる)。
  applyCtlToPayload(payload as Record<string, unknown>, ctl);
  if (charId) payload.charId = charId;
  if (typeof color === "number") payload.color = Math.max(0, Math.min(7, Math.floor(color)));
  if (ruleAny === true) payload.ruleAny = true;
  else {
    // O-NEW97: タイム制はストックなし (サーバーが 99 本で試合を作る)。
    // ストック制のときだけ stocks を送る。
    if (qpMode === "time") payload.qpMode = "time";
    else if (typeof stocks === "number") payload.stocks = stocks;
    if (typeof timeLimit === "number") payload.timeLimit = timeLimit;
    // O-HP: 体力制 (100/150/200/250/300)。0 = % 制 (送らない)。ruleAny の
    // ときは送らない (相手のルールを採用する。サーバーが 0 を「希望なし」と扱う)。
    if (typeof staminaHp === "number" && [100, 150, 200, 250, 300].includes(Math.floor(staminaHp))) payload.staminaHp = Math.floor(staminaHp);
    // N-QP-FSITEM / N-QP-TEAM: FSメーター・アイテム・チーム戦の希望。
    // ruleAny のときは送らない (相手のルールを採用する)。
    if (fsMeterOn === true) payload.fsMeterOn = true;
    if (itemsOn === true) payload.itemsOn = true;
    if (teamMode === true) payload.teamMode = true;
    // S-2211-02/03-B: ふっとび率・ハザードの希望。既定値のときは送らない
    // (サーバー既定と同じ)。ruleAny のときはこの else に入らない (相手のルールを採用)。
    if (typeof launchRate === "number" && Number.isFinite(launchRate)) {
      const lr = Math.round(Math.max(0.5, Math.min(2, launchRate)) * 10) / 10;
      if (lr !== 1) payload.launchRate = lr;
    }
    if (hazardsOn === false) payload.hazardsOn = false;
    // R-1906-NEW3/NEW4: ダメージハンデ (自分の開始時ダメージ)・アンダードッグブースト。
    if (Array.isArray(handicaps) && handicaps.length > 0) payload.handicaps = handicaps.slice(0, 1).map((h) => Math.max(0, Math.min(300, Math.floor(h || 0))));
    if (underdogBoost === true) payload.underdogBoost = true;
  }
  // O-COOP: 協力プレイ (同じ端末の2人目) のキャラ。サーバー対応前は無視される
  // (ソロのキューとして扱われる)。チーム戦 (4人) のときだけ送る。
  // O-NEW117: ルールおまかせのときは協力・ステージ形式・人数の旧選択を
  // 送らない (UI の無効化・説明文と実挙動を揃える。人数は1対1になる)。
  if (ruleAny !== true && coopCharId && teamMode === true) payload.coopCharId = coopCharId;
  if (Array.isArray(stageWishes) && stageWishes.length > 0) payload.stageWishes = stageWishes.slice(0, 3);
  // N-STAGEFORM: ステージ形式の希望 (ランダムは送らない = 希望なし)。
  if (ruleAny !== true && (stageForm === "nogimmick" || stageForm === "omega" || stageForm === "battlefield" || stageForm === "smallbattle")) payload.stageForm = stageForm;
  // N-FFA-ONLINE: 乱闘の希望人数 (3/4。2・未指定 = 1v1)。範囲外は送らない。
  // N-FFA-58-2: 5〜8人も送れる (サーバー対応済み)。
  if (ruleAny !== true && typeof playerCount === "number" && [3, 4, 5, 6, 7, 8].includes(Math.floor(playerCount))) payload.playerCount = Math.floor(playerCount);
  // O-REG: ブラウザのタイムゾーンを送る (サーバーが地域を推定し、
  // 同じ地域の相手を優先する。取れなければ地域不明扱い)。
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (typeof tz === "string" && tz) payload.timeZone = tz;
  } catch { /* タイムゾーンが取れなくてもキュー入れは止めない */ }
  payload.protocolVersion = FIGHTER_PROTOCOL_VERSION;
  const gen = beginJoinOperation(); // O-NEW207
  const res = await emitWithAck("fighter:quickplay", payload);
  if (!finishJoinOperation(gen)) return discardStaleJoinAck(res, "quickplay"); // O-NEW207
  if (!res.ok) reportAckError(res);
  if (res.ok && res.queued) {
    // P1-1: 再接続時の入り直し用に待機中と希望条件を覚えておく。
    qpQueued = true;
    qpLastOpts = payload;
    // N-BGM2: キューに入ったので維持 ping (30秒ごと) を開始する。
    startQuickplayPingLoop();
  } else if (res.ok && res.matched) {
    qpQueued = false;
    stopQuickplayPingLoop();
    // O-NEW207: fighter:start がまだなら、その開始だけを受ける。
    if (!matchId) qpAwaitingStart = true;
  }
  return res;
}

/** P1-1: クイックプレイのキューから抜ける。 */
export async function cancelQuickplay(): Promise<FighterAck> {
  bindListeners();
  // O-NEW207: 送信中の joinQuickplay ack を先に無効化し、待機状態も
  // ack を待たずに消す (後から届いた ack でキュー所属が復活しない)。
  const wasAwaitingStart = qpAwaitingStart;
  invalidateJoinOperations();
  const gen = joinGeneration;
  qpQueued = false;
  stopQuickplayPingLoop();
  // O-NEW207: 即マッチ済みで fighter:start 待ちのキャンセルは、成立した
  // 試合からも抜ける (キュー取消だけでは試合が残るため)。
  if (wasAwaitingStart) {
    const socket = getSocket();
    if (socket.connected) socket.emit("fighter:leave", {});
  }
  const res = await emitWithAck("fighter:quickplay-cancel", {});
  // LOAD-C: ack の成否によらずローカルの待機状態は消す。従来は ack が
  // タイムアウトすると qpQueued が残り、再接続時にキャンセルしたはずの
  // キューへ自動で入り直していた。
  // O-NEW207: キャンセル後に新しい参加操作が始まっていたら、その
  // 待機状態は消さない。
  if (gen === joinGeneration) {
    qpQueued = false;
    stopQuickplayPingLoop();
  }
  return res;
}

/** P1-1: 自分のキャラ別レート一覧を取る (ロビーの戦闘力表示用)。
 * O-RGSP: ロースターGSP (全キャラの平均) も一緒に返す。
 * サーバーが未対応の場合は空配列・null を返す。 */
export async function fetchMyRatings(): Promise<{ ratings: FighterRatingEntry[]; rosterGsp: number | null }> {
  bindListeners();
  const res = await emitWithAck("fighter:ratings", {});
  if (!res.ok || !Array.isArray(res.ratings)) return { ratings: [], rosterGsp: null };
  return { ratings: res.ratings, rosterGsp: typeof res.rosterGsp === "number" ? res.rosterGsp : null };
}

/** 対戦から抜ける (途中なら不戦敗になる)。 */
export function leaveMatch() {
  // O-NEW207: 送信中の参加操作 ack を無効化する (退出後に届いた ack で
  // matchId / mySlot / 入力ループが復活しない)。
  const wasAwaitingStart = qpAwaitingStart;
  invalidateJoinOperations();
  arenaQueuePayload = null; // O-NEW172: ロビーへ戻るので再接続で入り直さない
  // N-0706-NEW7: アリーナのボイスに入っていたら必ず抜ける (ピア切断・マイク停止)。
  leaveArenaVoice();
  if (matchId || wasAwaitingStart) {
    const socket = getSocket();
    if (socket.connected) socket.emit("fighter:leave", matchId ? { matchId } : {});
  }
  // N-ARENA: 観戦中だった場合も観戦状態を捨てる (観戦解除の送信は
  // leaveSpectate が行う。ここはモジュール状態の掃除だけ)。
  clearSpectating();
  stopInputLoop();
  // V-2417-NEW1: 未送信のポーズ/再開フラグも捨てる。
  pauseFlag = false;
  resumeFlag = false;
  matchId = null;
  mySlot = null;
  // O-TAUNT2: 試合から抜けたのでクイックプレイ判定もリセットする。
  matchQuickplay = false;
  latestState = null;
  resetTickEstimate();
  // P1-1: ロビーに戻るのでキュー待機の再接続入り直しも止める
  // (サーバー側も fighter:leave でキューから外す)。
  qpQueued = false;
  stopQuickplayPingLoop();
  // O-COOP: 協力プレイも解除する (次の試合で fighter:start の coop 応答が無ければ無効のまま)。
  setCoopActive(false);
}

/** P0-3: 同じ部屋でリマッチを申し込む (本家はキャラ変更不可・即再戦)。
 * サーバーが未対応の場合は 8 秒でタイムアウトする ({ ok: false, error: "timeout" })。
 * 申し込み後、相手の承諾でサーバーが同じ部屋で試合を作り直し、既存の
 * `fighter:start` が両者に届く。
 * P1-3: opts で敗者のカウンターピック (stageId) とキャラ変え再戦
 * (changeChar + charId) を送れる。サーバーが未対応なら無視され、
 * 同じステージ・同じキャラでの再戦になる (旧動作)。 */
export async function requestRematch(opts?: FighterRematchOptions): Promise<FighterAck> {
  bindListeners();
  if (!matchId) return { ok: false, error: "failed" };
  const payload: { matchId: string; stageId?: string; changeChar?: boolean; charId?: CharacterId; color?: number } = { matchId };
  if (opts?.stageId) payload.stageId = opts.stageId;
  if (opts?.changeChar) payload.changeChar = true;
  if (opts?.charId) payload.charId = opts.charId;
  if (typeof opts?.color === "number") payload.color = Math.max(0, Math.min(7, Math.floor(opts.color)));
  return emitWithAck("fighter:rematch", payload);
}

/** P0-3: 相手のリマッチ申し込みに答える。承諾するとサーバーが同じ部屋で
 * 試合を作り直す (開始は既存の `fighter:start` で届く)。
 * P1-3: opts で敗者のカウンターピック (stageId) と、キャラ変え再戦の
 * 承諾側の新しいキャラ (charId) を送れる。 */
export async function respondRematch(accept: boolean, opts?: FighterRematchOptions): Promise<FighterAck> {
  bindListeners();
  if (!matchId) return { ok: false, error: "failed" };
  const payload: { matchId: string; accept: boolean; stageId?: string; charId?: CharacterId; color?: number } = { matchId, accept };
  if (opts?.stageId) payload.stageId = opts.stageId;
  if (opts?.charId) payload.charId = opts.charId;
  if (typeof opts?.color === "number") payload.color = Math.max(0, Math.min(7, Math.floor(opts.color)));
  return emitWithAck("fighter:rematch", payload);
}

/** V-2417-NEW1: ポーズを要求する。入力フラグ (FIGHTER_PAUSE_BIT) として
 * 次の fighter:input に載せて送る。サーバーがティック境界で試合を止め、
 * fighter:paused を両クライアントへ送る (確定は onPaused で受ける)。
 * 送信できたら true。対戦中でない・未接続なら false (UI はトーストで知らせる)。
 * 制限 (ルール OFF・カウントダウン中・全ストック喪失・切り札発動中) の
 * 判定はサーバー側が正本。クライアント側でも表示用に同じ判定をする
 * (FighterOnline.tsx の pauseBlockReason)。 */
export function requestPause(): boolean {
  if (!matchId || !isSocketConnected()) return false;
  pauseFlag = true;
  emitInputNow();
  return true;
}

/** V-2417-NEW1: ポーズの再開を要求する (ポーズした側・相手側のどちらでも送れる)。
 * 入力フラグ (FIGHTER_RESUME_BIT) として送る。確定は fighter:resumed で受ける。
 * 自動再開 (サーバーの上限) とは別経路。送信できたら true。 */
export function requestResume(): boolean {
  if (!matchId || !isSocketConnected()) return false;
  resumeFlag = true;
  emitInputNow();
  return true;
}

/** N-TEAM-SHARE: シェアストックの要求 (サーバー側の fighter:share-stock へ)。
 * サーバーが未対応の場合は 8 秒でタイムアウトする ({ ok: false, error: "timeout" })。
 * 呼び出し側は失敗時に「サーバー対応後に使えます」と表示すること。
 * サーバー側はエンジンの fighterShareStock を呼んで譲渡する (報告のパッチ案参照)。 */
export async function requestShareStock(): Promise<FighterAck> {
  bindListeners();
  if (!matchId) return { ok: false, error: "failed" };
  return emitWithAck("fighter:share-stock", { matchId });
}

/** N-TOUR: オンライントーナメントの固定ルール表 (本家 SmashWiki「Online Tourney」)。
 * 3種: 1-on-1 Tourney (1対1・最大32人)、Smash Tourney (4人乱闘・8〜64人)、
 * Event Tourney (テーマ限定・最大3日間)。1-on-1 と Smash は 2 日周期で交互開催
 * (初回 1-on-1: 2019-07-31、Smash: 2019-08-02)。「特記なき限りランダム
 * ステージ・アイテム オン」。参加受付・トーナメント表・進行管理は未実装
 * (サーバー側の新規システムが必要)。ここにあるのはルール表のデータ化のみ。 */
export type OnlineTourneyKind = "1on1" | "smash" | "event";
export type OnlineTourneyRules = {
  kind: OnlineTourneyKind;
  name: string;
  players: string;
  mode: string;
  stocks: number | null;
  timeLimitSec: number;
  fsMeterOn: boolean;
  items: string;
  stage: string;
};
export const ONLINE_TOURNEY_RULES: Record<"1on1" | "smash", OnlineTourneyRules> = {
  "1on1": { kind: "1on1", name: "1-on-1トーナメント", players: "1対1・最大32人", mode: "ストック制", stocks: 2, timeLimitSec: 240, fsMeterOn: false, items: "なし", stage: "終点化 (Ω Form)" },
  smash: { kind: "smash", name: "スマッシュトーナメント", players: "4人乱闘・8〜64人", mode: "タイム制", stocks: null, timeLimitSec: 150, fsMeterOn: false, items: "中", stage: "通常" },
};
export const ONLINE_TOURNEY_EVENT_RULES: OnlineTourneyRules = { kind: "event", name: "イベントトーナメント", players: "テーマ限定・最大3日間", mode: "タイム制", stocks: null, timeLimitSec: 150, fsMeterOn: true, items: "中", stage: "通常" };
/** N-TOUR: 指定日のトーナメント種別 (2日周期の交互開催から計算。初回 1-on-1 は
 * 2019-07-31)。Event は不定期のためこの計算では出ない。 */
export function currentOnlineTourneyKind(date: Date = new Date()): OnlineTourneyKind {
  const epoch = Date.UTC(2019, 6, 31);
  const day = Math.floor((Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) - epoch) / 86400000);
  if (day < 0) return "1on1";
  return Math.floor(day / 2) % 2 === 0 ? "1on1" : "smash";
}

/** 自分の入力を送る。60Hz のループが最新入力を繰り返し送るため、ここでは
 *  即時送信 + 最新入力の保持だけを行う。対戦中でなければ何もしない。
 *  常に 10 項目そろった入力を送る (6 項目だけのオブジェクトが来ても
 *  残りは false で補う)。 */
export function sendInput(input: FighterInput) {
  // N-ARENA: 観戦中は入力を一切送らない (サーバー側でも拒否されるが、
  // クライアント側でも二重に防ぐ。currentInput も更新しない)。
  if (spectating) return;
  const full: FighterInput = {
    left: !!input.left, right: !!input.right, jump: !!input.jump,
    attack: !!input.attack, down: !!input.down, shield: !!input.shield,
    // O-TAUNT2: アピール禁止はクイックプレイ限定。コード対戦では通す
    // (サーバー側も match.quickplay のときだけ落とす)。クイックプレイの
    // ときは送信前に落とす。
    up: !!input.up, special: !!input.special, grab: !!input.grab, taunt: matchQuickplay ? false : !!input.taunt,
    // N-2207-TAUNTDIR: 挑発の方向も送る (12ビットパックのビット 10-11)。
    // 古いサーバーは上位ビットを無視し、エンジン側は side フォールバックで動く。
    tauntDir: input.tauntDir,
    // DI/LSI のアナログ倒し量も送る (ビットパックで量子化される)。
    stickX: input.stickX,
    stickY: input.stickY,
  };
  currentInput = full;
  if (!matchId) return;
  // V-2417-NEW1: 即時送信も emitInputNow 経由 (ポーズ/再開フラグが
  // 立っていれば同じパケットに載る)。
  emitInputNow();
}

/** 表示用スナップショットの補間サンプル (fighterPredict.ts SnapshotBuffer)。
 * 描画フレームごとに呼ぶ。返るオブジェクトは再利用されるため、
 * 次の呼び出しをまたいで保持しないこと。prev/curr と alpha (1超は短時間
 * 外挿) を lerpOnlineState 相当の補間に使う。tick 付きスナップショット
 * 未受信 (旧サーバー・試合開始直後) なら null で、呼び出し側は従来の
 * prev/curr 補間にフォールバックする。 */
export function sampleOnlineDisplay(nowMs: number): SnapshotSample<MatchState> | null {
  return snapshotBuffer.sample(nowMs, displaySample) ? displaySample : null;
}

/** O-NEW198: 入力刻みに適用中の片道遅延補正量 (ms。デバッグ表示・
 * プローブ用)。0 = 未計測で補正なし (従来動作)。 */
export function getOneWayCorrectionMs(): number {
  return oneWayAppliedMs;
}

/** オンライン回線の計測値 (送信回数・バイト数・ジッタ・RTT・D/K)。 */
export function getOnlinePerf(): FighterPerfSnapshot {
  return getFighterPerf(performance.now());
}

export function getMatchId() { return matchId; }
export function getMySlot() { return mySlot; }
export function getLatestState() { return latestState; }
export function isSocketConnected() { return getSocket().connected; }

/** N-BGM2-2: 対戦画面に着いたことをサーバーへ知らせる (到着時刻を記録し、
 * 開始時不在の時間を放置判定から除く)。fighter:start 時・再参加時・
 * タブ復帰時に呼ぶ。未接続・試合中でなければ何もしない。サーバーが
 * 未対応なら無視される (旧動作)。 */
export function sendFighterReady() {
  bindListeners();
  if (!matchId) return;
  const socket = getSocket();
  if (!socket.connected) return;
  socket.emit("fighter:ready", { matchId });
}

export function onState(cb: (snap: FighterSnapshot) => void) { stateCb = cb; }
/** P0-B: サーバーからの回線統計 (2秒ごと) を受け取る。 */
export function onNetStats(cb: (stats: FighterNetStats) => void) { netStatsCb = cb; }
/** P0-E/P0-F: 遅延フレーム D・表示遅延 K の変更を受け取る。 */
export function onDelay(cb: (info: FighterDelayInfo) => void) { delayCb = cb; }
export function onStart(cb: (info: FighterStartInfo) => void) { startCb = cb; }
export function onEnd(cb: (info: FighterEndInfo) => void) { endCb = cb; }
/** N-FFA-UI: ロビーの参加者一覧を受け取る。 */
export function onLobby(cb: (info: FighterLobbyInfo) => void) { lobbyCb = cb; }
export function onError(cb: (message: string) => void) { errorCb = cb; }
export function onRematchRequest(cb: (info: FighterRematchRequestInfo) => void) { rematchRequestCb = cb; }
export function onRematchDeclined(cb: (info: FighterRematchDeclinedInfo) => void) { rematchDeclinedCb = cb; }
export function onOpponentDisconnected(cb: (info: FighterOpponentConnInfo) => void) { opponentDisconnectedCb = cb; }
export function onOpponentReconnected(cb: (info: FighterOpponentConnInfo) => void) { opponentReconnectedCb = cb; }
export function onDesync(cb: (info: FighterDesyncInfo) => void) { desyncCb = cb; }
/** N-DESYNC-RESYNC: サーバーからの再同期通知を受け取る (試合は続く)。 */
export function onResync(cb: (info: FighterResyncInfo) => void) { resyncCb = cb; }
export function onOpponentLeft(cb: (info: FighterOpponentConnInfo) => void) { opponentLeftCb = cb; }
/** RT-P1-2: 部屋が閉じられた通知を受け取る (待機中の作成者離脱・切断・掃除)。 */
export function onRoomClosed(cb: (info: FighterRoomClosedInfo) => void) { roomClosedCb = cb; }
/** RT-P1-8: スナップショット途絶 (同期切れ) の開始・復帰を受け取る。 */
export function onSyncStall(cb: (info: FighterSyncStallInfo) => void) { syncStallCb = cb; }
/** RT-P1-8: 今スナップショット途絶 (同期切れ) しているかどうか。 */
export function isSyncStalled(): boolean { return syncStalled; }
/** P1-1: クイックプレイの待機中通知 (待機 N秒・推定レート差 ±M) を受け取る。 */
export function onQuickplayStatus(cb: (info: FighterQuickplayStatus) => void) { quickplayStatusCb = cb; }
/** P1-1: キューから外された通知を受け取る。 */
export function onQuickplayRemoved(cb: (info: FighterQuickplayRemovedInfo) => void) { quickplayRemovedCb = cb; }
/** V-2417-NEW1: サーバーからのポーズ確定通知 (両クライアント共通の停止境界) を受け取る。 */
export function onPaused(cb: (info: FighterPauseInfo) => void) { pauseCb = cb; }
/** V-2417-NEW1: サーバーからの再開通知 (ポーズした時点と同じティックから再開) を受け取る。 */
export function onResumed(cb: (info: FighterResumeInfo) => void) { resumeCb = cb; }
/** V-2417-NEW1: サーバーからのポーズ拒否通知を受け取る。 */
export function onPauseRejected(cb: (info: FighterPauseRejectedInfo) => void) { pauseRejectedCb = cb; }
/** N-BGM2-2: アリーナ式レディアップの開始通知を受け取る。 */
export function onFighterReadyWait(cb: (info: FighterReadyWaitInfo) => void) { readyWaitCb = cb; }
/** N-BGM2-2: アリーナ式レディアップの終了通知を受け取る。 */
export function onFighterReadyDone(cb: (info: FighterReadyDoneInfo) => void) { readyDoneCb = cb; }

/** LOAD-C (2026-12-14): 画面側が登録したコールバックを全て外す。
 * FighterOnline のアンマウント時に呼ぶ。従来は外す手段が無く、画面を
 * 離れた後もスナップショット処理 (preload・HUD 更新等) が旧コンポーネント
 * に対して走り続け、再マウントで上書きされるまで無駄な処理と
 * setState が残っていた。 */
export function clearFighterNetCallbacks(): void {
  stateCb = null;
  netStatsCb = null;
  delayCb = null;
  startCb = null;
  endCb = null;
  lobbyCb = null;
  errorCb = null;
  rematchRequestCb = null;
  rematchDeclinedCb = null;
  opponentDisconnectedCb = null;
  opponentReconnectedCb = null;
  desyncCb = null;
  resyncCb = null;
  opponentLeftCb = null;
  roomClosedCb = null;
  syncStallCb = null;
  quickplayStatusCb = null;
  quickplayRemovedCb = null;
  pauseCb = null;
  resumeCb = null;
  pauseRejectedCb = null;
  readyWaitCb = null;
  readyDoneCb = null;
  specStateCb = null;
  arenaUpdateCb = null;
  kickedCb = null;
  arenaQueueBlockedCb = null;
  arenaMatchVoidedCb = null;
  arenaMessageCb = null;
  tauntMessageCb = null;
  arenaRotationCb = null;
  arenaRulesChangedCb = null;
  cpuTakeoverCb = null;
  cpuReturnCb = null;
  arenaJoinedRingCb = null;
  arenaLeftRingCb = null;
  arenaQueuePositionCb = null;
  voicePeersCb = null;
  voiceStreamCb = null;
}

/* ================= N-ARENA: 専用部屋 (バトルアリーナ) + 観戦 =================
 * サーバー班と合意した通信仕様 (サーバー側が実装中。未対応の場合は
 * emitWithAck が 8 秒でタイムアウトし { ok: false, error: "timeout" } になる)。
 * - fighter:create の拡張: arena: true・maxSpectators・arenaPassword。
 * - fighter:spectate → ack 後、観戦専用ルームで fighter:spec-state (約12.5Hz)。
 * - fighter:arena-info / fighter:arena-kick / fighter:arena-start /
 *   fighter:arena-update / fighter:kicked / fighter:debug-stats。
 * 観戦中は module の matchId を使わない (spectateMatchId で照合)。
 * リマッチは同じ matchId のため、観戦ルームに残ったまま次の試合の
 * spec-state を受け取る (再 spectate は不要)。 */

/** N-ARENA: 観戦状態だけを捨てる (送信なし。leaveMatch / leaveSpectate から呼ぶ)。 */
function clearSpectating() {
  spectating = false;
  spectateMatchId = null;
  spectateCode = null;
  spectatePassword = null;
  spectatorCount = 0;
}

/** N-ARENA: 観戦中かどうか。 */
export function isSpectating(): boolean {
  return spectating;
}

/** N-ARENA: 今の観戦者数 (fighter:spectate の ack / fighter:arena-update で更新)。 */
export function getSpectatorCount(): number {
  return spectatorCount;
}

/** N-ARENA: 今観戦している試合の matchId (観戦中でなければ null)。 */
export function getSpectateMatchId(): string | null {
  return spectateMatchId;
}

/** N-ARENA: 専用部屋を作る (ホストとして参加する)。rules の範囲外の値は
 * サーバー側で寄せられるが、クライアント側でも寄せて送る。
 * opts でホストのキャラ・ステージ・カラーも送る (サーバー未対応なら無視される)。
 * 成功時は { matchId, url } が返り、ホストはスロット1になる。 */
export async function createArena(
  rules: FighterArenaRules,
  opts?: { charId?: CharacterId; stageId?: string; color?: number; team?: number; ctl?: FighterCtlSettings },
): Promise<FighterAck> {
  bindListeners();
  const payload: Record<string, unknown> = {
    arena: true,
    stocks: Math.max(1, Math.min(99, Math.floor(rules.stocks || 3))),
    timeLimit: Math.max(0, Math.min(5940, Math.floor(rules.timeLimit ?? 420))),
    stageMode: rules.stageMode ?? "random",
    // O-NEW105: 最大人数は 2〜8人 (アリーナ総人数の上限。範囲外は 2 に寄せる)。
    maxPlayers: [2, 3, 4, 5, 6, 7, 8].includes(Math.floor(rules.maxPlayers)) ? Math.floor(rules.maxPlayers) : 2,
    maxSpectators: Math.max(0, Math.min(8, Math.floor(rules.maxSpectators ?? 8))),
    // N-2306-NEW1/NEW5: ローテーション・タイプも送る (従来は送られてい
    // なかったためサーバー既定になっていた)。
    rotation: rules.rotation ?? "bottom-one-leaves",
    arenaType: rules.arenaType ?? "open",
    // N-0706-NEW6: 部屋BGM (ロビー曲)。正規化した id を送る
    // ("default" のときも明示して送る。サーバーは "default" を既定曲扱いする)。
    bgm: sanitizeArenaBgm(rules.bgm),
    // N-0706-NEW7: ボイスチャット可否 (true のときだけ送る。未対応サーバーは無視する)。
    ...(rules.voiceEnabled === true ? { voiceEnabled: true } : {}),
    // R-1906-NEW3/NEW4/NEW7: 先に○勝・ダメージハンデ・アンダードッグブースト。
    ...(rules.firstTo === 2 || rules.firstTo === 3 || rules.firstTo === 5 ? { firstTo: rules.firstTo } : {}),
    ...(Array.isArray(rules.handicaps) && rules.handicaps.length > 0 ? { handicaps: rules.handicaps.slice(0, 8).map((h) => Math.max(0, Math.min(300, Math.floor(h || 0)))) } : {}),
    ...(rules.underdogBoost === true ? { underdogBoost: true } : {}),
    // S-2911-NEW154: タイム戦 (true のときだけ送る。サーバー既定はストック戦)。
    ...(rules.timeBattle === true ? { timeBattle: true } : {}),
    // S-2911-NEW219 段階B: 体力制・FSメーター・ふっとび率・ハザード。
    // OFF／既定値も明示して送る (サーバーは fighter:create で検証・保持し、
    // 試合生成 opts へ渡す。範囲外はサーバー側でも寄せられる)。
    staminaHp: [100, 150, 200, 250, 300].includes(Math.floor(rules.staminaHp ?? 0)) ? Math.floor(rules.staminaHp ?? 0) : 0,
    fsMeterOn: rules.fsMeterOn === true,
    launchRate: typeof rules.launchRate === "number" && Number.isFinite(rules.launchRate)
      ? Math.round(Math.max(0.5, Math.min(2.0, rules.launchRate)) * 10) / 10 : 1,
    hazardsOn: rules.hazardsOn !== false,
    // O-NEW111: チーム戦 (4人アリーナのときだけ送る。サーバーも同じ条件で
    // 有効化する)。作成者のチームは下の opts.team で送る。
    ...(rules.teamMode === true && Math.floor(rules.maxPlayers) === 4 ? { teamMode: true } : {}),
    // O-NEW107: 味方攻撃 (チーム戦のときだけオンを送る)。
    ...(rules.teamAttack === true && rules.teamMode === true && Math.floor(rules.maxPlayers) === 4 ? { teamAttack: true } : {}),
    protocolVersion: FIGHTER_PROTOCOL_VERSION,
  };
  if (rules.arenaPassword && /^\d{1,8}$/.test(rules.arenaPassword)) payload.arenaPassword = rules.arenaPassword;
  if (opts?.charId) payload.charId = opts.charId;
  if (opts?.stageId) payload.stageId = opts.stageId;
  if (typeof opts?.color === "number") payload.color = Math.max(0, Math.min(7, Math.floor(opts.color)));
  // O-NEW111: 作成者のチーム選択 (赤0/青1のみ。O-NEW113 案A)。
  if (opts?.team === 0 || opts?.team === 1) payload.team = opts.team;
  // O-NEW109: アリーナ作成者自身の操作設定も送る。
  applyCtlToPayload(payload, opts?.ctl);
  const gen = beginJoinOperation(); // O-NEW207
  const res = await emitWithAck("fighter:create", payload);
  if (!finishJoinOperation(gen)) return discardStaleJoinAck(res, "match"); // O-NEW207
  if (res.ok && res.matchId) {
    matchId = res.matchId;
    mySlot = 1;
    matchQuickplay = false;
    latestState = null;
    resetTickEstimate();
  } else {
    reportAckError(res);
  }
  return res;
}

/** N-ARENA: コードで専用部屋に対戦者として参加する (パスワード付き部屋は
 * password が要る)。既存の joinMatch は変えず、こちらはアリーナ参加専用。
 * opts で自分のキャラ・カラーも送れる。
 * O-NEW119: stageId (choice のときの自分のステージ希望) と team
 * (チーム戦のときの希望チーム 0/1) も送れる。サーバーは stageMode が
 * choice 以外のとき希望を無視する。 */
export async function joinArenaByCode(
  code: string,
  password?: string,
  opts?: { charId?: CharacterId; color?: number; stageId?: string; team?: number; ctl?: FighterCtlSettings },
): Promise<FighterAck> {
  bindListeners();
  const payload: Record<string, unknown> = {
    matchId: code.trim().toUpperCase(),
    protocolVersion: FIGHTER_PROTOCOL_VERSION,
  };
  if (password) payload.password = password;
  if (opts?.charId) payload.charId = opts.charId;
  if (typeof opts?.color === "number") payload.color = Math.max(0, Math.min(7, Math.floor(opts.color)));
  if (opts?.stageId) payload.stageId = opts.stageId;
  if (opts?.team === 0 || opts?.team === 1) payload.team = opts.team;
  // O-NEW109: 自分の操作設定を送る。
  applyCtlToPayload(payload, opts?.ctl);
  const gen = beginJoinOperation(); // O-NEW207
  const res = await emitWithAck("fighter:join", payload);
  if (!finishJoinOperation(gen)) return discardStaleJoinAck(res, "match"); // O-NEW207
  if (res.ok && res.matchId) {
    matchId = res.matchId;
    mySlot = typeof res.you === "number" ? res.you : null;
    matchQuickplay = false;
    latestState = null;
    resetTickEstimate();
    if (res.started && !res.over) startInputLoop();
  } else {
    reportAckError(res);
  }
  return res;
}

/** N-ARENA: 試合を観戦する。成功したら観戦専用ルームに入り、以降
 * fighter:spec-state (約12.5Hz) が届く。途中参加直後にも1回送られる。
 * code は部屋コード (matchId でも可)。観戦中は入力を送らない。 */
export async function spectateMatch(code: string, password?: string): Promise<FighterSpectateResult> {
  bindListeners();
  const trimmed = code.trim().toUpperCase();
  const payload: Record<string, unknown> = { code: trimmed };
  if (password) payload.password = password;
  const res = await emitWithAck("fighter:spectate", payload);
  if (!res.ok) {
    reportAckError(res);
    return { ok: false, error: res.error };
  }
  spectating = true;
  spectateMatchId = res.matchId ?? trimmed;
  spectateCode = trimmed;
  spectatePassword = password ?? null;
  if (typeof res.spectatorCount === "number") spectatorCount = res.spectatorCount;
  return {
    ok: true,
    matchId: spectateMatchId,
    rules: res.rules,
    players: res.players ?? res.arenaPlayers,
    spectatorCount: res.spectatorCount,
  };
}

/** N-ARENA: 観戦をやめる (fighter:unspectate)。fighter:leave も観戦解除に
 * 使えるが、こちらは観戦専用の明示的な解除。 */
export function leaveSpectate() {
  arenaQueuePayload = null; // O-NEW172
  if (!spectating) return;
  // N-0706-NEW7: アリーナのボイスに入っていたら必ず抜ける (ピア切断・マイク停止)。
  leaveArenaVoice();
  if (spectateMatchId) {
    const socket = getSocket();
    if (socket.connected) socket.emit("fighter:unspectate", { matchId: spectateMatchId });
  }
  clearSpectating();
}

/** N-ARENA: 参加せずに部屋を確認する (ホスト・人数・ルール・観戦者数)。 */
export async function getArenaInfo(code: string): Promise<FighterArenaInfo> {
  bindListeners();
  const res = await emitWithAck("fighter:arena-info", { code: code.trim().toUpperCase() });
  if (!res.ok) return { ok: false, error: res.error };
  return {
    ok: true,
    // O-NEW111: 部屋コードも渡す (参加前確認の照合用)。
    matchId: res.matchId,
    // N-ARENA-MISMATCH: exists が無い古い応答でも ok が真なら存在とみなす。
    exists: typeof res.exists === "boolean" ? res.exists : res.ok,
    status: res.status,
    rules: res.rules,
    // N-ARENA-MISMATCH: サーバーは players と arenaPlayers の両方を送る。
    // players を優先し、無ければ arenaPlayers を使う。
    players: res.players ?? res.arenaPlayers,
    arenaPlayers: res.arenaPlayers ?? res.players,
    spectatorCount: res.spectatorCount,
    maxSpectators: res.maxSpectators,
    hostName: res.hostName,
    // O-NEW121: サーバーが送る待機列・ログ・観戦者等を落とさず渡す
    // (従来はここで捨てられ、refreshArenaMeta が空振りしていた)。
    waitingQueue: res.waitingQueue,
    arenaLog: res.arenaLog,
    arenaBattles: res.arenaBattles,
    arenaStreaks: res.arenaStreaks,
    rotation: res.rotation,
    arenaType: res.arenaType,
    bgm: res.bgm,
    voiceEnabled: res.voiceEnabled,
    spectators: fighterSpectatorEntries(res.spectators),
    pendingSpectators: fighterSpectatorEntries(res.pendingSpectators),
  };
}

/** O-NEW85: 公開アリーナ一覧の1件分 (fighter:list-arenas の応答。
 * サーバーの fighterArenaListEntry と同型。コード・パスワード類は含まない)。 */
export type FighterArenaListEntry = {
  matchId: string;
  hostName: string | null;
  hostUserId: string | null;
  arenaType: FighterArenaType;
  arenaTypeColor: string;
  maxPlayers: number;
  playerCount: number;
  queueCount: number;
  /** O-NEW105: 総人数 (重複を除いた参加者数。旧サーバーでは未定義)。 */
  totalCount?: number;
  /** O-NEW105: 観戦待ち人数 (旧サーバーでは未定義)。 */
  pendingCount?: number;
  spectatorCount: number;
  maxSpectators: number;
  status: string;
  hasPassword: boolean;
  stocks: number;
  timeLimit: number;
  /** S-2911-NEW154: タイム戦 (true のとき無限ストック・ポイント制)。 */
  timeBattle?: boolean;
  stageMode: FighterStageMode;
  teamMode: boolean;
  /** S-2911-NEW219 段階B: 体力制・FS・ふっとび率・ハザード。 */
  staminaHp?: number;
  fsMeterOn?: boolean;
  launchRate?: number;
  hazardsOn?: boolean;
  isPublic: boolean;
  visibility: string;
  createdAt: number;
};

/** O-NEW85: 公開アリーナ一覧を取得する (fighter:list-arenas)。
 * フィルタは既存の3種 (arenaType / maxPlayers / teamMode) のみ。
 * サーバー側で public / friends に振り分け済み (重複なし)。 */
export async function listArenas(filters?: { arenaType?: FighterArenaType | null; maxPlayers?: number | null; teamMode?: boolean | null }): Promise<{ ok: boolean; error?: string; public?: FighterArenaListEntry[]; friends?: FighterArenaListEntry[] }> {
  bindListeners();
  const payload: { arenaType?: string; maxPlayers?: number; teamMode?: boolean; protocolVersion: number } = { protocolVersion: FIGHTER_PROTOCOL_VERSION };
  if (filters?.arenaType) payload.arenaType = filters.arenaType;
  if (filters?.maxPlayers) payload.maxPlayers = filters.maxPlayers;
  if (typeof filters?.teamMode === "boolean") payload.teamMode = filters.teamMode;
  const res = await emitWithAck("fighter:list-arenas", payload);
  if (!res.ok) return { ok: false, error: res.error };
  return { ok: true, public: res.public ?? [], friends: res.friends ?? [] };
}

/** N-ARENA: 参加者をキックする (ホストのみ。対戦者・観戦者の両方に使える)。
 * キックされた側には fighter:kicked が届く。 */
export async function kickFromArena(targetUserId: string): Promise<FighterAck> {
  bindListeners();
  if (!matchId) return { ok: false, error: "failed" };
  if (!targetUserId) return { ok: false, error: "failed" };
  return emitWithAck("fighter:arena-kick", { matchId, targetUserId });
}

/** O-NEW90: プレイヤーを通報する (任天堂公式「How to Report Cheating,
 * Profanity, or Inappropriate Behavior」相当。理由は公式の区分に合わせた5つ)。
 * B班のサーバー側ハンドラ (fighter:report-player) が Report モデルに記録する。
 * 既に通報済みなら error "already-reported"、通報が多すぎれば "rate-limited"。
 * 失敗時の文言は画面側で ack を見て決めるため、ここでは reportAckError を呼ばない。 */
export type FighterReportReason = "不適切なニックネーム" | "チート" | "放置" | "嫌がらせ" | "その他";
export const FIGHTER_REPORT_REASONS: FighterReportReason[] = ["不適切なニックネーム", "チート", "放置", "嫌がらせ", "その他"];
export async function reportPlayer(targetUserId: string, reason: FighterReportReason, details?: string, matchId?: string | null): Promise<FighterAck> {
  bindListeners();
  if (!targetUserId) return { ok: false, error: "invalid-target" };
  const payload: Record<string, unknown> = { targetUserId, reason };
  // O-NEW132: matchId に null を渡すと試合指定なしで通報する
  // (過去の対戦相手一覧から。サーバーは対象の存在確認のみで受ける)。
  const mid = matchId === null ? undefined : matchId ?? getMatchId() ?? spectateMatchId ?? undefined;
  if (mid) payload.matchId = mid;
  if (details) payload.details = details.slice(0, 500);
  return emitWithAck("fighter:report-player", payload);
}

/** O-NEW108: アリーナの試合を開始する (リング参加者なら誰でも開始できる。
 * 2人以上で開始、15秒レディアップ)。
 * 開始は既存の fighter:start + fighter:ready-wait で届く。 */
export async function startArenaMatch(): Promise<FighterAck> {
  bindListeners();
  if (!matchId) return { ok: false, error: "failed" };
  return emitWithAck("fighter:arena-start", { matchId });
}

/** N-2306-NEW2: アリーナのルールを変更する (ホストのみ。作成後でも可)。
 * 変更できるのはストック・制限時間・ステージ形式・観戦者上限・
 * ローテーション・タイプ・部屋BGM (N-0706-NEW6)・ボイス可否
 * (N-0706-NEW7)。最大人数は変更できない (サーバーが弾く)。 */
export async function updateArenaRules(
  patch: Partial<Pick<FighterArenaRules, "stocks" | "timeLimit" | "timeBattle" | "stageMode" | "maxSpectators" | "rotation" | "arenaType" | "bgm" | "voiceEnabled" | "firstTo" | "handicaps" | "underdogBoost" | "staminaHp" | "fsMeterOn" | "launchRate" | "hazardsOn" | "teamMode" | "teamAttack">>,
): Promise<FighterAck> {
  bindListeners();
  if (!matchId) return { ok: false, error: "failed" };
  const clean: Record<string, unknown> = { ...patch };
  // N-0706-NEW6: bgm は正規化して送る (選択肢に無い値は "default" になる)。
  if (typeof clean.bgm !== "undefined") clean.bgm = sanitizeArenaBgm(clean.bgm);
  // S-2911-NEW219 段階B: 体力制・ふっとび率は許可値へ寄せて送る
  // (サーバー側でも同じ検証をする)。
  if (typeof clean.staminaHp !== "undefined") {
    clean.staminaHp = [100, 150, 200, 250, 300].includes(Math.floor(Number(clean.staminaHp) || 0)) ? Math.floor(Number(clean.staminaHp)) : 0;
  }
  if (typeof clean.launchRate !== "undefined") {
    const v = Number(clean.launchRate);
    clean.launchRate = Number.isFinite(v) ? Math.round(Math.max(0.5, Math.min(2.0, v)) * 10) / 10 : 1;
  }
  return emitWithAck("fighter:arena-rules", { matchId, ...clean });
}

/** N-2306-NEW3: アリーナの定型文メッセージを送る (参加者・観戦者・
 * 待機列の誰でも送れる)。presetId は ARENA_CANNED_MESSAGES の id。 */
export async function sendArenaMessage(presetId: string): Promise<FighterAck> {
  bindListeners();
  if (!matchId && !spectateMatchId) return { ok: false, error: "failed" };
  return emitWithAck("fighter:arena-message", { matchId: matchId ?? spectateMatchId, presetId });
}

/** O-NEW133: 試合前/試合後のアピール定型文を送る。scope は狭める方向
 * のみサーバーが尊重する (保存設定が friends なら all 申告でも広がらない)。 */
export async function sendTauntMessage(phase: FighterTauntPhase, presetId: string, scope: FighterTauntScope): Promise<FighterAck> {
  bindListeners();
  if (!matchId) return { ok: false, error: "failed" };
  return emitWithAck("fighter:taunt-message", { matchId, phase, presetId, scope });
}

/** N-2306-NEW4: 観戦から対戦に参加する。待機中 (status waiting) で
 * 空きスロットがあればリングに直接入れる (action "join-ring" を返し、
 * 画面側が joinArenaByCode を呼ぶ)。試合中・試合直後は待機列に入る
 * (action "queued" + position)。すでに待機列に入っている場合は
 * action "already-queued"。
 * O-NEW114: 部外者も待機列に入れるため matchId を直接指定できる
 * (省略時は観戦中の部屋)。パスワード付き部屋では password が要る
 * (観戦中から入る場合は観戦時のパスワードを自動で送る)。
 * O-NEW119: stageId (choice の希望) と color を送り、昇格時に引き継ぐ。 */
export async function joinArenaQueue(
  charId?: CharacterId,
  opts?: { matchId?: string; password?: string; stageId?: string; color?: number; ctl?: FighterCtlSettings },
): Promise<FighterAck & { action?: "join-ring" | "queued" | "already-queued"; position?: number }> {
  bindListeners();
  const targetId = opts?.matchId?.trim().toUpperCase() || spectateMatchId;
  if (!targetId) return { ok: false, error: "failed" };
  const payload: Record<string, unknown> = { matchId: targetId };
  if (charId) payload.charId = charId;
  const pw = opts?.password ?? (targetId === spectateMatchId ? spectatePassword : null);
  if (pw) payload.password = pw;
  if (opts?.stageId) payload.stageId = opts.stageId;
  if (typeof opts?.color === "number") payload.color = Math.max(0, Math.min(7, Math.floor(opts.color)));
  // O-NEW109: 待機列にも自分の操作設定を送る (昇格時に引き継ぐ)。
  applyCtlToPayload(payload, opts?.ctl);
  const res = (await emitWithAck("fighter:arena-join-queue", payload)) as FighterAck & { action?: "join-ring" | "queued" | "already-queued"; position?: number };
  // O-NEW172: 在籍が確定したら再接続再送用に記録する。
  if (res.ok && (res.action === "queued" || res.action === "already-queued")) arenaQueuePayload = payload;
  else if (res.ok && res.action === "join-ring") arenaQueuePayload = null;
  return res;
}

/** N-2306-NEW4: 待機列から抜ける。 */
export async function leaveArenaQueue(): Promise<FighterAck> {
  bindListeners();
  arenaQueuePayload = null; // O-NEW172: 再接続で入り直さない
  if (!spectateMatchId && !matchId) return { ok: false, error: "failed" };
  return emitWithAck("fighter:arena-leave-queue", { matchId: spectateMatchId ?? matchId });
}

/** N-2306-NEW1/4: ローテーションでリングに入ったとき、対戦者用の
 * matchId / mySlot を引き継ぐ (fighter:join を呼ばずに済ませる。
 * サーバー側では既にリングに入っている)。観戦状態も外す
 * (以降の spec-state は無視され、再接続時は fighter:join で復帰する)。
 * 次の fighter:start でも module の matchId / mySlot は同じ値で上書きされる。 */
export function adoptArenaMatch(matchIdArg: string, slot: number) {
  arenaQueuePayload = null; // O-NEW172
  matchId = matchIdArg;
  mySlot = slot;
  spectating = false;
  spectateMatchId = null;
  // LOAD-C: 観戦の残り状態と前試合のティック推定を捨てる (古い推定のまま
  // fighter:start 前に入力を送ると未来/過去の刻みになる)。
  spectateCode = null;
  spectatePassword = null;
  spectatorCount = 0;
  matchQuickplay = false;
  latestState = null;
  resetTickEstimate();
}

/** N-ARENA: 計測値 (tick 時間・spec-state 送信時間など) を取る。 */
export async function getArenaDebugStats(matchIdArg?: string): Promise<FighterDebugStats> {
  bindListeners();
  const id = matchIdArg ?? matchId ?? spectateMatchId;
  if (!id) return { ok: false, error: "failed" };
  const res = await emitWithAck("fighter:debug-stats", { matchId: id });
  if (!res.ok) return { ok: false, error: res.error };
  return {
    ok: true,
    tickTimeMs: res.tickTimeMs,
    specEmitMs: res.specEmitMs,
    specEmits: res.specEmits,
    tickCount: res.tickCount,
    simTick: res.simTick,
    spectatorCount: res.spectatorCount,
  };
}

/** N-ARENA: 観戦スナップショット (fighter:spec-state) を受け取る。 */
export function onSpecState(cb: (snap: FighterSpectatorSnapshot) => void) { specStateCb = cb; }
/** N-ARENA: 観戦者の出入り通知 (fighter:arena-update) を受け取る。 */
export function onArenaUpdate(cb: (info: FighterArenaUpdate) => void) { arenaUpdateCb = cb; }
/** N-ARENA: ホストからのキック通知 (fighter:kicked) を受け取る。 */
export function onKicked(cb: (info: FighterKickedInfo) => void) { kickedCb = cb; }
/** N-2515-NEW-A (0706): 待機列からの除外通知 (fighter:arena-queue-blocked) を受け取る。 */
export function onArenaQueueBlocked(cb: (info: FighterArenaQueueBlockedInfo) => void) { arenaQueueBlockedCb = cb; }
/** N-0706-NEW4: 試合中のキックによる試合無効化 (fighter:arena-match-voided) を受け取る。 */
export function onArenaMatchVoided(cb: (info: FighterArenaMatchVoidedInfo) => void) { arenaMatchVoidedCb = cb; }
/** N-2306-NEW3: アリーナの定型文メッセージを受け取る。 */
export function onArenaMessage(cb: (info: FighterArenaMessageInfo) => void) { arenaMessageCb = cb; }
/** O-NEW133: 試合前/試合後のアピール定型文を受け取る。 */
export function onTauntMessage(cb: (info: FighterTauntMessageInfo) => void) { tauntMessageCb = cb; }
/** N-2306-NEW1: ローテーションの結果を受け取る。 */
export function onArenaRotation(cb: (info: FighterArenaRotationInfo) => void) { arenaRotationCb = cb; }
/** N-2306-NEW2: アリーナのルール変更を受け取る。 */
export function onArenaRulesChanged(cb: (info: FighterArenaRulesChangedInfo) => void) { arenaRulesChangedCb = cb; }
/** N-2306-NEW8: 切断者の CPU 交代を受け取る。 */
export function onCpuTakeover(cb: (info: FighterCpuTakeoverInfo) => void) { cpuTakeoverCb = cb; }
/** N-2306-NEW8: 切断者の復帰 (CPU 交代の解除) を受け取る。 */
export function onCpuReturn(cb: (info: FighterCpuTakeoverInfo) => void) { cpuReturnCb = cb; }
/** N-2306-NEW1/4: ローテーションでリングに入った本人への通知を受け取る。 */
export function onArenaJoinedRing(cb: (info: FighterArenaJoinedRingInfo) => void) { arenaJoinedRingCb = cb; }
/** N-2306-NEW1: ローテーションで待機列に移動した本人への通知を受け取る。 */
export function onArenaLeftRing(cb: (info: FighterArenaLeftRingInfo) => void) { arenaLeftRingCb = cb; }
/** O-NEW172: 再接続時の待機列再送で確定した順番 (null = 待機列にいない) を受け取る。 */
export function onArenaQueuePosition(cb: (position: number | null) => void) { arenaQueuePositionCb = cb; }

/* ================= N-0706-NEW7: アリーナ内のボイスチャット =================
 * A班との契約 (サーバー側が実装する中継):
 * - fighter:arena-voice-join {arenaId} → fighter:arena-voice-peers
 *   {peers:[{socketId,userId,name,muted}]} が返る。
 * - fighter:arena-voice-leave (引数なし or {arenaId})。
 * - fighter:arena-voice-signal {arenaId, to, data} で SDP/ICE を相手へ中継
 *   (受信は {from, data})。data = {type:"offer"|"answer"|"candidate",
 *   sdp?, candidate?}。
 * - fighter:arena-voice-state {muted} でミュート状態を配信
 *   (受信は {socketId, muted})。
 * 音声の送受信は RTCPeerConnection のメッシュ。DM通話
 * (src/hooks/useWebRTCCall.ts) と同じパターン: ICE サーバーは
 * getIceServers() を共有し、glare 回避は socketId の大小で決める
 * (小さい側が offer を作る)。新規の通話基盤は作らない。
 * voiceEnabled=false のアリーナでは画面側が UI を出さず、ここも呼ばない。
 * アリーナを離れたら leaveMatch / leaveSpectate から必ず
 * leaveArenaVoice() を呼んで leave を送り、ピア接続を切る。 */

/** N-0706-NEW7: アリーナボイスの参加者1人分 (サーバーが送る形と同じ)。 */
export type FighterArenaVoicePeer = {
  socketId: string;
  userId?: string;
  name: string;
  muted: boolean;
};

/** N-0706-NEW7: アリーナボイスのシグナル1件 (SDP/ICE)。 */
export type FighterArenaVoiceSignalData =
  | { type: "offer"; sdp: RTCSessionDescriptionInit }
  | { type: "answer"; sdp: RTCSessionDescriptionInit }
  | { type: "candidate"; candidate: RTCIceCandidateInit };

/** N-0706-NEW7: アリーナボイス参加の結果。 */
export type FighterArenaVoiceJoinResult = { ok: boolean; error?: string };

let voiceArenaId: string | null = null;
let voiceLocalStream: MediaStream | null = null;
let voiceMuted = false;
let voicePcs = new Map<string, RTCPeerConnection>();
let voicePendingCandidates = new Map<string, RTCIceCandidateInit[]>();
let voicePeers: FighterArenaVoicePeer[] = [];
let voicePeersCb: ((peers: FighterArenaVoicePeer[], dissolved?: boolean) => void) | null = null;
// LOAD-C: joinArenaVoice の競合ガード (連打・取得中の leave でマイクが残るのを防ぐ)。
let voiceJoinGen = 0;
let voiceStreamCb: ((info: { socketId: string; stream: MediaStream | null }) => void) | null = null;

function voiceMySocketId(): string {
  try {
    return getSocket().id || "";
  } catch {
    return "";
  }
}

function voiceEmitSignal(to: string, data: FighterArenaVoiceSignalData) {
  const socket = getSocket();
  if (!socket.connected || !voiceArenaId) return;
  socket.emit("fighter:arena-voice-signal", { arenaId: voiceArenaId, to, data });
}

function voiceCreatePeerConnection(peerSocketId: string): RTCPeerConnection | null {
  const existing = voicePcs.get(peerSocketId);
  if (existing) return existing;
  if (!voiceLocalStream) return null;
  const pc = new RTCPeerConnection({ iceServers: getIceServers() });
  voiceLocalStream.getTracks().forEach((track) => pc.addTrack(track, voiceLocalStream as MediaStream));
  pc.onicecandidate = (e) => {
    if (e.candidate) voiceEmitSignal(peerSocketId, { type: "candidate", candidate: e.candidate.toJSON() });
  };
  pc.ontrack = (e) => {
    const stream = e.streams[0];
    if (stream) safeCall(voiceStreamCb, { socketId: peerSocketId, stream });
  };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === "failed" || pc.connectionState === "closed") {
      voiceDropPeer(peerSocketId);
    }
  };
  voicePcs.set(peerSocketId, pc);
  return pc;
}

function voiceDropPeer(peerSocketId: string) {
  voicePcs.get(peerSocketId)?.close();
  voicePcs.delete(peerSocketId);
  voicePendingCandidates.delete(peerSocketId);
  safeCall(voiceStreamCb, { socketId: peerSocketId, stream: null });
}

// O-NEW211: ボイス解散/退出時のローカル後片付け (ピア切断・マイク停止・UI通知)。
function cleanupArenaVoiceLocal(dissolved: boolean) {
  voiceJoinGen += 1;
  voicePcs.forEach((pc) => { try { pc.close(); } catch { /* 無視 */ } });
  voicePcs.clear();
  voicePendingCandidates.clear();
  voiceLocalStream?.getTracks().forEach((t) => { try { t.stop(); } catch { /* 無視 */ } });
  voiceLocalStream = null;
  voiceArenaId = null;
  voiceMuted = false;
  voicePeers = [];
  try { voicePeersCb?.([], dissolved); } catch { /* 無視 */ }
}

async function handleArenaVoicePeers(peers: FighterArenaVoicePeer[], dissolved = false) {
  // O-NEW211: ホストがボイスOFF等で解散したらP2Pも止める (peers空だけでは
  // 1人参加と区別できないため dissolved フラグで判定する)。
  if (dissolved) { cleanupArenaVoiceLocal(true); return; }
  const myId = voiceMySocketId();
  voicePeers = peers.filter((p) => p && typeof p.socketId === "string" && p.socketId !== myId);
  // LOAD-C: 一覧から消えたピアの接続を閉じる (従来は相手が抜けても
  // RTCPeerConnection が残り、再入室のたびに溜まっていた)。
  const alive = new Set(voicePeers.map((p) => p.socketId));
  for (const id of [...voicePcs.keys()]) {
    if (!alive.has(id)) voiceDropPeer(id);
  }
  safeCall(voicePeersCb, [...voicePeers]);
  if (!voiceLocalStream) return;
  for (const peer of voicePeers) {
    const pc = voiceCreatePeerConnection(peer.socketId);
    if (!pc) continue;
    // glare 回避 (useWebRTCCall と同じ): socketId が小さい側だけが
    // offer を作る。大きい側は相手の offer を待つ。
    // LOAD-C: 既に接続済み/交渉中のピアへ peers 更新のたびに offer を
    // 作り直さない (再交渉の競合で通話が切れる経路)。
    if (myId && myId < peer.socketId && !pc.remoteDescription && pc.signalingState === "stable") {
      try {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        voiceEmitSignal(peer.socketId, { type: "offer", sdp: offer });
      } catch {
        voiceDropPeer(peer.socketId);
      }
    }
  }
}

async function handleArenaVoiceSignal(from: string, data: FighterArenaVoiceSignalData) {
  if (!voiceLocalStream || !voiceArenaId) return;
  const myId = voiceMySocketId();
  if (from === myId) return;
  let pc = voicePcs.get(from);
  if (!pc) {
    pc = voiceCreatePeerConnection(from);
    if (!pc) return;
  }
  try {
    if (data.type === "offer") {
      await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
      const queued = voicePendingCandidates.get(from) ?? [];
      voicePendingCandidates.delete(from);
      for (const c of queued) {
        try { await pc.addIceCandidate(new RTCIceCandidate(c)); } catch { /* 無視 */ }
      }
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      voiceEmitSignal(from, { type: "answer", sdp: answer });
    } else if (data.type === "answer") {
      await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
      const queued = voicePendingCandidates.get(from) ?? [];
      voicePendingCandidates.delete(from);
      for (const c of queued) {
        try { await pc.addIceCandidate(new RTCIceCandidate(c)); } catch { /* 無視 */ }
      }
    } else if (data.type === "candidate") {
      if (pc.remoteDescription) {
        await pc.addIceCandidate(new RTCIceCandidate(data.candidate));
      } else {
        const queued = voicePendingCandidates.get(from) ?? [];
        queued.push(data.candidate);
        // LOAD-C: remoteDescription が来ない相手からの候補で際限なく
        // 溜めない (古いものから捨てる。通常の ICE 候補は数十件以内)。
        if (queued.length > 64) queued.splice(0, queued.length - 64);
        voicePendingCandidates.set(from, queued);
      }
    }
  } catch {
    // シグナルの競合・遅着は落として次の offer を待つ (glare 時など)。
  }
}

/** N-0706-NEW7: アリーナのボイスチャットに参加する。マイクを取得し、
 * fighter:arena-voice-join {arenaId} を送る。参加者一覧は
 * fighter:arena-voice-peers で届く (ack に peers が載る場合も受ける)。
 * マイクが拒否されたら { ok: false, error: "mic-denied" }。 */
export async function joinArenaVoice(arenaId: string): Promise<FighterArenaVoiceJoinResult> {
  bindListeners();
  if (!arenaId) return { ok: false, error: "failed" };
  if (voiceArenaId === arenaId && voiceLocalStream) return { ok: true };
  const gen = ++voiceJoinGen;
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    return { ok: false, error: "mic-unavailable" };
  }
  let stream: MediaStream;
  try {
    // 2026-12-07 blitz I班 #6: エコーキャンセル・ノイズ抑制・自動ゲインを付ける
    // （ボイスチャンネルと同じ constraints。素の audio: true だと自分の声が相手に返る）。
    // 2026-12-15: 外部マイク対応 (保存済み選択 + 抜去時フォールバック)。
    stream = await getUserMediaWithSavedMicFallback(() => navigator.mediaDevices.getUserMedia({ audio: callAudioConstraints(), video: false }));
  } catch {
    return { ok: false, error: "mic-denied" };
  }
  // LOAD-C: マイク取得中に leave / 別 join が起きていたら、取得した
  // ストリームを止めて参加しない (マイクが点きっぱなしになるのを防ぐ。
  // 共有変数へ直接入れると競合した別 join のストリームを止めてしまうため
  // ローカルで受けてから代入する)。
  if (gen !== voiceJoinGen) {
    stream.getTracks().forEach((t) => { try { t.stop(); } catch { /* 無視 */ } });
    return { ok: false, error: "failed" };
  }
  voiceLocalStream = stream;
  voiceArenaId = arenaId;
  voiceMuted = false;
  voiceLocalStream.getAudioTracks().forEach((t) => { t.enabled = true; });
  // O-NEW210: サーバー拒否 ack を待って確認する。拒否/タイムアウト時は
  // マイクを止めて状態を戻し、エラーを返す (参加中表示のままにしない)。
  const res = await emitWithAck("fighter:arena-voice-join", { arenaId }, 5000) as FighterAck & { peers?: FighterArenaVoicePeer[] };
  if (gen !== voiceJoinGen) return { ok: false, error: "failed" };
  if (!res || !res.ok) {
    cleanupArenaVoiceLocal(false);
    return { ok: false, error: (res && res.error) || "failed" };
  }
  if (Array.isArray(res.peers)) void handleArenaVoicePeers(res.peers);
  return { ok: true };
}

/** N-0706-NEW7: アリーナのボイスチャットから抜ける。leave を送り、
 * 全ピア接続を切ってマイクを止める。参加していなければ何もしない。 */
export function leaveArenaVoice() {
  if (!voiceArenaId && !voiceLocalStream && voicePcs.size === 0) { voiceJoinGen += 1; return; }
  const socket = getSocket();
  try {
    if (socket.connected && voiceArenaId) socket.emit("fighter:arena-voice-leave", { arenaId: voiceArenaId });
  } catch { /* 送信失敗は無視 */ }
  cleanupArenaVoiceLocal(false);
}

// O-NEW215: 再接続後にボイスへ入り直す。既存ピア接続は相手側 socketId が
// 変わるため張り直しになるので一旦閉じ、peers を受け直して再交渉する。
// 拒否されたら参加状態を落として UI へ知らせる (マイクONのまま死なせない)。
async function rejoinArenaVoiceAfterReconnect() {
  if (!voiceArenaId || !voiceLocalStream) return;
  const arenaId = voiceArenaId;
  const muted = voiceMuted;
  voicePcs.forEach((pc) => { try { pc.close(); } catch { /* 無視 */ } });
  voicePcs.clear();
  voicePendingCandidates.clear();
  // 観戦・待機列の復帰が先に済むまで not-in-arena になることがあるため少し待って再試行する。
  let res: (FighterAck & { peers?: FighterArenaVoicePeer[] }) | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    res = await emitWithAck("fighter:arena-voice-join", { arenaId }, 5000) as FighterAck & { peers?: FighterArenaVoicePeer[] };
    if (voiceArenaId !== arenaId) return;
    if (res && res.ok) break;
    if (!res || (res.error !== "not-in-arena" && res.error !== "not-found")) break;
    await new Promise((r) => setTimeout(r, 1000));
    if (voiceArenaId !== arenaId) return;
  }
  if (!res || !res.ok) { cleanupArenaVoiceLocal(true); return; }
  if (Array.isArray(res.peers)) void handleArenaVoicePeers(res.peers);
  if (muted) setArenaVoiceMuted(true);
}

/** N-0706-NEW7: アリーナのボイスに参加中かどうか。 */
export function isArenaVoiceJoined(): boolean {
  return voiceArenaId !== null && voiceLocalStream !== null;
}

/** N-0706-NEW7: 今のボイス参加者一覧 (名前＋ミュート状態)。 */
export function getArenaVoicePeers(): FighterArenaVoicePeer[] {
  return [...voicePeers];
}

/** N-0706-NEW7: 自分のマイクのミュートを切り替える。トラックの
 * enabled を切り、fighter:arena-voice-state {muted} を送る。 */
export function setArenaVoiceMuted(muted: boolean) {
  voiceMuted = muted;
  voiceLocalStream?.getAudioTracks().forEach((t) => { t.enabled = !muted; });
  const socket = getSocket();
  if (socket.connected && voiceArenaId) socket.emit("fighter:arena-voice-state", { arenaId: voiceArenaId, muted });
}

/** N-0706-NEW7: 自分のマイクがミュートかどうか。 */
export function isArenaVoiceMuted(): boolean {
  return voiceMuted;
}

/** N-0706-NEW7: ボイス参加者一覧 (名前＋ミュート状態) の更新を受け取る。 */
export function onArenaVoicePeers(cb: (peers: FighterArenaVoicePeer[], dissolved?: boolean) => void) { voicePeersCb = cb; }
/** N-0706-NEW7: 他の参加者の音声ストリームを受け取る (stream が null なら切断)。 */
export function onArenaVoiceStream(cb: (info: { socketId: string; stream: MediaStream | null }) => void) { voiceStreamCb = cb; }

/* ================= N-0706-NEW8: ランダムリプレイ観戦＋勝者予想 =================
 * A班との契約 (サーバー側が実装するイベント):
 * - fighter:spec-random {} → ack {ok, replayId?, data?, players?, error?}
 *   (data は共有リプレイと同じ入力リプレイ JSON。1件も無ければ
 *   {ok:false, error:"no-replay"}。画面側はそのとき「観戦できる
 *   リプレイがありません」と表示する)。
 * - fighter:spec-predict {replayId, winner?, secondPlace?} → ack {ok}。
 *   winner は予想した対戦者のスロット番号 (1 始まり。fighter:end の winner と同じ)。
 *   N-2506-NEW-C: secondPlace (2位予想のスロット番号) も受け付ける。勝者・
 *   2位の片方だけでもよい (無い側は送らないこと。0 を送ると「0番」の予想として
 *   記録される)。O-NEW129: spec-random で発行されたリプレイだけ受け付ける
 *   (発行外は error "not-issued")。勝者・2位それぞれ初回に選んだ値で確定し、
 *   変更は error "prediction-locked" で拒否される (未選択の側の追加と、同じ値の
 *   再送は可。送られていない側は既存値が保持される)。spec-random / replay-get
 *   の data から勝者・2位フィールドは除去される。再送は 30回/分まで。
 *   再生前・再生中に送れる。
 * - fighter:spec-finish {replayId, winner?, secondPlace?} → ack
 *   {ok, points?, streak?, correct?, winnerCorrect?, secondCorrect?,
 *   secondGained?, secondStatus?}。ポイント計算はサーバー側
 *   (勝者正解 200pt＋連勝ごとに +300pt、2位正解 100pt＋連勝ごとに +300pt、
 *   不正解はペナルティなし)。winner・secondPlace は predict 時と同じ値を送る
 *   こと (違う値を送ると照合が合わず不正解になる)。2位は 4人乱闘でのみ有効
 *   (それ以外は secondStatus "unavailable" で 0P・連勝維持)。予想していない
 *   側は送らない (サーバーが記録済みの予想を使う)。アリーナ観戦に予想は付けない
 *   (本家通り)。 */

/** N-0706-NEW8: ランダム観戦で返ってきた共有リプレイ。 */
export type FighterSpecRandomResult = {
  ok: boolean;
  error?: string;
  replayId?: string;
  /** 入力リプレイ JSON (共有リプレイ fighter:replay-get の data と同じ形)。 */
  data?: unknown;
  /** 対戦者一覧 (サーバーが載せる場合のみ。無ければ data から読む)。 */
  players?: { name: string; charId: CharacterId }[];
};

/** N-0706-NEW8: ランダムな共有リプレイを1件もらう (ランダム観戦)。 */
export async function requestRandomSpecReplay(): Promise<FighterSpecRandomResult> {
  bindListeners();
  const res = await emitWithAck("fighter:spec-random", {}, 15000);
  if (!res.ok) return { ok: false, error: res.error };
  const raw = res as unknown as { replayId?: string; id?: string; data?: unknown; replay?: unknown; players?: { name: string; charId: CharacterId }[] };
  const data = raw.data ?? raw.replay;
  const replayId = typeof raw.replayId === "string" ? raw.replayId : typeof raw.id === "string" ? raw.id : undefined;
  if (!data || typeof data !== "object" || !replayId) return { ok: false, error: "failed" };
  return { ok: true, replayId, data, players: raw.players };
}

/** N-0706-NEW8: ランダム観戦の勝者予想を送る (再生前・再生中)。
 * winner は予想した対戦者のスロット番号 (1 始まり)。N-2506-NEW-C:
 * secondPlace (2位予想のスロット番号) も送れる。勝者・2位の片方だけでも
 * よいが、無い側は送らないこと (0 を送ると「0番」の予想として記録される)。
 * O-NEW129: 初回確定で変更不可 (変更は "prediction-locked"、発行外は
 * "not-issued")。送られていない側は既存値が保持される。 */
export async function sendSpecPredict(replayId: string, winner?: number | null, secondPlace?: number | null): Promise<FighterAck> {
  bindListeners();
  if (!replayId || (winner == null && secondPlace == null)) return { ok: false, error: "failed" };
  return emitWithAck("fighter:spec-predict", {
    replayId,
    ...(winner != null ? { winner } : {}),
    ...(secondPlace != null ? { secondPlace } : {}),
  });
}

/** N-0706-NEW8: ランダム観戦のリプレイ終了を送り、ポイント結果をもらう。
 * winner・secondPlace は predict 時と同じ値を送ること (違う値を送ると照合が
 * 合わず不正解になる)。予想していない側は送らない (サーバーが記録済みの予想
 * を使う)。N-2506-NEW-C: 応答に winnerCorrect／secondCorrect／secondGained／
 * secondStatus (none／correct／wrong／unavailable／unverifiable) が付く。 */
export async function finishSpecReplay(
  replayId: string,
  winner?: number | null,
  secondPlace?: number | null,
): Promise<{ ok: boolean; error?: string; points?: number; streak?: number; correct?: boolean; winnerCorrect?: boolean; secondCorrect?: boolean | null; secondGained?: number; secondStatus?: string }> {
  bindListeners();
  if (!replayId) return { ok: false, error: "failed" };
  const res = await emitWithAck("fighter:spec-finish", {
    replayId,
    ...(winner != null ? { winner } : {}),
    ...(secondPlace != null ? { secondPlace } : {}),
  }, 15000);
  if (!res.ok) return { ok: false, error: res.error };
  const raw = res as unknown as { points?: number; streak?: number; correct?: boolean; winnerCorrect?: boolean; secondCorrect?: boolean | null; secondGained?: number; secondStatus?: string };
  return {
    ok: true,
    points: typeof raw.points === "number" ? raw.points : undefined,
    streak: typeof raw.streak === "number" ? raw.streak : undefined,
    correct: typeof raw.correct === "boolean" ? raw.correct : undefined,
    winnerCorrect: typeof raw.winnerCorrect === "boolean" ? raw.winnerCorrect : undefined,
    secondCorrect: typeof raw.secondCorrect === "boolean" || raw.secondCorrect === null ? raw.secondCorrect : undefined,
    secondGained: typeof raw.secondGained === "number" ? raw.secondGained : undefined,
    secondStatus: typeof raw.secondStatus === "string" ? raw.secondStatus : undefined,
  };
}
