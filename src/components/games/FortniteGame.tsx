"use client";
// フォートナイト（3Dバトルロイヤル）の描画・UI班。
// ロジックは src/lib/fortniteEngine.ts、音は src/lib/fortniteAudio.ts に委譲し、
// ここは「three シーン + 入力 + HUD + 画面遷移」だけを担当する。
// three は動的 import のみ（トップレベル import 禁止）。/games を開くまで three を読まない。
import { useCallback, useEffect, useRef, useState, type CSSProperties, type TouchEvent as ReactTouchEvent } from "react";
import { useFullscreen } from "@/lib/useFullscreen";
import { BANNER_EVENTS } from "@/lib/bannerBus";
import FullscreenButton from "@/components/FullscreenButton";
import {
  createGame,
  startBus,
  dropPlayer,
  updateGame,
  aliveCount,
  isStormSurgeWarning,
  getTeamDamageDealt,
  teamRebootCards,
  STORM_SURGE_DAMAGE_THRESHOLD,
  STORM_SICKNESS_WARN_DAMAGE,
  STORM_SICKNESS_THRESHOLD_DAMAGE,
  stormTimeLeft,
  loadSavedStats,
  isFlying,
  resetEdit,
  cycleStairShapeEdit,
  selectedEditTiles,
  setFortniteMovementSettings,
  doorPromptFor,
  setAutoPickupWeapons,
  setAutoMaterialChange,
  setAutoConfirmEdits,
  setConfirmEditOnRelease,
  setOpenDoorsAutomatically,
  dropCurrentWeapon,
  dropAmmo,
  dropMaterial,
  moveWeaponSlot,
  getProjectiles,
  nearestWeaponLoot,
  nextNonEmptyWeaponSlot,
  drainSoundEvents,
  drainHitEvents,
  shotSoundForKind,
  LAUNCHPAD_RADIUS,
  PICKAXE_SWING_TIME,
  CHEST_HUM_RANGE,
} from "@/lib/fortniteEngine";
// dropHeal の遅延参照（C-7。Team C が fortniteEngine.ts に実装中）。
// 想定シグネチャ：dropHeal(state, f, kind, amount): number
// （dropAmmo／dropMaterial と同じ型。実際に落とした数を返す）。
// Team C の実装がまだ無い今、名前付き import にすると tsc／next build が
// 壊れるため、名前空間 import 経由で遅延参照する。Team C の実装が着いた
// ビルドから自動で有効になる。実装のシグネチャが想定と違った場合は
// コーディネーターがこの型だけ直せばよい。
import * as fortniteEngineNS from "@/lib/fortniteEngine";
import { DOWNED_ROLL_DURATION_SEC } from "@/lib/fortniteBots";
type DropHealFn = (
  state: GameState,
  f: FighterState,
  kind: HealKind,
  amount: number,
) => number;
const dropHealFn = (
  fortniteEngineNS as unknown as { dropHeal?: DropHealFn }
).dropHeal;
const dropHealAvailable = typeof dropHealFn === "function";
import { DUEL_WIN_VCOINS, DUEL_WIN_XP, startDuel } from "@/lib/fortniteDuel";
// フォートナイト Plan B：サーバー権威 1v1 オンライン対戦（2026-11-25・C班）。
// 入力送信（fortniteOnlineNet.ts）＋スナップショット反映（fortniteOnlineApply.ts）。
// オンライン中はローカルの updateGame を回さず、20Hz のスナップショットだけ
// で state.player / state.bots[0] を動かす（描画・カメラ・HUD は既存経路）。
import { applyOnlineSnapshot, FortniteOnlineInputBuffer, FortnitePeerInterpolator } from "@/lib/fortniteOnlineApply";
import { cycleSpectateId, pickSpectateTarget } from "@/lib/fortniteSpectate";
import { bindingCodes } from "@/lib/fortniteSettings";
import { FortniteFramePacer } from "@/lib/fortniteFramePacer";
import {
  leaveOnlineRoom,
  offOnlineError,
  offOnlineForfeit,
  offOnlinePeerJoined,
  offOnlinePeerLeft,
  offOnlineSnapshot,
  onOnlineError,
  onOnlineForfeit,
  onOnlinePeerJoined,
  onOnlinePeerLeft,
  onOnlineSnapshot,
  sendOnlineInput,
  sendOnlineReady,
} from "@/lib/fortniteOnlineNet";
import { canPlacePiece, isBuildHeightLimited, pieceBlocksPoint, pieceEditTiles, pieceTarget, placeBlockReason, placeWouldBePending, placementFacing, findEditTargetAny, findStairFlipTarget, roofCorners, PLACE_BLOCK_REASON_LABELS, type PlaceBlockReason } from "@/lib/fortniteBuild";
import { fovForWeapon, getWeapon, crosshairGapPx, compassHeadingDeg, compassLabel, shotBlipSizePx, isScopedWeapon, HEALS } from "@/lib/fortniteCombat";
import { tFortnite } from "@/lib/fortniteI18n";
import { buildFortniteFace, buildStrawHat, botSkinColor, faceParamsForBot, faceParamsForSkin, isStrawHatEnabled } from "@/lib/fortniteFace";
import { buildTerrainMesh, buildBuildings, buildChestMesh, setChestOpened } from "@/lib/fortniteWorld";
import { buildScenery } from "@/lib/fortniteScenery";
import { buildFortniteSky, FOG_COLOR, SKY_HORIZON_COLOR } from "@/lib/fortniteSky";
import { altitudeViewDistance } from "@/lib/fortniteViewDistance";
import FortniteMapOverlay, { type FortniteMapData } from "@/components/games/FortniteMapOverlay";
import FortniteControlsHint from "@/components/games/FortniteControlsHint";
import {
  canToggleCursorMode,
  isCursorModeKey,
  resolveRelockHintVisible,
  shouldAutoShowHint,
} from "@/lib/fortniteControlsHint";
import {
  CREATIVE_FLY_DOUBLE_PRESS_MS,
  CREATIVE_PIECE_LIMIT,
  CREATIVE_TIME_LIMIT_LABELS,
  applyIslandPieces,
  clearCreativeSlot,
  creativeTimeUp,
  exportCreativeIsland,
  floorTileSegments,
  getCreativeSettings,
  importCreativeIsland,
  islandSignature,
  listCreativeSlots,
  loadCreativeIsland,
  loadCreativeSettings,
  saveCreativeIsland,
  setCreativeSettings,
  wallHoleSegments,
  wallTileSegments,
  type CreativeSettings,
  type CreativeSlot,
  type CreativeTimeLimit,
} from "@/lib/fortniteCreative";
import {
  initAudio,
  playSound,
  setMuted,
  setVolumes,
  setSoundQuality,
  spatialParams,
  startLobbyBgm,
  stopLobbyBgm,
  isLobbyBgmPlaying,
  getLobbyBgmEnabled,
  stopEmoteMusic,
  isEmoteMusicPlaying,
  startEmoteMusicForEmote,
  playEmoteMusicPhrase,
  emoteMusicFor,
  startBotEmoteMusicForEmote,
  updateBotEmoteMusic,
  stopBotEmoteMusic,
  stopAllBotEmoteMusic,
  startGliderWind,
  setGliderWindLevel,
  dopplerRate,
  stopGliderWind,
  startStormWind,
  stopStormWind,
  startBusEngine,
  stopBusEngine,
  startStormAmbient,
  stopStormAmbient,
  startStormTick,
  stopStormTick,
  STORM_TICK_COUNTDOWN_SECONDS,
  setBiomeAmbient,
  biomeAt,
  nearWaterAt,
  startChestShimmer,
  updateChestShimmer,
  stopChestShimmer,
  startVictoryCelebration,
  startBusDropIntro,
  stopAllAudioLoops,
  footstepSoundForSurface,
  footstepSurfaceAt,
  footstepVolumeMult,
  visualBearing,
  visualKindForSound,
  visualVertical,
  VISUAL_SOUND_MIN_OPACITY,
  type VisualSoundKind,
} from "@/lib/fortniteAudio";
import { addBattlePassXP, getBattlePassProgress } from "@/lib/fortniteBattlePass";
import { addVCoins } from "@/lib/fortniteCurrency";
/** 裏技 F2（Team C）：隠し宝箱のメッシュ色・Vコイン報酬額。 */
import { SECRET_CHEST_COLOR, SECRET_CHEST_VCOINS } from "@/lib/fortniteSecrets";
import {
  applyCreativeSessionToQuests,
  applyMatchToQuests,
  previewQuestProgress,
} from "@/lib/fortniteQuests";
import {
  GLIDERS,
  PICKAXES,
  CONTRAIL_TRAIL_MAX_POINTS,
  SPRAY_COOLDOWN_MS,
  SPRAY_DISTANCE_M,
  SPRAY_LIFETIME_MS,
  SPRAY_MAX_COUNT,
  contrailForBot,
  contrailSegmentColor,
  getEquippedContrail,
  getEquippedGlider,
  getEquippedPickaxe,
  getEquippedSkin,
  getEquippedSpray,
  isOnePieceSaleActive,
  getEquippedEmoticon,
  getEquippedToy,
  sprayGroundPoint,
  updateContrailTrail,
  type ContrailDef,
  type GliderShape,
  type SprayDef,
} from "@/lib/fortniteCosmetics";
import {
  buildSidekickGroup,
  loadEquippedSidekickDef,
  sidekickTargetPos,
  stepSidekickFollow,
  type SidekickDef,
} from "@/lib/fortniteSidekick";
import {
  EMOTE_ONE_SHOT_SECONDS,
  canMimic,
  emotePose,
  getEmoteById,
  getEmoteWheel,
  getEquippedEmoteId,
  getFavoriteWheel,
  getOwnedEmoteIds,
  isConfrontationalEmoteHidden,
  setRecentEmoteId,
  type EmoteDef,
} from "@/lib/fortniteEmotes";
import {
  canStartEmote,
  canThankBusDriver,
  isEmoteBlockedPosture,
  resolveEmoteSprint,
  shouldCancelEmote,
} from "@/lib/fortniteEmoteRules";
import {
  shouldPlayBotGliderWind,
  shouldShowContrail,
  skydivingPoseKind,
  toyBodyBounce,
  toyPickaxeDeflect,
  toyPickupCheck,
} from "@/lib/fortniteToyInteract";
import {
  POINTER_LOCK_SETTLE_MS,
  bindingHas,
  clampMouseDelta,
  colorBlindCssFilter,
  FORTNITE_ACTIONS,
  WHEEL_DOWN_CODE,
  WHEEL_UP_CODE,
  keyLabelForBinding,
  loadFortniteSettings,
  mouseLookDelta,
  padLookSpeedRadPerSec,
  primaryCode,
  aimAssistMaxDistM,
  aimAssistParamsFor,
  resolveSprintInput,
  touchLookDelta,
  touchStickSprint,
  saveFortniteSettings,
  shouldContinueBackgroundAudio,
  keyLabel,
  mouseButtonCode,
  type FortniteActionId,
  type FortniteSettings,
} from "@/lib/fortniteSettings";
import dynamic from "next/dynamic";
// 設定画面は開いたときだけ読む（ロビー初回表示を軽くする）。
const FortniteSettingsPanel = dynamic(() => import("./FortniteSettings"), { ssr: false });
import { applyMatchResult, type MatchRewards } from "@/lib/fortniteProgress";
import { reportGameResult } from "@/lib/gameStats";
import {
  COMPETE_EVENTS,
  recordMatchToLiveCompeteEvents,
} from "@/lib/fortniteCompete";
import FortniteLobby from "./FortniteLobby";
import {
  RARITY_COLORS,
  MATERIAL_LABELS,
  aliveAllies,
  getAllies,
  isTeammate,
  nearestDownedTeammate,
  nearestReadyRebootVan,
  type AmmoType,
  type BuildMaterial,
  type BuildPiece,
  type BuildPieceType,
  type Chest,
  type DuelFirstTo,
  type DuelOptions,
  type FighterState,
  type FortniteOnlineSession,
  type FortniteOnlineSnapshot,
  type GameMode,
  type GamePhase,
  type GameState,
  type HealKind,
  type KillFeedEntry,
  type Prop,
  type SavedStats,
  type StormState,
  type TeamSize,
  type Vec3,
  type WeaponInst,
} from "@/lib/fortniteTypes";

/** パッドの前フレーム押下状態を既存配列へ書き込む（毎フレームの配列確保を避ける）。 */
function writePadPrev(ref: { current: boolean[] }, pad: Gamepad): void {
  const prev = ref.current;
  prev.length = pad.buttons.length;
  for (let i = 0; i < pad.buttons.length; i++) prev[i] = pad.buttons[i].pressed;
}

type Quality = "low" | "medium" | "high";
type Screen = "lobby" | "bus" | "playing" | "paused" | "victory" | "defeat";

const QUALITY_KEY = "xcord:fortnite-quality";
const QUALITY_LABELS: Record<Quality, string> = { low: "低", medium: "中", high: "高" };
const QUALITY_SETTINGS: Record<
  Quality,
  { pixelRatio: number; shadows: boolean; fogNear: number; fogFar: number; drawDistance: number }
> = {
  // 2026-12-19 見た目作り直し：旧 fogFar 250〜500 はマップ 2000m に対して
  // 近すぎ、バスから島が霧に溶けて見えなかった。フォグは遠景の空気感
  // だけにし、島全体が見渡せる距離まで伸ばす（描画コストは増えない）。
  low: { pixelRatio: 1.0, shadows: false, fogNear: 220, fogFar: 1100, drawDistance: 250 },
  medium: { pixelRatio: 1.5, shadows: false, fogNear: 320, fogFar: 1600, drawDistance: 350 },
  high: { pixelRatio: 2.0, shadows: true, fogNear: 420, fogFar: 2100, drawDistance: 500 },
};

/**
 * 近くで踊っているボットを探す（1902 #2。シンクロ参加・ミミック共用）。
 * ループするダンスエモート中で、開始から 30 秒以内のものだけ対象
 * （ボット側で消し忘れた古いエモート状態を拾わないため）。
 * teammatesOnly=true なら味方ボットだけ。見つからなければ null。
 * groupFilter（A-9・2026-11-27 Team A）：シンクロ参加はグループエモート
 * のみ（"group"）、ミミックはグループエモートを除く（"nonGroup"）。
 * 既定 "any" は従来通り絞り込まない。
 */
function nearestDancingBot(
  state: GameState | null,
  maxDist: number,
  teammatesOnly: boolean,
  groupFilter: "any" | "group" | "nonGroup" = "any",
): { bot: FighterState; emoteId: string; startedAt: number; dist: number } | null {
  if (!state) return null;
  const p = state.player;
  const now = performance.now();
  let best: { bot: FighterState; emoteId: string; startedAt: number; dist: number } | null = null;
  let bestD = maxDist;
  for (const b of state.bots) {
    if (!b.alive || !b.emote) continue;
    if (teammatesOnly && !isTeammate(b, p)) continue;
    const def = getEmoteById(b.emote.id);
    if (!def || !def.loop) continue;
    if (groupFilter === "group" && def.group !== true) continue;
    if (groupFilter === "nonGroup" && def.group === true) continue;
    const t = (now - b.emote.startedAt) / 1000;
    if (t < 0 || t > 30) continue;
    const d = Math.hypot(b.pos.x - p.pos.x, b.pos.z - p.pos.z);
    if (d <= bestD) {
      bestD = d;
      best = { bot: b, emoteId: b.emote.id, startedAt: b.emote.startedAt, dist: d };
    }
  }
  return best;
}

/**
 * スプレーの図形を Canvas に描く（0502 #3。外部画像は使わない）。
 * g は正方形キャンバス（size×size）の 2D コンテキスト。図形は
 * def.glyph で切り替え、色は def.colors を使う。text グリフは def.text の
 * 文字を太字で描く。描画だけの純粋な描画関数（ブラウザ専用）。
 */
function drawSprayGlyph(
  g: CanvasRenderingContext2D,
  def: SprayDef,
  size: number,
): void {
  const cx = size / 2;
  const cy = size / 2;
  g.clearRect(0, 0, size, size);
  g.fillStyle = def.colors.primary;
  g.strokeStyle = def.colors.secondary;
  g.lineWidth = Math.max(2, size * 0.03);
  g.lineJoin = "round";
  const R = size * 0.36;
  switch (def.glyph) {
    case "star": {
      // 5角星（外半径 R・内半径 R*0.45）。
      g.beginPath();
      for (let i = 0; i < 10; i++) {
        const r = i % 2 === 0 ? R : R * 0.45;
        const a = -Math.PI / 2 + (i * Math.PI) / 5;
        const x = cx + Math.cos(a) * r;
        const y = cy + Math.sin(a) * r;
        if (i === 0) g.moveTo(x, y);
        else g.lineTo(x, y);
      }
      g.closePath();
      g.fill();
      g.stroke();
      break;
    }
    case "heart": {
      // ハート（ベジェ曲線）。
      g.beginPath();
      g.moveTo(cx, cy + R * 0.85);
      g.bezierCurveTo(cx - R * 1.15, cy - R * 0.1, cx - R * 0.55, cy - R * 0.95, cx, cy - R * 0.3);
      g.bezierCurveTo(cx + R * 0.55, cy - R * 0.95, cx + R * 1.15, cy - R * 0.1, cx, cy + R * 0.85);
      g.closePath();
      g.fill();
      g.stroke();
      break;
    }
    case "crown": {
      // 王冠（5頂点の多角形＋下部の帯）。
      g.beginPath();
      g.moveTo(cx - R, cy + R * 0.55);
      g.lineTo(cx - R, cy - R * 0.2);
      g.lineTo(cx - R * 0.5, cy + R * 0.15);
      g.lineTo(cx, cy - R * 0.6);
      g.lineTo(cx + R * 0.5, cy + R * 0.15);
      g.lineTo(cx + R, cy - R * 0.2);
      g.lineTo(cx + R, cy + R * 0.55);
      g.closePath();
      g.fill();
      g.stroke();
      g.fillRect(cx - R, cy + R * 0.55, R * 2, R * 0.18);
      break;
    }
    case "bolt": {
      // 稲妻（ジグザグの多角形）。
      g.beginPath();
      g.moveTo(cx + R * 0.25, cy - R);
      g.lineTo(cx - R * 0.55, cy + R * 0.1);
      g.lineTo(cx - R * 0.05, cy + R * 0.1);
      g.lineTo(cx - R * 0.25, cy + R);
      g.lineTo(cx + R * 0.55, cy - R * 0.1);
      g.lineTo(cx + R * 0.05, cy - R * 0.1);
      g.closePath();
      g.fill();
      g.stroke();
      break;
    }
    case "skull": {
      // ドクロ（円＋目2つ＋歯の線）。
      g.beginPath();
      g.arc(cx, cy - R * 0.1, R * 0.75, 0, Math.PI * 2);
      g.fill();
      g.stroke();
      g.fillStyle = def.colors.secondary;
      g.beginPath();
      g.arc(cx - R * 0.3, cy - R * 0.15, R * 0.16, 0, Math.PI * 2);
      g.arc(cx + R * 0.3, cy - R * 0.15, R * 0.16, 0, Math.PI * 2);
      g.fill();
      g.fillRect(cx - R * 0.3, cy + R * 0.45, R * 0.6, R * 0.08);
      for (let i = -1; i <= 1; i++) {
        g.fillRect(cx + i * R * 0.22 - R * 0.03, cy + R * 0.45, R * 0.06, R * 0.22);
      }
      break;
    }
    case "text":
    default: {
      // 文字スプレー（太字・中央揃え。縁取り付き）。
      g.font = `900 ${Math.floor(size * 0.34)}px sans-serif`;
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.lineWidth = Math.max(3, size * 0.05);
      g.strokeText(def.text, cx, cy);
      g.fillText(def.text, cx, cy);
      break;
    }
  }
}

/** 可視化アイコンの種類 → 表示絵文字（1902 #9）。 */
const VISUAL_SOUND_ICONS: Record<VisualSoundKind, string> = {
  footstep: "👣",
  gunshot: "🔫",
  chest: "📦",
  storm: "⛈️",
  car: "🚗",
  heal: "💊",
  explosion: "💥",
  glider: "🪂",
};

const PIECE_LABELS: Record<BuildPieceType, string> = {
  wall: "壁",
  floor: "床",
  stair: "階段",
  roof: "屋根",
};
const PIECE_KEYS: BuildPieceType[] = ["wall", "floor", "stair", "roof"];
const MATERIAL_KEYS: BuildMaterial[] = ["wood", "brick", "metal"];
const BOT_COLORS = ["#e74c3c", "#f39c12", "#9b59b6", "#1abc9c", "#e67e22", "#fd79a8", "#00cec9", "#6c5ce7"];

/** エモートのモーション → ホイール／ロッカーで表示するアイコン。 */
const EMOTE_ICONS: Record<string, string> = {
  wave: "👋",
  dance: "💃",
  cheer: "🎉",
  taunt: "😤",
  floss: "🕺",
  robot: "🤖",
  bow: "🙇",
  laugh: "😂",
  spin: "🌀",
};

/** エモーティコンの頭上表示時間（ms。2330 #5。出典がないため設計値）。 */
const EMOTICON_SHOW_MS = 3000;
/** エモーティコンの頭上アイコンの高さ（m。頭上 3.4m）。 */
const EMOTICON_SPRITE_Y = 3.4;
/** トイの投げの初速（m/s。前方へ 9＋上向き 3.5）。 */
const TOY_THROW_SPEED = 9;
/** トイの重力（m/s²。描画だけの見た目用でエンジンの物理は使わない）。 */
const TOY_GRAVITY = 18;
/** トイが消えるまでの時間（ms。2330 #6。出典がないため設計値）。 */
const TOY_LIFETIME_MS = 8000;
/** FSA 発動中のクロスヘアの色（1102 #1。本家 Epic 公式説明「a red glow on the reticle」。赤 #ff3b30＋赤い輝き）。 */
const FSA_CROSSHAIR_COLOR = "#ff3b30";
/** 投げた回復アイテムの見た目の色（1102 #6。種類ごと。メドキットは赤十字の赤）。 */
const THROWN_HEAL_COLORS: Record<string, number> = {
  bandage: 0xf5f5f5,
  medkit: 0xef4444,
  shield: 0x3b82f6,
  minis: 0x7dd3fc,
  // D-34/D-64/D-65: 投擲スプラッシュ系とプレゼント。
  chugsplash: 0xf59e0b,
  chilichugsplash: 0xef4444,
  shieldkeg: 0x8b5cf6,
  present: 0xdc2626,
};
/** 同時に出せるトイの最大数（超えたら古いものから消す）。 */
const TOY_MAX_ACTIVE = 4;
/** トイの色（id → 見た目の色。カタログの icon と合わせる）。 */
const TOY_COLORS: Record<string, number> = {
  "toy-basketball": 0xe67e22,
  "toy-soccer": 0xf5f5f5,
  "toy-golf": 0xffffff,
  "toy-beach": 0xff7043,
  "toy-tennis": 0x8bc34a,
  "toy-bowling": 0x222222,
};

function loadQuality(): Quality {
  try {
    const raw = localStorage.getItem(QUALITY_KEY);
    if (raw === "low" || raw === "medium" || raw === "high") return raw;
  } catch {
    // localStorage が使えなくても遊べる
  }
  return "medium";
}

interface HudSnap {
  hp: number;
  shield: number;
  /** オーバーシールド 0..50（ゼロビルド専用。BRでは常に0）。 */
  overshield: number;
  /** ゲームモード（HUD のゼロビルド分岐用）。 */
  mode: GameMode;
  /** 1v1 の対戦状態（mode "duel" のときだけ。スコアHUD・カウントダウン用）。 */
  duel: {
    playerScore: number;
    rivalScore: number;
    firstTo: number;
    round: number;
    countdownLeft: number;
    respawnLeft: number;
    phase: string;
  } | null;
  /** スタミナ 0..100（エンジン班が player.stamina を実装済み）。 */
  stamina: number;
  /** しゃがみ中か（エンジン班が player.crouching を実装済み）。 */
  crouching: boolean;
  /** スライド中か（エンジン班が player.sliding を実装済み）。 */
  sliding: boolean;
  alive: number;
  kills: number;
  ammoInMag: number;
  /** 2026-12-18: リロード残り秒数と1回分の所要秒数 (0 = リロード中でない)。 */
  reloadLeft?: number;
  reloadTotal?: number;
  ammoReserve: number;
  materials: Record<BuildMaterial, number>;
  /** 所持 Bars（マップ #24・2026-11-26 Team B。HUD のリソース欄に表示）。 */
  bars: number;
  /**
   * 被弾方向アーク（B-C10・2026-11-26 Team B）。angle = 画面上の相対角
   * （CSS rotate 用。0=前方・正=右）。at = ゲーム内時刻。
   * shield = 被弾時にシールドが残っていたか（青アーク／赤アーク）。
   */
  damageArc?: { angle: number; at: number; shield: boolean } | null;
  /** 2026-12-18: ダメージ数字 (与ダメージ=白/黄、被ダメージ=赤) とヒットマーカー。 */
  hitMarks?: { id: number; text: string; crit: boolean; taken: boolean; shield: boolean; x: number; y: number }[];
  /** ヒットマーカーを光らせる通し番号 (0 = 非表示)。 */
  hitFlash?: number;
  slots: (WeaponInst | null)[];
  currentSlot: number;
  buildMode: boolean;
  selectedPiece: BuildPieceType;
  selectedMaterial: BuildMaterial;
  killFeed: KillFeedEntry[];
  stormTimer: number;
  stormState: StormState;
  stormRadius: number;
  stormCenter: Vec3;
  /** 次のサークルの中心・半径（ミニマップの白円用。1702 Team A #8・#9）。 */
  stormTargetCenter: Vec3;
  stormTargetRadius: number;
  /** プレイヤーが現在のストーム円の外にいるか（警告表示用。1702 Team A #10）。 */
  inStorm: boolean;
  /** 累計ストームダメージ500以上（シックネス警告。0302 #4）。 */
  stormSicknessWarned: boolean;
  /** 累計ストームダメージ600以上（シックネス発動中・3倍。0302 #4）。 */
  stormSicknessActive: boolean;
  /** ストームサージ発動中か（縮小中・残り人数が閾値以上・フェーズ1以降。0302 Team B #2）。 */
  surgeActive: boolean;
  /** プレイヤー本人の今試合の与ダメージ（サージ進捗バー用。エンジンの stepStormSurge と同じ値）。 */
  surgeDamageDealt: number;
  phase: GamePhase;
  gliding: boolean;
  /** スカイダイビング（自由落下）中か。グライダー展開までの高度ヒント用。 */
  skydiving: boolean;
  /** 地面（地形）からの高度 m。スカイダイビング中の自動展開までの目安用。 */
  skydivingHeight: number;
  healingLeft: number;
  healingKind: string | null;
  /** 宝箱の開封中か（Eキー長押し）。進捗 0..1、null = 開封していない。 */
  interactProgress: number | null;
  /** 開封中のインタラクト種別（"chest" 等）。null = していない。 */
  interactKind: string | null;
  /** 2.5m 以内に未開封の宝箱があるか（Eキーの表示用）。 */
  nearChest: boolean;
  /** 建築エディット中か（0702 #4。HUD の確定ヒント用）。 */
  editing: boolean;
  /** エディット中に狙っているタイル（0702 #4。null = 狙っていない）。 */
  editingTile: number | null;
  /** エディット中のピース種別（2026-12-07 Team C。エディットグリッド用）。null = エディット中でない。 */
  editPieceType: BuildPieceType | null;
  /** エディット中のピースで開いているタイル／屋根コーナー（2026-12-07 Team C）。 */
  editOpenTiles: number[];
  /** エディット中に選択しているタイル／屋根コーナー（2026-12-07 Team C）。 */
  editSelectedTiles: number[];
  /** 建築モードで置けない理由（2026-12-07 Team C。null = 置ける）。 */
  buildBlockReason: PlaceBlockReason | null;
  /** 建築モードで置くピースが黄色の未完成になるか（2026-12-07 Team C。障害物あり）。 */
  buildPending: boolean;
  /** 近くのドア（0702 #8。Eキーの開閉プロンプト用）。null = 近くにない。 */
  nearDoor: { open: boolean } | null;
  /** 2.5m 以内に武器ルートがあるか（Eキー拾得の表示用。1502項目7）。 */
  nearWeapon: boolean;
  /** ダウン（DBNO）中か（プレイヤー本人。2026-11-26 A班）。 */
  downed: boolean;
  /** ダウン中の残り気力（秒）。ダウン中でなければ 0。 */
  bleedoutLeft: number;
  /** ダウン直後の無敵の残り時間（秒。0302調査の追加指示）。ダウン中でなければ 0。 */
  downedInvulnLeft: number;
  /** プレイヤーが持っているリブートカード（持ち主の id・名前）。 */
  rebootCards: { ownerId: string; ownerName: string }[];
  /** リブートバンの位置と使用可否（ミニマップ用）。 */
  rebootVans: { x: number; z: number; ready: boolean }[];
  /** 2.5m 以内にダウン中の味方がいるか（蘇生プロンプト用）。 */
  nearDowned: boolean;
  /** 2.5m 以内に使えるリブートバンがあるか（リブートプロンプト用）。 */
  nearVan: boolean;
  /** 弾薬の所持数（全種。インベントリ用。2026-11-26 C班 #5）。 */
  ammo: Record<AmmoType, number>;
  /** 回復アイテムの所持数（4種。インベントリの回復欄用。C-7）。 */
  heals: Partial<Record<HealKind, number>>;
  /** 現在の実効拡散（ラジアン。クロスヘア用。2026-11-26 C班 #6）。 */
  spreadNow: number;
  /** FSA（ファーストショット精度）が発動中か（1102 #1。クロスヘアの赤い輝き用）。 */
  fsaActive: boolean;
  /** Aim 入力（右クリック／LT）が押されているか（1102 #6。回復中の投擲アーク表示用。エンジンの aiming とは別で、回復中は aiming が false でもこちらは true になる）。 */
  aimHeld: boolean;
  /** スコープ付き武器で ADS 中か（0702 #5。スコープ枠オーバーレイ表示用）。 */
  scopedAiming: boolean;
  /** ADS 中か（エンジン状態。クロスヘア用。0702 #1：空中は ADS にならない）。 */
  aiming: boolean;
  /** 近く（6m 以内）に落ちているビクトリークラウンがあるか（2102 #1）。 */
  nearCrown: boolean;
  /** 建築の高さ上限（40段）に達しているか（2102 #5。HUD 表示用）。 */
  heightLimited: boolean;
  /** プレイヤーの向き yaw（ラジアン。コンパス用。2026-11-26 C班 #7）。 */
  yaw: number;
  /** 近くの宝箱がレア宝箱（青）か。 */
  nearChestRare: boolean;
  /** 近くの宝箱が隠し宝箱（裏技 F2・ピンク）か。 */
  nearChestSecret: boolean;
  playerPos: Vec3;
  botDots: { x: number; z: number; alive: boolean; ally: boolean }[];
  /** 味方ボット（Plan A。getAllies(state) から取る。ソロでは空）。 */
  allies: { id: string; name: string; hp: number; shield: number; alive: boolean; kills: number; downed?: boolean }[];
  /**
   * 直近4秒以内にプレイヤーがダメージを与えた敵（2330 B-C6・表示側のみ）。
   * エンジン側が FighterState.lastDamagedByPlayerAt を記録する（Team A が
   * 実装中）。フィールドがまだ無ければ null（表示なし）。at は state.time
   * 基準の時刻で、HUD は at から4秒以内だけバーを出す。
   */
  targetInfo?: { id: string; name: string; hp: number; maxHp: number; shield: number; at: number } | null;
  /** チーム人数（1=ソロ／2=デュオ／4=スクワッド）。 */
  teamSize: TeamSize;
  /** プレイヤー死亡後に味方が戦っているか（観戦中）。 */
  spectating: boolean;
  /** 観戦中の味方の名前（観戦中でなければ null）。 */
  spectateName: string | null;
  time: number;
  placement: number;
  survivalTime: number;
  /** 建築ピース数（クリエの上限 500 表示用。BR では今のピース数）。 */
  pieceCount: number;
  /** 飛行中か（クリエのフライ表示用）。 */
  flying: boolean;
  /** オートラン中か（1102 #12。=キーでトグル）。 */
  autoRun: boolean;
  /** つるはしスロット装備中か（1102 #10。currentSlot === 5）。 */
  pickaxeEquipped: boolean;
  /** ピン／マーカー（1102 #8）。null = 置いていない。dist = プレイヤーからの距離（m）。danger = 危険マーカー（2102 #4）。 */
  marker: { x: number; y: number; z: number; dist: number; danger: boolean } | null;
}

function emptySnap(): HudSnap {
  return {
    hp: 100,
    shield: 0,
    overshield: 0,
    mode: "br",
    duel: null,
    stamina: 100,
    crouching: false,
    sliding: false,
    alive: 100,
    kills: 0,
    ammoInMag: 0,
    reloadLeft: 0,
    reloadTotal: 0,
    ammoReserve: 0,
    materials: { wood: 0, brick: 0, metal: 0 },
    bars: 0,
    damageArc: null,
    hitMarks: [],
    hitFlash: 0,
    slots: [null, null, null, null, null],
    currentSlot: 0,
    buildMode: false,
    selectedPiece: "wall",
    selectedMaterial: "wood",
    killFeed: [],
    stormTimer: 0,
    stormState: "waiting",
    stormRadius: 1500,
    stormCenter: { x: 0, y: 0, z: 0 },
    stormTargetCenter: { x: 0, y: 0, z: 0 },
    stormTargetRadius: 1500,
    inStorm: false,
    stormSicknessWarned: false,
    stormSicknessActive: false,
    surgeActive: false,
    surgeDamageDealt: 0,
    phase: "lobby",
    gliding: false,
    skydiving: false,
    skydivingHeight: 0,
    healingLeft: 0,
    healingKind: null,
    interactProgress: null,
    interactKind: null,
    nearChest: false,
    editing: false,
    editingTile: null,
    editPieceType: null,
    editOpenTiles: [],
    editSelectedTiles: [],
    buildBlockReason: null,
    buildPending: false,
    nearDoor: null,
    nearChestRare: false,
    nearChestSecret: false,
    nearWeapon: false,
    downed: false,
    bleedoutLeft: 0,
    downedInvulnLeft: 0,
    rebootCards: [],
    rebootVans: [],
    nearDowned: false,
    nearVan: false,
    ammo: { light: 0, medium: 0, heavy: 0, shells: 0 },
    heals: {},
    spreadNow: 0,
    fsaActive: false,
    aimHeld: false,
    scopedAiming: false,
    aiming: false,
    nearCrown: false,
    heightLimited: false,
    yaw: 0,
    playerPos: { x: 0, y: 0, z: 0 },
    botDots: [],
    allies: [],
    targetInfo: null,
    teamSize: 1,
    spectating: false,
    spectateName: null,
    time: 0,
    placement: 0,
    survivalTime: 0,
    pieceCount: 0,
    flying: false,
    autoRun: false,
    pickaxeEquipped: false,
    marker: null,
  };
}

// three の動的 import の型。トップレベルでは three を import しない。
type ThreeModule = typeof import("three");

/** 味方ボットのチームカラー（緑系。ミニマップ・ネームプレート・キャラ色で共通）。 */
const ALLY_COLOR = "#22c55e";
const ALLY_COLOR_HEX = 0x22c55e;
/** 弾薬タイプの日本語ラベル（インベントリの弾薬行用。2026-11-26 C班 #5）。 */
const AMMO_LABELS: Record<AmmoType, string> = {
  light: "ライト弾",
  medium: "ミディアム弾",
  heavy: "ヘビー弾",
  shells: "シェル",
};

interface CharEntry {
  group: InstanceType<ThreeModule["Group"]>;
  armL: InstanceType<ThreeModule["Mesh"]>;
  armR: InstanceType<ThreeModule["Mesh"]>;
  legL: InstanceType<ThreeModule["Mesh"]>;
  legR: InstanceType<ThreeModule["Mesh"]>;
  glider: InstanceType<ThreeModule["Group"]>;
  weapon: InstanceType<ThreeModule["Mesh"]>;
  /** ツルハシ（武器を持っていないスロットのときに表示）。 */
  pickaxe: InstanceType<ThreeModule["Group"]>;
  /** 味方ボットの頭上ネームプレート（名前＋HPバー。味方だけに付ける）。 */
  nameplate?: {
    canvas: HTMLCanvasElement;
    ctx: CanvasRenderingContext2D | null;
    texture: InstanceType<ThreeModule["CanvasTexture"]>;
    sprite: InstanceType<ThreeModule["Sprite"]>;
  };
  /** エモーティコンの頭上アイコン（2330 #5。使うときに作り、数秒だけ表示する）。 */
  emoticon?: {
    canvas: HTMLCanvasElement;
    ctx: CanvasRenderingContext2D | null;
    texture: InstanceType<ThreeModule["CanvasTexture"]>;
    sprite: InstanceType<ThreeModule["Sprite"]>;
    /** 表示が消える時刻（performance.now・ms）。 */
    until: number;
  };
  /** コントレイルの軌跡（0502 #2。降下中のみ表示する THREE.Line＋点列）。 */
  contrail?: {
    line: InstanceType<ThreeModule["Line"]>;
    points: Vec3[];
    def: ContrailDef | null;
    /** dots スタイルの間引き用フレームカウンタ。 */
    tick: number;
  };
}

/** L-35 サイドキックの実行時状態（自分の分だけ。見た目のみで、当たり判定・
 * HP・ダメージ・建築・拾得は一切なし）。グループは試合をまたいで使い回す
 * （装備が変わったら次の startGame で def を読み直し、ループ側で表示を切る）。 */
interface SidekickRuntime {
  /** 装備中のサイドキック定義（未装備＝null）。マッチ開始時に1回だけ読む。 */
  def: SidekickDef | null;
  /** three グループ（未作成＝null。初回の表示時に作る）。 */
  group: InstanceType<ThreeModule["Group"]> | null;
  armL: InstanceType<ThreeModule["Group"]> | null;
  armR: InstanceType<ThreeModule["Group"]> | null;
  legL: InstanceType<ThreeModule["Group"]> | null;
  legR: InstanceType<ThreeModule["Group"]> | null;
  /** 現在位置（補間で追う。初回はプレイヤー位置にスナップ）。 */
  pos: Vec3;
  /** 初回配置済みか。 */
  placed: boolean;
}

interface ThreeCtx {
  THREE: ThreeModule;
  renderer: InstanceType<ThreeModule["WebGLRenderer"]>;
  scene: InstanceType<ThreeModule["Scene"]>;
  camera: InstanceType<ThreeModule["PerspectiveCamera"]>;
  dirLight: InstanceType<ThreeModule["DirectionalLight"]>;
  // キャラ id -> グループ（歩行アニメ用に四肢も保持）
  chars: Map<string, CharEntry>;
  charSpeed: Map<string, number>;
  charPrev: Map<string, Vec3>;
  // ピース id -> 描画オブジェクト（通常は Mesh 1個。エディットで穴が開いた
  // 壁は Group＋4つの分割ボックス。wallHoleSegments で作る。1v1班と共有）。
  pieceMeshes: Map<number, InstanceType<ThreeModule["Object3D"]>>;
  /** ピース id -> 描画時に使った edited（穴あり／なし。変わったら作り直す）。 */
  pieceEdited: Map<number, string>;
  /** ドア id -> 開閉する扉のグループ（0702 #8。ヒンジ回転で開閉する）。 */
  doorMeshes: Map<number, InstanceType<ThreeModule["Group"]>>;
  lootMeshes: InstanceType<ThreeModule["Mesh"]>[];
  /** 宝箱 id -> グループ（本体＋蓋＋ビーコン。未開封だけ表示）。 */
  chestMeshes: Map<number, InstanceType<ThreeModule["Group"]>>;
  houseMeshes: InstanceType<ThreeModule["Mesh"]>[];
  /**
   * 建物ごとの内装グループ（2026-12-07 Team B：床・階段・家具だけ。
   * 描画ループで近距離（150m以内）のものだけ表示する。外観は常時表示）。
   */
  interiorGroups: { group: InstanceType<ThreeModule["Group"]>; x: number; z: number }[];
  stormMesh: InstanceType<ThreeModule["Mesh"]>;
  busGroup: InstanceType<ThreeModule["Group"]>;
  propMeshes: InstanceType<ThreeModule["InstancedMesh"]>[];
  lootGeo: InstanceType<ThreeModule["BoxGeometry"]>;
  /** 建築ゴースト（1502項目11。建築モードで配置先セルに半透明で表示）。 */
  ghostMesh: InstanceType<ThreeModule["Object3D"]> | null;
  /** プロップの描画インスタンス（1502項目10。壊れたプロップを消す用）。 */
  propInstances: {
    prop: Prop;
    hidden: boolean;
    /** yOff: 木の幹 2.5・下段の葉 6.5・上段の葉 10.5、岩・低木・車体は 0、車のキャビンは 1（× scale で上にずらす）。 */
    parts: { mesh: InstanceType<ThreeModule["InstancedMesh"]>; index: number; yOff: number }[];
  }[];
  /** ピン／マーカーの3D表示（1102 #8。八面体のダイヤ＋下向きの印。無ければ null）。 */
  markerMesh: InstanceType<ThreeModule["Mesh"]> | null;
  /** ランチパッドのメッシュ（1102 #13。state.launchPads と同数まで作る）。 */
  padMeshes: InstanceType<ThreeModule["Mesh"]>[];
  /** マズルフラッシュ／グリント用の放射状テクスチャ（A-4・A-5。共有）。 */
  fxTexture: InstanceType<ThreeModule["Texture"]>;
  /**
   * 射撃エフェクトのプール（A-4。マズルフラッシュのスプライト＋
   * トレーサーの線。flashUntil／tracerUntil は performance.now() 基準の
   * 消える時刻。期限切れのものから再利用する）。
   */
  shotFx: {
    sprite: InstanceType<ThreeModule["Sprite"]>;
    line: InstanceType<ThreeModule["Line"]>;
    flashUntil: number;
    tracerUntil: number;
  }[];
  /**
   * スナイパー弾の描画プール（A-4。光る球＋速度の逆方向へのトレイル線。
   * getProjectiles(state) の要素と同数まで使う）。
   */
  sniperFx: {
    mesh: InstanceType<ThreeModule["Mesh"]>;
    line: InstanceType<ThreeModule["Line"]>;
  }[];
  /** スコープグリントのスプライト（A-5。ファイター id -> スプライト）。 */
  glintSprites: Map<string, InstanceType<ThreeModule["Sprite"]>>;
}

/** 三人称カメラ距離は固定 6m（見回り項目 (2)：ホイールズーム廃止）。 */
const CAM_DIST = 6;
/** 視点ピッチのクランプ ±1.55rad（約±89°。A-8・2026-11-26 Team A：
 * 旧 ±1.45rad（約±83°）から緩和。真上・真下近くまで向けられる。
 * マウス・パッド・タッチすべて同じ上限。本家の上限値は未確認のため
 * ±89°の設計値）。 */
const PITCH_LIMIT = 1.55;
/** K-77：エモートホイールを開く D-pad 下の長押し時間（ms。本家は
 * D-pad 下を「長押し」でホイールを開く。タップでの誤爆を防ぐため
 * 300ms 保持したら開く。設計値）。 */
const DPAD_EMOTE_HOLD_MS = 300;
/** 通常時のカメラ FOV・ADS・スコープの FOV は fortniteCombat.ts の
 * BASE_FOV・ADS_FOV・SCOPE_FOV（0702 #5。腰だめ 70・ADS 55・スコープ 20）。 */
/** マズルフラッシュの表示時間（ms。A-4。設計値）。 */
const MUZZLE_FLASH_MS = 60;
/** トレーサーの表示時間（ms。A-4。約120msでフェードする。設計値）。 */
const TRACER_MS = 120;
/** 同時に出せるマズルフラッシュ／トレーサーの最大数（A-4。設計値）。 */
const SHOT_FX_POOL_SIZE = 8;
/** 同時に描くスナイパー弾の最大数（A-4。設計値）。 */
const SNIPER_FX_POOL_SIZE = 8;
/** スナイパー弾の球の半径（m。A-4。設計値）。 */
const SNIPER_BULLET_RADIUS = 0.15;
/** スナイパー弾のトレイル線の長さ（m。速度の逆方向へ 2m。A-4）。 */
const SNIPER_TRAIL_LENGTH = 2;

/**
 * 階段（ウェッジ）の三角柱ジオメトリ（B-2）。
 * 幅 4m・奥行き 4m・高さ 4m。ローカル座標：x = 上り方向（-2..+2）、
 * y = 高さ（-2..+2、底面 -2）、z = 幅（-2..+2）。
 * 断面は (x=-2,y=-2)・(x=+2,y=-2)・(x=+2,y=+2) の直角三角形で、
 * x=+2 側（上り方向の先）が最も高い。
 * 配置時は mesh.rotation.y = facing + π/2 でローカル +x を上り方向
 * A=(-sin facing, -cos facing) に合わせる（Team C と共通の約束：
 * セル中心 C=(gx*4, gz*4)、上面の高さ topY=baseY+level*4+2+u、
 * u=(P-C)・A（-2..+2）、底面は baseY+level*4）。
 */
function createStairWedgeGeometry(THREE: ThreeModule): InstanceType<ThreeModule["ExtrudeGeometry"]> {
  const shape = new THREE.Shape();
  shape.moveTo(-2, -2);
  shape.lineTo(2, -2);
  shape.lineTo(2, 2);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, { depth: 4, bevelEnabled: false });
  geo.translate(0, 0, -2);
  return geo;
}

/**
 * 屋根（ピラミッド）のジオメトリ（B-3）。
 * ConeGeometry（半径 2.83＝2√2、高さ 1.5、4セグメント）。
 * 4セグメントの円錐は底面がダイヤ向きの正方形になるため、配置時に
 * rotation.y = π/4 でセルの辺に合わせる（角が (±2, ±2) に来る）。
 * 底面がローカル y=-2（＝baseY+level*4）に来るよう -1.25 だけ下げてある
 * （頂点はローカル -0.5＝baseY+level*4+1.5。Team C と共通の約束：
 * 底面 4×4m は baseY+level*4、頂点は中心で baseY+level*4+1.5）。
 */
function createRoofPyramidGeometry(THREE: ThreeModule): InstanceType<ThreeModule["ConeGeometry"]> {
  const geo = new THREE.ConeGeometry(2.83, 1.5, 4);
  geo.translate(0, -1.25, 0);
  return geo;
}

/**
 * マズルフラッシュ／スコープグリント用の放射状グラデーションの
 * テクスチャ（A-4・A-5。中心が白く、外へ行くほど透明になる）。
 */
/** 建築ピースの素材模様 (2026-12-18)。木＝板目、レンガ＝煉瓦、金属＝パネル。
 *  64x64 の白地に淡い濃淡だけを描き、ピースの色 (tintedColor) に掛け算で
 *  重ねる。1枚を素材ごとに共有し、メッシュごとには作らない (軽量)。 */
const piecePatternCache = new WeakMap<object, Record<string, InstanceType<ThreeModule["CanvasTexture"]>>>();
function piecePatternTexture(THREE: ThreeModule, material: string) {
  let cache = piecePatternCache.get(THREE);
  if (!cache) { cache = {}; piecePatternCache.set(THREE, cache); }
  const key = material === "wood" || material === "brick" || material === "metal" ? material : "wood";
  const hit = cache[key];
  if (hit) return hit;
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  const g = canvas.getContext("2d");
  if (!g) return null;
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, 64, 64);
  if (key === "wood") {
    // 横板4枚。板の境目を濃く、板ごとに明るさを少し変える。
    for (let row = 0; row < 4; row++) {
      g.fillStyle = row % 2 === 0 ? "#f0f0f0" : "#e6e6e6";
      g.fillRect(0, row * 16, 64, 16);
      g.fillStyle = "#c9c9c9";
      g.fillRect(0, row * 16 + 15, 64, 1);
      g.fillStyle = "#dcdcdc";
      g.fillRect((row * 23) % 64, row * 16 + 5, 20, 1);
    }
  } else if (key === "brick") {
    // レンガ: 16px段、奇数段は半分ずらす。目地は濃いグレー。
    for (let row = 0; row < 4; row++) {
      const y = row * 16;
      const offset = row % 2 === 0 ? 0 : 16;
      g.fillStyle = "#efefef";
      g.fillRect(0, y, 64, 16);
      g.fillStyle = "#c4c4c4";
      g.fillRect(0, y + 15, 64, 1);
      for (let x = -16; x < 64; x += 32) {
        g.fillRect(x + offset, y, 1, 16);
      }
      g.fillStyle = "#e2e2e2";
      g.fillRect(4 + offset, y + 6, 22, 1);
    }
  } else {
    // 金属: 縦のパネル継ぎ目 + リベット + 斜めのハイライト。
    g.fillStyle = "#f0f0f0";
    g.fillRect(0, 0, 64, 64);
    g.fillStyle = "#c6c6c6";
    g.fillRect(31, 0, 2, 64);
    g.fillRect(0, 31, 64, 1);
    g.fillStyle = "#b4b4b4";
    for (const [rx, ry] of [[6, 6], [26, 6], [38, 6], [58, 6], [6, 26], [58, 26], [6, 40], [26, 40], [38, 40], [58, 40], [6, 58], [58, 58]]) {
      g.beginPath();
      g.arc(rx, ry, 1.4, 0, Math.PI * 2);
      g.fill();
    }
    g.strokeStyle = "#fafafa";
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(4, 60);
    g.lineTo(60, 4);
    g.stroke();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  cache[key] = tex;
  return tex;
}

function createRadialGlowTexture(THREE: ThreeModule): InstanceType<ThreeModule["CanvasTexture"]> {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  const g = canvas.getContext("2d");
  if (g) {
    const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, "rgba(255,255,255,1)");
    grad.addColorStop(0.35, "rgba(255,255,255,0.85)");
    grad.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
  }
  return new THREE.CanvasTexture(canvas);
}
/** マウス感度の基準値は fortniteSettings.ts の BASE_SENS_RAD_PER_PX
 *（0.0025 rad/px。マウス Team A 2026-11-26 で移管）。 */

/**
 * ポインターロック取得（Team B 2026-11-26・マウス生入力）。
 * raw=true（設定「生入力」既定オン）のとき unadjustedMovement:true を要求し、
 * OS のポインター加速を切った生の movementX を受け取る（Chrome/Edge 対応。
 * 本家の「Raw Input」に相当）。未対応ブラウザ（Firefox 等）では Promise が
 * reject されるので通常のロックにフォールバックする。raw=false のときは
 * 従来通り OS 加速込みの movementX になる。
 * なお rejected Promise を放置するとコンソールに未処理エラーが出るため、
 * どちらの分岐でも catch して握り潰す（ロック失敗自体は次回クリックで
 * 取り直せるため、ここでは何もしない）。
 */
function requestGamePointerLock(el: HTMLElement | null | undefined, raw: boolean): void {
  if (!el) return;
  const plainLock = (): void => {
    try {
      const p = el.requestPointerLock?.();
      if (p && typeof p.catch === "function") p.catch(() => undefined);
    } catch {
      // requestPointerLock 自体が無い環境では何もしない
    }
  };
  if (!raw) {
    plainLock();
    return;
  }
  try {
    const p = el.requestPointerLock?.({ unadjustedMovement: true });
    if (p && typeof p.catch === "function") {
      p.catch(() => plainLock());
      return;
    }
  } catch {
    // 下で通常ロックにフォールバックする
  }
  // Promise を返さない古い実装では通常ロックに落とす。
  plainLock();
}

/**
 * エンジン班との契約で追加された入力フィールド（fortniteTypes.ts の Input に
 * 2026-11-25 エンジン班が aiming / crouchToggle を実装済み。キャストは互換のため残す）。
 * - aiming: 右クリック照準中か（エンジンが player.aiming へ反映し、
 *   移動減速・ダッシュ解除・拡散変化を行う）。
 * - crouchToggle: しゃがみトグルを押したフレームだけ true（トグルはエンジン側）。
 */
type InputWithEngineExtras = import("@/lib/fortniteTypes").Input & {
  aiming?: boolean;
  crouchToggle?: boolean;
};

function controlsText(s: FortniteSettings, mode?: GameMode): string {
  const k = s.keys;
  // クリエ：武器・宝箱なし。フライ（Space二回押し・Cで下降）と
  // 削除（Deleteキー）を出す。Xキーは建築：床のため削除には使えない。
  if (mode === "creative") {
    return (
      `${keyLabelForBinding(k.moveForward)}${keyLabelForBinding(k.moveBack)}${keyLabelForBinding(k.moveLeft)}${keyLabelForBinding(k.moveRight)} 移動 / マウス 視点 / ` +
      `${keyLabelForBinding(k.buildMode)} 建築モード / 建築中 ${keyLabelForBinding(k.buildWall)} 壁・${keyLabelForBinding(k.buildFloor)} 床・${keyLabelForBinding(k.buildStair)} 階段・${keyLabelForBinding(k.buildRoof)} 屋根 / ` +
      `${keyLabelForBinding(k.cycleMaterial)} 素材切替 / ${keyLabelForBinding(k.editBuild)} エディット / Delete 狙ったピースを削除 / ` +
      `Space二回押し 飛行（飛行中 Space 上昇・C 下降・${keyLabelForBinding(k.sprint)} 2倍速） / ` +
      `Space ジャンプ / ${keyLabelForBinding(k.mute)} ミュート / Esc ポーズ（島の設定・保存）`
    );
  }
  // ゼロビルドでは建築キー（Q・B・壁/床/階段/屋根）の説明を出さない。
  const buildPart =
    mode === "zeroBuild"
      ? `建築なし（ゼロビルド）/ Space 落下中にグライダー再展開 / `
      : `${keyLabelForBinding(k.buildMode)} 建築モード / 建築中 ${keyLabelForBinding(k.buildWall)} 壁・${keyLabelForBinding(k.buildFloor)} 床・${keyLabelForBinding(k.buildStair)} 階段・${keyLabelForBinding(k.buildRoof)} 屋根 / ` +
        `${keyLabelForBinding(k.cycleMaterial)} 素材切替 / `;
  return (
    `${keyLabelForBinding(k.moveForward)}${keyLabelForBinding(k.moveBack)}${keyLabelForBinding(k.moveLeft)}${keyLabelForBinding(k.moveRight)} 移動 / マウス 視点 / ` +
    `クリック 発射 / 右クリック 照準 / 中クリック マーカー / ホイール 武器切替 / 1〜6 武器切替（6＝つるはし） / ` +
    buildPart +
    `${keyLabelForBinding(k.reload)} リロード / ${keyLabelForBinding(k.sprint)} ダッシュ / ${keyLabelForBinding(k.autoRun)} オートラン / ` +
    `${keyLabelForBinding(k.crouch)} しゃがみ / Space ジャンプ・降下 / ${keyLabelForBinding(k.heal)} 回復 / ${keyLabelForBinding(k.harvest)} つるはし / ` +
    `${keyLabelForBinding(k.interact)} 宝箱を開ける（長押し）・武器を拾う（タップ） / ${keyLabelForBinding(k.dropWeapon)} 今の武器を落とす / Tab・I インベントリ / ジャンプパッドに乗ると高く跳ぶ / ` +
    `${keyLabelForBinding(k.cursorMode)} カーソルモード / ${keyLabelForBinding(k.mute)} ミュート / Esc ポーズ / 設定はロビー・ポーズ画面から`
  );
}

/** 操作方法ヒントの短縮版（E-04：試合中の常駐ヒント用。全文は約250字で
 * 画面を覆うため、試合中は最低限のキーだけにする。全文はロビーの
 * ヒントとポーズ／設定画面で見られる）。 */
function controlsTextShort(s: FortniteSettings, mode?: GameMode): string {
  const k = s.keys;
  const buildPart =
    mode === "zeroBuild"
      ? ""
      : `${keyLabelForBinding(k.buildMode)} 建築 / `;
  return (
    `${keyLabelForBinding(k.moveForward)}${keyLabelForBinding(k.moveBack)}${keyLabelForBinding(k.moveLeft)}${keyLabelForBinding(k.moveRight)} 移動 / マウス 視点 / ` +
    `クリック 発射 / 右クリック 照準 / ホイール 武器切替 / ` +
    buildPart +
    `${keyLabelForBinding(k.reload)} リロード / Space ジャンプ / ${keyLabelForBinding(k.heal)} 回復 / ` +
    `${keyLabelForBinding(k.interact)} 使う / ${keyLabelForBinding(k.cursorMode)} カーソル / Esc ポーズ`
  );
}

export default function FortniteGame() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const stateRef = useRef<GameState | null>(null);
  const threeRef = useRef<ThreeCtx | null>(null);
  /** 空（雲）の更新関数。シーン生成時に差し替える。 */
  const skyUpdateRef = useRef<((dt: number) => void) | null>(null);
  const threeLoadingRef = useRef<Promise<ThreeModule> | null>(null);
  const keysRef = useRef<Set<string>>(new Set());
  const yawRef = useRef(0);
  const pitchRef = useRef(-0.15);
  /** 右クリック照準（ADS）中か（見回り項目 (1)）。 */
  const aimingRef = useRef(false);
  const firingRef = useRef(false);
  /** オートラン中か（1102 #12。=キーでトグル。Shiftを押さずに走り続ける）。 */
  const autoRunRef = useRef(false);
  /** ゲームパッドの発射（RT。1102 #2。マウスの firingRef とは別系統）。 */
  const padFiringRef = useRef(false);
  /** ゲームパッドの照準（LT。1102 #2）。 */
  const padAimingRef = useRef(false);
  /** ゲームパッドの照準トグル状態（2102 #2。Toggle Targeting オン時に LT の立上りで反転）。 */
  const padAimToggleRef = useRef(false);
  /** ダッシュトグルの状態（0702 #3。Toggle Sprint オン時に Shift の押下で反転）。 */
  const sprintToggleRef = useRef(false);
  /** ゲームパッドのしゃがみホールド状態（2102 #2。Bボタン押下中。ホールド方式用）。 */
  const padCrouchHeldRef = useRef(false);
  /** 建築モードで左クリックを押し続けているか（2102 #1。ターボ建築用）。 */
  const buildHeldRef = useRef(false);
  /** エディット中に左クリックを押し続けているか（0702 #4b。Confirm Edit on Release 用）。 */
  const editMouseHeldRef = useRef(false);
  /** タッチのしゃがみボタン押下中か（2102 #2。ホールド方式用）。 */
  const touchCrouchHeldRef = useRef(false);
  /** ゲームパッドの前フレームのボタン状態（エッジ検出用。1102 #2）。 */
  const gamepadPrevRef = useRef<boolean[]>([]);
  /** K-77：D-pad 下の長押し開始時刻（performance.now()。0＝押されていない。
   * 300ms 保持でエモートホイールを開く）。 */
  const dpadDownHoldStartRef = useRef(0);
  /** K-77：D-pad 下の長押しでホイールを開いた後、離すまで再発火しないための旗。 */
  const dpadDownWheelOpenedRef = useRef(false);
  /** K-77：ホイール内のパッド選択で使う前フレームのボタン状態（エッジ検出用。
   * メインの gamepadPrevRef とは別（勝利画面でも使うため）。 */
  const padWheelPrevRef = useRef<boolean[]>([]);
  /** K-77：ホイール内のパッド選択位置（-1＝未選択。D-pad 左右で移動し、A で決定）。 */
  const emoteWheelPadIndexRef = useRef(-1);
  /** ピン／マーカー（1102 #8。中クリックで置く。60秒で消える。danger = 危険マーカー（2102 #4））。 */
  const markerRef = useRef<{ x: number; y: number; z: number; at: number; danger: boolean; landing?: boolean } | null>(null);
  /** 観戦する味方の選択ID（null=生存中の先頭。脱落したら次の生存者へ）。 */
  const spectateIdRef = useRef<string | null>(null);
  /** オンライン1v1の相手表示補間（判定はサーバー最新値のまま）。 */
  const peerInterpRef = useRef(new FortnitePeerInterpolator());
  /** タッチの仮想ジョイスティック（1102 #1）。 */
  const touchMoveRef = useRef({ active: false, x: 0, z: 0, sprint: false });
  /** タッチのジャンプボタン押下中か（1102 #1）。 */
  const touchJumpRef = useRef(false);
  /** タッチのダッシュボタン押下中か（M-40。方式が replace のときは出さない）。 */
  const touchSprintButtonRef = useRef(false);
  /** タッチの発射・照準ボタン押下中か（M-41。マウスと区別して
   *  エイムアシストの対象にするため firingRef/aimingRef と別に持つ）。 */
  const touchFireRef = useRef(false);
  const touchAimRef = useRef(false);
  /** タッチの「使う」ボタン押下中か（E-06：Eキー長押し＝インタラクト相当）。 */
  const touchInteractHeldRef = useRef(false);
  /** タッチのジョイスティックを掴んでいる指の id（1102 #1）。 */
  const joyIdRef = useRef<number | null>(null);
  /** ジョイスティックの起点（タッチ開始位置。1102 #1）。 */
  const joyOriginRef = useRef({ x: 0, y: 0 });
  /** 視点スワイプ中の指の id（1102 #1）。 */
  const lookIdRef = useRef<number | null>(null);
  /** 視点スワイプの前回位置（1102 #1）。 */
  const lookLastRef = useRef({ x: 0, y: 0 });
  // ---- K-13 プリエディット（置く前のブループリント編集。2026-12-08 D班） ----
  // 建築モードで G（設置済みピースが目の前に無いとき）を押すとゴースト用の
  // 3x3 グリッドが開き、選んだタイルを preEditTiles としてエンジンへ送る。
  // エンジン側の受け口（fortniteTypes.ts:699・fortniteEngine.ts:5197-5198・
  // :11815）と Disable Pre-Edit 設定は既存のため、ここは入力パスだけを付ける。
  // G2回目・確定ボタン・左クリックで確定（1ティックだけ送る。エンジンが
  // 次の設置まで pendingPreEdit に保持する）。取消ボタン・右クリック・
  // ピース変更・建築モード終了では送らずに捨てる。
  const [preEditOpen, setPreEditOpen] = useState(false);
  const [preEditTiles, setPreEditTiles] = useState<number[]>([]);
  const preEditOpenRef = useRef(false);
  const preEditTilesRef = useRef<Set<number>>(new Set());
  const preEditPieceRef = useRef<BuildPieceType | null>(null);
  const preEditCursorRef = useRef(4);
  const preEditConfirmRef = useRef(false);
  const syncPreEditState = () => {
    setPreEditOpen(preEditOpenRef.current);
    setPreEditTiles([...preEditTilesRef.current].sort((a, b) => a - b));
  };
  const closePreEdit = () => {
    preEditOpenRef.current = false;
    preEditTilesRef.current.clear();
    preEditPieceRef.current = null;
    syncPreEditState();
  };
  const openPreEdit = (): boolean => {
    const st = stateRef.current;
    const pl = st?.player;
    if (!st || !pl || !pl.buildMode || pl.editing || st.mode === "zeroBuild") return false;
    // Disable Pre-Edit オン時は入口を出さない（エンジン側でも弾くが UI 側でも）。
    if (settingsRef.current.disablePreEdit) return false;
    // 目の前に設置済みピースがあるときは従来の設置済み編集（G＝toggleEdit）を優先する。
    if (findEditTargetAny(st, pl) || findStairFlipTarget(st, pl)) return false;
    preEditOpenRef.current = true;
    preEditPieceRef.current = pl.selectedPiece;
    preEditCursorRef.current = 4;
    syncPreEditState();
    return true;
  };
  const togglePreEditTile = (tile: number) => {
    if (!preEditOpenRef.current) return;
    const tiles = preEditTilesRef.current;
    if (tiles.has(tile)) tiles.delete(tile);
    else tiles.add(tile);
    preEditCursorRef.current = tile;
    syncPreEditState();
  };
  const confirmPreEdit = (): boolean => {
    if (!preEditOpenRef.current) return false;
    // 送るのは次の入力組立の1ティックだけ。tiles は組立で消費してから消す。
    if (preEditTilesRef.current.size > 0) preEditConfirmRef.current = true;
    preEditOpenRef.current = false;
    preEditPieceRef.current = null;
    setPreEditOpen(false);
    setPreEditTiles([]);
    return true;
  };
  const pulsesRef = useRef({
    reload: false,
    toggleBuild: false,
    buildPiece: null as BuildPieceType | null,
    buildMaterial: null as BuildMaterial | null,
    placeBuild: false,
    harvest: false,
    useHeal: false,
    /** 車のホーンパルス（B-2・2026-11-27 Team B。Kキー。押したフレームだけ true）。 */
    horn: false,
    crouchToggle: false,
    toggleEdit: false,
    /** 左クリックのエディット確定パルス（0702 #4a）。 */
    confirmEdit: false,
    /** クリエ：Space二回押しのフライ切替パルス。 */
    flyToggle: false,
    /** クリエ：Deleteキーのピース削除パルス。 */
    deletePiece: false,
    /** Eキータップの武器拾得パルス（1502項目7）。 */
    pickupWeapon: false,
    /** 武器ドロップパルス（1502項目8）。 */
    dropWeapon: false,
    slot: 0,
    /** 建築ピースの回転パルス（A-13・Rキー。建築モード中のみ）。 */
    rotateBuild: false,
  });
  /** 直前に持っていた武器スロット（A-11・2026-11-26 Team A。
   * 武器切替パルスが出たティックに、切替前の currentSlot を入れる。
   * prevWeapon アクションがこれを読んで戻る。null = まだ切替なし）。 */
  const prevWeaponSlotRef = useRef<number | null>(null);
  const screenRef = useRef<Screen>("lobby");
  /** 現在の試合のモード（「もう一度プレイ」で同じモードを再開するため）。 */
  const modeRef = useRef<GameMode>("br");
  /** 1v1 の設定（ロビーで選んだ先取・ライバルLv・サイフォン。「もう一度プレイ」でも同じ設定で再開する）。 */
  const duelOptsRef = useRef<DuelOptions>({});
  /** チーム人数（Plan A。ロビーで選んだソロ／デュオ／スクワッド。「もう一度プレイ」でも同じ人数で再開する）。 */
  const teamSizeRef = useRef<TeamSize>(1);
  // ---- フォートナイト Plan B：オンライン 1v1（2026-11-25・C班） ----
  // ロビーで作った／入った部屋のセッション。null = オフライン（ボット戦）。
  // オンライン中はループで updateGame を回さず、入力 20Hz 送信＋
  // スナップショット適用だけを行う（サーバー権威）。
  const onlineSessionRef = useRef<FortniteOnlineSession | null>(null);
  /** サーバーから届いた最新のスナップショット（未適用分。seq で新旧判定）。 */
  const onlineSnapRef = useRef<FortniteOnlineSnapshot | null>(null);
  /** 適用済みの最新スナップショット seq（古いスナップショットの再適用防止）。 */
  const onlineLastSeqRef = useRef(-1);
  /** 入力を最後に送った時刻（performance.now・ms。20Hz スロットル用）。 */
  const onlineLastInputAtRef = useRef(-Infinity);
  const onlineInputBufferRef = useRef(new FortniteOnlineInputBuffer());
  /** Spaceキーの前回押下時刻（ms。クリエのフライ二回押し判定用）。 */
  const lastJumpPressAtRef = useRef(0);
  /** クリエ：島設定（My Island・簡易版。ポーズ画面のパネルで変える）。 */
  const [creativeSettings, setCreativeSettingsState] = useState<CreativeSettings>(() => loadCreativeSettings());
  const creativeSettingsRef = useRef<CreativeSettings>(creativeSettings);
  /** クリエ：島の設定・保存パネルを開いているか（ポーズ画面から開く）。 */
  const [creativePanelOpen, setCreativePanelOpen] = useState(false);
  /** クリエ：保存スロット一覧（パネル表示用。保存・読込・削除で更新する）。 */
  const [creativeSlots, setCreativeSlots] = useState<(CreativeSlot | null)[]>(() => listCreativeSlots());
  /** クリエ：保存時の島の名前（入力欄。空なら「島1」等の既定名になる）。 */
  const [creativeSlotName, setCreativeSlotName] = useState("");
  /** クリエ：インポート用の貼り付け欄と貼り付け先スロット。 */
  const [creativeImportText, setCreativeImportText] = useState("");
  const [creativeImportSlot, setCreativeImportSlot] = useState(0);
  /** クリエ：画面下に出す一時メッセージ（上限到達・読込失敗等）。 */
  const [creativeToast, setCreativeToast] = useState<string | null>(null);
  const creativeToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** バスドライバーへの感謝（A-11・2026-11-27 Team A）：Bキーで1試合1回だけ。
   * 感謝したときの HUD 表示（3秒で消える）と、1回きりのためのフラグ。 */
  const [busThanks, setBusThanks] = useState<string | null>(null);
  const busThanksTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const thankedBusDriverRef = useRef(false);
  /** クリエ：未保存の変更があるまま出ようとしたときの確認ダイアログ。 */
  const [creativeExitConfirm, setCreativeExitConfirm] = useState(false);
  /** クリエ：未保存の変更があるか（HUD の 10Hz スナップショットで更新）。 */
  const [creativeDirty, setCreativeDirty] = useState(false);
  /** クリエ：時間制限で自動終了したときのロビーへのお知らせ。 */
  const [creativeExitNotice, setCreativeExitNotice] = useState<string | null>(null);
  /** クリエ：最後に保存・読込したときのピース署名（未保存の検出用）。 */
  const creativeSavedSigRef = useRef<string | null>(null);
  /** ポーズに入る直前の画面（playing / bus）。再開時にここへ戻る。 */
  const pausedFromRef = useRef<"playing" | "bus">("playing");
  const qualityRef = useRef<Quality>("medium");
  const resultSavedRef = useRef(false);
  /** 試合中のクエスト達成を通知済みのクエスト id（1502 #7・方式(a)：新しい試合でリセットする）。 */
  const notifiedQuestIdsRef = useRef<Set<string>>(new Set());
  /** 試合中のクエストプレビューを最後に計算したときの戦績の署名（変わったときだけ再計算する）。 */
  const questPreviewSigRef = useRef("");
  const lastHudAtRef = useRef(0);
  /** コントレイル装備を最後に読み直した時刻（チケット2・軽量化：毎フレームの
      localStorage 読み＋JSON.parse を 500ms 間引きにする）。 */
  const lastContrailCheckAtRef = useRef(0);
  // L-35 サイドキック（自分の分だけ。装備はマッチ開始時に1回だけ読む。
  // フレーム毎の localStorage 読みはしない）。
  const sidekickRef = useRef<SidekickRuntime>({
    def: null,
    group: null,
    armL: null,
    armR: null,
    legL: null,
    legR: null,
    pos: { x: 0, y: 0, z: 0 },
    placed: false,
  });
  /** FPS表示（B-B2）。メインループで測った FPS を約500ms ごとに state へ出す。 */
  const [fps, setFps] = useState(0);
  const fpsFramesRef = useRef(0);
  const fpsWindowStartRef = useRef(0);
  /** 開封音を鳴らし済みの宝箱 id（新しい試合でリセットする）。 */
  const openedChestIdsRef = useRef<Set<number>>(new Set());
  /** 前フレームのフェーズ（Moments イントロ用。bus→playing の遷移で検出する）。 */
  const prevPhaseRef = useRef<GamePhase | null>(null);
  /** タブ非表示で音楽を止めたか（2330 #13・backgroundAudio。表示復帰時の再開用）。 */
  const musicPausedByHiddenRef = useRef(false);
  /** エモートホイールを開いているか（state と同期する ref。キーハンドラ・ループから読む）。 */
  const [emoteWheelOpen, setEmoteWheelOpenState] = useState(false);
  /** K-77：ホイール内のパッド選択位置の表示用 state（-1＝未選択。
   * emoteWheelPadIndexRef と対で持つ。既存のホイール開閉と同じ型）。 */
  const [emoteWheelPadIndex, setEmoteWheelPadIndexState] = useState(-1);
  const emoteWheelOpenRef = useRef(false);
  /** 再生中のエモート（プレイヤーのみ。{ id, startedAt }）。null = 再生していない。 */
  const activeEmoteRef = useRef<{ id: string; startedAt: number } | null>(null);
  /** ボットのワンショットエモートの音楽を鳴らし済みの記録（0502 #1）。
      botId -> 鳴らした emote.startedAt。同じダンスで2回鳴らさないためのもの。 */
  const botEmoteOneShotPlayedRef = useRef<Map<string, number>>(new Map());
  /** ループするダンスの音楽を再生中のボット id 集合（0502 #1。踊り止め検出用）。 */
  const botEmoteMusicPlayingRef = useRef<Set<string>>(new Set());
  /** 試合中に貼ったスプレー（0502 #3。{ mesh, texture, placedAt }）。 */
  const spraysRef = useRef<
    {
      mesh: InstanceType<ThreeModule["Mesh"]>;
      texture: InstanceType<ThreeModule["CanvasTexture"]>;
      placedAt: number;
    }[]
  >([]);
  /** スプレーのクールダウンが明ける時刻（performance.now・ms）。 */
  const sprayCooldownUntilRef = useRef(0);
  /** スプレーの期限切れ掃除を最後にした時刻（ms。1秒に1回）。 */
  const lastSprayPruneAtRef = useRef(0);
  /** 投げたトイ（2330 #6・0502 A-4。重力・バウンド・転がりの物理に加え、
   * ボールとファイターの接触で弾く・ツルハシで弾き返す・拾い直す相互作用
   * がある。判定は fortniteToyInteract.ts の純粋ヘルパーに委譲する）。 */
  const toysRef = useRef<
    {
      mesh: InstanceType<ThreeModule["Mesh"]>;
      /** 中心の半径（m。地面判定・転がりの見た目用）。 */
      radius: number;
      /** 速度（m/s）。 */
      vx: number;
      vy: number;
      vz: number;
      /** 投げた時刻（performance.now・ms）。 */
      thrownAt: number;
      /** 地面で止まったか（転がり中は true のまま横滑りする）。 */
      resting: boolean;
      /** 体当たりで弾いた最後の時刻（ms。連打防止用）。 */
      lastBodyBounceAt?: number;
      /** ツルハシで弾き返した最後の時刻（ms。連打防止用）。 */
      lastPickaxeHitAt?: number;
    }[]
  >([]);
  /** 回復投擲アークの線（1102 #6。回復チャンネル中に Aim を押している間だけ表示）。 */
  const healArcLineRef = useRef<InstanceType<ThreeModule["Line"]> | null>(null);
  /** 回復投擲アークの着地点マーカー（1102 #6。小さな球）。 */
  const healArcMarkerRef = useRef<InstanceType<ThreeModule["Mesh"]> | null>(null);
  /** 飛翔中の投げた回復アイテムのメッシュ（1102 #6。id → メッシュ）。 */
  const thrownHealMeshesRef = useRef<
    Map<number, InstanceType<ThreeModule["Mesh"]>>
  >(new Map());
  /** 設置中のシールドケグのメッシュ（D-64。id → メッシュ）。以前は描画されず
   * 見えなかった。 */
  const shieldKegMeshesRef = useRef<
    Map<number, InstanceType<ThreeModule["Mesh"]>>
  >(new Map());
  /** ダメージ数字の表示キュー (2026-12-18)。エンジンの HitEvent から積む。 */
  const hitMarksRef = useRef<
    { id: number; text: string; crit: boolean; taken: boolean; shield: boolean; x: number; y: number; until: number }[]
  >([]);
  const hitMarkSeqRef = useRef(0);
  const hitFlashSeqRef = useRef(0);
  const hitFlashAtRef = useRef(0);
  /** エモートホイールのページ（1902 #3。0 = 第1ホイール、1 = 第2ホイール（お気に入り））。 */
  const [emoteWheelPage, setEmoteWheelPageState] = useState<0 | 1>(0);
  const emoteWheelPageRef = useRef<0 | 1>(0);
  /** シンクロ参加プロンプト（1902 #2。近くで踊る味方ボット。null = なし）。 */
  const [joinPrompt, setJoinPrompt] = useState<{
    botId: string;
    botName: string;
    emoteId: string;
    startedAt: number;
    dist: number;
  } | null>(null);
  const joinPromptRef = useRef<{
    botId: string;
    botName: string;
    emoteId: string;
    startedAt: number;
    dist: number;
  } | null>(null);
  /** 音の可視化アイコン（1902 #9。HUD表示用。2.5秒で消える）。 */
  const [visualSounds, setVisualSounds] = useState<
    { id: number; kind: VisualSoundKind; bearing: number; at: number; vertical: "up" | "down" | "level" }[]
  >([]);
  const visualSoundIdRef = useRef(0);
  /** 音の可視化の間引き（B-2）：kind → 最終表示時刻（ms）。同一 kind は 1.5 秒に 1 回まで。 */
  const visualSoundLastAtRef = useRef<Map<VisualSoundKind, number>>(new Map());
  /** コンパスの銃声ブリップ（2026-11-26 C班 #7。2秒で消える。音の可視化設定にはゲートしない）。 */
  const [shotBlips, setShotBlips] = useState<
    { id: number; bearing: number; dist: number; at: number }[]
  >([]);
  const shotBlipIdRef = useRef(0);
  /** 可視化アイコンの最終整理時刻（ms。期限切れアイコンの掃除用）。 */
  const lastVisualPruneAtRef = useRef(0);
  /** ボットのグライダー風音を最後に鳴らした時刻（ms。1902 #6）。 */
  const lastBotGliderWindAtRef = useRef(0);
  /** バイオームアンビエントを最後に駆動した時刻（ms。B-11：1 秒に 1 回程度）。 */
  const lastBiomeAmbientAtRef = useRef(0);
  /** 敵グライダーの前ティックのプレイヤーへの距離（B-13：接近速度の計算用。botId → { 距離, 時刻 }）。 */
  const gliderApproachRef = useRef<Map<string, { dist: number; at: number }>>(new Map());
  /** 足音の歩行距離の蓄積（ファイター id → m。2.2m ごとに1歩鳴らす）。 */
  const footstepAccRef = useRef<Map<string, number>>(new Map());

  const [screen, setScreenState] = useState<Screen>("lobby");
  const [quality, setQualityState] = useState<Quality>("medium");
  // 全体マップの開閉（2026-11-26 Team C）。ref は onKeyDown が一度だけ
  // 登録されるため最新の開閉状態を読むのに使う。
  const [fullMapOpen, setFullMapOpen] = useState(false);
  const fullMapOpenRef = useRef(false);
  const setFullMapOpenBoth = useCallback((open: boolean) => {
    fullMapOpenRef.current = open;
    setFullMapOpen(open);
  }, []);
  // 操作方法ヒントの表示（2026-11-26 Team A）。試合開始から約6秒で自動で消える。
  const [hintVisible, setHintVisible] = useState(false);
  const hintTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** その試合でヒントを自動表示したか（A-17 (2)。バス→プレイ遷移で
   * リセットしないためのフラグ。ロビーに戻ったら false に戻す）。 */
  const hintShownThisMatchRef = useRef(false);
  const showHint = useCallback(() => {
    setHintVisible(true);
    if (hintTimerRef.current) clearTimeout(hintTimerRef.current);
    hintTimerRef.current = setTimeout(() => setHintVisible(false), 6000);
  }, []);
  /** ロビーの操作方法ヒントの表示（E-04：ロビーでは常時表示だった全文ヒントを
   * 閉じられるようにした。✕で閉じ、「？」ボタンで再表示。自動では消えない）。 */
  const [lobbyHintVisible, setLobbyHintVisible] = useState(true);
  const [muted, setMutedState] = useState(false);
  const [savedStats, setSavedStats] = useState<SavedStats>({ wins: 0, matches: 0, kills: 0, bestPlacement: 0 });
  const [hud, setHud] = useState<HudSnap>(emptySnap);
  // ---- フォートナイト Plan B：オンライン 1v1 の画面表示用ミラー ----
  // active = オンライン試合中。waiting = 相手待ち（サーバー phase "waiting"）。
  // notice = 切断・不戦勝・通信エラーのお知らせ（HUD バナーで出す）。
  const [onlineHud, setOnlineHud] = useState<{
    active: boolean;
    peerName: string | null;
    code: string | null;
    waiting: boolean;
    notice: string | null;
  }>({ active: false, peerName: null, code: null, waiting: false, notice: null });
  const [pointerLocked, setPointerLocked] = useState(false);
  /**
   * カーソルモード（M-39・2026-12-08 Team B。本家の「Cursor Mode」。
   * 既定キー Left Alt）。ポインターロックを一時的に解き、マウスカーソルを
   * 出して HUD 等をクリックできる状態。ポーズ（Esc）とは別系統で、ポーズに
   * は入らない。ref が真実の値（onKeyDown／onLockChange は [] 依存のため
   * ref 経由で読む）、state は HUD チップ表示用。モバイル・パッド操作には
   * 影響しない（キーボード経路だけで切り替わる）。
   */
  const [cursorModeOpen, setCursorModeOpen] = useState(false);
  const cursorModeRef = useRef(false);
  /** ポインターロックが外れた時刻（performance.now()。A-17 (3)用）。 */
  const pointerUnlockedAtRef = useRef(0);
  /** フルスクリーン（Fキーはつるはし KeyF と衝突するため無効・ボタンだけ）。 */
  const { isFullscreen, isSupported, toggle } = useFullscreen(mountRef, { enableFKey: false });
  /**
   * ポインターロック取得時刻（performance.now()。2026-11-26 マウスC）。
   * onLockChange がロック取得時に記録し、onMouseMove が取得直後の
   * イベント（ロック外れ中の蓄積分が載ることがある）を捨てるのに使う。
   */
  const lockAcquiredAtRef = useRef(0);
  /**
   * ポインターロック取得時のマウス基準リセット（A-6・2026-11-26 Team A）。
   * onLockChange がロック取得時に立て、onMouseMove が次の1イベントを
   * 捨ててから倒す。ロック外れ中に動かしたマウス分が取得直後の最初の
   * イベントに載って視点が跳ぶのを防ぐ（POINTER_LOCK_SETTLE_MS 50ms
   * の捨てと併用する二重の対策）。
   */
  const mouseBaselineResetRef = useRef(false);
  /**
   * ポインターロック取得の失敗（2026-11-26 マウスC）。
   * Esc 直後の再取得はブラウザのクールダウン（Chrome は約1.25秒）で
   * pointerlockerror になり、requestGamePointerLock は失敗を握り潰すため
   * ここで拾ってヒント表示に使う。成功（pointerlockchange）で解除される。
   */
  const [lockFailed, setLockFailed] = useState(false);
  const [endStats, setEndStats] = useState({ kills: 0, placement: 0, survivalTime: 0, chestsOpened: 0, teamKills: 0, teamSize: 1 as TeamSize, duelScore: null as { player: number; rival: number } | null });
  const [matchRewards, setMatchRewards] = useState<MatchRewards | null>(null);
  // 0902 #11：この試合で大会に記録されたスコア（結果画面に表示する）。
  const [competeScores, setCompeteScores] = useState<{ eventId: string; score: number }[]>([]);
  /** フォートナイト設定（感度・反転・キー）。イベントハンドラは settingsRef 経由で読む。 */
  const [settings, setSettingsState] = useState<FortniteSettings>(() => loadFortniteSettings());
  const settingsRef = useRef<FortniteSettings>(settings);
  const [settingsOpen, setSettingsOpen] = useState(false);
  /** タッチデバイスで遊んでいるか（1102 #1。初回タッチで true になり仮想ボタン等を出す）。 */
  const [touchMode, setTouchMode] = useState(false);
  /** M-39：touchMode の ref 版（onKeyDown は [] 依存のため ref 経由で読む）。 */
  const touchModeRef = useRef(false);
  /**
   * 最後に使った入力デバイス（A-24。エンジンの Automatic Actions のモバイル判定用）。
   * ゲームループは useEffect(..., []) のため state ではなく ref で持つ。
   * 初期値は "keyboard"（自動実行しない安全側）。
   */
  const lastInputDeviceRef = useRef<"touch" | "pad" | "keyboard">("keyboard");
  /** 仮想ジョイスティックのノブの表示位置（px。中心からのオフセット。1102 #1）。 */
  const [stickKnob, setStickKnob] = useState({ x: 0, y: 0 });
  /** コントローラー接続中か（1102 #2。HUD の表示用）。 */
  const [padConnected, setPadConnected] = useState(false);
  /** インベントリ画面を開いているか（1502項目8。Tab／Iで開く簡易版）。 */
  const [inventoryOpen, setInventoryOpen] = useState(false);
  const inventoryOpenRef = useRef(false);
  /** インベントリで選択中のスロット（並べ替え用。null = 未選択）。 */
  const [inventorySelected, setInventorySelected] = useState<number | null>(null);
  /** インベントリのドラッグ＆ドロップで掴んでいるスロット（C-8。null = 掴んでいない）。 */
  const dragSlotRef = useRef<number | null>(null);
  /** インベントリの開閉（キーハンドラは [] 依存のため ref 経由でトグルする）。
   * エモートホイールと同じく、開くときはポインターロックを外し（ポーズにはしない。
   * pointerlockchange 側でも inventoryOpenRef を見てポーズを抑止する）、
   * 閉じるときはロックを取り直す。 */
  const toggleInventory = useCallback(() => {
    const next = !inventoryOpenRef.current;
    inventoryOpenRef.current = next;
    setInventoryOpen(next);
    setInventorySelected(null);
    if (next) {
      // M-39：インベントリを開くときはカーソルモードを抜ける
      // （インベントリ側がロック解除を自分のために使うため）。
      cursorModeRef.current = false;
      setCursorModeOpen(false);
      if (document.pointerLockElement) document.exitPointerLock();
    } else {
      const el = mountRef.current;
      if (el && document.pointerLockElement !== el) {
        requestGamePointerLock(el, settingsRef.current.rawInput);
      }
    }
  }, []);
  /** インベントリ：スロットをクリックして並べ替える（1502項目8）。
   * 1回目で選択、2回目で選択元と交換する（moveWeaponSlot）。 */
  const handleInventorySlotClick = useCallback((i: number) => {
    if (inventorySelected === null) {
      setInventorySelected(i);
      return;
    }
    if (inventorySelected === i) {
      setInventorySelected(null);
      return;
    }
    const st = stateRef.current;
    if (st) moveWeaponSlot(st.player, inventorySelected, i);
    setInventorySelected(null);
  }, [inventorySelected]);
  /** インベントリ：指定スロットの武器を地面に落とす（1502項目8）。
   * dropCurrentWeapon は現在スロットを落とすため、一旦 currentSlot を移してから落とす。 */
  const handleInventoryDrop = useCallback((i: number) => {
    const st = stateRef.current;
    if (!st || !st.player.slots[i]) return;
    st.player.currentSlot = i;
    dropCurrentWeapon(st, st.player);
    setInventorySelected(null);
  }, []);
  /** インベントリ：弾薬を地面に落とす（2026-11-26 C班 #5）。1回で30個ずつ、全量なら残り全部。 */
  const handleInventoryDropAmmo = useCallback((type: AmmoType, all: boolean) => {
    const st = stateRef.current;
    if (!st) return;
    const have = st.player.ammo[type] ?? 0;
    if (have <= 0) return;
    dropAmmo(st, st.player, type, all ? have : 30);
  }, []);
  /** インベントリ：素材を地面に落とす（2026-11-26 C班 #5）。1回で30個ずつ、全量なら残り全部。 */
  const handleInventoryDropMaterial = useCallback((mat: BuildMaterial, all: boolean) => {
    const st = stateRef.current;
    if (!st) return;
    const have = st.player.materials[mat] ?? 0;
    if (have <= 0) return;
    dropMaterial(st, st.player, mat, all ? have : 30);
  }, []);
  /** インベントリ：回復アイテムを地面に落とす（C-7）。1回で1個ずつ、全量なら残り全部。
   * dropHeal は Team C がエンジンに実装中（想定シグネチャはファイル冒頭の
   * dropHealFn を参照）。実装がまだ無いビルドではボタンが disabled になる。 */
  const handleInventoryDropHeal = useCallback((kind: HealKind, all: boolean) => {
    const st = stateRef.current;
    if (!st) return;
    if (typeof dropHealFn !== "function") return;
    const have = st.player.heals[kind] ?? 0;
    if (have <= 0) return;
    dropHealFn(st, st.player, kind, all ? have : 1);
  }, []);
  /** インベントリ表示用の武器名・レア度（不明な defId はそのまま表示）。 */
  const slotDisplay = useCallback((defId: string): { name: string; rarity: string } => {
    try {
      const def = getWeapon(defId);
      return { name: def.name, rarity: def.rarity };
    } catch {
      return { name: defId, rarity: "common" };
    }
  }, []);
  /** ピン／マーカーの HUD 表示用ミラー（1102 #8。実体は markerRef）。 */
  const [marker, setMarker] = useState<{ x: number; y: number; z: number; at: number; danger: boolean; landing?: boolean } | null>(null);

  const updateSettings = useCallback((next: FortniteSettings) => {
    settingsRef.current = next;
    setSettingsState(next);
    saveFortniteSettings(next);
    // 武器の自動拾得の設定をエンジンへ反映する（1502項目7）。
    setAutoPickupWeapons(next.autoPickupWeapons);
    // 素材切れの自動切替の設定をエンジンへ反映する（0702 #7）。
    setAutoMaterialChange(next.autoMaterialChange);
    // エディット確定・ドア自動開放の設定をエンジンへ反映する（0702 #4b/#8）。
    setAutoConfirmEdits(next.autoConfirmEdits);
    setConfirmEditOnRelease(next.confirmEditOnRelease);
    setOpenDoorsAutomatically(next.openDoorsAutomatically);
    // 移動系の設定（Force Jog・斜め移動・ダッシュでリロードキャンセル）を
    // エンジンへ即反映する（A-12。設定画面の setMovement と同じ送り先）。
    setFortniteMovementSettings(
      next.forceJog,
      next.diagonalAngleDeg,
      next.sprintCancelsReloading,
    );
    // 音量スライダーの変更をオーディオへ即反映する（#18）。
    try {
      setVolumes(next.volume);
    } catch {
      // 音班の実装待ちでも続行
    }
    // 音質の変更をオーディオへ即反映する（2330 #13・Low は4声・残響なし）。
    try {
      setSoundQuality(next.soundQuality);
    } catch {
      // 音班の実装待ちでも続行
    }
  }, []);

  // 保存済みの自動拾得設定を起動時にエンジンへ反映する（1502項目7）。
  // updateSettings は変更時しか呼ばれないため、localStorage に true が
  // 残っていてもエンジン既定 false のままになる問題をここで防ぐ。
  useEffect(() => {
    setAutoPickupWeapons(settingsRef.current.autoPickupWeapons);
    // 素材切れの自動切替も同じ理由で起動時に反映する（0702 #7。既定オン）。
    setAutoMaterialChange(settingsRef.current.autoMaterialChange);
    // エディット確定・ドア自動開放も同じ理由で起動時に反映する（0702 #4b/#8）。
    setAutoConfirmEdits(settingsRef.current.autoConfirmEdits);
    setConfirmEditOnRelease(settingsRef.current.confirmEditOnRelease);
    setOpenDoorsAutomatically(settingsRef.current.openDoorsAutomatically);
    // 音質設定も起動時にオーディオへ反映する（2330 #13）。
    try {
      setVolumes(settingsRef.current.volume);
      setSoundQuality(settingsRef.current.soundQuality);
    } catch {
      // 音班の実装待ちでも続行
    }
  }, []);

  // タブ非表示時の音楽の継続／停止（2330 #13・Team A のヘルパー）。
  // backgroundAudio がオフのとき、タブが非表示になったら音楽だけ止める
  // （ロビーBGM・エモート音楽。効果音・風ループ等のゲーム音は残す）。
  // 表示に戻ったら、ロビー／勝利画面ならロビーBGMを再開し、再生中の
  // ループエモートがあればその音楽も再開する。試合中（playing/bus）は
  // BGM が本来流れないため再開しない。
  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.hidden) {
        if (
          !shouldContinueBackgroundAudio(settingsRef.current, true)
        ) {
          try {
            musicPausedByHiddenRef.current =
              isLobbyBgmPlaying() || isEmoteMusicPlaying();
            stopLobbyBgm();
            stopEmoteMusic();
            stopAllBotEmoteMusic();
          } catch {
            // 音班の実装待ちでも続行
          }
        }
        return;
      }
      if (!musicPausedByHiddenRef.current) return;
      musicPausedByHiddenRef.current = false;
      const scr = screenRef.current;
      try {
        if (
          (scr === "lobby" || scr === "victory") &&
          getLobbyBgmEnabled()
        ) {
          startLobbyBgm();
        }
      } catch {
        // 音班の実装待ちでも続行
      }
      try {
        const ae = activeEmoteRef.current;
        if (ae) {
          const def = getEmoteById(ae.id);
          if (def?.loop) startEmoteMusicForEmote(ae.id);
        }
      } catch {
        // 音班の実装待ちでも続行
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, []);

  // ---- フォートナイト Plan B：オンライン 1v1 のソケット購読（2026-11-25・C班） ----
  // スナップショットは 20Hz で届くため ref にためるだけにし、適用は
  // メインループ（最新1件だけ・seq で新旧判定）で行う。setState は
  // 待機→開始の切り替わり・相手名の確定・通知のときだけ行う。
  useEffect(() => {
    const onSnap = (snap: FortniteOnlineSnapshot) => {
      const session = onlineSessionRef.current;
      if (!session || snap.roomId !== session.roomId) return;
      if (snap.seq <= onlineLastSeqRef.current) return;
      onlineSnapRef.current = snap;
      if (snap.phase !== "waiting") {
        setOnlineHud((prev) => {
          if (!prev.active || !prev.waiting) return prev;
          return { ...prev, waiting: false };
        });
      }
    };
    const onPeerJoined = (info: { name?: string }) => {
      const session = onlineSessionRef.current;
      if (!session) return;
      const name = typeof info.name === "string" && info.name ? info.name : null;
      if (name) {
        session.peerName = name;
        setOnlineHud((prev) => (prev.active && prev.peerName !== name ? { ...prev, peerName: name } : prev));
      }
    };
    const onPeerLeft = (info: { graceMs?: number }) => {
      if (!onlineSessionRef.current) return;
      const graceSec = typeof info.graceMs === "number" ? Math.round(info.graceMs / 1000) : 30;
      setOnlineHud((prev) =>
        prev.active ? { ...prev, notice: `相手が切断しました。${graceSec}秒以内に戻れば試合再開します` } : prev,
      );
    };
    const onForfeit = (info: { winnerSlot?: number }) => {
      const session = onlineSessionRef.current;
      if (!session) return;
      const won = info.winnerSlot === session.slot;
      setOnlineHud((prev) =>
        prev.active ? { ...prev, notice: won ? "相手が退出したため不戦勝です" : "退出したため不戦敗です" } : prev,
      );
    };
    const onError = (message: string) => {
      if (!onlineSessionRef.current) return;
      setOnlineHud((prev) => (prev.active ? { ...prev, notice: message } : prev));
    };
    onOnlineSnapshot(onSnap);
    onOnlinePeerJoined(onPeerJoined);
    onOnlinePeerLeft(onPeerLeft);
    onOnlineForfeit(onForfeit);
    onOnlineError(onError);
    return () => {
      offOnlineSnapshot(onSnap);
      offOnlinePeerJoined(onPeerJoined);
      offOnlinePeerLeft(onPeerLeft);
      offOnlineForfeit(onForfeit);
      offOnlineError(onError);
    };
  }, []);

  // ---- エモート（2026-11-25 エモート・音班 #1/#2） ----
  // 再生中のエモートを止める（移動・攻撃・再度キー・試合終了時に呼ぶ）。
  const cancelEmote = useCallback(() => {
    if (!activeEmoteRef.current) return;
    activeEmoteRef.current = null;
    try {
      stopEmoteMusic();
    } catch {
      // 音班の実装待ちでも続行
    }
  }, []);

  /**
   * 音の可視化アイコンを1件追加する（1902 #9）。
   * 設定がオフなら何もしない。2.5秒より古いアイコンは消し、最大8件まで残す。
   * source は音源の位置（プレイヤー自身の音は呼ばないこと）。
   * vertical（B-3）：音源の上下（'up' | 'down' | 'level'。既定 'level'）。
   * 間引き（B-2）：同一 kind の連続表示は 1.5 秒に 1 回まで。継続音
   * （車・グライダー）は 0.2〜0.45秒ごとに排出されるため、そのままでは
   * アイコンが常時更新され続ける。既存の呼び出し元は 2 引数のまま呼べる。
   */
  const pushVisualSound = useCallback(
    (
      kind: VisualSoundKind,
      source: { x: number; z: number },
      vertical: "up" | "down" | "level" = "level",
    ) => {
      const st = stateRef.current;
      if (!st || !settingsRef.current.visualizeSoundEffects) return;
      const at = performance.now();
      const lastAt = visualSoundLastAtRef.current.get(kind);
      if (lastAt !== undefined && at - lastAt < 1500) return;
      visualSoundLastAtRef.current.set(kind, at);
      const bearing = visualBearing(source, st.player.pos, yawRef.current);
      const id = ++visualSoundIdRef.current;
      setVisualSounds((prev) =>
        [...prev.filter((v) => at - v.at < 2500), { id, kind, bearing, at, vertical }].slice(-8),
      );
    },
    [],
  );

  /**
   * コンパスに銃声ブリップを1件追加する（2026-11-26 C班 #7）。
   * shot-* の音イベントから呼ぶ。自分の発射音（1m以内）は出さない。
   * 2秒より古いブリップは消し、最大8件まで残す。
   */
  const pushShotBlip = useCallback((source: { x: number; z: number }) => {
    const st = stateRef.current;
    if (!st) return;
    const dist = Math.hypot(source.x - st.player.pos.x, source.z - st.player.pos.z);
    if (dist <= 1) return;
    const bearing = visualBearing(source, st.player.pos, yawRef.current);
    const id = ++shotBlipIdRef.current;
    const at = performance.now();
    setShotBlips((prev) =>
      [...prev.filter((v) => at - v.at < 2000), { id, bearing, dist, at }].slice(-8),
    );
  }, []);

  // エモートを開始する（ホイールからの選択・ロビープレビューとは別系統）。
  // ダンス系は音楽ループを開始し、短いエモートは1回だけ音を鳴らす。
  // startedAt 指定時はその時刻から再生する（シンクロ参加でボットと同期するため）。
  const startEmote = useCallback(
    (id: string, startedAt?: number) => {
      const def = getEmoteById(id);
      if (!def) return;
      const p = stateRef.current?.player;
      // しゃがみ・スライド中はエモート不可（1502 #1。本家 Movement 表）。
      if (!p || !canStartEmote(p)) return;
      cancelEmote();
      activeEmoteRef.current = { id, startedAt: startedAt ?? performance.now() };
      try {
        setRecentEmoteId(id);
      } catch {
        // 保存失敗でもエモート自体は再生する
      }
      try {
        // エモート音楽は fortniteAudio.ts の EMOTE_MUSIC 表で決める
        // （2330 #22。spin・secret-dance・bow・laugh も専用ループ／専用音に
        // なり、dance の流用・無音が無くなる）。ループするエモートは
        // ループ再生、それ以外は1フレーズだけ鳴らす。
        const musicKey = emoteMusicFor(id) ?? def.music;
        if (musicKey) {
          if (def.loop) startEmoteMusicForEmote(id);
          else playEmoteMusicPhrase(musicKey);
        }
      } catch {
        // 音班の実装待ちでも続行
      }
    },
    [cancelEmote],
  );

  // スプレーを貼ったデカールをすべて消す（新しい試合の開始時に呼ぶ）。
  const clearSprays = useCallback(() => {
    const ctx = threeRef.current;
    if (!ctx) {
      spraysRef.current = [];
      return;
    }
    for (const s of spraysRef.current) {
      ctx.scene.remove(s.mesh);
      s.texture.dispose();
      s.mesh.geometry.dispose();
      (s.mesh.material as InstanceType<ThreeModule["Material"]>).dispose();
    }
    spraysRef.current = [];
  }, []);

  /**
   * スプレーを使う（0502 #3。Yキー・設定で変更可。エモートホイールからも使える）。
   * 狙っている面（床・壁・天井）に貼る。視線レイを 0.15m 刻みで最大 2.5m
   * まで飛ばし、最初に当たった面（地面・建物・建築ピース）に貼る。目の前
   * に壁があるときは壁に貼り、壁をすり抜けて向こうの地面には貼らない。
   * 貼れるのは地上にいるときだけ（グライダー中・空中・死亡時は不可）。
   * 3秒のクールダウンあり。20枚を超えたら古いものから消え、60秒で自然に消える。
   * 2.5m 以内に面がなければ従来通り前方 2.5m の地面に貼る（空を向いた
   * ときのフォールバック）。天井＝建築ピースの床・屋根を下から狙ったときの
   * 下向きの面。建物は中身の詰まった箱のため屋根の上面が天井相当になる。
   */
  const trySpray = useCallback(() => {
    const st = stateRef.current;
    const ctx = threeRef.current;
    if (!st || !ctx || screenRef.current !== "playing") return;
    const p = st.player;
    if (!p.alive || p.gliding || !p.grounded) return;
    const now = performance.now();
    if (now < sprayCooldownUntilRef.current) return;
    sprayCooldownUntilRef.current = now + SPRAY_COOLDOWN_MS;
    let def: SprayDef | null = null;
    try {
      def = getEquippedSpray();
    } catch {
      return;
    }
    if (!def) return;
    const { THREE } = ctx;
    // 視線レイ（placeMarker と同じ yaw/pitch の向き。目の高さ 1.5m）。
    const cp = Math.cos(pitchRef.current);
    const dir = {
      x: -Math.sin(yawRef.current) * cp,
      y: Math.sin(pitchRef.current),
      z: -Math.cos(yawRef.current) * cp,
    };
    const origin = { x: p.pos.x, y: p.pos.y + 1.5, z: p.pos.z };
    // 狙っている面を探す。建築ピースは近くにあるものだけ対象にする
    // （全ピース走査を避けるため。trySpray はキー押下時のみ走る）。
    const nearPieces = st.pieces.filter(
      (pc) => Math.abs(pc.gx * 4 - p.pos.x) <= 5 && Math.abs(pc.gz * 4 - p.pos.z) <= 5,
    );
    const isGround = (x: number, y: number, z: number): boolean =>
      y <= st.world.heightAt(x, z);
    const buildingAt = (
      x: number,
      y: number,
      z: number,
    ): (typeof st.world.buildings)[number] | undefined =>
      st.world.buildings.find(
        (b) =>
          Math.abs(x - b.x) <= b.w / 2 + 0.1 &&
          Math.abs(z - b.z) <= b.d / 2 + 0.1 &&
          y <= st.world.heightAt(b.x, b.z) + b.h &&
          y >= st.world.heightAt(x, z),
      );
    const pieceAt = (
      x: number,
      y: number,
      z: number,
    ): (typeof nearPieces)[number] | undefined =>
      nearPieces.find((pc) =>
        pieceBlocksPoint(pc, st.world.heightAt(pc.gx * 4, pc.gz * 4), x, y, z),
      );
    // 境界の精密化：外側の点 prev から内側の点 cur へ 8 分割で進み、
    // 最初に内側に入った点を返す（壁の手前 0.02m 以内に収める）。
    const refine = (
      prev: { x: number; y: number; z: number },
      cur: { x: number; y: number; z: number },
      inside: (x: number, y: number, z: number) => boolean,
    ): { x: number; y: number; z: number } => {
      for (let i = 1; i <= 8; i++) {
        const t = i / 8;
        const x = prev.x + (cur.x - prev.x) * t;
        const y = prev.y + (cur.y - prev.y) * t;
        const z = prev.z + (cur.z - prev.z) * t;
        if (inside(x, y, z)) return { x, y, z };
      }
      return cur;
    };
    type SprayHit = { x: number; y: number; z: number; nx: number; ny: number; nz: number };
    let hit: SprayHit | null = null;
    let prev = { ...origin };
    for (let d = 0.15; d <= SPRAY_DISTANCE_M + 0.001 && !hit; d += 0.15) {
      const cur = {
        x: origin.x + dir.x * d,
        y: origin.y + dir.y * d,
        z: origin.z + dir.z * d,
      };
      if (isGround(cur.x, cur.y, cur.z)) {
        const p0 = refine(prev, cur, isGround);
        hit = {
          x: p0.x,
          y: st.world.heightAt(p0.x, p0.z),
          z: p0.z,
          nx: 0,
          ny: 1,
          nz: 0,
        };
      } else {
        const b = buildingAt(cur.x, cur.y, cur.z);
        if (b) {
          const p0 = refine(prev, cur, (x, y, z) => buildingAt(x, y, z) === b);
          if (dir.y < -0.3) {
            // 上から狙った：屋根の上面（法線は上向き。y は屋根の高さに合わせる）。
            hit = {
              x: p0.x,
              y: st.world.heightAt(b.x, b.z) + b.h,
              z: p0.z,
              nx: 0,
              ny: 1,
              nz: 0,
            };
          } else {
            // 横から狙った：壁（法線は視線と逆の水平方向）。
            const ax = Math.abs(dir.x) >= Math.abs(dir.z) ? -Math.sign(dir.x) : 0;
            const az = ax === 0 ? -Math.sign(dir.z) : 0;
            hit = { x: p0.x, y: p0.y, z: p0.z, nx: ax, ny: 0, nz: az };
          }
        } else {
          const pc = pieceAt(cur.x, cur.y, cur.z);
          if (pc) {
            const p0 = refine(prev, cur, (x, y, z) => pieceAt(x, y, z) === pc);
            // 建築ピース：法線は視線と逆の主軸方向（下から狙えば天井＝下向き）。
            const adx = Math.abs(dir.x);
            const ady = Math.abs(dir.y);
            const adz = Math.abs(dir.z);
            if (ady >= adx && ady >= adz) {
              hit = { x: p0.x, y: p0.y, z: p0.z, nx: 0, ny: -Math.sign(dir.y), nz: 0 };
            } else if (adx >= adz) {
              hit = { x: p0.x, y: p0.y, z: p0.z, nx: -Math.sign(dir.x), ny: 0, nz: 0 };
            } else {
              hit = { x: p0.x, y: p0.y, z: p0.z, nx: 0, ny: 0, nz: -Math.sign(dir.z) };
            }
          }
        }
      }
      prev = cur;
    }
    const canvas = document.createElement("canvas");
    canvas.width = 256;
    canvas.height = 256;
    const g2d = canvas.getContext("2d");
    if (!g2d) return;
    drawSprayGlyph(g2d, def, 256);
    const texture = new THREE.CanvasTexture(canvas);
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(1.6, 1.6),
      new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false }),
    );
    if (hit && hit.ny === 1) {
      // 地面・屋根の上面：地面に寝かせる（rotation.z は寝かせる前に面内で回す＝向き合わせ）。
      mesh.rotation.set(-Math.PI / 2, 0, -yawRef.current);
      mesh.position.set(hit.x, hit.y + 0.06, hit.z);
    } else if (hit) {
      // 壁・天井：法線方向に 0.05m 浮かせ、プレイヤーの目を向く（+Z が目側を向く）。
      mesh.position.set(hit.x + hit.nx * 0.05, hit.y + hit.ny * 0.05, hit.z + hit.nz * 0.05);
      mesh.lookAt(origin.x, origin.y, origin.z);
    } else {
      // フォールバック：従来通り前方 2.5m の地面に貼る。
      const target = sprayGroundPoint(p.pos, yawRef.current);
      const y = st.world.heightAt(target.x, target.z) + 0.06;
      mesh.rotation.set(-Math.PI / 2, 0, -yawRef.current);
      mesh.position.set(target.x, y, target.z);
    }
    mesh.renderOrder = 2;
    ctx.scene.add(mesh);
    spraysRef.current.push({ mesh, texture, placedAt: now });
    // 上限を超えたら古いものから消す。
    while (spraysRef.current.length > SPRAY_MAX_COUNT) {
      const old = spraysRef.current.shift();
      if (!old) break;
      ctx.scene.remove(old.mesh);
      old.texture.dispose();
      old.mesh.geometry.dispose();
      (old.mesh.material as InstanceType<ThreeModule["Material"]>).dispose();
    }
  }, []);

  /**
   * エモーティコンを使う（2330 #5）。装備中のエモーティコンをプレイヤーの
   * 頭上に EMOTICON_SHOW_MS（3秒・設計値）だけ表示する。表示は描画だけの
   * スプライトで、エンジンの状態は変えない。ボットはエモーティコンを
   * 使わない（エンジン側の排出がないため、次ラウンド送り）。
   */
  const showEmoticon = useCallback(() => {
    const st = stateRef.current;
    const ctx = threeRef.current;
    if (!st || !ctx || screenRef.current !== "playing") return;
    const p = st.player;
    if (!p.alive) return;
    let def: ReturnType<typeof getEquippedEmoticon> = null;
    try {
      def = getEquippedEmoticon();
    } catch {
      return;
    }
    if (!def) return;
    const entry = ctx.chars.get(p.id);
    if (!entry) return;
    const { THREE } = ctx;
    // スプライトは初回だけ作り、以後は使い回す（毎回の生成を避ける）。
    if (!entry.emoticon) {
      const canvas = document.createElement("canvas");
      canvas.width = 128;
      canvas.height = 128;
      const cctx = canvas.getContext("2d");
      const texture = new THREE.CanvasTexture(canvas);
      const sprite = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false }),
      );
      sprite.scale.set(1.4, 1.4, 1);
      sprite.position.set(0, EMOTICON_SPRITE_Y, 0);
      sprite.visible = false;
      entry.group.add(sprite);
      entry.emoticon = { canvas, ctx: cctx, texture, sprite, until: 0 };
    }
    const em = entry.emoticon;
    const g2d = em.ctx;
    if (g2d) {
      g2d.clearRect(0, 0, 128, 128);
      // 暗い丸背景＋アイコン（絵文字または「GG」等の短い文字）。
      g2d.fillStyle = "rgba(0,0,0,0.55)";
      g2d.beginPath();
      g2d.arc(64, 64, 56, 0, Math.PI * 2);
      g2d.fill();
      g2d.strokeStyle = "rgba(255,255,255,0.9)";
      g2d.lineWidth = 4;
      g2d.stroke();
      g2d.fillStyle = "#fff";
      g2d.textAlign = "center";
      g2d.textBaseline = "middle";
      if (def.icon.length <= 2) {
        g2d.font = "bold 44px sans-serif";
      } else {
        g2d.font = "64px sans-serif";
      }
      g2d.fillText(def.icon, 64, 68);
      em.texture.needsUpdate = true;
    }
    em.sprite.visible = true;
    em.until = performance.now() + EMOTICON_SHOW_MS;
  }, []);

  /**
   * トイを投げて遊ぶ（2330 #6・0502 A-4）。装備中のトイを前方へ投げ、弧を描いて
   * 落ち、地面で跳ねて転がる。投げたあとの相互作用（ボット・プレイヤーとの
   * 接触で弾く、ツルハシで弾き返す、止まったボールの拾い直し）は描画ループ
   * のトイ物理の中で行う（fortniteToyInteract.ts のヘルパーに委譲）。
   * 投げられるのは地上のときだけ。
   */
  const throwToy = useCallback(() => {
    const st = stateRef.current;
    const ctx = threeRef.current;
    if (!st || !ctx || screenRef.current !== "playing") return;
    const p = st.player;
    if (!p.alive || p.gliding || !p.grounded) return;
    let def: ReturnType<typeof getEquippedToy> = null;
    try {
      def = getEquippedToy();
    } catch {
      return;
    }
    if (!def) return;
    const { THREE } = ctx;
    const cp = Math.cos(pitchRef.current);
    const dir = {
      x: -Math.sin(yawRef.current) * cp,
      y: Math.sin(pitchRef.current),
      z: -Math.cos(yawRef.current) * cp,
    };
    // ゴルフ・テニスは小さく、ビーチボールは大きくする（それ以外は 0.3m）。
    const radius =
      def.id === "toy-golf" || def.id === "toy-tennis"
        ? 0.15
        : def.id === "toy-beach"
          ? 0.45
          : 0.3;
    const mesh = new THREE.Mesh(
      new THREE.SphereGeometry(radius, 16, 12),
      new THREE.MeshLambertMaterial({ color: TOY_COLORS[def.id] ?? 0xffffff }),
    );
    mesh.position.set(p.pos.x + dir.x, p.pos.y + 1.5, p.pos.z + dir.z);
    ctx.scene.add(mesh);
    toysRef.current.push({
      mesh,
      radius,
      vx: dir.x * TOY_THROW_SPEED,
      vy: dir.y * TOY_THROW_SPEED + 3.5,
      vz: dir.z * TOY_THROW_SPEED,
      thrownAt: performance.now(),
      resting: false,
    });
    // 上限を超えたら古いものから消す。
    while (toysRef.current.length > TOY_MAX_ACTIVE) {
      const old = toysRef.current.shift();
      if (!old) break;
      ctx.scene.remove(old.mesh);
      old.mesh.geometry.dispose();
      (old.mesh.material as InstanceType<ThreeModule["Material"]>).dispose();
    }
  }, []);

  /** 投げたトイをすべて消す（新しい試合の開始時に呼ぶ）。 */
  const clearToys = useCallback(() => {
    const ctx = threeRef.current;
    if (!ctx) {
      toysRef.current = [];
      return;
    }
    for (const t of toysRef.current) {
      ctx.scene.remove(t.mesh);
      t.mesh.geometry.dispose();
      (t.mesh.material as InstanceType<ThreeModule["Material"]>).dispose();
    }
    toysRef.current = [];
  }, []);

  // エモートホイールを開く（ポインターロックを外すがポーズにはしない）。
  const openEmoteWheel = useCallback(() => {
    if (emoteWheelOpenRef.current) return;
    // しゃがみ・スライド中はホイールを開かない（1502 #1。開いて選んでも
    // startEmote で弾かれるが、開くこと自体を防ぐ）。
    const p = stateRef.current?.player;
    if (p && isEmoteBlockedPosture(p)) return;
    emoteWheelOpenRef.current = true;
    setEmoteWheelOpenState(true);
    emoteWheelPageRef.current = 0;
    setEmoteWheelPageState(0);
    // M-39：ホイールを開くときはカーソルモードを抜ける
    // （ホイール側がロック解除を自分のために使うため）。
    cursorModeRef.current = false;
    setCursorModeOpen(false);
    if (document.pointerLockElement) document.exitPointerLock();
  }, []);

  // エモートホイールを閉じる（ポインターロックを取り直す）。
  const closeEmoteWheel = useCallback(() => {
    if (!emoteWheelOpenRef.current) return;
    emoteWheelOpenRef.current = false;
    setEmoteWheelOpenState(false);
    // K-77：パッド選択位置もリセットする（次に開いたときに古い枠が
    // 光ったままにならない）。
    emoteWheelPadIndexRef.current = -1;
    setEmoteWheelPadIndexState(-1);
    const el = mountRef.current;
    if (el && document.pointerLockElement !== el) {
      requestGamePointerLock(el, settingsRef.current.rawInput);
    }
  }, []);

  /** クリエの島設定を変更する（エンジンが読むモジュール内設定＋表示用 state の両方を更新）。 */
  const updateCreativeSettings = useCallback((next: Partial<CreativeSettings>) => {
    const updated = setCreativeSettings(next);
    creativeSettingsRef.current = updated;
    setCreativeSettingsState(updated);
  }, []);

  /** クリエの一時メッセージを出す（3秒で消える）。 */
  const showCreativeToast = useCallback((msg: string) => {
    setCreativeToast(msg);
    if (creativeToastTimerRef.current !== null) clearTimeout(creativeToastTimerRef.current);
    creativeToastTimerRef.current = setTimeout(() => setCreativeToast(null), 3000);
  }, []);

  /** クリエの保存スロット一覧を localStorage から読み直す。 */
  const refreshCreativeSlots = useCallback(() => {
    setCreativeSlots(listCreativeSlots());
  }, []);

  const setScreen = useCallback((s: Screen) => {
    screenRef.current = s;
    setScreenState(s);
  }, []);

  // 初回: 画質設定と通算戦績を読み込む（three はここでは読まない）。
  useEffect(() => {
    const q = loadQuality();
    qualityRef.current = q;
    setQualityState(q);
    try {
      setSavedStats(loadSavedStats());
    } catch {
      // エンジン班の実装待ちでもタイトルは出せる
    }
    try {
      // 音量設定をオーディオへ反映する（#18。AudioContext 生成前でも
      // 設定値だけ保持され、initAudio 時にゲインへ反映される）。
      setVolumes(settingsRef.current.volume);
    } catch {
      // 音班の実装待ちでもタイトルは出せる
    }
  }, []);

  // コントローラーの接続・切断を HUD 表示用に拾う（1102 #2）。
  useEffect(() => {
    const onConnect = () => setPadConnected(true);
    const onDisconnect = () => setPadConnected(false);
    window.addEventListener("gamepadconnected", onConnect);
    window.addEventListener("gamepaddisconnected", onDisconnect);
    try {
      if (navigator.getGamepads) {
        for (const g of navigator.getGamepads()) {
          if (g && g.connected) setPadConnected(true);
        }
      }
    } catch {
      // Gamepad API が無くても遊べる
    }
    return () => {
      window.removeEventListener("gamepadconnected", onConnect);
      window.removeEventListener("gamepaddisconnected", onDisconnect);
    };
  }, []);

  const applyQuality = useCallback((q: Quality, ctx?: ThreeCtx | null) => {
    const s = QUALITY_SETTINGS[q];
    const c = ctx ?? threeRef.current;
    if (!c) return;
    c.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, s.pixelRatio));
    c.renderer.shadowMap.enabled = s.shadows;
    c.dirLight.castShadow = s.shadows;
    c.scene.fog = new c.THREE.Fog(FOG_COLOR, s.fogNear, s.fogFar);
    c.camera.far = Math.max(s.drawDistance + 200, s.fogFar + 900);
    c.camera.updateProjectionMatrix();
  }, []);

  const setQuality = useCallback(
    (q: Quality) => {
      qualityRef.current = q;
      setQualityState(q);
      try {
        localStorage.setItem(QUALITY_KEY, q);
      } catch {
        // 保存できなくても続行
      }
      applyQuality(q);
    },
    [applyQuality],
  );

  const setMutedAll = useCallback((m: boolean) => {
    setMutedState(m);
    try {
      setMuted(m);
    } catch {
      // 音班の実装待ちでも続行
    }
  }, []);

  // ---- three シーン構築（動的 import 後に一度だけ） ----
  const buildScene = useCallback(async (state: GameState): Promise<ThreeCtx | null> => {
    if (threeRef.current) return threeRef.current;
    if (!threeLoadingRef.current) {
      threeLoadingRef.current = import("three") as Promise<ThreeModule>;
    }
    const THREE = await threeLoadingRef.current;
    const mount = mountRef.current;
    if (!mount) return null;
    const world = state.world;
    const q = QUALITY_SETTINGS[loadQuality()];

    // 画質連動（B-B2）：低画質ではアンチエイリアスを切る（従来は低画質でも
    // antialias: true 固定で無駄なコストがあった）。解像度スケール
    // （settings.resolutionScale、既定 1）をピクセル比に掛ける。
    // settingsRef はコンポーネントの settings state を指す ref（既存）。
    const st = settingsRef.current;
    const renderer = new THREE.WebGLRenderer({
      antialias: st.antialias && loadQuality() !== "low",
      powerPreference: "high-performance",
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, q.pixelRatio) * st.resolutionScale);
    renderer.setSize(mount.clientWidth, mount.clientHeight);
    renderer.shadowMap.enabled = q.shadows;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    // 2026-12-19 見た目作り直し：ACES フィルミックで色の階調を出し、
    // 白飛び・ベタ塗り感を消す。露出は少し上げて本家の明るさに寄せる。
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.18;
    renderer.domElement.style.display = "block";
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";
    mount.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    // 空ドームが背景を描くため単色背景は水平線色（ドーム外の保険）。
    scene.background = new THREE.Color(SKY_HORIZON_COLOR);
    scene.fog = new THREE.Fog(FOG_COLOR, q.fogNear, q.fogFar);

    const camera = new THREE.PerspectiveCamera(70, mount.clientWidth / Math.max(1, mount.clientHeight), 0.1, Math.max(q.drawDistance + 200, q.fogFar + 900));

    // 空・太陽・雲・遠景の島影（2026-12-19）。雲は描画ループでゆっくり流す。
    const sky = buildFortniteSky(THREE, loadQuality());
    scene.add(sky.group);
    skyUpdateRef.current = sky.update;

    const hemi = new THREE.HemisphereLight(0xcfe8ff, 0x5d8a44, 1.05);
    scene.add(hemi);
    const dirLight = new THREE.DirectionalLight(0xfff1d6, 2.3);
    dirLight.position.set(300, 500, 200);
    dirLight.castShadow = q.shadows;
    dirLight.shadow.mapSize.set(1024, 1024);
    dirLight.shadow.camera.left = -260;
    dirLight.shadow.camera.right = 260;
    dirLight.shadow.camera.top = 260;
    dirLight.shadow.camera.bottom = -260;
    dirLight.shadow.camera.far = 1200;
    dirLight.shadow.bias = -0.0006;
    dirLight.shadow.normalBias = 0.6;
    scene.add(dirLight);

    // 地形（2026-11-26 Team D）：SEG=128・到達可能な色閾値で起伏を出す。
    // 旧コードは SEG=64 で丘が潰れ、色閾値（h>55・h>28）が到達不能で
    // 砂と草の2色しか出なかった。
    const terrainBuilt = buildTerrainMesh(THREE, world, 128);
    // 2026-12-18 地形の質感アップ: 頂点カラーの単色塗りに、うっすらした
    // 粒状のテクスチャを掛け算で重ねる (0.94〜1.0 倍の微小な濃淡)。
    // 64x64 を1枚だけ作り、40回リピート。頂点カラーと併用できる軽量な手法。
    try {
      const cv = document.createElement("canvas");
      cv.width = 64; cv.height = 64;
      const cg = cv.getContext("2d");
      if (cg) {
        cg.fillStyle = "#ffffff";
        cg.fillRect(0, 0, 64, 64);
        let seed = 20261218;
        const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
        for (let i = 0; i < 520; i++) {
          const x = Math.floor(rand() * 64);
          const y = Math.floor(rand() * 64);
          const dark = rand() < 0.5;
          cg.fillStyle = dark
            ? `rgba(80,80,60,${0.05 + rand() * 0.07})`
            : `rgba(255,255,240,${0.05 + rand() * 0.08})`;
          cg.fillRect(x, y, 1 + Math.floor(rand() * 2), 1 + Math.floor(rand() * 2));
        }
        const tex = new THREE.CanvasTexture(cv);
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.RepeatWrapping;
        tex.repeat.set(48, 48);
        const tm = (terrainBuilt.mesh as unknown as { material?: { map?: unknown; needsUpdate?: boolean } }).material;
        if (tm) {
          tm.map = tex;
          tm.needsUpdate = true;
        }
      }
    } catch {
      // テクスチャが作れない環境でも地形はそのまま
    }
    scene.add(terrainBuilt.mesh);

    // 自然物（2026-11-26 Team D）：木3層・岩・茂み・草・花を buildScenery で描く。
    // 旧コードは幹が半分地中に埋まり、葉が円錐1個だけののっぺりした三角だった。
    // 車だけは既存の描画を残す（buildScenery は車を作らない）。
    const scenery = buildScenery(THREE, world);
    scene.add(scenery.group);
    const propInstances: ThreeCtx["propInstances"] = [...scenery.propInstances];
    const dummy = new THREE.Object3D();
    const cars = world.props.filter((p) => p.kind === "car");
    const propMeshes: InstanceType<ThreeModule["InstancedMesh"]>[] = [];
    scenery.group.traverse((o) => {
      const m = o as InstanceType<ThreeModule["InstancedMesh"]>;
      if ((o as unknown as { isInstancedMesh?: boolean }).isInstancedMesh) propMeshes.push(m);
    });
    // 車: 車体とキャビンの2つの InstancedMesh（旧コードは同じメッシュを
    // 使い回して行列を上書きし、車体が浮いた1箱だけに見えていた不具合を修正）。
    const carBodyMesh = cars.length === 0 ? null : (() => {
      const mesh = new THREE.InstancedMesh(
        new THREE.BoxGeometry(4.4, 1.1, 2.0) as unknown as InstanceType<ThreeModule["BoxGeometry"]>,
        new THREE.MeshLambertMaterial({ color: 0xc0392b }),
        cars.length,
      );
      cars.forEach((p, i) => {
        dummy.position.set(p.x, p.y, p.z);
        dummy.rotation.set(0, p.rotY, 0);
        dummy.scale.setScalar(p.scale);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
      });
      mesh.instanceMatrix.needsUpdate = true;
      mesh.castShadow = false;
      scene.add(mesh);
      return mesh;
    })();
    const carCabinMesh = cars.length === 0 ? null : (() => {
      const mesh = new THREE.InstancedMesh(
        new THREE.BoxGeometry(2.2, 0.9, 1.8) as unknown as InstanceType<ThreeModule["BoxGeometry"]>,
        new THREE.MeshLambertMaterial({ color: 0x8e44ad }),
        cars.length,
      );
      cars.forEach((p, i) => {
        dummy.position.set(p.x, p.y + 1.0 * p.scale, p.z);
        dummy.rotation.set(0, p.rotY, 0);
        dummy.scale.setScalar(p.scale);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
      });
      mesh.instanceMatrix.needsUpdate = true;
      mesh.castShadow = false;
      scene.add(mesh);
      return mesh;
    })();
    if (carBodyMesh) propMeshes.push(carBodyMesh);
    if (carCabinMesh) propMeshes.push(carCabinMesh);
    {
      type IM = InstanceType<ThreeModule["InstancedMesh"]>;
      const record = (
        list: typeof world.props,
        meshes: { mesh: IM | null; yOff: number }[],
      ) => {
        list.forEach((p, i) => {
          const parts = meshes
            .map((m) => (m.mesh ? { mesh: m.mesh, index: i, yOff: m.yOff } : null))
            .filter((x): x is { mesh: IM; index: number; yOff: number } => x !== null);
          if (parts.length > 0) propInstances.push({ prop: p, hidden: false, parts });
        });
      };
      record(cars, [{ mesh: carBodyMesh, yOff: 0 }, { mesh: carCabinMesh, yOff: 1 }]);
    }

    // 建物（2026-11-26 Team D）：窓・ドア開口部・切妻屋根付きの建物にする。
    // 旧コードは階数分の素の箱＋平板屋根＋看板だけで、窓・ドアが無かった。
    // 耐久値・ダメージ・当たり判定には触らない（見た目のみ）。
    const boxGeo = new THREE.BoxGeometry(1, 1, 1); // バス（後段）でも使う。
    const buildingsBuilt = buildBuildings(THREE, world);
    scene.add(buildingsBuilt.group);
    const houseMeshes: InstanceType<ThreeModule["Mesh"]>[] = [];
    buildingsBuilt.group.traverse((o) => {
      const m = o as InstanceType<ThreeModule["Mesh"]>;
      if ((o as unknown as { isMesh?: boolean; isInstancedMesh?: boolean }).isMesh && !(o as unknown as { isInstancedMesh?: boolean }).isInstancedMesh) houseMeshes.push(m);
    });

    // ストーム円: 半透明の円筒壁
    // ストームの壁 (2026-12-18): 上下に薄れるグラデーション付きの壁にする。
    // 旧版は一様な半透明の円筒で「板」に見えていた。
    const stormMesh = new THREE.Mesh(
      new THREE.CylinderGeometry(1, 1, 220, 48, 1, true),
      new THREE.MeshBasicMaterial({
        color: 0xb06bff,
        transparent: true,
        opacity: 0.55,
        side: THREE.DoubleSide,
        depthWrite: false,
        map: (() => {
          try {
            const cv = document.createElement("canvas");
            cv.width = 4; cv.height = 64;
            const cg = cv.getContext("2d");
            if (!cg) return null;
            const grad = cg.createLinearGradient(0, 0, 0, 64);
            grad.addColorStop(0, "rgba(255,255,255,0.9)");
            grad.addColorStop(0.55, "rgba(255,255,255,0.45)");
            grad.addColorStop(1, "rgba(255,255,255,0)");
            cg.fillStyle = grad;
            cg.fillRect(0, 0, 4, 64);
            const tex = new THREE.CanvasTexture(cv);
            tex.wrapS = THREE.RepeatWrapping;
            tex.repeat.set(6, 1);
            return tex;
          } catch {
            return null;
          }
        })(),
      }),
    );
    stormMesh.position.set(0, 110, 0);
    scene.add(stormMesh);

    // バス（L-46補足・2026-12-08 D班）：ワンピース販売期間中だけ
    // バトルバスがゴーイングメリー号に置き換わる（本家 Treasure Hunters）。
    // 販売終了後（isOnePieceSaleActive() が false）は標準の青いバトルバスに戻る。
    const onePieceBus = isOnePieceSaleActive();
    // ワンピースコラボ「Treasure Hunters」（2026-11-01〜、本家）では
    // バトルバスがゴーイングメリー号に置き換わる。木の船体＋羊の船首像＋
    // マスト・帆・麦わら海賊旗＋上空の気球（本家は「バルーンの下に吊られた
    // ゴーイングメリー号」）。船はバス位置そのものに置く（旧実装は乗客の
    // 頭上 40m に浮かせていたため三人称カメラ（後方 6m・FOV 70・画角の
    // 半分 35°）には決して入らず「バスが無い」に見えていた。仰角
    // atan(37/6) ≒ 81° は画角の 46° 外）。
    // 船体は屋根なしのオープンデッキで、乗客が甲板に立つのが外から見える。
    // ローカル +Z が船首（進行方向）。回転は下の同期で進行方向へ向ける。
    const busGroup = new THREE.Group();
    const woodMat = new THREE.MeshLambertMaterial({ color: 0x8b5a2b });
    const woodDarkMat = new THREE.MeshLambertMaterial({ color: 0x6d4520 });
    const sailMat = new THREE.MeshLambertMaterial({ color: 0xf5f0e1 });
    const balloonMat = new THREE.MeshLambertMaterial({ color: 0x9fd8ff });
    const busBox = (
      w: number,
      h: number,
      d: number,
      m: InstanceType<ThreeModule["Material"]>,
      x: number,
      y: number,
      z: number,
    ) => {
      const mesh = new THREE.Mesh(boxGeo, m);
      mesh.scale.set(w, h, d);
      mesh.position.set(x, y, z);
      busGroup.add(mesh);
      return mesh;
    };
    if (onePieceBus) {
    // 船体（床＋側壁＋船首・船尾。甲板は y=0＝乗客の足元）。
    busBox(5, 0.4, 16, woodDarkMat, 0, 0.2, 0); // 甲板
    busBox(0.4, 2.5, 16, woodMat, -2.5, 1.25, 0); // 左舷
    busBox(0.4, 2.5, 16, woodMat, 2.5, 1.25, 0); // 右舷
    busBox(5, 2.5, 0.4, woodMat, 0, 1.25, -8); // 船尾
    busBox(5, 3.0, 0.4, woodMat, 0, 1.5, 8); // 船首（少し高く）
    // 船首像：羊（白い頭＋角）。本家のゴーイングメリー号の目印。
    const sheepMat = new THREE.MeshLambertMaterial({ color: 0xf5f5f5 });
    busBox(1.2, 1.0, 1.0, sheepMat, 0, 3.6, 8.4);
    busBox(0.35, 0.35, 0.5, new THREE.MeshLambertMaterial({ color: 0xd9a441 }), -0.75, 3.9, 8.4);
    busBox(0.35, 0.35, 0.5, new THREE.MeshLambertMaterial({ color: 0xd9a441 }), 0.75, 3.9, 8.4);
    // マスト（船尾寄り）＋帆＋麦わら海賊旗（黒旗＋黄色い麦わら帽子）。
    const mast = new THREE.Mesh(
      new THREE.CylinderGeometry(0.18, 0.22, 9, 8),
      woodDarkMat,
    );
    mast.position.set(0, 7, -4);
    busGroup.add(mast);
    busBox(6.5, 4.5, 0.15, sailMat, 0, 7.5, -4); // 帆
    busBox(2.2, 1.3, 0.08, new THREE.MeshLambertMaterial({ color: 0x1a1a1a }), 0, 11.6, -4); // 海賊旗
    const flagHat = new THREE.Mesh(
      new THREE.CylinderGeometry(0.45, 0.45, 0.08, 12),
      new THREE.MeshLambertMaterial({ color: 0xf2d06b }),
    );
    flagHat.position.set(0, 11.6, -3.92);
    busGroup.add(flagHat);
    // 気球：船を吊るす大きなバルーン（白い帯付き）＋ロープ4本。
    const balloon = new THREE.Mesh(
      new THREE.SphereGeometry(6, 14, 10),
      balloonMat,
    );
    balloon.scale.y = 0.85;
    balloon.position.y = 17;
    busGroup.add(balloon);
    const balloonBand = new THREE.Mesh(
      new THREE.TorusGeometry(5.9, 0.35, 8, 20),
      new THREE.MeshLambertMaterial({ color: 0xffffff }),
    );
    balloonBand.rotation.x = Math.PI / 2;
    balloonBand.position.y = 17;
    busGroup.add(balloonBand);
    for (const [rx, rz] of [[-2, -6], [2, -6], [-2, 6], [2, 6]] as const) {
      const rope = new THREE.Mesh(
        new THREE.CylinderGeometry(0.06, 0.06, 12, 4),
        new THREE.MeshLambertMaterial({ color: 0xcccccc }),
      );
      rope.position.set(rx, 10.5, rz);
      rope.rotation.z = rx > 0 ? -0.16 : 0.16;
      rope.rotation.x = rz > 0 ? 0.16 : -0.16;
      busGroup.add(rope);
    }
    } else {
      // 標準のバトルバス（青い車体＋黄色い屋根＋気球）。ワンピース販売終了後の姿。
      const busBlueMat = new THREE.MeshLambertMaterial({ color: 0x2f6fd0 });
      const busYellowMat = new THREE.MeshLambertMaterial({ color: 0xffd54f });
      const busDarkMat = new THREE.MeshLambertMaterial({ color: 0x1a2a44 });
      busBox(5, 3, 14, busBlueMat, 0, 1.5, 0); // 車体
      busBox(5.2, 0.8, 14.2, busYellowMat, 0, 3.4, 0); // 屋根
      busBox(5.2, 1.0, 12, busDarkMat, 0, 2.2, 0); // 窓帯
      const balloonStd = new THREE.Mesh(
        new THREE.SphereGeometry(6, 14, 10),
        balloonMat,
      );
      balloonStd.scale.y = 0.85;
      balloonStd.position.y = 17;
      busGroup.add(balloonStd);
      for (const [rx, rz] of [[-2, -6], [2, -6], [-2, 6], [2, 6]] as const) {
        const ropeStd = new THREE.Mesh(
          new THREE.CylinderGeometry(0.06, 0.06, 12, 4),
          new THREE.MeshLambertMaterial({ color: 0xcccccc }),
        );
        ropeStd.position.set(rx, 10.5, rz);
        ropeStd.rotation.z = rx > 0 ? -0.16 : 0.16;
        ropeStd.rotation.x = rz > 0 ? 0.16 : -0.16;
        busGroup.add(ropeStd);
      }
    }
    busGroup.visible = false;
    scene.add(busGroup);

    // 射撃エフェクト用の放射状テクスチャ（A-4・A-5。1枚だけ作って共有）。
    const fxTexture = createRadialGlowTexture(THREE);
    const ctx: ThreeCtx = {
      THREE,
      renderer,
      scene,
      camera,
      dirLight,
      chars: new Map(),
      charSpeed: new Map(),
      charPrev: new Map(),
      pieceMeshes: new Map(),
      pieceEdited: new Map(),
      doorMeshes: new Map(),
      lootMeshes: [],
      chestMeshes: new Map(),
      houseMeshes,
      // 内装グループ（2026-12-07 Team B：buildBuildings が建物ごとに返す
      // 床・階段・家具のグループ。描画ループで近距離だけ表示する）。
      interiorGroups: buildingsBuilt.interiors,
      stormMesh,
      busGroup,
      propMeshes,
      lootGeo: new THREE.BoxGeometry(0.9, 0.9, 0.9),
      // 建築ゴースト（1502項目11）：建築モードで配置先セルに半透明で表示。
      // 置ける場所は水色、置けない場所は赤。色・位置・大きさだけ毎フレーム更新する。
      ghostMesh: (() => {
        const m = new THREE.Mesh(
          new THREE.BoxGeometry(4, 4, 4),
          new THREE.MeshBasicMaterial({ color: 0x4fc3f7, transparent: true, opacity: 0.35, depthWrite: false }),
        );
        m.visible = false;
        // 向きを示す目印（2026-12-07 Team C）：壁・階段の正面側に付ける
        // 小さい板。ゴーストの回転と一緒に回るため、Rキーでの回転方向と
        // 階段の上り方向が目で分かる。床・屋根のときは隠す。
        const tick = new THREE.Mesh(
          new THREE.BoxGeometry(1.2, 1.2, 0.25),
          new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.6, depthWrite: false }),
        );
        tick.name = "ghostTick";
        tick.position.set(0, 0, -2.05);
        m.add(tick);
        scene.add(m);
        return m;
      })(),
      propInstances,
      // ピン／マーカー（1102 #8）：黄色い八面体。置かれるまで非表示。
      markerMesh: (() => {
        const m = new THREE.Mesh(
          new THREE.OctahedronGeometry(0.6),
          new THREE.MeshLambertMaterial({ color: 0xffd54f }),
        );
        m.visible = false;
        scene.add(m);
        return m;
      })(),
      padMeshes: [],
      // 射撃エフェクト（A-4・A-5）：マズルフラッシュ／トレーサー／
      // スナイパー弾／スコープグリント用のプールと共有テクスチャ。
      // 毎フレーム作り直さず、プールを使い回す（学校PCの軽さを考慮）。
      fxTexture,
      shotFx: (() => {
        const pool: ThreeCtx["shotFx"] = [];
        for (let i = 0; i < SHOT_FX_POOL_SIZE; i++) {
          const sprite = new THREE.Sprite(
            new THREE.SpriteMaterial({
              map: fxTexture,
              color: 0xffdf80,
              transparent: true,
              depthWrite: false,
              blending: THREE.AdditiveBlending,
            }),
          );
          sprite.scale.set(0.8, 0.8, 1);
          sprite.visible = false;
          scene.add(sprite);
          const lineGeo = new THREE.BufferGeometry();
          lineGeo.setAttribute(
            "position",
            new THREE.BufferAttribute(new Float32Array(6), 3),
          );
          const line = new THREE.Line(
            lineGeo,
            new THREE.LineBasicMaterial({ color: 0xffe9a8, transparent: true, opacity: 1 }),
          );
          line.visible = false;
          line.frustumCulled = false;
          scene.add(line);
          pool.push({ sprite, line, flashUntil: 0, tracerUntil: 0 });
        }
        return pool;
      })(),
      sniperFx: (() => {
        const pool: ThreeCtx["sniperFx"] = [];
        for (let i = 0; i < SNIPER_FX_POOL_SIZE; i++) {
          const mesh = new THREE.Mesh(
            new THREE.SphereGeometry(SNIPER_BULLET_RADIUS, 8, 6),
            new THREE.MeshBasicMaterial({ color: 0xfff3a0 }),
          );
          mesh.visible = false;
          scene.add(mesh);
          const lineGeo = new THREE.BufferGeometry();
          lineGeo.setAttribute(
            "position",
            new THREE.BufferAttribute(new Float32Array(6), 3),
          );
          const line = new THREE.Line(
            lineGeo,
            new THREE.LineBasicMaterial({ color: 0xffe9a8, transparent: true, opacity: 0.7 }),
          );
          line.visible = false;
          line.frustumCulled = false;
          scene.add(line);
          pool.push({ mesh, line });
        }
        return pool;
      })(),
      glintSprites: new Map(),
    };
    threeRef.current = ctx;
    return ctx;
  }, []);

  // ---- キャラクターの箱型ローポリ人型 ----
  const getOrCreateChar = useCallback((ctx: ThreeCtx, f: FighterState): CharEntry => {
    const existing = ctx.chars.get(f.id);
    if (existing) return existing;
    const { THREE } = ctx;
    const isPlayer = f.id === stateRef.current?.player.id;
    // プレイヤーの色はロッカーで装備中のスキンから取る。読み込み失敗時は従来の固定色。
    let playerShirt = 0x2f6fd0;
    let playerSkinColor = 0xf2c89b;
    let playerPants = 0x1e3a5f;
    // プレイヤーのスキンID（B-A3。顔パラメータを引く用。既定 "default"）。
    let playerSkinId = "default";
    if (isPlayer) {
      try {
        const equipped = getEquippedSkin();
        playerShirt = new THREE.Color(equipped.shirtColor).getHex();
        playerSkinColor = new THREE.Color(equipped.skinColor).getHex();
        playerPants = new THREE.Color(equipped.pantsColor).getHex();
        playerSkinId = equipped.id;
      } catch {
        // フォールバック：従来の固定色のまま
      }
    }
    const color = isPlayer
      ? playerShirt
      : // 味方ボットは味方色（緑系）。敵ボットは従来通り BOT_COLORS から。
        stateRef.current && isTeammate(f, stateRef.current.player)
        ? ALLY_COLOR_HEX
        : new THREE.Color(BOT_COLORS[Math.abs(hashStr(f.id)) % BOT_COLORS.length]).getHex();
    // グライダー／ツルハシの色はロッカーの装備から取る（コスメ班との契約）。
    // プレイヤーのみ装備を読み、ボットは id のハッシュでグライダーを
    // ランダムに選ぶ（2026-11-25 音班 #9：99人全員金色の同じ板をやめる。
    // 色だけでなく形状もバラバラになる）。読み込み失敗時はデフォルト色。
    let gliderCanopy = 0xffd54f;
    let gliderFrame = 0x2f6fd0;
    let gliderShape: GliderShape = "standard";
    let pickaxeHead = 0x9e9e9e;
    let pickaxeHandle = 0x5d4037;
    /** 装備中のツルハシの種類（1102 #10。形状バリエーション用）。 */
    let pickaxeId = "pickaxe-default";
    if (isPlayer) {
      try {
        const g = getEquippedGlider();
        if (g) {
          gliderCanopy = new THREE.Color(g.colors.canopy).getHex();
          gliderFrame = new THREE.Color(g.colors.frame).getHex();
          gliderShape = g.shape;
        }
        const pk = getEquippedPickaxe();
        if (pk) {
          pickaxeHead = new THREE.Color(pk.colors.head).getHex();
          pickaxeHandle = new THREE.Color(pk.colors.handle).getHex();
          pickaxeId = pk.id;
        }
      } catch {
        // フォールバック：デフォルト色のまま
      }
    } else {
      const botGlider = GLIDERS[Math.abs(hashStr(f.id)) % GLIDERS.length];
      if (botGlider) {
        gliderCanopy = new THREE.Color(botGlider.colors.canopy).getHex();
        gliderFrame = new THREE.Color(botGlider.colors.frame).getHex();
        gliderShape = botGlider.shape;
      }
      // ボットのツルハシもグライダーと同じくランダムに選ぶ（2330 #8。
      // 旧実装は else 分岐が無く全99人がデフォルト灰色のT字だった。
      // グライダーと相関しないようハッシュの種を変える）。
      const botPickaxe =
        PICKAXES[Math.abs(hashStr(`${f.id}:pickaxe`)) % PICKAXES.length];
      if (botPickaxe) {
        pickaxeHead = new THREE.Color(botPickaxe.colors.head).getHex();
        pickaxeHandle = new THREE.Color(botPickaxe.colors.handle).getHex();
        pickaxeId = botPickaxe.id;
      }
    }
    const group = new THREE.Group();
    const mat = new THREE.MeshLambertMaterial({ color });
    // ボットの肌色は id ハッシュで3色に振る（B-A3。カタログの3色と同じ）。
    // プレイヤーは装備スキンの肌色。
    const botSkinHex = isPlayer
      ? playerSkinColor
      : new THREE.Color(botSkinColor(f.id)).getHex();
    const skin = new THREE.MeshLambertMaterial({ color: botSkinHex });
    const pants = new THREE.MeshLambertMaterial({ color: isPlayer ? playerPants : 0x333333 });    const box = (w: number, h: number, d: number, m: InstanceType<ThreeModule["Material"]>, x: number, y: number, z: number) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
      mesh.position.set(x, y, z);
      mesh.castShadow = true;
      group.add(mesh);
      return mesh;
    };
    box(0.9, 1.0, 0.5, mat, 0, 1.35, 0); // 胴
    // 2026-12-18 キャラクターの質感アップ：首・肩・ベルト・リュック・髪。
    // 当たり判定・既存の部位の位置は変えない（見た目だけの追加）。
    box(0.24, 0.16, 0.24, skin, 0, 1.9, 0); // 首
    box(0.28, 0.18, 0.34, mat, -0.58, 1.82, 0); // 左肩
    box(0.28, 0.18, 0.34, mat, 0.58, 1.82, 0); // 右肩
    box(0.92, 0.11, 0.52, new THREE.MeshLambertMaterial({ color: 0x1f1f1f }), 0, 0.86, 0); // ベルト
    const packColor = new THREE.Color(color).multiplyScalar(0.62).getHex();
    box(0.52, 0.58, 0.24, new THREE.MeshLambertMaterial({ color: packColor }), 0, 1.4, -0.36); // リュック
    box(0.3, 0.16, 0.1, new THREE.MeshLambertMaterial({ color: packColor }), 0, 1.52, -0.49); // リュックのポケット
    const head = box(0.55, 0.55, 0.55, skin, 0, 2.15, 0); // 頭
    // 髪（頭の上と後ろ）。ボットは id ハッシュで色を4種に振る。
    const hairPalette = [0x2b2118, 0x4e342e, 0xd7b377, 0x6d4c41];
    const hairColor = isPlayer ? 0x2b2118 : hairPalette[Math.abs(hashStr(`${f.id}:hair`)) % hairPalette.length];
    const hairMat = new THREE.MeshLambertMaterial({ color: hairColor });
    const hairTop = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.15, 0.58), hairMat);
    hairTop.position.set(0, 0.3, 0);
    hairTop.castShadow = true;
    head.add(hairTop);
    const hairBack = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.3, 0.13), hairMat);
    hairBack.position.set(0, 0.1, -0.26);
    hairBack.castShadow = true;
    head.add(hairBack);
    const hairSideL = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.22, 0.4), hairMat);
    hairSideL.position.set(-0.26, 0.14, -0.04);
    head.add(hairSideL);
    const hairSideR = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.22, 0.4), hairMat);
    hairSideR.position.set(0.26, 0.14, -0.04);
    head.add(hairSideR);
    // 顔（2026-11-26 Team B＋2330 B-A2／B-A3）：頭の前面に薄く載せるだけ。
    // 頭のサイズ・位置・当たり判定は変えない。プレイヤーは装備スキンの顔、
    // ボットは id ハッシュで決まる顔パターン（8種）＋肌色（3色）。
    head.add(
      buildFortniteFace(THREE, {
        skinColor: botSkinHex,
        params: isPlayer ? faceParamsForSkin(playerSkinId) : faceParamsForBot(f.id),
      }),
    );
    // 麦わら帽子（ワンピースコラボ・チケット2）：ロビーでオンにしたときだけ
    // プレイヤーの頭に付ける。ボットには付けない。
    if (isPlayer) {
      try {
        if (isStrawHatEnabled()) head.add(buildStrawHat(THREE, { headSize: 0.55 }));
      } catch {
        // 読めなければ帽子なし
      }
    }
    const armL = box(0.28, 0.9, 0.28, mat, -0.62, 1.35, 0);
    const armR = box(0.28, 0.9, 0.28, mat, 0.62, 1.35, 0);
    const legL = box(0.32, 0.85, 0.32, pants, -0.22, 0.43, 0);
    const legR = box(0.32, 0.85, 0.32, pants, 0.22, 0.43, 0);
    // 手・靴（B-A4。ロビーの SkinPreview3D は手（肌色）・靴（アクセント色）を
    // 持っているのに試合中のキャラには無かったため、構成を揃える。
    // 腕・脚メッシュの子にするので歩行アニメの回転に追従する。体型の
    // スキンごとのバリエーションまでは作らない）。
    const addHand = (arm: InstanceType<ThreeModule["Mesh"]>) => {
      const hand = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.14, 0.2), skin);
      hand.position.set(0, -0.5, 0);
      hand.castShadow = true;
      arm.add(hand);
    };
    addHand(armL);
    addHand(armR);
    const addShoe = (leg: InstanceType<ThreeModule["Mesh"]>) => {
      const shoe = new THREE.Mesh(
        new THREE.BoxGeometry(0.34, 0.12, 0.46),
        new THREE.MeshLambertMaterial({ color: 0x333333 }),
      );
      shoe.position.set(0, -0.44, 0.06);
      shoe.castShadow = true;
      leg.add(shoe);
    };
    addShoe(legL);
    addShoe(legR);
    // 武器: 手元に小さな箱（武器を持っているスロットのときだけ表示）
    const weapon = box(0.14, 0.14, 1.1, new THREE.MeshLambertMaterial({ color: 0x222222 }), 0.62, 1.1, 0.45);
    // ツルハシ：柄＋ヘッド（武器を持っていないスロット／つるはしスロットのときに表示）。
    // 種類ごとに形を変える（1102 #10）：default＝T字のピッケル／candy＝ハンマー
    // （太い頭）／frost＝斧（斜めの刃＋反対側の突起）／golden＝両刃ピッケル。
    const pickaxe = new THREE.Group();
    const pkHandle = new THREE.Mesh(
      new THREE.BoxGeometry(0.12, 0.9, 0.12),
      new THREE.MeshLambertMaterial({ color: pickaxeHandle }),
    );
    pickaxe.add(pkHandle);
    const pkHeadMat = new THREE.MeshLambertMaterial({ color: pickaxeHead });
    if (pickaxeId === "pickaxe-candy") {
      const head = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.34, 0.34), pkHeadMat);
      head.position.y = 0.45;
      pickaxe.add(head);
    } else if (pickaxeId === "pickaxe-frost") {
      const blade = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.4, 0.08), pkHeadMat);
      blade.position.set(0.28, 0.42, 0);
      blade.rotation.z = -0.5;
      pickaxe.add(blade);
      const back = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.14, 0.1), pkHeadMat);
      back.position.set(-0.3, 0.45, 0);
      pickaxe.add(back);
    } else if (pickaxeId === "pickaxe-golden") {
      const spikeL = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.12, 0.12), pkHeadMat);
      spikeL.position.set(-0.2, 0.48, 0);
      spikeL.rotation.z = 0.5;
      pickaxe.add(spikeL);
      const spikeR = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.12, 0.12), pkHeadMat);
      spikeR.position.set(0.2, 0.48, 0);
      spikeR.rotation.z = -0.5;
      pickaxe.add(spikeR);
    } else if (pickaxeId === "pickaxe-ember") {
      // エンバーハンマー：太いハンマーヘッド＋先端のトゲ。
      const head = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.36, 0.36), pkHeadMat);
      head.position.y = 0.45;
      pickaxe.add(head);
      const tip = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.3, 0.14), pkHeadMat);
      tip.position.set(0.3, 0.5, 0);
      tip.rotation.z = -0.5;
      pickaxe.add(tip);
    } else if (pickaxeId === "pickaxe-galaxy") {
      // ギャラクシーピッケル：両側の斜め刃＋頂点の星。
      for (const side of [-1, 1] as const) {
        const blade = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.1, 0.1), pkHeadMat);
        blade.position.set(0.26 * side, 0.48, 0);
        blade.rotation.z = 0.6 * side;
        pickaxe.add(blade);
      }
      const star = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.16, 0.16), pkHeadMat);
      star.position.y = 0.62;
      star.rotation.y = Math.PI / 4;
      pickaxe.add(star);
    } else if (pickaxeId === "pickaxe-mint") {
      // ミントピッケル：片側だけの湾曲した刃。
      const blade = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.12, 0.1), pkHeadMat);
      blade.position.set(0.3, 0.46, 0);
      blade.rotation.z = -0.35;
      pickaxe.add(blade);
    } else if (pickaxeId === "pickaxe-rainbow") {
      // レインボーピッケル：赤・黄・青の3色セグメントのT字ヘッド。
      const segColors = [0xff5252, 0xffd54f, 0x448aff];
      segColors.forEach((c, i) => {
        const seg = new THREE.Mesh(
          new THREE.BoxGeometry(0.24, 0.14, 0.14),
          new THREE.MeshLambertMaterial({ color: c }),
        );
        seg.position.set(-0.24 + i * 0.24, 0.45, 0);
        pickaxe.add(seg);
      });
    } else {
      const pkHead = new THREE.Mesh(
        new THREE.BoxGeometry(0.7, 0.14, 0.14),
        pkHeadMat,
      );
      pkHead.position.y = 0.45;
      pickaxe.add(pkHead);
    }
    pickaxe.position.set(0.62, 1.1, 0.45);
    pickaxe.visible = false;
    group.add(pickaxe);
    // グライダー：種類ごとに異なるジオメトリ（2026-11-25 音班 #7。
    // 降下中のみ表示）。standard＝平板＋枠／wing＝左右に傾けた翼2枚／
    // umbrella＝円錐の傘＋リブ／surfboard＝細長い板＋フィン。
    const glider = new THREE.Group();
    const canopyMat = new THREE.MeshLambertMaterial({ color: gliderCanopy });
    const frameMat = new THREE.MeshLambertMaterial({ color: gliderFrame });
    if (gliderShape === "wing") {
      for (const side of [-1, 1] as const) {
        const wing = new THREE.Mesh(new THREE.BoxGeometry(1.25, 0.05, 0.95), canopyMat);
        wing.position.set(0.68 * side, 0.08, -0.1);
        wing.rotation.z = -0.28 * side;
        glider.add(wing);
        const tip = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.06, 0.7), frameMat);
        tip.position.set(1.28 * side, 0.24, -0.1);
        tip.rotation.z = -0.28 * side;
        glider.add(tip);
      }
      const body = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.08, 1.1), frameMat);
      glider.add(body);
    } else if (gliderShape === "umbrella") {
      const canopy = new THREE.Mesh(new THREE.ConeGeometry(1.25, 0.5, 8), canopyMat);
      canopy.position.y = 0.22;
      glider.add(canopy);
      for (let i = 0; i < 4; i++) {
        const rib = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.06, 2.3), frameMat);
        rib.position.y = 0.05;
        rib.rotation.y = (i * Math.PI) / 4;
        glider.add(rib);
      }
      const pole = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.5, 0.1), frameMat);
      pole.position.y = -0.15;
      glider.add(pole);
    } else if (gliderShape === "surfboard") {
      const board = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.06, 2.5), canopyMat);
      glider.add(board);
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.07, 2.52), frameMat);
      glider.add(stripe);
      const fin = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.3, 0.4), frameMat);
      fin.position.set(0, -0.15, -1.0);
      glider.add(fin);
    } else {
      const plate = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.06, 1.4), canopyMat);
      glider.add(plate);
      const gliderFrameMesh = new THREE.Mesh(
        new THREE.BoxGeometry(0.18, 0.08, 1.42),
        frameMat,
      );
      glider.add(gliderFrameMesh);
    }
    glider.position.set(0, 2.6, -0.2);
    glider.visible = false;
    group.add(glider);
    // 味方ボットの頭上ネームプレート（名前＋HPバー）。Canvas テクスチャの
    // スプライトを頭上に付け、HP は HUD スナップショット（約10Hz）で描き直す。
    // グループの子なのでキャラと一緒に動き、死亡時はグループごと非表示になる。
    let nameplate: CharEntry["nameplate"];
    if (!isPlayer && stateRef.current && isTeammate(f, stateRef.current.player)) {
      const canvas = document.createElement("canvas");
      canvas.width = 256;
      canvas.height = 64;
      const nctx = canvas.getContext("2d");
      const texture = new THREE.CanvasTexture(canvas);
      const sprite = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false }),
      );
      sprite.scale.set(3.2, 0.8, 1);
      sprite.position.set(0, 3.1, 0);
      group.add(sprite);
      nameplate = { canvas, ctx: nctx, texture, sprite };
    }
    ctx.scene.add(group);
    // コントレイル（0502 #2）：降下中の軌跡用ライン。ワールド座標で
    // 保持するため group ではなく scene に直接追加する。プレイヤーは
    // ロッカー装備、ボットは id のハッシュで決定的に選ぶ（グライダーと同じ流儀）。
    let contrailDef: ContrailDef | null = null;
    try {
      contrailDef = isPlayer ? getEquippedContrail() : contrailForBot(f.id);
    } catch {
      contrailDef = null;
    }
    const contrailGeo = new THREE.BufferGeometry();
    contrailGeo.setAttribute(
      "position",
      new THREE.BufferAttribute(new Float32Array(CONTRAIL_TRAIL_MAX_POINTS * 3), 3),
    );
    contrailGeo.setAttribute(
      "color",
      new THREE.BufferAttribute(new Float32Array(CONTRAIL_TRAIL_MAX_POINTS * 3), 3),
    );
    contrailGeo.setDrawRange(0, 0);
    const contrailLine = new THREE.Line(
      contrailGeo,
      new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.85 }),
    );
    contrailLine.visible = false;
    contrailLine.frustumCulled = false;
    ctx.scene.add(contrailLine);
    const entry: CharEntry = {
      group,
      armL,
      armR,
      legL,
      legR,
      glider,
      weapon,
      pickaxe,
      nameplate,
      contrail: { line: contrailLine, points: [], def: contrailDef, tick: 0 },
    };
    ctx.chars.set(f.id, entry);
    ctx.charPrev.set(f.id, { ...f.pos });
    ctx.charSpeed.set(f.id, 0);
    return entry;
  }, []);

  // ---- ゲーム開始 ----
  // mode を省略したら前回と同じモードで再開する（「もう一度プレイ」用）。
  const startGame = useCallback(async (mode?: GameMode) => {
    try {
      initAudio();
      // 音量設定をオーディオへ反映する（#18）。
      setVolumes(settingsRef.current.volume);
      // 音質設定をオーディオへ反映する（2330 #13・Low は4声・残響なし）。
      setSoundQuality(settingsRef.current.soundQuality);
      // 前の試合のループ音（勝利BGM・エモート音楽・風）を止める。
      stopAllAudioLoops();
    } catch {
      // 音班の実装待ちでも続行
    }
    // エモート・足音の状態をリセットする。
    activeEmoteRef.current = null;
    prevPhaseRef.current = null;
    musicPausedByHiddenRef.current = false;
    emoteWheelOpenRef.current = false;
    setEmoteWheelOpenState(false);
    footstepAccRef.current = new Map();
    // ボットのエモート音楽・スプレーの状態をリセットする（0502 #1/#3）。
    botEmoteOneShotPlayedRef.current = new Map();
    botEmoteMusicPlayingRef.current = new Set();
    clearSprays();
    clearToys();
    // 前の試合の投げた回復アイテムのメッシュも消す（1102 #6）。
    try {
      const ctx0 = threeRef.current;
      if (ctx0) {
        for (const mesh of thrownHealMeshesRef.current.values()) {
          ctx0.scene.remove(mesh);
          mesh.geometry.dispose();
          (mesh.material as InstanceType<ThreeModule["Material"]>).dispose();
        }
      }
    } catch {
      // メッシュ破棄の失敗は試合開始を妨げない
    }
    thrownHealMeshesRef.current.clear();
    try {
      const ctx0 = threeRef.current;
      if (ctx0) {
        for (const mesh of shieldKegMeshesRef.current.values()) {
          ctx0.scene.remove(mesh);
          mesh.geometry.dispose();
          (mesh.material as InstanceType<ThreeModule["Material"]>).dispose();
        }
      }
    } catch {
      // メッシュ破棄の失敗は試合開始を妨げない
    }
    shieldKegMeshesRef.current.clear();
    if (healArcLineRef.current) healArcLineRef.current.visible = false;
    if (healArcMarkerRef.current) healArcMarkerRef.current.visible = false;
    const gameMode: GameMode = mode ?? modeRef.current;
    modeRef.current = gameMode;
    // オンライン 1v1 以外の試合を始めるのに、前のオンライン部屋が
    // 残っていたら抜ける（サーバー側の不戦勝・幽霊部屋を防ぐ）。
    // 1v1 オンラインのときは playFromLobby がセッションを入れてある。
    if (gameMode !== "duel" && onlineSessionRef.current) {
      try {
        leaveOnlineRoom();
      } catch {
        // 退出の失敗は試合開始を妨げない
      }
      onlineSessionRef.current = null;
      onlineSnapRef.current = null;
      setOnlineHud({ active: false, peerName: null, code: null, waiting: false, notice: null });
    }
    // チーム人数は br / zeroBuild のときだけ createGame に渡す
    // （duel / creative は渡さない。Plan A・エンジン班が createGame で
    // teamSize に応じて味方ボットを作る前提）。
    const state = createGame(Date.now(), {
      mode: gameMode,
      duel: gameMode === "duel" ? duelOptsRef.current : undefined,
      teamSize:
        gameMode === "br" || gameMode === "zeroBuild" || gameMode === "reload" ? teamSizeRef.current : undefined,
    });
    stateRef.current = state;
    resultSavedRef.current = false;
    // A-11：バスドライバーへの感謝は1試合（1回のバス搭乗）につき1回きり。
    // 新しい試合でリセットする。
    thankedBusDriverRef.current = false;
    setBusThanks(null);
    notifiedQuestIdsRef.current = new Set();
    questPreviewSigRef.current = "";
    openedChestIdsRef.current = new Set();
    // L-35 サイドキック：装備をマッチ開始時に1回だけ読む（フレーム毎の
    // localStorage 読みはしない）。未装備なら def=null で表示しない。
    sidekickRef.current.def = loadEquippedSidekickDef();
    sidekickRef.current.placed = false;
    setMatchRewards(null);
    setCompeteScores([]);
    yawRef.current = Math.PI;
    pitchRef.current = -0.15;
    aimingRef.current = false;
    keysRef.current.clear();
    firingRef.current = false;
    // ダッシュトグルは試合開始時に解除する（0702 #3。前試合の状態を持ち越さない）。
    sprintToggleRef.current = false;
    // クリエの島設定を保存値から読み直す（前回の変更を次の島にも反映する）。
    if (gameMode === "creative") {
      const loaded = loadCreativeSettings();
      creativeSettingsRef.current = loaded;
      setCreativeSettingsState(loaded);
      creativeSavedSigRef.current = islandSignature(state.pieces);
      setCreativePanelOpen(false);
      setCreativeExitConfirm(false);
      setCreativeExitNotice(null);
      refreshCreativeSlots();
    }
    // 前の試合の残りパルス（Q/R 等）が新ゲームの1フレーム目で誤爆しないようにする。
    const pulses0 = pulsesRef.current;
    pulses0.reload = false;
    pulses0.toggleBuild = false;
    pulses0.buildPiece = null;
    pulses0.buildMaterial = null;
    pulses0.placeBuild = false;
    pulses0.harvest = false;
    pulses0.useHeal = false;
    pulses0.crouchToggle = false;
    pulses0.toggleEdit = false;
    pulses0.confirmEdit = false;
    pulses0.flyToggle = false;
    pulses0.deletePiece = false;
    pulses0.pickupWeapon = false;
    pulses0.dropWeapon = false;
    pulses0.slot = 0;
    // 前の試合で開いたままのインベントリを閉じる（1502項目8）。
    inventoryOpenRef.current = false;
    setInventoryOpen(false);
    setInventorySelected(null);
    try {
      await buildScene(state);
    } catch {
      // three の読み込み失敗時は HUD だけでも出す（ロビーに戻す）
      setScreen("lobby");
      return;
    }
    // クリエはバスなし：島の中心に直接出現し、すぐ playing にする。
    // それ以外は従来通りバスから開始する。
    if (gameMode === "creative") {
      state.phase = "playing";
      setHud(emptySnap());
      setScreen("playing");
      setTimeout(() => {
        const el = mountRef.current;
        if (el && document.pointerLockElement !== el) {
          requestGamePointerLock(el, settingsRef.current.rawInput);
        }
      }, 50);
      return;
    }
    // 1v1：バスなしでアリーナ直行（バリア＋3秒カウントダウンから開始）。
    // クリエと同様にすぐ playing にする（バス画面は出さない）。
    if (gameMode === "duel") {
      const online = onlineSessionRef.current;
      if (online) {
        // オンライン 1v1（Plan B・サーバー権威）：ローカルの startDuel は
        // 回さない。カウントダウン・体力・スコアはすべてサーバーが決め、
        // スナップショットで届く。両者 ready 後にサーバーが開始する。
        // 待機中はカウントダウン表示を出さない（0 のまま・HUD は待機バナー）。
        if (state.duel) {
          state.duel.phase = "countdown";
          state.duel.countdownLeft = 0;
          state.duel.firstTo = online.firstTo as DuelFirstTo;
          state.duel.playerScore = 0;
          state.duel.rivalScore = 0;
        }
        // 相手枠（bots[0]）はボットではなく人間。名前が決まっていれば入れる。
        const peer = state.bots[0];
        if (peer) {
          peer.isBot = false;
          peer.name = online.peerName ?? "相手";
        }
        onlineSnapRef.current = null;
        onlineLastSeqRef.current = -1;
        onlineLastInputAtRef.current = -Infinity;
        onlineInputBufferRef.current.clear();
        setOnlineHud({
          active: true,
          peerName: online.peerName,
          code: online.code,
          waiting: true,
          notice: null,
        });
        setHud(emptySnap());
        setScreen("playing");
        try {
          sendOnlineReady();
        } catch {
          // 準備完了の送信失敗は、相手の ready 待ちのままになる
          // （ソケット再接続時に fortniteOnlineNet が再参加する）。
        }
        setTimeout(() => {
          const el = mountRef.current;
          if (el && document.pointerLockElement !== el) {
            requestGamePointerLock(el, settingsRef.current.rawInput);
          }
        }, 50);
        return;
      }
      try {
        startDuel(state);
      } catch {
        // エンジン班の実装待ちでも画面は出す
      }
      setHud(emptySnap());
      setScreen("playing");
      setTimeout(() => {
        const el = mountRef.current;
        if (el && document.pointerLockElement !== el) {
          requestGamePointerLock(el, settingsRef.current.rawInput);
        }
      }, 50);
      return;
    }
    try {
      startBus(state);
      {
        // バス視点の初期角度：船首の前方右寄り・斜め上（以後は自由に回せる）。
        const h0 = Math.atan2(
          state.world.busTo.x - state.world.busFrom.x,
          state.world.busTo.z - state.world.busFrom.z,
        );
        yawRef.current = h0 + 0.5;
        pitchRef.current = -0.3;
      }
      // バスエンジン音（2330 #18）：出発時から飛行中（25秒）ずっと鳴る
      // ループ。降下・試合終了時に止まる（メインループの駆動で止める）。
      startBusEngine();
      // バトルバスのホーン（0502 #12）：バス出発の合図に1回だけ鳴らす。
      playSound("bus-horn");
    } catch {
      // エンジン班の実装待ちでもバス画面は出す
    }
    setHud(emptySnap());
    setScreen("bus");
    // バス画面でクリックしたらポインターロックを取る
    setTimeout(() => {
      const el = mountRef.current;
      if (el && document.pointerLockElement !== el) {
        requestGamePointerLock(el, settingsRef.current.rawInput);
      }
    }, 50);
  }, [buildScene, setScreen, refreshCreativeSlots]);

  // ロビーからのプレイ開始。モード文字列（br / zeroBuild / creative / duel）を
  // そのまま startGame に渡す。1v1 の設定（先取・ライバルLv・サイフォン）は
  // duelOptsRef に、チーム人数は teamSizeRef に保持し、startGame が
  // createGame に渡す（br / zeroBuild のときだけ）。
  // 第4引数 onlineSession：オンライン 1v1 の部屋（ロビーで作成／参加済み）。
  // 渡されたらオンライン試合、渡されなければ前のオンライン部屋が残って
  // いても抜けてからオフライン試合を始める。
  const playFromLobby = useCallback(
    (mode: GameMode, duelOpts?: DuelOptions, teamSize?: TeamSize, onlineSession?: FortniteOnlineSession | null) => {
      if (duelOpts) duelOptsRef.current = duelOpts;
      if (teamSize !== undefined && (mode === "br" || mode === "zeroBuild" || mode === "reload")) {
        teamSizeRef.current = teamSize;
      }
      if (onlineSession) {
        onlineSessionRef.current = onlineSession;
      } else if (onlineSessionRef.current) {
        try {
          leaveOnlineRoom();
        } catch {
          // 退出の失敗は試合開始を妨げない
        }
        onlineSessionRef.current = null;
        onlineSnapRef.current = null;
        setOnlineHud({ active: false, peerName: null, code: null, waiting: false, notice: null });
      }
      void startGame(mode);
    },
    [startGame],
  );

  const endToResult = useCallback(
    (state: GameState) => {
      const won = state.winnerId === state.player.id;
      const placement = state.stats.placement || aliveCount(state);
      const kills = state.stats.kills;
      const survivalTime = state.stats.survivalTime;
      // 宝箱の開封数（報酬計算用。試合終了時にまとめて付与する）。
      const chestsOpened = state.stats.chestsOpened ?? 0;
      // チームキル（Plan A）：味方ボットのキル数の合計。チーム戦のときだけ表示する。
      const teamKills = getAllies(state).reduce((n, a) => n + a.kills, 0);
      // パーティアシスト（1902 #3）：味方ボットの与ダメージの合計。
      // ソロでは味方がいないため 0。クエスト側でアシスト対象の
      // クエストにだけ加算する。
      const teamDamage = getAllies(state).reduce(
        (n, a) => n + (a.damageDealt ?? 0),
        0,
      );
      setEndStats({
        kills,
        placement,
        survivalTime,
        chestsOpened,
        teamKills,
        teamSize: state.teamSize ?? 1,
        duelScore: state.duel
          ? { player: state.duel.playerScore, rival: state.duel.rivalScore }
          : null,
      });
      if (!resultSavedRef.current) {
        resultSavedRef.current = true;
        try {
          // #3 (2026-11-27): Fortnite の勝敗をハブ戦績・ランキング・実績・
          // デイリーに報告する。resultSavedRef ガードの内側なので1試合1回だけ。
          reportGameResult("fortnite", won ? "win" : "lose");
        } catch {
          /* 報告の失敗は結果画面を妨げない */
        }
        try {
          // 通算戦績の保存はエンジン側（handleDeath / 勝利判定）が行う。
          // ここで saveMatchResult も呼ぶと1試合で2回保存され
          // matches/wins/kills が2倍に計上される（2026-11-24 修正）。
          // ここでは保存済みの戦績を読み直して表示だけ更新する。
          setSavedStats(loadSavedStats());
        } catch {
          // エンジン班の実装待ち
        }
        try {
          // 1v1：BR の報酬式は使わず、勝利時の固定額のみ（XP +2,000・Vコイン +10。
          // 設計書項目5。敗北時は報酬なし）。クエストも 1v1 で進む
          // （2302 #3：本家はどのモードでもクエストが進む。
          // 宝箱は 1v1 に無いため chestXp は 0 のまま）。
          if (state.mode === "duel") {
            const xp = won ? DUEL_WIN_XP : 0;
            const vcoins = won ? DUEL_WIN_VCOINS : 0;
            const beforeTier = getBattlePassProgress().tier;
            const completedQuests = applyMatchToQuests({
              kills,
              damageDealt: state.stats.damageDealt,
              placement: 0,
              survivalTime,
              distanceTraveled: state.stats.distanceTraveled ?? 0,
              // パーティアシスト（1902 #3）：1v1 には味方ボットがいないため
              // 0（teamKills / teamDamage はソロ・デュエルでは 0 になる）。
              teammateKills: teamKills,
              teammateDamageDealt: teamDamage,
            });
            const questXp = completedQuests.reduce((n, q) => n + q.xp, 0);
            if (xp > 0) addBattlePassXP(xp);
            if (vcoins > 0) addVCoins(vcoins);
            const afterTier = getBattlePassProgress().tier;
            // 1502 #7：ティアアップがあれば結果画面でファンファーレを鳴らす
            // （方式(a)：XP は試合終了時にまとめて付与されるため、試合中の
            // レベルアップ音は無い。ファンファーレはここで1回だけ）。
            if (afterTier > beforeTier) playSound("level-up-fanfare");
            setMatchRewards({
              xp: xp + questXp,
              vcoins,
              tierUps: Math.max(0, afterTier - beforeTier),
              newRewards: [],
              completedQuests,
              breakdown: {
                match: xp,
                combat: 0,
                survival: 0,
                chests: 0,
                quests: questXp,
                total: xp + questXp,
              },
            });
          } else {
            // 試合報酬（XP・Vコイン・クエスト・宝箱）はこのガードの内側でのみ
            // 付与する。宝箱分も applyMatchResult の中でまとめて扱う（2302 #8）。
            const rewards = applyMatchResult({
              won,
              kills,
              placement,
              damageDealt: state.stats.damageDealt,
              survivalTime,
              distanceTraveled: state.stats.distanceTraveled ?? 0,
              chestsOpened,
              // 裏技 F2：隠し宝箱の開封数（Vコイン+100/個。1試合1個まで）。
              secretChestsOpened: state.stats.secretChestsOpened ?? 0,
              // パーティアシスト（1902 #3）：味方ボットのキル・ダメージ。
              // アシスト対象のクエストにだけ加算される。
              teammateKills: teamKills,
              teammateDamageDealt: teamDamage,
            });
            setMatchRewards(rewards);
            // 1502 #7：ティアアップがあれば結果画面でファンファーレを鳴らす
            // （方式(a)。デュエル分岐と同様、試合中のレベルアップ音は無い）。
            if (rewards.tierUps > 0) playSound("level-up-fanfare");
          }
          // 0902 #11：参加登録済みで開催中の大会があれば、この試合の結果を
          // 大会スコアとして記録する（1v1大会は placement 0 で記録される）。
          // resultSavedRef ガードの内側なので1試合1回だけ記録される。
          // 記録の失敗は結果画面を妨げない。
          try {
            const recorded = recordMatchToLiveCompeteEvents({
              kills,
              placement: state.mode === "duel" ? 0 : placement,
              survivalTime,
              mode: state.mode,
            });
            setCompeteScores(recorded);
          } catch {
            setCompeteScores([]);
          }
        } catch {
          // 報酬付与の失敗は結果画面を妨げない
        }
      }
      try {
        if (won) {
          // ビクトリーロイヤルのセレブレーション音楽（2330 #14 Moments）：
          // 勝利ファンファーレ（約4.7秒）のあと、装備中のロビーBGMを流す
          // （ロビーに戻る・次の試合開始時に止まる）。
          startVictoryCelebration();
        }
      } catch {
        // 音班の実装待ち
      }
      try {
        // 試合終了時にエモート・風ループを止める（勝利BGMだけ残す）。
        activeEmoteRef.current = null;
        stopEmoteMusic();
        stopAllBotEmoteMusic();
        stopGliderWind();
        stopStormWind();
      } catch {
        // 音班の実装待ちでも続行
      }
      if (document.pointerLockElement) document.exitPointerLock();
      setScreen(won ? "victory" : "defeat");
      // 勝利したら装備中のエモートでその場で踊り始める（2330 #7。
      // 上のクリアで止めたあとに開始するため、勝利画面でキャラが踊った
      // 状態になる。Bキーでホイールを開けば別のエモートに変えられる）。
      if (won) {
        try {
          startEmote(getEquippedEmoteId());
        } catch {
          // エモートの開始失敗は勝利画面を妨げない
        }
      }
    },
    [setScreen, startEmote],
  );

  // ---- メインループ ----
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    const framePacer = new FortniteFramePacer();
    let disposed = false;
    // K-77＋E-41：ゲームパッドのエモートホイール操作。playing/bus の
    // 入力組立と victory の視点専用ブロックの両方から毎フレーム呼ぶ。
    // D-pad 下（button 13）の長押し（300ms）でホイールを開く（本家：
    // D-pad 下を長押しでエモートホイールを開く。bus では Bキーと同じく
    // 開かない）。ホイールが開いている間は D-pad 左右（button 14/15）
    // で枠を選び、A（button 0）で決定、B（button 1）で閉じる。
    // padWheelPrevRef はメインの gamepadPrevRef とは別（勝利画面でも使う）。
    const pollPadEmoteWheel = (pad: Gamepad, now: number) => {
      const b = (i: number) =>
        (pad.buttons[i]?.pressed ?? false) || (pad.buttons[i]?.value ?? 0) > 0.3;
      const prev = padWheelPrevRef.current;
      // ホイールが開いている間：左右で選択・Aで決定・Bで閉じる。
      if (emoteWheelOpenRef.current) {
        // D-pad 下の長押しフラグは離したらリセットする（次に開くときのため）。
        if (!b(13)) {
          dpadDownHoldStartRef.current = 0;
          dpadDownWheelOpenedRef.current = false;
        }
        if (b(14) && !prev[14]) {
          const next = emoteWheelPadIndexRef.current <= 0 ? 7 : emoteWheelPadIndexRef.current - 1;
          emoteWheelPadIndexRef.current = next;
          setEmoteWheelPadIndexState(next);
        }
        if (b(15) && !prev[15]) {
          const next =
            emoteWheelPadIndexRef.current < 0 ? 0 : (emoteWheelPadIndexRef.current + 1) % 8;
          emoteWheelPadIndexRef.current = next;
          setEmoteWheelPadIndexState(next);
        }
        if (b(0) && !prev[0]) {
          // 未選択のまま A を押したらまず 1枠目を光らせるだけにする。
          if (emoteWheelPadIndexRef.current < 0) {
            emoteWheelPadIndexRef.current = 0;
            setEmoteWheelPadIndexState(0);
          } else {
            const mimicEmoteId =
              nearestDancingBot(stateRef.current, 15, false, "nonGroup")?.emoteId ?? null;
            const wheel =
              emoteWheelPageRef.current === 0
                ? getEmoteWheel(undefined, mimicEmoteId)
                : getFavoriteWheel();
            const id = wheel[emoteWheelPadIndexRef.current];
            if (id) {
              closeEmoteWheel();
              startEmote(id);
            }
          }
        }
        if (b(1) && !prev[1]) closeEmoteWheel();
        writePadPrev(padWheelPrevRef, pad);
        return;
      }
      // ホイールが閉じている間：D-pad 下の長押しで開く（playing/victory のみ）。
      if (screenRef.current === "playing" || screenRef.current === "victory") {
        if (b(13)) {
          if (dpadDownWheelOpenedRef.current) {
            // 開いたまま押し続けても再発火しない
          } else if (dpadDownHoldStartRef.current === 0) {
            dpadDownHoldStartRef.current = now;
          } else if (now - dpadDownHoldStartRef.current >= DPAD_EMOTE_HOLD_MS) {
            openEmoteWheel();
            if (emoteWheelOpenRef.current) {
              dpadDownWheelOpenedRef.current = true;
              emoteWheelPadIndexRef.current = 0;
              setEmoteWheelPadIndexState(0);
            }
            dpadDownHoldStartRef.current = 0;
          }
        } else {
          dpadDownHoldStartRef.current = 0;
          dpadDownWheelOpenedRef.current = false;
        }
      }
      writePadPrev(padWheelPrevRef, pad);
    };
    const loop = (now: number) => {
      if (disposed) return;
      raf = requestAnimationFrame(loop);
      // FPS 上限は描画だけに適用する。入力・物理・通信は RAF ごとに更新。
      const rawDt = Math.max(0, now - last) / 1000;
      last = now;
      const dt = Math.min(rawDt, 0.05); // dt は 0.05 秒でクランプ
      const state = stateRef.current;
      const ctx = threeRef.current;
      const scr = screenRef.current;
      if (!state || !ctx) return;
      const { THREE } = ctx;
      // オンライン 1v1（Plan B）かどうか。オンライン中はローカルの
      // updateGame を回さず、入力送信＋スナップショット適用だけを行う。
      const onlineSession = onlineSessionRef.current;
      const isOnlineDuel = onlineSession !== null && state.mode === "duel";

      // 入力を組み立てる（プレイヤーのみ。ボットはエンジンが埋める）
      const keys = keysRef.current;
      const p = state.player;
      // クリエのピース上限：置こうとしたのに増えなかったら「これ以上置けません」。
      // updateGame の前に置く前の数と設置パルスを控えておく。
      let creativePlaceAttempt = false;
      let creativePiecesBefore = 0;
      if (scr === "playing" || scr === "bus") {
        const sk = settingsRef.current.keys;
        // A-14：主・副のどちらかが押されていればそのアクションが押された扱い。
        const held = (id: FortniteActionId): boolean => {
          const b = sk[id];
          return keys.has(b.primary) || (b.secondary != null && keys.has(b.secondary));
        };
        let fwd = 0;
        let strafe = 0;
        if (held("moveForward")) fwd += 1;
        if (held("moveBack")) fwd -= 1;
        if (held("moveRight")) strafe += 1;
        if (held("moveLeft")) strafe -= 1;
        // ---- ゲームパッド（1102 #2）----
        // 左スティック＝移動、右スティック＝視点、RT＝発射、LT＝照準、
        // A＝ジャンプ、L3＝ダッシュ、B＝しゃがみ、X＝リロード、Y＝建築切替、
        // LB/RB＝武器切替（つるはし含む6スロット）、Back＝オートラン。
        // デッドゾーン 0.18、視点は最大 2.2rad/秒。
        let padMoveX0 = 0;
        let padMoveZ0 = 0;
        let padJump = false;
        let padSprint = false;
        try {
          const pads = navigator.getGamepads ? navigator.getGamepads() : [];
          let pad: Gamepad | null = null;
          for (const g of pads) {
            if (g && g.connected) {
              pad = g;
              break;
            }
          }
          if (pad) {
            // A-16：デッドゾーンは左・右スティック別（既定 0.06／0.10）。
            // 従来は 0.18 固定で左右共通だった。
            const s = settingsRef.current;
            const dzMove = (v: number) => (Math.abs(v) < s.padDeadzoneLeft ? 0 : v);
            const dzLook = (v: number) => (Math.abs(v) < s.padDeadzoneRight ? 0 : v);
            padMoveX0 = dzMove(pad.axes[0] ?? 0);
            padMoveZ0 = -dzMove(pad.axes[1] ?? 0);
            const lookX = dzLook(pad.axes[2] ?? 0);
            const lookY = dzLook(pad.axes[3] ?? 0);
            // A-16：視点速度は 2.2rad/秒 × padLookSens × ADS/スコープ倍率。
            // 従来は 2.2 固定で感度・ADS倍率を一切無視していた。
            // 照準状態はこの時点では前フレームの値を使う（LT の判定は直後）。
            const scopedNow = isScopedWeapon(currentWeaponDef(stateRef.current));
            const padLookSpeed = padLookSpeedRadPerSec(
              s,
              (pad?.buttons[6]?.pressed ?? false) || padAimingRef.current,
              scopedNow,
            );
            yawRef.current -= lookX * padLookSpeed * dt;
            pitchRef.current = Math.max(
              -PITCH_LIMIT,
              Math.min(PITCH_LIMIT, pitchRef.current - lookY * padLookSpeed * dt),
            );
            const b = (i: number) =>
              (pad?.buttons[i]?.pressed ?? false) || (pad?.buttons[i]?.value ?? 0) > 0.3;
            const prev = gamepadPrevRef.current;
            padFiringRef.current = b(7);
            // 照準（2102 #2）：トグル方式なら LT の立上りで反転、ホールド方式（既定）なら押下中だけ。
            if (settingsRef.current.toggleTargeting) {
              if (b(6) && !prev[6]) padAimToggleRef.current = !padAimToggleRef.current;
              padAimingRef.current = padAimToggleRef.current;
            } else {
              padAimingRef.current = b(6);
            }
            // しゃがみ（2102 #2）：Bボタンの押下状態はホールド方式用に覚える。
            // トグル方式のときだけ立上りで crouchToggle パルスを送る。
            padCrouchHeldRef.current = b(1);
            padJump = b(0);
            padSprint = b(10);
            if (settingsRef.current.toggleCrouch && b(1) && !prev[1]) pulsesRef.current.crouchToggle = true;
            if (b(3) && !prev[3]) pulsesRef.current.toggleBuild = true;
            // 建築モード中のパッド操作（2026-12-07 Team C。コントローラーでも
            // 建築できるようにする。LB/RB は本家と同じくピース切替、X は
            // エディット、右スティック押し込みは回転、十字キー左右は素材切替）。
            // 建築モードでないときは従来通り X＝リロード・LB/RB＝武器切替。
            if (p.buildMode && !p.editing) {
              // K-13 プリエディット（パッド）：開いている間は X＝確定・B＝取消・
              // 十字キーでカーソル移動・A でタイル選択。閉じている間の X は、
              // 目の前に設置済みピースが無く Disable Pre-Edit がオフなら
              // プリエディットを開き、あるなら従来の設置済み編集。
              if (preEditOpenRef.current) {
                const cols = p.selectedPiece === "roof" ? 2 : 3;
                const count = cols === 2 ? 4 : 9;
                const cur = preEditCursorRef.current;
                const movePreEditCursor = (dRow: number, dCol: number) => {
                  const r = Math.floor(cur / cols) + dRow;
                  const c = (cur % cols) + dCol;
                  if (r < 0 || c < 0 || r >= count / cols || c >= cols) return;
                  preEditCursorRef.current = r * cols + c;
                };
                if (b(12) && !prev[12]) movePreEditCursor(-1, 0);
                if (b(13) && !prev[13]) movePreEditCursor(1, 0);
                if (b(14) && !prev[14]) movePreEditCursor(0, -1);
                if (b(15) && !prev[15]) movePreEditCursor(0, 1);
                if (b(0) && !prev[0]) togglePreEditTile(preEditCursorRef.current);
                if (b(2) && !prev[2]) confirmPreEdit();
                if (b(1) && !prev[1]) closePreEdit();
                padJump = false;
              } else if (b(2) && !prev[2]) {
                if (
                  !settingsRef.current.disablePreEdit &&
                  !findEditTargetAny(state, p) && !findStairFlipTarget(state, p)
                ) {
                  openPreEdit();
                } else {
                  pulsesRef.current.toggleEdit = true;
                }
              }
              if (b(11) && !prev[11]) pulsesRef.current.rotateBuild = true;
              if (b(4) && !prev[4]) {
                const i = PIECE_KEYS.indexOf(p.selectedPiece);
                pulsesRef.current.buildPiece = PIECE_KEYS[(i + PIECE_KEYS.length - 1) % PIECE_KEYS.length];
              }
              if (b(5) && !prev[5]) {
                const i = PIECE_KEYS.indexOf(p.selectedPiece);
                pulsesRef.current.buildPiece = PIECE_KEYS[(i + 1) % PIECE_KEYS.length];
              }
              if (!emoteWheelOpenRef.current && !preEditOpenRef.current) {
                if (b(14) && !prev[14]) {
                  const i = MATERIAL_KEYS.indexOf(p.selectedMaterial ?? "wood");
                  pulsesRef.current.buildMaterial = MATERIAL_KEYS[(i + MATERIAL_KEYS.length - 1) % MATERIAL_KEYS.length];
                }
                if (b(15) && !prev[15]) {
                  const i = MATERIAL_KEYS.indexOf(p.selectedMaterial ?? "wood");
                  pulsesRef.current.buildMaterial = MATERIAL_KEYS[(i + 1) % MATERIAL_KEYS.length];
                }
              }
            } else {
              if (b(2) && !prev[2]) pulsesRef.current.reload = true;
              if (b(4) && !prev[4]) {
                pulsesRef.current.slot = nextNonEmptyWeaponSlot(p.currentSlot, p.slots, -1) + 1;
              }
              if (b(5) && !prev[5]) {
                pulsesRef.current.slot = nextNonEmptyWeaponSlot(p.currentSlot, p.slots, 1) + 1;
              }
            }
            // エディット中のパッド操作（2026-12-07 Team C）：RT 立上りで確定、
            // B でキャンセル（本家の RT 確定・B キャンセルと同じ役割）。
            if (p.editing) {
              if (b(7) && !prev[7]) pulsesRef.current.confirmEdit = true;
              if (b(1) && !prev[1]) resetEdit(state, p);
            }
            if (b(8) && !prev[8]) autoRunRef.current = !autoRunRef.current;
            writePadPrev(gamepadPrevRef, pad);
            // K-77：D-pad 下の長押しでエモートホイールを開く＋ホイール内の
            // パッド選択（左右で移動・Aで決定・Bで閉じる）。
            pollPadEmoteWheel(pad, now);
          } else {
            padFiringRef.current = false;
            padAimingRef.current = false;
            padAimToggleRef.current = false;
            padCrouchHeldRef.current = false;
          }
        } catch {
          // Gamepad API が無くても遊べる
        }
        // エイムアシスト（1102 #2・M-41）：パッドとタッチの照準・発射中に限る。
        // クロスヘアから 15°以内・60m以内の最も近い敵へ弱く寄せる。
        // マウスには適用しない。近接・ツルハシ（スロット5／空スロット）の
        // 振り中は届く範囲（6m）だけに限る。強さ設定（aimAssistStrength）も反映。
        {
          const padAssist = padAimingRef.current || padFiringRef.current;
          const touchAssist = touchAimRef.current || touchFireRef.current;
          const meleeEquipped = p.currentSlot === 5 || p.slots[p.currentSlot] === null;
          const assistParams = aimAssistParamsFor(settingsRef.current);
          if ((padAssist || touchAssist) && assistParams.enabled) {
            const maxDist = aimAssistMaxDistM(meleeEquipped);
            const eyeY = p.pos.y + 1.5;
            let best: { yawErr: number; pitchErr: number; ang: number } | null = null;
            for (const t of state.bots) {
              if (!t.alive || isTeammate(t, p)) continue;
              const dx = t.pos.x - p.pos.x;
              const dy = t.pos.y + 1.0 - eyeY;
              const dz2 = t.pos.z - p.pos.z;
              const dist = Math.hypot(dx, dy, dz2);
              if (dist > maxDist || dist < 1) continue;
              const targetYaw = Math.atan2(-dx, -dz2);
              let yawErr = targetYaw - yawRef.current;
              while (yawErr > Math.PI) yawErr -= Math.PI * 2;
              while (yawErr < -Math.PI) yawErr += Math.PI * 2;
              const horiz = Math.hypot(dx, dz2);
              const pitchErr = Math.atan2(dy, horiz) - pitchRef.current;
              const ang = Math.hypot(yawErr, pitchErr);
              if (ang > assistParams.maxAngleRad) continue; // 15°以内だけ
              if (!best || ang < best.ang) best = { yawErr, pitchErr, ang };
            }
            if (best) {
              const maxStep = assistParams.maxStepRadPerSec * dt;
              const pull = assistParams.pullFraction;
              yawRef.current += Math.max(-maxStep, Math.min(maxStep, best.yawErr * pull));
              pitchRef.current = Math.max(
                -PITCH_LIMIT,
                Math.min(
                  PITCH_LIMIT,
                  pitchRef.current + Math.max(-maxStep, Math.min(maxStep, best.pitchErr * pull)),
                ),
              );
            }
          }
        }
        // エンジンが yaw で回転させるので、ここではローカル成分（右・前）をそのまま渡す。
        // ここで yaw 回転をかけると二重回転になり、W がワールド軸固定の移動になる。
        // タッチの仮想ジョイスティック・ゲームパッドの左スティックもここで合流する。
        const moveX =
          strafe + padMoveX0 + (touchMoveRef.current.active ? touchMoveRef.current.x : 0);
        const moveZ =
          fwd + padMoveZ0 + (touchMoveRef.current.active ? touchMoveRef.current.z : 0);
        const pulses = pulsesRef.current;
        // pitch はグライダー中のダイブ操作にも使う契約：
        // エンジン班が入力の pitch（カメラピッチと同符号）を読んで滑空速度を変える。
        // aiming / crouchToggle はエンジン班との契約フィールド
        //（fortniteTypes.ts の Input に実装済み。キャストは互換のため残す）。
        // クリエのピース上限：置こうとしたのに増えなかったら「これ以上置けません」。
        // updateGame の前に置く前の数と設置パルスを控えておく。
        creativePlaceAttempt = state.mode === "creative" && pulses.placeBuild;
        creativePiecesBefore = state.pieces.length;
        // エモート中（2026-11-25 音班 #1・1902 #1 トラバーサル）：
        // ジャンプ・発射・しゃがみ開始・スライド開始では全エモートがキャンセルされる
        // （1502 #1。本家 Movement 表ではしゃがみ・スライド中の Emote は不可）。
        // 移動キーではトラバーサルエモートだけキャンセルされず、踊りながら移動できる。
        // トラバーサル中のダッシュは無効化され速度は歩行のまま（1502 #2。速度は
        // 上がらない・純粋にコスメ）。ループしないエモートは約2秒で自動終了。
        const activeEmote = activeEmoteRef.current;
        if (activeEmote) {
          const emoteDef = getEmoteById(activeEmote.id);
          const emoteT = (now - activeEmote.startedAt) / 1000;
          const isTraversal = emoteDef?.traversal === true;
          const wantsMove =
            held("moveForward") ||
            held("moveBack") ||
            held("moveLeft") ||
            held("moveRight");
          const wantsCancelAction =
            held("jump") || firingRef.current || padFiringRef.current;
          // 1102 #5：建築・回復の入力もエモートを中断する（本家仕様：
          // 行動がエモートを止める）。建築はターボ長押しも含む。
          const wantsBuild =
            pulses.placeBuild ||
            (settingsRef.current.turboBuilding &&
              p.buildMode &&
              (buildHeldRef.current || padFiringRef.current));
          if (
            shouldCancelEmote({
              alive: state.player.alive,
              gliding:
                state.player.gliding ||
                state.player.skydiving ||
                state.phase === "bus" ||
                !state.player.alive,
              // A-1・A-2・A-7（2026-11-27 Team A）：落下中・乗車中は即キャンセル、
              // 手動リロード（Rキーのパルス）でもキャンセルする。
              grounded: state.player.grounded,
              vehicleId: state.player.vehicleId,
              wantsReload: pulses.reload,
              crouching: state.player.crouching,
              sliding: state.player.sliding,
              wantsCancelAction,
              wantsBuild,
              wantsHeal: pulses.useHeal,
              isTraversal,
              wantsMove,
              isOneShot: emoteDef != null && !emoteDef.loop,
              emoteElapsedSec: emoteT,
            })
          ) {
            cancelEmote();
          }
        }
        const emoting = activeEmoteRef.current !== null;
        const traversalEmoting =
          emoting && getEmoteById(activeEmoteRef.current?.id ?? "")?.traversal === true;
        // トラバーサル中は移動だけ通し、ジャンプ・発射は止める。
        const moveFrozen = (emoting && !traversalEmoting) || emoteWheelOpenRef.current;
        const actionFrozen = emoting || emoteWheelOpenRef.current;
        // A-6（トラバーサル速度制限・2026-11-27 Team A）：トラバーサルエモート中は
        // 入力を JOG_SPEED / WALK_SPEED（= 2 / 5.48 ≒ 0.365）倍に縮め、移動速度を
        // ジョギング（2 m/s）相当に落とす（A-10 のボット側と同じ倍率。
        // fortniteEngine.ts の定数はここでは import せず数値で持つ）。
        const traversalMoveMult = traversalEmoting ? 2 / 5.48 : 1;
        // B-1（2026-11-27 13巡）：建築モード中は aimingRef 自体を落とす
        // （RMB を押したまま Q で建築モードに入った場合の ADS 残り対策）。
        if (p.buildMode) aimingRef.current = false;
        // A-24：入力デバイス（エンジンの Automatic Actions のモバイル判定用）。
        // このティックのタッチ入力があれば "touch"、パッド入力があれば "pad"、
        // キーボード／マウス入力があれば "keyboard"。何も無ければ前回の値を維持する
        // （タッチプレイヤーが立ち止まっている間も前回の "touch" が残るため、
        // 自動実行が途切れない）。パッドが刺さっているだけでは "pad" にならない
        // （実際に入力があったティックだけ "pad" になる）。
        {
          const touchActive =
            touchMoveRef.current.active ||
            lookIdRef.current !== null ||
            touchJumpRef.current ||
            touchInteractHeldRef.current ||
            touchCrouchHeldRef.current;
          const padActive =
            padMoveX0 !== 0 ||
            padMoveZ0 !== 0 ||
            padJump ||
            padSprint ||
            padFiringRef.current ||
            padAimingRef.current;
          const keyActive =
            keys.size > 0 || firingRef.current || aimingRef.current;
          if (touchActive) lastInputDeviceRef.current = "touch";
          else if (padActive) lastInputDeviceRef.current = "pad";
          else if (keyActive) lastInputDeviceRef.current = "keyboard";
        }
        // K-13：建築モードを抜けた・ピースを変えたらプリエディットは捨てる（送らない）。
        if (preEditOpenRef.current && (!p.buildMode || p.selectedPiece !== preEditPieceRef.current)) closePreEdit();
        p.input = {
          moveX: moveFrozen ? 0 : Math.max(-1, Math.min(1, moveX * traversalMoveMult)),
          moveZ: moveFrozen ? 0 : Math.max(-1, Math.min(1, moveZ * traversalMoveMult)),
          yaw: yawRef.current,
          pitch: pitchRef.current,
          // A-24：現在の入力デバイス（エンジンの Automatic Actions が読む）。
          inputDevice: lastInputDeviceRef.current,
          firing: !actionFrozen && (firingRef.current || padFiringRef.current) && !p.buildMode,
          jump: !actionFrozen && (held("jump") || padJump || touchJumpRef.current),
          // ダッシュ（0702 #3）：常時ダッシュ（Sprint By Default）・
          // ダッシュトグル（Toggle Sprint）の設定を resolveSprintInput で
          // 反映する。エンジンの isSprinting は input.sprint を読むだけ。
          // トラバーサルエモート中はダッシュ不可（1502 #2。resolveEmoteSprint
          // が sprint を false にし、速度は歩行のままになる）。
          sprint: resolveEmoteSprint(
            traversalEmoting,
            resolveSprintInput(settingsRef.current, {
              shiftHeld: held("sprint"),
              toggleOn: sprintToggleRef.current,
              autoRun: autoRunRef.current,
              padSprint,
              touchSprint:
                touchMoveRef.current.sprint ||
                (settingsRef.current.touchSprintMode !== "replace" &&
                  touchSprintButtonRef.current),
            }),
          ),
          reload: pulses.reload,
          slot: pulses.slot,
          toggleBuild: pulses.toggleBuild,
          buildPiece: pulses.buildPiece,
          buildMaterial: pulses.buildMaterial,
          // ターボ建築（2102 #1）：設定オン（既定オン）かつ建築モードで左クリック
          // （ゲームパッドは RT）を押し続けていれば毎フレーム設置を試みる
          // （設置間隔はエンジン側で 0.05 秒に制限）。設定オフのときは押下時のパルスのみ。
          placeBuild:
            pulses.placeBuild ||
            (settingsRef.current.turboBuilding &&
              p.buildMode &&
              (buildHeldRef.current || padFiringRef.current)),
          harvest: pulses.harvest,
          useHeal: pulses.useHeal,
          // 車のホーン（B-2・2026-11-27 Team B。Kキーのパルス）。
          horn: pulses.horn,
          // B-1（2026-11-27 13巡）：建築モード中は照準を送らない。
          // RMB を押したまま Q で建築モードに入った場合の ADS 残りを消す。
          // buildMode に入ったティックで aimingRef も落とす。
          aiming: p.buildMode
            ? false
            : aimingRef.current || padAimingRef.current,
          // しゃがみ（2102 #2）：トグル方式はパルス、ホールド方式（既定）はレベル入力。
          // 両方送らない（エンジンは crouchHeld があればホールド方式で動く）。
          crouchToggle: settingsRef.current.toggleCrouch ? pulses.crouchToggle : undefined,
          crouchHeld: settingsRef.current.toggleCrouch
            ? undefined
            : held("crouch") || padCrouchHeldRef.current || touchCrouchHeldRef.current,
          // Eキー長押し＝インタラクト（P6。宝箱の開封は次フェーズで接続）。
          // タッチの「使う」ボタンも同じ扱い（E-06）。
          interactHeld: held("interact") || touchInteractHeldRef.current,
          // Gキー＝建築エディット切替パルス（P1）。
          toggleEdit: pulses.toggleEdit,
          // K-13 プリエディット：確定したティックだけ送る（空選択では送らない）。
          // エンジンが次の設置まで保持し、置いたピースに反映する。
          preEditTiles:
            preEditConfirmRef.current && preEditTilesRef.current.size > 0
              ? [...preEditTilesRef.current]
              : undefined,
          // 左クリック＝建築エディット確定パルス（0702 #4a）。
          confirmEdit: pulses.confirmEdit,
          // クリエ：Space二回押しのフライ切替パルス。
          flyToggle: pulses.flyToggle,
          // クリエ：飛行中の下降（Cキー。Space が上昇）。
          flyDown: state.mode === "creative" && keys.has("KeyC"),
          // クリエ：Deleteキーのピース削除パルス。
          deletePiece: pulses.deletePiece,
          // Eキータップの武器拾得パルス（1502項目7）・Jキーの武器ドロップ（1502項目8）。
          pickupWeapon: pulses.pickupWeapon,
          dropWeapon: pulses.dropWeapon,
          // Rキー＝建築ピースの回転パルス（A-13。建築モード中のみエンジンが読む）。
          rotateBuild: pulses.rotateBuild,
        } as InputWithEngineExtras;
        // A-11：武器切替パルスが出たティックに、切替前のスロットを直前として記憶する。
        if (pulses.slot !== 0 && pulses.slot - 1 !== p.currentSlot) {
          prevWeaponSlotRef.current = p.currentSlot;
        }
        pulses.reload = false;
        pulses.toggleBuild = false;
        pulses.buildPiece = null;
        pulses.buildMaterial = null;
        pulses.placeBuild = false;
        pulses.harvest = false;
        pulses.useHeal = false;
        pulses.horn = false;
        pulses.crouchToggle = false;
        pulses.toggleEdit = false;
        // K-13：preEditTiles を送ったティックで消費する（次ティック以降は送らない）。
        if (preEditConfirmRef.current) {
          preEditConfirmRef.current = false;
          preEditTilesRef.current.clear();
          preEditPieceRef.current = null;
        }
        pulses.confirmEdit = false;
        pulses.flyToggle = false;
        pulses.deletePiece = false;
        pulses.pickupWeapon = false;
        pulses.dropWeapon = false;
        pulses.rotateBuild = false;
        pulses.slot = 0;
        // オンライン 1v1（Plan B）：組み立てた入力を 20Hz でサーバーへ送る。
        // 位置・体力・スコアは送らない（サーバー権威。スナップショットで受ける）。
        // 建築・回復などの Plan B 対象外の入力は buildOnlineInput が落とす。
        if (isOnlineDuel) {
          const buffer = onlineInputBufferRef.current;
          const input = buffer.sample(p.input);
          if (now - onlineLastInputAtRef.current + 1e-6 >= 50) {
            onlineLastInputAtRef.current = now;
            try {
              if (sendOnlineInput(input)) buffer.clear();
            } catch {
              // 未送信のリロード・武器切替は次の送信機会まで保持する。
            }
          }
        }
        // バス降下: ジャンプキーで降下（設定で変えられる。デフォルト Space）。
        if (scr === "bus" && held("jump")) {
          try {
            dropPlayer(state);
          } catch {
            // エンジン班の実装待ち
          }
          // 降下したら、バスの進行方向を向いた通常の三人称視点に戻す。
          yawRef.current =
            Math.atan2(
              state.world.busTo.x - state.world.busFrom.x,
              state.world.busTo.z - state.world.busFrom.z,
            ) + Math.PI;
          pitchRef.current = -0.15;
          setScreen("playing");
        }
      }

      // E-41：勝利画面でもゲームパッドの右スティックで視点が動く。
      // 入力組立は playing/bus だけのため、視点（yaw/pitch）だけここで
      // 別に回す。移動・発射などの入力は勝利画面では送らない。
      // カメラはこの後の描画同期が yawRef/pitchRef から毎フレーム作るため、
      // ここで更新すればエモート中のキャラを別角度から見られる。
      // 右スティックの向き・感度・デッドゾーンは試合中と同じ
      // （padLookSpeedRadPerSec・padDeadzoneRight。ADSなし）。
      if (scr === "victory") {
        try {
          const pads = navigator.getGamepads ? navigator.getGamepads() : [];
          let pad: Gamepad | null = null;
          for (const g of pads) {
            if (g && g.connected) {
              pad = g;
              break;
            }
          }
          if (pad) {
            const s = settingsRef.current;
            const dzLook = (v: number) => (Math.abs(v) < s.padDeadzoneRight ? 0 : v);
            const lookX = dzLook(pad.axes[2] ?? 0);
            const lookY = dzLook(pad.axes[3] ?? 0);
            const padLookSpeed = padLookSpeedRadPerSec(s, false, false);
            yawRef.current -= lookX * padLookSpeed * dt;
            pitchRef.current = Math.max(
              -PITCH_LIMIT,
              Math.min(PITCH_LIMIT, pitchRef.current - lookY * padLookSpeed * dt),
            );
            // K-77：勝利画面でも D-pad 下の長押しでホイールを開ける。
            pollPadEmoteWheel(pad, now);
          }
        } catch {
          // Gamepad API が無くても勝利画面は出る
        }
      }

      // エンジン更新（ポーズ・タイトル・結果画面では止める）
      if (scr === "playing" || scr === "bus") {
        if (isOnlineDuel) {
          // オンライン 1v1（Plan B・サーバー権威）：ローカルの updateGame は
          // 回さない。届いた最新のスナップショット1件だけを state.player /
          // state.bots[0]（人間）へ反映する。描画・カメラ・HUD はこの後の
          // 既存の描画同期が state から読むので、そのまま動く。
          const snap = onlineSnapRef.current;
          if (snap && onlineSession && snap.seq > onlineLastSeqRef.current) {
            onlineLastSeqRef.current = snap.seq;
            try {
              applyOnlineSnapshot(state, snap, onlineSession.slot);
              // 相手の表示補間用にサンプルを積む（判定には使わない）。
              const peerNow = state.bots[0];
              if (peerNow) {
                peerInterpRef.current.push(peerNow.pos, peerNow.yaw, performance.now(), {
                  alive: peerNow.alive,
                  round: snap.round,
                });
              }
            } catch {
              // スナップショット適用の失敗は次フレームの最新分で回復する
            }
            // オンライン 1v1 の音（2330 #11）：サーバーはスナップショットに
            // events（shot・hit・kill・ended）を載せて送っているが、従来は
            // applyOnlineSnapshot が events を読まず、ローカルの
            // drainSoundEvents も回らないため無音に近かった。ここで
            // events を読み、ローカル用の音（shot-*/hit/headshot/kill）を
            // 流用して鳴らす。seq ガード済みのため各イベントは1回だけ鳴る
            // （サーバーは送信後に events を空にする）。
            // ended は鳴らさない：勝利時は endToResult → startVictoryCelebration
            // がファンファーレ（victory）を鳴らすため、二重になるのを避ける。
            try {
              const mySlot = onlineSession.slot;
              const peer = state.bots[0] ?? null;
              for (const ev of snap.events ?? []) {
                if (ev.type === "shot") {
                  let shotName: ReturnType<typeof shotSoundForKind> | null = null;
                  try {
                    const weaponDefId = ev.weaponDefId as string | undefined;
                    if (weaponDefId) {
                      shotName = shotSoundForKind(getWeapon(weaponDefId).kind);
                    }
                  } catch {
                    shotName = null;
                  }
                  if (!shotName) continue;
                  if (ev.by === mySlot) {
                    playSound(shotName, { volume: 1 });
                  } else if (peer && peer.alive) {
                    const sp = spatialParams(peer.pos, state.player.pos, yawRef.current, 250);
                    if (sp.volume > 0.02) {
                      playSound(shotName, { volume: sp.volume, pan: sp.pan });
                      pushShotBlip(peer.pos);
                    }
                  }
                } else if (ev.type === "hit") {
                  // 自分の命中だけフィードバック音にする（相手の命中は鳴らさない）。
                  if (ev.by === mySlot) {
                    playSound(ev.headshot ? "headshot" : "hit");
                  }
                } else if (ev.type === "kill") {
                  if (ev.killerSlot === mySlot) {
                    playSound("kill");
                  } else if (ev.victimSlot === mySlot) {
                    playSound("damage");
                  }
                }
              }
            } catch {
              // オンライン音の失敗は試合を妨げない
            }
            if (snap.phase === "ended") {
              endToResult(state);
              try {
                leaveOnlineRoom();
              } catch {
                // 退出の失敗は結果画面を妨げない
              }
              onlineSessionRef.current = null;
              onlineSnapRef.current = null;
              setOnlineHud((prev) => (prev.active ? { ...prev, active: false, waiting: false } : prev));
              peerInterpRef.current.reset();
            }
          }
          // 相手の表示位置・向きだけ補間する（20Hz受信のカクつき対策）。
          // HP・命中・勝敗は applyOnlineSnapshot のサーバー最新値のまま。
          const peerDisp = state.bots[0];
          if (peerDisp && peerDisp.alive) {
            const sampled = peerInterpRef.current.sample(performance.now());
            if (sampled) {
              peerDisp.pos = { x: sampled.x, y: sampled.y, z: sampled.z };
              peerDisp.yaw = sampled.yaw;
            }
          }
        } else {
        // 1102 #6：回復チャンネル中に Aim を押しながら発射すると、
        // 回復アイテムを投げる（本家：Aim長押しで投擲アーク、発射で投擲）。
        // 回復中は ADS が効かない（#4）ため Aim はアーク表示に使う。
        // 投げたティックは武器が撃たれないよう firing を落とす。
        try {
          const healThrowAiming =
            p.healingLeft > 0 &&
            p.healingKind !== null &&
            (aimingRef.current || padAimingRef.current);
          if (
            healThrowAiming &&
            (firingRef.current || padFiringRef.current)
          ) {
            if (fortniteEngineNS.throwHeal(state, p)) {
              p.input.firing = false;
            }
          }
        } catch {
          // 投擲の失敗は試合を妨げない
        }
        try {
          updateGame(state, dt);
        } catch {
          // エンジン班の実装待ち
        }
        // ダメージ数字・ヒットマーカー (2026-12-18)。与ダメージは照準の近くに
        // 白 (頭は黄)、被ダメージは赤で少し下に出す。0.7秒で消える。
        try {
          if (typeof drainHitEvents === "function") {
            const hits = drainHitEvents(state);
            if (hits.length > 0) {
              const nowMs = performance.now();
              for (const h of hits) {
                const seq = ++hitMarkSeqRef.current;
                if (h.toPlayer) {
                  hitMarksRef.current.push({
                    id: seq, text: `-${h.damage}`, crit: h.headshot, taken: true,
                    shield: h.shieldDamage >= h.damage && h.damage > 0,
                    x: Math.round((Math.random() - 0.5) * 40), y: 74 + Math.round(Math.random() * 12),
                    until: nowMs + 800,
                  });
                } else if (h.byPlayer) {
                  hitMarksRef.current.push({
                    id: seq,
                    text: h.killed ? `${h.damage} 撃破` : `${h.damage}${h.headshot ? "!" : ""}`,
                    crit: h.headshot, taken: false,
                    shield: h.shieldDamage >= h.damage && h.damage > 0,
                    x: Math.round((Math.random() - 0.5) * 64), y: -30 - Math.round(Math.random() * 20),
                    until: nowMs + 700,
                  });
                  hitFlashAtRef.current = nowMs;
                  hitFlashSeqRef.current = seq;
                }
              }
              if (hitMarksRef.current.length > 18) {
                hitMarksRef.current = hitMarksRef.current.slice(-18);
              }
            }
          }
        } catch {
          // 演出の失敗は試合を妨げない
        }
        // 音イベントの取り出し（2026-11-25 音班 #11/#13）：
        // エンジンが排出した音を毎フレーム再生する。位置付きの音は
        // プレイヤーからの距離で減衰・左右パンする。同一フレームの
        // hit/headshot/damage は1回にまとめる（散弾のペレット分が重ならないように）。
        // 2330 #24：観戦中は音の基準位置を観戦対象（生存中の先頭の味方ボット）
        // にする。死んだ自分の位置のままだと、味方が離れて戦っているときに
        // その周りの音が聞こえない。
        try {
          const soundEvents = drainSoundEvents(state);
          if (soundEvents.length > 0) {
            const audioSpectateTarget = !state.player.alive
              ? pickSpectateTarget(aliveAllies(state), spectateIdRef.current)
              : null;
            const audioListenerPos = audioSpectateTarget
              ? audioSpectateTarget.pos
              : state.player.pos;
            const playedOnce = new Set<string>();
            for (const ev of soundEvents) {
              if (ev.name === "hit" || ev.name === "headshot" || ev.name === "damage") {
                if (playedOnce.has(ev.name)) continue;
                playedOnce.add(ev.name);
              }
              if (!ev.pos) {
                playSound(
                  ev.name,
                  ev.volume !== undefined ? { volume: ev.volume } : undefined,
                );
                continue;
              }
              const sp = spatialParams(
                ev.pos,
                audioListenerPos,
                yawRef.current,
                // 0502 #10：リブートバンのホーンは maxDist 300m で遠くまで聞こえる。
                ev.maxDist ?? 120,
              );
              const vol = sp.volume * (ev.volume ?? 1);
              if (vol <= 0.02) continue;
              playSound(ev.name, { volume: vol, pan: sp.pan });
              // コンパスの銃声ブリップ（2026-11-26 C班 #7）：shot-* の音だけ。
              // 届かない遠方の銃声（上で continue 済み）は出さない。自分の発射音は
              // pushShotBlip 側で 1m 以内として弾く。
              if (ev.name.startsWith("shot-")) pushShotBlip(ev.pos);
              // A-4：マズルフラッシュ＋トレーサー（shot-* の音をトリガーにする）。
              // 音イベントには射手 id が無いため、pos から 1.5m 以内の最も近い
              // ファイターを射手とみなす（近似。発射音は射手位置で出るため、
              // 自分の発射は距離 0 で必ず自分になる）。
              // 射手の向きは、ローカルプレイヤーなら pitchRef／yawRef、
              // ボットならそのファイターの input.yaw／input.pitch を使う
              // （リコイル分も足す。エンジンの aimDir と同じ向きにするため）。
              // 銃口位置は pos＋高さ 1.5m＋前方 0.8m。
              if (ev.name.startsWith("shot-") && ev.pos) {
                let shooter: FighterState | null = null;
                let bestShooterDist = 1.5;
                for (const f of [state.player, ...state.bots]) {
                  if (!f.alive) continue;
                  const d = Math.hypot(f.pos.x - ev.pos.x, f.pos.y - ev.pos.y, f.pos.z - ev.pos.z);
                  if (d < bestShooterDist) {
                    bestShooterDist = d;
                    shooter = f;
                  }
                }
                if (shooter) {
                  const isLocalShooter = shooter.id === state.player.id;
                  const shotYaw =
                    (isLocalShooter ? yawRef.current : shooter.input.yaw) +
                    (shooter.recoilYaw ?? 0);
                  const shotPitch =
                    (isLocalShooter ? pitchRef.current : shooter.input.pitch) +
                    (shooter.recoilPitch ?? 0);
                  // aimDir と同じ式（fortniteEngine.ts の aimDir）。
                  const scp = Math.cos(shotPitch);
                  const sfx = -Math.sin(shotYaw) * scp;
                  const sfy = Math.sin(shotPitch);
                  const sfz = -Math.cos(shotYaw) * scp;
                  const muzzleX = ev.pos.x + sfx * 0.8;
                  const muzzleY = ev.pos.y + 1.5 + sfy * 0.8;
                  const muzzleZ = ev.pos.z + sfz * 0.8;
                  // トレーサーの長さは射手の武器の range（不明なら 50m）。
                  let shotRange = 50;
                  try {
                    const inst = shooter.slots[shooter.currentSlot];
                    if (inst) shotRange = getWeapon(inst.defId).range;
                  } catch {
                    // 既定のまま
                  }
                  // プールから期限切れのものを取る。全部使用中なら先頭を上書きする。
                  let fxEntry = ctx.shotFx.find((e) => now >= e.tracerUntil);
                  if (!fxEntry) fxEntry = ctx.shotFx[0];
                  if (fxEntry) {
                    fxEntry.sprite.position.set(muzzleX, muzzleY, muzzleZ);
                    fxEntry.flashUntil = now + MUZZLE_FLASH_MS;
                    const linePos = fxEntry.line.geometry.getAttribute("position") as unknown as {
                      setXYZ(i: number, x: number, y: number, z: number): void;
                      needsUpdate: boolean;
                    };
                    linePos.setXYZ(0, muzzleX, muzzleY, muzzleZ);
                    linePos.setXYZ(
                      1,
                      muzzleX + sfx * shotRange,
                      muzzleY + sfy * shotRange,
                      muzzleZ + sfz * shotRange,
                    );
                    linePos.needsUpdate = true;
                    (fxEntry.line.material as unknown as { opacity: number }).opacity = 1;
                    fxEntry.tracerUntil = now + TRACER_MS;
                  }
                }
              }
              // 音の可視化（1902 #9）：足音・銃声・宝箱・ストーム警告を方向アイコン化。
              // 自分の位置（1m以内）の音は出さない。
              const distToPlayer = Math.hypot(
                ev.pos.x - audioListenerPos.x,
                ev.pos.z - audioListenerPos.z,
              );
              if (distToPlayer > 1) {
                const kind = visualKindForSound(ev.name);
                if (kind) pushVisualSound(kind, ev.pos);
              }
            }
          }
        } catch {
          // 音班の実装待ちでも続行
        }
        // 試合中のクエスト達成のライブ通知（1502 #7・方式(a)プレビュー）：
        // previewQuestProgress は保存・付与をしない純粋関数なので、毎フレーム
        // 呼んでも二重付与は起きない（XP は従来通り試合終了時に1回だけ付与）。
        // 戦績の署名が変わったときだけ再計算する（localStorage 読みを毎フレーム
        // しないため）。クリエは別系統（applyCreativeSessionToQuests）のため対象外。
        // placement は試合中は stats.placement が 0 のため生存者数を渡す
        // （生存者10人なら最悪でも10位＝トップ10確定のため正しい）。
        if (scr === "playing" && state.mode !== "creative" && state.player.alive) {
          try {
            const livePlacement =
              state.stats.placement > 0 ? state.stats.placement : aliveCount(state);
            // パーティアシスト（1902 #3）：味方ボットのキル・ダメージも
            // 署名に入れる（味方の戦績が変わったときだけ再計算する）。
            const teamKillsLive = getAllies(state).reduce(
              (n, a) => n + a.kills,
              0,
            );
            const teamDamageLive = getAllies(state).reduce(
              (n, a) => n + (a.damageDealt ?? 0),
              0,
            );
            const sig = [
              state.stats.kills,
              Math.floor(state.stats.damageDealt),
              livePlacement,
              Math.floor(state.stats.survivalTime),
              Math.floor(state.stats.distanceTraveled ?? 0),
              teamKillsLive,
              Math.floor(teamDamageLive),
            ].join("|");
            if (sig !== questPreviewSigRef.current) {
              questPreviewSigRef.current = sig;
              const preview = previewQuestProgress({
                kills: state.stats.kills,
                damageDealt: state.stats.damageDealt,
                placement: livePlacement,
                survivalTime: state.stats.survivalTime,
                distanceTraveled: state.stats.distanceTraveled ?? 0,
                teammateKills: teamKillsLive,
                teammateDamageDealt: teamDamageLive,
              });
              const fresh = preview.filter(
                (p) => p.newlyDone && !notifiedQuestIdsRef.current.has(p.def.id),
              );
              if (fresh.length > 0) {
                for (const p of fresh) notifiedQuestIdsRef.current.add(p.def.id);
                playSound("quest-complete");
                showCreativeToast(
                  `クエスト達成！「${fresh.map((p) => p.def.label).join("」「")}」 +${fresh.reduce((n, p) => n + p.def.xp, 0)} XP`,
                );
              }
            }
          } catch {
            // プレビューの失敗は試合を妨げない（試合終了時の精算は別経路）
          }
        }
        // ボットのエモート音楽（0502 #1）：踊っているボットの f.emote を見て
        // 音楽を鳴らす。ループするダンスは位置付き・距離減衰付き（120mで無音・
        // 既存の spatialParams）でループ再生し、毎フレーム音量・パンを更新する。
        // ワンショットは開始時に1回だけ鳴らす（同じ startedAt では重複しない）。
        // 踊らなくなったボット（終了・キャンセル・死亡・圏外）は音楽を止める。
        {
          const nowPlaying = new Set<string>();
          for (const b of state.bots) {
            if (!b.alive || !b.emote) continue;
            // 挑発エモートの非表示（2330 #9・Team A のヘルパー）：
            // 設定オフのとき、他プレイヤー（ボット）の挑発エモートは
            // 音楽も鳴らさない（描画も下のポーズ側で隠す）。
            if (isConfrontationalEmoteHidden(b.emote.id, settingsRef.current)) {
              try {
                stopBotEmoteMusic(b.id);
              } catch {
                // 無音で続行
              }
              continue;
            }
            const def = getEmoteById(b.emote.id);
            // エモート音楽は EMOTE_MUSIC 表で決める（2330 #22）。
            const musicKey = emoteMusicFor(b.emote.id) ?? def?.music ?? null;
            if (!def || !musicKey) continue;
            // 2330 #24：観戦中は音の基準位置を観戦対象にする。
            const emoteAudioListener = !state.player.alive
              ? (pickSpectateTarget(aliveAllies(state), spectateIdRef.current) ?? state.player)
              : state.player;
            const sp = spatialParams(b.pos, emoteAudioListener.pos, yawRef.current);
            if (sp.volume <= 0.02) {
              try {
                stopBotEmoteMusic(b.id);
              } catch {
                // 無音で続行
              }
              continue;
            }
            if (def.loop) {
              nowPlaying.add(b.id);
              try {
                if (!updateBotEmoteMusic(b.id, sp.volume, sp.pan)) {
                  startBotEmoteMusicForEmote(b.id, b.emote.id, sp.volume, sp.pan);
                }
              } catch {
                // 無音で続行
              }
            } else {
              const lastPlayed = botEmoteOneShotPlayedRef.current.get(b.id);
              if (lastPlayed !== b.emote.startedAt) {
                botEmoteOneShotPlayedRef.current.set(b.id, b.emote.startedAt);
                try {
                  playEmoteMusicPhrase(musicKey, { volume: sp.volume, pan: sp.pan });
                } catch {
                  // 無音で続行
                }
              }
            }
          }
          // 踊らなくなったボットのループ音楽を止める。
          const prevPlaying = botEmoteMusicPlayingRef.current;
          for (const botId of prevPlaying) {
            if (!nowPlaying.has(botId)) {
              try {
                stopBotEmoteMusic(botId);
              } catch {
                // 無音で続行
              }
            }
          }
          botEmoteMusicPlayingRef.current = nowPlaying;
          // ワンショットの再生記録の掃除（エモートが終わったボットの分）。
          for (const botId of [...botEmoteOneShotPlayedRef.current.keys()]) {
            const b = state.bots.find((x) => x.id === botId);
            if (
              !b ||
              !b.emote ||
              b.emote.startedAt !== botEmoteOneShotPlayedRef.current.get(botId)
            ) {
              botEmoteOneShotPlayedRef.current.delete(botId);
            }
          }
        }
        // シンクロ参加プロンプト（1902 #2）：12m以内で踊る味方ボットを探す。
        // 変わったときだけ state を更新する（毎フレームの setState を避ける）。
        {
          const found = !state.player.alive || activeEmoteRef.current
            ? null
            : nearestDancingBot(state, 12, true, "group");
          const next = found
            ? {
                botId: found.bot.id,
                botName: found.bot.name,
                emoteId: found.emoteId,
                startedAt: found.startedAt,
                dist: found.dist,
              }
            : null;
          const prev = joinPromptRef.current;
          if (
            (next?.botId ?? null) !== (prev?.botId ?? null) ||
            (next?.emoteId ?? null) !== (prev?.emoteId ?? null)
          ) {
            joinPromptRef.current = next;
            setJoinPrompt(next);
          }
        }
        // 可視化アイコンの期限切れ掃除（1902 #9。1秒に1回だけ確認する）。
        if (now - lastVisualPruneAtRef.current > 1000) {
          lastVisualPruneAtRef.current = now;
          setVisualSounds((prev) => {
            const kept = prev.filter((v) => now - v.at < 2500);
            return kept.length === prev.length ? prev : kept;
          });
        }
        // スプレーの期限切れ掃除（0502 #3。60秒で消える。1秒に1回だけ確認する）。
        if (now - lastSprayPruneAtRef.current > 1000) {
          lastSprayPruneAtRef.current = now;
          if (spraysRef.current.length > 0) {
            const kept = spraysRef.current.filter(
              (s) => now - s.placedAt < SPRAY_LIFETIME_MS,
            );
            if (kept.length !== spraysRef.current.length) {
              for (const s of spraysRef.current) {
                if (kept.includes(s)) continue;
                ctx.scene.remove(s.mesh);
                s.texture.dispose();
                s.mesh.geometry.dispose();
                (s.mesh.material as InstanceType<ThreeModule["Material"]>).dispose();
              }
              spraysRef.current = kept;
            }
          }
        }
        // トイの投げ・転がり（2330 #6・0502 A-4。重力で弧を描き、
        // 地面で跳ねて転がる。8秒で消える。相互作用つき：止まったボールは
        // プレイヤーが近づくと拾い直せる、ファイターに触れると弾く、
        // ツルハシの振りで弾き返せる。判定は fortniteToyInteract.ts）。
        if (toysRef.current.length > 0) {
          const keptToys: typeof toysRef.current = [];
          for (const t of toysRef.current) {
            if (now - t.thrownAt > TOY_LIFETIME_MS) {
              ctx.scene.remove(t.mesh);
              t.mesh.geometry.dispose();
              (t.mesh.material as InstanceType<ThreeModule["Material"]>).dispose();
              continue;
            }
            t.vy -= TOY_GRAVITY * dt;
            t.mesh.position.x += t.vx * dt;
            t.mesh.position.y += t.vy * dt;
            t.mesh.position.z += t.vz * dt;
            const groundY =
              state.world.heightAt(t.mesh.position.x, t.mesh.position.z) + t.radius;
            if (t.mesh.position.y <= groundY) {
              t.mesh.position.y = groundY;
              if (Math.abs(t.vy) > 1) {
                // 跳ねる：縦速度を反転・減衰、横速度も少し落とす。
                t.vy = -t.vy * 0.45;
                t.vx *= 0.7;
                t.vz *= 0.7;
              } else {
                // 転がる：縦速度を 0 にし、横速度を摩擦で落とす。
                t.vy = 0;
                t.resting = true;
                const damp = Math.max(0, 1 - 2 * dt);
                t.vx *= damp;
                t.vz *= damp;
              }
            }
            // 転がりの見た目：横速度に応じて回す。
            const hSpeed = Math.hypot(t.vx, t.vz);
            if (hSpeed > 0.05) {
              t.mesh.rotation.x += (t.vz / t.radius) * dt;
              t.mesh.rotation.z -= (t.vx / t.radius) * dt;
            }
            // トイの相互作用（0502 A-4）。
            // (a) 拾い直し：止まりかけたボールにプレイヤーが近づいたら拾う。
            if (toyPickupCheck(t, state.player, now)) {
              ctx.scene.remove(t.mesh);
              t.mesh.geometry.dispose();
              (t.mesh.material as InstanceType<ThreeModule["Material"]>).dispose();
              try {
                playSound("pickup");
              } catch {
                // 無音で続行
              }
              continue;
            }
            // (b) 体当たり：ボールがプレイヤー・生存ボットに触れたら弾く。
            toyBodyBounce(t, [state.player, ...state.bots], now);
            // (c) ツルハシ：プレイヤーが振っている最中に射程内なら弾き返す。
            if (toyPickaxeDeflect(t, state.player, now)) {
              try {
                playSound("harvest", { volume: 0.5 });
              } catch {
                // 無音で続行
              }
            }
            keptToys.push(t);
          }
          toysRef.current = keptToys;
        }
        // 回復アイテムの投擲アークと飛翔中の回復アイテム（1102 #6）。
        // 回復チャンネル中に Aim を押している間だけ、投擲の放物線と着地点を
        // 表示する（本家の投擲アーク）。発射で投げる（updateGame 前の
        // トリガー）。オンライン 1v1 では投げられないためアークも出さない。
        try {
          const healThrowAiming =
            !isOnlineDuel &&
            scr === "playing" &&
            p.healingLeft > 0 &&
            p.healingKind !== null &&
            (aimingRef.current || padAimingRef.current);
          if (!healArcLineRef.current) {
            const geo = new THREE.BufferGeometry();
            const mat = new THREE.LineBasicMaterial({ color: 0x86efac });
            const line = new THREE.Line(geo, mat);
            line.visible = false;
            line.frustumCulled = false;
            ctx.scene.add(line);
            healArcLineRef.current = line;
          }
          if (!healArcMarkerRef.current) {
            const marker = new THREE.Mesh(
              new THREE.SphereGeometry(0.3, 12, 8),
              new THREE.MeshLambertMaterial({ color: 0x86efac }),
            );
            marker.visible = false;
            ctx.scene.add(marker);
            healArcMarkerRef.current = marker;
          }
          const arcLine = healArcLineRef.current;
          const arcMarker = healArcMarkerRef.current;
          if (healThrowAiming) {
            const pts = fortniteEngineNS.healThrowArcPoints(state, p);
            arcLine.geometry.setFromPoints(
              pts.map((q) => new THREE.Vector3(q.x, q.y, q.z)),
            );
            arcLine.visible = true;
            const last = pts[pts.length - 1];
            if (last) {
              arcMarker.position.set(last.x, last.y + 0.3, last.z);
              arcMarker.visible = true;
            } else {
              arcMarker.visible = false;
            }
          } else {
            arcLine.visible = false;
            arcMarker.visible = false;
          }
          // 飛翔中の投げた回復アイテムのメッシュ（エンジン側の一覧と同期）。
          const thrown = fortniteEngineNS.getThrownHeals(state);
          const meshes = thrownHealMeshesRef.current;
          for (const [id, mesh] of [...meshes]) {
            if (!thrown.some((t) => t.id === id)) {
              ctx.scene.remove(mesh);
              mesh.geometry.dispose();
              (mesh.material as InstanceType<ThreeModule["Material"]>).dispose();
              meshes.delete(id);
            }
          }
          for (const t of thrown) {
            let mesh = meshes.get(t.id);
            if (!mesh) {
              // プレゼントは箱、それ以外は球で描く。
              const geometry = t.kind === "present"
                ? new THREE.BoxGeometry(0.42, 0.42, 0.42)
                : new THREE.SphereGeometry(0.25, 12, 8);
              mesh = new THREE.Mesh(
                geometry,
                new THREE.MeshLambertMaterial({
                  color: THROWN_HEAL_COLORS[t.kind] ?? 0xffffff,
                }),
              );
              ctx.scene.add(mesh);
              meshes.set(t.id, mesh);
            }
            mesh.position.set(t.pos.x, t.pos.y, t.pos.z);
            if (t.kind === "present") mesh.rotation.y = state.time * 2;
          }
          // 設置中のシールドケグを樽として描く（エンジンは当たり判定だけ持っており、
          // 以前は見えなかった）。残り体力で色を少し暗くする。
          const kegs = fortniteEngineNS.getShieldKegs(state);
          const kegMeshes = shieldKegMeshesRef.current;
          for (const [id, mesh] of [...kegMeshes]) {
            if (!kegs.some((k) => k.id === id)) {
              ctx.scene.remove(mesh);
              mesh.geometry.dispose();
              (mesh.material as InstanceType<ThreeModule["Material"]>).dispose();
              kegMeshes.delete(id);
            }
          }
          for (const keg of kegs) {
            let mesh = kegMeshes.get(keg.id);
            if (!mesh) {
              mesh = new THREE.Mesh(
                new THREE.CylinderGeometry(0.42, 0.42, 0.95, 12),
                new THREE.MeshLambertMaterial({ color: 0x8b5cf6 }),
              );
              ctx.scene.add(mesh);
              kegMeshes.set(keg.id, mesh);
            }
            mesh.position.set(keg.pos.x, keg.pos.y + 0.475, keg.pos.z);
            const hpRatio = Math.max(0.15, Math.min(1, keg.hp / 100));
            (mesh.material as InstanceType<ThreeModule["MeshLambertMaterial"]>).opacity = 0.55 + 0.45 * hpRatio;
          }
        } catch {
          // アーク表示の失敗は試合を妨げない
        }
        if (state.phase === "ended") {
          endToResult(state);
        } else if (!state.player.alive && scr === "playing" && state.mode !== "duel" && aliveAllies(state).length === 0) {
          // 1v1 ではプレイヤーの撃破はリスポーン待ち（3秒）で、試合終了ではない。
          // チーム戦では味方が生存中なら結果画面を出さず観戦に回す
          // （味方全滅時はエンジン側で phase "ended" になる）。
          endToResult(state);
        }
        // クリエ：ピース上限に到達して置けなかったら表示する。
        if (
          creativePlaceAttempt &&
          creativePiecesBefore >= CREATIVE_PIECE_LIMIT &&
          state.pieces.length === creativePiecesBefore
        ) {
          showCreativeToast("これ以上置けません（上限500ピース）");
        }
        // クリエ：時間制限の超過で自動終了してロビーに戻る。
        if (
          state.mode === "creative" &&
          state.phase === "playing" &&
          creativeTimeUp(state, creativeSettingsRef.current)
        ) {
          if (document.pointerLockElement) document.exitPointerLock();
          // 退出前にセッション分のクエスト進捗を付与する（2302 #3）。
          try {
            applyCreativeSessionToQuests(state.time);
          } catch {
            // 進捗付与の失敗はロビーへの復帰を妨げない
          }
          stateRef.current = null;
          setCreativeExitNotice(
            `時間制限（${CREATIVE_TIME_LIMIT_LABELS[creativeSettingsRef.current.timeLimit]}）が来たため島を出ました。`,
          );
          setScreen("lobby");
          return;
        }
        }
      }

      // ---- 描画同期 ----
      // 観戦対象：プレイヤー死亡時に生存中の先頭の味方ボット
      // （その味方が死んだら次の生存味方へ。味方全滅時はエンジン側で ended）。
      const spectateTarget = !state.player.alive
        ? pickSpectateTarget(aliveAllies(state), spectateIdRef.current)
        : null;
      // 選択中の味方が脱落したら、実際に見ている対象へ選択を寄せる。
      if (spectateTarget && spectateIdRef.current !== spectateTarget.id) {
        spectateIdRef.current = spectateTarget.id;
      }
      const focusFighter = spectateTarget ?? state.player;
      // キャラ
      const fighters: FighterState[] = [state.player, ...state.bots];
      const seen = new Set<string>();
      // 高度連動の視界（2026-12-19 バス視界バグ修正）
      const viewDist = altitudeViewDistance(
        QUALITY_SETTINGS[qualityRef.current],
        focusFighter.pos.y -
          state.world.heightAt(focusFighter.pos.x, focusFighter.pos.z),
      );
      const drawDist = viewDist.drawDistance;
      // バス搭乗中の船の進行方向（ローカル +Z＝船首）。乗客の顔・座席配置に使う。
      const busHeading = Math.atan2(
        state.world.busTo.x - state.world.busFrom.x,
        state.world.busTo.z - state.world.busFrom.z,
      );
      const busDirX = Math.sin(busHeading);
      const busDirZ = Math.cos(busHeading);
      // ローカル +X（右舷）＝ (cosθ, -sinθ)。
      const busRightX = Math.cos(busHeading);
      const busRightZ = -Math.sin(busHeading);
      for (const f of fighters) {
        if (!f.alive && !f.gliding) {
          const old = ctx.chars.get(f.id);
          if (old) {
            old.group.visible = false;
            // コントレイルも消す（0502 #2。点列も捨てて再降下時に残らないようにする）。
            if (old.contrail) {
              old.contrail.points = [];
              old.contrail.line.visible = false;
            }
          }
          // L-35 サイドキック：自分が死んだら相棒も消す。
          if (f.id === state.player.id && sidekickRef.current.group) {
            sidekickRef.current.group.visible = false;
          }
          continue;
        }
        seen.add(f.id);
        const entry = getOrCreateChar(ctx, f);
        const prev = ctx.charPrev.get(f.id) ?? f.pos;
        const dx = f.pos.x - prev.x;
        const dz = f.pos.z - prev.z;
        const speed = Math.hypot(dx, dz) / Math.max(dt, 0.001);
        ctx.charSpeed.set(f.id, speed);
        ctx.charPrev.set(f.id, { ...f.pos });
        // バス搭乗中はエンジン上の全員が busPos の同一点にいるため、そのまま
        // 描くと 100 人が完全に重なる。描画だけ甲板の座席に散らす
        // （エンジンの位置は変えない）。プレイヤーは船首の中央に固定し、
        // 全員が進行方向（船首）を向く＝シネマティックカメラ側に顔が向く。
        const ridingBus =
          state.phase === "bus" && !f.skydiving && !f.gliding && !f.grounded;
        if (ridingBus) {
          let seatZ: number;
          let seatX: number;
          if (f.id === state.player.id) {
            seatZ = 5.5;
            seatX = 0;
          } else {
            const h = hashStr(f.id);
            const row = h % 12;
            const col = Math.floor(h / 12) % 5;
            seatZ = 4.6 - row * 1.05;
            seatX = (col - 2) * 0.95 + (((h >> 8) % 5) - 2) * 0.12;
          }
          entry.group.position.set(
            f.pos.x + busDirX * seatZ + busRightX * seatX,
            f.pos.y,
            f.pos.z + busDirZ * seatZ + busRightZ * seatX,
          );
          entry.group.rotation.y = busHeading;
        } else {
          entry.group.position.set(f.pos.x, f.pos.y, f.pos.z);
          // モデルの正面は +Z（武器側）。+Math.PI なしだとカメラ側を向いて後ろ歩きに見える。
          entry.group.rotation.y = f.yaw + Math.PI;
        }
        entry.group.visible = true;
        // 歩行アニメ（B-A5。振幅・周波数を速度に比例させる。従来は歩行 6m/s と
        // ダッシュ 9m/s で同じ振幅 0.55・同じ周期だった。ダッシュ時の前傾は
        // 下の姿勢ポーズ（B-A6）の通常分岐で付ける）。
        // バス搭乗中はエンジン位置がバスと一緒に 84m/s で動くため、そのまま
        // 速度に比例させると腕・脚が高速でバタつく。搭乗中は直立させる。
        const animSpeed = ridingBus ? 0 : speed;
        const swingAmp = animSpeed > 0.5 ? Math.min(0.85, 0.2 + animSpeed * 0.07) : 0;
        const swingFreq = 0.7 + animSpeed * 0.09;
        const swing = animSpeed > 0.5 ? Math.sin((now / 90) * swingFreq) * swingAmp : 0;
        entry.armL.rotation.x = swing;
        entry.armR.rotation.x = -swing;
        entry.legL.rotation.x = -swing;
        entry.legR.rotation.x = swing;
        // L-35 サイドキック：自分の分だけ、プレイヤーの斜め後ろ
        // （進行方向の右＋少し後ろ）を補間で追う。見た目だけ。
        // 特殊状態（グライダー／スカイダイビング／車両／バス搭乗／ダウン）
        // では無理に描かず消す。泳ぎはエンジンに存在しないため対象外。
        if (f.id === state.player.id) {
          const sidekickRt = sidekickRef.current;
          const hideSidekick =
            !f.alive ||
            f.gliding ||
            f.skydiving ||
            f.vehicleId != null ||
            ridingBus ||
            f.downed === true;
          if (sidekickRt.def !== null && !hideSidekick) {
            let skGroup = sidekickRt.group;
            if (!skGroup) {
              const built = buildSidekickGroup(THREE, sidekickRt.def);
              sidekickRt.group = built.group;
              sidekickRt.armL = built.armL;
              sidekickRt.armR = built.armR;
              sidekickRt.legL = built.legL;
              sidekickRt.legR = built.legR;
              ctx.scene.add(built.group);
              skGroup = built.group;
            }
            const skTarget = sidekickTargetPos(f.pos, f.yaw);
            const skTargetY = state.world.heightAt(skTarget.x, skTarget.z);
            if (!sidekickRt.placed) {
              sidekickRt.pos = { x: skTarget.x, y: skTargetY, z: skTarget.z };
              sidekickRt.placed = true;
            } else {
              sidekickRt.pos = stepSidekickFollow(
                sidekickRt.pos,
                { x: skTarget.x, y: skTargetY, z: skTarget.z },
                dt,
              );
            }
            skGroup.visible = true;
            skGroup.position.set(
              sidekickRt.pos.x,
              sidekickRt.pos.y +
                (animSpeed > 0.5
                  ? Math.abs(Math.sin((now / 90) * swingFreq)) * 0.06
                  : 0),
              sidekickRt.pos.z,
            );
            skGroup.rotation.y = f.yaw + Math.PI;
            if (sidekickRt.armL && sidekickRt.armR && sidekickRt.legL && sidekickRt.legR) {
              sidekickRt.armL.rotation.x = swing;
              sidekickRt.armR.rotation.x = -swing;
              sidekickRt.legL.rotation.x = -swing;
              sidekickRt.legR.rotation.x = swing;
            }
          } else if (sidekickRt.group) {
            sidekickRt.group.visible = false;
          }
        }
        entry.glider.visible = f.gliding;
        // グライダー・スカイダイビングの姿勢（B-A9／0502 A-1）。
        // エンジンはスカイダイビング中に skydiving=true・gliding=false を
        // 立てるため、旧来の「gliding 内で vy < -12」は到達不能だった
        // （スカイダイビングが落下ポーズになっていた）。skydiving を先に
        // 見て腕を広げた自由落下ポーズにし、グライダー展開中の急降下では
        // 誤ってスカイダイビングポーズにならないよう vy での区別はやめた。
        // エモート中は後段のエモートのポーズが上書きする。
        const poseKind = skydivingPoseKind(f);
        if (poseKind === "skydiving") {
          // スカイダイビング：腕を広げる。
          entry.armL.rotation.z = 1.1;
          entry.armR.rotation.z = -1.1;
          entry.armL.rotation.x = -0.3;
          entry.armR.rotation.x = -0.3;
          entry.legL.rotation.x = 0.15;
          entry.legR.rotation.x = -0.15;
          entry.group.rotation.x = 0.15;
        } else if (poseKind === "glider") {
          // グライダー：両腕を上げて掴み、体をやや前傾。
          entry.armL.rotation.x = -2.6;
          entry.armR.rotation.x = -2.6;
          entry.armL.rotation.z = 0.15;
          entry.armR.rotation.z = -0.15;
          entry.legL.rotation.x = 0.1;
          entry.legR.rotation.x = -0.1;
          entry.group.rotation.x = 0.2;
        }
        // コントレイル（0502 #2／0502 A-2）：降下中はグライダーの後方に軌跡を引く。
        // スカイダイビング（自由落下）中も装備中のコントレイルが出る
        // （本家は自由落下こそコントレイルの主舞台）。エンジンは
        // スカイダイビング中に skydiving=true・gliding=false を立てるため
        // 両方を見る。描画はワールド座標の THREE.Line（頂点カラーで先細りにフェード）。
        {
          const c = entry.contrail;
          if (c) {
            // ロッカー装備の変更を反映する（プレイヤーのみ。毎フレームの
            // localStorage 読み＋JSON.parse は重いので 500ms 間引きする）。
            if (f.id === state.player.id) {
              const checkNow = performance.now();
              if (checkNow - lastContrailCheckAtRef.current > 500) {
                lastContrailCheckAtRef.current = checkNow;
                try {
                  const cur = getEquippedContrail();
                  if (cur && c.def?.id !== cur.id) c.def = cur;
                } catch {
                  // 装備が読めなければ今の軌跡のまま
                }
              }
            }
            c.tick += 1;
            if (shouldShowContrail(f)) {
              // 軌跡の起点：グライダーの後方（進行方向の逆・少し下）。
              const dirX = f.pos.x - prev.x;
              const dirZ = f.pos.z - prev.z;
              const dirLen = Math.hypot(dirX, dirZ);
              const behind = dirLen > 0.001 ? 1.2 / dirLen : 0;
              const point: Vec3 = {
                x: f.pos.x - dirX * behind,
                y: f.pos.y + 2.0,
                z: f.pos.z - dirZ * behind,
              };
              // dots スタイルは1フレームおきに点を足す（点々のパフ）。
              if (c.def?.style !== "dots" || c.tick % 2 === 0) {
                c.points = updateContrailTrail(c.points, point);
              }
            } else if (c.points.length > 0) {
              // 降下が終わったら古い方から2点ずつ消してフェードアウトする。
              c.points = c.points.slice(2);
            }
            // ジオメトリへ反映する（頂点カラーは先細りフェード）。
            const posAttr = c.line.geometry.getAttribute("position") as unknown as {
              setXYZ(i: number, x: number, y: number, z: number): void;
              needsUpdate: boolean;
            };
            const colAttr = c.line.geometry.getAttribute("color") as unknown as {
              setXYZ(i: number, x: number, y: number, z: number): void;
              needsUpdate: boolean;
            };
            const n = c.points.length;
            for (let i = 0; i < n; i++) {
              const pt = c.points[i];
              posAttr.setXYZ(i, pt.x, pt.y, pt.z);
              if (c.def) {
                const hv = parseInt(contrailSegmentColor(c.def, i, n).slice(1), 16);
                colAttr.setXYZ(
                  i,
                  ((hv >> 16) & 0xff) / 255,
                  ((hv >> 8) & 0xff) / 255,
                  (hv & 0xff) / 255,
                );
              } else {
                colAttr.setXYZ(i, 1, 1, 1);
              }
            }
            c.line.geometry.setDrawRange(0, n);
            posAttr.needsUpdate = true;
            colAttr.needsUpdate = true;
          }
        }
        // A-8（2026-11-27 Team A）：エモート中の武器・ツルハシ非表示のため、
        // rawEmoteForFighter は武器表示より前で計算する（旧位置はポーズ計算の
        // 後だったため持ち上げ。元の場所の重複定義は消してある）。
        const rawEmoteForFighter =
          f.id === state.player.id ? activeEmoteRef.current : (f.emote ?? null);
        // 武器を持っているスロットなら銃、空きスロットならツルハシを表示する。
        // 建築モード中は武器をしまい、設計図を持つ（B-11。A-8 の内訳）。
        // エモート中は武器・ツルハシとも表示しない（本家：エモート時に武器消失）。
        const hasWeapon = f.slots[f.currentSlot] != null;
        entry.weapon.visible =
          !f.gliding && !f.buildMode && hasWeapon && rawEmoteForFighter === null;
        // 武器の色分け（B-A10。武器種ごとのモデルまでは作らないが、箱の色で
        // 武器種が分かるようにする。kind は fortniteCombat.ts の WEAPONS
        // （ar／shotgun／smg／sniper／pistol）で、getWeapon は既に import 済み。
        // 毎フレーム色を付け直すので武器切替にも追従する）。
        if (hasWeapon) {
          let wdef: ReturnType<typeof getWeapon> | null = null;
          try {
            wdef = getWeapon(f.slots[f.currentSlot]!.defId);
          } catch {
            wdef = null;
          }
          const kindColor: Record<string, number> = {
            ar: 0x8d6e63,
            shotgun: 0xb71c1c,
            smg: 0x1565c0,
            sniper: 0x2e7d32,
            pistol: 0x616161,
          };
          const wc = wdef ? (kindColor[wdef.kind] ?? 0x222222) : 0x222222;
          (entry.weapon.material as unknown as { color: { set(n: number): void } }).color.set(wc);
        }
        entry.pickaxe.visible = !f.gliding && !hasWeapon && rawEmoteForFighter === null;
        // つるはしの振りモーション（1102 #10）：振り残り時間から角度を決める。
        // 0.4秒の振りの前半で振り下ろし、後半で戻す。振っていないときは 0。
        const swingLeft = f.pickaxeSwingLeft ?? 0;
        if (swingLeft > 0) {
          const prog = 1 - swingLeft / PICKAXE_SWING_TIME;
          entry.pickaxe.rotation.x = -Math.sin(prog * Math.PI) * 1.4;
          entry.armR.rotation.x = -Math.sin(prog * Math.PI) * 0.9;
        } else {
          entry.pickaxe.rotation.x = 0;
        }
        // エモートのポーズ（2026-11-25 音班 #1・1902 #2）：
        // プレイヤーは activeEmoteRef、ボットは f.emote（Team B が設定）を
        // 読み、歩行アニメを上書きして emotePose() の腕・体・回転を付ける。
        // ループしないボットのエモートは 2 秒でポーズを止める。
        // 挑発エモートの非表示（2330 #9・Team A のヘルパー）：設定オフの
        // とき、ボット（他プレイヤー）の挑発エモートはポーズを付けない
        // （描かない）。自分のエモートには適用しない。
        // rawEmoteForFighter は A-8 のため武器表示の前で計算済み。
        const activeEmoteForFighter =
          rawEmoteForFighter !== null &&
          f.id !== state.player.id &&
          isConfrontationalEmoteHidden(rawEmoteForFighter.id, settingsRef.current)
            ? null
            : rawEmoteForFighter;
        const playerEmote = activeEmoteForFighter;
        const emoteDef = playerEmote ? getEmoteById(playerEmote.id) : undefined;
        const emoteT = playerEmote ? (now - playerEmote.startedAt) / 1000 : 0;
        // ループしないボットのエモートは 2 秒でポーズを止める（期限切れ）。
        const botEmoteExpired =
          f.id !== state.player.id &&
          emoteDef !== undefined &&
          !emoteDef.loop &&
          emoteT > EMOTE_ONE_SHOT_SECONDS;
        // A-9（2026-11-27 Team A）：グループエモート（ハイファイブ）で参加者が
        // いないときは、片手を上げて待つポーズにする。wave 流用のポーズは手を
        // 振り続けるため、腕を上げたまま静止する形に上書きする。参加者＝同じ
        // エモートをしている他のファイター（プレイヤーは activeEmoteRef）。
        const soloGroupEmote =
          emoteDef?.group === true &&
          playerEmote != null &&
          !fighters.some(
            (other) =>
              other.id !== f.id &&
              (other.id === state.player.id
                ? activeEmoteRef.current?.id
                : other.emote?.id) === playerEmote.id,
          );
        if (playerEmote && emoteDef && !botEmoteExpired) {
          const basePose = emotePose(emoteDef.motion, emoteT);
          // 単独時は右手を上げたまま静止（手を振らない・左手は下ろす）。
          const pose = soloGroupEmote
            ? { ...basePose, armRx: 0, armRz: -2.6, armLx: 0, armLz: 0 }
            : basePose;
          entry.armL.rotation.x = pose.armLx;
          entry.armL.rotation.z = pose.armLz;
          entry.armR.rotation.x = pose.armRx;
          entry.armR.rotation.z = pose.armRz;
          // 脚も EmotePose の値を使う（2330 B-A7。旧版は 0 固定で下半身が棒立ちだった）。
          entry.legL.rotation.x = pose.legLx;
          entry.legR.rotation.x = pose.legRx;
          entry.group.position.y = f.pos.y + pose.bodyY;
          entry.group.rotation.x = pose.bodyRotX;
          entry.group.rotation.z = pose.bodyRotZ;
          // バス搭乗中のエモートは船首向きのまま踊る（f.yaw は搭乗中 0 の
          // ため、そのままでは船の進行方向と関係なく後ろを向いてしまう）。
          entry.group.rotation.y =
            (ridingBus ? busHeading : f.yaw + Math.PI) + pose.spinY;
        } else {
          entry.armL.rotation.z = 0;
          entry.armR.rotation.z = 0;
          entry.group.rotation.z = 0;
          // 姿勢ポーズ（B-A6。エモート中でないときだけ。f.grounded /
          // crouching / sliding はエンジン側の状態で既にある。
          // グライダー中・スカイダイビング中は B-A9 のポーズが優先のため、
          // ここではそのどちらでもないときだけジャンプ姿勢にする
          // （0502 A-1。旧版は !f.gliding だけで、スカイダイビング中に
          // 落下ポーズが B-A9 を上書きしていた）。
          if (f.downed === true) {
            // ダウン中：横たわる姿勢（A-3・2026-11-27 Team A）。
            // 転がり中（downedRollUntil が未来）は体を1回転させる。
            const rollUntil = f.downedRollUntil ?? 0;
            const rolling = rollUntil > state.time;
            const rollProg = rolling
              ? 1 - (rollUntil - state.time) / DOWNED_ROLL_DURATION_SEC
              : 0;
            entry.group.position.y = f.pos.y - 0.45;
            entry.group.rotation.x = rolling
              ? Math.PI / 2 + Math.max(0, Math.min(1, rollProg)) * Math.PI * 2
              : Math.PI / 2;
            entry.legL.rotation.x = -0.3;
            entry.legR.rotation.x = 0.3;
            entry.armL.rotation.z = 0.5;
            entry.armR.rotation.z = -0.5;
          } else if (ridingBus) {
            // バス搭乗中：甲板に直立する。エンジン上は grounded=false のため
            // この分岐がないと下の「ジャンプ・落下」ポーズ（脚を曲げ・腕を広げ）
            // になってしまい、甲板で落下ポーズのままになる。
            entry.group.position.y = f.pos.y;
            entry.group.rotation.x = 0;
          } else if (!f.grounded && !f.gliding && !f.skydiving) {
            // ジャンプ・落下：脚を曲げ、腕を少し広げる。
            entry.legL.rotation.x = -0.5;
            entry.legR.rotation.x = 0.3;
            entry.armL.rotation.z = 0.35;
            entry.armR.rotation.z = -0.35;
            entry.group.rotation.x = 0.08;
            entry.group.position.y = f.pos.y;
          } else if (f.sliding) {
            // スライド：体を低く倒す。
            entry.group.position.y = f.pos.y - 0.45;
            entry.group.rotation.x = 0.5;
            entry.legL.rotation.x = -0.9;
            entry.legR.rotation.x = -0.9;
          } else if (f.crouching) {
            // しゃがみ：体を低くし、脚を曲げる。
            entry.group.position.y = f.pos.y - 0.35;
            entry.group.rotation.x = 0.15;
            entry.legL.rotation.x = -0.7;
            entry.legR.rotation.x = -0.7;
          } else if (!f.gliding && !f.skydiving) {
            // 通常：ダッシュ時（speed > 7）はやや前傾（B-A5）。
            entry.group.position.y = f.pos.y;
            entry.group.rotation.x = speed > 7 ? 0.12 : 0;
          }
        }
        // エモーティコンの頭上表示（2330 #5）：表示時間が過ぎたら消す。
        if (entry.emoticon && entry.emoticon.sprite.visible && now > entry.emoticon.until) {
          entry.emoticon.sprite.visible = false;
        }
        // 足音（2026-11-25 音班 #12・1902 #5）：地上を歩く・走るたびに
        // 2.2m ごとに鳴らす。プレイヤーは常に、ボットは 25m 以内だけ。
        // 床材（木・石・鉄・土）で音色が変わり、上下階（2m以上の高低差）で
        // 音量が下がる。ボットの足音は可視化アイコンにもなる（#9）。
        // 2330 #16：しゃがみ中は足音を無音にする（本家 Movement 表で
        // Crouching は無音）。スプリント中（speed > 7）は音量 1.3倍・
        // 間隔を 2.2m → 1.8m に短くする。
        // 2330 #24：観戦中は音の基準位置を観戦対象（focusFighter）にし、
        // 観戦対象の足音は 0.5倍に小さくする（公式 v1.10）。
        // B-3（2026-11-27 Team B）：スライド中も足音を無音にし、代わりに
        // エンジン排出のスライド音（slide-start／slide）だけを鳴らす。
        // 従来は sliding 中は crouching=false のため足音が出ていた
        // （調査報告の「スライド中は足音も含めて完全に無音」は誤りで、
        // ここで初めて無音化する。報告書に明記）。
        if (f.alive && f.grounded && !f.gliding && speed > 0.5) {
          const acc = footstepAccRef.current;
          const nextAcc = (acc.get(f.id) ?? 0) + speed * dt;
          const sprinting = speed > 7;
          const stepInterval = sprinting ? 1.8 : 2.2;
          if (f.crouching || f.sliding) {
            // しゃがみ中は足音なし。蓄積を捨てて、立ち上がった直後に
            // 鳴らないようにする。
            acc.set(f.id, 0);
          } else if (nextAcc >= stepInterval) {
            acc.set(f.id, nextAcc - stepInterval);
            const isPlayer = f.id === state.player.id;
            const stepName = footstepSoundForSurface(footstepSurfaceAt(state, f));
            // 上下階：2m以上の高低差で音量を下げる（上 0.8倍・下 0.7倍）。
            // 観戦中は観戦対象との高低差で見る。
            const dy = f.pos.y - focusFighter.pos.y;
            const heightVol = dy > 2 ? 0.8 : dy < -2 ? 0.7 : 1;
            if (isPlayer) {
              try {
                playSound(stepName, { volume: 0.6 * (sprinting ? 1.3 : 1) });
              } catch {
                // 無音で続行
              }
            } else {
              const d = Math.hypot(
                f.pos.x - focusFighter.pos.x,
                f.pos.z - focusFighter.pos.z,
              );
              if (d <= 25) {
                // B-6（続き1）：dy（音源の高さ − 聞き手の高さ）を第5引数で渡す。
                // 返った sp.pitch（上にいるほど高く・下にいるほど低く）を
                // playSound に渡す。heightVol（上0.8倍・下0.7倍）はそのまま残す。
                // 遮蔽レイキャスト（B-6 続き2）は未実装：エンジン班送り。
                const sp = spatialParams(f.pos, focusFighter.pos, yawRef.current, 25, dy);
                if (sp.volume > 0.05) {
                  try {
                    // 味方ボットの足音は敵の半分（1502 #3・公式V.1.10）。
                    // ソロでは isTeammate が常に false のため倍率 1 で変わらない。
                    // 観戦対象の足音はさらに 0.5倍（2330 #24）。
                    // 可視化アイコン（pushVisualSound）は従来通り出す。
                    const isSpectateTarget =
                      spectateTarget !== null && f.id === spectateTarget.id;
                    playSound(stepName, {
                      volume:
                        sp.volume *
                        0.6 *
                        heightVol *
                        footstepVolumeMult(isTeammate(f, state.player)) *
                        (sprinting ? 1.3 : 1) *
                        (isSpectateTarget ? 0.5 : 1),
                      pan: sp.pan,
                      pitch: sp.pitch,
                    });
                    pushVisualSound("footstep", f.pos);
                  } catch {
                    // 無音で続行
                  }
                }
              }
            }
          } else {
            acc.set(f.id, nextAcc);
          }
        }
        // 描画距離外のボットは非表示（軽量第一。観戦中は観戦対象を中心に判定）
        if (f.id !== state.player.id) {
          const d = Math.hypot(f.pos.x - focusFighter.pos.x, f.pos.z - focusFighter.pos.z);
          entry.group.visible = d < drawDist;
        }
        // コントレイルの表示はグループの表示と連動させる（0502 #2）。
        if (entry.contrail) {
          entry.contrail.line.visible =
            entry.contrail.points.length > 1 && entry.group.visible;
        }
      }
      // 消えたキャラのグループを掃除
      for (const [id, entry] of ctx.chars) {
        if (!seen.has(id)) {
          entry.group.visible = false;
          if (entry.contrail) entry.contrail.line.visible = false;
        }
      }

      // 建築ピースの同期
      const pieceIds = new Set<number>();
      for (const piece of state.pieces) {
        pieceIds.add(piece.id);
        // エディットで穴が開いた壁・床・屋根は、描き直しの対象（開きタイルが変わったら作り直す）。
        // 2026-12-07 Team C：屋根はコーナー（roofCorners）で、階段は形状
        // （stairShape）で描き直しを判定する。旧版は屋根のコーナー変更・
        // 階段の形状変更で editKey が変わらず、描画が更新されなかった。
        const editKey =
          piece.type === "wall" || piece.type === "floor"
            ? pieceEditTiles(piece).join(",")
            : piece.type === "roof"
              ? roofCorners(piece).length > 0
                ? `r:${roofCorners(piece).join(",")}`
                : ""
              : piece.type === "stair"
                ? `s:${piece.stairShape ?? "full"}`
                : "";
        const prevEdited = ctx.pieceEdited.get(piece.id);
        let mesh = ctx.pieceMeshes.get(piece.id);
        if (mesh && prevEdited !== undefined && prevEdited !== editKey) {
          // 穴の開閉が変わった：古い描画を捨てて作り直す。
          ctx.scene.remove(mesh);
          mesh.traverse((obj) => {
            const m = obj as {
              geometry?: { dispose: () => void };
              material?: { dispose: () => void } | { dispose: () => void }[];
            };
            m.geometry?.dispose();
            if (Array.isArray(m.material)) m.material.forEach((x) => x.dispose());
            else m.material?.dispose();
          });
          ctx.pieceMeshes.delete(piece.id);
          mesh = undefined;
        }
        if (!mesh) {
          const matColor = piece.material === "wood" ? 0x9c7a4a : piece.material === "brick" ? 0xa85b4a : 0x8a97a5;
          // 素材ごとの色ばらつき（2026-12-07 Team C）：ピース id から決定的に
          // ±6% だけ明暗を振り、同じ素材の壁が並んでも板目の違いが見える。
          const jitter = 0.94 + ((((piece.id * 2654435761) >>> 0) % 100) / 100) * 0.12;
          const tintedColor = new THREE.Color(matColor).multiplyScalar(jitter).getHex();
          const mat = new THREE.MeshLambertMaterial({
            color: tintedColor,
            transparent: true,
            opacity: 0.92,
            // 素材模様 (板目・煉瓦・パネル)。描けなければ色だけ。
            map: (() => { try { return piecePatternTexture(THREE, piece.material); } catch { return null; } })(),
          });
          if (editKey !== "" && piece.type !== "stair") {
            // エディットした壁・床・屋根の描画（0702 #4・2026-11-27 配線）。
            // タイル指定があるピースは 3x3 の残りタイルで描く（開けたタイルだけ穴）。
            // 旧 boolean のみの壁（editTiles 未設定・edited=true）は従来通り
            // 中央の穴（wallHoleSegments）で描く。床・屋根の旧 boolean は
            // 中央タイル（[4]）の穴として描く（床・屋根は旧版では編集不可だったため実質なし）。
            const group = new THREE.Group();
            if (piece.type === "floor" || piece.type === "roof") {
              // 屋根のコーナー編集（2026-12-07 Team C）：ピラミッドのまま描き、
              // 上がったコーナーに小さいブロックを載せる。旧版は平板に
              // 置き換えていたため、どのコーナーが上がったか分からなかった。
              if (piece.type === "roof" && roofCorners(piece).length > 0) {
                const pyr = new THREE.Mesh(createRoofPyramidGeometry(THREE), mat);
                pyr.rotation.y = Math.PI / 4;
                group.add(pyr);
                for (const c of roofCorners(piece)) {
                  const block = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.6, 1.8), mat);
                  // コーナー番号 0=奥左・1=奥右・2=手前左・3=手前右。
                  // グループのローカル +z は奥（facing の逆）になる。
                  block.position.set(c % 2 === 1 ? 1 : -1, 0.9, c >= 2 ? -1 : 1);
                  group.add(block);
                }
              } else {
                // 水平面のタイル（floorTileSegments）。屋根は底面に置くため
                // dy を -1.85 にずらす（ピラミッドの代わりに平板で描く。穴が
                // 見えるための妥協。ピラミッドに穴を開ける CSG は対象外）。
                const segs =
                  piece.editTiles !== undefined
                    ? floorTileSegments(pieceEditTiles(piece))
                    : floorTileSegments([4]);
                const dyShift = piece.type === "roof" ? -1.85 : 0;
                for (const seg of segs) {
                  const sub = new THREE.Mesh(new THREE.BoxGeometry(seg.w, seg.h, seg.d), mat);
                  sub.position.set(seg.dx, seg.dy + dyShift, seg.dz);
                  group.add(sub);
                }
              }
            } else {
              const segs = piece.editTiles !== undefined ? wallTileSegments(pieceEditTiles(piece)) : wallHoleSegments();
              for (const seg of segs) {
                const sub = new THREE.Mesh(new THREE.BoxGeometry(seg.w, seg.h, seg.d), mat);
                sub.position.set(seg.dx, seg.dy, seg.dz);
                group.add(sub);
              }
            }
            // ピースの向きに合わせて回転させる（タイルの左右をエンジンと一致させる）。
            group.rotation.y = piece.facing ?? 0;
            mesh = group;
          } else if (piece.type === "stair") {
            // B-2：階段は箱ではなく三角柱（ウェッジ）で描く。
            // 寸法は幅 4m・奥行き 4m・高さ 4m。facing 方向へ上る向きに配置する
            // （rotation.y = facing + π/2。Team C と共通の約束）。
            const wedge = new THREE.Mesh(createStairWedgeGeometry(THREE), mat);
            wedge.rotation.y = (piece.facing ?? 0) + Math.PI / 2;
            // 階段の形状（D-8・2026-12-07 Team C）：half は半分の幅、
            // angled は斜め 45°の階段。形状変更は editKey で描き直す。
            if (piece.stairShape === "half") wedge.scale.x = 0.5;
            else if (piece.stairShape === "angled") wedge.rotation.y += Math.PI / 4;
            mesh = wedge;
          } else if (piece.type === "roof") {
            // B-3：屋根は薄い平板ではなくピラミッドで描く。
            // ConeGeometry（半径 2.83＝2√2、高さ 1.5、4セグメント）。
            // 正方形の底面がセルに合うよう π/4 回転させる
            // （Team C と共通の約束：底面 4×4m は baseY+level*4、
            // 頂点は中心で baseY+level*4+1.5）。
            const pyramid = new THREE.Mesh(createRoofPyramidGeometry(THREE), mat);
            pyramid.rotation.y = Math.PI / 4;
            mesh = pyramid;
          } else {
            mesh = new THREE.Mesh(
              new THREE.BoxGeometry(4, piece.type === "floor" ? 0.3 : 4, 4),
              mat,
            );
          }
          ctx.scene.add(mesh);
          ctx.pieceMeshes.set(piece.id, mesh);
          ctx.pieceEdited.set(piece.id, editKey);
          // ひび割れ表示（マップ #27）用に素材の元の色を覚えておく。
          (mesh as unknown as { userData: { baseColor: number } }).userData.baseColor = tintedColor;
        }
        // 建築ピースのHP連動のひび割れ表示（マップ #27・軽量版）。
        // 重いテクスチャは使わず、HPが減るほど色を暗くするだけにする
        // （学校PCの軽さを考慮。HP100%で1.0倍・HP0%で0.55倍）。
        // 模様（木＝板目・レンガ＝煉瓦・金属＝パネル）は次ラウンド送り。
        // 2026-12-07 Team C：HP 0.05 刻み・黄色状態が変わったときだけ
        // 塗り直す。旧版は毎フレーム全ピースを traverse していた。
        {
          const hpRatio = piece.maxHp > 0 ? Math.max(0, Math.min(1, piece.hp / piece.maxHp)) : 1;
          const hpStep = Math.round(hpRatio * 20);
          const ud = mesh as unknown as { userData?: { baseColor?: number; hpStep?: number; hpPending?: boolean } };
          const pendingNow = piece.pending === true;
          if (ud.userData?.hpStep !== hpStep || ud.userData?.hpPending !== pendingNow) {
            const darken = 0.55 + 0.45 * hpRatio;
            // 黄色の未完成ピースは黄色で描く（D-27）。
            const base = pendingNow ? 0xffd54f : (ud.userData?.baseColor ?? 0x9c7a4a);
            mesh.traverse((obj) => {
              const m = obj as unknown as { material?: { color?: { setHex: (h: number) => void; multiplyScalar: (s: number) => void } } };
              if (m.material?.color) {
                m.material.color.setHex(base);
                m.material.color.multiplyScalar(darken);
              }
            });
            if (ud.userData) {
              ud.userData.hpStep = hpStep;
              ud.userData.hpPending = pendingNow;
            }
          }
        }
        mesh.position.set(
          piece.gx * 4,
          // エンジン（rayHitPiece）と同じ位置に置く。+2 だと半セルずれて見える。
          // 高さはピースのあるセルの地形に載せる（level は地面からの段数）。
          // 地形高 2〜20m に対して level*4+2 の絶対高さでは丘の上の壁が地中に埋もれる。
          state.world.heightAt(piece.gx * 4, piece.gz * 4) + piece.level * 4 + 2,
          piece.gz * 4,
        );
        const d = Math.hypot(mesh.position.x - state.player.pos.x, mesh.position.z - state.player.pos.z);
        mesh.visible = d < drawDist;
      }
      for (const [id, mesh] of ctx.pieceMeshes) {
        if (!pieceIds.has(id)) {
          ctx.scene.remove(mesh);
          mesh.traverse((obj) => {
            const m = obj as {
              geometry?: { dispose: () => void };
              material?: { dispose: () => void } | { dispose: () => void }[];
            };
            m.geometry?.dispose();
            if (Array.isArray(m.material)) m.material.forEach((x) => x.dispose());
            else m.material?.dispose();
          });
          ctx.pieceMeshes.delete(id);
          ctx.pieceEdited.delete(id);
        }
      }

      // ドアの同期（0702 #8）：state.doors と同数の扉グループを作り、
      // 開閉でヒンジ回転させる。閉じているときだけ開口部を塞ぐ。
      {
        const doorIds = new Set<number>();
        for (const door of state.doors) {
          doorIds.add(door.id);
          let group = ctx.doorMeshes.get(door.id);
          if (!group) {
            const mat = new THREE.MeshLambertMaterial({ color: 0x6b4a2f });
            const panel = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);
            panel.scale.set(door.width, door.height, 0.15);
            panel.position.set(door.width / 2, 0, 0);
            group = new THREE.Group();
            group.add(panel);
            ctx.scene.add(group);
            ctx.doorMeshes.set(door.id, group);
          }
          // ヒンジはドアの左端（接線の -側）。開くと約72°回転する。
          const tx = Math.cos(door.rotY);
          const tz = Math.sin(door.rotY);
          group.position.set(
            door.x - tx * (door.width / 2),
            door.y + door.height / 2,
            door.z - tz * (door.width / 2),
          );
          group.rotation.y = -door.rotY + (door.open ? -1.25 : 0);
          const dd = Math.hypot(group.position.x - state.player.pos.x, group.position.z - state.player.pos.z);
          group.visible = dd < drawDist;
        }
        for (const [id, group] of ctx.doorMeshes) {
          if (!doorIds.has(id)) {
            ctx.scene.remove(group);
            group.traverse((obj) => {
              const m = obj as {
                geometry?: { dispose: () => void };
                material?: { dispose: () => void } | { dispose: () => void }[];
              };
              m.geometry?.dispose();
              if (Array.isArray(m.material)) m.material.forEach((x) => x.dispose());
              else m.material?.dispose();
            });
            ctx.doorMeshes.delete(id);
          }
        }
      }

      // 建物の内装の近距離表示（2026-12-07 Team B）：床・階段・家具は
      // プレイヤーから 150m 以内の建物のものだけ表示する。壁・屋根・窓の
      // 外観は常時表示のため、遠くから建物が消えることはない。学校PCの
      // ドローコール対策（内装は全棟で数百メッシュある）。
      for (const entry of ctx.interiorGroups) {
        const di = Math.hypot(entry.x - state.player.pos.x, entry.z - state.player.pos.z);
        entry.group.visible = di < 150;
      }

      // 建築ゴースト（1502項目11）：建築モードで配置先セルに半透明表示。
      // 置ける場所は水色（B-10。本家は Light Blue。旧 緑 0x4caf50）、
      // 障害物があって黄色の未完成になる場所は黄色（D-27）、
      // 置けない場所（素材不足・重なり・範囲外）は赤。
      // 2026-12-07 Team C：エディット中は隠す（配置プレビューと紛らわしい
      // ため）。形状もピース種別に合わせる（壁・床＝箱、階段＝ウェッジ、
      // 屋根＝ピラミッド）。壁・階段は facing 方向へ回転させ、向き目印
      // （ghostTick）も一緒に回す。
      if (ctx.ghostMesh) {
        const gp = state.player;
        const showGhost =
          gp.alive && gp.buildMode && !gp.editing && state.mode !== "zeroBuild" &&
          (scr === "playing" || scr === "bus");
        ctx.ghostMesh.visible = showGhost;
        if (showGhost) {
          const target = pieceTarget(state, gp, gp.selectedPiece);
          const ok = canPlacePiece(state, gp, gp.selectedPiece);
          // 黄色の未完成になるか（置けるときだけ判定する）。
          const pending = ok && placeWouldBePending(state, gp, gp.selectedPiece);
          const ghost = ctx.ghostMesh as unknown as InstanceType<ThreeModule["Mesh"]>;
          // ゴーストの形状キャッシュ（Mesh の geometry と同じ型で持つ。
          // ExtrudeGeometry／ConeGeometry はそのままでは代入できないため
          // unknown 経由でキャストする）。
          type GhostGeo = InstanceType<ThreeModule["Mesh"]>["geometry"];
          const ud = ghost.userData as {
            wedgeGeo?: GhostGeo;
            pyramidGeo?: GhostGeo;
            boxGeo?: GhostGeo;
          };
          if (!ud.boxGeo) ud.boxGeo = ghost.geometry;
          if (!ud.wedgeGeo) ud.wedgeGeo = createStairWedgeGeometry(ctx.THREE) as unknown as GhostGeo;
          if (!ud.pyramidGeo) ud.pyramidGeo = createRoofPyramidGeometry(ctx.THREE) as unknown as GhostGeo;
          const tick = ghost.getObjectByName("ghostTick");
          const facing = placementFacing(gp);
          if (gp.selectedPiece === "stair") {
            ghost.geometry = ud.wedgeGeo;
            ghost.scale.set(1, 1, 1);
            ghost.rotation.y = facing + Math.PI / 2;
            if (tick) {
              tick.visible = true;
              tick.position.set(2.05, 0, 0);
            }
          } else if (gp.selectedPiece === "roof") {
            ghost.geometry = ud.pyramidGeo;
            ghost.scale.set(1, 1, 1);
            ghost.rotation.y = Math.PI / 4;
            if (tick) tick.visible = false;
          } else if (gp.selectedPiece === "floor") {
            ghost.geometry = ud.boxGeo;
            ghost.scale.set(1, 0.3 / 4, 1);
            ghost.rotation.y = 0;
            if (tick) tick.visible = false;
          } else {
            ghost.geometry = ud.boxGeo;
            ghost.scale.set(1, 1, 1);
            ghost.rotation.y = facing;
            if (tick) {
              tick.visible = true;
              tick.position.set(0, 0, -2.05);
            }
          }
          ghost.position.set(
            target.gx * 4,
            state.world.heightAt(target.gx * 4, target.gz * 4) + target.level * 4 + 2,
            target.gz * 4,
          );
          const gm = ghost.material as InstanceType<ThreeModule["MeshBasicMaterial"]>;
          gm.color.set(pending ? 0xffeb3b : ok ? 0x4fc3f7 : 0xe53935);
        }
      }
      // 壊れたプロップを消す（1502項目10）：hp=0 のプロップの
      // インスタンス行列をゼロ倍率にして見えなくする（InstancedMesh は
      // 削除できないため）。一度だけ処理する。
      if (ctx.propInstances.length > 0) {
        const zero = new ctx.THREE.Matrix4().makeScale(0, 0, 0);
        for (const entry of ctx.propInstances) {
          if (entry.hidden) continue;
          if (entry.prop.hp === undefined || entry.prop.hp > 0) continue;
          entry.hidden = true;
          for (const part of entry.parts) {
            part.mesh.setMatrixAt(part.index, zero);
            part.mesh.instanceMatrix.needsUpdate = true;
          }
        }
      }

      // ルートの同期（共有ジオメトリ、個別メッシュは最大 240 個まで再利用。
      // 宝箱の中身（1箱4件）で 120 件を超えるため、宝箱班で 120 → 240 に上げた）
      state.loot.slice(0, 240).forEach((item, i) => {
        let mesh = ctx.lootMeshes[i];
        if (!mesh) {
          mesh = new THREE.Mesh(ctx.lootGeo, new THREE.MeshLambertMaterial({ color: 0xffffff }));
          ctx.scene.add(mesh);
          ctx.lootMeshes[i] = mesh;
        }
        (mesh.material as InstanceType<ThreeModule["MeshLambertMaterial"]>).color.set(RARITY_COLORS[item.rarity] ?? "#ffffff");
        mesh.position.set(item.pos.x, item.pos.y + 0.6 + Math.sin(now / 400 + i) * 0.15, item.pos.z);
        mesh.rotation.y = now / 900 + i;
        const d = Math.hypot(item.pos.x - state.player.pos.x, item.pos.z - state.player.pos.z);
        mesh.visible = d < drawDist;
      });
      for (let i = state.loot.length; i < ctx.lootMeshes.length; i++) {
        const m = ctx.lootMeshes[i];
        if (m) m.visible = false;
      }

      // 宝箱の同期（2026-11-26 Team D）：本体＋蓋＋ビーコンのグループで表示。
      // 未開封だけ表示。開封で蓋が開きビーコンが消える（setChestOpened）。
      const seenChestIds = new Set<number>();
      for (const chest of state.chests) {
        seenChestIds.add(chest.id);
        let group = ctx.chestMeshes.get(chest.id);
        if (!group) {
          group = buildChestMesh(ctx.THREE, chest);
          ctx.scene.add(group);
          ctx.chestMeshes.set(chest.id, group);
        }
        // 位置は毎フレーム更新（試合をまたいで id が再利用されても古い位置に残らない）。
        group.position.set(chest.pos.x, chest.pos.y, chest.pos.z);
        setChestOpened(group, chest.opened);
        const d = Math.hypot(chest.pos.x - state.player.pos.x, chest.pos.z - state.player.pos.z);
        group.visible = !chest.opened && d < drawDist;
      }
      for (const [id, group] of ctx.chestMeshes) {
        if (!seenChestIds.has(id)) group.visible = false;
      }

      // 宝箱の音：開封された宝箱があれば「chest」を鳴らす。近く（15m以内）に
      // 未開封の宝箱があれば、近づくほど大きくなる連続シマーで位置を知らせる
      // （2330 #20。旧実装は3秒に1回のパンなし110Hzハム音だった）。
      const newlyOpenedChests: Chest[] = [];
      let nearestChestDist = Infinity;
      let nearestChest: Chest | null = null;
      for (const chest of state.chests) {
        if (chest.opened) {
          if (!openedChestIdsRef.current.has(chest.id)) {
            openedChestIdsRef.current.add(chest.id);
            newlyOpenedChests.push(chest);
          }
        } else {
          // 2330 #24：観戦中は観戦対象（focusFighter）からの距離で見る。
          const d = Math.hypot(chest.pos.x - focusFighter.pos.x, chest.pos.z - focusFighter.pos.z);
          if (d < nearestChestDist) {
            nearestChestDist = d;
            nearestChest = chest;
          }
        }
      }
      if (newlyOpenedChests.length > 0) {
        // 宝箱の開封音（1902 #8）：開封した宝箱ごとに位置付きで鳴らす。
        // 60mで無音になる距離減衰＋パン付き。遠くのボットの開封は小さく聞こえる。
        // 一度に3個まで（同フレームの大量開封で重ならないように）。
        for (const chest of newlyOpenedChests.slice(0, 3)) {
          try {
            const sp = spatialParams(chest.pos, focusFighter.pos, yawRef.current, 60);
            if (sp.volume > 0.02) {
              playSound("chest", { volume: sp.volume, pan: sp.pan });
              // B-3：宝箱の上下を矢印で表示（宝箱の高さ − 観戦対象の高さ）。
              pushVisualSound("chest", chest.pos, visualVertical(chest.pos.y - focusFighter.pos.y));
            }
          } catch { /* 音班の実装待ちでも続行 */ }
        }
      }
      // 宝箱の接近シマー（2330 #20）：未開封の宝箱に近づくほど大きくなる
      // 連続シマー（キラキラした高音・ステレオパン付き）。開封音とは別に
      // 毎フレーム駆動し、15mより遠い・宝箱が無い・試合中以外は止める。
      if (scr === "playing" || scr === "bus") {
        if (nearestChest !== null && nearestChestDist <= CHEST_HUM_RANGE) {
          try {
            const sp = spatialParams(
              nearestChest.pos,
              focusFighter.pos,
              yawRef.current,
              CHEST_HUM_RANGE,
            );
            if (sp.volume > 0.02) {
              startChestShimmer();
              updateChestShimmer(sp.volume, sp.pan);
            } else {
              stopChestShimmer();
            }
          } catch {
            // 音班の実装待ちでも続行
          }
        } else {
          try {
            stopChestShimmer();
          } catch {
            // 音班の実装待ちでも続行
          }
        }
      } else {
        try {
          stopChestShimmer();
        } catch {
          // 音班の実装待ちでも続行
        }
      }

      // Moments イントロ（2330 #14）：バスから降りた瞬間（bus→playing の
      // 遷移。手動降下・バス終端の自動降下のどちらも）に、装備中のロビーBGM
      // を1ループ（16秒）だけ流す。試合中に BGM が流れ続けないよう
      // 自動で止まる。
      if (prevPhaseRef.current === "bus" && state.phase === "playing") {
        try {
          // B-10：装備中のコントレイルIDを渡す。ミュージカルコントレイル
          // 装備時も実音源が無い現状は既定のロビーBGMイントロにフォールバック
          // する（startBusDropIntro 側の仕様。ライセンス曲の捏造はしない）。
          startBusDropIntro(getEquippedContrail()?.id ?? null);
        } catch {
          // 音班の実装待ちでも続行
        }
      }
      prevPhaseRef.current = state.phase;

      // 勝利画面で1回きりのエモートが2秒を超えたら止める（2330 #7）。
      // 試合中の自動キャンセル（shouldCancelEmote）は playing/bus の
      // 入力処理の中にしかないため、勝利画面ではここで止める。
      // ループするエモートは踊り続ける（Bキー／ホイールで変えられる）。
      if (screenRef.current === "victory" && activeEmoteRef.current) {
        const victoryEmoteDef = getEmoteById(activeEmoteRef.current.id);
        if (
          victoryEmoteDef &&
          !victoryEmoteDef.loop &&
          now - activeEmoteRef.current.startedAt >
            EMOTE_ONE_SHOT_SECONDS * 1000
        ) {
          cancelEmote();
        }
      }

      // グライダーの風切り音（#8・1902 #4/#6）：プレイヤーがグライダー中は
      // ループを鳴らし、降下速度に連動した連続値で大きくする（2330 #25。
      // 旧：ダイブ時 1・それ以外 0.6 の2段階。グライダーの降下 6〜18m/s を
      // 0.53〜1.0 に写す。写像は設計値で、本家の数値出典はない）。
      // グライダー無しで速く落下中（vy < -12）も落下速度に応じた風音を鳴らす。
      // 着地したら止める。ボットのグライダー中・スカイダイビング中は、
      // 近い順に最大3人まで 0.9秒に1回、距離減衰付きの風音（1回分）を鳴らす
      // （0502 A-3。旧：グライダー中のボットだけ。スカイダイビング中の
      // ボットが対象外で、自分の落下音だけ聞こえる非対称だった。
      // 旧：最も近い1人だけ。やりすぎない範囲で3人までに留める）。
      // ストーム内の風音（#14）：プレイヤーがストーム円の外にいるときだけ鳴らす。
      try {
        const playerFallingFast =
          !state.player.gliding &&
          !state.player.grounded &&
          state.player.alive &&
          state.player.vy < -12;
        // B-13：最も近い敵グライダーの接近速度（前ティックからのプレイヤーへの
        // 距離の減少速度。直近のグライダー中の敵について、前ティックの距離を
        // gliderApproachRef に保持し、(前回距離 − 今回距離) / 経過秒で計算）。
        // 敵グライダーがいない・初回（前ティックの記録なし）のときは undefined
        // （setGliderWindLevel は第2引数なし＝従来通り、前回の率を維持）。
        let gliderDoppler: number | undefined;
        {
          const glidingEnemies = state.bots.filter((b) => shouldPlayBotGliderWind(b));
          let nearest: { id: string; d: number } | null = null;
          for (const b of glidingEnemies) {
            const d = Math.hypot(
              b.pos.x - focusFighter.pos.x,
              b.pos.z - focusFighter.pos.z,
            );
            if (d < 80 && (!nearest || d < nearest.d)) nearest = { id: b.id, d };
          }
          if (nearest) {
            const prev = gliderApproachRef.current.get(nearest.id);
            if (prev) {
              const dtSec = (now - prev.at) / 1000;
              if (dtSec > 0) {
                const approachSpeed = (prev.dist - nearest.d) / dtSec;
                gliderDoppler = dopplerRate(approachSpeed);
              }
            }
          }
          // 前ティックの記録を更新（次ティックの接近速度の計算用）。
          // グライダーをやめた敵の記録は残さない。
          const next = new Map<string, { dist: number; at: number }>();
          for (const b of glidingEnemies) {
            const d = Math.hypot(
              b.pos.x - focusFighter.pos.x,
              b.pos.z - focusFighter.pos.z,
            );
            next.set(b.id, { dist: d, at: now });
          }
          gliderApproachRef.current = next;
        }
        if (state.player.gliding) {
          startGliderWind();
          const descent = Math.abs(state.player.vy);
          const level = Math.min(1, 0.3 + (descent / 18) * 0.7);
          if (gliderDoppler !== undefined) setGliderWindLevel(level, gliderDoppler);
          else setGliderWindLevel(level);
        } else if (playerFallingFast) {
          startGliderWind();
          const level = Math.min(1, Math.abs(state.player.vy) / 25);
          if (gliderDoppler !== undefined) setGliderWindLevel(level, gliderDoppler);
          else setGliderWindLevel(level);
        } else {
          stopGliderWind();
        }
        // B-11：バイオームアンビエントの駆動（1 秒に 1 回程度の間引き）。
        // グライダー中は setBiomeAmbient 側でループを止める（v8.10）。
        if (now - lastBiomeAmbientAtRef.current >= 1000) {
          lastBiomeAmbientAtRef.current = now;
          try {
            setBiomeAmbient(biomeAt(state.player.pos.x, state.player.pos.z), {
              gliding: state.player.gliding,
              nearWater: nearWaterAt(
                state.player.pos.x,
                state.player.pos.z,
                state.world.lakes ?? [],
              ),
            });
          } catch {
            // アンビエントの失敗は試合を妨げない
          }
        }
        if (now - lastBotGliderWindAtRef.current > 900) {
          // 観戦中は観戦対象（focusFighter）を基準にする（2330 #24）。
          const glidingBots = state.bots
            .filter((b) => shouldPlayBotGliderWind(b))
            .map((b) => ({
              b,
              d: Math.hypot(
                b.pos.x - focusFighter.pos.x,
                b.pos.z - focusFighter.pos.z,
              ),
            }))
            .filter((x) => x.d < 80)
            .sort((a, b) => a.d - b.d)
            .slice(0, 3);
          if (glidingBots.length > 0) {
            lastBotGliderWindAtRef.current = now;
            for (const { b } of glidingBots) {
              const sp = spatialParams(b.pos, focusFighter.pos, yawRef.current, 80);
              if (sp.volume > 0.05) {
                try {
                  playSound("glider-wind", { volume: sp.volume * 0.8, pan: sp.pan });
                } catch {
                  // 無音で続行
                }
              }
            }
          }
        }
        const stormDist = Math.hypot(
          state.player.pos.x - state.storm.center.x,
          state.player.pos.z - state.storm.center.z,
        );
        if (
          state.storm.enabled &&
          state.phase === "playing" &&
          state.player.alive &&
          stormDist > state.storm.radius
        ) {
          startStormWind();
        } else {
          stopStormWind();
        }
        // バスエンジン音（2330 #18）：bus フェーズ中はループを鳴らし続け、
        // 降下して playing になったら止める（startGame でも開始済み。
        // ここで毎フレーム確認するため、AudioContext の準備遅れでも鳴る）。
        if (state.phase === "bus") {
          startBusEngine();
        } else {
          stopBusEngine();
        }
        // ストームの音（2330 #19）：縮小中はアンビエントを鳴らし続け、
        // 縮小前10秒はチクタク音を鳴らす。それ以外は両方止める。
        // ストーム無効（クリエ等）・試合中以外は止める。
        if (state.storm.enabled && scr === "playing") {
          if (state.storm.state === "shrinking") {
            startStormAmbient();
            stopStormTick();
          } else if (
            state.storm.state === "waiting" &&
            stormTimeLeft(state) <= STORM_TICK_COUNTDOWN_SECONDS &&
            stormTimeLeft(state) > 0
          ) {
            stopStormAmbient();
            startStormTick();
          } else {
            stopStormAmbient();
            stopStormTick();
          }
        } else {
          stopStormAmbient();
          stopStormTick();
        }
      } catch {
        // 音班の実装待ちでも続行
      }

      // ストーム円（ストームなしのモード＝クリエでは表示しない）。
      ctx.stormMesh.visible = state.storm.enabled;
      ctx.stormMesh.position.set(state.storm.center.x, 110, state.storm.center.z);
      ctx.stormMesh.scale.set(Math.max(1, state.storm.radius), 1, Math.max(1, state.storm.radius));
      // ゆっくり回転させて脈打つように見せる (2026-12-18)。
      ctx.stormMesh.rotation.y += dt * 0.06;
      const stormMat = ctx.stormMesh.material as unknown as { opacity?: number };
      if (stormMat) stormMat.opacity = 0.5 + Math.sin(state.time * 1.6) * 0.08;
      // バス（ゴーイングメリー号。チケット2）：船の甲板が乗客の足元に来る
      // よう busPos そのものに置く。旧実装の +40 は船を乗客の頭上 40m に
      // 浮かせ、三人称カメラの画角外にしていた（「バスが無い」の原因）。
      ctx.busGroup.visible = state.phase === "bus";
      if (state.phase === "bus") {
        ctx.busGroup.position.set(state.busPos.x, state.busPos.y, state.busPos.z);
        ctx.busGroup.rotation.y = Math.atan2(
          state.world.busTo.x - state.world.busFrom.x,
          state.world.busTo.z - state.world.busFrom.z,
        );
      }
      // ランチパッドの同期（1102 #13。state.launchPads と同数まで作り直しなしで再利用）。
      state.launchPads.slice(0, 8).forEach((pad, i) => {
        let mesh = ctx.padMeshes[i];
        if (!mesh) {
          mesh = new THREE.Mesh(
            new THREE.CylinderGeometry(LAUNCHPAD_RADIUS, LAUNCHPAD_RADIUS, 0.25, 20),
            new THREE.MeshLambertMaterial({ color: 0x00e5ff }),
          );
          ctx.scene.add(mesh);
          ctx.padMeshes[i] = mesh;
        }
        mesh.position.set(pad.x, pad.y + 0.15, pad.z);
        const d = Math.hypot(pad.x - state.player.pos.x, pad.z - state.player.pos.z);
        mesh.visible = d < drawDist;
      });
      for (let i = state.launchPads.length; i < ctx.padMeshes.length; i++) {
        const m = ctx.padMeshes[i];
        if (m) m.visible = false;
      }

      // ピン／マーカーの3D表示（1102 #8。黄色いダイヤ。置いてから60秒で消える）。
      // 危険マーカー（2102 #4）は赤いダイヤ。
      const mk = markerRef.current;
      const nowMs = Date.now();
      if (ctx.markerMesh) {
        // 着地点ピンは降下中は消えず、着地したら通常マーカー（60秒）になる。
        if (mk?.landing && scr === "playing" && state.player.alive && state.player.grounded && !state.player.gliding && !state.player.skydiving) {
          mk.landing = false;
          mk.at = nowMs;
        }
        if (mk && (mk.landing || nowMs - mk.at < 60000)) {
          ctx.markerMesh.visible = true;
          (ctx.markerMesh.material as InstanceType<ThreeModule["MeshLambertMaterial"]>).color.set(
            mk.danger ? 0xe53935 : 0xffd54f,
          );
          ctx.markerMesh.position.set(mk.x, mk.y + 1.2 + Math.sin(now / 300) * 0.2, mk.z);
          ctx.markerMesh.rotation.y = now / 600;
        } else {
          ctx.markerMesh.visible = false;
          if (mk && !mk.landing && nowMs - mk.at >= 60000) markerRef.current = null;
        }
      }

      // 影の追従（高画質のみ）: ライトをプレイヤー中心に寄せる
      if (ctx.dirLight.castShadow) {
        ctx.dirLight.position.set(state.player.pos.x + 300, 500, state.player.pos.z + 200);
        ctx.dirLight.target.position.set(state.player.pos.x, 0, state.player.pos.z);
        ctx.dirLight.target.updateMatrixWorld();
      }

      // 三人称カメラ: 背後 6m・上 3m（CAM_DIST 固定。ホイールズームは廃止）。
      // カメラは pos - forward*dist に置く。forward=(-sin yaw, -cos yaw) なので
      // -forward=(+sin yaw, +cos yaw)。ここを - にするとカメラが前方（顔側）に来て、
      // W でキャラが画面手前に近づき D が画面左へ動く（2026-11-24 修正）。
      // ピッチ ±1.45rad（約±83°）でのカメラ位置：
      // 水平オフセットは cos(1.45)*6 ≒ 0.72m まで縮むが、キャラの体半径（約0.5m）
      // より外側に残るためキャラにめり込まない。上下は camY = pos.y+3∓5.96m で、
      // 下向き（見下ろし）時は上空へ、上向き時は地面すれすれへ行くが、下側は
      // heightAt+0.6 のクランプで地形にめり込まない（実機での見え方は要確認）。
      // カメラの壁すり抜け防止（1102 #9）：頭（pos.y+2）からカメラ予定位置へ
      // レイを飛ばし、地形・建物に当たったらその手前まで距離を短縮する
      // （最小 1.2m）。建築ピースも判定する（2102 #3。1102 #9 の残り）。
      // ピースは数が多いため頭から 8m 以内のものだけに絞る。
      // A-3：カメラキック（リコイル）。実効ピッチ／ヨーに focusFighter の
      // recoilPitch／recoilYaw（Team A が追加。発射時に加算され、時定数
      // 0.12秒で減衰。recoilPitch は 0.15 rad でクランプ）を加算する。
      // pitchRef／yawRef 自体は書き換えない（入力の発生源のため）。
      // バス搭乗中のシネマティックカメラ（チケット2）：船首の前方・斜め上から
      // 船全体（ゴーイングメリー号＋気球）と甲板の乗客を写す。従来の三人称
      // カメラ（後方 6m）では船が画角外で、自分の後頭部しか見えなかった。
      // 降下（スカイダイビング／グライダー）に入ったら通常の三人称に戻る。
      // この分岐中はカメラの壁すり抜けレイ（12段×建物走査）も走らない。
      const ridingBusCam =
        state.phase === "bus" &&
        !state.player.skydiving &&
        !state.player.gliding &&
        !state.player.grounded;
      if (ridingBusCam) {
        // バス搭乗中は視点（マウス／右スティック／タッチ）でバスの周りを
        // 自由に回れる（オービットカメラ）。yaw/pitch は通常の三人称と同じ
        // 向き：カメラは中心から dir 方向に置かれ、中心を見る。
        const BUS_CAM_DIST = 34;
        const bp = Math.max(-1.2, Math.min(1.2, pitchRef.current));
        const bcy = Math.cos(bp);
        const bsy = Math.sin(bp);
        const bdx = Math.sin(yawRef.current) * bcy;
        const bdz = Math.cos(yawRef.current) * bcy;
        const bdy = -bsy;
        const cx0 = state.busPos.x;
        const cy0 = state.busPos.y + 5;
        const cz0 = state.busPos.z;
        ctx.camera.position.set(
          cx0 + bdx * BUS_CAM_DIST,
          cy0 + bdy * BUS_CAM_DIST,
          cz0 + bdz * BUS_CAM_DIST,
        );
        ctx.camera.lookAt(cx0, cy0, cz0);
      } else {
      const effPitch = pitchRef.current + (focusFighter.recoilPitch ?? 0);
      const effYaw = yawRef.current + (focusFighter.recoilYaw ?? 0);
      // A-3（2026-11-27 13巡）：スライド中のカメラシェイク。振幅 ~0.15 度
      // （0.0026 rad）・~10Hz（2π×10/1000 ≒ 0.0628 /ms）のサイン波を
      // 視点（yaw／pitch）に加える。performance.now() ベース（now）。
      // スライド中でないときは振幅 0 で揺れを残さない。pitchRef／yawRef
      // 自体は書き換えない（ADS・スコープ・タッチ視点はそのまま）。
      const slideShakeAmp = state.player.sliding === true ? 0.0026 : 0;
      const effPitchWithShake = effPitch + slideShakeAmp * Math.sin(now * 0.0628 + 1.3);
      const effYawWithShake = effYaw + slideShakeAmp * Math.sin(now * 0.0628);
      const cy = Math.cos(effPitchWithShake);
      const sy = Math.sin(effPitchWithShake);
      const dirX = Math.sin(effYawWithShake) * cy;
      const dirZ = Math.cos(effYawWithShake) * cy;
      const dirY = -sy;
      const headX = focusFighter.pos.x;
      const headY = focusFighter.pos.y + 2;
      const headZ = focusFighter.pos.z;
      // 判定対象のピース：頭から 8m 以内だけ。頭がピースの箱の中にあるもの
      // （足元の床など）は除外する（自分の床でカメラが 1.2m まで潰れるのを防ぐ）。
      // 斜面では頭が箱の外に出ることがあるため、立っている床・屋根はセルの
      // 中心から 2m 以内かつ頭より下にあれば別途除外する。
      const nearPieces: { piece: BuildPiece; baseY: number }[] = [];
      for (const piece of state.pieces) {
        const pcx = piece.gx * 4;
        const pcz = piece.gz * 4;
        if (Math.abs(pcx - headX) > 8 || Math.abs(pcz - headZ) > 8) continue;
        const baseY = state.world.heightAt(pcx, pcz);
        const pcy = baseY + piece.level * 4 + 2;
        if (Math.abs(pcy - headY) > 8) continue;
        if (pieceBlocksPoint(piece, baseY, headX, headY, headZ)) continue;
        if (
          (piece.type === "floor" || piece.type === "roof") &&
          Math.abs(headX - pcx) <= 2 &&
          Math.abs(headZ - pcz) <= 2 &&
          headY >= pcy - 0.5
        ) {
          continue;
        }
        nearPieces.push({ piece, baseY });
      }
      let distScale = 1;
      const CAM_RAY_STEPS = 12;
      for (let i = 1; i <= CAM_RAY_STEPS; i++) {
        const t = i / CAM_RAY_STEPS;
        const sx = headX + dirX * CAM_DIST * t;
        const sy2 = headY + dirY * CAM_DIST * t;
        const sz = headZ + dirZ * CAM_DIST * t;
        let blocked = sy2 < state.world.heightAt(sx, sz) + 0.6;
        if (!blocked) {
          for (const b of state.world.buildings) {
            if (
              Math.abs(sx - b.x) <= b.w / 2 + 0.5 &&
              Math.abs(sz - b.z) <= b.d / 2 + 0.5 &&
              sy2 < state.world.heightAt(b.x, b.z) + b.h
            ) {
              blocked = true;
              break;
            }
          }
        }
        // 建築ピース（2102 #3）：近くのピースだけ AABB 判定する。
        if (!blocked) {
          for (const np of nearPieces) {
            if (pieceBlocksPoint(np.piece, np.baseY, sx, sy2, sz)) {
              blocked = true;
              break;
            }
          }
        }
        if (blocked) {
          distScale = Math.max(0.2, (i - 1) / CAM_RAY_STEPS);
          break;
        }
      }
      const camDist = Math.max(1.2, CAM_DIST * distScale);
      // 観戦中はカメラが生存中の味方ボットを追う（focusFighter）。
      const camX = headX + dirX * camDist;
      const camZ = headZ + dirZ * camDist;
      let camY = focusFighter.pos.y + 3 - sy * camDist;
      const groundY = state.world.heightAt(camX, camZ) + 0.6;
      if (camY < groundY) camY = groundY;
      ctx.camera.position.set(camX, camY, camZ);
      ctx.camera.lookAt(focusFighter.pos.x, focusFighter.pos.y + 2, focusFighter.pos.z);
      } // else: ridingBusCam でないときの三人称カメラ

      // ADS中は FOV を狭める（見回り項目 (1)：BASE_FOV 70 → ADS_FOV 55 へ補間）。
      // スコープ付き武器の ADS 中はさらに SCOPE_FOV 20 まで狭める（0702 #5）。
      // 0702 #1：エンジン状態を使う（空中は ADS にならないため aimingRef ではダメ）。
      // A-2（2026-11-27 13巡）：ダッシュ中は目標FOVを +6 度広げる（体感合わせ。
      // 出典に広がり幅の数値なし）。エンジンの isSprinting と同じ条件を
      // コンポーネント側で再現する（isSprinting は未エクスポートのため）。
      // 発射・照準・しゃがみ・スライド中はダッシュにならないため、ADS 中は
      // 広がらない。既存の補間（lerp）に乗せるので急変しない。
      // A-3（同）：スライド中は目標FOVを +4 度上げる。ダッシュとスライドは
      // 併発しない（isSprinting がスライドを除外する）ため加算でよい。
      const SPRINT_FOV_BONUS_DEG = 6;
      const SLIDE_FOV_BONUS_DEG = 4;
      const pl = state.player;
      const sprintingNow =
        pl.input.sprint === true &&
        !pl.interact &&
        (pl.stamina ?? 100) > 0 &&
        (pl.healingLeft ?? 0) <= 0 &&
        !pl.aiming &&
        !pl.input.firing &&
        !pl.crouching &&
        !pl.sliding &&
        Math.hypot(pl.input.moveX ?? 0, pl.input.moveZ ?? 0) > 0.05;
      const slidingNow = pl.sliding === true;
      let targetFov = fovForWeapon(currentWeaponDef(state), state.player.aiming === true);
      if (sprintingNow) targetFov += SPRINT_FOV_BONUS_DEG;
      if (slidingNow) targetFov += SLIDE_FOV_BONUS_DEG;
      if (Math.abs(ctx.camera.fov - targetFov) > 0.05) {
        ctx.camera.fov += (targetFov - ctx.camera.fov) * Math.min(1, dt * 12);
        ctx.camera.updateProjectionMatrix();
      }

      // A-4：マズルフラッシュ（約60ms表示）・トレーサー（約120msでフェード）
      // の毎フレーム更新。発生は上の音イベント処理で行う。
      for (const e of ctx.shotFx) {
        e.sprite.visible = now < e.flashUntil;
        const tracerRemain = e.tracerUntil - now;
        e.line.visible = tracerRemain > 0;
        if (tracerRemain > 0) {
          (e.line.material as unknown as { opacity: number }).opacity =
            Math.max(0, tracerRemain / TRACER_MS);
        }
      }
      // A-4：スナイパー弾の可視化。getProjectiles(state) を毎フレーム読み、
      // 小さく光る球（0.15m）＋速度の逆方向へ 2m のトレイル線で描く。
      // 弾が着弾・消滅すると次ティックの一覧から消えるため、余りは隠す。
      {
        const projs = getProjectiles(state);
        for (let i = 0; i < ctx.sniperFx.length; i++) {
          const e = ctx.sniperFx[i];
          const pr = projs[i];
          if (!pr) {
            e.mesh.visible = false;
            e.line.visible = false;
            continue;
          }
          const vl = Math.hypot(pr.vel.x, pr.vel.y, pr.vel.z) || 1;
          const nvx = pr.vel.x / vl;
          const nvy = pr.vel.y / vl;
          const nvz = pr.vel.z / vl;
          e.mesh.visible = true;
          e.mesh.position.set(pr.pos.x, pr.pos.y, pr.pos.z);
          e.line.visible = true;
          const linePos = e.line.geometry.getAttribute("position") as unknown as {
            setXYZ(i: number, x: number, y: number, z: number): void;
            needsUpdate: boolean;
          };
          linePos.setXYZ(0, pr.pos.x, pr.pos.y, pr.pos.z);
          linePos.setXYZ(
            1,
            pr.pos.x - nvx * SNIPER_TRAIL_LENGTH,
            pr.pos.y - nvy * SNIPER_TRAIL_LENGTH,
            pr.pos.z - nvz * SNIPER_TRAIL_LENGTH,
          );
          linePos.needsUpdate = true;
        }
      }
      // A-5：スコープグリント。ローカルプレイヤー以外の各ファイターについて、
      // aiming かつ現在の武器がスコープ付き（isScopedWeapon）のとき、頭部位置
      // （pos＋高さ 1.6m＋前方 0.3m）に明るく脈動するスプライトを出す。
      // 4倍以上のスコープだけがグリントを出す仕様のため、A-9 でスコープが
      // 4x（SCOPE_FOV 17.5）になったことに伴う対応である（時代注記：
      // グリントは Chapter 4 Season 2 以降の仕様。Chapter 1 当時には無い）。
      for (const f of fighters) {
        if (f.id === state.player.id) continue;
        let scopedWeapon = false;
        try {
          const inst = f.slots[f.currentSlot];
          if (inst) scopedWeapon = isScopedWeapon(getWeapon(inst.defId));
        } catch {
          scopedWeapon = false;
        }
        const showGlint = f.alive && f.aiming === true && scopedWeapon;
        let sprite = ctx.glintSprites.get(f.id);
        if (!sprite) {
          sprite = new THREE.Sprite(
            new THREE.SpriteMaterial({
              map: ctx.fxTexture,
              color: 0xfffbe0,
              transparent: true,
              depthWrite: false,
              blending: THREE.AdditiveBlending,
            }),
          );
          sprite.visible = false;
          ctx.scene.add(sprite);
          ctx.glintSprites.set(f.id, sprite);
        }
        sprite.visible = showGlint;
        if (showGlint) {
          // 前方（aimDir と同じ式。ボットの input.yaw／input.pitch を使う）。
          const gcp = Math.cos(f.input.pitch);
          const gfx = -Math.sin(f.input.yaw) * gcp;
          const gfy = Math.sin(f.input.pitch);
          const gfz = -Math.cos(f.input.yaw) * gcp;
          sprite.position.set(
            f.pos.x + gfx * 0.3,
            f.pos.y + 1.6 + gfy * 0.3,
            f.pos.z + gfz * 0.3,
          );
          const pulse = 0.55 + 0.18 * Math.sin(now / 90);
          sprite.scale.set(pulse, pulse, 1);
        }
      }

      if (framePacer.shouldDraw(now, settingsRef.current.fpsLimit)) {
      // 高度連動の霧・カメラ far を毎フレーム反映（2026-12-19）。
      {
        const fog = ctx.scene.fog as { near: number; far: number } | null;
        if (fog) {
          fog.near = viewDist.fogNear;
          fog.far = viewDist.fogFar;
        }
        if (Math.abs(ctx.camera.far - viewDist.cameraFar) > 1) {
          ctx.camera.far = viewDist.cameraFar;
          ctx.camera.updateProjectionMatrix();
        }
      }
        skyUpdateRef.current?.(1 / 60);
        ctx.renderer.render(ctx.scene, ctx.camera);
        // FPS 表示は入力ループではなく実際の描画回数を数える。
        if (fpsWindowStartRef.current === 0) fpsWindowStartRef.current = now;
        else fpsFramesRef.current += 1;
        if (now - fpsWindowStartRef.current >= 500) {
          const v = Math.round((fpsFramesRef.current * 1000) / (now - fpsWindowStartRef.current));
          fpsFramesRef.current = 0;
          fpsWindowStartRef.current = now;
          if (settingsRef.current.showFps) setFps(v);
        }
      }

      // HUD スナップショット（約 10Hz）
      if (now - lastHudAtRef.current > 100) {
        lastHudAtRef.current = now;
        const cur = state.player.slots[state.player.currentSlot] ?? null;
        // 近くの未開封の宝箱（2.5m 以内。Eキーの表示用）。
        let nearChest: Chest | null = null;
        for (const c of state.chests) {
          if (c.opened) continue;
          if (Math.hypot(c.pos.x - state.player.pos.x, c.pos.z - state.player.pos.z) <= 2.5) {
            nearChest = c;
            break;
          }
        }
        const it = state.player.interact;
        const nearWeapon = nearestWeaponLoot(state, state.player, 2.5) !== null;
        // ダウン中の味方・使えるリブートバンが 2.5m 以内か（蘇生・リブートの表示用）。
        const nearDowned = nearestDownedTeammate(state, state.player, 2.5) !== null;
        const nearVan =
          teamRebootCards(state, state.player).length > 0 &&
          nearestReadyRebootVan(state, state.player, 2.5) !== null;
        const curSlotInst = state.player.slots[state.player.currentSlot] ?? null;
        let reloadLeft = 0;
        let reloadTotal = 0;
        if (curSlotInst && curSlotInst.reloadingUntil > state.time) {
          reloadLeft = Math.max(0, curSlotInst.reloadingUntil - state.time);
          try {
            const rDef = getWeapon(curSlotInst.defId);
            reloadTotal = rDef.reloadPerShell ?? rDef.reloadTime;
          } catch {
            reloadTotal = reloadLeft;
          }
          if (!(reloadTotal > 0)) reloadTotal = Math.max(0.1, reloadLeft);
        }
        setHud({
          hp: state.player.hp,
          shield: state.player.shield,
          overshield: state.player.overshield ?? 0,
          mode: state.mode,
          duel: state.duel
            ? {
                playerScore: state.duel.playerScore,
                rivalScore: state.duel.rivalScore,
                firstTo: state.duel.firstTo,
                round: state.duel.round,
                countdownLeft: state.duel.countdownLeft,
                respawnLeft: state.duel.respawnLeft,
                phase: state.duel.phase,
              }
            : null,
          // スタミナ・姿勢はエンジン班が player に実装済み（未定義ならフォールバック）。
          stamina: state.player.stamina ?? 100,
          crouching: state.player.crouching ?? false,
          sliding: state.player.sliding ?? false,
          alive: aliveCountSafe(state),
          kills: state.stats.kills,
          ammoInMag: cur ? cur.ammoInMag : 0,
          reloadLeft,
          reloadTotal,
          ammoReserve: cur ? state.player.ammo[weaponAmmoType(cur.defId)] ?? 0 : 0,
          materials: { ...state.player.materials },
          bars: state.player.bars ?? 0,
          slots: [...state.player.slots],
          currentSlot: state.player.currentSlot,
          buildMode: state.player.buildMode,
          selectedPiece: state.player.selectedPiece,
          selectedMaterial: state.player.selectedMaterial,
          killFeed: state.killFeed.slice(-5),
          // ストームタイマーは残り時間（待機中は waitTime - timer、縮小中は
          // shrinkTime - timer。1702 Team A #1）。
          stormTimer: stormTimeLeft(state),
          stormState: state.storm.state,
          stormRadius: state.storm.radius,
          stormCenter: { ...state.storm.center },
          stormTargetCenter: { ...state.storm.targetCenter },
          stormTargetRadius: state.storm.targetRadius,
          inStorm:
            state.storm.enabled &&
            Math.hypot(
              state.player.pos.x - state.storm.center.x,
              state.player.pos.z - state.storm.center.z,
            ) > state.storm.radius,
          // ストームシックネス（0302 #4）：累計ストームダメージ基準。
          stormSicknessWarned:
            (state.player.stormTotalDamage ?? 0) >= STORM_SICKNESS_WARN_DAMAGE,
          stormSicknessActive:
            (state.player.stormTotalDamage ?? 0) >= STORM_SICKNESS_THRESHOLD_DAMAGE,
          // ストームサージの警告表示とチーム合算の与ダメージ（0302 Team B #2、
          // 1302 Team A #1・#3）。警告は縮小中＋待機中に表示する
          // （isStormSurgeWarning。ダメージが入るのは待機中のみ）。
          // surgeDamageDealt はプレイヤーの所属チームの合算で、ソロでは
          // 本人分だけ（getTeamDamageDealt）。stepStormSurge の判定と同一の値。
          surgeActive: isStormSurgeWarning(state),
          surgeDamageDealt: getTeamDamageDealt(state, state.player),
          phase: state.phase,
          gliding: state.player.gliding,
          skydiving: state.player.skydiving ?? false,
          skydivingHeight: Math.max(
            0,
            state.player.pos.y -
              state.world.heightAt(state.player.pos.x, state.player.pos.z),
          ),
          healingLeft: state.player.healingLeft,
          healingKind: state.player.healingKind,
          interactProgress: it ? it.progress : null,
          interactKind: it ? it.kind : null,
          nearChest: nearChest !== null,
          editing: state.player.editing ?? false,
          editingTile: state.player.editingTile ?? null,
          // エディットグリッド表示用（2026-12-07 Team C）：編集中のピース
          // 種別・開いているタイル／コーナー・選択中のタイル／コーナー。
          editPieceType: (() => {
            if (!state.player.editing) return null;
            const piece = state.pieces.find((p) => p.id === state.player.editingPieceId);
            return piece ? piece.type : null;
          })(),
          editOpenTiles: (() => {
            if (!state.player.editing) return [];
            const piece = state.pieces.find((p) => p.id === state.player.editingPieceId);
            if (!piece) return [];
            return piece.type === "roof" ? roofCorners(piece) : pieceEditTiles(piece);
          })(),
          editSelectedTiles: state.player.editing ? selectedEditTiles(state.player) : [],
          // 建築ゴーストと同じ判定（2026-12-07 Team C）：置けない理由と
          // 黄色の未完成になるか。建築モードでないときは null／false。
          buildBlockReason:
            state.player.buildMode && state.mode !== "zeroBuild"
              ? placeBlockReason(state, state.player, state.player.selectedPiece)
              : null,
          buildPending:
            state.player.buildMode && state.mode !== "zeroBuild"
              ? placeWouldBePending(state, state.player, state.player.selectedPiece)
              : false,
          nearDoor: (() => {
            const pr = doorPromptFor(state, state.player);
            return pr ? { open: pr.door.open } : null;
          })(),
          nearChestRare: nearChest?.rare ?? false,
          nearChestSecret: nearChest?.secret ?? false,
          nearWeapon,
          downed: state.player.downed ?? false,
          bleedoutLeft: state.player.bleedoutLeft ?? 0,
          downedInvulnLeft: state.player.downed
            ? Math.max(0, (state.player.downedInvulnUntil ?? 0) - state.time)
            : 0,
          // リブートカードはチーム共有（1302 Team B #4）：味方ボットが拾った
          // カードも表示する（使えるのは持ち主が死亡中のカードだけ）。
          // 同じ持ち主のカードが複数人に分散している場合は1枚にまとめる。
          rebootCards: (() => {
            const seen = new Set<string>();
            const out: { ownerId: string; ownerName: string }[] = [];
            for (const c of teamRebootCards(state, state.player)) {
              if (seen.has(c.ownerId)) continue;
              seen.add(c.ownerId);
              out.push({ ownerId: c.ownerId, ownerName: c.ownerName });
            }
            return out;
          })(),
          rebootVans: state.rebootVans.map((v) => ({ x: v.pos.x, z: v.pos.z, ready: v.cooldownUntil <= state.time })),
          nearDowned,
          nearVan,
          ammo: { ...state.player.ammo },
          heals: { ...state.player.heals },
          spreadNow: state.player.spreadNow ?? 0,
          fsaActive: state.player.fsaActive === true,
          aimHeld: state.player.input.aiming === true,
          aiming: state.player.aiming === true,
          scopedAiming: state.player.aiming === true && isScopedWeapon(currentWeaponDef(state)),
          nearCrown: state.crownDrops.some(
            (c) => Math.hypot(c.pos.x - state.player.pos.x, c.pos.z - state.player.pos.z) <= 6,
          ),
          heightLimited:
            state.player.buildMode &&
            state.mode !== "zeroBuild" &&
            isBuildHeightLimited(state, state.player, state.player.selectedPiece),
          yaw: state.player.yaw,
          playerPos: { ...state.player.pos },
          botDots: state.bots.map((b) => ({ x: b.pos.x, z: b.pos.z, alive: b.alive, ally: isTeammate(b, state.player) })),
          allies: getAllies(state).map((a) => ({ id: a.id, name: a.name, hp: a.hp, shield: a.shield, alive: a.alive, kills: a.kills, downed: a.downed ?? false })),
          // 敵の体力バー（2330 B-C6・表示側のみ）。直近4秒以内にプレイヤーが
          // ダメージを与えた敵のうち、最も新しい1人だけを載せる。エンジン側の
          // lastDamagedByPlayerAt がまだ無い場合は null（表示なし。次ラウンド
          // 以降、Team A の記録が着き次第バーを出す）。maxHp が無ければ 100。
          targetInfo: (() => {
            let best: FighterState | null = null;
            let bestAt = 0;
            for (const b of state.bots) {
              const at = (b as unknown as { lastDamagedByPlayerAt?: number })
                .lastDamagedByPlayerAt;
              if (typeof at !== "number") continue;
              if (state.time - at <= 4 && at > bestAt) {
                best = b;
                bestAt = at;
              }
            }
            if (!best) return null;
            return {
              id: best.id,
              name: best.name,
              hp: best.hp,
              // FighterState.hp は 0..100 のため maxHp は 100 固定。
              maxHp: 100,
              shield: best.shield,
              at: bestAt,
            };
          })(),
          // 被弾方向アーク（B-C10）。直近1.5秒以内の被弾だけ載せる。
          // angle は画面上の相対角に変換済み（0=前方・正=右。CSS rotate 用）。
          // 計算：攻撃者のワールド方位 θa とプレイヤーの yaw から
          // φ = π - (θa - yaw)。前方（θa = yaw+π）で 0、右で +π/2、後方で π。
          damageArc: (() => {
            const d = state.player.lastDamageFrom;
            if (!d) return null;
            if (state.time - d.at > 1.5) return null;
            let rel = Math.PI - (d.angle - state.player.yaw);
            while (rel > Math.PI) rel -= Math.PI * 2;
            while (rel < -Math.PI) rel += Math.PI * 2;
            return { angle: rel, at: d.at, shield: d.shield };
          })(),
          hitMarks: (() => {
            const ms = performance.now();
            if (hitMarksRef.current.length) {
              hitMarksRef.current = hitMarksRef.current.filter((m) => m.until > ms);
            }
            return hitMarksRef.current.map(({ id, text, crit, taken, shield, x, y }) => ({ id, text, crit, taken, shield, x, y }));
          })(),
          hitFlash: performance.now() - hitFlashAtRef.current < 240 ? hitFlashSeqRef.current : 0,
          teamSize: state.teamSize ?? 1,
          spectating: spectateTarget !== null,
          spectateName: spectateTarget ? spectateTarget.name : null,
          time: state.time,
          placement: state.stats.placement,
          survivalTime: state.stats.survivalTime,
          pieceCount: state.pieces.length,
          flying: isFlying(state.player),
          autoRun: autoRunRef.current,
          pickaxeEquipped: state.player.currentSlot === 5,
          marker: markerRef.current
            ? {
                x: markerRef.current.x,
                y: markerRef.current.y,
                z: markerRef.current.z,
                dist: Math.hypot(
                  markerRef.current.x - state.player.pos.x,
                  markerRef.current.z - state.player.pos.z,
                ),
                danger: markerRef.current.danger,
              }
            : null,
        });
        // 味方ネームプレートの描き直し（約10Hz。名前＋HPバー＋シールドバー）。
        for (const a of getAllies(state)) {
          const entry = ctx.chars.get(a.id);
          const np = entry?.nameplate;
          if (!np || !np.ctx) continue;
          const g2 = np.ctx;
          g2.clearRect(0, 0, 256, 64);
          g2.fillStyle = "rgba(0,0,0,0.55)";
          g2.fillRect(8, 2, 240, 60);
          g2.fillStyle = ALLY_COLOR;
          g2.font = "bold 26px sans-serif";
          g2.textAlign = "center";
          g2.fillText(a.name, 128, 28);
          g2.fillStyle = "rgba(255,255,255,0.3)";
          g2.fillRect(18, 36, 220, 10);
          g2.fillStyle = a.hp > 30 ? "#4caf50" : "#e53935";
          g2.fillRect(18, 36, Math.max(0, Math.min(220, (a.hp / 100) * 220)), 10);
          g2.fillStyle = "#2196f3";
          g2.fillRect(18, 50, Math.max(0, Math.min(220, (a.shield / 100) * 220)), 6);
          np.texture.needsUpdate = true;
        }
        // クリエ：未保存の変更の検出（保存・読込時の署名と比べる）。
        if (state.mode === "creative") {
          const sig = islandSignature(state.pieces);
          const dirty =
            creativeSavedSigRef.current !== null &&
            sig !== creativeSavedSigRef.current;
          setCreativeDirty((prev) => (prev === dirty ? prev : dirty));
        }
      }
    };
    raf = requestAnimationFrame(loop);
    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- アンマウント時の破棄 ----
  useEffect(() => {
    return () => {
      try {
        stopAllAudioLoops();
      } catch {
        // 音班の実装待ちでも続行
      }
      const ctx = threeRef.current;
      if (ctx) {
        ctx.renderer.dispose();
        ctx.renderer.domElement.remove();
        threeRef.current = null;
      }
      if (document.pointerLockElement) document.exitPointerLock();
    };
  }, []);

  // ピン／マーカーを置く（1102 #8。中クリック＝Spot Target）。
  // プレイヤーの視線（yaw/pitch）から地形・建物までレイを飛ばし、
  // 当たった点にマーカーを置く。当たらなければ 200m 先。
  const placeMarker = useCallback(() => {
    const state = stateRef.current;
    if (!state) return;
    const p = state.player;
    const cp = Math.cos(pitchRef.current);
    const dir = {
      x: -Math.sin(yawRef.current) * cp,
      y: Math.sin(pitchRef.current),
      z: -Math.cos(yawRef.current) * cp,
    };
    const origin = { x: p.pos.x, y: p.pos.y + 1.5, z: p.pos.z };
    let t = 200;
    for (let d = 1; d <= 200; d++) {
      const x = origin.x + dir.x * d;
      const y = origin.y + dir.y * d;
      const z = origin.z + dir.z * d;
      if (y <= state.world.heightAt(x, z) + 0.3) {
        t = d;
        break;
      }
      let hitB = false;
      for (const b of state.world.buildings) {
        if (
          Math.abs(x - b.x) <= b.w / 2 + 0.5 &&
          Math.abs(z - b.z) <= b.d / 2 + 0.5 &&
          y <= state.world.heightAt(b.x, b.z) + b.h
        ) {
          hitB = true;
          break;
        }
      }
      if (hitB) {
        t = d;
        break;
      }
    }
    // 危険マーカー（2102 #4。本家の「Mark Danger When Targeting」）：
    // 設定オン（既定オン）かつ ADS 中に置いたマーカーは位置マーカーではなく
    // 危険マーカー（赤）になる。タッチ照準・ゲームパッド LT の照準も含む。
    // 0702 #1：エンジン状態を使う（空中は ADS にならない）。
    const danger =
      settingsRef.current.markDangerWhenTargeting &&
      (p.aiming === true);
    const m = {
      x: origin.x + dir.x * t,
      y: origin.y + dir.y * t,
      z: origin.z + dir.z * t,
      at: Date.now(),
      danger,
    };
    markerRef.current = m;
    setMarker(m);
  }, []);

  // 全体マップのクリック／タップで着地点ピンを置く。3Dマーカーと
  // HUDマーカーは既存の markerRef 経路をそのまま使うため、降下前でも
  // 降下後でも同じ目印を追える。着地までは消えない（landing）。
  const placeMapPin = useCallback((x: number, z: number) => {
    const state = stateRef.current;
    if (!state) return;
    const m = {
      x,
      y: state.world.heightAt(x, z),
      z,
      at: Date.now(),
      danger: false,
      landing: true,
    };
    markerRef.current = m;
    setMarker(m);
  }, []);

  // ---- キーボード / マウス ----
  useEffect(() => {
    // キー／マウスボタンの押下をパルス等に変換する共通処理（1102 #11：
    // キーボードの e.code とマウスボタンの Mouse0〜4 を同じコードとして扱う）。
    // onKeyDown と onMouseDown の両方から呼ぶ。
    const pressCode = (code: string, repeat: boolean) => {
      const sk = settingsRef.current.keys;
      const pulses = pulsesRef.current;
      // A-14：主・副のどちらかに割り当てられていればそのアクション。
      const is = (id: FortniteActionId): boolean => bindingHas(sk[id], code);
      // エモート（2026-11-25 音班 #1/#2）：Bキーでホイールの開閉・
      // 再生中のエモートのキャンセル。試合中のみ（バス中は開かない）。
      // 勝利画面でも開ける（2330 #7。勝利後に踊って祝うため）。
      if (is("emote") && !repeat) {
        // A-11（2026-11-27 Team A）：バス搭乗中は Bキーでドライバーに感謝する
        // （ホイールは開かない。本家：バス搭乗中にエモートボタンを押すと感謝に
        // なる）。1試合（1回のバス搭乗）につき1回きり。2回目以降は何もしない。
        // クエスト進捗への接続はクエスト側に該当種別が無いため次回送り。
        if (screenRef.current === "bus") {
          if (canThankBusDriver(screenRef.current) && !thankedBusDriverRef.current) {
            thankedBusDriverRef.current = true;
            setBusThanks("🙏 バスドライバーに感謝した！");
            if (busThanksTimerRef.current !== null) clearTimeout(busThanksTimerRef.current);
            busThanksTimerRef.current = setTimeout(() => setBusThanks(null), 3000);
          }
          return;
        }
        if (screenRef.current !== "playing" && screenRef.current !== "victory") return;
        if (activeEmoteRef.current) {
          cancelEmote();
          return;
        }
        if (emoteWheelOpenRef.current) {
          closeEmoteWheel();
        } else {
          openEmoteWheel();
        }
        return;
      }
      // シンクロ参加（1902 #2）：Tキーで近くの味方ボットのダンスに参加する。
      // プロンプトが出ているときだけ。ホイールが開いている間は受け付けない。
      if (is("joinDance") && !repeat) {
        if (
          screenRef.current === "playing" &&
          !emoteWheelOpenRef.current &&
          !activeEmoteRef.current
        ) {
          const prompt = joinPromptRef.current;
          if (prompt) {
            startEmote(prompt.emoteId, prompt.startedAt);
            return;
          }
        }
      }
      // スプレー（0502 #3）：Yキー（設定で変更可）で装備中のスプレーを
      // 地面に貼る。ホイール・インベントリが開いている間は受け付けない。
      if (is("spray") && !repeat) {
        if (
          screenRef.current === "playing" &&
          !emoteWheelOpenRef.current &&
          !inventoryOpenRef.current
        ) {
          trySpray();
          return;
        }
      }
      // ホイールが開いている間は他のアクションのパルスを立てない
      // （1〜8キーでのエモート選択・9キーでのミミックだけ受け付ける）。
      if (emoteWheelOpenRef.current) {
        if (code.startsWith("Digit") && !repeat) {
          const n = Number(code.slice(5));
          if (n >= 1 && n <= 8) {
            // A-3：8枠目はミミック枠。getEmoteWheel にミミック対象を渡す
            // （未所持・対象無しなら null になり、8キーは何もしない）。
            const mimicEmoteId =
              nearestDancingBot(stateRef.current, 15, false, "nonGroup")?.emoteId ?? null;
            const wheel =
              emoteWheelPageRef.current === 0
                ? getEmoteWheel(undefined, mimicEmoteId)
                : getFavoriteWheel();
            const id = wheel[n - 1];
            if (id) {
              closeEmoteWheel();
              startEmote(id);
            }
          } else if (n === 9) {
            // ミミック（1902 #2・A-3）：近くで踊っているボットのエモートをコピーする。
            // グループエモートは対象外。所持していないエモートは真似できない。
            const target = nearestDancingBot(stateRef.current, 15, false, "nonGroup");
            if (target && canMimic(getOwnedEmoteIds(), target.emoteId)) {
              closeEmoteWheel();
              startEmote(target.emoteId, target.startedAt);
            }
          }
        }
        return;
      }
      // インベントリが開いている間は他のアクションのパルスを立てない
      // （1502項目8。Tab／I・Esc での開閉は onKeyDown 側で処理する）。
      if (inventoryOpenRef.current) return;
      // ゼロビルドでは建築キー（Q・N・壁/床/階段/屋根）とつるはし収穫（F）を
      // 無効化する（エンジン側でも弾くが、ここでパルス自体を立てない）。
      const isZeroBuild = stateRef.current?.mode === "zeroBuild";
      // クリエ：Space二回押しでフライ切替。350ms 以内の2回目でパルスを立てる。
      const isCreative = stateRef.current?.mode === "creative";
      if (isCreative && is("jump") && !repeat) {
        const now = performance.now();
        if (
          now - lastJumpPressAtRef.current < CREATIVE_FLY_DOUBLE_PRESS_MS &&
          creativeSettingsRef.current.fly
        ) {
          pulses.flyToggle = true;
        }
        lastJumpPressAtRef.current = now;
      }
      // クリエ：Deleteキーで狙ったピースを削除（Xキーは建築：床のため使えない）。
      if (isCreative && code === "Delete" && !repeat) pulses.deletePiece = true;
      // A-13：R は建築モード中はピースの回転（90°ずつ）、戦闘中はリロード。
      // 回転は押した瞬間だけ（repeat では回し続けない）。リロードは従来通り。
      // 2026-12-07 Team C：建築モードで目の前に自分の階段があるときは、
      // R で階段の形状を切り替える（full→half→angled。D-8 の形状切替に
      // キーが無かったため）。それ以外のときは従来通り回転する。
      if (is("reload")) {
        if (stateRef.current?.player.buildMode && !isZeroBuild) {
          if (!repeat) {
            const st = stateRef.current;
            if (st && findStairFlipTarget(st, st.player)) {
              cycleStairShapeEdit(st, st.player);
            } else {
              pulses.rotateBuild = true;
            }
          }
        } else {
          pulses.reload = true;
        }
      }
      // A-11：前の武器に戻る（直前スロットへ。Q は建築モードのまま）。
      if (is("prevWeapon") && !repeat) {
        const prev = prevWeaponSlotRef.current;
        const pl = stateRef.current?.player;
        if (pl && prev != null && prev !== pl.currentSlot) pulses.slot = prev + 1;
      }
      if (is("buildMode") && !repeat) { if (!isZeroBuild) pulses.toggleBuild = true; }
      // K-13：Gキー。プリエディット中は G＝確定。建築モードで目の前に設置済み
      // ピースが無く Disable Pre-Edit がオフならプリエディットを開く。
      // それ以外は従来通り設置済み編集の切替（toggleEdit）。
      if (is("editBuild") && !repeat && !isZeroBuild) {
        const st = stateRef.current;
        const pl = st?.player;
        if (preEditOpenRef.current) {
          confirmPreEdit();
        } else if (
          st && pl?.buildMode && !pl.editing &&
          !settingsRef.current.disablePreEdit &&
          !findEditTargetAny(st, pl) && !findStairFlipTarget(st, pl)
        ) {
          openPreEdit();
        } else {
          pulses.toggleEdit = true;
        }
      }
      if (is("heal") && !repeat) pulses.useHeal = true;
      // 車のホーン（B-2・2026-11-27 Team B。Kキー。運転中だけエンジンが読む）。
      if (is("horn") && !repeat) pulses.horn = true;
      if (is("harvest") && !repeat) { if (!isZeroBuild) pulses.harvest = true; }
      // Eキータップで武器拾得（1502項目7）。E は宝箱の長押しインタラクトと
      // 共用だが、エンジン側の stepWeaponPickup は宝箱開封中（p.interact 有り）は
      // 拾わないため競合しない。タップ1回＝拾得1回（repeat は立てない）。
      if (is("interact") && !repeat) pulses.pickupWeapon = true;
      // Jキーで現在の武器をドロップ（1502項目8。既定キー。設定で変更可）。
      if (is("dropWeapon") && !repeat) pulses.dropWeapon = true;
      if (is("cycleMaterial") && !repeat && !isZeroBuild) {
        const i = MATERIAL_KEYS.indexOf(stateRef.current?.player.selectedMaterial ?? "wood");
        pulses.buildMaterial = MATERIAL_KEYS[(i + 1) % MATERIAL_KEYS.length];
      }
      if (is("mute") && !repeat) setMutedAll(!mutedRefValue());
      // オートラン（1102 #12）：=キーのトグル。Shiftを押さずに走り続ける。
      if (is("autoRun") && !repeat) autoRunRef.current = !autoRunRef.current;
      // しゃがみ（2102 #2）：トグル方式のときだけ押したフレームに crouchToggle を送る
      // （トグルはエンジン側）。ホールド方式（既定）はキーの押下状態を入力組立で読む。
      if (is("crouch") && !repeat && settingsRef.current.toggleCrouch) pulses.crouchToggle = true;
      // ダッシュトグル（0702 #3）：Toggle Sprint オン時は Shift の押下ごとに
      // ダッシュのオン／オフを反転させる（入力組立で resolveSprintInput が読む）。
      // オフ時は長押し方式のため何もしない。
      if (is("sprint") && !repeat && settingsRef.current.toggleSprint) {
        sprintToggleRef.current = !sprintToggleRef.current;
      }
      // K-13：プリエディット中は Digit1〜9（屋根は 1〜4）がタイル選択。
      // ピース切替・武器スロットにはならない。
      if (preEditOpenRef.current && code.startsWith("Digit") && !repeat) {
        const n = Number(code.slice(5));
        const maxTile = stateRef.current?.player.selectedPiece === "roof" ? 4 : 9;
        if (n >= 1 && n <= maxTile) {
          togglePreEditTile(n - 1);
          return;
        }
      }
      // 武器スロット切替：Digit1〜6 の既定に加え、スロットアクションへ
      // 再割り当てされたキー（A-14）でも同じ n 番として扱う。
      let slotDigit = 0;
      if (code.startsWith("Digit")) {
        const n = Number(code.slice(5));
        if (n >= 1 && n <= 6) slotDigit = n;
      } else {
        (["slot1", "slot2", "slot3", "slot4", "slot5", "pickaxeSlot"] as const).forEach(
          (id, i) => {
            if (is(id)) slotDigit = i + 1;
          },
        );
      }
      if (slotDigit >= 1) {
        const n = slotDigit;
        const p = stateRef.current?.player;
        if (p?.buildMode && n >= 1 && n <= 4) {
          pulses.buildPiece = PIECE_KEYS[n - 1];
        } else {
          // 6 = つるはし専用スロット（1102 #10）。
          pulses.slot = n;
        }
      }
      // A-13：ピースキー（Z/X/C/V）は建築モード外でも建築モードに入って
      // 該当ピースを選択する。従来は選択だけが無音・無表示で変わっていた。
      if (is("buildWall") && !isZeroBuild) {
        if (!stateRef.current?.player.buildMode) pulses.toggleBuild = true;
        pulses.buildPiece = "wall";
      }
      if (is("buildFloor") && !isZeroBuild) {
        if (!stateRef.current?.player.buildMode) pulses.toggleBuild = true;
        pulses.buildPiece = "floor";
      }
      // 飛行中は Cキーが下降のため、階段の選択はしない（着地後にまた選べる）。
      const isFlyingNow =
        isCreative && stateRef.current ? isFlying(stateRef.current.player) : false;
      if (is("buildStair") && !isZeroBuild && !isFlyingNow) {
        if (!stateRef.current?.player.buildMode) pulses.toggleBuild = true;
        pulses.buildPiece = "stair";
      }
      if (is("buildRoof") && !isZeroBuild) {
        if (!stateRef.current?.player.buildMode) pulses.toggleBuild = true;
        pulses.buildPiece = "roof";
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      const scr = screenRef.current;
      if (scr === "lobby" || scr === "defeat") return;
      // 勝利画面ではエモート操作だけ受け付ける（2330 #7。Bキーでホイール
      // 開閉、1〜8キーで選択、Escでホイールを閉じる）。移動・攻撃等の
      // パルスは立てない（pressCode のエモート・ホイール選択の分岐だけ使う）。
      if (scr === "victory") {
        if (e.code === "Escape" && emoteWheelOpenRef.current) {
          closeEmoteWheel();
          return;
        }
        if (e.code === "Escape") return;
        pressCode(e.code, e.repeat);
        return;
      }
      // 全体マップが開いている間はゲーム操作を止める（2026-11-26 Team C）。
      // Mキー／Esc での「閉じる」は FortniteMapOverlay 側が capture で
      // 受けて止めるため、ここには他のキーの無効化だけを書く。
      if (fullMapOpenRef.current) return;
      // 全体マップを開く（openMap バインド。既定 Mキー。試合中のみ）。
      if (bindingHas(settingsRef.current.keys.openMap, e.code) && (scr === "playing" || scr === "bus") && !e.repeat) {
        setFullMapOpenBoth(true);
        return;
      }
      // 操作方法ヒントの再表示（2026-11-26 Team A）。Hキーは既定では回復キー
      // のため、回復に割り当てられていない場合だけヒント再表示に使う。
      if (e.code === "KeyH" && primaryCode(settingsRef.current.keys, "heal") !== "KeyH" && (scr === "playing" || scr === "bus") && !e.repeat) {
        showHint();
        return;
      }
      // ホイールが開いている間の Esc はホイールを閉じる（ポーズにはしない）。
      if (e.code === "Escape" && emoteWheelOpenRef.current) {
        closeEmoteWheel();
        return;
      }
      // インベントリが開いている間の Esc はインベントリを閉じる（1502項目8）。
      if (e.code === "Escape" && inventoryOpenRef.current) {
        toggleInventory();
        return;
      }
      // M-39：カーソルモード中の Esc はポーズに入る（本家と同じく Esc＝ポーズ）。
      // カーソルモードではロックが既に外れているため pointerlockchange は
      // 発火せず、ここで明示的にポーズへ移す。カーソルモード自体は抜ける。
      if (e.code === "Escape" && cursorModeRef.current) {
        cursorModeRef.current = false;
        setCursorModeOpen(false);
        firingRef.current = false;
        aimingRef.current = false;
        buildHeldRef.current = false;
        editMouseHeldRef.current = false;
        pausedFromRef.current = screenRef.current as "playing" | "bus";
        setScreen("paused");
        return;
      }
      // M-39：カーソルモードの切替（既定 Left Alt。設定で変更可）。
      // ロック中ならロックを外してカーソルモードに入り、カーソルモード中なら
      // ロックを取り直して抜ける（ロック成功時に onLockChange が ref を倒す。
      // 取得失敗時はカーソルモードのまま残り、再試行できる）。
      // 視点はロックが外れている間は動かない（onMouseMove がロック中しか
      // 視点を動かさないため、カーソルモード中の視点固定は自動で満たされる）。
      // keysRef／pressCode には入れない（Alt が移動・発射等の held 判定に
      // 漏れないようにする）。モバイル・パッドには影響しない。
      if (
        !e.repeat &&
        isCursorModeKey(e.code, settingsRef.current.keys.cursorMode) &&
        canToggleCursorMode({
          screen: scr,
          emoteWheelOpen: emoteWheelOpenRef.current,
          inventoryOpen: inventoryOpenRef.current,
          fullMapOpen: fullMapOpenRef.current,
          touchMode: touchModeRef.current,
        })
      ) {
        e.preventDefault();
        if (cursorModeRef.current) {
          requestGamePointerLock(mountRef.current, settingsRef.current.rawInput);
        } else {
          cursorModeRef.current = true;
          setCursorModeOpen(true);
          if (document.pointerLockElement) document.exitPointerLock();
        }
        return;
      }
      // Esc はブラウザがポインターロック解除に使う。ポーズは pointerlockchange で拾う。
      if (e.code === "Escape") return;
      if (e.code === "Space") e.preventDefault();
      // インベントリ（1502項目8）：Tab／Iで開閉。Tab はブラウザの
      // フォーカス移動を抑止する。試合中（playing）のみ。
      if (e.code === "Tab" || e.code === "KeyI") {
        e.preventDefault();
        if (scr === "playing" && !e.repeat) toggleInventory();
        return;
      }
      // キー判定はハードコードではなく設定（fortniteSettings.ts）から読む（見回り項目 (10)）。
      const sk = settingsRef.current.keys;
      // ポーズキーが Esc 以外に変えられていたら、押下でロック解除→ポーズへ。
      if (bindingHas(sk.pause, e.code) && e.code !== "Escape") {
        if (document.pointerLockElement) document.exitPointerLock();
        return;
      }
      keysRef.current.add(e.code);
      pressCode(e.code, e.repeat);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      keysRef.current.delete(e.code);
    };
    const onMouseMove = (e: MouseEvent) => {
      if (document.pointerLockElement !== mountRef.current) return;
      // 再ロック直後の視点暴走防止（2026-11-26 マウスC）：
      // (1) ロック取得から POINTER_LOCK_SETTLE_MS 以内のイベントは捨てる。
      //     ロック外れ中に動かしたマウス分が取得直後の最初のイベントに
      //     載って視点が跳ぶことがある（Chrome の既知の挙動）。
      // (2) その後も 1イベントの movement をクランプし、数千pxの巨大な
      //     delta 1発で視点が一回転しないようにする（clampMouseDelta）。
      if (performance.now() - lockAcquiredAtRef.current < POINTER_LOCK_SETTLE_MS) return;
      // A-6：ロック取得直後の最初の1イベントを捨てる（蓄積分の基準リセット）。
      if (mouseBaselineResetRef.current) {
        mouseBaselineResetRef.current = false;
        return;
      }
      const { x: dx, y: dy } = clampMouseDelta(e.movementX, e.movementY);
      // 感度・反転は設定から読む（見回り項目 (10)）。ADS中は ADS感度倍率を掛ける。
      // スコープ付き武器の ADS 中はスコープ感度倍率を使う（0702 #6）。
      // 写像は fortniteSettings.ts の mouseLookDelta（完全リニア・マウス加速なし）。
      const s = settingsRef.current;
      const scopedNow = isScopedWeapon(currentWeaponDef(stateRef.current));
      // A-5：建築／エディット中は buildSensMult／editSensMult を掛ける。
      const plNow = stateRef.current?.player;
      const { yawDelta, pitchDelta } = mouseLookDelta(
        s,
        // 0702 #1：エンジン状態を使う（空中は ADS にならないため
        // aimingRef ではスコープ感度が空中でも掛かってしまう）。
        plNow?.aiming === true,
        scopedNow,
        dx,
        dy,
        { buildMode: plNow?.buildMode === true, editing: plNow?.editing === true },
      );
      yawRef.current += yawDelta;
      // マウスを下に動かしたら下を向く（フォートナイトと同じ向き）。
      // 逆符号だとマウスを下げると上を向いてしまう。
      // ピッチは ±PITCH_LIMIT（±1.45rad・約±83°。見回り項目 (12)）。
      pitchRef.current = Math.max(
        -PITCH_LIMIT,
        Math.min(PITCH_LIMIT, pitchRef.current + pitchDelta),
      );
    };
    const onMouseDown = (e: MouseEvent) => {
      const scr = screenRef.current;
      // E-41：勝利画面でも 3D 部分のクリックでポインターロックを取り直す。
      // 勝利画面は背景 transparent のオーバーレイで、ボタン・戦績パネル以外は
      // キャンバスが見えている。ロックが取れれば onMouseMove が視点を動かす
      // （onMouseMove はロックだけが条件で scr を見ない）。
      // ボタン類のクリックではロックを取らない（e.target がキャンバス／
      // マウント自身のときだけ。パネル内のクリックはボタン操作のまま）。
      // ホイールが開いている間はホイール操作を優先する。ロック済みの
      // クリックは発射などに繋げない（勝利画面では何もしない）。
      if (scr === "victory") {
        if (emoteWheelOpenRef.current) return;
        if (e.button === 0 && document.pointerLockElement !== mountRef.current) {
          const t = e.target as HTMLElement | null;
          if (t && (t === mountRef.current || t.tagName === "CANVAS")) {
            requestGamePointerLock(mountRef.current, settingsRef.current.rawInput);
          }
        }
        return;
      }
      if (scr !== "playing" && scr !== "bus") return;
      // エモートホイールが開いている間はゲームへのクリックを無効化する
      // （ホイールのボタン操作を優先する）。
      if (emoteWheelOpenRef.current) return;
      // M-39：カーソルモード中のクリックは HUD 操作を優先する。HUD 要素
      // （ボタン・パネル等）へのクリックではロックを取り直さない（取ると
      // HUD が押せなくなる）。キャンバス／マウント自身へのクリックだけ
      // ロックを取り直す（再ロック時に onLockChange がカーソルモードを抜ける）。
      if (cursorModeRef.current && document.pointerLockElement !== mountRef.current) {
        if (e.button === 0) {
          const t = e.target as HTMLElement | null;
          if (t && (t === mountRef.current || t.tagName === "CANVAS")) {
            requestGamePointerLock(mountRef.current, settingsRef.current.rawInput);
          }
        }
        return;
      }
      if (document.pointerLockElement !== mountRef.current) {
        if (e.button === 0) requestGamePointerLock(mountRef.current, settingsRef.current.rawInput);
        return;
      }
      // マウスボタンに割り当てられたアクション（1102 #11）：
      // 押したボタンのコードを keys に入れ、パルス系も発火させる。
      // 左・右は発射／照準と兼用になる（設定画面で確認済みの割り当てのみ）。
      const mouseCode = mouseButtonCode(e.button);
      keysRef.current.add(mouseCode);
      pressCode(mouseCode, false);
      // 中クリック＝ピン／マーカー（1102 #8。本家は Spot Target）。
      if (e.button === 1) {
        e.preventDefault();
        placeMarker();
        return;
      }
      // B-7（2026-11-27 13巡）：発射・照準・建築設置は FORTNITE_ACTIONS の
      // バインドを参照する（既定は Mouse0＝発射・設置、Mouse2＝照準で従来通り）。
      const sk = settingsRef.current.keys;
      const isAimButton = bindingHas(sk.aim, mouseCode);
      const isFireButton = bindingHas(sk.fire, mouseCode);
      const isPlaceButton = bindingHas(sk.placeBuild, mouseCode);
      // 右クリック：エディット中はリセット（1102 #14）。ADS にはならない。
      // 照準（2102 #2）：トグル方式なら押すごとに反転、ホールド方式（既定）なら押下中だけ。
      if (isAimButton) {
        const st = stateRef.current;
        const p = st?.player;
        // K-13：プリエディット中は右クリック＝取消（送らずに閉じる）。
        if (preEditOpenRef.current) {
          closePreEdit();
          return;
        }
        if (st && p?.editing && resetEdit(st, p)) return;
        // B-1（2026-11-27 13巡）：建築モード中は ADS にせず素材切替
        // （Nキーと同じ buildMaterial パルス。木→石→鉄→木）。
        if (p?.buildMode) {
          const i = MATERIAL_KEYS.indexOf(p.selectedMaterial ?? "wood");
          pulsesRef.current.buildMaterial = MATERIAL_KEYS[(i + 1) % MATERIAL_KEYS.length];
          return;
        }
        if (settingsRef.current.toggleTargeting) {
          aimingRef.current = !aimingRef.current;
        } else {
          aimingRef.current = true;
        }
        return;
      }
      // 発射／建築設置ボタン：エディット中は確定（0702 #4a）。建築・発射にはならない。
      if (isFireButton || isPlaceButton) {
        const p = stateRef.current?.player;
        // K-13：プリエディット中は左クリック＝確定（このクリックでは置かない。
        // 次のクリックで、保留された編集付きでピースを置く）。
        if (preEditOpenRef.current) {
          confirmPreEdit();
          return;
        }
        if (p?.editing) {
          const cfg = settingsRef.current;
          if (cfg.autoConfirmEdits) return; // 自動確定が面倒を見る
          if (cfg.confirmEditOnRelease) {
            // 離したときに確定する（押している間はタイルの狙いだけ変わる）。
            editMouseHeldRef.current = true;
          } else {
            pulsesRef.current.confirmEdit = true;
          }
          return;
        }
      }
      if (!isFireButton && !isPlaceButton) return;
      const p = stateRef.current?.player;
      if (p?.buildMode) {
        if (isPlaceButton) {
          pulsesRef.current.placeBuild = true;
          // ターボ建築（2102 #1）：離すまで押し続けていることを覚える。
          buildHeldRef.current = true;
        }
      } else if (isFireButton) {
        firingRef.current = true;
      }
    };
    const onMouseUp = (e: MouseEvent) => {
      const mouseCode = mouseButtonCode(e.button);
      keysRef.current.delete(mouseCode);
      const sk = settingsRef.current.keys;
      if (bindingHas(sk.fire, mouseCode) || bindingHas(sk.placeBuild, mouseCode)) {
        firingRef.current = false;
        buildHeldRef.current = false;
        // 離したら確定（0702 #4b。Confirm Edit on Release オン時のみ）。
        if (editMouseHeldRef.current) {
          editMouseHeldRef.current = false;
          const p = stateRef.current?.player;
          if (p?.editing && settingsRef.current.confirmEditOnRelease && !settingsRef.current.autoConfirmEdits) {
            pulsesRef.current.confirmEdit = true;
          }
        }
      }
      // 照準ボタン離しで照準解除（見回り項目 (1)）。トグル方式（2102 #2）では離しても維持する。
      if (bindingHas(sk.aim, mouseCode) && !settingsRef.current.toggleTargeting) aimingRef.current = false;
    };
    const onWheel = (e: WheelEvent) => {
      const scr = screenRef.current;
      if (scr !== "playing" && scr !== "bus") return;
      // ホイールは武器切替（見回り項目 (2)）：下＝次のスロット、上＝前のスロット。
      // カメラズームは廃止し、カメラ距離は CAM_DIST（6m）固定。
      // 6スロット（つるはし含む。1102 #10）で循環する。
      const p = stateRef.current?.player;
      if (!p) return;
      const dir = e.deltaY > 0 ? 1 : -1;
      const s = settingsRef.current;
      const wheelCode = dir > 0 ? WHEEL_DOWN_CODE : WHEEL_UP_CODE;
      // A-15：ホイール方向に Reset Building Edit が割り当てられていたら、
      // エディット中はその方向のホイールでエディットをリセットする。
      if (bindingHas(s.keys.resetEdit, wheelCode)) {
        const st = stateRef.current;
        if (st && p.editing && resetEdit(st, p)) return;
        if (p.editing) return; // エディット中はホイールをリセット専用にする
      }
      // A-14：ホイールに他のアクション（リロード・前の武器に戻る等）が
      // 割り当てられていたら、そのアクションを実行して武器切替はしない。
      // 対象はパルス系のアクションだけ（移動・ジャンプ等のレベル入力は
      // ホイールでは押下状態が取れないため対象外）。
      const WHEEL_PULSE_ACTIONS = [
        "reload", "prevWeapon", "buildWall", "buildFloor", "buildStair", "buildRoof",
        "cycleMaterial", "editBuild", "heal", "harvest", "interact", "dropWeapon",
        "emote", "joinDance", "spray", "mute", "autoRun",
        "slot1", "slot2", "slot3", "slot4", "slot5", "pickaxeSlot",
      ] as const;
      const wheelAction = FORTNITE_ACTIONS.find(
        (a) =>
          (WHEEL_PULSE_ACTIONS as readonly string[]).includes(a.id) &&
          bindingHas(s.keys[a.id], wheelCode),
      );
      if (wheelAction) {
        pressCode(wheelCode, false);
        return;
      }
      // A-11：ホイールは空スロットを飛ばす。
      const next = nextNonEmptyWeaponSlot(p.currentSlot, p.slots, dir);
      pulsesRef.current.slot = next + 1;
    };
    const onLockChange = () => {
      const locked = document.pointerLockElement === mountRef.current;
      setPointerLocked(locked);
      if (locked) {
        // ロック取得時刻を記録（2026-11-26 マウスC。再ロック直後の
        // mousemove 暴走防止の基準）。取得失敗ヒントも解除する。
        lockAcquiredAtRef.current = performance.now();
        // A-6：マウス位置の基準をリセット（次の1イベントを捨てる）。
        mouseBaselineResetRef.current = true;
        setLockFailed(false);
        // M-39：ロックを取り直したらカーソルモードを抜ける（視点は
        // yawRef／pitchRef が保持されているため継続する）。
        cursorModeRef.current = false;
        setCursorModeOpen(false);
      } else {
        // ロックが外れた時刻を記録（A-17 (3)。再ロック案内を短時間だけ出す用）。
        pointerUnlockedAtRef.current = performance.now();
      }
      // ロックが外れたらポーズ（プレイ中・バス中のみ。結果画面では何もしない）。
      // エモートホイールを開くためのロック解除ではポーズしない
      // （ホイールを閉じるときにロックを取り直す）。インベントリも同じ扱い
      // （1502項目8。開くときにロックを外し、閉じるときに取り直す）。
      // M-39：カーソルモードに入るためのロック解除でもポーズしない
      // （ポーズを開かずにカーソルだけ出すのがカーソルモードの仕様）。
      // オンライン 1v1 ではポーズしない（サーバーは回り続けるため、
      // ローカルだけ止めるとスナップショットがたまってズレる。Esc で
      // ロックが外れたらクリックで取り直す）。
      if (
        !locked &&
        (screenRef.current === "playing" || screenRef.current === "bus") &&
        !emoteWheelOpenRef.current &&
        !inventoryOpenRef.current &&
        !cursorModeRef.current &&
        onlineSessionRef.current === null
      ) {
        firingRef.current = false;
        aimingRef.current = false;
        buildHeldRef.current = false;
        editMouseHeldRef.current = false;
        touchCrouchHeldRef.current = false;
        pausedFromRef.current = screenRef.current;
        setScreen("paused");
      }
    };
    /**
     * ポインターロック取得失敗（2026-11-26 マウスC）。
     * Esc 直後の再取得はブラウザのクールダウン（Chrome は約1.25秒）で
     * 失敗する。requestGamePointerLock は失敗を握り潰す設計のため、
     * ここで拾ってヒント表示だけ行う。自動リトライはジェスチャなしでは
     * できないため、画面クリックでの再ロック（onMouseDown）に任せる。
     */
    const onLockError = () => {
      setLockFailed(true);
    };
    const onResize = () => {
      const ctx = threeRef.current;
      const mount = mountRef.current;
      if (!ctx || !mount) return;
      ctx.camera.aspect = mount.clientWidth / Math.max(1, mount.clientHeight);
      ctx.camera.updateProjectionMatrix();
      ctx.renderer.setSize(mount.clientWidth, mount.clientHeight);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mousedown", onMouseDown);
    window.addEventListener("mouseup", onMouseUp);
    window.addEventListener("wheel", onWheel);
    document.addEventListener("pointerlockchange", onLockChange);
    document.addEventListener("pointerlockerror", onLockError);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("mouseup", onMouseUp);
      window.removeEventListener("wheel", onWheel);
      document.removeEventListener("pointerlockchange", onLockChange);
      document.removeEventListener("pointerlockerror", onLockError);
      window.removeEventListener("resize", onResize);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 2026-12-07 blitz I班 #13: DM通話の着信が来たらポインターロックを外す。
  // ロック中は着信バナーが押せないため、応答できるよう自動で解除する
  // （ロックが外れると上の onLockChange がポーズに入れる。応答後に再開する）。
  // 変更はこのリスナーだけに限定する。
  useEffect(() => {
    const onIncomingCall = () => {
      try {
        if (document.pointerLockElement) document.exitPointerLock();
      } catch {}
    };
    window.addEventListener(BANNER_EVENTS.callIncoming, onIncomingCall);
    return () => window.removeEventListener(BANNER_EVENTS.callIncoming, onIncomingCall);
  }, []);

  // M キーのミュート切替で最新の muted を読むための小さな逃げ道
  const mutedRef = useRef(false);
  mutedRef.current = muted;
  function mutedRefValue() {
    return mutedRef.current;
  }

  const resumeGame = useCallback(() => {
    // ポーズ中に押されたキー由来のパルスが再開直後に誤爆しないように捨てる。
    const pulses = pulsesRef.current;
    pulses.reload = false;
    pulses.toggleBuild = false;
    pulses.buildPiece = null;
    pulses.buildMaterial = null;
    pulses.placeBuild = false;
    pulses.harvest = false;
    pulses.useHeal = false;
    pulses.crouchToggle = false;
    pulses.toggleEdit = false;
    pulses.confirmEdit = false;
    pulses.flyToggle = false;
    pulses.deletePiece = false;
    pulses.slot = 0;
    aimingRef.current = false;
    firingRef.current = false;
    buildHeldRef.current = false;
    padFiringRef.current = false;
    padAimingRef.current = false;
    padAimToggleRef.current = false;
    padCrouchHeldRef.current = false;
    touchCrouchHeldRef.current = false;
    touchJumpRef.current = false;
    touchMoveRef.current = { active: false, x: 0, z: 0, sprint: false };
    joyIdRef.current = null;
    lookIdRef.current = null;
    setCreativePanelOpen(false);
    setCreativeExitConfirm(false);
    setScreen(pausedFromRef.current);
    requestGamePointerLock(mountRef.current, settingsRef.current.rawInput);
  }, [setScreen]);

  // クリエ：島を出るときにセッション分のクエスト進捗を付与する（2302 #3）。
  // プレイ時間（state.time・秒）と試合数を進捗に加算する。
  // BR / 1v1 では endToResult が報酬を付与するため、ここでは
  // クリエのときだけ行う。stateRef を null にする前に呼ぶこと。
  const grantCreativeSessionRewards = useCallback(() => {
    const state = stateRef.current;
    if (!state || state.mode !== "creative") return;
    try {
      applyCreativeSessionToQuests(state.time);
    } catch {
      // 進捗付与の失敗はロビーへの復帰を妨げない
    }
  }, []);

  // ---- フォートナイト Plan B：オンライン部屋からの退出（2026-11-25・C班） ----
  // ロビーに戻るとき・別モードの試合を始めるときに呼ぶ。試合中の退出は
  // サーバー側で相手の不戦勝になる。終了済みの試合では何も起きない。
  const leaveOnline = useCallback(() => {
    if (!onlineSessionRef.current) return;
    try {
      leaveOnlineRoom();
    } catch {
      // 退出の失敗はロビーへの復帰を妨げない
    }
    onlineSessionRef.current = null;
    onlineSnapRef.current = null;
    setOnlineHud({ active: false, peerName: null, code: null, waiting: false, notice: null });
  }, []);

  // ロビーに戻る（試合の破棄・ポインターロック解除・戦績の再読込）。
  // クリエで未保存の変更があるときは、すぐに戻らず確認ダイアログを出す。
  const quitToTitle = useCallback(() => {
    if (modeRef.current === "creative" && creativeDirty) {
      setCreativeExitConfirm(true);
      return;
    }
    leaveOnline();
    grantCreativeSessionRewards();
    if (document.pointerLockElement) document.exitPointerLock();
    // 試合中のループ音（バスエンジン・ストーム・シマー等）を止める。
    // ロビーに戻るとメインループが state 無しで早期 return するため、
    // ここで明示的に止めないと鳴り続ける。
    try {
      stopAllAudioLoops();
    } catch {
      // 音班の実装待ちでも続行
    }
    stateRef.current = null;
    try {
      setSavedStats(loadSavedStats());
    } catch {
      // エンジン班の実装待ち
    }
    setScreen("lobby");
  }, [setScreen, creativeDirty, grantCreativeSessionRewards, leaveOnline]);

  // 確認ダイアログの「保存せずに出る」用（未保存チェックを bypass する）。
  const quitToTitleForce = useCallback(() => {
    setCreativeExitConfirm(false);
    leaveOnline();
    grantCreativeSessionRewards();
    if (document.pointerLockElement) document.exitPointerLock();
    try {
      stopAllAudioLoops();
    } catch {
      // 音班の実装待ちでも続行
    }
    stateRef.current = null;
    try {
      setSavedStats(loadSavedStats());
    } catch {
      // エンジン班の実装待ち
    }
    setScreen("lobby");
  }, [setScreen, grantCreativeSessionRewards, leaveOnline]);

  /** クリエ：今の島をスロットへ保存する（version・名前・更新日時付き）。 */
  const handleCreativeSave = useCallback(
    (slotIndex: number) => {
      const state = stateRef.current;
      if (!state || state.mode !== "creative") return;
      const name =
        creativeSlotName.trim() === ""
          ? `島${slotIndex + 1}`
          : creativeSlotName.trim();
      const saved = saveCreativeIsland(slotIndex, name, state.pieces);
      if (saved) {
        creativeSavedSigRef.current = islandSignature(state.pieces);
        setCreativeDirty(false);
        refreshCreativeSlots();
        showCreativeToast(`「${saved.name}」をスロット${slotIndex + 1}に保存しました`);
      }
    },
    [creativeSlotName, refreshCreativeSlots, showCreativeToast],
  );

  /** クリエ：スロットの島を読み込む（今の島は置き換わる）。 */
  const handleCreativeLoad = useCallback(
    (slotIndex: number) => {
      const state = stateRef.current;
      if (!state || state.mode !== "creative") return;
      const res = loadCreativeIsland(slotIndex);
      if (res.ok === false) {
        if (res.reason === "version") showCreativeToast("古い島は読めません");
        else if (res.reason === "empty") showCreativeToast("そのスロットは空きです");
        else showCreativeToast("島のデータが壊れています");
        return;
      }
      applyIslandPieces(state, res.data);
      creativeSavedSigRef.current = islandSignature(state.pieces);
      setCreativeDirty(false);
      refreshCreativeSlots();
      showCreativeToast(`スロット${slotIndex + 1}の島を読み込みました`);
    },
    [refreshCreativeSlots, showCreativeToast],
  );

  /** クリエ：スロットの島を JSON でクリップボードへコピーする（バックアップ）。 */
  const handleCreativeExport = useCallback(
    async (slotIndex: number) => {
      const json = exportCreativeIsland(slotIndex);
      if (!json) {
        showCreativeToast("そのスロットは空きです");
        return;
      }
      try {
        await navigator.clipboard.writeText(json);
        showCreativeToast(`スロット${slotIndex + 1}の島をコピーしました`);
      } catch {
        // クリップボードが使えない環境では下の貼り付け欄に JSON を出す。
        setCreativeImportText(json);
        showCreativeToast("コピーできなかったため、下の欄にJSONを出しました");
      }
    },
    [showCreativeToast],
  );

  /** クリエ：貼り付け欄の JSON をスロットへインポートする（バックアップの復元）。 */
  const handleCreativeImport = useCallback(() => {
    const res = importCreativeIsland(creativeImportSlot, creativeImportText);
    if (res.ok === false) {
      showCreativeToast(
        res.reason === "version"
          ? "古い島は読めません"
          : "貼り付けたJSONが読み込めません",
      );
      return;
    }
    refreshCreativeSlots();
    showCreativeToast(
      `スロット${creativeImportSlot + 1}にインポートしました。読込ボタンで島に入れてください`,
    );
  }, [creativeImportSlot, creativeImportText, refreshCreativeSlots, showCreativeToast]);

  /** クリエ：スロットを空にする。 */
  const handleCreativeClearSlot = useCallback(
    (slotIndex: number) => {
      clearCreativeSlot(slotIndex);
      refreshCreativeSlots();
      showCreativeToast(`スロット${slotIndex + 1}を空にしました`);
    },
    [refreshCreativeSlots, showCreativeToast],
  );

  // 操作方法ヒントの自動表示（2026-11-26 Team A＋2330 A-17 (2)）。
  // 試合開始（playing／bus）で表示し、約6秒で自動で消える。1試合につき
  // 1回だけ：バス→プレイへの遷移ではもう一度表示しない（従来は遷移のたびに
  // showHint() が走り、最大で約12秒ヒントが出続けていた）。
  useEffect(() => {
    if (screen === "playing" || screen === "bus") {
      // 操作ヒントの自動表示は人生で最初の1試合だけ（本家はプレイ画面に
      // 説明を重ねない。再表示はロビーの「？」／設定から）。
      let hintSeenEver = false;
      try {
        hintSeenEver = localStorage.getItem("xcord:fortnite:hintSeen") === "1";
      } catch {
        hintSeenEver = false;
      }
      if (!hintSeenEver && shouldAutoShowHint(screen, hintShownThisMatchRef.current)) {
        hintShownThisMatchRef.current = true;
        try {
          localStorage.setItem("xcord:fortnite:hintSeen", "1");
        } catch {
          // 保存失敗時は次回も出るだけ
        }
        showHint();
      }
    } else {
      setHintVisible(false);
      if (hintTimerRef.current) clearTimeout(hintTimerRef.current);
      // ロビーに戻ったら次の試合用にリセットする。
      if (screen === "lobby") hintShownThisMatchRef.current = false;
    }
    return () => {
      if (hintTimerRef.current) clearTimeout(hintTimerRef.current);
    };
  }, [screen, showHint]);

  const inGame = screen === "playing" || screen === "bus" || screen === "paused";
  // ストームサージ HUD の表示条件（0302 Team B #2・1302 Team A #1）。
  // 警告表示中（縮小中・待機中・残り人数が閾値以上・フェーズ1以降）かつ
  // プレイ中のときだけ表示する。バス・ロビー・フェーズ0・残り人数が
  // 閾値未満では出さない。ダメージが入るのは待機中のみ。
  const surgeShown = hud.surgeActive && hud.phase === "playing";
  const surgeRemaining = Math.max(0, Math.ceil(STORM_SURGE_DAMAGE_THRESHOLD - hud.surgeDamageDealt));
  const surgePct = Math.max(0, Math.min(100, (hud.surgeDamageDealt / STORM_SURGE_DAMAGE_THRESHOLD) * 100));
  const surgeSafe = surgeShown && hud.surgeDamageDealt >= STORM_SURGE_DAMAGE_THRESHOLD;
  // サージ警告の縦位置：シックネス警告（top 140・0302 #4）と同時に出ると
  // 完全に重なるため、そのときは 1 段下（top 172）にずらす。ストーム警告は top 108。
  const surgeWarningTop = hud.stormSicknessWarned ? 172 : 140;
  // エモートホイールの表示用（開いているときだけ読む。8枠）。
  // 第1ホイール＝カスタム6枠＋ビルトイン＋ミミック、第2ホイール＝お気に入り8枠。
  // A-3：mimicTarget は emoteWheelDefs より後では使えないため、ここで先に
  // 計算する（旧位置はこのブロックの後だった）。グループエモートは対象外。
  const mimicTarget = emoteWheelOpen
    ? nearestDancingBot(stateRef.current, 15, false, "nonGroup")
    : null;
  const emoteWheelDefs: (EmoteDef | null)[] = emoteWheelOpen
    ? emoteWheelPage === 0
      ? getEmoteWheel(undefined, mimicTarget?.emoteId ?? null).map((id) => getEmoteById(id) ?? null)
      : getFavoriteWheel().map((id) => (id ? (getEmoteById(id) ?? null) : null))
    : [];
  // ホイールの付随枠（2330 #3/#5/#6）：スプレー・エモーティコン・トイ。
  // エモート8枠とは別枠のボタンで、ホイールから使える。開いているときだけ読む。
  const wheelSprayDef = emoteWheelOpen
    ? (() => {
        try {
          return getEquippedSpray();
        } catch {
          return null;
        }
      })()
    : null;
  const wheelEmoticonDef = emoteWheelOpen
    ? (() => {
        try {
          return getEquippedEmoticon();
        } catch {
          return null;
        }
      })()
    : null;
  const wheelToyDef = emoteWheelOpen
    ? (() => {
        try {
          return getEquippedToy();
        } catch {
          return null;
        }
      })()
    : null;
  const currentWeapon = hud.slots[hud.currentSlot] ?? null;

  // ---- タッチ操作（1102 #1）----
  // 仮想ジョイスティック（左下）＝移動、右側スワイプ＝視点、
  // 発射・ジャンプ・しゃがみ・照準・リロードの仮想ボタン。
  // touch-action: none（マウントの style）でスクロール・ズームを抑える。
  // HUDレイアウトのカスタマイズ・オートファイア方式は未対応（残課題）。
  const onStickStart = (e: ReactTouchEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (joyIdRef.current !== null) return;
    const t = e.changedTouches[0];
    joyIdRef.current = t.identifier;
    joyOriginRef.current = { x: t.clientX, y: t.clientY };
  };
  const onStickMove = (e: ReactTouchEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const t = Array.from(e.changedTouches).find((x) => x.identifier === joyIdRef.current);
    if (!t) return;
    let dx = t.clientX - joyOriginRef.current.x;
    let dy = t.clientY - joyOriginRef.current.y;
    const len = Math.hypot(dx, dy);
    const max = 48;
    if (len > max) {
      dx = (dx / len) * max;
      dy = (dy / len) * max;
    }
    setStickKnob({ x: dx, y: dy });
    // 上＝前（-dy が +moveZ）。前へ端まで倒したらダッシュ（M-40：
    // 横・後ろへの倒し切りでは走らない。方式 off でも走らない）。
    // A-16：ダッシュしきい値は設定（既定 0.92）。
    const s = settingsRef.current;
    touchMoveRef.current = {
      active: true,
      x: dx / max,
      z: -dy / max,
      sprint: touchStickSprint(s.touchSprintMode, dx / max, -dy / max, s.touchDashThreshold),
    };
  };
  const onStickEnd = (e: ReactTouchEvent<HTMLDivElement>) => {
    if (!Array.from(e.changedTouches).some((x) => x.identifier === joyIdRef.current)) return;
    joyIdRef.current = null;
    touchMoveRef.current = { active: false, x: 0, z: 0, sprint: false };
    setStickKnob({ x: 0, y: 0 });
  };
  // 右半分のスワイプ＝視点。ボタン・スティックは stopPropagation 済みの
  // ため、ここに来るのは空き領域のタッチだけ。
  const onMountTouchStart = (e: ReactTouchEvent<HTMLDivElement>) => {
    setTouchMode(true);
    touchModeRef.current = true;
    if (screenRef.current !== "playing" && screenRef.current !== "bus") return;
    const rect = mountRef.current?.getBoundingClientRect();
    if (!rect) return;
    for (const t of Array.from(e.changedTouches)) {
      if (t.clientX - rect.left < rect.width * 0.45) continue;
      if (lookIdRef.current !== null) continue;
      lookIdRef.current = t.identifier;
      lookLastRef.current = { x: t.clientX, y: t.clientY };
    }
  };
  const onMountTouchMove = (e: ReactTouchEvent<HTMLDivElement>) => {
    const t = Array.from(e.changedTouches).find((x) => x.identifier === lookIdRef.current);
    if (!t) return;
    const s = settingsRef.current;
    const dx = t.clientX - lookLastRef.current.x;
    const dy = t.clientY - lookLastRef.current.y;
    lookLastRef.current = { x: t.clientX, y: t.clientY };
    // A-16：タッチの視点スワイプにも ADS・スコープ倍率を反映する
    // （従来は sensX/sensY だけで ADS・スコープ倍率を無視していた）。
    const scopedNow = isScopedWeapon(currentWeaponDef(stateRef.current));
    const { yawDelta, pitchDelta } = touchLookDelta(
      s,
      // 0702 #1：エンジン状態を使う（空中は ADS にならない）。
      stateRef.current?.player.aiming === true,
      scopedNow,
      dx,
      dy,
    );
    yawRef.current += yawDelta;
    pitchRef.current = Math.max(
      -PITCH_LIMIT,
      Math.min(PITCH_LIMIT, pitchRef.current + pitchDelta),
    );
  };
  const onMountTouchEnd = (e: ReactTouchEvent<HTMLDivElement>) => {
    if (Array.from(e.changedTouches).some((x) => x.identifier === lookIdRef.current)) {
      lookIdRef.current = null;
    }
  };
  const touchBtnStyle = (size: number, right: number, bottom: number): CSSProperties => ({
    position: "absolute",
    right,
    bottom,
    width: size,
    height: size,
    borderRadius: "50%",
    background: "rgba(255,255,255,0.18)",
    border: "2px solid rgba(255,255,255,0.5)",
    color: "#fff",
    fontSize: 13,
    fontWeight: 700,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    pointerEvents: "auto",
    touchAction: "none",
    userSelect: "none",
  });

  return (
    <div
      ref={mountRef}
      data-testid="fortnite-game"
      // 右クリック照準（ADS）でブラウザのコンテキストメニューを出さない（見回り項目 (1)）。
      onContextMenu={(e) => e.preventDefault()}
      // タッチ操作（1102 #1）：右半分のスワイプ＝視点。touchAction none で
      // スクロール・ズームを抑える（ボタン・スティックは stopPropagation）。
      onTouchStart={onMountTouchStart}
      onTouchMove={onMountTouchMove}
      onTouchEnd={onMountTouchEnd}
      onTouchCancel={onMountTouchEnd}
      style={{
        position: "relative",
        width: "100%",
        height: "min(78vh, 720px)",
        minHeight: 420,
        background: "#0b1622",
        borderRadius: 12,
        overflow: "hidden",
        userSelect: "none",
        touchAction: "none",
      }}
    >
      {/* E-06 第1段階：フォートナイト初の @media 対応。インライン style を
          上書きするため !important を使う。狭幅では武器スロットとデュエル
          スコアを縮小し、背の低い画面では武器スロットを少し下げる。 */}
      <style>{`@media (max-width: 768px) {
  [data-testid="fortnite-weapon-slots"] > div { width: 52px !important; height: 40px !important; font-size: 10px !important; }
  [data-testid="fortnite-duel-score"] { font-size: 16px !important; padding: 6px 12px !important; }
}
@media (max-height: 560px) {
  [data-testid="fortnite-weapon-slots"] { bottom: 150px !important; }
}`}</style>
      {/* ===== ロビー画面（本家式の入り口） ===== */}
      {screen === "lobby" && (
        <div
          data-testid="fortnite-title"
          style={{ position: "absolute", inset: 0, zIndex: 5 }}
        >
          <FortniteLobby
            onPlay={playFromLobby}
            quality={quality}
            onQualityChange={setQuality}
            savedStats={savedStats}
            onOpenSettings={() => setSettingsOpen(true)}
          />
          {/* クリエの時間制限で自動終了したときのお知らせ */}
          {creativeExitNotice && (
            <div
              data-testid="fortnite-creative-notice"
              style={{ position: "absolute", left: "50%", top: 64, transform: "translateX(-50%)", zIndex: 7, background: "rgba(0,0,0,0.75)", color: "#fff", borderRadius: 10, padding: "8px 16px", fontSize: 14, display: "flex", gap: 12, alignItems: "center" }}
            >
              {creativeExitNotice}
              <button
                type="button"
                onClick={() => setCreativeExitNotice(null)}
                style={{ background: "transparent", border: "1px solid rgba(255,255,255,0.5)", borderRadius: 999, color: "#fff", cursor: "pointer", padding: "2px 10px" }}
              >
                閉じる
              </button>
            </div>
          )}
          {/* 操作方法ヒント（2026-11-26 Team A。E-04：ロビーでは ✕ で閉じて
              「？」ボタンで再表示できるようにした。全文はロビーで見る）。 */}
          <FortniteControlsHint
            visible={lobbyHintVisible}
            text={controlsText(settings)}
            inLobby
            hKeyAvailable={primaryCode(settings.keys, "heal") !== "KeyH"}
            onShowHint={() => setLobbyHintVisible(true)}
            onHideHint={() => setLobbyHintVisible(false)}
          />
        </div>
      )}

      {/* ===== HUD（プレイ中・バス・ポーズ） ===== */}
      {inGame && (
        <div data-testid="fortnite-hud" style={{ position: "absolute", inset: 0, pointerEvents: "none", zIndex: 4, filter: colorBlindCssFilter(settings), transform: `scale(${settings.hudScale / 100})`, transformOrigin: "top left" }}>
          {/* FPS表示（B-B2。showFps がオンのときだけ左上に小さく出す）。 */}
          {settings.showFps && (
            <div data-testid="fortnite-fps" style={{ position: "absolute", left: 12, top: 56, fontSize: 12, fontWeight: 700, color: "#fff", textShadow: "0 1px 2px #000" }}>
              {fps} FPS
            </div>
          )}
          {/* 上部: 残り人数・ストームタイマー（クリエはピース数・飛行・残り時間） */}
          <div style={{ position: "absolute", top: 10, left: "50%", transform: "translateX(-50%)", display: "flex", gap: 16, fontSize: 15, fontWeight: 700, color: "#fff", textShadow: "0 1px 3px rgba(0,0,0,0.8)" }}>
            {hud.mode === "creative" ? (
              <span data-testid="fortnite-creative-info">
                クリエ — ピース {hud.pieceCount}/{CREATIVE_PIECE_LIMIT}
                {hud.flying ? " ／ 飛行中" : ""}
                {creativeSettings.timeLimit > 0
                  ? ` ／ 残り ${Math.max(0, Math.ceil(creativeSettings.timeLimit - hud.time))}秒`
                  : ""}
              </span>
            ) : (
              <>
                <span data-testid="fortnite-alive-count">👤 {tFortnite(settings.language, "hud.alive")} {hud.alive}人</span>
                <span data-testid="fortnite-kills">💀 {tFortnite(settings.language, "hud.kills")} {hud.kills}</span>
                <span data-testid="fortnite-storm-timer">
                  ⚡ {tFortnite(settings.language, "hud.storm")} {hud.stormState === "waiting" ? "縮小まで" : hud.stormState === "shrinking" ? "縮小中" : "終了"}{" "}
                  {Math.max(0, Math.ceil(hud.stormTimer))}秒
                </span>
              </>
            )}
          </div>

          {/* ストーム警告（1702 Team A #10。本家 "You are in the storm. RUN!"）。 */}
          {hud.inStorm && hud.phase !== "lobby" && (
            <div data-testid="fortnite-storm-warning" style={{ position: "absolute", top: 108, left: "50%", transform: "translateX(-50%)", background: "rgba(180,0,0,0.85)", color: "#fff", borderRadius: 8, padding: "6px 16px", fontSize: 16, fontWeight: 800, textShadow: "0 1px 3px rgba(0,0,0,0.8)" }}>
              ストームの中にいます！逃げろ！
            </div>
          )}

          {/* ストームシックネス警告（0302 #4。既存のストーム警告バナーを流用）。 */}
          {hud.stormSicknessWarned && hud.phase !== "lobby" && (
            <div data-testid="fortnite-storm-sickness-warning" style={{ position: "absolute", top: 140, left: "50%", transform: "translateX(-50%)", background: "rgba(120,0,160,0.85)", color: "#fff", borderRadius: 8, padding: "6px 16px", fontSize: 15, fontWeight: 800, textShadow: "0 1px 3px rgba(0,0,0,0.8)" }}>
              {hud.stormSicknessActive
                ? "ストームシックネス発動中！ストームダメージ3倍！"
                : "ストームシックネス警告！ストームダメージが蓄積しています"}
            </div>
          )}

          {/* ストームサージ警告（0302 Team B #2。本家は縮小中に閾値未満のプレイヤーへ警告）。
              ストーム警告（top 108）の下に重ならないよう top 140。シックネス警告と
              同時表示のときは surgeWarningTop=172 にずらす。閾値到達時は出さない。 */}
          {surgeShown && !surgeSafe && (
            <div data-testid="fortnite-surge-warning" style={{ position: "absolute", top: surgeWarningTop, left: "50%", transform: "translateX(-50%)", background: "rgba(120,0,180,0.85)", color: "#fff", borderRadius: 8, padding: "6px 16px", fontSize: 16, fontWeight: 800, textShadow: "0 1px 3px rgba(0,0,0,0.8)", whiteSpace: "nowrap" }}>
              ストームサージ：あと {surgeRemaining} ダメージ与えれば安全！与えないと5秒ごとに25ダメージ
            </div>
          )}

          {/* コンパス（2026-11-26 C班 #7）：方位バー＋銃声の赤いブリップ */}
          {(screen === "playing" || screen === "bus") && (
            <div data-testid="fortnite-compass" style={{ position: "absolute", top: 8, left: "50%", transform: "translateX(-50%)", width: 320, maxWidth: "60%", height: 30, background: "rgba(0,0,0,0.55)", borderRadius: 8, overflow: "hidden", zIndex: 6, pointerEvents: "none" }}>
              {/* 目盛り（±60°の窓。15°ごと。45°刻みは 8 方位ラベル、30°/60° は数字） */}
              {[-60, -45, -30, -15, 0, 15, 30, 45, 60].map((off) => {
                const deg = ((Math.round(compassHeadingDeg(hud.yaw)) + off) % 360 + 360) % 360;
                const label =
                  deg % 45 === 0 ? compassLabel(deg) : Math.abs(off) === 30 || Math.abs(off) === 60 ? String(deg) : "";
                return (
                  <div key={off} style={{ position: "absolute", left: `${50 + (off / 60) * 50}%`, top: 4, transform: "translateX(-50%)", color: off === 0 ? "#ffd54f" : "rgba(255,255,255,0.85)", fontSize: 11, fontWeight: off === 0 ? 800 : 400 }}>
                    {label}
                  </div>
                );
              })}
              {/* 中央の針 */}
              <div style={{ position: "absolute", left: "50%", top: 0, transform: "translateX(-50%)", width: 0, height: 0, borderLeft: "5px solid transparent", borderRight: "5px solid transparent", borderTop: "7px solid #ffd54f" }} />
              {/* 銃声ブリップ（±60°の窓内だけ。大きさは距離で変わる） */}
              {shotBlips.map((b) => {
                if (Math.abs(b.bearing) > 60) return null;
                const size = shotBlipSizePx(b.dist);
                const age = performance.now() - b.at;
                return (
                  <div key={b.id} data-testid="fortnite-compass-blip" style={{ position: "absolute", left: `calc(${50 + (b.bearing / 60) * 50}% - ${size / 2}px)`, top: 20, width: size, height: size, borderRadius: "50%", background: "#ef4444", opacity: Math.max(0.3, 1 - age / 2000) }} />
                );
              })}
              {/* マーカーの方位（B-C4。銃声ブリップと同じ bearing 計算の流用。
                  コンパス下の文字だけだったマーカーを、コンパス上のダイヤで示す）。 */}
              {hud.marker && (() => {
                const bearing = visualBearing(
                  { x: hud.marker.x, z: hud.marker.z },
                  hud.playerPos,
                  yawRef.current,
                );
                if (Math.abs(bearing) > 60) return null;
                return (
                  <div
                    data-testid="fortnite-compass-marker"
                    style={{
                      position: "absolute",
                      left: `calc(${50 + (bearing / 60) * 50}% - 6px)`,
                      top: 18,
                      width: 12,
                      height: 12,
                      transform: "rotate(45deg)",
                      background: hud.marker.danger ? "#ef4444" : "#ffd54f",
                      border: "1px solid rgba(0,0,0,0.6)",
                    }}
                  />
                );
              })()}
            </div>
          )}

          {/* ピン／マーカー表示（1102 #8）・オートラン表示（1102 #12）・コントローラー表示（1102 #2） */}
          {hud.marker && (
            <div data-testid="fortnite-marker-hud" style={{ position: "absolute", top: 44, left: "50%", transform: "translateX(-50%)", background: "rgba(0,0,0,0.6)", color: hud.marker.danger ? "#ff8a80" : "#ffd54f", borderRadius: 8, padding: "4px 12px", fontSize: 13, fontWeight: 700 }}>
              {hud.marker.danger ? `⚠️ 危険マーカー ${Math.round(hud.marker.dist)}m` : `📍 マーカー ${Math.round(hud.marker.dist)}m`}
            </div>
          )}
          {hud.autoRun && (
            <div data-testid="fortnite-autorun-hud" style={{ position: "absolute", top: 72, left: "50%", transform: "translateX(-50%)", background: "rgba(0,0,0,0.6)", color: "#fff", borderRadius: 8, padding: "4px 12px", fontSize: 13 }}>
              オートラン ON（{keyLabelForBinding(settings.keys.autoRun)}でもう一度押すと解除）
            </div>
          )}
          {padConnected && (
            <div data-testid="fortnite-pad-hud" style={{ position: "absolute", top: 100, left: "50%", transform: "translateX(-50%)", background: "rgba(0,0,0,0.6)", color: "#90caf9", borderRadius: 8, padding: "4px 12px", fontSize: 13 }}>
              コントローラー接続中
            </div>
          )}

          {/* 敵の体力バー（2330 B-C6・表示側のみ）。直近4秒以内にプレイヤーが
              ダメージを与えた敵の体力・シールドを数秒だけ出す。コンパスの下に
              出し、マーカー／オートラン表示があるときはその分だけ下げる。
              エンジン側の lastDamagedByPlayerAt がまだ無い間は出ない。 */}
          {hud.targetInfo && hud.time - hud.targetInfo.at <= 4 && (
            <div data-testid="fortnite-target-info" style={{ position: "absolute", top: 46 + (hud.marker ? 28 : 0) + (hud.autoRun ? 28 : 0), left: "50%", transform: "translateX(-50%)", width: 240, background: "rgba(0,0,0,0.6)", borderRadius: 8, padding: "6px 10px", color: "#fff", zIndex: 6, pointerEvents: "none" }}>
              <div style={{ fontSize: 13, fontWeight: 800, textAlign: "center", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{hud.targetInfo.name}</div>
              <div style={{ marginTop: 4, height: 8, borderRadius: 4, background: "rgba(255,255,255,0.25)", overflow: "hidden" }}>
                <div style={{ width: `${Math.max(0, Math.min(100, (hud.targetInfo.hp / hud.targetInfo.maxHp) * 100))}%`, height: "100%", background: hud.targetInfo.hp > 30 ? "#4caf50" : "#e53935" }} />
              </div>
              {hud.targetInfo.shield > 0 && (
                <div style={{ marginTop: 3, height: 6, borderRadius: 3, background: "rgba(255,255,255,0.25)", overflow: "hidden" }}>
                  <div style={{ width: `${Math.max(0, Math.min(100, hud.targetInfo.shield))}%`, height: "100%", background: "#2196f3" }} />
                </div>
              )}
              <div style={{ marginTop: 3, fontSize: 11, textAlign: "center", color: "rgba(255,255,255,0.8)" }}>
                {Math.max(0, Math.ceil(hud.targetInfo.hp))} / {hud.targetInfo.maxHp}
                {hud.targetInfo.shield > 0 ? `　🛡 ${Math.max(0, Math.ceil(hud.targetInfo.shield))}` : ""}
              </div>
            </div>
          )}

          {/* 被弾方向アーク（B-C10）。直近1.5秒以内の被弾の方向を画面中央の
              円弧で示す。シールド被弾は青、体力被弾は赤。角度の向きは実機で
              確認すること（設計上の計算は setHud のコメント参照）。 */}
          {hud.damageArc && hud.time - hud.damageArc.at <= 1.5 && (
            <div data-testid="fortnite-damage-arc" style={{ position: "absolute", left: "50%", top: "50%", width: 140, height: 140, marginLeft: -70, marginTop: -70, borderRadius: "50%", border: "3px solid transparent", borderTopColor: hud.damageArc.shield ? "#2196f3" : "#e53935", transform: `rotate(${hud.damageArc.angle}rad)`, pointerEvents: "none", zIndex: 5 }} />
          )}
          {/* 被弾時の赤いビネット (2026-12-18)。受けた瞬間に強く、1.5秒で薄れる。 */}
          {hud.damageArc && hud.time - hud.damageArc.at <= 1.5 && (() => {
            const k = Math.max(0, 1 - (hud.time - hud.damageArc.at) / 1.5);
            return (
              <div
                data-testid="fortnite-damage-vignette"
                aria-hidden
                style={{
                  position: "absolute", inset: 0, pointerEvents: "none", zIndex: 4,
                  background: `radial-gradient(ellipse at center, rgba(0,0,0,0) 52%, rgba(229,57,53,${(0.38 * k).toFixed(3)}) 100%)`,
                }}
              />
            );
          })()}

          {/* ダメージ数字とヒットマーカー (2026-12-18)。 */}
          <style>{`@keyframes fnHitPop { 0% { opacity: 1; transform: translate(-50%, -50%) scale(0.75); } 15% { transform: translate(-50%, -50%) scale(1.12); } 100% { opacity: 0; transform: translate(-50%, -180%) scale(1); } } @keyframes fnHitX { 0% { opacity: 1; transform: translate(-50%, -50%) scale(0.6) rotate(0deg); } 100% { opacity: 0; transform: translate(-50%, -50%) scale(1.5) rotate(28deg); } }`}</style>
          {hud.hitFlash ? (
            <div key={`hitx-${hud.hitFlash}`} data-testid="fortnite-hitmarker" aria-hidden style={{ position: "absolute", left: "50%", top: "50%", width: 26, height: 26, transform: "translate(-50%, -50%)", pointerEvents: "none", zIndex: 6, animation: "fnHitX 0.22s ease-out forwards" }}>
              <span style={{ position: "absolute", left: 11, top: 0, width: 4, height: 26, background: "#fff", borderRadius: 2, transform: "rotate(45deg)", boxShadow: "0 0 3px #000" }} />
              <span style={{ position: "absolute", left: 11, top: 0, width: 4, height: 26, background: "#fff", borderRadius: 2, transform: "rotate(-45deg)", boxShadow: "0 0 3px #000" }} />
            </div>
          ) : null}
          {(hud.hitMarks ?? []).map((m) => (
            <div
              key={`dmg-${m.id}`}
              data-testid="fortnite-damage-number"
              aria-hidden
              style={{
                position: "absolute",
                left: `calc(50% + ${m.x}px)`,
                top: `calc(50% + ${m.y}px)`,
                transform: "translate(-50%, -50%)",
                fontSize: m.crit ? 22 : m.taken ? 18 : 17,
                fontWeight: 900,
                color: m.taken ? "#ff5252" : m.shield ? "#64b5f6" : m.crit ? "#ffd54f" : "#ffffff",
                textShadow: "0 1px 3px rgba(0,0,0,0.9)",
                whiteSpace: "nowrap",
                pointerEvents: "none",
                zIndex: 6,
                animation: "fnHitPop 0.7s ease-out forwards",
              }}
            >
              {m.text}
            </div>
          ))}

          {/* キルフィード（右上） */}
          {/* フルスクリーン切替（右上隅。キルフィードと被らないようキルフィードは下へずらす）。
              ポインターロック中は押すとロックが外れる（通常動作）。 */}
          <FullscreenButton
            isFullscreen={isFullscreen}
            isSupported={isSupported}
            onToggle={toggle}
            style={{ position: "absolute", right: 12, top: 10, zIndex: 5, pointerEvents: "auto" }}
          />
          {settings.hudToggles.killfeed && (
          <div data-testid="fortnite-killfeed" style={{ position: "absolute", top: 54, right: 12, display: "flex", flexDirection: "column", gap: 4, alignItems: "flex-end", fontSize: 12, color: "#fff" }}>
            {hud.killFeed.map((k, i) => {
              // フェード（B-C5）：HUD 側で到着時刻を記録するのではなく、エンジンが
              // 付けた k.at（ゲーム内秒）とスナップショットの hud.time（ゲーム内秒）
              // の差で消す。6秒以上前のキルは出さない。エンジン側の変更は不要。
              // 武器アイコンは武器名からの推測（絵文字）。自分が関わったキルは金色。
              const age = hud.time - k.at;
              if (age > 6) return null;
              const icon = k.weaponName.includes("ショットガン")
                ? "💥"
                : k.weaponName.includes("スナイパー")
                  ? "🎯"
                  : k.weaponName.includes("ツルハシ")
                    ? "⛏"
                    : "🔫";
              const selfInvolved = k.killer === "あなた" || k.victim === "あなた";
              return (
                <div
                  key={`${k.at}-${i}`}
                  style={{
                    background: "rgba(0,0,0,0.55)",
                    borderRadius: 6,
                    padding: "3px 8px",
                    opacity: age > 4 ? Math.max(0.25, 1 - (age - 4) / 2) : 1,
                    border: selfInvolved ? "1px solid #ffd54f" : "1px solid transparent",
                  }}
                >
                  <span style={{ color: selfInvolved ? "#ffd54f" : "#fff", fontWeight: selfInvolved ? 800 : 400 }}>{k.killer}</span>
                  {" が "}
                  <span style={{ color: "#ff8a80" }}>{k.victim}</span>
                  {` を倒した ${icon} ${k.weaponName}`}
                </div>
              );
            })}
          </div>
          )}

          {/* シンクロ参加プロンプト（1902 #2）：近くで味方ボットが踊っているとき */}
          {screen === "playing" && joinPrompt && (
            <div
              data-testid="fortnite-join-dance-prompt"
              style={{
                position: "absolute",
                left: "50%",
                bottom: "24%",
                transform: "translateX(-50%)",
                background: "rgba(20,32,46,0.92)",
                border: "1px solid #ffd54f",
                borderRadius: 999,
                padding: "8px 16px",
                color: "#fff",
                fontSize: 14,
                fontWeight: 700,
                pointerEvents: "none",
                whiteSpace: "nowrap",
                zIndex: 6,
              }}
            >
              💃 {joinPrompt.botName}が踊っています — {keyLabelForBinding(settings.keys.joinDance)}キーで一緒に踊る
            </div>
          )}
          {/* 音の可視化（1902 #9）：クロスヘア周りの方向アイコン */}
          {screen === "playing" && settings.visualizeSoundEffects &&
            visualSounds.map((v) => {
              const rad = (v.bearing * Math.PI) / 180;
              const x = Math.sin(rad) * 56;
              const y = -Math.cos(rad) * 56;
              const age = performance.now() - v.at;
              return (
                <div
                  key={v.id}
                  data-testid={`fortnite-visual-sound-${v.kind}`}
                  style={{
                    position: "absolute",
                    left: `calc(50% + ${x.toFixed(1)}px)`,
                    top: `calc(50% + ${y.toFixed(1)}px)`,
                    transform: "translate(-50%, -50%)",
                    fontSize: 22,
                    // B-3：不透明度の下限は VISUAL_SOUND_MIN_OPACITY（0.3）。
                    opacity: Math.max(VISUAL_SOUND_MIN_OPACITY, 1 - age / 2500),
                    pointerEvents: "none",
                    zIndex: 6,
                  }}
                >
                  {/* B-3：音源の上下を矢印で表示（up＝↑、down＝↓、level＝矢印なし）。 */}
                  {VISUAL_SOUND_ICONS[v.kind]}
                  {v.vertical === "up" ? "↑" : v.vertical === "down" ? "↓" : ""}
                </div>
              );
            })}
          {/* スコープ枠（0702 #5）：スコープ付き武器の ADS 中だけ表示。
              本家にあるのはスコープ越しの視界（円形の視野＋十字線）のみで、
              追加の演出は付けない。画面の外側を黒で覆い、中央の円だけが見える。 */}
          {screen === "playing" && hud.scopedAiming && (
            <div
              data-testid="fortnite-scope-overlay"
              style={{ position: "absolute", inset: 0, pointerEvents: "none", zIndex: 7 }}
            >
              <div
                style={{
                  position: "absolute", inset: 0,
                  background: "radial-gradient(circle at 50% 50%, transparent 0, transparent 34vmin, rgba(0,0,0,0.97) 34.5vmin)",
                }}
              />
              <div
                style={{
                  position: "absolute", left: "50%", top: "50%", width: "68vmin", height: "68vmin",
                  transform: "translate(-50%, -50%)", borderRadius: "50%",
                  border: "3px solid rgba(0,0,0,0.9)", boxSizing: "border-box",
                }}
              />
              <div style={{ position: "absolute", left: "50%", top: "calc(50% - 34vmin)", width: 2, height: "68vmin", transform: "translateX(-50%)", background: "rgba(0,0,0,0.9)" }} />
              <div style={{ position: "absolute", top: "50%", left: "calc(50% - 34vmin)", height: 2, width: "68vmin", transform: "translateY(-50%)", background: "rgba(0,0,0,0.9)" }} />
              <div style={{ position: "absolute", left: "50%", top: "50%", width: 4, height: 4, transform: "translate(-50%, -50%)", borderRadius: "50%", background: "#000" }} />
            </div>
          )}
          {/* クロスヘア（中央。実効拡散に連動。2026-11-26 C班 #6＋2330 B-C11。
              ADS中はドット＋小さい十字に切り替える）。
              1102 #1：FSA 発動中は赤く光る（本家「a red glow on the reticle」）。
              1102 #6：回復チャンネル中に Aim を押している間は投擲アークを
              出すため、クロスヘアは隠す。 */}
          {!hud.buildMode && !hud.scopedAiming && !(hud.healingLeft > 0 && hud.aimHeld) &&
            (() => {
              const aiming = hud.aiming;
              const gap = aiming ? 2 : crosshairGapPx(hud.spreadNow ?? 0);
              const size = Math.round(gap * 2 + 14);
              const c = size / 2;
              const fsa = hud.fsaActive === true;
              const crossColor = fsa ? FSA_CROSSHAIR_COLOR : "#fff";
              const crossGlow = fsa ? `0 0 6px ${FSA_CROSSHAIR_COLOR}` : "0 0 2px #000";
              if (aiming) {
                return (
                  <>
                  <div data-testid="fortnite-crosshair" data-ads="true" style={{ position: "absolute", left: "50%", top: "50%", transform: "translate(-50%, -50%)", width: size, height: size }}>
                    <div style={{ position: "absolute", left: c - 2, top: c - 2, width: 4, height: 4, borderRadius: "50%", background: crossColor, boxShadow: crossGlow }} />
                    <div style={{ position: "absolute", left: c - 1, top: 0, width: 2, height: 4, background: crossColor, boxShadow: crossGlow }} />
                    <div style={{ position: "absolute", left: c - 1, bottom: 0, width: 2, height: 4, background: crossColor, boxShadow: crossGlow }} />
                    <div style={{ position: "absolute", top: c - 1, left: 0, width: 4, height: 2, background: crossColor, boxShadow: crossGlow }} />
                    <div style={{ position: "absolute", top: c - 1, right: 0, width: 4, height: 2, background: crossColor, boxShadow: crossGlow }} />
                  </div>
                  {currentWeapon && (
                    <div data-testid="fortnite-crosshair-ammo" style={{ position: "absolute", left: "50%", top: `calc(50% + ${c + 10}px)`, transform: "translateX(-50%)", fontSize: 12, fontWeight: 700, color: "#fff", textShadow: "0 1px 2px #000" }}>
                      {currentWeapon.ammoInMag}
                    </div>
                  )}
                  </>
                );
              }
              return (
                <>
                <div data-testid="fortnite-crosshair" style={{ position: "absolute", left: "50%", top: "50%", transform: "translate(-50%, -50%)", width: size, height: size }}>
                  <div style={{ position: "absolute", left: c - 1, top: 0, width: 2, height: 6, background: crossColor, boxShadow: crossGlow }} />
                  <div style={{ position: "absolute", left: c - 1, bottom: 0, width: 2, height: 6, background: crossColor, boxShadow: crossGlow }} />
                  <div style={{ position: "absolute", top: c - 1, left: 0, width: 6, height: 2, background: crossColor, boxShadow: crossGlow }} />
                  <div style={{ position: "absolute", top: c - 1, right: 0, width: 6, height: 2, background: crossColor, boxShadow: crossGlow }} />
                </div>
                {currentWeapon && (
                  <div data-testid="fortnite-crosshair-ammo" style={{ position: "absolute", left: "50%", top: `calc(50% + ${c + 10}px)`, transform: "translateX(-50%)", fontSize: 12, fontWeight: 700, color: "#fff", textShadow: "0 1px 2px #000" }}>
                    {currentWeapon.ammoInMag}
                  </div>
                )}
                </>
              );
            })()}

          {/* リロード進捗バー (2026-12-18)。クロスヘアのすぐ下に出す。 */}
          {screen === "playing" && (hud.reloadLeft ?? 0) > 0 && (
            <div data-testid="fortnite-reload-bar" style={{ position: "absolute", left: "50%", top: "calc(50% + 42px)", transform: "translateX(-50%)", width: 96, textAlign: "center", pointerEvents: "none", zIndex: 6 }}>
              <div style={{ height: 5, borderRadius: 3, background: "rgba(0,0,0,0.55)", overflow: "hidden", boxShadow: "0 1px 2px rgba(0,0,0,0.6)" }}>
                <div style={{ height: "100%", width: `${Math.max(0, Math.min(100, (1 - (hud.reloadLeft ?? 0) / Math.max(0.05, hud.reloadTotal ?? 1)) * 100))}%`, background: "#ffd54f", borderRadius: 3 }} />
              </div>
              <div style={{ marginTop: 2, fontSize: 10, fontWeight: 800, color: "#fff", textShadow: "0 1px 2px #000" }}>リロード中 {(hud.reloadLeft ?? 0).toFixed(1)}秒</div>
            </div>
          )}

          {/* 宝箱の開封プログレス（Eキー長押し中） */}
          {screen === "playing" && hud.interactKind === "chest" && hud.interactProgress != null && (
            <div data-testid="fortnite-chest-progress" style={{ position: "absolute", left: "50%", bottom: 150, transform: "translateX(-50%)", width: 220, background: "rgba(0,0,0,0.65)", color: "#fff", borderRadius: 10, padding: "8px 14px", fontSize: 14, textAlign: "center" }}>
              宝箱を開けています… {Math.round(hud.interactProgress * 100)}%
              <div style={{ height: 8, background: "rgba(255,255,255,0.25)", borderRadius: 8, overflow: "hidden", marginTop: 6 }}>
                <div style={{ width: `${Math.max(0, Math.min(100, hud.interactProgress * 100))}%`, height: "100%", background: "#ffd54f" }} />
              </div>
            </div>
          )}

          {/* 宝箱の近くでのEキー表示 */}
          {screen === "playing" && hud.nearChest && hud.interactKind !== "chest" && (
            <div data-testid="fortnite-chest-prompt" style={{ position: "absolute", left: "50%", bottom: 150, transform: "translateX(-50%)", background: "rgba(0,0,0,0.65)", color: "#fff", borderRadius: 10, padding: "8px 16px", fontSize: 14, textAlign: "center" }}>
              {keyLabelForBinding(settings.keys.interact)}長押しで{hud.nearChestSecret ? "✨ 隠し宝箱" : hud.nearChestRare ? "レア宝箱" : "宝箱"}を開ける
            </div>
          )}

          {/* ドアの近くでのEキー表示（0702 #8）。宝箱プロンプトと重ならないよう bottom 195 */}
          {screen === "playing" && hud.nearDoor && !hud.nearChest && hud.interactKind !== "chest" && (
            <div data-testid="fortnite-door-prompt" style={{ position: "absolute", left: "50%", bottom: 195, transform: "translateX(-50%)", background: "rgba(0,0,0,0.65)", color: "#fff", borderRadius: 10, padding: "8px 16px", fontSize: 14, textAlign: "center" }}>
              {keyLabelForBinding(settings.keys.interact)}でドアを{hud.nearDoor.open ? "閉じる" : "開く"}
            </div>
          )}

          {/* 近くの武器のEキー拾得表示（1502項目7）。宝箱の表示を優先する */}
          {screen === "playing" && hud.nearWeapon && !hud.nearChest && hud.interactKind !== "chest" && (
            <div data-testid="fortnite-weapon-prompt" style={{ position: "absolute", left: "50%", bottom: 150, transform: "translateX(-50%)", background: "rgba(0,0,0,0.65)", color: "#fff", borderRadius: 10, padding: "8px 16px", fontSize: 14, textAlign: "center" }}>
              {keyLabelForBinding(settings.keys.interact)}で武器を拾う（{keyLabelForBinding(settings.keys.dropWeapon)}で今の武器を落とす）
            </div>
          )}

          {/* 蘇生・リブートのプログレス（Eキー長押し中。DBNO・2026-11-26 A班） */}
          {screen === "playing" && (hud.interactKind === "revive" || hud.interactKind === "reboot") && hud.interactProgress != null && (
            <div data-testid={hud.interactKind === "revive" ? "fortnite-revive-progress" : "fortnite-reboot-progress"} style={{ position: "absolute", left: "50%", bottom: 150, transform: "translateX(-50%)", width: 220, background: "rgba(0,0,0,0.65)", color: "#fff", borderRadius: 10, padding: "8px 14px", fontSize: 14, textAlign: "center" }}>
              {hud.interactKind === "revive" ? "味方を蘇生しています…" : "リブート中…"} {Math.round(hud.interactProgress * 100)}%
              <div style={{ height: 8, background: "rgba(255,255,255,0.25)", borderRadius: 8, overflow: "hidden", marginTop: 6 }}>
                <div style={{ width: `${Math.max(0, Math.min(100, hud.interactProgress * 100))}%`, height: "100%", background: "#4ade80" }} />
              </div>
            </div>
          )}

          {/* ダウン中の味方の近くでのEキー表示（蘇生。宝箱プロンプトと重ならないよう bottom 195） */}
          {screen === "playing" && hud.nearDowned && hud.interactKind !== "revive" && !hud.downed && (
            <div data-testid="fortnite-revive-prompt" style={{ position: "absolute", left: "50%", bottom: 195, transform: "translateX(-50%)", background: "rgba(0,0,0,0.65)", color: "#fff", borderRadius: 10, padding: "8px 16px", fontSize: 14, textAlign: "center" }}>
              {keyLabelForBinding(settings.keys.interact)}長押しで味方を蘇生する
            </div>
          )}

          {/* リブートバンの近くでのEキー表示（カード所持時のみ。蘇生プロンプトと重ならないよう bottom 240） */}
          {screen === "playing" && hud.nearVan && hud.interactKind !== "reboot" && (
            <div data-testid="fortnite-reboot-prompt" style={{ position: "absolute", left: "50%", bottom: 240, transform: "translateX(-50%)", background: "rgba(0,0,0,0.65)", color: "#fff", borderRadius: 10, padding: "8px 16px", fontSize: 14, textAlign: "center" }}>
              {keyLabelForBinding(settings.keys.interact)}長押しでリブートする（カード {hud.rebootCards.length}枚）
            </div>
          )}

          {/* ダウン中バナー（DBNO・2026-11-26 A班） */}
          {screen === "playing" && hud.downed && (
            <div data-testid="fortnite-downed-banner" style={{ position: "absolute", left: "50%", top: 148, transform: "translateX(-50%)", background: "rgba(180,0,0,0.85)", color: "#fff", borderRadius: 10, padding: "8px 18px", fontSize: 16, fontWeight: 800, textAlign: "center", zIndex: 6 }}>
              ダウン中！ 気力 {Math.ceil(hud.bleedoutLeft)}秒 — 味方の蘇生を待ってください
              {hud.downedInvulnLeft > 0 ? `（無敵 ${Math.ceil(hud.downedInvulnLeft)}秒）` : ""}
            </div>
          )}

          {/* リブートカード表示（DBNO・2026-11-26 A班。所持時のみ。右上・キルフィードの下） */}
          {screen === "playing" && hud.rebootCards.length > 0 && (
            <div data-testid="fortnite-reboot-cards" style={{ position: "absolute", right: 12, top: 150, background: "rgba(0,0,0,0.55)", color: "#fff", borderRadius: 10, padding: "8px 12px", fontSize: 13, lineHeight: 1.6, textAlign: "right" }}>
              🎴 リブートカード ×{hud.rebootCards.length}
              {hud.rebootCards.map((c) => (
                <div key={c.ownerId}>{c.ownerName} のカード</div>
              ))}
              <div style={{ fontSize: 11, color: "rgba(255,255,255,0.75)" }}>リブートバンで復活させられます</div>
            </div>
          )}

          {/* 体力・シールドバー（左下）。スタミナは本家風に体力バーの上。 */}
          {settings.hudToggles.health && (
          <div style={{ position: "absolute", left: 12, bottom: 12, width: 240, display: "flex", flexDirection: "column", gap: 5 }}>
            <div data-testid="fortnite-stamina-bar" style={{ height: 8, background: "rgba(0,0,0,0.6)", borderRadius: 8, overflow: "hidden", border: "1px solid rgba(255,255,255,0.35)" }}>
              <div style={{ width: `${Math.max(0, Math.min(100, hud.stamina))}%`, height: "100%", background: "#ffd54f" }} />
            </div>
            <div style={{ fontSize: 12, color: "#fff", textShadow: "0 1px 2px #000" }}>
              {tFortnite(settings.language, "hud.stamina")} {Math.ceil(hud.stamina)}{hud.crouching ? ` ／ ${tFortnite(settings.language, "hud.crouching")}` : ""}{hud.sliding ? ` ／ ${tFortnite(settings.language, "hud.sliding")}` : ""}
            </div>
            {/* オーバーシールド（ゼロビルド専用。体力バーの上に細いバー）。 */}
            {hud.mode === "zeroBuild" && (
              <>
                <div data-testid="fortnite-overshield-bar" style={{ height: 6, background: "rgba(0,0,0,0.6)", borderRadius: 8, overflow: "hidden", border: "1px solid rgba(255,255,255,0.35)" }}>
                  <div style={{ width: `${Math.max(0, Math.min(100, (hud.overshield / 50) * 100))}%`, height: "100%", background: "#ab47bc" }} />
                </div>
                <div style={{ fontSize: 12, color: "#e1bee7", textShadow: "0 1px 2px #000" }}>オーバーシールド {Math.ceil(hud.overshield)}</div>
              </>
            )}
            <div data-testid="fortnite-hp-bar" style={{ height: 16, background: "rgba(0,0,0,0.6)", borderRadius: 8, overflow: "hidden", border: "1px solid rgba(255,255,255,0.35)" }}>
              <div style={{ width: `${Math.max(0, Math.min(100, hud.hp))}%`, height: "100%", background: hud.hp > 30 ? "#4caf50" : "#e53935" }} />
            </div>
            <div style={{ fontSize: 14, fontWeight: 800, color: "#fff", textShadow: "0 1px 2px #000" }}>➕ {tFortnite(settings.language, "hud.hp")} {Math.ceil(hud.hp)}</div>
            <div data-testid="fortnite-shield-bar" style={{ height: 12, background: "rgba(0,0,0,0.6)", borderRadius: 8, overflow: "hidden", border: "1px solid rgba(255,255,255,0.35)" }}>
              <div style={{ width: `${Math.max(0, Math.min(100, hud.shield))}%`, height: "100%", background: "#2196f3" }} />
            </div>
            <div style={{ fontSize: 14, fontWeight: 800, color: "#fff", textShadow: "0 1px 2px #000" }}>🛡 {tFortnite(settings.language, "hud.shield")} {Math.ceil(hud.shield)}</div>
            {hud.healingLeft > 0 && (
              <div style={{ fontSize: 12, color: "#a5d6a7", textShadow: "0 1px 2px #000" }}>
                回復中… {hud.healingKind}（残り {hud.healingLeft.toFixed(1)}秒）
              </div>
            )}
          </div>
          )}

          {/* 観戦バナー（プレイヤー死亡後に味方が生存中） */}
          {hud.spectating && (
            <div data-testid="fortnite-spectate-banner" style={{ position: "absolute", left: "50%", top: 48, transform: "translateX(-50%)", background: "rgba(0,0,0,0.7)", color: "#fff", borderRadius: 10, padding: "8px 18px", fontSize: 15, fontWeight: 700, textAlign: "center", border: "1px solid #22c55e", display: "flex", alignItems: "center", gap: 10, pointerEvents: "auto" }}>
              <button
                type="button"
                data-testid="fortnite-spectate-prev"
                aria-label="前の味方を観戦"
                onClick={() => {
                  const alive = hud.allies.filter((a) => a.alive);
                  spectateIdRef.current = cycleSpectateId(alive, spectateIdRef.current, -1);
                }}
                style={{ background: "rgba(255,255,255,0.15)", color: "#fff", border: "1px solid rgba(255,255,255,0.5)", borderRadius: 8, padding: "2px 10px", fontSize: 14, fontWeight: 800, cursor: "pointer" }}
              >
                ◀
              </button>
              <span>味方が戦っています（観戦中）{hud.spectateName ? ` — ${hud.spectateName}の視点` : ""}</span>
              <button
                type="button"
                data-testid="fortnite-spectate-next"
                aria-label="次の味方を観戦"
                onClick={() => {
                  const alive = hud.allies.filter((a) => a.alive);
                  spectateIdRef.current = cycleSpectateId(alive, spectateIdRef.current, 1);
                }}
                style={{ background: "rgba(255,255,255,0.15)", color: "#fff", border: "1px solid rgba(255,255,255,0.5)", borderRadius: 8, padding: "2px 10px", fontSize: 14, fontWeight: 800, cursor: "pointer" }}
              >
                ▶
              </button>
            </div>
          )}

          {/* 味方パネル（Plan A・C3。teamSize>1 のときだけ左下に表示）。 */}
          {hud.teamSize > 1 && hud.allies.length > 0 && (
            <div data-testid="fortnite-ally-panel" style={{ position: "absolute", left: 12, bottom: 185, width: 240, display: "flex", flexDirection: "column", gap: 6, background: "rgba(0,0,0,0.55)", borderRadius: 10, padding: "8px 10px" }}>
              <div style={{ fontSize: 12, fontWeight: 800, color: "#fff" }}>味方（{hud.allies.filter((a) => a.alive).length}/{hud.allies.length}人生存）</div>
              {hud.allies.map((a) => (
                <div key={a.id} data-testid={`fortnite-ally-${a.id}`} style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, color: "#fff" }}>
                    <span style={{ color: ALLY_COLOR, fontWeight: 700 }}>{a.name}</span>
                    <span>{a.alive ? (a.downed ? "ダウン中" : "生存") : "死亡"}</span>
                  </div>
                  <div style={{ height: 8, background: "rgba(255,255,255,0.2)", borderRadius: 8, overflow: "hidden" }}>
                    <div style={{ width: `${Math.max(0, Math.min(100, a.hp))}%`, height: "100%", background: a.hp > 30 ? "#4caf50" : "#e53935" }} />
                  </div>
                  <div style={{ height: 6, background: "rgba(255,255,255,0.2)", borderRadius: 8, overflow: "hidden" }}>
                    <div style={{ width: `${Math.max(0, Math.min(100, a.shield))}%`, height: "100%", background: "#2196f3" }} />
                  </div>
                  <div style={{ fontSize: 11, color: "rgba(255,255,255,0.8)" }}>体力 {Math.ceil(a.hp)} ／ シールド {Math.ceil(a.shield)} ／ キル {a.kills}</div>
                </div>
              ))}
            </div>
          )}

          {/* 弾薬・素材（左下の右隣） */}
          {settings.hudToggles.resources && (
          <div style={{ position: "absolute", left: 264, bottom: 12, fontSize: 13, color: "#fff", textShadow: "0 1px 2px #000", lineHeight: 1.7 }}>
            <div data-testid="fortnite-ammo">
              {currentWeapon ? (
                <>
                  {tFortnite(settings.language, "hud.ammo")} {AMMO_LABELS[weaponAmmoType(currentWeapon.defId)]} {currentWeapon.ammoInMag} / {hud.ammoReserve}
                  <span style={{ fontSize: 11, opacity: 0.8 }}>
                    {" "}（{(["light", "medium", "heavy", "shells"] as AmmoType[])
                      .filter((t) => t !== weaponAmmoType(currentWeapon.defId))
                      .map((t) => `${AMMO_LABELS[t]}${hud.ammo[t] ?? 0}`)
                      .join(" ")}）
                  </span>
                </>
              ) : (
                <>{tFortnite(settings.language, "hud.ammo")} —</>
              )}
            </div>
            {/* 素材表示はゼロビルドでは隠す（素材が存在しないため）。 */}
            {hud.mode !== "zeroBuild" && (
              <div data-testid="fortnite-materials">
                木 {hud.materials.wood} / レンガ {hud.materials.brick} / 鉄 {hud.materials.metal} / Bars {hud.bars}
              </div>
            )}
          </div>
          )}

          {/* 武器スロット5つ＋つるはし専用スロット（右下・ミニマップの上） */}
          {settings.hudToggles.quickbar && (
          <div data-testid="fortnite-weapon-slots" style={{ position: "absolute", right: 12, bottom: 176, display: "flex", gap: 6 }}>
            {hud.slots.map((slot, i) => {
              // E-05：内部ID（defId）ではなく日本語の武器名を表示する。
              // slotDisplay はインベントリ表示と共通（不明な defId はそのまま）。
              const disp = slot ? slotDisplay(slot.defId) : null;
              return (
              <div
                key={i}
                style={{
                  width: 64,
                  height: 44,
                  borderRadius: 8,
                  border: `2px solid ${i === hud.currentSlot ? "#ffd54f" : disp ? RARITY_COLORS[disp.rarity as keyof typeof RARITY_COLORS] ?? "rgba(255,255,255,0.35)" : "rgba(255,255,255,0.35)"}`,
                  background: i === hud.currentSlot ? "rgba(255,213,79,0.2)" : "rgba(0,0,0,0.55)",
                  color: "#fff",
                  fontSize: 11,
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <span>{i + 1}</span>
                <span>{disp ? disp.name : "—"}</span>
                <span>{slot ? `${slot.ammoInMag}発` : ""}</span>
              </div>
              );
            })}
            {/* つるはし専用スロット（1102 #10。6キー／ホイールで持ち替え） */}
            <div
              data-testid="fortnite-pickaxe-slot"
              style={{
                width: 64,
                height: 44,
                borderRadius: 8,
                border: `2px solid ${hud.pickaxeEquipped ? "#ffd54f" : "rgba(255,255,255,0.35)"}`,
                background: hud.pickaxeEquipped ? "rgba(255,213,79,0.2)" : "rgba(0,0,0,0.55)",
                color: "#fff",
                fontSize: 11,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <span>⛏</span>
              <span>つるはし</span>
              <span>6キー</span>
            </div>
          </div>
          )}

          {/* ミニマップ＋全体マップ（2026-11-26 Team C）。描画は FortniteMapOverlay 内の drawFortniteMap。 */}
          {/* 全体マップ（Mキーで開くもの）は hudToggles.minimap がオフでも開けるようにし、
              ここではミニマップ表示だけを切る（全体マップの開閉は FortniteMapOverlay 側の
              fullMapOpen が決めるため、この条件はミニマップ側にだけ掛ける）。 */}
          {(screen === "playing" || screen === "bus" || screen === "paused") && (
            <FortniteMapOverlay
              data={{
                world: stateRef.current?.world ?? null,
                playerPos: hud.playerPos,
                yaw: hud.yaw,
                stormCenter: hud.stormCenter,
                stormRadius: hud.stormRadius,
                stormTargetCenter: hud.stormTargetCenter,
                stormTargetRadius: hud.stormTargetRadius,
                stormState: hud.stormState,
                stormEnabled: hud.stormRadius > 0,
                botDots: hud.botDots,
                rebootVans: hud.rebootVans,
                marker: hud.marker ? { x: hud.marker.x, z: hud.marker.z, danger: hud.marker.danger } : null,
                // バス経路（2330-map #11）。バス搭乗中（screen === "bus"）の
                // ときだけバスの現在位置を渡し、全体マップに経路線と現在位置を
                // 描く。バス搭乗中でなければ null（経路線を描かない）。
                busPos:
                  screen === "bus" && stateRef.current
                    ? { x: stateRef.current.busPos.x, z: stateRef.current.busPos.z }
                    : null,
              } satisfies FortniteMapData}
              open={fullMapOpen}
              onOpenChange={setFullMapOpenBoth}
              minimapSize={200}
              showMinimap={settings.hudToggles.minimap}
              mapKeyCodes={bindingCodes(settings.keys.openMap)}
              mapKeyLabel={keyLabelForBinding(settings.keys.openMap)}
              onPlacePin={placeMapPin}
            />
          )}
          {/* ストームサージ進捗バー（0302 Team B #2。ミニマップの上に表示。
              ミニマップが 160→200px になったため、従来の bottom: 12 では重なる） */}
          {surgeShown && (
            <div data-testid="fortnite-surge-progress" style={{ position: "absolute", right: 12, bottom: 218, width: 200, background: "rgba(0,0,0,0.6)", borderRadius: 8, padding: "5px 8px", color: "#fff", fontSize: 11, fontWeight: 700, textAlign: "center" }}>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span>ストームサージ</span>
                <span>{surgeSafe ? "安全" : `${Math.floor(hud.surgeDamageDealt)}/${STORM_SURGE_DAMAGE_THRESHOLD}`}</span>
              </div>
              <div style={{ marginTop: 4, height: 8, borderRadius: 4, background: "rgba(255,255,255,0.25)", overflow: "hidden" }}>
                <div style={{ width: `${surgePct}%`, height: "100%", borderRadius: 4, background: surgeSafe ? "#22c55e" : "#c026d3" }} />
              </div>
              {!surgeSafe && <div style={{ marginTop: 3, fontWeight: 400 }}>あと {surgeRemaining} ダメージで安全</div>}
            </div>
          )}

          {/* 1v1：スコアHUD（E-03：従来は上部中央 top:12・left:50% で通常HUD・
              コンパスと重なっていたため、左上（「？」ボタンの下）へ移した）。 */}
          {hud.mode === "duel" && hud.duel && (
            <div data-testid="fortnite-duel-score" style={{ position: "absolute", left: 12, top: 56, background: "rgba(0,0,0,0.65)", color: "#fff", borderRadius: 10, padding: "8px 18px", fontSize: 20, fontWeight: 800, textAlign: "center", whiteSpace: "nowrap" }}>
              あなた {hud.duel.playerScore} — {hud.duel.rivalScore} ライバル
              <span style={{ display: "block", fontSize: 12, fontWeight: 400 }}>先取 {hud.duel.firstTo} ／ ラウンド {hud.duel.round}</span>
            </div>
          )}
          {hud.mode === "duel" && hud.duel && hud.duel.phase === "countdown" && !onlineHud.waiting && (
            <div data-testid="fortnite-duel-countdown" style={{ position: "absolute", left: "50%", top: "38%", transform: "translateX(-50%)", background: "rgba(0,0,0,0.65)", color: "#ffd54f", borderRadius: 12, padding: "14px 26px", fontSize: 44, fontWeight: 900, textAlign: "center" }}>
              {Math.ceil(hud.duel.countdownLeft)}
            </div>
          )}
          {/* オンライン 1v1（Plan B）：相手待ち・対戦相手・切断／不戦勝のお知らせ。
              待機中はカウントダウンの「0」を出さず、このバナーだけを出す。 */}
          {onlineHud.active && (screen === "playing" || screen === "bus") && (
            <div data-testid="fortnite-online-status" style={{ position: "absolute", left: "50%", top: 64, transform: "translateX(-50%)", background: "rgba(0,0,0,0.65)", color: "#fff", borderRadius: 10, padding: "8px 18px", fontSize: 14, fontWeight: 700, textAlign: "center", zIndex: 6 }}>
              {onlineHud.waiting
                ? `相手を待っています… 部屋コード：${onlineHud.code ?? ""}`
                : `オンライン対戦中：${onlineHud.peerName ?? "相手"}`}
              {onlineHud.notice && (
                <span style={{ display: "block", fontSize: 12, fontWeight: 400, color: "#ffd54f", marginTop: 4 }}>{onlineHud.notice}</span>
              )}
            </div>
          )}
          {hud.mode === "duel" && hud.duel && hud.duel.phase === "respawn" && (
            <div data-testid="fortnite-duel-respawn" style={{ position: "absolute", left: "50%", top: "38%", transform: "translateX(-50%)", background: "rgba(0,0,0,0.65)", color: "#fff", borderRadius: 12, padding: "14px 26px", fontSize: 20, fontWeight: 800, textAlign: "center" }}>
              リスポーンまで {Math.ceil(hud.duel.respawnLeft)}…
            </div>
          )}

          {/* 建築モード表示（A-17 (4)）：ピースと素材だけの短い表示にする。
              従来はキー一覧まで入った全文バーだった。本家は建築ピースを
              HUDのスロット表示で示すのみ。 */}
          {hud.buildMode && (
            <div data-testid="fortnite-build-mode" style={{ position: "absolute", left: "50%", bottom: 90, transform: "translateX(-50%)", background: "rgba(0,0,0,0.65)", color: "#fff", borderRadius: 10, padding: "6px 14px", fontSize: 14, fontWeight: 700, textAlign: "center" }}>
              建築： {PIECE_LABELS[hud.selectedPiece]}（{MATERIAL_LABELS[hud.selectedMaterial]}）
              {hud.heightLimited ? " ／ これ以上高く建てられません（上限40段）" : ""}
              {hud.buildPending ? " ／ 障害物あり（未完成）" : ""}
              {hud.buildBlockReason && hud.buildBlockReason !== "height" && !hud.editing
                ? ` ／ ${PLACE_BLOCK_REASON_LABELS[hud.buildBlockReason]}`
                : ""}
              {hud.editing ? " ／ エディット中" : ""}
              {preEditOpen ? " ／ プリエディット中" : ""}
            </div>
          )}

          {/* エディットグリッド（2026-12-07 Team C）：編集中のピースの
              3x3 タイル（屋根は 2x2 コーナー）を表示する。開いているタイルは
              金色、選択中のタイルは水色、狙っているタイルは白枠。 */}
          {hud.editing && hud.editPieceType && (
            <div data-testid="fortnite-edit-grid" style={{ position: "absolute", left: "50%", bottom: 140, transform: "translateX(-50%)", display: "grid", gridTemplateColumns: `repeat(${hud.editPieceType === "roof" ? 2 : 3}, 34px)`, gap: 4, background: "rgba(0,0,0,0.55)", padding: 6, borderRadius: 8 }}>
              {(hud.editPieceType === "roof" ? [0, 1, 2, 3] : [0, 1, 2, 3, 4, 5, 6, 7, 8]).map((tile) => {
                const open = hud.editOpenTiles.includes(tile);
                const selected = hud.editSelectedTiles.includes(tile);
                const aimed = hud.editingTile === tile;
                return (
                  <div
                    key={tile}
                    data-testid={`fortnite-edit-grid-tile-${tile}`}
                    data-open={open ? "1" : "0"}
                    data-selected={selected ? "1" : "0"}
                    data-aimed={aimed ? "1" : "0"}
                    style={{
                      width: 34,
                      height: 34,
                      borderRadius: 4,
                      border: aimed ? "2px solid #fff" : selected ? "2px solid #4fc3f7" : "2px solid rgba(255,255,255,0.5)",
                      background: selected
                        ? "rgba(79,195,247,0.55)"
                        : open
                          ? "rgba(255,213,79,0.25)"
                          : "rgba(255,255,255,0.08)",
                    }}
                  />
                );
              })}
            </div>
          )}

          {/* K-13 プリエディットグリッド：置く前のブループリントの 3x3 タイル
              （屋根は 2x2 コーナー）。タイルをクリック／Digit1〜9で選択し、
              確定ボタン・Gキー・左クリックでエンジンへ送る。取消は送らない。 */}
          {hud.buildMode && preEditOpen && !hud.editing && (
            <div data-testid="fortnite-preedit-grid" style={{ position: "absolute", left: "50%", bottom: 140, transform: "translateX(-50%)", display: "flex", flexDirection: "column", alignItems: "center", gap: 6, background: "rgba(0,0,0,0.55)", padding: 8, borderRadius: 8 }}>
              <div style={{ fontSize: 13, fontWeight: 800, color: "#fff" }}>プリエディット：{PIECE_LABELS[hud.selectedPiece]}</div>
              <div style={{ display: "grid", gridTemplateColumns: `repeat(${hud.selectedPiece === "roof" ? 2 : 3}, 34px)`, gap: 4 }}>
                {(hud.selectedPiece === "roof" ? [0, 1, 2, 3] : [0, 1, 2, 3, 4, 5, 6, 7, 8]).map((tile) => {
                  const selected = preEditTiles.includes(tile);
                  return (
                    <div
                      key={tile}
                      data-testid={`fortnite-preedit-grid-tile-${tile}`}
                      data-selected={selected ? "1" : "0"}
                      onMouseDown={(e) => e.stopPropagation()}
                      onClick={(e) => { e.stopPropagation(); togglePreEditTile(tile); }}
                      style={{
                        width: 34,
                        height: 34,
                        borderRadius: 4,
                        border: selected ? "2px solid #4fc3f7" : "2px solid rgba(255,255,255,0.5)",
                        background: selected ? "rgba(79,195,247,0.55)" : "rgba(255,255,255,0.08)",
                        cursor: "pointer",
                      }}
                    />
                  );
                })}
              </div>
              <div style={{ display: "flex", gap: 6 }}>
                <button type="button" data-testid="fortnite-preedit-confirm" onClick={() => confirmPreEdit()} style={{ padding: "4px 14px", borderRadius: 999, border: "none", background: "#4fc3f7", color: "#222", fontSize: 13, fontWeight: 800, cursor: "pointer" }}>確定</button>
                <button type="button" data-testid="fortnite-preedit-cancel" onClick={() => closePreEdit()} style={{ padding: "4px 14px", borderRadius: 999, border: "1px solid rgba(255,255,255,0.5)", background: "transparent", color: "#fff", fontSize: 13, fontWeight: 700, cursor: "pointer" }}>取消</button>
              </div>
            </div>
          )}

          {/* ビクトリークラウンが近くに落ちている（C-54・v44.00。拾得は自動・2.5m以内・即全回復）。 */}
          {hud.nearCrown && (
            <div data-testid="fortnite-crown-near" style={{ position: "absolute", left: "50%", bottom: 130, transform: "translateX(-50%)", background: "rgba(120,85,0,0.85)", color: "#ffd54f", borderRadius: 10, padding: "8px 16px", fontSize: 14, fontWeight: 700, textAlign: "center" }}>
              👑 ビクトリークラウンが近くにある！近づくと体力・シールドが全回復する（60秒で消える）
            </div>
          )}

          {/* クリエの一時メッセージ（上限到達・保存・読込など） */}
          {creativeToast && (
            <div data-testid="fortnite-creative-toast" style={{ position: "absolute", left: "50%", bottom: 130, transform: "translateX(-50%)", background: "rgba(0,0,0,0.75)", color: "#fff", borderRadius: 10, padding: "8px 16px", fontSize: 14, textAlign: "center" }}>
              {creativeToast}
            </div>
          )}

          {/* 操作ヒント（2026-11-26 Team A）。試合開始から約6秒で自動で消え、
              「？」ボタン／Hキー（回復に割り当てられていない場合）で再表示。
              E-04：試合中は短縮版の文言にし、✕ボタンでも閉じられる。 */}
          <FortniteControlsHint
            visible={hintVisible}
            text={controlsTextShort(settings, hud.mode)}
            inLobby={false}
            hKeyAvailable={primaryCode(settings.keys, "heal") !== "KeyH"}
            onShowHint={showHint}
            onHideHint={() => setHintVisible(false)}
          />

          {/* バス降下中の表示（L-46補足：ワンピース販売終了後は標準バス表示。
              ゴーイングメリー号の文言は販売期間中だけ）。 */}
          {screen === "bus" && (
            <div data-testid="fortnite-bus-screen" style={{ position: "absolute", left: "50%", top: "38%", transform: "translateX(-50%)", background: "rgba(0,0,0,0.65)", color: "#fff", borderRadius: 12, padding: "14px 26px", fontSize: 20, fontWeight: 800, textAlign: "center" }}>
              {isOnePieceSaleActive() ? (
                <>
                  🏴‍☠️ ゴーイングメリー号 飛行中…<br />
                  <span style={{ fontSize: 13, fontWeight: 700, color: "#ffd54f" }}>ワンピースコラボ：バトルバスがゴーイングメリー号に！</span><br />
                </>
              ) : (
                <>
                  🚌 バトルバス 飛行中…<br />
                </>
              )}
              <span style={{ fontSize: 15, fontWeight: 600 }}>{keyLabelForBinding(settings.keys.jump)}キーで降下（グライダー展開）</span><br />
              <span style={{ fontSize: 13, fontWeight: 600, color: "#ffd54f" }}>{keyLabelForBinding(settings.keys.emote)}キーでドライバーに感謝（1回だけ）</span>
              {busThanks && (
                <div data-testid="fortnite-bus-thanks" style={{ fontSize: 15, fontWeight: 800, color: "#ffd54f", marginTop: 8 }}>
                  {busThanks}
                </div>
              )}
              {!pointerLocked && !touchMode && (
                <div style={{ fontSize: 13, fontWeight: 400, marginTop: 6 }}>
                  {lockFailed
                    ? "マウス視点の取得に失敗しました。少し待ってから画面をクリックしてください"
                    : "画面をクリックするとマウス視点になります"}
                </div>
              )}
            </div>
          )}

          {/* スカイダイビング中のグライダーヒント（チケット2）：自動展開までの
              高度と手動展開キーを出す。グライダーは地面の 100m 上で必ず自動で
              開く（屋根は最大で地形＋10m弱のため屋根に激突する前に開く）ので、
              「降りたら即死する」という誤解を防ぐために明示する。 */}
          {screen === "playing" && hud.skydiving && (
            <div data-testid="fortnite-skydive-hint" style={{ position: "absolute", left: "50%", top: "30%", transform: "translateX(-50%)", background: "rgba(0,0,0,0.65)", color: "#fff", borderRadius: 12, padding: "12px 22px", fontSize: 17, fontWeight: 800, textAlign: "center", pointerEvents: "none" }}>
              グライダー自動展開まで あと約{Math.max(0, Math.ceil(hud.skydivingHeight - 100))}m<br />
              <span style={{ fontSize: 14, fontWeight: 600 }}>{keyLabelForBinding(settings.keys.jump)}キーですぐ開く（地面の100m上で自動で開くので落下死しない）</span>
            </div>
          )}

          {/* マウス視点が外れているときの再ロック案内（2026-11-26 マウスC）。
              オンライン 1v1 では Esc でロックが外れてもポーズしないため、
              playing 中にロック無しになることがある。その場合ここで案内する。
              エモートホイール／インベントリを開いている間は意図的に外している
              ので出さない。pointerEvents:none でクリックを邪魔しない
              （クリック自体が onMouseDown の再ロックになる）。 */}
          {/* 再ロック案内（A-17 (3)）：ロックが外れてから4秒だけ小さく出す。
              従来は外れている間ずっと中央上部（top 24%・15px・太字）に出続けていた。
              判定は fortniteControlsHint.ts の resolveRelockHintVisible。 */}
          {resolveRelockHintVisible({
            screen,
            pointerLocked,
            touchMode,
            emoteWheelOpen,
            inventoryOpen,
            msSinceUnlock: performance.now() - pointerUnlockedAtRef.current,
            cursorMode: cursorModeOpen,
          }) && (
            <div
              data-testid="fortnite-relock-hint"
              style={{ position: "absolute", left: "50%", top: "18%", transform: "translateX(-50%)", background: "rgba(0,0,0,0.55)", color: "#fff", borderRadius: 8, padding: "6px 12px", fontSize: 13, fontWeight: 600, textAlign: "center", pointerEvents: "none" }}
            >
              {lockFailed
                ? "マウス視点の取得に失敗しました。少し待ってから画面をクリックしてください"
                : "画面をクリックするとマウス視点になります"}
            </div>
          )}
          {/* M-39：カーソルモード中の案内チップ。視点は固定されており、
              左Altをもう一度押すか画面（キャンバス）をクリックすると
              視点に戻る。pointerEvents:none で HUD のクリックを邪魔しない。 */}
          {cursorModeOpen && (screen === "playing" || screen === "bus") && (
            <div
              data-testid="fortnite-cursor-mode-hint"
              style={{ position: "absolute", left: "50%", top: "18%", transform: "translateX(-50%)", background: "rgba(0,0,0,0.55)", color: "#fff", borderRadius: 8, padding: "6px 12px", fontSize: 13, fontWeight: 600, textAlign: "center", pointerEvents: "none" }}
            >
              カーソルモード中 — {keyLabelForBinding(settings.keys.cursorMode)}でもう一度押すか画面をクリックすると視点に戻ります
            </div>
          )}
        </div>
      )}

      {/* ===== タッチ操作UI（1102 #1。初回タッチで表示）===== */}
      {inGame && touchMode && (
        <div data-testid="fortnite-touch-ui" style={{ position: "absolute", inset: 0, zIndex: 6, pointerEvents: "none" }}>
          {/* 仮想ジョイスティック（左下） */}
          <div
            data-testid="fortnite-touch-stick"
            onTouchStart={onStickStart}
            onTouchMove={onStickMove}
            onTouchEnd={onStickEnd}
            onTouchCancel={onStickEnd}
            style={{ position: "absolute", left: 16, bottom: 150, width: 140, height: 140, borderRadius: "50%", background: "rgba(255,255,255,0.12)", border: "2px solid rgba(255,255,255,0.4)", pointerEvents: "auto", touchAction: "none" }}
          >
            <div
              style={{
                position: "absolute",
                left: `calc(50% + ${stickKnob.x}px - 28px)`,
                top: `calc(50% + ${stickKnob.y}px - 28px)`,
                width: 56,
                height: 56,
                borderRadius: "50%",
                background: "rgba(255,255,255,0.45)",
              }}
            />
          </div>
          {/* 発射（長押し）。建築モード中は設置ボタンになる（2026-12-07 Team C：
              旧版はタッチの発射が buildHeldRef を立てず、建築モードでは何も
              置けなかった。ターボ建築は buildHeldRef を見るためここで立てる）。 */}
          <div
            data-testid="fortnite-touch-fire"
            onTouchStart={(e) => { e.stopPropagation(); firingRef.current = true; touchFireRef.current = true; if (stateRef.current?.player.buildMode) buildHeldRef.current = true; }}
            onTouchEnd={(e) => { e.stopPropagation(); firingRef.current = false; touchFireRef.current = false; buildHeldRef.current = false; }}
            onTouchCancel={(e) => { e.stopPropagation(); firingRef.current = false; touchFireRef.current = false; buildHeldRef.current = false; }}
            style={touchBtnStyle(76, 18, 196)}
          >
            発射
          </div>
          {/* ジャンプ（長押し） */}
          <div
            data-testid="fortnite-touch-jump"
            onTouchStart={(e) => { e.stopPropagation(); touchJumpRef.current = true; }}
            onTouchEnd={(e) => { e.stopPropagation(); touchJumpRef.current = false; }}
            onTouchCancel={(e) => { e.stopPropagation(); touchJumpRef.current = false; }}
            style={touchBtnStyle(60, 112, 200)}
          >
            ジャンプ
          </div>
          {/* ダッシュ（M-40。方式が replace＝スティックだけのときは出さない） */}
          {settings.touchSprintMode !== "replace" && (
            <div
              data-testid="fortnite-touch-sprint"
              onTouchStart={(e) => { e.stopPropagation(); touchSprintButtonRef.current = true; }}
              onTouchEnd={(e) => { e.stopPropagation(); touchSprintButtonRef.current = false; }}
              onTouchCancel={(e) => { e.stopPropagation(); touchSprintButtonRef.current = false; }}
              style={touchBtnStyle(56, 262, 300)}
            >
              ダッシュ
            </div>
          )}
          {/* 照準（2102 #2。トグル方式はタップで反転、ホールド方式は押している間だけ） */}
          <div
            data-testid="fortnite-touch-aim"
            onTouchStart={(e) => { e.stopPropagation(); if (settings.toggleTargeting) aimingRef.current = !aimingRef.current; else aimingRef.current = true; touchAimRef.current = aimingRef.current; }}
            onTouchEnd={(e) => { e.stopPropagation(); if (!settings.toggleTargeting) { aimingRef.current = false; touchAimRef.current = false; } }}
            onTouchCancel={(e) => { e.stopPropagation(); if (!settings.toggleTargeting) { aimingRef.current = false; touchAimRef.current = false; } }}
            style={touchBtnStyle(60, 18, 290)}
          >
            照準
          </div>
          {/* しゃがみ（2102 #2。トグル方式はタップで切替、ホールド方式は押している間だけ） */}
          <div
            data-testid="fortnite-touch-crouch"
            onTouchStart={(e) => { e.stopPropagation(); touchCrouchHeldRef.current = true; if (settings.toggleCrouch) pulsesRef.current.crouchToggle = true; }}
            onTouchEnd={(e) => { e.stopPropagation(); touchCrouchHeldRef.current = false; }}
            onTouchCancel={(e) => { e.stopPropagation(); touchCrouchHeldRef.current = false; }}
            style={touchBtnStyle(60, 96, 292)}
          >
            しゃがみ
          </div>
          {/* リロード */}
          <div
            data-testid="fortnite-touch-reload"
            onTouchStart={(e) => { e.stopPropagation(); pulsesRef.current.reload = true; }}
            style={touchBtnStyle(52, 178, 292)}
          >
            リロード
          </div>
          {/* 使う（E-06 第1段階。Eキー相当：タップで武器拾得パルス＋長押しで
              宝箱・蘇生・リブートのインタラクト。ジャンプボタンの右隣）。 */}
          <div
            data-testid="fortnite-touch-interact"
            onTouchStart={(e) => { e.stopPropagation(); touchInteractHeldRef.current = true; pulsesRef.current.pickupWeapon = true; }}
            onTouchEnd={(e) => { e.stopPropagation(); touchInteractHeldRef.current = false; }}
            onTouchCancel={(e) => { e.stopPropagation(); touchInteractHeldRef.current = false; }}
            style={touchBtnStyle(60, 190, 200)}
          >
            使う
          </div>
          {/* 建築モード切替（E-06 第1段階。Qキー／ゲームパッドと同じ toggleBuild
              パルス。ゼロビルドでは建築がないため出さない）。 */}
          {hud.mode !== "zeroBuild" && (
            <div
              data-testid="fortnite-touch-build"
              onTouchStart={(e) => { e.stopPropagation(); pulsesRef.current.toggleBuild = true; }}
              style={touchBtnStyle(56, 18, 380)}
            >
              建築
            </div>
          )}
          {/* 建築モード中のタッチボタン列（2026-12-07 Team C。旧版は建築
              モード切替ボタンだけで、ピース選択・素材切替・エディット・回転が
              タッチから一切できなかった）。 */}
          {hud.buildMode && (
            <>
              {PIECE_KEYS.map((k, i) => (
                <div
                  key={k}
                  data-testid={`fortnite-touch-build-${k}`}
                  onTouchStart={(e) => { e.stopPropagation(); pulsesRef.current.buildPiece = k; }}
                  style={{
                    ...touchBtnStyle(48, 18 + i * 56, 440),
                    background: hud.selectedPiece === k ? "rgba(79,195,247,0.45)" : "rgba(255,255,255,0.18)",
                  }}
                >
                  {PIECE_LABELS[k]}
                </div>
              ))}
              <div
                data-testid="fortnite-touch-build-material"
                onTouchStart={(e) => {
                  e.stopPropagation();
                  const p = stateRef.current?.player;
                  const idx = MATERIAL_KEYS.indexOf(p?.selectedMaterial ?? "wood");
                  pulsesRef.current.buildMaterial = MATERIAL_KEYS[(idx + 1) % MATERIAL_KEYS.length];
                }}
                style={touchBtnStyle(48, 242, 440)}
              >
                素材
              </div>
              <div
                data-testid="fortnite-touch-build-edit"
                onTouchStart={(e) => { e.stopPropagation(); pulsesRef.current.toggleEdit = true; }}
                style={touchBtnStyle(48, 298, 440)}
              >
                編集
              </div>
              {!settings.disablePreEdit && (
                <div
                  data-testid="fortnite-touch-preedit"
                  onTouchStart={(e) => {
                    e.stopPropagation();
                    if (preEditOpenRef.current) confirmPreEdit();
                    else openPreEdit();
                  }}
                  style={touchBtnStyle(48, 354, 496)}
                >
                  {preEditOpen ? "確定" : "プリ編"}
                </div>
              )}
              <div
                data-testid="fortnite-touch-build-rotate"
                onTouchStart={(e) => { e.stopPropagation(); pulsesRef.current.rotateBuild = true; }}
                style={touchBtnStyle(48, 354, 440)}
              >
                回転
              </div>
            </>
          )}
          {/* エディット中のタッチボタン（2026-12-07 Team C。確定・取消）。 */}
          {hud.editing && (
            <>
              <div
                data-testid="fortnite-touch-edit-confirm"
                onTouchStart={(e) => { e.stopPropagation(); pulsesRef.current.confirmEdit = true; }}
                style={touchBtnStyle(56, 18, 510)}
              >
                確定
              </div>
              <div
                data-testid="fortnite-touch-edit-cancel"
                onTouchStart={(e) => {
                  e.stopPropagation();
                  const st = stateRef.current;
                  if (st) resetEdit(st, st.player);
                }}
                style={touchBtnStyle(56, 82, 510)}
              >
                取消
              </div>
            </>
          )}
        </div>
      )}

      {/* ===== エモートホイール（Bキー。#1/#2。2330 #7：勝利画面でも開ける） ===== */}
      {(screen === "playing" || screen === "victory") && emoteWheelOpen && (
        <div
          data-testid="fortnite-emote-wheel"
          style={{ position: "absolute", inset: 0, zIndex: 8, display: "flex", alignItems: "center", justifyContent: "center", background: "rgba(0,0,0,0.45)", pointerEvents: "auto" }}
        >
          <div style={{ background: "#14202e", borderRadius: 16, border: "1px solid rgba(255,255,255,0.3)", padding: 18, width: "min(460px, 92%)", maxHeight: "92%", overflowY: "auto", overscrollBehavior: "contain", touchAction: "pan-y" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <div style={{ fontSize: 17, fontWeight: 900, color: "#fff" }}>エモートホイール</div>
              <button
                type="button"
                onClick={closeEmoteWheel}
                style={{ fontSize: 13, padding: "6px 14px", borderRadius: 999, border: "1px solid rgba(255,255,255,0.5)", background: "transparent", color: "#fff", cursor: "pointer" }}
              >
                閉じる（Esc）
              </button>
            </div>
            <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
              <button
                type="button"
                data-testid="fortnite-emote-wheel-page-1"
                onClick={() => {
                  emoteWheelPageRef.current = 0;
                  setEmoteWheelPageState(0);
                }}
                style={{ flex: 1, padding: "6px 8px", borderRadius: 8, border: emoteWheelPage === 0 ? "2px solid #ffd54f" : "1px solid rgba(255,255,255,0.4)", background: emoteWheelPage === 0 ? "rgba(255,213,79,0.25)" : "transparent", color: "#fff", fontSize: 13, fontWeight: 700, cursor: "pointer" }}
              >
                第1ホイール
              </button>
              <button
                type="button"
                data-testid="fortnite-emote-wheel-page-2"
                onClick={() => {
                  emoteWheelPageRef.current = 1;
                  setEmoteWheelPageState(1);
                }}
                style={{ flex: 1, padding: "6px 8px", borderRadius: 8, border: emoteWheelPage === 1 ? "2px solid #ffd54f" : "1px solid rgba(255,255,255,0.4)", background: emoteWheelPage === 1 ? "rgba(255,213,79,0.25)" : "transparent", color: "#fff", fontSize: 13, fontWeight: 700, cursor: "pointer" }}
              >
                ★ お気に入り（第2ホイール）
              </button>
            </div>
            <div style={{ fontSize: 12, color: "rgba(255,255,255,0.7)", marginTop: 8, lineHeight: 1.6 }}>
              1〜8キーまたはクリックでエモートを使う。Bキーでもう一度押すと閉じる。
              パッド：十字キー下長押しで開く、左右で選択、Aで決定、Bで閉じる。
              {emoteWheelPage === 0
                ? "トラバーサルエモート（コンガ）は踊りながら移動できます。枠の内容はロッカーで変えられます。"
                : "お気に入り（ロッカーで★を付けたエモート）だけが並びます。空き枠はロッカーで★を付けて埋められます。"}
              下のボタンでスプレー・エモーティコン・トイも使えます（スプレーはYキーでも使えます）。
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 8, marginTop: 12 }}>
              {emoteWheelDefs.map((def, i) => (
                <button
                  key={i}
                  type="button"
                  data-testid={`fortnite-emote-slot-${i + 1}`}
                  onClick={() => {
                    if (!def) return;
                    closeEmoteWheel();
                    startEmote(def.id);
                  }}
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    gap: 2,
                    padding: "10px 4px",
                    borderRadius: 10,
                    // K-77：パッドで選んでいる枠を金枠で光らせる。
                    border:
                      emoteWheelPadIndex === i
                        ? "2px solid #ffd54f"
                        : "1px solid rgba(255,255,255,0.35)",
                    background:
                      emoteWheelPadIndex === i
                        ? "rgba(255,213,79,0.25)"
                        : "rgba(255,255,255,0.08)",
                    color: "#fff",
                    cursor: def ? "pointer" : "default",
                  }}
                >
                  <span style={{ fontSize: 26 }}>{def ? (EMOTE_ICONS[def.motion] ?? "✨") : "—"}</span>
                  <span style={{ fontSize: 12, fontWeight: 700 }}>{def?.name ?? "—"}</span>
                  <span style={{ fontSize: 11, color: "rgba(255,255,255,0.6)" }}>
                    {i + 1}キー
                    {emoteWheelPage === 0
                      ? i === 6
                        ? "（ビルトイン）"
                        : i === 7
                          ? "（ミミック）"
                          : def?.traversal
                            ? "（トラバーサル）"
                            : ""
                      : "（お気に入り）"}
                  </span>
                </button>
              ))}
            </div>
            {/* ホイールの付随枠（2330 #3/#5/#6）：スプレー・エモーティコン・トイ。
                エモート8枠とは別枠。スプレーはYキーでも使える（既存操作は残す）。 */}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8, marginTop: 10 }}>
              <button
                type="button"
                data-testid="fortnite-wheel-spray"
                disabled={!wheelSprayDef}
                onClick={() => {
                  if (!wheelSprayDef) return;
                  closeEmoteWheel();
                  trySpray();
                }}
                style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 2, padding: "10px 4px", borderRadius: 10, border: "1px solid rgba(255,255,255,0.35)", background: "rgba(255,255,255,0.08)", color: "#fff", cursor: wheelSprayDef ? "pointer" : "default" }}
              >
                <span style={{ fontSize: 26 }}>🎨</span>
                <span style={{ fontSize: 12, fontWeight: 700 }}>スプレー</span>
                <span style={{ fontSize: 11, color: "rgba(255,255,255,0.6)" }}>{wheelSprayDef?.name ?? "—"}</span>
              </button>
              <button
                type="button"
                data-testid="fortnite-wheel-emoticon"
                disabled={!wheelEmoticonDef}
                onClick={() => {
                  if (!wheelEmoticonDef) return;
                  closeEmoteWheel();
                  showEmoticon();
                }}
                style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 2, padding: "10px 4px", borderRadius: 10, border: "1px solid rgba(255,255,255,0.35)", background: "rgba(255,255,255,0.08)", color: "#fff", cursor: wheelEmoticonDef ? "pointer" : "default" }}
              >
                <span style={{ fontSize: 26 }}>{wheelEmoticonDef?.icon ?? "😀"}</span>
                <span style={{ fontSize: 12, fontWeight: 700 }}>エモーティコン</span>
                <span style={{ fontSize: 11, color: "rgba(255,255,255,0.6)" }}>{wheelEmoticonDef?.name ?? "—"}</span>
              </button>
              <button
                type="button"
                data-testid="fortnite-wheel-toy"
                disabled={!wheelToyDef}
                onClick={() => {
                  if (!wheelToyDef) return;
                  closeEmoteWheel();
                  throwToy();
                }}
                style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 2, padding: "10px 4px", borderRadius: 10, border: "1px solid rgba(255,255,255,0.35)", background: "rgba(255,255,255,0.08)", color: "#fff", cursor: wheelToyDef ? "pointer" : "default" }}
              >
                <span style={{ fontSize: 26 }}>{wheelToyDef?.icon ?? "🏀"}</span>
                <span style={{ fontSize: 12, fontWeight: 700 }}>トイを投げる</span>
                <span style={{ fontSize: 11, color: "rgba(255,255,255,0.6)" }}>{wheelToyDef?.name ?? "—"}</span>
              </button>
            </div>
            <button
              type="button"
              data-testid="fortnite-emote-mimic"
              disabled={!mimicTarget || !canMimic(getOwnedEmoteIds(), mimicTarget.emoteId)}
              onClick={() => {
                if (!mimicTarget || !canMimic(getOwnedEmoteIds(), mimicTarget.emoteId)) return;
                closeEmoteWheel();
                startEmote(mimicTarget.emoteId, mimicTarget.startedAt);
              }}
              style={{
                width: "100%",
                marginTop: 10,
                padding: "9px 8px",
                borderRadius: 10,
                border: "1px solid rgba(255,255,255,0.35)",
                background: mimicTarget ? "rgba(255,213,79,0.25)" : "rgba(255,255,255,0.05)",
                color: "#fff",
                fontSize: 13,
                fontWeight: 700,
                cursor: mimicTarget ? "pointer" : "default",
              }}
            >
              {mimicTarget
                ? `🪞 ミミック（9キー）：${mimicTarget.bot.name}の「${getEmoteById(mimicTarget.emoteId)?.name ?? mimicTarget.emoteId}」を真似る`
                : "🪞 ミミック（9キー）：近くで踊っている人がいません"}
            </button>
          </div>
        </div>
      )}

      {/* ===== ポーズ画面 ===== */}
      {/* インベントリ画面（1502項目8。Tab／Iで開く。スロット一覧・並べ替え・ドロップ） */}
      {screen === "playing" && inventoryOpen && (
        <div data-testid="fortnite-inventory" style={{ position: "absolute", left: "50%", top: "50%", transform: "translate(-50%, -50%)", width: 520, maxWidth: "92%", background: "rgba(10,16,28,0.95)", color: "#fff", borderRadius: 14, padding: 18, zIndex: 30, boxShadow: "0 8px 40px rgba(0,0,0,0.6)" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <div style={{ fontSize: 18, fontWeight: 800 }}>インベントリ</div>
            <button type="button" onClick={toggleInventory} style={{ background: "rgba(255,255,255,0.15)", color: "#fff", border: "1px solid rgba(255,255,255,0.35)", borderRadius: 8, padding: "4px 12px", cursor: "pointer" }}>閉じる（Tab／I）</button>
          </div>
          <div style={{ fontSize: 12, color: "rgba(255,255,255,0.75)", marginTop: 6, lineHeight: 1.6 }}>
            スロットを1回クリックで選択、もう1回クリックで2つのスロットを入れ替えます（ドラッグ＆ドロップでも入れ替えられます）。「ドロップ」でその武器を地面に落とせます（{keyLabelForBinding(settings.keys.dropWeapon)}キーでも今の武器を落とせます）。
          </div>
          <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
            {hud.slots.map((slot, i) => {
              const disp = slot ? slotDisplay(slot.defId) : null;
              const selected = inventorySelected === i;
              const isCurrent = i === hud.currentSlot;
              return (
                <div key={i} style={{ flex: 1 }}>
                  <button
                    type="button"
                    data-testid={`fortnite-inventory-slot-${i}`}
                    onClick={() => handleInventorySlotClick(i)}
                    // C-8：ドラッグ＆ドロップでの並べ替え。ドラッグ元の
                    // インデックスを ref に保持し、ドロップ先で moveWeaponSlot
                    // を呼ぶ。従来のクリック2回方式は残して併用可。
                    draggable
                    onDragStart={(e) => {
                      dragSlotRef.current = i;
                      e.dataTransfer.effectAllowed = "move";
                      try {
                        e.dataTransfer.setData("text/plain", String(i));
                      } catch {
                        // setData が使えなくても ref で並べ替えできる
                      }
                    }}
                    onDragOver={(e) => {
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "move";
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      const from = dragSlotRef.current;
                      dragSlotRef.current = null;
                      if (from === null || from === i) return;
                      const st = stateRef.current;
                      if (st) moveWeaponSlot(st.player, from, i);
                      setInventorySelected(null);
                    }}
                    onDragEnd={() => {
                      dragSlotRef.current = null;
                    }}
                    style={{
                      width: "100%",
                      minHeight: 86,
                      borderRadius: 10,
                      border: `2px solid ${selected ? "#ffd54f" : isCurrent ? "#4caf50" : disp ? RARITY_COLORS[disp.rarity as keyof typeof RARITY_COLORS] ?? "rgba(255,255,255,0.35)" : "rgba(255,255,255,0.35)"}`,
                      background: selected ? "rgba(255,213,79,0.25)" : "rgba(255,255,255,0.08)",
                      color: "#fff",
                      fontSize: 12,
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 2,
                      cursor: "pointer",
                      padding: 6,
                    }}
                  >
                    <span style={{ fontWeight: 800 }}>{i + 1}</span>
                    <span>{disp ? disp.name : "—"}</span>
                    <span>{slot ? `${slot.ammoInMag}発` : ""}</span>
                    <span style={{ fontSize: 11, color: "rgba(255,255,255,0.7)" }}>{isCurrent ? "装備中" : ""}{selected ? "選択中" : ""}</span>
                  </button>
                  <button
                    type="button"
                    data-testid={`fortnite-inventory-drop-${i}`}
                    disabled={!slot}
                    onClick={() => handleInventoryDrop(i)}
                    style={{
                      width: "100%",
                      marginTop: 6,
                      borderRadius: 8,
                      border: "1px solid rgba(255,255,255,0.35)",
                      background: slot ? "rgba(229,57,53,0.7)" : "rgba(255,255,255,0.08)",
                      color: "#fff",
                      fontSize: 12,
                      padding: "4px 0",
                      cursor: slot ? "pointer" : "default",
                      opacity: slot ? 1 : 0.5,
                    }}
                  >
                    ドロップ
                  </button>
                </div>
              );
            })}
          </div>
          {/* 武器の仕様（2026-12-18）。選択中のスロット（未選択なら装備中）の
              ダメージ・ヘッドショット倍率・連射速度・装填などを表示する。 */}
          {(() => {
            const idx = inventorySelected !== null ? inventorySelected : hud.currentSlot;
            const slot = hud.slots[idx];
            if (!slot) return null;
            try {
              const def = getWeapon(slot.defId);
              const total = def.damage * (def.pellets ?? 1);
              const kindLabel = def.kind === "shotgun" ? "ショットガン" : def.kind === "smg" ? "SMG" : def.kind === "sniper" ? "スナイパー" : def.kind === "ar" ? "アサルトライフル" : def.kind === "pistol" ? "ピストル" : "武器";
              return (
                <div data-testid="fortnite-weapon-specs" style={{ marginTop: 12, borderRadius: 10, border: "1px solid rgba(255,255,255,0.2)", background: "rgba(255,255,255,0.05)", padding: "8px 10px", fontSize: 12, lineHeight: 1.7 }}>
                  <div style={{ fontWeight: 800 }}>{def.name} <span style={{ fontWeight: 600, color: "rgba(255,255,255,0.65)" }}>({kindLabel}・{def.rarity})</span></div>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 14px", color: "rgba(255,255,255,0.85)" }}>
                    <span>1発ダメージ: <b>{(def.pellets ?? 1) > 1 ? `${def.damage} × ${def.pellets} = ${total}` : def.damage}</b></span>
                    <span>ヘッドショット倍率: <b>×{def.headshotMult}</b></span>
                    <span>連射速度: <b>{def.fireRate} 発/秒</b></span>
                    <span>装填: <b>{def.reloadPerShell ? `${def.reloadPerShell}秒/発` : `${def.reloadTime}秒`}・マガジン${def.magSize}発</b></span>
                    <span>減衰なし射程: <b>{def.range}m</b></span>
                    <span>対建築: <b>{def.structureDamage ? `${def.structureDamage} / 弾` : "対人と同じ"}</b></span>
                  </div>
                </div>
              );
            } catch {
              return null;
            }
          })()}
          {/* 弾薬・素材（2026-11-26 C班 #5。30個ずつ／全量ドロップ） */}
          <div style={{ marginTop: 14 }}>
            <div style={{ fontSize: 14, fontWeight: 800, marginBottom: 4 }}>弾薬</div>
            {(["light", "medium", "heavy", "shells"] as AmmoType[]).map((t) => (
              <div key={t} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 13, padding: "4px 0", borderBottom: "1px solid rgba(255,255,255,0.1)" }}>
                <span>{AMMO_LABELS[t]}：{hud.ammo[t] ?? 0}</span>
                <span style={{ display: "flex", gap: 6 }}>
                  <button
                    type="button"
                    data-testid={`fortnite-inventory-drop-ammo-${t}`}
                    disabled={(hud.ammo[t] ?? 0) <= 0}
                    onClick={() => handleInventoryDropAmmo(t, false)}
                    style={{ borderRadius: 8, border: "1px solid rgba(255,255,255,0.35)", background: (hud.ammo[t] ?? 0) > 0 ? "rgba(229,57,53,0.7)" : "rgba(255,255,255,0.08)", color: "#fff", fontSize: 12, padding: "4px 10px", cursor: (hud.ammo[t] ?? 0) > 0 ? "pointer" : "default", opacity: (hud.ammo[t] ?? 0) > 0 ? 1 : 0.5 }}
                  >
                    30落とす
                  </button>
                  <button
                    type="button"
                    data-testid={`fortnite-inventory-drop-ammo-${t}-all`}
                    disabled={(hud.ammo[t] ?? 0) <= 0}
                    onClick={() => handleInventoryDropAmmo(t, true)}
                    style={{ borderRadius: 8, border: "1px solid rgba(255,255,255,0.35)", background: (hud.ammo[t] ?? 0) > 0 ? "rgba(229,57,53,0.7)" : "rgba(255,255,255,0.08)", color: "#fff", fontSize: 12, padding: "4px 10px", cursor: (hud.ammo[t] ?? 0) > 0 ? "pointer" : "default", opacity: (hud.ammo[t] ?? 0) > 0 ? 1 : 0.5 }}
                  >
                    全て落とす
                  </button>
                </span>
              </div>
            ))}
            <div style={{ fontSize: 14, fontWeight: 800, margin: "10px 0 4px" }}>素材</div>
            {(["wood", "brick", "metal"] as BuildMaterial[]).map((m) => (
              <div key={m} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 13, padding: "4px 0", borderBottom: "1px solid rgba(255,255,255,0.1)" }}>
                <span>{MATERIAL_LABELS[m]}：{hud.materials[m] ?? 0}</span>
                <span style={{ display: "flex", gap: 6 }}>
                  <button
                    type="button"
                    data-testid={`fortnite-inventory-drop-material-${m}`}
                    disabled={(hud.materials[m] ?? 0) <= 0}
                    onClick={() => handleInventoryDropMaterial(m, false)}
                    style={{ borderRadius: 8, border: "1px solid rgba(255,255,255,0.35)", background: (hud.materials[m] ?? 0) > 0 ? "rgba(229,57,53,0.7)" : "rgba(255,255,255,0.08)", color: "#fff", fontSize: 12, padding: "4px 10px", cursor: (hud.materials[m] ?? 0) > 0 ? "pointer" : "default", opacity: (hud.materials[m] ?? 0) > 0 ? 1 : 0.5 }}
                  >
                    30落とす
                  </button>
                  <button
                    type="button"
                    data-testid={`fortnite-inventory-drop-material-${m}-all`}
                    disabled={(hud.materials[m] ?? 0) <= 0}
                    onClick={() => handleInventoryDropMaterial(m, true)}
                    style={{ borderRadius: 8, border: "1px solid rgba(255,255,255,0.35)", background: (hud.materials[m] ?? 0) > 0 ? "rgba(229,57,53,0.7)" : "rgba(255,255,255,0.08)", color: "#fff", fontSize: 12, padding: "4px 10px", cursor: (hud.materials[m] ?? 0) > 0 ? "pointer" : "default", opacity: (hud.materials[m] ?? 0) > 0 ? 1 : 0.5 }}
                  >
                    全て落とす
                  </button>
                </span>
              </div>
            ))}
            {/* 回復（C-7。HEALS の4種を一覧表示し、「1個落とす」「全て落とす」ボタンを付ける。
                弾薬・素材の欄と同じ並び。回復が 0 の行のボタンは disabled。
                dropHeal がまだ無いビルド（Team C 実装中）では全行 disabled）。 */}
            <div style={{ fontSize: 14, fontWeight: 800, margin: "10px 0 4px" }}>回復</div>
            {HEALS.map((h) => (
              <div key={h.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 13, padding: "4px 0", borderBottom: "1px solid rgba(255,255,255,0.1)" }}>
                <span>{h.name}：{hud.heals[h.id] ?? 0}</span>
                <span style={{ display: "flex", gap: 6 }}>
                  <button
                    type="button"
                    data-testid={`fortnite-inventory-drop-heal-${h.id}`}
                    disabled={(hud.heals[h.id] ?? 0) <= 0 || !dropHealAvailable}
                    onClick={() => handleInventoryDropHeal(h.id, false)}
                    style={{ borderRadius: 8, border: "1px solid rgba(255,255,255,0.35)", background: (hud.heals[h.id] ?? 0) > 0 && dropHealAvailable ? "rgba(229,57,53,0.7)" : "rgba(255,255,255,0.08)", color: "#fff", fontSize: 12, padding: "4px 10px", cursor: (hud.heals[h.id] ?? 0) > 0 && dropHealAvailable ? "pointer" : "default", opacity: (hud.heals[h.id] ?? 0) > 0 && dropHealAvailable ? 1 : 0.5 }}
                  >
                    1個落とす
                  </button>
                  <button
                    type="button"
                    data-testid={`fortnite-inventory-drop-heal-${h.id}-all`}
                    disabled={(hud.heals[h.id] ?? 0) <= 0 || !dropHealAvailable}
                    onClick={() => handleInventoryDropHeal(h.id, true)}
                    style={{ borderRadius: 8, border: "1px solid rgba(255,255,255,0.35)", background: (hud.heals[h.id] ?? 0) > 0 && dropHealAvailable ? "rgba(229,57,53,0.7)" : "rgba(255,255,255,0.08)", color: "#fff", fontSize: 12, padding: "4px 10px", cursor: (hud.heals[h.id] ?? 0) > 0 && dropHealAvailable ? "pointer" : "default", opacity: (hud.heals[h.id] ?? 0) > 0 && dropHealAvailable ? 1 : 0.5 }}
                  >
                    全て落とす
                  </button>
                </span>
              </div>
            ))}
          </div>
          <div style={{ fontSize: 12, color: "rgba(255,255,255,0.75)", marginTop: 10 }}>
            つるはしは6キーでいつでも持ち替えられます（専用スロット）。
          </div>
        </div>
      )}

      {screen === "paused" && (
        <div data-testid="fortnite-pause" style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "flex-start", gap: 14, background: "rgba(0,0,0,0.72)", color: "#fff", zIndex: 6, overflowY: "auto", overscrollBehavior: "contain", touchAction: "pan-y", padding: "16px 12px" }}>
          <div style={{ fontSize: 30, fontWeight: 900, marginTop: "auto" }}>ポーズ</div>
          <button onClick={resumeGame} style={{ fontSize: 17, fontWeight: 700, padding: "10px 30px", borderRadius: 999, border: "none", background: "#ffd54f", color: "#222", cursor: "pointer" }}>
            再開する
          </button>
          <button onClick={() => setMutedAll(!muted)} style={{ fontSize: 15, padding: "8px 22px", borderRadius: 999, border: "1px solid rgba(255,255,255,0.5)", background: "transparent", color: "#fff", cursor: "pointer" }}>
            音量： {muted ? "ミュート中" : "オン"}（{keyLabelForBinding(settings.keys.mute)}キーでも切替）
          </button>
          <button onClick={() => setSettingsOpen(true)} style={{ fontSize: 15, padding: "8px 22px", borderRadius: 999, border: "1px solid rgba(255,255,255,0.5)", background: "transparent", color: "#fff", cursor: "pointer" }}>
            設定（感度・キー変更）
          </button>
          {/* クリエ：島の設定・保存パネルを開く（未保存の変更があるときは目印を出す）。 */}
          {modeRef.current === "creative" && (
            <button onClick={() => setCreativePanelOpen(true)} style={{ fontSize: 15, padding: "8px 22px", borderRadius: 999, border: "1px solid #ffd54f", background: "rgba(255,213,79,0.2)", color: "#fff", cursor: "pointer" }}>
              島の設定・保存（クリエ）{creativeDirty ? " ●未保存あり" : ""}
            </button>
          )}
          <div style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 14 }}>
            画質：
            {(["low", "medium", "high"] as Quality[]).map((q) => (
              <button
                key={q}
                onClick={() => setQuality(q)}
                style={{ padding: "6px 14px", borderRadius: 999, border: quality === q ? "2px solid #ffd54f" : "1px solid rgba(255,255,255,0.4)", background: quality === q ? "rgba(255,213,79,0.25)" : "transparent", color: "#fff", cursor: "pointer" }}
              >
                {QUALITY_LABELS[q]}
              </button>
            ))}
          </div>
          <button onClick={quitToTitle} style={{ fontSize: 15, padding: "8px 22px", borderRadius: 999, border: "1px solid rgba(255,255,255,0.5)", background: "transparent", color: "#fff", cursor: "pointer", marginBottom: "auto" }}>
            ロビーに戻る（終了）
          </button>
        </div>
      )}

      {/* ===== クリエ：島の設定・保存パネル（My Island・簡易版） ===== */}
      {screen === "paused" && creativePanelOpen && modeRef.current === "creative" && (
        <div
          data-testid="fortnite-creative-panel"
          style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", alignItems: "center", gap: 12, background: "rgba(0,0,0,0.85)", color: "#fff", zIndex: 7, overflowY: "auto", overscrollBehavior: "contain", touchAction: "pan-y", padding: "20px 16px" }}
        >
          <div style={{ fontSize: 24, fontWeight: 900 }}>島の設定・保存（クリエ）</div>
          <div style={{ fontSize: 13, opacity: 0.75 }}>クリエで作ったものはBRに持ち込めません。保存はこのブラウザだけに残ります。</div>

          {/* 島設定 */}
          <div style={{ background: "rgba(255,255,255,0.08)", borderRadius: 10, padding: "12px 18px", width: "min(480px, 92%)", display: "flex", flexDirection: "column", gap: 10, fontSize: 15 }}>
            <div style={{ fontWeight: 800 }}>島の設定</div>
            <label style={{ display: "flex", gap: 8, alignItems: "center", cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={creativeSettings.fallDamage}
                onChange={(e) => updateCreativeSettings({ fallDamage: e.target.checked })}
              />
              落下ダメージ（オンのとき高い所から落ちるとダメージ。死ぬことはありません）
            </label>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              重力：
              {(["normal", "low", "high"] as const).map((g) => (
                <button
                  key={g}
                  type="button"
                  data-testid={`fortnite-creative-gravity-${g}`}
                  onClick={() => updateCreativeSettings({ gravity: g })}
                  style={{ padding: "6px 14px", borderRadius: 999, border: creativeSettings.gravity === g ? "2px solid #ffd54f" : "1px solid rgba(255,255,255,0.4)", background: creativeSettings.gravity === g ? "rgba(255,213,79,0.25)" : "transparent", color: "#fff", cursor: "pointer" }}
                >
                  {g === "normal" ? "通常" : g === "low" ? "低" : "高"}
                </button>
              ))}
            </div>
            <label style={{ display: "flex", gap: 8, alignItems: "center", cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={creativeSettings.fly}
                onChange={(e) => updateCreativeSettings({ fly: e.target.checked })}
              />
              飛行（Space二回押しで飛ぶ。オフのときは飛べません）
            </label>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              時間制限：
              {([0, 300, 600] as CreativeTimeLimit[]).map((t) => (
                <button
                  key={t}
                  type="button"
                  data-testid={`fortnite-creative-timelimit-${t}`}
                  onClick={() => updateCreativeSettings({ timeLimit: t })}
                  style={{ padding: "6px 14px", borderRadius: 999, border: creativeSettings.timeLimit === t ? "2px solid #ffd54f" : "1px solid rgba(255,255,255,0.4)", background: creativeSettings.timeLimit === t ? "rgba(255,213,79,0.25)" : "transparent", color: "#fff", cursor: "pointer" }}
                >
                  {CREATIVE_TIME_LIMIT_LABELS[t]}
                </button>
              ))}
              <span style={{ fontSize: 12, opacity: 0.7 }}>超過で自動終了してロビーに戻ります</span>
            </div>
          </div>

          {/* 保存スロット（3個） */}
          <div style={{ background: "rgba(255,255,255,0.08)", borderRadius: 10, padding: "12px 18px", width: "min(480px, 92%)", display: "flex", flexDirection: "column", gap: 10, fontSize: 15 }}>
            <div style={{ fontWeight: 800 }}>島の保存（3スロット）</div>
            <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
              島の名前：
              <input
                type="text"
                value={creativeSlotName}
                onChange={(e) => setCreativeSlotName(e.target.value)}
                placeholder="島1"
                maxLength={20}
                style={{ flex: 1, padding: "6px 10px", borderRadius: 8, border: "1px solid rgba(255,255,255,0.4)", background: "rgba(0,0,0,0.4)", color: "#fff" }}
              />
            </label>
            {creativeSlots.map((slot, i) => (
              <div key={i} style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 14 }}>
                <span style={{ minWidth: 150 }}>
                  スロット{i + 1}：{slot ? `${slot.name}（${new Date(slot.updatedAt).toLocaleString("ja-JP")}・${slot.data.pieces.length}ピース）` : "空き"}
                </span>
                <button type="button" data-testid={`fortnite-creative-save-${i}`} onClick={() => handleCreativeSave(i)} style={{ padding: "6px 12px", borderRadius: 999, border: "1px solid rgba(255,255,255,0.5)", background: "rgba(255,213,79,0.25)", color: "#fff", cursor: "pointer" }}>
                  保存
                </button>
                <button type="button" data-testid={`fortnite-creative-load-${i}`} onClick={() => handleCreativeLoad(i)} disabled={!slot} style={{ padding: "6px 12px", borderRadius: 999, border: "1px solid rgba(255,255,255,0.5)", background: "transparent", color: "#fff", cursor: slot ? "pointer" : "default", opacity: slot ? 1 : 0.4 }}>
                  読込
                </button>
                <button type="button" data-testid={`fortnite-creative-export-${i}`} onClick={() => handleCreativeExport(i)} disabled={!slot} style={{ padding: "6px 12px", borderRadius: 999, border: "1px solid rgba(255,255,255,0.5)", background: "transparent", color: "#fff", cursor: slot ? "pointer" : "default", opacity: slot ? 1 : 0.4 }}>
                  コピー
                </button>
                <button type="button" data-testid={`fortnite-creative-clear-${i}`} onClick={() => handleCreativeClearSlot(i)} disabled={!slot} style={{ padding: "6px 12px", borderRadius: 999, border: "1px solid rgba(255,255,255,0.5)", background: "transparent", color: "#fff", cursor: slot ? "pointer" : "default", opacity: slot ? 1 : 0.4 }}>
                  削除
                </button>
              </div>
            ))}
            <div style={{ fontSize: 12, opacity: 0.7 }}>
              保存内容はピース一覧のJSON（種類・素材・座標・レベル・HP）＋バージョンです。{creativeDirty ? "未保存の変更があります。" : "未保存の変更はありません。"}
            </div>
          </div>

          {/* バックアップ：エクスポート・インポート */}
          <div style={{ background: "rgba(255,255,255,0.08)", borderRadius: 10, padding: "12px 18px", width: "min(480px, 92%)", display: "flex", flexDirection: "column", gap: 10, fontSize: 15 }}>
            <div style={{ fontWeight: 800 }}>バックアップ（JSONの貼り付け）</div>
            <textarea
              value={creativeImportText}
              onChange={(e) => setCreativeImportText(e.target.value)}
              placeholder="コピーした島のJSONをここに貼り付けてください"
              rows={3}
              style={{ width: "100%", padding: "8px 10px", borderRadius: 8, border: "1px solid rgba(255,255,255,0.4)", background: "rgba(0,0,0,0.4)", color: "#fff", fontSize: 13 }}
            />
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              貼り付け先：
              {[0, 1, 2].map((i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => setCreativeImportSlot(i)}
                  style={{ padding: "6px 14px", borderRadius: 999, border: creativeImportSlot === i ? "2px solid #ffd54f" : "1px solid rgba(255,255,255,0.4)", background: creativeImportSlot === i ? "rgba(255,213,79,0.25)" : "transparent", color: "#fff", cursor: "pointer" }}
                >
                  スロット{i + 1}
                </button>
              ))}
              <button type="button" data-testid="fortnite-creative-import" onClick={handleCreativeImport} style={{ padding: "6px 16px", borderRadius: 999, border: "none", background: "#ffd54f", color: "#222", fontWeight: 700, cursor: "pointer" }}>
                インポート
              </button>
            </div>
            <div style={{ fontSize: 12, opacity: 0.7 }}>古いバージョンの島は「古い島は読めません」と表示されます。島コードの共有は作っていません。</div>
          </div>

          <button onClick={() => setCreativePanelOpen(false)} style={{ fontSize: 16, fontWeight: 700, padding: "10px 30px", borderRadius: 999, border: "none", background: "#ffd54f", color: "#222", cursor: "pointer" }}>
            閉じる
          </button>
        </div>
      )}

      {/* ===== クリエ：未保存の変更があるまま出るときの確認 ===== */}
      {screen === "paused" && creativeExitConfirm && (
        <div
          data-testid="fortnite-creative-exit-confirm"
          style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "flex-start", gap: 14, background: "rgba(0,0,0,0.85)", color: "#fff", zIndex: 8, overflowY: "auto", overscrollBehavior: "contain", touchAction: "pan-y", padding: "16px 12px" }}
        >
          <div style={{ fontSize: 22, fontWeight: 900, marginTop: "auto" }}>保存していない変更があります</div>
          <div style={{ fontSize: 15 }}>このままロビーに戻ると、保存していない変更は消えます。</div>
          <button onClick={() => { setCreativeExitConfirm(false); setCreativePanelOpen(true); }} style={{ fontSize: 16, fontWeight: 700, padding: "10px 30px", borderRadius: 999, border: "none", background: "#ffd54f", color: "#222", cursor: "pointer" }}>
            保存パネルを開く
          </button>
          <button onClick={quitToTitleForce} style={{ fontSize: 15, padding: "8px 22px", borderRadius: 999, border: "1px solid rgba(255,255,255,0.5)", background: "transparent", color: "#fff", cursor: "pointer" }}>
            保存せずに出る
          </button>
          <button onClick={() => setCreativeExitConfirm(false)} style={{ fontSize: 15, padding: "8px 22px", borderRadius: 999, border: "1px solid rgba(255,255,255,0.5)", background: "transparent", color: "#fff", cursor: "pointer", marginBottom: "auto" }}>
            キャンセル
          </button>
        </div>
      )}

      {/* ===== ビクトリーロイヤル（2330 #7） =====
          旧実装は全画面の金色オーバーレイで3Dワールドを覆い隠していた。
          本家と同じく3Dワールドとキャラクターが見えたまま、バナーを上に・
          戦績とボタンを下に出す。オーバーレイ自体は透明でクリックを素通し
          （pointerEvents: none）し、下のパネルとボタンだけ操作できる。
          キャラは勝利時に装備中のエモートで踊り始め、Bキーでホイールを開いて
          別のエモートに変えられる。 */}
      {screen === "victory" && (
        <div data-testid="fortnite-victory" style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "space-between", gap: 12, padding: "24px 16px", color: "#fff", zIndex: 6, textAlign: "center", pointerEvents: "none", background: "transparent", overflowY: "auto", overscrollBehavior: "contain", touchAction: "pan-y" }}>
          <div style={{ fontSize: 52, fontWeight: 900, color: "#ffd54f", textShadow: "0 4px 0 rgba(0,0,0,0.5)" }}>{endStats.duelScore ? "デュエル勝利！" : "#1 Victory Royale"}</div>
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 12, pointerEvents: "auto" }}>
          <div style={{ fontSize: 14, fontWeight: 800, color: "#ffe082", background: "rgba(0,0,0,0.45)", borderRadius: 999, padding: "4px 14px" }}>Bキーでエモートホイールを開いて踊って祝おう！</div>
          <div style={{ fontSize: 18 }}>{endStats.duelScore ? "先取でライバルに勝利！" : "ビクトリーロイヤル！最後の一人になった！"}</div>
          <div style={{ fontSize: 16, lineHeight: 1.9, background: "rgba(0,0,0,0.35)", borderRadius: 10, padding: "10px 24px" }}>
            {endStats.duelScore ? (
              <>スコア {endStats.duelScore.player} — {endStats.duelScore.rival} / キル数 {endStats.kills} / 所要時間 {Math.floor(endStats.survivalTime / 60)}分{Math.floor(endStats.survivalTime % 60)}秒</>
            ) : (
              <>キル数 {endStats.kills}{endStats.teamSize > 1 ? ` / チームキル ${endStats.teamKills}` : ""} / 順位 #{endStats.placement} / 生存時間 {Math.floor(endStats.survivalTime / 60)}分{Math.floor(endStats.survivalTime % 60)}秒 / 宝箱 {endStats.chestsOpened}個</>
            )}
          </div>
          {matchRewards && (
            <div data-testid="fortnite-match-rewards" style={{ fontSize: 15, lineHeight: 1.9, background: "rgba(0,0,0,0.35)", borderRadius: 10, padding: "10px 24px" }}>
              <div>獲得報酬：+{matchRewards.xp} XP / +{matchRewards.vcoins} Vコイン</div>
              {matchRewards.breakdown ? (
                <div data-testid="fortnite-xp-breakdown" style={{ fontSize: 13, lineHeight: 1.7, color: "#d7dce6" }}>
                  <div>試合 +{matchRewards.breakdown.match} XP</div>
                  <div>戦闘 +{matchRewards.breakdown.combat} XP</div>
                  <div>生存 +{matchRewards.breakdown.survival} XP</div>
                  {matchRewards.breakdown.chests > 0 ? (
                    <div>宝箱 +{matchRewards.breakdown.chests} XP</div>
                  ) : null}
                  {matchRewards.breakdown.quests > 0 ? (
                    <div>クエスト +{matchRewards.breakdown.quests} XP</div>
                  ) : null}
                </div>
              ) : null}
              {matchRewards.tierUps > 0 && <div>バトルパス ティアアップ！ +{matchRewards.tierUps}</div>}
              {matchRewards.newRewards.length > 0 && <div>新しい報酬：{matchRewards.newRewards.map((r) => r.label).join("、")}</div>}
              {matchRewards.completedQuests.length > 0 && <div>クエスト達成：{matchRewards.completedQuests.map((q) => q.label).join("、")}</div>}
              {matchRewards.secretChestFound && <div>✨ 隠し宝箱を発見！ +{SECRET_CHEST_VCOINS} Vコイン</div>}
            </div>
          )}
          {competeScores.length > 0 && (
            <div data-testid="fortnite-compete-score" style={{ fontSize: 15, lineHeight: 1.9, background: "rgba(0,0,0,0.35)", borderRadius: 10, padding: "10px 24px" }}>
              {competeScores.map((c) => {
                const event = COMPETE_EVENTS.find((e) => e.id === c.eventId);
                return (
                  <div key={c.eventId}>
                    大会スコア：{event ? event.name : c.eventId} ＋{c.score}点（Competeタブの順位表で確認できます）
                  </div>
                );
              })}
            </div>
          )}
          <button onClick={() => startGame()} style={{ fontSize: 18, fontWeight: 800, padding: "12px 32px", borderRadius: 999, border: "none", background: "#ffd54f", color: "#222", cursor: "pointer" }}>
            もう一度プレイ
          </button>
          <button onClick={quitToTitle} style={{ fontSize: 15, padding: "8px 22px", borderRadius: 999, border: "1px solid rgba(255,255,255,0.5)", background: "transparent", color: "#fff", cursor: "pointer" }}>
            ロビーに戻る
          </button>
          </div>
        </div>
      )}

      {/* ===== 敗北画面 ===== */}
      {screen === "defeat" && (
        <div data-testid="fortnite-defeat" style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "flex-start", gap: 12, background: "rgba(10,10,20,0.92)", color: "#fff", zIndex: 6, textAlign: "center", overflowY: "auto", overscrollBehavior: "contain", touchAction: "pan-y", padding: "16px 12px" }}>
          <div style={{ fontSize: 40, fontWeight: 900, marginTop: "auto" }}>{endStats.duelScore ? "デュエル敗北…" : "敗北…"}</div>
          <div style={{ fontSize: 16, lineHeight: 1.9, background: "rgba(255,255,255,0.08)", borderRadius: 10, padding: "10px 24px" }}>
            {endStats.duelScore ? (
              <>スコア {endStats.duelScore.player} — {endStats.duelScore.rival} / キル数 {endStats.kills} / 所要時間 {Math.floor(endStats.survivalTime / 60)}分{Math.floor(endStats.survivalTime % 60)}秒</>
            ) : (
              <>順位 #{endStats.placement} / キル数 {endStats.kills}{endStats.teamSize > 1 ? ` / チームキル ${endStats.teamKills}` : ""} / 生存時間 {Math.floor(endStats.survivalTime / 60)}分{Math.floor(endStats.survivalTime % 60)}秒 / 宝箱 {endStats.chestsOpened}個</>
            )}
          </div>
          {matchRewards && (
            <div data-testid="fortnite-match-rewards" style={{ fontSize: 15, lineHeight: 1.9, background: "rgba(255,255,255,0.08)", borderRadius: 10, padding: "10px 24px" }}>
              <div>獲得報酬：+{matchRewards.xp} XP / +{matchRewards.vcoins} Vコイン</div>
              {matchRewards.breakdown ? (
                <div data-testid="fortnite-xp-breakdown" style={{ fontSize: 13, lineHeight: 1.7, color: "#d7dce6" }}>
                  <div>試合 +{matchRewards.breakdown.match} XP</div>
                  <div>戦闘 +{matchRewards.breakdown.combat} XP</div>
                  <div>生存 +{matchRewards.breakdown.survival} XP</div>
                  {matchRewards.breakdown.chests > 0 ? (
                    <div>宝箱 +{matchRewards.breakdown.chests} XP</div>
                  ) : null}
                  {matchRewards.breakdown.quests > 0 ? (
                    <div>クエスト +{matchRewards.breakdown.quests} XP</div>
                  ) : null}
                </div>
              ) : null}
              {matchRewards.tierUps > 0 && <div>バトルパス ティアアップ！ +{matchRewards.tierUps}</div>}
              {matchRewards.newRewards.length > 0 && <div>新しい報酬：{matchRewards.newRewards.map((r) => r.label).join("、")}</div>}
              {matchRewards.completedQuests.length > 0 && <div>クエスト達成：{matchRewards.completedQuests.map((q) => q.label).join("、")}</div>}
              {matchRewards.secretChestFound && <div>✨ 隠し宝箱を発見！ +{SECRET_CHEST_VCOINS} Vコイン</div>}
            </div>
          )}
          {competeScores.length > 0 && (
            <div data-testid="fortnite-compete-score" style={{ fontSize: 15, lineHeight: 1.9, background: "rgba(255,255,255,0.08)", borderRadius: 10, padding: "10px 24px" }}>
              {competeScores.map((c) => {
                const event = COMPETE_EVENTS.find((e) => e.id === c.eventId);
                return (
                  <div key={c.eventId}>
                    大会スコア：{event ? event.name : c.eventId} ＋{c.score}点（Competeタブの順位表で確認できます）
                  </div>
                );
              })}
            </div>
          )}
          <button onClick={() => startGame()} style={{ fontSize: 18, fontWeight: 800, padding: "12px 32px", borderRadius: 999, border: "none", background: "#ffd54f", color: "#222", cursor: "pointer" }}>
            もう一度プレイ
          </button>
          <button onClick={quitToTitle} style={{ fontSize: 15, padding: "8px 22px", borderRadius: 999, border: "1px solid rgba(255,255,255,0.5)", background: "transparent", color: "#fff", cursor: "pointer", marginBottom: "auto" }}>
            ロビーに戻る
          </button>
        </div>
      )}
      {/* ===== フォートナイト設定（感度・キー変更。ロビー／ポーズから開く） ===== */}
      <FortniteSettingsPanel
        open={settingsOpen}
        settings={settings}
        onChange={updateSettings}
        onClose={() => setSettingsOpen(false)}
      />
    </div>
  );
}

function hashStr(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

function aliveCountSafe(state: GameState): number {
  try {
    return aliveCount(state);
  } catch {
    return [state.player, ...state.bots].filter((f) => f.alive).length;
  }
}

/** 武器 defId から弾薬種別を推測する（戦闘班の WEAPONS が無い場合のフォールバック）。 */
function weaponAmmoType(defId: string): "light" | "medium" | "heavy" | "shells" {
  if (defId.includes("shotgun")) return "shells";
  if (defId.includes("sniper")) return "heavy";
  if (defId.includes("smg") || defId.includes("pistol")) return "light";
  return "medium";
}

/** 現在装備中の武器定義（0702 #5/#6。スコープ判定・FOV・感度用。不明なら null）。 */
function currentWeaponDef(state: GameState | null): import("@/lib/fortniteTypes").WeaponDef | null {
  try {
    const inst = state?.player.slots[state.player.currentSlot] ?? null;
    if (!inst) return null;
    return getWeapon(inst.defId);
  } catch {
    return null;
  }
}
