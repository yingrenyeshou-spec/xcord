// フォートナイト 1v1 デュエル（フェーズA：ボット相手。2026-11-25・1v1班）。
// 設計書項目5（フェーズA）。フェーズB（フレンドとのオンライン対戦）は対象外。
// 純粋ロジックのみ（three 非依存）。エンジン（fortniteEngine.ts）が
// createGame / updateGame / handleDeath から呼ぶ。server.js には触らない。
// 課金要素なし。報酬は勝利時の固定額のみ（XP +2,000・Vコイン +10。設計値）。

import { createWeaponInstance } from "./fortniteCombat";
import type {
  DuelBotLevel,
  DuelFirstTo,
  DuelOptions,
  DuelState,
  FighterState,
  GameState,
} from "./fortniteTypes";

/** アリーナの半辺（m）。アリーナは 40×40m（設計値）。中心 0,0。 */
export const DUEL_ARENA_HALF = 20;
/** アリーナの外周で位置を止める余白（m）。クランプは ±(20 - 0.5)。 */
export const DUEL_ARENA_MARGIN = 0.5;
/** 先取の既定値（5／7／10 から選択可）。 */
export const DUEL_FIRST_TO_DEFAULT: DuelFirstTo = 5;
/** 先取の選択肢。 */
export const DUEL_FIRST_TO_OPTIONS: DuelFirstTo[] = [5, 7, 10];
/** ラウンド開始時のバリア＋カウントダウン（秒。設計値）。 */
export const DUEL_COUNTDOWN = 3;
/** 撃破後の即リスポーンまでの待ち時間（秒）。 */
export const DUEL_RESPAWN_DELAY = 3;
/** サイフォン（撃破回復）：体力＋50・シールド＋50。既定オン。 */
export const DUEL_SIPHON_HP = 50;
export const DUEL_SIPHON_SHIELD = 50;
/** 勝利報酬（0902 #8：XP 2,000。設計値。ゲーム内獲得通貨のみ）。 */
export const DUEL_WIN_XP = 2000;
export const DUEL_WIN_VCOINS = 10;
/**
 * 1v1の時間制XP（BP-22・2026-11-29 31巡）：クリエイティブと同じ流儀。
 * 60秒ごとに 300 XP、セッション上限 4,000 XP。敗北時もプレイ時間分が
 * 入る（本家：Epic ヘルプセンターによれば、どのモードで遊んでもプレイ
 * 時間でXPが入る）。勝利時の固定額（DUEL_WIN_XP）とは別枠で加算する。
 * 適用は画面側のため、ここでは計算ヘルパーだけ作る（申し送り）。
 */
export const DUEL_TIME_XP_PER_MINUTE = 300;
/** 1v1の時間制XPのセッション合計上限（クリエイティブと同じ 4,000）。 */
export const DUEL_TIME_XP_SESSION_CAP = 4000;

/**
 * 1v1の累計時間制XPを計算する（純粋関数。calcCreativeXp と同じ流儀で、
 * 建築分はないため時間分だけ）。
 * playSeconds：セッションの累計プレイ時間（秒）。alreadyAwarded：
 * このセッションで付与済みの時間制XP。時間 XP（60秒ごとに 300）を
 * セッション上限 4,000 で頭打ちし、付与済み分を引いた「今回付与すべき分」
 * を返す。0 以下なら 0。
 */
export function calcDuelTimeXp(args: {
  playSeconds: number;
  alreadyAwarded: number;
}): { xp: number; timeXp: number } {
  // 1e-6 の余裕：dt=1/60 の累積は浮動小数点誤差で 60.0 を僅かに下回る
  // ことがあるため（calcCreativeXp と同じ理由）。
  const seconds = Math.max(0, Math.floor(args.playSeconds + 1e-6));
  const already = Math.max(0, Math.floor(args.alreadyAwarded));
  const timeXp = Math.min(
    DUEL_TIME_XP_SESSION_CAP,
    Math.floor(seconds / 60) * DUEL_TIME_XP_PER_MINUTE,
  );
  return { xp: Math.max(0, timeXp - already), timeXp };
}
/** ライバル（ボット）の表示名。 */
export const DUEL_RIVAL_NAME = "ライバル";
/** スポーン位置：中心から ±15m（アリーナ半辺 20m の内側）。 */
export const DUEL_SPAWN_DISTANCE = 15;
/** 中央の遮蔽物（箱2個）の位置。壁ピース2枚で代用する（描画は壁のまま）。 */
export const DUEL_COVER_POSITIONS: { gx: number; gz: number }[] = [
  { gx: -2, gz: 0 },
  { gx: 2, gz: 0 },
];
/** ライバルのボットレベルと skill の対応（Lv5=中・Lv7=中高・Lv9=高。設計値）。 */
export const DUEL_BOT_LEVELS: DuelBotLevel[] = [5, 7, 9];
export function duelBotSkill(level: DuelBotLevel): number {
  if (level === 9) return 0.9;
  if (level === 7) return 0.7;
  return 0.5;
}

/** オプションの正規化（未指定は既定値：先取5・Lv7・サイフォンオン）。 */
export function createDuelState(opts: DuelOptions = {}): DuelState {
  const firstTo: DuelFirstTo =
    opts.firstTo === 7 || opts.firstTo === 10 ? opts.firstTo : 5;
  const botLevel: DuelBotLevel =
    opts.botLevel === 5 || opts.botLevel === 9 ? opts.botLevel : 7;
  return {
    firstTo,
    botLevel,
    siphon: opts.siphon ?? true,
    phase: "countdown",
    countdownLeft: DUEL_COUNTDOWN,
    respawnLeft: 0,
    round: 1,
    playerScore: 0,
    rivalScore: 0,
    winnerId: null,
    startTime: 0,
    endTime: null,
  };
}

/**
 * デュエル装備（両者平等）：ポンプショットガン＋AR＋ミニ2個＋木500。
 * 弾薬はショットガン用（shells）・AR用（medium）を各30発。回復はミニのみ。
 * スロット1=ショットガン、スロット2=AR。ラウンドごとに付け直す。
 */
export function giveDuelLoadout(f: FighterState): void {
  f.slots = [
    createWeaponInstance("shotgun-common"),
    createWeaponInstance("ar-common"),
    null,
    null,
    null,
  ];
  f.currentSlot = 0;
  f.ammo = { light: 0, medium: 30, heavy: 0, shells: 30 };
  f.heals = { minis: 2 };
  f.materials = { wood: 500, brick: 0, metal: 0 };
  f.healingLeft = 0;
  f.healingKind = null;
}

/** スポーン位置（side "player" = -X側、"rival" = +X側。互いに向き合う）。 */
export function duelSpawnPos(
  state: GameState,
  side: "player" | "rival",
): { x: number; y: number; z: number; yaw: number } {
  const x = side === "player" ? -DUEL_SPAWN_DISTANCE : DUEL_SPAWN_DISTANCE;
  return {
    x,
    y: state.world.heightAt(x, 0),
    z: 0,
    // forwardOf(yaw)=(-sin,-cos)。-X側は +X を向く（yaw=-π/2）、+X側は -X を向く（yaw=π/2）。
    yaw: side === "player" ? -Math.PI / 2 : Math.PI / 2,
  };
}

/** アリーナの遮蔽物（箱2個）を壁ピース2枚として置く。ownerId "arena"。 */
export function createDuelArenaPieces(state: GameState): void {
  for (const c of DUEL_COVER_POSITIONS) {
    state.pieces.push({
      id: state.nextId++,
      type: "wall",
      material: "wood",
      gx: c.gx,
      gz: c.gz,
      level: 0,
      hp: 150,
      maxHp: 150,
      ownerId: "arena",
    });
  }
}

/**
 * ラウンドのリセット（撃破ごと・試合開始時共通）。
 * 建築物をリセットする（アリーナの遮蔽物2個だけに戻す。ルートも消す）。
 * 両者をスポーン位置に戻し、体力・シールドを全快、装備を付け直す。
 * ラウンド開始時はバリア＋3秒カウントダウン（duel.phase="countdown"）。
 */
export function resetDuelRound(state: GameState): void {
  const duel = state.duel;
  if (!duel) return;
  state.pieces = [];
  state.loot = [];
  createDuelArenaPieces(state);
  for (const [f, side] of [
    [state.player, "player"],
    [state.bots[0], "rival"],
  ] as [FighterState, "player" | "rival"][]) {
    if (!f) continue;
    const spawn = duelSpawnPos(state, side);
    f.pos = { x: spawn.x, y: spawn.y, z: spawn.z };
    f.yaw = spawn.yaw;
    f.input.yaw = spawn.yaw;
    f.hp = 100;
    f.shield = 0;
    f.alive = true;
    f.grounded = true;
    f.gliding = false;
    f.vy = 0;
    f.buildMode = false;
    f.editing = false;
    f.editingPieceId = null;
    giveDuelLoadout(f);
  }
  duel.phase = "countdown";
  duel.countdownLeft = DUEL_COUNTDOWN;
  duel.respawnLeft = 0;
}

/**
 * デュエル開始（ロビー→アリーナ直行。バス・グライダーなし）。
 * phase を "playing" にし、ラウンド1のカウントダウンから始める。
 */
export function startDuel(state: GameState): void {
  if (state.mode !== "duel" || !state.duel) return;
  state.phase = "playing";
  state.duel.startTime = state.time;
  resetDuelRound(state);
}

/** サイフォン：撃破でキラー（生存中）の体力＋50・シールド＋50（上限100）。 */
export function applyDuelSiphon(duel: DuelState, killer: FighterState): void {
  if (!duel.siphon || !killer.alive) return;
  killer.hp = Math.min(100, killer.hp + DUEL_SIPHON_HP);
  killer.shield = Math.min(100, killer.shield + DUEL_SIPHON_SHIELD);
}

/**
 * 撃破のスコア管理。キラーがプレイヤーなら playerScore、ライバルなら
 * rivalScore を +1 する。先取に達したら winnerId を入れて true（勝利）を返す。
 * 勝敗が決まらなければ round を +1 して false（次ラウンドへ）を返す。
 */
export function recordDuelKill(
  duel: DuelState,
  killer: FighterState | null,
  player: FighterState,
): boolean {
  if (killer === player) {
    duel.playerScore += 1;
  } else if (killer) {
    duel.rivalScore += 1;
  }
  const won =
    duel.playerScore >= duel.firstTo || duel.rivalScore >= duel.firstTo;
  if (won) {
    duel.winnerId = killer ? killer.id : player.id;
    duel.phase = "ended";
    return true;
  }
  duel.round += 1;
  return false;
}
